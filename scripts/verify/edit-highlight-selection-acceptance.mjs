/**
 * [INPUT]: 真实 PDF Worker、PDF 与 HTML 批注控制器、生产样式和内存 Store。
 * [OUTPUT]: 选区几何、图片与遮盖、卡片正文保护、单步撤重和模式清理断言。
 * [POS]: 通过公开浏览器后端驱动摘录菜单、鼠标和键盘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser("edit-highlight-selection-" + process.pid, ...args);
const text = "Alpha bravo charlie delta echo foxtrot golf hotel india juliet";
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const rotation of [0, 90, 0]) {
  const page = pdf.addPage([570, 510]);
  page.setRotation(degrees(rotation));
  if (rotation) page.setCropBox(20, 15, 530, 480);
  // 让区域截图超过媒体外置阈值，验证落盘后仍能撤销。
  let seed = 42 + rotation;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 256) / 255;
  for (let x = 45; x < 520; x += 5) {
    for (let y = 45; y < 355; y += 5) {
      page.drawRectangle({ x, y, width: 5, height: 5, color: rgb(random(), random(), random()) });
    }
  }
  page.drawText(text, { x: 47, y: 403, size: 17, font });
}

const source = String.raw`
import { TFile, notices } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { HtmlAnnotationController } from "./src/word/htmlAnnot";
import { Store } from "./src/model/store";
import { sha256Hex } from "./src/utils/sha256";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const text = ${JSON.stringify(text)};
const fixtures = document.querySelector("#fixtures")!;
const frames = () => new Promise<void>(resolve => {
  const timeout = window.setTimeout(resolve, 150);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.clearTimeout(timeout);
    resolve();
  }));
});
const box = (element: Element) => element.getBoundingClientRect().toJSON();
let reader: ReaderView | undefined, controller: any, store: Store, file: TFile;
let page = 1, refresh = 0;
let files: Map<string, string | ArrayBuffer>;
const errors: string[] = [];
window.addEventListener("error", event => errors.push(String(event.error ?? event.message)));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));

async function close() {
  if (reader) { await reader.onClose(); reader.unload(); reader.containerEl.remove(); }
  else if (controller) await controller.destroy();
  reader = undefined;
  controller = undefined;
  fixtures.replaceChildren();
}

async function open(kind = "pdf") {
  await close();
  notices.length = 0;
  refresh = 0;
  page = 1;
  file = new TFile(kind === "pdf" ? "selection.pdf" : "selection.html");
  files = new Map();
  const bytes = kind === "pdf" ? await fetch("/selection.pdf").then(response => response.arrayBuffer()) : null;
  const rootSplit = {};
  const app: any = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file], getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes?.slice(0), on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
        write: async (path: string, value: string) => files.set(path, value), mkdir: async () => {},
        readBinary: async (path: string) => files.get(path), writeBinary: async (path: string, value: ArrayBuffer) => files.set(path, value),
        remove: async (path: string) => files.delete(path),
        rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: { rootSplit, leftSplit: {}, rightSplit: {}, getMostRecentLeaf: () => leaf,
      on: () => ({ off() {} }), offref(ref: any) { ref.off(); },
      onLayoutReady(callback: () => void) { callback(); }, requestSaveLayout() {},
    },
  };
  let disk: object = { settings: { backupEnabled: false } };
  store = new Store({ app, loadData: async () => structuredClone(disk),
    saveData: async (data: object) => { disk = structuredClone(data); } } as any);
  await store.load();
  Object.assign(store.settings, { readingMode: "paged", excerptPopup: false, assistiveExcerpt: false,
    autoCardOnRegion: true, autoNodeOnCard: false, autoReview: false, appleOcrEngine: false, tapPageEdges: false,
    excerptAutoExpandRect: true, nestedRegionOcclusion: true });
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  const plugin = { app, store, manifest: { id: "margin-study" }, viewEvents: {},
    refreshSidebar() { refresh++; }, refreshMindmap() { refresh++; }, ensureSplitLayout: async () => {} } as any;
  if (kind === "pdf") {
    reader = new ReaderView(leaf, plugin);
    leaf.view = reader;
    app.workspace.activeLeaf = leaf;
    reader.load();
    await reader.setState({ filePath: file.path, scale: 1, pdfContinuous: false }, {} as any);
    await reader.onOpen();
    controller = (reader as any).annController;
    const canvas = await navigate(1);
    return canvas;
  }
  fixtures.innerHTML = '<div class="ms-reader-root"><div class="ms-scroll"><article class="ms-doc-body"></article></div></div>';
  const sc = fixtures.querySelector<HTMLElement>(".ms-scroll")!;
  const body = fixtures.querySelector<HTMLElement>("article")!;
  controller = new HtmlAnnotationController(plugin, { getScrollContainer: () => sc, getBodyEl: () => body, getFilePath: () => file.path });
  await controller.loadForDoc(file.path);
  controller.setHtml('<section data-ms-section="selection"><p>' + text + '</p></section>');
  await frames();
  return true;
}

async function navigate(number: number) {
  page = number;
  await reader!.navigateToReference(page, [], undefined, false);
  await reader!.renderPage(page);
  await frames();
  return box(reader!.getPageRecord(page)!.canvas);
}

function textElement(): HTMLElement {
  return reader ? [...reader.getPageRecord(page)!.textLayer.querySelectorAll<HTMLElement>("span")]
    .find(span => span.textContent === text && !span.children.length)! : fixtures.querySelector("article p")!;
}

function textRange(start: number, end: number): Range {
  const range = document.createRange(), nodes = document.createTreeWalker(textElement(), NodeFilter.SHOW_TEXT);
  let offset = 0, found = false;
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text, next = offset + node.length;
    if (!found && start < next) { range.setStart(node, start - offset); found = true; }
    if (end <= next) { range.setEnd(node, end - offset); return range; }
    offset = next;
  }
  throw new Error("选区越过夹具正文");
}

function textDrag(start: number, end: number) {
  const left = textRange(start, start + 1).getBoundingClientRect();
  const right = textRange(end - 1, end).getBoundingClientRect();
  return [[left.left + left.width * .2, left.top + left.height / 2],
    [right.right - right.width * .2, right.top + right.height / 2]];
}

function seedText(start: number, end: number, type = "highlight", protect = "") {
  const range = textRange(start, end), target = controller.resolveSelection(range);
  if (!target) throw new Error("未解析初始文字");
  controller.commitAnnotation(target, type, "#ffe48a", range.toString(), { forceCard: true, showPopup: false, suppressNotice: true });
  const ann = controller.cache.at(-1);
  if (!ann.cardId) controller.makeCard(ann, "excerpt", true);
  const card = store.getCard(ann.cardId)!;
  const source = { page: ann.page, docPath: file.path, anchorAnnId: ann.id, text: ann.text };
  const patch: any = { sources: [source, { page: 9, docPath: "other.pdf", anchorAnnId: "other" }] };
  if (protect === "cloze") patch.front = "{{c1::" + ann.text + "}}";
  if (protect === "edited") patch.front = "  自己编辑的正文\n";
  if (protect === "merged") patch.mergedCards = [{ ...card, id: "member-" + card.id, anchorAnnId: undefined }];
  if (protect === "blocks") patch.excerptBlocks = [{ id: "block", text: ann.text, target }];
  if (protect === "trim") patch.front = " " + ann.text + " ";
  store.updateCard(card.id, patch);
  if (protect === "cloze") { ann.clozeSpans = [{ start: 1, end: 3 }]; controller.persist(); }
  controller.setAutomaticTextExcerpt(true);
  return ann.id;
}

async function image(value?: string) {
  if (!value) return null;
  const binary = value.startsWith("data:image/") ? Uint8Array.from(atob(value.split(",")[1]), char => char.charCodeAt(0))
    : files.get(value);
  if (!binary || typeof binary === "string") return value;
  const bitmap = await createImageBitmap(new Blob([binary]));
  const info = { hash: sha256Hex(binary), size: [bitmap.width, bitmap.height], external: !value.startsWith("data:") };
  bitmap.close();
  return info;
}

function mark(id: string) {
  return fixtures.querySelector<HTMLElement>('[data-ann-id="' + CSS.escape(id) + '"]:not(.ms-recall-mask,.ms-ann-note-indicator)');
}

async function state() {
  await frames();
  const annotations = await store.loadAnnotations(file.path);
  const ann = await Promise.all(annotations.map(async ({ image: value, ...ann }) => ({ ...ann, image: await image(value) })));
  const cards = await Promise.all(store.cards.map(async card => ({
    id: card.id, page: card.page, front: card.front, anchorAnnId: card.anchorAnnId, occlusions: card.occlusions,
    image: await image(card.image), images: await Promise.all((card.images ?? []).map(image)),
    sources: await Promise.all((card.sources ?? []).map(async ({ image: value, ...source }) => ({ ...source, image: await image(value) }))),
  })));
  const frame = fixtures.querySelector<HTMLElement>("[data-region-resize]");
  const handles = [...(frame?.querySelectorAll<HTMLElement>("[data-resize-handle]") ?? [])];
  return { ann, cards, marks: Object.fromEntries(ann.flatMap(item => {
    const element = mark(item.id);
    return element ? [[item.id, { box: box(element), pointer: getComputedStyle(element).pointerEvents,
      inlinePointer: element.style.pointerEvents, text: element.textContent }]] : [];
  })), handles: Object.fromEntries(handles.map(handle => [handle.dataset.resizeHandle, box(handle)])),
    directions: handles.map(handle => handle.dataset.resizeHandle),
    frame: frame ? box(frame) : null, inHandlesLayer: !!frame?.parentElement?.matches(".ms-overlay-handles-layer"),
    menu: [...document.querySelectorAll(".ms-ann-pop button")].map(button => button.textContent),
    lasso: controller.isLassoMode(), capture: !!fixtures.querySelector(".ms-lasso"), notices: notices.slice(), refresh,
    history: controller.getEditHistoryState(), library: store.getLibraryHistoryState().revision };
}

(window as any).selectionFixture = {
  open, close, state, navigate, textDrag, seedText, errors,
  lasso(on: boolean) { controller.setRegionMode(on); return true; },
  block(on: boolean) { controller.setBlockSelectionMode(on); return true; },
  handwriting(mode: string) { controller.setHandwritingMode(mode); return true; },
  menu(label: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>(".ms-ann-pop button")].find(item => item.textContent === label);
    if (!button) throw new Error("菜单缺少 " + label);
    return box(button);
  },
  action(label: string) {
    const button = [...fixtures.querySelectorAll<HTMLButtonElement>("[data-region-resize] button")].find(item => item.textContent === label);
    if (!button) throw new Error("调整工具条缺少 " + label);
    return box(button);
  },
  seedMasks(id: string, masks: unknown[]) {
    const ann = controller.cache.find((item: any) => item.id === id), card = store.getCard(ann.cardId)!;
    store.updateCard(card.id, { occlusions: masks, images: [card.image!, "manual.jpg"],
      sources: [{ page: ann.page, docPath: file.path, anchorAnnId: id, image: ann.image },
        { page: 9, docPath: "other.pdf", anchorAnnId: "other", image: "manual.jpg" }] } as any);
    return true;
  },
  reorderMasks(id: string) {
    const card = store.cards.find(card => card.anchorAnnId === id)!;
    const occlusions = card.occlusions?.map(mask => Object.fromEntries(Object.entries(mask).reverse()));
    store.applyLinkedSilentMutation(() => store.updateCard(card.id, { occlusions } as any));
    return true;
  },
  multiRegion(id: string) {
    const ann = controller.cache.find((item: any) => item.id === id);
    const next = { ...ann.rects[0], w: ann.rects[0].w / 3 };
    ann.rects = [...ann.rects, next];
    ann.pdfGeometry[0].rects = [...ann.pdfGeometry[0].rects, next];
    controller.persist();
    return true;
  },
  async history(redo: boolean) { await (redo ? controller.redoLastEdit() : controller.undoLastEdit()); return state(); },
  async flush() { await store.flush(); return state(); },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "edit-highlight-selection.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-obsidian", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve(project, "src/workspace/obsidian-fixture.txt"), namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "ts" }));
    builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "offline", namespace: "offline" }));
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: "export function request(){throw new Error('offline fixture');}" }));
  } }],
});
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{width:860px;height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0}article{padding:80px;font:20px sans-serif}</style><main id="fixtures" class="ms-study-workspace" data-reader-tool="hand"></main><script src="/fixture.js"></script>';
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
  ["/selection.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});

const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const fixture = (method, ...args) => evaluate("window.selectionFixture." + method + "(" + args.map(arg => JSON.stringify(arg)).join(",") + ")");
const point = (box, x = .5, y = .5) => [box.left + x * box.width, box.top + y * box.height];
const move = (xy, steps = 1) => browser("mouse", "move", ...xy.map(value => String(Math.round(value))), "--steps", String(steps));
const press = key => browser("press", key);
async function click(xy) {
  await move(xy);
  await browser("mouse", "down");
  await browser("mouse", "up");
}
async function drag(start, end) {
  await move(start);
  await browser("mouse", "down");
  try { await move(end, 10); }
  finally { await browser("mouse", "up"); }
  return fixture("state");
}
async function menu(label) { await click(point(await fixture("menu", label))); return fixture("state"); }
async function openMenu(id, x = .5, y = .5) {
  const state = await fixture("state");
  await click(point(state.marks[id].box, x, y));
  const { menu } = await fixture("state");
  const index = menu.indexOf("闪卡");
  assert.ok(index >= 0, "未打开标注菜单");
  assert.deepEqual(menu.slice(index, index + 3), ["闪卡", "填空卡", "摘录到…"]);
  return menu;
}
function actionsAreOrdered(labels, ...actions) {
  for (const label of actions) {
    const index = labels.indexOf(label);
    assert.ok(index > Math.max(labels.indexOf("加批注"), labels.indexOf("编辑批注")) && index < labels.indexOf("删除"), label);
  }
}
async function seedRegion(canvas) {
  await fixture("lasso", true);
  const result = await drag(point(canvas, .15, .24), point(canvas, .76, .77));
  await fixture("lasso", false);
  assert.equal(result.ann.length, 1);
  assert.equal(result.cards.length, 1);
  return result.ann[0].id;
}
function sameRegionContent(expected, actual) {
  const strip = ({ external, ...rest }) => rest;
  assert.deepEqual(actual.ann[0].rects, expected.ann[0].rects);
  assert.deepEqual(actual.ann[0].pdfGeometry, expected.ann[0].pdfGeometry);
  assert.deepEqual(strip(actual.ann[0].image), strip(expected.ann[0].image));
  assert.deepEqual(strip(actual.cards[0].image), strip(expected.cards[0].image));
  assert.deepEqual(actual.cards[0].occlusions, expected.cards[0].occlusions);
  assert.equal(actual.cards[0].page, expected.cards[0].page);
  assert.equal(actual.cards[0].sources[0]?.page, expected.cards[0].sources[0]?.page);
  assert.equal(actual.cards[0].sources[0]?.image?.hash, expected.cards[0].sources[0]?.image?.hash);
  assert.equal(actual.cards[0].images[0]?.hash, expected.cards[0].images[0]?.hash);
}
const mask = (id, x, y, width, height, points) => ({ id, x, y, width, height, points });
const inside = mask("inside", .27, .28, .17, .19, [{ x: .27, y: .28 }, { x: .44, y: .3 }, { x: .39, y: .47 }]);
const outside = mask("outside", .85, .85, .12, .12);
const near = (actual, expected, tolerance = 2) => assert.ok(Math.abs(actual - expected) <= tolerance, actual + " ≈ " + expected);
let passed = 0;
const failed = [];
async function check(name, run) {
  try { await run(); passed++; console.log("PASS", name); }
  catch (error) { failed.push(name); console.log("FAIL", name, error.stack); }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1140", "900");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "!!window.selectionFixture");

  await check("8 个手柄、图片像素、遮盖原位及落盘后单步撤重", async () => {
    const canvas = await fixture("open");
    const id = await seedRegion(canvas);
    await fixture("seedMasks", id, [inside, outside]);
    const before = await fixture("flush");
    assert.equal(before.ann[0].image.external, true);
    actionsAreOrdered(await openMenu(id, .1, .5), "调整选区", "重新框选");
    const resize = await menu("调整选区");
    assert.equal(resize.inHandlesLayer, true);
    assert.deepEqual(resize.directions, ["nw", "n", "ne", "e", "se", "s", "sw", "w"]);
    const start = point(resize.handles.se), end = [start[0] - 76, start[1] - 58];
    await move(start);
    await browser("mouse", "down");
    await move(end, 10);
    const preview = await fixture("state");
    near(preview.frame.width, resize.frame.width - 76);
    assert.deepEqual(preview.ann[0].rects, before.ann[0].rects);
    await browser("mouse", "up");
    const after = await fixture("flush");
    assert.equal(after.ann[0].image.external, true);
    assert.notDeepEqual(after.ann[0].pdfGeometry, before.ann[0].pdfGeometry);
    assert.equal(after.ann[0].pdfCoordinateSpace, "pdf");
    assert.equal(after.cards[0].anchorAnnId, id);
    assert.equal(after.cards[0].image.hash, after.ann[0].image.hash);
    assert.equal(after.cards[0].images[0].hash, after.ann[0].image.hash);
    assert.equal(after.cards[0].images[1], "manual.jpg");
    assert.equal(after.cards[0].sources[0].image.hash, after.ann[0].image.hash);
    assert.deepEqual(after.cards[0].sources[1], before.cards[0].sources[1]);
    near(after.ann[0].image.size[0], after.frame.width);
    near(after.ann[0].image.size[1], after.frame.height);
    assert.equal(after.cards[0].occlusions.length, 1);
    const remapped = after.cards[0].occlusions[0];
    assert.equal(remapped.id, inside.id);
    inside.points.forEach((point, index) => {
      near(before.marks[id].box.left + point.x * before.marks[id].box.width, after.marks[id].box.left + remapped.points[index].x * after.marks[id].box.width);
      near(before.marks[id].box.top + point.y * before.marks[id].box.height, after.marks[id].box.top + remapped.points[index].y * after.marks[id].box.height);
    });
    assert.match(after.notices.at(-1), /裁剪\/移除超界图片遮盖/);
    assert.equal(after.library, before.library);
    assert.ok(after.refresh > before.refresh);
    const edge = point(after.handles.w);
    const leftAdjusted = await drag(edge, [edge[0] + 18, edge[1]]);
    near(leftAdjusted.frame.left, after.frame.left + 18);
    await press("Shift+ArrowLeft");
    const keyed = await fixture("state");
    near(keyed.frame.left, after.frame.left + 8);
    await click(point(await fixture("action", "完成")));
    assert.equal((await fixture("state")).frame, null);
    await fixture("reorderMasks", id);
    sameRegionContent(leftAdjusted, await fixture("history", false));
    sameRegionContent(after, await fixture("history", false));
    sameRegionContent(before, await fixture("history", false));
    sameRegionContent(after, await fixture("history", true));
  });

  await check("重新框选、Esc、模式恢复、嵌套分流和跨页清空", async () => {
    const canvas = await fixture("open");
    const id = await seedRegion(canvas);
    await fixture("seedMasks", id, [inside]);
    const before = await fixture("state");
    await openMenu(id, .1, .5);
    assert.equal((await menu("重新框选")).lasso, true);
    await move(point(canvas, .2, .4));
    await browser("mouse", "down");
    await move(point(canvas, .38, .66), 7);
    assert.equal((await fixture("state")).capture, true);
    await press("Escape");
    await browser("mouse", "up");
    const cancelled = await fixture("state");
    sameRegionContent(before, cancelled);
    assert.equal(cancelled.lasso, false);
    assert.equal(cancelled.capture, false);
    assert.deepEqual(cancelled.history, before.history);
    await openMenu(id, .1, .5);
    await menu("重新框选");
    const result = await drag(point(canvas, .2, .35), point(canvas, .63, .7));
    assert.deepEqual(result.ann.map(ann => ann.id), [id]);
    assert.deepEqual(result.cards.map(card => card.id), [before.cards[0].id]);
    assert.equal(result.lasso, false);
    near(result.marks[id].box.left, point(canvas, .2, .35)[0]);
    sameRegionContent(before, await fixture("history", false));
    sameRegionContent(result, await fixture("history", true));
    await fixture("lasso", true);
    await openMenu(id, .1, .5);
    await menu("重新框选");
    await press("Escape");
    assert.equal((await fixture("state")).lasso, true);
    await fixture("lasso", false);
    await openMenu(id, .1, .5);
    await menu("重新框选");
    const rotated = await fixture("navigate", 2);
    const across = await drag(point(rotated, .22, .26), point(rotated, .63, .68));
    assert.deepEqual(across.ann.map(ann => ann.id), [id]);
    assert.equal(across.ann[0].page, 2);
    assert.equal(across.ann[0].pdfGeometry[0].page, 2);
    assert.equal(across.cards[0].page, 2);
    assert.equal(across.cards[0].sources[0].page, 2);
    assert.deepEqual(across.cards[0].occlusions, []);
    sameRegionContent(result, await fixture("history", false));
    sameRegionContent(across, await fixture("history", true));
  });

  await check("区域多矩形、点外收起、取消和切换工具", async () => {
    const canvas = await fixture("open");
    const id = await seedRegion(canvas);
    await openMenu(id);
    await menu("调整选区");
    await click(point(canvas, .84, .16));
    assert.equal((await fixture("state")).frame, null);
    await openMenu(id);
    await menu("调整选区");
    await click(point(await fixture("action", "取消")));
    assert.equal((await fixture("state")).frame, null);
    await openMenu(id);
    await menu("调整选区");
    await fixture("handwriting", "pen");
    assert.equal((await fixture("state")).frame, null);
    await fixture("handwriting", "off");
    await fixture("multiRegion", id);
    await openMenu(id);
    const multi = await menu("调整选区");
    assert.equal(multi.frame, null);
    assert.match(multi.notices.at(-1), /多块区域请使用「重新框选」/);
    assert.equal(multi.ann[0].rects.length, 2);
  });

  for (const [kind, type, protection] of [
    ["pdf", "highlight", "trim"], ["html", "highlight", ""],
    ["pdf", "underline", "edited"], ["html", "note", "cloze"],
    ["pdf", "strike", "merged"], ["html", "highlight", "blocks"],
  ]) {
    await check([kind, type, protection || "untouched", "文字重选及撤重"].join(" "), async () => {
      await fixture("open", kind);
      const id = await fixture("seedText", 0, 11, type, protection);
      const before = await fixture("state");
      const labels = await openMenu(id);
      actionsAreOrdered(labels, "重选范围");
      const active = await menu("重选范围");
      if (kind === "pdf") assert.equal(active.marks[id].inlinePointer, "none");
      await press("Escape");
      const cancelled = await fixture("state");
      assert.deepEqual(cancelled.ann, before.ann);
      assert.deepEqual(cancelled.history, before.history);
      if (kind === "pdf") assert.equal(cancelled.marks[id].pointer, "auto");
      await openMenu(id);
      await menu("重选范围");
      const [start, end] = await fixture("textDrag", 6, 24);
      const after = await drag(start, end);
      assert.deepEqual(after.ann.map(ann => ann.id), [id]);
      assert.equal(after.ann[0].text, text.slice(6, 24));
      if (kind === "pdf") {
        assert.notDeepEqual(after.ann[0].pdfGeometry, before.ann[0].pdfGeometry);
        assert.equal(after.marks[id].pointer, "auto");
      } else {
        assert.equal(after.ann[0].range.exact, text.slice(6, 24));
        assert.ok(after.marks[id].text.includes("bravo"));
      }
      assert.deepEqual(after.cards.map(card => card.id), [before.cards[0].id]);
      const syncFront = !protection || protection === "trim";
      assert.equal(after.cards[0].front, syncFront ? text.slice(6, 24) : before.cards[0].front);
      assert.match(after.notices.at(-1), syncFront ? /同步卡片正文/ : /保留原内容/);
      if (protection === "cloze") assert.equal(after.ann[0].clozeSpans, undefined);
      assert.equal(after.library, before.library);
      assert.deepEqual(after.menu, []);
      assert.equal(after.history.undoLabel, "重选高亮范围");
      const undone = await fixture("history", false);
      assert.deepEqual(undone.ann, before.ann);
      assert.deepEqual(undone.cards, before.cards);
      const redone = await fixture("history", true);
      assert.deepEqual(redone.ann, after.ann);
      assert.deepEqual(redone.cards, after.cards);
    });
  }

  await check("PDF 文字跨页重选更新来源并保留卡片正文", async () => {
    await fixture("open");
    const id = await fixture("seedText", 0, 11, "highlight", "edited");
    const before = await fixture("state");
    await openMenu(id);
    await menu("重选范围");
    await fixture("navigate", 3);
    const after = await drag(...await fixture("textDrag", 6, 24));
    assert.equal(after.ann[0].page, 3);
    assert.equal(after.ann[0].text, text.slice(6, 24));
    assert.equal(after.cards[0].page, 3);
    assert.equal(after.cards[0].sources[0].page, 3);
    assert.equal(after.cards[0].front, before.cards[0].front);
    assert.equal(after.cards[0].sources[0].text, before.cards[0].sources[0].text);
    assert.deepEqual(after.cards[0].sources[1], before.cards[0].sources[1]);
    const undone = await fixture("history", false);
    assert.deepEqual(undone.ann, before.ann);
    assert.deepEqual(undone.cards, before.cards);
    const redone = await fixture("history", true);
    assert.deepEqual(redone.ann, after.ann);
    assert.deepEqual(redone.cards, after.cards);
  });

  await check("块选择和文档释放清理文字穿透", async () => {
    await fixture("open");
    const id = await fixture("seedText", 0, 11);
    await openMenu(id);
    assert.equal((await menu("重选范围")).marks[id].inlinePointer, "none");
    await fixture("block", true);
    await fixture("block", false);
    assert.equal((await fixture("state")).marks[id].pointer, "auto");
    await openMenu(id);
    await menu("重选范围");
    await fixture("open", "html");
    const otherId = await fixture("seedText", 0, 11);
    const original = await fixture("state");
    await press("Escape");
    assert.deepEqual((await fixture("state")).ann.map(ann => ann.id), [otherId]);
    assert.deepEqual((await fixture("state")).history, original.history);
  });

  assert.deepEqual(await evaluate("window.selectionFixture.errors"), [], "浏览器错误");
  assert.deepEqual(failed, [], "高亮选区验收失败");
  console.log("edit-highlight-selection:", passed + "/" + passed);
} finally {
  await fixture("close").catch(() => {});
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
