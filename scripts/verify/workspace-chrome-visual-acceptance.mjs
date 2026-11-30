/**
 * [INPUT]: StudyWorkspaceView、Store、DocumentNavigation、styles-workspace.css、obsidian-app-css.mjs 与默认浏览器验收后端。
 * [OUTPUT]: 执行 Batch 2 工作区铬层视觉质感常驻验收（当前覆盖 R2-UI-01 toc-panel 段，后续 R2-UI-02/03 在同套件内递增段落），可选输出 JSON 报告与真实 Chromium 截图。
 * [POS]: 常驻公开验收套件 workspace-chrome-visual，防止真实 Obsidian app.css 下工作区按钮退化、硬编码色回流、对比度退化与对齐漂移。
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
import {
  loadRealObsidianAppCss,
  CHROME_THEME_PRESETS,
  scanHardcodedColorsInCss,
  BROWSER_AUDIT_HELPERS_SOURCE,
} from "./obsidian-app-css.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-workspace-chrome-visual-")));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const reportPath = argValue("--report") ? resolve(argValue("--report")) : null;
const screenshotDir = argValue("--screenshots") ? resolve(argValue("--screenshots")) : null;
const screenshotPrefix = argValue("--prefix") || "after";

// ============================================================
// Static Audit (R2-UI-01): TOC & Document Navigation CSS colors === 0
// ============================================================
const TOC_SCOPE_RE =
  /\.ms-toc-|\.ms-document-navigation\b|\.ms-document-navigation-|\.ms-document-outline-entry\b|\.ms-document-spine\b|\.ms-document-spine-|\.ms-document-page-|\.ms-document-preview-|\.ms-document-annotation-preview\b|\.ms-document-source-card\b/;

const workspaceCssSource = await readFile(join(project, "src/styles/styles-workspace.css"), "utf8");
const tocHardcodedColors = scanHardcodedColorsInCss(workspaceCssSource, (sel) => TOC_SCOPE_RE.test(sel));

const obsidianCss = await loadRealObsidianAppCss();

// ============================================================
// Browser Fixture (Real Obsidian app.css + Chromium real interactions)
// ============================================================
const fixtureSource = `
import { Store } from "${project}/src/model/store";
import { StudyWorkspaceView } from "${project}/src/workspace/studyWorkspace";
import { ReaderView } from "${project}/src/pdf/readerView";
import { applyTheme } from "${project}/src/theme";
import { TFile } from "obsidian";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const wait = (ms = 16) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

async function until(check: () => any, message: string, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(message);
    await wait(15);
  }
}

${BROWSER_AUDIT_HELPERS_SOURCE}

const THEME_PRESETS: Record<string, { label: string; bodyClasses: string[]; dark: boolean; vars: Record<string, string> }> = ${JSON.stringify(CHROME_THEME_PRESETS)};

const ALL_VAR_KEYS = [...new Set(Object.values(THEME_PRESETS).flatMap((p) => Object.keys(p.vars)))];

const TOC_ITEMS = [
  { id: "toc-1", title: "第一章 刑法的基本原则与适用范围", page: 1, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
  { id: "toc-1-1", title: "1.1 罪刑法定原则", page: 1, level: 1, rects: [{ x: 96, y: 460, w: 110, h: 18 }] },
  { id: "toc-1-2", title: "1.2 罪责刑相适应原则", page: 2, level: 1, rects: [{ x: 96, y: 500, w: 110, h: 18 }] },
  { id: "toc-2", title: "第二章 犯罪构成体系", page: 3, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
];

let activeCtx: any = null;

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!found) throw new Error("Missing button: " + label);
  return found;
}

function applyChromeTheme(presetName: string) {
  const preset = THEME_PRESETS[presetName];
  if (!preset) throw new Error("Unknown preset: " + presetName);
  for (const key of ALL_VAR_KEYS) {
    document.body.style.removeProperty(key);
    document.documentElement.style.removeProperty(key);
  }
  document.body.classList.remove("theme-light", "theme-dark", "ms-theme-dark");
  for (const cls of preset.bodyClasses) document.body.classList.add(cls);
  for (const [k, v] of Object.entries(preset.vars)) {
    document.body.style.setProperty(k, v);
  }
  if (activeCtx) {
    activeCtx.plugin.store.settings.theme = preset.dark ? "dark" : "light";
    activeCtx.plugin.store.settings.readingTheme = "white";
    applyTheme(activeCtx.plugin);
    activeCtx.root.dataset.readingTheme = "white";
  }
}

async function initWorkspace() {
  const host = document.getElementById("fixtures")!;
  host.replaceChildren();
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
  const set = store.createStudySet("刑法总则精读", [delta.path]);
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

  activeCtx = { app, store, plugin, view, root, reader, nav };
  applyChromeTheme("light-normal");
  await frame();
  return { ok: true };
}

(window as any).__chromeApi = {
  init: initWorkspace,

  setTheme: async (presetName: string) => {
    applyChromeTheme(presetName);
    await frame();
    return { presetName };
  },

  setReadingTheme: async (readingTheme: string) => {
    activeCtx.plugin.store.settings.readingTheme = readingTheme;
    activeCtx.root.dataset.readingTheme = readingTheme;
    await frame();
    return { readingTheme };
  },

  setEditMode: async (editing: boolean) => {
    const nav = activeCtx.nav as HTMLElement;
    const isEditing = nav.querySelectorAll(".ms-toc-drag").length > 0;
    if (isEditing !== editing) {
      button(nav, editing ? "编辑" : "完成").click();
      await until(
        () => (nav.querySelectorAll(".ms-toc-drag").length > 0) === editing,
        "Failed to toggle TOC edit mode",
      );
      await frame();
    }
    return { editing };
  },

  getTocHostButtonProbe: () => {
    const probe = document.createElement("button");
    probe.textContent = "Host Probe";
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const result = {
      backgroundColor: cs.backgroundColor,
      boxShadow: cs.boxShadow,
    };
    probe.remove();
    return result;
  },

  inspectTocNormalState: () => {
    const nav = activeCtx.nav as HTMLElement;
    const hostProbe = (window as any).__chromeApi.getTocHostButtonProbe();
    const rows = [...nav.querySelectorAll<HTMLElement>(".ms-toc-row")];
    const foldBtns = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-row > button")].filter(
      (b) => !b.classList.contains("ms-document-outline-entry") && !b.classList.contains("ms-toc-more") && !b.classList.contains("ms-toc-drag"),
    );
    const moreBtns = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-more")];
    const dragBtns = [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-drag")];

    const inspectBtn = (b: HTMLButtonElement) => {
      const cs = getComputedStyle(b);
      const parsedBg = parseColor(cs.backgroundColor);
      return {
        className: b.className,
        hasClickableIcon: b.classList.contains("clickable-icon"),
        text: (b.textContent || "").trim(),
        hasSvg: !!b.querySelector("svg"),
        ariaLabel: b.getAttribute("aria-label") || "",
        backgroundColor: cs.backgroundColor,
        bgAlpha: parsedBg ? parsedBg.a : -1,
        matchesHostButtonBg: cs.backgroundColor === hostProbe.backgroundColor && (parsedBg?.a ?? 0) > 0,
        boxShadow: cs.boxShadow,
        box: toBox(b.getBoundingClientRect()),
        contrast: measureElementContrast(b),
      };
    };

    const rowGeometry = rows.map((row, idx) => {
      const entry = row.querySelector<HTMLButtonElement>(".ms-document-outline-entry");
      const fold = [...row.querySelectorAll<HTMLButtonElement>(":scope > button")].find(
        (b) => !b.classList.contains("ms-document-outline-entry") && !b.classList.contains("ms-toc-more") && !b.classList.contains("ms-toc-drag"),
      );
      const more = row.querySelector<HTMLButtonElement>(".ms-toc-more");
      const drag = row.querySelector<HTMLButtonElement>(".ms-toc-drag");
      const rowBox = toBox(row.getBoundingClientRect());
      const entryBox = entry ? toBox(entry.getBoundingClientRect()) : null;
      const foldBox = fold ? toBox(fold.getBoundingClientRect()) : null;
      const moreBox = more ? toBox(more.getBoundingClientRect()) : null;
      const dragBox = drag ? toBox(drag.getBoundingClientRect()) : null;
      const foldMoreGap = foldBox && moreBox ? Number((moreBox.left - foldBox.right).toFixed(2)) : null;
      return {
        rowIndex: idx,
        rowBox,
        entryBox,
        foldBox,
        moreBox,
        dragBox,
        foldCenterDiff: foldBox ? Number(Math.abs(foldBox.centerY - rowBox.centerY).toFixed(2)) : null,
        moreCenterDiff: moreBox ? Number(Math.abs(moreBox.centerY - rowBox.centerY).toFixed(2)) : null,
        entryCenterDiff: entryBox ? Number(Math.abs(entryBox.centerY - rowBox.centerY).toFixed(2)) : null,
        dragCenterDiff: dragBox ? Number(Math.abs(dragBox.centerY - rowBox.centerY).toFixed(2)) : null,
        foldMoreGap,
        horizontalOverflow: row.scrollWidth > row.clientWidth + 1,
      };
    });

    const navOverflow = nav.scrollWidth > nav.clientWidth + 1;
    const tabBtns = [...activeCtx.root.querySelectorAll<HTMLButtonElement>(".ms-document-navigation-tab")].map((t) => ({
      ariaLabel: t.getAttribute("aria-label") || "",
      selected: t.getAttribute("aria-selected") === "true",
      box: toBox(t.getBoundingClientRect()),
      contrast: measureElementContrast(t),
    }));

    const textCombined = nav.textContent || "";
    const emojiMatches = [...textCombined.matchAll(/\\p{Extended_Pictographic}/gu)].map((m) => m[0]);
    const bareSymbolMatches = [...textCombined.matchAll(/[…⠿]/gu)].map((m) => m[0]);

    return {
      hostProbe,
      foldBtns: foldBtns.map(inspectBtn),
      moreBtns: moreBtns.map(inspectBtn),
      dragBtns: dragBtns.map(inspectBtn),
      rowGeometry,
      navOverflow,
      tabBtns,
      emojiMatches,
      bareSymbolMatches,
    };
  },

  getTargetCenter: (selector: string, index = 0) => {
    const scope: ParentNode = selector.includes("ms-document-navigation-tab") ? activeCtx.root : activeCtx.nav;
    const list = [...scope.querySelectorAll<HTMLElement>(selector)];
    const el = list[index];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      box: toBox(r),
    };
  },

  measureSelector: async (selector: string, index = 0) => {
    const scope: ParentNode = selector.includes("ms-document-navigation-tab") ? activeCtx.root : activeCtx.nav;
    const list = [...scope.querySelectorAll<HTMLElement>(selector)];
    const el = list[index];
    if (!el) return null;
    await frame();
    const animations = el.getAnimations ? el.getAnimations() : [];
    if (animations.length) {
      await Promise.all(animations.map((a) => a.finished.catch(() => {})));
      await frame();
    }
    const m = measureElementContrast(el);
    const cs = getComputedStyle(el);
    const outlineColor = parseColor(cs.outlineColor);
    const bg = effectiveBackground(el);
    const outlineRatio = outlineColor && cs.outlineStyle !== "none" ? Number(contrastRatio(outlineColor, bg).toFixed(2)) : 0;
    return {
      ...m,
      matchesHover: el.matches(":hover"),
      matchesFocusVisible: el.matches(":focus-visible"),
      matchesActive: el.matches(":active"),
      outlineRatio,
    };
  },

  checkVariableFollow: async () => {
    applyChromeTheme("light-normal");
    await frame();
    const nav = activeCtx.nav as HTMLElement;
    const toolbarBtn = nav.querySelector<HTMLElement>(".ms-toc-toolbar button")!;
    const bgBefore = getComputedStyle(nav).backgroundColor;
    const accentBefore = getComputedStyle(toolbarBtn).color;

    document.body.style.setProperty("--background-primary", "#f0f4ff");
    document.body.style.setProperty("--interactive-accent", "#b91c1c");
    await frame();
    const bgAfter = getComputedStyle(nav).backgroundColor;
    const accentAfter = getComputedStyle(toolbarBtn).color;

    applyChromeTheme("light-normal");
    await frame();
    return {
      bgBefore,
      bgAfter,
      bgFollowed: bgBefore !== bgAfter,
      accentBefore,
      accentAfter,
      accentFollowed: accentBefore !== accentAfter,
    };
  },

  checkSepiaTheme: async () => {
    applyChromeTheme("light-normal");
    activeCtx.plugin.store.settings.readingTheme = "sepia";
    activeCtx.root.dataset.readingTheme = "sepia";
    await frame();
    const navBg = getComputedStyle(activeCtx.nav).backgroundColor;
    activeCtx.plugin.store.settings.readingTheme = "white";
    activeCtx.root.dataset.readingTheme = "white";
    await frame();
    return {
      navBg,
      passed: navBg === "rgb(245, 239, 223)",
    };
  },

  checkDarkHostBoardTagInReadingThemes: async () => {
    applyChromeTheme("dark-low-contrast");
    const host = activeCtx.root.querySelector<HTMLElement>(".ms-workspace-body") ?? activeCtx.root;
    const probe = document.createElement("span");
    probe.className = "ms-tag";
    probe.textContent = "#法考重点";
    host.appendChild(probe);
    const results: Record<string, { ratio: number; fg: string; bg: string; passed: boolean }> = {};
    for (const rt of ["sepia", "green"]) {
      activeCtx.plugin.store.settings.readingTheme = rt;
      activeCtx.root.dataset.readingTheme = rt;
      await frame();
      const m = measureElementContrast(probe);
      results[rt] = { ratio: m.ratio, fg: m.fg, bg: m.bg, passed: m.ratio >= 6.65 };
    }
    probe.remove();
    activeCtx.plugin.store.settings.readingTheme = "white";
    activeCtx.root.dataset.readingTheme = "white";
    applyChromeTheme("light-normal");
    await frame();
    return {
      results,
      passed: Object.values(results).every((r) => r.passed),
    };
  },

  listEnabledToolbarButtons: () => {
    const nav = activeCtx.nav as HTMLElement;
    return [...nav.querySelectorAll<HTMLButtonElement>(".ms-toc-toolbar button:not(:disabled)")].map((b, idx) => ({
      index: idx,
      label: (b.textContent || "").trim(),
    }));
  },

  checkFunctionalInteractions: async () => {
    applyChromeTheme("light-normal");
    await (window as any).__chromeApi.setEditMode(false);
    const nav = activeCtx.nav as HTMLElement;
    const reader = activeCtx.reader as ReaderView;

    // 1. Fold & unfold via TOC fold button
    const foldBtn = button(nav, "折叠章节 第一章 刑法的基本原则与适用范围");
    foldBtn.click();
    await until(() => reader.getPageRecord(1)?.wrapper.classList.contains("ms-page-folded"), "TOC fold did not fold page 1");
    await frame();
    const unfoldedBtn = button(nav, "展开章节 第一章 刑法的基本原则与适用范围");
    const foldedAria = unfoldedBtn.getAttribute("aria-label") || "";
    const foldedPressed = unfoldedBtn.getAttribute("aria-pressed");
    unfoldedBtn.click();
    await until(() => !reader.getPageRecord(1)?.wrapper.classList.contains("ms-page-folded"), "TOC unfold did not restore page 1");
    await frame();

    // 2. Tab switching
    const thumbsTab = button(activeCtx.root, "缩略图");
    thumbsTab.click();
    await frame();
    const switchedToThumbs = thumbsTab.getAttribute("aria-selected") === "true";
    const contentsTab = button(activeCtx.root, "目录");
    contentsTab.click();
    await until(() => nav.querySelectorAll(".ms-document-outline-entry").length === TOC_ITEMS.length, "Failed to switch back to contents tab");
    await frame();

    // 3. Edit mode toggle & toolbar buttons
    await (window as any).__chromeApi.setEditMode(true);
    const editToolbarCount = nav.querySelectorAll(".ms-toc-toolbar button").length;
    await (window as any).__chromeApi.setEditMode(false);

    return {
      foldedAria,
      foldedPressed,
      switchedToThumbs,
      editToolbarCount,
      passed: foldedAria.startsWith("展开章节") && switchedToThumbs && editToolbarCount >= 6,
    };
  },

  cleanup: async () => {
    if (activeCtx) {
      await activeCtx.view.onClose();
      activeCtx.view.unload();
      await activeCtx.store.flush();
      activeCtx = null;
    }
    return { ok: true };
  },
};

(window as any).__ready = true;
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
  `<!doctype html><meta charset="utf-8"><title>MarginStudy Workspace Chrome Visual Acceptance</title><link rel="stylesheet" href="/obsidian-app.css"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%;overflow:hidden}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><body class="theme-light"><main id="fixtures"></main><script type="module" src="/fixture.js"></script></body>`,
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
      name: "workspace-chrome-visual-adapters",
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

const session = `marginstudy-chrome-visual-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
const evalJson = async (expr) => JSON.parse((await browser("eval", expr)).stdout);

try {
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  await browser("open", "about:blank");
  await browser("set", "viewport", "1440", "900");
  await browser("open", `http://127.0.0.1:${server.address().port}`);

  const deadline = Date.now() + 60000;
  for (;;) {
    const ready = await evalJson("Boolean(window.__ready)");
    if (ready || Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  await evalJson("window.__chromeApi.init()");

  // ---- Segment 1: toc-panel (R2-UI-01) ----
  const themeNames = ["light-normal", "dark-low-contrast", "high-contrast"];
  const themeResults = {};

  const contrastTargets = [
    { name: "outline-entry", selector: ".ms-document-outline-entry", kind: "text", minRatio: 4.5 },
    { name: "toc-fold", selector: ".ms-toc-fold", fallbackSelector: ".ms-toc-row > button:not(.ms-document-outline-entry):not(.ms-toc-more):not(.ms-toc-drag)", kind: "icon", minRatio: 3.0 },
    { name: "toc-more", selector: ".ms-toc-more", kind: "icon", minRatio: 3.0 },
    { name: "toc-toolbar-btn", selector: ".ms-toc-toolbar button", kind: "text", minRatio: 4.5 },
    { name: "nav-tab-selected", selector: '.ms-document-navigation-tab[aria-selected="true"]', kind: "icon", minRatio: 3.0, focusable: true },
    { name: "nav-tab-inactive", selector: '.ms-document-navigation-tab[aria-selected="false"]', kind: "icon", minRatio: 3.0, focusable: false },
  ];

  for (const theme of themeNames) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(theme)})`);
    await evalJson("window.__chromeApi.setEditMode(false)");
    // Move mouse away before measuring normal state
    await browser("mouse", "move", "10", "10");

    const normalState = await evalJson("window.__chromeApi.inspectTocNormalState()");

    if (screenshotDir) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-normal.png`));
    }

    // Measure real Chromium :hover, :focus-visible, :active for each target
    const states = {};
    for (const target of contrastTargets) {
      let sel = target.selector;
      let center = await evalJson(`window.__chromeApi.getTargetCenter(${JSON.stringify(sel)}, 0)`);
      if (!center && target.fallbackSelector) {
        sel = target.fallbackSelector;
        center = await evalJson(`window.__chromeApi.getTargetCenter(${JSON.stringify(sel)}, 0)`);
      }
      if (!center) {
        states[target.name] = { missing: true, passed: false };
        continue;
      }

      // Normal
      await browser("mouse", "move", "10", "10");
      await browser("eval", "document.activeElement?.blur?.()");
      const normal = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);

      // Real :hover
      await browser("mouse", "move", String(center.x), String(center.y));
      const hover = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);

      if (screenshotDir && theme === "light-normal" && target.name === "toc-fold") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-hover-fold.png`));
      }
      if (screenshotDir && theme === "dark-low-contrast" && target.name === "toc-more") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-hover-more.png`));
      }

      // Real :active (mouse down on element, measure, then mouse up away to avoid triggering click side-effects)
      await browser("mouse", "down", "left");
      const active = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);
      if (screenshotDir && theme === "light-normal" && target.name === "toc-fold") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-active-fold.png`));
      }
      await browser("mouse", "move", "10", "10");
      await browser("mouse", "up", "left");

      // Real :focus-visible via keyboard Tab navigation from element's predecessor or focus + keyboard trigger
      await browser(
        "eval",
        `(() => {
          const scope = ${JSON.stringify(sel)}.includes("ms-document-navigation-tab") ? document.querySelector(".ms-study-workspace") : document.querySelector('[aria-label="书页查找"]');
          const el = scope?.querySelector(${JSON.stringify(sel)});
          if (el) { el.focus(); }
        })()`,
      );
      await browser("press", "Tab");
      await browser("press", "Shift+Tab");
      const focusVisible = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);
      if (screenshotDir && theme === "light-normal" && target.name === "toc-fold") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-focus-fold.png`));
      }
      await browser("eval", "document.activeElement?.blur?.()");

      const minRatio = target.minRatio;
      const normalOk = normal.ratio >= minRatio;
      const hoverOk = hover.ratio >= minRatio;
      const focusOk = focusVisible.ratio >= minRatio;
      const focusRingOk = target.focusable === false ? true : focusVisible.outlineRatio >= 3.0;
      const activeOk = active.ratio >= minRatio;
      const hoverBgChanged =
        target.name === "toc-fold" || target.name === "toc-more"
          ? hover.ownBg !== normal.ownBg
          : true;

      states[target.name] = {
        kind: target.kind,
        minRatio,
        normal,
        hover,
        focusVisible,
        active,
        hoverBgChanged,
        focusRingOk,
        passed: normalOk && hoverOk && focusOk && focusRingOk && activeOk && hoverBgChanged,
      };
    }

    // Edit mode check (.ms-toc-drag)
    await evalJson("window.__chromeApi.setEditMode(true)");
    await browser("mouse", "move", "10", "10");
    const editState = await evalJson("window.__chromeApi.inspectTocNormalState()");
    if (screenshotDir && theme === "light-normal") {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-toc-${theme}-edit.png`));
    }
    await evalJson("window.__chromeApi.setEditMode(false)");

    themeResults[theme] = { normalState, editState, states };
  }

  // ---- 5 Reading Themes Hover/Active Contrast Matrix ----
  const readingThemeNames = ["gray", "sepia", "green", "dark", "white"];
  const readingThemeTargets = [
    { name: "outline-entry", selector: ".ms-document-outline-entry", kind: "text", minRatio: 4.5, editMode: false },
    { name: "toc-fold", selector: ".ms-toc-fold", fallbackSelector: ".ms-toc-row > button:not(.ms-document-outline-entry):not(.ms-toc-more):not(.ms-toc-drag)", kind: "icon", minRatio: 3.0, editMode: false },
    { name: "toc-more", selector: ".ms-toc-more", kind: "icon", minRatio: 3.0, editMode: false },
    { name: "toc-drag", selector: ".ms-toc-drag", kind: "icon", minRatio: 3.0, editMode: true },
    { name: "toc-toolbar-btn", selector: ".ms-toc-toolbar button", kind: "text", minRatio: 4.5, editMode: false },
    { name: "nav-tab", selector: ".ms-document-navigation-tab", kind: "icon", minRatio: 3.0, editMode: false },
  ];
  const readingThemeMatrix = {};
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  for (const rt of readingThemeNames) {
    await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(rt)})`);
    const rtResults = {};
    for (const target of readingThemeTargets) {
      await evalJson(`window.__chromeApi.setEditMode(${JSON.stringify(target.editMode)})`);
      let sel = target.selector;
      let center = await evalJson(`window.__chromeApi.getTargetCenter(${JSON.stringify(sel)}, 0)`);
      if (!center && target.fallbackSelector) {
        sel = target.fallbackSelector;
        center = await evalJson(`window.__chromeApi.getTargetCenter(${JSON.stringify(sel)}, 0)`);
      }
      if (!center) {
        rtResults[target.name] = { missing: true, passed: false };
        continue;
      }
      await browser("mouse", "move", "10", "10");
      const normal = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);
      await browser("mouse", "move", String(center.x), String(center.y));
      const hover = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);
      await browser("mouse", "down", "left");
      const active = await evalJson(`window.__chromeApi.measureSelector(${JSON.stringify(sel)}, 0)`);
      await browser("mouse", "move", "10", "10");
      await browser("mouse", "up", "left");
      const passed = hover.ratio >= target.minRatio && active.ratio >= target.minRatio;
      rtResults[target.name] = {
        kind: target.kind,
        minRatio: target.minRatio,
        normalRatio: normal.ratio,
        hoverRatio: hover.ratio,
        hoverBg: hover.bg,
        activeRatio: active.ratio,
        activeBg: active.bg,
        passed,
      };
    }
    await evalJson("window.__chromeApi.setEditMode(false)");
    readingThemeMatrix[rt] = rtResults;
  }
  await evalJson('window.__chromeApi.setReadingTheme("white")');

  // ---- Real default light (vars: {}) all 10 enabled .ms-toc-toolbar buttons ----
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');
  const allToolbarChecks = [];
  for (const editing of [false, true]) {
    await evalJson(`window.__chromeApi.setEditMode(${JSON.stringify(editing)})`);
    const btns = await evalJson("window.__chromeApi.listEnabledToolbarButtons()");
    for (const btn of btns) {
      const center = await evalJson(`window.__chromeApi.getTargetCenter(".ms-toc-toolbar button:not(:disabled)", ${btn.index})`);
      await browser("mouse", "move", "10", "10");
      const normal = await evalJson(`window.__chromeApi.measureSelector(".ms-toc-toolbar button:not(:disabled)", ${btn.index})`);
      await browser("mouse", "move", String(center.x), String(center.y));
      const hover = await evalJson(`window.__chromeApi.measureSelector(".ms-toc-toolbar button:not(:disabled)", ${btn.index})`);
      await browser("mouse", "down", "left");
      const active = await evalJson(`window.__chromeApi.measureSelector(".ms-toc-toolbar button:not(:disabled)", ${btn.index})`);
      await browser("mouse", "move", "10", "10");
      await browser("mouse", "up", "left");
      allToolbarChecks.push({
        mode: editing ? "edit" : "normal",
        label: btn.label,
        normalRatio: normal.ratio,
        hoverRatio: hover.ratio,
        activeRatio: active.ratio,
        passed: normal.ratio >= 4.5 && hover.ratio >= 4.5 && active.ratio >= 4.5,
      });
    }
  }
  await evalJson("window.__chromeApi.setEditMode(false)");

  const varFollow = await evalJson("window.__chromeApi.checkVariableFollow()");
  const sepiaCheck = await evalJson("window.__chromeApi.checkSepiaTheme()");
  const boardTagCheck = await evalJson("window.__chromeApi.checkDarkHostBoardTagInReadingThemes()");
  const functionalCheck = await evalJson("window.__chromeApi.checkFunctionalInteractions()");
  await evalJson("window.__chromeApi.cleanup()");

  // ---- Evaluate Binary Assertions (R2-UI-01) ----
  // A1: No host default grey button blocks (clickable-icon, transparent normal bg, box-shadow none, hover feedback)
  const a1Failures = [];
  for (const theme of themeNames) {
    const { normalState, editState, states } = themeResults[theme];
    for (const [group, btns] of [
      ["fold", normalState.foldBtns],
      ["more", normalState.moreBtns],
      ["drag", editState.dragBtns],
    ]) {
      if (!btns.length) a1Failures.push(`${theme}: missing ${group} buttons`);
      for (const b of btns) {
        if (!b.hasClickableIcon) a1Failures.push(`${theme} ${group}: missing clickable-icon`);
        if (b.bgAlpha !== 0) a1Failures.push(`${theme} ${group}: non-transparent normal bg=${b.backgroundColor}`);
        if (b.matchesHostButtonBg) a1Failures.push(`${theme} ${group}: matches host button bg=${b.backgroundColor}`);
        if (b.boxShadow !== "none") a1Failures.push(`${theme} ${group}: boxShadow=${b.boxShadow}`);
      }
    }
    if (!states["toc-fold"]?.hoverBgChanged) a1Failures.push(`${theme} toc-fold: hover bg did not change`);
    if (!states["toc-more"]?.hoverBgChanged) a1Failures.push(`${theme} toc-more: hover bg did not change`);
  }

  // A2: Geometry (32x32 click target, <=1px row center diff, 4px adjacent gap, 0 horizontal overflow)
  const a2Failures = [];
  const lightGeo = themeResults["light-normal"].normalState;
  const lightEditGeo = themeResults["light-normal"].editState;
  const gaps = [];
  for (const r of lightGeo.rowGeometry) {
    if (!r.foldBox || r.foldBox.width !== 32 || r.foldBox.height !== 32) {
      a2Failures.push(`row ${r.rowIndex} fold size=${r.foldBox?.width}x${r.foldBox?.height} (expected 32x32)`);
    }
    if (!r.moreBox || r.moreBox.width !== 32 || r.moreBox.height !== 32) {
      a2Failures.push(`row ${r.rowIndex} more size=${r.moreBox?.width}x${r.moreBox?.height} (expected 32x32)`);
    }
    if (r.foldCenterDiff == null || r.foldCenterDiff > 1) {
      a2Failures.push(`row ${r.rowIndex} foldCenterDiff=${r.foldCenterDiff} > 1`);
    }
    if (r.moreCenterDiff == null || r.moreCenterDiff > 1) {
      a2Failures.push(`row ${r.rowIndex} moreCenterDiff=${r.moreCenterDiff} > 1`);
    }
    if (r.foldMoreGap == null || Math.abs(r.foldMoreGap - 4) > 0.5) {
      a2Failures.push(`row ${r.rowIndex} foldMoreGap=${r.foldMoreGap} (expected 4px)`);
    } else {
      gaps.push(r.foldMoreGap);
    }
    if (r.horizontalOverflow) a2Failures.push(`row ${r.rowIndex} horizontal overflow`);
  }
  for (const r of lightEditGeo.rowGeometry) {
    if (!r.dragBox || r.dragBox.width !== 32 || r.dragBox.height !== 32) {
      a2Failures.push(`edit row ${r.rowIndex} drag size=${r.dragBox?.width}x${r.dragBox?.height} (expected 32x32)`);
    }
    if (r.dragCenterDiff == null || r.dragCenterDiff > 1) {
      a2Failures.push(`edit row ${r.rowIndex} dragCenterDiff=${r.dragCenterDiff} > 1`);
    }
  }
  if (lightGeo.navOverflow) a2Failures.push("nav panel horizontal overflow");
  for (const tab of lightGeo.tabBtns) {
    if (tab.box.width < 28 || tab.box.height < 23) {
      a2Failures.push(`tab ${tab.ariaLabel} size=${tab.box.width}x${tab.box.height} too small`);
    }
  }

  // A3: 3-theme x real Chromium states contrast (incl. focus-visible ring >= 3:1) + live theme variable follow
  const a3Failures = [];
  for (const theme of themeNames) {
    for (const [name, s] of Object.entries(themeResults[theme].states)) {
      if (!s.passed) {
        a3Failures.push(
          `${theme} ${name}: normal=${s.normal?.ratio} hover=${s.hover?.ratio} focus=${s.focusVisible?.ratio} focusRing=${s.focusVisible?.outlineRatio} active=${s.active?.ratio} (min ${s.minRatio}, ring >=3)`,
        );
      }
    }
  }
  if (!varFollow.bgFollowed) a3Failures.push(`--background-primary did not follow (${varFollow.bgBefore} -> ${varFollow.bgAfter})`);
  if (!varFollow.accentFollowed) a3Failures.push(`--interactive-accent did not follow (${varFollow.accentBefore} -> ${varFollow.accentAfter})`);

  // A8: 5 reading themes (gray / sepia / green / dark / white) hover & active readability
  const a8Failures = [];
  for (const rt of readingThemeNames) {
    for (const [name, r] of Object.entries(readingThemeMatrix[rt])) {
      if (!r.passed) {
        a8Failures.push(`${rt} ${name}: hover=${r.hoverRatio} active=${r.activeRatio} (min ${r.minRatio})`);
      }
    }
  }

  // A4: Hardcoded color audit === 0
  const a4Passed = tocHardcodedColors.length === 0;

  // A5: Zero emoji / bare … / ⠿, all row action buttons use Lucide SVG
  const a5Failures = [];
  for (const theme of themeNames) {
    const { normalState, editState } = themeResults[theme];
    if (normalState.emojiMatches.length) a5Failures.push(`${theme} normal emojis: ${normalState.emojiMatches.join(",")}`);
    if (normalState.bareSymbolMatches.length) a5Failures.push(`${theme} normal bare symbols: ${normalState.bareSymbolMatches.join(",")}`);
    if (editState.emojiMatches.length) a5Failures.push(`${theme} edit emojis: ${editState.emojiMatches.join(",")}`);
    if (editState.bareSymbolMatches.length) a5Failures.push(`${theme} edit bare symbols: ${editState.bareSymbolMatches.join(",")}`);
    for (const b of [...normalState.foldBtns, ...normalState.moreBtns, ...editState.dragBtns]) {
      if (!b.hasSvg) a5Failures.push(`${theme} button "${b.ariaLabel}" missing SVG icon`);
    }
  }

  // A9: Real default light (vars: {}) all 10 enabled .ms-toc-toolbar buttons >= 4.5:1 & Dark-host Sepia/Green .ms-tag >= 6.65:1
  const a9Failures = [];
  if (Object.keys(CHROME_THEME_PRESETS["light-normal"].vars).length !== 0) {
    a9Failures.push("light-normal preset must have vars: {} (zero manual overrides)");
  }
  if (allToolbarChecks.length !== 10) {
    a9Failures.push(`expected 10 enabled toolbar buttons across normal+edit modes, got ${allToolbarChecks.length}`);
  }
  for (const c of allToolbarChecks) {
    if (!c.passed) a9Failures.push(`toolbar "${c.label}" (${c.mode}): normal=${c.normalRatio} hover=${c.hoverRatio} active=${c.activeRatio} (< 4.5)`);
  }
  if (!boardTagCheck.passed) {
    a9Failures.push(`dark-host board .ms-tag contrast regression: ${JSON.stringify(boardTagCheck.results)}`);
  }

  const assertions = [
    {
      name: "R2-UI-01 A1: TOC row buttons defeat host button:not(.clickable-icon) (transparent normal, no shadow, clickable-icon, hover feedback)",
      passed: a1Failures.length === 0,
      details: { failures: a1Failures },
    },
    {
      name: "R2-UI-01 A2: TOC row button geometry (32x32, vertical center diff <=1px, adjacent gap 4px, 0 horizontal overflow)",
      passed: a2Failures.length === 0,
      details: { failures: a2Failures, gaps, rows: lightGeo.rowGeometry, tabs: lightGeo.tabBtns },
    },
    {
      name: "R2-UI-01 A3: 3-theme (light-normal / dark-low-contrast / high-contrast) real Chromium contrast & live variable follow",
      passed: a3Failures.length === 0,
      details: { failures: a3Failures, varFollow },
    },
    {
      name: "R2-UI-01 A4: TOC & document navigation CSS direct hardcoded colors === 0",
      passed: a4Passed,
      details: { count: tocHardcodedColors.length, violations: tocHardcodedColors },
    },
    {
      name: "R2-UI-01 A5: Zero emoji and bare …/⠿ symbols; row controls render Lucide SVG",
      passed: a5Failures.length === 0,
      details: { failures: a5Failures },
    },
    {
      name: "R2-UI-01 A6: TOC functional interactions (fold/unfold, tab switch, edit toolbar) pass without regression",
      passed: functionalCheck.passed,
      details: functionalCheck,
    },
    {
      name: "R2-UI-01 A7: Sepia reading theme preserves rgb(245, 239, 223) paper surface on .ms-document-navigation",
      passed: sepiaCheck.passed,
      details: sepiaCheck,
    },
    {
      name: "R2-UI-01 A8: All 5 reading themes (gray/sepia/green/dark/white) preserve hover & active contrast (text >=4.5:1, icon >=3:1)",
      passed: a8Failures.length === 0,
      details: { failures: a8Failures, matrix: readingThemeMatrix },
    },
    {
      name: "R2-UI-01 A9: Zero-override real default light all 10 toolbar buttons >=4.5:1 & dark-host Sepia/Green board .ms-tag >=6.65:1",
      passed: a9Failures.length === 0,
      details: { failures: a9Failures, allToolbarChecks, boardTagCheck },
    },
  ];

  const fullReport = {
    suite: "workspace-chrome-visual",
    segments: ["toc-panel"],
    appCssReal: obsidianCss.appCssReal,
    appCssBytes: obsidianCss.appCssBytes,
    appCssSource: obsidianCss.source,
    tocHardcodedColorCount: tocHardcodedColors.length,
    tocHardcodedColors,
    varFollow,
    sepiaCheck,
    boardTagCheck,
    allToolbarChecks,
    functionalCheck,
    themeResults,
    readingThemeMatrix,
    assertions,
    passed: assertions.every((a) => a.passed),
  };

  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(fullReport, null, 2));
  }

  console.log(`Obsidian app.css: real=${obsidianCss.appCssReal} bytes=${obsidianCss.appCssBytes}`);
  console.log(`TOC hardcoded colors: ${tocHardcodedColors.length}`);
  for (const item of assertions) {
    console.log(`${item.passed ? "PASS" : "FAIL"} ${item.name}`);
    if (!item.passed) {
      console.error("  Details:", JSON.stringify(item.details.failures ?? item.details, null, 2).slice(0, 1200));
    }
  }
  const passedCount = assertions.filter((a) => a.passed).length;
  console.log(`Workspace chrome visual acceptance: ${passedCount}/${assertions.length} passed`);
  if (!fullReport.passed) {
    process.exitCode = 1;
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
