/**
 * [INPUT]: 依赖 Obsidian Markdown 渲染器、库内图片索引与卡片文本。
 * [OUTPUT]: 按容器管理渲染组件并补齐本地图片嵌入。提供 Markdown 渲染、填空解析与选区编辑。
 * [POS]: 卡片编辑、复习与导出共用填空语法。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { MarkdownRenderer, Component, App, TFile } from "obsidian";

const markdownComponents = new WeakMap<HTMLElement, Component>();
const localImageExtension = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;

function fillImageEmbeds(app: App, el: HTMLElement, sourcePath: string): void {
  for (const embed of el.querySelectorAll<HTMLElement>("span.internal-embed")) {
    if (embed.querySelector("img")) continue;
    const link = embed.getAttribute("src")?.trim();
    if (!link || !localImageExtension.test(link) || /[:\\\x00-\x1f]|^\/\/|(?:^|\/)\.\.(?:\/|$)/.test(link)) continue;
    const file = app.metadataCache?.getFirstLinkpathDest(link, sourcePath) ?? app.vault.getAbstractFileByPath(link);
    if (!(file instanceof TFile) || !localImageExtension.test(file.path)) continue;
    const img = el.ownerDocument.createElement("img");
    img.alt = embed.getAttribute("alt") ?? file.name;
    for (const key of ["width", "height"]) {
      const value = embed.getAttribute(key);
      if (value && /^\d+$/.test(value)) img.setAttribute(key, value);
    }
    img.src = app.vault.getResourcePath(file);
    embed.replaceChildren(img);
  }
}

/** 用 Obsidian 原生渲染器把 Markdown 渲染进 el（支持标题/列表/加粗/代码/公式） */
export async function renderMarkdown(app: App, md: string, el: HTMLElement, sourcePath = ""): Promise<void> {
  markdownComponents.get(el)?.unload?.();
  el.empty();
  const component = new Component();
  markdownComponents.set(el, component);
  if (typeof component.load === "function") component.load();
  await MarkdownRenderer.render(app, md ?? "", el, sourcePath, component);
  if (markdownComponents.get(el) !== component) return;
  fillImageEmbeds(app, el, sourcePath);
  // 让内部链接等在新窗口打开，避免跳走
  el.querySelectorAll("a.internal-link").forEach((a) => {
    (a as HTMLElement).setAttribute("target", "_blank");
  });
}

/** Plain {{answer}} shares question 0; explicit cN questions stay independent. */
export interface ClozeToken {
  type: "text" | "cloze";
  text: string;
  index?: number;
  hint?: string;
}

function clozeBounds(src: string, open: number) {
  const numbered = /^c([1-9]\d*)::/.exec(src.slice(open + 2));
  const start = open + 2 + (numbered?.[0].length ?? 0);
  let end = start;
  let braces = 0;
  let divider = -1;
  for (; end < src.length; end++) {
    if (braces === 0 && src.startsWith("}}", end)) break;
    if (numbered && braces === 0 && divider < 0 && src.startsWith("::", end)) divider = end;
    if (src[end] === "{") braces++;
    else if (src[end] === "}" && braces > 0) braces--;
  }
  return { numbered, start, end, divider };
}

export function parseCloze(src: string): ClozeToken[] {
  const tokens: ClozeToken[] = [];
  const re = /\{\{/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const { numbered, start, end, divider } = clozeBounds(src, m.index);
    if (end >= src.length) break;
    // Invalid numbered syntax is ordinary text, never silently question 0.
    if ((!numbered && /^c(?:\d*|-\d+)::/.test(src.slice(re.lastIndex))) || end === start) {
      re.lastIndex = end + 2;
      continue;
    }
    if (m.index > last) tokens.push({ type: "text", text: src.slice(last, m.index) });
    tokens.push({ type: "cloze", text: src.slice(start, divider < 0 ? end : divider),
      hint: divider < 0 ? undefined : src.slice(divider + 2, end), index: numbered ? parseInt(numbered[1], 10) : 0 });
    re.lastIndex = end + 2;
    last = re.lastIndex;
  }
  if (last < src.length) tokens.push({ type: "text", text: src.slice(last) });
  return tokens;
}
export function hasCloze(src: string): boolean {
  return parseCloze(src).some((token) => token.type === "cloze");
}
/** 取填空提示（隐藏答案，显示 [..n..]） */
export function clozeHint(src: string): string {
  return parseCloze(src).map((token) => token.type === "text" ? token.text : `[${token.hint || `••${token.index}••`}]`).join("");
}

/** Only the chosen question is hidden; other answers remain as context. */
export function clozeForQuestion(src: string, index: number, revealed = false): string {
  return parseCloze(src).map((token) => token.type === "text" || revealed || token.index !== index
    ? token.text : `[${token.hint || "•••"}]`).join("");
}

export function clozeIndices(...sources: string[]): number[] {
  return [...new Set(sources.flatMap((src) => parseCloze(src)
    .filter((token) => token.type === "cloze").map((token) => token.index!)))].sort((a, b) => a - b);
}

/** 正面与答案共用编号，新增题目排在当前最大编号之后。 */
export function nextClozeIndex(...sources: string[]): number {
  const indices = clozeIndices(...sources);
  return (indices[indices.length - 1] ?? 0) + 1;
}

export function toggleNumberedCloze(src: string, start: number, end: number, nextIndex: number): string {
  const splitsSurrogate = (index: number) => /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(src.slice(index - 1, index + 1));
  if (![start, end].every(Number.isInteger) || start < 0 || end > src.length || start >= end || splitsSurrogate(start) || splitsSurrogate(end)) {
    throw new Error("请选择完整的文本范围");
  }
  const selected = src.slice(start, end);
  if (!selected.trim()) throw new Error("空白不能用作挖空答案");
  const markerError = "请先选择完整挖空，避免嵌套或切断标记";
  const markers = /\{\{|\}\}/g;
  for (let marker = markers.exec(src); marker && marker.index < end; marker = markers.exec(src)) {
    const open = marker.index;
    if (marker[0] === "}}") {
      if (markers.lastIndex > start) throw new Error(markerError);
      continue;
    }
    const bounds = clozeBounds(src, open);
    if (bounds.end === src.length) throw new Error(markerError);
    const close = bounds.end + 2;
    markers.lastIndex = close;
    if (close <= start) continue;
    const answerEnd = bounds.divider < 0 ? bounds.end : bounds.divider;
    const answer = src.slice(bounds.start, answerEnd);
    const whole = start === open && end === close;
    const inner = start === bounds.start && end === answerEnd;
    if (!bounds.numbered || !(whole || inner) || src.slice(bounds.start, bounds.end).includes("{{")) {
      throw new Error(markerError);
    }
    if (!answer.trim()) throw new Error("空白不能用作挖空答案");
    return src.slice(0, open) + answer + src.slice(close);
  }
  if (!Number.isSafeInteger(nextIndex) || nextIndex < 1) throw new Error("挖空编号超出可用范围");
  const wrapped = `{{c${nextIndex}::${selected}}}`;
  const { divider, end: close } = clozeBounds(wrapped, 0);
  if (divider >= 0 || close !== wrapped.length - 2 || src[start - 1] === "{") throw new Error(markerError);
  return src.slice(0, start) + wrapped + src.slice(end);
}

/** Export conversion does not mutate the stored text. */
export function clozeForExport(src: string): string {
  return parseCloze(src).map(token => token.type === "text" ? token.text
    : /^\*\*[\s\S]*\*\*$/.test(token.text) ? token.text : `**${token.text}**`).join("");
}

/** A saved plain cloze is edited as one range operation, never a view reveal. */
export function togglePlainCloze(src: string, start: number, end: number): string {
  const cutsPair = (index: number) => index > 0 && index < src.length && /[\uD800-\uDBFF]/.test(src[index-1]) && /[\uDC00-\uDFFF]/.test(src[index]);
  if (![start,end].every(Number.isInteger) || start < 0 || end > src.length || start >= end || cutsPair(start) || cutsPair(end)) throw new Error("请选择完整的文本范围");
  let selected = src.slice(start,end);
  if (!selected.trim()) throw new Error("空白不能用作挖空答案");
  if (selected.startsWith("{{") && selected.endsWith("}}") && !/^\{\{c[1-9]\d*::/.test(selected)) selected = selected.slice(2,-2);
  else if (src.slice(start-2,start) === "{{" && src.slice(end,end+2) === "}}") { start -= 2; end += 2; }
  else {
    const before = src.slice(0,start);
    if (selected.includes("{{") || selected.includes("}}") || before.lastIndexOf("{{") > before.lastIndexOf("}}")) throw new Error("请先选择完整挖空，避免嵌套或切断标记");
    selected = "{{"+selected+"}}";
  }
  return src.slice(0,start)+selected+src.slice(end);
}
