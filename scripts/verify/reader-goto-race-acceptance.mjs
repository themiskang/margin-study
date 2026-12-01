/**
 * [INPUT]: 依赖 StudyWorkspaceView、ReaderView、Store 与 scripts/verify/ego-harness.mjs。
 * [OUTPUT]: 验证连续模式跳页、分栏适配、输入控件滚轮隔离、键盘连击同步与卸载清理（B1–B5）。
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

// Track EventTarget listeners (including AbortSignal auto-removal) for B5 leak verification.
const NAV_LISTENER_TYPES = new Set([
  "wheel",
  "scrollend",
  "touchstart",
  "touchmove",
  "touchend",
  "touchcancel",
  "pointermove",
  "pointerup",
  "pointercancel",
]);
type ListenerEntry = {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  capture: boolean;
  signal: AbortSignal | null;
};
const activeListenersByTarget = new WeakMap<EventTarget, Set<ListenerEntry>>();
const trackedScrollEls = new Set<HTMLElement>();
const origAddEventListener = EventTarget.prototype.addEventListener;
const origRemoveEventListener = EventTarget.prototype.removeEventListener;

const parseCapture = (options?: boolean | AddEventListenerOptions | EventListenerOptions): boolean =>
  typeof options === "boolean" ? options : Boolean(options?.capture);

EventTarget.prototype.addEventListener = function (
  type: string,
  listener: EventListenerOrEventListenerObject | null,
  options?: boolean | AddEventListenerOptions,
) {
  if (listener && typeof options === "object" && options?.signal?.aborted) {
    return;
  }
  const res = origAddEventListener.call(this, type, listener as any, options as any);
  if (listener && this instanceof HTMLElement && this.classList.contains("ms-scroll")) {
    trackedScrollEls.add(this);
    const capture = parseCapture(options);
    const signal = typeof options === "object" && options?.signal ? options.signal : null;
    let set = activeListenersByTarget.get(this);
    if (!set) {
      set = new Set();
      activeListenersByTarget.set(this, set);
    }
    const existing = [...set].find(e => e.type === type && e.listener === listener && e.capture === capture);
    if (!existing) {
      const entry: ListenerEntry = { target: this, type, listener, capture, signal };
      set.add(entry);
      if (signal) {
        origAddEventListener.call(signal, "abort", () => {
          set!.delete(entry);
        }, { once: true });
      }
    }
  }
  return res;
};

EventTarget.prototype.removeEventListener = function (
  type: string,
  listener: EventListenerOrEventListenerObject | null,
  options?: boolean | EventListenerOptions,
) {
  if (listener) {
    const set = activeListenersByTarget.get(this);
    if (set) {
      const capture = parseCapture(options);
      for (const entry of set) {
        if (entry.type === type && entry.listener === listener && entry.capture === capture) {
          set.delete(entry);
          break;
        }
      }
    }
  }
  return origRemoveEventListener.call(this, type, listener as any, options as any);
};

function countNavListeners(el: HTMLElement): number {
  const set = activeListenersByTarget.get(el);
  if (!set) return 0;
  let count = 0;
  for (const entry of set) {
    if (entry.signal !== null || NAV_LISTENER_TYPES.has(entry.type)) count++;
  }
  return count;
}

function countSignalNavListeners(el: HTMLElement): number {
  const set = activeListenersByTarget.get(el);
  if (!set) return 0;
  let count = 0;
  for (const entry of set) {
    if (entry.signal !== null) count++;
  }
  return count;
}

function countAllTrackedNavListeners(): number {
  let total = 0;
  for (const el of trackedScrollEls) total += countNavListeners(el);
  return total;
}

// Capture IntersectionObserver instances so tests can deterministically inject stale page-1 reports.
const OrigIO = window.IntersectionObserver;
const ioInstances: Array<{ cb: IntersectionObserverCallback; root: Element | Document | null; observer: IntersectionObserver }> = [];
(window as any).IntersectionObserver = class TrackedIntersectionObserver extends OrigIO {
  constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    super(cb, options);
    ioInstances.push({ cb, root: options?.root ?? null, observer: this });
  }
};

const nextFrame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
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

function dispatchTouch(target: EventTarget, type: "touchstart" | "touchmove" | "touchend", points: Array<{ x: number; y: number }>) {
  const evt = new Event(type, { bubbles: true, cancelable: true }) as any;
  const touches = points.map((p, idx) => ({ identifier: idx + 1, clientX: p.x, clientY: p.y, pageX: p.x, pageY: p.y, target }));
  Object.defineProperty(evt, "touches", { value: touches });
  Object.defineProperty(evt, "changedTouches", { value: touches });
  target.dispatchEvent(evt);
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

  const debugState = (r: ReaderView) => {
    const fn = (r as any).getNavigationDebugState;
    if (typeof fn === "function") return fn.call(r);
    return {
      hasSmoothNavigation: Boolean((r as any).smoothNavigation),
      hasLocationAnchor: Boolean((r as any).locationAnchor),
      pendingSettleTimerCount: (r as any).smoothSettleTimer != null ? 1 : 0,
      pendingRafCount: 0,
    };
  };

  return {
    view,
    delta,
    reader,
    root,
    scrollEl,
    debugState,
    setBlockSmooth(v: boolean) { blockSmooth = v; },
    getBlockedSmoothCalls() { return blockedSmoothCalls; },
    dispatchPageIO,
    button,
    async close() { await view.onClose(); },
  };
}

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
  const minTop = Math.min(...tops);
  const maxTop = Math.max(...tops);
  return { frames: pages.length, minPage, maxPage, range: maxPage - minPage, minTop, maxTop, topRange: maxTop - minTop, finalTop: tops[tops.length - 1] };
};

const getExpectedPageTop = (scrollEl: HTMLElement, pageNum: number): number => {
  const wrapper = scrollEl.querySelector<HTMLElement>(\`[data-page="\${pageNum}"]\`);
  if (!wrapper) throw new Error("Missing page wrapper " + pageNum);
  const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
  const raw = scrollEl.scrollTop + wrapper.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
  return Math.round(Math.max(0, Math.min(maxTop, raw)));
};

const getVisualDominantPage = (scrollEl: HTMLElement): { page: number; bestRatio: number; secondRatio: number } => {
  const scrollRect = scrollEl.getBoundingClientRect();
  const scored: Array<{ page: number; ratio: number }> = [];
  for (const wrapper of scrollEl.querySelectorAll<HTMLElement>("[data-page]")) {
    const page = Number(wrapper.dataset.page);
    if (!Number.isFinite(page)) continue;
    const r = wrapper.getBoundingClientRect();
    if (r.height <= 0) continue;
    const visibleH = Math.max(0, Math.min(r.bottom, scrollRect.bottom) - Math.max(r.top, scrollRect.top));
    scored.push({ page, ratio: visibleH / r.height });
  }
  scored.sort((a, b) => b.ratio - a.ratio);
  return {
    page: scored[0]?.page ?? 1,
    bestRatio: scored[0]?.ratio ?? 0,
    secondRatio: scored[1]?.ratio ?? 0,
  };
};

async function runAll() {
  const results: Array<{ id: string; name: string; passed: boolean; details: any }> = [];

  // B1: Core race (gotoPage(2) + 0ms TOC open >=200px shrink + interrupted smooth + stale page-1 IO)
  //     + rapid 2->4 reflow + goBack/goForward width change
  {
    const details: any = {};
    // B1a: gotoPage(2) + 0ms TOC open + TOC insert
    {
      const ctx = await openFresh();
      try {
        const widthBefore = ctx.scrollEl.clientWidth;
        ctx.setBlockSmooth(true);
        ctx.reader.gotoPage(2);
        ctx.button(ctx.root, "文档目录与书签").click();
        const nav = await until(() => ctx.root.querySelector<HTMLElement>('[aria-label="书页查找"]'), "TOC nav missing");
        await frame();
        const widthAfter = ctx.scrollEl.clientWidth;
        const widthDelta = widthBefore - widthAfter;
        await wait(1350);
        ctx.dispatchPageIO(1, 0.95);
        await frame();
        const pageAfterRace = ctx.reader.getCurrentPage();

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
        details.tocRace = {
          widthBefore, widthAfter, widthDelta, pageAfterRace, insertedPage,
          scrollTop: ctx.scrollEl.scrollTop,
          blockedSmoothCalls: ctx.getBlockedSmoothCalls(),
          passed: widthDelta >= 200 && pageAfterRace === 2 && insertedPage === 2 && ctx.scrollEl.scrollTop > 0,
        };
      } finally {
        await ctx.close();
      }
    }
    // B1b: rapid 2->4 + TOC reflow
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
        details.rapid2to4 = {
          finalPage,
          scrollTop: ctx.scrollEl.scrollTop,
          passed: finalPage === 4 && ctx.scrollEl.scrollTop > 0,
        };
      } finally {
        await ctx.close();
      }
    }
    // B1c: goBack / goForward with width change
    {
      const ctx = await openFresh();
      try {
        await ctx.reader.navigateToReference(3, [], undefined, false);
        await frame();
        await ctx.reader.navigateToReference(4, [], undefined, false);
        await frame();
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

        details.history = {
          backWidthDelta: backWidthBefore - backWidthAfter,
          fwdWidthDelta: fwdWidthAfter - fwdWidthBefore,
          pageAfterBack,
          pageAfterForward,
          passed:
            Math.abs(backWidthBefore - backWidthAfter) >= 200 &&
            Math.abs(fwdWidthBefore - fwdWidthAfter) >= 200 &&
            pageAfterBack === 3 &&
            pageAfterForward === 4,
        };
      } finally {
        await ctx.close();
      }
    }
    const passed = details.tocRace.passed && details.rapid2to4.passed && details.history.passed;
    results.push({
      id: "B1",
      name: "Core race: gotoPage(2)+0ms TOC open, rapid 2->4 reflow, goBack/goForward width change all land on target page",
      passed,
      details,
    });
  }

  // B2: Instant positioning under vertical inputs (vertical wheel / vertical touch drag / ArrowUp):
  //     gotoPage(2) lands directly on page 2 at expected scrollTop with no smooth lock, no mid-flight freeze, no rebound;
  //     subsequent vertical input releases anchor and follows user scroll cleanly with 0 rebound.
  {
    const checks: Record<string, any> = {};
    const verifyVerticalCase = async (
      label: string,
      applyInput: (ctx: Awaited<ReturnType<typeof openFresh>>) => void,
    ) => {
      const ctx = await openFresh();
      try {
        ctx.setBlockSmooth(false);
        const expectedPage2Top = getExpectedPageTop(ctx.scrollEl, 2);

        // Phase 1: Vertical input applied before/concurrent with instant gotoPage(2) -> lands cleanly on page 2, no freeze, no rebound
        applyInput(ctx);
        ctx.reader.gotoPage(2);
        await frame();
        const dbgAfterJump = ctx.debugState(ctx.reader);
        const pageAfterJump = ctx.reader.getCurrentPage();
        const topAfterJump = Math.round(ctx.scrollEl.scrollTop);
        const sampleOnTarget = await sample30Frames(ctx.reader, ctx.scrollEl);

        // Phase 2: Settled at page 2 -> vertical input + scroll to page 1 releases anchor and follows without rebound
        applyInput(ctx);
        ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
        await nextFrame();
        const pageAfterFollow = ctx.reader.getCurrentPage();
        const dbgAfterFollow = ctx.debugState(ctx.reader);
        const sampleAfterFollow = await sample30Frames(ctx.reader, ctx.scrollEl);

        const passed =
          !dbgAfterJump.hasSmoothNavigation &&
          dbgAfterJump.pendingSettleTimerCount === 0 &&
          dbgAfterJump.pendingRafCount === 0 &&
          pageAfterJump === 2 &&
          Math.abs(topAfterJump - expectedPage2Top) <= 1 &&
          sampleOnTarget.minPage === 2 &&
          sampleOnTarget.maxPage === 2 &&
          sampleOnTarget.range === 0 &&
          sampleOnTarget.topRange === 0 &&
          !dbgAfterFollow.hasLocationAnchor &&
          pageAfterFollow === 1 &&
          sampleAfterFollow.minPage === 1 &&
          sampleAfterFollow.maxPage === 1 &&
          sampleAfterFollow.range === 0 &&
          sampleAfterFollow.topRange === 0;
        checks[label] = {
          passed,
          expectedPage2Top,
          pageAfterJump,
          topAfterJump,
          dbgAfterJump,
          sampleOnTarget,
          pageAfterFollow,
          dbgAfterFollow,
          sampleAfterFollow,
        };
      } finally {
        await ctx.close();
      }
    };

    await verifyVerticalCase("verticalWheel", ctx => {
      ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, deltaX: 0, bubbles: true }));
    });
    await verifyVerticalCase("verticalTouchDrag", ctx => {
      dispatchTouch(ctx.scrollEl, "touchstart", [{ x: 200, y: 300 }]);
      dispatchTouch(ctx.scrollEl, "touchmove", [{ x: 202, y: 324 }]);
      dispatchTouch(ctx.scrollEl, "touchend", []);
    });
    await verifyVerticalCase("arrowUp", ctx => {
      ctx.scrollEl.focus();
      ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });

    const passed = Object.values(checks).every((c: any) => c.passed);
    results.push({
      id: "B2",
      name: "Instant gotoPage(2) under vertical inputs lands on page 2 without lock/freeze/rebound and follows subsequent vertical scroll cleanly",
      passed,
      details: checks,
    });
  }

  // B3: Instant positioning under 8 non-vertical inputs:
  //     (ctrl+wheel inside an input, horizontal wheel, non-nav link click, text drag select, <8px touch tap, pen down, outside wheel, TOC panel wheel)
  //     all remain stably on page 2 at expected scrollTop with locationAnchor intact, no freeze, no rebound;
  //     scrollbar track pointerdown still releases locationAnchor.
  {
    const nonVerticalResults: Record<string, any> = {};
    const runNonVerticalCase = async (label: string, fire: (ctx: Awaited<ReturnType<typeof openFresh>>) => void) => {
      const ctx = await openFresh();
      try {
        ctx.setBlockSmooth(true);
        const expectedPage2Top = getExpectedPageTop(ctx.scrollEl, 2);
        ctx.reader.gotoPage(2);
        await frame();
        fire(ctx);
        ctx.dispatchPageIO(1, 0.95);
        await frame();
        const settledPage = ctx.reader.getCurrentPage();
        const settledTop = Math.round(ctx.scrollEl.scrollTop);
        const anchorBefore = ctx.debugState(ctx.reader).hasLocationAnchor;
        fire(ctx);
        const anchorAfter = ctx.debugState(ctx.reader).hasLocationAnchor;
        const sample = await sample30Frames(ctx.reader, ctx.scrollEl);

        const passed =
          settledPage === 2 &&
          Math.abs(settledTop - expectedPage2Top) <= 1 &&
          anchorBefore === true &&
          anchorAfter === true &&
          sample.minPage === 2 &&
          sample.maxPage === 2 &&
          sample.range === 0 &&
          sample.topRange === 0;
        nonVerticalResults[label] = { passed, expectedPage2Top, settledPage, settledTop, anchorBefore, anchorAfter, sample };
      } finally {
        await ctx.close();
      }
    };

    await runNonVerticalCase("ctrlWheelInInput", ctx => {
      const input = document.createElement("input");
      input.style.position = "absolute";
      ctx.scrollEl.append(input);
      input.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, ctrlKey: true, bubbles: true, cancelable: true }));
      input.remove();
    });
    await runNonVerticalCase("horizontalWheel", ctx => {
      ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaX: 240, deltaY: 0, bubbles: true }));
    });
    await runNonVerticalCase("nonNavLinkClick", ctx => {
      const link = document.createElement("a");
      link.href = "#non-nav";
      link.textContent = "ref";
      link.addEventListener("click", e => e.preventDefault());
      const page1 = ctx.scrollEl.querySelector('[data-page="1"]') ?? ctx.scrollEl;
      page1.appendChild(link);
      link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", clientX: 50, clientY: 50 }));
      link.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", clientX: 50, clientY: 50 }));
      link.click();
      link.remove();
    });
    await runNonVerticalCase("textDragSelect", ctx => {
      const target = ctx.scrollEl.querySelector<HTMLElement>('[data-page="1"] .ms-text-layer')
        ?? ctx.scrollEl.querySelector<HTMLElement>('[data-page="1"]')
        ?? ctx.scrollEl;
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", buttons: 1, clientX: 60, clientY: 60 }));
      target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", buttons: 1, clientX: 160, clientY: 90 }));
      target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", buttons: 0, clientX: 160, clientY: 90 }));
    });
    await runNonVerticalCase("singleFingerTapUnder8px", ctx => {
      dispatchTouch(ctx.scrollEl, "touchstart", [{ x: 200, y: 300 }]);
      dispatchTouch(ctx.scrollEl, "touchmove", [{ x: 202, y: 305 }]);
      dispatchTouch(ctx.scrollEl, "touchend", []);
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 31, clientX: 200, clientY: 300 }));
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", pointerId: 31, clientX: 202, clientY: 305 }));
      ctx.scrollEl.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 31, clientX: 202, clientY: 305 }));
    });
    await runNonVerticalCase("penDown", ctx => {
      const target = ctx.scrollEl.querySelector<HTMLElement>('[data-page="1"]') ?? ctx.scrollEl;
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "pen", pointerId: 41, clientX: 120, clientY: 120 }));
      target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "pen", pointerId: 41, buttons: 1, clientX: 120, clientY: 180 }));
      target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "pen", pointerId: 41, clientX: 120, clientY: 180 }));
    });
    await runNonVerticalCase("outsideReaderWheel", ctx => {
      const outside = ctx.root.querySelector<HTMLElement>(".ms-toolbar") ?? document.body;
      outside.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    });
    await runNonVerticalCase("thumbPanelWheel", ctx => {
      const panel = ctx.root.querySelector<HTMLElement>(".ms-thumb-panel") ?? ctx.root;
      panel.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
    });

    // Positive control: scrollbar track pointerdown DOES clear locationAnchor
    let scrollbarCheck: any = null;
    {
      const ctx = await openFresh();
      try {
        await ctx.reader.navigateToReference(2, [], undefined, false);
        await frame();
        const before = ctx.debugState(ctx.reader).hasLocationAnchor;
        const rect = ctx.scrollEl.getBoundingClientRect();
        ctx.scrollEl.dispatchEvent(new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "mouse",
          clientX: rect.left + ctx.scrollEl.clientWidth + 2,
          clientY: rect.top + 80,
        }));
        const after = ctx.debugState(ctx.reader).hasLocationAnchor;
        scrollbarCheck = { before, after, passed: before === true && after === false };
      } finally {
        await ctx.close();
      }
    }

    const passed = Object.values(nonVerticalResults).every((c: any) => c.passed) && scrollbarCheck.passed;
    results.push({
      id: "B3",
      name: "Instant gotoPage(2) stays stably on page 2 across 8 non-vertical inputs with anchor intact; scrollbar track drag releases anchor",
      passed,
      details: { nonVerticalResults, scrollbarCheck },
    });
  }

  // B4: Post-settle wheel/keyboard cross-page sync within 1 frame + keyboard rapid-press (ArrowUp x5, ArrowDown to page 3, ArrowUp back to page 2)
  //     with per-frame internal/display/visual page consistency (0 mismatched frames)
  {
    const ctx = await openFresh();
    try {
      // Wheel scroll across boundary back to page 1
      await ctx.reader.navigateToReference(2, [], undefined, false);
      await frame();
      const settledAt2a = ctx.reader.getCurrentPage();
      ctx.scrollEl.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, deltaX: 0, bubbles: true }));
      ctx.scrollEl.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      await nextFrame();
      const pageAfterWheelCross = ctx.reader.getCurrentPage();

      // Keyboard scroll across boundary forward to page 3
      await ctx.reader.navigateToReference(2, [], undefined, false);
      await frame();
      const settledAt2b = ctx.reader.getCurrentPage();
      const page3Wrapper = ctx.scrollEl.querySelector<HTMLElement>('[data-page="3"]')!;
      const page3Top = ctx.scrollEl.scrollTop + page3Wrapper.getBoundingClientRect().top - ctx.scrollEl.getBoundingClientRect().top;
      ctx.scrollEl.focus();
      ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      ctx.scrollEl.scrollTo({ top: page3Top, behavior: "instant" as ScrollBehavior });
      await nextFrame();
      const pageAfterKeyCross = ctx.reader.getCurrentPage();

      // Keyboard rapid-press sequence: start settled at page 2 -> ArrowUp x5 -> ArrowDown to page 3 -> ArrowUp back to page 2
      ctx.reader.gotoPage(2);
      await frame();
      ctx.scrollEl.focus();
      const pageInput = (ctx.reader as any).pageInfoEl as HTMLInputElement | null;
      const page2Top = getExpectedPageTop(ctx.scrollEl, 2);
      const targetPage3Top = getExpectedPageTop(ctx.scrollEl, 3);
      const maxTop = Math.max(0, ctx.scrollEl.scrollHeight - ctx.scrollEl.clientHeight);

      let totalFrames = 0;
      let displayMismatchFrames = 0;
      let visualMismatchFrames = 0;
      let firstArrowUpOk = false;
      let reachedPage3 = false;
      let returnedToPage2 = false;
      const mismatchSamples: any[] = [];

      const stepKeyAndSample = async (key: "ArrowUp" | "ArrowDown", delta: number, phase: string, stepIdx: number) => {
        ctx.scrollEl.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        const nextTop = Math.max(0, Math.min(maxTop, ctx.scrollEl.scrollTop + delta));
        ctx.scrollEl.scrollTo({ top: nextTop, behavior: "instant" as ScrollBehavior });
        await nextFrame();
        totalFrames++;
        const internalPage = ctx.reader.getCurrentPage();
        const displayPage = ctx.reader.getCurrentDisplayPage();
        const inputPage = pageInput ? Number(pageInput.value) : displayPage;
        const visual = getVisualDominantPage(ctx.scrollEl);
        if (phase === "up5" && stepIdx === 1) {
          firstArrowUpOk = internalPage === 2 && displayPage === 2 && inputPage === 2;
        }
        if (displayPage !== internalPage || inputPage !== internalPage) {
          displayMismatchFrames++;
          if (mismatchSamples.length < 10) {
            mismatchSamples.push({ kind: "display", phase, stepIdx, top: Math.round(ctx.scrollEl.scrollTop), internalPage, displayPage, inputPage, visual });
          }
        }
        if (visual.bestRatio > visual.secondRatio + 0.002 && internalPage !== visual.page) {
          visualMismatchFrames++;
          if (mismatchSamples.length < 10) {
            mismatchSamples.push({ kind: "visual", phase, stepIdx, top: Math.round(ctx.scrollEl.scrollTop), internalPage, displayPage, inputPage, visual });
          }
        }
        return internalPage;
      };

      // 1) ArrowUp x5 (40px per step)
      for (let i = 1; i <= 5; i++) {
        await stepKeyAndSample("ArrowUp", -40, "up5", i);
      }
      // 2) ArrowDown until reaching page 3 top (40px per step)
      for (let i = 1; i <= 40; i++) {
        const p = await stepKeyAndSample("ArrowDown", 40, "downTo3", i);
        if (p === 3) reachedPage3 = true;
        if (ctx.scrollEl.scrollTop >= targetPage3Top + 80) break;
      }
      // 3) ArrowUp back to page 2 top (40px per step)
      for (let i = 1; i <= 40; i++) {
        const p = await stepKeyAndSample("ArrowUp", -40, "upTo2", i);
        if (reachedPage3 && p === 2) returnedToPage2 = true;
        if (ctx.scrollEl.scrollTop <= page2Top) break;
      }

      const rapidKeysPassed =
        totalFrames >= 25 &&
        firstArrowUpOk &&
        reachedPage3 &&
        returnedToPage2 &&
        displayMismatchFrames === 0 &&
        visualMismatchFrames === 0;

      const passed = settledAt2a === 2 && pageAfterWheelCross === 1 && settledAt2b === 2 && pageAfterKeyCross === 3 && rapidKeysPassed;
      results.push({
        id: "B4",
        name: "Post-settle cross-page scroll syncs in 1 frame and rapid ArrowUp/ArrowDown keeps internal/display/visual page consistent on every frame",
        passed,
        details: {
          settledAt2a,
          pageAfterWheelCross,
          settledAt2b,
          pageAfterKeyCross,
          rapidKeys: {
            totalFrames,
            firstArrowUpOk,
            reachedPage3,
            returnedToPage2,
            displayMismatchFrames,
            visualMismatchFrames,
            mismatchSamples,
          },
        },
      });
    } finally {
      await ctx.close();
    }
  }

  // B5: 10 consecutive rounds of releaseReader() -> reopen PDF leave 0 card nav listeners on detached scrollEls,
  //     active/global listener counts do not grow, AND standalone reader.unload() (without onClose) aborts all signal nav listeners to 0
  {
    trackedScrollEls.clear();
    const ctx = await openFresh();
    const detachedScrollEls: HTMLElement[] = [];
    const activeCountsPerRound: number[] = [];
    const globalCountsPerRound: number[] = [];
    try {
      for (let round = 1; round <= 10; round++) {
        const currentScroll = ctx.root.querySelector<HTMLElement>(".ms-reader-pdf .ms-scroll")!;
        activeCountsPerRound.push(countNavListeners(currentScroll));
        globalCountsPerRound.push(countAllTrackedNavListeners());
        await (ctx.view as any).releaseReader();
        detachedScrollEls.push(currentScroll);
        // Dispatch events on detached scrollEl to verify no listener errors/fires
        currentScroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
        currentScroll.dispatchEvent(new Event("scrollend", { bubbles: true }));
        await ctx.view.openFile(ctx.delta);
        const nextReader = ctx.view.getReader() as ReaderView;
        await nextReader.renderPage(1);
        await frame();
      }
      const detachedCounts = detachedScrollEls.map(el => countNavListeners(el));
      const allDetachedZero = detachedCounts.every(c => c === 0);
      const baselineActive = activeCountsPerRound[0];
      const activeStable = baselineActive > 0 && activeCountsPerRound.every(c => c === baselineActive);
      const globalStable = globalCountsPerRound.every(c => c === baselineActive);

      await (ctx.view as any).releaseReader();
      const globalAfterFinalRelease = countAllTrackedNavListeners();

      // Standalone unload() check (WITHOUT calling onClose())
      await ctx.view.openFile(ctx.delta);
      const unloadReader = ctx.view.getReader() as ReaderView;
      await unloadReader.renderPage(1);
      await frame();
      const unloadScroll = ctx.root.querySelector<HTMLElement>(".ms-reader-pdf .ms-scroll")!;
      const signalBeforeUnload = countSignalNavListeners(unloadScroll);
      unloadReader.unload();
      const signalAfterUnload = countSignalNavListeners(unloadScroll);
      const standaloneUnloadPassed = signalBeforeUnload > 0 && signalAfterUnload === 0;

      const passed = allDetachedZero && activeStable && globalStable && globalAfterFinalRelease === 0 && standaloneUnloadPassed;
      results.push({
        id: "B5",
        name: "10 releaseReader() rounds leave 0 detached nav listeners AND standalone reader.unload() aborts all card signal listeners to 0",
        passed,
        details: {
          rounds: detachedCounts.length,
          detachedCounts,
          activeCountsPerRound,
          globalCountsPerRound,
          globalAfterFinalRelease,
          standaloneUnload: {
            signalBeforeUnload,
            signalAfterUnload,
            passed: standaloneUnloadPassed,
          },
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
    const deadline = Date.now() + 120000;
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
