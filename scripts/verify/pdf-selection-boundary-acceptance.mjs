/**
 * [INPUT]: 生产样式、内置 PDF Worker、合成多页 PDF 与共享 Chromium 验收通道。
 * [OUTPUT]: 原生拖选、标记内容几何、页眉隔离、双栏顺序与区域摘录断言。
 * [POS]: 公开浏览器验收套件 pdf-selection-boundary。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beginMarkedContent, endMarkedContent, PDFDocument, StandardFonts } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser(`marginstudy-pdf-selection-boundary-${process.pid}`, ...args);
const firstLine = "FIRST ROW has a selectable ending";
const secondLine = "SECOND ROW belongs to the next line";
const thirdLine = "THIRD ROW stays out of the selection";
const pageSize = [520, 480];
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const marked of [false, true]) {
  const page = pdf.addPage(pageSize);
  if (marked) page.pushOperators(beginMarkedContent("P"));
  [firstLine, secondLine, thirdLine].forEach((text, index) => {
    page.drawText(text, { x: 72, y: 408 - index * 58, size: 18, font });
  });
  if (marked) page.pushOperators(endMarkedContent());
}
const columns = pdf.addPage(pageSize);
for (let line = 1; line <= 3; line++) {
  const y = 466 - line * 58;
  columns.drawText(`LEFT ${line}`, { x: 72, y, size: 18, font });
  columns.drawText(`RIGHT ${line}`, { x: 330, y, size: 18, font });
}
pdf.addPage(pageSize);

const source = String.raw`
import { TFile } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { Store } from "./src/model/store";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const file = new TFile("selection.pdf");
const frames = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
const writes = new Map<string, string>();
const rootSplit = {};
const errors: string[] = [];
window.addEventListener("error", event => errors.push(String(event.error ?? event.message)));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
let view: any;
let store: Store;

function geom(element: Element) {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
}

async function open() {
  const response = await fetch("/selection.pdf");
  const bytes = await response.arrayBuffer();
  const app: any = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file],
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes.slice(0), on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => writes.has(path),
        read: async (path: string) => writes.get(path),
        write: async (path: string, value: string) => { writes.set(path, value); },
        mkdir: async () => {}, remove: async (path: string) => { writes.delete(path); },
        rename: async (from: string, to: string) => { writes.set(to, writes.get(from)!); writes.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      rootSplit, leftSplit: {}, rightSplit: {},
      on: () => ({ off() {} }), offref(ref: any) { ref.off(); },
      onLayoutReady(callback: () => void) { callback(); }, requestSaveLayout() {},
    },
  };
  let disk: object = {};
  store = new Store({ app, loadData: async () => structuredClone(disk),
    saveData: async (data: object) => { disk = structuredClone(data); } } as any);
  await store.load();
  Object.assign(store.settings, {
    readingMode: "paged", excerptPopup: false, assistiveExcerpt: false, autoCardOnRegion: false,
    appleOcrEngine: false, tapPageEdges: false,
  });
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  app.workspace.activeLeaf = leaf;
  app.workspace.getMostRecentLeaf = () => leaf;
  view = new ReaderView(leaf, { app, store, manifest: { id: "margin-study" }, viewEvents: {},
    refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} } as any);
  leaf.view = view;
  view.load();
  await view.setState({ filePath: file.path, scale: 1, pdfContinuous: false });
  await view.onOpen();
  await frames();
}

function pageInfo(number: number) {
  const { wrapper, canvas, textLayer } = view.getPageRecord(number);
  const bar = wrapper.querySelector(".ms-page-bar");
  const glyphs = [...textLayer.querySelectorAll("span:not(.markedContent)")].filter(node => node.textContent.trim());
  const first = glyphs[0];
  const lineBreak = textLayer.querySelector("br");
  const marker = textLayer.querySelector(".markedContent");
  const end = textLayer.lastElementChild;
  const firstStyle = first && getComputedStyle(first);
  return {
    canvas: geom(canvas), page: geom(wrapper), layer: geom(textLayer),
    bar: { ...geom(bar), label: bar.querySelector(".ms-page-num").textContent, userSelect: getComputedStyle(bar).userSelect },
    scrollUserSelect: getComputedStyle(view.getScrollContainer()).userSelect,
    pageUserSelect: getComputedStyle(wrapper).userSelect,
    layerUserSelect: getComputedStyle(textLayer).userSelect,
    glyphs: glyphs.map(glyph => ({ ...geom(glyph), text: glyph.textContent })),
    nested: !!marker && first.parentElement === marker,
    markerHeight: marker?.getBoundingClientRect().height,
    position: firstStyle?.position, color: firstStyle?.color, font: firstStyle?.fontFamily,
    brPosition: lineBreak && getComputedStyle(lineBreak).position,
    brHeight: lineBreak?.getBoundingClientRect().height,
    endLast: end?.classList.contains("ms-text-end-of-content"),
    endHidden: end?.getAttribute("aria-hidden"),
  };
}

async function go(number: number) {
  await view.navigateToReference(number, [], undefined, false);
  await frames();
  return pageInfo(number);
}

function selectionState() {
  const end = view.getPageRecord(1).textLayer.querySelector(".ms-text-end-of-content");
  return { active: end?.classList.contains("is-active"), top: end?.style.top, text: String(getSelection()) };
}

async function regions() {
  await frames();
  return (await store.loadAnnotations(file.path)).filter(ann => ann.type === "region").map(ann => {
    const { left, top, width, height } = view.projectRect(ann.page, ann.rects[0], ann.pdfCoordinateSpace);
    return { left, top, width, height, coordinateSpace: ann.pdfCoordinateSpace, image: !!ann.image };
  });
}

(window as any).selectionFixture = {
  open, go, regions, selectionState, errors,
  async blur() { window.dispatchEvent(new Event("blur")); return selectionState(); },
  preview: () => geom(document.querySelector(".ms-lasso")!),
  lasso: () => { getSelection()?.removeAllRanges(); view.annController.setRegionMode(true); return store.settings.excerptAutoExpandRect; },
  async ocr() {
    await go(4);
    view.recognizedPages.set(4, [{ text: "OCR text", x: .1, y: .75, w: .2, h: .05 }]);
    view.refreshOcr();
    await view.getPageRecord(4).renderPromise;
    return pageInfo(4);
  },
  async close() { await view.onClose(); view.unload(); },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "pdf-selection-boundary.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{
    name: "synthetic-host",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve(project, "src/workspace/obsidian-fixture.txt"), namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "ts" }));
      builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "offline", namespace: "offline" }));
      builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: "export function request(){throw new Error('offline fixture');}" }));
    },
  }],
});
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{width:800px;height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0}</style><main id="fixtures"></main><script src="/fixture.js"></script>';
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["application/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
  ["/selection.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const fixture = expression => evaluate("window.selectionFixture." + expression);
const move = ([x, y], steps = 1) => browser("mouse", "move", String(Math.round(x)), String(Math.round(y)), "--steps", String(steps));
async function drag(start, end, inspect) {
  await evaluate("getSelection().removeAllRanges(); true");
  await move(start);
  await browser("mouse", "down");
  try {
    await move(end, 12);
    return await inspect();
  } finally {
    await browser("mouse", "up");
  }
}
const near = (actual, expected, label, tolerance = 1) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} vs ${expected}`);

try {
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  await browser("open", "about:blank");
  await browser("set", "viewport", "1000", "780");
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("wait", "--fn", "typeof window.selectionFixture === 'object'");
  await fixture("open().then(() => true)");

  const normal = await fixture("go(1)");
  assert.equal(normal.endLast, true);
  assert.equal(normal.endHidden, "true");
  const [first, second] = normal.glyphs;
  assert.equal(first.text, firstLine);
  assert.equal(second.text, secondLine);
  const centerY = (first.top + first.bottom) / 2;
  const start = [first.left + first.width * .38, centerY];
  const blankX = first.right + 40;
  const gapY = first.bottom + (second.top - first.bottom) * .25;
  for (const [label, end] of [["right blank", [blankX, centerY]], ["line gap", [blankX, gapY]]]) {
    const active = await drag(start, end, () => fixture("selectionState()"));
    const released = await fixture("selectionState()");
    assert.equal(active.active, true, label);
    near(parseFloat(active.top), (Math.round(start[1]) - normal.layer.top) / normal.layer.height * 100, label, .03);
    assert.deepEqual({ active: released.active, top: released.top }, { active: false, top: "" }, label);
    for (const state of [active, released]) {
      const text = state.text.trim();
      assert.ok(text.length >= 6 && text.length < firstLine.length && firstLine.includes(text),
        `DoD-1 ${label}: unexpected native selection ${JSON.stringify(state.text)}`);
    }
    console.log(JSON.stringify({ case: label, active, released }));
  }
  const blurred = await drag(start, [blankX, centerY], () => fixture("blur()"));
  assert.equal(blurred.active, false);
  assert.equal(blurred.top, "");
  console.log("PASS DoD-1 native blank-area selection and mouseup/blur cleanup");

  const tagged = await fixture("go(2)");
  assert.equal(tagged.nested, true, JSON.stringify(tagged));
  assert.equal(tagged.markerHeight, 0);
  assert.equal(tagged.position, "absolute");
  assert.equal(tagged.color, "rgba(0, 0, 0, 0)");
  assert.equal(tagged.brPosition, "absolute");
  assert.equal(tagged.glyphs.length, normal.glyphs.length);
  for (const [index, glyph] of tagged.glyphs.entries()) {
    const expected = normal.glyphs[index];
    assert.equal(glyph.text, expected.text);
    near(glyph.left - tagged.canvas.left, expected.left - normal.canvas.left, "tagged glyph x");
    near(glyph.top - tagged.canvas.top, expected.top - normal.canvas.top, "tagged glyph y");
    near(glyph.width, expected.width, "tagged glyph width");
  }
  const ocr = await fixture("ocr()");
  assert.equal(ocr.endLast, true);
  assert.equal(ocr.glyphs[0].text, "OCR text");
  assert.match(ocr.font, /system-ui/);
  near(ocr.glyphs[0].width, .2 * ocr.canvas.width, "OCR glyph width");
  console.log(JSON.stringify({ case: "tagged/ocr", tagged: tagged.glyphs, ocr: ocr.glyphs }));
  console.log("PASS DoD-2 tagged glyph geometry, out-of-flow BR and OCR");

  await fixture("go(1)");
  assert.equal(normal.bar.label, "第 1 页");
  assert.equal(normal.bar.userSelect, "none");
  assert.equal(normal.scrollUserSelect, "none");
  assert.equal(normal.pageUserSelect, "none");
  assert.equal(normal.layerUserSelect, "text");
  const headerEnd = [normal.bar.left + 18, normal.bar.top + normal.bar.height / 2];
  const headerDrag = await drag(start, headerEnd, () => fixture("selectionState()"));
  const headerRelease = await fixture("selectionState()");
  for (const state of [headerDrag, headerRelease]) {
    assert.ok(state.text.trim(), "DoD-3 drag must retain a body selection");
    assert.ok(!state.text.includes(normal.bar.label), `DoD-3 page label leaked: ${state.text}`);
  }
  console.log(JSON.stringify({ case: "header", headerDrag, headerRelease }));
  console.log("PASS DoD-3 body-to-header native selection excludes the page label");

  const double = await fixture("go(3)");
  assert.equal(double.endLast, true);
  assert.deepEqual(double.glyphs.map(glyph => glyph.text.trim()), ["LEFT 1", "LEFT 2", "LEFT 3", "RIGHT 1", "RIGHT 2", "RIGHT 3"]);
  await fixture("go(1)");
  assert.equal(await fixture("lasso()"), false);
  const innerStart = [Math.round(first.left + 15), Math.round(first.top - 6)];
  const innerEnd = [innerStart[0] + 65, Math.round(first.bottom + 8)];
  const innerPreview = await drag(innerStart, innerEnd, () => fixture("preview()"));
  let regions = await fixture("regions()");
  assert.equal(regions.length, 1, JSON.stringify(regions));
  assert.equal(regions[0].coordinateSpace, "pdf");
  assert.equal(regions[0].image, true);
  near(regions[0].width, innerEnd[0] - innerStart[0], "partial text PdfRect width", 2);
  near(innerPreview.width, regions[0].width, "partial text preview/commit width");

  const edgeStart = [Math.round(normal.canvas.right - 100), Math.round(normal.canvas.bottom - 100)];
  const edgeEnd = [Math.round(normal.canvas.right + 18), Math.round(normal.canvas.bottom + 16)];
  const edgePreview = await drag(edgeStart, edgeEnd, () => fixture("preview()"));
  assert.ok(edgePreview.right <= Math.min(normal.canvas.right, normal.page.right) + .05, JSON.stringify(edgePreview));
  assert.ok(edgePreview.bottom <= Math.min(normal.canvas.bottom, normal.page.bottom) + .05, JSON.stringify(edgePreview));
  near(edgePreview.right, normal.canvas.right, "preview reaches right edge");
  near(edgePreview.bottom, normal.canvas.bottom, "preview reaches bottom edge");
  regions = await fixture("regions()");
  assert.equal(regions.length, 2, JSON.stringify(regions));
  const edgeRegion = regions.find(region => region.left > regions[0].left) ?? regions.find(region => region.width > 80);
  near(edgeRegion.width, edgePreview.width, "edge preview/commit width");
  near(edgeRegion.height, edgePreview.height, "edge preview/commit height");
  console.log(JSON.stringify({ case: "lasso", innerPreview, edgePreview, regions }));
  console.log("PASS DoD-4 column order, last child, partial PdfRect and page bounds");
  assert.deepEqual(await fixture("errors"), []);
  await fixture("close().then(() => true)");
} finally {
  await browser("close").catch(() => {});
  await new Promise(done => server.close(done));
}
