/**
 * [INPUT]: 生产样式、真实 PDF 阅读器和 Store、合成宿主与 PDF。
 * [OUTPUT]: 区域遮盖的几何、复习、预览、删除和撤重断言。
 * [POS]: 通过公开浏览器后端驱动可信鼠标与键盘输入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser(`pdf-nested-region-occlusion-${process.pid}`, ...args);
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const rotation of [0, 90]) {
  const page = pdf.addPage([520, 480]);
  page.setRotation(degrees(rotation));
  if (rotation) page.setCropBox(25, 20, 470, 440);
  page.drawRectangle({ x: 60, y: 60, width: 350, height: 350, color: rgb(0.8, 0.86, 0.95) });
  page.drawText("A long line that extends past the region on both sides", { x: 50, y: 300, size: 18, font });
}

const source = String.raw`
import { TFile, notices } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const frames = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const file = new TFile("masks.pdf");
const errors: string[] = [];
window.addEventListener("error", event => errors.push(String(event.error ?? event.message)));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
let reader: ReaderView;
let store: Store;
let controller: any;
let page = 1;
let deckId: string | undefined;
let sidebarRefresh = 0, mindmapRefresh = 0;

const box = (element: Element) => element.getBoundingClientRect().toJSON();
const record = () => reader.getPageRecord(page)!;
const masks = () => Array.from(document.querySelectorAll<HTMLElement>(".ms-region-occlusion")).map(element => ({
  id: element.dataset.maskId, parent: element.parentElement!.dataset.annId, box: box(element), clipPath: getComputedStyle(element).clipPath,
}));
const visibleRegion = (id: string) => box(record().annLayer.querySelector("[data-ann-id=" + CSS.escape(id) + "]")!);

async function close() {
  if (!reader) return;
  await reader.onClose();
  reader.unload();
  reader.containerEl.remove();
}

async function open(nextPage = 1, settings = {}, scale = 1) {
  await close();
  page = nextPage;
  deckId = undefined;
  const bytes = await fetch("/masks.pdf").then(response => response.arrayBuffer());
  const files = new Map<string, string>();
  const rootSplit = {};
  const app: any = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file], getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes.slice(0), on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
        write: async (path: string, value: string) => files.set(path, value), mkdir: async () => {},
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
  if (store.settings.nestedRegionOcclusion !== true) throw new Error("新设置必须默认开启");
  delete store.settings.nestedRegionOcclusion;
  Object.assign(store.settings, { readingMode: "paged", excerptPopup: false, assistiveExcerpt: false,
    autoCardOnRegion: true, autoNodeOnCard: false, autoReview: false, appleOcrEngine: false, tapPageEdges: false, ...settings });
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  const plugin = { app, store, manifest: { id: "margin-study" }, viewEvents: {},
    refreshSidebar() { sidebarRefresh++; }, refreshMindmap() { mindmapRefresh++; }, ensureSplitLayout: async () => {} } as any;
  reader = new ReaderView(leaf, plugin);
  leaf.view = reader;
  app.workspace.activeLeaf = leaf;
  reader.load();
  await reader.setState({ filePath: file.path, scale, pdfContinuous: false }, {} as any);
  await reader.onOpen();
  await reader.navigateToReference(page, [], undefined, false);
  await reader.renderPage(page);
  await frames();
  controller = (reader as any).annController;
  reader.setRegionMode(true);
  controller.setContinuousExcerptPen("region");
  return { canvas: box(record().canvas), rotation: record().viewport!.rotation, scale: reader.getScale(),
    text: box(record().textLayer.querySelector("span:not(.markedContent)")!) };
}

async function state() {
  await frames();
  return {
    regions: (await store.loadAnnotations(file.path)).filter(ann => ann.type === "region").map(ann => ({
      id: ann.id, cardId: ann.cardId, box: visibleRegion(ann.id),
    })),
    cards: store.cards.map(card => ({ id: card.id, anchorAnnId: card.anchorAnnId, image: !!card.image, masks: card.occlusions ?? [] })),
    masks: masks(), notices: notices.slice(), popup: !!document.querySelector(".ms-ann-pop,.ms-modal-bg"),
    questions: deckId ? store.pendingQuestionsForDeck(deckId) : [], refresh: [sidebarRefresh, mindmapRefresh],
  };
}

function enroll(cardId: string) {
  const deck = store.createReviewDeck("遮盖验收");
  deckId = deck.id;
  store.enqueueReviewInDeck([cardId], deck.id);
  return true;
}

async function toggleInWorkspace() {
  const leaf: any = { app: reader.app, updateHeader() {}, getRoot: () => ({}) };
  const workspace = new StudyWorkspaceView(leaf, { app: reader.app, store, viewEvents: {} } as any);
  workspace.load();
  await workspace.onOpen();
  try {
    (workspace as any).openReadingPreferences("Excerpt");
    const input = workspace.containerEl.querySelector<HTMLInputElement>('input[aria-label="区域摘录内再框选默认添加图片遮盖"]')!;
    const initial = input.checked;
    input.click();
    return [initial, store.settings.nestedRegionOcclusion];
  } finally {
    await workspace.onClose();
    workspace.unload();
    workspace.containerEl.remove();
  }
}

(window as any).maskFixture = { open, state, close, enroll, toggleInWorkspace, errors,
  set(key: string, value: unknown) { (store.settings as any)[key] = value; return true; },
  lasso(on: boolean) { reader.setRegionMode(on); return true; },
  continuous(on: boolean) { reader.setContinuousExcerpt(on); return reader.getContinuousExcerpt().active; },
  external(cardId: string, occlusions: any[]) { store.updateCard(cardId, { occlusions }); return true; },
  async history(redo: boolean) { await (redo ? controller.redoLastEdit() : controller.undoLastEdit()); return state(); },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "pdf-nested-region-occlusion.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-obsidian", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve(project, "src/workspace/obsidian-fixture.txt"), namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "ts" }));
    builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "offline", namespace: "offline" }));
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: "export function request(){throw new Error('offline fixture');}" }));
  } }],
});
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{width:860px;height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0}</style><main id="fixtures"></main><script src="/fixture.js"></script>';
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
  ["/masks.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});

const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const fixture = (method, ...args) => evaluate(`window.maskFixture.${method}(${args.map(arg => JSON.stringify(arg)).join(",")})`);
const point = (box, x, y) => [Math.round(box.left + x * box.width), Math.round(box.top + y * box.height)];
const move = (xy, steps) => browser("mouse", "move", ...xy.map(String), "--steps", String(steps));
async function drag(box, [x1, y1, x2, y2], shift = false) {
  const start = point(box, x1, y1), end = point(box, x2, y2);
  if (shift) {
    const send = (type, [x, y], buttons) => browser("cdp", "Input.dispatchMouseEvent",
      JSON.stringify({ type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons, modifiers: 8, clickCount: 1 }));
    await send("mousePressed", start, 1);
    await send("mouseMoved", end, 1);
    await send("mouseReleased", end, 0);
    return fixture("state");
  }
  await move(start, 1);
  await browser("mouse", "down");
  try { await move(end, 10); }
  finally { await browser("mouse", "up"); }
  return fixture("state");
}
function geometry(mask, expected) {
  assert.ok(mask?.id, "没有生成图片遮盖");
  const actual = [mask.x, mask.y, mask.width, mask.height];
  assert.ok(actual.every((value, i) => value >= 0 && value <= 1 && Math.abs(value - expected[i]) <= 0.03),
    `实际 ${actual}，预期 ${expected}`);
  assert.ok(mask.x + mask.width <= 1.000001 && mask.y + mask.height <= 1.000001);
  return actual;
}
const cases = [];
async function check(name, run) {
  try { console.log("PASS", name, JSON.stringify(await run())); cases.push(true); }
  catch (error) { console.log("FAIL", name, error.stack); cases.push(false); }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1140", "900");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "!!window.maskFixture");

  let normal;
  await check("普通页：旧设置默认、复习队列、原位预览与单提示", async () => {
    const { canvas, rotation } = await fixture("open");
    assert.equal(rotation, 0);
    const before = await drag(canvas, [0.15, 0.2, 0.72, 0.63]);
    assert.equal(before.regions.length, 1);
    assert.equal(before.cards.length, 1);
    const [region] = before.regions;
    const [card] = before.cards;
    assert.ok(card.image && card.anchorAnnId === region.id);
    await fixture("enroll", card.id);
    assert.deepEqual((await fixture("state")).questions.map(question => question.kind), ["basic"]);
    await fixture("set", "excerptPopup", true);
    const result = await drag(region.box, [0.2, 0.31, 0.54, 0.59]);
    assert.equal(result.regions.length, 1);
    assert.equal(result.cards.length, 1);
    assert.equal(result.cards[0].masks.length, 1);
    const [mask] = result.cards[0].masks;
    const measured = geometry(mask, [0.2, 0.31, 0.34, 0.28]);
    assert.deepEqual(result.masks.map(item => [item.id, item.parent]), [[mask.id, region.id]]);
    assert.deepEqual(result.questions.map(question => [question.kind, question.maskId]), [["occlusion", mask.id]]);
    assert.deepEqual(result.notices.slice(before.notices.length), ["已为区域摘录添加图片遮盖"]);
    assert.equal(result.popup, false);
    assert.ok(result.refresh.every((count, i) => count > before.refresh[i]));
    normal = { region, card, mask };
    return { measured, questions: result.questions.map(question => question.kind), popup: result.popup };
  });

  await check("预览、命中、撤重、外部多边形与同一遮盖冲突保护", async () => {
    const { region, card, mask } = normal;
    assert.equal((await fixture("history", false)).masks.length, 0);
    const restored = await fixture("history", true);
    assert.deepEqual(restored.cards[0].masks, [mask]);
    const existing = restored.masks[0];
    const hit = point(existing.box, 0.5, 0.5);
    assert.equal(await evaluate(`document.elementFromPoint(${hit.join(",")}).dataset.maskId`), mask.id);
    const added = await drag(region.box, [0.3, 0.4, 0.68, 0.66]);
    assert.equal(added.cards[0].masks.length, 2, "从已有遮盖发起套索仍能追加");
    assert.equal(added.popup, false);
    const [first, second] = added.cards[0].masks;
    const polygon = { id: "external-polygon", x: 0.64, y: 0.12, width: 0.2, height: 0.2,
      points: [{ x: 0.64, y: 0.12 }, { x: 0.84, y: 0.12 }, { x: 0.74, y: 0.32 }] };
    const reordered = Object.fromEntries(Object.entries(second).reverse());
    await fixture("external", card.id, [first, reordered, polygon]);
    let result = await fixture("state");
    assert.match(result.masks.find(item => item.id === polygon.id).clipPath, /^polygon\(/);
    result = await fixture("history", false);
    assert.deepEqual(result.cards[0].masks, [first, polygon]);
    result = await fixture("history", true);
    assert.deepEqual(result.cards[0].masks, [first, second, polygon]);
    const changed = { ...second, label: "外部修订" };
    await fixture("external", card.id, [first, changed, polygon]);
    result = await fixture("history", false);
    assert.deepEqual(result.cards[0].masks, [first, changed, polygon]);
    assert.equal((await fixture("history", true)).cards[0].masks.length, 3);
    await fixture("lasso", false);
    const [x, y] = point(result.masks.find(item => item.id === first.id).box, 0.2, 0.2);
    await move([x, y], 1);
    await browser("mouse", "down");
    await browser("mouse", "up");
    assert.deepEqual((await fixture("state")).cards[0].masks, [first, changed, polygon]);
    assert.equal(await evaluate('document.activeElement.dataset.maskSelected'), "true");
    assert.equal((await fixture("state")).popup, false);
    await browser("press", "Delete");
    const deleted = await fixture("state");
    assert.deepEqual(deleted.cards[0].masks, [changed, polygon]);
    assert.equal(deleted.popup, false);
    assert.deepEqual(deleted.notices.slice(result.notices.length + 1), ["已删除图片遮盖，可撤销"]);
    assert.deepEqual((await fixture("history", false)).cards[0].masks, [first, changed, polygon]);
    assert.deepEqual((await fixture("history", true)).masks.map(item => item.id), [changed.id, polygon.id]);
    return { liveMasks: deleted.masks.length, polygon: deleted.masks[1].clipPath };
  });

  await check("90° 旋转、裁边和缩放：按视口归一化和边缘裁切", async () => {
    const { canvas, rotation, scale } = await fixture("open", 2, {}, 1.2);
    assert.equal(rotation, 90);
    assert.equal(scale, 1.2);
    const before = await drag(canvas, [0.16, 0.2, 0.7, 0.59]);
    const result = await drag(before.regions[0].box, [0.59, 0.38, 1.05, 0.68]);
    assert.equal(result.regions.length, 1);
    assert.equal(result.cards.length, 1);
    assert.equal(result.masks[0].parent, before.regions[0].id);
    return { rotation, scale, measured: geometry(result.cards[0].masks[0], [0.59, 0.38, 0.41, 0.3]) };
  });

  await check("无卡片父区域：自动成卡，撤重只修改遮盖", async () => {
    const { canvas } = await fixture("open", 1, { autoCardOnRegion: false });
    const before = await drag(canvas, [0.14, 0.22, 0.74, 0.64]);
    assert.equal(before.cards.length, 0);
    const result = await drag(before.regions[0].box, [0.21, 0.22, 0.54, 0.57]);
    assert.equal(result.regions.length, 1);
    assert.equal(result.cards.length, 1);
    assert.equal(result.regions[0].cardId, result.cards[0].id);
    assert.ok(result.cards[0].image);
    assert.deepEqual(result.notices.slice(before.notices.length), ["已为区域摘录添加图片遮盖"]);
    const undo = await fixture("history", false);
    assert.equal(undo.cards[0].id, result.cards[0].id);
    assert.equal(undo.cards[0].masks.length, 0);
    assert.equal((await fixture("history", true)).masks.length, 1);
    return geometry(result.cards[0].masks[0], [0.21, 0.22, 0.33, 0.35]);
  });

  await check("低于 80% 重叠、Shift、关闭开关、连续摘录与最小父区域", async () => {
    const { canvas } = await fixture("open");
    const outer = (await drag(canvas, [0.13, 0.17, 0.64, 0.55])).regions[0];
    const edge = await drag(outer.box, [0.7, 0.2, 1.1, 0.5]);
    assert.equal(edge.regions.length, 2);
    assert.equal(edge.masks.length, 0);
    const shifted = await drag(outer.box, [0.14, 0.16, 0.56, 0.68], true);
    assert.equal(shifted.regions.length, 3);
    const smaller = shifted.regions.find(region => !edge.regions.some(prior => region.id === prior.id));
    const chosen = await drag(smaller.box, [0.22, 0.2, 0.66, 0.7]);
    assert.equal(chosen.regions.length, 3);
    assert.deepEqual(chosen.masks.map(mask => mask.parent), [smaller.id]);
    await fixture("set", "nestedRegionOcclusion", false);
    const disabled = await drag(outer.box, [0.03, 0.7, 0.33, 0.96]);
    assert.equal(disabled.regions.length, 4);
    assert.equal(disabled.masks.length, 1);
    await fixture("set", "nestedRegionOcclusion", true);
    assert.equal(await fixture("continuous", true), true);
    const continuous = await drag(outer.box, [0.51, 0.72, 0.93, 0.97]);
    assert.equal(continuous.regions.length, 5);
    assert.equal(continuous.masks.length, 1);
    return { regions: continuous.regions.length, masks: continuous.masks.length };
  });

  await check("横向吸附开启：命中文字行仍保留内框宽度", async () => {
    const { canvas, text } = await fixture("open");
    const before = await drag(canvas, [0.31, 0.2, 0.68, 0.61]);
    const outer = before.regions[0].box;
    const textCenter = (text.top + text.height / 2 - outer.top) / outer.height;
    assert.ok(textCenter > 0.12 && textCenter < 0.88 && text.left < outer.left && text.right > outer.right,
      "文字行必须穿过内框并延伸到外框两侧");
    await fixture("set", "excerptAutoExpandRect", true);
    const result = await drag(outer, [0.27, textCenter - 0.08, 0.53, textCenter + 0.08]);
    assert.equal(result.regions.length, 1);
    return geometry(result.cards[0].masks[0], [0.27, textCenter - 0.08, 0.26, 0.16]);
  });

  await check("同尺寸重画：继续创建独立区域", async () => {
    const { canvas } = await fixture("open", 1, { autoCardOnRegion: false });
    const bounds = [0.14, 0.22, 0.74, 0.64];
    await drag(canvas, bounds);
    await fixture("set", "autoCardOnRegion", true);
    const result = await drag(canvas, bounds);
    assert.equal(result.regions.length, 2);
    assert.equal(result.cards.length, 1);
    assert.equal(result.regions[1].id, result.cards[0].anchorAnnId);
    assert.equal(result.masks.length, 0);
    return { regions: result.regions.length, cards: result.cards.length };
  });

  await check("工作区 Excerpt 开关默认开启且写入共享设置", async () => {
    await fixture("open");
    const toggle = await fixture("toggleInWorkspace");
    assert.deepEqual(toggle, [true, false]);
    return toggle;
  });

  const errors = await evaluate("window.maskFixture.errors");
  assert.deepEqual(errors, [], "浏览器错误");
  assert.equal(cases.filter(Boolean).length, cases.length, "区域遮盖验收未全过");
  console.log(`pdf-nested-region-occlusion: ${cases.length}/${cases.length}`);
} finally {
  await fixture("close").catch(() => {});
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
