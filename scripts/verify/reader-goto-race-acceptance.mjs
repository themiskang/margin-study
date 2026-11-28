/**
 * [INPUT]: 依赖 StudyWorkspaceView、ReaderView、Store 与 scripts/verify/ego-harness.mjs。
 * [OUTPUT]: 验证 GAP-READER-GOTO-01 的 4 条平滑跳页与历史恢复竞态二值断言。
 * [POS]: 公开浏览器验收套件 reader-goto-race，注册于 scripts/verify.mjs。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-reader-goto-race-")));

const fixtureSource = `
import { TFile } from "obsidian";
import { Store } from "${project}/src/model/store";
import { DEFAULT_SETTINGS } from "${project}/src/types";
import { StudyWorkspaceView } from "${project}/src/workspace/studyWorkspace";
import type { ReaderView } from "${project}/src/pdf/readerView";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

// Capture IntersectionObserver instances so tests can deterministically inject stale page-1 reports.
const OrigIO = window.IntersectionObserver;
const ioInstances: Array<{ cb: IntersectionObserverCallback; root: Element | Document | null; observer: IntersectionObserver }> = [];
(window as any).IntersectionObserver = class TrackedIntersectionObserver extends OrigIO {
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    super(cb, options);
    ioInstances.push({ cb, root: options?.root ?? null, observer: this });
  }
};

const frame = () => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const until = async <T>(fn: () => T | null | undefined | false, msg: string, timeoutMs = 6000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = fn();
    if (val) return val;
    if (Date.now() > deadline) throw new Error(msg);
    await wait(20);
  }
};

const errors: string[] = [];
window.addEventListener("error", e => errors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));

const hostRoot = document.getElementById("fixtures")!;

function createWorkspaceEnv() {
  const pdfBinary = new TextEncoder().encode(JSON.stringify({ name: "Delta", pages: 4 }));
  const delta = new TFile("Delta.pdf", pdfBinary.byteLength);
  const sources = new Map<string, { file: TFile; binary: ArrayBuffer; text: string }>([
    [delta.path, { file: delta, binary: pdfBinary.buffer.slice(0), text: "" }],
  ]);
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
      async read(file: TFile) { return sources.get(file.path)!.text; },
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
  const stamp = "2026-11-28T00:00:00Z";
  let disk: any = {
    cards: [], nodes: [], edges: [], srs: {},
    studySets: [{ id: "set-1", name: "Goto Race Study", docPaths: [delta.path], createdAt: stamp, scene: { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" } }],
    canvases: [{ id: "canvas-1", studySetId: "set-1", name: "Map 1", createdAt: stamp }],
    activeStudySetId: "set-1", activeCanvasId: "canvas-1",
    settings: { ...DEFAULT_SETTINGS, scale: 0.8 },
  };
  const host: any = {
    app,
    loadData: async () => JSON.parse(JSON.stringify(disk)),
    saveData: async (v: any) => { disk = JSON.parse(JSON.stringify(v)); },
  };
  return { app, host, delta };
}

async function openFresh() {
  ioInstances.length = 0;
  hostRoot.replaceChildren();
  const { app, host, delta } = createWorkspaceEnv();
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
  const leaf: any = { app, setViewState: async () => {}, updateHeader() {}, getRoot: () => app.workspace.rootSplit };
  const view = new StudyWorkspaceView(leaf, plugin);
  view.load();
  plugin.studyWorkspace = view;
  await view.setState({ tabs: [{ path: delta.path }], activePath: delta.path });
  await view.onOpen();
  await view.openFile(delta);
  const reader = view.getReader() as ReaderView;
  await reader.renderPage(1);
  await frame();
  const root = view.containerEl;
  const scrollEl = root.querySelector<HTMLElement>(".ms-reader-pdf .ms-scroll")!;
  const origScrollTo = scrollEl.scrollTo.bind(scrollEl);
  let blockSmooth = false;
  let blockedSmoothCalls = 0;
  scrollEl.scrollTo = ((...args: any[]) => {
    const first = args[0];
    if (first && typeof first === "object" && first.behavior === "smooth" && blockSmooth) {
      blockedSmoothCalls++;
      return;
    }
    return (origScrollTo as any)(...args);
  }) as any;

  const dispatchPageIO = (pageNum: number, ratio = 0.95) => {
    const wrapper = scrollEl.querySelector<HTMLElement>(\`[data-page="\${pageNum}"]\`);
    if (!wrapper) throw new Error("Missing page wrapper " + pageNum);
    const matching = ioInstances.filter(inst => inst.root === scrollEl);
    for (const inst of matching) {
      inst.cb([{
        target: wrapper,
        isIntersecting: true,
        intersectionRatio: ratio,
        boundingClientRect: wrapper.getBoundingClientRect(),
        intersectionRect: wrapper.getBoundingClientRect(),
        rootBounds: scrollEl.getBoundingClientRect(),
        time: performance.now(),
      } as IntersectionObserverEntry], inst.observer);
    }
  };

  const button = (scope: ParentNode, label: string) => {
    const b = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      item => item.getAttribute("aria-label") === label || item.textContent === label
    );
    if (!b) throw new Error("Missing button: " + label);
    return b;
  };

  return {
    view,
    reader,
    root,
    scrollEl,
    setBlockSmooth(v: boolean) { blockSmooth = v; },
    getBlockedSmoothCalls() { return blockedSmoothCalls; },
    dispatchPageIO,
    button,
    async close() { await view.onClose(); },
  };
}

async function runAll() {
  const results: Array<{ id: string; name: string; passed: boolean; details: any }> = [];

  // Assertion 1: gotoPage(2) + 0ms TOC open (width shrinks >= 200px) + interrupted smooth scroll
  {
    const ctx = await openFresh();
    try {
      const widthBefore = ctx.scrollEl.clientWidth;
      ctx.setBlockSmooth(true);
      ctx.reader.gotoPage(2);
      // 0ms: immediately click TOC sidebar button
      ctx.button(ctx.root, "文档目录与书签").click();
      const nav = await until(() => ctx.root.querySelector<HTMLElement>('[aria-label="书页查找"]'), "TOC nav missing");
      await frame();
      const widthAfter = ctx.scrollEl.clientWidth;
      const widthDelta = widthBefore - widthAfter;
      // Wait past old 1200ms expiry and inject stale page-1 IO callback
      await wait(1350);
      ctx.dispatchPageIO(1, 0.95);
      await frame();
      const pageAfterRace = ctx.reader.getCurrentPage();

      // Insert TOC entry and verify recorded page
      await until(() => nav.querySelector('button[aria-label="编辑"]'), "TOC edit button missing");
      ctx.button(nav, "编辑").click();
      await until(() => nav.querySelector('button[aria-label="插入目录"]'), "插入目录 missing");
      ctx.button(nav, "插入目录").click();
      const input = await until(() => document.querySelector<HTMLTextAreaElement>(".ms-modal textarea"), "insert dialog missing");
      input.value = "Inserted chapter";
      ctx.button(document.querySelector(".ms-modal")!, "确定").click();
      let insertedPage: number | null = null;
      for (let i = 0; i < 60; i++) {
        const outline = await ctx.reader.getEditableOutline();
        const found = outline.find(item => item.title === "Inserted chapter");
        if (found) { insertedPage = found.page; break; }
        await wait(20);
      }

      const passed = widthDelta >= 200 && pageAfterRace === 2 && insertedPage === 2 && ctx.scrollEl.scrollTop > 0;
      results.push({
        id: "A1",
        name: "gotoPage(2) + 0ms TOC open (>=200px shrink) + interrupted smooth scroll keeps page 2 and TOC entry page 2",
        passed,
        details: { widthBefore, widthAfter, widthDelta, pageAfterRace, insertedPage, scrollTop: ctx.scrollEl.scrollTop, blockedSmoothCalls: ctx.getBlockedSmoothCalls() },
      });
    } finally {
      await ctx.close();
    }
  }

  // Assertion 2: User active scroll (wheel / pointerdown / keyboard) releases anchor immediately
  {
    const ctx = await openFresh();
    try {
      // 2a: wheel after settled jump to page 2
      await ctx.reader.navigateToReference(2, [], undefined, false);
      await frame();
      const pageAt2 = ctx.reader.getCurrentPage();
      ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await until(() => ctx.reader.getCurrentPage() === 1, "wheel scroll did not release anchor to page 1", 2000).catch(() => {});
      const pageAfterWheel = ctx.reader.getCurrentPage();

      // 2b: pointerdown mid-smooth-navigation to page 3 must cancel settle timer and NOT yank back
      ctx.setBlockSmooth(true);
      ctx.reader.gotoPage(3);
      await frame();
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await wait(1350);
      const scrollTopAfterPointerDown = ctx.scrollEl.scrollTop;
      ctx.dispatchPageIO(1, 0.95);
      await frame();
      const pageAfterPointerDown = ctx.reader.getCurrentPage();

      // 2c: ArrowUp keydown releases anchor
      ctx.setBlockSmooth(false);
      await ctx.reader.navigateToReference(2, [], undefined, false);
      await frame();
      ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await until(() => ctx.reader.getCurrentPage() === 1, "ArrowUp did not release anchor to page 1", 2000).catch(() => {});
      const pageAfterKey = ctx.reader.getCurrentPage();

      const passed = pageAt2 === 2 && pageAfterWheel === 1 && scrollTopAfterPointerDown === 0 && pageAfterPointerDown === 1 && pageAfterKey === 1;
      results.push({
        id: "A2",
        name: "User wheel / pointerdown / ArrowUp releases anchor and returns currentPage to 1",
        passed,
        details: { pageAt2, pageAfterWheel, scrollTopAfterPointerDown, pageAfterPointerDown, pageAfterKey },
      });
    } finally {
      await ctx.close();
    }
  }

  // Helper: sample currentPage across 30 animation frames (~500ms)
  const sample30Frames = async (reader: ReaderView, scrollEl: HTMLElement) => {
    const pages: number[] = [];
    const tops: number[] = [];
    const start = performance.now();
    for (let i = 0; i < 30; i++) {
      await new Promise<void>(r => {
        const timer = setTimeout(r, 20);
        requestAnimationFrame(() => { clearTimeout(timer); r(); });
      });
      pages.push(reader.getCurrentPage());
      tops.push(Math.round(scrollEl.scrollTop));
    }
    const elapsedMs = Math.round(performance.now() - start);
    if (elapsedMs < 500) {
      await wait(500 - elapsedMs);
      pages.push(reader.getCurrentPage());
      tops.push(Math.round(scrollEl.scrollTop));
    }
    const minPage = Math.min(...pages);
    const maxPage = Math.max(...pages);
    return { frames: pages.length, minPage, maxPage, range: maxPage - minPage, maxTop: Math.max(...tops), finalTop: tops[tops.length - 1] };
  };

  // A2b: Real native smooth scroll gotoPage(2) + wheel up -> <=1 frame currentPage===1, 500ms/30 frames no rebound (range 0)
  {
    const ctx = await openFresh();
    try {
      ctx.setBlockSmooth(false);
      ctx.reader.gotoPage(2);
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      const pageWithin1Frame = ctx.reader.getCurrentPage();
      const debugAfterWheel = ctx.reader.getNavigationDebugState();
      const sample = await sample30Frames(ctx.reader, ctx.scrollEl);
      const passed =
        pageWithin1Frame === 1 &&
        sample.minPage === 1 &&
        sample.maxPage === 1 &&
        sample.range === 0 &&
        debugAfterWheel.pendingSettleTimerCount === 0 &&
        debugAfterWheel.pendingRafCount === 0;
      results.push({
        id: "A2b",
        name: "Wheel up mid-native-smooth gotoPage(2) cancels native smooth scroll, sets currentPage===1 within 1 frame, 30 frames/500ms range===0",
        passed,
        details: { pageWithin1Frame, debugAfterWheel, sample },
      });
    } finally {
      await ctx.close();
    }
  }

  // A2c: ArrowUp after gotoPage(2) -> <=1 frame currentPage===1, no rebound
  {
    const ctx = await openFresh();
    try {
      ctx.setBlockSmooth(false);
      // 1) Mid-native-smooth gotoPage(2): ArrowUp cancels smooth scroll & updates page within 1 frame
      ctx.reader.gotoPage(2);
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      ctx.scrollEl.focus();
      ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      const pageWithin1FrameMid = ctx.reader.getCurrentPage();
      const debugMid = ctx.reader.getNavigationDebugState();
      const sampleMid = await sample30Frames(ctx.reader, ctx.scrollEl);

      // 2) Settled at page 2: ArrowUp + scroll back to page 1 updates page within 1 frame without waiting for IO
      await ctx.reader.navigateToReference(2, [], undefined, false);
      await frame();
      ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      const pageWithin1FrameSettled = ctx.reader.getCurrentPage();
      const debugSettled = ctx.reader.getNavigationDebugState();

      const passed =
        pageWithin1FrameMid === 1 &&
        sampleMid.minPage === 1 &&
        sampleMid.maxPage === 1 &&
        sampleMid.range === 0 &&
        pageWithin1FrameSettled === 1 &&
        debugMid.pendingSettleTimerCount === 0 &&
        debugMid.pendingRafCount === 0 &&
        debugSettled.pendingSettleTimerCount === 0 &&
        debugSettled.pendingRafCount === 0;
      results.push({
        id: "A2c",
        name: "ArrowUp after gotoPage(2) releases anchor, sets currentPage===1 within 1 frame, no rebound",
        passed,
        details: { pageWithin1FrameMid, sampleMid, pageWithin1FrameSettled, debugMid, debugSettled },
      });
    } finally {
      await ctx.close();
    }
  }

  // A2d: Residual timer/rAF cleanup === 0 after every user input channel (wheel / pointerdown / ArrowUp / PageUp / touch)
  {
    const ctx = await openFresh();
    try {
      ctx.setBlockSmooth(false);
      const checks: Record<string, any> = {};
      const runInput = async (label: string, trigger: () => void) => {
        ctx.reader.gotoPage(2);
        await new Promise<void>(r => requestAnimationFrame(() => r()));
        trigger();
        checks[label] = ctx.reader.getNavigationDebugState();
      };
      await runInput("wheel", () => ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true })));
      await runInput("pointerdown", () => ctx.scrollEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
      await runInput("ArrowUp", () => ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
      await runInput("touchstart", () => ctx.scrollEl.dispatchEvent(new Event("touchstart", { bubbles: true })));
      const allZero = Object.values(checks).every(
        (d: any) => d.pendingSettleTimerCount === 0 && d.pendingRafCount === 0 && !d.hasSmoothNavigation && !d.hasLocationAnchor
      );
      results.push({
        id: "A2d",
        name: "All user inputs leave pendingSettleTimerCount===0 and pendingRafCount===0",
        passed: allZero,
        details: checks,
      });
    } finally {
      await ctx.close();
    }
  }

  // A2e: Touch drag (pointerdown + pointermove with pointerType=touch) releases anchor immediately and follows page
  {
    const ctx = await openFresh();
    try {
      ctx.setBlockSmooth(false);
      ctx.reader.gotoPage(2);
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 11, clientY: 300 }));
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", pointerId: 11, buttons: 1, clientY: 420 }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await new Promise<void>(r => requestAnimationFrame(() => r()));
      const pageWithin1Frame = ctx.reader.getCurrentPage();
      const debugAfterTouch = ctx.reader.getNavigationDebugState();
      const sample = await sample30Frames(ctx.reader, ctx.scrollEl);
      const passed =
        pageWithin1Frame === 1 &&
        sample.minPage === 1 &&
        sample.maxPage === 1 &&
        sample.range === 0 &&
        debugAfterTouch.pendingSettleTimerCount === 0 &&
        debugAfterTouch.pendingRafCount === 0;
      results.push({
        id: "A2e",
        name: "Touch drag (pointerdown + pointermove) immediately releases anchor, sets currentPage===1 within 1 frame, no rebound",
        passed,
        details: { pageWithin1Frame, debugAfterTouch, sample },
      });
    } finally {
      await ctx.close();
    }
  }

  // Assertion 3: Rapid consecutive gotoPage(2) -> gotoPage(4) + layout reflow settles at page 4
  {
    const ctx = await openFresh();
    try {
      ctx.setBlockSmooth(true);
      ctx.reader.gotoPage(2);
      ctx.reader.gotoPage(4);
      ctx.button(ctx.root, "文档目录与书签").click();
      await wait(1350);
      ctx.dispatchPageIO(1, 0.95);
      await frame();
      const finalPage = ctx.reader.getCurrentPage();
      const passed = finalPage === 4 && ctx.scrollEl.scrollTop > 0;
      results.push({
        id: "A3",
        name: "Rapid consecutive gotoPage(2) -> gotoPage(4) + layout reflow settles at page 4",
        passed,
        details: { finalPage, scrollTop: ctx.scrollEl.scrollTop },
      });
    } finally {
      await ctx.close();
    }
  }

  // Assertion 4: goBack() / goForward() during width change preserves history target page
  {
    const ctx = await openFresh();
    try {
      // Build history: 1 -> 3 -> 4
      await ctx.reader.navigateToReference(3, [], undefined, false);
      await frame();
      await ctx.reader.navigateToReference(4, [], undefined, false);
      await frame();
      const canGoBackBefore = ctx.reader.canGoBack();
      const scrollBeforeBack = ctx.scrollEl.scrollTop;

      // goBack() -> 3 while opening TOC (>=200px width shrink) with interrupted smooth scroll
      ctx.setBlockSmooth(true);
      const backWidthBefore = ctx.scrollEl.clientWidth;
      const backPromise = ctx.reader.goBack();
      ctx.button(ctx.root, "文档目录与书签").click();
      await backPromise;
      await frame();
      const backWidthAfter = ctx.scrollEl.clientWidth;
      await wait(1350);
      ctx.dispatchPageIO(1, 0.95);
      await frame();
      const pageAfterBack = ctx.reader.getCurrentPage();
      const scrollAfterBack = ctx.scrollEl.scrollTop;

      // goForward() -> 4 while closing TOC (>=200px width expand) with interrupted smooth scroll
      const fwdWidthBefore = ctx.scrollEl.clientWidth;
      const fwdPromise = ctx.reader.goForward();
      ctx.button(ctx.root, "文档目录与书签").click();
      await fwdPromise;
      await frame();
      const fwdWidthAfter = ctx.scrollEl.clientWidth;
      await wait(1350);
      ctx.dispatchPageIO(1, 0.95);
      await frame();
      const pageAfterForward = ctx.reader.getCurrentPage();

      const passed =
        Math.abs(backWidthBefore - backWidthAfter) >= 200 &&
        Math.abs(fwdWidthBefore - fwdWidthAfter) >= 200 &&
        pageAfterBack === 3 &&
        pageAfterForward === 4;
      results.push({
        id: "A4",
        name: "goBack() and goForward() during width change stay on history target pages (3 and 4)",
        passed,
        details: {
          canGoBackBefore,
          scrollBeforeBack,
          scrollAfterBack,
          backWidthDelta: backWidthBefore - backWidthAfter,
          fwdWidthDelta: fwdWidthAfter - fwdWidthBefore,
          pageAfterBack,
          pageAfterForward,
        },
      });
    } finally {
      await ctx.close();
    }
  }

  (window as any).raceResults = results;
  (window as any).raceErrors = errors;
  (window as any).raceDone = true;
}

runAll().catch(err => {
  (window as any).raceFatal = String(err?.stack ?? err);
  (window as any).raceDone = true;
});
`;

try {
  await writeFile(join(temporary, "fixture.ts"), fixtureSource);
  await writeFile(join(temporary, "obsidian-fixture.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8"));
  for (const name of ["fakePdf", "fakeMammoth"]) {
    await writeFile(join(temporary, name + ".ts"), await readFile(join(project, "src/documents/acceptance-fixtures", name + ".txt"), "utf8"));
  }
  await writeFile(join(temporary, "fakePdf.ts"), (await readFile(join(temporary, "fakePdf.ts"), "utf8")) + "\nexport async function initPdfWorker() {}\n");
  const hash = createHash("sha256").update("Delta.pdf").digest("hex");
  await writeFile(join(temporary, "crypto.ts"), `export function createHash(){let v="";return{update(x:any){v=String(x);return this;},digest(){return ${JSON.stringify(hash)};}};}`);
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('Network disabled');}");
  const styles = await Promise.all(["src/styles/styles-base.css", "src/styles/styles-reader.css", "src/styles/styles-mindmap.css", "src/styles/styles-organize.css", "src/styles/styles-workspace.css"].map(n => readFile(join(project, n), "utf8")));
  await writeFile(join(temporary, "styles.css"), styles.join("\n"));
  await writeFile(
    join(temporary, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>GAP-READER-GOTO-01 acceptance</title><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>'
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
  const session = `marginstudy-goto-race-${process.pid}`;
  const browser = (...args) => runBrowser(session, ...args);
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1400", "850");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    const deadline = Date.now() + 60000;
    for (;;) {
      const state = JSON.parse((await browser("eval", "({done:!!window.raceDone,fatal:window.raceFatal||null})")).stdout);
      if (state.done || state.fatal || Date.now() > deadline) {
        if (state.fatal) throw new Error("Fixture fatal: " + state.fatal);
        if (!state.done) throw new Error("Timeout waiting for reader-goto-race acceptance");
        break;
      }
      await new Promise(r => setTimeout(r, 200));
    }
    const payload = JSON.parse((await browser("eval", "({results:window.raceResults,errors:window.raceErrors})")).stdout);
    console.log(JSON.stringify(payload, null, 2));
    const failed = payload.results.filter(r => !r.passed);
    if (payload.errors.length > 0 || failed.length > 0) {
      throw new Error(`reader-goto-race FAILED (${payload.results.length - failed.length}/${payload.results.length} passed, errors=${payload.errors.length})`);
    }
    console.log(`PASS reader-goto-race: ${payload.results.length}/${payload.results.length} assertions passed`);
  } finally {
    await browser("close").catch(() => {});
    await new Promise(done => server.close(done));
  }
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
