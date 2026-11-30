/**
 * [INPUT]: 依赖 Node fs/path/os 读取本机 Obsidian asar 中的真实 app.css（缺失时回退内嵌等价宿主样式）。
 * [OUTPUT]: 导出 loadRealObsidianAppCss、CHROME_THEME_PRESETS、scanHardcodedColorsInCss 与浏览器端色彩/对比度/几何计算辅助代码片段。
 * [POS]: Batch 2 视觉质感验收（workspace-chrome-visual）与真实宿主样式审计的公共底座模块。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const FALLBACK_OBSIDIAN_APP_CSS = `
:root, body.theme-light {
  --background-primary: #ffffff;
  --background-primary-alt: #fafafa;
  --background-secondary: #f6f6f6;
  --background-secondary-alt: #ececec;
  --text-normal: #222222;
  --text-muted: #5c5c5c;
  --text-faint: #757575;
  --text-color: #222222;
  --text-on-accent: #ffffff;
  --interactive-normal: #ffffff;
  --interactive-hover: #fafafa;
  --interactive-accent: #8a5cf5;
  --interactive-accent-hover: #9973f7;
  --background-modifier-border: #e0e0e0;
  --background-modifier-hover: rgba(0, 0, 0, 0.067);
  --background-modifier-active-hover: rgba(138, 92, 245, 0.1);
  --input-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.12), 0 2px 3px 0 rgba(0, 0, 0, 0.05), 0 1px 1.5px 0 rgba(0, 0, 0, 0.03);
  --input-shadow-hover: inset 0 0 0 1px rgba(0, 0, 0, 0.17), 0 2px 3px 0 rgba(0, 0, 0, 0.1);
  --size-2-1: 2px;
  --size-2-2: 4px;
  --size-4-1: 4px;
  --size-4-5: 20px;
  --radius-s: 4px;
  --radius-m: 8px;
  --shadow-s: 0 1px 2px rgba(0, 0, 0, 0.08);
}
body.theme-dark {
  --background-primary: #1e1e1e;
  --background-primary-alt: #242424;
  --background-secondary: #262626;
  --background-secondary-alt: #2e2e2e;
  --text-normal: #dcddde;
  --text-muted: #9fa4ad;
  --text-faint: #878c96;
  --text-color: #dcddde;
  --text-on-accent: #ffffff;
  --interactive-normal: #363636;
  --interactive-hover: #3f3f3f;
  --interactive-accent: #7f6df2;
  --interactive-accent-hover: #8875ff;
  --background-modifier-border: #363636;
  --background-modifier-hover: rgba(255, 255, 255, 0.067);
  --background-modifier-active-hover: rgba(127, 109, 242, 0.15);
  --input-shadow: inset 0 0.5px 0.5px 0.5px rgba(255, 255, 255, 0.09), 0 2px 4px 0 rgba(0, 0, 0, 0.15);
  --input-shadow-hover: inset 0 0.5px 1px 0.5px rgba(255, 255, 255, 0.16), 0 2px 3px 0 rgba(0, 0, 0, 0.3);
  --radius-s: 4px;
  --radius-m: 8px;
  --shadow-s: 0 2px 8px rgba(0, 0, 0, 0.35);
}
button:not(.clickable-icon) {
  color: var(--text-color);
  background-color: var(--interactive-normal);
  box-shadow: var(--input-shadow);
  padding: var(--size-4-1) var(--size-4-5);
}
button:not(.clickable-icon):hover {
  background-color: var(--interactive-hover);
  box-shadow: var(--input-shadow-hover);
}
.clickable-icon {
  background-color: transparent;
  box-shadow: none;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--size-2-1) var(--size-2-2);
  border-radius: var(--radius-s);
}
.clickable-icon:hover {
  background-color: var(--background-modifier-hover);
  color: var(--text-normal);
}
`;

async function readAsarEntry(asarPath, target) {
  const handle = await open(asarPath, "r");
  try {
    const sizeBuf = Buffer.alloc(16);
    await handle.read(sizeBuf, 0, 16, 0);
    const headerSize = sizeBuf.readUInt32LE(12);
    const dataOffset = 8 + sizeBuf.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerSize);
    await handle.read(headerBuf, 0, headerSize, 16);
    const header = JSON.parse(headerBuf.toString("utf8"));
    const entry = header?.files?.[target];
    if (!entry || typeof entry.size !== "number") return null;
    const cssBuf = Buffer.alloc(entry.size);
    await handle.read(cssBuf, 0, entry.size, dataOffset + Number(entry.offset));
    return cssBuf;
  } finally {
    await handle.close();
  }
}

export async function loadRealObsidianAppCss() {
  const candidates = [];
  if (process.env.MARGINSTUDY_OBSIDIAN_ASAR) {
    candidates.push({ kind: "asar", path: process.env.MARGINSTUDY_OBSIDIAN_ASAR });
  }
  const userObsidianDir = join(homedir(), "Library/Application Support/obsidian");
  const pinnedAsar = join(userObsidianDir, "obsidian-1.15.1.asar");
  if (existsSync(pinnedAsar)) {
    candidates.push({ kind: "asar", path: pinnedAsar });
  }
  if (existsSync(userObsidianDir)) {
    try {
      const files = (await readdir(userObsidianDir))
        .filter((f) => /^obsidian-.*\.asar$/i.test(f) && f !== "obsidian-1.15.1.asar")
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
      const buf = c.kind === "file" ? await readFile(c.path) : await readAsarEntry(c.path, "app.css");
      if (buf && buf.byteLength > 10000) {
        return {
          css: buf.toString("utf8"),
          appCssReal: true,
          real: true,
          appCssBytes: buf.byteLength,
          source: c.path,
        };
      }
    } catch {}
  }

  return {
    css: FALLBACK_OBSIDIAN_APP_CSS,
    appCssReal: false,
    real: false,
    appCssBytes: Buffer.byteLength(FALLBACK_OBSIDIAN_APP_CSS, "utf8"),
    source: "synthetic-fallback (Obsidian.app not installed)",
  };
}

/**
 * Three canonical theme presets for Batch 2 real-host visual acceptance:
 * 1. light-normal: real Obsidian app.css default light theme
 * 2. dark-low-contrast: dark theme with low-contrast community surface/muted variables
 * 3. high-contrast: high-contrast theme with pure white surface, black ink, and vivid accent
 */
export const CHROME_THEME_PRESETS = {
  "light-normal": {
    label: "正常浅色",
    bodyClasses: ["theme-light"],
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
      "--interactive-normal": "#ffffff",
      "--interactive-hover": "#fafafa",
      "--interactive-accent": "#9973f7",
      "--interactive-accent-hover": "#8a5cf5",
      "--background-modifier-border": "#e0e0e0",
      "--background-modifier-hover": "#ebebee",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 1px 2px rgba(0, 0, 0, 0.08)",
    },
  },
  "dark-low-contrast": {
    label: "低对比深色",
    bodyClasses: ["theme-dark", "ms-theme-dark"],
    dark: true,
    vars: {
      "--background-primary": "#1e2026",
      "--background-primary-alt": "#23262e",
      "--background-secondary": "#252830",
      "--background-secondary-alt": "#2d313b",
      "--text-normal": "#e2e6ef",
      "--text-muted": "#7b8394",
      "--text-faint": "#687080",
      "--text-on-accent": "#ffffff",
      "--interactive-normal": "#323642",
      "--interactive-hover": "#3c4150",
      "--interactive-accent": "#6aa1ff",
      "--interactive-accent-hover": "#82b1ff",
      "--background-modifier-border": "#353945",
      "--background-modifier-hover": "#2f3340",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 2px 10px rgba(0, 0, 0, 0.4)",
    },
  },
  "high-contrast": {
    label: "高对比",
    bodyClasses: ["theme-light"],
    dark: false,
    vars: {
      "--background-primary": "#ffffff",
      "--background-primary-alt": "#f4f4f4",
      "--background-secondary": "#ebebeb",
      "--background-secondary-alt": "#dcdcdc",
      "--text-normal": "#000000",
      "--text-muted": "#333333",
      "--text-faint": "#4a4a4a",
      "--text-on-accent": "#ffffff",
      "--interactive-normal": "#f2f2f2",
      "--interactive-hover": "#e0e0e0",
      "--interactive-accent": "#0044cc",
      "--interactive-accent-hover": "#003399",
      "--background-modifier-border": "#1f1f1f",
      "--background-modifier-hover": "#d8e4ff",
      "--radius-s": "4px",
      "--radius-m": "8px",
      "--shadow-s": "0 1px 3px rgba(0, 0, 0, 0.25)",
    },
  },
};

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

/**
 * Strips the fallback argument inside balanced var(--token, <fallback>) calls so only
 * direct hardcoded color literals outside var(...) fallbacks are audited.
 */
function stripVarFallbacks(value) {
  let out = "";
  let i = 0;
  while (i < value.length) {
    if (value.slice(i, i + 4).toLowerCase() === "var(") {
      let depth = 1;
      let j = i + 4;
      let commaIdx = -1;
      while (j < value.length && depth > 0) {
        const ch = value[j];
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === "," && depth === 1 && commaIdx < 0) commaIdx = j;
        j++;
      }
      if (commaIdx >= 0) {
        out += value.slice(i, commaIdx) + ")";
      } else {
        out += value.slice(i, j);
      }
      i = j;
      continue;
    }
    out += value[i];
    i++;
  }
  return out;
}

/**
 * Scans CSS rules whose selector matches `selectorMatcher(selector)` and returns all direct
 * hardcoded color tokens (#hex, rgb/rgba/hsl/hsla, CSS named colors) after stripping var(...) fallbacks.
 */
export function scanHardcodedColorsInCss(cssText, selectorMatcher) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const violations = [];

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

      if (selectorMatcher(selector)) {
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

            const valNoUrl = val.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, "url()");
            const valNoVarFallbacks = stripVarFallbacks(valNoUrl);
            const hexMatches = valNoVarFallbacks.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
            const fnMatches = valNoVarFallbacks.match(/\b(?:rgb|rgba|hsl|hsla)\s*\(/gi) || [];
            const valWithoutVarNames = valNoVarFallbacks.replace(/--[a-zA-Z0-9_-]+/g, "");
            const words = valWithoutVarNames.match(/\b[a-zA-Z]+\b/g) || [];
            const namedMatches = words.filter((w) => CSS_NAMED_COLORS.has(w.toLowerCase()));
            for (const token of [...hexMatches, ...fnMatches, ...namedMatches]) {
              violations.push({ line, selector, prop, token, val });
            }
          }
        }
      }
      i = j;
    }
    return i;
  }

  parseBlock(cleaned, 0);
  return violations;
}

/**
 * Browser-side helper source string providing sRGB color parsing, alpha compositing,
 * WCAG contrast calculation, and geometry helpers.
 */
export const BROWSER_AUDIT_HELPERS_SOURCE = `
interface ParsedColor { r: number; g: number; b: number; a: number; raw: string }

function parseColor(raw: string): ParsedColor | null {
  if (!raw) return null;
  const s = raw.trim();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0, raw: s };
  const srgb = s.match(/^color\\(\\s*srgb\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)(?:\\s*\\/\\s*([\\d.eE+-]+%?))?\\s*\\)$/i);
  if (srgb) {
    const aRaw = srgb[4];
    const a = aRaw == null ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
    return {
      r: Math.round(parseFloat(srgb[1]) * 255),
      g: Math.round(parseFloat(srgb[2]) * 255),
      b: Math.round(parseFloat(srgb[3]) * 255),
      a,
      raw: s,
    };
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
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0, raw: "rgba(0, 0, 0, 0)" };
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
  const bodyDark = document.body.classList.contains("theme-dark");
  let acc: ParsedColor = bodyDark
    ? { r: 30, g: 30, b: 30, a: 1, raw: "rgb(30, 30, 30)" }
    : { r: 255, g: 255, b: 255, a: 1, raw: "rgb(255, 255, 255)" };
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

function measureElementContrast(el: Element) {
  const cs = getComputedStyle(el);
  const fg = parseColor(cs.color);
  const bg = effectiveBackground(el);
  const ratio = fg ? contrastRatio(fg, bg) : 0;
  return {
    ratio: Number(ratio.toFixed(2)),
    fg: cs.color,
    bg: bg.raw,
    ownBg: cs.backgroundColor,
    boxShadow: cs.boxShadow,
    outlineColor: cs.outlineColor,
    outlineStyle: cs.outlineStyle,
  };
}

function toBox(rect: DOMRect) {
  return {
    left: Number(rect.left.toFixed(2)),
    top: Number(rect.top.toFixed(2)),
    right: Number(rect.right.toFixed(2)),
    bottom: Number(rect.bottom.toFixed(2)),
    width: Number(rect.width.toFixed(2)),
    height: Number(rect.height.toFixed(2)),
    centerY: Number((rect.top + rect.height / 2).toFixed(2)),
  };
}
`;
