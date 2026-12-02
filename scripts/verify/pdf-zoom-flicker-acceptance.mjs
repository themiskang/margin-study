/**
 * [INPUT]: 生产 PDF Worker、合成 PDF、阅读器与 Chromium 帧时钟。
 * [OUTPUT]: ZF-01 至 ZF-08 的逐帧几何、内存降级与性能断言。
 * [POS]: 公开验收缩放预览、提交空窗和双缓冲落地。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { degrees, PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser(`marginstudy-pdf-zoom-flicker-${process.pid}`, ...args);
const source = String.raw`
import { TFile } from "obsidian";
import { Store } from "./src/model/store";
import { ReaderView } from "./src/pdf/readerView";
import { registerPdfWorkerApp } from "./src/pdf/pdfjs";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const errors: string[] = [];
window.addEventListener("error", event => errors.push(String(event.error ?? event.message)));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const consoleError = console.error;
console.error = (...args) => { errors.push(args.map(String).join(" ")); consoleError(...args); };
const frame = () => new Promise<number>(done => requestAnimationFrame(done));
const delay = (ms: number) => new Promise(done => setTimeout(done, ms));
const stamp = "2026-12-02T00:00:00Z";

async function until(ready: () => boolean, label: string) {
  const end = performance.now() + 4000;
  while (!ready()) {
    if (performance.now() >= end) throw new Error(label);
    await frame();
  }
}

async function mount({ margin = false, extend = false, page = 1, scale = 1.4 } = {}) {
  const file = new TFile("zoom.pdf");
  const bytes = await (await fetch("/zoom.pdf")).arrayBuffer();
  const writes = new Map<string, string>();
  const rootSplit = {};
  const app: any = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file],
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes.slice(0), on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => path.endsWith("/pdf.worker.js") || writes.has(path),
        read: async (path: string) => path.endsWith("/pdf.worker.js") ? (await fetch("/pdf.worker.js")).text() : writes.get(path),
        write: async (path: string, value: string) => { writes.set(path, value); },
        mkdir: async () => {},
        remove: async (path: string) => { writes.delete(path); },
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
  let mainData = {};
  const store = new Store({
    app, loadData: async () => structuredClone(mainData),
    saveData: async (data: object) => { mainData = structuredClone(data); },
  } as any);
  await store.load();
  store.settings.readingMode = "paged";
  store.settings.hideMarginNumbers = false;
  store.settings.showFootnotesLinksOnMargin = margin;
  store.updateDocMeta(file.path, {
    pdfMarginCommentArea: margin,
    pdfExtendNotes: extend ? [{
      id: "extend", pageId: "source:1", anchor: { x: .4, y: .7 }, height: 72, text: "Extend note", createdAt: stamp,
    }] : [],
    pdfRegionFolds: extend ? [{ id: "fold", pageId: "source:1", rects: [{ x: 80, y: 160, w: 120, h: 60 }] }] : [],
  });
  const ann = { docPath: file.path, page, pdfCoordinateSpace: "pdf", text: "Zoom", createdAt: stamp };
  await store.saveAnnotationsNow(file.path, [
    ...[1, 2, 3, 4].map((id, index) => ({
      ...ann, id: "highlight-" + id, type: "highlight",
      color: index % 2 === 0 ? "#ffdb47" : "#5af798", noteText: id === 1 ? "A margin footnote" : "",
      rects: [{ x: 60 + index * 12, y: [650, 455, 560, 500][index], w: 450, h: 24 }],
    })),
    { ...ann, id: "overlay", type: "note", color: "#ffffff", rects: [{ x: 80, y: 320, w: 170, h: 60 }], overlay: { kind: "text" } },
    { ...ann, id: "ink", type: "pen", color: "#ffdb47", rects: [], inkBrush: "highlight", inkWidth: 12,
      strokes: [[{ x: .23, y: .45 }, { x: .52, y: .47 }]] },
  ] as any);
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  app.workspace.activeLeaf = leaf;
  app.workspace.getMostRecentLeaf = () => leaf;
  registerPdfWorkerApp(app);
  const view: any = new ReaderView(leaf, plugin);
  leaf.view = view;
  view.containerEl.style.width = "720px";
  view.load();
  await view.setState({ filePath: file.path, scale, continuous: false });
  await view.onOpen();
  if (page !== 1) await view.navigateToReference(page, [], undefined, false);
  const scroll = view.getScrollContainer();
  const rec = view.getPageRecord(page);
  const settled = () => rec.renderedScale === view.scale && !rec.renderPromise && rec.canvas.width > 0;
  await until(settled, "Initial PDF render");
  view.annController.setRecallMode(true);
  await delay(200);

  // 延迟真实 Worker 的渲染结果，保留原有画布、任务取消和文本层路径。
  const doc = view.doc;
  const getPage = doc.getPage.bind(doc);
  const wrapped = new WeakSet();
  doc.getPage = async (number: number) => {
    const pdfPage = await getPage(number);
    if (!wrapped.has(pdfPage)) {
      wrapped.add(pdfPage);
      const render = pdfPage.render.bind(pdfPage);
      pdfPage.render = (args: unknown) => {
        const task = render(args);
        return { promise: Promise.all([task.promise, delay(80)]), cancel: () => task.cancel() };
      };
    }
    return pdfPage;
  };
  const place = async (left: number, top: number) => {
    scroll.scrollLeft = left;
    scroll.scrollTop = top;
    await frame();
  };
  return {
    view, scroll, rec, settled, place,
    close: async () => { await view.onClose(); view.unload(); view.containerEl.remove(); },
  };
}

type Fixture = Awaited<ReturnType<typeof mount>>;
type Box = [number, number, number, number];
const box = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return [left, top, width, height];
};
const max = (values: number[]) => Math.max(0, ...values);
const distance = (a: number[], b: number[]) => max(a.map((value, i) => Math.abs(value - b[i])));
const positions = (selectors: string, wrapper: Element) =>
  [...wrapper.querySelectorAll(selectors)].map(box);
const highlights = ".ms-ann-highlight";
const margins = ".ms-margin-number, .ms-margin-footnote";
const layers = {
  handles: ".ms-free-overlay-chrome", extend: ".ms-extend-layer", note: ".ms-extend-note",
  fold: ".ms-region-fold", ink: ".ms-ink-masks", mask: ".ms-recall-ink-mask",
  text: ".ms-text-layer", span: ".ms-text-layer > span:first-child",
};
function sample({ rec }: Fixture) {
  const page = box(rec.wrapper), canvas = box(rec.canvas);
  const hi = positions(highlights, rec.wrapper);
  const margin = [...rec.wrapper.querySelectorAll(margins)].map((node: HTMLElement) => {
    const rect = box(node);
    const left = node.classList.contains("ms-margin-footnote") ? rect[0] : rect[0] + rect[2];
    return [left - page[0] - page[2], rect[1] - page[1]];
  });
  const overlay = Object.fromEntries(Object.entries(layers).map(([key, selector]) => [key, positions(selector, rec.wrapper)]));
  const overflow = max(hi.flatMap(([x, y, w, h]) => [page[0] - x, page[1] - y, x + w - page[0] - page[2], y + h - page[1] - page[3]]));
  return { page, canvas, hi, margin, overlay, overflow, annSize: [rec.annLayer.clientWidth, rec.annLayer.clientHeight] };
}
type Sample = ReturnType<typeof sample>;

function relativeError(base: Sample, current: Sample, before: Box[], after: Box[]) {
  if (!before.length || before.length !== after.length) return 1e6;
  const [bx, by, bw, bh] = base.canvas, [cx, cy, cw, ch] = current.canvas;
  return max(before.map(([x, y, w, h], i) =>
    distance([cx + (x - bx) * cw / bw, cy + (y - by) * ch / bh, w * cw / bw, h * ch / bh], after[i])));
}
function marginErrors(actual: Sample[], settled: Sample) {
  if (actual.some(item => item.margin.length !== settled.margin.length) || !settled.margin.length) return [1e6, 1e6];
  return [0, 1].map(axis => max(actual.flatMap(item => item.margin.map((point, i) =>
    Math.abs(point[axis] - settled.margin[i][axis])))));
}
function clearLocks(rec: any) {
  return !rec.wrapper.querySelector("[data-ms-base-top], [data-ms-base-height], [data-ms-scale-locked]") &&
    [rec.annLayer, rec.handlesLayer, rec.textLayer, ...rec.wrapper.querySelectorAll(".ms-extend-layer, .ms-ink-masks")]
      .every(layer => !layer.style.transform && !layer.style.transformOrigin && !layer.style.getPropertyValue("--ms-extend-margin-width"));
}
function painted(rec: any) {
  const canvas: HTMLCanvasElement = rec.canvas;
  if (!canvas.width || !canvas.height || !canvas.isConnected) return false;
  const context = canvas.getContext("2d")!;
  return [.16, .33, .5, .66, .83].some(y => {
    const data = context.getImageData(Math.floor(canvas.width * .5), Math.floor(canvas.height * y), 1, 1).data;
    return data[0] < 64 && data[3] === 255;
  });
}
function wheel(fixture: Fixture, delta: number, x: number, y: number) {
  const event = new WheelEvent("wheel", { clientX: x, clientY: y, deltaY: delta, ctrlKey: true, bubbles: true, cancelable: true });
  fixture.rec.wrapper.dispatchEvent(event);
  if (!event.defaultPrevented) throw new Error("Ctrl+wheel was not consumed");
}
function point({ scroll }: Fixture, u = .51, v = .43) {
  const rect = scroll.getBoundingClientRect();
  return [rect.left + rect.width * u, rect.top + rect.height * v] as const;
}
function touch({ rec }: Fixture, type: string, id: number, x: number, y: number) {
  rec.wrapper.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: y,
    isPrimary: id === 31, bubbles: true, cancelable: true, buttons: type === "pointerup" ? 0 : 1 }));
}
async function pinch(fixture: Fixture, factor: number, x: number, y: number) {
  touch(fixture, "pointerdown", 31, x - 80, y);
  touch(fixture, "pointerdown", 32, x + 80, y);
  for (const progress of [1 / 3, 2 / 3, 1]) {
    const half = 80 * (1 + (factor - 1) * progress);
    touch(fixture, "pointermove", 31, x - half, y);
    touch(fixture, "pointermove", 32, x + half, y);
    await frame();
  }
  const preview = sample(fixture);
  touch(fixture, "pointerup", 32, x + 80 * factor, y);
  touch(fixture, "pointerup", 31, x - 80 * factor, y);
  return preview;
}

async function measure(fixture: Fixture, action: () => Sample | void | Promise<Sample | void>) {
  const { rec, view } = fixture;
  const before = sample(fixture), oldCanvas = rec.canvas, oldScale = view.scale;
  let raf = 0, whiteFrames = 0;
  const gap: Sample[] = [];
  const monitor = () => {
    whiteFrames += Number(!painted(rec));
    if (view.scale !== oldScale && rec.canvas === oldCanvas) gap.push(sample(fixture));
    raf = requestAnimationFrame(monitor);
  };
  raf = requestAnimationFrame(monitor);
  try {
    const preview = await action();
    await until(() => rec.canvas !== oldCanvas && fixture.settled(), "Zoom did not render a replacement canvas");
    await frame();
    const settled = sample(fixture);
    const hiError = max(gap.map(item => relativeError(before, item, before.hi, item.hi)));
    const hiJump = preview ? max(gap.flatMap(item => item.hi.map((rect, i) =>
      Math.max(distance(rect, preview.hi[i]), distance(rect, settled.hi[i]))))) : 0;
    const pageJump = preview ? max([...gap, settled].map(item => distance(item.page.slice(0, 2), preview.page.slice(0, 2)))) : 0;
    const overlayError = Object.fromEntries(Object.keys(layers).filter(key => before.overlay[key].length).map(key =>
      [key, max(gap.map(item => relativeError(before, item, before.overlay[key], item.overlay[key])))]));
    const [marginRight, marginTop] = marginErrors(gap, settled);
    return {
      beforeScale: oldScale, scale: view.scale, gapFrames: gap.length, highlightCount: before.hi.length,
      hiError, hiJump, pageJump, overlayError, marginRight, marginTop, marginCount: settled.margin.length,
      settledHiError: relativeError(before, settled, before.hi, settled.hi),
      overflow: max(gap.map(item => item.overflow)), whiteFrames,
      annSizeStable: gap.every(item => distance(item.annSize, before.annSize) === 0), clean: clearLocks(rec),
      rotation: rec.textLayer.dataset.mainRotation ?? "0", pageWidth: settled.page[2], clientWidth: fixture.scroll.clientWidth,
      previewPage: preview?.page, committedPage: gap[0]?.page, settledPage: settled.page,
      scrollLeft: fixture.scroll.scrollLeft, scrollTop: fixture.scroll.scrollTop,
    };
  } finally {
    cancelAnimationFrame(raf);
  }
}

const wheelZoom = (fixture: Fixture, delta: number, x: number, y: number) => {
  wheel(fixture, delta, x, y);
  return sample(fixture);
};

async function wheelAndPinch() {
  const fixture = await mount();
  try {
    await fixture.place(100, 165);
    const up = await measure(fixture, () => wheelZoom(fixture, -105, ...point(fixture)));
    const down = await measure(fixture, () => wheelZoom(fixture, 105, ...point(fixture)));
    await fixture.place(130, 173);
    const initialScrollLeft = fixture.scroll.scrollLeft;
    const wheelOut = await measure(fixture, async () => {
      const [x, y] = point(fixture, .76, .32);
      for (let i = 0; i < 6; i++) { wheel(fixture, 49, x, y); await frame(); }
      return sample(fixture);
    });
    await measure(fixture, () => fixture.view.setScale(1.4));
    await fixture.place(130, 173);
    const initialPinchLeft = fixture.scroll.scrollLeft;
    const pinchOut = await measure(fixture, () => pinch(fixture, .55, ...point(fixture, .76, .32)));
    const plus = await measure(fixture, () => fixture.view.containerEl.querySelector('[title="放大"]').click());
    const minus = await measure(fixture, () => fixture.view.containerEl.querySelector('[title="缩小"]').click());
    const fit = await measure(fixture, () => fixture.view.fitWidth());
    return { up, down, wheelOut, pinchOut, plus, minus, fit, initialScrollLeft, initialPinchLeft };
  } finally { await fixture.close(); }
}

async function overlayScenarios() {
  const fixture = await mount({ extend: true });
  let extend;
  try {
    await fixture.place(60, 130);
    extend = await measure(fixture, () => fixture.view.setScale(1.68));
  } finally { await fixture.close(); }
  const rotated = [];
  for (const page of [2, 3, 4]) {
    const fixture = await mount({ page });
    try { rotated.push(await measure(fixture, () => fixture.view.setScale(1.68))); }
    finally { await fixture.close(); }
  }
  return { extend, rotated };
}

async function marginScenario() {
  const fixture = await mount({ margin: true });
  try {
    const labels = [...fixture.rec.wrapper.querySelectorAll(".ms-margin-number")].map(node => node.textContent);
    const footnotes = fixture.rec.wrapper.querySelectorAll(".ms-margin-footnote").length;
    await fixture.place(100, 125);
    const up = await measure(fixture, () => wheelZoom(fixture, -95, ...point(fixture)));
    const down = await measure(fixture, () => wheelZoom(fixture, 95, ...point(fixture)));
    await fixture.place(130, 173);
    const initialScrollLeft = fixture.scroll.scrollLeft;
    const wheelOut = await measure(fixture, () => wheelZoom(fixture, 292, ...point(fixture, .24, .32)));
    await measure(fixture, () => fixture.view.setScale(1.4));
    await fixture.place(130, 173);
    const initialPinchLeft = fixture.scroll.scrollLeft;
    const pinchOut = await measure(fixture, () => pinch(fixture, .55, ...point(fixture, .24, .32)));
    return { labels, footnotes, up, down, wheelOut, pinchOut, initialScrollLeft, initialPinchLeft };
  } finally { await fixture.close(); }
}

async function racesAndBudget() {
  const fixture = await mount();
  const { rec, view } = fixture;
  try {
    const initialCanvas = rec.canvas;
    let firstPending = false, firstError = 1e6;
    const race = await measure(fixture, async () => {
      const before = sample(fixture);
      view.setScale(1.62);
      await frame();
      firstPending = rec.canvas === initialCanvas && !!rec.renderPromise;
      const first = sample(fixture);
      firstError = relativeError(before, first, before.hi, first.hi);
      view.setScale(1.23);
    });
    const getBudget = view.getMemoryBudget.bind(view);
    let constrained = true;
    view.getMemoryBudget = () => {
      const budget = getBudget();
      return constrained ? { ...budget, hardTotalPixels: rec.canvas.width * rec.canvas.height } : budget;
    };
    const before = sample(fixture), oldCanvas = rec.canvas;
    view.setScale(1.56);
    await until(() => !rec.renderPromise, "Constrained PDF render");
    const skipped = view.lastRenderBudget.get(1)?.skippedDoubleBuffer === true;
    const queued = view.pendingUpgradePages.has(1);
    const gaps: Sample[] = [];
    for (let i = 0; i < 3; i++) { await frame(); gaps.push(sample(fixture)); }
    const retained = rec.canvas === oldCanvas && painted(rec) && !!rec.annLayer.style.transform;
    constrained = false;
    await until(() => rec.canvas !== oldCanvas && fixture.settled(), "Idle PDF upgrade");
    const after = sample(fixture);
    const upgrade = {
      skipped, retained, queued, clean: clearLocks(rec), scale: rec.renderedScale,
      hiError: max(gaps.map(item => relativeError(before, item, before.hi, item.hi))),
      marginErrors: marginErrors(gaps, after),
      settledError: relativeError(before, after, before.hi, after.hi),
    };
    return { race, firstPending, firstError, upgrade };
  } finally { await fixture.close(); }
}

async function performanceAndRelease() {
  const fixture = await mount();
  const { view, rec } = fixture;
  const longTasks: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries()));
  observer.observe({ type: "longtask" });
  try {
    await fixture.place(85, 180);
    const counts = { renderPage: 0, saveReadingState: 0, geometryReads: 0 };
    for (const method of ["renderPage", "saveReadingState"] as const) {
      const original = view[method].bind(view);
      view[method] = (...args: unknown[]) => { counts[method]++; return original(...args); };
    }
    const [x, y] = point(fixture);
    const rect = Element.prototype.getBoundingClientRect;
    let samples: number[] = [];
    const start = await frame();
    const current = view.scale;
    wheel(fixture, -12, x, y);
    Element.prototype.getBoundingClientRect = function () { counts.geometryReads++; return rect.call(this); };
    try {
      for (let i = 0; i < 24; i++) {
        wheel(fixture, i < 12 ? -12 : 9, x + (i % 2), y);
        samples.push(await frame());
      }
    } finally {
      Element.prototype.getBoundingClientRect = rect;
    }
    const previewCounts = { ...counts };
    const deferred = view.scale === current;
    const end = performance.now();
    await until(() => view.scale !== current && fixture.settled(), "Preview performance zoom did not settle");
    samples = samples.slice(1).map((time, i) => time - samples[i]).sort((a, b) => a - b);
    longTasks.push(...observer.takeRecords());
    const previous = rec.canvas;
    view.setScale(1.8);
    const hadLock = !!rec.annLayer.style.transform;
    view.releasePage(1, rec);
    const released = clearLocks(rec) && rec.renderedWidth === undefined && rec.renderedHeight === undefined &&
      previous.width === 0 && previous.height === 0;
    await view.renderPage(1);
    await until(fixture.settled, "Released page did not render again");
    return {
      previewCounts, deferred, frameCount: samples.length, frameP95: samples[Math.ceil(samples.length * .95) - 1],
      longTasks: longTasks.filter(task => task.startTime >= start && task.startTime <= end).length,
      hadLock, released, reused: rec.canvas !== previous && clearLocks(rec), errors,
    };
  } finally { observer.disconnect(); await fixture.close(); }
}

Object.assign(window, { zoomFlicker: { wheelAndPinch, overlayScenarios, marginScenario, racesAndBudget, performanceAndRelease } });
`;

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const rotation of [0, 90, 180, 270]) {
  const page = pdf.addPage([600, 800]);
  page.setRotation(degrees(rotation));
  page.drawRectangle({ x: 70, y: 62, width: 460, height: 670, color: rgb(.12, .12, .12) });
  for (let i = 0; i < 10; i++) {
    page.drawText(`PDF zoom geometry line ${i + 1}`, { x: 100, y: 700 - i * 59, size: 16, font, color: rgb(1, 1, 1) });
  }
}
const fixture = await build({
  stdin: { contents: source, sourcefile: "pdf-zoom-flicker.ts", resolveDir: project, loader: "ts" },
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
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0}</style><main id="fixtures"></main><script src="/fixture.js"></script>';
const assets = new Map([
  ["/", ["text/html", html]],
  ["/fixture.js", ["application/javascript", fixture.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
  ["/pdf.worker.js", ["application/javascript", await readFile(resolve(project, "pdf.worker.js"))]],
  ["/zoom.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("set", "viewport", "1080", "900", "2");
  await browser("wait", "--fn", "typeof zoomFlicker === 'object'");
  const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
  const dpr = await evaluate("window.devicePixelRatio");
  const scenarios = {};
  for (const name of ["wheelAndPinch", "overlayScenarios", "marginScenario", "racesAndBudget", "performanceAndRelease"]) {
    scenarios[name] = await evaluate(`zoomFlicker.${name}()`);
    console.log(JSON.stringify({ scenario: name, ...scenarios[name] }));
  }
  const { up, down, wheelOut, pinchOut, plus, minus, fit, initialScrollLeft, initialPinchLeft } = scenarios.wheelAndPinch;
  const { extend, rotated } = scenarios.overlayScenarios;
  const margin = scenarios.marginScenario;
  const { race, firstPending, firstError, upgrade } = scenarios.racesAndBudget;
  const perf = scenarios.performanceAndRelease;
  const browserErrors = (await browser("errors")).stdout.trim();
  const aligned = (item, limit) => item.gapFrames >= 2 && item.highlightCount === 4 && item.hiError <= limit && item.annSizeStable;
  const results = {
    "ZF-01": aligned(up, 1.5) && up.hiJump <= 2,
    "ZF-02": aligned(down, 1.5) && down.overflow === 0,
    "ZF-03": ["1", "4", "2"].every(label => margin.labels.includes(label)) && margin.footnotes > 0 &&
      [margin.up, margin.down].every(item => item.gapFrames >= 2 && item.marginRight <= 1 && item.marginTop <= 2),
    "ZF-04": extend.gapFrames >= 2 && extend.clean &&
      ["handles", "extend", "note", "fold", "ink", "mask"].every(layer => extend.overlayError[layer] <= 2) &&
      rotated.every((item, i) => item.rotation === ["90", "180", "270"][i] && item.gapFrames >= 2 &&
        item.clean && item.overlayError.text <= 2 && item.overlayError.span <= 2),
    "ZF-05": [initialScrollLeft, initialPinchLeft, margin.initialScrollLeft, margin.initialPinchLeft].every(value => value > 0) &&
      [wheelOut, pinchOut, margin.wheelOut, margin.pinchOut].every(item =>
      item.gapFrames >= 2 && item.pageWidth < item.clientWidth && item.scrollLeft === 0 && item.pageJump <= 2),
    "ZF-06": [pinchOut, plus, minus, fit].every(item => aligned(item, 2) && item.whiteFrames === 0),
    "ZF-07": firstPending && firstError <= 2 && aligned(race, 2) && race.settledHiError <= 2 && race.clean && race.scale === 1.23 &&
      upgrade.skipped && upgrade.retained && upgrade.queued && upgrade.clean && upgrade.scale === 1.56 &&
      upgrade.hiError <= 2 && upgrade.settledError <= 2 && upgrade.marginErrors.every(value => value <= 2),
    "ZF-08": perf.deferred && Object.values(perf.previewCounts).every(value => value === 0) &&
      perf.frameCount >= 20 && perf.frameP95 <= 25 && perf.longTasks === 0 && perf.errors.length === 0 &&
      !browserErrors && perf.hadLock && perf.released && perf.reused,
  };
  for (const [name, pass] of Object.entries(results)) console.log(`${pass ? "PASS" : "FAIL"} ${name}`);
  console.log(JSON.stringify({ dpr, results, browserErrors }));
  if (dpr !== 2 || Object.values(results).some(pass => !pass)) process.exitCode = 1;
} finally {
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
}
