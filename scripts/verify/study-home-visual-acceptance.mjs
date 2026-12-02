/**
 * [INPUT]: 依赖 StudyWorkspaceView、Store、styles-workspace.css、styles-base.css 与默认浏览器验收后端，零私有夹具依赖。
 * [OUTPUT]: 验证 OPT-UI-HOME-01 与 R2-UI-07 的主页外观、交互和窄窗导航。输出桌面几何供基线比对，可选输出 Chromium 截图与 JSON 报告。
 * [POS]: 常驻公开验收套件 study-home-visual，防止学习集主页与弹窗视觉及主题融合回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

async function loadRealObsidianAppCss() {
  const readAsarEntry = async (asarPath, target) => {
    const buf = await readFile(asarPath);
    const headerSize = buf.readUInt32LE(4);
    const jsonLen = buf.readUInt32LE(12);
    const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString("utf8"));
    const entry = header?.files?.[target];
    if (!entry) return null;
    const off = 8 + headerSize + Number(entry.offset);
    return buf.subarray(off, off + entry.size).toString("utf8");
  };

  const candidates = [];
  const userObsidianDir = join(homedir(), "Library/Application Support/obsidian");
  if (existsSync(userObsidianDir)) {
    try {
      const files = (await readdir(userObsidianDir))
        .filter((f) => /^obsidian-.*\.asar$/i.test(f))
        .sort()
        .reverse();
      for (const f of files) candidates.push({ kind: "asar", path: join(userObsidianDir, f) });
    } catch {}
  }
  candidates.push({ kind: "asar", path: "/Applications/Obsidian.app/Contents/Resources/obsidian.asar" });
  candidates.push({ kind: "file", path: "/Applications/Obsidian.app/Contents/Resources/app.css" });

  for (const c of candidates) {
    if (!existsSync(c.path)) continue;
    try {
      const css = c.kind === "file" ? await readFile(c.path, "utf8") : await readAsarEntry(c.path, "app.css");
      if (css && css.length > 10000) {
        return { css, source: c.path, real: true };
      }
    } catch {}
  }
  // Pure git-clone / CI fallback when Obsidian.app is not installed on host
  const fallbackCss = `
    body.theme-light { --background-primary:#ffffff; --background-secondary:#f6f6f6; --text-normal:#222222; --text-muted:#5c5c5c; --text-on-accent:#ffffff; --interactive-accent:#8a5cf5; --interactive-accent-hover:#9973f7; --background-modifier-border:#e0e0e0; --background-modifier-hover:#ededed; --interactive-normal:#ffffff; --interactive-hover:#fafafa; }
    body.theme-dark { --background-primary:#1e1e1e; --background-secondary:#262626; --text-normal:#dcddde; --text-muted:#999999; --text-on-accent:#ffffff; --interactive-accent:#7f6df2; --interactive-accent-hover:#8875ff; --background-modifier-border:#363636; --background-modifier-hover:#323232; --interactive-normal:#363636; --interactive-hover:#3f3f3f; }
    button:not(.clickable-icon) { background-color: var(--interactive-normal); color: var(--text-normal); }
    button:not(.clickable-icon):hover { background-color: var(--interactive-hover); }
  `;
  return { css: fallbackCss, source: "synthetic-fallback (Obsidian.app not installed)", real: false };
}

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-study-home-visual-")));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}
const outPath = argValue("--out") ? resolve(argValue("--out")) : null;
const screenshotDir = argValue("--screenshots") ? resolve(argValue("--screenshots")) : null;
const screenshotPrefix = argValue("--prefix") || "after";

// ============================================================
// Static Check A1: 0 hardcoded colors in .ms-study-home* CSS
// ============================================================
const CSS_NAMED_COLORS = new Set([
  "aliceblue","antiquewhite","aqua","aquamarine","azure","beige","bisque","black","blanchedalmond","blue","blueviolet","brown","burlywood",
  "cadetblue","chartreuse","chocolate","coral","cornflowerblue","cornsilk","crimson","cyan","darkblue","darkcyan","darkgoldenrod","darkgray",
  "darkgreen","darkgrey","darkkhaki","darkmagenta","darkolivegreen","darkorange","darkorchid","darkred","darksalmon","darkseagreen","darkslateblue",
  "darkslategray","darkslategrey","darkturquoise","darkviolet","deeppink","deepskyblue","dimgray","dimgrey","dodgerblue","firebrick","floralwhite",
  "forestgreen","fuchsia","gainsboro","ghostwhite","gold","goldenrod","gray","green","greenyellow","grey","honeydew","hotpink","indianred","indigo",
  "ivory","khaki","lavender","lavenderblush","lawngreen","lemonchiffon","lightblue","lightcoral","lightcyan","lightgoldenrodyellow","lightgray",
  "lightgreen","lightgrey","lightpink","lightsalmon","lightseagreen","lightskyblue","lightslategray","lightslategrey","lightsteelblue","lightyellow",
  "lime","limegreen","linen","magenta","maroon","mediumaquamarine","mediumblue","mediumorchid","mediumpurple","mediumseagreen","mediumslateblue",
  "mediumspringgreen","mediumturquoise","mediumvioletred","midnightblue","mintcream","mistyrose","moccasin","navajowhite","navy","oldlace","olive",
  "olivedrab","orange","orangered","orchid","palegoldenrod","palegreen","paleturquoise","palevioletred","papayawhip","peachpuff","peru","pink",
  "plum","powderblue","purple","rebeccapurple","red","rosybrown","royalblue","saddlebrown","salmon","sandybrown","seagreen","seashell","sienna",
  "silver","skyblue","slateblue","slategray","slategrey","snow","springgreen","steelblue","tan","teal","thistle","tomato","turquoise","violet",
  "wheat","white","whitesmoke","yellow","yellowgreen",
]);

const SHADOWED_OBSIDIAN_VARS = new Set([
  "--background-primary",
  "--background-secondary",
  "--text-normal",
  "--text-muted",
  "--background-modifier-border",
  "--interactive-accent",
  "--background-modifier-hover",
]);

function scanStudyHomeCss(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const violations = [];
  const shadowedVars = [];

  // Recursive rule parser handling @media / @container / @supports blocks
  function parseBlock(source, startIdx, baseOffset) {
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
        i = parseBlock(source, braceIdx + 1, baseOffset);
        continue;
      }

      // Find matching closing brace for declaration block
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
      const isHomeRule = /\.ms-study-home\b|\.ms-study-home-/.test(selector);
      const isWorkspaceRootShadow =
        /^\.ms-study-workspace\s*$/.test(selector) ||
        /^body\.ms-theme-dark\s+\.ms-study-workspace(?:\[data-reading-theme\])?\s*$/.test(selector);

      if (isHomeRule || isWorkspaceRootShadow) {
        // Split declarations by `;` outside quotes/parens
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
            const prop = decl.slice(0, colon).trim();
            const val = decl.slice(colon + 1).trim();
            const line = lineOf(absPos);

            if (isWorkspaceRootShadow && SHADOWED_OBSIDIAN_VARS.has(prop)) {
              shadowedVars.push({ line, selector, prop, val });
            }
            if (isHomeRule) {
              // Strip data URI svg masks only if they contain no color literals; otherwise check value without url(...)
              const valNoUrl = val.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, "url()");
              const hexMatches = valNoUrl.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
              const fnMatches = valNoUrl.match(/\b(?:rgb|rgba|hsl|hsla)\s*\(/gi) || [];
              // Check named colors outside var(--...) names
              const valWithoutVarNames = valNoUrl.replace(/--[a-zA-Z0-9_-]+/g, "");
              const words = valWithoutVarNames.match(/\b[a-zA-Z]+\b/g) || [];
              const namedMatches = words.filter((w) => CSS_NAMED_COLORS.has(w.toLowerCase()));
              for (const token of [...hexMatches, ...fnMatches, ...namedMatches]) {
                violations.push({ line, selector, prop, token, val });
              }
            }
          }
        }
      }
      i = j;
    }
    return i;
  }

  parseBlock(cleaned, 0, 0);
  return { violations, shadowedVars };
}

// ============================================================
// Static Check A2: 0 emoji & 0 bare ☆/★ in studyWorkspace.ts home section
// ============================================================
function scanStudyHomeTs(tsText) {
  const startIdx = tsText.indexOf("public showStudyHome()");
  const endIdx = tsText.indexOf("private openNewStudySet()");
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    throw new Error("Could not locate showStudyHome..openNewStudySet slice in studyWorkspace.ts");
  }
  const slice = tsText.slice(startIdx, endIdx);
  const emojiMatches = [...slice.matchAll(/\p{Extended_Pictographic}/gu)].map((m) => m[0]);
  const starMatches = [...slice.matchAll(/[☆★]/gu)].map((m) => m[0]);
  return { emojiMatches, starMatches };
}

const cssSource = await readFile(join(project, "src/styles/styles-workspace.css"), "utf8");
const tsSource = await readFile(join(project, "src/workspace/studyWorkspace.ts"), "utf8");
const a1Static = scanStudyHomeCss(cssSource);
const a2Static = scanStudyHomeTs(tsSource);

// ============================================================
// Browser Fixture (A2 runtime, A3 contrast/themes, A4 viewports, A5 hierarchy/interactions, screenshots)
// ============================================================
const fixtureSource = `
import { TFile } from "obsidian";
import { Store } from "${project}/src/model/store";
import { StudyWorkspaceView } from "${project}/src/workspace/studyWorkspace";
import { applyTheme } from "${project}/src/theme";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const fixturesHost = document.getElementById("fixtures")!;

interface ParsedColor { r: number; g: number; b: number; a: number; raw: string }

function parseColor(raw: string): ParsedColor | null {
  if (!raw) return null;
  const s = raw.trim();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0, raw: s };
  const srgb = s.match(/^color\\(\\s*srgb\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)(?:\\s*\\/\\s*([\\d.eE+-]+%?))?\\s*\\)$/i);
  if (srgb) {
    const aRaw = srgb[4];
    const a = aRaw == null ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    return { r: Math.round(parseFloat(srgb[1]) * 255), g: Math.round(parseFloat(srgb[2]) * 255), b: Math.round(parseFloat(srgb[3]) * 255), a, raw: s };
  }
  const rgb = s.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:\\s*[,\\/]\\s*([\\d.]+%?))?\\s*\\)$/i);
  if (rgb) {
    const aRaw = rgb[4];
    const a = aRaw == null ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    return { r: parseFloat(rgb[1]), g: parseFloat(rgb[2]), b: parseFloat(rgb[3]), a, raw: s };
  }
  return null;
}

function composite(fg: ParsedColor, bg: ParsedColor): ParsedColor {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0, raw: "rgba(0,0,0,0)" };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
    raw: \`rgba(\${Math.round(fg.r)}, \${Math.round(fg.g)}, \${Math.round(fg.b)}, \${a.toFixed(2)})\`,
  };
}

function effectiveBackground(node: Element): ParsedColor {
  const layers: ParsedColor[] = [];
  let cur: Element | null = node;
  while (cur) {
    const c = parseColor(getComputedStyle(cur).backgroundColor);
    if (c && c.a > 0) {
      layers.push(c);
      if (c.a >= 0.999) break;
    }
    cur = cur.parentElement;
  }
  let acc: ParsedColor = { r: 255, g: 255, b: 255, a: 1, raw: "rgb(255,255,255)" };
  for (let i = layers.length - 1; i >= 0; i--) acc = composite(layers[i], acc);
  return acc;
}

function relLuminance(c: ParsedColor): number {
  const ch = [c.r, c.g, c.b].map((v) => {
    const p = Math.max(0, Math.min(255, v)) / 255;
    return p <= 0.04045 ? p / 12.92 : Math.pow((p + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(fg: ParsedColor, bg: ParsedColor): number {
  const compFg = fg.a < 0.999 ? composite(fg, bg) : fg;
  const l1 = relLuminance(compFg);
  const l2 = relLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function isOpaqueDark(raw: string): { ok: boolean; parsed: ParsedColor | null } {
  const parsed = parseColor(raw);
  if (!parsed) return { ok: false, parsed: null };
  return { ok: parsed.a >= 0.9 && parsed.r < 100 && parsed.g < 100 && parsed.b < 100, parsed };
}

function intersectArea(a: DOMRect, b: DOMRect): number {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

const THEME_PRESETS: Record<string, { bodyClass: string; dark: boolean; vars: Record<string, string> }> = {
  "light-normal": { bodyClass: "theme-light", dark: false, vars: {} },
  "dark-normal": { bodyClass: "theme-dark", dark: true, vars: {} },
  "light-default": {
    bodyClass: "theme-light",
    dark: false,
    vars: {
      "--background-primary": "#ffffff",
      "--background-primary-alt": "#fafafa",
      "--background-secondary": "#f5f6f8",
      "--background-secondary-alt": "#eceef2",
      "--text-normal": "#1e2025",
      "--text-muted": "#5c6270",
      "--text-faint": "#757c8a",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#1c64f2",
      "--interactive-accent-hover": "#1554d1",
      "--background-modifier-border": "#dcdfe6",
      "--background-modifier-hover": "#ebedf2",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 8px rgba(0, 0, 0, 0.08)",
    },
  },
  "light-custom": {
    bodyClass: "theme-light",
    dark: false,
    vars: {
      "--background-primary": "#fbf6ec",
      "--background-primary-alt": "#f6efe0",
      "--background-secondary": "#efe7d6",
      "--background-secondary-alt": "#e6dcc7",
      "--text-normal": "#241d15",
      "--text-muted": "#5a4e40",
      "--text-faint": "#6e6152",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#7c3aed",
      "--interactive-accent-hover": "#6d28d9",
      "--background-modifier-border": "#ddd2bc",
      "--background-modifier-hover": "#e7ddc8",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 8px rgba(36, 29, 21, 0.08)",
    },
  },
  "dark-default": {
    bodyClass: "theme-dark",
    dark: true,
    vars: {
      "--background-primary": "#1e1e1e",
      "--background-primary-alt": "#242424",
      "--background-secondary": "#262626",
      "--background-secondary-alt": "#2e2e2e",
      "--text-normal": "#dcddde",
      "--text-muted": "#9fa4ad",
      "--text-faint": "#878c96",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#2563eb",
      "--interactive-accent-hover": "#1d4ed8",
      "--background-modifier-border": "#3a3d42",
      "--background-modifier-hover": "#32353b",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 10px rgba(0, 0, 0, 0.35)",
    },
  },
  "dark-custom": {
    bodyClass: "theme-dark",
    dark: true,
    vars: {
      "--background-primary": "#121722",
      "--background-primary-alt": "#182030",
      "--background-secondary": "#1b2436",
      "--background-secondary-alt": "#222d42",
      "--text-normal": "#e4eaf5",
      "--text-muted": "#9ca9bf",
      "--text-faint": "#8392ab",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#0f766e",
      "--interactive-accent-hover": "#115e59",
      "--background-modifier-border": "#2d3a52",
      "--background-modifier-hover": "#233047",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 12px rgba(0, 0, 0, 0.45)",
    },
  },
  "obsidian-default-light": {
    bodyClass: "theme-light",
    dark: false,
    vars: {
      "--background-primary": "#ffffff",
      "--background-primary-alt": "#fafafa",
      "--background-secondary": "#f6f6f6",
      "--background-secondary-alt": "#ececec",
      "--text-normal": "#222222",
      "--text-muted": "#5c5c5c",
      "--text-faint": "#757575",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#8a5cf5",
      "--interactive-accent-hover": "#9973f7",
      "--background-modifier-border": "#e0e0e0",
      "--background-modifier-hover": "#ededed",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 8px rgba(0, 0, 0, 0.08)",
    },
  },
  "obsidian-default-dark": {
    bodyClass: "theme-dark",
    dark: true,
    vars: {
      "--background-primary": "#1e1e1e",
      "--background-primary-alt": "#242424",
      "--background-secondary": "#262626",
      "--background-secondary-alt": "#2e2e2e",
      "--text-normal": "#dcddde",
      "--text-muted": "#9fa4ad",
      "--text-faint": "#878c96",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#7f6df2",
      "--interactive-accent-hover": "#8875ff",
      "--background-modifier-border": "#3a3d42",
      "--background-modifier-hover": "#32353b",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 10px rgba(0, 0, 0, 0.35)",
    },
  },
  "community-dark": {
    bodyClass: "theme-dark",
    dark: true,
    vars: {
      "--background-primary": "#18181b",
      "--background-primary-alt": "#202026",
      "--background-secondary": "#222228",
      "--background-secondary-alt": "#2a2a32",
      "--text-normal": "#f4f4f5",
      "--text-muted": "#a1a1aa",
      "--text-faint": "#8b8b94",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#4c8bf5",
      "--interactive-accent-hover": "#5e9bff",
      "--background-modifier-border": "#34343d",
      "--background-modifier-hover": "#2c2c35",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 12px rgba(0, 0, 0, 0.45)",
    },
  },
  "low-contrast-community-dark": {
    bodyClass: "theme-dark",
    dark: true,
    vars: {
      "--background-primary": "#1e2026",
      "--background-primary-alt": "#23262e",
      "--background-secondary": "#252830",
      "--background-secondary-alt": "#2d313b",
      "--text-normal": "#e2e6ef",
      "--text-muted": "#767d8c",
      "--text-faint": "#646b7a",
      "--text-on-accent": "#ffffff",
      "--interactive-accent": "#4c8bf5",
      "--interactive-accent-hover": "#5e9bff",
      "--background-modifier-border": "#353945",
      "--background-modifier-hover": "#2f3340",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 12px rgba(0, 0, 0, 0.45)",
    },
  },
};

function applyObsidianTheme(presetName: string | null, plugin: any) {
  const hostLink = document.getElementById("obsidian-host-css") as HTMLLinkElement | null;
  const targetEl = document.body;
  for (const key of Object.keys(THEME_PRESETS["light-default"].vars)) {
    targetEl.style.removeProperty(key);
    document.documentElement.style.removeProperty(key);
  }
  document.body.classList.remove("theme-light", "theme-dark", "ms-theme-dark");
  if (!presetName) {
    // Synthetic host without Obsidian app.css (mirrors workspace/acceptance-fixture.txt:857)
    if (hostLink) hostLink.disabled = true;
    plugin.store.settings.theme = "dark";
    applyTheme(plugin);
    return;
  }
  if (hostLink) hostLink.disabled = false;
  const preset = THEME_PRESETS[presetName];
  document.body.classList.add(preset.bodyClass);
  for (const [k, v] of Object.entries(preset.vars)) {
    targetEl.style.setProperty(k, v);
  }
  plugin.store.settings.theme = preset.dark ? "dark" : "light";
  applyTheme(plugin);
}

let activeHarness: any = null;

async function createHomeHarness() {
  if (activeHarness) {
    try { await activeHarness.view.onClose(); activeHarness.view.unload(); } catch {}
    activeHarness = null;
  }
  fixturesHost.replaceChildren();
  const sources = new Map<string, { file: TFile; content: string }>();
  const addFile = (path: string, content: string) => {
    const file = new TFile(path, content.length);
    sources.set(path, { file, content });
    return file;
  };
  const pdf1 = addFile("法考/刑法总则精讲.pdf", "%PDF-1.4 mock");
  const doc2 = addFile("法考/民法典物权编笔记.docx", "mock docx");
  const web1 = addFile("网页摘录/最高法指导案例汇编.html", "<html><body><h1>指导案例</h1><p>内容</p></body></html>");
  const md1 = addFile("法考/行政法重点梳理.md", "# 行政法\\n\\n核心考点");

  let savedData: any = null;
  const host = {
    loadData: async () => savedData,
    saveData: async (data: any) => { savedData = JSON.parse(JSON.stringify(data)); },
    app: null as any,
  };
  const adapterFiles = new Map<string, string>();
  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...sources.values()].map((s) => s.file),
      getAbstractFileByPath: (path: string) => sources.get(path)?.file ?? null,
      read: async (file: TFile) => sources.get(file.path)?.content ?? "",
      readBinary: async (file: TFile) => new TextEncoder().encode(sources.get(file.path)?.content ?? "").buffer,
      getResourcePath: (file: TFile) => "/" + encodeURIComponent(file.path),
      on: () => ({}),
      offref: () => {},
      adapter: {
        exists: async (p: string) => adapterFiles.has(p),
        read: async (p: string) => adapterFiles.get(p) ?? "",
        write: async (p: string, c: string) => { adapterFiles.set(p, c); },
        mkdir: async () => {},
        list: async () => ({ files: [...adapterFiles.keys()], folders: [] }),
        remove: async (p: string) => { adapterFiles.delete(p); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      on: () => ({ off() {} }),
      offref: () => {},
      onLayoutReady: (cb: any) => cb(),
      getLeavesOfType: () => [],
      getActiveViewOfType: () => null,
      getMostRecentLeaf: () => null,
      requestSaveLayout: () => {},
      getLeaf: () => ({ setViewState: async () => {} }),
      openPopoutLeaf: () => ({ openFile: async () => {} }),
      openLinkText: async () => {},
      activeLeaf: null,
      centerLeaf: null,
      rootSplit: {},
      setActiveLeaf() {},
      revealLeaf: async () => {},
      leftSplit: { collapsed: false, collapse() {}, expand() {} },
      rightSplit: { collapsed: false, collapse() {}, expand() {} },
    },
    commands: { executeCommandById: () => true },
    setting: { open() {}, openTabById() {} },
  };
  host.app = app;
  const store = new Store(host as any);
  await store.load();
  store.registerDocument(web1.path, "https://court.example.com/cases/101");
  // Also register a missing/unavailable local file to verify disabled-row exemption in A3b
  store.registerDocument("法考/已移走的参考书.pdf");

  // 给「最近创建」排序稳定的次序，同时保留「刚刚」的短时间标签。
  const now = Date.now();
  const set1 = store.createStudySet("刑法总则精读", [pdf1.path, web1.path]);
  store.updateStudySet(set1.id, { pinned: true, category: "核心法考", createdAt: new Date(now - 3000).toISOString() });
  const c1 = store.canvases.find((c) => c.studySetId === set1.id);
  if (c1) {
    store.addNode({ id: "node-1", canvasId: c1.id, parentId: null, title: "犯罪构成四要件与阶层论", x: 100, y: 100, collapsed: false });
  }
  const set2 = store.createStudySet("民法典物权编", [doc2.path, md1.path]);
  store.updateStudySet(set2.id, { category: "民商法", createdAt: new Date(now - 2000).toISOString() });
  const set3 = store.createStudySet("行政法专题训练", [md1.path]);
  store.updateStudySet(set3.id, { category: "公法", createdAt: new Date(now - 1000).toISOString() });

  store.setActiveStudySet(set1.id);

  // Add review cards so today due > 0 and multiple decks exist
  const dueDeck = store.reviewDeckForStudySet(set1.id) ?? store.createReviewDeck("刑法总则复习卡组", set1.id);
  const extraDeck = store.createReviewDeck("刑法错题本");
  for (let i = 1; i <= 5; i++) {
    const cardId = "home-card-" + i;
    store.addCard({
      id: cardId,
      docPath: pdf1.path,
      type: "excerpt",
      front: "考点 " + i + "：正当防卫的限度条件",
      back: "未明显超过必要限度造成重大损害",
      color: "#5399eb",
      tags: ["刑法"],
      links: [],
      createdAt: "2026-11-28T08:00:00Z",
    });
    store.enqueueReviewInDeck([cardId], dueDeck.id);
    if (i <= 2) store.enqueueReviewInDeck([cardId], extraDeck.id);
  }

  const plugin: any = {
    app,
    store,
    viewEvents: {},
    sidebar: null,
    activeReader: null,
    studyWorkspace: null,
    settings: store.settings,
    refreshMindmap() { view?.refresh(); },
    refreshSidebar() { view?.refresh(); },
    ensureSplitLayout: async () => {},
    openDocument: async (file: TFile) => view.openFile(file),
    openStudyWorkspace: async () => view,
  };

  const leafEl = document.createElement("div");
  leafEl.className = "workspace-leaf mod-active";
  fixturesHost.append(leafEl);
  const leaf: any = { app, containerEl: leafEl, view: null, updateHeader() {}, getRoot() { return {}; } };
  const view = new StudyWorkspaceView(leaf, plugin);
  leafEl.append(view.containerEl);
  view.containerEl.firstElementChild?.classList.add("view-header-title");
  leaf.view = view;
  plugin.studyWorkspace = view;
  view.load();
  await view.onOpen();
  await view.setState({ activePath: pdf1.path, tabs: [{ path: pdf1.path }], homeOpen: true });
  view.showStudyHome();
  await frame();

  activeHarness = { app, store, plugin, view, root: view.contentEl, set1, set2, set3, pdf1, doc2, web1, md1, dueDeck, extraDeck };
  return activeHarness;
}

(window as any).setupVisualScene = async (
  presetName: string,
  section: "学习集" | "卡组" | "资料库" = "学习集",
  opts: { openSearch?: boolean; readingTheme?: string; ribbonWidthPx?: number } = {},
) => {
  const fixtures = document.getElementById("fixtures")!;
  fixtures.style.marginLeft = opts.ribbonWidthPx ? opts.ribbonWidthPx + "px" : "";
  fixtures.style.width = opts.ribbonWidthPx ? \`calc(100vw - \${opts.ribbonWidthPx}px)\` : "";
  const h = await createHomeHarness();
  applyObsidianTheme(presetName, h.plugin);
  if (opts.readingTheme) {
    h.root.dataset.readingTheme = opts.readingTheme;
  }
  h.view.showStudyHome();
  await frame();
  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen");
  if (home && section !== "学习集") {
    const btn = home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${section}"]\`);
    btn?.click();
    await frame();
  }
  if (home && opts.openSearch) {
    home.querySelector<HTMLButtonElement>('[aria-label="搜索学习集"]')?.click();
    await frame();
  }
  await wait(40);
  return { ok: !!home };
};

(window as any).runA2Runtime = async () => {
  const h = await createHomeHarness();
  applyObsidianTheme("light-default", h.plugin);
  h.view.showStudyHome();
  await frame();
  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const sectionsText: Record<string, string> = {};
  for (const sec of ["学习集", "卡组", "资料库"] as const) {
    home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${sec}"]\`)?.click();
    await frame();
    sectionsText[sec] = home.textContent ?? "";
  }
  const combined = Object.values(sectionsText).join("\\n");
  const emojiMatches = [...combined.matchAll(/\\p{Extended_Pictographic}/gu)].map((m) => m[0]);
  const starMatches = [...combined.matchAll(/[☆★]/gu)].map((m) => m[0]);
  const pinButtons = [...home.querySelectorAll<HTMLElement>(".ms-study-home-pin")];
  const pinHasSvg = pinButtons.length > 0 && pinButtons.every((b) => !!b.querySelector("svg"));
  return { emojiMatches, starMatches, pinCount: pinButtons.length, pinHasSvg };
};

(window as any).runA3Themes = async () => {
  const h = await createHomeHarness();
  const themeReports: any[] = [];
  const screenBgByTheme: Record<string, string> = {};
  const createBgByTheme: Record<string, string> = {};

  for (const presetName of ["light-default", "light-custom", "dark-default", "dark-custom"]) {
    applyObsidianTheme(presetName, h.plugin);
    h.view.showStudyHome();
    await frame();
    const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
    const checks: any[] = [];

    const measure = (label: string, el: Element | null, minRatio: number) => {
      if (!el) { checks.push({ label, ok: false, reason: "missing" }); return; }
      const cs = getComputedStyle(el);
      const fg = parseColor(cs.color);
      const bg = effectiveBackground(el);
      const ratio = fg ? contrastRatio(fg, bg) : 0;
      checks.push({ label, ok: ratio >= minRatio, ratio: Number(ratio.toFixed(2)), minRatio, fg: cs.color, bg: bg.raw });
    };

    // Section 1: 学习集
    measure("nav-item", home.querySelector('[data-home-section-button="学习集"]'), 4.5);
    measure("nav-item-inactive", home.querySelector('[data-home-section-button="卡组"]'), 4.5);
    measure("heading", home.querySelector(".ms-native-popover-head strong"), 3.0);
    measure("group-title", home.querySelector('[data-home-group="全部学习集"] > h4'), 4.5);
    measure("card-title", home.querySelector(".ms-study-home-card .ms-native-menu-row"), 4.5);
    measure("cover-strong", home.querySelector(".ms-study-home-cover strong"), 4.5);
    measure("cover-meta", home.querySelector(".ms-study-home-cover span"), 4.5);
    measure("create-btn", home.querySelector(".ms-study-home-create"), 4.5);

    screenBgByTheme[presetName] = getComputedStyle(home).backgroundColor;
    const createBtn = home.querySelector<HTMLElement>(".ms-study-home-create");
    createBgByTheme[presetName] = createBtn ? getComputedStyle(createBtn).backgroundColor : "";

    // Section 2: 卡组
    home.querySelector<HTMLButtonElement>('[data-home-section-button="卡组"]')?.click();
    await frame();
    const deckSec = home.querySelector('[data-home-section="卡组"]')!;
    measure("deck-summary-text", deckSec.querySelector(".ms-study-home-review-hero strong, .ms-study-home-review-hero .ms-study-home-review-count, button"), 4.5);
    measure("deck-item", deckSec.querySelector(".ms-study-home-deck-item, [aria-label^='打开卡组：']"), 4.5);

    // Section 3: 资料库
    home.querySelector<HTMLButtonElement>('[data-home-section-button="资料库"]')?.click();
    await frame();
    const libSec = home.querySelector('[data-home-section="资料库"]')!;
    measure("library-group-title", libSec.querySelector("h4"), 4.5);
    measure("library-row", libSec.querySelector('button[aria-label^="打开资料："]:not(:disabled)'), 4.5);

    // Dark opacity check
    let darkSurfaces: any[] = [];
    if (THEME_PRESETS[presetName].dark) {
      home.querySelector<HTMLButtonElement>('[data-home-section-button="学习集"]')?.click();
      await frame();
      for (const sel of [".ms-study-home-screen", ".ms-study-home-navigation", ".ms-study-home-card", ".ms-study-home-cover"]) {
        const node = sel === ".ms-study-home-screen" ? home : home.querySelector(sel);
        const bg = node ? getComputedStyle(node).backgroundColor : "";
        const res = isOpaqueDark(bg);
        darkSurfaces.push({ selector: sel, ok: res.ok, bg });
      }
    }

    themeReports.push({ presetName, checks, darkSurfaces });
  }

  // Also check synthetic dark mode WITHOUT Obsidian CSS variables (mirrors workspace/acceptance-fixture.txt:857)
  applyObsidianTheme(null, h.plugin);
  h.view.showStudyHome();
  await frame();
  const homeNoVars = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const syntheticDarkSurfaces = [];
  for (const sel of [".ms-study-home-screen", ".ms-study-home-navigation", ".ms-study-home-card", ".ms-study-home-cover"]) {
    const node = sel === ".ms-study-home-screen" ? homeNoVars : homeNoVars.querySelector(sel);
    const bg = node ? getComputedStyle(node).backgroundColor : "";
    const res = isOpaqueDark(bg);
    syntheticDarkSurfaces.push({ selector: sel, ok: res.ok, bg });
  }

  const varFollow = {
    lightBgChanged: screenBgByTheme["light-default"] !== screenBgByTheme["light-custom"],
    lightAccentChanged: createBgByTheme["light-default"] !== createBgByTheme["light-custom"],
    darkBgChanged: screenBgByTheme["dark-default"] !== screenBgByTheme["dark-custom"],
    darkAccentChanged: createBgByTheme["dark-default"] !== createBgByTheme["dark-custom"],
    screenBgByTheme,
    createBgByTheme,
  };
  return { themeReports, syntheticDarkSurfaces, varFollow };
};

(window as any).runA4ViewportCheck = async (width: number, height: number) => {
  const h = await createHomeHarness();
  applyObsidianTheme("light-default", h.plugin);
  h.view.showStudyHome();
  await frame();
  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const tabOverflows: any[] = [];
  for (const sec of ["学习集", "卡组", "资料库"] as const) {
    home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${sec}"]\`)?.click();
    await frame();
    tabOverflows.push({
      section: sec,
      homeScrollWidth: home.scrollWidth,
      homeClientWidth: home.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      ok: home.scrollWidth <= home.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1,
    });
  }
  home.querySelector<HTMLButtonElement>('[data-home-section-button="学习集"]')?.click();
  await frame();
  const homeRect = home.getBoundingClientRect();
  const controlSelectors = [
    '[aria-label="筛选学习集分类"]',
    '[aria-label="学习集排序"]',
    '[aria-label="选择学习集"]',
    '[aria-label="搜索学习集"]',
    '[aria-label="新建学习集"]',
    '[aria-label="关闭工具面板"]',
  ];
  const controls = controlSelectors.map((sel) => {
    const el = home.querySelector<HTMLElement>(sel);
    const r = el?.getBoundingClientRect();
    const visible = !!el && !!r && r.width > 0 && r.height > 0;
    const inBounds = !!r && r.left >= homeRect.left - 1 && r.right <= homeRect.right + 1 && r.top >= homeRect.top - 1 && r.bottom <= homeRect.bottom + 1;
    return { sel, visible, inBounds, rect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null };
  });
  const overlaps: any[] = [];
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i].rect;
      const b = controls[j].rect;
      if (!a || !b) continue;
      const area = intersectArea(a as any, b as any);
      if (area > 0.5) overlaps.push({ a: controls[i].sel, b: controls[j].sel, area: Number(area.toFixed(1)) });
    }
  }

  // Popover mode (openStudyMenu without homeScreen)
  (h.view as any).dismissPopup();
  await frame();
  (h.view as any).openStudyMenu();
  await frame();
  const popover = h.root.querySelector<HTMLElement>(".ms-native-popover.ms-study-home:not(.ms-study-home-screen)");
  const popoverOverflow = popover
    ? { scrollWidth: popover.scrollWidth, clientWidth: popover.clientWidth, ok: popover.scrollWidth <= popover.clientWidth + 1 }
    : { ok: false, reason: "popover missing" };

  return { viewport: [width, height], tabOverflows, controls, overlaps, popoverOverflow };
};

function scanVerticalStacking(container: HTMLElement, contextLabel: string) {
  const stacked: any[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const text = (node.nodeValue ?? "").trim();
    if (text.length < 3) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    const cs = getComputedStyle(parent);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const elRect = parent.getBoundingClientRect();
    if (elRect.width <= 0 || elRect.height <= 0) continue;
    // Check if hidden by ancestor display:none
    if (!parent.offsetParent && cs.position !== "fixed" && cs.position !== "sticky") continue;
    const fontSize = parseFloat(cs.fontSize) || 14;
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    const w = Math.min(r.width, elRect.width);
    const ht = Math.max(r.height, elRect.height);
    if (w < 3 * fontSize && ht > w * 1.5) {
      stacked.push({
        context: contextLabel,
        text: text.slice(0, 40),
        chars: text.length,
        width: Number(w.toFixed(1)),
        height: Number(ht.toFixed(1)),
        fontSize: Number(fontSize.toFixed(1)),
        selector: parent.tagName.toLowerCase() + (parent.className ? "." + String(parent.className).trim().split(/\\s+/).join(".") : ""),
      });
    }
  }
  return stacked;
}

(window as any).runA4bNarrowVerticalCheck = async (width: number, height: number) => {
  const h = await createHomeHarness();
  applyObsidianTheme("light-default", h.plugin);
  h.view.showStudyHome();
  await frame();

  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const violations: any[] = [];
  const scrollHeights: Record<string, number> = {};
  for (const sec of ["学习集", "卡组", "资料库"] as const) {
    home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${sec}"]\`)?.click();
    await frame();
    scrollHeights[sec] = home.scrollHeight;
    violations.push(...scanVerticalStacking(home, \`home:\${sec}\`));
  }

  // Also check popover mode
  (h.view as any).dismissPopup();
  await frame();
  (h.view as any).openStudyMenu();
  await frame();
  const popover = h.root.querySelector<HTMLElement>(".ms-native-popover.ms-study-home:not(.ms-study-home-screen)");
  if (popover) {
    violations.push(...scanVerticalStacking(popover, "popover"));
  }

  return {
    viewport: [width, height],
    scrollHeights,
    maxAllowedHeight: Math.round(height * 1.2),
    stackedCount: violations.length,
    violations: violations.slice(0, 12),
  };
};

const navigationHome = () => document.querySelector<HTMLElement>(".ms-study-home-screen")!;
const homeSectionButtons = ["学习集", "卡组", "资料库"] as const;
let trustedNavigationClick: string | undefined;

(window as any).measureHomeNavigation = () => {
  const home = navigationHome();
  const nav = home.querySelector<HTMLElement>(".ms-study-home-navigation")!;
  trustedNavigationClick = undefined;
  nav.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-home-section-button]");
    trustedNavigationClick = event.isTrusted ? button?.dataset.homeSectionButton : undefined;
  });
  const rect = nav.getBoundingClientRect();
  const homeRect = home.getBoundingClientRect();
  const left = Math.max(0, homeRect.left + home.clientLeft, rect.left + nav.clientLeft);
  const right = Math.min(innerWidth, homeRect.left + home.clientLeft + home.clientWidth, rect.left + nav.clientLeft + nav.clientWidth);
  const top = Math.max(0, homeRect.top, rect.top);
  const bottom = Math.min(innerHeight, homeRect.bottom, rect.bottom);
  const buttons = [...nav.querySelectorAll("button")].filter((button) => button.getClientRects().length).map((button) => {
    const bounds = button.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(button);
    const label = button.textContent?.trim() ?? "";
    const text = range.getBoundingClientRect();
    const leftClip = Math.max(0, left - bounds.left);
    const rightClip = Math.max(0, bounds.right - right);
    const style = getComputedStyle(button);
    const textFits = !label || (style.writingMode === "horizontal-tb" && range.getClientRects().length === 1 &&
      text.left >= bounds.left && text.right <= bounds.right && text.top >= bounds.top && text.bottom <= bounds.bottom);
    const center = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return {
      section: button.dataset.homeSectionButton, label: button.getAttribute("aria-label"),
      bounds: bounds.toJSON(), leftClip, rightClip, textFits, hit: !!center && button.contains(center),
      verticallyClipped: bounds.top < top || bounds.bottom > bottom,
      ...navigationButtonStyle(button),
    };
  });
  const workspace = home.closest(".ms-study-workspace")!.getBoundingClientRect();
  const rowCount = (items: typeof buttons) => new Set(items.map(({ bounds }) => Math.round(bounds.top))).size;
  const sectionButtons = buttons.filter(({ section }) => section);
  let maxButtonOverlap = 0;
  for (const [index, { bounds: a }] of buttons.entries()) {
    for (const { bounds: b } of buttons.slice(index + 1)) {
      const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      maxButtonOverlap = Math.max(maxButtonOverlap, width * height);
    }
  }
  return {
    viewport: [innerWidth, innerHeight],
    workspaceLeft: workspace.left, workspaceWidth: workspace.width,
    rv08Rows: rowCount(buttons.filter(({ section, label }) => section || label === "消息" || label === "引导")),
    sectionRowCount: rowCount(sectionButtons), maxButtonOverlap,
    hostCssEnabled: !(document.getElementById("obsidian-host-css") as HTMLLinkElement).disabled,
    hostVariableOverrides: [...document.body.style].filter((name) => name.startsWith("--")),
    navHeight: rect.height, navClientWidth: nav.clientWidth, navScrollWidth: nav.scrollWidth,
    overflowX: getComputedStyle(nav).overflowX, mask: getComputedStyle(nav).maskImage,
    endOverlay: getComputedStyle(nav, "::after").backgroundImage, buttons,
  };
};

function navigationButtonStyle(button: HTMLButtonElement) {
  const style = getComputedStyle(button);
  const background = effectiveBackground(button);
  const foreground = parseColor(style.color);
  const outline = parseColor(style.outlineColor);
  return {
    background: background.raw, color: style.color,
    minContrast: button.classList.contains("ms-tb-btn") ? 3 : 4.5,
    contrast: foreground ? contrastRatio(foreground, background) : 0,
    hover: button.matches(":hover"), active: button.matches(":active"),
    focusVisible: button.matches(":focus-visible"),
    focusContrast: outline && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0
      ? contrastRatio(outline, background) : 0,
    transitionDisabled: style.transitionDuration.split(",").every((duration) => parseFloat(duration) === 0),
  };
}

(window as any).readNavigationButtonStyle = async (selector: string) => {
  await frame();
  return navigationButtonStyle(navigationHome().querySelector<HTMLButtonElement>(selector)!);
};

(window as any).readHomeNavigationSection = async (section: string) => {
  await frame();
  const home = navigationHome();
  const visibleSections = [...home.querySelectorAll<HTMLElement>("[data-home-section]:not([hidden])")].map((node) => node.dataset.homeSection);
  const selected = home.querySelector<HTMLButtonElement>('[data-home-section-button][aria-pressed="true"]');
  return {
    trustedClick: trustedNavigationClick === section,
    sectionSelected: visibleSections.length === 1 && visibleSections[0] === section && selected?.dataset.homeSectionButton === section,
    pageOverflowX: Math.max(0, home.scrollWidth - home.clientWidth, document.documentElement.scrollWidth - innerWidth),
    scrollHeight: home.scrollHeight,
    stacked: scanVerticalStacking(home, section),
  };
};

(window as any).measureDesktopHomeGeometry = async () => {
  const home = navigationHome();
  const sections = [];
  for (const section of homeSectionButtons) {
    home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${section}"]\`)!.click();
    await frame();
    const nodes = [home, ...home.querySelectorAll("*")].filter((node) => node.getClientRects().length).map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        tag: node.localName, class: node.getAttribute("class"), label: node.getAttribute("aria-label"),
        rect: [x, y, width, height],
        grid: [style.gridTemplateColumns, style.gridTemplateRows, style.columnGap, style.rowGap],
      };
    });
    sections.push({ section, nodes });
  }
  return { viewport: [innerWidth, innerHeight], sections };
};

(window as any).setHostAppCssEnabled = (enabled: boolean) => {
  const link = document.getElementById("obsidian-host-css") as HTMLLinkElement | null;
  if (link) link.disabled = !enabled;
  return { enabled: link ? !link.disabled : false };
};

(window as any).measureButtonContrast = async (selector: string) => {
  await wait(220); // Wait past 120ms CSS transition
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return { missing: true, selector };
  const cs = getComputedStyle(el);
  const fg = parseColor(cs.color)!;
  const bg = effectiveBackground(el);
  const ratio = contrastRatio(fg, bg);
  return {
    selector,
    hovered: el.matches(":hover"),
    ratio: Number(ratio.toFixed(2)),
    fg: cs.color,
    bg: bg.raw,
    computedBg: cs.backgroundColor,
  };
};

(window as any).runLowContrastDarkTextAudit = async () => {
  const h = await createHomeHarness();
  applyObsidianTheme("low-contrast-community-dark", h.plugin);
  h.view.showStudyHome();
  await frame();
  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const enabledChecks: any[] = [];
  const exemptDisabledRows: any[] = [];

  const checkSelectors: Array<{ section: "学习集" | "卡组" | "资料库"; label: string; selector: string }> = [
    { section: "学习集", label: "group-title", selector: '[data-home-group="全部学习集"] > h4' },
    { section: "学习集", label: "recent-label", selector: ".ms-study-home-recent-label" },
    { section: "学习集", label: "cover-head", selector: ".ms-study-home-cover-head" },
    { section: "学习集", label: "cover-strong", selector: ".ms-study-home-cover strong" },
    { section: "学习集", label: "cover-preview", selector: ".ms-study-home-preview" },
    { section: "学习集", label: "cover-chip", selector: ".ms-study-home-chip" },
    { section: "学习集", label: "card-time", selector: ".ms-study-home-time" },
    { section: "学习集", label: "card-title", selector: ".ms-study-home-card .ms-native-menu-row" },
    { section: "卡组", label: "review-eyebrow", selector: ".ms-study-home-review-eyebrow" },
    { section: "卡组", label: "review-count", selector: ".ms-study-home-review-count" },
    { section: "卡组", label: "review-unit", selector: ".ms-study-home-review-unit" },
    { section: "卡组", label: "deck-name", selector: ".ms-study-home-deck-name" },
    { section: "卡组", label: "deck-badge", selector: ".ms-study-home-deck-badge" },
    { section: "资料库", label: "library-group-title", selector: ".ms-study-home-library > h4" },
    { section: "资料库", label: "library-name", selector: ".ms-study-home-library-row:not(:disabled) .ms-study-home-library-name" },
    { section: "资料库", label: "library-path", selector: ".ms-study-home-library-row:not(:disabled) .ms-study-home-library-path" },
    { section: "资料库", label: "library-badge", selector: ".ms-study-home-library-row:not(:disabled) .ms-study-home-library-badge" },
  ];

  let currentSec = "学习集";
  for (const item of checkSelectors) {
    if (item.section !== currentSec) {
      home.querySelector<HTMLButtonElement>(\`[data-home-section-button="\${item.section}"]\`)?.click();
      await frame();
      currentSec = item.section;
    }
    const el = home.querySelector<HTMLElement>(item.selector);
    if (!el) { enabledChecks.push({ ...item, ok: false, reason: "missing" }); continue; }
    const cs = getComputedStyle(el);
    const fg = parseColor(cs.color)!;
    const bg = effectiveBackground(el);
    const ratio = contrastRatio(fg, bg);
    enabledChecks.push({ label: item.label, section: item.section, ratio: Number(ratio.toFixed(2)), ok: ratio >= 4.5, fg: cs.color, bg: bg.raw });
  }

  // Explicitly audit and exempt disabled unavailable library rows
  for (const disabledRow of [...home.querySelectorAll<HTMLButtonElement>(".ms-study-home-library-row:disabled")]) {
    const nameEl = disabledRow.querySelector<HTMLElement>(".ms-study-home-library-name") ?? disabledRow;
    const cs = getComputedStyle(nameEl);
    const fg = parseColor(cs.color)!;
    const bg = effectiveBackground(nameEl);
    const ratio = contrastRatio(fg, bg);
    exemptDisabledRows.push({
      aria: disabledRow.getAttribute("aria-label"),
      opacity: getComputedStyle(disabledRow).opacity,
      ratio: Number(ratio.toFixed(2)),
      exemptReason: "disabled-unavailable-file",
    });
  }

  const worstEnabledRatio = Math.min(...enabledChecks.map((c) => c.ratio ?? 0));
  return {
    allEnabledPass45: enabledChecks.every((c) => c.ok),
    worstEnabledRatio,
    enabledChecks,
    exemptDisabledRows,
  };
};

(window as any).runSepiaIsolationCheck = async () => {
  const h = await createHomeHarness();
  const sepiaChecks: any[] = [];
  for (const [presetName, expectedRgb] of [["obsidian-default-light", "rgb(255, 255, 255)"], ["obsidian-default-dark", "rgb(30, 30, 30)"]]) {
    applyObsidianTheme(presetName, h.plugin);
    h.root.dataset.readingTheme = "sepia";
    h.view.showStudyHome();
    await frame();
    const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
    const bg = getComputedStyle(home).backgroundColor;
    sepiaChecks.push({ theme: presetName, readingTheme: "sepia", bg, expectedRgb, ok: bg === expectedRgb });
  }
  h.root.dataset.readingTheme = "white";
  return { sepiaChecks, sepiaIsolated: sepiaChecks.every((s) => s.ok) };
};

(window as any).runA4cSearchAndNarrowSelects = async (width: number, height: number) => {
  const h = await createHomeHarness();
  applyObsidianTheme("light-default", h.plugin);
  h.view.showStudyHome();
  await frame();
  const home = h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;
  const searchBtn = home.querySelector<HTMLButtonElement>('[aria-label="搜索学习集"]')!;
  searchBtn.click();
  await frame();

  const searchInput = home.querySelector<HTMLInputElement>(".ms-study-home-search");
  const createBtn = home.querySelector<HTMLButtonElement>('[aria-label="新建学习集"]');
  const homeRect = home.getBoundingClientRect();
  const sRect = searchInput?.getBoundingClientRect();
  const cRect = createBtn?.getBoundingClientRect();

  const overflowPx = Math.max(0, home.scrollWidth - home.clientWidth, document.documentElement.scrollWidth - window.innerWidth);
  const overlapWithCreate = sRect && cRect ? Number(intersectArea(sRect, cRect).toFixed(1)) : -1;
  const inBounds = !!sRect && sRect.left >= homeRect.left - 1 && sRect.right <= homeRect.right + 1;

  // Check select label clipping on narrow viewports (<= 700)
  const selectChecks: any[] = [];
  if (width <= 700) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    for (const sel of [...home.querySelectorAll<HTMLSelectElement>("select.ms-study-home-filter")]) {
      const cs = getComputedStyle(sel);
      ctx.font = \`\${cs.fontWeight} \${cs.fontSize} \${cs.fontFamily}\`;
      const label = sel.selectedOptions[0]?.textContent?.trim() ?? "";
      const textWidth = ctx.measureText(label).width;
      const clientW = sel.clientWidth;
      // clientWidth must fit full text + minimal padding/arrow (>= textWidth + 12)
      selectChecks.push({
        aria: sel.getAttribute("aria-label"),
        label,
        textWidth: Number(textWidth.toFixed(1)),
        clientWidth: clientW,
        unclipped: clientW >= textWidth + 12,
      });
    }
  }

  return {
    viewport: [width, height],
    searchOpen: !!searchInput,
    overflowPx,
    overlapWithCreate,
    inBounds,
    selectChecks,
    ok: !!searchInput && overflowPx <= 1 && overlapWithCreate === 0 && inBounds && selectChecks.every((s) => s.unclipped),
  };
};

(window as any).runA5HierarchyAndInteractions = async () => {
  const h = await createHomeHarness();
  applyObsidianTheme("light-default", h.plugin);
  h.view.showStudyHome();
  await frame();
  const home = () => h.root.querySelector<HTMLElement>(".ms-study-home-screen")!;

  // 1. Structure: Deck section has summary container + deck list container
  home().querySelector<HTMLButtonElement>('[data-home-section-button="卡组"]')?.click();
  await frame();
  const deckSec = home().querySelector<HTMLElement>('[data-home-section="卡组"]')!;
  const hasDeckSummary = !!deckSec.querySelector("[data-home-deck-summary]");
  const hasDeckList = !!deckSec.querySelector("[data-home-deck-list]");
  const deckEntryCount = deckSec.querySelectorAll('[data-home-deck-list] button[aria-label^="打开卡组："]').length;

  // 2. Structure: Library section has local/web groups and every item has SVG icon
  home().querySelector<HTMLButtonElement>('[data-home-section-button="资料库"]')?.click();
  await frame();
  const libSec = home().querySelector<HTMLElement>('[data-home-section="资料库"]')!;
  const libButtons = [...libSec.querySelectorAll<HTMLButtonElement>('button[aria-label^="打开资料："]')];
  const everyLibHasSvg = libButtons.length >= 3 && libButtons.every((b) => !!b.querySelector("svg"));

  // 3. Interactions on 学习集
  home().querySelector<HTMLButtonElement>('[data-home-section-button="学习集"]')?.click();
  await frame();

  // Pin toggle
  const set2Before = !!h.store.studySets.find((s: any) => s.id === h.set2.id)?.pinned;
  const pinBtn = home().querySelector<HTMLButtonElement>(\`[aria-label="置顶学习集：\${h.set2.name}"]\`);
  pinBtn?.click();
  await frame();
  const set2AfterPin = !!h.store.studySets.find((s: any) => s.id === h.set2.id)?.pinned;

  // Category edit
  const catInput = home().querySelector<HTMLInputElement>(\`[data-home-category-for="\${h.set2.id}"]\`);
  if (catInput) {
    catInput.value = "新测试分类";
    catInput.dispatchEvent(new Event("change", { bubbles: true }));
    await frame();
  }
  const catUpdated = h.store.studySets.find((s: any) => s.id === h.set2.id)?.category === "新测试分类";

  // Filter by category
  const filterSel = home().querySelector<HTMLSelectElement>('[aria-label="筛选学习集分类"]');
  if (filterSel) {
    filterSel.value = "新测试分类";
    filterSel.dispatchEvent(new Event("change", { bubbles: true }));
    await frame();
  }
  const filteredCardCount = home().querySelectorAll('[data-home-group="全部学习集"] .ms-study-home-card').length;
  // Reset filter
  const filterSel2 = home().querySelector<HTMLSelectElement>('[aria-label="筛选学习集分类"]');
  if (filterSel2) {
    filterSel2.value = "";
    filterSel2.dispatchEvent(new Event("change", { bubbles: true }));
    await frame();
  }

  // Sort
  const sortSel = home().querySelector<HTMLSelectElement>('[aria-label="学习集排序"]');
  if (sortSel) {
    sortSel.value = "name";
    sortSel.dispatchEvent(new Event("change", { bubbles: true }));
    await frame();
  }
  const sortUpdated = h.store.settings.studyHomeSort === "name";

  // Search
  home().querySelector<HTMLButtonElement>('[aria-label="搜索学习集"]')?.click();
  await frame();
  const searchInput = home().querySelector<HTMLInputElement>(".ms-study-home-search");
  let searchFilteredCount = -1;
  if (searchInput) {
    searchInput.value = "行政法";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    await frame();
    searchFilteredCount = [...home().querySelectorAll<HTMLElement>('[data-home-group="全部学习集"] .ms-study-home-card')].filter((c) => !c.hidden).length;
    home().querySelector<HTMLButtonElement>('[aria-label="搜索学习集"]')?.click();
    await frame();
  }

  // Create new study set modal
  home().querySelector<HTMLButtonElement>('[aria-label="新建学习集"]')?.click();
  await frame();
  const createDialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="新建学习集"]');
  const createDialogOpened = !!createDialog;
  createDialog?.querySelector<HTMLButtonElement>("button.ms-btn:not(.primary)")?.click();
  await frame();

  // Open deck
  h.view.showStudyHome();
  await frame();
  home().querySelector<HTMLButtonElement>('[data-home-section-button="卡组"]')?.click();
  await frame();
  const openDeckBtn = home().querySelector<HTMLButtonElement>('[aria-label^="打开卡组："]');
  openDeckBtn?.click();
  await frame();
  const deckModalOpened = !!document.querySelector(".ms-modal");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await frame();

  // Open library doc
  h.view.showStudyHome();
  await frame();
  home().querySelector<HTMLButtonElement>('[data-home-section-button="资料库"]')?.click();
  await frame();
  const openDocBtn = home().querySelector<HTMLButtonElement>(\`[aria-label="打开资料：\${h.md1.path}"]\`);
  openDocBtn?.click();
  await frame();
  const libraryOpenedDismissedHome = !h.root.querySelector(".ms-study-home-screen");

  // Select study set
  h.view.showStudyHome();
  await frame();
  home().querySelector<HTMLButtonElement>('[data-home-section-button="学习集"]')?.click();
  await frame();
  const set3Btn = [...home().querySelectorAll<HTMLButtonElement>(".ms-study-home-card .ms-native-menu-row")].find((b) => b.textContent?.trim() === h.set3.name);
  set3Btn?.click();
  await frame();
  const selectedSetEnteredWorkspace = !h.root.querySelector(".ms-study-home-screen") && h.store.activeStudySetId === h.set3.id;

  return {
    structure: { hasDeckSummary, hasDeckList, deckEntryCount, libCount: libButtons.length, everyLibHasSvg },
    interactions: {
      pinToggled: !set2Before && set2AfterPin,
      catUpdated,
      filteredCardCount,
      sortUpdated,
      searchFilteredCount,
      createDialogOpened,
      deckModalOpened,
      libraryOpenedDismissedHome,
      selectedSetEnteredWorkspace,
    },
  };
};

(window as any).ready = true;
`;

try {
  await writeFile(join(temporary, "obsidian-fixture.ts"), (await readFile(join(workspaceDir, "obsidian-fixture.txt"), "utf8")).replaceAll("__PROJECT__", project));
  await writeFile(join(temporary, "home-visual-fixture.ts"), fixtureSource);
  for (const name of ["fakePdf", "fakeMammoth"]) {
    await writeFile(join(temporary, name + ".ts"), await readFile(join(project, "src/documents/acceptance-fixtures", name + ".txt"), "utf8"));
  }
  await writeFile(join(temporary, "fakePdf.ts"), (await readFile(join(temporary, "fakePdf.ts"), "utf8")) + "\nexport async function initPdfWorker() {}\n");
  const hashes = Object.fromEntries(["法考/刑法总则精讲.pdf", "法考/民法典物权编笔记.docx", "网页摘录/最高法指导案例汇编.html", "法考/行政法重点梳理.md"].map((p) => [p, createHash("sha256").update(p).digest("hex")]));
  await writeFile(join(temporary, "crypto.ts"), `const hashes=${JSON.stringify(hashes)};export function createHash(){let input;return{update(v){input=v;return this;},digest(){return hashes[input]??"0".repeat(64);}}}export function randomBytes(n){return{toString(){return "0".repeat(n*2);}};}`);
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('network unused');}export function createServer(){throw new Error('server unused');}");

  const realObsidianHost = await loadRealObsidianAppCss();
  await writeFile(join(temporary, "obsidian-app.css"), realObsidianHost.css);

  const styles = await Promise.all([
    "src/styles/styles-base.css",
    "src/styles/styles-reader.css",
    "src/styles/styles-mindmap.css",
    "src/styles/styles-organize.css",
    "src/styles/styles-workspace.css",
  ].map((name) => readFile(join(project, name), "utf8")));
  await writeFile(join(temporary, "styles.css"), styles.join("\n"));
  await writeFile(
    join(temporary, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>MarginStudy OPT-UI-HOME-01 acceptance</title><link id="obsidian-host-css" rel="stylesheet" href="/obsidian-app.css"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}#fixtures{height:100vh;width:100vw}.workspace-leaf{height:100%;width:100%}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>',
  );

  await build({
    entryPoints: [join(temporary, "home-visual-fixture.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    plugins: [{
      name: "public-synthetic-host-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
        builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: join(temporary, "fakePdf.ts") }));
      },
    }],
  });

  const allowed = new Set(["index.html", "fixture.js", "styles.css", "obsidian-app.css"]);
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
    if (!allowed.has(name)) { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8");
    res.end(await readFile(join(temporary, name)));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const session = `marginstudy-home-visual-${process.pid}`;
  const browser = (...args) => runBrowser(session, ...args);

  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1510", "962");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    await browser("wait", "--fn", "window.ready === true");

    // Capture screenshots if requested (with real Obsidian app.css enabled!)
    const capturedScreenshots = [];
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      const shots = [
        { name: `${screenshotPrefix}-1510x962-light.png`, w: "1510", h: "962", dpr: "2", theme: "light-default", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-1510x962-dark.png`, w: "1510", h: "962", dpr: "2", theme: "dark-normal", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-380x700-light.png`, w: "380", h: "700", dpr: "2", theme: "light-normal", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-380x700-dark.png`, w: "380", h: "700", dpr: "2", theme: "dark-normal", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-320x568-light.png`, w: "320", h: "568", dpr: "2", theme: "light-normal", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-1280x800-search-open.png`, w: "1280", h: "800", dpr: "2", theme: "light-default", section: "学习集", opts: { openSearch: true }, hover: null },
        { name: `${screenshotPrefix}-1510x962-sepia-reading-light.png`, w: "1510", h: "962", dpr: "2", theme: "obsidian-default-light", section: "学习集", opts: { readingTheme: "sepia" }, hover: null },
        { name: `${screenshotPrefix}-r4-light-purple-hover.png`, w: "1510", h: "962", dpr: "2", theme: "obsidian-default-light", section: "学习集", opts: {}, hover: ".ms-study-home-create" },
        { name: `${screenshotPrefix}-r4-low-contrast-dark.png`, w: "1510", h: "962", dpr: "2", theme: "low-contrast-community-dark", section: "学习集", opts: {}, hover: null },
        { name: `${screenshotPrefix}-r4-dark-blue.png`, w: "1510", h: "962", dpr: "2", theme: "community-dark", section: "卡组", opts: {}, hover: ".ms-study-home-review-cta" },
      ];
      for (const shot of shots) {
        await browser("set", "viewport", shot.w, shot.h, shot.dpr);
        await browser("eval", `window.setupVisualScene(${JSON.stringify(shot.theme)}, ${JSON.stringify(shot.section)}, ${JSON.stringify(shot.opts)})`);
        if (shot.hover) {
          await browser("hover", shot.hover);
          await browser("eval", "new Promise(r => setTimeout(r, 220))");
        }
        const filePath = join(screenshotDir, shot.name);
        await browser("screenshot", filePath);
        capturedScreenshots.push(filePath);
      }
      await browser("set", "viewport", "1510", "962", "1");
    }

    const a2Runtime = JSON.parse((await browser("eval", "window.runA2Runtime()")).stdout);
    const a3Result = JSON.parse((await browser("eval", "window.runA3Themes()")).stdout);

    // A3b: Real Obsidian app.css + real :hover (12 values = 3 themes x 2 buttons x normal/hover) + low-contrast dark text audit + sepia isolation
    const a3bPrimaryMeasurements = [];
    const a3bThemes = ["obsidian-default-light", "obsidian-default-dark", "community-dark"];
    for (const presetName of a3bThemes) {
      for (const [section, btnLabel, selector] of [
        ["学习集", "create", ".ms-study-home-create"],
        ["卡组", "review-cta", ".ms-study-home-review-cta"],
      ]) {
        await browser("eval", `window.setupVisualScene(${JSON.stringify(presetName)}, ${JSON.stringify(section)}, {})`);
        // Move pointer away for clean normal state
        await browser("hover", ".ms-study-home-brand");
        const normal = JSON.parse((await browser("eval", `window.measureButtonContrast(${JSON.stringify(selector)})`)).stdout);
        a3bPrimaryMeasurements.push({ theme: presetName, button: btnLabel, state: "normal", ...normal });
        // Real Chromium :hover state
        await browser("hover", selector);
        const hovered = JSON.parse((await browser("eval", `window.measureButtonContrast(${JSON.stringify(selector)})`)).stdout);
        a3bPrimaryMeasurements.push({ theme: presetName, button: btnLabel, state: "hover", ...hovered });
      }
    }
    const lowContrastDarkAudit = JSON.parse((await browser("eval", "window.runLowContrastDarkTextAudit()")).stdout);
    const sepiaAudit = JSON.parse((await browser("eval", "window.runSepiaIsolationCheck()")).stdout);
    const reviewCtaNormalBgs = a3bPrimaryMeasurements
      .filter((m) => m.button === "review-cta" && m.state === "normal")
      .map((m) => ({ theme: m.theme, bg: m.bg, computedBg: m.computedBg }));
    const reviewCtaFollowsAccent = new Set(reviewCtaNormalBgs.map((x) => x.bg)).size === 3;
    const worstPrimary12Ratio = Math.min(...a3bPrimaryMeasurements.map((m) => m.ratio ?? 0));
    const allHoveredMatched = a3bPrimaryMeasurements.filter((m) => m.state === "hover").every((m) => m.hovered === true);
    const a3bResult = {
      obsidianAppCss: { real: realObsidianHost.real, source: realObsidianHost.source, bytes: realObsidianHost.css.length },
      all12Pass45: a3bPrimaryMeasurements.length === 12 && a3bPrimaryMeasurements.every((m) => m.ratio >= 4.5),
      allHoveredMatched,
      worstPrimary12Ratio,
      reviewCtaFollowsAccent,
      reviewCtaNormalBgs,
      measurements12: a3bPrimaryMeasurements,
      lowContrastDarkAudit,
      sepiaAudit,
    };

    const a4Viewports = [];
    for (const [w, h] of [[1510, 962], [1280, 800], [900, 700], [380, 700]]) {
      await browser("set", "viewport", String(w), String(h), "1");
      const vpRes = JSON.parse((await browser("eval", `window.runA4ViewportCheck(${w}, ${h})`)).stdout);
      a4Viewports.push(vpRes);
    }

    const a4bViewports = [];
    for (const [w, h] of [[380, 700], [320, 568]]) {
      await browser("set", "viewport", String(w), String(h), "1");
      const vpRes = JSON.parse((await browser("eval", `window.runA4bNarrowVerticalCheck(${w}, ${h})`)).stdout);
      a4bViewports.push(vpRes);
    }

    const a4cViewports = [];
    for (const [w, h] of [[1510, 962], [1280, 800], [900, 700], [380, 700], [320, 568]]) {
      await browser("set", "viewport", String(w), String(h), "1");
      const vpRes = JSON.parse((await browser("eval", `window.runA4cSearchAndNarrowSelects(${w}, ${h})`)).stdout);
      a4cViewports.push(vpRes);
    }

    const navigationViewports = [];
    const navigationSections = ["学习集", "卡组", "资料库"];
    const maxNarrowHomeHeight = Math.round(700 * 1.2);
    for (const [w, h, ribbonWidthPx = 0] of [[380, 700], [320, 568], [320, 640, 43]]) {
      await browser("set", "viewport", String(w), String(h), "1");
      await browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features: [{ name: "prefers-reduced-motion", value: "reduce" }] }));
      for (const theme of ["light-normal", "dark-normal"]) {
        await browser("eval", `window.setupVisualScene(${JSON.stringify(theme)}, "学习集", { ribbonWidthPx: ${ribbonWidthPx} })`);
        await browser("hover", ".ms-study-home-brand");
        const layout = JSON.parse((await browser("eval", "window.measureHomeNavigation()")).stdout);
        const sectionSelector = (section) => `[data-home-section-button="${section}"]`;
        const buttonStyle = async (selector) => JSON.parse((await browser("eval", `window.readNavigationButtonStyle(${JSON.stringify(selector)})`)).stdout);
        const hoverChecks = [];
        if (w === 380) {
          for (const button of layout.buttons.filter((b) => b.section !== "学习集" && b.rightClip === 0 && b.hit)) {
            const selector = `.ms-study-home-navigation button[aria-label="${button.label}"]`;
            await browser("hover", selector);
            const hovered = await buttonStyle(selector);
            hoverChecks.push({ label: button.label, ...hovered, changed: hovered.background !== button.background || hovered.color !== button.color });
          }
        }
        const sections = [];
        let active;
        let focus;
        for (const section of navigationSections) {
          const button = layout.buttons.find((item) => item.section === section && item.hit);
          if (button) {
            const selector = sectionSelector(section);
            if (w === 380 && section === "卡组") {
              const { x, y, width, height } = button.bounds;
              await browser("mouse", "move", String(x + width / 2), String(y + height / 2));
              await browser("mouse", "down", "left");
              active = await buttonStyle(selector);
              await browser("mouse", "up", "left");
            } else {
              await browser("click", selector);
            }
          }
          const state = JSON.parse((await browser("eval", `window.readHomeNavigationSection(${JSON.stringify(section)})`)).stdout);
          sections.push({ section, ...state });
          if (w === 380 && section === "学习集") {
            await browser("press", "Tab");
            focus = await buttonStyle(sectionSelector("卡组"));
          }
        }
        const interactionStylesPass = w === 320 || (
          hoverChecks.length === 7 && hoverChecks.every((b) => b.hover && b.changed && b.contrast >= b.minContrast) &&
          active?.active && active.contrast >= active.minContrast && focus?.focusVisible && focus.focusContrast >= 3
        );
        const ribbonLayoutPass = ribbonWidthPx === 0 || (
          layout.workspaceLeft === ribbonWidthPx && layout.workspaceWidth === w - ribbonWidthPx &&
          layout.rv08Rows === 2 && layout.sectionRowCount === 1 && layout.maxButtonOverlap === 0 &&
          layout.buttons.every((b) => !b.verticallyClipped)
        );
        const ok = layout.viewport[0] === w && layout.viewport[1] === h && layout.hostCssEnabled &&
          layout.hostVariableOverrides.length === 0 && layout.navHeight <= 80 &&
          layout.navScrollWidth === layout.navClientWidth &&
          layout.buttons.length === 8 && layout.buttons.every((b) => b.leftClip === 0 && b.rightClip === 0 && b.textFits && b.hit &&
            b.contrast >= b.minContrast && b.transitionDisabled) && interactionStylesPass && ribbonLayoutPass &&
          sections.every((s) => s.trustedClick && s.sectionSelected && s.pageOverflowX === 0 &&
            s.stacked.length === 0 && s.scrollHeight <= maxNarrowHomeHeight);
        navigationViewports.push({ theme, ribbonWidthPx, ...layout, sections, hoverChecks, active, focus, ok });
      }
    }
    await browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features: [] }));

    const desktopGeometry = [];
    for (const [w, h] of [[1510, 962], [1280, 800], [900, 700]]) {
      await browser("set", "viewport", String(w), String(h), "1");
      await browser("mouse", "move", String(w - 1), "0");
      await browser("eval", `window.setupVisualScene("dark-normal")`);
      desktopGeometry.push(JSON.parse((await browser("eval", "window.measureDesktopHomeGeometry()")).stdout));
    }

    await browser("set", "viewport", "1510", "962", "1");
    const a5Result = JSON.parse((await browser("eval", "window.runA5HierarchyAndInteractions()")).stdout);

    // Evaluate A1..A5 binary pass/fail
    const a1Passed = a1Static.violations.length === 0 && a1Static.shadowedVars.length === 0;
    const a2Passed =
      a2Static.emojiMatches.length === 0 &&
      a2Static.starMatches.length === 0 &&
      a2Runtime.emojiMatches.length === 0 &&
      a2Runtime.starMatches.length === 0 &&
      a2Runtime.pinHasSvg;

    const a3ContrastFailures = a3Result.themeReports.flatMap((t) =>
      t.checks.filter((c) => !c.ok).map((c) => ({ theme: t.presetName, ...c }))
    );
    const a3DarkFailures = [
      ...a3Result.themeReports.flatMap((t) => t.darkSurfaces.filter((s) => !s.ok).map((s) => ({ theme: t.presetName, ...s }))),
      ...a3Result.syntheticDarkSurfaces.filter((s) => !s.ok).map((s) => ({ theme: "synthetic-dark", ...s })),
    ];
    const a3Passed =
      a3ContrastFailures.length === 0 &&
      a3DarkFailures.length === 0 &&
      a3Result.varFollow.lightBgChanged &&
      a3Result.varFollow.lightAccentChanged &&
      a3Result.varFollow.darkBgChanged &&
      a3Result.varFollow.darkAccentChanged;

    const a4Failures = [];
    for (const vp of a4Viewports) {
      for (const tab of vp.tabOverflows) {
        if (!tab.ok) a4Failures.push({ viewport: vp.viewport, type: "tab-overflow", ...tab });
      }
      for (const ctrl of vp.controls) {
        if (!ctrl.visible || !ctrl.inBounds) a4Failures.push({ viewport: vp.viewport, type: "control-bounds", ...ctrl });
      }
      if (vp.overlaps.length > 0) a4Failures.push({ viewport: vp.viewport, type: "control-overlap", overlaps: vp.overlaps });
      if (!vp.popoverOverflow.ok) a4Failures.push({ viewport: vp.viewport, type: "popover-overflow", ...vp.popoverOverflow });
    }
    const a4Passed = a4Failures.length === 0;

    const a3bPassed =
      a3bResult.all12Pass45 &&
      a3bResult.allHoveredMatched &&
      a3bResult.reviewCtaFollowsAccent &&
      a3bResult.lowContrastDarkAudit.allEnabledPass45 &&
      a3bResult.lowContrastDarkAudit.exemptDisabledRows.length >= 1 &&
      a3bResult.sepiaAudit.sepiaIsolated;
    const a4bPassed = a4bViewports.every((v) => v.stackedCount === 0) &&
      (a4bViewports.find((v) => v.viewport[0] === 380)?.scrollHeights["学习集"] ?? Infinity) <= Math.round(700 * 1.2);
    const a4cPassed = a4cViewports.every((v) => v.ok);

    const a5Passed =
      a5Result.structure.hasDeckSummary &&
      a5Result.structure.hasDeckList &&
      a5Result.structure.deckEntryCount >= 2 &&
      a5Result.structure.everyLibHasSvg &&
      a5Result.interactions.pinToggled &&
      a5Result.interactions.catUpdated &&
      a5Result.interactions.filteredCardCount === 1 &&
      a5Result.interactions.sortUpdated &&
      a5Result.interactions.searchFilteredCount === 1 &&
      a5Result.interactions.createDialogOpened &&
      a5Result.interactions.deckModalOpened &&
      a5Result.interactions.libraryOpenedDismissedHome &&
      a5Result.interactions.selectedSetEnteredWorkspace;

    const results = [
      {
        id: "A1",
        name: "主页 CSS 0 硬编码颜色与顶层变量解耦",
        passed: a1Passed,
        details: {
          hardcodedColorCount: a1Static.violations.length,
          shadowedObsidianVarCount: a1Static.shadowedVars.length,
          sampleViolations: a1Static.violations.slice(0, 8),
          shadowedVars: a1Static.shadowedVars,
        },
      },
      {
        id: "A2",
        name: "主页 0 emoji 且星标为 Lucide SVG",
        passed: a2Passed,
        details: { static: a2Static, runtime: a2Runtime },
      },
      {
        id: "A3",
        name: "亮暗双主题 WCAG AA 对比度 + 变量实时跟随 + 暗色不透明",
        passed: a3Passed,
        details: {
          varFollow: a3Result.varFollow,
          contrastFailures: a3ContrastFailures,
          darkSurfaceFailures: a3DarkFailures,
        },
      },
      {
        id: "A3b",
        name: "三套主题主按钮对比度 >=4.5:1 + 棕褐阅读配色隔离",
        passed: a3bPassed,
        details: a3bResult,
      },
      {
        id: "A4",
        name: "四视口零横向溢出与顶栏零重叠",
        passed: a4Passed,
        details: {
          viewportsChecked: a4Viewports.map((v) => v.viewport),
          failures: a4Failures,
        },
      },
      {
        id: "A4b",
        name: "窄屏文本不竖排（380x700 / 320x568）与纵向高度受控",
        passed: a4bPassed,
        details: { viewports: a4bViewports },
      },
      {
        id: "A4c",
        name: "1280 与全视口展开搜索零溢出零重叠 + 320/380 下拉不截字",
        passed: a4cPassed,
        details: { viewports: a4cViewports },
      },
      {
        id: "A4d",
        name: "窄窗主页导航完整可见、可点击且整页无横向溢出",
        passed: navigationViewports.every((viewport) => viewport.ok),
        details: { maxNarrowHomeHeight, viewports: navigationViewports },
      },
      {
        id: "A5",
        name: "结构化层次（卡组摘要/列表、资料库 SVG）与完整交互",
        passed: a5Passed,
        details: a5Result,
      },
    ];

    const report = {
      passed: results.every((r) => r.passed),
      passedCount: results.filter((r) => r.passed).length,
      totalCount: results.length,
      capturedScreenshots,
      desktopGeometry,
      results,
    };

    if (outPath) {
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, JSON.stringify(report, null, 2) + "\n");
    }

    for (const item of results) {
      console.log(`${item.passed ? "PASS" : "FAIL"} ${item.id} ${item.name}: ${JSON.stringify(item.details)}`);
    }
    if (!report.passed) {
      console.error(`FAIL study-home-visual: ${report.passedCount}/${report.totalCount} passed`);
      process.exitCode = 1;
    } else {
      console.log(`PASS study-home-visual: ${report.passedCount}/${report.totalCount} passed`);
    }
  } finally {
    await browser("close").catch(() => {});
    await new Promise((done) => server.close(done));
  }
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
