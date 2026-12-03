/**
 * [INPUT]: 依赖连线模型类型与 Store 的颜色校验。
 * [OUTPUT]: 提供色板、样式优先级、SVG 箭头定义与 Canvas 转换。
 * [POS]: 统一脑图渲染、样式弹窗和多格式导出的连线样式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { EdgeArrow, EdgeLineStyle, EdgeStyleSpec } from "../types";
import { isSafeEdgeColor } from "../model/store";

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

export const BRANCH_APPEARANCE: Record<string, { color: string; width: number; dash?: string }> = {
  right: { color: "#4078bd", width: 2 },
  left: { color: "#c05a4a", width: 2, dash: "8 4" },
  both: { color: "#8064b4", width: 3 },
  tree: { color: "#458967", width: 3, dash: "2 4" },
  logic: { color: "#b17828", width: 2, dash: "10 3 2 3" },
  mind: { color: "#c55d8c", width: 4 },
  mini: { color: "#668593", width: 1.5, dash: "3 3" },
  down: { color: "#327e9c", width: 3, dash: "12 5" },
  org: { color: "#6559a6", width: 2.5, dash: "1 3" },
  timeline: { color: "#b46c39", width: 4, dash: "7 3" },
};

export interface ResolveEdgeAppearanceInput {
  spec?: EdgeStyleSpec;
  structural: boolean;
  layout?: string;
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
  spec, structural, layout, fallbackColor, defaultWidth = 2.5, opacity = "0.75",
}: ResolveEdgeAppearanceInput): ResolvedEdgeAppearance {
  const branch = structural && layout ? BRANCH_APPEARANCE[layout] : undefined;
  const pattern = spec?.lineStyle ? EDGE_LINE_STYLE_OPTIONS[spec.lineStyle] : undefined;
  return {
    stroke: spec?.color || branch?.color || fallbackColor,
    width: spec?.width ?? branch?.width ?? defaultWidth,
    opacity,
    dasharray: pattern ? pattern.dasharray : branch?.dash,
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
