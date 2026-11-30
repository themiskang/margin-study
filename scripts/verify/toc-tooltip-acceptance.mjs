/**
 * [INPUT]: StudyWorkspaceView、Store、DocumentNavigation、真实 Obsidian app.css（优先从本机 obsidian-1.15.1.asar 提取，缺失时回退内嵌等价值）与默认浏览器验收后端。
 * [OUTPUT]: 执行 R2-BUG-02 真实 Obsidian Tooltip 契约验收（文本控件 --no-tooltip: true 且保留 aria-label；页签 data-tooltip-position="top" 且无 title 且与任意目录行标题交集为 0；行内图标按钮无 title、方向非 bottom 且与本行及下一行标题交集为 0），可选输出 JSON 报告。
 * [POS]: 常驻公开验收套件 toc-tooltip，防止目录面板悬停 Tooltip 遮挡章节标题回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm, open } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-toc-tooltip-")));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const reportPath = argValue("--report") ? resolve(argValue("--report")) : null;

const FALLBACK_OBSIDIAN_TOOLTIP_CSS = `
:root, body.theme-light {
  --tooltip-background: #222;
  --tooltip-color: #fafafa;
  --tooltip-font-size: 12px;
  --tooltip-font-weight: 500;
  --tooltip-line-height: 1.3;
  --tooltip-max-width: 300px;
  --tooltip-padding: 4px 8px;
  --tooltip-radius: 4px;
  --tooltip-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  --layer-tooltip: 70;
  --background-modifier-message: rgba(0, 0, 0, 0.9);
}
.tooltip {
  box-shadow: var(--tooltip-shadow);
  background-color: var(--tooltip-background);
  border-radius: var(--tooltip-radius);
  color: var(--tooltip-color);
  font-size: var(--tooltip-font-size);
  font-weight: var(--tooltip-font-weight);
  left: 50%;
  line-height: var(--tooltip-line-height);
  max-width: var(--tooltip-max-width);
  padding: var(--tooltip-padding);
  position: fixed;
  text-align: center;
  transform: translate(-50%);
  z-index: var(--layer-tooltip);
  pointer-events: none;
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: anywhere;
}
.tooltip.mod-right, .tooltip.mod-left { transform: translateY(-50%); }
.tooltip .tooltip-arrow {
  position: absolute;
  top: -5px;
  left: 50%;
  width: 0;
  margin-left: -5px;
  border-bottom: 5px solid var(--background-modifier-message);
  border-right: 5px solid transparent;
  border-left: 5px solid transparent;
  content: " ";
  font-size: 0;
  line-height: 0;
}
.tooltip.mod-left .tooltip-arrow {
  top: calc(50% - 5px);
  left: calc(100% + 5px);
  border-left: 5px solid var(--background-modifier-message);
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
}
.tooltip.mod-top .tooltip-arrow {
  top: 100%;
  border-top: 5px solid var(--background-modifier-message);
  border-bottom: 5px solid transparent;
}
`;

async function loadObsidianAppCss() {
  const candidates = [
    process.env.MARGINSTUDY_OBSIDIAN_ASAR,
    join(homedir(), "Library/Application Support/obsidian/obsidian-1.15.1.asar"),
  ].filter(Boolean);
  for (const asarPath of candidates) {
    if (!existsSync(asarPath)) continue;
    const handle = await open(asarPath, "r");
    try {
      const sizeBuf = Buffer.alloc(16);
      await handle.read(sizeBuf, 0, 16, 0);
      const headerSize = sizeBuf.readUInt32LE(12);
      const dataOffset = 8 + sizeBuf.readUInt32LE(4);
      const headerBuf = Buffer.alloc(headerSize);
      await handle.read(headerBuf, 0, headerSize, 16);
      const header = JSON.parse(headerBuf.toString("utf8"));
      const entry = header?.files?.["app.css"];
      if (!entry || typeof entry.size !== "number") continue;
      const cssBuf = Buffer.alloc(entry.size);
      await handle.read(cssBuf, 0, entry.size, dataOffset + Number(entry.offset));
      return {
        css: cssBuf.toString("utf8"),
        appCssReal: true,
        appCssBytes: cssBuf.byteLength,
        source: asarPath,
      };
    } finally {
      await handle.close();
    }
  }
  return {
    css: FALLBACK_OBSIDIAN_TOOLTIP_CSS,
    appCssReal: false,
    appCssBytes: Buffer.byteLength(FALLBACK_OBSIDIAN_TOOLTIP_CSS, "utf8"),
    source: "fallback-inline-obsidian-tooltip-css",
  };
}

const obsidianCss = await loadObsidianAppCss();

const fixtureSource = `
import { Store } from "${project}/src/model/store";
import { StudyWorkspaceView } from "${project}/src/workspace/studyWorkspace";
import { ReaderView } from "${project}/src/pdf/readerView";
import { TFile } from "obsidian";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const wait = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function until(check: () => any, message: string, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(message);
    await wait(15);
  }
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!found) throw new Error("Missing button: " + label);
  return found;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function toBox(rect: DOMRect): Box {
  return {
    left: Number(rect.left.toFixed(2)),
    top: Number(rect.top.toFixed(2)),
    right: Number(rect.right.toFixed(2)),
    bottom: Number(rect.bottom.toFixed(2)),
    width: Number(rect.width.toFixed(2)),
    height: Number(rect.height.toFixed(2)),
  };
}

function intersectionArea(a: Box, b: Box): number {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return Number((x * y).toFixed(2));
}

// Faithful replication of Obsidian 1.15.1 app.js:1124428-1124900 tooltip placement algorithm
const TOOLTIP_GAP = 8;       // s1e
const TOOLTIP_TOP_EXTRA = 5; // l1e

function simulateObsidianTooltip(el: HTMLElement) {
  document.querySelectorAll(".tooltip").forEach((node) => node.remove());
  const noTooltip = getComputedStyle(el).getPropertyValue("--no-tooltip").trim();
  const suppressed = document.body.classList.contains("is-grabbing") || noTooltip === "true";
  const label = el.getAttribute("aria-label") || "";
  const placement = el.hasAttribute("data-tooltip-position")
    ? (el.getAttribute("data-tooltip-position") || "bottom")
    : "bottom";
  if (suppressed || !label) {
    return { shown: false, suppressed, noTooltip, label, placement, rect: null as Box | null };
  }
  const c = el.getBoundingClientRect();
  const d = c.top, h = c.left, u = c.width, p = c.height;
  const n = TOOLTIP_GAP;
  const classes: string[] = [];
  if (el.hasAttribute("data-tooltip-classes")) {
    classes.push(...(el.getAttribute("data-tooltip-classes") || "").split(" ").filter(Boolean));
  }
  const bn = document.createElement("div");
  bn.className = "tooltip";
  bn.textContent = label;
  const arrow = document.createElement("div");
  arrow.className = "tooltip-arrow";
  bn.appendChild(arrow);

  let m = 0, g = 0;
  if (placement === "bottom") {
    m = d + p + n;
    g = h + u / 2;
  } else if (placement === "right") {
    m = d + p / 2;
    g = h + u + n;
    classes.push("mod-right");
  } else if (placement === "left") {
    m = d + p / 2;
    g = h - n;
    classes.push("mod-left");
  } else if (placement === "top") {
    m = d - n - TOOLTIP_TOP_EXTRA;
    g = h + u / 2;
    classes.push("mod-top");
  }
  for (const cls of classes) bn.classList.add(cls);
  bn.style.top = "0px";
  bn.style.left = "0px";
  bn.style.width = "";
  bn.style.height = "";
  document.body.appendChild(bn);

  const b = bn.getBoundingClientRect();
  const v = (placement === "bottom" || placement === "top") ? b.width / 2 : b.width;
  const y = (placement === "right" || placement === "left") ? b.height / 2 : b.height;
  if (placement === "left") g -= v;
  else if (placement === "top") m -= y;

  const k = document.body.clientHeight;
  const E = document.body.clientWidth;
  if (m + y > k) m = k - y - n;
  m = Math.max(m, n);
  if (placement === "top" || placement === "bottom") {
    if (g + v > E) {
      const x = g + v + n - E;
      g -= x;
      arrow.style.left = "initial";
      arrow.style.right = (v - x - n / 2) + "px";
    } else if (g - n - v < 0) {
      const x = -(g - n - v);
      g += x;
      arrow.style.right = "initial";
      arrow.style.left = (v - x - n / 2) + "px";
    }
    g = Math.max(g, n);
  }
  bn.style.top = m + "px";
  bn.style.left = g + "px";
  bn.style.width = b.width + "px";
  bn.style.height = b.height + "px";

  const rect = toBox(bn.getBoundingClientRect());
  bn.remove();
  return { shown: true, suppressed: false, noTooltip, label, placement, rect };
}

const TOC_ITEMS = [
  { id: "toc-1", title: "第一章 总则与基本框架", page: 1, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
  { id: "toc-1-1", title: "1.1 适用范围说明", page: 1, level: 1, rects: [{ x: 96, y: 460, w: 110, h: 18 }] },
  { id: "toc-1-2", title: "1.2 基本原则详述", page: 2, level: 1, rects: [{ x: 96, y: 500, w: 110, h: 18 }] },
  { id: "toc-2", title: "第二章 实施细则", page: 3, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
];

async function runSuite() {
  let disk: any = {};
  const sources = new Map<string, { file: TFile; content: string; binary?: ArrayBuffer }>();
  const writes = new Map<string, string>();
  const folders = new Set<string>();
  const delta = new TFile("Delta.pdf", 128);
  sources.set(delta.path, {
    file: delta,
    content: "",
    binary: new TextEncoder().encode(JSON.stringify({ name: "Delta", pages: 3 })).buffer,
  });

  const events = new Map<string, Set<(...args: any[]) => void>>();
  const workspaceEvents = new Map<string, Set<(...args: any[]) => void>>();
  const dock = () => ({ collapsed: false, collapse() { this.collapsed = true; }, expand() { this.collapsed = false; } });

  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...sources.values()].map((v) => v.file),
      getAbstractFileByPath: (path: string) => sources.get(path)?.file ?? null,
      async read(file: TFile) { return sources.get(file.path)?.content ?? ""; },
      async readBinary(file: TFile) { return sources.get(file.path)!.binary!.slice(0); },
      getResourcePath: (file: TFile) => "/synthetic-resource/" + encodeURIComponent(file.path),
      on(name: string, cb: any) { const s = events.get(name) ?? new Set(); s.add(cb); events.set(name, s); return { off: () => s.delete(cb) }; },
      adapter: {
        async exists(path: string) { return writes.has(path) || sources.has(path) || folders.has(path); },
        async read(path: string) { if (!writes.has(path)) throw new Error("Missing " + path); return writes.get(path); },
        async write(path: string, value: string) { writes.set(path, value); },
        async mkdir(path: string) { folders.add(path); },
        async remove(path: string) { writes.delete(path); },
        async rename(from: string, to: string) { writes.set(to, writes.get(from)!); writes.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      leftSplit: dock(), rightSplit: dock(), rootSplit: {}, activeLeaf: null, centerLeaf: null,
      on(name: string, cb: any) { const s = workspaceEvents.get(name) ?? new Set(); s.add(cb); workspaceEvents.set(name, s); return { off: () => s.delete(cb) }; },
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

  const store = new Store({
    app,
    loadData: async () => structuredClone(disk),
    saveData: async (value: any) => { disk = structuredClone(value); },
  } as any);
  await store.load();
  store.settings.scale = 0.8;
  const set = store.createStudySet("TOC Tooltip Audit", [delta.path]);
  set.scene = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };

  let view: StudyWorkspaceView;
  const plugin: any = {
    app, store, viewEvents: {}, activeReader: null, studyWorkspace: null,
    openDocument: async (file: TFile) => view.openFile(file),
    refreshMindmap() { view?.refresh(); },
    refreshSidebar() { view?.refresh(); },
    ensureSplitLayout: async () => {},
  };
  const leaf: any = {
    app, getRoot: () => app.workspace.rootSplit,
    setViewState: async () => {},
    getViewState: () => ({ type: "margin-study-workspace" }),
    updateHeader() {},
  };
  view = new StudyWorkspaceView(leaf, plugin);
  view.load();
  view.containerEl.firstElementChild!.classList.add("view-header-title");
  leaf.view = view;
  app.workspace.activeLeaf = app.workspace.centerLeaf = leaf;
  await view.setState({ tabs: [{ path: delta.path }], activePath: delta.path });
  await view.onOpen();
  await frame();

  const root = view.contentEl;
  const reader = view.getReader() as ReaderView;
  await reader.setEditableOutline(TOC_ITEMS);

  button(root, "文档目录与书签").click();
  const nav = root.querySelector<HTMLElement>('[aria-label="书页查找"]')!;
  await until(() => nav.querySelectorAll(".ms-document-outline-entry").length === TOC_ITEMS.length, "TOC entries did not render");
  await frame();

  // --- Check 1: Visible-text TOC controls suppress Obsidian tooltips (--no-tooltip: true) and preserve aria-label ---
  const outlineEntries = [...nav.querySelectorAll<HTMLButtonElement>(".ms-document-outline-entry")];
  const toolbarButtonsNormal = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-toolbar button")];
  const foldButtonsNormal = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-row > button")].filter(
    (btn) => !btn.classList.contains("ms-document-outline-entry") && !btn.classList.contains("ms-toc-more") && !btn.classList.contains("ms-toc-drag"),
  );

  const inspectSuppressed = (btn: HTMLButtonElement, role: string) => {
    const sim = simulateObsidianTooltip(btn);
    return {
      role,
      text: (btn.textContent || "").trim(),
      ariaLabel: btn.getAttribute("aria-label") || "",
      noTooltip: sim.noTooltip,
      suppressed: sim.suppressed,
      shown: sim.shown,
    };
  };

  const entryResults = outlineEntries.map((btn) => inspectSuppressed(btn, "outline-entry"));
  const toolbarNormalResults = toolbarButtonsNormal.map((btn) => inspectSuppressed(btn, "toc-toolbar-normal"));
  const foldResults = foldButtonsNormal.map((btn) => inspectSuppressed(btn, "toc-fold"));

  const assertion1aPassed =
    entryResults.length === TOC_ITEMS.length &&
    toolbarNormalResults.length >= 3 &&
    foldResults.length === TOC_ITEMS.length &&
    [...entryResults, ...toolbarNormalResults, ...foldResults].every(
      (r) => r.noTooltip === "true" && r.suppressed === true && r.shown === false && r.ariaLabel.length > 0,
    );

  // --- Check 2: 5 .ms-document-navigation-tab buttons: data-tooltip-position="top", no title, 0 intersection with any outline entry ---
  const tabButtons = [...root.querySelectorAll<HTMLButtonElement>(".ms-document-navigation-tab")];
  const measureTabIntersections = (mode: string) => {
    const entryRects = [...nav.querySelectorAll<HTMLButtonElement>(".ms-document-outline-entry")].map((el) => ({
      title: (el.textContent || "").trim(),
      rect: toBox(el.getBoundingClientRect()),
    }));
    return tabButtons.map((tab) => {
      const sim = simulateObsidianTooltip(tab);
      const overlaps = entryRects.map((entry) => ({
        title: entry.title,
        area: sim.rect ? intersectionArea(sim.rect, entry.rect) : 0,
      }));
      const maxOverlapArea = overlaps.reduce((acc, o) => Math.max(acc, o.area), 0);
      return {
        mode,
        ariaLabel: tab.getAttribute("aria-label") || "",
        hasTitleAttr: tab.hasAttribute("title"),
        tooltipPosition: tab.getAttribute("data-tooltip-position"),
        placement: sim.placement,
        tooltipRect: sim.rect,
        maxOverlapArea,
        overlaps,
      };
    });
  };

  const tabResultsWithSpine = measureTabIntersections("with-spine");
  // Also test compact/no-spine layout (e.g. non-PDF document where first outline entry sits directly under tabs)
  const spineEl = nav.querySelector<HTMLElement>(".ms-document-spine");
  const prevSpineHidden = spineEl ? spineEl.hidden : true;
  if (spineEl) spineEl.hidden = true;
  await frame();
  const tabResultsWithoutSpine = measureTabIntersections("without-spine");
  if (spineEl) spineEl.hidden = prevSpineHidden;
  await frame();

  const allTabResults = [...tabResultsWithSpine, ...tabResultsWithoutSpine];
  const assertion1bPassed =
    tabButtons.length === 5 &&
    allTabResults.every(
      (r) =>
        r.ariaLabel.length > 0 &&
        r.hasTitleAttr === false &&
        r.tooltipPosition === "top" &&
        r.maxOverlapArea === 0,
    );

  // --- Check 3: .ms-toc-more (normal mode) and .ms-toc-drag + .ms-toc-more (edit mode) ---
  const inspectRowIconButtons = (mode: string, selector: string) => {
    const rows = [...nav.querySelectorAll<HTMLElement>(".ms-toc-row")];
    const results: any[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const iconBtn = row.querySelector<HTMLButtonElement>(selector);
      if (!iconBtn) continue;
      const sameEntry = row.querySelector<HTMLButtonElement>(".ms-document-outline-entry");
      const nextEntry = rows[i + 1]?.querySelector<HTMLButtonElement>(".ms-document-outline-entry") ?? null;
      const sim = simulateObsidianTooltip(iconBtn);
      const sameArea = sim.rect && sameEntry ? intersectionArea(sim.rect, toBox(sameEntry.getBoundingClientRect())) : 0;
      const nextArea = sim.rect && nextEntry ? intersectionArea(sim.rect, toBox(nextEntry.getBoundingClientRect())) : 0;
      results.push({
        mode,
        selector,
        rowIndex: i,
        ariaLabel: iconBtn.getAttribute("aria-label") || "",
        hasTitleAttr: iconBtn.hasAttribute("title"),
        tooltipPosition: iconBtn.getAttribute("data-tooltip-position"),
        placement: sim.placement,
        tooltipRect: sim.rect,
        sameRowOverlapArea: sameArea,
        nextRowOverlapArea: nextArea,
      });
    }
    return results;
  };

  const moreNormalResults = inspectRowIconButtons("normal", ".ms-toc-more");

  // Switch to edit mode to test .ms-toc-drag, edit-mode .ms-toc-more, and edit-mode .ms-toc-toolbar buttons
  button(nav, "编辑").click();
  await until(() => nav.querySelectorAll(".ms-toc-drag").length === TOC_ITEMS.length, "TOC edit mode did not render drag buttons");
  await frame();

  const dragEditResults = inspectRowIconButtons("edit", ".ms-toc-drag");
  const moreEditResults = inspectRowIconButtons("edit", ".ms-toc-more");
  const toolbarEditResults = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-toolbar button")].map((btn) =>
    inspectSuppressed(btn, "toc-toolbar-edit"),
  );

  const allIconResults = [...moreNormalResults, ...dragEditResults, ...moreEditResults];
  const assertion1cPassed =
    moreNormalResults.length === TOC_ITEMS.length &&
    dragEditResults.length === TOC_ITEMS.length &&
    moreEditResults.length === TOC_ITEMS.length &&
    toolbarEditResults.length >= 6 &&
    toolbarEditResults.every((r) => r.noTooltip === "true" && r.suppressed === true && r.shown === false && r.ariaLabel.length > 0) &&
    allIconResults.every(
      (r) =>
        r.ariaLabel.length > 0 &&
        r.hasTitleAttr === false &&
        (r.tooltipPosition === "top" || r.tooltipPosition === "left") &&
        r.placement !== "bottom" &&
        r.sameRowOverlapArea === 0 &&
        r.nextRowOverlapArea === 0,
    );

  // --- Check 4: Global .tooltip is NOT hidden (display !== "none") ---
  const probe = document.createElement("div");
  probe.className = "tooltip";
  probe.textContent = "Obsidian Host Probe";
  document.body.appendChild(probe);
  const probeDisplay = getComputedStyle(probe).display;
  probe.remove();
  const assertion1dPassed = probeDisplay !== "none";

  await view.onClose();
  view.unload();
  await store.flush();

  const assertions = [
    {
      name: "Visible-text TOC controls suppress Obsidian tooltip via --no-tooltip: true and retain aria-label",
      passed: assertion1aPassed,
      details: {
        outlineEntries: entryResults,
        toolbarNormal: toolbarNormalResults,
        foldButtons: foldResults,
      },
    },
    {
      name: "Document navigation tabs (5) use data-tooltip-position=top without title and have 0px^2 overlap with outline entries",
      passed: assertion1bPassed,
      details: {
        withSpine: tabResultsWithSpine,
        withoutSpine: tabResultsWithoutSpine,
        maxOverlapArea: allTabResults.reduce((acc, r) => Math.max(acc, r.maxOverlapArea), 0),
      },
    },
    {
      name: "TOC row icon buttons (.ms-toc-more / .ms-toc-drag) have no title, non-bottom placement, and 0px^2 overlap with same/next row titles",
      passed: assertion1cPassed,
      details: {
        moreNormal: moreNormalResults,
        dragEdit: dragEditResults,
        moreEdit: moreEditResults,
        toolbarEdit: toolbarEditResults,
        maxSameRowOverlapArea: allIconResults.reduce((acc, r) => Math.max(acc, r.sameRowOverlapArea), 0),
        maxNextRowOverlapArea: allIconResults.reduce((acc, r) => Math.max(acc, r.nextRowOverlapArea), 0),
      },
    },
    {
      name: "Obsidian host .tooltip global display is not disabled",
      passed: assertion1dPassed,
      details: { probeDisplay },
    },
  ];

  (window as any).__suiteReport = {
    assertions,
    passed: assertions.every((a) => a.passed),
  };
  (window as any).__done = true;
}

runSuite().catch((error) => {
  (window as any).__fatal = String(error?.stack || error);
  (window as any).__done = true;
});
`;

await writeFile(join(temporary, "fixture.ts"), fixtureSource);
await writeFile(join(temporary, "obsidian-fixture.ts"), await readFile(join(workspaceDir, "obsidian-fixture.txt"), "utf8"));
await writeFile(
  join(temporary, "fakePdf.ts"),
  (await readFile(join(project, "src/documents/acceptance-fixtures/fakePdf.txt"), "utf8")) +
    "\nexport async function initPdfWorker() {}\n",
);
await writeFile(
  join(temporary, "fakeMammoth.ts"),
  await readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8"),
);
const deltaHash = createHash("sha256").update("Delta.pdf").digest("hex");
await writeFile(
  join(temporary, "crypto.ts"),
  `export function createHash(){let input;return{update(v){input=v;return this;},digest(){return input==="Delta.pdf"?${JSON.stringify(deltaHash)}:"0".repeat(64);}}}`,
);
await writeFile(
  join(temporary, "unused-network.ts"),
  "export function request(){throw new Error('Network disabled in synthetic fixture');}",
);

const styles = await Promise.all(
  [
    "src/styles/styles-base.css",
    "src/styles/styles-reader.css",
    "src/styles/styles-mindmap.css",
    "src/styles/styles-organize.css",
    "src/styles/styles-workspace.css",
  ].map((name) => readFile(join(project, name), "utf8")),
);
await writeFile(join(temporary, "obsidian-app.css"), obsidianCss.css);
await writeFile(join(temporary, "styles.css"), styles.join("\n"));
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>MarginStudy TOC Tooltip Acceptance</title><link rel="stylesheet" href="/obsidian-app.css"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%;overflow:hidden}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><body class="theme-light"><main id="fixtures"></main><script type="module" src="/fixture.js"></script></body>`,
);

await build({
  entryPoints: [join(temporary, "fixture.ts")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "chrome120",
  outfile: join(temporary, "fixture.js"),
  plugins: [
    {
      name: "toc-tooltip-synthetic-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
        builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: join(temporary, "fakePdf.ts") }));
      },
    },
  ],
});

const allowed = new Set(["index.html", "fixture.js", "styles.css", "obsidian-app.css"]);
const server = createServer(async (req, res) => {
  const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
  if (!allowed.has(name)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8",
  );
  res.end(await readFile(join(temporary, name)));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const session = `marginstudy-toc-tooltip-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);

try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1440", "900");
  await browser("open", `http://127.0.0.1:${server.address().port}`);

  const deadline = Date.now() + 60000;
  for (;;) {
    const snap = JSON.parse(
      (await browser("eval", "({done:!!window.__done,fatal:window.__fatal||null})")).stdout,
    );
    if (snap.done || snap.fatal || Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }

  const finalState = JSON.parse(
    (await browser("eval", "({done:!!window.__done,fatal:window.__fatal||null,report:window.__suiteReport||null})")).stdout,
  );
  if (finalState.fatal) {
    throw new Error(`TOC tooltip fixture fatal error: ${finalState.fatal}`);
  }
  if (!finalState.report) {
    throw new Error("TOC tooltip fixture timed out without report");
  }

  const fullReport = {
    appCssReal: obsidianCss.appCssReal,
    appCssBytes: obsidianCss.appCssBytes,
    appCssSource: obsidianCss.source,
    ...finalState.report,
  };

  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(fullReport, null, 2));
  }

  console.log(`Obsidian app.css: real=${obsidianCss.appCssReal} bytes=${obsidianCss.appCssBytes}`);
  for (const item of finalState.report.assertions) {
    console.log(`${item.passed ? "PASS" : "FAIL"} ${item.name}`);
    if (!item.passed) {
      console.error(JSON.stringify(item.details, null, 2));
    }
  }

  const passedCount = finalState.report.assertions.filter((a) => a.passed).length;
  const totalCount = finalState.report.assertions.length;
  console.log(`TOC tooltip acceptance: ${passedCount}/${totalCount} passed`);
  if (!finalState.report.passed) {
    process.exitCode = 1;
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
