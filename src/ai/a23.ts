/**
 * [INPUT]: 读取 AI 回答和 Store。调用脑图落位计算。
 * [OUTPUT]: 将回答转为脑图分支，或将选段写入节点。
 * [POS]: 在学习库事务内提交用户选定的回答内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { AiError } from "./contracts";
import type { AiHost } from "./contracts";
import type { MindNode } from "../types";
import { uid } from "../utils/id";
import { collectCanvasNodeBounds, nodePlacementWidth, NODE_HORIZONTAL_GAP, placeNodeBlock } from "../mindmap/nodePlacement";

export function saveAnswerBranch(host: AiHost, reply: string, docPath = ""): string[] {
  const text = reply.trim();
  if (!text || text.length > 500000) throw new AiError("draft", "回答为空或过长，请手动重试。");
  const rows: { title: string; level: number; note: string }[] = [];
  let base = 0;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const depth = heading[1].length;
      if (!rows.length) base = depth;
      const level = depth - base;
      if (level < 0 || rows.length && (level === 0 || level > rows[rows.length - 1].level + 1)) throw new AiError("draft", "标题层级无法转换，请手动重试。");
      rows.push({ title: heading[2], level, note: "" });
    } else if (line.trim()) {
      if (!rows.length) { rows.push({ title: line.trim(), level: 0, note: "" }); base = 0; }
      else rows[rows.length - 1].note += (rows[rows.length - 1].note ? "\n" : "") + line;
    }
  }
  if (!rows.length || rows.length > 200 || rows.some(row => row.title.length > 500 || row.note.length > 60000)) throw new AiError("draft", "回答无法转换，请手动重试。");
  const store = host.store, canvasId = store.activeCanvasId;
  const columnWidth = nodePlacementWidth(store, canvasId) + NODE_HORIZONTAL_GAP;
  return store.libraryTransaction("回答转脑图分支", () => {
    const nodes: MindNode[] = [], parents: string[] = [];
    for (const row of rows) {
      const id = uid("node"), cardId = uid("card");
      store.addCard({ id: cardId, docPath, type: "comment", title: row.title, front: "", back: row.note, tags: [], links: [], createdAt: new Date().toISOString() });
      const card = store.getCard(cardId)!;
      if (card.color === undefined) delete card.color;
      if (card.colorIndex === undefined) delete card.colorIndex;
      nodes.push({ id, cardId, docPath, canvasId, parentId: row.level ? parents[row.level - 1] : null,
        title: row.title, collapsed: false, x: 40 + row.level * columnWidth, y: 40 });
      parents[row.level] = id; parents.length = row.level + 1;
    }
    store.addNodes(placeNodeBlock(store, nodes, 40, collectCanvasNodeBounds(store, canvasId)));
    return nodes.map(node => node.id);
  });
}

export function writeAnswerSelection(host: AiHost, nodeId: string, selection: string, kind: "comment" | "title"): void {
  const text = selection.trim(), node = host.store.getNode(nodeId);
  if (!node || !text) throw new AiError("draft", "请选择回答文字和一个脑图节点，再手动重试。");
  host.store.libraryTransaction(kind === "comment" ? "选段写评论" : "选段设标题", () => {
    if (kind === "comment") host.store.updateNode(nodeId, { comments: [...node.comments ?? [], text] });
    else host.store.updateNode(nodeId, { title: text });
  });
}
