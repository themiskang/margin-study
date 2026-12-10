/**
 * [INPUT]: 加载生产看板、脑图、卡片详情、Store 与编译样式。复用 Obsidian 合成宿主。
 * [OUTPUT]: 核对摘录和评论尺寸、双击同框保存与单步撤销。
 * [POS]: 公开浏览器门禁。真实双击进入生产编辑器。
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
const initialFront = "摘录第一行\n摘录第二行\n摘录第三行\n摘录第四行";
const source = `
import { Store } from "./src/model/store";
import { CardBoardRenderer } from "./src/board/cardBoardRenderer";
import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";

Object.defineProperty(HTMLElement.prototype, "empty", { value() { this.replaceChildren(); }, configurable: true });
const errors: string[] = [];
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));

async function setup() {
  let disk: any = { settings: { backupEnabled: false, cardBaseFontSize: 16 } };
  const files = new Map<string, string>();
  const app = { vault: { getName: () => "FB17-01", configDir: ".obsidian", getFiles: () => [],
    getAbstractFileByPath: () => null,
    adapter: { exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
      write: async (path: string, value: string) => files.set(path, value), mkdir: async () => {} } } };
  const storage = { app, loadData: async () => structuredClone(disk),
    saveData: async (value: any) => { disk = structuredClone(value); } };
  const store = new Store(storage as any);
  await store.load();
  store.createStudySet("卡片双击验收");
  const canvasId = store.activeCanvasId!;
  store.addCard({ id: "excerpt", docPath: "", type: "excerpt", front: ${JSON.stringify(initialFront)}, tags: [], links: [],
    createdAt: "2026-01-01T00:00:00Z" });
  store.addNode({ id: "linked", cardId: "excerpt", canvasId, title: "", parentId: null, x: 40, y: 60, collapsed: false });
  store.addNode({ id: "structure", canvasId, title: "目录", parentId: null, x: 40, y: 330, collapsed: false });
  await store.flush();

  const plugin: any = { app, store, viewEvents: {}, refreshMindmap: () => map.render(), refreshSidebar: () => {} };
  const map = new MindmapRenderer(plugin, { showToolbar: true });
  map.mount(document.getElementById("map")!);
  const board = new CardBoardRenderer(plugin);
  board.mount(document.getElementById("board")!);
  return {
    errors,
    revision: () => store.getLibraryHistoryState().revision,
    saved: async () => {
      await store.flush();
      const reopened = new Store(storage as any);
      await reopened.load();
      const card = reopened.getCard("excerpt")!;
      return { title: card.title ?? null, front: card.front, back: card.back ?? "" };
    },
    structure: () => {
      const node = store.getNode("structure")!;
      return { title: node.title, cardId: node.cardId ?? null, cardCount: store.cards.length };
    },
  };
}
setup().then(fixture => { (window as any).fixture = fixture; })
  .catch(error => { (window as any).fixtureError = String(error.stack || error); });
`;
const host = await readFile(new URL("../../src/workspace/obsidian-fixture.txt", import.meta.url), "utf8");
const bundle = await build({
  stdin: { contents: source, sourcefile: "card-editor-fixture.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
    builder.onLoad({ filter: /^obsidian$/, namespace: "fixture" }, () => ({ contents: host, loader: "ts" }));
  } }],
});
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>卡片详情比例与双击编辑验收</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>
body{--background-primary:#fff;--background-secondary:#f4f6fb;--background-modifier-border:#ddd;--text-normal:#222;--text-muted:#555}
main{display:grid;grid-template-columns:1fr 1fr;gap:8px;height:calc(100vh - 20px)}
main>section{min-width:0;overflow:auto}
</style><main><section id="board"></section><section id="map"></section></main><script src="/fixture.js"></script>`;
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(new URL("../../styles.css", import.meta.url))]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(new URL(request.url, "http://127.0.0.1").pathname);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const browser = (...args) => runBrowser("card-editor-proportion-" + process.pid, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const query = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
const wait = expression => browser("wait", "--fn", expression);
const click = selector => browser("click", selector);
const fill = (selector, value) => browser("fill", selector, value);
const boardCard = '#board [data-card-id="excerpt"] .ms-board-card-excerpt';
const mapCard = '#map .ms-node[data-id="linked"]';
const structure = '#map .ms-node[data-id="structure"]';
const editor = ".ms-native-card-editor";
const title = editor + " .ms-native-card-title";
const front = editor + " .ms-native-card-excerpt";
const back = editor + " .ms-native-card-note";
const sheet = editor + " .ms-native-card-sheet";
const geometry = selector => evaluate(`(() => {
  const field = ${query(selector)}, style = getComputedStyle(field);
  return { height: field.offsetHeight, client: field.clientHeight, scroll: field.scrollHeight, overflow: style.overflowY,
    styleHeight: field.style.height, minHeight: field.style.minHeight, priority: field.style.getPropertyPriority("height") };
})()`);
const open = async selector => {
  await browser("dblclick", selector);
  assert.equal(await evaluate("document.querySelectorAll(" + JSON.stringify(editor) + ").length"), 1);
  const fields = await evaluate(`(() => {
    const title = ${query(title)}, front = ${query(front)}, sheet = ${query(sheet)};
    return { visible: title.checkVisibility() && front.checkVisibility(), top: sheet.firstElementChild === title,
      sameSheet: front.parentElement === sheet, title: title.value, front: front.value, placeholder: title.placeholder };
  })()`);
  assert.deepEqual(fields, { visible: true, top: true, sameSheet: true, title: "", front: initialFront, placeholder: "卡片标题" });
};
const assertUnclipped = size => {
  assert.ok(size.height > 54 && size.height < 260, JSON.stringify(size));
  assert.ok(size.client >= size.scroll, JSON.stringify(size));
  assert.equal(size.overflow, "hidden");
};
const close = async () => {
  await browser("press", "Escape");
  assert.equal(await evaluate("Boolean(" + query(editor) + ")"), false);
};
const logged = (label, details) => console.log("PASS", label, JSON.stringify(details));

const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "fb17-01-"));
process.env.TMPDIR = temporary;
if (process.platform === "win32") process.env.TEMP = temporary;

try {
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  await browser("open", "about:blank");
  await browser("set", "viewport", "1100", "780");
  await browser("open", "http://127.0.0.1:" + server.address().port + "/");
  await wait("!!window.fixture || !!window.fixtureError");
  assert.equal(await evaluate("window.fixtureError ?? null"), null);

  await open(boardCard);
  const initial = await geometry(front);
  assertUnclipped(initial);
  assert.equal(initial.priority, "important");
  const emptyNote = await geometry(back);
  assert.equal(emptyNote.styleHeight, "auto");
  assert.equal(emptyNote.minHeight, "96px");
  assert.equal(emptyNote.height, 96);
  await fill(front, "一行");
  assert.equal((await geometry(front)).height, 54);
  await fill(front, "较长摘录\n".repeat(40));
  const capped = await geometry(front);
  assert.equal(capped.height, 260);
  assert.equal(capped.overflow, "auto");
  assert.ok(capped.scroll > capped.client, JSON.stringify(capped));
  const sixLines = "摘录正文\n".repeat(5) + "第六行";
  await fill(front, sixLines);
  const expanded = await geometry(front);
  assertUnclipped(expanded);
  assert.ok(expanded.height > initial.height);
  await browser("select", '.ms-native-card-formatbar [aria-label="卡片字号"]', "24");
  const enlarged = await geometry(front);
  assertUnclipped(enlarged);
  assert.ok(enlarged.height > expanded.height);
  await browser("select", '.ms-native-card-formatbar [aria-label="卡片字号"]', "16");
  await fill(front, "i".repeat(100));
  const proportional = await geometry(front);
  await browser("select", '.ms-native-card-formatbar [aria-label="卡片字体"]', "Courier New");
  const monospace = await geometry(front);
  assertUnclipped(monospace);
  assert.ok(monospace.height > proportional.height);
  await browser("select", '.ms-native-card-formatbar [aria-label="卡片字体"]', "Helvetica");
  const wrappingText = "排版宽度变化检查".repeat(8);
  await fill(front, wrappingText);
  const wide = await geometry(front);
  await browser("set", "viewport", "385", "780");
  await wait(query(front) + ".offsetHeight > " + wide.height);
  const narrow = await geometry(front);
  assertUnclipped(narrow);
  await browser("set", "viewport", "1100", "780");
  await wait(query(front) + ".offsetHeight === " + wide.height);
  const longNote = "批注正文\n".repeat(40);
  await fill(back, longNote);
  const note = await geometry(back), outer = await geometry(sheet);
  assert.ok(note.height > 260 && note.client >= note.scroll, JSON.stringify(note));
  assert.equal(note.overflow, "hidden");
  assert.ok(outer.scroll > outer.client && outer.overflow === "auto", JSON.stringify(outer));
  await fill(back, "");
  assert.equal((await geometry(back)).height, 96);
  logged("B1-1a 摘录自适应与评论区滚动", { initial, emptyNote, capped, expanded, enlarged, proportional, monospace, wide, narrow, note, outer });
  await close();

  const original = { title: null, front: initialFront, back: "" };
  for (const [surface, selector, undo] of [
    ["看板", boardCard, () => click('#board [data-action="undo"]')],
    ["脑图", mapCard, () => click('#map [title="撤销上一次内容或关系变更"]')],
  ]) {
    const history = await evaluate("fixture.revision()");
    await open(selector);
    const changed = { title: surface + "标题", front: surface + "正文\n摘录第二行", back: surface + "批注" };
    await fill(title, changed.title);
    await fill(front, changed.front);
    await fill(back, changed.back);
    await click(editor + ' [aria-label="保存"]');
    assert.equal(await evaluate("Boolean(" + query(editor) + ")"), false);
    assert.equal(await evaluate("fixture.revision()"), history + 1);
    assert.deepEqual(await evaluate("fixture.saved()"), changed);
    await undo();
    assert.equal(await evaluate("fixture.revision()"), history + 2);
    assert.deepEqual(await evaluate("fixture.saved()"), original);
    logged("B2-S4a " + surface + "双击同框保存与单步撤销", { history, changed, restored: original });
  }

  await browser("dblclick", structure);
  assert.equal(await evaluate('document.querySelector(".ms-modal h3")?.textContent'), "编辑节点");
  await fill(".ms-modal textarea", "目录新标题");
  await browser("find", "role", "button", "click", "--name", "确定", "--exact");
  assert.deepEqual(await evaluate("fixture.structure()"), { title: "目录新标题", cardId: null, cardCount: 1 });
  await click(mapCard + ' [aria-label="卡片更多操作"]');
  await browser("find", "role", "menuitem", "click", "--name", "编辑标题", "--exact");
  assert.equal(await evaluate('!!document.querySelector(\'[aria-label="编辑卡片标题"]\')?.getClientRects().length'), true);
  assert.equal(await evaluate("Boolean(" + query(editor) + ")"), false);
  logged("结构节点轻量改名和卡片菜单仅编辑标题", { structure: await evaluate("fixture.structure()") });
  assert.deepEqual(await evaluate("fixture.errors"), []);
} finally {
  await browser("close").catch(() => {});
  await new Promise(done => server.close(done));
  await rm(temporary, { recursive: true, force: true });
}
