/**
 * [INPUT]: 依赖 Store 和 MindNode 类型。运行时只导入 cards/cardImages。
 * [OUTPUT]: 导出 nodeContent，解析节点关联卡片的显示内容。
 * [POS]: 为节点渲染与尺寸估算提供同一份内容。可在纯 Node 运行。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Store } from "../model/store";
import type { MindNode } from "../types";
import { cardImages } from "../cards/cardImages";

/** Card-backed nodes share canonical content; a cloned card has a separate identity. */
export function nodeContent(store: Store, node: MindNode): {
  title: string;
  heading: string;
  excerpt: string;
  note: string;
  comments: string[];
  docPath: string;
  color?: string;
  tags: string[];
  images: string[];
} {
  const card = node.cardId ? store.getCard(node.cardId) : undefined;
  const duplicateTocExcerpt = node.kind === "toc" && !!card?.title?.trim() && card.front?.trim() === card.title.trim();
  return {
    title: card ? card.title || card.front : node.title,
    heading: card ? card.title ?? "" : node.title,
    excerpt: duplicateTocExcerpt || card?.extendMedia?.some(media=>media.noteId===card.anchorAnnId&&media.composed)?"":card?.front ?? "",
    note: card?.back ?? "",
    comments: [...(card?.extendText??[]).map(item=>item.text).filter(Boolean),...(node.comments ?? [])],
    docPath: card?.docPath ?? node.docPath ?? "",
    color: card ? card.color : node.color,
    tags: card?.tags ?? node.tags ?? [],
    images: card ? cardImages(card) : node.image ? [node.image] : [],
  };
}
