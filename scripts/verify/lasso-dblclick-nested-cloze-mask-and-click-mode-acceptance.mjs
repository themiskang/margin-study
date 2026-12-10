/**
 * [INPUT]: 生产 PDF、HTML 控制器、Store 和样式。使用公开的合成宿主和文档。
 * [OUTPUT]: 验证框选态双击、嵌套挖空和空套索遮盖、十字光标、微调、按键删除和标注菜单。
 * [POS]: 通过真实指针和键盘事件验收 PDF、工作区文本层和 HTML 标注。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser("lasso-dblclick-nested-cloze-mask-and-click-mode-" + process.pid, ...args);
const parentText = "甲乙𠮷丁戊己庚辛";
const line = "起点 " + parentText + " 结尾";
const start = line.indexOf(parentText);

const source = String.raw`
import { TFile, notices } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { HtmlAnnotationController } from "./src/word/htmlAnnot";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { Store } from "./src/model/store";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const line = ${JSON.stringify(line)};
const start = ${start};
const host = document.querySelector("#fixtures")!;
const stamp = "2026-12-06T00:00:00Z";
const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
const errors: string[] = [];
window.addEventListener("error", e => errors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));

let view: StudyWorkspaceView | undefined, reader: ReaderView | undefined;
let store: Store, controller: any, file: TFile, disk: any, memory: any, scroll: HTMLElement;
let root: HTMLElement, plugin: any, parentId = "", lastSelectedCard: string | undefined;
const files = new Map<string, string | ArrayBuffer>();
const documentText = () => reader ? Array.from(reader.getPageRecord(1)!.textLayer.querySelectorAll("span"))
  .find(span => !span.children.length && span.textContent === line)! : host.querySelector("article")!;

async function close() {
  window.getSelection()?.removeAllRanges();
  if (view) { await view.onClose(); view.unload(); }
  else if (reader) { await reader.onClose(); reader.unload(); }
  else if (controller) await controller.destroy();
  view = reader = controller = undefined;
  host.replaceChildren();
}

async function open(mode: string) {
  await close();
  notices.length = 0;
  lastSelectedCard = undefined;
  file = new TFile(mode.startsWith("html") ? "cloze.html" : "cloze.pdf");
  {
    files.clear();
    disk = { settings: { backupEnabled: false, readingMode: "paged", excerptPopup: true, assistiveExcerpt: false,
      autoCardOnRegion: true, appleOcrEngine: false, autoCardOnHighlight: false, autoNodeOnCard: false, autoReview: false, tapPageEdges: false },
      studySets: [{ id: "set", name: "挖空夹具", docPaths: [file.path], createdAt: stamp }],
      canvases: [{ id: "canvas", studySetId: "set", name: "夹具脑图", createdAt: stamp }],
      activeStudySetId: "set", activeCanvasId: "canvas" };
    parentId = "";
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ name: "cloze", pages: 1,
    textItems: [{ str: line, x: 90, y: 680, w: 400, h: 22 }] }));
  const app: any = { vault: { configDir: ".obsidian", getFiles: () => [file],
    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
    readBinary: async () => bytes.slice().buffer, on: () => ({ off() {} }),
    adapter: { exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
      write: async (path: string, data: string) => files.set(path, data), mkdir: async () => {},
      readBinary: async (path: string) => files.get(path), writeBinary: async (path: string, data: ArrayBuffer) => files.set(path, data),
      remove: async (path: string) => files.delete(path), rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); },
    } },
    metadataCache: { getFirstLinkpathDest: () => null }, commands: { commands: {}, executeCommandById: () => false },
    workspace: { rootSplit: {}, leftSplit: {}, rightSplit: {}, getMostRecentLeaf: () => leaf, getLeavesOfType: () => [],
      on: () => ({ off() {} }), offref(ref: any) { ref.off(); }, onLayoutReady(cb: () => void) { cb(); }, requestSaveLayout() {},
      getLeaf() { return { setViewState: async () => {} }; }, revealLeaf: async () => {} } };
  const leaf: any = { app, getRoot: () => app.workspace.rootSplit, updateHeader() {}, setViewState: async () => {} };
  app.workspace.activeLeaf = leaf;
  memory = { app, loadData: async () => structuredClone(disk), saveData: async (data: object) => { disk = structuredClone(data); } };
  store = new Store(memory);
  await store.load();
  plugin = { app, store, manifest: { id: "margin-study" },
    viewEvents: { onDocumentCardSelect: (id: string) => { lastSelectedCard = id; } },
    refreshSidebar() { view?.refresh(); }, refreshMindmap() { view?.refresh(); }, ensureSplitLayout: async () => {} };
  if (mode.startsWith("html")) {
    host.innerHTML = '<div class="ms-reader-root"><div class="ms-scroll"><article class="ms-doc-body"></article></div></div>';
    root = host.querySelector(".ms-reader-root")!;
    scroll = host.querySelector(".ms-scroll")!;
    const body = host.querySelector<HTMLElement>("article")!;
    controller = new HtmlAnnotationController(plugin, { getScrollContainer: () => scroll, getBodyEl: () => body, getFilePath: () => file.path });
    await controller.loadForDoc(file.path);
    controller.setHtml("<p>" + line.slice(0, start + 2) + "<em>" + line.slice(start + 2, start + 5) + "</em>" + line.slice(start + 5) + "</p>");
    await frame();
    return state();
  }
  if (mode === "workspace") {
    view = new StudyWorkspaceView(leaf, plugin);
    plugin.studyWorkspace = view;
    plugin.openDocument = (source: TFile) => view!.openFile(source);
    leaf.view = view;
    view.load();
    host.append(view.containerEl);
    await view.setState({ tabs: [{ path: file.path }], activePath: file.path, library: false,
      auxiliary: "none", reader: true, mindmap: false, placement: "left", bottomCollapsed: false, cleanView: false });
    await view.onOpen();
    const selectCard = plugin.viewEvents.onDocumentCardSelect;
    plugin.viewEvents.onDocumentCardSelect = (id: string) => { lastSelectedCard = id; selectCard?.(id); };
    reader = (view as any).reader;
    root = host.querySelector(".ms-study-workspace")!;
    if (!(reader instanceof ReaderView) || !root) throw new Error("工作区未挂载 PDF");
  } else {
    reader = new ReaderView(leaf, plugin);
    leaf.view = reader;
    reader.load();
    host.append(reader.containerEl);
    await reader.setState({ filePath: file.path, scale: 1, pdfContinuous: false }, {} as any);
    await reader.onOpen();
    root = host.querySelector(".ms-reader-root")!;
  }
  scroll = reader.getScrollContainer();
  reader.setScale(1);
  await reader.navigateToReference(1, [], undefined, false);
  await reader.renderPage(1);
  controller = (reader as any).annController;
  await frame();
  return state();
}

function textRange(start: number, end: number): Range {
  const result = document.createRange(), nodes = document.createTreeWalker(documentText(), NodeFilter.SHOW_TEXT);
  let offset = 0, found = false;
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text, next = offset + node.length;
    if (!found && start < next) { result.setStart(node, start - offset); found = true; }
    if (end <= next) { result.setEnd(node, end - offset); return result; }
    offset = next;
  }
  throw new Error("文字超出夹具");
}

const box = (node: Element | null) => node?.getBoundingClientRect().toJSON();
const boxes = (selector: string) => [...document.querySelectorAll(selector)].map(box);
const selection = (from: number, to: number) => textRange(start + from, start + to);

function seed(type = "highlight") {
  const range = selection(0, ${parentText.length});
  controller.commitAnnotation(controller.resolveSelection(range), type, "#ffe48a", range.toString(),
    { forceCard: true, showPopup: false, suppressNotice: true });
  parentId = controller.cache.at(-1).id;
  return state();
}

async function state() {
  await frame();
  await store.flush();
  const anns = await store.loadAnnotations(file.path);
  const parent = anns.find(item => item.id === parentId);
  const front = store.getCard(parent?.cardId ?? "")?.front;
  const region = document.querySelector<HTMLElement>(".ms-ann-region");
  const mask = region?.querySelector<HTMLElement>(".ms-region-occlusion");
  const regionCard = store.getCard(anns.find(item => item.id === region?.dataset.annId)?.cardId ?? "");
  return {
    front, spans: parent?.clozeSpans ?? [], text: parent?.text, parentId, note: parent?.noteText,
    cardBack: store.getCard(parent?.cardId ?? "")?.back, parentCardId: parent?.cardId, lastSelectedCard,
    region: box(region ?? null), masks: regionCard?.occlusions ?? [], mask: box(mask ?? null),
    regionCount: anns.filter(ann => ann.type === "region").length, cards: store.cards.length,
    maskCursor: mask && getComputedStyle(mask).cursor, maskClip: mask?.style.clipPath,
    selected: mask?.dataset.maskSelected, maskFocused: mask === document.activeElement,
    mode: controller.isLassoMode(), noteOnly: store.settings.annotationLeftClickNoteOnly,
    menus: boxes(".ms-ann-pop").length, actions: boxes(".ms-ann-pop [data-ann-action]").length,
    notes: boxes(".ms-ann-side-note").length,
    noteFocused: document.activeElement?.matches(".ms-ann-side-note textarea"),
    resizing: boxes("[data-region-resize]").length, regionEdit: boxes("[data-region-occlusion-edit]").length,
    reselect: !!controller.reselectingTextAnnId,
    clozeEdit: boxes("[data-cloze-range-edit]").length, handles: boxes("[data-cloze-handle]").length,
    maskHandles: boxes("[data-occlusion-resize-handle]").length, errors: [...errors], notices: [...notices],
  };
}

(window as any).fixture = {
  open, close, seed, state,
  useRegion() { parentId = controller.cache.find((ann: any) => ann.type === "region").id; },
  char(from: number, to: number, fraction: number) {
    const rect = selection(from, to).getBoundingClientRect();
    return [rect.left + fraction * rect.width, rect.top + rect.height / 2];
  },
  canvas() { return box(reader!.getPageRecord(1)!.canvas); },
  lasso(on: boolean) { controller.setRegionMode(on); return state(); },
  inkLasso(on: boolean) { controller.setHandwritingMode(on ? "lasso" : "off"); return state(); },
  tool(mode: string) { (view as any).useReaderTool(mode); return state(); },
  noteOnly(on: boolean) {
    store.settings.annotationLeftClickNoteOnly = on;
    store.settings.annotationClickCommentPopover = !on;
    store.save("workspaceMeta");
    return state();
  },
  nested(from: number, to: number) {
    const range = selection(from, to);
    controller.commitAnnotation(controller.resolveSelection(range), "highlight", "#ffe48a", range.toString());
    return state();
  },
  async history(redo: boolean) {
    await (redo ? controller.redoLastEdit() : controller.undoLastEdit());
    return state();
  },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "lasso-dblclick-nested-cloze-mask-and-click-mode.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve(project, "src/workspace/obsidian-fixture.txt"), namespace: "fixture" }));
    builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: resolve(project, "src/documents/acceptance-fixtures/fakePdf.txt"), namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "ts" }));
    builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "offline", namespace: "offline" }));
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: "export function request(){throw new Error('offline fixture');}" }));
  } }],
});
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<link rel="stylesheet" href="/styles.css"><style>
html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}
.test-item-view>.view-content{flex:1;min-height:0;overflow:hidden}article{padding:80px;font:24px sans-serif}
</style><main id="fixtures"></main><script src="/fixture.js"></script>`;
const assets = new Map([
  ["/", ["text/html", html]], ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
]);
const server = createServer((req, res) => {
  const asset = assets.get(req.url);
  if (asset) res.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else res.writeHead(404).end();
});

const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const fixture = (method, ...args) => evaluate("window.fixture." + method + "(" + args.map(arg => JSON.stringify(arg)).join(",") + ")");
const measure = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().toJSON() ?? null`);
const point = (box, x = .5, y = .5) => [box.left + box.width * x, box.top + box.height * y];
const sendMouse = (type, [x, y], buttons, clickCount, modifiers = 0, button = "left") =>
  browser("cdp", "Input.dispatchMouseEvent",
    JSON.stringify({ type, x, y, button: type === "mouseMoved" ? "none" : button, buttons, clickCount, modifiers }));
async function click(at, count = 1, button = "left", shift = false) {
  const modifiers = shift ? 8 : 0;
  await sendMouse("mouseMoved", at, 0, 0, modifiers);
  for (let i = 1; i <= count; i++) {
    await sendMouse("mousePressed", at, button === "right" ? 2 : 1, i, modifiers, button);
    await sendMouse("mouseReleased", at, 0, i, modifiers, button);
  }
  return fixture("state");
}

const move = ([x, y], steps = 1) =>
  browser("mouse", "move", String(Math.round(x)), String(Math.round(y)), "--steps", String(steps));

async function gesture(points) {
  const [start, ...rest] = points;
  await move(start);
  await browser("mouse", "down");
  try { for (const at of rest) await move(at, 7); }
  finally { await browser("mouse", "up"); }
  return fixture("state");
}

const hit = ([x, y]) => evaluate(`document.elementFromPoint(${x},${y})?.outerHTML.slice(0, 260)`);

const checks = [];
async function check(label, action) {
  try { console.log("PASS", label, JSON.stringify(await action())); checks.push(true); }
  catch (error) { console.log("FAIL", label, error.stack); checks.push(false); }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1140", "900");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "!!window.fixture");

  await check("框选态点击保留双击，拖动可添加遮盖", async () => {
    await fixture("open", "pdf");
    await fixture("lasso", true);
    const canvas = await fixture("canvas");
    const before = await gesture([point(canvas, .15, .18), point(canvas, .70, .56)]);
    const outer = before.region;
    const spot = point(outer, .08, .08);
    assert.equal(await evaluate(`getComputedStyle(document.elementFromPoint(${spot.join(",")})).cursor`), "crosshair");
    await sendMouse("mouseMoved", spot, 0, 0);
    await sendMouse("mousePressed", spot, 1, 1);
    try {
      assert.equal(await evaluate('document.querySelectorAll(".ms-lasso").length'), 0);
      await sendMouse("mouseMoved", [spot[0] + 2, spot[1]], 1, 1);
      assert.equal(await evaluate('document.querySelectorAll(".ms-lasso").length'), 0);
    } finally { await sendMouse("mouseReleased", spot, 0, 1); }
    const added = await gesture([point(outer, .22, .25), point(outer, .50, .55)]);
    assert.equal(added.regionCount, 1);
    assert.equal(added.masks.length, 1);
    assert.equal(added.maskCursor, "crosshair");
    const editing = await click(point(added.mask), 2);
    assert.deepEqual([editing.resizing, editing.maskHandles, editing.menus, editing.mode], [1, 8, 0, false]);
    assert.deepEqual(editing.masks, added.masks);
    await browser("press", "Escape");
    assert.equal((await fixture("state")).maskHandles, 0);
    return { outerHandles: editing.resizing, maskHandles: editing.maskHandles, cursor: editing.maskCursor };
  });

  await check("手写空套索追加归一化多边形遮盖，可撤重", async () => {
    await fixture("open", "pdf");
    await fixture("lasso", true);
    const canvas = await fixture("canvas");
    const outer = (await gesture([point(canvas, .16, .20), point(canvas, .74, .60)])).region;
    await fixture("inkLasso", true);
    const polygon = [[.25, .24], [.50, .25], [.43, .52], [.24, .47], [.25, .24]].map(([x, y]) => point(outer, x, y));
    const result = await gesture(polygon);
    assert.deepEqual([result.regionCount, result.cards, result.masks.length], [1, 1, 1], JSON.stringify({ hit: await hit(polygon[0]), notices: result.notices }));
    assert.ok(result.masks[0].points.length >= 4);
    assert.ok(result.masks[0].points.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
    assert.match(result.maskClip, /^polygon\(/);
    assert.equal((await fixture("history", false)).masks.length, 0);
    assert.deepEqual((await fixture("history", true)).masks, result.masks);
    return { count: result.masks.length, points: result.masks[0].points.length, abandonedRegionCards: result.cards - 1 };
  });

  for (const mode of ["pdf", "html"]) await check(mode + " 下划线内高亮挖空，普通双击兼容范围重选", async () => {
    await fixture("open", mode);
    await fixture("seed", "underline");
    const added = await fixture("nested", 2, 4);
    assert.equal(added.front, "甲乙{{𠮷}}丁戊己庚辛");
    assert.equal(added.cards, 1);
    assert.deepEqual((await fixture("history", false)).spans, []);
    assert.deepEqual((await fixture("history", true)).spans, added.spans);
    const spot = await fixture("char", 4, 5, .6);
    const editing = await click(spot, 2);
    assert.deepEqual([editing.reselect, editing.handles, editing.clozeEdit, editing.menus], [true, 2, 0, 0]);
    const end = point(await measure('[data-cloze-handle="end"]'));
    const grip = await hit(end);
    const edited = await gesture([end, await fixture("char", 4, 5, .98)]);
    assert.match(grip, /data-cloze-handle/);
    assert.equal(edited.front, "甲乙{{𠮷丁}}戊己庚辛");
    assert.deepEqual([edited.reselect, edited.handles], [true, 2]);
    await browser("press", "Escape");
    assert.equal((await fixture("state")).handles, 0);
    assert.deepEqual((await fixture("history", false)).spans, added.spans);
    assert.deepEqual((await fixture("history", true)).spans, edited.spans);
    const specialized = await click(spot, 2, "left", true);
    assert.deepEqual([specialized.reselect, specialized.clozeEdit, specialized.handles], [false, 1, 2]);
    await browser("press", "Escape");
    const again = await click(spot, 2);
    const reselected = await gesture([await fixture("char", 0, 1, .1), await fixture("char", 1, 2, .9)]);
    assert.equal(reselected.text, "甲乙");
    assert.deepEqual([again.handles, reselected.reselect, reselected.handles], [2, false, 0]);
    return { front: edited.front, handles: editing.handles, reselected: reselected.text };
  });

  await check("遮盖平移与八向手柄并存，点击和失焦保留遮盖，按键删除可撤重", async () => {
    await fixture("open", "pdf");
    await fixture("lasso", true);
    const canvas = await fixture("canvas");
    const outer = (await gesture([point(canvas, .13, .18), point(canvas, .72, .59)])).region;
    const added = await gesture([point(outer, .26, .24), point(outer, .54, .45)]);
    await fixture("lasso", false);
    await click(point(outer, .12, .1), 2);
    const [x, y] = point(added.mask);
    const moved = await gesture([[x, y], [x + 19, y + 14]]);
    assert.ok(moved.masks[0].x > added.masks[0].x && moved.masks[0].y > added.masks[0].y);
    assert.deepEqual([moved.resizing, moved.maskHandles], [1, 8]);
    const [hx, hy] = point(await measure('[data-occlusion-resize-handle="se"]'));
    assert.match(await hit([hx, hy]), /data-occlusion-resize-handle/);
    const resized = await gesture([[hx, hy], [hx + 16, hy + 11]]);
    assert.ok(resized.masks[0].width > moved.masks[0].width && resized.masks[0].height > moved.masks[0].height);
    assert.deepEqual([resized.resizing, resized.maskHandles], [1, 8]);
    await click([15, 15]);
    assert.deepEqual([(await fixture("state")).resizing, (await fixture("state")).maskHandles], [0, 0]);
    const at = point(resized.mask);
    const selected = await click(at);
    assert.deepEqual([selected.selected, selected.maskFocused, selected.menus], ["true", true, 0]);
    assert.deepEqual(selected.masks, resized.masks);
    await browser("press", "Escape");
    assert.equal((await fixture("state")).selected, undefined);
    await click(at);
    await click([15, 15]);
    assert.equal((await fixture("state")).selected, undefined);
    await browser("press", "Delete");
    assert.deepEqual((await fixture("state")).masks, resized.masks);
    await click(at);
    await browser("press", "Delete");
    const deleted = await fixture("state");
    assert.equal(deleted.masks.length, 0);
    assert.equal(deleted.regionCount, 1);
    assert.ok(deleted.notices.includes("已删除图片遮盖，可撤销"));
    assert.deepEqual((await fixture("history", false)).masks, resized.masks);
    assert.equal((await fixture("history", true)).masks.length, 0);
    return { moved: moved.masks[0].x - added.masks[0].x, resized: resized.masks[0].width - moved.masks[0].width, deleted: deleted.masks.length };
  });

  for (const [mode, type] of [["pdf", "region"], ["workspace", "highlight"], ["html", "underline"]]) {
    await check(mode + " 默认左键保持菜单，开启后左键批注，右键操作", async () => {
      const opened = await fixture("open", mode);
      assert.equal(opened.noteOnly, false);
      if (type === "region") {
        await fixture("lasso", true);
        const canvas = await fixture("canvas");
        await gesture([point(canvas, .14, .19), point(canvas, .71, .57)]);
        await fixture("lasso", false);
        await fixture("useRegion");
      } else await fixture("seed", type);
      if (mode === "workspace") await fixture("tool", "text");
      const spot = type === "region" ? point(await measure(".ms-ann-region"), .32, .55) : await fixture("char", 4, 5, .6);
      if (mode === "workspace") {
        assert.ok(await evaluate(`!!document.elementFromPoint(${spot.join(",")}).closest(".ms-text-layer")`));
      }
      const defaults = await click(spot);
      assert.deepEqual([defaults.menus, defaults.notes], [1, 1]);
      await browser("press", "Escape");
      const originalMenu = await click(spot, 1, "right");
      assert.equal(originalMenu.menus, 1);
      assert.equal(originalMenu.notes, 0);
      await browser("press", "Escape");
      await fixture("noteOnly", true);
      const note = await click(spot);
      assert.deepEqual([note.menus, note.notes, note.noteFocused], [0, 1, true]);
      assert.ok(note.parentCardId);
      assert.equal(note.lastSelectedCard, note.parentCardId);
      await browser("fill", ".ms-ann-side-note textarea", "快速批注 " + mode);
      await browser("press", "Control+Enter");
      const saved = await fixture("state");
      assert.equal(saved.note, "快速批注 " + mode, JSON.stringify({
        editor: await evaluate('document.querySelector(".ms-ann-side-note textarea")?.value ?? null'),
        status: await evaluate('document.querySelector(".ms-ann-side-note [role=status]")?.textContent ?? null'),
        notes: saved.notes, focus: saved.noteFocused, errors: saved.errors,
      }));
      assert.equal(saved.cardBack, saved.note);
      await browser("fill", ".ms-ann-side-note textarea", "失焦保存 " + mode);
      const right = await click(spot, 1, "right");
      assert.deepEqual([right.menus, right.notes, right.actions], [1, 0, originalMenu.actions]);
      assert.equal(right.note, "失焦保存 " + mode);
      assert.equal(right.cardBack, right.note);
      await browser("press", "Escape");
      assert.deepEqual((await fixture("state")).errors, []);
      return { defaultActions: originalMenu.actions, noteOnlyLeft: note.notes, rightActions: right.actions, saved: right.note };
    });
  }
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}

console.log(`FB17-06 ${checks.filter(Boolean).length}/${checks.length}`);
if (checks.some(result => !result)) process.exitCode = 1;
