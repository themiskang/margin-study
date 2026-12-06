/**
 * [INPUT]: 依赖真实插件、阅读器、Store、生产样式和合成 Obsidian 宿主。
 * [OUTPUT]: 校验原生 Markdown 命令、菜单、页头、独立阅读器和阅读偏好。
 * [POS]: 使用公开夹具覆盖摘录入口到脑图、阅读器切换和设置重载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = path => readFile(new URL(path, new URL("../../", import.meta.url)), "utf8");
const [obsidian, fakePdf, styles] = await Promise.all([
  read("src/workspace/obsidian-fixture.txt"),
  read("src/documents/acceptance-fixtures/fakePdf.txt"),
  read("styles.css"),
]);

const source = `
import { Menu, TFile } from "obsidian";
import MarginStudyPlugin from "./src/main";
import { Store } from "./src/model/store";
import { ReaderView } from "./src/pdf/readerView";
import { WordReaderView } from "./src/word/wordReader";
import { DocumentReaderView } from "./src/documents/documentReader";
import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const events = new Map();
const emit = (type, ...args) => { for (const cb of events.get(type) ?? []) cb(...args); };
const on = (type, cb) => {
  const handlers = events.get(type) ?? new Set();
  handlers.add(cb);
  events.set(type, handlers);
  return { off: () => handlers.delete(cb) };
};
const note = new TFile("随记.md");
const pdf = new TFile("读本.pdf");
const docx = new TFile("读本.docx");
const html = new TFile("读本.html");
const files = new Map([note, pdf, docx, html].map(file => [file.path, file]));
const stored = new Map();
const text = "读本中的一段原文";
let selection = text;
let leaf;
const nativeHeader = document.createElement("header");
document.querySelector("#fixtures").append(nativeHeader);
const nativeView = {
  getViewType: () => "markdown", file: note, editor: { getSelection: () => selection },
  addAction(icon, title, action) {
    const button = document.createElement("button");
    button.dataset.icon = icon;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", action);
    nativeHeader.append(button);
    return button;
  },
};
const ready = [];
const app = {
  scope: {},
  vault: {
    configDir: ".obsidian", on, getFiles: () => [...files.values()],
    getAbstractFileByPath: path => files.get(path) ?? null,
    read: async file => file === note ? "# 随记\\n" + text : "<h1>读本</h1><p>" + text + "</p>",
    readBinary: async file => file === docx ? fixtureDocx("<h1>读本</h1><p>" + text + "</p>").buffer
      : new TextEncoder().encode(JSON.stringify({ name: file.path, pages: 1 })).buffer,
    adapter: {
      exists: async path => stored.has(path), read: async path => stored.get(path),
      write: async (path, value) => { stored.set(path, value); }, mkdir: async () => {},
      rename: async (from, to) => { stored.set(to, stored.get(from)); stored.delete(from); },
    },
  },
  workspace: {
    activeLeaf: null, on, onLayoutReady: cb => ready.push(cb),
    iterateAllLeaves: cb => cb(leaf), requestSaveLayout() {},
    getActiveFile() { return this.activeLeaf?.view.file ?? null; },
  },
};
const plugin = new MarginStudyPlugin(app);
plugin.manifest = { id: "margin-study" };
const opened = [];
plugin.openStudyWorkspace = async file => { opened.push(file.path); };
leaf = { app, view: nativeView, getViewState: () => ({state:{file: leaf.view.file?.path}}), updateHeader() {} };
app.workspace.activeLeaf = leaf;

function check(condition, message) {
  if (!condition) throw new Error(message);
}
function command(id) {
  const entry = plugin.commands.get(id);
  check(entry, "命令未注册 " + id);
  return entry;
}
const openTitle = "在学习工作区中打开";
const toggleTitle = "摘录自动进脑图";
const excerptTitle = "摘录选中内容到脑图";
const openButton = root => root.querySelector('[aria-label="' + openTitle + '"]');
const toggleButton = root => [...root.querySelectorAll("button")].find(button => button.title === toggleTitle ||
  button.getAttribute("aria-label") === toggleTitle);

async function verify() {
  await plugin.onload();
  const store = plugin.store;
  store.createStudySet("测试学习集", [note.path]);
  ready.forEach(callback => callback());
  emit("active-leaf-change", leaf);
  emit("layout-change");
  check(nativeHeader.children.length === 2, "原生页头入口重复或缺失");
  const markdownIcon = openButton(nativeHeader)?.dataset.icon;
  check(markdownIcon === "marginstudy-workspace", "原生页头未使用专属工作区图标");
  const open = command("open-active-in-study-workspace");
  const excerpt = command("excerpt-markdown-selection-to-mindmap");
  const toggle = command("toggle-auto-excerpt-to-mindmap");
  check(open.checkCallback(true) && excerpt.checkCallback(true), "Markdown 命令不可用");
  open.checkCallback(false);
  openButton(nativeHeader).click();
  check(opened.join() === [note.path, note.path].join(), "Markdown 入口打开了错误文件");
  toggle.callback();
  await Promise.resolve();
  check(!store.settings.autoNodeOnCard && toggleButton(nativeHeader).getAttribute("aria-pressed") === "false", "命令未关闭自动入图");
  toggleButton(nativeHeader).click();
  check(store.settings.autoNodeOnCard, "原生页头未开启自动入图");
  toggle.callback();
  excerpt.checkCallback(false);
  const card = store.cards[0];
  const node = store.nodes.find(item => item.cardId === card?.id);
  check(card?.docPath === note.path && card.front === text && node?.canvasId === store.activeCanvasId && node.parentId,
    "关闭自动入图后，显式摘录没有生成带来源的卡片与节点");
  check(store.undoLibraryChange() && !store.getCard(card.id) && !store.getNode(node.id), "单次撤销未移除卡片与节点");

  const menu = new Menu();
  emit("editor-menu", menu, nativeView.editor, { file: note });
  menu.showAtPosition();
  const items = [...document.querySelectorAll("#test-menu button")];
  check(items.map(item => item.textContent).join() === [excerptTitle, openTitle].join(), "Markdown 右键入口不完整");
  items[0].click();
  check(store.cards.some(item => item.docPath === note.path && item.front === text), "右键摘录没有提交卡片");
  selection = "  ";
  check(!excerpt.checkCallback(true), "空选区仍可执行摘录");
  const emptyMenu = new Menu();
  emit("editor-menu", emptyMenu, nativeView.editor, nativeView);
  emptyMenu.showAtPosition();
  const openItem = document.querySelector("#test-menu button");
  check(openItem?.textContent === openTitle && !openItem.nextElementSibling, "空选区右键菜单不正确");
  openItem.click();
  check(opened.at(-1) === note.path, "右键打开工作区未传入笔记");
  check(!plugin.isReaderFile(note), "Markdown 进入自动接管名单");

  for (const [View, file] of [[ReaderView, pdf], [WordReaderView, docx], [DocumentReaderView, html]]) {
    const reader = new View({ app, updateHeader() {} }, plugin);
    reader.setWorkspaceChrome(true);
    await reader.onOpen();
    await reader.setState({ filePath: file.path });
    const toolbar = reader.getReaderToolbar();
    check(!openButton(toolbar) && !toggleButton(toolbar), file.path + " 工作区模式出现独立按钮");
    reader.setWorkspaceChrome(false);
    const button = toggleButton(toolbar);
    check(openButton(toolbar)?.checkVisibility() && button?.checkVisibility(), file.path + " 独立模式缺少可见按钮");
    openButton(toolbar).click();
    check(opened.at(-1) === file.path, file.path + " 按钮未打开正确文件");
    const before = store.settings.autoNodeOnCard;
    button.click();
    await Promise.resolve();
    check(store.settings.autoNodeOnCard === !before && button.getAttribute("aria-pressed") === String(!before),
      file.path + " 切换按钮未同步状态");
    reader.setWorkspaceChrome(true);
    check(!openButton(toolbar) && !toggleButton(toolbar), file.path + " 切回工作区后按钮未移除");
    await reader.onClose();
    reader.containerEl.remove();
  }
  check(store.settings.autoNodeOnCard, "三种阅读器切换后应回到开启状态");

  store.settings.replaceNativeReader = true;
  const nativePdf = { app, view: { file: pdf, getViewType: () => "pdf" }, getViewState: () => ({ type: "pdf", state: {file: pdf.path} }),
    async setViewState(state) {
      this.view = plugin.views.get(state.type)(this);
      await this.view.onOpen();
      await this.view.setState(state.state);
    }, updateHeader() {} };
  const previousReader = plugin.activeReader;
  await plugin.replaceLeaf(nativePdf, pdf);
  check(plugin.activeReader === previousReader && nativePdf.view.getFilePath() === pdf.path, "接管后台页签错误改写活动阅读器");
  await nativePdf.view.onClose();
  nativePdf.view = { file: pdf, getViewType: () => "pdf" };
  app.workspace.activeLeaf = nativePdf;
  await plugin.replaceLeaf(nativePdf, pdf);
  check(plugin.activeReader === nativePdf.view, "接管当前页签后未同步 activeReader");
  check(open.checkCallback(false) && opened.at(-1) === pdf.path, "命令未解析独立阅读器的文件");
  await nativePdf.view.onClose();
  store.settings.replaceNativeReader = false;

  const workspace = plugin.views.get("margin-study-workspace")({ app, updateHeader() {} });
  const pane = document.createElement("div");
  workspace.contentEl.append(pane);
  workspace.popover = () => pane;
  workspace.openReadingPreferences("Excerpt");
  const autoNode = pane.querySelector('[aria-label="生成卡片自动进脑图"]');
  const autoConnect = pane.querySelector('[aria-label="摘录自动连到中心节点"]');
  check(autoNode?.checked && autoConnect?.checked, "偏好未读取开启状态或旧库默认值");
  autoNode.click();
  autoConnect.click();
  await Promise.resolve();
  check(store.settings.autoNodeOnCard === false && store.settings.excerptAutoConnect === false, "偏好控件未写入两个设置");
  check(toggleButton(nativeHeader).getAttribute("aria-pressed") === "false", "偏好变化未同步到原生页头");
  await store.flush();
  const restored = new Store(plugin);
  await restored.load();
  plugin.store = restored;
  pane.replaceChildren();
  workspace.openReadingPreferences("Excerpt");
  check(!pane.querySelector('[aria-label="生成卡片自动进脑图"]').checked &&
    !pane.querySelector('[aria-label="摘录自动连到中心节点"]').checked && restored.isFreeExcerptMode(),
    "重载后未恢复两个关闭状态或默认摘录落点");
  check(restored.cards.some(item => item.docPath === note.path && item.front === text), "重载后未恢复 Markdown 摘录");

  plugin.onunload();
  check(nativeHeader.children.length === 0, "卸载后原生页头入口仍在");
  return { markdown: "PASS", markdownIcon, standalone: ["PDF", "Word", "HTML"], activeReader: "PASS", preferencesReload: "PASS" };
}

verify().then(result => { window.fb304 = { result }; }).catch(error => { window.fb304 = { error: error.stack }; });
`;

const virtualModules = new Map([
  ["obsidian", obsidian],
  ["pdfjs", fakePdf + "\nexport function registerPdfWorkerApp() {}\n"],
  ["crypto", 'export const createHash = () => { throw new Error("unexpected crypto call"); }; export const randomBytes = () => { throw new Error("unexpected crypto call"); };'],
  ["network", 'export const request = () => { throw new Error("unexpected network call"); }; export const createServer = request;'],
]);
const bundle = await build({
  stdin: { contents: source, loader: "ts", resolveDir: root },
  bundle: true, format: "esm", platform: "browser", target: "chrome120", write: false,
  plugins: [{
    name: "fb3-04-public-host",
    setup(builder) {
      builder.onResolve({ filter: /^(obsidian|crypto)$/ }, ({ path }) => ({ path, namespace: "fixture" }));
      builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: "pdfjs", namespace: "fixture" }));
      builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "network", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        contents: virtualModules.get(path), loader: "ts", resolveDir: root,
      }));
    },
  }],
});
const resources = new Map([
  ["/", ["text/html", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].text]],
]);
const server = createServer((req, res) => {
  const asset = resources.get(req.url);
  if (!asset) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
const browser = (...args) => runBrowser(`marginstudy-fb3-04-${process.pid}`, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  await browser("wait", "--fn", "Boolean(window.fb304)");
  const { result, error } = JSON.parse((await browser("eval", "window.fb304")).stdout);
  assert.equal(error, undefined, error);
  assert.equal(result.markdown, "PASS");
  console.log("PASS FB3-04 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
