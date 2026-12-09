/**
 * [INPUT]: 使用生产工作区、PDF 阅读器、脑图与样式。以合成 PDF 和内存储存替代用户文档与库。
 * [OUTPUT]: 关闭脑图稳态、标注聚焦几何、挖空和图片遮盖的浏览器断言。
 * [POS]: 通过公开验收入口运行 FB7-04。浏览器启动和关闭交给共享后端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const marks = [
  { id: "highlight", type: "highlight", text: "First highlight", y: 770 },
  { id: "region", type: "region", text: "First region", y: 725 },
  { id: "new-text", type: "highlight", text: "Second highlight", y: 680 },
  { id: "new-region", type: "region", text: "Second region", y: 635 },
];
const source = String.raw`
import { TFile } from "obsidian";
import MarginStudyPlugin from "./src/main";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { displayedExcerptBlocks } from "./src/cards/excerptBlocks";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const file = new TFile("Focus.pdf");
const pdf = fetch("/fixture.pdf").then(response => response.arrayBuffer());
const sidecars = new Map();
const app = {
  vault: {
    configDir: ".obsidian", getFiles: () => [file],
    getAbstractFileByPath: path => path === file.path ? file : null,
    readBinary: async () => (await pdf).slice(0), on: () => ({ off() {} }),
    adapter: {
      exists: async path => sidecars.has(path) || path === file.path,
      read: async path => sidecars.get(path),
      write: async (path, data) => { sidecars.set(path, data); },
      writeBinary: async (path, data) => { sidecars.set(path, data); },
      mkdir: async () => {},
      remove: async path => { sidecars.delete(path); },
      rename: async (from, to) => { sidecars.set(to, sidecars.get(from)); sidecars.delete(from); },
    },
  },
  workspace: {
    on: () => ({ off() {} }), requestSaveLayout() {}, revealLeaf: async () => {},
    getMostRecentLeaf: () => leaf, getLeavesOfType: () => [leaf], setActiveLeaf() {},
  },
};
const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
const plugin = new MarginStudyPlugin(app);
plugin.manifest = { id: "margin-study" };
const store = plugin.store = new Store(plugin);
let workspace;
const paints = async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
};
const map = () => document.querySelector(".ms-workspace-map .ms-mindmap");
const clozeNode = () => document.querySelector('.ms-node[data-id="node-region"]');
const image = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='navy'/%3E%3C/svg%3E";
function addCard(id, front, patch = {}) {
  store.addCard({ id, type: "excerpt", docPath: file.path, anchorAnnId: id, front,
    tags: [], links: [], createdAt: "2026-12-09", ...patch });
}
async function open(marks) {
  await store.load();
  store.settings.autoReview = false;
  store.settings.autoNodeOnCard = true;
  store.setEffectiveSceneSettings({ autoCardOnHighlight: false, excerptPopup: false });
  const set = store.createStudySet("Link focus", [file.path]);
  store.setStudyInterface(set.id, "traditional");
  addCard("highlight", "First highlight");
  addCard("region", "{{重点词}} 和 {{c1::关键词::提示}}", {
    // 旧摘录块缺挖空标记，显示层应从正文保留完整边界。
    excerptBlocks: [{ id: "text", text: "重点词 和 关键词" }, { id: "image", image }],
    image,
    // 遮盖位于左侧，区域标注中心仍可通过真实指针选中。
    occlusions: [{ id: "picture", x: .12, y: .15, width: .26, height: .5 }],
  });
  addCard("plain-cloze", "普通正文 {{<字面文本>}}");
  for (const [index, id] of ["highlight", "region", "plain-cloze"].entries()) {
    store.addNode({ id: "node-" + id, cardId: id, canvasId: store.activeCanvasId,
      x: 900 + 600 * index, y: 750 + 300 * index, parentId: null, collapsed: false, title: id });
  }
  await store.saveAnnotationsNow(file.path, marks.map(({ id, type, text, y }, index) => ({
    id, docPath: file.path, docKind: "pdf", page: 1, type, text, color: "#ffffad",
    createdAt: "2026-12-09", pdfCoordinateSpace: "pdf", rects: [{ x: 48, y: y - 3, w: 150, h: 20 }],
    ...(index < 2 ? { cardId: id } : {}),
  })));
  workspace = plugin.studyWorkspace = leaf.view = new StudyWorkspaceView(leaf, plugin);
  workspace.load();
  await workspace.onOpen();
  await workspace.openFile(file);
  await workspace.setState({ ...workspace.getState(), linkMode: "both", auxiliary: "cards", mindmap: true });
  await paints();
  return { zoom: store.settings.mindmapAutoFocusZoom, cloze: store.settings.mindmapShowClozeAnswers };
}
function state() {
  const scroll = map();
  const selected = scroll.querySelector(".ms-node.is-selected");
  const viewport = scroll.getBoundingClientRect();
  const rect = selected?.getBoundingClientRect();
  return {
    visible: workspace.isMindmapVisible(),
    mapDisplay: getComputedStyle(scroll.closest(".ms-workspace-map")).display,
    auxiliary: scroll.closest(".ms-study-workspace").dataset.auxiliary,
    boardSelection: document.querySelector(".ms-workspace-auxiliary .ms-board-card.is-selected")?.dataset.cardId,
    boardCards: [...document.querySelectorAll(".ms-workspace-auxiliary .ms-board-card")].map(card => card.dataset.cardId),
    cards: store.cards.length,
    focused: selected?.dataset.id,
    scale: workspace.renderer.captureViewport().scale,
    dx: rect ? Math.abs(rect.x + rect.width / 2 - viewport.x - scroll.clientLeft - scroll.clientWidth / 2) : null,
    dy: rect ? Math.abs(rect.y + rect.height / 2 - viewport.y - scroll.clientTop - scroll.clientHeight / 2) : null,
    pulses: selected?.getAnimations().map(animation => animation.effect.getTiming().duration) ?? [],
  };
}
function clozeState() {
  const node = clozeNode();
  const preview = node.querySelector("[data-image-mask-preview]");
  const button = node.querySelector("[data-image-mask]");
  const clozes = [...node.querySelectorAll(".ms-cloze[data-mindmap-cloze=visible]")];
  const rect = preview?.getBoundingClientRect();
  const painted = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  return {
    clozes: clozes.map(span => span.textContent),
    underlines: clozes.map(span => getComputedStyle(span).textDecorationStyle),
    plainAnswer: document.querySelector('[data-id="node-plain-cloze"] [data-mindmap-cloze=visible]')?.textContent,
    text: node.textContent,
    preview: preview?.dataset.imageMaskPreview,
    previewClass: preview?.classList.contains("is-preview"),
    previewColor: preview && getComputedStyle(preview).backgroundColor,
    pointerEvents: preview && getComputedStyle(preview).pointerEvents,
    previewHitsImage: painted?.classList.contains("ms-node-img"),
    previewHitClass: painted?.className,
    previewBox: rect?.toJSON(),
    masks: store.getCard("region").occlusions?.map(mask => mask.id),
    hidden: button?.getAttribute("aria-pressed"),
    maskColor: button && getComputedStyle(button).backgroundColor,
    remaining: node.querySelector("[data-card-remaining]")?.textContent,
  };
}
Object.assign(window, { fixture: {
  open, state, clozeState, paints,
  cardForMark: anchorAnnId => store.cards.find(card => card.anchorAnnId === anchorAnnId)?.id,
  zoom: scale => workspace.renderer.restoreViewport({ scale, x: 2000, y: 1500 }),
  disableZoom: () => { store.settings.mindmapAutoFocusZoom = false; return true; },
  revealDirect: () => workspace.renderer.revealCard("region"),
  setMode: async patch => { await workspace.setState({ ...workspace.getState(), ...patch }); await paints(); return state(); },
  normalCloze: async value => {
    store.settings.mindmapShowClozeAnswers = value;
    workspace.renderer.requestRender(false);
    await paints();
    return clozeState();
  },
  recall: async enabled => {
    workspace.root.toggleAttribute("data-recall-mask-emphasis-images", enabled);
    workspace.root.querySelector(".ms-reader-root").classList.toggle("ms-recall", enabled);
    workspace.renderer.render();
    await paints();
    return clozeState();
  },
  graphReview: async mode => {
    workspace.renderer.setReviewMode(mode);
    await paints();
    return clozeState();
  },
  excerptBlocks: () => [false, true].map(revealCloze =>
    displayedExcerptBlocks(store.getCard("region"), { revealCloze }).map(block => block.text ?? block.id)),
  close: async () => { await workspace.onClose(); workspace.unload(); await store.flush(); return true; },
} });
`;

const pdf = await PDFDocument.create();
const page = pdf.addPage([595, 842]);
for (const { text, y } of marks) page.drawText(text, { x: 52, y, size: 14 });
const hostSource = await readFile(join(root, "src/workspace/obsidian-fixture.txt"), "utf8");
const bundle = await build({
  stdin: { contents: source, resolveDir: root, sourcefile: "mindmap-link-focus-fixture.ts", loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "synthetic-host" }));
    builder.onResolve({ filter: /^(http|crypto)$/ }, args => ({ path: args.path, namespace: "synthetic-host" }));
    builder.onLoad({ filter: /.*/, namespace: "synthetic-host" }, ({ path }) => ({
      contents: path === "obsidian" ? hostSource : "export function createServer() {} export function randomBytes() {}",
      loader: "ts", resolveDir: root,
    }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
    <style>body{margin:0}.test-item-view{height:100dvh;display:flex;flex-direction:column}
    .test-item-view>.view-content{flex:1;min-height:0}</style>
    <body class="theme-light"><main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/styles.css", ["text/css", await readFile(join(root, "styles.css"))]],
  ["/fixture.pdf", ["application/pdf", await pdf.save()]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
const browser = (...args) => runBrowser(`marginstudy-mindmap-link-focus-${process.pid}`, ...args);
const evaluate = async script => JSON.parse((await browser("eval", script)).stdout);
const waitFor = script => browser("wait", "--fn", script);
const readState = () => evaluate("fixture.state()");
const clickMark = id => browser("click", `.ms-ann-layer [data-ann-id="${id}"]`);
const menuAction = label => browser("click", `.ms-ann-pop button:text-is(${JSON.stringify(label)})`);
const toggleMap = '[aria-label="显示或隐藏脑图"]';
const results = [];
async function check(name, run) {
  try {
    results.push({ name, passed: true, data: await run() });
    console.log(`PASS ${name}`);
  } catch (error) {
    const state = await evaluate("({ workspace: fixture.state(), cloze: fixture.clozeState() })").catch(() => null);
    results.push({ name, passed: false, error: String(error), state });
    console.error(`FAIL ${name}: ${error.stack}`);
  }
}
function assertClosed(state) {
  assert.equal(state.visible, false, JSON.stringify(state));
  assert.equal(state.mapDisplay, "none");
  assert.equal(state.auxiliary, "cards");
}
function assertCentered(state, id, low, high = low) {
  assert.equal(state.focused, `node-${id}`);
  assert.ok(state.scale >= low && state.scale <= high, JSON.stringify(state));
  assert.ok(state.dx < 12 && state.dy < 12, JSON.stringify(state));
}

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("set", "viewport", "1440", "900");
  await waitFor("typeof window.fixture?.open === 'function'");
  assert.deepEqual(await evaluate(`fixture.open(${JSON.stringify(marks)})`), { zoom: true, cloze: true });
  await waitFor("document.querySelector('.ms-ann-layer [data-ann-id=new-region]')");
  await browser("click", '[aria-label="移动与选择"]');
  await check("PR-04 标注点选与连续摘录保留双栏，显式跳转打开脑图", async () => {
    await browser("click", toggleMap);
    const snapshots = [await readState()];
    assertClosed(snapshots[0]);
    for (const id of ["highlight", "region"]) {
      await browser("click", '[aria-label="移动与选择"]');
      await clickMark(id);
      const state = await readState();
      assertClosed(state);
      assert.equal(state.boardSelection, id, JSON.stringify(state));
      snapshots.push(state);
    }
    for (const [index, id] of ["new-text", "new-region"].entries()) {
      await browser("click", '[aria-label="移动与选择"]');
      await clickMark(id);
      await menuAction("摘录卡");
      await waitFor(`fixture.state().cards === ${4 + index}`);
      const state = await readState();
      assertClosed(state);
      snapshots.push(state);
      await clickMark(id);
      const selected = await readState();
      assertClosed(selected);
      const card = await evaluate(`fixture.cardForMark(${JSON.stringify(id)})`);
      assert.ok(card);
      assert.equal(selected.boardSelection, card, JSON.stringify(selected));
      snapshots.push(selected);
    }
    await clickMark("highlight");
    await menuAction("在脑图中查看");
    await waitFor("fixture.state().visible && fixture.state().focused === 'node-highlight'");
    const explicit = await readState();
    assertCentered(explicit, "highlight", 1.1, 1.35);
    return { snapshots, explicit };
  });
  await check("PR-18 低倍放大居中、高倍保留、直接调用兼容、关闭选项后仅居中", async () => {
    await evaluate("fixture.setMode({ mindmap: true, linkMode: 'both' })");
    await evaluate("fixture.zoom(.55) ?? true");
    await clickMark("highlight");
    const low = await readState();
    assertCentered(low, "highlight", 1.1, 1.35);
    assert.ok(low.pulses.includes(1200), JSON.stringify(low));
    await waitFor("!fixture.state().pulses.includes(1200)");
    await evaluate("fixture.zoom(1.6) ?? true");
    await clickMark("region");
    const high = await readState();
    assertCentered(high, "region", 1.6);
    await evaluate("fixture.zoom(.55) ?? true");
    await evaluate("fixture.revealDirect()");
    assert.equal((await readState()).scale, .55);
    await evaluate("fixture.disableZoom()");
    await evaluate("fixture.zoom(.55) ?? true");
    await clickMark("highlight");
    const disabled = await readState();
    assertCentered(disabled, "highlight", .55);
    assert.ok(!disabled.pulses.includes(1200));
    return { low, high, disabled };
  });
  await check("PR-07 挖空保留原文、浅色遮盖可穿透、回忆和复习沿用遮挡", async () => {
    assert.deepEqual(await evaluate("fixture.excerptBlocks()"), [
      ["[••0••] 和 [提示]", "image"], ["{{重点词}} 和 {{c1::关键词::提示}}", "image"],
    ]);
    await clickMark("region");
    await browser("click", '[aria-label="移动与选择"]');
    await evaluate("fixture.paints().then(() => true)");
    const normal = await evaluate("fixture.clozeState()");
    assert.deepEqual(normal.clozes, ["重点词", "关键词"]);
    assert.deepEqual(normal.underlines, ["dashed", "dashed"]);
    assert.equal(normal.plainAnswer, "<字面文本>");
    assert.doesNotMatch(normal.text, /\[••|\{\{/);
    assert.equal(normal.preview, "picture");
    assert.equal(normal.previewColor, "rgba(255, 213, 79, 0.24)");
    assert.equal(normal.previewClass, true);
    assert.equal(normal.pointerEvents, "none");
    assert.equal(normal.previewHitsImage, true, JSON.stringify(normal));
    assert.equal(normal.remaining, undefined);
    await browser("click", '[data-id="node-region"] .ms-node-img');
    await waitFor("!!document.querySelector('.ms-lightbox-img')");
    await browser("press", "Escape");
    const off = await evaluate("fixture.normalCloze(false)");
    assert.deepEqual(off.clozes, []);
    assert.equal(off.preview, undefined);
    assert.match(off.text, /\[••0••\]/);
    await evaluate("fixture.normalCloze(true)");
    const recall = await evaluate("fixture.recall(true)");
    assert.deepEqual(recall.clozes, []);
    assert.match(recall.text, /\[••0••\]/);
    assert.equal(recall.preview, undefined);
    assert.equal(recall.hidden, "false");
    assert.match(recall.maskColor, /^rgb\(/);
    assert.equal(recall.remaining, "还有 1 处");
    await browser("click", '[data-id="node-region"] [data-image-mask=picture]');
    const revealed = await evaluate("fixture.clozeState()");
    assert.equal(revealed.hidden, "true");
    assert.equal(revealed.remaining, undefined);
    await browser("click", '[data-id="node-region"] [data-image-mask=picture]');
    assert.equal((await evaluate("fixture.clozeState()")).remaining, "还有 1 处");
    await evaluate("fixture.recall(false)");
    const review = await evaluate("fixture.graphReview('mask')");
    assert.deepEqual(review.clozes, []);
    assert.equal(review.preview, undefined);
    assert.match(review.text, /\[••0••\]/);
    const restored = await evaluate("fixture.graphReview('')");
    assert.deepEqual(restored.clozes, normal.clozes);
    assert.equal(restored.preview, "picture");
    return { normal, off, recall, revealed, review, restored };
  });
  await evaluate("fixture.close()");
  console.log(JSON.stringify({ results }, null, 2));
  const passed = results.filter(result => result.passed).length;
  console.log(`${passed}/${results.length} FB7-04 browser checks passed`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
