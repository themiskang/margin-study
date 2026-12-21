/**
 * [INPUT]: 生产 Store、卡片与复习组件、离线导出引擎、合成 Obsidian 和内存 Vault。
 * [OUTPUT]: 浏览器交互结果及逐文件 PDF / OOXML 校验。
 * [POS]: FB18-05 公开验收，无私有文件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const source = String.raw`
import { notices } from "obsidian";
import { PDFDocument } from "pdf-lib";
import { unzipSync, strFromU8 } from "fflate";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { CardBoardRenderer } from "./src/board/cardBoardRenderer";
import { DocumentNavigation } from "./src/workspace/documentNavigation";
import { renderCardList } from "./src/cards/cardView";
import { openReviewDecks } from "./src/review/decks";
import { exportMindmapNodes } from "./src/export/mindmapExport";

HTMLElement.prototype.empty = function() { this.replaceChildren(); };
const errors = [], results = [], writes = new Map(), sidecars = new Map();
window.addEventListener("error", e => errors.push(e.message));
window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));
const app = { vault: {
  getName: () => "FB18-05", configDir: ".obsidian", getFiles: () => [], getAbstractFileByPath: () => null,
  adapter: { exists: async path => writes.has(path) || sidecars.has(path), mkdir: async () => {},
    write: async (path, data) => sidecars.set(path, data), read: async path => sidecars.get(path) },
  async createBinary(path, data) {
    if (writes.has(path)) throw Error("重复写入 " + path);
    writes.set(path, new Uint8Array(data));
    return { path };
  },
} };
let disk = { settings: { backupEnabled: false } };
const store = new Store({ app, loadData: async () => structuredClone(disk), saveData: async data => { disk = structuredClone(data); } });
const reader = { getFilePath: () => "课本.pdf" };
const plugin = { store, app, viewEvents: {}, activeReader: reader, refreshMindmap() {}, refreshSidebar() {} };
const find = (selector, parent = document) => parent.querySelector(selector);
const expect = (ok, message) => { if (!ok) throw Error(message + " " + JSON.stringify({ errors, notices })); };
const wait = async (test, message) => {
  const until = performance.now() + 5000;
  while (!test()) {
    expect(!errors.length && performance.now() < until, message);
    await new Promise(resolve => setTimeout(resolve, 16));
  }
};
const button = (parent, text) => {
  const control = [...parent.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === text || b.textContent === text);
  expect(control && control.getClientRects().length, "找不到可见按钮 " + text);
  return control;
};
const click = (parent, text) => {
  const control = button(parent, text);
  expect(!control.disabled, "按钮不可用 " + text);
  control.scrollIntoView({ block: "nearest", inline: "nearest" });
  control.click();
};
const titles = ["甲摘录", "乙摘录", "丙摘录", "其他笔记本", "新建甲", "新建乙", "导航新建"];
async function verifyExport(parent, format, expected, direct = false) {
  const before = writes.size;
  click(parent, direct ? (format === "pdf" ? "PDF 文档" : "Word (.docx)") : (format === "pdf" ? "导出 PDF" : "导出 Word"));
  if (!direct) {
    const dialog = [...document.querySelectorAll(".ms-modal")].at(-1);
    expect(find("select", dialog)?.value === format, "错误的默认格式 " + format);
    click(dialog, "导出");
  }
  await wait(() => writes.size > before, "没有写入 " + format);
  const [path, bytes] = [...writes].at(-1);
  expect(writes.size === before + 1 && path.endsWith("." + format), "文件名或写入次数错误");
  if (format === "pdf") {
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount() > 0 && pdf.getPage(0).getWidth() > 0, "PDF 页面无效");
  } else {
    const files = unzipSync(bytes);
    const xml = new DOMParser().parseFromString(strFromU8(files["word/document.xml"]), "application/xml");
    expect(files["[Content_Types].xml"] && files["_rels/.rels"] && !find("parsererror", xml), "Word 文件损坏");
    const text = xml.documentElement.textContent;
    for (const name of titles) {
      expect(text.split(name).length - 1 === Number(expected.includes(name)), "Word 选区错误 " + name + " " + text);
    }
  }
  expect(notices.at(-1)?.includes("已导出 " + expected.length + " 张卡片"), "导出计数错误");
  results.push({ path, bytes: bytes.length, count: expected.length });
}
const both = async (parent, expected) => {
  await verifyExport(parent, "pdf", expected);
  await verifyExport(parent, "docx", expected);
};
const create = (parent, front) => {
  click(parent, "新建卡片");
  const input = find(".ms-native-card-excerpt");
  expect(input, "未打开编辑器");
  input.value = front;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  click(find(".ms-native-card-editor"), "保存");
  expect(store.cardsForStudySet().some(c => c.front === front && c.docPath === reader.getFilePath()), "保存后未加入文档和学习集");
};
const review = async (parent, text, ids) => {
  click(parent, text);
  await wait(() => find("[data-browse-card]"), "复习未开始");
  const modal = find(".ms-review-browser");
  expect(ids.includes(find("[data-browse-card]").dataset.browseCard) &&
    find(".ms-review-identity", modal).textContent.includes("1 / " + ids.length), "复习范围错误");
  click(modal, "关闭浏览");
};

async function run() {
  await store.load();
  const set = store.createStudySet("示范学习集");
  const canvasId = store.activeCanvasId;
  const deck = store.createReviewDeck("本课", set.id);
  for (const [i, id] of ["a", "b", "c", "other"].entries()) {
    store.addCard({ id, docPath: reader.getFilePath(), documentNotebookId: i === 3 ? "other" : "default",
      type: "excerpt", front: titles[i], back: "笔记", tags: [], links: [], createdAt: new Date().toISOString() });
    store.addNode({ id, cardId: id, canvasId, title: titles[i], x: 20 + 300 * i, y: 30, parentId: null, collapsed: false });
  }
  store.addNode({ id: "copy", cardId: "a", canvasId, title: "引用", x: 20, y: 300, parentId: null, collapsed: false });
  await store.flush();
  const view = new StudyWorkspaceView({ app }, plugin);
  const host = view.contentEl;
  host.className = "ms-workspace-auxiliary";
  view.auxiliary = host;
  for (const nativeChrome of [true, false]) {
    const board = new CardBoardRenderer(plugin, { nativeChrome });
    board.mount(host);
    create(host, nativeChrome ? "新建甲" : "新建乙");
    click(host, nativeChrome ? "选择看板卡片" : "多选看板卡片");
    const bar = find(".ms-board-actions", host);
    for (const text of ["加入复习", "开始复习", "导出 PDF", "导出 Word"]) expect(button(bar, text).disabled, "空选择 " + text);
    find('[data-card-id="a"]', host).click();
    find('[data-card-id="b"]', host).click();
    click(bar, "加入复习");
    expect(deck.cardIds.length === 2 && ["a","b"].every(id => deck.cardIds.includes(id)), "入组范围错误");
    await review(bar, "开始复习", ["a", "b"]);
    await both(bar, titles.slice(0, 2));
    click(host, nativeChrome ? "选择看板卡片" : "多选看板卡片");
    await review(host, "复习卡片", ["a","b"]);
    board.dispose();
  }
  store.enqueueReviewInDeck(["c"], deck.id);
  view.state.auxiliary = "review";
  view.drawAuxiliary();
  const select = () => click(host, "选择复习卡片");
  const batch = () => find(".ms-board-actions", host);
  expect(!batch(), "未选择时批量栏不应出现");
  select();
  expect(button(host, "选择复习卡片").getAttribute("aria-pressed") === "true" && button(batch(),"导出 PDF").disabled, "选择开关错误");
  const row = find('[data-review-card="b"]');
  row.click();
  expect(row.matches('.is-selected[aria-selected="true"]') && find("input", row).checked && batch().textContent.includes("已选 1 张"), "选择反馈错误");
  await review(batch(), "开始复习", ["b"]);
  await both(batch(), ["乙摘录"]);
  click(batch(), "全选");
  expect(batch().textContent.includes("已选 3 张"), "复习全选错误");
  click(batch(), "清空");
  expect(button(batch(), "开始复习").disabled, "清空后仍能复习");
  find("input", row).click();
  select();
  expect(!batch() && !find(".is-selected", host), "退出选择未清空");
  select();
  expect(batch().textContent.includes("已选 0 张"), "重新进入计数错误");
  click(host, "复习卡片排序");
  const search = find(".ms-native-deck-search");
  search.value = "乙摘录";
  search.dispatchEvent(new Event("input"));
  click(batch(), "全选");
  expect(batch().textContent.includes("已选 1 张") && find('[data-review-card="b"] input').checked, "筛选后全选越界");
  view.state.auxiliary = "none";
  view.drawAuxiliary();

  view.state.auxiliary = "review";
  view.drawAuxiliary();
  expect(!batch() && !find(".is-selected", host), "切换面板未重置");
  view.state.auxiliary = "none";
  view.drawAuxiliary();
  renderCardList(host, plugin);
  click(host, "批量");
  const bar = find(".ms-batchbar");
  expect(button(bar, "导出 Word").disabled, "列表空选择");
  find('[data-card-id="c"] .ms-card-chk', host).click();
  expect(bar.textContent.includes("已选 1"), "列表计数没有刷新");
  await both(bar, ["丙摘录"]);
  click(bar, "全选");
  expect(bar.textContent.includes("已选 6") && host.querySelectorAll(".ms-card-chk:checked").length === 6, "列表全选错误");
  host.replaceChildren();

  const nav = new DocumentNavigation(plugin, reader, "cards", () => {});
  host.append(nav.element);
  await wait(() => find(".ms-document-source-card"), "未显示文档卡片");
  const actions = () => find(".ms-document-card-actions");
  create(actions(), "导航新建");
  await wait(() => host.querySelectorAll(".ms-document-source-card").length === 6, "导航未更新");
  await review(actions(), "复习", ["a", "b", "c"]);
  await both(actions(), titles.filter(t => t !== "其他笔记本"));
  const menu = () => {
    find('[data-card-id="c"]', host).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return find("#test-menu");
  };
  store.removeCardsFromReviewDeck(["c"], deck.id);
  click(menu(), "加入复习");
  expect(deck.cardIds.includes("c"), "右键入组失败");
  await verifyExport(menu(), "pdf", ["丙摘录"]);
  await verifyExport(menu(), "docx", ["丙摘录"]);
  nav.dispose();

  openReviewDecks(plugin);
  const modal = find(".ms-deck-modal");
  find("summary", modal).click();
  find('[data-deck-member="b"] input', modal).click();
  await both(modal, ["乙摘录"]);
  find('[data-deck-member="b"] input', modal).click();
  await verifyExport(modal, "docx", titles.slice(0, 3));
  find('[data-deck-member="b"] input', modal).click();
  const nextDeck = store.createReviewDeck("另一组");
  store.enqueueReviewInDeck(["a"], nextDeck.id);
  await store.flush();
  const picker = find("select", modal);
  picker.value = nextDeck.id;
  picker.dispatchEvent(new Event("change"));
  expect(!find(".ms-deck-member input:checked", modal), "换组保留旧勾选");
  await verifyExport(modal, "docx", ["甲摘录"]);
  click(modal, "关闭");
  for (const [kind, ids, expected] of [["branch", ["a", "b", "copy"], titles.slice(0,2)], ["card", ["c"], ["丙摘录"]]]) {
    for (const format of ["pdf", "docx"]) {
      await exportMindmapNodes(plugin, ids, kind);
      await verifyExport(find(".ms-modal"), format, expected, true);
    }
  }
  await store.flush();
  expect(!errors.length, "浏览器异常");
  return results;
}
run().then(files => window.report = { files }).catch(error => window.report = { error: String(error.stack || error), errors, notices });
`;
const host = await readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8");
const bundle = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(root), sourcefile: "cards-review-selection-fixture.ts", loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "isolated-host", setup(builder) {
    builder.onResolve({ filter: /^(obsidian|http|crypto)$/ }, args => ({ path: args.path, namespace: "isolated-host" }));
    builder.onLoad({ filter: /.*/, namespace: "isolated-host" }, ({ path }) => ({
      contents: path === "obsidian" ? host : "export function createServer() {} export function randomBytes() {}",
      loader: "ts", resolveDir: fileURLToPath(root),
    }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
    <style>body{margin:0}.test-item-view{height:100dvh;display:flex;flex-direction:column}
    .test-item-view>.ms-workspace-auxiliary{height:100%;overflow:auto;width:320px}#test-menu{position:fixed;inset:46px auto auto 0;z-index:5000;display:grid}</style>
    <body class="theme-light"><main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/styles.css", ["text/css", await readFile(new URL("styles.css", root))]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
const browser = (...args) => runBrowser(`marginstudy-cards-review-selection-${process.pid}`, ...args);
const evaluate = async script => JSON.parse((await browser("eval", script)).stdout);
const wait = script => browser("wait", "--fn", script);
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await wait("Boolean(window.report)");
  const report = await evaluate("window.report");
  assert.ok(!report.error, JSON.stringify(report));
  assert.equal(report.files.length, 20);
  console.log(JSON.stringify(report.files));
  console.log("5/5 卡片与复习入口通过，20 个 PDF / Word 文件已验证");
} finally {
  await browser("close").catch(() => {});
  server.close();
}
