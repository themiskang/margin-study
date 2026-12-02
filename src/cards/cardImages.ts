/**
 * [INPUT]: 依赖 Card 类型。运行时无导入。
 * [OUTPUT]: 导出 commentImage 和 cardImages，提取批注图片和卡片展示图。
 * [POS]: 供节点内容计算直接调用。复习模块沿用原入口导出这两个函数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Card } from "../types";

export function commentImage(item: NonNullable<Card["commentMedia"]>[number]): string | undefined {
  return item.image || (item.parts?.length ? item.parts.reduce((first, part) => part.y < first.y ? part : first).image : undefined);
}

export function cardImages(card: Card): string[] {
  const composed = card.extendMedia?.some(media => media.noteId === card.anchorAnnId && media.composed);
  const images = !composed ? card.images ?? [] : [];
  const sourceImages = [card.image, ...images].filter((image): image is string => !!image);
  const primary = card.excerptBlocks?.length ? sourceImages : [...new Set(sourceImages)];
  const extraImages = [
    ...(card.sources ?? []).map(source => source.image),
    ...(card.extendMedia ?? []).map(item => item.image),
    ...(card.commentMedia ?? []).map(commentImage),
  ].filter((image): image is string => !!image);
  const extra = [...new Set(extraImages)].filter(image => !primary.includes(image));
  return [...primary, ...extra];
}
