/**
 * [INPUT]: 依赖资料库纯模块、学习集工作区、Store、公开 Obsidian 夹具与生产样式源。
 * [OUTPUT]: 验证 D1–D5，并检查窄屏主页与浮窗的工具条和折展。
 * [POS]: 公开浏览器门禁通过真实资料库入口验证目录树与设置存取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";
import { loadRealObsidianAppCss } from "./obsidian-app-css.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const read = name => readFile(join(project, name), "utf8");
const { code } = await transform(await read("src/workspace/libraryTree.ts"), { loader: "ts", format: "esm" });
const { buildLibraryTree, collectFolderPaths, filterLibraryPaths } =
  await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

const tree = buildLibraryTree([
  "/根目录.md/", "///", "备考/乙资料.pdf", "备考/甲资料.pdf", "/备考//刑法/总则/专题/要点.pdf/",
  "备考/刑法/总则/专题/要点.pdf", "/单层/笔记.md", "阿法.pdf", "备考/案例/行文.md",
]);
assert.equal(tree.totalFiles, 7);
assert.deepEqual(tree.files, ["阿法.pdf", "根目录.md"]);
assert.deepEqual(tree.folders.map(({ name, depth, totalFiles }) => [name, depth, totalFiles]), [["备考", 0, 4], ["单层", 0, 1]]);
assert.deepEqual(tree.folders[0].files, ["备考/甲资料.pdf", "备考/乙资料.pdf"]);
assert.deepEqual(collectFolderPaths(tree), ["备考", "备考/案例", "备考/刑法", "备考/刑法/总则", "备考/刑法/总则/专题", "单层"]);
const deep = tree.folders[0].folders[1].folders[0].folders[0];
assert.deepEqual([deep.depth, deep.totalFiles, deep.files], [3, 1, ["备考/刑法/总则/专题/要点.pdf"]]);
assert.deepEqual(buildLibraryTree(["root.pdf"]), { folders: [], files: ["root.pdf"], totalFiles: 1 });
const candidates = ["法考/刑法/Alpha.PDF", "法考/Beta.md", "Alpha.pdf"];
assert.deepEqual(filterLibraryPaths(candidates, " PDF   法考 "), [candidates[0]]);
assert.deepEqual(filterLibraryPaths(candidates, "  "), candidates);
console.log("PASS D1 规范化、去重、拼音顺序、递归计数与多词筛选");

const nested = "法考/刑法/总则/Alpha.html";
const missing = "法考/刑法/总则/已移走.pdf";
const web = "网页/案例/指导.html";
const rootFile = "根目录文档.md";
const deepFile = "深层/二层/三层/四层/五层/六层/七层/八层/很长的文档标题.pdf";
const exclusions = [
  "MarginStudyBackups/库内.pdf", "_marginstudy-recovery/库内.pdf",
  "MarginStudyBackups/已登记.pdf", "_marginstudy-recovery/已登记.pdf",
];
const fixture = `
import { TFile } from "obsidian";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const files = new Map(${JSON.stringify([nested, web, rootFile, deepFile, ...exclusions.slice(0, 2),
  "法考/民法/Beta.md", ...Array.from({ length: 24 }, (_, i) => `工作/笔记-${i}.md`)])}
  .map(path => [path, new TFile(path)]));
const content = "<html><body><h1>Alpha 阅读正文</h1></body></html>";
const adapterFiles = new Map<string, string>();
const adapterFolders = new Set<string>();
let adapterWrites = 0;
const adapter = {
  exists: async (path: string) => adapterFiles.has(path) || adapterFolders.has(path),
  list: async () => ({ files: [...adapterFiles.keys()], folders: [...adapterFolders] }),
  mkdir: async (path: string) => { adapterWrites++; adapterFolders.add(path); },
  read: async (path: string) => adapterFiles.get(path),
  write: async (path: string, value: string) => { adapterWrites++; adapterFiles.set(path, value); },
  remove: async (path: string) => { adapterFiles.delete(path); },
};
const split = () => ({ collapsed: false, collapse() {}, expand() {} });
const app = {
  vault: {
    configDir: ".obsidian", adapter, getFiles: () => [...files.values()],
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    read: async () => content, readBinary: async () => new TextEncoder().encode(content).buffer,
    getResourcePath: (file: TFile) => "/" + encodeURIComponent(file.path),
    on: () => ({ off() {} }), offref() {},
  },
  metadataCache: { getFirstLinkpathDest: () => null },
  workspace: {
    on: () => ({ off() {} }), offref() {}, getLeavesOfType: () => [], getActiveViewOfType: () => null,
    activeLeaf: null, centerLeaf: null, rootSplit: {}, requestSaveLayout() {},
    leftSplit: split(), rightSplit: split(), revealLeaf: async () => {},
  },
  commands: { executeCommandById: () => true },
};
const record = (path: string, id: number) => ({
  id: "record-" + id, path, registeredAt: "2026-11-28T00:00:00Z",
  ...path === ${JSON.stringify(web)} ? { sourceUrl: "https://example.com/case" } : {},
});
let data = {
  schemaVersion: 3, settings: {},
  documents: ${JSON.stringify([web, missing, ...exclusions.slice(2)])}.map(record),
};
let saves = 0;
const host = { app, loadData: async () => structuredClone(data), saveData: async (value: typeof data) => {
  saves++;
  data = structuredClone(value);
} };
let view: StudyWorkspaceView;
let store: Store;
let plugin: any;
const home = () => document.querySelector(".ms-study-home") as HTMLElement;
const show = () => {
  view.showStudyHome();
  home().querySelector<HTMLButtonElement>('[data-home-section-button="资料库"]')?.click();
};
const api = {
  async setup(popover = false, ribbon = 0, theme = "light") {
    if (view) { await view.onClose(); view.unload(); }
    const fixtures = document.getElementById("fixtures")!;
    fixtures.replaceChildren();
    fixtures.style.marginLeft = ribbon + "px";
    fixtures.style.width = "calc(100% - " + ribbon + "px)";
    document.body.className = "theme-" + theme;
    store = new Store(host as any);
    await store.load();
    plugin = { app, store, settings: store.settings, viewEvents: {}, activeReader: null,
      refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
    const leaf: any = { app, view: null, updateHeader() {}, getRoot() { return {}; } };
    view = new StudyWorkspaceView(leaf, plugin);
    leaf.view = view;
    app.workspace.activeLeaf = leaf;
    plugin.studyWorkspace = view;
    view.load();
    await view.onOpen();
    if (popover) (view as any).openStudyMenu();
    else show();
    return true;
  },
  show,
  async persisted() {
    await store.flush();
    const loaded = new Store(host as any);
    await loaded.load();
    return { mode: loaded.settings.studyHomeLibraryView ?? null, saves, adapterWrites };
  },
  opened: () => plugin.activeReader?.getFilePath() ?? null,
};
(window as any).library = api;
`;

const modules = {
  obsidian: (await read("src/workspace/obsidian-fixture.txt")).replaceAll("__PROJECT__", project),
  pdfjs: (await read("src/documents/acceptance-fixtures/fakePdf.txt")) + "\nexport async function initPdfWorker() {}",
  mammoth: await read("src/documents/acceptance-fixtures/fakeMammoth.txt"),
  crypto: "export function createHash(){return {update(){return this},digest(){return '0'.repeat(64)}}} export function randomBytes(n){return {toString(){return '0'.repeat(n*2)}}}",
  http: "export function request(){throw Error('network unused')} export function createServer(){throw Error('server unused')}",
};
const [{ outputFiles }, { css: hostCss }, ...styles] = await Promise.all([
  build({
    stdin: { contents: fixture, loader: "ts", resolveDir: project },
    bundle: true, platform: "browser", format: "esm", write: false,
    plugins: [{
      name: "public-host-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^(?:obsidian|mammoth|crypto|https?)$|\/pdfjs$/ }, ({ path }) => ({
          path: path.endsWith("/pdfjs") ? "pdfjs" : path === "https" ? "http" : path, namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: modules[path], loader: "ts" }));
      },
    }],
  }),
  loadRealObsidianAppCss(),
  ...["base", "reader", "mindmap", "organize", "workspace"].map(name => read(`src/styles/styles-${name}.css`)),
]);
const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css">' +
  '<style>html,body{margin:0;height:100%}#fixtures,.test-item-view,.test-item-view>.view-content{height:100%}</style>' +
  '<main id="fixtures"></main><script type="module" src="/fixture.js"></script>';
const responses = new Map([
  ["/", ["text/html; charset=utf-8", html]],
  ["/style.css", ["text/css; charset=utf-8", [hostCss, ...styles].join("\n")]],
  ["/fixture.js", ["text/javascript; charset=utf-8", outputFiles[0].contents]],
]);
const server = createServer((req, res) => {
  const response = responses.get(req.url);
  if (!response) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "Content-Type": response[0] }).end(response[1]);
});
const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
process.env.TMPDIR = await mkdtemp(join(scratch, "library-folder-tree-"));
const browser = (...args) => runBrowser(`marginstudy-library-folder-tree-${process.pid}`, ...args);
const run = async expression => JSON.parse((await browser("eval", expression)).stdout);
const local = '[data-library-source="local"]';
const search = 'input[aria-label="筛选资料库文档"]';
const folder = path => `[data-library-folder="${path}"]`;
const doc = path => `[aria-label="打开资料：${path}"]`;
const element = selector => `document.querySelector(${JSON.stringify(selector)})`;
const fold = ".ms-study-home-lbar button:not([data-library-view])";
const click = selector => browser("click", selector);
const expanded = path => run(`${element(folder(path))}?.getAttribute("aria-expanded") ?? null`);

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("set", "viewport", "1280", "800");
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("wait", "--fn", "Boolean(window.library)");
  await run("library.setup()");
  assert.deepEqual(await run("library.persisted()"), { mode: null, saves: 0, adapterWrites: 0 });
  assert.equal(await run(`${element('[data-library-view="folder"]')}.getAttribute("aria-pressed")`), "true");
  assert.equal(await expanded("法考/刑法/总则"), "true");
  assert.deepEqual(await run(`Array.from(document.querySelectorAll("[data-library-source] > h4"), h => h.textContent)`),
    ["本地文档（29）", "网页来源（1）"]);
  assert.equal(await run(`${element(local + " " + doc(missing))}.disabled`), true);
  assert.equal(await run(`${element('[data-library-source="web"] ' + doc(web))}.querySelector(".ms-study-home-library-badge").textContent`), "网页");
  assert.equal(await run(`Boolean(${element(doc(rootFile))})`), true);
  for (const path of exclusions) assert.equal(await run(`Boolean(${element(doc(path))})`), false, path);

  const localList = element(local + " .ms-study-home-library-list");
  assert.equal(await run(`(() => {
    const list = ${localList};
    list.scrollTop = 86;
    ${element(folder("法考"))}.click();
    return ${localList}.scrollTop;
  })()`), 86);
  assert.equal(await expanded("法考"), "false");
  assert.equal(await expanded("工作"), "true");
  assert.equal(await run(`Boolean(${element(doc(nested))})`), false);
  await click(fold);
  assert.equal(await run(`${element(fold)}.textContent`), "全部展开");
  assert.equal(await run('document.querySelectorAll(".is-folder[aria-expanded=true]").length'), 0);
  await click(fold);
  assert.equal(await run(`${element(fold)}.textContent`), "全部折叠");
  assert.equal(await expanded("法考/刑法/总则"), "true");
  console.log("PASS D3 单目录和全局折展、兄弟目录与滚动位置");

  await click(folder("法考"));
  await click(search);
  await run(`Boolean(window.librarySearch = ${element(search)})`);
  for (const key of ["A", "l", "p", "h", "a"]) {
    await browser("press", key);
    assert.equal(await run(`document.activeElement === window.librarySearch && window.librarySearch === ${element(search)}`), true);
  }
  assert.equal(await expanded("法考/刑法/总则"), "true");
  assert.equal(await expanded("法考/民法"), null);
  await browser("fill", search, "总则 HTML");
  assert.deepEqual(await run(`Array.from(document.querySelectorAll('.ms-study-home-library-row[aria-label^="打开资料："]'), row => row.getAttribute("aria-label"))`),
    [`打开资料：${nested}`]);
  await browser("fill", search, "不存在的文档");
  assert.equal(await run(`${element(local + " .ms-study-home-empty-text")}.textContent`), "没有匹配的文档");
  assert.equal(await run(`${element(fold)}.hidden`), true);
  await browser("fill", search, "");
  assert.equal(await expanded("法考"), "false");
  assert.equal(await run(`document.activeElement === ${element(search)}`), true);
  await browser("fill", search, "法考");
  await browser("press", "Escape");
  assert.equal(await run("Boolean(document.querySelector('.ms-study-home'))"), false);
  await run("library.show() || true");
  assert.equal(await run(`${element(search)}.value`), "");
  console.log("PASS D4 逐键筛选、输入框恒定、临时展开、状态恢复与空结果");

  await click('[data-library-view="flat"]');
  assert.equal(await run("document.querySelectorAll('[data-library-folder]').length"), 0);
  assert.equal(await run(`${element(fold)}.hidden`), true);
  assert.equal(await run(`Boolean(${element(doc(nested))})`), true);
  const afterFlat = await run("library.persisted()");
  assert.equal(afterFlat.mode, "flat");
  assert.equal(afterFlat.saves, 1);
  await run("library.setup()");
  assert.equal(await run(`${element('[data-library-view="flat"]')}.getAttribute("aria-pressed")`), "true");
  await click('[data-library-view="folder"]');
  assert.equal((await run("library.persisted()")).mode, "folder");
  await run("library.setup()");
  assert.equal(await expanded("法考/刑法/总则"), "true");
  console.log("PASS D5 两种视图重载一致、旧库冷启零写盘");

  await browser("fill", search, "Alpha");
  await click(doc(nested));
  await browser("wait", "--fn", `library.opened() === ${JSON.stringify(nested)}`);
  assert.equal(await run("Boolean(document.querySelector('.ms-study-home'))"), false);
  await run("library.show() || true");
  assert.equal(await run(`${element(search)}.value`), "");
  console.log("PASS D2 默认展开、独立分组、缺失项、排除目录与嵌套文档打开");

  for (const [width, height, popover, ribbon, theme] of [
    [320, 568, false, 0, "light"], [380, 700, false, 0, "dark"],
    [320, 640, false, 43, "light"], [1280, 800, true, 0, "light"], [320, 640, true, 0, "dark"],
  ]) {
    await browser("set", "viewport", String(width), String(height));
    await run(`library.setup(${popover}, ${ribbon}, ${JSON.stringify(theme)})`);
    const layout = await run(`(() => {
      const home = document.querySelector(".ms-study-home");
      const grid = home.querySelector(".ms-study-home-library-grid");
      const bar = grid.firstElementChild;
      const row = ${element(doc(deepFile))};
      const nodes = [home, grid, bar, ...grid.querySelectorAll(".ms-study-home-library-list")];
      return {
        popover: !home.classList.contains("ms-study-home-screen"),
        overflow: Math.max(...nodes.map(node => node.scrollWidth - node.clientWidth)),
        toolbar: bar.className,
        nowrap: [...bar.querySelectorAll("button")].every(node => getComputedStyle(node).whiteSpace === "nowrap"),
        indent: row.style.getPropertyValue("--ms-d"),
        padding: getComputedStyle(row).paddingInlineStart,
        screenHeightFits: ${popover} || home.scrollHeight <= Math.round(innerHeight * 1.2),
      };
    })()`);
    assert.deepEqual(layout, { popover, overflow: 0, toolbar: "ms-study-home-lbar", nowrap: true, indent: "6", padding: "94px", screenHeightFits: true },
      `${width}×${height} ${theme}, ribbon=${ribbon}, popover=${popover}`);
    await browser("fill", search, "根目录");
    assert.equal(await run(`Boolean(${element(doc(rootFile))}) && ${element(fold)}.hidden`), true);
    await browser("fill", search, "Alpha");
    assert.equal(await expanded("法考/刑法/总则"), "true");
    await click(folder("法考"));
    assert.equal(await expanded("法考"), "false");
    console.log(`PASS ${width}×${height} ${theme} ${popover ? "浮窗" : "主页"} 左侧功能区 ${ribbon}px`);
  }
  console.log("PASS library-folder-tree: D1–D5，另含 5 组窄屏与浮窗检查");
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(process.env.TMPDIR, { recursive: true, force: true });
}
