/**
 * [INPUT]: 接收节点矩形、连线端口、分支样式与连线形态。
 * [OUTPUT]: 提供端口定位、连线路径、标签坐标、导出边界与 Canvas 侧边转换。
 * [POS]: 为脑图渲染、图像导出和 Canvas 交换统一端口规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { EdgePort, MindmapDisplaySettings } from "../types";

export type ConcreteEdgePort = Exclude<EdgePort, "auto">;
export type RectBox = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export interface EdgeRouting {
  fromPort?: EdgePort;
  toPort?: EdgePort;
  reverseStructural?: boolean;
  connector?: MindmapDisplaySettings["branchConnector"];
  branchStyle?: string;
  timelineRow?: readonly RectBox[];
}
export type ComputedEdgeGeometry = {
  fromPort: ConcreteEdgePort;
  toPort: ConcreteEdgePort;
  sx: number; sy: number; tx: number; ty: number;
  c1x: number; c1y: number; c2x: number; c2y: number;
  d: string;
  labelX: number; labelY: number;
  pathBounds: Bounds;
};

export const EDGE_PORT_CYCLE = ["right", "bottom", "left", "top"] as const;
export const EDGE_PORT_OPTIONS = [
  { value: "auto", label: "自动" },
  { value: "top", label: "上" },
  { value: "right", label: "右" },
  { value: "bottom", label: "下" },
  { value: "left", label: "左" },
] as const;

const PORT_NORMALS = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] } as const;
const OPPOSITE = { top: "bottom", right: "left", bottom: "top", left: "right" } as const;
const ORTHOGONAL_STYLES = new Set(["org", "logic", "timeline", "tree"]);

export function portPoint(rect: RectBox, port: ConcreteEdgePort): { x: number; y: number } {
  const [normalX, normalY] = PORT_NORMALS[port];
  return { x: rect.x + rect.width * (1 + normalX) / 2, y: rect.y + rect.height * (1 + normalY) / 2 };
}

export function nearestPort(rect: RectBox, worldX: number, worldY: number): ConcreteEdgePort {
  let best: ConcreteEdgePort = EDGE_PORT_CYCLE[0];
  let distance = Infinity;
  for (const side of EDGE_PORT_CYCLE) {
    const { x, y } = portPoint(rect, side);
    const squared = (x - worldX) ** 2 + (y - worldY) ** 2;
    if (squared < distance) {
      best = side;
      distance = squared;
    }
  }
  return best;
}

function towards(dx: number, dy: number, horizontal = Math.abs(dx) >= Math.abs(dy)): ConcreteEdgePort {
  if (horizontal) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

function autoPair(from: RectBox, to: RectBox): [ConcreteEdgePort, ConcreteEdgePort] {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const horizontalGap = Math.max(to.x - (from.x + from.width), from.x - (to.x + to.width));
  const verticalGap = Math.max(to.y - (from.y + from.height), from.y - (to.y + to.height));
  const horizontal = (horizontalGap > 0) === (verticalGap > 0) ? undefined : horizontalGap > 0;
  const side = towards(dx, dy, horizontal);
  return [side, OPPOSITE[side]];
}

function sideFacing(rect: RectBox, point: { x: number; y: number }): ConcreteEdgePort {
  return towards(point.x - (rect.x + rect.width / 2), point.y - (rect.y + rect.height / 2));
}

export function resolveEdgePorts(
  from: RectBox, to: RectBox, fromPort?: EdgePort, toPort?: EdgePort, reverseStructural = false,
): [ConcreteEdgePort, ConcreteEdgePort] {
  const start = edgePortToCanvasSide(fromPort), end = edgePortToCanvasSide(toPort);
  if (start) return [start, end ?? sideFacing(to, portPoint(from, start))];
  if (end) return [sideFacing(from, portPoint(to, end)), end];
  if (reverseStructural) {
    const [parentSide, childSide] = autoPair(to, from);
    return [childSide, parentSide];
  }
  return autoPair(from, to);
}

export function computeEdgeGeometry(input: EdgeRouting & { from: RectBox; to: RectBox }): ComputedEdgeGeometry {
  const { from, to, branchStyle, timelineRow, reverseStructural } = input;
  const autoPorts = !edgePortToCanvasSide(input.fromPort) && !edgePortToCanvasSide(input.toPort);
  let [fromPort, toPort] = resolveEdgePorts(from, to, input.fromPort, input.toPort, reverseStructural);
  if (autoPorts && (branchStyle === "down" || branchStyle === "org")) {
    if (from.y + from.height <= to.y) [fromPort, toPort] = ["bottom", "top"];
    else if (to.y + to.height <= from.y) [fromPort, toPort] = ["top", "bottom"];
  }
  if (autoPorts && branchStyle === "tree") {
    if (from.x + from.width <= to.x) [fromPort, toPort] = ["right", "left"];
    else if (to.x + to.width <= from.x) [fromPort, toPort] = ["left", "right"];
  }
  const opposite = OPPOSITE[fromPort] === toPort;
  const connector = !input.connector || input.connector === "auto"
    ? opposite && ORTHOGONAL_STYLES.has(branchStyle ?? "") ? "elbow" : "curve"
    : input.connector;
  const timelineSpine = connector === "elbow" && autoPorts && branchStyle === "timeline"
    && (fromPort === "right" || fromPort === "left")
    && from.y < to.y + to.height && to.y < from.y + from.height;
  if (timelineSpine) [fromPort, toPort] = ["top", "top"];
  const { x: sx, y: sy } = portPoint(from, fromPort);
  const { x: tx, y: ty } = portPoint(to, toPort);
  const [startX, startY] = PORT_NORMALS[fromPort], [endX, endY] = PORT_NORMALS[toPort];
  const ports = { fromPort, toPort, sx, sy, tx, ty };
  if (connector !== "curve") {
    const start = { x: sx, y: sy }, end = { x: tx, y: ty };
    const spineY = timelineSpine ? (timelineRow ?? []).reduce((top, rect) => {
      const betweenPorts = rect.x < Math.max(sx, tx) && rect.x + rect.width > Math.min(sx, tx);
      const onRow = rect.y < Math.min(from.y + from.height, to.y + to.height) && rect.y + rect.height > Math.max(sy, ty);
      return betweenPorts && onRow ? Math.min(top, rect.y) : top;
    }, Math.min(sy, ty)) - 12 : undefined;
    const corners = connector === "straight" ? [] : elbowCorners(start, end, startX, endX, branchStyle,
      spineY);
    const [first = start] = corners, last = corners[corners.length - 1] ?? end;
    return { ...ports, c1x: first.x, c1y: first.y, c2x: last.x, c2y: last.y, ...roundedPath([start, ...corners, end]) };
  }
  const axisDelta = startX ? tx - sx : ty - sy;
  const axisDist = Math.abs(axisDelta);
  const proportionalBend = Math.max(14, Math.min(120, axisDist * 0.48));
  // 两卡相贴时，朝向间隙的控制点仍不能越过中线。
  const facing = axisDelta * (startX || startY) > 0;
  const bend = opposite
    ? facing ? Math.min(proportionalBend, axisDist / 2) : proportionalBend
    : Math.max(50, Math.min(180, Math.hypot(tx - sx, ty - sy) * 0.45));
  const c1x = sx + startX * bend, c1y = sy + startY * bend;
  const c2x = tx + endX * bend, c2y = ty + endY * bend;
  const legacyArch = fromPort === "top" && toPort === "top" && !input.connector && !branchStyle;
  const xs = cubicExtrema(sx, c1x, c2x, tx);
  const ys = legacyArch ? [sy, c1y, c2y, ty] : cubicExtrema(sy, c1y, c2y, ty);
  return {
    ...ports, c1x, c1y, c2x, c2y,
    d: `M ${sx} ${sy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${tx} ${ty}`,
    labelX: (sx + tx) / 2 + (startX + endX) * bend * 0.375,
    labelY: (sy + ty) / 2 + (startY + endY) * bend * 0.375 - 4,
    pathBounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
  };
}

function elbowCorners(start: Point, end: Point, startX: number, endX: number, style?: string, spineY?: number): Point[] {
  const { x: sx, y: sy } = start, { x: tx, y: ty } = end;
  if (spineY !== undefined) return [{ x: sx, y: spineY }, { x: tx, y: spineY }];
  if (sx === tx || sy === ty) return [];
  if (!!startX !== !!endX) return [startX ? { x: tx, y: sy } : { x: sx, y: ty }];
  const mx = style === "tree" ? tx - Math.sign(tx - sx) * Math.min(24, Math.abs(tx - sx) / 2) : (sx + tx) / 2;
  const my = (sy + ty) / 2;
  return startX ? [{ x: mx, y: sy }, { x: mx, y: ty }] : [{ x: sx, y: my }, { x: tx, y: my }];
}

const interpolate = (a: Point, b: Point, fraction: number): Point =>
  ({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
const coordinates = ({ x, y }: Point): string => `${x} ${y}`;

// 弧长原函数，适用于半径相等的直角二次贝塞尔。
const cornerLength = (u: number): number => (u * Math.hypot(1, u) + Math.asinh(u)) / (2 * Math.SQRT2);

function roundedPath(points: readonly Point[]): Pick<ComputedEdgeGeometry, "d" | "labelX" | "labelY" | "pathBounds"> {
  const segments: { from: Point; to: Point; length: number; corner?: Point }[] = [];
  const start = points[0], end = points[points.length - 1];
  let previous = start;
  let d = `M ${coordinates(start)}`;
  const lineTo = (to: Point) => {
    const length = distance(previous, to);
    if (length === 0) return;
    d += ` L ${coordinates(to)}`;
    segments.push({ from: previous, to, length });
    previous = to;
  };
  for (let index = 1; index < points.length - 1; index++) {
    const corner = points[index];
    const incoming = distance(corner, points[index - 1]), outgoing = distance(corner, points[index + 1]);
    const radius = Math.min(10, incoming / 2, outgoing / 2);
    if (!radius) { lineTo(corner); continue; }
    lineTo(interpolate(corner, points[index - 1], radius / incoming));
    const to = interpolate(corner, points[index + 1], radius / outgoing);
    d += ` Q ${coordinates(corner)} ${coordinates(to)}`;
    segments.push({ from: previous, to, length: 2 * radius * cornerLength(1), corner });
    previous = to;
  }
  lineTo(end);
  if (d === `M ${coordinates(start)}`) d += ` L ${coordinates(end)}`;

  let remaining = segments.reduce((total, segment) => total + segment.length, 0) / 2;
  let label = start;
  for (const { from, to, length, corner } of segments) {
    if (remaining > length) { remaining -= length; continue; }
    const fraction = remaining / length;
    if (!corner) { label = interpolate(from, to, fraction); break; }
    const target = (2 * fraction - 1) * cornerLength(1);
    let low = -1, high = 1;
    for (let step = 0; step < 28; step++) {
      const middle = (low + high) / 2;
      if (cornerLength(middle) < target) low = middle;
      else high = middle;
    }
    const t = (low + high + 2) / 4;
    label = interpolate(interpolate(from, corner, t), interpolate(corner, to, t), t);
    break;
  }
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  return { d, labelX: label.x, labelY: label.y - 4,
    pathBounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } };
}

function cubicExtrema(start: number, first: number, second: number, end: number): number[] {
  const a = end - 3 * second + 3 * first - start, b = 2 * (second - 2 * first + start), c = first - start;
  const discriminant = b * b - 4 * a * c;
  const roots = a === 0 ? (b === 0 ? [] : [-c / b])
    : discriminant < 0 ? [] : [(-b + Math.sqrt(discriminant)) / (2 * a), (-b - Math.sqrt(discriminant)) / (2 * a)];
  const interior = roots.filter(t => t > 0 && t < 1)
    .map(t => (1 - t) ** 3 * start + 3 * (1 - t) ** 2 * t * first + 3 * (1 - t) * t * t * second + t ** 3 * end);
  return [start, end, ...interior];
}

export function edgeGeometryBounds(geometry: ComputedEdgeGeometry): Bounds {
  const { pathBounds, labelX, labelY } = geometry;
  return {
    minX: Math.min(pathBounds.minX, labelX), minY: Math.min(pathBounds.minY, labelY),
    maxX: Math.max(pathBounds.maxX, labelX), maxY: Math.max(pathBounds.maxY, labelY),
  };
}

export function edgePortToCanvasSide(port?: EdgePort): ConcreteEdgePort | undefined {
  return canvasSideToEdgePort(port);
}

export function canvasSideToEdgePort(side: unknown): ConcreteEdgePort | undefined {
  return EDGE_PORT_CYCLE.find(port => port === side);
}
