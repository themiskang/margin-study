/**
 * [INPUT]: 接收节点层级、可见状态、实测矩形、分支样式与间距倍率。
 * [OUTPUT]: 计算整图、避让邻树的增量排布和新增子节点的位置。
 * [POS]: 增量排列保持子节点侧归属，顶边空间不足时下移子树。下方邻树阻挡时尝试上移避让。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { MindmapDisplaySettings } from "../types";
import { nodeBoundsOverlap, type NodeBounds } from "./nodePlacement";

type Point = Pick<NodeBounds, "x" | "y">;
type Size = Pick<NodeBounds, "width" | "height">;
type TreeNode = { id: string; parentId: string | null; hidden?: boolean; collapsed?: boolean; submap?: boolean };
type LayoutNode = NodeBounds & TreeNode & { layout?: string; order?: number };
type Direction = "right" | "left" | "down" | "up";
type Flow = { mode: Direction | "both" | "mind" | "timeline" | "tree"; gapX: number; gapY: number; topAligned?: true };
type Bounds = { left: number; top: number; right: number; bottom: number };
type Branch = { node: LayoutNode; bounds: Bounds; children: PlacedBranch[] };
type PlacedBranch = { branch: Branch; offset: Point };

const PRESETS: Readonly<Record<string, Flow>> = {
  right: { mode: "right", gapX: 48, gapY: 24 },
  left: { mode: "left", gapX: 48, gapY: 24 },
  both: { mode: "both", gapX: 48, gapY: 24 },
  mind: { mode: "mind", gapX: 56, gapY: 28 },
  logic: { mode: "right", gapX: 44, gapY: 16, topAligned: true },
  mini: { mode: "right", gapX: 28, gapY: 12 },
  down: { mode: "down", gapX: 28, gapY: 48 },
  org: { mode: "down", gapX: 32, gapY: 56 },
  timeline: { mode: "timeline", gapX: 48, gapY: 36 },
  tree: { mode: "tree", gapX: 48, gapY: 44 },
};
const CANVAS_INSET = 40;
const DENSITY_SCALE = { compact: 0.78, normal: 1, relaxed: 1.32 } as const;

export function branchDensityScale(density: MindmapDisplaySettings["branchDensity"]): number {
  const scale = DENSITY_SCALE[density ?? "normal"];
  return Number.isFinite(scale) ? scale : 1;
}

function preset(style: string | undefined): Flow | undefined {
  return style && Object.prototype.hasOwnProperty.call(PRESETS, style) ? PRESETS[style] : undefined;
}

function horizontal(mode: Flow["mode"]): boolean {
  return mode === "left" || mode === "right";
}

function branchDirections(flow: Flow, weights: readonly number[], sides: readonly (Direction | undefined)[]): Direction[] {
  let right = 0, left = 0;
  if (flow.mode === "mind") {
    for (const [index, side] of sides.entries()) {
      if (side === "left") left += weights[index] + flow.gapY;
      if (side === "right") right += weights[index] + flow.gapY;
    }
  }
  return weights.map((weight, index) => {
    const side = sides[index];
    if (side) return side;
    switch (flow.mode) {
      case "both": return index % 2 ? "left" : "right";
      case "mind":
        if (right <= left) { right += weight + flow.gapY; return "right"; }
        left += weight + flow.gapY;
        return "left";
      case "timeline": return index % 2 ? "up" : "down";
      case "tree": return index % 2 ? "down" : "up";
      default: return flow.mode;
    }
  });
}

function layoutTree(nodes: readonly LayoutNode[], style: string, density: number, preserveSides: boolean) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string, LayoutNode[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const siblings = children.get(node.parentId) ?? [];
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const kids = (node: LayoutNode) => children.get(node.id) ?? [];
  const weights = new Map<string, number>();
  const weight = (node: LayoutNode): number => {
    const known = weights.get(node.id);
    if (known !== undefined) return known;
    const value = node.height + kids(node).reduce((sum, child) => sum + weight(child), 0);
    weights.set(node.id, value);
    return value;
  };
  const directions = (flow: Flow, parent: LayoutNode, newChild?: Size) => {
    const siblings = kids(parent);
    const weights = siblings.map(node => flow.mode === "mind" ? weight(node) : 0);
    if (newChild) weights.push(newChild.height);
    const sides = preserveSides && (flow.mode === "mind" || flow.mode === "both") ? siblings.map(child => {
      if (!Number.isFinite(child.x) || !Number.isFinite(child.y) || (child.x === parent.x && child.y === parent.y)) return;
      return child.x + child.width / 2 < parent.x + parent.width / 2 ? "left" : "right";
    }) : [];
    return branchDirections(flow, weights, sides);
  };
  const scaled = (flow: Flow): Flow => density === 1 ? flow : {
    ...flow, gapX: flow.gapX * density, gapY: flow.gapY * density,
  };
  const overrideFor = (node: LayoutNode) => {
    const override = preset(node.layout);
    return override && scaled(override);
  };
  const defaultFlow = scaled(preset(style) ?? PRESETS.right);
  const flowFor = (node: LayoutNode): Flow => {
    const override = overrideFor(node);
    if (override) return override;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (!parent) return defaultFlow;
    const flow = flowFor(parent), siblings = kids(parent);
    const mode = directions(flow, parent)[siblings.indexOf(node)];
    return { ...flow, mode };
  };
  return { byId, kids, directions, flowFor, defaultFlow, overrideFor };
}

function placeLine(node: Size, branches: readonly Branch[], direction: Direction, flow: Flow, minTop = -Infinity): PlacedBranch[] {
  const sideways = horizontal(direction);
  let cursor = 0;
  const placements = branches.map(branch => {
    const { left, top, right, bottom } = branch.bounds;
    const offset = sideways
      ? { x: direction === "right" ? node.width + flow.gapX - left : -flow.gapX - right, y: cursor - top }
      : { x: cursor - left, y: direction === "down" ? node.height + flow.gapY - top : -flow.gapY - bottom };
    cursor += sideways ? bottom - top + flow.gapY : right - left + flow.gapX;
    return { branch, offset };
  });
  const first = placements[0], last = placements[placements.length - 1];
  if (!first) return placements;
  // 以同级节点居中。子树边界决定间隔，首末节点决定中心。
  const centeredShift = sideways
    ? flow.topAligned ? -first.offset.y : (node.height - first.offset.y - last.offset.y - last.branch.node.height) / 2
    : (node.width - first.offset.x - last.offset.x - last.branch.node.width) / 2;
  const shift = sideways ? Math.max(centeredShift, minTop - first.offset.y - first.branch.bounds.top) : centeredShift;
  for (const { offset } of placements) {
    if (sideways) offset.y += shift;
    else offset.x += shift;
  }
  return placements;
}

function placeAlongSpine(node: Size, branches: readonly Branch[], directions: readonly Direction[], flow: Flow): PlacedBranch[] {
  let cursor = node.width + flow.gapX;
  return branches.map((branch, index) => {
    const { left, right, top, bottom } = branch.bounds;
    const x = cursor - left;
    cursor += right - left + flow.gapX;
    const y = flow.mode === "timeline" ? (node.height - branch.node.height) / 2
      : directions[index] === "up" ? -flow.gapY - bottom : node.height + flow.gapY - top;
    return { branch, offset: { x, y } };
  });
}

/** 显式整理沿纵轴堆放根树。手动切换样式可保留根锚点并重新分侧。 */
export function layoutBranches(
  nodes: readonly LayoutNode[], rootIds: readonly string[], style: string, anchored = false, density = 1,
  { redistributeSides = false }: { redistributeSides?: boolean } = {},
): Map<string, Point> {
  const tree = layoutTree(nodes, style, density, anchored && !redistributeSides);
  const measure = (node: LayoutNode, flow: Flow, minTop = -Infinity): Branch => {
    const kids = tree.kids(node), directions = tree.directions(flow, node);
    const branches = kids.map((child, index) =>
      measure(child, tree.overrideFor(child) ?? { ...flow, mode: directions[index] }));
    const { mode } = flow;
    const spine = mode === "timeline" || mode === "tree";
    const children = spine
      ? placeAlongSpine(node, branches, directions, flow)
      : mode === "both" || mode === "mind"
        ? (["right", "left"] as const).flatMap(side =>
          placeLine(node, branches.filter((_, index) => directions[index] === side), side, flow, minTop))
        : placeLine(node, branches, mode, flow, minTop);
    if (spine && minTop !== -Infinity) {
      const shift = children.reduce((max, { branch, offset }) => Math.max(max, minTop - offset.y - branch.bounds.top), 0);
      for (const { offset } of children) offset.y += shift;
    }
    const bounds = { left: 0, top: 0, right: node.width, bottom: node.height };
    for (const { branch, offset } of children) {
      bounds.left = Math.min(bounds.left, branch.bounds.left + offset.x);
      bounds.right = Math.max(bounds.right, branch.bounds.right + offset.x);
      bounds.top = Math.min(bounds.top, branch.bounds.top + offset.y);
      bounds.bottom = Math.max(bounds.bottom, branch.bounds.bottom + offset.y);
    }
    return { node, bounds, children };
  };
  const positions = new Map<string, Point>();
  const place = (branch: Branch, x: number, y: number) => {
    positions.set(branch.node.id, { x, y });
    for (const { branch: child, offset } of branch.children) place(child, x + offset.x, y + offset.y);
  };
  let top = CANVAS_INSET;
  for (const id of rootIds) {
    const root = tree.byId.get(id);
    if (!root) continue;
    const branch = anchored ? measure(root, tree.flowFor(root), CANVAS_INSET - root.y)
      : measure(root, tree.overrideFor(root) ?? tree.defaultFlow);
    const { left, top: branchTop, bottom } = branch.bounds;
    const x = anchored ? Math.max(root.x, -left) : CANVAS_INSET - left;
    const y = anchored ? Math.max(root.y, -branchTop) : top - branchTop;
    place(branch, x, y);
    top += bottom - branchTop + CANVAS_INSET;
  }
  return positions;
}

export function branchTreeRootId(nodes: ReadonlyMap<string, TreeNode>, nodeId: string): string | undefined {
  let node = nodes.get(nodeId);
  const visited = new Set<string>();
  while (node && !node.hidden && !visited.has(node.id)) {
    visited.add(node.id);
    if (!node.parentId) return node.id;
    const parent = nodes.get(node.parentId);
    if (!parent) return node.id;
    if (parent.collapsed || parent.submap) return undefined;
    node = parent;
  }
  return undefined;
}

export function layoutTreeSubtreeGuarded(
  nodes: readonly LayoutNode[], rootId: string, style: string, density = 1,
): Map<string, Point> | null {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const roots = new Map(nodes.map(node => [node.id, branchTreeRootId(byId, node.id)]));
  const visible = nodes.filter(node => roots.get(node.id) !== undefined);
  const positions = layoutBranches(visible, [rootId], style, true, density);
  const blockers = visible.filter(node => !positions.has(node.id));
  const branch = visible.filter(node => positions.has(node.id)).map(node => ({ ...node, ...positions.get(node.id)! }));
  const clearance = 4;
  const root = byId.get(rootId);
  let shiftUp = 0;
  for (const node of branch) {
    for (const blocker of blockers) {
      if (!nodeBoundsOverlap(node, blocker, clearance)) continue;
      const otherRoot = byId.get(roots.get(blocker.id)!);
      if (!root || !otherRoot || otherRoot.y < root.y + root.height) return null;
      shiftUp = Math.max(shiftUp, node.y + node.height + clearance - blocker.y);
    }
  }
  // 只有下方根树阻挡时才上移。保留整棵树的列坐标和层级间距。
  if (shiftUp) {
    for (const node of branch) {
      const shifted = { ...node, y: node.y - shiftUp };
      if (shifted.y < 0 || blockers.some(blocker => nodeBoundsOverlap(shifted, blocker, clearance))) return null;
      positions.set(node.id, { x: shifted.x, y: shifted.y });
    }
  }
  return positions;
}

/** 在有效方向上寻找空位，保留已有节点的相对位置。 */
export function findBranchChildPosition(nodes: readonly LayoutNode[], parentId: string, child: Size, style: string, density = 1): Point {
  const tree = layoutTree(nodes, style, density, true);
  const parent = tree.byId.get(parentId)!;
  const flow = tree.flowFor(parent), siblings = tree.kids(parent);
  const direction = tree.directions(flow, parent, child)[siblings.length];
  if (flow.mode === "tree" || flow.mode === "timeline") {
    const y = flow.mode === "timeline" ? parent.y + (parent.height - child.height) / 2
      : direction === "up" ? parent.y - flow.gapY - child.height : parent.y + parent.height + flow.gapY;
    const right = Math.max(parent.x + parent.width, ...siblings.map(node => node.x + node.width));
    const blockers = nodes.filter(node => y < node.y + node.height + flow.gapY && y + child.height + flow.gapY > node.y);
    return { x: nextFree(right + flow.gapX, child.width, flow.gapX, blockers.map(node => [node.x, node.width])), y };
  }
  if (horizontal(direction)) {
    const x = direction === "left" ? parent.x - flow.gapX - child.width : parent.x + parent.width + flow.gapX;
    const blockers = nodes.filter(node => x < node.x + node.width + flow.gapX && x + child.width + flow.gapX > node.x);
    return { x, y: nextFree(parent.y, child.height, flow.gapY, blockers.map(node => [node.y, node.height])) };
  }
  const y = direction === "up" ? parent.y - flow.gapY - child.height : parent.y + parent.height + flow.gapY;
  const blockers = nodes.filter(node => y < node.y + node.height + flow.gapY && y + child.height + flow.gapY > node.y);
  return { x: nextFree(parent.x, child.width, flow.gapX, blockers.map(node => [node.x, node.width])), y };
}

function nextFree(start: number, size: number, gap: number, occupied: [number, number][]): number {
  for (const [position, length] of occupied.sort(([a], [b]) => a - b)) {
    if (start < position + length + gap && start + size + gap > position) start = position + length + gap;
  }
  return start;
}
