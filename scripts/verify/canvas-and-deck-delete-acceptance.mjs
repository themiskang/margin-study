/**
 * [INPUT]: 依赖 Store、删除入口、合成 Obsidian 宿主与 Chromium。
 * [OUTPUT]: 验证删除、取消、撤销、重做与保存重载。
 * [POS]: 公开验收使用内存资料库，无私有夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const fixture = String.raw`
import { Store } from "./src/model/store";
import { mergePreservingVersions } from "./src/model/conflicts";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { renderStudyControls } from "./src/study/studyControls";

const createdAt = "2026-01-02T03:04:05.000Z";
const node = (id, canvasId, parentId = null) => ({ id, canvasId, parentId, title: id, x: 20, y: 20, collapsed: false });
const fixed = canvasId => ({ id: "fixed-" + canvasId, name: canvasId, kind: "canvas", canvasId, viewport: { x: 0, y: 0, scale: 1 } });
const card = { id: "card", type: "flashcard", title: "源卡片", docPath: "", front: "问题", back: "答案", links: [], tags: [], createdAt };
const from = (id, name, lastVisitedAt, studySetId = "study") => ({ id, name, studySetId, createdAt, lastVisitedAt });
const data = {
  cards: [card], nodes: [{ ...node("root", "a"), cardId: "card" }, node("child", "a", "root"), node("unfiled"), node("other", "other")],
  edges: [{ from: "root", to: "child", label: "测试连线" }], srs: {}, reviewPending: [], reviewLogs: [],
  studySets: [
    { id: "study", name: "保留学习集", docPaths: [], createdAt, fixedViews: [fixed("a"), fixed("b")], excerptDestination: { mode: "fixed", canvasId: "a", nodeId: "root" } },
    { id: "other-study", name: "待删除学习集", docPaths: [], createdAt },
  ],
  canvases: [from("a", "脑图 A", "2026-01-09"), from("b", "脑图 B", "2026-01-07"), from("c", "脑图 C", "2026-01-08"), from("other", "其他脑图", "2026-01-10", "other-study")],
  activeStudySetId: "study", activeCanvasId: "a",
};
const ids = items => items.map(item => item.id);
function equal(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(message + " · expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

async function memoryStore(seed = data) {
  let disk = structuredClone(seed);
  const files = new Map();
  const adapter = {
    exists: async path => files.has(path),
    mkdir: async path => files.set(path, ""),
    read: async path => files.get(path),
    write: async (path, content) => files.set(path, content),
    remove: async path => files.delete(path),
    list: async () => ({ files: [...files.keys()], folders: [] }),
  };
  const app = {
    vault: { configDir: ".obsidian", adapter, getFiles: () => [], getAbstractFileByPath: () => null },
  };
  const host = {
    app,
    loadData: async () => structuredClone(disk),
    saveData: async value => { disk = structuredClone(value); },
  };
  const open = async () => {
    const store = new Store(host);
    await store.load();
    return store;
  };
  return { app, store: await open(), open, saved: () => structuredClone(disk) };
}

async function checkCanvas() {
  const { store, open } = await memoryStore();
  const annotations = [{ id: "annotation", type: "region", rects: [], cardId: "card" }];
  await store.saveAnnotationsNow("doc.pdf", structuredClone(annotations));
  const original = structuredClone(store.studySets[0]);
  equal(store.deleteCanvas("missing"), false, "找不到脑图时返回 false");
  equal(store.getLibraryHistoryState().canUndo, false, "查找失败不产生撤销记录");
  equal(store.deleteCanvas("a"), true, "删除活动脑图");
  equal(ids(store.canvases), ["b", "c", "other"], "其他学习集脑图保留");
  equal(ids(store.nodes), ["unfiled", "other"], "仅移除目标脑图节点");
  equal(store.edges, [], "移除目标脑图连线");
  equal(store.cards, [card], "保留源卡片");
  equal(ids(store.studySets[0].fixedViews), ["fixed-b"], "仅清理目标脑图的固定视图");
  equal(store.studySets[0].excerptDestination, undefined, "清理摘录去向");
  equal(store.activeCanvasId, "c", "切换到同学习集最近访问的脑图");
  equal(store.undoLibraryChange(), true, "撤销脑图删除");
  equal(store.activeCanvasId, "a", "撤销恢复活动脑图");
  equal(store.studySets[0], original, "恢复固定视图与摘录去向");
  equal(ids(store.nodes), ["root", "child", "unfiled", "other"], "恢复脑图节点");
  equal(store.edges, data.edges, "恢复脑图连线");
  equal(store.redoLibraryChange(), true, "重做脑图删除");
  equal(store.activeCanvasId, "c", "重做恢复替代脑图");
  await store.flush();
  const reloaded = await open();
  equal(ids(reloaded.canvases), ["b", "c", "other"], "重载后目标脑图仍已删除");
  equal(reloaded.activeCanvasId, "c", "重载保留替代脑图");
  equal(await reloaded.loadAnnotations("doc.pdf"), annotations, "重载保留文档批注");
  reloaded.deleteCanvas("b");
  equal(reloaded.deleteCanvas("c"), true, "删除最后一张脑图");
  const expectEmpty = target => {
    equal(target.activeStudySetId, "study", "保留当前学习集");
    equal(target.activeCanvasId, undefined, "清空活动脑图");
    equal(target.getScopedNodes(), [], "空脑图不会显示未归档节点");
    equal(ids(target.nodes), ["unfiled", "other"], "未归档节点和其他脑图节点保留");
  };
  expectEmpty(reloaded);
  equal(reloaded.undoLibraryChange(), true, "撤销最后一张脑图的删除");
  equal(reloaded.activeCanvasId, "c", "恢复最后一张脑图为活动脑图");
  equal(reloaded.redoLibraryChange(), true, "重做最后一张脑图的删除");
  expectEmpty(reloaded);
  await reloaded.flush();
  expectEmpty(await open());
  return true;
}

async function checkDeck() {
  const { store, open, saved } = await memoryStore();
  const now = new Date(createdAt);
  const keep = store.createReviewDeck("保留卡组");
  const target = store.createReviewDeck("待删卡组", "study");
  store.setStudySetPracticeSettings("study", { deckId: target.id, tags: ["保留筛选"] });
  store.enqueueReviewInDeck(["card"], keep.id, "b", now);
  const [entry] = store.enqueueReviewInDeck(["card"], target.id, "a", now);
  store.gradeCard("card", 1, { questionId: entry.questionId, deckId: target.id, scopeId: "a", now });
  const history = structuredClone({ srs: store.srs, reviewLogs: store.reviewLogs });
  const pending = structuredClone(store.reviewPending.find(row => row.deckId === target.id));
  const keptPending = structuredClone(store.reviewPending.find(row => row.deckId === keep.id));
  const savedDeck = structuredClone(store.getReviewDeck(target.id));
  const savedCard = structuredClone(store.getCard("card"));
  equal(store.deleteReviewDeck("missing"), false, "找不到卡组时返回 false");
  equal(store.deleteReviewDeck(target.id), true, "删除活动卡组");
  function expectDeleted(value) {
    equal(ids(value.reviewDecks), [keep.id], "保留另一卡组");
    equal(value.reviewPending, [keptPending], "只移除被删卡组的待复习队列");
    equal(value.activeReviewDeckId, keep.id, "切换活动卡组");
    equal(value.reviewDeckForStudySet("study"), undefined, "解除学习集的卡组绑定");
    equal(value.studySets[0].practiceSettings, { tags: ["保留筛选"] }, "解除练习卡组绑定并保留筛选");
    equal(value.getCard("card"), savedCard, "保留源卡片");
    equal({ srs: value.srs, reviewLogs: value.reviewLogs }, history, "保留复习进度与历史");
  }
  expectDeleted(store);
  equal(store.undoLibraryChange(), true, "撤销卡组删除");
  equal(store.getReviewDeck(target.id), savedDeck, "恢复卡组完整成员");
  equal(store.reviewPending.find(row => row.deckId === target.id), pending, "恢复待复习队列");
  equal(store.reviewDeckForStudySet("study")?.id, target.id, "恢复学习集的卡组绑定");
  equal(store.studySets[0].practiceSettings.deckId, target.id, "恢复练习卡组绑定");
  equal(store.activeReviewDeckId, target.id, "恢复活动卡组");
  equal(store.redoLibraryChange(), true, "重做卡组删除");
  expectDeleted(store);
  await store.flush();
  expectDeleted(await open());

  const { store: legacy, open: reopenLegacy, saved: savedLegacy } = await memoryStore({
    ...saved(), reviewDecks: undefined, activeReviewDeckId: undefined,
    reviewPending: [{ id: "legacy", cardId: "card", questionId: "card", queuedAt: createdAt, due: createdAt }],
  });
  equal(ids(legacy.reviewDecks), ["review-legacy-unscoped"], "加载旧版兼容卡组");
  equal(legacy.deleteReviewDeck("review-legacy-unscoped"), true, "删除旧版兼容卡组");
  equal(legacy.reviewPending, [], "移除无卡组 ID 的旧队列");
  await legacy.flush();
  const persisted = savedLegacy(), restored = await reopenLegacy();
  equal(persisted.reviewDecks, [], "落盘保留空数组");
  equal(restored.reviewDecks, [], "重载不复活兼容卡组");
  equal(restored.activeReviewDeckId, undefined, "清空活动卡组");
  const merged = mergePreservingVersions(persisted, persisted);
  equal(merged.reviewDecks, [], "两侧显式空数组合并后仍为空");
  equal(merged.reviewPending, [], "合并不会从旧进度重建待复习队列");
  equal(merged.reviewLogs, history.reviewLogs, "合并保留复习历史");
  return true;
}

async function mountWorkspace() {
  const { app, store } = await memoryStore();
  store.createReviewDeck("主页卡组");
  store.createReviewDeck("菜单卡组");
  store.createReviewDeck("管理卡组", "study");
  const off = () => ({ off() {} });
  app.vault.on = off;
  app.workspace = {
    on: off, offref() {}, getLeavesOfType: () => [], getActiveViewOfType: () => null,
    getMostRecentLeaf: () => null, getLeaf: () => ({ setViewState: async () => {} }),
    onLayoutReady: callback => callback(), requestSaveLayout() {}, activeLeaf: null, rootSplit: {},
    leftSplit: { collapsed: false }, rightSplit: { collapsed: false },
  };
  app.metadataCache = { getFirstLinkpathDest: () => null };
  const sidebar = document.querySelector("#sidebar");
  const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
  const plugin = {
    app, store, settings: store.settings, viewEvents: {}, activeReader: null,
    refreshSidebar: () => renderStudyControls(sidebar, plugin, () => {
      plugin.refreshSidebar();
      view.refresh(true);
    }),
  };
  const view = new StudyWorkspaceView(leaf, plugin);
  leaf.view = view;
  view.load();
  await view.setState({ tabs: [], reader: false, mindmap: true, library: true, auxiliary: "none" });
  await view.onOpen();
  plugin.refreshSidebar();
  view.showStudyHome();
  window.ui = {
    snapshot: () => structuredClone({
      cards: store.cards, nodes: store.nodes, edges: store.edges, sets: store.studySets, canvases: store.canvases,
      decks: store.reviewDecks, pending: store.reviewPending, logs: store.reviewLogs, srs: store.srs,
      history: store.getLibraryHistoryState(),
      activeCanvasId: store.activeCanvasId, activeStudySetId: store.activeStudySetId, activeReviewDeckId: store.activeReviewDeckId,
    }),
    refreshSidebar: plugin.refreshSidebar,
    showHome: () => view.showStudyHome(),
  };
  return true;
}

Object.assign(window, { checkCanvas, checkDeck, mountWorkspace, ready: true });
`;

const obsidian = (await readFile(new URL("../../src/workspace/obsidian-fixture.txt", import.meta.url), "utf8")).replaceAll("__PROJECT__", project);
const pdf = await readFile(join(project, "src/documents/acceptance-fixtures/fakePdf.txt"), "utf8");
const mammoth = await readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8");
const stubs = {
  obsidian,
  crypto: "export function createHash(){ throw new Error('Node hashing is outside the deletion fixture'); } export function randomBytes(){ throw new Error('Node random bytes are outside the deletion fixture'); }",
  network: "export function request(){ throw new Error('Network is disabled in the deletion fixture'); }",
  pdf: pdf + "\nexport async function initPdfWorker() {}",
  mammoth,
};
const { outputFiles } = await build({
  stdin: { contents: fixture, resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
  plugins: [{
    name: "synthetic-obsidian-host",
    setup(builder) {
      const stub = path => ({ path, namespace: "fixture" });
      builder.onResolve({ filter: /^(?:obsidian|crypto|mammoth)$/ }, ({ path }) => stub(path));
      builder.onResolve({ filter: /^(?:http|https)$/ }, () => stub("network"));
      builder.onResolve({ filter: /\/pdfjs$/ }, () => stub("pdf"));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: stubs[path], loader: "ts" }));
    },
  }],
});

const styles = await readFile(join(project, "styles.css"));
const server = createServer((req, res) => {
  if (req.url === "/fixture.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(outputFiles[0].contents);
  }
  if (req.url === "/styles.css") {
    res.setHeader("Content-Type", "text/css");
    return res.end(styles);
  }
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(`<!doctype html><meta charset="utf-8"><title>MarginStudy 删除验收</title>
      <link rel="stylesheet" href="/styles.css">
      <style>
        body{margin:0;--background-primary:white;--background-secondary:#f6f6f6;--text-normal:#222;--text-muted:#555}
        #fixtures{height:calc(100vh - 170px)}
        .test-item-view,.view-content{height:100%}
        #test-menu{position:fixed;top:25%;left:30%;z-index:950;background:white}
        #test-menu button{display:block}
      </style>
      <main id="fixtures"></main><aside id="sidebar"></aside>
      <script type="module" src="/fixture.js"></script>`);
  }
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const session = "marginstudy-canvas-and-deck-delete-" + process.pid;
const browser = (...args) => runBrowser(session, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const click = selector => browser("click", selector);
const snapshot = () => evaluate("window.ui.snapshot()");
const exists = selector => evaluate("!!document.querySelector(" + JSON.stringify(selector) + ")");
const modal = "body > .ms-modal-bg:not(:has(~ .ms-modal-bg)) > .ms-modal";
const named = (label, scope = "") => scope + "button[aria-label=" + JSON.stringify(label) + "]";

async function clickMenu(text) {
  const index = await evaluate("Array.from(document.querySelectorAll('#test-menu > button')).findIndex(button => button.textContent === " + JSON.stringify(text) + ")");
  assert.ok(index >= 0, "菜单缺少「" + text + "」");
  await click("#test-menu > button:nth-child(" + (index + 1) + ")");
}

async function rightClick(selector) {
  const { x, y } = await evaluate("(() => { const r = document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({ type, x, y, button: "right", clickCount: 1 }));
  }
}

async function checkConfirm(open, title, label, message) {
  const action = button => modal + " .ms-modal-actions > button:" + button + "-child";
  const text = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ")?.textContent ?? null");
  const openConfirm = async before => {
    await open();
    assert.equal(await text(modal + " > h3"), title);
    assert.equal(await text(action("last")), label);
    if (message) assert.match(await text(modal + " > p"), message);
    assert.deepEqual(await snapshot(), before, "打开确认框不修改资料库");
  };
  const before = await snapshot();
  await openConfirm(before);
  assert.equal(await text(action("first")), "取消");
  await click(action("first"));
  assert.deepEqual(await snapshot(), before, title + "取消后资料库与撤销记录零变更");
  await openConfirm(before);
  await click(action("last"));
  assert.notEqual(await text(modal + " > h3"), title);
  const after = await snapshot();
  assert.equal(after.history.revision, before.history.revision + 1, "确认只产生一次可撤销编辑");
  assert.deepEqual(after.cards, before.cards, "确认保留源卡片");
  return after;
}

async function checkWorkspace() {
  const homeStudy = named("删除学习集：待删除学习集", ".ms-study-home-screen ");
  assert.equal(await evaluate("document.querySelector(" + JSON.stringify(homeStudy) + ")?.dataset.nativeIcon"), "trash-2");
  let after = await checkConfirm(() => click(homeStudy), "删除学习集", "删除学习集");
  assert.deepEqual(after.sets.map(set => set.id), ["study"]);
  assert.equal(after.canvases.some(canvas => canvas.id === "other"), false);
  console.log("PASS Chromium 主页学习集删除入口");

  after = await checkConfirm(async () => {
    await rightClick(named("打开脑图：脑图 B"));
    assert.equal(await evaluate("Array.from(document.querySelectorAll('#test-menu button')).some(button => button.textContent === '重命名脑图…')"), true);
    await clickMenu("删除脑图…");
  }, "删除脑图", "删除脑图");
  assert.equal(after.canvases.some(canvas => canvas.id === "b"), false);
  assert.equal(await exists(named("打开脑图：脑图 B")), false);
  console.log("PASS Chromium 工作区脑图右键删除入口");

  await click(".ms-native-canvas-menu");
  await clickMenu("管理脑图");
  after = await checkConfirm(() => click(named("删除脑图：脑图 A")), "删除脑图", "删除脑图");
  assert.deepEqual(after.canvases.map(canvas => canvas.id), ["c"]);
  assert.equal(after.activeCanvasId, "c");
  await browser("wait", "--fn", `!!document.querySelector('.ms-workspace-canvas[aria-label="打开脑图：脑图 C"][aria-current="true"]')`);
  console.log("PASS Chromium 管理脑图显式删除入口");

  await evaluate("window.ui.refreshSidebar() ?? true");
  after = await checkConfirm(() => click('#sidebar button[aria-label="删脑图"]'), "删除脑图", "删除脑图", /暂时没有脑图/);
  assert.deepEqual(after.canvases, []);
  assert.deepEqual(after.nodes.map(node => node.id), ["unfiled"]);
  assert.equal(await exists(".ms-node"), false, "工作区不显示未归档节点");
  assert.equal(await exists('#sidebar button[aria-label="删脑图"]:disabled'), true);
  console.log("PASS Chromium 侧栏删除最后一张脑图");

  await evaluate("window.ui.showHome() ?? true");
  await click('[data-home-section-button="卡组"]');
  const homeDeck = named("删除卡组：主页卡组");
  assert.equal(await evaluate("document.querySelector(" + JSON.stringify(homeDeck) + ")?.previousElementSibling?.matches('button.ms-study-home-deck-item')"), true);
  after = await checkConfirm(() => click(homeDeck), "删除复习卡组", "删除卡组");
  assert.deepEqual(after.decks.map(deck => deck.name), ["菜单卡组", "管理卡组"]);
  assert.equal(await exists(homeDeck), false);

  after = await checkConfirm(async () => {
    await rightClick(named("打开卡组：菜单卡组"));
    await clickMenu("删除卡组…");
  }, "删除复习卡组", "删除卡组");
  assert.deepEqual(after.decks.map(deck => deck.name), ["管理卡组"]);
  console.log("PASS Chromium 主页复习卡组显式与右键删除入口");

  await click(named("管理首页卡组"));
  after = await checkConfirm(() => click(named("删除复习卡组", "[data-review-decks] ")), "删除复习卡组", "删除卡组");
  assert.deepEqual(after.decks, []);
  assert.equal(await exists("[data-review-decks] " + named("删除复习卡组")), false);
  await browser("press", "Escape");
  console.log("PASS Chromium 管理卡组显式删除入口");

  after = await checkConfirm(() => click(named("删除学习集", "#sidebar ")), "删除学习集", "删除学习集");
  assert.deepEqual(after.sets, []);
  console.log("PASS Chromium 侧栏学习集删除入口");
}

const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "fb5-01-"));
process.env.TMPDIR = temporary;
if (process.platform === "win32") process.env.TEMP = temporary;
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1440", "960");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "window.ready === true");
  assert.equal(await evaluate("window.checkCanvas()"), true);
  console.log("PASS Store 脑图删除、撤销重做与重载");
  assert.equal(await evaluate("window.checkDeck()"), true);
  console.log("PASS Store 卡组删除、撤销重做、旧版重载与冲突合并");
  assert.equal(await evaluate("window.mountWorkspace()"), true);
  await checkWorkspace();
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
