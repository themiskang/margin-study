/**
 * [INPUT]: 生产 PDF、HTML 控制器、Store、复习遮挡和生产样式。使用公开的合成宿主和文字夹具。
 * [OUTPUT]: 验证遮盖计算颜色、移动和缩放。核对挖空字符边界及单步撤重。
 * [POS]: 通过浏览器真实指针事件覆盖原位双击与文本层穿透双击。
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
const browser = (...args) => runBrowser("precision-occlusion-cloze-dblclick-" + process.pid, ...args);
const parentText = "甲乙𠮷丁戊己庚辛";
const line = "起点 " + parentText + " 结尾";
const start = line.indexOf(parentText);

const source = String.raw`
import { TFile, notices } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { HtmlAnnotationController } from "./src/word/htmlAnnot";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { Store } from "./src/model/store";
import { questionsForCard } from "./src/review/questions";
import { parseCloze } from "./src/utils/markdown";
import { openOcclusionEditor } from "./src/review/occlusionEditor";
import { renderQuestion } from "./src/review/content";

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
let root: HTMLElement, plugin: any, parentId = "";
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
  plugin = { app, store, manifest: { id: "margin-study" }, viewEvents: {},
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
  parentId = controller.cache[0].id;
  return state();
}

async function state() {
  await frame();
  await store.flush();
  const anns = await store.loadAnnotations(file.path);
  const parent = anns.find(item => item.id === parentId);
  const front = store.getCard(parent?.cardId ?? "")?.front;
  const clozeSelector = ".ms-ann-cloze-sub,.ms-hl-cloze";
  const region = document.querySelector<HTMLElement>(".ms-ann-region");
  const mask = region?.querySelector<HTMLElement>(".ms-region-occlusion");
  const regionCard = store.getCard(anns.find(item => item.id === region?.dataset.annId)?.cardId ?? "");
  return { front, spans: parent?.clozeSpans ?? [], plain: front && parseCloze(front).map(token => token.text).join(""),
    region: box(region ?? null), masks: regionCard?.occlusions ?? [],
    mask: box(mask ?? null), fill: mask && getComputedStyle(mask).backgroundColor,
    border: mask && getComputedStyle(mask).borderTopStyle,
    marks: [...document.querySelectorAll(clozeSelector)].map(mark => ({ id: (mark as HTMLElement).dataset.clozeId, text: mark.textContent, box: box(mark) })),
    menus: document.querySelectorAll(".ms-ann-pop").length, errors, notices,
    resizing: boxes("[data-region-resize]").length, regionEdit: boxes("[data-region-occlusion-edit]").length,
    reselect: !!controller.reselectingTextAnnId, text: parent?.text,
    clozeEdit: boxes("[data-cloze-range-edit]").length, handles: boxes("[data-cloze-handle]").length,
    maskHandles: boxes("[data-occlusion-resize-handle]").length };
}

function regionCard() {
  return store.getCard(controller.cache.find((item: any) => item.type === "region").cardId)!;
}

(window as any).precision = {
  open, close, seed, state,
  char(from: number, to: number, fraction: number) {
    const rect = selection(from, to).getBoundingClientRect();
    return [rect.left + fraction * rect.width, rect.top + rect.height / 2];
  },
  canvas() { return box(reader!.getPageRecord(1)!.canvas); },
  lasso(on: boolean) { reader!.setRegionMode(on); return state(); },
  tool(mode: string) { (view as any).useReaderTool(mode); return state(); },
  nested(from: number, to: number) {
    const range = selection(from, to);
    controller.commitAnnotation(controller.resolveSelection(range), "highlight", "#ffe48a", range.toString());
    return state();
  },
  polygon() {
    const card = regionCard();
    const mask = card.occlusions![0];
    store.updateCard(card.id, { occlusions: [{ ...mask, points: [
      { x: mask.x, y: mask.y }, { x: mask.x + mask.width, y: mask.y },
      { x: mask.x + mask.width * .75, y: mask.y + mask.height }, { x: mask.x, y: mask.y + mask.height },
    ] }] });
    return state();
  },
  recall(on: boolean) { controller.setRecallMode(on, true); return state(); },
  async opacity() {
    const card = regionCard();
    openOcclusionEditor(plugin, card);
    const edit = getComputedStyle(document.querySelector("[data-occlusion-overlay] > div")!).backgroundColor;
    document.querySelector<HTMLButtonElement>(".ms-modal .ms-modal-actions:last-child button:last-child")!.click();
    const output = document.createElement("div");
    document.body.append(output);
    await renderQuestion(output, plugin, card, questionsForCard(card)[0], false);
    const review = getComputedStyle(output.querySelector(".ms-image-occlusion")!).backgroundColor;
    output.remove();
    return { edit, review };
  },
  async history(redo: boolean) {
    await (redo ? controller.redoLastEdit() : controller.undoLastEdit());
    return state();
  },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "precision-occlusion-cloze-dblclick.ts", resolveDir: project, loader: "ts" },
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
const fixture = (method, ...args) => evaluate("window.precision." + method + "(" + args.map(arg => JSON.stringify(arg)).join(",") + ")");
const measure = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().toJSON() ?? null`);
const point = (box, x = .5, y = .5) => [box.left + box.width * x, box.top + box.height * y];
const sendMouse = (type, [x, y], buttons, clickCount = 1, modifiers = 0) => browser("cdp", "Input.dispatchMouseEvent",
  JSON.stringify({ type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount, modifiers }));
async function click(at, count = 1, shift = false) {
  await sendMouse("mouseMoved", at, 0, 0, shift ? 8 : 0);
  for (let i = 1; i <= count; i++) {
    await sendMouse("mousePressed", at, 1, i, shift ? 8 : 0);
    await sendMouse("mouseReleased", at, 0, i, shift ? 8 : 0);
  }
  return fixture("state");
}
async function drag(from, to, during) {
  const move = ([x, y], steps) => browser("mouse", "move", String(Math.round(x)), String(Math.round(y)), "--steps", String(steps));
  await move(from, 1);
  await browser("mouse", "down");
  try {
    await move(to, 8);
    if (during) await during();
  } finally {
    await browser("mouse", "up");
  }
  return fixture("state");
}
const closeTo = (actual, expected, tolerance = 0.012) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} 应接近 ${expected}`);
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
  await browser("wait", "--fn", "!!window.precision");

  await check("遮盖浅琥珀，编辑态透字，回忆与复习为实色", async () => {
    await fixture("open", "pdf");
    await fixture("lasso", true);
    const canvas = await fixture("canvas");
    const outer = (await drag(point(canvas, .12, .15), point(canvas, .8, .56))).region;
    const added = await drag(point(outer, .2, .22), point(outer, .42, .45));
    assert.equal(added.fill, "rgba(255, 213, 79, 0.24)");
    assert.equal(added.border, "solid");
    assert.equal((await fixture("recall", true)).fill, "rgb(23, 32, 51)");
    await fixture("recall", false);
    const opacity = await fixture("opacity");
    assert.equal(opacity.edit, added.fill);
    assert.match(opacity.review, /^rgb\(/);
    await fixture("lasso", false);
    return { reader: added.fill, ...opacity };
  });

  await check("遮盖直接拖动，实时预览、钳位、同步移动多边形、撤重和短点击删除", async () => {
    const before = await fixture("polygon");
    const from = point(before.mask);
    const after = await drag(from, [from[0] + 25, from[1] + 16], async () => {
      const live = await fixture("state");
      assert.deepEqual(live.masks, before.masks);
      closeTo(live.mask.left - before.mask.left, 25, 1.1);
    });
    assert.equal(after.menus, 0);
    const [original] = before.masks, [moved] = after.masks;
    assert.equal(moved.id, original.id);
    closeTo(moved.x - original.x, 25 / before.region.width);
    closeTo(moved.y - original.y, 16 / before.region.height);
    for (const [index, p] of moved.points.entries()) {
      closeTo(p.x - original.points[index].x, moved.x - original.x, 1e-9);
      closeTo(p.y - original.points[index].y, moved.y - original.y, 1e-9);
    }
    assert.deepEqual((await fixture("history", false)).masks, before.masks);
    assert.deepEqual((await fixture("history", true)).masks, after.masks);
    const bounded = (await drag(point(after.mask), point(after.region, 1.15, 1.12))).masks[0];
    closeTo(bounded.x + bounded.width, 1, 1e-9);
    closeTo(bounded.y + bounded.height, 1, 1e-9);
    await fixture("history", false);
    const at = point(after.mask);
    assert.deepEqual((await drag(at, [at[0] + 2, at[1]])).masks, after.masks);
    assert.equal(await evaluate('document.activeElement.dataset.maskSelected'), "true");
    await browser("press", "Backspace");
    assert.equal((await fixture("state")).masks.length, 0);
    assert.deepEqual((await fixture("history", false)).masks, after.masks);
    return { travel: [25, 16], polygon: moved.points, bounds: [bounded.x + bounded.width, bounded.y + bounded.height] };
  });

  await check("区域双击清空浮窗，Shift+双击缩放遮盖，支持增删与 1/10 px 键盘步长", async () => {
    const before = await fixture("state");
    const spot = point(before.region, .08, .08);
    assert.equal((await click(spot)).menus, 1);
    const resizedRegion = await click(spot, 2);
    assert.equal(resizedRegion.resizing, 1);
    assert.equal(resizedRegion.menus, 0);
    await browser("press", "Escape");
    const editing = await click(spot, 2, true);
    assert.equal(editing.menus, 0);
    assert.equal(editing.maskHandles, 8);
    const corner = point(await measure('[data-occlusion-resize-handle="se"]'));
    const resized = await drag(corner, [corner[0] + 20, corner[1] + 16]);
    closeTo(resized.masks[0].width - before.masks[0].width, 20 / before.region.width);
    closeTo(resized.masks[0].height - before.masks[0].height, 16 / before.region.height);
    assert.deepEqual((await fixture("history", false)).masks, before.masks);
    assert.deepEqual((await fixture("history", true)).masks, resized.masks);
    await click(spot, 2, true);
    await click(point(await measure('[data-occlusion-resize-handle="e"]')));
    await browser("press", "ArrowRight");
    await browser("press", "Shift+ArrowRight");
    const nudged = await fixture("state");
    closeTo(nudged.masks[0].width - resized.masks[0].width, 11 / before.region.width, 1e-5);
    await click(point(await measure('[data-region-occlusion-edit] button[aria-pressed]')));
    const added = await drag(point(before.region, .06, .1), point(before.region, .16, .19));
    assert.equal(added.masks.length, 2);
    assert.equal(added.maskHandles, 16);
    await evaluate('[...document.querySelectorAll("[data-region-occlusion-edit] button")].find(button=>button.textContent==="删除选中遮盖").click()');
    assert.equal((await fixture("state")).masks.length, 1);
    assert.equal((await click([15, 15])).regionEdit, 0);
    return { handles: editing.maskHandles, resized: [20, 16], nudged: 11, added: added.masks.length };
  });

  for (const mode of ["pdf", "workspace", "html"]) await check(`${mode}：普通双击重选，Shift+双击挖空，字符投影和撤重`, async () => {
    await fixture("open", mode);
    await fixture("seed");
    if (mode === "workspace") await fixture("tool", "text");
    const spot = await fixture("char", 4, 5, .55);
    if (mode === "workspace") {
      const hit = await evaluate(`document.elementFromPoint(${spot.join(",")}).closest(".ms-text-layer") !== null`);
      assert.ok(hit, "命中 PDF 文本层穿透路径");
    }
    assert.equal((await click(spot)).menus, 1);
    const ordinary = await click(spot, 2);
    assert.equal(ordinary.menus, 0);
    assert.equal(ordinary.reselect, true);
    await browser("press", "Escape");
    const opened = await click(spot, 2, true);
    assert.equal(opened.clozeEdit, 1);
    assert.equal(opened.menus, 0);
    await drag(await fixture("char", 1, 2, .68), await fixture("char", 4, 5, .33));
    const first = await fixture("state");
    assert.equal(first.front, "甲乙{{𠮷}}丁戊己庚辛");
    assert.deepEqual(first.spans.map(span => [span.start, span.end, span.text]), [[2, 4, "𠮷"]]);
    const withNeighbor = await fixture("nested", 6, 7);
    assert.equal(withNeighbor.front, "甲乙{{𠮷}}丁戊{{己}}庚辛");
    const id = first.spans[0].id;
    const grip = edge => measure(`[data-cloze-handle="${edge}"][data-cloze-id="${id}"]`);
    const extended = await drag(point(await grip("end")), await fixture("char", 7, 8, .2), async () => {
      assert.equal(await evaluate('document.querySelector("[data-cloze-preview]").textContent'), "「𠮷丁戊」");
      assert.equal((await fixture("state")).front, withNeighbor.front);
    });
    assert.equal(extended.front, "甲乙{{𠮷丁戊}}{{己}}庚辛");
    const left = await drag(point(await grip("start")), await fixture("char", 1, 2, .14));
    assert.equal(left.front, "甲{{乙𠮷丁戊}}{{己}}庚辛");
    assert.equal(left.plain, parentText);
    assert.deepEqual(left.spans.map(span => [span.start, span.end]), [[1, 6], [6, 7]]);
    assert.ok(left.marks.filter(mark => mark.id === id).reduce((sum, mark) => sum + mark.box.width, 0) > first.marks[0].box.width);
    if (mode === "html") assert.equal(left.marks.filter(mark => mark.id === id).map(mark => mark.text).join(""), "乙𠮷丁戊");
    else assert.notDeepEqual(left.spans[0].pdfGeometry, first.spans[0].pdfGeometry);
    assert.deepEqual((await fixture("history", false)).spans, extended.spans);
    assert.deepEqual((await fixture("history", true)).spans, left.spans);
    await click(spot, 2, true);
    assert.equal((await fixture("state")).handles, 4);
    await browser("press", "Escape");
    const closed = await fixture("state");
    assert.equal(closed.clozeEdit, 0);
    assert.equal(closed.menus, 0);
    assert.deepEqual(left.errors, []);
    return { start: left.spans[0].start, end: left.spans[0].end, marks: left.marks.length, front: left.front };
  });
} finally {
  try { await fixture("close"); } finally { await browser("close"); server.close(); }
}
const passed = checks.filter(Boolean).length;
console.log(`${passed}/${checks.length} precision occlusion/cloze double-click checks passed`);
if (passed !== checks.length) process.exitCode = 1;
