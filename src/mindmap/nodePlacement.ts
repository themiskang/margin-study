/**
 * [INPUT]: 读取 Store 中的画布、卡片内容和字号。接收渲染器提供的实时尺寸。
 * [OUTPUT]: 提供图片限高、矩形碰撞判断、节点尺寸估算和避让坐标。
 * [POS]: 自动建卡只避让可见节点。整批节点保持相对位置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Store } from "../model/store";
import { nodeContent } from "../study/nodeContent";
import type { MindNode } from "../types";

export const NODE_HORIZONTAL_GAP = 60;
export const NODE_VERTICAL_GAP = 24;
export const NODE_IMAGE_MAX_HEIGHT = 240;
type NodeSize = { width: number; height: number };
export type NodeBounds = NodeSize & { x: number; y: number };

export function nodePlacementWidth(store: Store, canvasId?: string): number {
  return store.canvases.find(canvas => canvas.id === canvasId)?.display?.cardWidth || 230;
}

export function estimateNodeBounds(store: Store, node: MindNode): NodeBounds {
  const width = nodePlacementWidth(store, node.canvasId);
  const content = nodeContent(store, node);
  const card = node.cardId ? store.getCard(node.cardId) : undefined;
  const fontSize = Math.max(14, Math.min(32, card?.typography?.fontSize || store.settings.cardBaseFontSize || 14));
  const charsPerLine = Math.max(1, Math.floor((width - 28) / fontSize));
  const linesOf = (value: string) => value.split("\n").reduce((lines, part) => lines + Math.max(1, Math.ceil(part.length / charsPerLine)), 0);
  const blocks = card?.excerptBlocks?.flatMap(block => block.text ? [block.text] : []) ?? [];
  const sections = (node.titleOnly ? [content.heading || node.title || content.title]
    : [content.heading, ...(blocks.length ? blocks : [content.excerpt]), content.note, ...content.comments]).filter(Boolean);
  const textHeight = sections.reduce((sum, value) => sum + linesOf(value) * Math.ceil(fontSize * 1.55) + 10, 0);
  const tags = content.tags.join("  ");
  const tagHeight = !node.titleOnly && tags ? linesOf(tags) * 28 : 0;
  // 图片未加载时，按每个图片槽的样式上限预留空间。
  const images = node.titleOnly || card?.textFirst ? 0 : Math.max(content.images.length, card?.excerptBlocks?.filter(block => block.image).length ?? 0);
  const sources = (card?.sources?.length ?? 0) > 1 ? card!.sources!.length : 0;
  const sourceButtons = card?.excerptBlocks?.filter(block => block.target).length ?? 0;
  const height = Math.max(80, 54 + textHeight + tagHeight + images * (NODE_IMAGE_MAX_HEIGHT + 12) + (sources + sourceButtons) * 36);
  return { x: node.x, y: node.y, width, height };
}

export function collectCanvasNodeBounds(store: Store, canvasId?: string, live?: ReadonlyMap<string, NodeBounds>): NodeBounds[] {
  const visible = store.nodes.filter(node => node.canvasId === canvasId && node.hidden !== true
    && !(node.cardId && store.getCard(node.cardId)?.groupId));
  return visible.map(node => {
    const measured = live?.get(node.id);
    return measured ? { ...measured, x: node.x, y: node.y } : estimateNodeBounds(store, node);
  });
}

function overlapsX(x: number, width: number, box: NodeBounds, gap: number): boolean {
  return x < box.x + box.width + gap && x + width + gap > box.x;
}

function overlapsY(y: number, height: number, box: NodeBounds, gap: number): boolean {
  return y < box.y + box.height + gap && y + height + gap > box.y;
}

export function nodeBoundsOverlap(a: NodeBounds, b: NodeBounds, gap = 0): boolean {
  return overlapsX(a.x, a.width, b, gap) && overlapsY(a.y, a.height, b, gap);
}

export function findFreeNodePosition(x: number, y: number, child: NodeSize, occupied: readonly NodeBounds[], gap = NODE_VERTICAL_GAP): { x: number; y: number } {
  for (const box of [...occupied].sort((a, b) => a.y - b.y)) {
    if (overlapsX(x, child.width, box, gap) && overlapsY(y, child.height, box, gap)) {
      y = box.y + box.height + gap;
    }
  }
  return { x, y };
}

export function findChildNodePosition(parent: NodeBounds, child: NodeSize, occupied: readonly NodeBounds[]): { x: number; y: number } {
  return findFreeNodePosition(parent.x + parent.width + NODE_HORIZONTAL_GAP, parent.y, child, occupied);
}

export function findFreeBlockOffset(block: readonly NodeBounds[], occupied: readonly NodeBounds[], gap = NODE_VERTICAL_GAP): number {
  let offset = 0, previous: number;
  do {
    previous = offset;
    for (const box of occupied) {
      let top = Infinity, collides = false;
      for (const node of block) {
        if (!overlapsX(node.x, node.width, box, gap)) continue;
        top = Math.min(top, node.y);
        collides ||= overlapsY(node.y + offset, node.height, box, gap);
      }
      // 一旦相交，将所有横向相邻的行移到此障碍下方。
      if (collides) offset = box.y + box.height + gap - top;
    }
  } while (offset > previous);
  return offset;
}

export function placeNode(store: Store, node: MindNode, live?: ReadonlyMap<string, NodeBounds>): MindNode {
  const size = estimateNodeBounds(store, node);
  return { ...node, ...findFreeNodePosition(node.x, node.y, size, collectCanvasNodeBounds(store, node.canvasId, live)) };
}

/** 按输入顺序纵排。显式拖放从给定首行坐标开始。 */
export function placeNodeBlock(store: Store, nodes: readonly MindNode[], y: number, occupied: readonly NodeBounds[]): MindNode[] {
  const block = nodes.map(node => {
    const bounds = { ...estimateNodeBounds(store, node), y };
    y += bounds.height + NODE_VERTICAL_GAP;
    return bounds;
  });
  const offset = findFreeBlockOffset(block, occupied);
  return nodes.map((node, index) => ({ ...node, y: block[index].y + offset }));
}
