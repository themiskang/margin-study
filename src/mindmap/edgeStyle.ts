/**
 * [INPUT]: 依赖 Store 的节点层级、卡片色与颜色校验。
 * [OUTPUT]: 提供分支样式继承、连线色板、SVG 箭头与 Canvas 样式转换。
 * [POS]: 统一脑图渲染、样式弹窗和多格式导出的连线样式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { EdgeArrow, EdgeLineStyle, EdgeStyleSpec, MindmapDisplaySettings, MindNode } from "../types";
import { isSafeEdgeColor, type Store } from "../model/store";

const SVG_NS = "http://www.w3.org/2000/svg";

export const EDGE_COLORS = [
  { value: "#5b6cff", label: "靛蓝" },
  { value: "#2f9bff", label: "天蓝" },
  { value: "#1fb98c", label: "翠绿" },
  { value: "#f59e0b", label: "琥珀" },
  { value: "#ef4444", label: "玫红" },
  { value: "#8b5cf6", label: "紫罗兰" },
  { value: "#06b6d4", label: "青蓝" },
  { value: "#64748b", label: "石板灰" },
] as const;

export const EDGE_LINE_STYLE_OPTIONS: Record<EdgeLineStyle, {
  label: string; dasharray?: string; linecap?: "round";
}> = {
  solid: { label: "实线" },
  dashed: { label: "虚线", dasharray: "8 5" },
  dotted: { label: "点线", dasharray: "2 5", linecap: "round" },
};

export const EDGE_WIDTH_PRESETS = [
  { value: 1.5, label: "细" },
  { value: 2.5, label: "标准" },
  { value: 4, label: "粗" },
] as const;

export const EDGE_ARROW_OPTIONS: { value: EdgeArrow; label: string }[] = [
  { value: "none", label: "无箭头" },
  { value: "end", label: "终点箭头" },
  { value: "start", label: "起点箭头" },
  { value: "both", label: "双向箭头" },
];

export const BRANCH_APPEARANCE: Record<string, { color: string; width: number }> = {
  right: { color: "#5d7898", width: 2 },
  left: { color: "#9b6f61", width: 2 },
  both: { color: "#81749a", width: 2.25 },
  tree: { color: "#607d69", width: 2.5 },
  logic: { color: "#8a7857", width: 2 },
  mind: { color: "#917086", width: 2.5 },
  mini: { color: "#667b85", width: 2 },
  down: { color: "#537e8d", width: 2.25 },
  org: { color: "#7473a0", width: 2.5 },
  timeline: { color: "#93755d", width: 2.25 },
};
export const MAP_EDGE_COLOR = "var(--ms-map-edge, #7b8494)";
export const UNIFORM_EDGE_COLOR = "var(--ms-map-edge)";

function* branchAncestors(store: Pick<Store, "getNode">, source?: MindNode, target?: MindNode) {
  const visited = new Set<string>();
  if (target) { visited.add(target.id); yield target; }
  for (let node = source; node && !visited.has(node.id); node = node.parentId ? store.getNode(node.parentId) : undefined) {
    visited.add(node.id);
    yield node;
  }
}

export function effectiveBranchStyle(store: Pick<Store, "getNode">, source?: MindNode, target?: MindNode): string | undefined {
  for (const node of branchAncestors(store, source, target)) if (node.layout) return node.layout;
  return undefined;
}

export function effectiveBranchCardColor(store: Pick<Store, "getNode" | "getCard">, source?: MindNode, target?: MindNode): string | undefined {
  for (const node of branchAncestors(store, source, target)) {
    const color = (node.cardId ? store.getCard(node.cardId)?.color : undefined) ?? node.color;
    if (color) return color;
  }
  return undefined;
}

function readableCardColor(color?: string): string | undefined {
  if (!color || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) return;
  const hex = color.length === 4 ? color.replace(/[\da-f]/gi, digit => digit + digit) : color;
  const channels = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  if (luminance >= 0.165 && luminance <= 0.245) return hex;
  // 在线性 RGB 中调明度，保留色相并留出 8 位量化余量。
  const target = luminance < 0.165 ? 0.169 : 0.241;
  const adjusted = channels.map(value => luminance > target ? value * target / luminance
    : value + (1 - value) * (target - luminance) / (1 - luminance));
  const srgb = adjusted.map(value => value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);
  return "#" + srgb.map(value => Math.round(value * 255).toString(16).padStart(2, "0")).join("");
}

export interface ResolveEdgeAppearanceInput {
  spec?: EdgeStyleSpec;
  structural: boolean;
  layout?: string;
  branchColorMode?: MindmapDisplaySettings["branchColorMode"];
  cardColor?: string;
  fallbackColor: string;
  defaultWidth?: number;
  opacity?: string;
}

export interface ResolvedEdgeAppearance {
  stroke: string;
  width: number;
  opacity: string;
  dasharray?: string;
  linecap?: "round";
  arrow: EdgeArrow;
}

export function resolveEdgeAppearance({
  spec, structural, layout, branchColorMode, cardColor, fallbackColor, defaultWidth = 2.5, opacity,
}: ResolveEdgeAppearanceInput): ResolvedEdgeAppearance {
  const uniform = structural && branchColorMode === "uniform";
  const branch = structural && !uniform && layout ? BRANCH_APPEARANCE[layout] : undefined;
  const cardStroke = structural && branchColorMode === "card" ? readableCardColor(cardColor) : undefined;
  const pattern = spec?.lineStyle ? EDGE_LINE_STYLE_OPTIONS[spec.lineStyle] : undefined;
  return {
    stroke: spec?.color || (uniform ? UNIFORM_EDGE_COLOR : cardStroke || branch?.color || fallbackColor),
    width: spec?.width ?? branch?.width ?? defaultWidth,
    opacity: opacity ?? (structural && !spec?.color ? "1" : "0.75"),
    dasharray: pattern?.dasharray,
    linecap: pattern?.linecap,
    arrow: spec?.arrow ?? "none",
  };
}

export function ensureEdgeArrowMarker(defs: SVGDefsElement, prefix: string, color: string): string {
  const fill = color.trim();
  const colorKey = fill.replace(/[^a-zA-Z0-9_-]/g, "_");
  const baseId = `${prefix}-${colorKey}`;
  let id = baseId;
  // 同一实例内，不同的颜色写法也可能产生相同的 ID。
  for (let suffix = 1; ; suffix++) {
    const existing = defs.querySelector(`#${id}`);
    if (!existing) break;
    if (existing.firstElementChild?.getAttribute("fill") === fill) return id;
    id = `${baseId}-${suffix}`;
  }
  const marker = defs.ownerDocument.createElementNS(SVG_NS, "marker");
  for (const [name, value] of Object.entries({
    id, viewBox: "0 0 10 10", refX: "8.5", refY: "5", markerWidth: "10", markerHeight: "10",
    markerUnits: "userSpaceOnUse", orient: "auto-start-reverse",
  })) marker.setAttribute(name, value);
  const head = defs.ownerDocument.createElementNS(SVG_NS, "path");
  head.setAttribute("d", "M 0.5 1.5 L 9 5 L 0.5 8.5 Z");
  head.setAttribute("fill", fill);
  marker.append(head);
  defs.append(marker);
  return id;
}

export function applyEdgeArrowMarkers(
  path: SVGElement, arrow: EdgeArrow, defs: SVGDefsElement, prefix: string, color: string,
): void {
  const marker = arrow === "none" ? "" : `url(#${ensureEdgeArrowMarker(defs, prefix, color)})`;
  if (arrow === "start" || arrow === "both") path.setAttribute("marker-start", marker);
  else path.removeAttribute("marker-start");
  if (arrow === "end" || arrow === "both") path.setAttribute("marker-end", marker);
  else path.removeAttribute("marker-end");
}

export function resolveExportStroke(color: string, fallback = "#64748b", doc?: Document): string {
  const value = color.trim();
  if (!/var\(/i.test(value)) return value || fallback;
  const variable = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(value)?.[1];
  if (!variable || !doc?.defaultView) return fallback;
  const rootColor = doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue(variable).trim();
  const resolved = (doc.body && doc.defaultView.getComputedStyle(doc.body).getPropertyValue(variable).trim()) || rootColor;
  return resolved && !/var\(/i.test(resolved) ? resolved : fallback;
}

const CANVAS_EDGE_COLORS = new Map([
  ["1", "#ef4444"], ["2", "#f59e0b"], ["3", "#eab308"],
  ["4", "#1fb98c"], ["5", "#06b6d4"], ["6", "#8b5cf6"],
]);

export function canvasColorToEdgeColor(color: unknown): string | undefined {
  if (typeof color !== "string") return;
  const value = color.trim();
  return CANVAS_EDGE_COLORS.get(value) ?? (isSafeEdgeColor(value) ? value : undefined);
}

type CanvasEnd = "none" | "arrow";

export function edgeArrowToCanvasEnds(arrow?: EdgeArrow): { fromEnd?: CanvasEnd; toEnd?: CanvasEnd } {
  if (!arrow) return {};
  return {
    fromEnd: arrow === "start" || arrow === "both" ? "arrow" : "none",
    toEnd: arrow === "end" || arrow === "both" ? "arrow" : "none",
  };
}

export function canvasEndsToEdgeArrow(fromEnd?: unknown, toEnd?: unknown): EdgeArrow | undefined {
  if (fromEnd === "arrow") return toEnd === "arrow" ? "both" : "start";
  if (toEnd === "arrow") return "end";
  if (fromEnd === "none" || toEnd === "none") return "none";
}
