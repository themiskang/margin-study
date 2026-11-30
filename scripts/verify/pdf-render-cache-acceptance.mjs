/**
 * [INPUT]: 依赖 ReaderView、Store 与 scripts/verify/ego-harness.mjs。
 * [OUTPUT]: 验证 OPT-PDF-01 页级 imageRects 与 textContent 缓存的 4 条二值断言（同页多倍率去重、空闲高清升级去重、切文档/页编辑/关闭失效、40 页容量有界）及缩放耗时指标。
 * [POS]: 公开浏览器验收套件 pdf-render-cache，注册于 scripts/verify.mjs。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-pdf-render-cache-")));

const fakePdfSource = `
export const events: any[] = [];
export const stats: {
  getOperatorList: Record<string, number>;
  getTextContent: Record<string, number>;
  renderTextLayer: number;
  renderTextLayerByPage: Record<string, number>;
  renderPage: Record<string, number>;
} = {
  getOperatorList: {},
  getTextContent: {},
  renderTextLayer: 0,
  renderTextLayerByPage: {},
  renderPage: {},
};

export function resetStats() {
  events.length = 0;
  stats.getOperatorList = {};
  stats.getTextContent = {};
  stats.renderTextLayer = 0;
  stats.renderTextLayerByPage = {};
  stats.renderPage = {};
}

const OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
};

function inc(map: Record<string, number>, key: string) {
  map[key] = (map[key] ?? 0) + 1;
}

export async function initPdfWorker() {}

export async function loadPdf(data: ArrayBuffer, signal?: AbortSignal) {
  const raw = new TextDecoder().decode(data);
  const config = raw.startsWith("%PDF")
    ? { name: "blank", pages: 1, imagesByPage: { 1: [] }, textsByPage: { 1: [] } }
    : JSON.parse(raw);
  await new Promise(r => setTimeout(r, config.loadDelay || 0));
  if (signal?.aborted && !config.ignoreAbort) throw new DOMException("cancelled", "AbortError");
  const doc = {
    name: config.name,
    numPages: config.pages || 3,
    outline: config.outline,
    destroyed: false,
    async destroy() {
      this.destroyed = true;
      events.push(["destroy", config.name]);
    },
    async getPage(num: number) {
      await new Promise(r => setTimeout(r, config.pageDelay || 0));
      const key = config.name + ":" + num;
      const pageImages: Array<{ x: number; y: number; w: number; h: number }> =
        config.imagesByPage?.[num] ?? config.defaultImages ?? [{ x: 40 + num, y: 80 + num, w: 120, h: 90 }];
      const pageTexts: Array<{ str: string; x: number; y: number; w: number; h: number; hasEOL?: boolean }> =
        config.textsByPage?.[num] ?? [{ str: config.name + " page " + num + " body", x: 60, y: 500, w: 220, h: 16 }];
      return {
        pageNumber: num,
        getViewport({ scale, rotation: extraRot }: { scale: number; rotation?: number }) {
          const [x0, y0, x1, y1] = config.crop || [0, 0, 600, 800];
          const baseRot = config.rotations?.[num - 1] ?? config.rotation ?? 0;
          const rotation = ((extraRot ?? baseRot) % 360 + 360) % 360;
          const coefficients: Record<number, number[]> = {
            0: [1, 0, 0, -1, -x0, y1],
            90: [0, 1, 1, 0, -y0, -x0],
            180: [-1, 0, 0, 1, x1, -y0],
            270: [0, -1, -1, 0, y1, x1],
          };
          const [a, b, c, d, e, f] = coefficients[rotation].map(v => v * scale);
          const transform = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
          return {
            width: (rotation % 180 ? y1 - y0 : x1 - x0) * scale,
            height: (rotation % 180 ? x1 - x0 : y1 - y0) * scale,
            scale,
            rotation,
            convertToPdfPoint(x: number, y: number) {
              const det = a * d - b * c;
              return [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
            },
            convertToViewportRectangle(rect: number[]) {
              return [...transform(rect[0], rect[1]), ...transform(rect[2], rect[3])];
            },
          };
        },
        render({ canvasContext, viewport }: any) {
          let done = false;
          let rejecter: any;
          const promise = new Promise<void>((resolve, reject) => {
            rejecter = reject;
            setTimeout(() => {
              if (done) return;
              done = true;
              inc(stats.renderPage, key);
              canvasContext.fillStyle = "#fff";
              canvasContext.fillRect(0, 0, viewport.width, viewport.height);
              canvasContext.fillStyle = "#222";
              canvasContext.fillText(config.name + " page " + num, 20, 30);
              events.push(["render", config.name, num, viewport.scale]);
              resolve();
            }, config.renderDelay || 0);
          });
          return {
            promise,
            cancel() {
              if (done) return;
              done = true;
              const e = new Error("cancelled");
              e.name = "RenderingCancelledException";
              rejecter(e);
            },
          };
        },
        async getOperatorList() {
          inc(stats.getOperatorList, key);
          if (config.opDelay) await new Promise(r => setTimeout(r, config.opDelay));
          const fnArray: number[] = [];
          const argsArray: any[] = [];
          // Simulate non-trivial operator stream overhead when configured
          const fillerOps = config.fillerOps || 0;
          for (let i = 0; i < fillerOps; i++) {
            fnArray.push(OPS.save, OPS.restore);
            argsArray.push([], []);
          }
          for (const img of pageImages) {
            fnArray.push(OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore);
            argsArray.push([], [img.w, 0, 0, img.h, img.x, img.y], ["img_" + num], []);
          }
          return { fnArray, argsArray };
        },
        async getTextContent() {
          inc(stats.getTextContent, key);
          if (config.textDelay) await new Promise(r => setTimeout(r, config.textDelay));
          const res = {
            items: pageTexts.map(t => ({ ...t })),
            styles: {},
          };
          Object.defineProperty(res, "__msPageKey", { value: key, enumerable: false });
          return res;
        },
        cleanup() {},
      };
    },
  };
  events.push(["load", config.name]);
  return doc;
}

export const pdfjsLib = {
  OPS,
  renderTextLayer({ textContentSource, container, viewport }: any) {
    stats.renderTextLayer++;
    const pageKey = textContentSource?.__msPageKey;
    if (pageKey) inc(stats.renderTextLayerByPage, pageKey);
    for (const item of textContentSource.items) {
      const span = document.createElement("span");
      span.textContent = item.str;
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([item.x, item.y, item.x + item.w, item.y + item.h]);
      span.style.cssText = \`left:\${Math.min(x1, x2)}px;top:\${Math.min(y1, y2)}px;font-size:\${16 * viewport.scale}px;height:\${Math.abs(y2 - y1)}px;transform:none\`;
      container.append(span);
      if (item.hasEOL) container.append(document.createElement("br"));
    }
    return { promise: Promise.resolve(), cancel() {} };
  },
};
`;

const fixtureSource = `
import { TFile } from "obsidian";
import { Store } from "${project}/src/model/store";
import { DEFAULT_SETTINGS } from "${project}/src/types";
import { ReaderView } from "${project}/src/pdf/readerView";
import { orderTextColumns } from "${project}/src/pdf/textColumns";
import { stats as pdfStats, resetStats } from "${project}/src/pdf/pdfjs";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const errors: string[] = [];
window.addEventListener("error", e => errors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));

const hostRoot = document.getElementById("fixtures")!;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));

function makePdfBytes(config: object): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify(config)).buffer;
}

function createReaderEnv(pdfConfigs: Record<string, object>) {
  const sources = new Map<string, { file: TFile; binary: ArrayBuffer }>();
  for (const [path, cfg] of Object.entries(pdfConfigs)) {
    const binary = makePdfBytes(cfg);
    sources.set(path, { file: new TFile(path, binary.byteLength), binary });
  }
  const adapterFiles = new Map<string, string>();
  const folders = new Set<string>();
  const vaultEvents = new Map<string, Set<(...args: any[]) => void>>();
  const wsEvents = new Map<string, Set<(...args: any[]) => void>>();
  const dock = () => ({ collapsed: false, containerEl: document.createElement("div"), collapse() { this.collapsed = true; }, expand() { this.collapsed = false; } });
  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...sources.values()].map(v => v.file),
      getAbstractFileByPath: (p: string) => sources.get(p)?.file ?? null,
      async read() { return ""; },
      async readBinary(file: TFile) { return sources.get(file.path)!.binary.slice(0); },
      getResourcePath: (file: TFile) => "/synthetic/" + encodeURIComponent(file.path),
      on(name: string, cb: any) { const s = vaultEvents.get(name) ?? new Set(); s.add(cb); vaultEvents.set(name, s); return { off: () => s.delete(cb) }; },
      adapter: {
        async exists(p: string) { return adapterFiles.has(p) || sources.has(p) || folders.has(p); },
        async read(p: string) { if (!adapterFiles.has(p)) throw new Error("Missing " + p); return adapterFiles.get(p)!; },
        async write(p: string, v: string) { adapterFiles.set(p, v); },
        async mkdir(p: string) { folders.add(p); },
        async remove(p: string) { adapterFiles.delete(p); },
        async rename(from: string, to: string) { adapterFiles.set(to, adapterFiles.get(from)!); adapterFiles.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    commands: { commands: {}, executeCommandById: () => false },
    workspace: {
      containerEl: document.createElement("div"),
      leftSplit: dock(), rightSplit: dock(), rootSplit: {}, activeLeaf: null as any, centerLeaf: null as any,
      on(name: string, cb: any) { const s = wsEvents.get(name) ?? new Set(); s.add(cb); wsEvents.set(name, s); return { off: () => s.delete(cb) }; },
      offref(ref: any) { ref.off(); },
      onLayoutReady(cb: any) { cb(); },
      getMostRecentLeaf() { return this.centerLeaf; },
      requestSaveLayout() {},
      getLeaf() { return { setViewState: async () => {} }; },
      openLinkText: async () => {},
      revealLeaf: async () => {},
      setActiveLeaf(next: any) { this.activeLeaf = next; },
    },
  };
  let disk: any = {
    cards: [], nodes: [], edges: [], srs: {},
    studySets: [{ id: "set-1", name: "Cache Test", docPaths: Object.keys(pdfConfigs), createdAt: "2026-11-29T00:00:00Z" }],
    canvases: [{ id: "canvas-1", studySetId: "set-1", name: "Map 1", createdAt: "2026-11-29T00:00:00Z" }],
    activeStudySetId: "set-1", activeCanvasId: "canvas-1",
    settings: { ...DEFAULT_SETTINGS, scale: 1.0 },
  };
  const host: any = {
    app,
    loadData: async () => JSON.parse(JSON.stringify(disk)),
    saveData: async (v: any) => { disk = JSON.parse(JSON.stringify(v)); },
  };
  return { app, host };
}

async function mountReader(pdfConfigs: Record<string, object>) {
  hostRoot.replaceChildren();
  const { app, host } = createReaderEnv(pdfConfigs);
  const store = new Store(host);
  await store.load();
  const plugin: any = {
    manifest: { id: "margin-study" },
    app,
    store,
    viewEvents: {},
    studyWorkspace: null,
    activeReader: null,
    refreshMindmap() {},
    refreshSidebar() {},
    ensureSplitLayout: async () => {},
    openDocument: async () => {},
  };
  const leaf: any = { app, view: null };
  const reader = new ReaderView(leaf, plugin);
  leaf.view = reader;
  hostRoot.appendChild((reader as any).containerEl);
  await reader.onOpen();
  return { reader, store, plugin };
}

function getSpanTexts(reader: ReaderView, pageNum: number): string[] {
  const rec = reader.getPageRecord(pageNum);
  if (!rec) return [];
  return Array.from(rec.textLayer.querySelectorAll("span")).map(s => s.textContent ?? "");
}

function rectsEqual(a: any[] | undefined, b: Array<{ x: number; y: number; w: number; h: number }>): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every((r, i) =>
    Math.abs(r.x - b[i].x) < 0.1 &&
    Math.abs(r.y - b[i].y) < 0.1 &&
    Math.abs(r.w - b[i].w) < 0.1 &&
    Math.abs(r.h - b[i].h) < 0.1,
  );
}

async function renderAtScale(reader: ReaderView, pageNum: number, scale: number): Promise<number> {
  (reader as any).scale = scale;
  const rec = reader.getPageRecord(pageNum);
  if (rec) {
    rec.renderedScale = -1;
  }
  const t0 = performance.now();
  await reader.renderPage(pageNum);
  const dt = performance.now() - t0;
  await frame();
  return dt;
}

async function runAll() {
  const results: Array<{ id: string; name: string; passed: boolean; details: any }> = [];

  // ===== A1: 同页多倍率去重 =====
  {
    resetStats();
    const expectedImages = [
      { x: 50, y: 100, w: 180, h: 120 },
      { x: 300, y: 420, w: 140, h: 90 },
    ];
    const expectedTexts = [
      { str: "Alpha Heading", x: 60, y: 700, w: 180, h: 18, hasEOL: true },
      { str: "Beta Paragraph", x: 60, y: 500, w: 240, h: 16, hasEOL: true },
      { str: "Gamma Footer", x: 60, y: 120, w: 160, h: 14 },
    ];
    const { reader } = await mountReader({
      "DocA.pdf": {
        name: "DocA",
        pages: 2,
        opDelay: 8,
        textDelay: 8,
        fillerOps: 2000,
        imagesByPage: { 1: expectedImages },
        textsByPage: { 1: expectedTexts },
      },
    });
    try {
      await reader.loadFileByPath("DocA.pdf");
      // loadFileByPath renders page 1 at initial scale 1.0
      await frame();
      let zoom3RenderMs = 0;
      for (const s of [1.5, 2.0, 1.2]) {
        zoom3RenderMs += await renderAtScale(reader, 1, s);
      }
      zoom3RenderMs = Number(zoom3RenderMs.toFixed(2));
      const rec = reader.getPageRecord(1);
      const opCalls = pdfStats.getOperatorList["DocA:1"] ?? 0;
      const textCalls = pdfStats.getTextContent["DocA:1"] ?? 0;
      const renderCalls = pdfStats.renderPage["DocA:1"] ?? 0;
      const spans = getSpanTexts(reader, 1);
      const imgsOk = rectsEqual(rec?.imageRects, expectedImages);
      const textOk = JSON.stringify(spans) === JSON.stringify(expectedTexts.map(t => t.str));
      const passed = opCalls === 1 && textCalls === 1 && renderCalls === 4 && imgsOk && textOk;
      results.push({
        id: "A1",
        name: "同页多倍率去重 (1.0 -> 1.5 -> 2.0 -> 1.2)",
        passed,
        details: { opCalls, textCalls, renderCalls, zoom3RenderMs, imgsOk, textOk, spans, imageRects: rec?.imageRects },
      });
    } finally {
      await reader.onClose();
    }
  }

  // ===== A2: 空闲高清升级去重 =====
  {
    resetStats();
    const expectedImages = [{ x: 75, y: 150, w: 200, h: 140 }];
    const expectedTexts = [
      { str: "Upgrade Title", x: 50, y: 680, w: 200, h: 18, hasEOL: true },
      { str: "Upgrade Content", x: 50, y: 420, w: 240, h: 16 },
    ];
    const origDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    const setDpr = (val: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: val });
    setDpr(1);
    const { reader } = await mountReader({
      "DocUpgrade.pdf": {
        name: "DocUpgrade",
        pages: 2,
        imagesByPage: { 1: expectedImages },
        textsByPage: { 1: expectedTexts },
      },
    });
    try {
      await reader.loadFileByPath("DocUpgrade.pdf");
      await frame();
      const rec0 = reader.getPageRecord(1)!;
      const w0 = rec0.canvas.width;
      const textLayerRef0 = rec0.textLayer;

      // 1st idle upgrade: DPR 1 -> 1.5
      setDpr(1.5);
      (reader as any).visiblePages.add(1);
      (reader as any).queuePageUpgrade(1, 1.5);
      await (reader as any).runIdleUpgrade();
      await frame();
      const w1 = reader.getPageRecord(1)!.canvas.width;

      // 2nd idle upgrade: DPR 1.5 -> 2.0
      setDpr(2);
      (reader as any).visiblePages.add(1);
      (reader as any).queuePageUpgrade(1, 2);
      await (reader as any).runIdleUpgrade();
      await frame();
      const rec2 = reader.getPageRecord(1)!;
      const w2 = rec2.canvas.width;

      const opCalls = pdfStats.getOperatorList["DocUpgrade:1"] ?? 0;
      const textCalls = pdfStats.getTextContent["DocUpgrade:1"] ?? 0;
      const renderCalls = pdfStats.renderPage["DocUpgrade:1"] ?? 0;
      const textLayerCalls = pdfStats.renderTextLayerByPage["DocUpgrade:1"] ?? 0;
      const reusedDom = rec2.textLayer === textLayerRef0;
      const imgsOk = rectsEqual(rec2.imageRects, expectedImages);
      const spans = getSpanTexts(reader, 1);
      const textOk = JSON.stringify(spans) === JSON.stringify(expectedTexts.map(t => t.str));
      const upgradedTwice = w0 < w1 && w1 < w2 && renderCalls === 3;
      const passed = upgradedTwice && opCalls === 1 && textCalls === 1 && textLayerCalls === 1 && reusedDom && imgsOk && textOk;
      results.push({
        id: "A2",
        name: "空闲高清升级去重 (低 DPR 首帧 + runIdleUpgrade 2 次)",
        passed,
        details: { canvasWidths: [w0, w1, w2], renderCalls, opCalls, textCalls, textLayerCalls, reusedDom, imgsOk, textOk },
      });
    } finally {
      await reader.onClose();
      if (origDpr) Object.defineProperty(window, "devicePixelRatio", origDpr);
      else setDpr(1);
    }
  }

  // ===== A3: 失效正确 (切新 PDF / 页编辑旋转·删页·插页 / onClose) =====
  {
    resetStats();
    const docAImg1 = [{ x: 11, y: 22, w: 110, h: 80 }];
    const docBImg1 = [{ x: 99, y: 210, w: 220, h: 85 }];
    const editImg1 = [{ x: 10, y: 20, w: 100, h: 60 }];
    const editImg2 = [{ x: 20, y: 40, w: 120, h: 70 }];
    const editImg3 = [{ x: 30, y: 60, w: 140, h: 80 }];
    const docCImg1 = [{ x: 77, y: 88, w: 160, h: 95 }];
    const configs = {
      "DocA.pdf": {
        name: "DocA",
        pages: 2,
        imagesByPage: { 1: docAImg1 },
        textsByPage: { 1: [{ str: "DocA Unique Text", x: 50, y: 500, w: 200, h: 16 }] },
      },
      "DocB.pdf": {
        name: "DocB",
        pages: 2,
        imagesByPage: { 1: docBImg1 },
        textsByPage: { 1: [{ str: "DocB Unique Text", x: 50, y: 500, w: 200, h: 16 }] },
      },
      "DocEdit.pdf": {
        name: "DocEdit",
        pages: 3,
        imagesByPage: { 1: editImg1, 2: editImg2, 3: editImg3 },
        textsByPage: {
          1: [{ str: "EditPage 1 Text", x: 50, y: 500, w: 200, h: 16 }],
          2: [{ str: "EditPage 2 Text", x: 50, y: 500, w: 200, h: 16 }],
          3: [{ str: "EditPage 3 Text", x: 50, y: 500, w: 200, h: 16 }],
        },
      },
      "DocC.pdf": {
        name: "DocC",
        pages: 1,
        imagesByPage: { 1: docCImg1 },
        textsByPage: { 1: [{ str: "DocC Fresh Text", x: 50, y: 500, w: 200, h: 16 }] },
      },
    };

    const { reader } = await mountReader(configs);
    // 3a: switch PDF
    await reader.loadFileByPath("DocA.pdf");
    await frame();
    await reader.loadFileByPath("DocB.pdf");
    await frame();
    const switchImgOk = rectsEqual(reader.getPageRecord(1)?.imageRects, docBImg1);
    const switchTextOk = JSON.stringify(getSpanTexts(reader, 1)) === JSON.stringify(["DocB Unique Text"]);
    const switchCallsOk = (pdfStats.getOperatorList["DocB:1"] ?? 0) === 1 && (pdfStats.getTextContent["DocB:1"] ?? 0) === 1;

    // 3b: page edits (rotate / delete / insert)
    await reader.loadFileByPath("DocEdit.pdf");
    await reader.renderPage(2);
    await reader.renderPage(3);
    await frame();
    const editOpsBeforeRotate = pdfStats.getOperatorList["DocEdit:1"] ?? 0;
    const editTextBeforeRotate = pdfStats.getTextContent["DocEdit:1"] ?? 0;

    // Rotate page 1
    await reader.rotatePdfPage(1);
    await frame();
    const rotated = reader.getPdfPageRotation(1) === 90;
    const rotateReextracted =
      (pdfStats.getOperatorList["DocEdit:1"] ?? 0) > editOpsBeforeRotate &&
      (pdfStats.getTextContent["DocEdit:1"] ?? 0) > editTextBeforeRotate;

    // Delete page 2 -> old page 3 becomes new page 2
    await reader.removePdfPage(2);
    await reader.renderPage(2);
    await frame();
    const delImgOk = rectsEqual(reader.getPageRecord(2)?.imageRects, editImg3);
    const delTextOk = JSON.stringify(getSpanTexts(reader, 2)) === JSON.stringify(["EditPage 3 Text"]);

    // Insert blank page after page 1 -> new page 2 is blank, old page 2 (EditPage 3) shifts to page 3
    await reader.insertBlankPage(1);
    await reader.renderPage(2);
    await reader.renderPage(3);
    await frame();
    const blankImgOk = rectsEqual(reader.getPageRecord(2)?.imageRects, []);
    const blankTextOk = getSpanTexts(reader, 2).length === 0;
    const shiftedImgOk = rectsEqual(reader.getPageRecord(3)?.imageRects, editImg3);
    const shiftedTextOk = JSON.stringify(getSpanTexts(reader, 3)) === JSON.stringify(["EditPage 3 Text"]);

    // 3c: onClose() clears all caches, reopen reads DocC cleanly
    await reader.onClose();
    const cacheAfterClose = typeof (reader as any).getRenderCacheStats === "function"
      ? (reader as any).getRenderCacheStats()
      : { textContentCacheSize: -1, imageRectsCachedPages: -1 };
    const closeCleared = cacheAfterClose.textContentCacheSize === 0 && cacheAfterClose.imageRectsCachedPages === 0;

    const { reader: reader2 } = await mountReader(configs);
    try {
      await reader2.loadFileByPath("DocC.pdf");
      await frame();
      const reopenImgOk = rectsEqual(reader2.getPageRecord(1)?.imageRects, docCImg1);
      const reopenTextOk = JSON.stringify(getSpanTexts(reader2, 1)) === JSON.stringify(["DocC Fresh Text"]);
      const passed = switchImgOk && switchTextOk && switchCallsOk &&
        rotated && rotateReextracted &&
        delImgOk && delTextOk &&
        blankImgOk && blankTextOk && shiftedImgOk && shiftedTextOk &&
        closeCleared && reopenImgOk && reopenTextOk;
      results.push({
        id: "A3",
        name: "失效正确 (切新 PDF / 旋转·删页·插页 / onClose)",
        passed,
        details: {
          switchImgOk, switchTextOk, switchCallsOk,
          rotated, rotateReextracted,
          delImgOk, delTextOk,
          blankImgOk, blankTextOk, shiftedImgOk, shiftedTextOk,
          cacheAfterClose, closeCleared, reopenImgOk, reopenTextOk,
        },
      });
    } finally {
      await reader2.onClose();
    }
  }

  // ===== A4: 容量有界 (40 页连续渲染 <= 16 且不突破硬像素预算) =====
  {
    resetStats();
    const { reader } = await mountReader({
      "Doc40.pdf": { name: "Doc40", pages: 40 },
    });
    try {
      await reader.loadFileByPath("Doc40.pdf");
      await frame();
      let maxCacheSeen = 0;
      for (let p = 1; p <= 40; p++) {
        (reader as any).visiblePages.clear();
        (reader as any).visiblePages.add(p);
        await reader.renderPage(p);
        const st = typeof (reader as any).getRenderCacheStats === "function"
          ? (reader as any).getRenderCacheStats()
          : { textContentCacheSize: -1, imageRectsCachedPages: -1 };
        if (st.textContentCacheSize > maxCacheSeen) maxCacheSeen = st.textContentCacheSize;
      }
      const finalCache = typeof (reader as any).getRenderCacheStats === "function"
        ? (reader as any).getRenderCacheStats()
        : { textContentCacheSize: -1, imageRectsCachedPages: -1 };
      const mem = reader.getMemoryStats();
      const cacheBounded = finalCache.textContentCacheSize > 0 && finalCache.textContentCacheSize <= 16 && maxCacheSeen <= 16;
      const budgetOk = mem.peakTotalPixels <= mem.hardBudgetPixels;
      const passed = cacheBounded && budgetOk;
      results.push({
        id: "A4",
        name: "容量有界 (40 页 textContent 缓存 <= 16 且守住硬像素预算)",
        passed,
        details: {
          maxCacheSeen,
          finalCache,
          peakTotalPixels: mem.peakTotalPixels,
          hardBudgetPixels: mem.hardBudgetPixels,
          cacheBounded,
          budgetOk,
        },
      });
    } finally {
      await reader.onClose();
    }
  }

  // ===== A5 & A7: 双留白页连续 3 次 runIdleUpgrade 不漂移 + 与未复用基线完全一致 =====
  {
    resetStats();
    const extendTexts = [
      { str: "Top Row Before Gap1", x: 60, y: 700, w: 220, h: 16, hasEOL: true },
      { str: "Middle Row Between Gaps", x: 60, y: 480, w: 240, h: 16, hasEOL: true },
      { str: "Bottom Row After Gap2", x: 60, y: 150, w: 220, h: 16 },
    ];
    const extendImages = [{ x: 60, y: 200, w: 150, h: 100 }];
    const origDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    const setDpr = (val: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: val });
    setDpr(1);
    const { reader, store } = await mountReader({
      "DocExtend.pdf": {
        name: "DocExtend",
        pages: 1,
        imagesByPage: { 1: extendImages },
        textsByPage: { 1: extendTexts },
      },
    });
    try {
      store.updateDocMeta("DocExtend.pdf", {
        pdfExtendMode: "expand",
        pdfExtendNotes: [
          {
            id: "ext-1",
            pageId: "source:1",
            anchor: { x: 0.5, y: 0.25 },
            height: 160,
            text: "Gap 1",
            createdAt: "2026-11-29T00:00:00Z",
          },
          {
            id: "ext-2",
            pageId: "source:1",
            anchor: { x: 0.5, y: 0.55 },
            height: 160,
            text: "Gap 2",
            createdAt: "2026-11-29T00:00:00Z",
          },
        ],
      });
      await reader.loadFileByPath("DocExtend.pdf");
      await frame();
      const measureSpans = () => {
        const rec = reader.getPageRecord(1)!;
        const wrapTop = rec.wrapper.getBoundingClientRect().top;
        const wrapLeft = rec.wrapper.getBoundingClientRect().left;
        return Array.from(rec.textLayer.querySelectorAll("span")).map(s => {
          const r = s.getBoundingClientRect();
          return {
            text: s.textContent ?? "",
            top: Number((r.top - wrapTop).toFixed(4)),
            left: Number((r.left - wrapLeft).toFixed(4)),
            viewportTop: Number(r.top.toFixed(4)),
          };
        });
      };

      const initialSpans = measureSpans();
      const canvasWidths: number[] = [reader.getPageRecord(1)!.canvas.width];
      const textLayerRef0 = reader.getPageRecord(1)!.textLayer;
      const upgradeSnapshots: Array<ReturnType<typeof measureSpans>> = [];

      for (const nextDpr of [1.25, 1.5, 2.0]) {
        setDpr(nextDpr);
        (reader as any).visiblePages.add(1);
        (reader as any).queuePageUpgrade(1, nextDpr);
        await (reader as any).runIdleUpgrade();
        await frame();
        canvasWidths.push(reader.getPageRecord(1)!.canvas.width);
        upgradeSnapshots.push(measureSpans());
      }

      const midTops = upgradeSnapshots.map(snap => snap[1]?.top ?? -1);
      const midViewportTops = upgradeSnapshots.map(snap => snap[1]?.viewportTop ?? -1);
      const allFourSnapshots = [initialSpans, ...upgradeSnapshots];
      const maxRangeAcrossAll = Math.max(
        ...initialSpans.map((_, idx) => {
          const vals = allFourSnapshots.map(snap => snap[idx]?.top ?? NaN);
          return Math.max(...vals) - Math.min(...vals);
        }),
      );
      const maxRangeAcross3Upgrades = Math.max(
        ...initialSpans.map((_, idx) => {
          const vals = upgradeSnapshots.map(snap => snap[idx]?.top ?? NaN);
          return Math.max(...vals) - Math.min(...vals);
        }),
      );
      const opCalls = pdfStats.getOperatorList["DocExtend:1"] ?? 0;
      const textCalls = pdfStats.getTextContent["DocExtend:1"] ?? 0;
      const textLayerCalls = pdfStats.renderTextLayer;
      const renderCalls = pdfStats.renderPage["DocExtend:1"] ?? 0;
      const upgradedThrice =
        canvasWidths.length === 4 &&
        canvasWidths[0] < canvasWidths[1] &&
        canvasWidths[1] < canvasWidths[2] &&
        canvasWidths[2] < canvasWidths[3] &&
        renderCalls === 4;
      const reusedDom = reader.getPageRecord(1)!.textLayer === textLayerRef0;
      const a5Passed =
        upgradedThrice &&
        reusedDom &&
        opCalls === 1 &&
        textCalls === 1 &&
        textLayerCalls === 1 &&
        maxRangeAcross3Upgrades === 0 &&
        maxRangeAcrossAll === 0;

      results.push({
        id: "A5",
        name: "双留白页连续 3 次空闲升级选字层零漂移",
        passed: a5Passed,
        details: {
          canvasWidths,
          initialMidTop: initialSpans[1]?.top,
          upgradeMidTops: midTops,
          upgradeMidViewportTops: midViewportTops,
          maxRangeAcross3Upgrades,
          maxRangeAcrossAll,
          opCalls,
          textCalls,
          textLayerCalls,
          renderCalls,
          reusedDom,
        },
      });

      // A7: 强制走无复用基线路径，与候选连续 3 次升级后坐标完全一致
      const candidateFinal = upgradeSnapshots[upgradeSnapshots.length - 1];
      const rec = reader.getPageRecord(1)!;
      rec.textLayoutKey = undefined;
      rec.renderedScale = -1;
      await reader.renderPage(1);
      await frame();
      const baselineSpans = measureSpans();
      const maxDiffVsBaseline = Math.max(
        ...baselineSpans.map((b, idx) => {
          const c = candidateFinal[idx];
          if (!c || c.text !== b.text) return Infinity;
          return Math.max(Math.abs(c.top - b.top), Math.abs(c.left - b.left));
        }),
      );
      const a7Passed = baselineSpans.length === candidateFinal.length && maxDiffVsBaseline === 0;
      results.push({
        id: "A7",
        name: "双留白页复用升级 3 次后坐标与未复用基线完全一致",
        passed: a7Passed,
        details: {
          baselineSpans,
          candidateFinal,
          maxDiffVsBaseline,
        },
      });
    } finally {
      await reader.onClose();
      if (origDpr) Object.defineProperty(window, "devicePixelRatio", origDpr);
      else setDpr(1);
    }
  }

  // ===== A6: orderTextColumns 连续调用 3 次幂等 =====
  {
    hostRoot.replaceChildren();
    const layer = document.createElement("div");
    layer.className = "ms-text-layer";
    layer.style.cssText = "position:relative;width:600px;height:800px;";
    hostRoot.appendChild(layer);
    const rows = [
      { text: "L1", left: 40, top: 100 },
      { text: "R1", left: 340, top: 100 },
      { text: "L2", left: 40, top: 130 },
      { text: "R2", left: 340, top: 130 },
      { text: "L3", left: 40, top: 160 },
      { text: "R3", left: 340, top: 160 },
      { text: "L4", left: 40, top: 190 },
      { text: "R4", left: 340, top: 190 },
    ];
    for (const r of rows) {
      const span = document.createElement("span");
      span.textContent = r.text;
      span.style.cssText = "position:absolute;left:" + r.left + "px;top:" + r.top + "px;width:120px;height:18px;font-size:14px;";
      layer.append(span, document.createElement("br"));
    }
    await frame();
    const vp = { width: 600, rotation: 0 };
    const snapLayer = () =>
      Array.from(layer.querySelectorAll("span")).map(s => {
        const rect = s.getBoundingClientRect();
        return {
          text: s.textContent ?? "",
          top: Number(rect.top.toFixed(4)),
          left: Number(rect.left.toFixed(4)),
        };
      });
    const runs: Array<ReturnType<typeof snapLayer>> = [];
    for (let i = 0; i < 3; i++) {
      orderTextColumns(layer, vp);
      runs.push(snapLayer());
    }
    const expectedOrder = ["L1", "L2", "L3", "L4", "R1", "R2", "R3", "R4"];
    const orderMatch = runs.every(run => JSON.stringify(run.map(x => x.text)) === JSON.stringify(expectedOrder));
    const maxPosRange = Math.max(
      ...runs[0].map((_, idx) => {
        const tops = runs.map(run => run[idx].top);
        const lefts = runs.map(run => run[idx].left);
        return Math.max(Math.max(...tops) - Math.min(...tops), Math.max(...lefts) - Math.min(...lefts));
      }),
    );
    const a6Passed = orderMatch && maxPosRange === 0;
    results.push({
      id: "A6",
      name: "orderTextColumns 连续调用 3 次位置与顺序完全幂等",
      passed: a6Passed,
      details: { orderMatch, maxPosRange, orders: runs.map(r => r.map(x => x.text)) },
    });
  }

  (window as any).cacheResults = results;
  (window as any).cacheErrors = errors;
  (window as any).cacheDone = true;
}

runAll().catch(err => {
  (window as any).cacheFatal = String(err?.stack ?? err);
  (window as any).cacheDone = true;
});
`;

try {
  await writeFile(join(temporary, "fixture.ts"), fixtureSource);
  await writeFile(join(temporary, "fakePdf.ts"), fakePdfSource);
  await writeFile(join(temporary, "obsidian-fixture.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8"));
  await writeFile(join(temporary, "fakeMammoth.ts"), await readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8"));
  const hash = createHash("sha256").update("pdf-render-cache").digest("hex");
  await writeFile(join(temporary, "crypto.ts"), `export function createHash(){let v="";return{update(x:any){v=String(x);return this;},digest(){return ${JSON.stringify(hash)};}};}`);
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('Network disabled');}");
  const styles = await Promise.all(["src/styles/styles-base.css", "src/styles/styles-reader.css"].map(n => readFile(join(project, n), "utf8")));
  await writeFile(join(temporary, "styles.css"), styles.join("\n"));
  await writeFile(
    join(temporary, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>OPT-PDF-01 acceptance</title><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>',
  );

  await build({
    entryPoints: [join(temporary, "fixture.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    plugins: [{
      name: "synthetic-host",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
        builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: join(temporary, "fakePdf.ts") }));
      },
    }],
  });

  const allowed = new Set(["index.html", "fixture.js", "styles.css"]);
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
    if (!allowed.has(name)) { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8");
    res.end(await readFile(join(temporary, name)));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const session = `marginstudy-pdf-cache-${process.pid}`;
  const browser = (...args) => runBrowser(session, ...args);
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1280", "800");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    const deadline = Date.now() + 120000;
    for (;;) {
      const state = JSON.parse((await browser("eval", "({done:!!window.cacheDone,fatal:window.cacheFatal||null})")).stdout);
      if (state.done || state.fatal || Date.now() > deadline) {
        if (state.fatal) throw new Error("Fixture fatal: " + state.fatal);
        if (!state.done) throw new Error("Timeout waiting for pdf-render-cache acceptance");
        break;
      }
      await new Promise(r => setTimeout(r, 150));
    }
    const payload = JSON.parse((await browser("eval", "({results:window.cacheResults,errors:window.cacheErrors})")).stdout);
    console.log(JSON.stringify(payload, null, 2));
    if (process.env.MARGINSTUDY_EVIDENCE_DIR) {
      const evidenceDir = resolve(process.env.MARGINSTUDY_EVIDENCE_DIR, "opt-pdf-01");
      await mkdir(evidenceDir, { recursive: true });
      const filename = process.env.OPT_PDF_01_EVIDENCE_FILE || "results.json";
      await writeFile(join(evidenceDir, filename), JSON.stringify({
        generatedAt: new Date().toISOString(),
        suite: "pdf-render-cache",
        passed: payload.errors.length === 0 && payload.results.every(r => r.passed),
        ...payload,
      }, null, 2) + "\n");
    }
    const failed = payload.results.filter(r => !r.passed);
    if (payload.errors.length > 0 || failed.length > 0) {
      throw new Error(`pdf-render-cache FAILED (${payload.results.length - failed.length}/${payload.results.length} passed, errors=${payload.errors.length})`);
    }
    console.log(`PASS pdf-render-cache: ${payload.results.length}/${payload.results.length} assertions passed`);
  } finally {
    await browser("close").catch(() => {});
    await new Promise(done => server.close(done));
  }
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
