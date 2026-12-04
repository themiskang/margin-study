/**
 * [INPUT]: 使用生产三件套、内置 Worker、公开 PDF、Obsidian 宿主夹具和浏览器验收后端。
 * [OUTPUT]: 报告 BRAT 初装、升级残留隔离、原生 Worker 与 CSP 降级断言。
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
const [main, sample, hostSource, manifest, styles] = await Promise.all([
  readFile(new URL("main.js", root), "utf8"),
  readFile(new URL("src/documents/acceptance-fixtures/synthetic.pdf", root)),
  readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8"),
  readFile(new URL("manifest.json", root), "utf8"),
  readFile(new URL("styles.css", root), "utf8"),
]);
const { code: host } = await transform(hostSource, { loader: "ts", format: "cjs" });
// 保留生产构建的模块边界，并额外导出公开的 loadPdf 供 A–C 调用。
const { outputFiles: [fixture] } = await build({
  stdin: {
    contents: [
      'export { default } from "./src/main";',
      'export { loadPdf, setPdfWorkerSourceTransformForTest } from "./src/pdf/pdfjs";',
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
const bratFiles = [
  [`${manifestDir}/main.js`, main],
  [`${manifestDir}/manifest.json`, manifest],
  [`${manifestDir}/styles.css`, styles],
];
const staleWorker = "/* PDF.js 2.16.105 WorkerMessageHandler */ throw new Error('stale Worker executed');";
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
    TextEncoder, TextDecoder, URL, fetch, Blob, Response, ReadableStream, atob, setTimeout, clearTimeout,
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
  const { default: Plugin, loadPdf, setPdfWorkerSourceTransformForTest } =
    loadCommonJs(fixture.text, host.context, host.require, "pdf-install-fixture.js");
  let version;
  setPdfWorkerSourceTransformForTest((source, embeddedVersion) => {
    version = embeddedVersion;
    return source;
  });
  return { ...await mountPlugin(Plugin, dir, files), loadPdf, getWorkerVersion: () => version };
}

async function mountPlugin(Plugin, dir, files) {
  const noop = () => {};
  const reads = [];
  const workerLookups = [];
  const app = {
    vault: {
      configDir: ".custom-config",
      on: () => ({ off: noop }),
      adapter: {
        async exists(path) {
          if (path.endsWith("/pdf.worker.js")) workerLookups.push(path);
          return files.has(path);
        },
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
  return { plugin, reads, workerLookups };
}

const pdfBytes = () => new Uint8Array(sample).buffer;
async function readSample(loadPdf, bytes, render = false) {
  const doc = await loadPdf(bytes);
  try {
    const page = await doc.getPage(1);
    const { items } = await page.getTextContent();
    const result = { pages: doc.numPages, text: items.map(item => item.str).join("") };
    if (render) {
      const viewport = page.getViewport({ scale: 1 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const canvasContext = canvas.getContext("2d");
      await page.render({ canvasContext, viewport }).promise;
      const pixels = canvasContext.getImageData(0, 0, canvas.width, canvas.height).data;
      result.hasInk = pixels.some((value, i) => i % 4 === 0 && value < 128 && pixels[i + 3] === 255);
    }
    return result;
  } finally {
    await doc.destroy();
  }
}

const expectedSample = { pages: 1, text: "MarginStudy regression" };
async function assertSampleOpens(loadPdf) {
  assert.deepEqual(await readSample(loadPdf, pdfBytes()), expectedSample);
}

async function assertBratInstall(dir, files) {
  const { plugin, loadPdf, reads, workerLookups, getWorkerVersion } = await startPlugin(dir, files);
  try {
    assert.deepEqual(reads, [], "onload 期间发生读取");
    assert.equal(getWorkerVersion(), undefined, "onload 期间组装了 Worker");
    await assertSampleOpens(loadPdf);
    assert.equal(getWorkerVersion(), "3.11.174");
    assert.deepEqual(reads, []);
    assert.deepEqual(workerLookups, []);
  } finally {
    plugin.onunload();
  }
}

const cases = {
  async A() {
    await assertBratInstall(manifestDir, new Map(bratFiles));
  },
  async B() {
    const files = new Map(bratFiles);
    // 旧宿主未报告 manifest.dir，自定义插件目录中仍有旧版文件。
    files.set(".custom-config/plugins/margin-study/pdf.worker.js", staleWorker);
    await assertBratInstall(undefined, files);
  },
  async C() {
    const files = new Map(bratFiles);
    files.set(manifestWorker, "<!doctype html><html><title>404</title></html>");
    await assertBratInstall(manifestDir, files);
  },
  async D() {
    const host = createHost();
    const { default: Plugin } = loadCommonJs(main, host.context, host.require, "main.js");
    assert.equal(typeof Plugin, "function");
    assert.ok(Plugin.prototype instanceof host.obsidian.Plugin);
    const { plugin, reads } = await mountPlugin(Plugin, manifestDir, new Map(bratFiles));
    try {
      assert.deepEqual(host.requestedModules, []);
      assert.deepEqual(reads, []);
    } finally {
      plugin.onunload();
    }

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
async function probeChromium({ Plugin, loadPdf, mountPlugin, readSample, manifestDir, mode, staleWorker }) {
  const workerPath = `${manifestDir}/pdf.worker.js`;
  const originalFetch = window.fetch;
  const originalHandler = window.pdfjsWorker;
  const violations = [];
  window.addEventListener("securitypolicyviolation", event => {
    violations.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
  });
  let readyWorkers = 0;
  const workerUrls = [];
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      workerUrls.push(args[0]);
      super(...args);
      const onMessage = event => {
        if (event.data?.action !== "ready") return;
        readyWorkers++;
        this.removeEventListener("message", onMessage);
      };
      this.addEventListener("message", onMessage);
    }
  };
  const sample = await (await fetch("/sample.pdf")).arrayBuffer();
  const files = new Map();
  if (mode === "syntax") files.set(workerPath, "const broken = ;");
  if (mode === "stale") files.set(workerPath, staleWorker);
  const { plugin, reads, workerLookups } = await mountPlugin(Plugin, manifestDir, files);
  try {
    let first;
    try {
      first = { sample: await readSample(loadPdf, sample, true), readyWorkers };
    } catch (error) {
      first = { error: error.message, isEvalError: error instanceof EvalError, readyWorkers };
    }
    return {
      browser: navigator.userAgent, first, reads, workerLookups, workerUrls, violations,
      hostGlobalsIntact: window.fetch === originalFetch && window.pdfjsWorker === originalHandler,
    };
  } finally {
    plugin.onunload();
  }
}

const chromiumCases = {
  "C-chromium-brat": "brat",
  "C-chromium-syntax": "syntax",
  "C-chromium-stale": "stale",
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
  manifestDir: ${JSON.stringify(manifestDir)}, staleWorker: ${JSON.stringify(staleWorker)}, mode: location.pathname.slice(1),
}).then(report => { window.installReport = report; }, error => { window.installReport = { fatal: error.stack }; });
`;

function serveChromium(req, res) {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/fixture.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    res.end(chromiumFixture);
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
  assert.deepEqual(report.reads, []);
  assert.deepEqual(report.workerLookups, []);
  const blocked = mode.startsWith("csp-");
  assert.equal(report.workerUrls.length, 1);
  assert.match(report.workerUrls[0], /^blob:/);
  assert.equal(report.first.readyWorkers, blocked ? 0 : 1);
  assert.equal(report.violations.some(({ directive }) => directive === "worker-src"), blocked);
  if (mode === "csp-eval") {
    assert.ok(report.first.isEvalError, report.first.error);
    assert.ok(report.violations.some(({ blocked }) => blocked === "eval"), "CSP 未拦截动态求值");
    return;
  }
  assert.deepEqual(report.first.sample, { ...expectedSample, hasInk: true });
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
