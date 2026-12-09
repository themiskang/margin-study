/**
 * [INPUT]: 使用生产复习、看板、侧栏、脑图与 Store，装配公开合成资料库。
 * [OUTPUT]: 核对窗口指针操作、持久化、监听清理与行内批注编辑。
 * [POS]: 公开浏览器门禁。真实指针和按键驱动两种复习与两种卡片集合。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const host = await readFile(new URL("../../src/workspace/obsidian-fixture.txt", import.meta.url), "utf8");
const source = String.raw`
import { Store } from "./src/model/store";
import { CardBoardRenderer } from "./src/board/cardBoardRenderer";
import { renderCardList } from "./src/cards/cardView";
import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
import { openReviewDeckBrowser } from "./src/review/decks";
import { startReview } from "./src/review/reviewView";
import type { Card } from "./src/types";

Object.defineProperty(HTMLElement.prototype, "empty", { value() { this.replaceChildren(); }, configurable: true });
const errors: string[] = [];
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const resizeSignals = new Set<AbortSignal>();
const listen = window.addEventListener.bind(window);
(window as any).addEventListener = (type: string, listener: EventListener, options: AddEventListenerOptions) => {
  if (type === "resize" && options?.signal) {
    const signal = options.signal;
    resizeSignals.add(signal);
    signal.addEventListener("abort", () => resizeSignals.delete(signal), { once: true });
  }
  listen(type, listener, options);
};
let disk: any = { settings: { backupEnabled: false, reviewModalBounds: { x: 130, y: 75, width: 620, height: 500 } } };
const files = new Map<string, string>();
const app = { vault: { getName: () => "FB7-08", configDir: ".obsidian", getFiles: () => [], getAbstractFileByPath: () => null,
  adapter: { exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
    write: async (path: string, value: string) => files.set(path, value), mkdir: async () => {} } } };
const storage = { app, loadData: async () => structuredClone(disk), saveData: async (value: any) => { disk = structuredClone(value); } };
const store = new Store(storage as any);
const root = (id: string) => document.getElementById(id)!;
const keys: string[] = [];
document.addEventListener("keydown", event => { if (event.target instanceof HTMLTextAreaElement) keys.push(event.key); });
let board: CardBoardRenderer, map: MindmapRenderer, selected: string | undefined;
const plugin: any = { app, store, viewEvents: {}, refreshMindmap: () => map.render(), refreshSidebar: () => drawList() };
function drawList() { root("sidebar").replaceChildren(); renderCardList(root("sidebar"), plugin); }
async function setup() {
  await store.load();
  const set = store.createStudySet("复习窗口测试");
  const canvasId = store.activeCanvasId!;
  const stamp = "2025-01-01T00:00:00Z";
  for (const [index, id] of ["existing", "empty", "masked"].entries()) {
    const back = id === "existing" ? "原有批注" : id === "masked" ? "不可见批注" : undefined;
    const card: Card = { id, docPath: "", type: "excerpt", front: (id + " 长卡片正文\n\n").repeat(28), back,
      occluded: id === "masked", tags: [], links: [], createdAt: stamp };
    store.addCard(card);
    store.addNode({ id, cardId: id, canvasId, title: id, parentId: null, x: 30 + index * 130, y: 50, collapsed: false });
  }
  store.addNode({ id: "local", canvasId, title: "待物化卡片", parentId: null, x: 30, y: 220, collapsed: false });
  const deck = store.createReviewDeck("窗口验收卡组", set.id);
  store.enqueueReviewInDeck(["existing", "empty"], deck.id);
  await store.flush();
  board = new CardBoardRenderer(plugin, { nativeChrome: true, onSelect: id => { selected = id; } });
  board.mount(root("board"));
  drawList();
  map = new MindmapRenderer(plugin);
  map.mount(root("map"));
  return {
    store, keys, errors, resizeCount: () => resizeSignals.size, selected: () => selected,
    open: (mode: "score" | "browse") => mode === "score"
      ? startReview(plugin, { deckId: deck.id, presentation: "score" })
      : openReviewDeckBrowser(plugin, deck.id),
    undo: () => { const result = store.undoLibraryChange(); drawList(); map.render(); return result; },
    saved: async () => {
      await store.flush();
      const reopened = new Store(storage as any);
      await reopened.load();
      return { bounds: reopened.settings.reviewModalBounds, cards: reopened.cards, nodes: reopened.nodes };
    },
  };
}
setup().then(fixture => { (window as any).fixture = fixture; }).catch(error => { (window as any).fixtureError = String(error.stack || error); });
`;
const bundle = await build({
  stdin: { contents: source, sourcefile: "review-window-fixture.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
    builder.onLoad({ filter: /^obsidian$/, namespace: "fixture" }, () => ({ contents: host, loader: "ts" }));
  } }],
});

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>复习窗口与行内批注验收</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>
body{--background-primary:#fff;--background-secondary:#f4f6fb;--background-modifier-border:#ddd;--text-normal:#222;--text-muted:#555}
main{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;height:calc(100vh - 45px)}
main>section{min-width:0;overflow:auto}#board .ms-board-card-excerpt,#sidebar .ms-card-front{max-height:60px;overflow:hidden}
</style><button id="blur">离开批注</button><main id="fixtures"><section id="board"></section>
<section id="sidebar"></section><section id="map"></section></main><script src="/fixture.js"></script>`;
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(new URL("../../styles.css", import.meta.url))]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});

const browser = (...args) => runBrowser("review-window-inline-note-" + process.pid, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const wait = expression => browser("wait", "--fn", expression);
const click = selector => browser("click", selector);
const press = key => browser("press", key);
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const exists = selector => evaluate(`Boolean(${query(selector)})`);
const rect = selector => evaluate(`${query(selector)}?.getBoundingClientRect().toJSON() ?? null`);
const modal = ".ms-native-review";
const header = modal + " .ms-review-identity";
const geometry = async () => {
  const { x, y, width, height } = await rect(modal);
  return { x, y, width, height };
};
const point = async selector => {
  const { x, y, width, height } = await rect(selector);
  return [Math.round(x + width / 2), Math.round(y + height / 2)];
};
const drag = async (selector, dx, dy, whileHeld) => {
  const [x, y] = await point(selector);
  await browser("mouse", "move", String(x), String(y));
  await browser("mouse", "down");
  try {
    await browser("mouse", "move", String(x + dx), String(y + dy), "--steps", "4");
    await whileHeld?.();
  }
  finally { await browser("mouse", "up"); }
};
const grip = edge => `[data-review-resize="${edge}"]`;
const toggleFullscreen = async name => {
  await click(modal + ' [aria-label="批注与工具"]');
  const selector = `[...document.querySelectorAll('${modal} .ms-native-review-inspector button')].find(node => node.textContent === ${JSON.stringify(name)})`;
  await evaluate(`${selector}.click(); true`);
};
const open = async mode => {
  await evaluate(`Promise.resolve(fixture.open(${JSON.stringify(mode)})).then(() => true)`);
  await wait(`fixture.errors.length || Boolean(${query(mode === "score" ? ".ms-native-review-reveal" : "[data-browse-card]")})`);
  assert.deepEqual(await evaluate("fixture.errors"), []);
};
const close = async () => {
  await press("Escape");
  assert.equal(await exists(modal), false);
};
const compactLayout = () => evaluate(`(() => {
  const m = document.querySelector('${modal}').getBoundingClientRect();
  const content = document.querySelector('.ms-native-review-content');
  const inside = [...document.querySelectorAll('.ms-native-review-footer button, .ms-review-context-actions button')]
    .filter(button => button.checkVisibility()).every(button => {
      const r = button.getBoundingClientRect(), hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return r.left >= m.left && r.right <= m.right && r.top >= m.top && r.bottom <= m.bottom && button.contains(hit);
    });
  content.scrollTop = 48;
  return { inside, scroll: content.scrollTop > 0 };
})()`);
const card = (surface, id) => `#${surface} [data-card-id="${id}"]`;
const note = (surface, id) => card(surface, id) + " > .ms-card-inline-note";
const input = 'textarea[aria-label="卡片批注"]';
const saved = () => evaluate("fixture.saved()");
const history = () => evaluate("fixture.store.getLibraryHistoryState().revision");
const afterPaint = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
const checks = [];
async function check(name, run) {
  try { const detail = await run(); checks.push(true); console.log("PASS", name, JSON.stringify(detail)); }
  catch (error) { checks.push(false); console.error("FAIL", name, error.stack); }
}

await new Promise(done => server.listen(0, "127.0.0.1", done));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1100", "780");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await wait("!!window.fixture || !!window.fixtureError");
  assert.equal(await evaluate("window.fixtureError ?? null"), null);
  const initialListeners = await evaluate("fixture.resizeCount()");

  await check("PR-12 问答窗口实时移动、八向缩放与翻题保位", async () => {
    await open("score");
    const start = { x: 130, y: 75, width: 620, height: 500 };
    assert.deepEqual(await geometry(), start);
    assert.equal(await evaluate("fixture.resizeCount()"), initialListeners + 1);
    const moved = { ...start, x: 202, y: 139 };
    await drag(header, 72, 64, async () => {
      assert.deepEqual(await geometry(), moved);
      assert.deepEqual(await evaluate("fixture.store.settings.reviewModalBounds"), start);
      assert.ok(await evaluate(`(() => {
        const bg = document.querySelector(".ms-native-review-bg");
        bg.dispatchEvent(new MouseEvent("mousedown", { bubbles:true }));
        return bg.isConnected;
      })()`));
    });
    assert.deepEqual(await geometry(), moved);
    assert.equal(await exists(grip("se") + " svg"), true);
    for (const [edge, dx, dy] of [["e", 16, 0], ["s", 0, 16], ["se", 16, 16], ["w", -16, 0],
      ["n", 0, -16], ["nw", -16, -16], ["ne", 16, -16], ["sw", -16, 16]]) {
      const prior = await geometry();
      await drag(grip(edge), dx, dy);
      assert.deepEqual(await geometry(), {
        x: prior.x + (edge.includes("w") ? dx : 0), y: prior.y + (edge.includes("n") ? dy : 0),
        width: prior.width + Math.abs(dx), height: prior.height + Math.abs(dy),
      }, edge);
    }
    await drag(grip("se"), -530, -450);
    const compressed = await geometry();
    assert.deepEqual({ width: compressed.width, height: compressed.height }, { width: 360, height: 320 });
    assert.deepEqual(await compactLayout(), { inside: true, scroll: true });
    const easy = ".ms-grade.easy";
    await click(".ms-native-review-reveal");
    await wait(`${query(easy)}?.checkVisibility()`);
    assert.equal((await compactLayout()).inside, true);
    await click(easy);
    await wait(`${query(header)}?.textContent.includes("2 / 2")`);
    assert.deepEqual(await geometry(), compressed);
    assert.equal(await evaluate("fixture.resizeCount()"), initialListeners + 1);
    return { moved, compressed };
  });

  await check("PR-12 问答与卡组全屏往返、重开持久化和双击复位", async () => {
    const before = await geometry();
    await toggleFullscreen("全屏");
    assert.deepEqual(await geometry(), { x: 0, y: 0, width: 1100, height: 780 });
    assert.equal(await evaluate(`${query(grip("se"))}.hidden`), true);
    // 开关在同一个检查器中。此处直接点击已显示的退出按钮。
    await evaluate(`[...document.querySelectorAll(".ms-native-review-inspector button")].find(button => button.textContent === "退出全屏").click(); true`);
    assert.deepEqual(await geometry(), before);
    await close();
    assert.equal(await evaluate("fixture.resizeCount()"), initialListeners);
    assert.deepEqual((await saved()).bounds, before);

    await open("browse");
    assert.deepEqual(await geometry(), before);
    assert.deepEqual(await compactLayout(), { inside: true, scroll: true });
    const currentCard = await evaluate(`${query("[data-browse-card]")}.dataset.browseCard`);
    await click('.ms-native-review-next');
    await wait(`Boolean(${query("[data-browse-card]")}) && ${query("[data-browse-card]")}.dataset.browseCard !== ${JSON.stringify(currentCard)}`);
    assert.deepEqual(await geometry(), before);
    await drag(header, 40, 35);
    await wait(`Boolean(${query("[data-browse-card]")})`);
    await drag(grip("se"), 90, 70);
    await wait(`Boolean(${query("[data-browse-card]")})`);
    const browseBounds = await geometry();
    assert.deepEqual(browseBounds, { x: before.x + 40, y: before.y + 35, width: before.width + 90, height: before.height + 70 });
    await toggleFullscreen("全屏");
    assert.deepEqual(await geometry(), { x: 0, y: 0, width: 1100, height: 780 });
    await evaluate(`[...document.querySelectorAll(".ms-native-review-inspector button")].find(button => button.textContent === "退出全屏").click(); true`);
    assert.deepEqual(await geometry(), browseBounds);
    await close();
    await open("browse");
    assert.deepEqual(await geometry(), browseBounds);
    await browser("dblclick", header);
    assert.deepEqual(await geometry(), { x: 0, y: 0, width: 1100, height: 780 });
    assert.equal((await saved()).bounds, undefined);
    await close();
    assert.equal(await evaluate("fixture.resizeCount()"), initialListeners);
    return { browseBounds };
  });

  await check("PR-12 脱离背景落点、越界和宿主缩窗安全钳位", async () => {
    await evaluate("fixture.store.settings.reviewModalBounds = { x: -9999, y: 9999, width: 9000, height: 9000 }; true");
    await open("browse");
    assert.deepEqual(await geometry(), { x: -956, y: 716, width: 1084, height: 764 });
    await browser("set", "viewport", "720", "560");
    await wait(`${query(modal)}.getBoundingClientRect().width === 704`);
    assert.deepEqual(await geometry(), { x: -576, y: 496, width: 704, height: 544 });
    // 从窗口仍在屏幕内的部分抓住标题条。
    await browser("mouse", "move", "60", "514");
    await browser("mouse", "down");
    await browser("mouse", "move", "550", "230", "--steps", "4");
    await browser("mouse", "up");
    assert.deepEqual(await geometry(), { x: -86, y: 212, width: 704, height: 544 });
    // 窗口停在 y=8，此时指针继续移到背景并松手。
    await drag(header, 0, -232);
    assert.deepEqual(await geometry(), { x: -86, y: 8, width: 704, height: 544 });
    await browser("mouse", "click", "700", "20");
    assert.equal(await exists(modal), false);
    assert.equal(await evaluate("fixture.resizeCount()"), initialListeners);
    await browser("set", "viewport", "1100", "780");
    return { resizeListeners: initialListeners };
  });

  await check("PR-13 看板与侧栏展示已有批注、占位及遮挡保护", async () => {
    for (const surface of ["board", "sidebar"]) {
      assert.match(await evaluate(`${query(note(surface, "existing"))}.textContent`), /原有批注/);
      assert.match(await evaluate(`${query(note(surface, "empty"))}.textContent`), /点击添加批注…/);
      assert.equal(await exists(note(surface, "masked")), false);
    }
    return { surfaces: 2 };
  });

  await check("PR-13 看板失焦保存、节点刷新、落盘及一次撤销", async () => {
    const revision = await history();
    await click(note("board", "existing"));
    assert.equal(await evaluate("fixture.selected() ?? null"), null);
    assert.equal(await exists(".ms-modal"), false);
    await browser("fill", input, "看板批注");
    await click("#blur");
    await wait(`${query(note("board", "existing"))}?.textContent.includes("看板批注")`);
    await wait(`[...document.querySelectorAll("#map .ms-node-note")].some(node => node.textContent.includes("看板批注"))`);
    assert.equal((await saved()).cards.find(card => card.id === "existing").back, "看板批注");
    assert.equal(await history(), revision + 1);
    assert.equal(await evaluate("fixture.undo()"), true);
    assert.equal((await saved()).cards.find(card => card.id === "existing").back, "原有批注");
    await click(card("board", "existing") + " .ms-board-card-excerpt");
    assert.equal(await evaluate("fixture.selected()"), "existing");
    await browser("dblclick", card("board", "existing") + " .ms-board-card-excerpt");
    assert.equal(await exists(".ms-native-card-editor"), true);
    await press("Escape");
    return { undoSteps: 1 };
  });

  await check("PR-13 侧栏按键隔离、取消、Cmd/Ctrl+Enter 及卡片本体交互", async () => {
    const revision = await history();
    await click(note("sidebar", "empty"));
    await browser("fill", input, "待取消");
    await press("End");
    for (const key of ["Backspace", "Delete", "Enter", "Space"]) await press(key);
    assert.equal(await exists(input), true);
    assert.equal(await evaluate(`${query(input)}.value`), "待取\n ");
    assert.deepEqual(await evaluate("fixture.keys"), []);
    assert.equal(await exists(".ms-modal"), false);
    await press("Escape");
    assert.equal(await exists(input), false);
    assert.equal(await history(), revision);
    assert.match(await evaluate(`${query(note("sidebar", "empty"))}.textContent`), /点击添加批注…/);
    await click(note("sidebar", "empty"));
    await browser("fill", input, "侧栏批注");
    await press("Control+Enter");
    await wait(`[...document.querySelectorAll("#map .ms-node-note")].some(node => node.textContent.includes("侧栏批注"))`);
    assert.equal((await saved()).cards.find(card => card.id === "empty").back, "侧栏批注");
    assert.equal(await history(), revision + 1);
    await click(note("sidebar", "empty"));
    await browser("fill", input, "快捷键再次保存");
    await press("Meta+Enter");
    assert.equal((await saved()).cards.find(card => card.id === "empty").back, "快捷键再次保存");
    await click(card("sidebar", "empty") + " .ms-card-front");
    assert.equal(await exists(".ms-native-card-editor"), true);
    await press("Escape");
    return { historyDelta: (await history()) - revision };
  });

  await check("PR-13 局部节点仅在提交时物化，同一撤销恢复节点及卡数", async () => {
    const revision = await history(), prior = await saved();
    const local = note("board", "board-node:local");
    await click(local);
    await browser("fill", input, "取消物化");
    await press("Escape");
    assert.equal((await saved()).nodes.find(node => node.id === "local").cardId, undefined);
    assert.equal(await history(), revision);
    await click(local);
    await browser("fill", input, "物化和批注");
    await press("Control+Enter");
    await afterPaint();
    const written = await saved(), id = written.nodes.find(node => node.id === "local").cardId;
    assert.ok(id);
    assert.equal(written.cards.find(card => card.id === id).back, "物化和批注");
    assert.equal(written.cards.length, prior.cards.length + 1);
    assert.equal(await history(), revision + 1);
    assert.equal(await evaluate("fixture.undo()"), true);
    const undone = await saved();
    assert.equal(undone.cards.length, prior.cards.length);
    assert.equal(undone.nodes.find(node => node.id === "local").cardId, undefined);
    return { undoSteps: 1 };
  });
  assert.deepEqual(await evaluate("fixture.errors"), []);
} finally {
  await browser("close").catch(() => {});
  server.close();
}
console.log(`review window and card inline note: ${checks.filter(Boolean).length}/${checks.length} passed`);
if (checks.some(pass => !pass)) process.exitCode = 1;
