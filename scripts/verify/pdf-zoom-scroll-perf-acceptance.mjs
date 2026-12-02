/**
 * [INPUT]: 真实 PDF.js、公开合成 PDF、Chromium 帧时钟与 Performance 指标。
 * [OUTPUT]: 密集文本排序、滚轮预览与连续滚动的二值断言和实测值。
 * [POS]: 通过阅读器入口保护 DPR=2 下的 PERF-01 性能边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const tempRoot = join(project, ".tmp");
const browser = (...args) => runBrowser(`marginstudy-pdf-perf-${process.pid}`, ...args);
const evaluate = async (source) => JSON.parse((await browser("eval", source)).stdout);
const source = `
import { TFile } from "obsidian";
import { Store } from "${project}src/model/store";
import { ReaderView } from "${project}src/pdf/readerView";
import { registerPdfWorkerApp } from "${project}src/pdf/pdfjs";
import { orderTextColumns } from "${project}src/pdf/textColumns";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function openReader(name: string) {
  const file = new TFile(name + ".pdf");
  const bytes = await (await fetch("/" + file.path)).arrayBuffer();
  const writes = new Map<string, string>();
  const rootSplit = {};
  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [file],
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes.slice(0),
      on: () => ({ off() {} }),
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
      onLayoutReady(callback: () => void) { callback(); },
      requestSaveLayout() {},
    },
  };
  const store = new Store({ app, loadData: async () => ({}), saveData: async () => {} } as any);
  await store.load();
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  app.workspace.activeLeaf = leaf;
  app.workspace.getMostRecentLeaf = () => leaf;
  registerPdfWorkerApp(app);

  const reader = new ReaderView(leaf, plugin);
  leaf.view = reader;
  if (name === "zoom") reader.containerEl.style.width = "720px";
  reader.load();
  await reader.setState({ filePath: file.path, scale: 1.4 });
  await reader.onOpen();
  const scroll = reader.getScrollContainer();
  if (name === "zoom") {
    const page = reader.getPageRecord(1)!;
    const paper = page.wrapper.getBoundingClientRect();
    scroll.scrollLeft = paper.width * .08;
    scroll.scrollTop = paper.height * .18;
  }
  // 排除文档装载、初始 IntersectionObserver 和阅读位置写入。
  await delay(350);
  await frame();
  return { reader, store, scroll, close: async () => { await reader.onClose(); reader.unload(); reader.containerEl.remove(); } };
}

async function textColumns(dual: boolean) {
  const layer = document.createElement("div");
  layer.className = "ms-text-layer";
  layer.style.cssText = "position:absolute;left:24px;top:24px;width:600px;height:625px";
  const items: Record<string, string[]> = { left: [], right: [], single: [] };
  const append = (text: string, x: number, y: number, width: number) => {
    const span = document.createElement("span");
    span.textContent = text;
    span.style.cssText = "position:absolute;white-space:nowrap;font-size:12px;height:14px;left:" + x + "px;top:" + y + "px;width:" + width + "px";
    layer.append(span);
  };
  append("跨栏页首", 20, 10, 545);
  for (let row = 0; row < 25; row++) {
    for (let column = 0; column < (dual ? 2 : 1); column++) {
      const count = dual ? 12 : 24;
      for (let index = 0; index < count; index++) {
        const label = "文字" + row + "-" + column + "-" + index + " ";
        const x = !dual ? 20 + index * 23 : column === 0 ? 22 + index * 10 : 202 + index * 23;
        append(label, x, 44 + row * 21, 9);
        items[!dual ? "single" : column === 0 ? "left" : "right"].push(label);
      }
      layer.append(document.createElement("br"));
    }
  }
  append("跨栏页尾", 20, 590, 545);
  document.body.append(layer);
  const spans = layer.querySelectorAll("span").length;
  const expected = ["跨栏页首", ...items.single, ...items.left, ...items.right, "跨栏页尾"].join("");
  const range = document.createRange();
  const snapshots: string[] = [];
  const viewport = { width: 600, rotation: 0 };
  const selectionOrder = () => {
    range.selectNodeContents(layer);
    return range.toString();
  };
  await frame();
  // 排序计时从文字层完成布局后开始，独立于中文字体首次装载。
  layer.getBoundingClientRect();
  await document.fonts.ready;
  await frame();
  const start = performance.now();
  orderTextColumns(layer, viewport);
  const elapsedMs = performance.now() - start;
  const correct = selectionOrder() === expected;
  for (let i = 0; i < 3; i++) {
    await frame();
    orderTextColumns(layer, viewport);
    snapshots.push(selectionOrder());
  }
  const spanBeforeBreaks = Array.from(layer.querySelectorAll("br"), br => br.previousElementSibling?.textContent ?? "");
  layer.remove();
  return { spans, elapsedMs, correct, idempotent: snapshots.every(value => value === expected),
    lineBreaks: spanBeforeBreaks.length === (dual ? 50 : 25) && spanBeforeBreaks.every(value => value.endsWith(dual ? "-11 " : "-23 ")) };
}

async function zoomBurst() {
  const { reader, scroll, store, close } = await openReader("zoom");
  const view = reader as any;
  const page = reader.getPageRecord(1)!;
  const geometry = scroll.getBoundingClientRect();
  const x = geometry.left + geometry.width * .49;
  const y = geometry.top + geometry.height * .43;
  const before = page.wrapper.getBoundingClientRect();
  const u = (x - before.left) / before.width;
  const v = (y - before.top) / before.height;
  const anchorError = () => {
    const box = page.wrapper.getBoundingClientRect();
    return Math.hypot(box.left + u * box.width - x, box.top + v * box.height - y);
  };
  const counts: Record<string, number> = { renderPage: 0, saveReadingState: 0, storeSave: 0, commit: 0, resize: 0, redraw: 0 };
  let commitStart = Infinity;
  for (const [target, method, key] of [[view, "renderPage", "renderPage"], [view, "saveReadingState", "saveReadingState"],
    [store, "save", "storeSave"], [view, "setScaleAtPoint", "commit"]] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      counts[key]++;
      if (key === "commit") commitStart = performance.now();
      return original(...args);
    };
  }
  const mutations = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") counts.resize++;
      else counts.redraw += Array.from(record.addedNodes).filter(node => node instanceof HTMLCanvasElement).length;
    }
  });
  mutations.observe(page.wrapper, { attributes: true, attributeFilter: ["style"], childList: true });
  const longTasks: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries()));
  observer.observe({ type: "longtask" });
  try {
    const frames: number[] = [];
    let whiteFrames = 0;
    let frameId = 0;
    const monitor = (now: number) => {
      frames.push(now);
      const canvas = page.canvas;
      const painted = canvas.width && canvas.height && canvas.getContext("2d")!
        .getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
      if (!painted || painted[0] >= 64 || painted[3] !== 255 || !canvas.isConnected) whiteFrames++;
      frameId = requestAnimationFrame(monitor);
    };
    const started = await frame();
    frameId = requestAnimationFrame(monitor);
    const initialScale = reader.getScale();
    const scales: number[] = [];
    let maxAnchorError = 0;
    let prevented = 0;
    try {
      for (let index = 0; index < 25; index++) {
        const event = new WheelEvent("wheel", { clientX: x, clientY: y, deltaY: index < 14 ? -18 : 12,
          ctrlKey: true, bubbles: true, cancelable: true });
        page.wrapper.dispatchEvent(event);
        prevented += Number(event.defaultPrevented);
        scales.push(reader.getScale());
        maxAnchorError = Math.max(maxAnchorError, anchorError());
        if (index < 24) await delay(16);
      }
      const preview = { ...counts };
      const committedBefore = page.renderedScale;
      await delay(200);
      const frameDts = frames.slice(1).map((time, index) => time - frames[index])
        .filter((_, index) => frames[index + 1] < commitStart).sort((a, b) => a - b);
      longTasks.push(...observer.takeRecords());
      return {
        initialScale, scales, prevented, committedBefore, preview, maxAnchorError, whiteFrames,
        frameSampleCount: frameDts.length, frameP95: frameDts[Math.ceil(frameDts.length * .95) - 1] ?? null,
        longTaskCount: longTasks.filter(task => task.startTime >= started && task.startTime < commitStart).length,
        settled: { ...counts, anchorError: anchorError(), scale: reader.getScale(), renderedScale: page.renderedScale,
          pending: !!page.renderPromise, transformCleared: page.wrapper.parentElement!.style.transform === "" },
      };
    } finally {
      cancelAnimationFrame(frameId);
    }
  } finally {
    observer.disconnect();
    mutations.disconnect();
    await close();
  }
}

let scrollReader: Awaited<ReturnType<typeof openReader>>;
async function scrollBurst() {
  const { reader, scroll } = scrollReader;
  let rectReads = 0, tailWrites = 0;
  const getRect = Element.prototype.getBoundingClientRect;
  const setProperty = CSSStyleDeclaration.prototype.setProperty;
  Element.prototype.getBoundingClientRect = function () {
    rectReads++;
    return getRect.call(this);
  };
  CSSStyleDeclaration.prototype.setProperty = function (...args) {
    if (args[0] === "--ms-extend-scroll-tail") tailWrites++;
    return setProperty.apply(this, args);
  };
  try {
    const startTop = scroll.scrollTop;
    for (let step = 0; step < 30; step++) {
      scroll.scrollTop += 180;
      await frame();
    }
    await frame();
    return { rectReads, tailWrites, scrollDistance: scroll.scrollTop - startTop, pages: reader.getDoc().numPages, currentPage: reader.getCurrentPage() };
  } finally {
    Element.prototype.getBoundingClientRect = getRect;
    CSSStyleDeclaration.prototype.setProperty = setProperty;
  }
}

Object.assign(window, { perf: {
  textColumns, zoomBurst, scrollBurst,
  openScroll: async () => { scrollReader = await openReader("scroll"); return true; },
  closeScroll: async () => { await scrollReader.close(); return true; },
} });
`;

async function createPdfs(directory) {
  const zoom = await PDFDocument.create();
  zoom.addPage([595.28, 841.89]).drawRectangle({ x: 45, y: 45, width: 505, height: 752, color: rgb(.04, .04, .04) });
  await writeFile(join(directory, "zoom.pdf"), await zoom.save());
  const scroll = await PDFDocument.create();
  const font = await scroll.embedFont(StandardFonts.Helvetica);
  for (let pageNum = 1; pageNum <= 50; pageNum++) {
    const page = scroll.addPage([595.28, 841.89]);
    page.drawText(`Page ${pageNum} - MarginStudy performance fixture`, { x: 48, y: 800, size: 14, font });
    for (let row = 0; row < 38; row++) {
      const y = 760 - row * 18;
      page.drawText(`Line ${row + 1}: Recall and spaced retrieval practice.`, { x: 48, y, size: 9, font });
      page.drawText(`Line ${row + 1}: Structural anchors in the right column.`, { x: 315, y, size: 9, font });
    }
  }
  await writeFile(join(directory, "scroll.pdf"), await scroll.save());
}

async function connectMetrics(url) {
  const address = new URL((await browser("get", "cdp-url")).stdout.trim());
  const pages = await (await fetch(`http://${address.host}/json/list`)).json();
  const target = pages.find(page => page.type === "page" && page.url === url);
  if (!target?.webSocketDebuggerUrl) throw new Error("缺少验收页的 CDP 目标");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const receive = event => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    const timer = setTimeout(() => {
      socket.removeEventListener("message", receive);
      reject(new Error(`CDP 超时 ${method}`));
    }, 5000);
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => socket.close() };
}

await mkdir(tempRoot, { recursive: true });
const temporary = await mkdtemp(join(tempRoot, "pdf-perf-"));
const assets = new Map();
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset.type }).end(asset.body);
  else response.writeHead(404).end();
});
let cdp;
try {
  await createPdfs(temporary);
  await writeFile(join(temporary, "fixture.ts"), source);
  await writeFile(join(temporary, "obsidian.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt")));
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('offline fixture');}");
  await build({
    entryPoints: [join(temporary, "fixture.ts")], bundle: true, platform: "browser", target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    plugins: [{
      name: "synthetic-host",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian.ts") }));
        builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
      },
    }],
  });
  const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0}</style><main id="fixtures"></main><script src="/fixture.js"></script>';
  assets.set("/", { type: "text/html", body: html });
  const styles = ["base", "reader", "mindmap", "review", "import", "organize", "workspace", "ai", "research"];
  const css = await Promise.all(styles.map(name => readFile(join(project, "src/styles", `styles-${name}.css`), "utf8")));
  assets.set("/styles.css", { type: "text/css", body: css.join("\n") });
  for (const [name, type, directory] of [
    ["fixture.js", "application/javascript", temporary], ["pdf.worker.js", "application/javascript", project],
    ["zoom.pdf", "application/pdf", temporary], ["scroll.pdf", "application/pdf", temporary],
  ]) assets.set("/" + name, { type, body: await readFile(join(directory, name)) });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await browser("open", url);
  await browser("set", "viewport", "1512", "940", "2");
  await browser("wait", "--fn", "typeof window.perf === 'object'");
  cdp = await connectMetrics(url);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1512, height: 940, deviceScaleFactor: 2, mobile: false });
  const dpr = await evaluate("window.devicePixelRatio");
  const columns = [await evaluate("perf.textColumns(false)"), await evaluate("perf.textColumns(true)")];
  const zoom = await evaluate("perf.zoomBurst()");
  await evaluate("perf.openScroll()");
  await cdp.send("Performance.enable");
  const stylesMs = async () => (await cdp.send("Performance.getMetrics")).metrics.find(metric => metric.name === "RecalcStyleDuration").value * 1000;
  const startStylesMs = await stylesMs();
  const scroll = await evaluate("perf.scrollBurst()");
  scroll.recalcStyleMs = await stylesMs() - startStylesMs;
  await evaluate("perf.closeScroll()");

  const results = [];
  const check = (name, passed) => results.push({ name, passed });
  check("DPR=2", dpr === 2);
  check("A1 · both 602-span layouts ≤ 5 ms", columns.every(item => item.spans === 602 && item.elapsedMs <= 5));
  check("A2 · single column, asymmetric columns, spanning titles and line endings", columns.every(item => item.correct && item.lineBreaks));
  check("A3 · three consecutive reorder calls stay idempotent", columns.every(item => item.idempotent));
  check("B1 · 25 events update preview geometry in the dispatch tick",
    zoom.prevented === 25 && zoom.scales.every((scale, index) => scale !== (zoom.scales[index - 1] ?? zoom.initialScale)) &&
      zoom.maxAnchorError <= 2 && zoom.committedBefore === zoom.initialScale);
  check("B2 · no preview rendering, saves or page resizing", Object.values(zoom.preview).every(value => value === 0));
  check("B3 · preview frames p95 ≤ 25 ms and zero long tasks",
    zoom.frameSampleCount >= 15 && zoom.frameP95 <= 25 && zoom.longTaskCount === 0);
  const settled = zoom.settled;
  check("B4 · one precise redraw and save after 200 ms",
    settled.commit === 1 && settled.renderPage === 1 && settled.redraw === 1 && settled.saveReadingState === 1 && settled.storeSave === 1 &&
      settled.renderedScale === settled.scale && settled.scale === zoom.scales.at(-1) && !settled.pending && settled.transformCleared);
  check("B5 · anchor error ≤ 2 px after commit and no blank canvas frame", settled.anchorError <= 2 && zoom.whiteFrames === 0);
  check("C1 · 30 scroll steps through 50-page PDF with ≤ 600 DOMRect reads",
    scroll.pages === 50 && scroll.scrollDistance === 5400 && scroll.currentPage > 1 && scroll.rectReads <= 600);
  check("C2 · ≤ 2 tail property writes", scroll.tailWrites <= 2);
  check("C3 · ≤ 30 ms style recomputation", scroll.recalcStyleMs <= 30);
  console.log(JSON.stringify({ dpr, columns, zoom, scroll, results }, null, 2));
  if (results.some(result => !result.passed)) process.exitCode = 1;
} finally {
  cdp?.close();
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
  await rm(temporary, { recursive: true, force: true });
}
