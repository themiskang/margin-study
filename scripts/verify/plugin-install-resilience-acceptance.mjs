/**
 * [INPUT]: 使用生产构建的 main.js 和 pdf.worker.js、公开 PDF、Obsidian 宿主夹具和浏览器验收后端。
 * [OUTPUT]: 报告 FB-01 安装容错、原生 Worker 恢复与 CSP 降级断言。
 * [POS]: 在 Node 隔离宿主和真实 Chromium 中启动插件并打开 PDF。限制生产入口可加载的模块。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build, transform } from "esbuild";
import builtins from "builtin-modules";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const [main, workerCode, sample, hostSource] = await Promise.all([
  readFile(new URL("main.js", root), "utf8"),
  readFile(new URL("pdf.worker.js", root), "utf8"),
  readFile(new URL("src/documents/acceptance-fixtures/synthetic.pdf", root)),
  readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8"),
]);
const { code: host } = await transform(hostSource, { loader: "ts", format: "cjs" });
// 保留生产构建的模块边界，并额外导出公开的 loadPdf 供 A–C 调用。
const { outputFiles: [fixture] } = await build({
  stdin: {
    contents: [
      'export { default } from "./src/main";',
      'export { loadPdf } from "./src/pdf/pdfjs";',
      'export { DesktopChatTransport } from "./src/ai/transport";',
    ].join("\n"),
    resolveDir: fileURLToPath(root),
  },
  bundle: true,
  format: "cjs",
  target: "es2018",
  external: ["obsidian", "electron", ...builtins],
  write: false,
});

const manifestDir = ".obsidian/plugins/MarginStudy";
const manifestWorker = `${manifestDir}/pdf.worker.js`;
const fallbackWorker = ".custom-config/plugins/margin-study/pdf.worker.js";
const noop = () => {};

function loadCommonJs(source, context, require, filename) {
  const module = { exports: {} };
  runInContext(`(function (require, module, exports) {\n${source}\n})`, context, { filename })(
    require, module, module.exports,
  );
  return module.exports;
}

function createHost() {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    body: { classList: { add: noop, remove: noop } },
    createElement: () => ({}),
  });
  const context = createContext({
    window, document, console, AbortController, DOMException, structuredClone,
    TextEncoder, TextDecoder, URL, fetch, Response, ReadableStream, atob, setTimeout, clearTimeout,
  });
  const obsidian = loadCommonJs(host, context, undefined, "obsidian-fixture.js");
  const requestedModules = [];
  const require = name => {
    if (name === "obsidian") return obsidian;
    requestedModules.push(name);
    throw Object.assign(new Error(`Cannot find module '${name}'`), { code: "MODULE_NOT_FOUND" });
  };
  return { context, obsidian, require, requestedModules };
}

async function startPlugin(dir, files) {
  const host = createHost();
  // A–C 独立验证 PDF 安装。修复前的桌面传输导入用空模块隔离，由 D 单独检验。
  const require = name => name === "http" || name === "https" ? {} : host.require(name);
  const { default: Plugin, loadPdf } = loadCommonJs(fixture.text, host.context, require, "pdf-install-fixture.js");
  return { ...await mountPlugin(Plugin, dir, files), loadPdf };
}

async function mountPlugin(Plugin, dir, files) {
  const noop = () => {};
  const reads = [];
  const app = {
    vault: {
      configDir: ".custom-config",
      on: () => ({ off: noop }),
      adapter: {
        exists: async path => files.has(path),
        list: async () => ({ files: [], folders: [] }),
        async read(path) {
          reads.push(path);
          if (!files.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
          return files.get(path);
        },
      },
    },
    workspace: { on: () => ({ off: noop }), onLayoutReady: noop },
  };
  const plugin = new Plugin(app);
  plugin.manifest = { id: "margin-study", name: "MarginStudy", dir };
  plugin.disk = null;
  await plugin.onload();
  return { plugin, reads };
}

const pdfBytes = () => new Uint8Array(sample).buffer;
async function readSample(loadPdf, bytes) {
  const doc = await loadPdf(bytes);
  try {
    const page = await doc.getPage(1);
    const { items } = await page.getTextContent();
    return { pages: doc.numPages, text: items.map(item => item.str).join("") };
  } finally {
    await doc.destroy();
  }
}

const expectedSample = { pages: 1, text: "MarginStudy regression" };
async function assertSampleOpens(loadPdf) {
  assert.deepEqual(await readSample(loadPdf, pdfBytes()), expectedSample);
}

function diagnostic(path, reason) {
  return error => {
    assert.match(error.message, reason);
    assert.ok(error.message.includes(path), error.message);
    assert.match(error.message, /GitHub Release.*完整 4 个文件.*勿仅用 BRAT/);
    return true;
  };
}

const cases = {
  async A() {
    const { plugin, loadPdf, reads } = await startPlugin(manifestDir, new Map([[manifestWorker, workerCode]]));
    try {
      await assertSampleOpens(loadPdf);
      assert.deepEqual(reads, [manifestWorker]);
    } finally {
      plugin.onunload();
    }
  },
  async B() {
    const files = new Map();
    const { plugin, loadPdf, reads } = await startPlugin(undefined, files);
    try {
      assert.deepEqual(reads, [], "onload 期间发生读取");
      await assert.rejects(loadPdf(pdfBytes()), diagnostic(fallbackWorker, /缺少 PDF Worker/));
      files.set(fallbackWorker, workerCode);
      await assertSampleOpens(loadPdf);
      assert.deepEqual(reads, [fallbackWorker, fallbackWorker]);
    } finally {
      plugin.onunload();
    }
  },
  async C() {
    const brokenFiles = [
      "<!doctype html><html><title>404</title></html>",
      "/* WorkerMessageHandler */ const broken = ;",
      "const page = 'valid JavaScript, wrong file';",
    ];
    const files = new Map();
    const { plugin, loadPdf, reads } = await startPlugin(manifestDir, files);
    try {
      for (const contents of brokenFiles) {
        files.set(manifestWorker, contents);
        await assert.rejects(loadPdf(pdfBytes()), diagnostic(manifestWorker, /PDF Worker 文件无效/));
      }
      files.set(manifestWorker, workerCode);
      await assertSampleOpens(loadPdf);
      assert.deepEqual(reads, Array(brokenFiles.length + 1).fill(manifestWorker));
    } finally {
      plugin.onunload();
    }
  },
  async D() {
    const host = createHost();
    const { default: Plugin } = loadCommonJs(main, host.context, host.require, "main.js");
    assert.equal(typeof Plugin, "function");
    assert.ok(Plugin.prototype instanceof host.obsidian.Plugin);
    assert.deepEqual(host.requestedModules, []);

    const { DesktopChatTransport } = loadCommonJs(fixture.text, host.context, host.require, "pdf-install-fixture.js");
    const transport = new DesktopChatTransport();
    for (const protocol of ["http", "https"]) {
      const stream = transport.stream(`${protocol}://example.invalid/v1/chat/completions`, "", { model: "test", stream: true, messages: [] });
      await assert.rejects(stream.next(), { code: "network", message: /当前宿主缺少 Node\.js 网络模块/ });
    }
    assert.deepEqual(host.requestedModules, ["http", "https"]);
  },
};

// 由页面的外部脚本触发，确保页面 CSP 对 Worker 和动态求值生效。
async function probeChromium({ Plugin, loadPdf, mountPlugin, readSample, manifestDir, mode }) {
  const workerPath = `${manifestDir}/pdf.worker.js`;
  const originalFetch = window.fetch;
  const originalHandler = window.pdfjsWorker;
  const violations = [];
  window.addEventListener("securitypolicyviolation", event => {
    violations.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
  });
  let readyWorkers = 0;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      const onMessage = event => {
        if (event.data?.action !== "ready") return;
        readyWorkers++;
        this.removeEventListener("message", onMessage);
      };
      this.addEventListener("message", onMessage);
    }
  };
  const [workerResponse, sampleResponse] = await Promise.all([fetch("/worker.js"), fetch("/sample.pdf")]);
  const worker = await workerResponse.text();
  const sample = await sampleResponse.arrayBuffer();
  const marker = "WorkerMessageHandler";
  const broken = mode === "syntax" ? `/* ${marker} */ const broken = ;`
    : mode === "truncated" ? worker.slice(0, worker.indexOf(marker) + marker.length)
    : null;
  const files = new Map([[workerPath, broken ?? worker]]);
  const { plugin, reads } = await mountPlugin(Plugin, manifestDir, files);
  const attempt = async () => {
    try {
      return { sample: await readSample(loadPdf, sample.slice(0)), readyWorkers };
    } catch (error) {
      return { error: error.message, isEvalError: error instanceof EvalError, readyWorkers };
    }
  };
  try {
    const first = await attempt();
    let retry;
    if (broken !== null) {
      files.set(workerPath, worker);
      retry = await attempt();
    }
    return {
      browser: navigator.userAgent, first, retry, reads, violations,
      truncatedBytes: mode === "truncated" ? new TextEncoder().encode(broken).byteLength : undefined,
      hostGlobalsIntact: window.fetch === originalFetch && window.pdfjsWorker === originalHandler,
    };
  } finally {
    plugin.onunload();
  }
}

const chromiumCases = {
  "C-chromium-syntax": "syntax",
  "C-chromium-truncated": "truncated",
  "C-chromium-csp-worker": "csp-worker",
  "C-chromium-csp-eval": "csp-eval",
};

const chromiumFixture = `
const obsidian = (() => {
  const module = { exports: {} };
  (function (module, exports) {
    ${host}
  })(module, module.exports);
  return module.exports;
})();
const module = { exports: {} };
const require = name => {
  if (name === "obsidian") return obsidian;
  throw new Error("Cannot find module '" + name + "'");
};
(function (require, module, exports) {
  ${fixture.text}
})(require, module, module.exports);
(${probeChromium})({
  Plugin: module.exports.default, loadPdf: module.exports.loadPdf,
  mountPlugin: ${mountPlugin}, readSample: ${readSample},
  manifestDir: ${JSON.stringify(manifestDir)}, mode: location.pathname.slice(1),
}).then(report => { window.installReport = report; }, error => { window.installReport = { fatal: error.stack }; });
`;

function serveChromium(req, res) {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/fixture.js" || path === "/worker.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    res.end(path === "/fixture.js" ? chromiumFixture : workerCode);
    return;
  }
  if (path === "/sample.pdf") {
    res.writeHead(200, { "Content-Type": "application/pdf" });
    res.end(sample);
    return;
  }
  const mode = path.slice(1);
  if (!Object.values(chromiumCases).includes(mode)) {
    res.writeHead(404).end();
    return;
  }
  if (mode.startsWith("csp-")) {
    const evalSource = mode === "csp-eval" ? "" : " 'unsafe-eval'";
    res.setHeader("Content-Security-Policy", `script-src 'self'${evalSource}; worker-src 'none'`);
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end('<!doctype html><meta charset="utf-8"><script src="/fixture.js" defer></script>');
}

async function assertChromiumCase(browser, origin, mode) {
  await browser("open", `${origin}/${mode}`);
  await browser("wait", "--fn", "Boolean(window.installReport)");
  const report = JSON.parse((await browser("eval", "window.installReport")).stdout);
  console.log(`Chromium ${mode}: ${JSON.stringify(report)}`);
  assert.ok(!report.fatal, report.fatal);
  assert.match(report.browser, /Chrom(?:e|ium)\//);
  assert.ok(report.hostGlobalsIntact, "Worker 降级改写了宿主全局对象");
  assert.equal(report.first.readyWorkers, 0);
  if (mode === "syntax" || mode === "truncated") {
    assert.deepEqual(report.reads, [manifestWorker, manifestWorker]);
    diagnostic(manifestWorker, /PDF Worker 文件无效/)(new Error(report.first.error));
    assert.deepEqual(report.retry, { sample: expectedSample, readyWorkers: 1 });
    if (mode === "truncated") {
      assert.ok(report.truncatedBytes > 0 && report.truncatedBytes < Buffer.byteLength(workerCode));
    }
    return;
  }
  assert.deepEqual(report.reads, [manifestWorker]);
  assert.ok(report.violations.some(({ directive }) => directive === "worker-src"), "CSP 未拦截 Worker");
  if (mode === "csp-eval") {
    assert.ok(report.first.isEvalError, report.first.error);
    assert.ok(report.violations.some(({ blocked }) => blocked === "eval"), "CSP 未拦截动态求值");
    return;
  }
  assert.deepEqual(report.first.sample, expectedSample);
}

const ids = process.argv.slice(2);
const selected = ids.length ? ids : [...Object.keys(cases), ...Object.keys(chromiumCases)];
const needsBrowser = selected.some(id => Object.hasOwn(chromiumCases, id));
const server = needsBrowser ? createServer(serveChromium) : null;
const browser = (...args) => runBrowser(`marginstudy-install-resilience-${process.pid}`, ...args);
let passed = 0;
try {
  if (server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  for (const id of selected) {
    try {
      if (Object.hasOwn(chromiumCases, id)) {
        await assertChromiumCase(browser, `http://127.0.0.1:${server.address().port}`, chromiumCases[id]);
      } else {
        await cases[id]();
      }
      passed++;
      console.log(`PASS ${id}`);
    } catch (error) {
      console.error(`FAIL ${id}`, error);
    }
  }
} finally {
  if (server?.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
}
console.log(`${passed}/${selected.length} FB-01 plugin install resilience assertions passed`);
if (passed !== selected.length) process.exitCode = 1;
