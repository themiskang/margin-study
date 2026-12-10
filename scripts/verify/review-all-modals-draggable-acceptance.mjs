/**
 * [INPUT]: 装配公开内存库，使用生产复习入口和样式。
 * [OUTPUT]: 核对五个复习入口的浮动几何、关闭行为和全局监听清理。
 * [POS]: 公开浏览器门禁。通过鼠标、键盘和视口变化验证操作。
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
import { openReviewDecks, openReviewDeckBrowser } from "./src/review/decks";
import { openPractice } from "./src/review/practice";
import { startReview, openReviewHistory } from "./src/review/reviewView";

Object.defineProperty(HTMLElement.prototype, "empty", { value() { this.replaceChildren(); }, configurable: true });
const errors: string[] = [];
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const globals = new Map<string, number>();
const tracked = new Set(["resize", "blur", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]);
const listen = window.addEventListener.bind(window);
window.addEventListener = (type: string, listener: EventListener, options?: AddEventListenerOptions) => {
  if (tracked.has(type)) {
    globals.set(type, (globals.get(type) ?? 0) + 1);
    options?.signal?.addEventListener("abort", () => {
      globals.set(type, globals.get(type)! - 1);
    }, { once: true });
  }
  listen(type, listener, options);
};
const keys = new Set<EventListenerOrEventListenerObject>();
const addKey = document.addEventListener.bind(document), removeKey = document.removeEventListener.bind(document);
document.addEventListener = (type: string, listener: EventListener, options?: AddEventListenerOptions) => {
  if (type === "keydown") keys.add(listener);
  addKey(type, listener, options);
};
document.removeEventListener = (type: string, listener: EventListener, options?: EventListenerOptions) => {
  if (type === "keydown") keys.delete(listener);
  removeKey(type, listener, options);
};

async function setup() {
  const files = new Map<string, string>();
  const app = { vault: { getName: () => "FB17-05", configDir: ".obsidian", getFiles: () => [], getAbstractFileByPath: () => null,
    adapter: { exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
      write: async (path: string, value: string) => files.set(path, value), mkdir: async () => {} } } };
  let disk: any = { settings: { backupEnabled: false } };
  const store = new Store({ app, loadData: async () => structuredClone(disk), saveData: async (value: any) => { disk = structuredClone(value); } } as any);
  await store.load();
  const set = store.createStudySet("浮窗验收");
  store.addCard({ id: "card", docPath: "", type: "excerpt", front: "测试题目", back: "测试答案",
    tags: [], links: [], createdAt: "2025-01-01T00:00:00Z" });
  const deck = store.createReviewDeck("测试卡组", set.id);
  store.enqueueReviewInDeck(["card"], deck.id);
  await store.flush();
  const plugin: any = { app, store };
  return {
    errors, store,
    activeListeners: () => ({ windows: [...globals.values()].reduce((total, count) => total + count, 0), keys: keys.size }),
    open: {
      decks: () => openReviewDecks(plugin),
      practice: () => openPractice(plugin, { studySetId: set.id }),
      history: () => openReviewHistory(plugin, undefined, deck.id),
      score: () => startReview(plugin, { deckId: deck.id, presentation: "score" }),
      browse: () => openReviewDeckBrowser(plugin, deck.id),
    },
  };
}
setup().then(fixture => { (window as any).fixture = fixture; })
  .catch(error => { (window as any).fixtureError = String(error.stack || error); });
`;
const bundle = await build({
  stdin: { contents: source, sourcefile: "review-modals-fixture.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
    builder.onLoad({ filter: /^obsidian$/, namespace: "fixture" }, () => ({ contents: host, loader: "ts" }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>复习弹窗验收</title>
  <link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>
  body{--background-primary:#fff;--background-secondary:#f4f6fb;--background-modifier-border:#ddd;--text-normal:#222;--text-muted:#555}
  </style><body><script src="/fixture.js"></script></body></html>`]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(new URL("../../styles.css", import.meta.url))]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});

const browser = (...args) => runBrowser(`review-all-modals-draggable-${process.pid}`, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const wait = expression => browser("wait", "--fn", expression);
const viewport = (width, height) => browser("set", "viewport", String(width), String(height));
const modal = ".ms-modal", bg = ".ms-modal-bg";
const move = (x, y) => browser("mouse", "move", String(x), String(y));
const backdropClick = () => browser("mouse", "click", "4", "4");
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const geometry = (selector = modal) => evaluate(`(() => {
  const { x, y, width, height } = ${query(selector)}.getBoundingClientRect();
  return { x, y, width, height };
})()`);
const pointerStart = async selector => {
  const box = await geometry(selector);
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  await move(point.x, point.y);
  await browser("mouse", "down");
  return point;
};
const drag = async (selector, dx, dy) => {
  const { x, y } = await pointerStart(selector);
  try { await move(x + dx, y + dy); }
  finally { await browser("mouse", "up"); }
};
const open = async name => {
  await evaluate(`Promise.resolve(fixture.open.${name}()).then(() => true)`);
  await wait(`Boolean(${query(modal)})`);
};
const listeners = () => evaluate("fixture.activeListeners()");
const clean = async () => {
  assert.equal(await evaluate(`Boolean(${query(bg)})`), false);
  assert.deepEqual(await listeners(), { windows: 0, keys: 0 });
  assert.deepEqual(await evaluate("fixture.errors"), []);
};

await new Promise(done => server.listen(0, "127.0.0.1", done));
try {
  await browser("open", "about:blank");
  await viewport(1100, 780);
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  await wait("!!window.fixture || !!window.fixtureError");
  assert.equal(await evaluate("window.fixtureError ?? null"), null);
  const title = `${modal} > h3`, grip = '[data-modal-resize="se"]';
  for (const name of ["decks", "practice", "history"]) {
    await open(name);
    const initial = await geometry();
    assert.deepEqual(await listeners(), { windows: 6, keys: 1 });
    await drag(title, 37, -22);
    const moved = await geometry();
    assert.deepEqual(moved, { ...initial, x: initial.x + 37, y: Math.max(8, initial.y - 22) });
    assert.equal(await evaluate(`getComputedStyle(${query(modal)}).position`), "fixed");
    assert.equal(await evaluate(`getComputedStyle(${query(bg)}).backgroundColor`), "rgba(0, 0, 0, 0.16)");

    await drag(grip, 44, 18);
    const enlarged = await geometry();
    const width = moved.width + 44, height = Math.max(260, Math.min(764, moved.height + 18));
    assert.deepEqual(enlarged, { x: Math.min(moved.x, 1092 - width), y: Math.min(moved.y, 772 - height), width, height });
    await drag(grip, -650, -500);
    const minimum = await geometry();
    assert.deepEqual({ width: minimum.width, height: minimum.height }, { width: 360, height: 260 });
    await viewport(320, 240);
    await wait(`${query(modal)}.getBoundingClientRect().width === 304`);
    assert.deepEqual(await geometry(), { x: 8, y: 8, width: 304, height: 224 });
    await viewport(1100, 780);

    await browser("dblclick", title);
    assert.deepEqual(await geometry(), initial);
    const point = await pointerStart(title);
    try {
      await move(point.x + 20, point.y + 20);
      assert.equal(await evaluate(`${query(title)}.style.cursor`), "grabbing");
      await move(4, 4);
      assert.equal(await evaluate(`document.elementFromPoint(4, 4) === ${query(bg)}`), true);
    } finally { await browser("mouse", "up"); }
    assert.equal(await evaluate(`${query(title)}.style.cursor`), "grab");
    assert.equal(await evaluate(`Boolean(${query(modal)})`), true);
    await backdropClick();
    await clean();

    await open(name);
    await browser("press", "Escape");
    await clean();
    console.log("PASS", name, JSON.stringify({ initial, moved, enlarged, minimum, listenersAfterClose: await listeners() }));
  }

  const filled = { x: 0, y: 0, width: 1100, height: 780 };
  const centered = { x: 170, y: 100, width: 760, height: 580 };
  const header = ".ms-review-identity";
  const switchControl = '[aria-label="切换浮动窗口"]';
  const topSwitch = `${modal} > ${switchControl}`;
  const tools = ".ms-native-review-inspector";
  for (const name of ["score", "browse"]) {
    await open(name);
    assert.deepEqual(await geometry(), filled);
    assert.equal(await evaluate(`fixture.store.settings.reviewModalBounds ?? null`), null);
    const point = await pointerStart(header);
    let followed;
    try {
      await move(point.x + 4, point.y);
      assert.deepEqual(await geometry(), filled);
      await move(point.x + 20, point.y + 30);
      assert.deepEqual(await geometry(), { x: point.x + 20 - 380, y: point.y + 12, width: 760, height: 580 });
      await move(point.x + 60, point.y + 60);
      followed = { x: point.x + 60 - 380, y: point.y + 42, width: 760, height: 580 };
      assert.deepEqual(await geometry(), followed);
      assert.equal(await evaluate(`fixture.store.settings.reviewModalBounds ?? null`), null);
    } finally { await browser("mouse", "up"); }
    assert.deepEqual(await evaluate("fixture.store.settings.reviewModalBounds"), followed);

    await browser("click", topSwitch);
    assert.deepEqual(await geometry(), filled);
    await browser("click", topSwitch);
    assert.deepEqual(await geometry(), centered);
    await browser("click", '[aria-label="批注与工具"]');
    await browser("click", `${tools} ${switchControl}`);
    assert.deepEqual(await geometry(), filled);
    await evaluate(`[...${query(tools)}.querySelectorAll("button")].find(button => button.textContent === "全屏").click(); true`);
    assert.equal(await evaluate(`${query(bg)}.classList.contains("is-fullscreen")`), true);
    await drag(header, -20, 30);
    assert.equal(await evaluate(`${query(bg)}.classList.contains("is-fullscreen")`), false);
    const floated = await geometry();
    assert.deepEqual({ width: floated.width, height: floated.height }, { width: 760, height: 580 });
    await browser("dblclick", header);
    assert.deepEqual(await geometry(), filled);
    assert.equal(await evaluate(`fixture.store.settings.reviewModalBounds ?? null`), null);
    await browser("press", "Escape");
    await clean();
    console.log("PASS", name, JSON.stringify({ filled, followed, centered, floated, listenersAfterClose: await listeners() }));
  }
  console.log("review-all-modals-draggable: 5/5");
} finally {
  try { await browser("close"); }
  finally { await new Promise(done => server.close(done)); }
}
