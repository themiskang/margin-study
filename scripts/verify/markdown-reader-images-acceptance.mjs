/**
 * [INPUT]: 依赖真实文档阅读器、学习工作区、生产样式与合成 Obsidian 宿主。
 * [OUTPUT]: 核对本地图片解析、两次净化、尺寸、浏览器解码和安全边界。
 * [POS]: 使用公开夹具覆盖桌面与移动资源协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const [obsidian, fakePdf, styles] = await Promise.all([
  read("src/workspace/obsidian-fixture.txt"),
  read("src/documents/acceptance-fixtures/fakePdf.txt"),
  read("styles.css"),
]);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aN0AAAAASUVORK5CYII=";
const dataImage = "data:image/png;base64," + png;
const images = [
  ["![[  local.png  ]]", "local.png", "notes/chapter/local.png"],
  ["![[attachments/中文 图片.png|240]]", "attachments/中文 图片.png", "attachments/中文 图片.png", 240],
  ["![相对](./sub/rel%20pic.jpg)", "相对", "notes/chapter/sub/rel pic.jpg"],
  ["![空格](attachments/unencoded space.webp)", "空格", "attachments/unencoded space.webp"],
  ["![尖括号](<attachments/with (brackets).png> '标题')", "尖括号", "attachments/with (brackets).png"],
  ['![标题](attachments/with title.png "the title (with parentheses)")', "标题", "attachments/with title.png"],
  ["![根目录](/root-pic.png)", "根目录", "root-pic.png"],
  ["![[100%.png]]", "100%.png", "notes/chapter/100%.png"],
  ["![[local.png|320x180]]", "local.png", "notes/chapter/local.png", 320, 180],
  ["![[local.png|说明文字]]", "说明文字", "notes/chapter/local.png"],
  ["![[local.png| 窄图说明 | 160x90 ]]", "窄图说明", "notes/chapter/local.png", 160, 90],
  ["![[local.png|超宽图|20000]]", "超宽图", "notes/chapter/local.png", 20000],
  ["![反斜杠](.\\sub\\rel pic.jpg?version=1#caption)", "反斜杠", "notes/chapter/sub/rel pic.jpg"],
  ["![库内上一级](../neighbor/in-vault.bmp)", "库内上一级", "notes/neighbor/in-vault.bmp"],
  ["![解码后查索引](%E7%BC%96%E7%A0%81%20%E5%9B%BE.png#caption)", "解码后查索引", "indexed/编码 图.png"],
  ["![原始索引](raw%20cache.png)", "原始索引", "indexed/raw%20cache.png"],
  ["![[unindexed/by-path.svg|按路径补查]]", "按路径补查", "unindexed/by-path.svg"],
  ["![[nearest.png|最近目录]]", "最近目录", "notes/neighbor/nearest.png"],
  ["![内嵌](" + dataImage + ")", "内嵌", null],
];
const blocked = [
  ["https", "https://evil.test/a.png"], ["http", "http://evil.test/a.png"],
  ["file", "file:///outside.png"], ["script", "javascript:alert(1)"],
  ["traversal", "../../..//outside.png"], ["encoded-traversal", "%2e%2e/%2e%2e/%2e%2e/outside.png"],
  ["backslash-traversal", "..\\..\\..\\outside.png"], ["encoded-network", "%2f%2fevil.test/a.png"],
  ["network", "//evil.test/a.png"], ["backslash-network", "\\\\evil.test\\a.png"],
  ["forged-app", "app://local-vault/outside.png"], ["forged-capacitor", "capacitor://localhost/outside.png"],
  ["forged-blob", "blob:https://evil.test/id"], ["svg-data", "data:image/svg+xml;base64,PHN2Zy8+"],
  ["ambiguous", "duplicated.png"], ["non-image", "file.pdf"], ["external-resource", "external-resource.png"],
];

// 与真实宿主净化器同样剥离未放行的图片协议。相对地址仍可通过。
const strictHost = obsidian.replace("export function sanitizeHTMLToDom", "function sanitizeFixtureDom") + `
export const sanitizerCalls = [];
export function sanitizeHTMLToDom(html) {
  const dom = sanitizeFixtureDom(html);
  let stripped = 0;
  for (const img of dom.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src").trim();
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^(https?:|data:)/i.test(src)) {
      img.removeAttribute("src");
      stripped++;
    }
  }
  sanitizerCalls.push({ images: dom.querySelectorAll("img").length, stripped });
  return dom;
}
`;

async function verify() {
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const renderMarkdown = MarkdownRenderer.render;
  MarkdownRenderer.render = async (...args) => {
    if (/^`{3,}dataviewjs\b/m.test(args[1])) window.markdownImageExecuted = true;
    return renderMarkdown(...args);
  };
  const check = (condition, message, details) => {
    if (!condition) throw new Error(message + (details ? " " + JSON.stringify(details) : ""));
  };
  const violations = [];
  document.addEventListener("securitypolicyviolation", event => {
    if (event.effectiveDirective === "img-src") violations.push(event.blockedURI);
  });
  const markdown = [
    "# 图片测试",
    ...images.map(([source]) => source),
    ...blocked.map(([alt, src]) => "![" + alt + "](" + src + ")"),
    '<img src="https://evil.test/raw" onload="window.markdownImageExecuted = true" data-ms-img-ref="forged">',
    "```dataviewjs", "window.markdownImageExecuted = true", "```",
  ].join("\n");
  const rawHtml = [
    '<img alt="html-local" src="/root-pic.png" srcset="https://evil.test/set 2x" data-ms-img-ref="forged">',
    '<img alt="html-forged" src="app://local-vault/outside.png" data-ms-img-ref="forged" onerror="window.markdownImageExecuted = true">',
    '<img alt="html-remote" src="https://evil.test/raw">',
    '<script>window.markdownImageExecuted = true</script>',
  ].join("");
  const note = new TFile("notes/chapter/note.md");
  const html = new TFile("notes/chapter/raw.html");
  const paths = new Set([
    ...images.map(([, , path]) => path).filter(Boolean),
    "notes/chapter/root-pic.png", "elsewhere/nearest.png", "x/duplicated.png", "y/duplicated.png",
    "notes/chapter/file.pdf", "notes/chapter/external-resource.png", "outside.png",
  ]);
  const files = new Map([note, html, ...[...paths].map(path => new TFile(path))].map(file => [file.path, file]));
  const cache = new Map([["编码 图.png", "indexed/编码 图.png"], ["raw%20cache.png", "indexed/raw%20cache.png"],
    ["../outside.png", "outside.png"], ["outside.png", "outside.png"]]);
  const disk = new Map();
  let prefix;
  const app = {
    vault: {
      configDir: ".obsidian",
      on() { return { off() {} }; },
      getAbstractFileByPath: path => path === "unindexed/by-path.svg" ? null : files.get(path) ?? null,
      getFiles: () => [...files.values()],
      getResourcePath: file => file.name === "external-resource.png" ? "https://evil.test/from-host" : prefix + encodeURI(file.path),
      read: async file => file === note ? markdown : rawHtml,
      adapter: {
        exists: async path => disk.has(path) || files.has(path), read: async path => disk.get(path),
        write: async (path, value) => { disk.set(path, value); }, mkdir: async () => {},
        rename: async (from, to) => { disk.set(to, disk.get(from)); disk.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: src => files.get(cache.get(src)) ?? null },
    workspace: { activeLeaf: null, requestSaveLayout() {} },
  };
  const store = new Store(new Plugin(app));
  await store.load();
  const studySet = store.createStudySet("图片测试", [note.path, html.path]);
  studySet.scene = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };
  const plugin = { app, store, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {} };

  const dataLimit = 16 * 1024 * 1024;
  const dataPrefix = "data:image/png;base64,";
  const nearLimit = dataPrefix + "A".repeat(dataLimit - dataPrefix.length);
  const trustedLargeImage = new Map();
  await markdownSnapshot(app, "![大图](" + nearLimit + ")", note.path,
    src => isRasterImageData(src) ? src : undefined, trustedLargeImage);
  check(trustedLargeImage.size === 1 && [...trustedLargeImage.values()][0] === nearLimit &&
    !isRasterImageData(nearLimit + "A"), "内嵌图片大小边界错误");

  // 验证夹具确实会剥离自定义协议，避免宽松宿主掩盖回归。
  const probe = sanitizeHTMLToDom('<img src="app://host/p.png"><img src="capacitor://host/p.png"><img src="' + dataImage + '">');
  check(probe.querySelectorAll("img[src]").length === 1 && sanitizerCalls.at(-1).stripped === 2, "宿主未剥离两种协议");
  const cases = [];
  for (prefix of ["app://local-vault/", "capacitor://localhost/"]) {
    for (const mode of ["独立阅读器", "学习工作区"]) {
      const leaf = { app, updateHeader() {}, getViewState: () => ({ type: "margin-study-workspace" }) };
      const workspace = mode === "学习工作区" ? new StudyWorkspaceView(leaf, plugin) : null;
      let reader;
      const firstSanitizerCall = sanitizerCalls.length;
      try {
        if (workspace) {
          leaf.view = workspace;
          app.workspace.activeLeaf = leaf;
          await workspace.setState({ tabs: [], mindmap: false, library: false, auxiliary: "none" });
          await workspace.onOpen();
          reader = await workspace.openFile(note);
        } else {
          reader = new DocumentReaderView(leaf, plugin);
          await reader.onOpen();
          await reader.setState({ filePath: note.path });
        }
        check(reader instanceof DocumentReaderView, "工作区未挂载文档阅读器");
        const body = reader.getBodyEl();
        if (workspace) check(workspace.contentEl.contains(body), "阅读器未挂载到学习工作区");
        const rendered = [...body.querySelectorAll("img[src]")];
        const actual = rendered.map(img => [img.getAttribute("src"), img.alt, img.getAttribute("width"), img.getAttribute("height")]);
        const expected = images.map(([, alt, path, width, height]) =>
          [path ? prefix + encodeURI(path) : dataImage, alt, width ? String(width) : null, height ? String(height) : null]);
        check(JSON.stringify(actual) === JSON.stringify(expected), mode + " " + prefix + " 图片地址、替代文字或尺寸不匹配", { actual, expected });
        check(sanitizerCalls.slice(firstSanitizerCall).filter(call => call.images >= images.length).length >= 2, "图片未经过两次净化");
        check(!body.querySelector("[data-ms-img-ref],img[srcset],[onload]"), "出现占位、候选外链或内联事件");
        check(body.textContent.includes("window.markdownImageExecuted = true") && !body.querySelector("script"), "可执行代码块未降为文本");

        // Chromium 测试页没有 Electron/Capacitor 协议处理器。核对真实 src 后，
        // 仅为这批逐一匹配的图片提供同源像素，检查解码和实际布局。
        for (const img of rendered) {
          img.loading = "eager";
          if (img.getAttribute("src").startsWith(prefix)) img.srcset = "/pixel.png";
        }
        await Promise.all(rendered.map(img => img.decode()));
        const widest = rendered.find(img => img.alt === "超宽图");
        const sized = rendered.find(img => img.getAttribute("height") === "180");
        const box = sized.getBoundingClientRect();
        check(rendered.every(img => img.naturalWidth > 0 && img.checkVisibility() && img.getBoundingClientRect().width > 0), "图片未解码或不可见");
        check(widest.getBoundingClientRect().width <= body.clientWidth && Math.abs(box.width / box.height - 320 / 180) < 0.02,
          "固有尺寸或宽度上限未生效", { width: box.width, height: box.height, body: body.clientWidth });

        if (workspace) reader = await workspace.openFile(html);
        else await reader.setState({ filePath: html.path });
        const htmlBody = reader.getBodyEl();
        const htmlSources = [...htmlBody.querySelectorAll("img[src]")].map(img => [img.alt, img.getAttribute("src")]);
        check(JSON.stringify(htmlSources) === JSON.stringify([["html-local", prefix + "root-pic.png"]]), "原始 HTML 图片越过信任边界", htmlSources);
        check(!htmlBody.querySelector("[data-ms-img-ref],img[srcset],script,[onerror]"), "原始 HTML 保留危险属性");
        cases.push({ mode, protocol: prefix, decoded: rendered.length, rejected: blocked.length, sized: [box.width, box.height] });
      } finally {
        if (workspace) { await workspace.onClose(); workspace.unload(); workspace.containerEl.remove(); }
        else if (reader) { await reader.onClose(); reader.containerEl.remove(); }
        app.workspace.activeLeaf = null;
      }
    }
  }
  await store.flush();
  await new Promise(resolve => setTimeout(resolve, 50));
  const external = performance.getEntriesByType("resource").filter(entry => /^https?:/.test(entry.name) && new URL(entry.name).origin !== location.origin);
  check(!window.markdownImageExecuted && !violations.length && !external.length,
    "发现外部资源请求或脚本执行", { executed: window.markdownImageExecuted, violations, external: external.map(entry => entry.name) });
  return { cases, dataImageLimit: dataLimit, externalRequests: external.length, cspViolations: violations.length, scriptExecuted: false };
}

const modules = new Map([
  ["obsidian", strictHost],
  ["pdfjs", fakePdf + "\nexport function registerPdfWorkerApp() {}\n"],
  ["node-stub", "export const request = () => { throw new Error('Unexpected host I/O'); }; export const createHash = request; export const randomBytes = request;"],
]);
const bundle = await build({
  stdin: {
    contents: `
      import { MarkdownRenderer, Plugin, TFile, sanitizeHTMLToDom, sanitizerCalls } from "obsidian";
      import { Store } from "./src/model/store";
      import { isRasterImageData } from "./src/documents/content";
      import { markdownSnapshot } from "./src/documents/markdown";
      import { DocumentReaderView } from "./src/documents/documentReader";
      import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
      const images = ${JSON.stringify(images)}, blocked = ${JSON.stringify(blocked)}, dataImage = ${JSON.stringify(dataImage)};
      (${verify.toString()})().then(result => { window.fb701 = { result }; },
        error => { window.fb701 = { error: error.stack }; });
    `,
    resolveDir: fileURLToPath(root),
  },
  bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
  plugins: [{
    name: "fb7-01-synthetic-host",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
      builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: "pdfjs", namespace: "fixture" }));
      builder.onResolve({ filter: /^(?:crypto|https?)$/ }, () => ({ path: "node-stub", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        contents: modules.get(path), loader: "ts", resolveDir: fileURLToPath(root),
      }));
    },
  }],
});
const assets = new Map([
  ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures,.test-item-view,.view-content{margin:0;height:100%}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].text]],
  ["/pixel.png", ["image/png", Buffer.from(png, "base64")]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": asset[0],
    // 夹具允许行内事件执行，确保事件哨兵能捕获净化回归。
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; script-src-attr 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: app: capacitor:",
  }).end(asset[1]);
});
const browser = (...args) => runBrowser("marginstudy-fb7-01-" + process.pid, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("set", "viewport", "1280", "900");
  await browser("wait", "--fn", "Boolean(window.fb701)");
  const { result, error } = JSON.parse((await browser("eval", "window.fb701")).stdout);
  assert.equal(error, undefined, error);
  assert.equal(result.cases.length, 4);
  console.log("PASS FB7-01 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
