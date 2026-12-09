/**
 * [INPUT]: 依赖阅读器偏好、浏览器键盘与滚轮事件、宿主焦点状态。
 * [OUTPUT]: 解析快捷键、识别冲突与编辑边界，并分派滚轮缩放或纵向滚动。
 * [POS]: 设置与各格式阅读器共用输入契约。PDF 保留自己的缩放提交链。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Platform } from "obsidian";
import { DEFAULT_READER_SHORTCUTS, type ReaderShortcuts, type DocumentWheelZoom } from "../types";
import { hasBlockingHistoryOverlay } from "../utils/dom";

export type ReaderShortcut = keyof ReaderShortcuts;
export type ReaderAction = ReaderShortcut | "delete";

export const READER_SHORTCUT_LABELS: Record<ReaderShortcut, string> = {
  region: "区域框选",
  highlight: "高亮",
  underline: "下划线",
  text: "文本模式",
};
export const READER_SHORTCUTS = Object.keys(READER_SHORTCUT_LABELS) as ReaderShortcut[];

const MODIFIERS = ["Mod", "Ctrl", "Cmd", "Alt", "Shift"] as const;
const EDITOR = 'input, textarea, select, [contenteditable], [role="textbox"]';
const DIALOG = 'dialog[open], [role="dialog"][aria-modal="true"]';

function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  return target instanceof Node ? target.parentElement : null;
}

export function readerInputBlocked(doc: Document, target: EventTarget | null = null): boolean {
  return !!elementOf(target)?.closest(EDITOR + ', dialog, [role="dialog"]')
    || !!doc.activeElement?.closest(EDITOR + "," + DIALOG)
    || hasBlockingHistoryOverlay(doc)
    || !!doc.querySelector(DIALOG);
}

export function readerShortcutValue(settings: ReaderShortcuts | undefined, action: ReaderShortcut): string {
  return settings?.[action] ?? DEFAULT_READER_SHORTCUTS[action];
}

export function parseReaderShortcut(value: string) {
  if (typeof value !== "string") return null;
  const parts = value.trim().split("+").map(part => part.trim());
  const key = parts.pop()?.toUpperCase() ?? "";
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(key)) return null;
  const modifiers = MODIFIERS.filter(name => parts.some(part => part.toLowerCase() === name.toLowerCase()));
  if (modifiers.length !== parts.length) return null;
  const mod = modifiers.includes("Mod");
  const apple = Platform.isMacOS || Platform.isIosApp;
  const ctrl = modifiers.includes("Ctrl"), meta = modifiers.includes("Cmd");
  if (mod && (apple ? meta : ctrl)) return null;
  const alt = modifiers.includes("Alt"), shift = modifiers.includes("Shift");
  const code = /^[A-Z]$/.test(key) ? "Key" + key : /^[0-9]$/.test(key) ? "Digit" + key : key;
  return { label: [...modifiers, key].join("+"), key, code, ctrl: ctrl || (mod && !apple), meta: meta || (mod && apple), alt, shift };
}

const shortcutSignature = (shortcut: NonNullable<ReturnType<typeof parseReaderShortcut>>) =>
  JSON.stringify([shortcut.key, shortcut.ctrl, shortcut.meta, shortcut.alt, shortcut.shift]);

// 保留已有阅读器、工作区和宿主常用快捷键。
const RESERVED_SHORTCUTS = ["Mod+F", "Ctrl+F", "Cmd+F", "Mod+Z", "Ctrl+Z", "Cmd+Z",
  "Mod+Shift+Z", "Ctrl+Shift+Z", "Cmd+Shift+Z", "Mod+W", "Ctrl+W", "Cmd+W",
  "Cmd+Alt+K", "Cmd+Alt+M", "Cmd+Alt+H", "Ctrl+Alt+H", "Mod+Alt+I"];

export function validateReaderShortcuts(values: Record<ReaderShortcut, string>):
  { shortcuts: Record<ReaderShortcut, string> } | { message: string; fields: ReaderShortcut[] } {
  const reserved = new Set(RESERVED_SHORTCUTS.map(value => shortcutSignature(parseReaderShortcut(value)!)));
  const seen = new Map<string, ReaderShortcut>();
  const shortcuts = { ...values };
  for (const action of READER_SHORTCUTS) {
    const label = READER_SHORTCUT_LABELS[action];
    const shortcut = parseReaderShortcut(values[action]);
    if (!shortcut) return { message: `${label}：请输入字母、数字或 F1–F24，可加 Mod、Ctrl、Cmd、Alt、Shift。`, fields: [action] };
    const signature = shortcutSignature(shortcut);
    if (reserved.has(signature)) return { message: `${label}：${shortcut.label} 已被阅读器或工作区使用。`, fields: [action] };
    const other = seen.get(signature);
    if (other) return { message: `${label}与${READER_SHORTCUT_LABELS[other]}使用了同一快捷键。`, fields: [other, action] };
    seen.set(signature, action);
    shortcuts[action] = shortcut.label;
  }
  return { shortcuts };
}

export function matchReaderShortcut(event: KeyboardEvent, settings?: ReaderShortcuts): ReaderAction | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph")) return;
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
    (event.key === "Delete" || event.key === "Backspace")) return "delete";
  const key = event.key.toUpperCase();
  return READER_SHORTCUTS.find(action => {
    const shortcut = parseReaderShortcut(readerShortcutValue(settings, action));
    return shortcut && shortcut.ctrl === event.ctrlKey && shortcut.meta === event.metaKey &&
      shortcut.alt === event.altKey && shortcut.shift === event.shiftKey &&
      (shortcut.code === event.code || shortcut.key === key);
  });
}

export function readerWheelIntent(event: WheelEvent, scroll: HTMLElement, mode: DocumentWheelZoom = "ctrl"): "zoom" | "scroll" | undefined {
  const intent = mode === "wheel" ? (event.shiftKey ? "scroll" : "zoom")
    : mode === "ctrl" && (event.ctrlKey || event.metaKey) ? "zoom" : undefined;
  if (intent && !event.defaultPrevented && !readerInputBlocked(scroll.ownerDocument, event.target)) return intent;
}

export function readerWheelPixels(event: WheelEvent, scroll: HTMLElement, verticalFallback = false): number {
  const mode = event.deltaMode;
  const unit = mode === WheelEvent.DOM_DELTA_LINE ? 16 : mode === WheelEvent.DOM_DELTA_PAGE ? scroll.clientHeight : 1;
  const pixels = (event.deltaY || (verticalFallback ? event.deltaX : 0)) * unit;
  return Number.isFinite(pixels) ? pixels : 0;
}

export function scrollReaderVertically(event: WheelEvent, scroll: HTMLElement): void {
  const pixels = readerWheelPixels(event, scroll, true);
  if (!pixels) return;
  event.preventDefault();
  scroll.scrollTop += pixels;
}
