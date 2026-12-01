/**
 * [INPUT]: 使用生产构建的 main.js 和 pdf.worker.js、公开 PDF 与 Obsidian 宿主夹具。
 * [OUTPUT]: 报告 FB-01 的 A–D 四项安装容错断言。
 * [POS]: 在隔离宿主中启动插件、打开真实 PDF，并限制生产入口可加载的模块。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build, transform } from "esbuild";
import builtins from "builtin-modules";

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
  return { plugin, loadPdf, reads };
}

const pdfBytes = () => new Uint8Array(sample).buffer;
async function assertSampleOpens(loadPdf) {
  const doc = await loadPdf(pdfBytes());
  try {
    assert.equal(doc.numPages, 1);
    const page = await doc.getPage(1);
    const { items } = await page.getTextContent();
    assert.equal(items.map(item => item.str).join(""), "MarginStudy regression");
  } finally {
    await doc.destroy();
  }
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

const ids = process.argv.slice(2);
const selected = ids.length ? ids : Object.keys(cases);
let passed = 0;
for (const id of selected) {
  try {
    await cases[id]();
    passed++;
    console.log(`PASS ${id}`);
  } catch (error) {
    console.error(`FAIL ${id}`, error);
  }
}
console.log(`${passed}/${selected.length} FB-01 plugin install resilience assertions passed`);
if (passed !== selected.length) process.exitCode = 1;
