/**
 * [INPUT]: StudyWorkspaceView、Store、DocumentNavigation、工作区样式、宿主主题、浏览器后端、顶栏玻璃与复习侧栏专项。
 * [OUTPUT]: 验收目录、顶栏、底栏、脑图选择器、分栏控件与传统复习侧栏。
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
import { isEgoBrowserBackend } from "./browser-backend.mjs";
import { AUX_CARDS_PROBE, AUX_CARDS_SCOPE, verifyAuxCards } from "./workspace-aux-cards.mjs";
import { TOP_GLASS_PROBE, verifyTopGlass } from "./workspace-top-glass.mjs";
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
const dividerOnly = process.argv.includes("--divider-only");
const auxOnly = process.argv.includes("--aux-only");
const topOnly = process.argv.includes("--top-only");

// ============================================================
// Static Audit (R2-UI-01): TOC & Document Navigation CSS colors === 0
// ============================================================
const TOC_SCOPE_RE =
  /\.ms-toc-|\.ms-document-navigation\b|\.ms-document-navigation-|\.ms-document-outline-entry\b|\.ms-document-spine\b|\.ms-document-spine-|\.ms-document-page-|\.ms-document-preview-|\.ms-document-annotation-preview\b|\.ms-document-source-card\b/;

const workspaceCssSource = await readFile(join(project, "src/styles/styles-workspace.css"), "utf8");
const tocHardcodedColors = scanHardcodedColorsInCss(workspaceCssSource, (sel) => TOC_SCOPE_RE.test(sel));

// ============================================================
// Static Audit (R2-UI-02): Top Chrome / Tabs / Floating CSS audit
// ============================================================
const TOP_CHROME_SCOPE_RE =
  /\.ms-workspace-toolbar\b|\.ms-workspace-toolbar-|\.ms-workspace-context\b|\.ms-workspace-context-|\.ms-workspace-follow-selection\b|\.ms-excerpt-destination\b|\.ms-workspace-tabs\b|\.ms-workspace-tab\b|\.ms-workspace-tab-|\.ms-tb-btn\b|\.ms-native-text-tool\b|\.ms-native-tool-divider\b|\.ms-workspace-attachment-capsule\b|\.ms-workspace-floating-action/;
const topHardcodedColors = scanHardcodedColorsInCss(workspaceCssSource, (sel) => TOP_CHROME_SCOPE_RE.test(sel));

// ============================================================
// Static Audit (R2-UI-03): Bottom Capsule / Overflow / Clean Pen & Handle CSS audit
// ============================================================
const BOTTOM_SCOPE_RE = /\.ms-bottom-|\.ms-clean-pen-|\.ms-clean-view-handle\b/;
const bottomHardcodedColors = scanHardcodedColorsInCss(workspaceCssSource, (sel) => BOTTOM_SCOPE_RE.test(sel));
const DIVIDER_SCOPE_RE = /\.ms-native-divider-(?:link|visibility)\b/;
const dividerHardcodedColors = scanHardcodedColorsInCss(workspaceCssSource, (sel) => DIVIDER_SCOPE_RE.test(sel));

function parseCssRules(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const rules = [];
  function parseBlock(source, startIdx) {
    let i = startIdx;
    while (i < source.length) {
      while (i < source.length && /\s/.test(source[i])) i++;
      if (i >= source.length || source[i] === "}") return i + 1;
      const selStart = i;
      let braceIdx = -1;
      let semiIdx = -1;
      let inStr = null;
      while (i < source.length) {
        const ch = source[i];
        if (inStr) {
          if (ch === "\\" && i + 1 < source.length) { i += 2; continue; }
          if (ch === inStr) inStr = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") { inStr = ch; i++; continue; }
        if (ch === "{") { braceIdx = i; break; }
        if (ch === ";") { semiIdx = i; break; }
        if (ch === "}") return i + 1;
        i++;
      }
      if (semiIdx >= 0) { i = semiIdx + 1; continue; }
      if (braceIdx < 0) break;
      const selector = source.slice(selStart, braceIdx).trim();
      const lineOf = (pos) => source.slice(0, pos).split("\n").length;
      if (selector.startsWith("@")) {
        i = parseBlock(source, braceIdx + 1);
        continue;
      }
      let depth = 1;
      let j = braceIdx + 1;
      inStr = null;
      while (j < source.length && depth > 0) {
        const ch = source[j];
        if (inStr) {
          if (ch === "\\" && j + 1 < source.length) { j += 2; continue; }
          if (ch === inStr) inStr = null;
          j++;
          continue;
        }
        if (ch === '"' || ch === "'") { inStr = ch; j++; continue; }
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        j++;
      }
      const body = source.slice(braceIdx + 1, j - 1);
      const decls = [];
      let declStart = 0;
      let pDepth = 0;
      let q = null;
      for (let k = 0; k <= body.length; k++) {
        const c = body[k];
        if (q) {
          if (c === "\\" && k + 1 < body.length) { k++; continue; }
          if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === "(") pDepth++;
        else if (c === ")") pDepth = Math.max(0, pDepth - 1);
        if ((c === ";" && pDepth === 0) || k === body.length) {
          const decl = body.slice(declStart, k).trim();
          const absPos = braceIdx + 1 + declStart;
          declStart = k + 1;
          if (!decl || !decl.includes(":")) continue;
          const colon = decl.indexOf(":");
          decls.push({
            line: lineOf(absPos),
            prop: decl.slice(0, colon).trim(),
            val: decl.slice(colon + 1).trim(),
          });
        }
      }
      rules.push({ line: lineOf(selStart), selector, decls });
      i = j;
    }
    return i;
  }
  parseBlock(cleaned, 0);
  return rules;
}

const parsedWorkspaceRules = parseCssRules(workspaceCssSource);
const topBareCssContent = [];
const broadHostVarRemappings = [];
const topPrivateTokenDecls = [];
const topPrivateTokenOutOfScope = [];
const bottomPrivateTokenDecls = [];
const bottomPrivateTokenOutOfScope = [];
let b9SharedPressedHoverMatched = 0;
const b9SharedPressedHoverViolations = [];
const b9FinishTokenOutOfScope = [];
const BASELINE_BROAD_HOST_VARS = new Set([
  "--background-primary",
  "--background-secondary",
  "--text-normal",
  "--text-muted",
  "--background-modifier-border",
]);

function splitTopLevelSelectors(sel) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(sel.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = sel.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

function isBroadWorkspaceSelector(sel) {
  const parts = splitTopLevelSelectors(sel);
  return parts.some((p) => {
    if (!/\.ms-study-workspace\b/.test(p)) return false;
    // Broad if selector ends at .ms-study-workspace (with optional attrs/pseudos) or `> :not(.ms-study-home)`
    const tail = p.replace(/^.*\.ms-study-workspace(?:\[[^\]]*\]|\.[a-zA-Z0-9_-]+|:[a-zA-Z0-9_-]+(?:\([^)]*\))?)*\s*/, "");
    return tail === "" || /^>\s*:not\(\.ms-study-home\)$/.test(tail);
  });
}

for (const rule of parsedWorkspaceRules) {
  const isTopScope = TOP_CHROME_SCOPE_RE.test(rule.selector);
  const isBroad = isBroadWorkspaceSelector(rule.selector);
  for (const d of rule.decls) {
    if (isTopScope && d.prop === "content" && /[⌖⌄▾]/.test(d.val)) {
      topBareCssContent.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
    }
    if (isBroad && /^--(?:background|text|interactive)-/.test(d.prop)) {
      broadHostVarRemappings.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
    }
    if (d.prop.startsWith("--ms-top-")) {
      topPrivateTokenDecls.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
      const everyPartInTop = splitTopLevelSelectors(rule.selector).every((part) => TOP_CHROME_SCOPE_RE.test(part));
      if (!everyPartInTop) {
        topPrivateTokenOutOfScope.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
      }
    }
    if (d.prop.startsWith("--ms-bottom-") && d.prop !== "--ms-bottom-bar-clearance") {
      bottomPrivateTokenDecls.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
      const parts = splitTopLevelSelectors(rule.selector);
      const everyPartInBottom = parts.every((part) => BOTTOM_SCOPE_RE.test(part));
      if (!everyPartInBottom) {
        bottomPrivateTokenOutOfScope.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
      }
      if (d.prop === "--ms-bottom-pressed-hover-bg") {
        const targetsNonDarkGrayDarkOverflow = parts.some(
          (part) =>
            /\.ms-bottom-overflow-menu\b/.test(part) &&
            /data-reading-theme=(?:gray|dark)\b/.test(part) &&
            !/\.(?:theme-dark|ms-theme-dark)\b/.test(part),
        );
        if (targetsNonDarkGrayDarkOverflow) {
          b9SharedPressedHoverMatched++;
          const normalizedVal = d.val.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s+/g, ",").trim();
          const expectedVal = "color-mix(in srgb,var(--ms-reading-text) 20%,var(--ms-reading-raised))";
          if (normalizedVal !== expectedVal) {
            b9SharedPressedHoverViolations.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val, expected: expectedVal });
          }
        }
      }
      if (d.prop.startsWith("--ms-bottom-finish-") || d.prop.startsWith("--ms-bottom-continuous-")) {
        const everyPartScopedToContinuous = parts.every(
          (part) =>
            /\.ms-bottom-capsule-shell\b/.test(part) &&
            /\.ms-bottom-continuous-(?:finish|status)\b/.test(part) &&
            !/\.ms-bottom-overflow-menu\b/.test(part),
        );
        if (!everyPartScopedToContinuous) {
          b9FinishTokenOutOfScope.push({ line: d.line, selector: rule.selector, prop: d.prop, val: d.val });
        }
      }
    }
  }
}

const menuScope = /\.ms-native-canvas-(?:menu|chevron)\b/;
const mindmapCssSource = await readFile(join(project, "src/styles/styles-mindmap.css"), "utf8");
const menuHardcodedColors = [workspaceCssSource, mindmapCssSource].flatMap(css => scanHardcodedColorsInCss(css, sel => menuScope.test(sel)));
const menuTokensOutOfScope = [...parsedWorkspaceRules, ...parseCssRules(mindmapCssSource)].filter(rule =>
  rule.decls.some(d => d.prop.startsWith("--ms-map-menu-")) &&
  !splitTopLevelSelectors(rule.selector).every(sel => sel.endsWith(".ms-native-canvas-menu"))
).map(rule => rule.selector);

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
const nativeSetPointerCapture = Element.prototype.setPointerCapture;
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

THEME_PRESETS["obsidian-dark-only"] = { label: "仅 Obsidian 暗色", bodyClasses: ["theme-dark"], dark: false, vars: {} };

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
  const alpha = new TFile("Alpha.pdf", 128);
  sources.set(alpha.path, {
    file: alpha,
    content: "",
    binary: new TextEncoder().encode(JSON.stringify({ name: "Alpha", pages: 2 })).buffer,
  });
  const longHtmlParas: string[] = [];
  for (let i = 1; i <= 60; i++) {
    longHtmlParas.push(
      \`<p data-line="\${i}">第 \${String(i).padStart(2, "0")} 段：罪刑法定原则要求法无明文规定不为罪、法无明文规定不处罚，明确性原则与禁止类推解释共同构成现代刑法的基石；滚经顶栏下方与正文中部时应当可以正常选词、划词摘录与点击交互，绝不被悬浮控件截获任何指针事件，确保长文阅读全宽每一行文字均可自由拖选。</p>\`,
    );
  }
  const longHtmlContent = \`<html><body><h1>刑法总则长文选词验证</h1>\${longHtmlParas.join("")}</body></html>\`;
  const longHtml = new TFile("Long.html", longHtmlContent.length);
  sources.set(longHtml.path, { file: longHtml, content: longHtmlContent });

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
  const set = store.createStudySet("刑法总则精读", [delta.path, alpha.path]);
  set.scene = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };
  store.addCard({
    id: "card-visual-probe",
    docPath: delta.path,
    type: "excerpt",
    front: "罪刑法定原则",
    back: "法无明文规定不为罪",
    tags: ["法考重点"],
    links: [],
    createdAt: "2026-11-30T00:00:00Z",
  });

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

  activeCtx = { app, store, plugin, view, root, reader, nav, set, delta, alpha, longHtml };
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

  // ---- Segment 2: top-chrome (R2-UI-02) helpers ----
  enterTopChromeMode: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      library: false,
      auxiliary: "none",
      reader: true,
      mindmap: true,
      documentNavigation: false,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    await frame();
    await frame();
    applyChromeTheme("light-normal");
    await frame();
    return {
      hasSceneHeader: !!root.querySelector(".ms-workspace-toolbar.has-scene-header"),
      tabCount: root.querySelectorAll(".ms-workspace-tab").length,
      contextButtonCount: root.querySelectorAll(".ms-workspace-context button").length,
    };
  },

  getBodyInlineOverrideCount: () => {
    const keys: string[] = [];
    for (let i = 0; i < document.body.style.length; i++) {
      const k = document.body.style.item(i);
      if (k.startsWith("--")) keys.push(k);
    }
    return { count: keys.length, keys };
  },

  inspectTopChromeState: () => {
    const root = activeCtx.root as HTMLElement;
    const toolbar = root.querySelector<HTMLElement>(".ms-workspace-toolbar.has-scene-header");
    const context = root.querySelector<HTMLElement>(".ms-workspace-context");
    const follow = root.querySelector<HTMLButtonElement>(".ms-workspace-follow-selection");
    const dest = root.querySelector<HTMLButtonElement>(".ms-excerpt-destination");
    const tabBar = root.querySelector<HTMLElement>(".ms-workspace-tabs");

    const ctxItems = [...(context?.querySelectorAll<HTMLButtonElement>("button.ms-workspace-context-item") ?? [])];
    const ctxIcons = [...(context?.querySelectorAll<HTMLButtonElement>("button.ms-workspace-context-icon") ?? [])];
    const ctxAll = [...(context?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const tabBarBtns = [...(tabBar?.querySelectorAll<HTMLButtonElement>(":scope > .ms-tb-btn") ?? [])];
    const tabInnerBtns = [...(tabBar?.querySelectorAll<HTMLButtonElement>(".ms-workspace-tab > .ms-tb-btn") ?? [])];
    const tabs = [...(tabBar?.querySelectorAll<HTMLElement>(".ms-workspace-tab") ?? [])];

    const topText = (toolbar?.textContent || "") + " " + (tabBar?.textContent || "");
    const bareSymbolMatches = [...topText.matchAll(/[⌖⌄▾]/gu)].map((m) => m[0]);

    const isRealLucideSvg = (host: Element | null, expectedKind: "chevron-down" | "crosshair") => {
      const svg = host?.querySelector("svg");
      if (!svg) return false;
      const html = svg.innerHTML;
      if (html.includes("M4 5h16M4 12h16M4 19h16")) return false;
      return expectedKind === "chevron-down" ? html.includes("m6 9 6 6 6-6") : html.includes("<circle");
    };

    const contextChevrons = [...(context?.querySelectorAll<HTMLElement>(".ms-workspace-context-chevron") ?? [])].map((el) => ({
      hasSvg: !!el.querySelector("svg"),
      realLucide: isRealLucideSvg(el, "chevron-down"),
      text: (el.textContent || "").trim(),
      icon: el.dataset.nativeIcon || el.dataset.icon || "",
    }));
    const followHasSvg = !!follow?.querySelector("svg");
    const followRealLucide = isRealLucideSvg(follow?.querySelector(".ms-workspace-follow-selection-chevron") ?? follow, "chevron-down");
    const followText = (follow?.textContent || "").trim();
    const followAria = follow?.getAttribute("aria-label") || "";
    const destHasSvg = !!dest?.querySelector("svg");
    const destRealLucide = isRealLucideSvg(dest, "crosshair");
    const destText = (dest?.textContent || "").trim();
    const destAria = dest?.getAttribute("aria-label") || "";
    const destBeforeContent = dest ? getComputedStyle(dest, "::before").content : "none";

    const ctxBoxes = ctxAll.map((b) => ({
      className: b.className,
      ariaLabel: b.getAttribute("aria-label") || "",
      box: toBox(b.getBoundingClientRect()),
    }));
    const ctxCenters = ctxBoxes.map((b) => b.box.centerY);
    const ctxCenterSpread = ctxCenters.length ? Number((Math.max(...ctxCenters) - Math.min(...ctxCenters)).toFixed(2)) : 999;

    const followBox = follow ? toBox(follow.getBoundingClientRect()) : null;
    const destBox = dest ? toBox(dest.getBoundingClientRect()) : null;
    const rightCenterDiff = followBox && destBox ? Number(Math.abs(followBox.centerY - destBox.centerY).toFixed(2)) : 999;
    const rightGap = followBox && destBox ? Number((followBox.left - destBox.right).toFixed(2)) : -999;
    const rightOverlap = !!(
      followBox &&
      destBox &&
      followBox.left < destBox.right &&
      destBox.left < followBox.right &&
      followBox.top < destBox.bottom &&
      destBox.top < followBox.bottom
    );

    const tabBoxes = tabs.map((t) => toBox(t.getBoundingClientRect()));
    const tabBarBtnBoxes = tabBarBtns.map((b) => ({ ariaLabel: b.getAttribute("aria-label") || "", box: toBox(b.getBoundingClientRect()) }));
    const tabInnerBtnBoxes = tabInnerBtns.map((b) => ({ ariaLabel: b.getAttribute("aria-label") || "", box: toBox(b.getBoundingClientRect()) }));
    const rightTabBtns = tabBarBtnBoxes.slice(1);
    const tabAndRightCenters = [...tabBoxes.map((b) => b.centerY), ...rightTabBtns.map((b) => b.box.centerY)];
    const tabBarCenterSpread = tabAndRightCenters.length
      ? Number((Math.max(...tabAndRightCenters) - Math.min(...tabAndRightCenters)).toFixed(2))
      : 999;

    return {
      headerHeight: toolbar ? Number(toolbar.getBoundingClientRect().height.toFixed(2)) : 999,
      bareSymbolMatches,
      destBeforeContent,
      contextChevrons,
      followHasSvg,
      followRealLucide,
      followText,
      followAria,
      destHasSvg,
      destRealLucide,
      destText,
      destAria,
      ctxItemBoxes: ctxItems.map((b) => ({ ariaLabel: b.getAttribute("aria-label") || "", box: toBox(b.getBoundingClientRect()) })),
      ctxIconBoxes: ctxIcons.map((b) => ({ ariaLabel: b.getAttribute("aria-label") || "", box: toBox(b.getBoundingClientRect()) })),
      ctxCenterSpread,
      followBox,
      destBox,
      rightCenterDiff,
      rightGap,
      rightOverlap,
      tabBoxes,
      tabBarBtnBoxes,
      tabInnerBtnBoxes,
      tabBarCenterSpread,
    };
  },

  getTopTargetCenter: (selector: string, index = 0) => {
    const list = [...(activeCtx.root as HTMLElement).querySelectorAll<HTMLElement>(selector)];
    const el = list[index];
    if (!el) return null;
    el.scrollIntoView({ inline: "nearest", block: "nearest" });
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      box: toBox(r),
    };
  },

  focusTopTargetPredecessor: (selector: string, index = 0) => {
    const root = activeCtx.root as HTMLElement;
    const list = [...root.querySelectorAll<HTMLElement>(selector)];
    const el = list[index];
    if (!el) return { found: false, hasPrev: false };
    const focusables = [...document.querySelectorAll<HTMLElement>("button:not(:disabled), [tabindex]:not([tabindex='-1'])")].filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== "hidden";
    });
    const pos = focusables.indexOf(el);
    if (pos > 0) {
      focusables[pos - 1].focus();
      return { found: true, hasPrev: true };
    }
    el.focus();
    return { found: true, hasPrev: false };
  },

  measureTopSelector: async (selector: string, index = 0) => {
    const query = () => [...(activeCtx.root as HTMLElement).querySelectorAll<HTMLElement>(selector)][index] ?? null;
    let el = query();
    if (!el) return null;
    await frame();
    const settleDeadline = performance.now() + 500;
    for (;;) {
      el = query();
      if (!el) return null;
      const animations = el.getAnimations ? el.getAnimations() : [];
      if (animations.length) {
        await Promise.all(animations.map((a) => a.finished.catch(() => {})));
        await frame();
        continue;
      }
      const probe = getComputedStyle(el);
      if ((probe.color.startsWith("oklab(") || probe.backgroundColor.startsWith("oklab(")) && performance.now() < settleDeadline) {
        await wait(24);
        await frame();
        continue;
      }
      break;
    }
    const m = measureElementContrast(el);
    const cs = getComputedStyle(el);
    const bg = effectiveBackground(el);
    const parentBg = el.parentElement ? effectiveBackground(el.parentElement) : bg;
    const outlineColor = parseColor(cs.outlineColor);
    const outlineOffset = parseFloat(cs.outlineOffset || "0") || 0;
    const outlineBg = outlineOffset < 0 ? bg : parentBg;
    const outlineRatio = outlineColor && cs.outlineStyle !== "none" ? Number(contrastRatio(outlineColor, outlineBg).toFixed(2)) : 0;
    const borderWidth = parseFloat(cs.borderTopWidth || "0") || 0;
    const borderColor = parseColor(cs.borderTopColor);
    const borderRatio = borderWidth > 0 && borderColor && borderColor.a > 0 ? Number(contrastRatio(borderColor, parentBg).toFixed(2)) : 0;

    // Also inspect child text contrast for context items (label + value)
    const labelEl = el.querySelector<HTMLElement>(".ms-workspace-context-label");
    const valueEl = el.querySelector<HTMLElement>(".ms-workspace-context-value");
    const labelRatio = labelEl ? measureElementContrast(labelEl).ratio : null;
    const valueRatio = valueEl ? measureElementContrast(valueEl).ratio : null;

    return {
      ...m,
      labelRatio,
      valueRatio,
      borderColor: cs.borderTopColor,
      borderWidth,
      borderRatio,
      matchesHover: el.matches(":hover"),
      matchesFocusVisible: el.matches(":focus-visible"),
      matchesActive: el.matches(":active"),
      outlineRatio,
    };
  },

  checkTopVariableFollow: async () => {
    applyChromeTheme("light-normal");
    await frame();
    const root = activeCtx.root as HTMLElement;
    const toolbar = root.querySelector<HTMLElement>(".ms-workspace-toolbar")!;
    const context = root.querySelector<HTMLElement>(".ms-workspace-context")!;
    const tabs = root.querySelector<HTMLElement>(".ms-workspace-tabs")!;
    const follow = root.querySelector<HTMLElement>(".ms-workspace-follow-selection")!;
    const dest = root.querySelector<HTMLElement>(".ms-excerpt-destination")!;

    const read = () => ({
      toolbarBg: getComputedStyle(toolbar).backgroundColor,
      contextBg: getComputedStyle(context).backgroundColor,
      tabsBg: getComputedStyle(tabs).backgroundColor,
      followBg: getComputedStyle(follow).backgroundColor,
      destBg: getComputedStyle(dest).backgroundColor,
      focusRing: getComputedStyle(toolbar).getPropertyValue("--ms-top-focus-ring").trim(),
    });
    const before = read();
    document.body.style.setProperty("--background-primary", "#eef3ff");
    document.body.style.setProperty("--background-secondary", "#dfe7fb");
    document.body.style.setProperty("--interactive-accent", "#b91c1c");
    await frame();
    const after = read();
    applyChromeTheme("light-normal");
    await frame();
    return {
      before,
      after,
      toolbarFollowed: before.toolbarBg !== after.toolbarBg,
      contextFollowed: before.contextBg !== after.contextBg,
      tabsFollowed: before.tabsBg !== after.tabsBg,
      followFollowed: before.followBg !== after.followBg,
      destFollowed: before.destBg !== after.destBg,
      accentFollowed: before.focusRing !== after.focusRing,
    };
  },

  checkTopDarkShellInReadingThemes: async () => {
    applyChromeTheme("dark-low-contrast");
    const root = activeCtx.root as HTMLElement;
    const isDark = (raw: string) => {
      const c = parseColor(raw);
      return !!c && c.a >= 0.9 && c.r < 100 && c.g < 100 && c.b < 100;
    };
    const results: Record<string, Record<string, { bg: string; dark: boolean }>> = {};
    for (const rt of ["white", "sepia", "green"]) {
      activeCtx.plugin.store.settings.readingTheme = rt;
      root.dataset.readingTheme = rt;
      await frame();
      results[rt] = {};
      for (const sel of [".ms-workspace-toolbar", ".ms-workspace-tabs", ".ms-workspace-context"]) {
        const bg = getComputedStyle(root.querySelector<HTMLElement>(sel)!).backgroundColor;
        results[rt][sel] = { bg, dark: isDark(bg) };
      }
    }
    activeCtx.plugin.store.settings.readingTheme = "white";
    root.dataset.readingTheme = "white";
    applyChromeTheme("light-normal");
    await frame();
    const passed = Object.values(results).every((group) => Object.values(group).every((item) => item.dark));
    return { results, passed };
  },

  checkTopTokenDyeIsolation: async () => {
    const { view, root } = activeCtx;
    // Open auxiliary cards panel and document navigation via layoutChanged so all outer modules render real DOM nodes
    (view as any).state.auxiliary = "cards";
    (view as any).state.documentNavigation = true;
    (view as any).layoutChanged();
    await until(() => !!root.querySelector(".ms-document-outline-entry") && !!root.querySelector(".ms-board-card .ms-tag"), "Outer modules (TOC / Board card tag) did not mount for dye isolation test");
    await frame();
    await frame();

    applyChromeTheme("dark-low-contrast");
    activeCtx.plugin.store.settings.readingTheme = "sepia";
    root.dataset.readingTheme = "sepia";
    await frame();

    const dyeColor = "rgb(255, 0, 128)";
    const tokenNames = new Set<string>();
    const mutations: { style: CSSStyleDeclaration; prop: string; prev: string }[] = [];

    const visitRuleList = (ruleList: CSSRuleList | undefined) => {
      if (!ruleList) return;
      for (const rule of [...ruleList]) {
        if ("style" in rule && (rule as CSSStyleRule).style) {
          const st = (rule as CSSStyleRule).style;
          for (let i = 0; i < st.length; i++) {
            const prop = st.item(i);
            if (prop.startsWith("--ms-top-")) {
              tokenNames.add(prop);
              mutations.push({ style: st, prop, prev: st.getPropertyValue(prop) });
            }
          }
        }
        if ("cssRules" in rule) visitRuleList((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of [...document.styleSheets]) {
      try {
        visitRuleList(sheet.cssRules);
      } catch {}
    }

    const sampleNode = (el: Element | null) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const tokenVals: Record<string, string> = {};
      for (const t of tokenNames) {
        const v = cs.getPropertyValue(t).trim();
        if (v) tokenVals[t] = v;
      }
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderColor: cs.borderTopColor,
        tokenVals,
      };
    };

    const outerSelectors: Record<string, string> = {
      tocPanel: ".ms-document-navigation",
      tocEntry: ".ms-document-outline-entry",
      mindmap: ".ms-mindmap",
      boardCard: ".ms-board-card",
      boardTag: ".ms-board-card .ms-tag",
    };

    const readGroup = () => {
      const outer: Record<string, any> = {};
      for (const [k, sel] of Object.entries(outerSelectors)) outer[k] = sampleNode(root.querySelector(sel));
      const inner = {
        toolbar: sampleNode(root.querySelector(".ms-workspace-toolbar")),
        context: sampleNode(root.querySelector(".ms-workspace-context")),
        tabs: sampleNode(root.querySelector(".ms-workspace-tabs")),
      };
      return { outer, inner };
    };

    const before = readGroup();
    // Apply dye to all real --ms-top-* stylesheet declarations
    for (const m of mutations) m.style.setProperty(m.prop, dyeColor);
    await frame();
    const after = readGroup();

    // Also test study-home while dyed
    view.showStudyHome();
    await frame();
    const homeDyed = sampleNode(root.querySelector(".ms-study-home-screen"));
    const homeCardDyed = sampleNode(root.querySelector(".ms-study-home-card"));

    // Restore rules
    for (const m of mutations) m.style.setProperty(m.prop, m.prev);
    await frame();
    const homeRestored = sampleNode(root.querySelector(".ms-study-home-screen"));
    const homeCardRestored = sampleNode(root.querySelector(".ms-study-home-card"));

    // Close study home & restore scene workspace
    const closeHomeBtn = root.querySelector<HTMLButtonElement>('.ms-study-home-screen [aria-label="关闭工具面板"]');
    if (closeHomeBtn) closeHomeBtn.click();
    await frame();
    (view as any).state.auxiliary = "none";
    (view as any).state.documentNavigation = false;
    (view as any).layoutChanged();
    activeCtx.plugin.store.settings.readingTheme = "white";
    root.dataset.readingTheme = "white";
    applyChromeTheme("light-normal");
    await frame();

    const outerUnchanged = Object.keys(outerSelectors).every(
      (k) =>
        before.outer[k] != null &&
        JSON.stringify(before.outer[k]) === JSON.stringify(after.outer[k]) &&
        Object.keys(after.outer[k].tokenVals).length === 0,
    );
    const homeUnchanged =
      homeDyed != null &&
      JSON.stringify(homeDyed) === JSON.stringify(homeRestored) &&
      Object.keys(homeDyed.tokenVals).length === 0 &&
      (homeCardDyed == null || (JSON.stringify(homeCardDyed) === JSON.stringify(homeCardRestored) && Object.keys(homeCardDyed.tokenVals).length === 0));
    const innerChanged =
      JSON.stringify(before.inner) !== JSON.stringify(after.inner) &&
      Object.values(after.inner).some((n) => n && Object.values(n.tokenVals).some((v) => v === dyeColor));

    return {
      mutatedRuleCount: mutations.length,
      tokenNames: [...tokenNames],
      outerUnchanged,
      homeUnchanged,
      innerChanged,
      beforeOuter: before.outer,
      afterOuter: after.outer,
      homeDyed,
      passed: mutations.length > 0 && innerChanged && outerUnchanged && homeUnchanged,
    };
  },

  inspectToolbarZeroOcclusion: async (mode: "traditional" | "scenes") => {
    const { store, view, root, set } = activeCtx;
    store.setStudyInterface(set.id, mode);
    (view as any).state.auxiliary = mode === "traditional" ? "cards" : "none";
    (view as any).state.library = false;
    (view as any).state.documentNavigation = false;
    (view as any).state.cleanView = false;
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const intersectArea = (a: ReturnType<typeof toBox> | null, b: ReturnType<typeof toBox> | null) => {
      if (!a || !b) return 0;
      const dx = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const dy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Number((dx * dy).toFixed(2));
    };
    const isHitAtCenter = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cx = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2));
      const hit = document.elementFromPoint(cx, cy);
      return !!hit && (hit === el || el.contains(hit));
    };

    const tb = root.querySelector<HTMLElement>(".ms-workspace-toolbar");
    const body = root.querySelector<HTMLElement>(".ms-workspace-body");
    const context = root.querySelector<HTMLElement>(".ms-workspace-context");
    const follow = root.querySelector<HTMLElement>(".ms-workspace-follow-selection");
    const tbBox = tb ? toBox(tb.getBoundingClientRect()) : null;
    const bodyBox = body ? toBox(body.getBoundingClientRect()) : null;
    const ctxBox = context ? toBox(context.getBoundingClientRect()) : null;
    const followBox = follow ? toBox(follow.getBoundingClientRect()) : null;

    if (mode === "traditional") {
      const controls = root.querySelector<HTMLElement>(".ms-workspace-toolbar-controls");
      const controlsBox = controls ? toBox(controls.getBoundingClientRect()) : null;
      const withinTb = (b: ReturnType<typeof toBox> | null) =>
        !!b && !!tbBox && b.top >= tbBox.top - 1 && b.bottom <= tbBox.bottom + 1;

      const overlaps = {
        ctxFollow: intersectArea(ctxBox, followBox),
        ctxControls: intersectArea(ctxBox, controlsBox),
        followControls: intersectArea(followBox, controlsBox),
        ctxBody: intersectArea(ctxBox, bodyBox),
        followBody: intersectArea(followBox, bodyBox),
        controlsBody: intersectArea(controlsBox, bodyBox),
      };

      const keySpecs = [
        { name: "脑图", selector: '.ms-workspace-toolbar-controls [aria-label="显示或隐藏脑图"]' },
        { name: "baseline", selector: '.ms-workspace-toolbar-controls [data-reader-tool="text"]' },
        { name: "pencil", selector: '.ms-workspace-toolbar-controls [data-reader-tool="pen"]' },
        { name: "type", selector: '.ms-workspace-toolbar-controls [aria-label="文字批注"]' },
        { name: "AI", selector: '.ms-workspace-toolbar-controls [aria-label="AI 学习助手"]' },
      ];
      const keyButtons = keySpecs.map((spec) => {
        const el = root.querySelector<HTMLElement>(spec.selector);
        if (!el) return { name: spec.name, missing: true, passed: false };
        const box = toBox(el.getBoundingClientRect());
        const hit = isHitAtCenter(el);
        const insideTb = !!tbBox && box.top >= tbBox.top - 1 && box.bottom <= tbBox.bottom + 1;
        const aboveBody = !!bodyBox && box.bottom <= bodyBox.top + 1;
        return {
          name: spec.name,
          box,
          isHit: hit,
          insideTb,
          aboveBody,
          passed: box.height >= 28 && insideTb && aboveBody && hit,
        };
      });

      const allControlButtons = [
        ...(root.querySelectorAll<HTMLElement>(".ms-native-main-tools button, .ms-native-side-tools button") ?? []),
      ];
      const clippedButtons = allControlButtons
        .map((b) => ({ aria: b.getAttribute("aria-label") || b.textContent?.trim() || "", box: toBox(b.getBoundingClientRect()) }))
        .filter((x) => x.box.width > 0 && x.box.height > 0 && tbBox && (x.box.top < tbBox.top - 1 || x.box.bottom > tbBox.bottom + 1));

      const tbAboveBody = !!tbBox && !!bodyBox && tbBox.bottom <= bodyBox.top + 1;
      const controlsAboveBody = !!controlsBox && !!bodyBox && controlsBox.bottom <= bodyBox.top + 1;
      const allInsideTb = withinTb(ctxBox) && withinTb(followBox) && withinTb(controlsBox);
      const followSizeOk = !!followBox && followBox.width >= 88 && followBox.height >= 32;
      const zeroOverlap = Object.values(overlaps).every((v) => v === 0);
      const keysOk = keyButtons.every((k) => k.passed);

      return {
        mode,
        viewport: [window.innerWidth, window.innerHeight],
        tbBox,
        bodyBox,
        ctxBox,
        followBox,
        controlsBox,
        tbAboveBody,
        controlsAboveBody,
        allInsideTb,
        followSizeOk,
        overlaps,
        keyButtons,
        clippedButtons,
        passed: tbAboveBody && controlsAboveBody && allInsideTb && followSizeOk && zeroOverlap && keysOk && clippedButtons.length === 0,
      };
    }

    // Scene mode check
    const dest = root.querySelector<HTMLElement>(".ms-excerpt-destination");
    const destBox = dest ? toBox(dest.getBoundingClientRect()) : null;
    const headerHeight = tbBox ? tbBox.height : 999;
    const overlaps = {
      ctxFollow: intersectArea(ctxBox, followBox),
      ctxDest: intersectArea(ctxBox, destBox),
      followDest: intersectArea(followBox, destBox),
      ctxBody: intersectArea(ctxBox, bodyBox),
      followBody: intersectArea(followBox, bodyBox),
      destBody: intersectArea(destBox, bodyBox),
    };
    const ctxAboveBody = !!ctxBox && !!bodyBox && ctxBox.bottom <= bodyBox.top + 1;
    const followAboveBody = !!followBox && !!bodyBox && followBox.bottom <= bodyBox.top + 1;
    const destAboveBody = !!destBox && !!bodyBox && destBox.bottom <= bodyBox.top + 1;
    const zeroOverlap = Object.values(overlaps).every((v) => v === 0);

    return {
      mode,
      viewport: [window.innerWidth, window.innerHeight],
      headerHeight,
      tbBox,
      bodyBox,
      ctxBox,
      followBox,
      destBox,
      ctxAboveBody,
      followAboveBody,
      destAboveBody,
      overlaps,
      passed: headerHeight <= 46 && ctxAboveBody && followAboveBody && destAboveBody && zeroOverlap,
    };
  },

  setWorkspaceContainerWidth: async (widthPx: number | null) => {
    const host = document.getElementById("fixtures")!;
    host.style.width = widthPx == null ? "100vw" : \`\${widthPx}px\`;
    await frame();
    await frame();
    return {
      viewport: [window.innerWidth, window.innerHeight],
      hostWidth: Number(host.getBoundingClientRect().width.toFixed(2)),
    };
  },

  inspectSceneDestNoHijack: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: true,
      ratio: 0.5,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const intersectArea = (a: ReturnType<typeof toBox> | null, b: ReturnType<typeof toBox> | null) => {
      if (!a || !b) return 0;
      const dx = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const dy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Number((dx * dy).toFixed(2));
    };
    const hitInfo = (el: HTMLElement | null) => {
      if (!el) return { found: false, isHit: false, hitAria: "", hitClass: "" };
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { found: true, isHit: false, hitAria: "", hitClass: "hidden" };
      const cx = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2));
      const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
      return {
        found: true,
        point: [Number(cx.toFixed(1)), Number(cy.toFixed(1))],
        isHit: !!hit && (hit === el || el.contains(hit)),
        hitAria: hit?.closest<HTMLElement>("[aria-label]")?.getAttribute("aria-label") || "",
        hitClass: hit?.className || "",
      };
    };

    const rootBox = toBox(root.getBoundingClientRect());
    const tb = root.querySelector<HTMLElement>(".ms-workspace-toolbar.has-scene-header");
    const body = root.querySelector<HTMLElement>(".ms-workspace-body");
    const context = root.querySelector<HTMLElement>(".ms-workspace-context");
    const dest = root.querySelector<HTMLElement>(".ms-excerpt-destination");
    const follow = root.querySelector<HTMLElement>(".ms-workspace-follow-selection");
    const handle = root.querySelector<HTMLElement>(".ms-clean-view-handle");
    const searchBtn = context?.querySelector<HTMLElement>('[aria-label="全局搜索"]') ?? null;
    const ctxButtons = [...(context?.querySelectorAll<HTMLElement>("button") ?? [])];

    const containerWidth = rootBox.width;
    const headerHeight = tb ? Number(tb.getBoundingClientRect().height.toFixed(2)) : 999;
    const bodyBox = body ? toBox(body.getBoundingClientRect()) : null;
    const ctxBox = context ? toBox(context.getBoundingClientRect()) : null;
    const destBox = dest && getComputedStyle(dest).display !== "none" ? toBox(dest.getBoundingClientRect()) : null;
    const followBox = follow && getComputedStyle(follow).display !== "none" ? toBox(follow.getBoundingClientRect()) : null;
    const handleBox = handle && getComputedStyle(handle).display !== "none" ? toBox(handle.getBoundingClientRect()) : null;

    const pairwiseOverlaps = {
      ctxDest: intersectArea(ctxBox, destBox),
      ctxFollow: intersectArea(ctxBox, followBox),
      ctxHandle: intersectArea(ctxBox, handleBox),
      destFollow: intersectArea(destBox, followBox),
      destHandle: intersectArea(destBox, handleBox),
      followHandle: intersectArea(followBox, handleBox),
    };
    const bodyOverlaps = {
      ctxBody: intersectArea(ctxBox, bodyBox),
      destBody: intersectArea(destBox, bodyBox),
      followBody: intersectArea(followBox, bodyBox),
    };

    const ctxAboveBody = !!ctxBox && !!bodyBox && ctxBox.bottom <= bodyBox.top + 1;
    const destAboveBody = !!destBox && !!bodyBox && destBox.bottom <= bodyBox.top + 1;
    const followAboveBody = !!followBox && !!bodyBox && followBox.bottom <= bodyBox.top + 1;

    const destLocalTop = destBox ? Number((destBox.top - rootBox.top).toFixed(2)) : 999;
    const followLocalTop = followBox ? Number((followBox.top - rootBox.top).toFixed(2)) : 999;
    const destLocalLeft = destBox ? Number((destBox.left - rootBox.left).toFixed(2)) : -999;
    const followLocalRightInset = followBox ? Number((rootBox.right - followBox.right).toFixed(2)) : -999;
    const rightCenterDiff = destBox && followBox ? Number(Math.abs(destBox.centerY - followBox.centerY).toFixed(2)) : 999;
    const rightGap = destBox && followBox ? Number((followBox.left - destBox.right).toFixed(2)) : -999;

    const tier = containerWidth >= 1000 ? "tier1" : containerWidth >= 890 ? "tier2" : "tier3";
    const followLabelEl = follow?.querySelector<HTMLElement>(".ms-workspace-follow-selection-label") ?? null;
    const followChevronEl = follow?.querySelector<HTMLElement>(".ms-workspace-follow-selection-chevron svg") ?? null;
    const followLabelTruncated = followLabelEl ? followLabelEl.scrollWidth > followLabelEl.clientWidth + 1 : true;
    const followChevronVisible = followChevronEl ? followChevronEl.getBoundingClientRect().width > 0 && followChevronEl.getBoundingClientRect().height > 0 : false;
    const followSizeOk = !!followBox && followBox.width >= 88 && followBox.height >= 32;
    const destSizeOk = !!destBox && Math.abs(destBox.width - 32) <= 0.5 && Math.abs(destBox.height - 32) <= 0.5;

    let tierLayoutOk = false;
    if (tier === "tier1") {
      tierLayoutOk =
        !!ctxBox &&
        !!destBox &&
        !!followBox &&
        destBox.left > ctxBox.right &&
        followBox.left > destBox.right &&
        Math.abs(rightGap - 6) <= 0.5 &&
        Math.abs(destLocalTop - 27) <= 1 &&
        Math.abs(followLocalTop - 27) <= 1 &&
        rightCenterDiff <= 1 &&
        destSizeOk &&
        followSizeOk &&
        !followLabelTruncated &&
        followChevronVisible;
    } else if (tier === "tier2") {
      tierLayoutOk =
        !!ctxBox &&
        !!destBox &&
        !!followBox &&
        destBox.right < ctxBox.left &&
        followBox.left > ctxBox.right &&
        Math.abs(destLocalLeft - 10) <= 1 &&
        Math.abs(followLocalRightInset - 6) <= 1 &&
        Math.abs(destLocalTop - 27) <= 1 &&
        Math.abs(followLocalTop - 27) <= 1 &&
        rightCenterDiff <= 1 &&
        destSizeOk &&
        followSizeOk &&
        !followLabelTruncated &&
        followChevronVisible;
    }

    const searchHit = hitInfo(searchBtn);
    const destHit = hitInfo(dest);
    const followHit = hitInfo(follow);
    const handleHit = hitInfo(handle);
    const ctxButtonHits = ctxButtons.map((b) => ({
      ariaLabel: b.getAttribute("aria-label") || "",
      ...hitInfo(b),
    }));
    const allCtxButtonsHit = ctxButtonHits.length === 7 && ctxButtonHits.every((x) => x.isHit);
    const zeroPairwise = Object.values(pairwiseOverlaps).every((v) => v === 0);
    const zeroBodyOverlap = Object.values(bodyOverlaps).every((v) => v === 0);

    return {
      viewport: [window.innerWidth, window.innerHeight],
      containerWidth,
      tier,
      headerHeight,
      rootBox,
      bodyBox,
      ctxBox,
      destBox,
      followBox,
      handleBox,
      destLocalTop,
      followLocalTop,
      destLocalLeft,
      followLocalRightInset,
      rightCenterDiff,
      rightGap,
      destSizeOk,
      followSizeOk,
      followLabelTruncated,
      followChevronVisible,
      tierLayoutOk,
      pairwiseOverlaps,
      bodyOverlaps,
      ctxDestOverlap: pairwiseOverlaps.ctxDest,
      ctxFollowOverlap: pairwiseOverlaps.ctxFollow,
      destFollowOverlap: pairwiseOverlaps.destFollow,
      ctxAboveBody,
      destAboveBody,
      followAboveBody,
      searchHit,
      destHit,
      followHit,
      handleHit,
      allCtxButtonsHit,
      ctxButtonHits,
      passed:
        headerHeight <= 46 &&
        zeroPairwise &&
        zeroBodyOverlap &&
        ctxAboveBody &&
        destAboveBody &&
        followAboveBody &&
        tierLayoutOk &&
        searchHit.isHit &&
        allCtxButtonsHit &&
        destHit.isHit &&
        followHit.isHit &&
        handleHit.isHit,
    };
  },

  inspectTier3NarrowLayout: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: true,
      ratio: 0.5,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const hitInfo = (el: HTMLElement | null) => {
      if (!el) return { found: false, isHit: false };
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { found: true, isHit: false };
      const cx = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2));
      const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
      return { found: true, isHit: !!hit && (hit === el || el.contains(hit)) };
    };

    const tb = root.querySelector<HTMLElement>(".ms-workspace-toolbar.has-scene-header");
    const dest = root.querySelector<HTMLElement>(".ms-excerpt-destination");
    const follow = root.querySelector<HTMLElement>(".ms-workspace-follow-selection");
    const context = root.querySelector<HTMLElement>(".ms-workspace-context");
    const headerHeight = tb ? Number(tb.getBoundingClientRect().height.toFixed(2)) : 999;
    const destDisplay = dest ? getComputedStyle(dest).display : "missing";
    const followDisplay = follow ? getComputedStyle(follow).display : "missing";
    const destBox = dest && destDisplay !== "none" ? toBox(dest.getBoundingClientRect()) : null;
    const followBox = follow && followDisplay !== "none" ? toBox(follow.getBoundingClientRect()) : null;
    const isTall = window.innerHeight >= 600;
    const destHit = destBox ? hitInfo(dest) : { found: !!dest, isHit: false };
    const followHit = followBox ? hitInfo(follow) : { found: !!follow, isHit: false };

    const ctxRect = context?.getBoundingClientRect();
    const ctxButtons = [...(context?.querySelectorAll<HTMLElement>("button") ?? [])];
    let visibleCtxHits = 0;
    let visibleCtxTotal = 0;
    for (const b of ctxButtons) {
      const r = b.getBoundingClientRect();
      if (!ctxRect || r.width <= 0 || r.height <= 0) continue;
      if (r.right <= ctxRect.left + 1 || r.left >= ctxRect.right - 1) continue;
      visibleCtxTotal++;
      const cx = Math.max(ctxRect.left + 2, Math.min(ctxRect.right - 2, r.left + r.width / 2));
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
      if (hit && (hit === b || b.contains(hit))) visibleCtxHits++;
    }

    const passed = isTall
      ? headerHeight <= 46 && destDisplay === "none" && followDisplay !== "none" && followHit.isHit && visibleCtxTotal > 0 && visibleCtxHits === visibleCtxTotal
      : headerHeight <= 46 && followDisplay === "none" && destDisplay !== "none" && destHit.isHit && visibleCtxTotal > 0 && visibleCtxHits === visibleCtxTotal;

    return {
      viewport: [window.innerWidth, window.innerHeight],
      isTall,
      headerHeight,
      destDisplay,
      followDisplay,
      destBox,
      followBox,
      destHit,
      followHit,
      visibleCtxHits,
      visibleCtxTotal,
      passed,
    };
  },

  prepareSceneTabAddProbe: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: false,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const addBtn = root.querySelector<HTMLButtonElement>('.ms-workspace-tabs [aria-label="打开或添加文档"]');
    if (!addBtn) return { found: false };
    const r = addBtn.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
    (window as any).__tabAddClicked = false;
    addBtn.addEventListener("click", () => { (window as any).__tabAddClicked = true; }, { once: true });
    return {
      found: true,
      cx,
      cy,
      box: toBox(r),
      isHit: !!hit && (hit === addBtn || addBtn.contains(hit)),
      hitAria: hit?.closest<HTMLElement>("[aria-label]")?.getAttribute("aria-label") || "",
      hitClass: hit?.className || "",
    };
  },

  verifySceneTabAddClicked: async () => {
    await frame();
    const clicked = Boolean((window as any).__tabAddClicked);
    const menuItems = [...document.querySelectorAll<HTMLElement>("#test-menu button")].map((b) => (b.textContent || "").trim());
    const hijackedByDestMenu = menuItems.some((t) => t.includes("摘录去向"));
    document.querySelector("#test-menu")?.remove();
    (activeCtx.view as any).dismissPopup?.();
    document.querySelectorAll(".ms-modal-bg, .ms-native-popover").forEach((n) => n.remove());
    await frame();
    return {
      clicked,
      hijackedByDestMenu,
      menuItems,
      passed: clicked && !hijackedByDestMenu,
    };
  },

  measureMapMenu: () => {
    const { root, plugin } = activeCtx;
    const menu = root.querySelector("button.ms-native-canvas-menu")!;
    const cs = getComputedStyle(menu);
    const box = menu.getBoundingClientRect();
    const x = Math.floor(box.left + box.width / 2), y = Math.floor(box.top + box.height / 2);
    const stack = document.elementsFromPoint(x, y);
    const under = stack.find(el => !menu.contains(el))!;
    const live = effectiveBackground(under);
    const bg = parseColor(cs.backgroundColor)!;
    const backdrops = [live];
    const probe = document.createElement("span");
    menu.parentElement!.append(probe);
    for (const cssColor of ["var(--ms-reading-paper)", "var(--ms-reading-canvas)"]) {
      probe.style.color = cssColor;
      backdrops.push(parseColor(getComputedStyle(probe).color)!);
    }
    probe.remove();
    if (root.dataset.readingTheme === "white" && !document.body.matches(".theme-dark")) {
      backdrops.push(parseColor("rgb(229,229,229)")!, parseColor("rgb(200,204,210)")!);
    }
    const label = parseColor(getComputedStyle(menu.firstElementChild!).color)!;
    const arrow = parseColor(getComputedStyle(menu.querySelector(".ms-native-canvas-chevron")!).color)!;
    const surfaces = backdrops.map(back => composite(bg, back));
    const minimum = (color: ParsedColor) => Math.min(...surfaces.map(surface => contrastRatio(color, surface)));
    const ring = parseColor(cs.outlineColor)!;
    const inset = cs.boxShadow.includes("inset") ? cs.boxShadow.match(/(?:rgba?|color)\\([^)]*\\)/)?.[0] : "";
    const edge = parseColor(inset || "");
    // 内焦点环与按钮底相邻；外焦点环与实际画布相邻。
    const ringRatio = parseFloat(cs.outlineOffset) <= -parseFloat(cs.outlineWidth)
      ? minimum(ring) : contrastRatio(ring, live);
    return {
      viewport: [innerWidth, innerHeight], box: toBox(box), x, y, hit: menu.contains(stack[0]),
      reading: root.dataset.readingTheme, pluginTheme: plugin.store.settings.theme,
      hostClasses: [...document.body.classList], inlineOverrides: document.body.style.length,
      text: menu.firstElementChild!.textContent, under: under.className, live, bg, label, arrow,
      hover: menu.matches(":hover"), active: menu.matches(":active"), focus: menu.matches(":focus-visible"),
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      textRatio: minimum(label), arrowRatio: minimum(arrow), liveTextRatio: contrastRatio(label, surfaces[0]),
      borderRatio: edge ? minimum(edge) : 0, ringRatio, outline: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth),
    };
  },

  measureLegacyMapTools: () => {
    // 渲染器已移除旧工具轨。短暂挂载旧类名，直接测同一画布中的真实 CSS。
    const map = activeCtx.root.querySelector("button.ms-native-canvas-menu")!.parentElement!;
    const rail = document.createElement("div"), select = document.createElement("button");
    // 旧工具轨的复制图标沿用当前渲染器生成的真实 SVG。
    const icon = activeCtx.view.renderer.nativeIcon("复制与粘贴", "copy", () => {});
    rail.className = "ms-native-map-rail";
    select.className = "ms-native-map-select";
    select.textContent = "Select";
    select.setAttribute("aria-pressed", "false");
    rail.append(icon);
    map.append(rail, select);
    try {
      return [rail, select].map(el => {
        const glyph = el === rail ? icon.querySelector("svg path")! : select;
        const fg = parseColor(el === rail ? getComputedStyle(glyph).fill : getComputedStyle(glyph).color)!;
        return { control: el.className, glyph: glyph.tagName, bg: parseColor(getComputedStyle(el).backgroundColor), fg,
          ratio: contrastRatio(fg, effectiveBackground(glyph)) };
      });
    } finally {
      rail.remove();
      select.remove();
    }
  },

  prepareSceneMindmapMenuProbe: async (ratio = 0.75) => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: true,
      ratio,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const menuBtn = root.querySelector<HTMLButtonElement>(".ms-native-canvas-menu");
    if (!menuBtn) return { found: false };
    const r = menuBtn.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
    const dest = root.querySelector<HTMLElement>(".ms-excerpt-destination");
    const follow = root.querySelector<HTMLElement>(".ms-workspace-follow-selection");
    const intersect = (a: DOMRect | null, b: DOMRect | null) => {
      if (!a || !b) return 0;
      const dx = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const dy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Number((dx * dy).toFixed(2));
    };
    const destOverlap = dest && getComputedStyle(dest).display !== "none" ? intersect(r, dest.getBoundingClientRect()) : 0;
    const followOverlap = follow && getComputedStyle(follow).display !== "none" ? intersect(r, follow.getBoundingClientRect()) : 0;
    return {
      found: true,
      text: (menuBtn.textContent || "").trim(),
      cx,
      cy,
      box: toBox(r),
      destOverlap,
      followOverlap,
      isHit: !!hit && (hit === menuBtn || menuBtn.contains(hit)),
      hitAria: hit?.closest<HTMLElement>("[aria-label]")?.getAttribute("aria-label") || "",
      hitClass: hit?.className || "",
    };
  },

  verifySceneMindmapMenuOpened: async () => {
    await frame();
    const menuItems = [...document.querySelectorAll<HTMLElement>("#test-menu button")].map((b) => (b.textContent || "").trim());
    const hasMainMap = menuItems.some((t) => t.includes("主脑图"));
    const hijackedByDestMenu = menuItems.some((t) => t.includes("摘录去向"));
    return {
      menuItems,
      hasMainMap,
      hijackedByDestMenu,
      passed: hasMainMap && !hijackedByDestMenu,
    };
  },

  closeTestMenus: async () => {
    document.querySelector("#test-menu")?.remove();
    (activeCtx.view as any).dismissPopup?.();
    await frame();
    return { ok: true };
  },

  focusMindmapInkCanvasForRace: async () => {
    const { view, root } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    (view as any).dismissPopup?.();
    const ink = root.querySelector<HTMLElement>('.ms-map-ink[aria-label="脑图手写画布"]');
    if (!ink) return { ready: false, reason: "missing .ms-map-ink" };
    ink.focus();
    await wait(120);
    await frame();
    const menuBtn = root.querySelector<HTMLButtonElement>(".ms-native-canvas-menu");
    if (!menuBtn) return { ready: false, reason: "missing .ms-native-canvas-menu" };
    const r = menuBtn.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
    const active = document.activeElement as HTMLElement | null;
    const probe = { mousedownAt: 0, focusoutAt: 0, renderAt: 0, mouseupAt: 0, clickAt: 0, spanReplaced: false };
    const initialFirstChild = menuBtn.firstChild;
    const renderer = (view as any).renderer;
    const origRender = renderer.render;
    const onDown = () => { probe.mousedownAt = performance.now(); };
    const onFocusout = () => { if (probe.mousedownAt && !probe.focusoutAt) probe.focusoutAt = performance.now(); };
    const onUp = () => { probe.mouseupAt = performance.now(); };
    const onClick = () => { probe.clickAt = performance.now(); };
    menuBtn.addEventListener("mousedown", onDown, true);
    root.addEventListener("focusout", onFocusout, true);
    window.addEventListener("mouseup", onUp, true);
    menuBtn.addEventListener("click", onClick, true);
    renderer.render = function (...args: any[]) {
      const res = origRender.apply(this, args);
      if (probe.mousedownAt && !probe.renderAt) {
        probe.renderAt = performance.now();
        probe.spanReplaced = menuBtn.firstChild !== initialFirstChild;
      }
      return res;
    };
    (window as any).__raceProbeCleanup = () => {
      menuBtn.removeEventListener("mousedown", onDown, true);
      root.removeEventListener("focusout", onFocusout, true);
      window.removeEventListener("mouseup", onUp, true);
      menuBtn.removeEventListener("click", onClick, true);
      renderer.render = origRender;
      return {
        focusoutDeltaMs: probe.focusoutAt && probe.mousedownAt ? Number((probe.focusoutAt - probe.mousedownAt).toFixed(1)) : null,
        renderDeltaMs: probe.renderAt && probe.mousedownAt ? Number((probe.renderAt - probe.mousedownAt).toFixed(1)) : null,
        holdActualMs: probe.mouseupAt && probe.mousedownAt ? Number((probe.mouseupAt - probe.mousedownAt).toFixed(1)) : null,
        clickFired: probe.clickAt > 0,
        spanReplaced: probe.spanReplaced,
      };
    };
    return {
      ready: true,
      cx,
      cy,
      activeIsInk: active === ink,
      activeAria: active?.getAttribute("aria-label") || "",
      activeClass: active?.className || "",
      renderTimerPending: (view as any).renderTimer !== null,
      hitTag: hit?.tagName || "",
      hitClass: hit?.className || "",
      isHit: !!hit && (hit === menuBtn || menuBtn.contains(hit)),
    };
  },

  waitActiveInPage: async (ms: number) => {
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        if (performance.now() - start >= ms) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return { waitedMs: Number((performance.now() - start).toFixed(1)) };
  },

  collectMindmapRaceProbe: () => {
    const fn = (window as any).__raceProbeCleanup;
    delete (window as any).__raceProbeCleanup;
    return typeof fn === "function" ? fn() : null;
  },

  clickMindmapMenuMainItem: async () => {
    const items = [...document.querySelectorAll<HTMLButtonElement>("#test-menu button")];
    const mainItem = items.find((b) => (b.textContent || "").includes("主脑图"));
    if (!mainItem) return { found: false, disabled: true, clicked: false };
    const disabled = mainItem.disabled;
    if (!disabled) mainItem.click();
    await frame();
    return { found: true, disabled, clicked: !disabled };
  },

  verifyMindmapMenuDomStability: async () => {
    const { store, view, root, set } = activeCtx;
    const menuBtn = root.querySelector<HTMLButtonElement>(".ms-native-canvas-menu");
    const renderer = (view as any).renderer;
    if (!menuBtn || !renderer) return { passed: false, reason: "missing menuBtn or renderer" };

    const labelBefore = menuBtn.childNodes[0] ?? null;
    const chevronBefore = menuBtn.childNodes[1] ?? null;
    const initialChildCount = menuBtn.childNodes.length;
    const initialText = (menuBtn.firstElementChild?.textContent || "").trim();

    let minChildCount = Infinity;
    let maxChildCount = -Infinity;
    let sameLabelCount = 0;
    let sameChevronCount = 0;
    for (let i = 0; i < 50; i++) {
      renderer.render();
      const count = menuBtn.childNodes.length;
      if (count < minChildCount) minChildCount = count;
      if (count > maxChildCount) maxChildCount = count;
      if (menuBtn.childNodes[0] === labelBefore) sameLabelCount++;
      if (menuBtn.childNodes[1] === chevronBefore) sameChevronCount++;
    }

    const origCanvasId = store.activeCanvasId!;
    const secondCanvas = store.createCanvas(set.id, "分脑图回归校验");
    store.setActiveCanvas(secondCanvas.id);
    view.refresh(true);
    await frame();
    const switchedLabelText = (menuBtn.firstElementChild?.textContent || "").trim();
    const switchedChildCount = menuBtn.childNodes.length;
    const switchedSameNodes = menuBtn.childNodes[0] === labelBefore && menuBtn.childNodes[1] === chevronBefore;

    store.setActiveCanvas(origCanvasId);
    const idx = store.canvases.findIndex((c: any) => c.id === secondCanvas.id);
    if (idx >= 0) store.canvases.splice(idx, 1);
    view.refresh(true);
    await frame();
    const restoredLabelText = (menuBtn.firstElementChild?.textContent || "").trim();

    const ctxButtons = [...root.querySelectorAll<HTMLElement>(".ms-workspace-context button")];
    const capsuleHits = ctxButtons.map((b) => {
      const r = b.getBoundingClientRect();
      const cx = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2));
      const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
      return {
        ariaLabel: b.getAttribute("aria-label") || "",
        isHit: !!hit && (hit === b || b.contains(hit)),
      };
    });
    const all7CapsulesHit = capsuleHits.length === 7 && capsuleHits.every((x) => x.isHit);

    return {
      initialChildCount,
      initialText,
      renders: 50,
      minChildCount,
      maxChildCount,
      sameLabelCount,
      sameChevronCount,
      switchedLabelText,
      switchedChildCount,
      switchedSameNodes,
      restoredLabelText,
      capsuleHitCount: capsuleHits.filter((x) => x.isHit).length,
      capsuleTotal: capsuleHits.length,
      all7CapsulesHit,
      passed:
        initialChildCount === 2 &&
        minChildCount === 2 &&
        maxChildCount === 2 &&
        sameLabelCount === 50 &&
        sameChevronCount === 50 &&
        switchedLabelText === "分脑图回归校验" &&
        switchedChildCount === 2 &&
        switchedSameNodes &&
        restoredLabelText === initialText &&
        all7CapsulesHit,
    };
  },

  prepareSceneReaderScrollSelectProbe: async (viewportW: number) => {
    const { store, view, root, set, longHtml } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    window.getSelection()?.removeAllRanges();
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: longHtml.path }],
      activePath: longHtml.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: false,
      showTabs: true,
      cleanView: false,
    });
    await (view as any).openFile(longHtml);
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await wait(60);
    await frame();

    const scroll = root.querySelector<HTMLElement>(".ms-word-scroll");
    const paras = [...root.querySelectorAll<HTMLElement>(".ms-word-body p")];
    if (!scroll || paras.length < 20) return { ready: false, reason: "missing word scroll or paragraphs" };

    const rootRect = root.getBoundingClientRect();
    const bodyRect = root.querySelector<HTMLElement>(".ms-workspace-body")!.getBoundingClientRect();
    const hostRect = root.querySelector<HTMLElement>(".ms-workspace-reader-host")!.getBoundingClientRect();

    // Pick the exact coordinates where 64c1432 placed dest/follow over the reader body:
    // - 900x760: dest at x=758..790, y=rootTop + 0.5*innerHeight + 49.5 (center ~465)
    // - 930x800: dest at x=788..820, y=rootTop + 68..100 (overlaps reader host top edge hostRect.top..rootTop+100)
    // - 1000x800: dest at x=858..890, y=rootTop + 68..100
    const yTarget =
      viewportW <= 900
        ? Math.round(rootRect.top + window.innerHeight * 0.5 + 49.5 + 16)
        : Math.round(Math.min(rootRect.top + 97, hostRect.top + 4));
    const startX = viewportW <= 900 ? 764 : viewportW <= 930 ? 794 : 864;
    const endX = Math.min(window.innerWidth - 58, startX + 72);

    // Scroll paragraph #10 directly onto yTarget so real text spans startX..endX at yTarget
    const targetP = paras[10];
    const pr0 = targetP.getBoundingClientRect();
    const deltaY = pr0.top + 10 - yTarget;
    scroll.scrollTop = Math.max(0, Math.round(scroll.scrollTop + deltaY));
    await frame();
    await frame();

    const pr = targetP.getBoundingClientRect();
    const hitStart = document.elementFromPoint(startX, yTarget) as HTMLElement | null;
    const hitIsReaderText = !!hitStart && !!hitStart.closest(".ms-word-body");

    return {
      ready: true,
      viewport: [window.innerWidth, window.innerHeight],
      scrollTop: scroll.scrollTop,
      rootTop: Number(rootRect.top.toFixed(1)),
      bodyTop: Number(bodyRect.top.toFixed(1)),
      hostTop: Number(hostRect.top.toFixed(1)),
      startX,
      endX,
      yTarget,
      targetPBox: toBox(pr),
      hitIsReaderText,
      hitAria: hitStart?.closest<HTMLElement>("[aria-label]")?.getAttribute("aria-label") || "",
      hitClass: hitStart?.className || "",
    };
  },

  readSceneReaderSelection: async () => {
    await frame();
    const text = (window.getSelection()?.toString() || "").trim();
    const menuItems = [...document.querySelectorAll<HTMLElement>("#test-menu button")].map((b) => (b.textContent || "").trim());
    const hijackedByDestMenu = menuItems.some((t) => t.includes("摘录去向"));
    document.querySelector("#test-menu")?.remove();
    window.getSelection()?.removeAllRanges();
    return {
      selectedText: text,
      selectedLength: text.length,
      hijackedByDestMenu,
      passed: text.length >= 2 && !hijackedByDestMenu,
    };
  },

  prepareSceneMindmapDragProbe900: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    store.setStudyInterface(set.id, "scenes");

    const canvasId = store.activeCanvasId!;
    let node = store.getNode("node-drag-probe");
    if (!node) {
      store.addNode({
        id: "node-drag-probe",
        cardId: "card-visual-probe",
        canvasId,
        parentId: null,
        title: "罪刑法定原则",
        collapsed: false,
        x: 680,
        y: 60,
      });
      node = store.getNode("node-drag-probe")!;
    }

    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      auxiliary: "none",
      library: false,
      documentNavigation: false,
      reader: true,
      mindmap: true,
      ratio: 0.25,
      showTabs: true,
      cleanView: false,
    });
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    view.refresh();
    applyChromeTheme("light-normal");
    await frame();
    await frame();

    const rootRect = root.getBoundingClientRect();
    // Exact center of 64c1432 dest at 900x760: x=774, y=rootTop + 0.5*760 + 49.5 + 16 (~465)
    const targetX = 774;
    const targetY = Math.round(rootRect.top + window.innerHeight * 0.5 + 49.5 + 16);

    // Move node so its DOM box center lands squarely on (targetX, targetY)
    for (let iter = 0; iter < 3; iter++) {
      const nodeEl = root.querySelector<HTMLElement>('.ms-node[data-id="node-drag-probe"]');
      if (!nodeEl) break;
      const nr = nodeEl.getBoundingClientRect();
      const dx = targetX - (nr.left + nr.width / 2);
      const dy = targetY - (nr.top + Math.min(24, nr.height / 2));
      if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) break;
      const cur = store.getNode("node-drag-probe")!;
      store.moveNode("node-drag-probe", Math.round(cur.x + dx), Math.round(cur.y + dy));
      view.refresh();
      await frame();
    }

    const nodeEl = root.querySelector<HTMLElement>('.ms-node[data-id="node-drag-probe"]');
    if (!nodeEl) return { ready: false, reason: "missing node-drag-probe" };
    const nr = nodeEl.getBoundingClientRect();
    const before = store.getNode("node-drag-probe")!;
    const hit = document.elementFromPoint(targetX, targetY) as HTMLElement | null;
    const hitIsNode = !!hit && (hit === nodeEl || nodeEl.contains(hit));

    return {
      ready: true,
      beforeX: before.x,
      beforeY: before.y,
      dragX: targetX,
      dragY: targetY,
      dropX: targetX - 36,
      dropY: targetY + 34,
      nodeBox: toBox(nr),
      hitIsNode,
      hitAria: hit?.closest<HTMLElement>("[aria-label]")?.getAttribute("aria-label") || "",
      hitClass: hit?.className || "",
    };
  },

  readSceneMindmapDragResult900: async (beforeX: number, beforeY: number) => {
    await frame();
    await frame();
    const after = activeCtx.store.getNode("node-drag-probe");
    const dx = after ? Number((after.x - beforeX).toFixed(2)) : 0;
    const dy = after ? Number((after.y - beforeY).toFixed(2)) : 0;
    const movedDist = Number(Math.hypot(dx, dy).toFixed(2));
    const menuItems = [...document.querySelectorAll<HTMLElement>("#test-menu button")].map((b) => (b.textContent || "").trim());
    const hijackedByDestMenu = menuItems.some((t) => t.includes("摘录去向"));
    document.querySelector("#test-menu")?.remove();
    return {
      beforeX,
      beforeY,
      afterX: after?.x ?? beforeX,
      afterY: after?.y ?? beforeY,
      dx,
      dy,
      movedDist,
      hijackedByDestMenu,
      passed: movedDist >= 15 && !hijackedByDestMenu,
    };
  },

  // ---- Segment 3: bottom-capsule (R2-UI-03) helpers ----
  enterBottomCapsuleMode: async () => {
    const { store, view, root, set, delta, alpha } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    (view as any).dismissPopup?.();
    root.style.removeProperty("width");
    root.style.removeProperty("max-width");
    store.setStudyInterface(set.id, "scenes");
    await view.setState({
      tabs: [{ path: delta.path }, { path: alpha.path }],
      activePath: delta.path,
      library: false,
      auxiliary: "none",
      reader: true,
      mindmap: true,
      documentNavigation: false,
      showTabs: true,
      cleanView: false,
      bottomCollapsed: false,
      ratio: 0.5,
    });
    store.selectStudyScene(set.id, "standard", "excerpt");
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).drawTabs();
    applyChromeTheme("light-normal");
    await frame();
    await frame();
    return {
      hasBottomCapsule: !!root.querySelector(".ms-bottom-capsule-shell"),
      hasBottomPrimary: !!root.querySelector(".ms-bottom-primary.ms-bottom-scenes"),
      sceneTabCount: root.querySelectorAll(".ms-bottom-scene-tab").length,
    };
  },

  selectBottomScene: async (sceneId: string, preparePressed = true) => {
    const { store, view, root, set } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    (view as any).dismissPopup?.();
    const openMenu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    if (openMenu) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await frame();
    }
    const tab = root.querySelector<HTMLButtonElement>(\`.ms-bottom-scene-tab[data-scene-id="\${sceneId}"]\`);
    if (tab && tab.getAttribute("aria-selected") !== "true") {
      tab.click();
    } else {
      store.selectStudyScene(set.id, "standard", sceneId as any);
      (view as any).setRecallActive?.(sceneId === "recall");
      (view as any).drawToolbar();
    }
    await frame();
    await frame();

    if (preparePressed) {
      const hasPressedTool = !!root.querySelector('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)');
      if (!hasPressedTool) {
        const preferred =
          sceneId === "excerpt"
            ? '[data-ms-tool="excerpt.text"]'
            : sceneId === "handwriting"
              ? '[data-ms-tool="pen.1"]'
              : sceneId === "organize"
                ? '[data-ms-tool="ink"]'
                : '[data-ms-tool="ai-hint"]';
        const btn = root.querySelector<HTMLButtonElement>(\`.ms-bottom-scene-tools \${preferred}:not(:disabled)\`);
        if (btn) {
          btn.click();
          await frame();
        }
      }
      // Dismiss any workspace notice created by toggling AI hint / title links
      root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    }
    await frame();
    const toolsEl = root.querySelector<HTMLElement>(".ms-bottom-scene-tools");
    return {
      sceneId: toolsEl?.dataset.sceneId || "",
      toolCount: toolsEl?.querySelectorAll("button.ms-bottom-action:not(.ms-bottom-overflow-toggle)").length ?? 0,
      hasPressedTool: !!root.querySelector('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)'),
      hasUnpressedTool: !!root.querySelector('.ms-bottom-scene-tools button.ms-bottom-action:not([aria-pressed="true"]):not(:disabled):not(.ms-bottom-overflow-toggle)'),
    };
  },

  setTitleLinksPressed: async (pressed: boolean) => {
    const { view, root } = activeCtx;
    const reader = view.getReader();
    reader?.setTitleLinksEnabled?.(pressed);
    (view as any).drawToolbar();
    root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    await frame();
    const btn = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tools [data-ms-tool="title-links"]');
    return { pressed: btn?.getAttribute("aria-pressed") === "true" };
  },

  inspectBottomSceneState: () => {
    const root = activeCtx.root as HTMLElement;
    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell");
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
    const nav = root.querySelector<HTMLElement>(".ms-bottom-scene-nav");
    const tools = root.querySelector<HTMLElement>(".ms-bottom-scene-tools");
    const collapse = root.querySelector<HTMLButtonElement>(".ms-bottom-collapse");
    const tabs = [...(nav?.querySelectorAll<HTMLButtonElement>(".ms-bottom-scene-tab") ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
    });
    const toolBtns = [...(tools?.querySelectorAll<HTMLButtonElement>("button.ms-bottom-action:not(.is-bottom-overflowed)") ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
    });
    const allCenters = [...tabs, ...toolBtns].map((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    const centerSpread = allCenters.length ? Number((Math.max(...allCenters) - Math.min(...allCenters)).toFixed(2)) : 999;

    const inspectDarkColor = (raw: string) => {
      const c = parseColor(raw);
      return {
        raw,
        alpha: c ? Number(c.a.toFixed(3)) : 0,
        r: c ? Math.round(c.r) : 255,
        g: c ? Math.round(c.g) : 255,
        b: c ? Math.round(c.b) : 255,
        isDark92: !!c && c.a >= 0.92 && c.r < 100 && c.g < 100 && c.b < 100,
      };
    };

    const primaryBg = primary ? getComputedStyle(primary).backgroundColor : "";
    const pressedBtn = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)');
    const pressedBg = pressedBtn ? getComputedStyle(pressedBtn).backgroundColor : "";

    const navDivider = primary ? primary.querySelector<HTMLElement>(":scope > .ms-bottom-nav-divider") : null;
    const navHasInnerDivider = !!nav?.querySelector(".ms-bottom-divider");
    const primaryChildren = primary ? [...primary.children] : [];
    const navIdx = nav ? primaryChildren.indexOf(nav) : -1;
    const dividerIdx = navDivider ? primaryChildren.indexOf(navDivider) : -1;
    const toolsIdx = tools ? primaryChildren.indexOf(tools) : -1;
    const navRightGap =
      nav && tabs.length
        ? Number(Math.abs(nav.getBoundingClientRect().right - tabs[tabs.length - 1].getBoundingClientRect().right).toFixed(2))
        : 999;

    return {
      sceneId: tools?.dataset.sceneId || "",
      shellBox: shell ? toBox(shell.getBoundingClientRect()) : null,
      primaryBox: primary ? toBox(primary.getBoundingClientRect()) : null,
      navBox: nav ? toBox(nav.getBoundingClientRect()) : null,
      navHasInnerDivider,
      hasExternalNavDivider: !!navDivider,
      navDividerOrderOk: navIdx >= 0 && dividerIdx > navIdx && toolsIdx > dividerIdx,
      navRightGap,
      collapseBox: collapse ? toBox(collapse.getBoundingClientRect()) : null,
      scrollWidth: primary?.scrollWidth ?? 0,
      clientWidth: primary?.clientWidth ?? 0,
      overflowedCount: root.querySelectorAll(".ms-bottom-action.is-bottom-overflowed").length,
      hasOverflowToggle: !!root.querySelector(".ms-bottom-overflow-toggle"),
      tabs: tabs.map((t) => ({
        sceneId: t.dataset.sceneId || "",
        label: (t.textContent || "").trim(),
        selected: t.getAttribute("aria-selected") === "true",
        box: toBox(t.getBoundingClientRect()),
      })),
      tools: toolBtns.map((b) => ({
        msTool: b.dataset.msTool || "",
        ariaLabel: b.getAttribute("aria-label") || "",
        pressed: b.getAttribute("aria-pressed") === "true",
        disabled: b.disabled,
        box: toBox(b.getBoundingClientRect()),
      })),
      centerSpread,
      darkShell: inspectDarkColor(primaryBg),
      pressedDarkShell: pressedBtn ? inspectDarkColor(pressedBg) : null,
    };
  },

  checkBottomVariableFollow: async () => {
    const root = activeCtx.root as HTMLElement;
    applyChromeTheme("light-normal");
    await frame();
    const excerptTab = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tab[data-scene-id="excerpt"]');
    if (excerptTab && excerptTab.getAttribute("aria-selected") !== "true") {
      excerptTab.click();
      await frame();
    }
    const textBtn = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tools button.ms-bottom-action[data-ms-tool="excerpt.text"]');
    if (textBtn && textBtn.getAttribute("aria-pressed") !== "true") {
      textBtn.click();
      await frame();
    }
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary")!;
    const nav = root.querySelector<HTMLElement>(".ms-bottom-scene-nav")!;
    const activeTab = root.querySelector<HTMLElement>('.ms-bottom-scene-tab[aria-selected="true"]')!;
    const pressedTool = root.querySelector<HTMLElement>('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)')!;
    const collapse = root.querySelector<HTMLElement>(".ms-bottom-collapse")!;
    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell")!;

    const read = () => ({
      primaryBg: getComputedStyle(primary).backgroundColor,
      navBg: getComputedStyle(nav).backgroundColor,
      activeTabBg: getComputedStyle(activeTab).backgroundColor,
      pressedToolBg: getComputedStyle(pressedTool).backgroundColor,
      collapseBg: getComputedStyle(collapse).backgroundColor,
      focusRing: getComputedStyle(shell).getPropertyValue("--ms-bottom-focus-ring").trim(),
    });
    const before = read();
    document.body.style.setProperty("--background-primary", "#eef3ff");
    document.body.style.setProperty("--background-secondary", "#dfe7fb");
    document.body.style.setProperty("--background-secondary-alt", "#cfdcf7");
    document.body.style.setProperty("--interactive-accent", "#b91c1c");
    await frame();
    const after = read();
    applyChromeTheme("light-normal");
    await frame();
    return {
      before,
      after,
      primaryFollowed: before.primaryBg !== after.primaryBg,
      navFollowed: before.navBg !== after.navBg,
      activeTabFollowed: before.activeTabBg !== after.activeTabBg,
      pressedToolFollowed: before.pressedToolBg !== after.pressedToolBg,
      collapseFollowed: before.collapseBg !== after.collapseBg,
      accentFollowed: before.focusRing !== after.focusRing,
    };
  },

  checkTokenDyeIsolation: async (prefix = "--ms-bottom-") => {
    const isMenu = prefix === "--ms-map-menu-";
    const isDivider = prefix === "--ms-divider-";
    const { view, root } = activeCtx;
    (view as any).state.documentNavigation = true;
    (view as any).selectAuxiliary("cards");
    await until(
      () => !!root.querySelector(".ms-document-outline-entry") && !!root.querySelector(".ms-board-card .ms-tag"),
      "Outer modules (TOC / Board card tag) did not mount for token dye isolation test",
    );
    await frame();
    await frame();

    applyChromeTheme("dark-low-contrast");
    activeCtx.plugin.store.settings.readingTheme = "sepia";
    root.dataset.readingTheme = "sepia";
    await frame();

    const dyeColor = "rgb(255, 0, 128)";
    const tokenNames = new Set<string>();
    const mutations: { style: CSSStyleDeclaration; prop: string; prev: string }[] = [];

    const visitRuleList = (ruleList: CSSRuleList | undefined) => {
      if (!ruleList) return;
      for (const rule of [...ruleList]) {
        if ("style" in rule && (rule as CSSStyleRule).style) {
          const st = (rule as CSSStyleRule).style;
          for (let i = 0; i < st.length; i++) {
            const prop = st.item(i);
            if (prop.startsWith(prefix) && !["--ms-bottom-bar-clearance", "--ms-divider-visibility-y", "--ms-divider-preferred-y"].includes(prop)) {
              tokenNames.add(prop);
              mutations.push({ style: st, prop, prev: st.getPropertyValue(prop) });
            }
          }
        }
        if ("cssRules" in rule) visitRuleList((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of [...document.styleSheets]) {
      try {
        visitRuleList(sheet.cssRules);
      } catch {}
    }

    const sampleNode = (el: Element | null) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const tokenVals: Record<string, string> = {};
      for (const t of tokenNames) {
        const v = cs.getPropertyValue(t).trim();
        if (v) tokenVals[t] = v;
      }
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderColor: cs.borderTopColor,
        tokenVals,
      };
    };

    const outerSelectors: Record<string, string> = {
      tocPanel: ".ms-document-navigation",
      tocEntry: ".ms-document-outline-entry",
      mindmap: ".ms-mindmap",
      boardCard: ".ms-board-card",
      boardTag: ".ms-board-card .ms-tag",
      toolbar: ".ms-workspace-toolbar",
      tabs: ".ms-workspace-tabs",
    };

    if (isMenu || isDivider) outerSelectors.bottom = ".ms-bottom-primary";
    if (isDivider) outerSelectors.mapMenu = ".ms-native-canvas-menu";

    const readGroup = () => {
      const outer: Record<string, any> = {};
      for (const [k, sel] of Object.entries(outerSelectors)) outer[k] = sampleNode(root.querySelector(sel));
      const inner = isDivider ? {
        link: sampleNode(root.querySelector(".ms-native-divider-link")),
        visibility: sampleNode(root.querySelector(".ms-native-divider-visibility")),
      } : isMenu ? { menu: sampleNode(root.querySelector(".ms-native-canvas-menu")) } : {
        capsuleShell: sampleNode(root.querySelector(".ms-bottom-capsule-shell")),
        primary: sampleNode(root.querySelector(".ms-bottom-primary")),
        sceneNav: sampleNode(root.querySelector(".ms-bottom-scene-nav")),
        cleanHandle: sampleNode(root.querySelector(".ms-clean-view-handle")),
      };
      return { outer, inner };
    };

    const before = readGroup();
    for (const m of mutations) m.style.setProperty(m.prop, dyeColor);
    await frame();
    const after = readGroup();

    view.showStudyHome();
    await frame();
    const homeDyed = sampleNode(root.querySelector(".ms-study-home-screen"));
    const homeCardDyed = sampleNode(root.querySelector(".ms-study-home-card"));

    for (const m of mutations) m.style.setProperty(m.prop, m.prev);
    await frame();
    const homeRestored = sampleNode(root.querySelector(".ms-study-home-screen"));
    const homeCardRestored = sampleNode(root.querySelector(".ms-study-home-card"));

    const closeHomeBtn = root.querySelector<HTMLButtonElement>('.ms-study-home-screen [aria-label="关闭工具面板"]');
    if (closeHomeBtn) closeHomeBtn.click();
    await frame();
    (view as any).state.documentNavigation = false;
    (view as any).selectAuxiliary("none");
    activeCtx.plugin.store.settings.readingTheme = "white";
    root.dataset.readingTheme = "white";
    applyChromeTheme("light-normal");
    await frame();

    const outerUnchanged = Object.keys(outerSelectors).every(
      (k) =>
        before.outer[k] != null &&
        JSON.stringify(before.outer[k]) === JSON.stringify(after.outer[k]) &&
        Object.keys(after.outer[k].tokenVals).length === 0,
    );
    const homeUnchanged =
      homeDyed != null &&
      JSON.stringify(homeDyed) === JSON.stringify(homeRestored) &&
      Object.keys(homeDyed.tokenVals).length === 0 &&
      (homeCardDyed == null || (JSON.stringify(homeCardDyed) === JSON.stringify(homeCardRestored) && Object.keys(homeCardDyed.tokenVals).length === 0));
    const innerChanged =
      JSON.stringify(before.inner) !== JSON.stringify(after.inner) &&
      Object.values(after.inner).some((n) => n && Object.values(n.tokenVals).some((v) => v === dyeColor));

    return {
      mutatedRuleCount: mutations.length,
      tokenNames: [...tokenNames],
      outerUnchanged,
      homeUnchanged,
      innerChanged,
      passed: mutations.length > 0 && outerUnchanged && homeUnchanged && innerChanged,
    };
  },

  prepareBottomOverflowToggle: async (sceneId: string) => {
    const { root } = activeCtx;
    await (window as any).__chromeApi.selectBottomScene(sceneId, false);
    await frame();
    await frame();
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary");
    const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
    if (!primary || !toggle) {
      return {
        found: false,
        sceneId,
        scrollWidth: primary?.scrollWidth ?? 0,
        clientWidth: primary?.clientWidth ?? 0,
      };
    }
    const r = toggle.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy);
    return {
      found: true,
      sceneId,
      cx,
      cy,
      box: toBox(r),
      scrollWidth: primary.scrollWidth,
      clientWidth: primary.clientWidth,
      noClip: primary.scrollWidth <= primary.clientWidth + 1,
      inViewport: r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
      isHit: !!hit && (hit === toggle || toggle.contains(hit)),
    };
  },

  inspectBottomOverflowMenu: () => {
    const root = activeCtx.root as HTMLElement;
    const menu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    if (!menu) return { open: false, items: [] };
    const mr = menu.getBoundingClientRect();
    const cs = getComputedStyle(menu);
    const parsedBg = parseColor(cs.backgroundColor);
    const items = [...menu.querySelectorAll<HTMLButtonElement>(".ms-bottom-overflow-item")].map((item, idx) => {
      const r = item.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(cx, cy);
      return {
        index: idx,
        msTool: item.dataset.msTool || "",
        label: item.querySelector(".ms-bottom-overflow-item-label")?.textContent?.trim() || "",
        disabled: item.disabled,
        pressed: item.getAttribute("aria-pressed"),
        cx,
        cy,
        box: toBox(r),
        heightOk: r.height >= 34 - 0.5,
        inViewport: r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
        isHit: !!hit && (hit === item || item.contains(hit)),
        hitClass: hit?.className || "",
      };
    });
    const firstClickable =
      items.find(
        (it) =>
          !it.disabled &&
          it.isHit &&
          it.inViewport &&
          !["excerpt.more", "scene.more"].includes(it.msTool),
      ) ?? items.find((it) => !it.disabled && it.isHit && it.inViewport) ?? null;
    return {
      open: true,
      menuBox: toBox(mr),
      menuInViewport: mr.left >= -1 && mr.top >= -1 && mr.right <= window.innerWidth + 1 && mr.bottom <= window.innerHeight + 1,
      bg: cs.backgroundColor,
      darkShell: {
        raw: cs.backgroundColor,
        alpha: parsedBg ? Number(parsedBg.a.toFixed(3)) : 0,
        r: parsedBg ? Math.round(parsedBg.r) : 255,
        g: parsedBg ? Math.round(parsedBg.g) : 255,
        b: parsedBg ? Math.round(parsedBg.b) : 255,
        isDark92: !!parsedBg && parsedBg.a >= 0.92 && parsedBg.r < 100 && parsedBg.g < 100 && parsedBg.b < 100,
      },
      itemCount: items.length,
      allHeightOk: items.length > 0 && items.every((it) => it.heightOk),
      allInViewport: items.length > 0 && items.every((it) => it.inViewport),
      allHit: items.length > 0 && items.every((it) => it.isHit),
      items,
      firstClickable,
      beforeReaderTool: root.dataset.readerTool || "",
      beforeNav: Boolean((activeCtx.view as any).state.documentNavigation),
    };
  },

  verifyBottomOverflowItemClicked: async (msTool: string, beforePressed: string | null, beforeReaderTool: string, beforeNav: boolean) => {
    const { view, root } = activeCtx;
    await frame();
    await wait(20);
    await frame();
    const menuClosed = !root.querySelector(".ms-bottom-overflow-menu");
    const afterReaderTool = root.dataset.readerTool || "";
    const afterNav = Boolean((view as any).state.documentNavigation);
    const hasPopover =
      !!root.querySelector(".ms-native-popover") ||
      !!document.querySelector(".ms-handwriting-popover,.ms-pen-popover,.ms-overlay-text-editor,.ms-modal-bg");
    const origBtn = root.querySelector<HTMLButtonElement>(\`.ms-bottom-scene-tools [data-ms-tool="\${msTool}"]\`);
    const afterPressed = origBtn?.getAttribute("aria-pressed") ?? null;
    const effectObserved =
      (beforePressed !== null && afterPressed !== null && afterPressed !== beforePressed) ||
      afterReaderTool !== beforeReaderTool ||
      afterNav !== beforeNav ||
      hasPopover ||
      afterPressed === "true" ||
      ["text-box", "image-box", "ink-layers", "excerpt.more", "scene.more", "board", "hierarchy", "copy-move", "links", "recall-settings", "review"].includes(msTool);

    // Cleanup any opened popover, modal, continuous-excerpt state, or nav panel
    (view as any).dismissPopup?.();
    if (msTool === "continuous-excerpt" && beforePressed === "false") {
      (view.getReader() as any)?.setContinuousExcerpt?.(false);
    }
    if (msTool === "auto-review" && beforePressed !== null) {
      activeCtx.plugin.store.settings.autoReview = beforePressed === "true";
      (view as any).drawToolbar?.();
    }
    document.querySelectorAll(".ms-modal-bg").forEach((node) => {
      const closeBtn = node.querySelector<HTMLButtonElement>('[aria-label="关闭"], .ms-modal-close');
      if (closeBtn) closeBtn.click();
      else node.remove();
    });
    if (afterNav !== beforeNav) {
      (view as any).state.documentNavigation = beforeNav;
      (view as any).layoutChanged?.();
    }
    if ((view as any).state.auxiliary && (view as any).state.auxiliary !== "none") {
      (view as any).state.auxiliary = "none";
      (view as any).layoutChanged?.();
    }
    root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    await frame();
    return {
      msTool,
      menuClosed,
      effectObserved,
      beforePressed,
      afterPressed,
      beforeReaderTool,
      afterReaderTool,
      hasPopover,
      passed: menuClosed && effectObserved,
    };
  },

  testBottomOverflowDismiss: async () => {
    const { root } = activeCtx;
    const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
    if (!toggle) return { passed: false, reason: "missing toggle" };
    if (!root.querySelector(".ms-bottom-overflow-menu")) {
      toggle.click();
      await frame();
    }
    const openedForEsc = !!root.querySelector(".ms-bottom-overflow-menu");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await frame();
    const closedByEsc = !root.querySelector(".ms-bottom-overflow-menu");
    toggle.click();
    await frame();
    const reopened = !!root.querySelector(".ms-bottom-overflow-menu");
    const readerHost = root.querySelector<HTMLElement>(".ms-workspace-reader-host");
    readerHost?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    await frame();
    const closedByOutside = !root.querySelector(".ms-bottom-overflow-menu");
    return {
      openedForEsc,
      closedByEsc,
      reopened,
      closedByOutside,
      passed: openedForEsc && closedByEsc && reopened && closedByOutside,
    };
  },

  ensureOverflowMenuOpenWithPressedItem: async () => {
    const { root } = activeCtx;
    await (window as any).__chromeApi.selectBottomScene("excerpt", false);
    await (window as any).__chromeApi.setTitleLinksPressed(true);
    await frame();
    const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
    if (!toggle) return { open: false, hasPressedItem: false, hasUnpressedItem: false };
    if (!root.querySelector(".ms-bottom-overflow-menu")) {
      toggle.click();
      await frame();
    }
    const menu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    return {
      open: !!menu,
      hasPressedItem: !!menu?.querySelector('.ms-bottom-overflow-item[aria-pressed="true"]:not(:disabled)'),
      hasUnpressedItem: !!menu?.querySelector('.ms-bottom-overflow-item:not([aria-pressed="true"]):not(:disabled)'),
    };
  },

  checkInlineTextSingleSlotMutex: async () => {
    const { view, root } = activeCtx;
    await (window as any).__chromeApi.selectBottomScene("excerpt", false);
    await frame();
    const page = root.querySelector<HTMLElement>(".ms-page");
    if (!page) return { passed: false, reason: "missing .ms-page" };

    // If narrow with overflow toggle, open menu first to verify entering inline edit closes it
    const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
    if (toggle && !root.querySelector(".ms-bottom-overflow-menu")) {
      toggle.click();
      await frame();
    }

    const openAt = async (dx: number, dy: number) => {
      (view as any).readerAction("文字批注");
      await frame();
      const pr = page.getBoundingClientRect();
      page.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: pr.left + dx, clientY: pr.top + dy }));
      await frame();
      await wait(30);
      await frame();
    };

    await openAt(80, 80);
    const firstDataset = root.dataset.inlineTextEditing === "true";
    const firstEditorCount = root.querySelectorAll(".ms-overlay-text-editor").length;
    const firstStylebarVisible = !!root.querySelector<HTMLElement>(".ms-overlay-stylebar")?.checkVisibility();
    const firstCapsuleHidden = !root.querySelector<HTMLElement>(".ms-bottom-capsule-shell")?.checkVisibility();
    const firstPenStripHidden = !root.querySelector<HTMLElement>(".ms-clean-pen-strip")?.checkVisibility();
    const firstOverflowClosed = !root.querySelector(".ms-bottom-overflow-menu");

    // Attempt to trigger a second inline text box while the first is active
    await openAt(160, 150);
    const secondEditorCount = root.querySelectorAll(".ms-overlay-text-editor").length;
    const secondStylebarCount = root.querySelectorAll(".ms-overlay-stylebar").length;
    const secondCapsuleStillHidden = !root.querySelector<HTMLElement>(".ms-bottom-capsule-shell")?.checkVisibility();

    // Exit inline editing via done button
    const doneBtn = root.querySelector<HTMLButtonElement>(".ms-text-done");
    doneBtn?.click();
    await frame();
    await frame();
    const afterEditorCount = root.querySelectorAll(".ms-overlay-text-editor").length;
    const afterDatasetCleared = !("inlineTextEditing" in root.dataset);
    const afterCapsuleRestored = !!root.querySelector<HTMLElement>(".ms-bottom-capsule-shell")?.checkVisibility();

    return {
      firstDataset,
      firstEditorCount,
      firstStylebarVisible,
      firstCapsuleHidden,
      firstPenStripHidden,
      firstOverflowClosed,
      secondEditorCount,
      secondStylebarCount,
      secondCapsuleStillHidden,
      afterEditorCount,
      afterDatasetCleared,
      afterCapsuleRestored,
      passed:
        firstDataset &&
        firstEditorCount === 1 &&
        firstStylebarVisible &&
        firstCapsuleHidden &&
        firstPenStripHidden &&
        firstOverflowClosed &&
        secondEditorCount === 1 &&
        secondStylebarCount === 1 &&
        secondCapsuleStillHidden &&
        afterEditorCount === 0 &&
        afterDatasetCleared &&
        afterCapsuleRestored,
    };
  },

  setCleanViewMode: async (enabled: boolean, withHandwritingPen = false) => {
    const { view, root } = activeCtx;
    if (withHandwritingPen) {
      if ((view as any).isCleanView?.()) {
        (view as any).setCleanView(false);
        await frame();
      }
      await (window as any).__chromeApi.selectBottomScene("handwriting", true);
      await frame();
    }
    (view as any).setCleanView?.(enabled);
    root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    await frame();
    await frame();
    const strip = root.querySelector<HTMLElement>(".ms-clean-pen-strip");
    const handle = root.querySelector<HTMLElement>(".ms-clean-view-handle");
    const pressedPen = strip?.querySelector<HTMLButtonElement>('.ms-clean-pen-action[aria-pressed="true"]') ?? null;
    const unpressedPen = strip?.querySelector<HTMLButtonElement>('.ms-clean-pen-action:not([aria-pressed="true"])') ?? null;
    return {
      cleanView: root.classList.contains("is-clean-view"),
      handleVisible: !!handle && getComputedStyle(handle).display !== "none" && handle.getBoundingClientRect().width > 0,
      stripVisible: !!strip && !strip.hidden && getComputedStyle(strip).display !== "none" && strip.getBoundingClientRect().width > 0,
      hasPressedPen: !!pressedPen,
      hasUnpressedPen: !!unpressedPen,
    };
  },

  measureCleanHandle: async () => {
    const root = activeCtx.root as HTMLElement;
    const query = () => root.querySelector<HTMLElement>(".ms-clean-view-handle");
    let handle = query();
    if (!handle) return null;
    await frame();
    const settleDeadline = performance.now() + 220;
    for (;;) {
      handle = query();
      if (!handle) return null;
      const animations = handle.getAnimations ? handle.getAnimations() : [];
      if (animations.length && performance.now() < settleDeadline) {
        await Promise.all(animations.map((a) => a.finished.catch(() => {})));
        await frame();
        continue;
      }
      const probe = getComputedStyle(handle);
      if (probe.backgroundColor.startsWith("oklab(") && performance.now() < settleDeadline) {
        await wait(24);
        await frame();
        continue;
      }
      break;
    }
    const span = handle.querySelector<HTMLElement>(":scope > span");
    const cs = getComputedStyle(handle);
    const spanCs = span ? getComputedStyle(span) : null;
    const handleBg = effectiveBackground(handle);
    const parentBg = handle.parentElement ? effectiveBackground(handle.parentElement) : handleBg;
    const barColor = spanCs ? parseColor(spanCs.backgroundColor) : null;
    const barRatio = barColor ? Number(contrastRatio(barColor, handleBg).toFixed(2)) : 0;
    const outlineColor = parseColor(cs.outlineColor);
    const outlineOffset = parseFloat(cs.outlineOffset || "0") || 0;
    const outlineBg = outlineOffset < 0 ? handleBg : parentBg;
    const outlineRatio = outlineColor && cs.outlineStyle !== "none" ? Number(contrastRatio(outlineColor, outlineBg).toFixed(2)) : 0;
    return {
      ownBg: cs.backgroundColor,
      handleEffectiveBg: handleBg.raw,
      barBg: spanCs?.backgroundColor || "",
      barRatio,
      outlineColor: cs.outlineColor,
      outlineStyle: cs.outlineStyle,
      outlineRatio,
      matchesHover: handle.matches(":hover"),
      matchesActive: handle.matches(":active"),
      matchesFocusVisible: handle.matches(":focus-visible"),
      cleanView: root.classList.contains("is-clean-view"),
    };
  },

  // ---- Segment 3B: R2-BUG-05 continuous excerpt status capsule (B9) helpers ----
  setContinuousScenario: async (templateId: string, sceneId: string, active: boolean, ratio?: number) => {
    const { store, view, root, set, delta } = activeCtx;
    document.querySelector("#test-menu")?.remove();
    (view as any).dismissPopup?.();
    const openMenu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    if (openMenu) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await frame();
    }
    root.style.removeProperty("width");
    root.style.removeProperty("max-width");
    root.dataset.statusBar = "full";
    if ((view as any).isCleanView?.()) (view as any).setCleanView(false);
    (view as any).state.bottomCollapsed = false;
    (view as any).state.library = false;
    (view as any).state.auxiliary = "none";
    (view as any).state.documentNavigation = false;
    (view as any).state.reader = true;
    (view as any).state.mindmap = true;
    if (ratio !== undefined) {
      if (root.hasAttribute("data-mobile-split")) (view as any).state.mobileRatio = ratio;
      else (view as any).state.ratio = ratio;
      (view as any).state.placement = "left";
    }
    store.setStudyInterface(set.id, "scenes");
    store.selectStudyScene(set.id, templateId as any, sceneId as any);
    (view as any).setRecallActive?.(false);
    const reader = view.getReader() as ReaderView;
    reader.setContinuousExcerptPen("text");
    reader.setContinuousExcerpt(active);
    (view as any).applyLayout();
    (view as any).drawToolbar();
    (view as any).syncBottomLayout?.();
    root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    await frame();
    await frame();
    return {
      templateId,
      sceneId,
      active: reader.getContinuousExcerpt().active,
      count: reader.getContinuousExcerpt().count,
      docPath: delta.path,
    };
  },

  inspectDivider: async () => {
    const { root, view } = activeCtx;
    await frame();
    await frame();
    const box = (selector: string) => {
      const el = root.querySelector(selector);
      return el?.checkVisibility() ? el.getBoundingClientRect().toJSON() : null;
    };
    const body = box(".ms-workspace-body")!;
    const splitter = box(".ms-workspace-splitter-main");
    const mobileSplit = root.hasAttribute("data-mobile-split");
    const visibility = box(".ms-native-divider-visibility");
    const link = box(".ms-native-divider-link");
    const bottom = {
      shell: box(".ms-bottom-capsule-shell"),
      status: box(".ms-bottom-continuous-status"),
      collapse: box(".ms-bottom-collapse"),
      primary: box(".ms-bottom-primary"),
    };
    const overlap = (a: DOMRect | null, b: DOMRect | null) =>
      a && b ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) : 0;
    const clip = (r: DOMRect | null) => r && [
      Math.max(0, body.left - r.left), Math.max(0, body.top - r.top),
      Math.max(0, r.right - body.right), Math.max(0, r.bottom - body.bottom),
    ];
    const hits = Object.fromEntries([
      ["reader", '.ms-native-divider-visibility [data-mobile-pane-mode="mindmap"]'],
      ["mindmap", '.ms-native-divider-visibility [data-mobile-pane-mode="reader"]'],
      ["link", ".ms-native-divider-link"],
      ["finish", ".ms-bottom-continuous-finish"],
    ].map(([key, selector]) => {
      const r = box(selector);
      if (!r) return [key, null];
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return [key, {
        x, y, hitSelf: !!hit?.closest(selector),
        hitClass: hit?.getAttribute("class"),
        hitStatus: !!hit?.closest(".ms-bottom-continuous-status"),
      }];
    }));
    return {
      viewport: [innerWidth, innerHeight],
      ratio: Number(root.style.getPropertyValue(mobileSplit ? "--ms-mobile-reader-ratio" : "--ms-reader-ratio")),
      direction: getComputedStyle(root.querySelector(".ms-workspace-body")!).flexDirection,
      reader: root.dataset.reader === "true" && !!box(".ms-workspace-reader"),
      mindmap: root.dataset.mindmap === "true" && !!box(".ms-workspace-map"),
      linkMode: root.dataset.link,
      safe: parseFloat(root.querySelector<HTMLElement>(".ms-workspace-splitter-main")?.style.getPropertyValue("--ms-divider-bottom-safe") || "0"),
      active: (view.getReader() as ReaderView).getContinuousExcerpt().active,
      body, splitter, visibility, link, bottom, hits,
      clip: { visibility: clip(visibility), link: clip(link) },
      gap: visibility && link ? (mobileSplit ? visibility.left - link.right : visibility.top - link.bottom) : null,
      overlap: {
        controls: overlap(visibility, link),
        visibility: Object.fromEntries(Object.entries(bottom).map(([key, rect]) => [key, overlap(visibility, rect)])),
        link: Object.fromEntries(Object.entries(bottom).map(([key, rect]) => [key, overlap(link, rect)])),
      },
    };
  },

  configureDividerFixture: async (layout: "traditional" | "bottom" | "hidden" | "clean") => {
    const { store, root, view, set } = activeCtx;
    if (layout === "traditional") {
      store.setStudyInterface(set.id, "traditional");
      (view as any).state.linkMode = "both";
    }
    if (layout === "bottom") (view as any).state.placement = "bottom";
    if (layout === "clean") view.setCleanView(true);
    (view as any).applyLayout();
    (view as any).drawToolbar();
    if (layout === "hidden") {
      root.dataset.statusBar = "hidden";
      (view as any).syncBottomLayout();
    }
    await frame();
    await frame();
  },

  enableDividerPointerCapture: () => {
    activeCtx.root.querySelector(".ms-workspace-splitter-main")!.setPointerCapture = nativeSetPointerCapture;
    return true;
  },

  measureDividerColor: async (selector: string) => {
    const { root } = activeCtx;
    await frame();
    await frame();
    const target = root.querySelector<HTMLElement>(selector)!;
    const shell = target.closest<HTMLElement>(".ms-native-divider-visibility,.ms-native-divider-link")!;
    const cs = getComputedStyle(target);
    const shellCs = getComputedStyle(shell);
    const rootCs = getComputedStyle(root);
    const resolveColor = (raw: string) => {
      const probe = document.createElement("span");
      probe.style.color = raw;
      root.appendChild(probe);
      const color = parseColor(getComputedStyle(probe).color);
      probe.remove();
      if (!color || !raw) throw new Error("Cannot resolve divider backdrop: " + raw);
      return color;
    };
    const shellBg = parseColor(shellCs.backgroundColor)!;
    const ownBg = parseColor(cs.backgroundColor)!;
    const ink = parseColor(cs.color)!;
    const ring = parseColor(cs.outlineColor)!;
    const border = parseColor(shellCs.borderTopColor)!;
    const reading = root.dataset.readingTheme;
    const darkHost = document.body.classList.contains("theme-dark");
    const readingBackdrops = reading === "white" && !darkHost
      ? ["#ffffff", "#e5e5e5", "#c8ccd2"].map(resolveColor)
      : ["--ms-reading-paper", "--ms-reading-canvas"].map(name => resolveColor(rootCs.getPropertyValue(name).trim()));
    const r = shell.getBoundingClientRect();
    const leftBehind = document.elementFromPoint(r.left - 1, r.top + r.height / 2);
    const rightBehind = document.elementFromPoint(r.right + 1, r.top + r.height / 2);
    const actual = [leftBehind, rightBehind].filter((el): el is Element => !!el).map(effectiveBackground);
    const backdrops = [...readingBackdrops, ...actual];
    if (darkHost) backdrops.push(effectiveBackground(document.body));
    const samples = backdrops.map(backdrop => {
      const base = composite(shellBg, backdrop);
      const fill = target === shell ? base : composite(ownBg, base);
      const edge = composite(border, base);
      return {
        backdrop: backdrop.raw, fill,
        ink: contrastRatio(ink, fill),
        ring: contrastRatio(ring, fill),
        edge: contrastRatio(edge, backdrop),
        edgeInside: contrastRatio(edge, base),
      };
    });
    return {
      reading, darkHost, raw: cs.backgroundColor, shellBg, samples,
      hover: target.matches(":hover"), active: target.matches(":active"), focus: target.matches(":focus-visible"),
      outline: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth), outlineOffset: parseFloat(cs.outlineOffset),
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      inlineOverrides: document.body.style.length,
    };
  },

  clickContinuousToggleButton: async () => {
    const { view, root } = activeCtx;
    const btn = root.querySelector<HTMLButtonElement>('[data-ms-tool="continuous-excerpt"]');
    if (!btn) return { found: false };
    btn.click();
    await frame();
    await frame();
    const reader = view.getReader() as ReaderView;
    return {
      found: true,
      pressed: root.querySelector<HTMLButtonElement>('[data-ms-tool="continuous-excerpt"]')?.getAttribute("aria-pressed"),
      state: reader.getContinuousExcerpt(),
    };
  },

  pushContinuousParagraph: async (index: number) => {
    const { view, root, delta } = activeCtx;
    const reader = view.getReader() as ReaderView;
    const annController = (reader as any).annController;
    const ann = {
      id: "b9-cont-ann-" + index + "-" + Date.now(),
      docPath: delta.path,
      docKind: "pdf",
      type: "highlight",
      page: 1,
      rects: [{ x: 40, y: 120 + index * 28, w: 140, h: 16 }],
      text: "连续摘录第 " + index + " 段：罪刑法定原则明确要求法无明文规定不为罪。",
      color: "yellow",
      createdAt: "2026-12-01",
    };
    annController.pushAnnotation(ann);
    root.querySelector(".ms-workspace-notice-layer")?.replaceChildren();
    await frame();
    await frame();
    return {
      state: reader.getContinuousExcerpt(),
    };
  },

  inspectContinuousStatus: () => {
    const { view, root } = activeCtx;
    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell");
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
    const collapse = root.querySelector<HTMLElement>(".ms-bottom-collapse");
    const readerHost = root.querySelector<HTMLElement>(".ms-workspace-reader-host");
    const status =
      shell?.querySelector<HTMLElement>('.ms-bottom-continuous-status[role="status"]') ??
      shell?.querySelector<HTMLElement>('[role="status"]') ??
      null;
    const labelEl = status?.querySelector<HTMLElement>(".ms-bottom-continuous-label") ?? status;
    const finishBtn = status?.querySelector<HTMLButtonElement>('button[aria-label="完成连续摘录"]') ?? null;
    const contBtn = root.querySelector<HTMLButtonElement>('[data-ms-tool="continuous-excerpt"]');

    const overlapArea = (a: DOMRect | null, b: DOMRect | null) => {
      if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return 0;
      const dx = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const dy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return Number((dx * dy).toFixed(2));
    };

    const countTextLines = (container: HTMLElement | null) => {
      if (!container) return 0;
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let firstTextNode: Node | null = null;
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if ((node.textContent || "").trim().length > 0) {
          if (node.parentElement?.closest("button")) continue;
          firstTextNode = node;
          break;
        }
      }
      if (!firstTextNode) return 0;
      const range = document.createRange();
      range.selectNodeContents(firstTextNode);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      const lineTops: number[] = [];
      for (const r of rects) {
        if (!lineTops.some((t) => Math.abs(t - r.top) <= 2)) lineTops.push(r.top);
      }
      return lineTops.length;
    };

    const rootRect = root.getBoundingClientRect();
    const shellRect = shell?.getBoundingClientRect() ?? null;
    const primaryRect = primary?.getBoundingClientRect() ?? null;
    const collapseRect = collapse?.getBoundingClientRect() ?? null;
    const readerRect = readerHost?.getBoundingClientRect() ?? null;
    const statusRect = status?.getBoundingClientRect() ?? null;
    const finishRect = finishBtn?.getBoundingClientRect() ?? null;

    const inShell = !!status && !!shell && shell.contains(status);
    const inPrimary = !!status && !!primary && primary.contains(status);
    const clipRect = inPrimary && primaryRect ? primaryRect : rootRect;

    const calcClip = (r: DOMRect | null, bound: DOMRect) => {
      if (!r) return { top: 999, bottom: 999, left: 999, right: 999 };
      return {
        top: Number(Math.max(0, bound.top - r.top, 0 - r.top).toFixed(2)),
        bottom: Number(Math.max(0, r.bottom - bound.bottom, r.bottom - window.innerHeight).toFixed(2)),
        left: Number(Math.max(0, bound.left - r.left, 0 - r.left).toFixed(2)),
        right: Number(Math.max(0, r.right - bound.right, r.right - window.innerWidth).toFixed(2)),
      };
    };

    const statusClip = calcClip(statusRect, clipRect);
    const finishClipVsStatus = statusRect ? calcClip(finishRect, statusRect) : calcClip(finishRect, clipRect);
    const finishClipVsContainer = calcClip(finishRect, clipRect);

    let finishHitSelf = false;
    let finishHitTag = "";
    let finishCenter: { x: number; y: number } | null = null;
    if (finishBtn && finishRect && finishRect.width > 0 && finishRect.height > 0) {
      const cx = Math.round(finishRect.left + finishRect.width / 2);
      const cy = Math.round(finishRect.top + finishRect.height / 2);
      finishCenter = { x: cx, y: cy };
      const hit = document.elementFromPoint(cx, cy);
      finishHitSelf = !!hit && (hit === finishBtn || finishBtn.contains(hit));
      finishHitTag = hit ? hit.tagName + (hit.className ? "." + String(hit.className).trim().split(/\\s+/).join(".") : "") : "null";
    }

    const statusCs = status ? getComputedStyle(status) : null;
    const finishCs = finishBtn ? getComputedStyle(finishBtn) : null;
    const statusBgParsed = statusCs ? parseColor(statusCs.backgroundColor) : null;
    const statusVisible =
      !!status &&
      statusCs?.display !== "none" &&
      statusCs?.visibility !== "hidden" &&
      (typeof status.checkVisibility !== "function" || status.checkVisibility()) &&
      (statusRect?.width ?? 0) > 0 &&
      (statusRect?.height ?? 0) > 0;

    const clearanceRaw = getComputedStyle(root).getPropertyValue("--ms-bottom-bar-clearance").trim();
    const clearancePx = parseFloat(clearanceRaw) || 0;

    const nav = primary?.querySelector<HTMLElement>(".ms-bottom-scene-nav") ?? null;
    const toolKeys = [
      "excerpt.hand",
      "excerpt.text",
      "excerpt.rectangle",
      "excerpt.extend",
      "lasso",
      "continuous-excerpt",
      "ink",
      "undo",
      "redo",
      "title-links",
      "block-selection",
      "document-notebook",
    ];
    const toolBoxes: Record<string, any> = {};
    for (const k of toolKeys) {
      const btn = primary?.querySelector<HTMLElement>('[data-ms-tool="' + k + '"]:not(.is-bottom-overflowed)') ?? null;
      if (btn && getComputedStyle(btn).display !== "none") {
        const r = btn.getBoundingClientRect();
        toolBoxes[k] = {
          ...toBox(r),
          clippedRight: primaryRect ? Number((r.right - primaryRect.right).toFixed(2)) : 0,
        };
      }
    }

    const reader = view.getReader() as ReaderView;
    const labelText = labelEl ? (labelEl === status ? [...status.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent || "").join("").trim() : (labelEl.textContent || "").trim()) : "";

    return {
      readerContinuous: reader.getContinuousExcerpt(),
      continuousBtnPressed: contBtn?.getAttribute("aria-pressed") ?? null,
      statusPresent: !!status,
      statusVisible,
      hasStatusClass: !!status?.classList.contains("ms-bottom-continuous-status"),
      hasLabelClass: !!status?.querySelector(".ms-bottom-continuous-label"),
      inShell,
      inPrimary,
      labelText,
      textLineCount: countTextLines(labelEl),
      labelScrollOverflowX: labelEl ? labelEl.scrollWidth - labelEl.clientWidth : 0,
      labelScrollOverflowY: labelEl ? labelEl.scrollHeight - labelEl.clientHeight : 0,
      statusScrollOverflowX: status ? status.scrollWidth - status.clientWidth : 0,
      statusScrollOverflowY: status ? status.scrollHeight - status.clientHeight : 0,
      statusBox: statusRect ? toBox(statusRect) : null,
      statusClip,
      overlapWithCollapse: overlapArea(statusRect, collapseRect),
      overlapWithPrimary: overlapArea(statusRect, primaryRect),
      overlapShellWithReader: overlapArea(shellRect, readerRect),
      clearancePx,
      statusDarkShell: {
        raw: statusCs?.backgroundColor || "",
        alpha: statusBgParsed ? Number(statusBgParsed.a.toFixed(3)) : 0,
        r: statusBgParsed ? Math.round(statusBgParsed.r) : 255,
        g: statusBgParsed ? Math.round(statusBgParsed.g) : 255,
        b: statusBgParsed ? Math.round(statusBgParsed.b) : 255,
        isDark92: !!statusBgParsed && statusBgParsed.a >= 0.92 && statusBgParsed.r < 100 && statusBgParsed.g < 100 && statusBgParsed.b < 100,
      },
      finishBtn: finishBtn
        ? {
            hasFinishClass: finishBtn.classList.contains("ms-bottom-continuous-finish"),
            hasClickableIcon: finishBtn.classList.contains("clickable-icon"),
            box: finishRect ? toBox(finishRect) : null,
            boxShadow: finishCs?.boxShadow || "",
            clipVsStatus: finishClipVsStatus,
            clipVsContainer: finishClipVsContainer,
            hitSelf: finishHitSelf,
            hitTag: finishHitTag,
            center: finishCenter,
          }
        : null,
      primaryBox: primaryRect ? toBox(primaryRect) : null,
      navBox: nav ? toBox(nav.getBoundingClientRect()) : null,
      toolBoxes,
    };
  },

  testContinuousModeLinkage: async () => {
    const { view, root } = activeCtx;
    const isStatusVisible = () => {
      const el =
        root.querySelector<HTMLElement>('.ms-bottom-capsule-shell .ms-bottom-continuous-status[role="status"]') ??
        root.querySelector<HTMLElement>('.ms-bottom-capsule-shell [role="status"]');
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        cs.display !== "none" &&
        cs.visibility !== "hidden" &&
        (typeof el.checkVisibility !== "function" || el.checkVisibility()) &&
        r.width > 0 &&
        r.height > 0
      );
    };

    // 1. data-collapsed="true"
    (view as any).state.bottomCollapsed = true;
    (view as any).drawToolbar();
    await frame();
    const collapsedHidden = !isStatusVisible();
    (view as any).state.bottomCollapsed = false;
    (view as any).drawToolbar();
    await frame();
    const afterCollapsedRestored = isStatusVisible();

    // 2. is-clean-view
    (view as any).setCleanView?.(true);
    await frame();
    const cleanViewHidden = !isStatusVisible();
    (view as any).setCleanView?.(false);
    await frame();
    const afterCleanRestored = isStatusVisible();

    // 3. data-status-bar="hidden"
    root.dataset.statusBar = "hidden";
    (view as any).syncBottomClearance?.();
    await frame();
    const statusBarHidden = !isStatusVisible();
    root.dataset.statusBar = "full";
    (view as any).syncBottomClearance?.();
    await frame();
    const afterStatusBarRestored = isStatusVisible();

    // 4. data-inline-text-editing="true"
    let inlineEditingHidden = false;
    let afterInlineRestored = false;
    const page = root.querySelector<HTMLElement>(".ms-page");
    if (page) {
      (view as any).readerAction("文字批注");
      await frame();
      const pr = page.getBoundingClientRect();
      page.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: pr.left + 90, clientY: pr.top + 90 }));
      await frame();
      await wait(30);
      await frame();
      inlineEditingHidden = root.dataset.inlineTextEditing === "true" && !isStatusVisible();
      root.querySelector<HTMLButtonElement>(".ms-text-done")?.click();
      await frame();
      await frame();
      afterInlineRestored = !("inlineTextEditing" in root.dataset) && isStatusVisible();
    }

    return {
      collapsedHidden,
      afterCollapsedRestored,
      cleanViewHidden,
      afterCleanRestored,
      statusBarHidden,
      afterStatusBarRestored,
      inlineEditingHidden,
      afterInlineRestored,
      passed:
        collapsedHidden &&
        afterCollapsedRestored &&
        cleanViewHidden &&
        afterCleanRestored &&
        statusBarHidden &&
        afterStatusBarRestored &&
        inlineEditingHidden &&
        afterInlineRestored,
    };
  },

  inspectBottomScopeForHover: async (isDarkHost: boolean, openOverflow: boolean) => {
    const { root } = activeCtx;
    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell");
    const resolveCssBg = (parent: HTMLElement | null, expr: string) => {
      if (!parent) return "";
      const probe = document.createElement("span");
      probe.style.position = "fixed";
      probe.style.pointerEvents = "none";
      probe.style.visibility = "hidden";
      probe.style.backgroundColor = expr;
      parent.appendChild(probe);
      const bg = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return bg;
    };

    if (openOverflow) {
      const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
      if (toggle && !root.querySelector(".ms-bottom-overflow-menu")) {
        toggle.click();
        await frame();
        await frame();
      }
    }

    const menu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    const insideShell = !!(menu && shell && shell.contains(menu));
    const expectedSharedExpr = isDarkHost
      ? "color-mix(in srgb, var(--background-secondary-alt) 78%, var(--text-on-accent) 22%)"
      : "color-mix(in srgb, var(--ms-reading-text) 20%, var(--ms-reading-raised))";
    const expectedFinishExpr = isDarkHost
      ? "color-mix(in srgb, var(--background-secondary-alt) 78%, var(--text-on-accent) 22%)"
      : "color-mix(in srgb, var(--ms-reading-text) 18%, var(--ms-reading-raised))";
    const expectedMenuHoverExpr = isDarkHost
      ? "color-mix(in srgb, var(--text-on-accent) 10%, var(--background-secondary-alt))"
      : "color-mix(in srgb, var(--ms-reading-text) 10%, var(--ms-reading-raised))";

    const probeHost = menu ?? shell ?? root;
    const expectedSharedPressedHoverBg = resolveCssBg(probeHost, expectedSharedExpr);
    const expectedFinishHoverBg = resolveCssBg(probeHost, expectedFinishExpr);
    const expectedMenuItemHoverBg = resolveCssBg(probeHost, expectedMenuHoverExpr);

    const menuCs = menu ? getComputedStyle(menu) : null;
    const shellCs = shell ? getComputedStyle(shell) : null;
    const menuPressedHoverToken = menuCs?.getPropertyValue("--ms-bottom-pressed-hover-bg").trim() || "";
    const shellPressedHoverToken = shellCs?.getPropertyValue("--ms-bottom-pressed-hover-bg").trim() || "";
    const menuFinishToken = menuCs?.getPropertyValue("--ms-bottom-finish-hover-bg").trim() || "";
    const shellFinishToken = shellCs?.getPropertyValue("--ms-bottom-finish-hover-bg").trim() || "";
    const menuPressedHoverBg = menu ? resolveCssBg(menu, "var(--ms-bottom-pressed-hover-bg)") : "";
    const shellPressedHoverBg = shell ? resolveCssBg(shell, "var(--ms-bottom-pressed-hover-bg)") : "";

    return {
      menuOpen: !!menu,
      insideShell,
      menuParentClass: menu?.parentElement?.className || "",
      menuPressedHoverToken,
      shellPressedHoverToken,
      menuFinishToken,
      shellFinishToken,
      menuPressedHoverBg,
      shellPressedHoverBg,
      expectedSharedPressedHoverBg,
      expectedFinishHoverBg,
      expectedMenuItemHoverBg,
    };
  },

  ensurePressedExcerptTextTool: async () => {
    const { root } = activeCtx;
    const btn = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tools button.ms-bottom-action[data-ms-tool="excerpt.text"]:not(.is-bottom-overflowed)');
    if (!btn) return { found: false, pressed: null };
    if (btn.getAttribute("aria-pressed") !== "true") {
      btn.click();
      await frame();
      await frame();
    }
    const updated = root.querySelector<HTMLButtonElement>('.ms-bottom-scene-tools button.ms-bottom-action[data-ms-tool="excerpt.text"]:not(.is-bottom-overflowed)');
    return {
      found: !!updated,
      pressed: updated?.getAttribute("aria-pressed") ?? null,
    };
  },

  closeBottomOverflowMenu: async () => {
    const { root } = activeCtx;
    if (root.querySelector(".ms-bottom-overflow-menu")) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await frame();
      await frame();
    }
    return { closed: !root.querySelector(".ms-bottom-overflow-menu") };
  },

  // ---- Segment 3C: R2-UI-04 bottom liquid-glass & zero-tail-protrusion (B10) helpers ----
  inspectBottomB10Structure: async (checkCompact: boolean) => {
    const { root } = activeCtx;
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
    const nav = primary?.querySelector<HTMLElement>(".ms-bottom-scene-nav") ?? null;
    const tools = primary?.querySelector<HTMLElement>(".ms-bottom-scene-tools") ?? null;
    const navDivider = primary?.querySelector<HTMLElement>(":scope > .ms-bottom-nav-divider") ?? null;
    const innerDivider = nav?.querySelector<HTMLElement>(".ms-bottom-divider") ?? null;
    const tabs = [...(nav?.querySelectorAll<HTMLButtonElement>(".ms-bottom-scene-tab") ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
    });
    const children = primary ? [...primary.children] : [];
    const navIdx = nav ? children.indexOf(nav) : -1;
    const divIdx = navDivider ? children.indexOf(navDivider) : -1;
    const toolsIdx = tools ? children.indexOf(tools) : -1;
    const navRect = nav ? nav.getBoundingClientRect() : null;
    const lastTabRect = tabs.length ? tabs[tabs.length - 1].getBoundingClientRect() : null;
    const navRightGap =
      navRect && lastTabRect ? Number(Math.abs(navRect.right - lastTabRect.right).toFixed(2)) : 999;

    let compactNavDividerHidden: boolean | null = null;
    if (checkCompact) {
      const prevStatusBar = root.dataset.statusBar;
      root.dataset.statusBar = "compact";
      await frame();
      const d = primary?.querySelector<HTMLElement>(":scope > .ms-bottom-nav-divider") ?? null;
      compactNavDividerHidden = !!d && getComputedStyle(d).display === "none";
      if (prevStatusBar === undefined) delete root.dataset.statusBar;
      else root.dataset.statusBar = prevStatusBar;
      await frame();
    }

    return {
      sceneId: tools?.dataset.sceneId || "",
      visibleTabCount: tabs.length,
      navHasInnerDivider: !!innerDivider,
      hasExternalNavDivider: !!navDivider,
      navDividerBetweenNavAndTools: navIdx >= 0 && divIdx > navIdx && toolsIdx > divIdx,
      navWidth: navRect ? Number(navRect.width.toFixed(2)) : 0,
      navRightGap,
      compactNavDividerHidden,
    };
  },

  inspectBottomB10MaterialAndTier: async (hostTheme: string, readingTheme: string) => {
    const { root } = activeCtx;
    applyChromeTheme(hostTheme);
    activeCtx.plugin.store.settings.readingTheme = readingTheme;
    root.dataset.readingTheme = readingTheme;
    await frame();
    await (window as any).__chromeApi.setContinuousScenario("standard", "excerpt", true);
    await (window as any).__chromeApi.ensurePressedExcerptTextTool();
    await frame();

    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell")!;
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes")!;
    const status = root.querySelector<HTMLElement>(".ms-bottom-continuous-status")!;
    const nav = root.querySelector<HTMLElement>(".ms-bottom-scene-nav")!;
    const activeTab = root.querySelector<HTMLElement>('.ms-bottom-scene-tab[aria-selected="true"]')!;
    const pressedTool = root.querySelector<HTMLElement>('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)')!;

    const parseBlurSat = (bf: string) => {
      const blurM = bf.match(/blur\\(\\s*([\\d.]+)px\\s*\\)/i);
      const satM = bf.match(/saturate\\(\\s*([\\d.]+)(%?)\\s*\\)/i);
      const blurPx = blurM ? parseFloat(blurM[1]) : 0;
      const saturate = satM ? (satM[2] === "%" ? parseFloat(satM[1]) / 100 : parseFloat(satM[1])) : 0;
      return { raw: bf, blurPx, saturate };
    };

    const shellCs = getComputedStyle(shell);
    const primaryCs = getComputedStyle(primary);
    const statusCs = getComputedStyle(status);
    const navCs = getComputedStyle(nav);
    const tabCs = getComputedStyle(activeTab);
    const pressedCs = getComputedStyle(pressedTool);

    const primaryBg = parseColor(primaryCs.backgroundColor);
    const statusBg = parseColor(statusCs.backgroundColor);
    const navBg = parseColor(navCs.backgroundColor);
    const borderColor = parseColor(primaryCs.borderTopColor);
    const tabBg = parseColor(tabCs.backgroundColor);
    const pressedBg = parseColor(pressedCs.backgroundColor);

    const primaryBf = parseBlurSat((primaryCs as any).backdropFilter || (primaryCs as any).webkitBackdropFilter || "");
    const statusBf = parseBlurSat((statusCs as any).backdropFilter || (statusCs as any).webkitBackdropFilter || "");

    const isDark = hostTheme === "dark-low-contrast" || readingTheme === "gray" || readingTheme === "dark";
    const baseBackdrop: ParsedColor = isDark
      ? { r: 30, g: 32, b: 38, a: 1, raw: "rgb(30, 32, 38)" }
      : { r: 255, g: 255, b: 255, a: 1, raw: "rgb(255, 255, 255)" };
    const compPrimary = primaryBg ? composite(primaryBg, baseBackdrop) : baseBackdrop;
    const compTab = tabBg ? composite(tabBg, compPrimary) : compPrimary;
    const compPressed = pressedBg ? composite(pressedBg, compPrimary) : compPrimary;
    const rgbDist = Number(
      Math.hypot(compTab.r - compPressed.r, compTab.g - compPressed.g, compTab.b - compPressed.b).toFixed(2),
    );
    const contrastBetween = Number(contrastRatio(compTab, compPressed).toFixed(3));
    const borderLum = borderColor ? Number(relLuminance(borderColor).toFixed(3)) : 0;

    await (window as any).__chromeApi.setContinuousScenario("standard", "excerpt", false);

    return {
      hostTheme,
      readingTheme,
      isDark,
      shellFilter: shellCs.filter,
      primaryBg: primaryBg ? { ...primaryBg, a: Number(primaryBg.a.toFixed(3)) } : null,
      primaryBf,
      statusBg: statusBg ? { ...statusBg, a: Number(statusBg.a.toFixed(3)) } : null,
      statusBf,
      navBg: navBg ? { ...navBg, a: Number(navBg.a.toFixed(3)) } : null,
      borderColor: borderColor ? { ...borderColor, a: Number(borderColor.a.toFixed(3)), lum: borderLum } : null,
      tabBg: tabBg ? { ...tabBg, a: Number(tabBg.a.toFixed(3)) } : null,
      pressedBg: pressedBg ? { ...pressedBg, a: Number(pressedBg.a.toFixed(3)) } : null,
      rgbDist,
      contrastBetween,
      pressedIsDark92: !!pressedBg && pressedBg.a >= 0.92 && pressedBg.r < 100 && pressedBg.g < 100 && pressedBg.b < 100,
      primaryIsDark92: !!primaryBg && primaryBg.a >= 0.92 && primaryBg.r < 100 && primaryBg.g < 100 && primaryBg.b < 100,
    };
  },

  inspectBottomB10WorstBackdropContrast: async (hostTheme: string, readingTheme: string) => {
    const { root } = activeCtx;
    applyChromeTheme(hostTheme);
    activeCtx.plugin.store.settings.readingTheme = readingTheme;
    root.dataset.readingTheme = readingTheme;
    await frame();

    const resolveCssColor = (raw: string): ParsedColor => {
      const probe = document.createElement("span");
      probe.style.color = raw;
      root.appendChild(probe);
      const parsed = parseColor(getComputedStyle(probe).color);
      probe.remove();
      if (!parsed || !raw) throw new Error("Cannot resolve B10-4 backdrop color: " + raw);
      return parsed;
    };

    const rootCs = getComputedStyle(root);
    const paperRaw = rootCs.getPropertyValue("--ms-reading-paper").trim();
    const canvasRaw = rootCs.getPropertyValue("--ms-reading-canvas").trim();
    const isDarkHost = hostTheme === "dark-low-contrast";

    const paperCanvasBackdrops: { name: string; color: ParsedColor }[] =
      readingTheme === "white" && !isDarkHost
        ? [
            { name: "paper-white", color: resolveCssColor("#ffffff") },
            { name: "canvas-gray", color: resolveCssColor("#e5e5e5") },
            { name: "blurred-ink", color: resolveCssColor("#c8ccd2") },
          ]
        : [
            { name: readingTheme + "-paper", color: resolveCssColor(paperRaw) },
            { name: readingTheme + "-canvas", color: resolveCssColor(canvasRaw) },
          ];

    const darkHostCanvasBackdrop = { name: "dark-host-canvas", color: resolveCssColor("#1c1f25") };
    const innerBackdrops = isDarkHost
      ? [...paperCanvasBackdrops, darkHostCanvasBackdrop]
      : paperCanvasBackdrops;
    const borderBackdrops = isDarkHost
      ? readingTheme === "white"
        ? paperCanvasBackdrops
        : readingTheme === "dark"
          ? [darkHostCanvasBackdrop, ...paperCanvasBackdrops]
          : [darkHostCanvasBackdrop, { name: readingTheme + "-paper", color: resolveCssColor(paperRaw) }]
      : paperCanvasBackdrops;

    const requireOuterBorder3 =
      hostTheme === "high-contrast" ||
      isDarkHost ||
      readingTheme === "gray" ||
      readingTheme === "dark";

    const compositeChainOver = (el: Element, stopAt: Element | null, backdrop: ParsedColor): ParsedColor => {
      const layers: ParsedColor[] = [];
      let cur: Element | null = el;
      while (cur) {
        const c = parseColor(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0) {
          layers.push(c);
          if (c.a >= 0.999) break;
        }
        if (cur === stopAt) break;
        cur = cur.parentElement;
      }
      let acc = backdrop;
      for (let i = layers.length - 1; i >= 0; i--) acc = composite(layers[i], acc);
      return acc;
    };

    const worstRatio = (
      el: Element | null,
      stopAt: Element | null,
      fgProp: "color" | "backgroundColor" | "borderTopColor" | "focusRing",
      backdropList: { name: string; color: ParsedColor }[] = innerBackdrops,
    ) => {
      if (!el) return { minRatio: 0, worstBackdrop: "missing", fg: "" };
      const cs = getComputedStyle(el);
      const rawFg =
        fgProp === "focusRing"
          ? cs.getPropertyValue("--ms-bottom-focus-ring").trim()
          : fgProp === "borderTopColor"
            ? cs.borderTopColor
            : fgProp === "backgroundColor"
              ? cs.backgroundColor
              : cs.color;
      let fgColor = parseColor(rawFg);
      if (!fgColor && fgProp === "focusRing") {
        const probe = document.createElement("span");
        probe.style.color = "var(--ms-bottom-focus-ring)";
        el.appendChild(probe);
        fgColor = parseColor(getComputedStyle(probe).color);
        probe.remove();
      }
      if (!fgColor) return { minRatio: 0, worstBackdrop: "unparsed:" + rawFg, fg: rawFg };
      let minRatio = 999;
      let worstBackdrop = "";
      for (const bd of backdropList) {
        const bg =
          fgProp === "borderTopColor"
            ? bd.color
            : fgProp === "backgroundColor"
              ? compositeChainOver(el.parentElement || el, stopAt, bd.color)
              : compositeChainOver(el, stopAt, bd.color);
        const r = contrastRatio(fgColor, bg);
        if (r < minRatio) {
          minRatio = r;
          worstBackdrop = bd.name;
        }
      }
      return { minRatio: Number(minRatio.toFixed(2)), worstBackdrop, fg: fgColor.raw };
    };

    const worstAcross = (
      els: Element[],
      stopAt: Element | null,
      fgProp: "color" | "backgroundColor" | "borderTopColor" | "focusRing",
      backdropList: { name: string; color: ParsedColor }[] = innerBackdrops,
    ) => {
      if (!els.length) return { minRatio: 0, worstBackdrop: "empty", fg: "", count: 0 };
      let worst = { minRatio: 999, worstBackdrop: "", fg: "", count: els.length };
      for (const el of els) {
        const r = worstRatio(el, stopAt, fgProp, backdropList);
        if (r.minRatio < worst.minRatio) worst = { ...r, count: els.length };
      }
      return worst;
    };

    const isVisibleEl = (el: Element | null | undefined): el is HTMLElement => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).display !== "none";
    };

    // Inspect all 4 desktop scenes (tabs, tools, external nav divider)
    const sceneOrder = ["handwriting", "organize", "recall", "excerpt"];
    let allSceneTabText = { minRatio: 999, worstBackdrop: "", fg: "", scene: "" };
    let allSceneToolIcon = { minRatio: 999, worstBackdrop: "", fg: "", scene: "" };
    let allSceneDivider = { minRatio: 999, worstBackdrop: "", fg: "", scene: "" };
    for (const sceneId of sceneOrder) {
      await (window as any).__chromeApi.selectBottomScene(sceneId, true);
      await frame();
      const shellEl = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell");
      const primaryEl = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
      const tabs = [...(primaryEl?.querySelectorAll(".ms-bottom-scene-tab") ?? [])].filter(isVisibleEl);
      const tools = [...(primaryEl?.querySelectorAll(".ms-bottom-scene-tools button.ms-bottom-action:not(:disabled)") ?? [])].filter(isVisibleEl);
      const navDiv = primaryEl?.querySelector<HTMLElement>(":scope > .ms-bottom-nav-divider") ?? null;
      const tabR = worstAcross(tabs, shellEl, "color", innerBackdrops);
      const toolR = worstAcross(tools, shellEl, "color", innerBackdrops);
      const divR = worstRatio(navDiv, shellEl, "backgroundColor", innerBackdrops);
      if (tabR.minRatio < allSceneTabText.minRatio) allSceneTabText = { minRatio: tabR.minRatio, worstBackdrop: tabR.worstBackdrop, fg: tabR.fg, scene: sceneId };
      if (toolR.minRatio < allSceneToolIcon.minRatio) allSceneToolIcon = { minRatio: toolR.minRatio, worstBackdrop: toolR.worstBackdrop, fg: toolR.fg, scene: sceneId };
      if (divR.minRatio < allSceneDivider.minRatio) allSceneDivider = { minRatio: divR.minRatio, worstBackdrop: divR.worstBackdrop, fg: divR.fg, scene: sceneId };
    }

    await (window as any).__chromeApi.setContinuousScenario("standard", "excerpt", true);
    await (window as any).__chromeApi.ensurePressedExcerptTextTool();
    await frame();

    const shell = root.querySelector<HTMLElement>(".ms-bottom-capsule-shell");
    const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
    const status = root.querySelector<HTMLElement>(".ms-bottom-continuous-status");
    const collapse = shell?.querySelector<HTMLElement>(".ms-bottom-collapse") ?? null;
    const selTab = primary?.querySelector<HTMLElement>('.ms-bottom-scene-tab[aria-selected="true"]') ?? null;
    const unselTab = primary?.querySelector<HTMLElement>('.ms-bottom-scene-tab[aria-selected="false"]') ?? null;
    const unpressedTool = primary?.querySelector<HTMLElement>('.ms-bottom-scene-tools button.ms-bottom-action:not(:disabled):not([aria-pressed="true"]):not(.ms-bottom-overflow-toggle)') ?? null;
    const pressedTool = primary?.querySelector<HTMLElement>('.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)') ?? null;
    const collapseBar = shell?.querySelector<HTMLElement>(".ms-bottom-collapse > span") ?? null;
    const statusLabel = status?.querySelector<HTMLElement>(".ms-bottom-continuous-label") ?? null;
    const finishBtn = status?.querySelector<HTMLElement>(".ms-bottom-continuous-finish") ?? null;
    const navDivider = primary?.querySelector<HTMLElement>(":scope > .ms-bottom-nav-divider") ?? null;

    const primaryBorder = requireOuterBorder3 ? worstRatio(primary, shell, "borderTopColor", borderBackdrops) : null;
    const statusBorder = requireOuterBorder3 ? worstRatio(status, shell, "borderTopColor", borderBackdrops) : null;
    const collapseBorder = requireOuterBorder3 ? worstRatio(collapse, shell, "borderTopColor", borderBackdrops) : null;

    const baseChecks = {
      selectedTabText: worstRatio(selTab, shell, "color", innerBackdrops),
      unselectedTabText: worstRatio(unselTab, shell, "color", innerBackdrops),
      allSceneTabText,
      unpressedToolIcon: worstRatio(unpressedTool, shell, "color", innerBackdrops),
      pressedToolIcon: worstRatio(pressedTool, shell, "color", innerBackdrops),
      allSceneToolIcon,
      navDivider: worstRatio(navDivider, shell, "backgroundColor", innerBackdrops),
      allSceneDivider,
      collapseBar: worstRatio(collapseBar, shell, "backgroundColor", innerBackdrops),
      continuousLabel: worstRatio(statusLabel, shell, "color", innerBackdrops),
      continuousFinishText: worstRatio(finishBtn, shell, "color", innerBackdrops),
      focusRing: worstRatio(selTab, shell, "focusRing", innerBackdrops),
      highContrastBorder: hostTheme === "high-contrast" ? primaryBorder : null,
      primaryBorder,
      statusBorder,
      collapseBorder,
    };

    await (window as any).__chromeApi.setContinuousScenario("standard", "excerpt", false);

    // Clean pen strip worst-backdrop contrast (text + outer border)
    await (window as any).__chromeApi.setCleanViewMode(true, true);
    await frame();
    const penStrip = root.querySelector<HTMLElement>(".ms-clean-pen-strip:not([hidden])");
    const penBtns = [...(penStrip?.querySelectorAll(".ms-clean-pen-action:not(:disabled)") ?? [])].filter(isVisibleEl);
    const penStripText = worstAcross(penBtns, penStrip, "color", innerBackdrops);
    const penStripBorder = requireOuterBorder3 ? worstRatio(penStrip, penStrip, "borderTopColor", borderBackdrops) : null;
    await (window as any).__chromeApi.setCleanViewMode(false, false);
    await frame();

    const checks = {
      ...baseChecks,
      penStripText,
      penStripBorder,
    };

    const passed =
      checks.selectedTabText.minRatio >= 4.5 &&
      checks.unselectedTabText.minRatio >= 4.5 &&
      checks.allSceneTabText.minRatio >= 4.5 &&
      checks.unpressedToolIcon.minRatio >= 3.0 &&
      checks.pressedToolIcon.minRatio >= 3.0 &&
      checks.allSceneToolIcon.minRatio >= 3.0 &&
      checks.navDivider.minRatio >= 3.0 &&
      checks.allSceneDivider.minRatio >= 3.0 &&
      checks.collapseBar.minRatio >= 3.0 &&
      checks.continuousLabel.minRatio >= 4.5 &&
      checks.continuousFinishText.minRatio >= 4.5 &&
      checks.focusRing.minRatio >= 3.0 &&
      checks.penStripText.minRatio >= 4.5 &&
      (checks.primaryBorder ? checks.primaryBorder.minRatio >= 3.0 : true) &&
      (checks.statusBorder ? checks.statusBorder.minRatio >= 3.0 : true) &&
      (checks.collapseBorder ? checks.collapseBorder.minRatio >= 3.0 : true) &&
      (checks.penStripBorder ? checks.penStripBorder.minRatio >= 3.0 : true);

    return { hostTheme, readingTheme, paperRaw, canvasRaw, requireOuterBorder3, checks, passed };
  },

  inspectBottomB10OverflowMenuContrast: async (hostTheme: string, readingTheme: string) => {
    const { root } = activeCtx;
    applyChromeTheme(hostTheme);
    activeCtx.plugin.store.settings.readingTheme = readingTheme;
    root.dataset.readingTheme = readingTheme;
    await frame();
    await (window as any).__chromeApi.selectBottomScene("excerpt", true);
    await frame();
    const toggle = root.querySelector<HTMLButtonElement>(".ms-bottom-overflow-toggle");
    if (toggle && !root.querySelector(".ms-bottom-overflow-menu")) {
      toggle.click();
      await frame();
      await frame();
    }
    const menu = root.querySelector<HTMLElement>(".ms-bottom-overflow-menu");
    const resolveCssColor = (raw: string): ParsedColor => {
      const probe = document.createElement("span");
      probe.style.color = raw;
      root.appendChild(probe);
      const parsed = parseColor(getComputedStyle(probe).color);
      probe.remove();
      if (!parsed || !raw) throw new Error("Cannot resolve B10-4 overflow backdrop color: " + raw);
      return parsed;
    };
    const rootCs = getComputedStyle(root);
    const paperRaw = rootCs.getPropertyValue("--ms-reading-paper").trim();
    const canvasRaw = rootCs.getPropertyValue("--ms-reading-canvas").trim();
    const isDarkHost = hostTheme === "dark-low-contrast";
    const paperCanvasBackdrops =
      readingTheme === "white" && !isDarkHost
        ? [
            { name: "paper-white", color: resolveCssColor("#ffffff") },
            { name: "canvas-gray", color: resolveCssColor("#e5e5e5") },
            { name: "blurred-ink", color: resolveCssColor("#c8ccd2") },
          ]
        : [
            { name: readingTheme + "-paper", color: resolveCssColor(paperRaw) },
            { name: readingTheme + "-canvas", color: resolveCssColor(canvasRaw) },
          ];
    const darkHostCanvasBackdrop = { name: "dark-host-canvas", color: resolveCssColor("#1c1f25") };
    const innerBackdrops = isDarkHost ? [...paperCanvasBackdrops, darkHostCanvasBackdrop] : paperCanvasBackdrops;
    const borderBackdrops = isDarkHost
      ? readingTheme === "white"
        ? paperCanvasBackdrops
        : readingTheme === "dark"
          ? [darkHostCanvasBackdrop, ...paperCanvasBackdrops]
          : [darkHostCanvasBackdrop, { name: readingTheme + "-paper", color: resolveCssColor(paperRaw) }]
      : paperCanvasBackdrops;
    const requireOuterBorder3 =
      hostTheme === "high-contrast" || isDarkHost || readingTheme === "gray" || readingTheme === "dark";

    const menuBg = menu ? parseColor(getComputedStyle(menu).backgroundColor) : null;
    const items = [...(menu?.querySelectorAll<HTMLElement>(".ms-bottom-overflow-item:not(:disabled)") ?? [])];
    let itemMinRatio = items.length && menuBg ? 999 : 0;
    let itemWorstBackdrop = items.length ? "" : "missing";
    for (const item of items) {
      const fg = parseColor(getComputedStyle(item).color);
      if (!fg || !menuBg) { itemMinRatio = 0; break; }
      for (const bd of innerBackdrops) {
        const bg = composite(menuBg, bd.color);
        const r = contrastRatio(fg, bg);
        if (r < itemMinRatio) {
          itemMinRatio = r;
          itemWorstBackdrop = bd.name;
        }
      }
    }
    let borderMinRatio: number | null = null;
    let borderWorstBackdrop = "";
    if (requireOuterBorder3) {
      const borderColor = menu ? parseColor(getComputedStyle(menu).borderTopColor) : null;
      if (!borderColor) {
        borderMinRatio = 0;
        borderWorstBackdrop = "missing";
      } else {
        borderMinRatio = 999;
        for (const bd of borderBackdrops) {
          const r = contrastRatio(borderColor, bd.color);
          if (r < borderMinRatio) {
            borderMinRatio = r;
            borderWorstBackdrop = bd.name;
          }
        }
        borderMinRatio = Number(borderMinRatio.toFixed(2));
      }
    }
    if (root.querySelector(".ms-bottom-overflow-menu")) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await frame();
    }
    itemMinRatio = Number(itemMinRatio.toFixed(2));
    const passed = !!menu && itemMinRatio >= 4.5 && (borderMinRatio === null ? true : borderMinRatio >= 3.0);
    return {
      hostTheme,
      readingTheme,
      opened: !!menu,
      itemCount: items.length,
      menuItemText: { minRatio: itemMinRatio, worstBackdrop: itemWorstBackdrop },
      menuBorder: borderMinRatio === null ? null : { minRatio: borderMinRatio, worstBackdrop: borderWorstBackdrop },
      passed,
    };
  },

  inspectBottomB10LiveUnderlayBorders: async () => {
    const { root } = activeCtx;
    const sampleUnderlay = (elToHide: HTMLElement, x: number, y: number) => {
      const prevDisplay = elToHide.style.display;
      elToHide.style.display = "none";
      void document.body.offsetHeight;
      const stack = document.elementsFromPoint(x, y);
      const layers: ParsedColor[] = [];
      const hits: { css: string; bg: string }[] = [];
      for (const node of stack) {
        if (!(node instanceof Element)) continue;
        const bgRaw = getComputedStyle(node).backgroundColor;
        const c = parseColor(bgRaw);
        hits.push({ css: (node as HTMLElement).className || node.tagName.toLowerCase(), bg: bgRaw });
        if (c && c.a > 0) {
          layers.push(c);
          if (c.a >= 0.999) break;
        }
      }
      elToHide.style.display = prevDisplay;
      let acc: ParsedColor = { r: 30, g: 32, b: 38, a: 1, raw: "rgb(30, 32, 38)" };
      for (let i = layers.length - 1; i >= 0; i--) acc = composite(layers[i], acc);
      return {
        x,
        y,
        underlay: { r: Math.round(acc.r), g: Math.round(acc.g), b: Math.round(acc.b), raw: "rgb(" + Math.round(acc.r) + ", " + Math.round(acc.g) + ", " + Math.round(acc.b) + ")" },
        topHit: hits[0] ?? null,
        hits: hits.slice(0, 4),
      };
    };

    const probeCleanStrip = async (label: string, readingTheme: string, hostMode: "dark-low-contrast" | "obsidian-dark-vars" | "obsidian-dark-real") => {
      if (hostMode === "dark-low-contrast") {
        applyChromeTheme("dark-low-contrast");
      } else if (hostMode === "obsidian-dark-vars") {
        applyChromeTheme("dark-low-contrast");
        document.body.classList.remove("ms-theme-dark");
        activeCtx.plugin.store.settings.theme = "light";
      } else {
        for (const key of ALL_VAR_KEYS) {
          document.body.style.removeProperty(key);
          document.documentElement.style.removeProperty(key);
        }
        document.body.classList.remove("theme-light", "theme-dark", "ms-theme-dark");
        document.body.classList.add("theme-dark");
        activeCtx.plugin.store.settings.theme = "light";
      }
      activeCtx.plugin.store.settings.readingTheme = readingTheme;
      root.dataset.readingTheme = readingTheme;
      await frame();
      await (window as any).__chromeApi.setCleanViewMode(false, false);
      await (window as any).__chromeApi.selectBottomScene("handwriting", true);
      await frame();

      const primary = root.querySelector<HTMLElement>(".ms-bottom-primary.ms-bottom-scenes");
      const primaryBorderRaw = primary ? getComputedStyle(primary).borderTopColor : "";
      const primaryBorderColor = parseColor(primaryBorderRaw);
      let primaryLeft: any = null;
      let primaryRight: any = null;
      if (primary && primaryBorderColor) {
        const pr = primary.getBoundingClientRect();
        const pxL = Math.round(pr.left + pr.width * 0.25);
        const pxR = Math.round(pr.right - pr.width * 0.25);
        const py = Math.round(pr.top);
        const uL = sampleUnderlay(primary, pxL, py);
        const uR = sampleUnderlay(primary, pxR, py);
        const rL = Number(contrastRatio(primaryBorderColor, { ...uL.underlay, a: 1 }).toFixed(4));
        const rR = Number(contrastRatio(primaryBorderColor, { ...uR.underlay, a: 1 }).toFixed(4));
        primaryLeft = { ...uL, ratio: rL };
        primaryRight = { ...uR, ratio: rR };
      }

      await (window as any).__chromeApi.setCleanViewMode(true, true);
      await frame();
      const strip = root.querySelector<HTMLElement>(".ms-clean-pen-strip:not([hidden])");
      if (!strip) {
        await (window as any).__chromeApi.setCleanViewMode(false, false);
        return { label, hostMode, readingTheme, error: "missing .ms-clean-pen-strip", passed: false };
      }
      const rect = strip.getBoundingClientRect();
      const borderRaw = getComputedStyle(strip).borderTopColor;
      const borderColor = parseColor(borderRaw);
      const xLeft = Math.round(rect.left + rect.width * 0.25);
      const xRight = Math.round(rect.right - rect.width * 0.25);
      const yTop = Math.round(rect.top);
      const underLeft = sampleUnderlay(strip, xLeft, yTop);
      const underRight = sampleUnderlay(strip, xRight, yTop);
      const leftRatio = borderColor ? Number(contrastRatio(borderColor, { ...underLeft.underlay, a: 1 }).toFixed(4)) : 0;
      const rightRatio = borderColor ? Number(contrastRatio(borderColor, { ...underRight.underlay, a: 1 }).toFixed(4)) : 0;
      await (window as any).__chromeApi.setCleanViewMode(false, false);
      await frame();

      const primaryOk = hostMode === "dark-low-contrast" ? true : Boolean(primaryLeft && primaryRight && primaryLeft.ratio >= 3.0 && primaryRight.ratio >= 3.0);
      const passed = Boolean(borderColor && leftRatio >= 3.0 && rightRatio >= 3.0 && primaryOk);
      return {
        label,
        hostMode,
        readingTheme,
        stripRect: { left: Number(rect.left.toFixed(1)), top: Number(rect.top.toFixed(1)), right: Number(rect.right.toFixed(1)), bottom: Number(rect.bottom.toFixed(1)) },
        borderRaw,
        left: { ...underLeft, ratio: leftRatio },
        right: { ...underRight, ratio: rightRatio },
        primaryBorderRaw,
        primaryLeft,
        primaryRight,
        passed,
      };
    };

    const results: Record<string, any> = {};
    results["dark-low-contrast/gray/clean"] = await probeCleanStrip("dark-low-contrast/gray/clean", "gray", "dark-low-contrast");
    results["dark-low-contrast/sepia/clean"] = await probeCleanStrip("dark-low-contrast/sepia/clean", "sepia", "dark-low-contrast");
    results["dark-low-contrast/green/clean"] = await probeCleanStrip("dark-low-contrast/green/clean", "green", "dark-low-contrast");
    results["obsidian-dark-vars/gray"] = await probeCleanStrip("obsidian-dark-vars/gray", "gray", "obsidian-dark-vars");
    results["obsidian-dark-real/gray"] = await probeCleanStrip("obsidian-dark-real/gray", "gray", "obsidian-dark-real");

    applyChromeTheme("light-normal");
    activeCtx.plugin.store.settings.readingTheme = "white";
    root.dataset.readingTheme = "white";
    await frame();
    return results;
  },

  prepareCleanPenCapture: async (hostTheme: string, readingTheme: string, hideStrip = false) => {
    const { root } = activeCtx;
    applyChromeTheme(hostTheme);
    activeCtx.plugin.store.settings.readingTheme = readingTheme;
    root.dataset.readingTheme = readingTheme;
    await frame();
    await (window as any).__chromeApi.setCleanViewMode(true, true);
    await frame();
    const strip = root.querySelector<HTMLElement>(".ms-clean-pen-strip:not([hidden])");
    if (strip) {
      strip.style.visibility = hideStrip ? "hidden" : "";
      await frame();
    }
    const rect = strip ? strip.getBoundingClientRect() : null;
    return {
      hostTheme,
      readingTheme,
      hideStrip,
      borderRaw: strip ? getComputedStyle(strip).borderTopColor : null,
      rect: rect ? { left: Number(rect.left.toFixed(1)), top: Number(rect.top.toFixed(1)), right: Number(rect.right.toFixed(1)), bottom: Number(rect.bottom.toFixed(1)) } : null,
    };
  },

  setupCrossSplitBackdrop: async (enable: boolean) => {
    const { root } = activeCtx;
    const existing = root.querySelectorAll(".ms-b10-backdrop-probe");
    for (const n of existing) n.remove();
    if (!enable) {
      await frame();
      return { enabled: false };
    }
    const readerHost = root.querySelector<HTMLElement>(".ms-workspace-reader") || root.querySelector<HTMLElement>(".ms-workspace-reader-host");
    const mapHost = root.querySelector<HTMLElement>(".ms-workspace-map") || root.querySelector<HTMLElement>(".ms-mindmap-root");
    if (readerHost) {
      const docStrip = document.createElement("div");
      docStrip.className = "ms-b10-backdrop-probe";
      docStrip.style.cssText =
        "position:absolute;left:24px;right:18px;bottom:8px;height:140px;z-index:2;pointer-events:none;display:flex;flex-direction:column;gap:8px;padding:12px 16px;border-radius:10px;background:linear-gradient(135deg,rgba(255,214,102,0.45),rgba(99,179,237,0.42) 55%,rgba(246,135,179,0.42));border:1px solid rgba(0,0,0,0.08);";
      docStrip.innerHTML =
        '<div style="font:700 15px/1.4 -apple-system,sans-serif;color:#111;background:rgba(255,235,130,0.85);padding:3px 8px;border-radius:4px;width:fit-content;">第一章 罪刑法定原则与清晰玻璃折射对照区</div>' +
        '<div style="font:500 14px/1.5 -apple-system,sans-serif;color:#1a202c;">法无明文规定不为罪，法无明文规定不处罚。此处文字与高饱和标注色块穿越底栏正下方，用于真实检验 backdrop-filter 毛玻璃通透折射效果。</div>' +
        '<div style="display:flex;gap:10px;margin-top:4px;"><span style="background:#3b82f6;color:#fff;padding:4px 12px;border-radius:6px;font:600 12px sans-serif;">蓝色重点摘录块</span><span style="background:#10b981;color:#fff;padding:4px 12px;border-radius:6px;font:600 12px sans-serif;">绿色法条高亮</span><span style="background:#f59e0b;color:#111;padding:4px 12px;border-radius:6px;font:600 12px sans-serif;">琥珀批注色带</span></div>';
      readerHost.appendChild(docStrip);
    }
    if (mapHost) {
      const mapStrip = document.createElement("div");
      mapStrip.className = "ms-b10-backdrop-probe";
      mapStrip.style.cssText =
        "position:absolute;left:16px;right:24px;bottom:8px;height:140px;z-index:2;pointer-events:none;display:flex;align-items:center;gap:12px;padding:12px;";
      mapStrip.innerHTML =
        '<div style="flex:1;height:108px;border-radius:10px;background:linear-gradient(135deg,#6366f1,#3b82f6);color:#fff;padding:12px;font:600 13px/1.4 sans-serif;box-shadow:0 4px 12px rgba(59,130,246,0.28);">脑图节点 A · 构成要件符合性<div style="font-weight:400;font-size:12px;opacity:.92;margin-top:6px;">右侧彩色卡片横跨底栏下方</div></div>' +
        '<div style="flex:1;height:108px;border-radius:10px;background:linear-gradient(135deg,#ec4899,#f97316);color:#fff;padding:12px;font:600 13px/1.4 sans-serif;box-shadow:0 4px 12px rgba(236,72,153,0.28);">脑图节点 B · 违法性阻却事由<div style="font-weight:400;font-size:12px;opacity:.92;margin-top:6px;">高饱和折射验证</div></div>' +
        '<div style="flex:1;height:108px;border-radius:10px;background:linear-gradient(135deg,#14b8a6,#22c55e);color:#fff;padding:12px;font:600 13px/1.4 sans-serif;box-shadow:0 4px 12px rgba(20,184,166,0.28);">脑图节点 C · 有责性评价<div style="font-weight:400;font-size:12px;opacity:.92;margin-top:6px;">文档/脑图中线透光</div></div>';
      mapHost.appendChild(mapStrip);
    }
    await frame();
    await frame();
    return { enabled: true };
  },
};

${TOP_GLASS_PROBE}
${AUX_CARDS_PROBE}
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

const dividerViewports = [[1512, 862], [1280, 800], [900, 760], [380, 700], [1280, 560]];
const dividerScenarios = [["standard", "excerpt"], ["read-write-recall", "writing"]];
const inspectDivider = () => evalJson("window.__chromeApi.inspectDivider()");
const dividerScenario = (template, scene, active, ratio) =>
  evalJson(`window.__chromeApi.setContinuousScenario(...${JSON.stringify([template, scene, active, ratio])})`);
async function movePointer({ x, y }) {
  await browser("mouse", "move", String(x), String(y));
}
async function clickPoint(point) {
  await movePointer(point);
  await browser("mouse", "down", "left");
  await browser("mouse", "up", "left");
}
const runTopGlass = () => verifyTopGlass({
  browser, evalJson, screenshotDir, screenshotPrefix,
  cssAudit: { hardcoded: topHardcodedColors.length, broad: broadHostVarRemappings.length,
    outside: topPrivateTokenOutOfScope.length },
  realCss: topOnly || obsidianCss.appCssReal ? obsidianCss.appCssReal && obsidianCss.appCssBytes === 600178 : null,
});
const runAuxCards = () => verifyAuxCards({
  browser, evalJson, screenshotDir, screenshotPrefix,
  staticAudit: {
    colors: scanHardcodedColorsInCss(workspaceCssSource, selector => AUX_CARDS_SCOPE.test(selector)),
    broad: broadHostVarRemappings.length,
    outside: parsedWorkspaceRules.filter(rule =>
      rule.decls.some(decl => decl.prop.startsWith("--ms-aux-card-")) &&
      splitTopLevelSelectors(rule.selector).some(selector => !selector.endsWith(".ms-workspace-auxiliary"))
    ).map(rule => rule.selector),
  },
  realCss: auxOnly || obsidianCss.appCssReal ? obsidianCss.appCssReal && obsidianCss.appCssBytes === 600178 : null,
});
async function measureDividerMatrix() {
  const matrix = [];
  const failures = [];
  for (const [w, h] of dividerViewports) {
    await browser("set", "viewport", String(w), String(h));
    for (const [template, scene] of dividerScenarios) {
      for (const ratio of [0.35, 0.50, 0.65]) {
        for (const active of [false, true]) {
          const key = `${w}x${h}/${template}/${ratio}/${active ? "continuous" : "normal"}`;
          await dividerScenario(template, scene, active, ratio);
          const snap = await inspectDivider();
          const clicks = {};
          matrix.push({ key, ...snap, clicks });
          if (screenshotDir && template === "standard" && ratio === 0.5 && w !== 900) {
            await movePointer({ x: 10, y: 10 });
            await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-divider-${w}x${h}-light-white-${active ? "continuous" : "normal"}.png`));
          }
          if (!snap.visibility || !snap.link || !snap.bottom.shell || snap.active !== active ||
              snap.viewport.join("x") !== `${w}x${h}` || snap.ratio !== ratio || Boolean(snap.bottom.status) !== active ||
              snap.gap < 10 || Object.values(snap.clip).some(edges => !edges || edges.some(Boolean)) ||
              snap.overlap.controls !== 0 || [snap.overlap.visibility, snap.overlap.link].some(areas => Object.values(areas).some(Boolean))) {
            failures.push(`${key}: overlap, clipping, clearance or fixture state`);
          }
          const targets = active ? ["link", "reader", "mindmap", "finish"] : ["link", "reader", "mindmap"];
          for (const target of targets) {
            if (!snap.hits[target]?.hitSelf) failures.push(`${key}: ${target} center missed`);
          }
          if (!active) continue;
          for (const target of targets) {
            const before = await inspectDivider();
            const point = before.hits[target];
            if (!point) {
              failures.push(`${key}: ${target} is missing before click`);
              continue;
            }
            await clickPoint(point);
            const after = await inspectDivider();
            const changed = target === "link" ? before.linkMode !== after.linkMode :
              target === "finish" ? before.active && !after.active && !after.bottom.status :
              before[target] && !after[target] && after[target === "reader" ? "mindmap" : "reader"];
            clicks[target] = { point, changed, active: after.active, reader: after.reader, mindmap: after.mindmap, linkMode: after.linkMode };
            if (!point.hitSelf || !changed) failures.push(`${key}: ${target} real click failed`);
            if (target === "reader" || target === "mindmap") await dividerScenario(template, scene, true, ratio);
          }
        }
      }
    }
  }
  if (screenshotDir) {
    await browser("set", "viewport", "1280", "800");
    await evalJson('window.__chromeApi.setTheme("dark-low-contrast")');
    await evalJson('window.__chromeApi.setReadingTheme("sepia")');
    for (const active of [false, true]) {
      await dividerScenario("standard", "excerpt", active, 0.5);
      await movePointer({ x: 10, y: 10 });
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-divider-1280x800-dark-sepia-${active ? "continuous" : "normal"}.png`));
    }
    await evalJson('window.__chromeApi.setTheme("light-normal")');
    await evalJson('window.__chromeApi.setReadingTheme("white")');
  }
  return { matrix, failures };
}

async function measureDividerThemes() {
  const matrix = {};
  const failures = [];
  await browser("set", "viewport", "1280", "800");
  await dividerScenario("standard", "excerpt", false, 0.5);
  await evalJson('window.__chromeApi.configureDividerFixture("traditional")');
  if (isEgoBrowserBackend()) {
    await browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features:
      [{ name: "prefers-reduced-motion", value: "reduce" }] }));
  } else {
    await browser("set", "media", "light", "reduced-motion");
  }
  for (const host of ["light-normal", "dark-low-contrast", "high-contrast", "obsidian-dark-only"]) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(host)})`);
    for (const reading of ["white", "sepia", "green", "gray", "dark"]) {
      await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(reading)})`);
      const snap = await inspectDivider();
      const key = `${host}/${reading}`;
      const samples = matrix[key] = {};
      const targets = [
        ["reader", '.ms-native-divider-visibility [aria-label="隐藏文档"]'],
        ["mindmap", '.ms-native-divider-visibility [aria-label="隐藏脑图"]'],
        ["link", ".ms-native-divider-link"],
      ];
      for (const [target, selector] of targets) {
        const color = () => evalJson(`window.__chromeApi.measureDividerColor(${JSON.stringify(selector)})`);
        const point = snap.hits[target];
        if (!point?.hitSelf) {
          failures.push(`${key}: ${target} not hittable`);
          continue;
        }
        await movePointer({ x: 10, y: 10 });
        await browser("eval", "document.activeElement?.blur()");
        const normal = await color();
        await movePointer(point);
        const hover = await color();
        await browser("mouse", "down", "left");
        const active = await color();
        await movePointer({ x: 10, y: 10 });
        await browser("mouse", "up", "left");
        await browser("eval", `document.querySelector(${JSON.stringify(selector)}).focus()`);
        await browser("press", "Tab");
        await browser("press", "Shift+Tab");
        const focus = await color();
        const states = samples[target] = { normal, hover, active, focus };
        const dark = host === "dark-low-contrast" || host === "obsidian-dark-only" || reading === "gray" || reading === "dark";
        for (const [state, sample] of Object.entries(states)) {
          const bg = sample.shellBg;
          if (sample.reading !== reading || !sample.reducedMotion ||
              dark && (Math.max(bg.r, bg.g, bg.b) >= 100 || bg.a < 0.92) ||
              !dark && state === "normal" && (bg.a < 0.70 || bg.a > 0.82) ||
              host === "light-normal" && sample.inlineOverrides !== 0 ||
              sample.samples.some(s => s.ink < 3 || Math.max(s.edge, s.edgeInside) < 3)) {
            failures.push(`${key}/${target}/${state}: contrast, surface or fixture`);
          }
        }
        if (normal.focus || normal.hover || normal.active || !hover.hover || !active.active || !focus.focus ||
            normal.raw === hover.raw || hover.raw === active.raw ||
            focus.outline !== "solid" || focus.outlineWidth < 2 || focus.outlineOffset >= 0 ||
            focus.samples.some(s => s.ring < 3)) {
          failures.push(`${key}/${target}: real hover, active or focus feedback`);
        }
      }
      samples.separator = await evalJson('window.__chromeApi.measureDividerColor(".ms-native-divider-visibility span")');
      if (samples.separator.samples.some(s => s.ink < 3)) failures.push(`${key}: separator contrast`);
    }
  }
  if (isEgoBrowserBackend()) {
    await browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features: [] }));
  } else {
    await browser("set", "media", "light");
  }
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await dividerScenario("standard", "excerpt", false, 0.5);
  const isolation = await evalJson('window.__chromeApi.checkTokenDyeIsolation("--ms-divider-")');
  const tokensOutOfScope = parsedWorkspaceRules.filter(rule =>
    rule.decls.some(d => d.prop.startsWith("--ms-divider-")) &&
    !splitTopLevelSelectors(rule.selector).every(selector => DIVIDER_SCOPE_RE.test(selector)),
  );
  if (!isolation.passed || dividerHardcodedColors.length || tokensOutOfScope.length ||
      broadHostVarRemappings.length !== 5 || broadHostVarRemappings.some(r => !BASELINE_BROAD_HOST_VARS.has(r.prop))) {
    failures.push("CSS audit or token dye isolation");
  }
  return { matrix, isolation, dividerHardcodedColors, tokensOutOfScope, broadHostVarRemappings, failures };
}

async function measureDividerTransitions() {
  const failures = [];
  const rows = {};
  const standard = active => dividerScenario("standard", "excerpt", active, 0.5);
  const resize = (w, h) => browser("set", "viewport", String(w), String(h));
  const centerFor = selector => evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(selector)}, 0)`);
  const dividerY = state => [state.visibility?.top, state.link?.top];
  const atSameY = (a, b) => dividerY(a).every((value, i) => value !== undefined && value === dividerY(b)[i]);
  for (const [w, h] of [[1280, 560], [756, 851]]) {
    await resize(w, h);
    await standard(false);
    const normal = await inspectDivider();
    await standard(true);
    const active = await inspectDivider();
    await clickPoint(active.hits.finish);
    const finished = await inspectDivider();
    await standard(true);
    await clickPoint(await centerFor(".ms-bottom-collapse"));
    const collapsed = await inspectDivider();
    await clickPoint(await centerFor(".ms-bottom-collapse"));
    const expanded = await inspectDivider();
    const { splitter } = expanded;
    const point = { x: splitter.left + splitter.width / 2, y: splitter.top + (w === 756 ? 0.5 : 140) };
    await evalJson("window.__chromeApi.enableDividerPointerCapture()");
    await movePointer(point);
    await browser("mouse", "down", "left");
    await movePointer({ x: point.x + (w === 756 ? 0 : 50), y: point.y + (w === 756 ? 50 : 0) });
    await browser("mouse", "up", "left");
    const dragged = await inspectDivider();
    await browser("eval", 'document.querySelector(".ms-workspace-splitter-main").focus()');
    await browser("press", "ArrowRight");
    const keyed = await inspectDivider();
    await browser("press", "ArrowLeft");
    const keyedBack = await inspectDivider();
    rows[`${w}x${h}`] = { normal, active, finished, collapsed, expanded, dragged, keyed, keyedBack };
    if (finished.active || finished.bottom.status || !atSameY(normal, finished) ||
        !collapsed.active || collapsed.bottom.status || collapsed.bottom.primary || collapsed.safe !== 0 ||
        dividerY(collapsed).some((y, i) => y < dividerY(normal)[i]) ||
        !atSameY(active, expanded) || !expanded.bottom.status ||
        (w === 756 && expanded.direction !== "column") ||
        dragged.ratio <= expanded.ratio || Math.abs(keyed.ratio - dragged.ratio - 0.025) > 1e-6 ||
        Math.abs(keyedBack.ratio - dragged.ratio) > 1e-6) {
      failures.push(`${w}x${h}: transition or splitter input`);
    }
  }
  await resize(1280, 800);
  await standard(true);
  await evalJson('window.__chromeApi.configureDividerFixture("bottom")');
  rows.explicitStack = await inspectDivider();
  for (const layout of ["hidden", "clean"]) {
    await standard(true);
    await evalJson(`window.__chromeApi.configureDividerFixture(${JSON.stringify(layout)})`);
    rows[layout] = await inspectDivider();
    if (rows[layout].bottom.shell || rows[layout].safe !== 0) failures.push(`${layout}: hidden shell clearance`);
  }
  for (const [key, states] of Object.entries(rows)) {
    for (const snap of states.viewport ? [states] : Object.values(states)) {
      if (snap.gap < 10 || !snap.hits.link?.hitSelf || !snap.hits.reader?.hitSelf || !snap.hits.mindmap?.hitSelf ||
          Object.values(snap.clip).some(edges => !edges || edges.some(Boolean)) ||
          Object.values(snap.overlap.visibility).some(Boolean) || Object.values(snap.overlap.link).some(Boolean)) {
        failures.push(`${key}: controls clipped, overlapping or obscured`);
      }
    }
  }
  await standard(false);
  return { rows, failures };
}

async function verifyDividerControls() {
  const geometry = await measureDividerMatrix();
  const transitions = await measureDividerTransitions();
  const themes = await measureDividerThemes();
  return { geometry, transitions, themes, failures: [...geometry.failures, ...transitions.failures, ...themes.failures] };
}

async function measureMapMatrix() {
  const matrix = {}, failures = [];
  const snapshot = () => evalJson("window.__chromeApi.measureMapMenu()");
  const darkShell = bg => bg.a >= 0.92 && Math.max(bg.r, bg.g, bg.b) < 100;
  const wideShots = new Set(["light-normal/white", "light-normal/sepia", "light-normal/green",
    "dark-low-contrast/sepia", "dark-low-contrast/green", "obsidian-dark-only/sepia", "high-contrast/white"]);
  for (const [width, height] of [[1440, 900], [460, 800]]) {
    await browser("set", "viewport", String(width), String(height));
    if (isEgoBrowserBackend()) {
      await browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features:
        [{ name: "prefers-reduced-motion", value: width === 460 ? "reduce" : "no-preference" }] }));
    } else {
      await browser("set", "media", "light", ...(width === 460 ? ["reduced-motion"] : []));
    }
    await evalJson("window.__chromeApi.prepareSceneMindmapMenuProbe(0.5)");
    for (const host of ["light-normal", "dark-low-contrast", "obsidian-dark-only", "high-contrast"]) {
      const isDark = host === "dark-low-contrast" || host === "obsidian-dark-only";
      await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(host)})`);
      for (const reading of ["white", "sepia", "green", "gray", "dark"]) {
        await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(reading)})`);
        await browser("mouse", "move", "2", "2");
        await browser("eval", "document.activeElement?.blur?.()");
        const normal = await snapshot();
        const combo = `${host}/${reading}`, key = `${width}x${height}/${combo}`;
        if (screenshotDir && (width === 1440 ? wideShots.has(combo) : combo === "dark-low-contrast/sepia")) {
          await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-m1-${key.replaceAll("/", "-")}.png`));
        }
        await browser("mouse", "move", String(normal.x), String(normal.y));
        const hover = await snapshot();
        await browser("mouse", "down", "left");
        const active = await snapshot();
        await browser("mouse", "move", "2", "2");
        await browser("mouse", "up", "left");
        await browser("eval", 'document.querySelector("button.ms-native-canvas-menu").focus()');
        await browser("press", "Tab");
        await browser("press", "Shift+Tab");
        const focus = await snapshot();
        const states = { normal, hover, active, focus };
        for (const [state, sample] of Object.entries(states)) {
          if (!sample.hit || sample.text !== "主脑图" || sample.textRatio < 4.5 || sample.arrowRatio < 3 || sample.borderRatio < 3 || (isDark && !darkShell(sample.bg))) {
            failures.push(`${key}/${state}: hit=${sample.hit} text=${sample.textRatio} arrow=${sample.arrowRatio} edge=${sample.borderRatio} bg=${sample.bg.raw}`);
          }
        }
        if (normal.hover || normal.focus || normal.active || !hover.hover || !active.active || !focus.focus ||
            hover.bg.raw === normal.bg.raw || active.bg.raw === hover.bg.raw || focus.outline === "none" ||
            !(focus.outlineWidth > 0 && focus.ringRatio >= 3)) failures.push(key + ": input feedback");
        if (normal.viewport.join("x") !== width + "x" + height || normal.reading !== reading ||
            !normal.hostClasses.includes(isDark ? "theme-dark" : "theme-light") ||
            normal.hostClasses.includes("ms-theme-dark") !== (host === "dark-low-contrast") ||
            normal.pluginTheme !== (host === "dark-low-contrast" ? "dark" : "light") ||
            normal.reducedMotion !== (width === 460) ||
            (["light-normal", "obsidian-dark-only"].includes(host) && normal.inlineOverrides !== 0)) failures.push(key + ": fixture");
        let legacyTools;
        if (isDark && ["sepia", "green"].includes(reading)) {
          legacyTools = await evalJson("window.__chromeApi.measureLegacyMapTools()");
          if (legacyTools.some(tool => !darkShell(tool.bg) || tool.ratio < 3)) failures.push(key + ": legacy map controls");
        }
        matrix[key] = { states, legacyTools };
      }
    }
  }
  return { matrix, failures };
}

try {
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  if (reportPath) await mkdir(dirname(reportPath), { recursive: true });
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

  if (dividerOnly) {
    const report = {
      appCssReal: obsidianCss.appCssReal,
      appCssBytes: obsidianCss.appCssBytes,
      appCssSource: obsidianCss.source,
      ...await verifyDividerControls(),
    };
    await evalJson("window.__chromeApi.cleanup()");
    if (reportPath) await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(`B9-8 divider controls: ${report.geometry.matrix.length} geometry combinations, ${report.failures.length} failures`);
    process.exitCode = report.failures.length ? 1 : 0;
  } else if (topOnly || auxOnly) {
    const assertions = await (auxOnly ? runAuxCards() : runTopGlass());
    await evalJson("window.__chromeApi.cleanup()");
    const passed = assertions.every(item => item.passed);
    if (reportPath) await writeFile(reportPath, JSON.stringify({
      appCssReal: obsidianCss.appCssReal, appCssBytes: obsidianCss.appCssBytes, appCssSource: obsidianCss.source,
      assertions, passed,
    }, null, 2) + "\n");
    for (const item of assertions) {
      console.log(`${item.passed ? "PASS" : "FAIL"} ${item.name}`);
      if (!item.passed) console.log(item.details.failures.slice(0, 16).join("\n"));
    }
    process.exitCode = passed ? 0 : 1;
  } else {
    await runFullSuite();
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}

async function runFullSuite() {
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

  // ---- Segment 2: top-chrome (R2-UI-02) ----
  const topModeInit = await evalJson("window.__chromeApi.enterTopChromeMode()");
  const lightInlineOverrides = await evalJson("window.__chromeApi.getBodyInlineOverrideCount()");

  const topContrastTargets = [
    { name: "context-item-study", selector: ".ms-workspace-context button.ms-workspace-context-item:nth-of-type(2)", kind: "text", minRatio: 4.5, checkHoverChange: true, checkLabelValue: true },
    { name: "context-item-doc", selector: ".ms-workspace-context button.ms-workspace-context-item:nth-of-type(4)", kind: "text", minRatio: 4.5, checkHoverChange: true, checkLabelValue: true },
    { name: "context-icon-home", selector: ".ms-workspace-context button.ms-workspace-context-icon", kind: "icon", minRatio: 3.0, checkHoverChange: true },
    { name: "follow-selection", selector: ".ms-workspace-follow-selection", kind: "text", minRatio: 4.5, checkHoverChange: true, checkBorder: true },
    { name: "excerpt-destination", selector: ".ms-excerpt-destination", kind: "icon", minRatio: 3.0, checkHoverChange: true, checkBorder: true },
    { name: "tab-active", selector: '.ms-workspace-tab.is-active > button[role="tab"]', kind: "text", minRatio: 4.5, checkHoverChange: false },
    { name: "tab-inactive", selector: '.ms-workspace-tab:not(.is-active) > button[role="tab"]', kind: "text", minRatio: 4.5, checkHoverChange: true },
    { name: "tab-bar-btn", selector: ".ms-workspace-tabs > .ms-tb-btn", kind: "icon", minRatio: 3.0, checkHoverChange: true },
    { name: "tab-close-btn", selector: ".ms-workspace-tab.is-active > .ms-tb-btn", kind: "icon", minRatio: 3.0, checkHoverChange: true },
  ];

  async function measureTopTargetsForCurrentTheme(captureTag) {
    await browser("mouse", "move", "10", "880");
    await browser("eval", "document.activeElement?.blur?.()");
    const normalSnapshot = await evalJson("window.__chromeApi.inspectTopChromeState()");
    if (screenshotDir && captureTag) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-${captureTag}-normal.png`));
    }
    const states = {};
    for (const target of topContrastTargets) {
      const center = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(target.selector)}, 0)`);
      if (!center) {
        states[target.name] = { missing: true, passed: false };
        continue;
      }

      // Normal
      await browser("mouse", "move", "10", "880");
      await browser("eval", "document.activeElement?.blur?.()");
      const normal = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(target.selector)}, 0)`);

      // Real :focus-visible via forward keyboard Tab from immediate preceding focusable button
      const prep = await evalJson(`window.__chromeApi.focusTopTargetPredecessor(${JSON.stringify(target.selector)}, 0)`);
      let focusVisible = null;
      if (prep.hasPrev) {
        for (let step = 0; step < 5; step++) {
          await browser("press", "Tab");
          focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(target.selector)}, 0)`);
          if (focusVisible?.matchesFocusVisible) break;
        }
      }
      if (!focusVisible?.matchesFocusVisible) {
        await browser("press", "Tab");
        await browser("eval", `document.querySelectorAll(${JSON.stringify(target.selector)})[0]?.focus?.()`);
        focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(target.selector)}, 0)`);
      }
      if (screenshotDir && captureTag && target.name === "excerpt-destination") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-${captureTag}-focus-dest.png`));
      }
      if (screenshotDir && captureTag && target.name === "follow-selection") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-${captureTag}-focus-follow.png`));
      }
      await browser("eval", "document.activeElement?.blur?.()");

      // Real :hover
      await browser("mouse", "move", String(center.x), String(center.y));
      const hover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(target.selector)}, 0)`);
      if (screenshotDir && captureTag && target.name === "follow-selection") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-${captureTag}-hover-follow.png`));
      }
      if (screenshotDir && captureTag && target.name === "excerpt-destination") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-${captureTag}-hover-dest.png`));
      }

      // Real :active
      await browser("mouse", "down", "left");
      const active = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(target.selector)}, 0)`);
      await browser("mouse", "move", "10", "880");
      await browser("mouse", "up", "left");
      await browser("press", "Escape");

      const minRatio = target.minRatio;
      const normalOk = normal.ratio >= minRatio;
      const hoverOk = hover.ratio >= minRatio;
      const focusOk = focusVisible.ratio >= minRatio;
      const activeOk = active.ratio >= minRatio;
      const focusRingOk = focusVisible.matchesFocusVisible && focusVisible.outlineRatio >= 3.0;
      const borderOk = target.checkBorder ? normal.borderRatio >= 3.0 && hover.borderRatio >= 3.0 : true;
      const labelValueOk = target.checkLabelValue
        ? (normal.labelRatio ?? 99) >= 4.5 &&
          (normal.valueRatio ?? 99) >= 4.5 &&
          (hover.labelRatio ?? 99) >= 4.5 &&
          (hover.valueRatio ?? 99) >= 4.5 &&
          (active.labelRatio ?? 99) >= 4.5 &&
          (active.valueRatio ?? 99) >= 4.5
        : true;
      const hoverChanged = target.checkHoverChange
        ? hover.matchesHover && (hover.ownBg !== normal.ownBg || hover.fg !== normal.fg || hover.bg !== normal.bg)
        : true;

      states[target.name] = {
        kind: target.kind,
        minRatio,
        normal,
        hover,
        focusVisible,
        active,
        focusRingOk,
        borderOk,
        labelValueOk,
        hoverChanged,
        passed: normalOk && hoverOk && focusOk && activeOk && focusRingOk && borderOk && labelValueOk && hoverChanged,
      };
    }
    return { normalSnapshot, states };
  }

  const topThemeResults = {};
  for (const theme of themeNames) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(theme)})`);
    await evalJson('window.__chromeApi.setReadingTheme("white")');
    topThemeResults[theme] = await measureTopTargetsForCurrentTheme(theme);
  }

  const topCrossReadingConfigs = [
    { key: "light-gray", hostTheme: "light-normal", readingTheme: "gray" },
    { key: "light-dark", hostTheme: "light-normal", readingTheme: "dark" },
    { key: "dark-sepia", hostTheme: "dark-low-contrast", readingTheme: "sepia" },
    { key: "dark-green", hostTheme: "dark-low-contrast", readingTheme: "green" },
  ];
  const topCrossReadingResults = {};
  for (const cfg of topCrossReadingConfigs) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(cfg.hostTheme)})`);
    await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(cfg.readingTheme)})`);
    topCrossReadingResults[cfg.key] = await measureTopTargetsForCurrentTheme(cfg.key);
  }
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');

  // Verify desktop gap consistency at 1131x800 as well as 1440x900
  await browser("set", "viewport", "1131", "800");
  const topGeo1131 = await evalJson("window.__chromeApi.inspectTopChromeState()");
  await browser("set", "viewport", "1440", "900");

  const topVarFollow = await evalJson("window.__chromeApi.checkTopVariableFollow()");
  const topDarkShellCheck = await evalJson("window.__chromeApi.checkTopDarkShellInReadingThemes()");
  const topDyeIsolation = await evalJson("window.__chromeApi.checkTopTokenDyeIsolation()");

  // ---- Assertion 6: Toolbar zero-occlusion in traditional (1280x800, 900x760) & scene (1280x800, 1440x900) ----
  const topZeroOcclusion = { traditional: {}, scenes: {} };
  for (const [w, h] of [[1280, 800], [900, 760]]) {
    await browser("set", "viewport", String(w), String(h));
    const key = `${w}x${h}`;
    topZeroOcclusion.traditional[key] = await evalJson('window.__chromeApi.inspectToolbarZeroOcclusion("traditional")');
    if (screenshotDir) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-trad-${key}.png`));
    }
  }
  for (const [w, h] of [[1280, 800], [1440, 900]]) {
    await browser("set", "viewport", String(w), String(h));
    const key = `${w}x${h}`;
    topZeroOcclusion.scenes[key] = await evalJson('window.__chromeApi.inspectToolbarZeroOcclusion("scenes")');
    if (screenshotDir && key === "1280x800") {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-${key}.png`));
    }
  }
  // ---- Assertion 7: Scene mode W >= 890px zero-intrusion & 4-way zero-overlap (Tier 1 + Tier 2 + 1280 split 900) ----
  const sceneDestNoHijack = {};
  const sceneNonIntrusionCases = [
    { key: "900x760", w: 900, h: 760, containerWidth: null },
    { key: "930x800", w: 930, h: 800, containerWidth: null },
    { key: "1000x800", w: 1000, h: 800, containerWidth: null },
    { key: "1280x800", w: 1280, h: 800, containerWidth: null },
    { key: "1440x900", w: 1440, h: 900, containerWidth: null },
    { key: "1280x800-split900", w: 1280, h: 800, containerWidth: 900 },
  ];
  for (const cfg of sceneNonIntrusionCases) {
    await browser("set", "viewport", String(cfg.w), String(cfg.h));
    await evalJson(`window.__chromeApi.setWorkspaceContainerWidth(${cfg.containerWidth === null ? "null" : cfg.containerWidth})`);
    sceneDestNoHijack[cfg.key] = await evalJson("window.__chromeApi.inspectSceneDestNoHijack()");
    if (screenshotDir) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-tier-${cfg.key}.png`));
    }
  }
  await evalJson("window.__chromeApi.setWorkspaceContainerWidth(null)");

  // ---- Assertion 8: 900 / 930 / 1000px real interactive non-hijack (tab add, mindmap menu, scroll text select, 900px node drag) ----
  const sceneBodyInteraction = {};
  for (const [w, h] of [[900, 760], [930, 800], [1000, 800]]) {
    const key = `${w}x${h}`;
    await browser("set", "viewport", String(w), String(h));

    // (a) Document tab "打开或添加文档" clickable
    const tabAddPrep = await evalJson("window.__chromeApi.prepareSceneTabAddProbe()");
    let tabAddVerify = { clicked: false, hijackedByDestMenu: false, menuItems: [], passed: false };
    if (tabAddPrep.found) {
      await browser("mouse", "move", String(tabAddPrep.cx), String(tabAddPrep.cy));
      await browser("mouse", "down", "left");
      await browser("mouse", "up", "left");
      tabAddVerify = await evalJson("window.__chromeApi.verifySceneTabAddClicked()");
    }

    // (b) Mindmap menu "主脑图" clickable
    const mapMenuPrep = await evalJson("window.__chromeApi.prepareSceneMindmapMenuProbe()");
    if (screenshotDir) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-mapmenu-before-${key}.png`));
    }
    let mapMenuVerify = { menuItems: [], hasMainMap: false, hijackedByDestMenu: false, passed: false };
    if (mapMenuPrep.found) {
      await browser("mouse", "move", String(mapMenuPrep.cx), String(mapMenuPrep.cy));
      await browser("mouse", "down", "left");
      await browser("mouse", "up", "left");
      mapMenuVerify = await evalJson("window.__chromeApi.verifySceneMindmapMenuOpened()");
      if (screenshotDir) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-mapmenu-after-${key}.png`));
      }
      await evalJson("window.__chromeApi.closeTestMenus()");
    }

    // (c) Scroll-through reader body text selection unhijacked
    const scrollPrep = await evalJson(`window.__chromeApi.prepareSceneReaderScrollSelectProbe(${w})`);
    let scrollResult = { selectedText: "", selectedLength: 0, hijackedByDestMenu: false, passed: false };
    if (scrollPrep.ready) {
      const midX = Math.round((scrollPrep.startX + scrollPrep.endX) / 2);
      await browser("mouse", "move", String(scrollPrep.startX), String(scrollPrep.yTarget));
      await browser("mouse", "down", "left");
      await browser("mouse", "move", String(midX), String(scrollPrep.yTarget));
      await browser("mouse", "move", String(scrollPrep.endX), String(scrollPrep.yTarget));
      await browser("mouse", "up", "left");
      if (screenshotDir) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-scroll-select-${key}.png`));
      }
      scrollResult = await evalJson("window.__chromeApi.readSceneReaderSelection()");
    }

    // (d) 900px mindmap node drag unhijacked
    let mindmapDrag900 = null;
    if (w === 900) {
      const dragPrep = await evalJson("window.__chromeApi.prepareSceneMindmapDragProbe900()");
      if (screenshotDir) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-drag-before-900x760.png`));
      }
      let dragResult = { beforeX: 0, beforeY: 0, afterX: 0, afterY: 0, dx: 0, dy: 0, movedDist: 0, hijackedByDestMenu: false, passed: false };
      if (dragPrep.ready) {
        const midX = Math.round((dragPrep.dragX + dragPrep.dropX) / 2);
        const midY = Math.round((dragPrep.dragY + dragPrep.dropY) / 2);
        await browser("mouse", "move", String(dragPrep.dragX), String(dragPrep.dragY));
        await browser("mouse", "down", "left");
        await browser("mouse", "move", String(midX), String(midY));
        await browser("mouse", "move", String(dragPrep.dropX), String(dragPrep.dropY));
        await browser("mouse", "up", "left");
        dragResult = await evalJson(`window.__chromeApi.readSceneMindmapDragResult900(${dragPrep.beforeX}, ${dragPrep.beforeY})`);
        if (screenshotDir) {
          await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-drag-after-900x760.png`));
        }
      }
      mindmapDrag900 = { prep: dragPrep, result: dragResult, passed: Boolean(dragPrep.ready && dragPrep.hitIsNode && dragResult.passed) };
    }

    sceneBodyInteraction[key] = {
      docTabAdd: { prep: tabAddPrep, verify: tabAddVerify, passed: Boolean(tabAddPrep.found && tabAddPrep.isHit && tabAddVerify.passed) },
      mindmapMenu: {
        prep: mapMenuPrep,
        verify: mapMenuVerify,
        passed: Boolean(
          mapMenuPrep.found &&
            mapMenuPrep.isHit &&
            mapMenuPrep.destOverlap === 0 &&
            mapMenuPrep.followOverlap === 0 &&
            mapMenuVerify.passed,
        ),
      },
      readerScrollSelect: { prep: scrollPrep, result: scrollResult, passed: Boolean(scrollPrep.ready && scrollPrep.hitIsReaderText && scrollResult.passed) },
      ...(mindmapDrag900 ? { mindmapDrag900 } : {}),
    };
  }

  // ---- Assertion 9 (R2-BUG-04): Cross-refresh-window long-press click stability at 900x760 ----
  await browser("set", "viewport", "900", "760");
  const raceInit = await evalJson("window.__chromeApi.prepareSceneMindmapMenuProbe()");
  const runMindmapMenuHoldTrials = async (holdMs, trials) => {
    const records = [];
    for (let i = 1; i <= trials; i++) {
      const prep = await evalJson("window.__chromeApi.focusMindmapInkCanvasForRace()");
      if (!prep.ready) {
        records.push({ trial: i, holdMs, ready: false, reason: prep.reason, opened: false });
        continue;
      }
      await browser("mouse", "move", String(prep.cx), String(prep.cy));
      const startedAt = Date.now();
      await browser("mouse", "down", "left");
      await evalJson(`window.__chromeApi.waitActiveInPage(${holdMs})`);
      await browser("mouse", "up", "left");
      const elapsedMs = Date.now() - startedAt;
      const raceProbe = await evalJson("window.__chromeApi.collectMindmapRaceProbe()");
      const verify = await evalJson("window.__chromeApi.verifySceneMindmapMenuOpened()");
      let mainItemClick = null;
      if (verify.passed && i === 1 && holdMs === 220) {
        mainItemClick = await evalJson("window.__chromeApi.clickMindmapMenuMainItem()");
      }
      await evalJson("window.__chromeApi.closeTestMenus()");
      records.push({
        trial: i,
        holdMs,
        elapsedMs,
        activeIsInk: prep.activeIsInk,
        activeAria: prep.activeAria,
        renderTimerPendingBefore: prep.renderTimerPending,
        hitTag: prep.hitTag,
        hitClass: prep.hitClass,
        raceProbe,
        opened: Boolean(verify.passed),
        menuItems: verify.menuItems,
        ...(mainItemClick ? { mainItemClick } : {}),
      });
    }
    return records;
  };
  const hold220Trials = await runMindmapMenuHoldTrials(220, 6);
  const hold95Trials = await runMindmapMenuHoldTrials(95, 12);
  const hold220Passed = hold220Trials.filter((r) => r.opened).length;
  const hold95Passed = hold95Trials.filter((r) => r.opened).length;
  const mainItemClicked = hold220Trials.some((r) => r.mainItemClick?.clicked);
  const mindmapMenuDomStability = await evalJson("window.__chromeApi.verifyMindmapMenuDomStability()");
  const mindmapMenuClickRace = {
    viewport: [900, 760],
    raceInit,
    hold220: { passed: hold220Passed, total: 6, required: 6, trials: hold220Trials },
    hold95: { passed: hold95Passed, total: 12, required: 11, trials: hold95Trials },
    mainItemClicked,
    domStability: mindmapMenuDomStability,
    passed: hold220Passed === 6 && hold95Passed >= 11 && mainItemClicked && Boolean(mindmapMenuDomStability.passed),
  };

  // ---- Tier 3 Narrow Viewports (756x851, 756x427, 380x700) ----
  const tier3NarrowLayout = {};
  for (const [w, h] of [[756, 851], [756, 427], [380, 700]]) {
    const key = `${w}x${h}`;
    await browser("set", "viewport", String(w), String(h));
    tier3NarrowLayout[key] = await evalJson("window.__chromeApi.inspectTier3NarrowLayout()");
    if (screenshotDir) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-scene-tier3-${key}.png`));
    }
  }
  await browser("set", "viewport", "1440", "900");

  // ---- Segment 3: bottom-capsule (R2-UI-03) ----
  const bottomModeInit = await evalJson("window.__chromeApi.enterBottomCapsuleMode()");
  const bottomScenes = ["excerpt", "handwriting", "organize", "recall"];

  async function measureBottomTarget(selector, index, checkHoverChange, minRatio) {
    const center = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(selector)}, ${index})`);
    if (!center) return { missing: true, selector, passed: false };

    await browser("mouse", "move", "10", "10");
    await browser("eval", "document.activeElement?.blur?.()");
    const normal = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);

    // Real :focus-visible via keyboard Tab from immediate predecessor
    const prep = await evalJson(`window.__chromeApi.focusTopTargetPredecessor(${JSON.stringify(selector)}, ${index})`);
    let focusVisible = null;
    if (prep.hasPrev) {
      for (let step = 0; step < 6; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
        if (focusVisible?.matchesFocusVisible) break;
      }
    }
    if (!focusVisible?.matchesFocusVisible) {
      await browser("press", "Tab");
      await browser("eval", `document.querySelectorAll(${JSON.stringify(selector)})[${index}]?.focus?.()`);
      focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
    }
    await browser("eval", "document.activeElement?.blur?.()");

    // Real :hover
    await browser("mouse", "move", String(center.x), String(center.y));
    const hover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);

    // Real :active (press & release off-element to avoid click side-effects)
    await browser("mouse", "down", "left");
    const active = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
    await browser("mouse", "move", "10", "10");
    await browser("mouse", "up", "left");

    const normalOk = normal.ratio >= minRatio;
    const hoverOk = hover.ratio >= minRatio;
    const focusOk = focusVisible.ratio >= minRatio;
    const activeOk = active.ratio >= minRatio;
    const focusRingOk = focusVisible.matchesFocusVisible && focusVisible.outlineRatio >= 3.0;
    const hoverBgChanged = checkHoverChange ? hover.matchesHover && hover.ownBg !== normal.ownBg : true;
    return {
      selector,
      minRatio,
      normal,
      hover,
      focusVisible,
      active,
      focusRingOk,
      hoverBgChanged,
      passed: normalOk && hoverOk && focusOk && activeOk && focusRingOk && hoverBgChanged,
    };
  }

  const bottomMatrixConfigs = [
    { key: "light-normal", hostTheme: "light-normal", readingTheme: "white", expectDarkShell: false, expectPressedDark: false },
    { key: "dark-low-contrast", hostTheme: "dark-low-contrast", readingTheme: "white", expectDarkShell: true, expectPressedDark: true },
    { key: "high-contrast", hostTheme: "high-contrast", readingTheme: "white", expectDarkShell: false, expectPressedDark: false },
    { key: "light-gray", hostTheme: "light-normal", readingTheme: "gray", expectDarkShell: true, expectPressedDark: false },
    { key: "light-dark", hostTheme: "light-normal", readingTheme: "dark", expectDarkShell: true, expectPressedDark: false },
    { key: "dark-sepia", hostTheme: "dark-low-contrast", readingTheme: "sepia", expectDarkShell: true, expectPressedDark: true },
    { key: "dark-green", hostTheme: "dark-low-contrast", readingTheme: "green", expectDarkShell: true, expectPressedDark: true },
  ];

  const bottomMatrixResults = {};
  for (const cfg of bottomMatrixConfigs) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(cfg.hostTheme)})`);
    await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(cfg.readingTheme)})`);
    const scenesResult = {};
    for (const sceneId of bottomScenes) {
      await evalJson(`window.__chromeApi.selectBottomScene(${JSON.stringify(sceneId)}, true)`);
      await browser("mouse", "move", "10", "10");
      await browser("eval", "document.activeElement?.blur?.()");
      const snapshot = await evalJson("window.__chromeApi.inspectBottomSceneState()");

      if (screenshotDir) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-bottom-${cfg.key}-${sceneId}-normal.png`));
      }

      const tabSelected = await measureBottomTarget('.ms-bottom-scene-tab[aria-selected="true"]', 0, false, 4.5);
      const tabUnselected = await measureBottomTarget('.ms-bottom-scene-tab[aria-selected="false"]', 0, true, 4.5);
      const toolUnpressed = await measureBottomTarget(
        '.ms-bottom-scene-tools button.ms-bottom-action:not(:disabled):not([aria-pressed="true"]):not(.ms-bottom-overflow-toggle)',
        0,
        true,
        3.0,
      );
      const toolPressed = await measureBottomTarget(
        '.ms-bottom-scene-tools button.ms-bottom-action[aria-pressed="true"]:not(:disabled)',
        0,
        true,
        3.0,
      );

      let extraSpecial = null;
      if (sceneId === "handwriting") {
        extraSpecial = await measureBottomTarget('.ms-bottom-scene-tools button.ms-bottom-action[aria-label="荧光笔"]', 0, true, 3.0);
      } else if (sceneId === "excerpt") {
        await evalJson("window.__chromeApi.setTitleLinksPressed(true)");
        extraSpecial = await measureBottomTarget('.ms-bottom-scene-tools button.ms-bottom-action[aria-label="标题链接"]', 0, true, 3.0);
        await evalJson("window.__chromeApi.setTitleLinksPressed(false)");
      }

      if (screenshotDir && sceneId === "excerpt" && ["light-normal", "dark-low-contrast", "high-contrast", "dark-sepia"].includes(cfg.key)) {
        const hoverCenter = await evalJson('window.__chromeApi.getTopTargetCenter(".ms-bottom-scene-tab[aria-selected=\\"false\\"]", 0)');
        if (hoverCenter) {
          await browser("mouse", "move", String(hoverCenter.x), String(hoverCenter.y));
          await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-bottom-${cfg.key}-hover-tab.png`));
          await browser("mouse", "move", "10", "10");
        }
      }

      const darkShellOk = cfg.expectDarkShell ? Boolean(snapshot.darkShell?.isDark92) : true;
      const pressedDarkOk = cfg.expectPressedDark ? Boolean(snapshot.pressedDarkShell?.isDark92) : true;

      scenesResult[sceneId] = {
        snapshot,
        darkShellOk,
        pressedDarkOk,
        tabSelected,
        tabUnselected,
        toolUnpressed,
        toolPressed,
        ...(extraSpecial ? { extraSpecial } : {}),
        passed:
          darkShellOk &&
          pressedDarkOk &&
          tabSelected.passed &&
          tabUnselected.passed &&
          toolUnpressed.passed &&
          toolPressed.passed &&
          (extraSpecial ? extraSpecial.passed : true),
      };
    }
    bottomMatrixResults[cfg.key] = scenesResult;
  }

  // Overflow menu contrast + hover + focus + dark shell across 3 themes x 4 cross-reading themes (at narrow 460x800)
  await browser("set", "viewport", "460", "800");
  const bottomOverflowContrastResults = {};
  for (const cfg of bottomMatrixConfigs) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(cfg.hostTheme)})`);
    await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(cfg.readingTheme)})`);
    const openInfo = await evalJson("window.__chromeApi.ensureOverflowMenuOpenWithPressedItem()");
    const menuInfo = await evalJson("window.__chromeApi.inspectBottomOverflowMenu()");
    if (screenshotDir && ["light-normal", "dark-low-contrast", "high-contrast", "light-gray", "dark-sepia"].includes(cfg.key)) {
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-bottom-overflow-${cfg.key}.png`));
    }
    const itemUnpressed = await measureBottomTarget('.ms-bottom-overflow-menu .ms-bottom-overflow-item:not(:disabled):not([aria-pressed="true"])', 0, true, 4.5);
    // Re-open menu if mouse/focus interaction closed it
    await evalJson("window.__chromeApi.ensureOverflowMenuOpenWithPressedItem()");
    const itemPressed = await measureBottomTarget('.ms-bottom-overflow-menu .ms-bottom-overflow-item[aria-pressed="true"]:not(:disabled)', 0, true, 4.5);
    await browser("press", "Escape");
    await evalJson("window.__chromeApi.setTitleLinksPressed(false)");
    const menuDarkShellOk = cfg.expectDarkShell ? Boolean(menuInfo.darkShell?.isDark92) : true;
    bottomOverflowContrastResults[cfg.key] = {
      openInfo,
      menuDarkShell: menuInfo.darkShell,
      menuDarkShellOk,
      itemUnpressed,
      itemPressed,
      passed: openInfo.open && menuDarkShellOk && itemUnpressed.passed && itemPressed.passed,
    };
  }

  // Overflow menu functional click / bounds / non-hijack across ALL 4 scenes at 420x800
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');
  await browser("set", "viewport", "420", "800");
  const bottomOverflowFunctional = {};
  for (const sceneId of bottomScenes) {
    const togglePrep = await evalJson(`window.__chromeApi.prepareBottomOverflowToggle(${JSON.stringify(sceneId)})`);
    let menuCheck = { open: false, allHeightOk: false, allInViewport: false, allHit: false, menuInViewport: false, firstClickable: null };
    let clickVerify = { passed: false };
    let dismissCheck = { passed: false };
    if (togglePrep.found && togglePrep.isHit) {
      await browser("mouse", "move", String(togglePrep.cx), String(togglePrep.cy));
      await browser("mouse", "down", "left");
      await browser("mouse", "up", "left");
      menuCheck = await evalJson("window.__chromeApi.inspectBottomOverflowMenu()");
      if (screenshotDir && sceneId === "excerpt") {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-bottom-overflow-420-${sceneId}.png`));
      }
      if (menuCheck.open && menuCheck.firstClickable) {
        const target = menuCheck.firstClickable;
        await browser("mouse", "move", String(target.cx), String(target.cy));
        await browser("mouse", "down", "left");
        await browser("mouse", "up", "left");
        clickVerify = await evalJson(
          `window.__chromeApi.verifyBottomOverflowItemClicked(${JSON.stringify(target.msTool)}, ${JSON.stringify(target.pressed)}, ${JSON.stringify(menuCheck.beforeReaderTool)}, ${JSON.stringify(menuCheck.beforeNav)})`,
        );
      }
      await evalJson(`window.__chromeApi.prepareBottomOverflowToggle(${JSON.stringify(sceneId)})`);
      dismissCheck = await evalJson("window.__chromeApi.testBottomOverflowDismiss()");
    }
    bottomOverflowFunctional[sceneId] = {
      togglePrep,
      menuCheck,
      clickVerify,
      dismissCheck,
      passed: Boolean(
        togglePrep.found &&
          togglePrep.noClip &&
          togglePrep.inViewport &&
          togglePrep.isHit &&
          menuCheck.open &&
          menuCheck.menuInViewport &&
          menuCheck.allHeightOk &&
          menuCheck.allInViewport &&
          menuCheck.allHit &&
          clickVerify.passed &&
          dismissCheck.passed,
      ),
    };
  }

  // Inline textbox single-slot mutex (UI-03) at both narrow (420x800) and desktop (1440x900)
  const bottomInlineMutexNarrow = await evalJson("window.__chromeApi.checkInlineTextSingleSlotMutex()");
  await browser("set", "viewport", "1440", "900");
  const bottomInlineMutexDesktop = await evalJson("window.__chromeApi.checkInlineTextSingleSlotMutex()");

  // Bottom variable live follow & --ms-bottom-* dye isolation
  const bottomVarFollow = await evalJson("window.__chromeApi.checkBottomVariableFollow()");
  const bottomDyeIsolation = await evalJson("window.__chromeApi.checkTokenDyeIsolation()");

  // ---- Permanent R2-UI-03 Rework Guards (B6 / B7 / B8) ----
  const allHostThemes = ["light-normal", "dark-low-contrast", "high-contrast"];
  const allReadingThemes = ["white", "sepia", "gray", "dark", "green"];

  async function measureCleanPenTarget(selector, index) {
    const center = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(selector)}, ${index})`);
    if (!center) return { missing: true, selector, passed: false };

    await browser("mouse", "move", "200", "200");
    await browser("eval", "document.activeElement?.blur?.()");
    const normal = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);

    const prep = await evalJson(`window.__chromeApi.focusTopTargetPredecessor(${JSON.stringify(selector)}, ${index})`);
    let focusVisible = null;
    if (prep.hasPrev) {
      for (let step = 0; step < 8; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
        if (focusVisible?.matchesFocusVisible) break;
      }
    } else {
      await browser("eval", "document.activeElement?.blur?.()");
      for (let step = 0; step < 8; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
        if (focusVisible?.matchesFocusVisible) break;
      }
    }
    if (!focusVisible?.matchesFocusVisible) {
      await browser("press", "Tab");
      await browser("eval", `document.querySelectorAll(${JSON.stringify(selector)})[${index}]?.focus?.()`);
      focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
    }
    await browser("eval", "document.activeElement?.blur?.()");

    await browser("mouse", "move", String(center.x), String(center.y));
    const hover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);

    await browser("mouse", "down", "left");
    const active = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(selector)}, ${index})`);
    await browser("mouse", "move", "200", "200");
    await browser("mouse", "up", "left");

    const normalOk = normal.ratio >= 4.5;
    const hoverOk = hover.ratio >= 4.5;
    const focusOk = focusVisible.ratio >= 4.5;
    const activeOk = active.ratio >= 4.5;
    const focusRingOk = focusVisible.matchesFocusVisible && focusVisible.outlineRatio >= 3.0;
    const hoverBgChanged = hover.matchesHover && hover.ownBg !== normal.ownBg;
    const activeMatched = active.matchesActive;
    return {
      selector,
      normal,
      hover,
      focusVisible,
      active,
      focusRingOk,
      hoverBgChanged,
      activeMatched,
      passed: normalOk && hoverOk && focusOk && activeOk && focusRingOk && hoverBgChanged && activeMatched,
    };
  }

  async function measureCleanHandleAllStates() {
    const center = await evalJson('window.__chromeApi.getTopTargetCenter(".ms-clean-view-handle", 0)');
    if (!center) return { missing: true, passed: false };

    await browser("mouse", "move", "200", "200");
    await browser("eval", "document.activeElement?.blur?.()");
    const normal = await evalJson("window.__chromeApi.measureCleanHandle()");

    const prep = await evalJson('window.__chromeApi.focusTopTargetPredecessor(".ms-clean-view-handle", 0)');
    let focusVisible = null;
    if (prep.hasPrev) {
      for (let step = 0; step < 8; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson("window.__chromeApi.measureCleanHandle()");
        if (focusVisible?.matchesFocusVisible) break;
      }
    } else {
      await browser("eval", "document.activeElement?.blur?.()");
      for (let step = 0; step < 8; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson("window.__chromeApi.measureCleanHandle()");
        if (focusVisible?.matchesFocusVisible) break;
      }
    }
    if (!focusVisible?.matchesFocusVisible) {
      await browser("press", "Tab");
      await browser("eval", 'document.querySelector(".ms-clean-view-handle")?.focus?.()');
      focusVisible = await evalJson("window.__chromeApi.measureCleanHandle()");
    }
    await browser("eval", "document.activeElement?.blur?.()");

    await browser("mouse", "move", String(center.x), String(center.y));
    const hover = await evalJson("window.__chromeApi.measureCleanHandle()");

    await browser("mouse", "down", "left");
    const active = await evalJson("window.__chromeApi.measureCleanHandle()");
    await browser("mouse", "move", "200", "200");
    await browser("mouse", "up", "left");

    const barNormalOk = normal.barRatio >= 3.0;
    const barHoverOk = hover.barRatio >= 3.0;
    const barActiveOk = active.barRatio >= 3.0;
    const focusRingOk = focusVisible.matchesFocusVisible && focusVisible.outlineRatio >= 3.0;
    const hoverBgChanged = hover.matchesHover && hover.ownBg !== normal.ownBg;
    const activeMatched = active.matchesActive;
    return {
      normal,
      hover,
      focusVisible,
      active,
      barNormalOk,
      barHoverOk,
      barActiveOk,
      focusRingOk,
      hoverBgChanged,
      activeMatched,
      passed: barNormalOk && barHoverOk && barActiveOk && focusRingOk && hoverBgChanged && activeMatched,
    };
  }

  // B6: Clean pen strip 3 host themes x 5 reading themes (15 combos)
  await browser("set", "viewport", "1440", "900");
  const cleanPenInit = await evalJson("window.__chromeApi.setCleanViewMode(true, true)");
  const bottomCleanPenResults = {};
  for (const hostTheme of allHostThemes) {
    for (const readingTheme of allReadingThemes) {
      const key = `${hostTheme}/${readingTheme}`;
      await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(hostTheme)})`);
      await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(readingTheme)})`);
      const unpressed = await measureCleanPenTarget('.ms-clean-pen-strip .ms-clean-pen-action:not([aria-pressed="true"])', 0);
      const pressed = await measureCleanPenTarget('.ms-clean-pen-strip .ms-clean-pen-action[aria-pressed="true"]', 0);
      bottomCleanPenResults[key] = {
        unpressed,
        pressed,
        passed: Boolean(cleanPenInit.stripVisible && unpressed.passed && pressed.passed),
      };
    }
  }

  // B7: Clean view handle (normal mode + .is-clean-view) x 15 combos
  const bottomCleanHandleResults = { normal: {}, clean: {} };
  for (const mode of ["normal", "clean"]) {
    const modeInit = await evalJson(`window.__chromeApi.setCleanViewMode(${mode === "clean"}, false)`);
    for (const hostTheme of allHostThemes) {
      for (const readingTheme of allReadingThemes) {
        const key = `${hostTheme}/${readingTheme}`;
        await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(hostTheme)})`);
        await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(readingTheme)})`);
        const sample = await measureCleanHandleAllStates();
        bottomCleanHandleResults[mode][key] = {
          modeInit,
          ...sample,
          passed: Boolean(modeInit.handleVisible && sample.passed),
        };
      }
    }
  }
  await evalJson("window.__chromeApi.setCleanViewMode(false, false)");

  // B8: High-contrast host + gray reading theme, all 4 scenes selected tab real Tab :focus-visible ring >= 3.0:1
  await evalJson('window.__chromeApi.setTheme("high-contrast")');
  await evalJson('window.__chromeApi.setReadingTheme("gray")');
  const bottomHighContrastGrayTabs = {};
  for (const sceneId of bottomScenes) {
    await evalJson(`window.__chromeApi.selectBottomScene(${JSON.stringify(sceneId)}, false)`);
    await browser("mouse", "move", "200", "200");
    await browser("eval", "document.activeElement?.blur?.()");
    const tabSel = `.ms-bottom-scene-tab[data-scene-id="${sceneId}"][aria-selected="true"]`;
    const prep = await evalJson(`window.__chromeApi.focusTopTargetPredecessor(${JSON.stringify(tabSel)}, 0)`);
    let focusVisible = null;
    let usedRealTab = false;
    if (prep.found) {
      if (!prep.hasPrev) await browser("eval", "document.activeElement?.blur?.()");
      for (let step = 0; step < 8; step++) {
        await browser("press", "Tab");
        focusVisible = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(tabSel)}, 0)`);
        if (focusVisible?.matchesFocusVisible) {
          usedRealTab = true;
          break;
        }
      }
    }
    await browser("eval", "document.activeElement?.blur?.()");
    bottomHighContrastGrayTabs[sceneId] = {
      usedRealTab,
      focusVisible,
      passed: Boolean(usedRealTab && focusVisible?.matchesFocusVisible && focusVisible.outlineRatio >= 3.0 && focusVisible.ratio >= 4.5),
    };
  }
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');

  // ---- Permanent R2-BUG-05 Continuous Excerpt Status Capsule Guard (B9) ----
  const b9Viewports = [
    { key: "1512x851", w: 1512, h: 851 },
    { key: "1280x800", w: 1280, h: 800 },
    { key: "900x760", w: 900, h: 760 },
    { key: "756x851", w: 756, h: 851 },
    { key: "380x700", w: 380, h: 700 },
  ];
  const b9Scenarios = [
    { key: "standard-excerpt", templateId: "standard", sceneId: "excerpt" },
    { key: "rwr-writing", templateId: "read-write-recall", sceneId: "writing" },
  ];

  // B9-1: 5 viewports x 2 scenes single-line zero-clip & structure placement
  const b9ViewportResults = {};
  for (const vp of b9Viewports) {
    await browser("set", "viewport", String(vp.w), String(vp.h));
    b9ViewportResults[vp.key] = {};
    for (const sc of b9Scenarios) {
      await evalJson(`window.__chromeApi.setContinuousScenario(${JSON.stringify(sc.templateId)}, ${JSON.stringify(sc.sceneId)}, true)`);
      const snap = await evalJson("window.__chromeApi.inspectContinuousStatus()");
      b9ViewportResults[vp.key][sc.key] = snap;
      if (screenshotDir && ((vp.key === "1280x800" && sc.key === "rwr-writing") || (vp.key === "380x700" && sc.key === "standard-excerpt"))) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b9-${vp.key}-${sc.key}.png`));
      }
      await evalJson(`window.__chromeApi.setContinuousScenario(${JSON.stringify(sc.templateId)}, ${JSON.stringify(sc.sceneId)}, false)`);
    }
  }

  // B9-3: Primary capsule zero right-shift across toggle (1512x851 & 1280x800, standard/excerpt)
  const b9ShiftResults = {};
  for (const vp of [
    { key: "1512x851", w: 1512, h: 851 },
    { key: "1280x800", w: 1280, h: 800 },
  ]) {
    await browser("set", "viewport", String(vp.w), String(vp.h));
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');
    const before = await evalJson("window.__chromeApi.inspectContinuousStatus()");
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", true)');
    const active = await evalJson("window.__chromeApi.inspectContinuousStatus()");
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');
    const after = await evalJson("window.__chromeApi.inspectContinuousStatus()");
    b9ShiftResults[vp.key] = { before, active, after };
  }

  // B9-2 & B9-4: Real click start/finish, count 0 -> 1 -> 2, reader clearance & 4 mode linkages at 1280x800
  await browser("set", "viewport", "1280", "800");
  await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');
  const b9ClearanceBefore = await evalJson("window.__chromeApi.inspectContinuousStatus()");
  const b9StartToggle = await evalJson("window.__chromeApi.clickContinuousToggleButton()");
  const b9Count0 = await evalJson("window.__chromeApi.inspectContinuousStatus()");
  await evalJson("window.__chromeApi.pushContinuousParagraph(1)");
  const b9Count1 = await evalJson("window.__chromeApi.inspectContinuousStatus()");
  await evalJson("window.__chromeApi.pushContinuousParagraph(2)");
  const b9Count2 = await evalJson("window.__chromeApi.inspectContinuousStatus()");
  const b9ModeLinkage = await evalJson("window.__chromeApi.testContinuousModeLinkage()");

  // Real Chromium mouse click on the "完成" button center
  let b9RealClickFinish = { clicked: false, center: null, hitSelfBeforeClick: false, afterClick: null };
  if (b9Count2?.finishBtn?.center) {
    const c = b9Count2.finishBtn.center;
    await browser("mouse", "move", String(c.x), String(c.y));
    await browser("mouse", "down", "left");
    await browser("mouse", "up", "left");
    await browser("mouse", "move", "10", "10");
    const afterClick = await evalJson("window.__chromeApi.inspectContinuousStatus()");
    b9RealClickFinish = {
      clicked: true,
      center: c,
      hitSelfBeforeClick: Boolean(b9Count2.finishBtn.hitSelf),
      afterClick,
    };
  }
  const b9ClearanceAfter = await evalJson("window.__chromeApi.inspectContinuousStatus()");

  // B9-5: 3 host themes x 5 reading themes (15 combos) contrast, focus ring, real hover bg change & dark shell
  await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", true)');
  const b9ThemeMatrix = {};
  for (const hostTheme of allHostThemes) {
    for (const readingTheme of allReadingThemes) {
      const key = `${hostTheme}/${readingTheme}`;
      await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(hostTheme)})`);
      await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(readingTheme)})`);
      await browser("mouse", "move", "10", "10");
      await browser("eval", "document.activeElement?.blur?.()");
      const snap = await evalJson("window.__chromeApi.inspectContinuousStatus()");
      const labelSel = snap?.hasLabelClass ? ".ms-bottom-continuous-label" : '.ms-bottom-capsule-shell [role="status"]';
      const finishSel = snap?.finishBtn?.hasFinishClass
        ? ".ms-bottom-continuous-finish"
        : '.ms-bottom-capsule-shell [role="status"] button[aria-label="完成连续摘录"]';
      const labelContrast = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(labelSel)}, 0)`);
      const finishStates = await measureCleanPenTarget(finishSel, 0);
      const expectDarkShell = hostTheme === "dark-low-contrast" || readingTheme === "gray" || readingTheme === "dark";
      const darkShellOk = !expectDarkShell || Boolean(snap?.statusDarkShell?.isDark92);
      const labelOk = Boolean(labelContrast && labelContrast.ratio >= 4.5);
      const finishShadowOk =
        Boolean(finishStates?.normal && finishStates.normal.boxShadow === "none") &&
        Boolean(finishStates?.hover && finishStates.hover.boxShadow === "none") &&
        Boolean(finishStates?.active && finishStates.active.boxShadow === "none");
      if (
        screenshotDir &&
        ["light-normal/white", "dark-low-contrast/white", "high-contrast/white", "light-normal/gray", "dark-low-contrast/sepia"].includes(key)
      ) {
        await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b9-1280-${key.replace("/", "-")}.png`));
      }
      b9ThemeMatrix[key] = {
        expectDarkShell,
        darkShell: snap?.statusDarkShell ?? null,
        darkShellOk,
        labelContrast,
        labelOk,
        finishStates,
        finishShadowOk,
        passed: Boolean(snap?.hasStatusClass && darkShellOk && labelOk && finishStates?.passed && finishShadowOk),
      };
    }
  }
  await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');

  // B9-5 Scope: Verify overflow menu (outside shell) & existing pressed tool keep baseline 20% hover while finish button scopes 18%
  const b9ScopeCombos = [
    { hostTheme: "light-normal", readingTheme: "gray", isDarkHost: false },
    { hostTheme: "light-normal", readingTheme: "dark", isDarkHost: false },
    { hostTheme: "high-contrast", readingTheme: "gray", isDarkHost: false },
    { hostTheme: "high-contrast", readingTheme: "dark", isDarkHost: false },
    { hostTheme: "dark-low-contrast", readingTheme: "gray", isDarkHost: true },
    { hostTheme: "dark-low-contrast", readingTheme: "dark", isDarkHost: true },
  ];
  const b9ScopeIsolation = {};
  for (const combo of b9ScopeCombos) {
    const key = `${combo.hostTheme}/${combo.readingTheme}`;
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(combo.hostTheme)})`);
    await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(combo.readingTheme)})`);

    // 1. Narrow viewport: open overflow menu outside shell & verify token + real item hover
    await browser("set", "viewport", "460", "800");
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');
    const menuSnap = await evalJson(`window.__chromeApi.inspectBottomScopeForHover(${combo.isDarkHost}, true)`);
    const unpressedItemSel = '.ms-bottom-overflow-menu .ms-bottom-overflow-item:not(:disabled):not([aria-pressed="true"])';
    const itemCenter = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(unpressedItemSel)}, 0)`);
    await browser("mouse", "move", "10", "10");
    const menuItemNormal = itemCenter ? await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(unpressedItemSel)}, 0)`) : null;
    let menuItemHover = null;
    if (itemCenter) {
      await browser("mouse", "move", String(itemCenter.x), String(itemCenter.y));
      menuItemHover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(unpressedItemSel)}, 0)`);
      await browser("mouse", "move", "10", "10");
    }
    const closeMenuRes = await evalJson("window.__chromeApi.closeBottomOverflowMenu()");

    // 2. Desktop viewport: existing pressed tool (continuous excerpt OFF) real hover
    await browser("set", "viewport", "1280", "800");
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');
    const pressedPrep = await evalJson("window.__chromeApi.ensurePressedExcerptTextTool()");
    const desktopSnap = await evalJson(`window.__chromeApi.inspectBottomScopeForHover(${combo.isDarkHost}, false)`);
    const pressedToolSel = '.ms-bottom-scene-tools button.ms-bottom-action[data-ms-tool="excerpt.text"][aria-pressed="true"]';
    const pressedCenter = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(pressedToolSel)}, 0)`);
    await browser("mouse", "move", "10", "10");
    const pressedToolNormal = pressedCenter ? await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(pressedToolSel)}, 0)`) : null;
    let pressedToolHover = null;
    if (pressedCenter) {
      await browser("mouse", "move", String(pressedCenter.x), String(pressedCenter.y));
      pressedToolHover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(pressedToolSel)}, 0)`);
      await browser("mouse", "move", "10", "10");
    }

    // 3. Desktop viewport: continuous excerpt finish button (continuous excerpt ON) real hover
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", true)');
    const finishSel = ".ms-bottom-capsule-shell button.ms-bottom-continuous-finish";
    const finishCenter = await evalJson(`window.__chromeApi.getTopTargetCenter(${JSON.stringify(finishSel)}, 0)`);
    await browser("mouse", "move", "10", "10");
    const finishNormal = finishCenter ? await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(finishSel)}, 0)`) : null;
    let finishHover = null;
    if (finishCenter) {
      await browser("mouse", "move", String(finishCenter.x), String(finishCenter.y));
      finishHover = await evalJson(`window.__chromeApi.measureTopSelector(${JSON.stringify(finishSel)}, 0)`);
      await browser("mouse", "move", "10", "10");
    }
    await evalJson('window.__chromeApi.setContinuousScenario("standard", "excerpt", false)');

    b9ScopeIsolation[key] = {
      isDarkHost: combo.isDarkHost,
      menuSnap,
      menuItemNormal,
      menuItemHover,
      menuClosed: Boolean(closeMenuRes?.closed),
      pressedPrep,
      desktopSnap,
      pressedToolNormal,
      pressedToolHover,
      finishNormal,
      finishHover,
    };
  }
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');
  const b9Divider = await verifyDividerControls();
  await browser("set", "viewport", "1440", "900");

  // ---- Permanent R2-UI-04 Bottom Liquid Glass & Zero-Tail-Protrusion Guard (B10) ----
  const b10StructureDesktop = {};
  for (const sceneId of bottomScenes) {
    await evalJson(`window.__chromeApi.selectBottomScene(${JSON.stringify(sceneId)}, true)`);
    b10StructureDesktop[sceneId] = await evalJson(`window.__chromeApi.inspectBottomB10Structure(${sceneId === "excerpt"})`);
  }
  await browser("set", "viewport", "380", "700");
  await evalJson('window.__chromeApi.selectBottomScene("excerpt", true)');
  const b10StructureNarrow380 = await evalJson("window.__chromeApi.inspectBottomB10Structure(false)");
  if (screenshotDir) {
    await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-narrow-380-light-white.png`));
  }
  await browser("set", "viewport", "1440", "900");

  const b10MaterialMatrix = {};
  const b10WorstContrastMatrix = {};
  const b10OverflowContrastMatrix = {};
  for (const hostTheme of allHostThemes) {
    for (const readingTheme of allReadingThemes) {
      const key = `${hostTheme}/${readingTheme}`;
      b10MaterialMatrix[key] = await evalJson(
        `window.__chromeApi.inspectBottomB10MaterialAndTier(${JSON.stringify(hostTheme)}, ${JSON.stringify(readingTheme)})`,
      );
      b10WorstContrastMatrix[key] = await evalJson(
        `window.__chromeApi.inspectBottomB10WorstBackdropContrast(${JSON.stringify(hostTheme)}, ${JSON.stringify(readingTheme)})`,
      );
    }
  }
  await browser("set", "viewport", "420", "800");
  for (const hostTheme of allHostThemes) {
    for (const readingTheme of allReadingThemes) {
      const key = `${hostTheme}/${readingTheme}`;
      b10OverflowContrastMatrix[key] = await evalJson(
        `window.__chromeApi.inspectBottomB10OverflowMenuContrast(${JSON.stringify(hostTheme)}, ${JSON.stringify(readingTheme)})`,
      );
    }
  }
  await browser("set", "viewport", "1440", "900");
  const b10LiveUnderlayBorders = await evalJson("window.__chromeApi.inspectBottomB10LiveUnderlayBorders()");

  // Cross-split translucent refraction screenshot matrix (7 host x reading combos at 1440x900, including high-contrast/sepia)
  if (screenshotDir) {
    await browser("set", "viewport", "1440", "900");
    await evalJson('window.__chromeApi.prepareCleanPenCapture("dark-low-contrast", "gray", false)');
    await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-clean-dark-gray.png`));
    await evalJson('window.__chromeApi.prepareCleanPenCapture("dark-low-contrast", "gray", true)');
    await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-clean-dark-gray-underlay.png`));
    await evalJson('window.__chromeApi.prepareCleanPenCapture("dark-low-contrast", "sepia", false)');
    await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-clean-dark-sepia.png`));
    await evalJson('window.__chromeApi.prepareCleanPenCapture("dark-low-contrast", "green", false)');
    await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-clean-dark-green.png`));
    await evalJson('window.__chromeApi.prepareCleanPenCapture("dark-low-contrast", "gray", false)');
    await evalJson("window.__chromeApi.setCleanViewMode(false, false)");
    await evalJson("window.__chromeApi.setupCrossSplitBackdrop(true)");
    const crossSplitCombos = [
      ["light-normal", "white"],
      ["light-normal", "sepia"],
      ["light-normal", "green"],
      ["dark-low-contrast", "white"],
      ["dark-low-contrast", "sepia"],
      ["high-contrast", "white"],
      ["high-contrast", "sepia"],
    ];
    for (const [ht, rt] of crossSplitCombos) {
      await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(ht)})`);
      await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(rt)})`);
      await evalJson('window.__chromeApi.selectBottomScene("excerpt", true)');
      await evalJson("window.__chromeApi.ensurePressedExcerptTextTool()");
      await browser("mouse", "move", "10", "10");
      await browser("eval", "document.activeElement?.blur?.()");
      await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-b10-crosssplit-${ht}-${rt}.png`));
    }
    await evalJson("window.__chromeApi.setupCrossSplitBackdrop(false)");
  }
  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');

  const m1 = await measureMapMatrix();
  const m1Isolation = await evalJson('window.__chromeApi.checkTokenDyeIsolation("--ms-map-menu-")');
  const topGlass = await runTopGlass();
  await evalJson("window.__chromeApi.cleanup()");
  await evalJson("window.__chromeApi.init()");
  const auxCards = await runAuxCards();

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

  // ---- Evaluate Binary Assertions (R2-UI-02: top-chrome) ----
  const t1Failures = [];
  if (Object.keys(CHROME_THEME_PRESETS["light-normal"].vars).length !== 0) {
    t1Failures.push("light-normal preset must have vars: {}");
  }
  if (lightInlineOverrides.count !== 0) {
    t1Failures.push(`light-normal body had inline custom vars: ${lightInlineOverrides.keys.join(",")}`);
  }
  if (obsidianCss.appCssReal && obsidianCss.appCssBytes !== 600178) {
    t1Failures.push(`expected real obsidian-1.15.1 app.css 600178 bytes, got ${obsidianCss.appCssBytes}`);
  }

  const t2Failures = [];
  if (topHardcodedColors.length !== 0) {
    t2Failures.push(`top-chrome hardcoded colors=${topHardcodedColors.length} (expected 0)`);
  }
  if (topBareCssContent.length !== 0) {
    t2Failures.push(`top-chrome CSS bare symbols=${topBareCssContent.map((x) => `L${x.line}:${x.val}`).join(", ")}`);
  }
  const topLightSnap = topThemeResults["light-normal"].normalSnapshot;
  if (topLightSnap.bareSymbolMatches.length !== 0) {
    t2Failures.push(`top-chrome DOM bare symbols=${topLightSnap.bareSymbolMatches.join(",")}`);
  }
  if (/[⌖⌄▾]/.test(topLightSnap.destBeforeContent || "")) {
    t2Failures.push(`excerpt-destination ::before still has bare symbol: ${topLightSnap.destBeforeContent}`);
  }
  if (topLightSnap.contextChevrons.length !== 4 || !topLightSnap.contextChevrons.every((c) => c.hasSvg && c.realLucide && !c.text)) {
    t2Failures.push(`context chevrons not real Lucide SVG: ${JSON.stringify(topLightSnap.contextChevrons)}`);
  }
  if (!topLightSnap.followHasSvg || !topLightSnap.followRealLucide || topLightSnap.followText !== "跟着选中" || topLightSnap.followAria !== "跟着选中") {
    t2Failures.push(
      `follow-selection icon/label mismatch: svg=${topLightSnap.followHasSvg} realLucide=${topLightSnap.followRealLucide} text=${JSON.stringify(topLightSnap.followText)} aria=${JSON.stringify(topLightSnap.followAria)}`,
    );
  }
  if (!topLightSnap.destHasSvg || !topLightSnap.destRealLucide || topLightSnap.destText !== "" || !topLightSnap.destAria.startsWith("摘录落点：")) {
    t2Failures.push(
      `excerpt-destination icon/aria mismatch: svg=${topLightSnap.destHasSvg} realLucide=${topLightSnap.destRealLucide} text=${JSON.stringify(topLightSnap.destText)} aria=${JSON.stringify(topLightSnap.destAria)}`,
    );
  }
  const unexpectedBroadHost = broadHostVarRemappings.filter((r) => !BASELINE_BROAD_HOST_VARS.has(r.prop));
  if (broadHostVarRemappings.length !== 5 || unexpectedBroadHost.length !== 0) {
    t2Failures.push(
      `broad-scope host variable remappings=${broadHostVarRemappings.length} (expected baseline 5, +0 new): ${JSON.stringify(broadHostVarRemappings)}`,
    );
  }
  if (topPrivateTokenDecls.length === 0) {
    t2Failures.push("no --ms-top-* private tokens declared in styles-workspace.css");
  }
  if (topPrivateTokenOutOfScope.length !== 0) {
    t2Failures.push(`--ms-top-* declared outside top-chrome subtree: ${JSON.stringify(topPrivateTokenOutOfScope)}`);
  }
  if (!topDyeIsolation.passed) {
    t2Failures.push(
      `high-saturation dye isolation failed: mutated=${topDyeIsolation.mutatedRuleCount} innerChanged=${topDyeIsolation.innerChanged} outerUnchanged=${topDyeIsolation.outerUnchanged} homeUnchanged=${topDyeIsolation.homeUnchanged}`,
    );
  }

  const t3Failures = [];
  for (const theme of themeNames) {
    for (const [name, s] of Object.entries(topThemeResults[theme].states)) {
      if (!s.passed) {
        t3Failures.push(
          `${theme} ${name}: normal=${s.normal?.ratio} hover=${s.hover?.ratio}(chg=${s.hoverChanged}) focus=${s.focusVisible?.ratio}(ring=${s.focusVisible?.outlineRatio},fv=${s.focusVisible?.matchesFocusVisible}) active=${s.active?.ratio} border=${s.normal?.borderRatio}/${s.hover?.borderRatio} lv=${s.labelValueOk}`,
        );
      }
    }
  }
  for (const cfg of topCrossReadingConfigs) {
    for (const [name, s] of Object.entries(topCrossReadingResults[cfg.key].states)) {
      if (!s.passed) {
        t3Failures.push(
          `cross[${cfg.key}] ${name}: normal=${s.normal?.ratio} hover=${s.hover?.ratio}(chg=${s.hoverChanged}) focus=${s.focusVisible?.ratio}(ring=${s.focusVisible?.outlineRatio},fv=${s.focusVisible?.matchesFocusVisible}) active=${s.active?.ratio} border=${s.normal?.borderRatio}/${s.hover?.borderRatio} lv=${s.labelValueOk}`,
        );
      }
    }
  }
  if (
    !topVarFollow.toolbarFollowed ||
    !topVarFollow.contextFollowed ||
    !topVarFollow.tabsFollowed ||
    !topVarFollow.followFollowed ||
    !topVarFollow.destFollowed ||
    !topVarFollow.accentFollowed
  ) {
    t3Failures.push(`live theme variable follow failed: ${JSON.stringify(topVarFollow)}`);
  }

  const t4Failures = [];
  if (topLightSnap.headerHeight > 46) {
    t4Failures.push(`headerHeight=${topLightSnap.headerHeight} > 46`);
  }
  if (topLightSnap.ctxItemBoxes.length !== 4) {
    t4Failures.push(`expected 4 context items, got ${topLightSnap.ctxItemBoxes.length}`);
  }
  for (const item of topLightSnap.ctxItemBoxes) {
    if (Math.abs(item.box.height - 40) > 0.5) {
      t4Failures.push(`context-item "${item.ariaLabel}" height=${item.box.height} (expected 40)`);
    }
  }
  if (topLightSnap.ctxIconBoxes.length !== 3) {
    t4Failures.push(`expected 3 context icons, got ${topLightSnap.ctxIconBoxes.length}`);
  }
  for (const icon of topLightSnap.ctxIconBoxes) {
    if (Math.abs(icon.box.width - 44) > 0.5 || Math.abs(icon.box.height - 40) > 0.5) {
      t4Failures.push(`context-icon "${icon.ariaLabel}" size=${icon.box.width}x${icon.box.height} (expected 44x40)`);
    }
  }
  if (!topLightSnap.destBox || topLightSnap.destBox.width < 32 || topLightSnap.destBox.height < 32) {
    t4Failures.push(`excerpt-destination size=${topLightSnap.destBox?.width}x${topLightSnap.destBox?.height} (< 32x32)`);
  }
  if (!topLightSnap.followBox || topLightSnap.followBox.height < 32 || topLightSnap.followBox.width < 88) {
    t4Failures.push(`follow-selection desktop size=${topLightSnap.followBox?.width}x${topLightSnap.followBox?.height} (expected >=88x32)`);
  }
  for (const btn of topLightSnap.tabBarBtnBoxes) {
    if (Math.abs(btn.box.width - 32) > 0.5 || Math.abs(btn.box.height - 32) > 0.5) {
      t4Failures.push(`tab-bar button "${btn.ariaLabel}" size=${btn.box.width}x${btn.box.height} (expected 32x32)`);
    }
  }
  for (const btn of topLightSnap.tabInnerBtnBoxes) {
    if (btn.box.width < 26 || btn.box.width > 28 || btn.box.height < 26 || btn.box.height > 28) {
      t4Failures.push(`tab inner button "${btn.ariaLabel}" size=${btn.box.width}x${btn.box.height} (expected 26..28)`);
    }
  }
  if (topLightSnap.ctxCenterSpread > 1) {
    t4Failures.push(`context 7-item vertical center spread=${topLightSnap.ctxCenterSpread} > 1px`);
  }
  if (topLightSnap.rightCenterDiff > 1) {
    t4Failures.push(`top-right dest/follow vertical center diff=${topLightSnap.rightCenterDiff} > 1px`);
  }
  if (topLightSnap.rightOverlap || topLightSnap.rightGap <= 0) {
    t4Failures.push(`top-right dest/follow overlap or non-positive gap=${topLightSnap.rightGap}`);
  }
  if (Math.abs(topLightSnap.rightGap - topGeo1131.rightGap) > 0.5) {
    t4Failures.push(`top-right gap inconsistent across desktop widths: 1440=${topLightSnap.rightGap}, 1131=${topGeo1131.rightGap}`);
  }
  if (Math.abs(topLightSnap.rightGap - 6) > 0.5) {
    t4Failures.push(`top-right desktop gap=${topLightSnap.rightGap} (expected 6px)`);
  }
  const tier1Boundary1000 = sceneDestNoHijack["1000x800"];
  if (!tier1Boundary1000?.tierLayoutOk) {
    t4Failures.push(
      `1000x800 Tier 1 layout failed: gap=${tier1Boundary1000?.rightGap} destTop=${tier1Boundary1000?.destLocalTop} followTop=${tier1Boundary1000?.followLocalTop} centerDiff=${tier1Boundary1000?.rightCenterDiff} destOk=${tier1Boundary1000?.destSizeOk} followOk=${tier1Boundary1000?.followSizeOk}`,
    );
  }
  for (const key of ["900x760", "930x800", "1280x800-split900"]) {
    const t2 = sceneDestNoHijack[key];
    if (!t2?.tierLayoutOk) {
      t4Failures.push(
        `${key} Tier 2 layout failed: destLeft=${t2?.destLocalLeft} followRightInset=${t2?.followLocalRightInset} destTop=${t2?.destLocalTop} followTop=${t2?.followLocalTop} centerDiff=${t2?.rightCenterDiff} dest=${t2?.destBox?.width}x${t2?.destBox?.height} follow=${t2?.followBox?.width}x${t2?.followBox?.height} truncated=${t2?.followLabelTruncated}`,
      );
    }
  }
  if (topLightSnap.tabBarCenterSpread > 1) {
    t4Failures.push(`tab bar vertical center spread=${topLightSnap.tabBarCenterSpread} > 1px`);
  }

  const t5Failures = [];
  if (!topDarkShellCheck.passed) {
    t5Failures.push(`dark shell check failed: ${JSON.stringify(topDarkShellCheck.results)}`);
  }

  const t6Failures = [];
  for (const [vp, res] of Object.entries(topZeroOcclusion.traditional)) {
    if (!res.passed) {
      t6Failures.push(
        `traditional[${vp}]: tbAboveBody=${res.tbAboveBody} controlsAboveBody=${res.controlsAboveBody} allInsideTb=${res.allInsideTb} followSize=${res.followBox?.width}x${res.followBox?.height}(ok=${res.followSizeOk}) overlaps=${JSON.stringify(res.overlaps)} clipped=${res.clippedButtons?.length} badKeys=${JSON.stringify((res.keyButtons || []).filter((k) => !k.passed))}`,
      );
    }
  }
  for (const [vp, res] of Object.entries(topZeroOcclusion.scenes)) {
    if (!res.passed) {
      t6Failures.push(
        `scenes[${vp}]: headerHeight=${res.headerHeight} ctxAboveBody=${res.ctxAboveBody} followAboveBody=${res.followAboveBody} destAboveBody=${res.destAboveBody} overlaps=${JSON.stringify(res.overlaps)}`,
      );
    }
  }

  const t7Failures = [];
  for (const [vp, res] of Object.entries(sceneDestNoHijack)) {
    if (!res.passed) {
      t7Failures.push(
        `scene[${vp}](${res.tier}): headerH=${res.headerHeight} destTop=${res.destLocalTop} followTop=${res.followLocalTop} pairwise=${JSON.stringify(res.pairwiseOverlaps)} bodyOverlaps=${JSON.stringify(res.bodyOverlaps)} aboveBody=[ctx:${res.ctxAboveBody},dest:${res.destAboveBody},follow:${res.followAboveBody}] tierOk=${res.tierLayoutOk} allCtxHit=${res.allCtxButtonsHit} destHit=${res.destHit?.isHit} followHit=${res.followHit?.isHit} handleHit=${res.handleHit?.isHit}`,
      );
    }
  }
  for (const [vp, res] of Object.entries(tier3NarrowLayout)) {
    if (!res.passed) {
      t7Failures.push(
        `tier3[${vp}]: headerH=${res.headerHeight} destDisplay=${res.destDisplay} followDisplay=${res.followDisplay} destHit=${res.destHit?.isHit} followHit=${res.followHit?.isHit} ctxHits=${res.visibleCtxHits}/${res.visibleCtxTotal}`,
      );
    }
  }

  const t8Failures = [];
  for (const [vp, res] of Object.entries(sceneBodyInteraction)) {
    if (!res.docTabAdd.passed) {
      t8Failures.push(`scene[${vp}] docTabAdd failed: isHit=${res.docTabAdd.prep?.isHit} hitAria=${JSON.stringify(res.docTabAdd.prep?.hitAria)} verify=${JSON.stringify(res.docTabAdd.verify)}`);
    }
    if (!res.mindmapMenu.passed) {
      t8Failures.push(`scene[${vp}] mindmapMenu failed: isHit=${res.mindmapMenu.prep?.isHit} destOverlap=${res.mindmapMenu.prep?.destOverlap} followOverlap=${res.mindmapMenu.prep?.followOverlap} hitAria=${JSON.stringify(res.mindmapMenu.prep?.hitAria)} verify=${JSON.stringify(res.mindmapMenu.verify)}`);
    }
    if (!res.readerScrollSelect.passed) {
      t8Failures.push(`scene[${vp}] readerScrollSelect failed: hitIsReaderText=${res.readerScrollSelect.prep?.hitIsReaderText} hitAria=${JSON.stringify(res.readerScrollSelect.prep?.hitAria)} result=${JSON.stringify(res.readerScrollSelect.result)}`);
    }
    if (res.mindmapDrag900 && !res.mindmapDrag900.passed) {
      t8Failures.push(`scene[${vp}] mindmapDrag900 failed: hitIsNode=${res.mindmapDrag900.prep?.hitIsNode} hitAria=${JSON.stringify(res.mindmapDrag900.prep?.hitAria)} result=${JSON.stringify(res.mindmapDrag900.result)}`);
    }
  }

  const t9Failures = [];
  if (mindmapMenuClickRace.hold220.passed !== 6) {
    t9Failures.push(`220ms long-press opened=${mindmapMenuClickRace.hold220.passed}/6 (expected 6/6)`);
  }
  if (mindmapMenuClickRace.hold95.passed < 11) {
    t9Failures.push(`95ms press opened=${mindmapMenuClickRace.hold95.passed}/12 (expected >=11/12)`);
  }
  if (!mindmapMenuClickRace.mainItemClicked) {
    t9Failures.push("menu item '主脑图' was not clicked/clickable after opening");
  }
  if (!mindmapMenuClickRace.domStability.passed) {
    t9Failures.push(`50x render DOM stability / canvas switch / 7-capsule hit failed: ${JSON.stringify(mindmapMenuClickRace.domStability)}`);
  }

  // ---- Evaluate Binary Assertions (R2-UI-03: bottom-capsule) ----
  const b1Failures = [];
  if (bottomHardcodedColors.length !== 0) {
    b1Failures.push(`bottom-capsule AST hardcoded colors=${bottomHardcodedColors.length} (expected 0)`);
  }
  if (broadHostVarRemappings.length !== 5 || unexpectedBroadHost.length !== 0) {
    b1Failures.push(`broad-scope host variable remappings=${broadHostVarRemappings.length} (expected baseline 5, +0 new)`);
  }
  if (bottomPrivateTokenDecls.length === 0) {
    b1Failures.push("no --ms-bottom-* private visual tokens declared in styles-workspace.css");
  }
  if (bottomPrivateTokenOutOfScope.length !== 0) {
    b1Failures.push(`--ms-bottom-* declared outside bottom-bar subtree: ${JSON.stringify(bottomPrivateTokenOutOfScope)}`);
  }
  if (!bottomDyeIsolation.passed) {
    b1Failures.push(
      `bottom --ms-bottom-* dye isolation failed: mutated=${bottomDyeIsolation.mutatedRuleCount} innerChanged=${bottomDyeIsolation.innerChanged} outerUnchanged=${bottomDyeIsolation.outerUnchanged} homeUnchanged=${bottomDyeIsolation.homeUnchanged}`,
    );
  }

  const b2Failures = [];
  for (const cfg of bottomMatrixConfigs) {
    for (const sceneId of bottomScenes) {
      const s = bottomMatrixResults[cfg.key]?.[sceneId];
      if (!s || !s.passed) {
        const parts = [];
        if (!s?.darkShellOk) parts.push(`darkShell=${JSON.stringify(s?.snapshot?.darkShell)}`);
        if (!s?.pressedDarkOk) parts.push(`pressedDark=${JSON.stringify(s?.snapshot?.pressedDarkShell)}`);
        for (const k of ["tabSelected", "tabUnselected", "toolUnpressed", "toolPressed", "extraSpecial"]) {
          const m = s?.[k];
          if (m && !m.passed) {
            parts.push(
              `${k}(n=${m.normal?.ratio},h=${m.hover?.ratio},f=${m.focusVisible?.ratio},ring=${m.focusVisible?.outlineRatio},fv=${m.focusVisible?.matchesFocusVisible},a=${m.active?.ratio},hchg=${m.hoverBgChanged})`,
            );
          }
        }
        b2Failures.push(`${cfg.key}/${sceneId}: ${parts.join("; ")}`);
      }
    }
    const ov = bottomOverflowContrastResults[cfg.key];
    if (!ov || !ov.passed) {
      b2Failures.push(
        `overflow[${cfg.key}]: open=${ov?.openInfo?.open} darkOk=${ov?.menuDarkShellOk} unpressed=${ov?.itemUnpressed?.passed}(n=${ov?.itemUnpressed?.normal?.ratio},h=${ov?.itemUnpressed?.hover?.ratio},ring=${ov?.itemUnpressed?.focusVisible?.outlineRatio},hchg=${ov?.itemUnpressed?.hoverBgChanged}) pressed=${ov?.itemPressed?.passed}(n=${ov?.itemPressed?.normal?.ratio},h=${ov?.itemPressed?.hover?.ratio},ring=${ov?.itemPressed?.focusVisible?.outlineRatio},hchg=${ov?.itemPressed?.hoverBgChanged})`,
      );
    }
  }
  if (
    !bottomVarFollow.primaryFollowed ||
    !bottomVarFollow.activeTabFollowed ||
    !bottomVarFollow.pressedToolFollowed ||
    !bottomVarFollow.collapseFollowed ||
    !bottomVarFollow.accentFollowed
  ) {
    b2Failures.push(`bottom live theme variable follow failed: ${JSON.stringify(bottomVarFollow)}`);
  }

  const b3Failures = [];
  const lightExcerptSnap = bottomMatrixResults["light-normal"]?.excerpt?.snapshot;
  if (!lightExcerptSnap?.shellBox || Math.abs(lightExcerptSnap.shellBox.width - 740) > 4) {
    b3Failures.push(`excerpt shell width=${lightExcerptSnap?.shellBox?.width} (expected 740 ±4px)`);
  }
  if (!lightExcerptSnap?.primaryBox || Math.abs(lightExcerptSnap.primaryBox.width - 724) > 4 || Math.abs(lightExcerptSnap.primaryBox.height - 45) > 2) {
    b3Failures.push(`excerpt primary box=${lightExcerptSnap?.primaryBox?.width}x${lightExcerptSnap?.primaryBox?.height} (expected 724±4 x 45±2px)`);
  }
  if (
    !lightExcerptSnap?.navBox ||
    lightExcerptSnap.navHasInnerDivider ||
    !lightExcerptSnap.hasExternalNavDivider ||
    !lightExcerptSnap.navDividerOrderOk ||
    lightExcerptSnap.navRightGap > 6
  ) {
    b3Failures.push(
      `excerpt nav clean structure failed: navBox=${JSON.stringify(lightExcerptSnap?.navBox)} innerDiv=${lightExcerptSnap?.navHasInnerDivider} extDiv=${lightExcerptSnap?.hasExternalNavDivider} orderOk=${lightExcerptSnap?.navDividerOrderOk} rightGap=${lightExcerptSnap?.navRightGap}`,
    );
  }
  if ((lightExcerptSnap?.tabs?.length ?? 0) !== 4) {
    b3Failures.push(`expected 4 scene tabs, got ${lightExcerptSnap?.tabs?.length}`);
  }
  for (const tab of lightExcerptSnap?.tabs ?? []) {
    if (Math.abs(tab.box.width - 42) > 1 || Math.abs(tab.box.height - 32) > 1) {
      b3Failures.push(`scene tab ${tab.sceneId} size=${tab.box.width}x${tab.box.height} (expected 42x32)`);
    }
    if (lightExcerptSnap?.primaryBox && (tab.box.left < lightExcerptSnap.primaryBox.left - 1 || tab.box.right > lightExcerptSnap.primaryBox.right + 1)) {
      b3Failures.push(`scene tab ${tab.sceneId} clipped outside primaryBox`);
    }
  }
  const expectedExcerptToolWidths = {
    "excerpt.hand": 34,
    "excerpt.text": 34,
    "excerpt.rectangle": 34,
    "excerpt.extend": 34,
    lasso: 34,
    ink: 38,
    "block-selection": 38,
    "title-links": 48,
    "excerpt.more": 22,
  };
  for (const [key, expectedW] of Object.entries(expectedExcerptToolWidths)) {
    const found = lightExcerptSnap?.tools?.find((t) => t.msTool === key);
    if (!found || Math.abs(found.box.width - expectedW) > 1 || Math.abs(found.box.height - 32) > 1) {
      b3Failures.push(`excerpt tool ${key} size=${found?.box?.width}x${found?.box?.height} (expected ${expectedW}x32)`);
    }
    const boundBox = key === "excerpt.more" ? lightExcerptSnap?.shellBox : lightExcerptSnap?.primaryBox;
    if (found && boundBox && (found.box.left < boundBox.left - 1.5 || found.box.right > boundBox.right + 1.5)) {
      b3Failures.push(`excerpt tool ${key} clipped outside ${key === "excerpt.more" ? "shellBox" : "primaryBox"}`);
    }
  }
  for (const sceneId of bottomScenes) {
    const snap = bottomMatrixResults["light-normal"]?.[sceneId]?.snapshot;
    if (!snap) continue;
    if (snap.centerSpread > 1) {
      b3Failures.push(`${sceneId} vertical center spread=${snap.centerSpread} > 1px`);
    }
    if (snap.overflowedCount !== 0 || snap.hasOverflowToggle) {
      b3Failures.push(`${sceneId} desktop unexpected overflow: overflowed=${snap.overflowedCount} toggle=${snap.hasOverflowToggle}`);
    }
  }

  const b4Failures = [];
  for (const sceneId of bottomScenes) {
    const res = bottomOverflowFunctional[sceneId];
    if (!res?.passed) {
      b4Failures.push(
        `overflow-420[${sceneId}]: toggle=${res?.togglePrep?.found}(hit=${res?.togglePrep?.isHit},noClip=${res?.togglePrep?.noClip}) menu=${res?.menuCheck?.open}(inVp=${res?.menuCheck?.menuInViewport},hOk=${res?.menuCheck?.allHeightOk},allHit=${res?.menuCheck?.allHit}) click=${res?.clickVerify?.passed} dismiss=${res?.dismissCheck?.passed}`,
      );
    }
  }

  const b5Failures = [];
  if (!bottomInlineMutexNarrow.passed) {
    b5Failures.push(`narrow inline text mutex failed: ${JSON.stringify(bottomInlineMutexNarrow)}`);
  }
  if (!bottomInlineMutexDesktop.passed) {
    b5Failures.push(`desktop inline text mutex failed: ${JSON.stringify(bottomInlineMutexDesktop)}`);
  }

  const b6Failures = [];
  if (!cleanPenInit.stripVisible) {
    b6Failures.push(`clean pen strip not visible: ${JSON.stringify(cleanPenInit)}`);
  }
  for (const [key, res] of Object.entries(bottomCleanPenResults)) {
    for (const [kind, m] of [
      ["unpressed", res.unpressed],
      ["pressed", res.pressed],
    ]) {
      if (!m?.passed) {
        b6Failures.push(
          `clean-pen[${key}] ${kind}: n=${m?.normal?.ratio} h=${m?.hover?.ratio}(chg=${m?.hoverBgChanged},bg=${m?.normal?.ownBg}->${m?.hover?.ownBg}) a=${m?.active?.ratio}(act=${m?.activeMatched}) f=${m?.focusVisible?.ratio}(ring=${m?.focusVisible?.outlineRatio},fv=${m?.focusVisible?.matchesFocusVisible})`,
        );
      }
    }
  }

  const b7Failures = [];
  for (const mode of ["normal", "clean"]) {
    for (const [key, m] of Object.entries(bottomCleanHandleResults[mode])) {
      if (!m?.passed) {
        b7Failures.push(
          `clean-handle[${mode}/${key}]: bar(n=${m?.normal?.barRatio},h=${m?.hover?.barRatio},a=${m?.active?.barRatio}) ring=${m?.focusVisible?.outlineRatio}(fv=${m?.focusVisible?.matchesFocusVisible}) hchg=${m?.hoverBgChanged} act=${m?.activeMatched}`,
        );
      }
    }
  }

  const b8Failures = [];
  for (const sceneId of bottomScenes) {
    const res = bottomHighContrastGrayTabs[sceneId];
    if (!res?.passed) {
      b8Failures.push(
        `hc-gray-tab[${sceneId}]: usedRealTab=${res?.usedRealTab} fv=${res?.focusVisible?.matchesFocusVisible} ring=${res?.focusVisible?.outlineRatio} text=${res?.focusVisible?.ratio}`,
      );
    }
  }

  // ---- Evaluate Binary Assertions (R2-BUG-05: B9 continuous excerpt status capsule) ----
  const b9Failures = [];
  // B9-1: 5 viewports x 2 scenes single-line, zero clip, outside primary, zero overlap with collapse/primary
  for (const vp of b9Viewports) {
    for (const sc of b9Scenarios) {
      const s = b9ViewportResults[vp.key]?.[sc.key];
      const tag = `B9-1[${vp.key}/${sc.key}]`;
      if (!s?.statusPresent || !s.statusVisible) {
        b9Failures.push(`${tag}: continuous status missing or invisible`);
        continue;
      }
      if (!s.hasStatusClass || !s.inShell || s.inPrimary) {
        b9Failures.push(`${tag}: placement invalid (hasClass=${s.hasStatusClass}, inShell=${s.inShell}, inPrimary=${s.inPrimary})`);
      }
      if (s.textLineCount !== 1) {
        b9Failures.push(`${tag}: textLineCount=${s.textLineCount} (expected 1)`);
      }
      if (s.labelScrollOverflowX > 1 || s.labelScrollOverflowY > 1 || s.statusScrollOverflowX > 1 || s.statusScrollOverflowY > 1) {
        b9Failures.push(
          `${tag}: scroll overflow label=(${s.labelScrollOverflowX},${s.labelScrollOverflowY}) status=(${s.statusScrollOverflowX},${s.statusScrollOverflowY})`,
        );
      }
      if (s.statusClip.top > 0 || s.statusClip.bottom > 0 || s.statusClip.left > 0 || s.statusClip.right > 0) {
        b9Failures.push(`${tag}: status clipped ${JSON.stringify(s.statusClip)}`);
      }
      if (s.overlapWithCollapse > 0 || s.overlapWithPrimary > 0) {
        b9Failures.push(`${tag}: overlap collapse=${s.overlapWithCollapse} primary=${s.overlapWithPrimary}`);
      }
    }
  }
  // B9-2: Finish button geometry, hitSelf, real count 0->1->2 & real mouse click finish
  for (const [stepName, snap, expectedCount] of [
    ["count0", b9Count0, 0],
    ["count1", b9Count1, 1],
    ["count2", b9Count2, 2],
  ]) {
    const tag = `B9-2[${stepName}]`;
    const expectedLabel = `连续摘录中 · ${expectedCount} 段`;
    if (snap?.labelText !== expectedLabel) {
      b9Failures.push(`${tag}: labelText="${snap?.labelText}" (expected "${expectedLabel}")`);
    }
    if (snap?.textLineCount !== 1) {
      b9Failures.push(`${tag}: textLineCount=${snap?.textLineCount} (expected 1)`);
    }
    const fb = snap?.finishBtn;
    if (!fb) {
      b9Failures.push(`${tag}: missing finish button`);
    } else {
      if (!fb.hasFinishClass || !fb.hasClickableIcon) {
        b9Failures.push(`${tag}: finish classes missing (finish=${fb.hasFinishClass}, clickable=${fb.hasClickableIcon})`);
      }
      if (!fb.box || fb.box.height < 28 || fb.box.width < 44) {
        b9Failures.push(`${tag}: finish size=${fb.box?.width}x${fb.box?.height} (expected >=44x28)`);
      }
      if (fb.boxShadow !== "none") {
        b9Failures.push(`${tag}: finish boxShadow="${fb.boxShadow}" (expected none)`);
      }
      if (
        fb.clipVsStatus.top > 0 ||
        fb.clipVsStatus.bottom > 0 ||
        fb.clipVsStatus.left > 0 ||
        fb.clipVsStatus.right > 0 ||
        fb.clipVsContainer.top > 0 ||
        fb.clipVsContainer.bottom > 0 ||
        fb.clipVsContainer.left > 0 ||
        fb.clipVsContainer.right > 0
      ) {
        b9Failures.push(`${tag}: finish clipped vsStatus=${JSON.stringify(fb.clipVsStatus)} vsContainer=${JSON.stringify(fb.clipVsContainer)}`);
      }
      if (!fb.hitSelf) {
        b9Failures.push(`${tag}: finishBtn.hitSelf=false (hitTag=${fb.hitTag})`);
      }
    }
  }
  if (!b9StartToggle?.found || b9StartToggle.pressed !== "true") {
    b9Failures.push(`B9-2[start]: toggle failed ${JSON.stringify(b9StartToggle)}`);
  }
  if (
    !b9RealClickFinish.clicked ||
    !b9RealClickFinish.hitSelfBeforeClick ||
    b9RealClickFinish.afterClick?.readerContinuous?.active !== false ||
    b9RealClickFinish.afterClick?.continuousBtnPressed !== "false" ||
    b9RealClickFinish.afterClick?.statusPresent !== false
  ) {
    b9Failures.push(`B9-2[finish-click]: real click did not exit continuous excerpt (${JSON.stringify(b9RealClickFinish)})`);
  }
  // B9-3: Primary capsule zero right-shift (<= 0.5px) & document-notebook clippedRight <= 0
  const maxBoxDiff = (a, b) => {
    if (!a || !b) return 999;
    return Number(
      Math.max(
        Math.abs(a.left - b.left),
        Math.abs(a.top - b.top),
        Math.abs(a.right - b.right),
        Math.abs(a.bottom - b.bottom),
        Math.abs(a.width - b.width),
        Math.abs(a.height - b.height),
      ).toFixed(2),
    );
  };
  for (const [vpKey, pair] of Object.entries(b9ShiftResults)) {
    const tag = `B9-3[${vpKey}]`;
    const primaryShift = maxBoxDiff(pair.before?.primaryBox, pair.active?.primaryBox);
    const navShift = maxBoxDiff(pair.before?.navBox, pair.active?.navBox);
    const restoreShift = maxBoxDiff(pair.before?.primaryBox, pair.after?.primaryBox);
    if (primaryShift > 0.5 || navShift > 0.5 || restoreShift > 0.5) {
      b9Failures.push(`${tag}: primaryShift=${primaryShift} navShift=${navShift} restoreShift=${restoreShift} (max 0.5px)`);
    }
    for (const [toolKey, beforeBox] of Object.entries(pair.before?.toolBoxes ?? {})) {
      const activeBox = pair.active?.toolBoxes?.[toolKey];
      const delta = maxBoxDiff(beforeBox, activeBox);
      if (delta > 0.5) {
        b9Failures.push(`${tag}: tool ${toolKey} shifted by ${delta}px (>0.5px)`);
      }
    }
    const docNb = pair.active?.toolBoxes?.["document-notebook"];
    if (!docNb || docNb.clippedRight > 0) {
      b9Failures.push(`${tag}: document-notebook clippedRight=${docNb?.clippedRight} (expected <=0)`);
    }
  }
  // B9-4: Reader clearance auto-lift & 4 mode linkages
  if (
    !(b9Count0?.clearancePx > b9ClearanceBefore?.clearancePx) ||
    b9Count0?.overlapShellWithReader !== 0 ||
    b9ClearanceAfter?.clearancePx !== b9ClearanceBefore?.clearancePx
  ) {
    b9Failures.push(
      `B9-4[clearance]: before=${b9ClearanceBefore?.clearancePx} active=${b9Count0?.clearancePx} after=${b9ClearanceAfter?.clearancePx} overlap=${b9Count0?.overlapShellWithReader}`,
    );
  }
  if (!b9ModeLinkage?.passed) {
    b9Failures.push(`B9-4[mode-linkage]: ${JSON.stringify(b9ModeLinkage)}`);
  }
  // B9-5: 15 host x reading themes contrast, focus ring, hover bg change & dark shell
  if (!obsidianCss.appCssReal && process.platform === "darwin") {
    b9Failures.push(`B9-5[app.css]: expected real Obsidian app.css`);
  }
  for (const [key, res] of Object.entries(b9ThemeMatrix)) {
    if (!res?.passed) {
      b9Failures.push(
        `B9-5[${key}]: darkOk=${res?.darkShellOk}(${JSON.stringify(res?.darkShell)}) label=${res?.labelContrast?.ratio} finish(n=${res?.finishStates?.normal?.ratio},h=${res?.finishStates?.hover?.ratio},chg=${res?.finishStates?.hoverBgChanged},a=${res?.finishStates?.active?.ratio},f=${res?.finishStates?.focusVisible?.ratio},ring=${res?.finishStates?.focusVisible?.outlineRatio},fv=${res?.finishStates?.focusVisible?.matchesFocusVisible},sh=${res?.finishShadowOk})`,
      );
    }
  }

  // B9-5 Scope: Overflow menu outside shell & existing pressed tools preserve baseline hover; finish adjustment scoped strictly to finish button
  const b9ScopeFailures = [];
  if (b9SharedPressedHoverMatched < 1) {
    b9ScopeFailures.push("AST: missing baseline gray/dark shared --ms-bottom-pressed-hover-bg rule matching .ms-bottom-overflow-menu");
  }
  if (b9SharedPressedHoverViolations.length > 0) {
    b9ScopeFailures.push(`AST: shared --ms-bottom-pressed-hover-bg mutated on overflow-menu rule: ${JSON.stringify(b9SharedPressedHoverViolations)}`);
  }
  if (b9FinishTokenOutOfScope.length > 0) {
    b9ScopeFailures.push(`AST: continuous finish private token declared outside finish button scope: ${JSON.stringify(b9FinishTokenOutOfScope)}`);
  }
  for (const [key, s] of Object.entries(b9ScopeIsolation)) {
    const tag = `B9-5-Scope[${key}]`;
    const ms = s.menuSnap;
    const ds = s.desktopSnap;
    if (!ms?.menuOpen) {
      b9ScopeFailures.push(`${tag}: overflow menu did not open`);
    } else {
      if (ms.insideShell !== false) {
        b9ScopeFailures.push(`${tag}: expected overflow menu outside shell (insideShell=${ms.insideShell})`);
      }
      if (ms.menuPressedHoverBg !== ms.expectedSharedPressedHoverBg) {
        b9ScopeFailures.push(`${tag}: menu --ms-bottom-pressed-hover-bg=${ms.menuPressedHoverBg} (token=${ms.menuPressedHoverToken}) !== baseline ${ms.expectedSharedPressedHoverBg}`);
      }
      if (ms.shellPressedHoverBg !== ms.expectedSharedPressedHoverBg) {
        b9ScopeFailures.push(`${tag}: shell --ms-bottom-pressed-hover-bg=${ms.shellPressedHoverBg} (token=${ms.shellPressedHoverToken}) !== baseline ${ms.expectedSharedPressedHoverBg}`);
      }
      if (ms.menuFinishToken !== "" || ms.shellFinishToken !== "") {
        b9ScopeFailures.push(`${tag}: finish hover token leaked to menu/shell (menu="${ms.menuFinishToken}", shell="${ms.shellFinishToken}")`);
      }
    }
    if (!s.menuClosed) {
      b9ScopeFailures.push(`${tag}: overflow menu failed to close on Escape`);
    }
    if (!s.menuItemHover?.matchesHover || s.menuItemHover.ownBg === s.menuItemNormal?.ownBg || s.menuItemHover.ownBg !== ms?.expectedMenuItemHoverBg || s.menuItemHover.ratio < 4.5) {
      b9ScopeFailures.push(
        `${tag}: overflow menu item hover mismatch (hover=${s.menuItemHover?.matchesHover}, bg=${s.menuItemHover?.ownBg}, expected=${ms?.expectedMenuItemHoverBg}, ratio=${s.menuItemHover?.ratio})`,
      );
    }
    if (!s.pressedPrep?.found || s.pressedPrep.pressed !== "true") {
      b9ScopeFailures.push(`${tag}: excerpt.text pressed tool not ready (${JSON.stringify(s.pressedPrep)})`);
    } else if (
      !s.pressedToolHover?.matchesHover ||
      s.pressedToolHover.ownBg === s.pressedToolNormal?.ownBg ||
      s.pressedToolHover.ownBg !== ds?.expectedSharedPressedHoverBg ||
      s.pressedToolHover.ratio < 3.0
    ) {
      b9ScopeFailures.push(
        `${tag}: existing pressed tool excerpt.text hover bg=${s.pressedToolHover?.ownBg} !== baseline ${ds?.expectedSharedPressedHoverBg} (normal=${s.pressedToolNormal?.ownBg}, matchesHover=${s.pressedToolHover?.matchesHover}, ratio=${s.pressedToolHover?.ratio})`,
      );
    }
    if (!s.isDarkHost && s.pressedToolHover?.ownBg === ds?.expectedFinishHoverBg) {
      b9ScopeFailures.push(`${tag}: existing pressed tool excerpt.text hover unexpectedly matches 18% finish hover bg (${s.pressedToolHover?.ownBg})`);
    }
    if (
      !s.finishHover?.matchesHover ||
      s.finishHover.ownBg === s.finishNormal?.ownBg ||
      s.finishHover.ownBg !== ds?.expectedFinishHoverBg ||
      s.finishHover.ratio < 4.5
    ) {
      b9ScopeFailures.push(
        `${tag}: finish button hover bg=${s.finishHover?.ownBg} !== expected ${ds?.expectedFinishHoverBg} (normal=${s.finishNormal?.ownBg}, matchesHover=${s.finishHover?.matchesHover}, ratio=${s.finishHover?.ratio})`,
      );
    }
    if (!s.isDarkHost && s.finishHover?.ownBg === s.pressedToolHover?.ownBg) {
      b9ScopeFailures.push(`${tag}: finish button hover bg (${s.finishHover?.ownBg}) not isolated from shared pressed tool hover bg (${s.pressedToolHover?.ownBg})`);
    }
  }

  // ---- Evaluate Binary Assertions (R2-UI-04: B10 bottom liquid-glass & zero-tail-protrusion) ----
  const b10Failures = [];
  // B10-1: Zero gray tail protrusion & clean DOM structure (desktop 4 scenes + narrow 380 + compact statusBar)
  for (const [sceneId, st] of Object.entries(b10StructureDesktop)) {
    const tag = `B10-1[desktop/${sceneId}]`;
    if (st.navHasInnerDivider) b10Failures.push(`${tag}: .ms-bottom-scene-nav still contains .ms-bottom-divider`);
    if (!st.hasExternalNavDivider || !st.navDividerBetweenNavAndTools) {
      b10Failures.push(`${tag}: external .ms-bottom-nav-divider missing or not between sceneNav and tools`);
    }
    if (st.navRightGap > 6) {
      b10Failures.push(`${tag}: sceneNav right edge protrudes ${st.navRightGap}px past last visible tab (>6px)`);
    }
    if (sceneId === "excerpt" && st.compactNavDividerHidden !== true) {
      b10Failures.push(`${tag}: [data-status-bar="compact"] did not hide .ms-bottom-nav-divider`);
    }
  }
  if (
    b10StructureNarrow380.navHasInnerDivider ||
    !b10StructureNarrow380.hasExternalNavDivider ||
    !b10StructureNarrow380.navDividerBetweenNavAndTools ||
    b10StructureNarrow380.navRightGap > 6
  ) {
    b10Failures.push(`B10-1[narrow-380]: ${JSON.stringify(b10StructureNarrow380)}`);
  }

  // B10-2: Light translucent frosted glass (0.70..0.82 alpha, blur>=20px, saturate>=1.4), nav alpha<=0.08, softened border, shell filter=none
  for (const rt of ["white", "sepia", "green"]) {
    const key = `light-normal/${rt}`;
    const m = b10MaterialMatrix[key];
    const tag = `B10-2[${key}]`;
    if (!m) {
      b10Failures.push(`${tag}: missing material snapshot`);
      continue;
    }
    if (m.shellFilter !== "none") {
      b10Failures.push(`${tag}: shell filter=${m.shellFilter} creates backdrop-root (expected none)`);
    }
    if (!m.primaryBg || m.primaryBg.a < 0.7 || m.primaryBg.a > 0.82) {
      b10Failures.push(`${tag}: primary alpha=${m.primaryBg?.a} outside [0.70, 0.82]`);
    }
    if (!m.primaryBf || m.primaryBf.blurPx < 20 || m.primaryBf.saturate < 1.4) {
      b10Failures.push(`${tag}: primary backdropFilter=${m.primaryBf?.raw} (expected blur>=20px & saturate>=1.4)`);
    }
    if (!m.statusBg || m.statusBg.a < 0.7 || m.statusBg.a > 0.82) {
      b10Failures.push(`${tag}: continuous-status alpha=${m.statusBg?.a} outside [0.70, 0.82]`);
    }
    if (!m.statusBf || m.statusBf.blurPx < 20 || m.statusBf.saturate < 1.4) {
      b10Failures.push(`${tag}: continuous-status backdropFilter=${m.statusBf?.raw} (expected blur>=20px & saturate>=1.4)`);
    }
    if (!m.navBg || m.navBg.a > 0.08) {
      b10Failures.push(`${tag}: sceneNav alpha=${m.navBg?.a} > 0.08 (opaque gray track remains)`);
    }
    if (!m.borderColor || !(m.borderColor.lum > 0.72 || m.borderColor.a <= 0.25)) {
      b10Failures.push(`${tag}: outer border too dark/opaque (${JSON.stringify(m.borderColor)}, need lum>0.72 or alpha<=0.25)`);
    }
  }

  // B10-3: Two-tier active differentiation (light translucent pressed tool <=0.25; dark tabActive vs pressedTool separated & dark92)
  for (const [key, m] of Object.entries(b10MaterialMatrix)) {
    const tag = `B10-3[${key}]`;
    if (!m.isDark) {
      if (!m.pressedBg || m.pressedBg.a > 0.25) {
        b10Failures.push(`${tag}: light pressed tool alpha=${m.pressedBg?.a} > 0.25 (solid gray block)`);
      }
      if (!m.navBg || m.navBg.a > 0.08) {
        b10Failures.push(`${tag}: light sceneNav alpha=${m.navBg?.a} > 0.08`);
      }
    } else {
      if (!(m.rgbDist >= 14 || m.contrastBetween >= 1.15)) {
        b10Failures.push(
          `${tag}: dark tabActive (${m.tabBg?.raw}) vs pressedTool (${m.pressedBg?.raw}) not differentiated (rgbDist=${m.rgbDist}, contrast=${m.contrastBetween})`,
        );
      }
      if (!m.primaryIsDark92) {
        b10Failures.push(`${tag}: dark primary shell violates dark92 (${JSON.stringify(m.primaryBg)})`);
      }
      if (!m.pressedIsDark92) {
        b10Failures.push(`${tag}: dark pressed tool violates dark92 (${JSON.stringify(m.pressedBg)})`);
      }
    }
  }

  // B10-4: Worst-case backdrop Porter-Duff source-over composited WCAG contrast (3 hosts x 5 reading themes x 4 scenes + divider + high-contrast/dark borders + overflow + pen strip)
  for (const [key, wc] of Object.entries(b10WorstContrastMatrix)) {
    if (!wc?.passed) {
      b10Failures.push(`B10-4[${key}]: worst-backdrop contrast failed ${JSON.stringify(wc?.checks)}`);
    }
  }
  for (const [key, oc] of Object.entries(b10OverflowContrastMatrix)) {
    if (!oc?.passed) {
      b10Failures.push(`B10-4[overflow/${key}]: worst-backdrop overflow contrast failed ${JSON.stringify(oc)}`);
    }
  }
  for (const [key, lu] of Object.entries(b10LiveUnderlayBorders)) {
    if (!lu?.passed) {
      b10Failures.push(`B10-4[live-underlay/${key}]: live DOM underlay border contrast failed ${JSON.stringify(lu)}`);
    }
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
    {
      name: "R2-UI-02 T1: Real Obsidian app.css (600178 B) & zero-override light-normal (vars: {})",
      passed: t1Failures.length === 0,
      details: { failures: t1Failures, appCssReal: obsidianCss.appCssReal, appCssBytes: obsidianCss.appCssBytes, lightInlineOverrides },
    },
    {
      name: "R2-UI-02 T2: Top-chrome hardcoded colors === 0, Lucide SVGs (0 bare ⌖/⌄/▾), 0 new broad host remaps & --ms-top-* dye isolation",
      passed: t2Failures.length === 0,
      details: {
        failures: t2Failures,
        topHardcodedColorCount: topHardcodedColors.length,
        topBareCssContent,
        broadHostVarRemappingCount: broadHostVarRemappings.length,
        topPrivateTokenCount: topPrivateTokenDecls.length,
        topDyeIsolation,
      },
    },
    {
      name: "R2-UI-02 T3: Top-chrome 3-theme x cross-reading-theme real Chromium :hover/:focus-visible/:active contrast & live variable follow",
      passed: t3Failures.length === 0,
      details: { failures: t3Failures, topVarFollow },
    },
    {
      name: "R2-UI-02 T4: Top-chrome sizes & 3-tier alignment (W>=1000 right gap 6px; 890-999 split left/right at top:27px; dest 32x32, follow >=88x32, <=1px centers)",
      passed: t4Failures.length === 0,
      details: {
        failures: t4Failures,
        desktop1440: topLightSnap,
        desktop1131: topGeo1131,
        tier1Boundary1000: sceneDestNoHijack["1000x800"],
        tier2Samples: {
          "900x760": sceneDestNoHijack["900x760"],
          "930x800": sceneDestNoHijack["930x800"],
          "1280x800-split900": sceneDestNoHijack["1280x800-split900"],
        },
      },
    },
    {
      name: "R2-UI-02 T5: Top-chrome dark shell surfaces stay dark (alpha>=0.9, RGB<100) across white/sepia/green reading themes",
      passed: t5Failures.length === 0,
      details: { failures: t5Failures, topDarkShellCheck },
    },
    {
      name: "R2-UI-02 T6: Top toolbar zero-occlusion in traditional (1280x800, 900x760; follow>=88x32) & scene (1280x800, 1440x900) modes",
      passed: t6Failures.length === 0,
      details: { failures: t6Failures, topZeroOcclusion },
    },
    {
      name: "R2-UI-02 T7: Scene mode W>=890px zero body intrusion & 4-way zero overlap (900/930/1000/1280/1440/1280-split900) + Tier 3 narrow (756x851/756x427/380x700)",
      passed: t7Failures.length === 0,
      details: { failures: t7Failures, sceneDestNoHijack, tier3NarrowLayout },
    },
    {
      name: "R2-UI-02 T8: 900/930/1000px real interactive non-hijack (doc tab add, mindmap menu, scroll reader selection, 900px mindmap node drag)",
      passed: t8Failures.length === 0,
      details: { failures: t8Failures, sceneBodyInteraction },
    },
    {
      name: "R2-BUG-04 T9: Mindmap canvas menu click stability across 60ms refresh window (900x760: 220ms 6/6, 95ms >=11/12, 50x render persistent 2 spans, canvas switch)",
      passed: t9Failures.length === 0,
      details: { failures: t9Failures, mindmapMenuClickRace },
    },
    ...topGlass,
    ...auxCards,
    {
      name: "R2-UI-03 B1: Bottom-capsule AST hardcoded colors === 0, 0 new broad host remaps & --ms-bottom-* subtree dye isolation",
      passed: b1Failures.length === 0,
      details: {
        failures: b1Failures,
        bottomHardcodedColorCount: bottomHardcodedColors.length,
        bottomHardcodedColors,
        broadHostVarRemappingCount: broadHostVarRemappings.length,
        bottomPrivateTokenCount: bottomPrivateTokenDecls.length,
        bottomDyeIsolation,
      },
    },
    {
      name: "R2-UI-03 B2: Bottom-capsule 4 scenes x 3 themes x 4 cross-reading themes real Chromium contrast (>=4.5 text, >=3 icon/focus-ring), hover feedback, dark shell (alpha>=0.92, RGB<100) & live variable follow",
      passed: b2Failures.length === 0,
      details: { failures: b2Failures, bottomVarFollow },
    },
    {
      name: "R2-UI-03 B3: Bottom-capsule clean sceneNav (no inner divider, external .ms-bottom-nav-divider, rightGap<=6px) + frozen anchor sizes (shell 740±4, primary 724±4x45±2, tabs 42x32, tools), <=1px vertical centers & 0 desktop clip across 4 scenes",
      passed: b3Failures.length === 0,
      details: { failures: b3Failures, lightExcerptSnap },
    },
    {
      name: "R2-UI-03 B4: Bottom overflow menu across all 4 scenes (real click, in-viewport, unhijacked by body, height>=34px, Escape/outside close)",
      passed: b4Failures.length === 0,
      details: { failures: b4Failures, bottomOverflowFunctional },
    },
    {
      name: "R2-UI-03 B5: Inline textbox single-slot mutual exclusion (UI-03: at most 1 editor active, bottom capsule/pen strip/overflow hidden & cleanly restored)",
      passed: b5Failures.length === 0,
      details: { failures: b5Failures, narrow: bottomInlineMutexNarrow, desktop: bottomInlineMutexDesktop },
    },
    {
      name: "R2-UI-03 B6: Clean pen strip 15 hostxreading themes (unpressed & pressed real :hover/:active/:focus-visible, hover bg change, text>=4.5:1, focus ring>=3.0:1)",
      passed: b6Failures.length === 0,
      details: { failures: b6Failures, cleanPenInit },
    },
    {
      name: "R2-UI-03 B7: Clean view handle normal & .is-clean-view x 15 hostxreading themes (bar>=3.0:1 across normal/hover/active, focus ring>=3.0:1, real hover bg change)",
      passed: b7Failures.length === 0,
      details: { failures: b7Failures },
    },
    {
      name: "R2-UI-03 B8: High-contrast host + gray reading theme 4-scene selected tab real Tab :focus-visible focus ring>=3.0:1",
      passed: b8Failures.length === 0,
      details: { failures: b8Failures, bottomHighContrastGrayTabs },
    },
    {
      name: "R2-BUG-05 B9: Continuous excerpt status capsule (5 viewports x 2 scenes single-line 0-clip, clickable finish & count 0->1->2, 0 primary shift, clearance & 4 modes, 15-theme real app.css contrast)",
      passed: b9Failures.length === 0,
      details: {
        failures: b9Failures,
        b9ViewportResults,
        b9ShiftResults,
        b9StartToggle,
        b9Count0,
        b9Count1,
        b9Count2,
        b9RealClickFinish,
        b9ClearanceBefore: b9ClearanceBefore?.clearancePx,
        b9ClearanceActive: b9Count0?.clearancePx,
        b9ClearanceAfter: b9ClearanceAfter?.clearancePx,
        b9ModeLinkage,
      },
    },
    {
      name: "R2-BUG-05 B9-5 Scope: Overflow menu outside shell & existing pressed tools keep baseline hover color; gray/dark finish hover adjustment isolated to finish button",
      passed: b9ScopeFailures.length === 0,
      details: {
        failures: b9ScopeFailures,
        b9SharedPressedHoverMatched,
        b9SharedPressedHoverViolations,
        b9FinishTokenOutOfScope,
        b9ScopeIsolation,
      },
    },
    {
      name: "R2-BUG-07 B9-8: Divider controls avoid the bottom capsule with real clicks, state restoration and theme contrast",
      passed: b9Divider.failures.length === 0,
      details: b9Divider,
    },
    {
      name: "R2-BUG-06 M1: Main map selector across 4 hosts, 5 reading colors, 2 viewports and 4 input states",
      passed: m1.failures.length === 0 && m1Isolation.passed && menuHardcodedColors.length === 0 &&
        menuTokensOutOfScope.length === 0 && unexpectedBroadHost.length === 0 && broadHostVarRemappings.length === 5,
      details: { ...m1, m1Isolation, menuHardcodedColors, menuTokensOutOfScope, broadHostVarRemappings },
    },
    {
      name: "R2-UI-04 B10: Bottom liquid glass (0.70-0.82 alpha, blur>=20px saturate>=1.4, no gray track/tail, two-tier active contrast & 15-theme worst-backdrop Porter-Duff WCAG)",
      passed: b10Failures.length === 0,
      details: {
        failures: b10Failures,
        b10StructureDesktop,
        b10StructureNarrow380,
        b10MaterialMatrix,
        b10WorstContrastMatrix,
        b10OverflowContrastMatrix,
        b10LiveUnderlayBorders,
      },
    },
  ];

  const fullReport = {
    suite: "workspace-chrome-visual",
    segments: ["toc-panel", "top-chrome", "bottom-capsule", "map-menu", "aux-cards"],
    appCssReal: obsidianCss.appCssReal,
    appCssBytes: obsidianCss.appCssBytes,
    appCssSource: obsidianCss.source,
    tocHardcodedColorCount: tocHardcodedColors.length,
    tocHardcodedColors,
    topHardcodedColorCount: topHardcodedColors.length,
    topHardcodedColors,
    bottomHardcodedColorCount: bottomHardcodedColors.length,
    bottomHardcodedColors,
    broadHostVarRemappings,
    topPrivateTokenDecls,
    bottomPrivateTokenDecls,
    topModeInit,
    bottomModeInit,
    topVarFollow,
    bottomVarFollow,
    topDarkShellCheck,
    topDyeIsolation,
    bottomDyeIsolation,
    bottomMatrixResults,
    bottomOverflowContrastResults,
    bottomOverflowFunctional,
    bottomInlineMutexNarrow,
    bottomInlineMutexDesktop,
    cleanPenInit,
    bottomCleanPenResults,
    bottomCleanHandleResults,
    bottomHighContrastGrayTabs,
    b9ViewportResults,
    b9ShiftResults,
    b9StartToggle,
    b9Count0,
    b9Count1,
    b9Count2,
    b9RealClickFinish,
    b9ClearanceBefore,
    b9ClearanceAfter,
    b9ModeLinkage,
    b9ThemeMatrix,
    b9ScopeIsolation,
    b10StructureDesktop,
    b10StructureNarrow380,
    b10MaterialMatrix,
    b10WorstContrastMatrix,
    b10OverflowContrastMatrix,
    b10LiveUnderlayBorders,
    topZeroOcclusion,
    sceneDestNoHijack,
    sceneBodyInteraction,
    mindmapMenuClickRace,
    tier3NarrowLayout,
    topThemeResults,
    topCrossReadingResults,
    topGeo1131,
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
    await writeFile(reportPath, JSON.stringify(fullReport, null, 2));
  }

  console.log(`Obsidian app.css: real=${obsidianCss.appCssReal} bytes=${obsidianCss.appCssBytes}`);
  console.log(`TOC hardcoded colors: ${tocHardcodedColors.length} | Top-chrome hardcoded colors: ${topHardcodedColors.length} | Bottom-capsule hardcoded colors: ${bottomHardcodedColors.length}`);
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
}
