/**
 * [INPUT]: 依赖标注模型、插件存储、填空语法、摘录块、文档投影、阅读器输入契约和脑图落位计算。
 * [OUTPUT]: 统一摘录落点、框选状态、标注菜单和独立侧边批注。划词菜单和快捷键支持原位挖空，双击提供范围重选和挖空手柄。
 * [POS]: PDF 和 HTML 共用编辑生命周期。标注范围、挖空和卡片内容共用阅读器历史。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { addToolbarMenuControls, closeToolbarMenu, markReaderMenuGroup, showToolbarMenu } from "./readerMenuGroups";
import { showExcerptNotice } from "../study/excerptNotice";
import { estimateNodeBounds, findFreeNodePosition, nodeBoundsOverlap, NODE_VERTICAL_GAP, placeNode, type NodeBounds } from "../mindmap/nodePlacement";
import { branchDensityScale, branchTreeRootId, findBranchChildPosition, layoutTreeSubtreeGuarded } from "../mindmap/branchLayout";
import type MarginStudyPlugin from "../main";
import { Annotation, AnnotationClozeSpan, AnnotationType, Card, CardType, DEFAULT_HANDWRITING_PRESETS, DomRange, HandwritingPresetId, HandwritingPresetSpec, MindNode, PdfRect, PdfPageGeometry, RecallHintRequest, RecallHintResult, RecallOptionKey, Stroke } from "../types";
import { clampHandwritingWidth, handwritingPresetWidth, handwritingPresets } from "./handwritingPresets";
import { uid } from "../utils/id";
import { ANNOTATION_MENU_CATALOG, COMPACT_ANNOTATION_ACTIONS, MINIMAL_ANNOTATION_ACTIONS,
  defaultSelectionToolbarActions, openAnnotationToolbarCustomizer, renderContextActionMenu } from "./contextActions";
import type { AnnotationMenuActionId, ContextAction } from "./contextActions";
import { openExtendSpeech } from "../pdf/extendSpeech";
import { aiErrorText } from "../ai/contracts";
import { aiServiceFor } from "../ai/panel";
import { recognizeInk } from "./recognizeInk";
import type { CondenseLevel } from "../ai/condense";
import { el, clear } from "../utils/dom";
import { openTextModal, createModal } from "../utils/modal";
import { todayStr } from "../srs";
import { Menu, Notice, setIcon } from "obsidian";
import { VoiceRecorder, playVoice, chooseVoiceInput } from "../audio/voice";
import { transcribeVoice } from "../audio/transcription";
import { hasMic } from "../utils/platform";
import { RecallSession } from "../recall/session";
import { cloneStrokes } from "./penGeometry";
import { measurePenCommit } from "./pen";
import type { HandwritingMode, InkChange, InkRecord, PenTool } from "./penGeometry";
import { annotationInkLayer, INK_REFERENCE_OPACITY, inkLayerOpacity, inkLayerState, InkLayerControls, isInkLayerBound, isOrphanInkLayer } from "./inkLayers";
import { matchReaderShortcut, readerInputBlocked, readerShortcutValue, type ReaderAction } from "./readerInput";
import { isPointerMicroDrag, isValidSelectionRect, meetsExcerptMinLength } from "./selectionGuard";
import type { InkLayerState } from "./inkLayers";
import { annotationNotebook, documentNotebookState, DocumentNotebookControls, notebookMeta, updateNotebookMeta } from "./documentNotebooks";
import type { DocumentNotebookState } from "./documentNotebooks";
import type { DocMeta, StudySet } from "../types";
import { openExtendImageCrop } from "../pdf/extendImageCrop";
import { openMediaPlayer, mediaFileKind, saveMediaFile } from "../audio/voice";
import { createFreeOverlay, loadOverlayImage } from "./overlay";
import { openInlineTextEditor } from "./inlineTextEditor";
import { annotationTextRuns } from "./textRuns";
import type { OverlayBox, OverlaySurface } from "./overlay";
import { imageUrl } from "../review/content";
import { hasCloze, parseCloze, togglePlainCloze } from "../utils/markdown";
import { editedExcerptBlocks } from "../cards/excerptBlocks";
import { sha256Hex } from "../utils/sha256";

type ExcerptPlacement = {
  parentId: string | null;
  pinned?: MindNode;
  freeAnchor?: MindNode;
  advanceLast?: boolean;
};
type DirectExcerptDestination = { mode: "last"; canvasId: string; nodeId?: string; asChild?: true };

export function lastExcerptAnchor(
  store: MarginStudyPlugin["store"], destination: StudySet["excerptDestination"], canvasId?: string,
): MindNode | undefined {
  if (destination?.mode !== "last" || !destination.nodeId ||
      (destination.canvasId && destination.canvasId !== canvasId)) return;
  const anchor = store.getNode(destination.nodeId);
  if (anchor && anchor.canvasId === canvasId && !anchor.hidden) return anchor;
}

export function excerptStudySet(store: MarginStudyPlugin["store"], canvasId?: string): StudySet | undefined {
  const setId = store.canvases?.find(canvas => canvas.id === canvasId)?.studySetId ?? store.activeStudySetId;
  return store.studySets?.find(set => set.id === setId);
}

/** 独立阅读不切换学习集。优先使用含此文档的当前画布。 */
export function excerptDocumentCanvasId(store: MarginStudyPlugin["store"], docPath: string): string | undefined {
  const active = excerptStudySet(store, store.activeCanvasId);
  if (store.activeCanvasId && active?.docPaths?.includes(docPath)) return store.activeCanvasId;
  const set = (active?.docPaths?.includes(docPath) ? active : undefined) ??
    store.studySets?.find(item => item.docPaths?.includes(docPath));
  if (!set) return store.activeCanvasId;
  const canvases = (store.canvases ?? []).filter(canvas => canvas.studySetId === set.id && canvas.kind !== "review");
  return canvases.find(canvas => canvas.id === set.excerptDestination?.canvasId)?.id
    ?? canvases.sort((a, b) => Number(b.lastDocumentPath === docPath) - Number(a.lastDocumentPath === docPath)
      || (b.lastVisitedAt ?? "").localeCompare(a.lastVisitedAt ?? ""))[0]?.id
    ?? store.activeCanvasId;
}

export function effectiveExcerptMode(store: MarginStudyPlugin["store"], set?: StudySet) {
  const destination = set?.excerptDestination;
  const mode = destination?.mode ?? (destination?.nodeId ? "fixed" : "default");
  if (store.isFreeExcerptMode?.(set?.id)) return "free";
  return (mode === "default" || mode === "mindmap") && store.settings?.defaultExcerptDestination === "last"
    ? "last" : mode;
}

function visibleExcerptNode(store: MarginStudyPlugin["store"], canvasId: string | undefined, id?: string): MindNode | undefined {
  const node = id ? store.getNode(id) : undefined;
  return node && node.canvasId === canvasId && !node.hidden ? node : undefined;
}

export function recentExcerptNode(store: MarginStudyPlugin["store"], canvasId?: string): MindNode | undefined {
  // Store 按入图顺序追加节点。更改同级顺序不改变摘录时间。
  for (let i = store.nodes.length - 1; i >= 0; i--) {
    const node = store.nodes[i];
    if (node.canvasId !== canvasId || node.hidden || !node.cardId) continue;
    const card = store.getCard(node.cardId);
    if (card && !card.groupId && (card.type === "excerpt" || card.anchorAnnId)) return node;
  }
}

function resolveExcerptPlacement(
  store: MarginStudyPlugin["store"], canvasId?: string, selectedNodeId?: string, activeDocPath?: string,
): ExcerptPlacement & { mode: ReturnType<typeof effectiveExcerptMode>; anchorNodeId?: string } {
  const set = excerptStudySet(store, canvasId), destination = set?.excerptDestination;
  const mode = effectiveExcerptMode(store, set);
  if (mode === "free" || mode === "document") return { mode, parentId: null };
  const selected = visibleExcerptNode(store, canvasId, selectedNodeId);
  const docPath = activeDocPath || store.canvases?.find(canvas => canvas.id === canvasId)?.lastDocumentPath || set?.docPaths?.[0];
  const root = () => store.nodes.find(node => node.canvasId === canvasId && node.docPath === docPath &&
    node.parentId === null && !node.cardId && !node.hidden)?.id ?? null;
  if (mode === "last") {
    const saved = lastExcerptAnchor(store, { ...destination, mode }, canvasId);
    if (!saved && selected) return { mode, parentId: selected.id, advanceLast: true };
    const anchor = saved ?? recentExcerptNode(store, canvasId);
    if (!anchor) return { mode, parentId: root(), advanceLast: true };
    if ((saved && destination?.asChild) || (anchor.parentId === null && !anchor.cardId)) {
      return { mode, parentId: anchor.id, advanceLast: true };
    }
    const parent = visibleExcerptNode(store, canvasId, anchor.parentId ?? undefined);
    if (parent) return { mode, parentId: parent.id, pinned: anchor, anchorNodeId: anchor.id, advanceLast: true };
    if (anchor.parentId === null) return { mode, parentId: null, freeAnchor: anchor, advanceLast: true };
    return { mode, parentId: root(), advanceLast: true };
  }
  if (mode === "parent" || mode === "fixed") {
    const pinned = destination?.canvasId === canvasId ? visibleExcerptNode(store, canvasId, destination?.nodeId) : undefined;
    if (pinned) {
      if (mode === "parent") return { mode, parentId: pinned.id };
      const parent = visibleExcerptNode(store, canvasId, pinned.parentId ?? undefined);
      return parent ? { mode, parentId: parent.id, pinned } : { mode, parentId: pinned.id };
    }
  }
  return { mode, parentId: mode === "selection" && selected ? selected.id : root() };
}

export function resolveEffectiveExcerptParentId(
  store: MarginStudyPlugin["store"], canvasId?: string, selectedNodeId?: string, activeDocPath?: string,
): { nodeId: string; mode: string; anchorNodeId?: string } | undefined {
  const { parentId, mode, anchorNodeId } = resolveExcerptPlacement(store, canvasId, selectedNodeId, activeDocPath);
  if (parentId) return { nodeId: parentId, mode, anchorNodeId };
}

export function connectedExcerptPlacement(
  store: MarginStudyPlugin["store"],
  canvasId: string | undefined,
  card: Pick<Card, "docPath" | "page">,
  selectedId: string | undefined,
  ensureRoot: () => string,
  addChapter: (node: MindNode) => void,
): ExcerptPlacement {
  const placement = resolveExcerptPlacement(store, canvasId, selectedId, card.docPath);
  if (placement.freeAnchor || placement.mode === "free" || placement.mode === "document") return placement;
  const rootId = placement.parentId ?? ensureRoot();
  const destination = excerptStudySet(store, canvasId)?.excerptDestination;
  if (placement.mode !== "contents" || (destination?.canvasId && destination.canvasId !== canvasId)) {
    return { ...placement, parentId: rootId };
  }
  const outline = store.getDocMeta(card.docPath).documentOutline ?? [];
  let chapter: (typeof outline)[number] | undefined;
  for (const item of outline) if (item.page > 0 && item.page <= (card.page ?? 0)) chapter = item;
  if (!chapter) return { parentId: rootId };
  const existing = store.nodes.find(node => node.canvasId === canvasId && node.parentId === rootId && node.title === chapter.title);
  if (existing) return { parentId: existing.id };
  const id = uid("node");
  addChapter({ id, parentId: rootId, title: chapter.title, docPath: card.docPath,
    canvasId, collapsed: false, x: 200, y: 40 });
  return { parentId: id };
}

function measuredExcerptNodes(
  store: MarginStudyPlugin["store"], canvasId: string | undefined,
  live?: ReadonlyMap<string, NodeBounds>,
) {
  return store.nodes.filter(node => node.canvasId === canvasId && !(node.cardId && store.getCard(node.cardId)?.groupId))
    .map(node => {
      const { width, height } = live?.get(node.id) ?? estimateNodeBounds(store, node);
      return { ...node, width, height };
    });
}

function excerptBranchDensity(store: MarginStudyPlugin["store"], canvasId: string | undefined): number {
  return branchDensityScale(store.canvases.find(canvas => canvas.id === canvasId)?.display?.branchDensity);
}

export function arrangeExcerptBranch(
  store: MarginStudyPlugin["store"], node: MindNode, live?: ReadonlyMap<string, NodeBounds>,
): void {
  if (node.parentId === null || store.settings.mindmapAutoLayout === false) return;
  const measured = measuredExcerptNodes(store, node.canvasId, live);
  const rootId = branchTreeRootId(new Map(measured.map(item => [item.id, item])), node.id);
  if (!rootId) return;
  const positions = layoutTreeSubtreeGuarded(measured, rootId, store.settings.layout, excerptBranchDensity(store, node.canvasId));
  if (positions?.size) store.updateNodes([...positions].map(([id, patch]) => ({ id, patch })));
}

export function placeConnectedExcerptNode(
  store: MarginStudyPlugin["store"], node: MindNode, placement?: ExcerptPlacement | null,
  live?: ReadonlyMap<string, NodeBounds>,
): MindNode {
  const anchor = placement?.freeAnchor;
  if (anchor) {
    const bounds = live?.get(anchor.id) ?? estimateNodeBounds(store, anchor);
    return placeNode(store, { ...node, x: anchor.x, y: anchor.y + bounds.height + NODE_VERTICAL_GAP }, live);
  }
  let positioned: MindNode | undefined;
  if (node.parentId) {
    const measured = measuredExcerptNodes(store, node.canvasId, live).filter(item => !item.hidden);
    if (measured.some(item => item.id === node.parentId)) {
      const size = estimateNodeBounds(store, node);
      const point = findBranchChildPosition(measured, node.parentId, size, store.settings.layout, excerptBranchDensity(store, node.canvasId));
      positioned = { ...node, ...(point.x >= 0 && point.y >= 0 ? point
        : findFreeNodePosition(Math.max(0, point.x), Math.max(0, point.y), size, measured)) };
    }
  }
  positioned ??= placeNode(store, node, live);
  if (placement?.advanceLast) {
    const lastOrder = store.nodes.reduce((order, sibling) =>
      sibling.canvasId === node.canvasId && sibling.parentId === node.parentId ? Math.max(order, sibling.order ?? 0) : order, -1);
    positioned.order = lastOrder + 1;
  }
  return positioned;
}

export function advanceLastExcerptDestination(
  store: MarginStudyPlugin["store"], studySetId: string | undefined, canvasId: string | undefined, createdNodeId: string,
): void {
  const set = store.studySets?.find(item => item.id === studySetId);
  if (set && effectiveExcerptMode(store, set) === "last") {
    // 保留继承态，修改全局默认值后可立即恢复连到文档根。
    const mode = set.excerptDestination?.mode ?? "default";
    store.updateStudySet(set.id, { excerptDestination: { mode, canvasId, nodeId: createdNodeId } });
  }
}

export function insertExcerptNode(store: MarginStudyPlugin["store"], node: MindNode, pinned?: MindNode): void {
  if (!pinned || pinned.parentId === null) {
    store.addNode(node);
    return;
  }
  const parentId = pinned.parentId;
  const siblings = store.nodes.filter(item => item.parentId === parentId && item.canvasId === node.canvasId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const index = siblings.findIndex(item => item.id === pinned.id) + 1;
  store.libraryTransaction("添加摘录到固定落点", () => {
    store.addNode(node);
    store.reparentNode(node.id, parentId, index);
  });
}

/** 选区经子类解析后的标注定位信息（PDF 用坐标矩形，Word 用字符偏移） */
export type SelTarget =
  | { kind: "pdf"; pageNum: number; rects: PdfRect[]; pdfGeometry?: PdfPageGeometry[]; pdfCoordinateSpace?: "pdf" | "legacy-viewport" }
  | { kind: "html"; range: DomRange };

type SelectionEditAnnotation = Partial<Pick<Annotation,
  "text" | "range" | "page" | "rects" | "pdfGeometry" | "pdfCoordinateSpace" | "pdfReferencePages" | "image" | "clozeSpans"
>>;
type SelectionEditCard = Partial<Pick<Card, "front" | "page" | "sources" | "image" | "images" | "occlusions" | "excerptBlocks">>;

function selectionEditFields<T extends object>(value: T, fields: object): Partial<T> {
  return Object.fromEntries(Object.keys(fields).map(key => [key, value[key as keyof T]])) as Partial<T>;
}

function selectionMediaIdentity(value: string): string {
  const stored = /^_marginstudy-media\/([a-f0-9]{64})\.[a-z0-9]+$/.exec(value);
  if (stored) return "media-sha256:" + stored[1];
  const inline = /^data:image\/[^;,]+;base64,([a-z0-9+/=]+)$/i.exec(value);
  if (!inline || inline[1].length <= 8192) return value;
  try { return "media-sha256:" + sha256Hex(Uint8Array.from(atob(inline[1]), char => char.charCodeAt(0))); }
  catch { return value; }
}

function selectionEditFieldsMatch<T extends object>(value: T, expected: Partial<T>): boolean {
  const current = selectionEditFields(value, expected);
  if (JSON.stringify(current) === JSON.stringify(expected)) return true;
  // 落盘可以改变媒体引用和对象键顺序。
  const normalize = (_key: string, item: unknown) => {
    if (typeof item === "string") return selectionMediaIdentity(item);
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const fields = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]));
  };
  return JSON.stringify(current, normalize) === JSON.stringify(expected, normalize);
}

/** 语音落点（归一化坐标；PDF 附带页码） */
export type VoiceTarget = { x: number; y: number; page?: number };

/** 控制选区建卡、标注浮窗、添加提示与填空详情聚焦。 */
export interface CommitAnnotationOptions {
  forceCard?: boolean;
  showPopup?: boolean;
  suppressNotice?: boolean;
  focusCloze?: boolean;
  excerptDestination?: DirectExcerptDestination;
  skipNestedCloze?: boolean;
}

export const TEXT_MARK_DRAG_PX = 4;
export type NestedTextCloze = {
  parent: Annotation;
  span: Omit<AnnotationClozeSpan, "id">;
};

export function isWholeCharacterBoundary(text: string, offset: number): boolean {
  return Number.isInteger(offset) && offset >= 0 && offset <= text.length &&
    !(/[\uD800-\uDBFF]/.test(text[offset - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[offset] ?? ""));
}

// Selection.toString() 会在行和块之间加入空白。正文定位只允许空白差异。
export function alignClozeText(dom: string, text: string) {
  const toParent: number[] = [], toDom: number[] = [];
  let i = 0, j = 0;
  while (i < dom.length || j < text.length) {
    if (i < dom.length && dom[i] === text[j]) {
      toParent[i] = j;
      toDom[j] = i;
      i++;
      j++;
    } else if (/\s/.test(dom[i] ?? "")) i++;
    else if (/\s/.test(text[j] ?? "")) j++;
    else return null;
  }
  return { toParent, toDom };
}

type ClozeRangeProjection = (start: number, end: number) => Range[];
type TextSelectionDrag = { start: { x: number; y: number }; end: { x: number; y: number } };

function clozeClientRects(ranges: Range[]): DOMRect[] {
  return ranges.flatMap(range => [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0));
}

function clozeCaret(ranges: Range[], start: boolean): { x: number; y: number; height: number } | undefined {
  const range = (start ? ranges[0] : ranges[ranges.length - 1])?.cloneRange();
  range?.collapse(start);
  const rect = range?.getBoundingClientRect();
  return rect?.height ? { x: rect.left, y: rect.top + rect.height / 2, height: rect.height } : undefined;
}

function nestedClozeFrontRange(front: string, parentText: string, start: number, end: number) {
  const tokens = parseCloze(front);
  const plain = tokens.map(token => token.text).join("");
  if (plain.trim() !== parentText.trim()) {
    throw new Error("卡片正文已手动编辑，无法自动定位挖空。按住 Shift 可新建独立标注。");
  }
  const shift = parentText.trimStart().length - parentText.length + plain.length - plain.trimStart().length;
  const plainStart = start + shift, plainEnd = end + shift;
  let sourceOffset = 0, plainOffset = 0;
  for (const token of tokens) {
    const next = plainOffset + token.text.length;
    if (token.type === "cloze" && plainStart < next && plainEnd > plainOffset) {
      if (token.index === 0 && plainStart === plainOffset && plainEnd === next) {
        return { start: sourceOffset, end: sourceOffset + token.text.length + 4, added: false, plain };
      }
      break;
    }
    if (token.type === "text" && plainStart >= plainOffset && plainEnd <= next) {
      return { start: sourceOffset + plainStart - plainOffset, end: sourceOffset + plainEnd - plainOffset, added: true, plain };
    }
    sourceOffset += token.text.length;
    if (token.type === "cloze") {
      const header = /^\{\{c[1-9]\d*::/.exec(front.slice(sourceOffset - token.text.length));
      sourceOffset += (header ? header[0].length + 2 : 4) + (token.hint === undefined ? 0 : token.hint.length + 2);
    }
    plainOffset = next;
  }
  throw new Error("所选文字与已有挖空重叠，请重新选择完整词句。");
}
export interface AnnotationMenuOptions {
  syncDocumentSelection?: boolean;
  showSideNote?: boolean;
  forceActionMenu?: boolean;
}
export type AssistiveCandidate = {box:DOMRect;text:string;target:SelTarget;range?:Range;image?:string|(()=>string|undefined)};

/** Chronological reader edits; document commands can rebuild their paper asynchronously. */
export interface ReaderEditHistoryState { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string; }
type ReaderPenChange = InkChange & {
  creation?: { annotation: Annotation; index: number; removed: boolean };
  hostMeta?: { beforeLayer?: string; afterLayer?: string; beforeBind?: boolean; afterBind?: boolean };
};
type BoundInkChange = { id: string; hostId: string; before: Stroke[][]; after: Stroke[][]; beforeWidth?: number; afterWidth?: number };
type ContinuousSessionSnapshot = {
  key: string;
  state: { cardId?: string; annotationId?: string; count: number } | null;
};
type LastExcerptChange = {
  studySetId: string;
  before: StudySet["excerptDestination"];
  after: StudySet["excerptDestination"];
};

function restoreLastExcerptDestination(store: MarginStudyPlugin["store"], change: LastExcerptChange | undefined, redo: boolean): void {
  if (!change) return;
  const set = store.studySets.find(item => item.id === change.studySetId);
  if (!set) return;
  const current = set.excerptDestination;
  const expected = redo ? change.before : change.after;
  if (current?.mode !== expected?.mode || current?.canvasId !== expected?.canvasId ||
      current?.nodeId !== expected?.nodeId || current?.asChild !== expected?.asChild) return;
  if (redo && !visibleExcerptNode(store, change.after?.canvasId, change.after?.nodeId)) return;
  store.updateStudySet(set.id, { excerptDestination: redo ? change.after : change.before });
}

type ExcerptNodePosition = Pick<MindNode, "x" | "y" | "order">;
type ExcerptNodeMove = Pick<MindNode, "id" | "canvasId" | "parentId"> & {
  before: ExcerptNodePosition;
  after: ExcerptNodePosition;
};

function restoreExcerptNodeMoves(
  store: MarginStudyPlugin["store"], moves: readonly ExcerptNodeMove[] | undefined, redo: boolean,
): void {
  if (!moves?.length) return;
  store.updateNodes(moves.flatMap(({ id, canvasId, parentId, before, after }) => {
    const node = store.getNode(id);
    if (!node || node.canvasId !== canvasId || node.parentId !== parentId) return [];
    const [expected, target] = redo ? [before, after] : [after, before];
    const patch: Partial<MindNode> = {};
    if (node.x === expected.x && node.y === expected.y) Object.assign(patch, { x: target.x, y: target.y });
    if (node.order === expected.order) patch.order = target.order;
    return Object.keys(patch).length ? [{ id, patch }] : [];
  }));
}

type LinkedCardCreationRecord = {
  card: Card;
  fingerprint: string;
  nodes: MindNode[];
  auxiliaryNodeIds: string[];
  reviewPendingIds: string[];
  initialSrs?: Record<string, unknown>;
  initialReviewLogs?: unknown[];
  initialReviewPending?: unknown[];
  initialDeckIds?: string[];
  lastDestination?: LastExcerptChange;
  nodeMoves?: ExcerptNodeMove[];
};
type ClearedAnchorRecord = {
  cardId: string;
  hadCardAnchor: boolean;
  sourceIndices: number[];
};
type ReaderExcerptChange =
  | {
      kind: "excerpt";
      mode: "create";
      docPath: string;
      docRevision: number;
      annotation: Annotation;
      insertIndex: number;
      linkedCard?: LinkedCardCreationRecord;
      clearedAnchors?: ClearedAnchorRecord[];
      continuous?: { before: ContinuousSessionSnapshot; after: ContinuousSessionSnapshot };
    }
  | {
      kind: "excerpt";
      mode: "append-continuous";
      docPath: string;
      docRevision: number;
      targetAnnId: string;
      annBefore: Annotation;
      annAfter: Annotation;
      createdAnn?: { annotation: Annotation; insertIndex: number };
      cardId?: string;
      cardBefore?: Card;
      cardAfter?: Card;
      continuous: { before: ContinuousSessionSnapshot; after: ContinuousSessionSnapshot };
    };
type ReaderEditChange = { sequence: number; label: string } & (
  | { kind: "pen"; changes: ReaderPenChange[] }
  | { kind: "overlay"; before: Annotation; after: Annotation; boundInk?: BoundInkChange[] }
  | ReaderExcerptChange
  | { kind: "document"; apply: (redo: boolean) => Promise<void> }
);
function cardContentFingerprint(card: Card): string {
  return JSON.stringify({
    front: card.front,
    back: card.back ?? "",
    title: card.title ?? "",
    tags: card.tags ?? [],
    links: card.links ?? [],
    sources: card.sources ?? [],
    color: card.color ?? "",
    mergedCards: card.mergedCards ?? [],
    groupId: card.groupId ?? "",
  });
}
function annotationContentFingerprint(ann: Annotation): string {
  return JSON.stringify({
    text: ann.text ?? "",
    rects: ann.rects ?? [],
    pdfGeometry: ann.pdfGeometry ?? null,
    clozeSpans: ann.clozeSpans ?? [],
    color: ann.color ?? "",
    noteText: ann.noteText ?? "",
    cardId: ann.cardId ?? "",
    range: ann.range ?? null,
    image: ann.image ?? "",
    images: ann.images ?? [],
  });
}
type PenRevision = { path: string; revision: number };
function sameStrokeEnds(first: Stroke[], second: Stroke[]): boolean {
  if (first === second) return true;
  if (first.length !== second.length) return false;
  if (!first.length) return true;
  const start = first[0], otherStart = second[0], end = first[first.length - 1], otherEnd = second[second.length - 1];
  return start.x === otherStart.x && start.y === otherStart.y && end.x === otherEnd.x && end.y === otherEnd.y;
}
function sameStrokeShape(first: Stroke[][], second: Stroke[][]): boolean {
  return first === second || first.length === second.length && first.every((stroke, index) => sameStrokeEnds(stroke, second[index]));
}
function sameStrokePoints(first: Stroke[], second: Stroke[]): boolean {
  if (first === second) return true;
  if (first.length !== second.length) return false;
  return first.every((point, index) => {
    const other = second[index];
    if (point.x !== other.x || point.y !== other.y || point.pressure !== other.pressure) return false;
    for (const key in point) if (!(key in other) || (point as any)[key] !== (other as any)[key]) return false;
    for (const key in other) if (!(key in point)) return false;
    return true;
  });
}
function sameStrokes(first: Stroke[][], second: Stroke[][]): boolean {
  return first === second || first.length === second.length && first.every((stroke, index) => sameStrokePoints(stroke, second[index]));
}
function strokesHistoryBytes(strokes: Stroke[][]): number {
  let bytes = 16;
  for (const stroke of strokes) {
    bytes += 16;
    for (const point of stroke) {
      bytes += 256;
      for (const key in point) bytes += 32 + key.length * 2;
    }
  }
  return bytes;
}

/**
 * 标注控制器公共基类：承载 PDF / Word 两份控制器的纯公共逻辑
 * （生命周期监听、选区捕获骨架、浮动工具条、语音/手写通用流程、点击标注弹层、
 * 生成卡片、持久化、pop 管理），把差异点（选区→标注转换、渲染、语音落点、手写）留给子类。
 * 抽基类旨在消除 ~90% 重复，降低后续改动弹层/卡片逻辑时两处不同步的风险
 * （见 OPTIMIZATION_REVIEW H）。
 */
export abstract class BaseAnnotationController {
  private continuousExcerpts = new Map<string, { cardId?: string; annotationId?: string; count: number }>();
  private continuousExcerptKey = "text";
  private get continuousExcerpt(): { cardId?: string; annotationId?: string; count: number } | null { return this.continuousExcerpts.get(this.continuousExcerptKey) ?? null; }
  setContinuousExcerptPen(key:string):void {
    this.continuousExcerptKey=key;
    if (key !== "text" && this.continuousAutoOverride !== null) {
      const restore = this.continuousAutoOverride;
      this.continuousAutoOverride = null;
      this.setAutomaticTextExcerpt(restore);
    } else if (key === "text" && this.continuousExcerpt && !this.automaticTextExcerpt) {
      this.continuousAutoOverride = false;
      this.automaticTextExcerpt = true;
    }
    this.continuousExcerptListener?.();
  }
  private continuousExcerptListener: (() => void) | null = null;
  setContinuousExcerptListener(listener: (() => void) | null): void { this.continuousExcerptListener = listener; }
  getContinuousExcerpt(): { active: boolean; count: number } { return { active: !!this.continuousExcerpt, count: this.continuousExcerpt?.count ?? 0 }; }
  setContinuousExcerpt(on: boolean): void {
    if (on && !this.docPath) return;
    if (on && !this.continuousExcerpt) this.continuousExcerpts.set(this.continuousExcerptKey, { count: 0 });
    if (!on) this.continuousExcerpts.delete(this.continuousExcerptKey);
    if (on && this.continuousExcerptKey === "text" && !this.automaticTextExcerpt) {
      this.continuousAutoOverride = false;
      this.automaticTextExcerpt = true;
    } else if (!on && this.continuousExcerptKey === "text" && this.continuousAutoOverride !== null) {
      const restore = this.continuousAutoOverride;
      this.continuousAutoOverride = null;
      this.setAutomaticTextExcerpt(restore);
    }
    this.continuousExcerptListener?.();
  }
  continueExcerptInCard(cardId:string):boolean {
    const card=this.plugin.store.getCard(cardId);
    if (!card || card.docPath!==this.docPath || !["text","region"].includes(this.continuousExcerptKey)) return false;
    this.continuousExcerpts.set(this.continuousExcerptKey,{cardId,count:0});
    if (this.continuousExcerptKey === "text" && !this.automaticTextExcerpt) {
      this.continuousAutoOverride = false;
      this.automaticTextExcerpt = true;
    }
    this.continuousExcerptListener?.();return true;
  }
  plugin: MarginStudyPlugin;
  protected docPath: string | null = null;
  protected cache: Annotation[] = [];
  protected color: string;
  protected popEl: HTMLElement | null = null;
  protected lastPoint = { x: 0, y: 0 };
  protected selTimer: number | null = null;
  protected reselectingTextAnnId: string | null = null;
  private selectionSession = 0;
  private closeSelectionPop: (() => void) | null = null;
  private closeCompetingMenuListener: (() => void) | null = null;
  private closeSelectionSpeech: (() => void) | null = null;
  private automaticTextExcerpt = false;
  private continuousAutoOverride: boolean | null = null;
  private lastAutomaticSelection: { range: Range; target: string; text: string; annotationId: string; revision: number } | null = null;
  setAutomaticTextExcerpt(on: boolean): void {
    this.continuousAutoOverride = null;
    if (this.automaticTextExcerpt === on) return;
    this.automaticTextExcerpt = on; this.lastAutomaticSelection = null; this.lastSelectionDrag = null; this.activePopSelection = null;
    this.selectionSession++; if (this.selTimer != null && typeof window !== "undefined") window.clearTimeout(this.selTimer); this.selTimer = null; this.removePop();
  }

  // 语音批注（桌面 + 平板）
  protected recorder: VoiceRecorder | null = null;
  protected micBtn: HTMLButtonElement | null = null;
  protected voicePlacing = false;
  private recordingNotice: Notice | null = null;
  private pendingMedia: File | null = null;
  private closeMediaPlayer: (()=>void) | null = null;
  private voiceCommitTask: Promise<void> | null = null;
  protected documentRevision = 0;
  private disposed = false;
  private releasing = false;
  private unsubscribeAnnotations: (() => void) | null = null;
  private unsubscribeDocumentRename: (() => void) | null = null;
  private saving = false;
  private unsubscribeStore: (() => void) | null = null;
  private recall = new RecallSession();
  private recallScope?: string;
  private coverAllExcerpts = true;
  private recallHierarchy = 1;
  private recallAiHint = false;
  private recallHintLanguage: "auto" | "zh" | "en" = "auto";
  private recallHintEl: HTMLElement | null = null;
  private recallHintProvider?: (request: RecallHintRequest) => Promise<RecallHintResult>;
  private titleLinksEnabled = false;
  private handwritingPreset: HandwritingPresetId = "pen-1";
  private normalHandwritingPreset: HandwritingPresetId = "pen-1";
  private highlightHandwritingPreset: HandwritingPresetId = "highlight-1";

  // 手写批注（桌面鼠标 / 触控笔）
  protected penMode = false;
  private penBtn: HTMLButtonElement | null = null;
  protected penTool: PenTool = "draw";
  private penEditButtons = new Map<PenTool, HTMLButtonElement>();
  private penUndoButton: HTMLButtonElement | null = null;
  private penRedoButton: HTMLButtonElement | null = null;
  private editUndo: ReaderEditChange[] = [];
  private editRedo: ReaderEditChange[] = [];
  private editHistorySizes = new WeakMap<ReaderEditChange, number>();
  private penRevision: PenRevision | null = null;
  private editSequence = 0;
  private applyingEditHistory = false;
  private editHistoryListeners = new Set<(state: ReaderEditHistoryState) => void>();
  private inkLayers: InkLayerControls | null = null;
  private inkLayerFingerprint = "";
  private documentNotebooks: DocumentNotebookControls | null = null;
  private notebookFingerprint = "";
  private activeNotebookId = "default";
  private handwritingSyncPreference: boolean | null = null;
  private handwritingSyncListeners = new Set<(enabled: boolean) => void>();
  private handwritingModeListeners = new Set<(mode: HandwritingMode) => void>();
  private publishedHandwritingMode: HandwritingMode = "off";
  private handwritingSyncAvailable = false;
  private vanishPen = false;
  private overlayElements = new Map<HTMLElement, () => void>();
  private overlayPlacement: { kind: "text" | "image"; image?: string; width?: number; height?: number } | null = null;
  private overlayImageInput: HTMLInputElement | null = null;
  private overlayImageReplacement: string | null = null;
  private closeOverlayEditor: (() => void) | null = null;
  private overlayUndoButton: HTMLButtonElement | null = null;
  private overlayRedoButton: HTMLButtonElement | null = null;

  // 套索/区域摘录模式
  protected lassoMode = false;
  private regionModeListeners = new Set<(on: boolean) => void>();
  private pendingRegionMode?: boolean;
  protected lassoBtn: HTMLButtonElement | null = null;

  private assistiveLayer: HTMLElement | null = null;
  private closeBlockMenuListener: (() => void) | null = null;
  private closeBlockCondense: (() => void) | null = null;
  private assistiveFrame: number | null = null;
  private assistiveMode: "off" | "block" | "legacy" = "off";
  private selectedBlocks = new Set<string>();
  private blockHistory: Set<string>[] = [];
  protected regionSession = 0;
  protected cancelRegionGesture(): void { this.cancelSelectionEdit(); }
  protected onReadingPreferencesChanged():void {}
  protected onTitleLinksChanged():void {}
  protected assistiveCandidates(): AssistiveCandidate[] {
    const body=this.getBodyEl(),nodes=[...body.querySelectorAll<HTMLElement>('p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td')];
    return nodes.filter(node=>!node.querySelector('p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td')).flatMap(node=>{
      if(!node.textContent?.trim())return [];const range=document.createRange();range.selectNodeContents(node);const target=this.resolveSelection(range),box=range.getBoundingClientRect();
      return target&&box.width>0&&box.height>0?[{box,text:range.toString().trim(),target,range}]:[];
    }).slice(0,200);
  }
  protected clearAssistiveExcerpt():void {
    this.closeBlockMenuListener?.();this.closeBlockMenuListener=null;
    if(this.assistiveFrame!==null)cancelAnimationFrame(this.assistiveFrame);this.assistiveFrame=null;this.assistiveLayer?.remove();this.assistiveLayer=null;
  }
  getBlockSelectionMode():boolean { return this.assistiveMode === "block"; }
  setBlockSelectionMode(on:boolean):void {
    if(on&&(this.disposed||this.releasing||!this.docPath))return;
    if (on) this.cancelSelectionEdit();
    this.closeBlockCondense?.();this.closeBlockCondense=null;
    if (this.getBlockSelectionMode() !== on) this.selectionSession++;
    this.clearAssistiveExcerpt();this.selectedBlocks.clear();this.blockHistory=[];this.assistiveMode="off";
    if(on){if(this.selTimer!==null)window.clearTimeout(this.selTimer);this.selTimer=null;this.removePop();this.setRegionMode(false);this.setHandwritingMode("off");this.cancelOverlayPlacement();this.closeOverlayEditor?.();window.getSelection()?.removeAllRanges();this.assistiveMode="block";this.refreshAssistiveExcerpt();}
  }
  private toggleLegacyAssistive():void {
    const on=this.assistiveMode!=="legacy";this.setBlockSelectionMode(false);
    if(on&&!this.disposed&&!this.releasing&&this.docPath){this.setRegionMode(false);this.setHandwritingMode("off");this.assistiveMode="legacy";this.refreshAssistiveExcerpt();}
  }
  protected refreshAssistiveExcerpt():void {
    if(this.assistiveFrame!==null)cancelAnimationFrame(this.assistiveFrame);
    this.assistiveFrame=requestAnimationFrame(()=>{this.assistiveFrame=null;this.paintAssistiveExcerpt();});
  }
  private paintAssistiveExcerpt():void {
    this.closeBlockMenuListener?.();this.closeBlockMenuListener=null;
    this.assistiveLayer?.remove();this.assistiveLayer=null;
    if(this.assistiveMode==="off"||(this.assistiveMode==="legacy"&&this.plugin.store.settings.assistiveExcerpt===false)||!this.docPath||this.disposed||this.releasing)return;
    const candidates=this.assistiveCandidates();
    if(this.assistiveMode==="block")candidates.sort((a,b)=>a.box.top-b.box.top||a.box.left-b.box.left);
    const sc=this.getScrollContainer(),bounds=sc.getBoundingClientRect(),layer=el('div',{class:'ms-assistive-layer','aria-label':'辅助摘录识别框'}),selected=new Set<number>();
    layer.style.height=`${sc.scrollHeight}px`;
    if(this.assistiveMode==="block"){
      const tools=el('div',{class:'ms-assistive-tools',role:'toolbar','aria-label':'块选择操作'}),status=el('span',{role:'status',text:this.selectedBlocks.size?`已选 ${this.selectedBlocks.size} 块`:'点击块'});
      const entries=candidates.map(candidate=>({candidate,key:JSON.stringify([candidate.target,candidate.text,!!candidate.image])}));
      const undo=el('button',{type:'button',text:'撤销','aria-label':'块选择：撤销'}),choose=el('button',{type:'button',text:'选择','aria-label':'块选择：选择'}),copy=el('button',{type:'button',text:'复制','aria-label':'块选择：复制'});
      const exit=el('button',{type:'button',text:'✕','aria-label':'退出块选择'}),more=el('button',{type:'button',text:'更多','aria-label':'块选择：更多','aria-expanded':'false'}),moreMenu=el('div',{class:'ms-block-more',role:'menu','aria-label':'块选择更多操作'});
      moreMenu.hidden=true;
      exit.addEventListener('click',()=>{this.setBlockSelectionMode(false);sc.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));});
      const closeMore=()=>{moreMenu.hidden=true;more.setAttribute('aria-expanded','false');};
      document.addEventListener('ms-card-menu-opening',closeMore);this.closeBlockMenuListener=()=>document.removeEventListener('ms-card-menu-opening',closeMore);
      more.addEventListener('click',()=>{if(moreMenu.hidden){document.dispatchEvent(new Event('ms-block-menu-opening'));moreMenu.hidden=false;more.setAttribute('aria-expanded','true');}else closeMore();});
      const selectedTextEntries=()=>{const indexes=entries.flatMap((entry,index)=>this.selectedBlocks.has(entry.key)?[index]:[]);if(!indexes.length||indexes.length!==this.selectedBlocks.size||indexes.some((index,i)=>i>0&&index!==indexes[i-1]+1))return [];const chosen=indexes.map(index=>entries[index]);return chosen.every(entry=>entry.candidate.range&&!entry.candidate.image)?chosen:[];};
      const selectedImageEntry=()=>{const selected=entries.filter(entry=>this.selectedBlocks.has(entry.key));return this.selectedBlocks.size===1&&selected.length===1&&selected[0].candidate.image?selected[0]:undefined;};
      const selectedRange=():Range|null=>{if(this.assistiveMode!=='block'||this.disposed||this.releasing||!sc.isConnected)return null;const chosen=selectedTextEntries();if(!chosen.length)return null;for(const entry of chosen){const part=entry.candidate.range!;if(!part.startContainer.isConnected||!part.endContainer.isConnected||!sc.contains(part.commonAncestorContainer)||part.toString().trim()!==entry.candidate.text||JSON.stringify(this.resolveSelection(part))!==JSON.stringify(entry.candidate.target))return null;}const range=chosen[0].candidate.range!.cloneRange(),last=chosen[chosen.length-1].candidate.range!;try{range.setEnd(last.endContainer,last.endOffset);}catch{return null;}return range.collapsed?null:range;};
      const selectedContent=():{text:string;images:string[];target:SelTarget;blocks:import("../types").ExcerptBlock[]}|null=>{
        if(this.assistiveMode!=='block'||this.disposed||this.releasing||!sc.isConnected||!this.selectedBlocks.size)return null;
        const selected=entries.filter(entry=>this.selectedBlocks.has(entry.key));if(selected.length!==this.selectedBlocks.size)return null;
        const current=this.assistiveCandidates(), images:string[]=[], texts:string[]=[], blocks:import("../types").ExcerptBlock[]=[];
        for(const entry of selected){const candidate=entry.candidate, probe=current.find(item=>JSON.stringify([item.target,item.text,!!item.image])===entry.key);if(!probe)return null;
          if(candidate.image){const data=typeof probe.image==='function'?probe.image():probe.image;if(!data)return null;images.push(data);blocks.push({id:uid('block'),target:candidate.target,image:data});}
          else {const part=candidate.range;if(!part||!part.startContainer.isConnected||!part.endContainer.isConnected||!sc.contains(part.commonAncestorContainer)||part.toString().trim()!==candidate.text||JSON.stringify(this.resolveSelection(part))!==JSON.stringify(candidate.target))return null;if(candidate.text.trim()){texts.push(candidate.text);blocks.push({id:uid('block'),target:candidate.target,text:candidate.text});}}
        }
        return {text:texts.join('\n'),images,target:(selected.find(entry=>entry.candidate.image)??selected[0]).candidate.target,blocks};
      };
      const condenseSource=():{text:string;images:string[]}|null=>{const content=selectedContent();return content?{text:content.text,images:content.images}:null;};
      const speech=el('button',{type:'button',text:'朗读','aria-label':'块选择：朗读'}),textAction=el('button',{type:'button',text:'文本','aria-label':'块选择：文本'}),fold=el('button',{type:'button',text:'折页','aria-label':'块选择：折页'}),reset=el('button',{type:'button',text:'清空重选','aria-label':'块选择：清空重选'}),condense=el('button',{type:'button',text:'浓缩','aria-label':'块选择：浓缩'});
      const colors=this.plugin.store.getEffectiveSceneSettings().colors.slice(0,4).map((color,index)=>{const item=el('button',{type:'button',text:`颜色 ${index+1}`,'aria-label':`块选择：颜色 ${index+1}`});item.addEventListener('click',()=>{const range=selectedRange();if(!range)return;const target=this.resolveSelection(range);if(!target)return;const text=range.toString();this.setBlockSelectionMode(false);this.commitAnnotation(target,'highlight',color,text);sc.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));});return item;});
      const sync=()=>{status.textContent=this.selectedBlocks.size?`已选 ${this.selectedBlocks.size} 块`:'点击块';undo.disabled=!this.blockHistory.length;more.disabled=!this.selectedBlocks.size;if(more.disabled){moreMenu.hidden=true;more.setAttribute('aria-expanded','false');}copy.disabled=speech.disabled=!selectedTextEntries().length;textAction.disabled=!this.selectedBlocks.size||!!this.continuousExcerpt;for(const color of colors)color.disabled=copy.disabled;const image=selectedImageEntry();condense.hidden=!this.selectedBlocks.size;condense.disabled=!this.selectedBlocks.size;fold.hidden=!image||image.candidate.target.kind!=='pdf'||!this.selectionActions(image.candidate.target,'').some(action=>action.id==='fold');reset.disabled=!this.selectedBlocks.size;choose.disabled=!selectedTextEntries().length&&!image;for(const frame of layer.querySelectorAll<HTMLButtonElement>('.ms-assistive-frame'))frame.setAttribute('aria-pressed',String(this.selectedBlocks.has(frame.dataset.blockKey??'')));};
      let textNumber=0,imageNumber=0;
      for(const [index,candidate] of candidates.entries()){
        const key=entries[index].key;
        const number=candidate.image?++imageNumber:++textNumber;
        const frame=el('button',{type:'button',class:'ms-assistive-frame'+(candidate.image?' is-image':''),'aria-label':`辅助摘录${candidate.image?'图片':'文字'} ${number}: ${candidate.text.slice(0,60)}`,'aria-pressed':String(this.selectedBlocks.has(key))}),box=candidate.box;
        frame.dataset.blockKey=key;
        frame.style.cssText=`left:${box.left-bounds.left+sc.scrollLeft}px;top:${box.top-bounds.top+sc.scrollTop}px;width:${box.width}px;height:${box.height}px`;
        frame.addEventListener('pointerdown',event=>event.stopPropagation());frame.addEventListener('mousedown',event=>event.preventDefault());frame.addEventListener('click',event=>{event.stopPropagation();this.blockHistory.push(new Set(this.selectedBlocks));if(this.selectedBlocks.size===1){const start=entries.findIndex(entry=>this.selectedBlocks.has(entry.key));if(start>=0&&start!==index)this.selectedBlocks=new Set(entries.slice(Math.min(start,index),Math.max(start,index)+1).map(entry=>entry.key));else this.selectedBlocks.clear();}else this.selectedBlocks=new Set([key]);sync();});layer.append(frame);
      }
      undo.addEventListener('click',()=>{if(undo.disabled)return;this.selectedBlocks=this.blockHistory.pop()??new Set();sync();});
      copy.addEventListener('click',()=>{const text=selectedRange()?.toString();if(text?.trim())void navigator.clipboard.writeText(text).catch(()=>new Notice('复制失败'));});
      speech.addEventListener('click',()=>{const text=selectedRange()?.toString();if(!text?.trim())return;this.closeSelectionSpeech?.();this.closeSelectionSpeech=openExtendSpeech(sc,text,'选区朗读');});
      condense.addEventListener('click',()=>{
        const source=condenseSource();if(!source||(!source.text.trim()&&!source.images.length))return;const sourceKey=JSON.stringify(source);this.closeBlockCondense?.();
        let request:AbortController|null=null,closed=false;
        const {modal,close}=createModal('浓缩',()=>{closed=true;request?.abort();request=null;this.closeBlockCondense=null;});
        this.closeBlockCondense=close;
        const level=el('select',{'aria-label':'浓缩档位'}) as HTMLSelectElement;
        for(const [value,label] of [['sentence','一句话'],['points','要点清单'],['outline','脉络']] as const)level.append(el('option',{value,text:label}));
        const language=el('select',{'aria-label':'浓缩语言'}) as HTMLSelectElement;
        for(const [value,label] of [['简体中文','简体中文'],['English','English']] as const)language.append(el('option',{value,text:label}));
        const style=el('select',{'aria-label':'浓缩显示样式'}) as HTMLSelectElement;
        for(const [value,label] of [['plain','普通'],['quote','引用']] as const)style.append(el('option',{value,text:label}));
        const service=this.plugin.condenseService(),provider=el('p'),status=el('p',{role:'status',text:'选择档位后，点击生成。'}),output=el('textarea',{'aria-label':'浓缩结果',readonly:true}) as HTMLTextAreaElement;
        try{const info=service.status();provider.textContent=`服务：${info.service} · ${info.model||'未配置模型'} · ${info.bound?'已绑定':'未绑定'}`;}catch(error){provider.textContent=aiErrorText(error);}
        const generate=el('button',{type:'button',text:'生成浓缩','aria-label':'生成浓缩'}),stop=el('button',{type:'button',text:'取消生成','aria-label':'取消浓缩'}),done=el('button',{type:'button',text:'关闭'});stop.disabled=true;
        let result='';style.addEventListener('change',()=>{output.value=result&&style.value==='quote'?result.split('\n').map(line=>'> '+line).join('\n'):result;});
        const clearResult=()=>{result='';output.value='';status.textContent='选择档位后，点击生成。';};level.addEventListener('change',clearResult);language.addEventListener('change',clearResult);
        stop.addEventListener('click',()=>{result='';output.value='';request?.abort();});done.addEventListener('click',close);
        generate.addEventListener('click',()=>{if(request)return;result='';output.value='';if(JSON.stringify(condenseSource())!==sourceKey){status.textContent='选区已变化，请重新选择。';return;}try{const info=service.status();provider.textContent=`服务：${info.service} · ${info.model||'未配置模型'} · ${info.bound?'已绑定':'未绑定'}`;}catch(error){provider.textContent=aiErrorText(error);status.textContent=aiErrorText(error);return;}const controller=new AbortController(),requestedLevel=level.value as CondenseLevel;request=controller;generate.disabled=true;stop.disabled=false;level.disabled=language.disabled=true;status.textContent='正在浓缩…';
          void service.request({...source,level:requestedLevel,language:language.value,signal:controller.signal}).then(value=>{if(closed||request!==controller)return;if(JSON.stringify(condenseSource())!==sourceKey){status.textContent='选区已变化，请重新选择。';return;}result=value.text;output.value=style.value==='quote'?result.split('\n').map(line=>'> '+line).join('\n'):result;status.textContent=`${value.cached?'缓存命中':'生成完成'} · ${value.service} · ${value.model} · ${level.selectedOptions[0]?.textContent??''}`;}).catch(error=>{if(!closed&&request===controller)status.textContent=aiErrorText(error);}).finally(()=>{if(!closed&&request===controller){request=null;generate.disabled=false;stop.disabled=true;level.disabled=language.disabled=false;}});
        });
        modal.append(provider,level,language,style,status,output,generate,stop,done);
      });
      reset.addEventListener('click',()=>{if(reset.disabled)return;this.blockHistory.push(new Set(this.selectedBlocks));this.selectedBlocks.clear();sync();});
      fold.addEventListener('click',()=>{if(fold.hidden||this.assistiveMode!=='block'||this.disposed||this.releasing||!sc.isConnected)return;const image=selectedImageEntry();if(!image)return;const probe=this.assistiveCandidates().find(candidate=>!!candidate.image&&JSON.stringify([candidate.target,candidate.text,true])===image.key);if(!probe)return;const action=this.selectionActions(probe.target,'').find(item=>item.id==='fold');if(!action)return;this.setBlockSelectionMode(false);sc.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));void Promise.resolve(action.run()).catch(error=>new Notice('折页失败：'+String(error)));});
      textAction.addEventListener('click',()=>{if(textAction.disabled||this.continuousExcerpt)return;const content=selectedContent();if(!content||(!content.text.trim()&&!content.images.length))return;
        if(!content.images.length){const range=selectedRange();if(!range)return;const target=this.resolveSelection(range);if(!target)return;const before=new Set(this.cache.map(ann=>ann.id));this.setBlockSelectionMode(false);this.commitAnnotation(target,'highlight',this.color,range.toString(),{skipNestedCloze:true});const annotation=this.cache.find(ann=>!before.has(ann.id));if(annotation){annotation.excerptBlocks=content.blocks;this.persist();this.addRegionToMindmap(annotation);if(annotation.cardId)this.plugin.store.updateCard(annotation.cardId,{front:content.text,excerptBlocks:content.blocks});}}
        else {const target=content.target,ann:Annotation={id:uid('ann'),docPath:this.docPath!,docKind:target.kind==='pdf'?'pdf':'html',page:target.kind==='pdf'?target.pageNum:0,type:'region',rects:target.kind==='pdf'?target.rects:[],pdfGeometry:target.kind==='pdf'?target.pdfGeometry:undefined,pdfCoordinateSpace:target.kind==='pdf'?target.pdfCoordinateSpace:undefined,range:target.kind==='html'?target.range:undefined,text:content.text,color:this.color,image:content.images[0],images:content.images.slice(1),excerptBlocks:content.blocks,createdAt:todayStr()};this.setBlockSelectionMode(false);this.pushAnnotation(ann);this.addRegionToMindmap(ann);}
        sc.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));});
      choose.addEventListener('click',()=>{if(choose.disabled||this.assistiveMode!=='block')return;const view=this.getScrollContainer(),imageEntry=selectedImageEntry();if(imageEntry){const revision=this.documentRevision,path=this.docPath,session=this.selectionSession,probe=this.assistiveCandidates().find(candidate=>!!candidate.image&&JSON.stringify([candidate.target,candidate.text,true])===imageEntry.key);if(!probe||!path)return;const image=typeof probe.image==='function'?probe.image():probe.image;if(!image||revision!==this.documentRevision||path!==this.docPath||session!==this.selectionSession||!view.isConnected||this.disposed||this.releasing)return;this.setBlockSelectionMode(false);this.commitRegion(probe.target,image,probe.text);view.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));return;}const chosen=selectedTextEntries(),selection=window.getSelection();if(!chosen.length||!selection)return;for(const entry of chosen){const part=entry.candidate.range!;if(!part.startContainer.isConnected||!part.endContainer.isConnected||!view.contains(part.commonAncestorContainer)||part.toString().trim()!==entry.candidate.text||JSON.stringify(this.resolveSelection(part))!==JSON.stringify(entry.candidate.target))return;}const first=chosen[0].candidate.range!,last=chosen[chosen.length-1].candidate.range!,range=first.cloneRange();try{range.setEnd(last.endContainer,last.endOffset);}catch{return;}if(range.collapsed||!this.resolveSelection(range))return;this.setBlockSelectionMode(false);selection.removeAllRanges();selection.addRange(range);this.handleSelection(true);view.dispatchEvent(new CustomEvent('ms-block-selection-change',{bubbles:true}));});
      moreMenu.append(...colors.slice(2),speech,textAction,fold,reset,condense);
      tools.append(exit,status,undo,choose,copy,...colors.slice(0,2),more,moreMenu);
      const edit=el('button',{type:'button',text:'编辑','aria-label':'块选择：编辑',title:'编辑操作尚未接通'});edit.disabled=true;tools.append(edit);
      sync();tools.addEventListener('mousedown',event=>event.preventDefault());
      tools.addEventListener('pointerdown',event=>event.stopPropagation());layer.append(tools);sc.append(layer);this.assistiveLayer=layer;return;
    }
    if(!candidates.length)return;
    const revision=this.documentRevision,path=this.docPath;
    const tools=el('div',{class:'ms-assistive-tools'}),all=el('button',{text:'全选识别框','aria-label':'全选识别框'}),extract=el('button',{text:'一键摘录','aria-label':'一键摘录'});extract.disabled=true;
    const frames=candidates.map((candidate,index)=>{
      const frame=el('button',{class:'ms-assistive-frame'+(candidate.image?' is-image':''),'aria-label':`辅助摘录${candidate.image?'图片':'文字'} ${index+1}: ${candidate.text.slice(0,60)}`,'aria-pressed':'false'}),box=candidate.box;
      frame.style.cssText=`left:${box.left-bounds.left+sc.scrollLeft}px;top:${box.top-bounds.top+sc.scrollTop}px;width:${box.width}px;height:${box.height}px`;
      frame.addEventListener('pointerdown',event=>event.stopPropagation());frame.addEventListener('mousedown',event=>event.preventDefault());frame.addEventListener('click',event=>{event.stopPropagation();selected.has(index)?selected.delete(index):selected.add(index);sync();});layer.append(frame);return frame;
    });
    const sync=()=>{frames.forEach((frame,index)=>frame.setAttribute('aria-pressed',String(selected.has(index))));extract.disabled=!selected.size;extract.textContent=selected.size?`一键摘录 (${selected.size})`:'一键摘录';};
    all.addEventListener('click',event=>{event.stopPropagation();if(selected.size===frames.length)selected.clear();else frames.forEach((_,index)=>selected.add(index));sync();});
    extract.addEventListener('click',event=>{event.stopPropagation();const chosen=[...selected].sort((a,b)=>a-b).map(index=>candidates[index]);selected.clear();sync();
      for(const candidate of chosen){if(revision!==this.documentRevision||path!==this.docPath||this.disposed||this.releasing)break;if(candidate.image){const image=typeof candidate.image==='function'?candidate.image():candidate.image;if(image)this.commitRegion(candidate.target,image,candidate.text);}else this.commitAnnotation(candidate.target,'highlight',this.color,candidate.text);}this.removePop();this.refreshAssistiveExcerpt();
    });
    tools.addEventListener('pointerdown',event=>event.stopPropagation());tools.append(all,extract);layer.append(tools);sc.append(layer);this.assistiveLayer=layer;
  }
  private currentTarget: SelTarget | null = null;
  private currentText = "";

  constructor(plugin: MarginStudyPlugin) {
    this.plugin = plugin;
    // 防御：升级旧 data.json 可能缺 colors/defaultColor（浅合并不补），直接访问会崩。
    const settings = plugin.store.getEffectiveSceneSettings();
    const colors = settings.colors ?? [];
    const def = settings.defaultColor ?? "#ffd54f";
    this.color = colors.includes(def) ? def : colors[0] ?? "#ffd54f";
  }

  /** 子类构造赋值 reader 后调用，注册全局监听 */
  protected attach(): void {
    this.unsubscribeDocumentRename = this.plugin.store.subscribeDocumentRename?.((oldPath, newPath) => {
      if (this.disposed || this.docPath !== oldPath) return;
      this.docPath = newPath;
      this.watchAnnotations();
    }) ?? null;
    const scroll = this.getScrollContainer();
    if (scroll.ownerDocument?.defaultView) {
      if (!scroll.hasAttribute("tabindex")) scroll.tabIndex = -1;
      scroll.ownerDocument.addEventListener("keydown", this.onReaderShortcut);
    }
    scroll.addEventListener("mouseup", this.onMouseUp);
    this.getScrollContainer().addEventListener("scroll", this.onInputScroll, { passive: true });
    this.getScrollContainer().addEventListener("wheel", this.onInputScroll, { passive: true });
    this.getScrollContainer().addEventListener("pointerdown", this.onInputPointerDown, true);
    this.getScrollContainer().addEventListener("pointerdown", this.onSelectionPointerDown, true);
    this.getScrollContainer().addEventListener("mousedown", this.onSelectionMouseDown, true);
    this.getScrollContainer().addEventListener("ms-recognize-ink", this.onRecognizeInk);
    document.addEventListener("mousedown", this.onDocMouseDown);
    document.addEventListener("selectionchange", this.onSelectionChange);
    this.getScrollContainer().addEventListener("click", this.onOverlayPlace, true);
    document.addEventListener("keydown", this.onOverlayPlacementKey);
    this.recallScope = this.plugin.store.activeCanvasId;
    this.unsubscribeStore = this.plugin.store.subscribe?.(() => {
      if (this.recallScope !== this.plugin.store.activeCanvasId) { this.recallScope = this.plugin.store.activeCanvasId; this.recall.clear(); }
      if (!this.disposed && !this.releasing) {
        this.syncDocumentNotebooks();
        this.syncInkLayers();
        this.syncHandwritingSyncPreference();
        this.syncOcclusionElements();
        this.refreshAssistiveExcerpt();
        this.onReadingPreferencesChanged();
        if (this.titleLinksEnabled) this.renderTitleLinks();
      }
    }) ?? null;
  }

  /** Recall controls affect this reader view only. */
  setRecallMode(on: boolean, coverAllExcerpts = this.coverAllExcerpts): void {
    if (on) this.cancelSelectionEdit();
    if (!on) this.removeRecallHint();
    this.getScrollContainer().closest(".ms-reader-root")?.classList.toggle("ms-recall",on);
    this.coverAllExcerpts = coverAllExcerpts; this.recall.clear(); this.syncOcclusionElements();
  }
  setRecallCoverAll(on: boolean): void { this.coverAllExcerpts = on; this.recall.clear(); this.syncOcclusionElements(); }
  clearRecallReveals(): void { this.recall.clear(); this.syncOcclusionElements(); }
  getRecallHierarchy(): number { return this.recallHierarchy; }
  setRecallHierarchy(level: number): void {
    if (!Number.isInteger(level) || level < 1 || level > 8) return;
    this.recallHierarchy = level;
    this.recall.clear();
    this.syncOcclusionElements();
  }
  getRecallAiHint(): boolean { return this.recallAiHint; }
  setRecallAiHint(on: boolean): void {
    this.recallAiHint = on;
    if (!on) this.removeRecallHint();
  }
  getRecallHintLanguage(): "auto" | "zh" | "en" { return this.recallHintLanguage; }
  setRecallHintLanguage(language: "auto" | "zh" | "en"): void {
    if (!["auto", "zh", "en"].includes(language)) return;
    this.recallHintLanguage = language;
  }
  setRecallHintProvider(provider?: (request: RecallHintRequest) => Promise<RecallHintResult>): void { this.recallHintProvider = provider; }
  getRecallSetting(key: RecallOptionKey): boolean { return this.recall.getOption(key); }
  setRecallSetting(key: RecallOptionKey, on: boolean): void {
    this.recall.setOption(key, on);
    if (key === "singleReveal") this.recall.clear();
    this.syncOcclusionElements();
  }
  getTitleLinksEnabled(): boolean { return this.titleLinksEnabled; }
  setTitleLinksEnabled(on: boolean): void {
    this.titleLinksEnabled = on;
    this.onTitleLinksChanged();
  }
  /** Strict case-insensitive whole-keyword links backed by the active study set's cards. */
  protected renderTitleLinks(): void {
    const root = this.plugin.studyWorkspace?.getReader() === this.plugin.activeReader
      ? (this.getScrollContainer().closest(".ms-reader-root") ?? this.getBodyEl())
      : this.getBodyEl();
    root.querySelectorAll<HTMLElement>(".ms-title-link").forEach((node) => {
      const parent = node.parentNode;
      if (parent) parent.replaceChild(document.createTextNode(node.textContent ?? ""), node);
      parent?.normalize();
    });
    if (!this.titleLinksEnabled || !this.docPath || !this.plugin.store.activeStudySetId) return;
    const keywords = new Map<string, string[]>();
    for (const card of this.plugin.store.cardsForStudySet()) {
      // MN4 uses the card title as the dictionary entry. Semicolons split one
      // title into several complete keywords; stored keywords remain readable
      // for cards authored before the title-link contract was completed.
      const titleKeywords = card.title
        ? card.title.split(/[;；]/).map(value => value.trim()).filter(Boolean)
        : [];
      for (const raw of [...titleKeywords, ...(card.keywords ?? [])]) for (const keyword of raw.split(/[;；,，\n]/).map(value => value.trim()).filter(Boolean)) {
        const key = keyword.toLocaleLowerCase();
        keywords.set(key, [...new Set([...(keywords.get(key) ?? []), card.id])]);
      }
    }
    if (!keywords.size) return;
    const ordered = [...keywords.keys()].sort((a, b) => b.length - a.length);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node as Text;
      if (!text.data.trim() || text.parentElement?.closest(".ms-ann,.ms-title-link,input,textarea,select,[contenteditable=true],script,style")) continue;
      nodes.push(text);
    }
    for (const text of nodes) {
      if (!text.isConnected) continue;
      const source = text.data;
      const matcher = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${ordered.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
      let last = 0, found: RegExpExecArray | null;
      const fragment = document.createDocumentFragment();
      while ((found = matcher.exec(source))) {
        if (found.index > last) fragment.append(document.createTextNode(source.slice(last, found.index)));
        const link = el("button", {
          type: "button",
          class: "ms-title-link",
          text: found[0],
          "aria-label": `标题链接：${found[0]}`,
        }) as HTMLButtonElement;
        const ids = keywords.get(found[0].toLocaleLowerCase()) ?? [];
        link.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const cards = ids.map(id => this.plugin.store.getCard(id)).filter((card): card is Card => !!card);
          if (!cards.length) return;
          this.plugin.viewEvents?.onDocumentCardSelect?.(cards[0].id);
          const menu = new Menu();
          for (const card of cards) {
            const title = card.title?.trim() || card.front.trim().slice(0, 80) || "未命名卡片";
            menu.addItem(item => item.setTitle(title).onClick(() => {
              void import("../cards/cardView").then(({ openDetail }) => openDetail(this.plugin, card, () => this.plugin.refreshMindmap()));
            }));
          }
          const rect = link.getBoundingClientRect();
          menu.showAtPosition({ x: rect.left, y: rect.bottom + 6 });
        });
        fragment.append(link);
        last = found.index + found[0].length;
      }
      if (!last) continue;
      if (last < source.length) fragment.append(document.createTextNode(source.slice(last)));
      text.parentNode?.replaceChild(fragment, text);
    }
  }

  /** Shared hook for lazy PDF pages, zoom rebuilds and HTML text wrappers. */
  protected syncOcclusionElements(): void {
    const root = this.getScrollContainer().closest<HTMLElement>(".ms-reader-root"); if (!root) return;
    const active = root.classList.contains("ms-recall"), store = this.plugin.store;
    const workspace = root.closest<HTMLElement>(".ms-study-workspace");
    root.toggleAttribute("data-recall-blur", active && this.recall.getOption("blurExcerpts"));
    workspace?.toggleAttribute("data-recall-mask-body", active && this.recall.getOption("maskCardBody"));
    workspace?.toggleAttribute("data-recall-mask-emphasis-images", active && this.recall.getOption("maskEmphasisImages"));
    workspace?.toggleAttribute("data-recall-single", active && this.recall.getOption("singleReveal"));
    workspace?.classList.toggle("ms-recall-title-only", active && this.recall.getOption("maskMindMapTitles"));
    const displayed = new Map(this.getAnnotationsForDisplay().map((ann) => [ann.id,ann]));
    const covered = (ann: Annotation): boolean => {
      const card = ann.cardId ? store.getCard(ann.cardId) : undefined;
      const node = card && store.nodes?.find(n => n.cardId === card.id && n.canvasId === store.activeCanvasId && !n.hidden);
      return this.recall.getOption("maskDocumentExcerpts") && ["highlight","underline","strike","region"].includes(ann.type) && (this.coverAllExcerpts || !!(node?.occluded ?? card?.occluded));
    };
    let counter = root.querySelector<HTMLElement>("[data-recall-remaining]");
    if (active) {
      if (!counter) { counter = el("div", { class: "ms-recall-remaining", "data-recall-remaining": "", "aria-live": "polite" }); root.append(counter); }
      const remaining = [...displayed.values()].filter(ann => covered(ann) && !this.recall.has("excerpt:" + ann.id)).length;
      counter.replaceChildren(el("span",{text:`还有 ${remaining} 处摘录遮挡`}));
      const inkRemaining=this.recall.getOption("maskHighlighter")?[...displayed.values()].filter(ann=>ann.type==="pen"&&ann.inkBrush==="highlight"&&ann.inkRecallPurpose!=="highlight"&&this.isInkVisible(ann)).reduce((sum,ann)=>sum+(ann.strokes??[]).reduce((count,stroke,index)=>count+Number(stroke.some(point=>Number.isFinite(point.x)&&Number.isFinite(point.y))&&!this.recall.has(`ink:${ann.id}:${index}`)),0),0):0;
      if(inkRemaining)counter.append(el("span",{"data-recall-ink-remaining":"",text:`还有 ${inkRemaining} 处荧光笔遮挡`}));
    } else counter?.remove();
    for (const element of root.querySelectorAll<HTMLElement>("[data-ann-id]")) {
      const ann = displayed.get(element.dataset.annId ?? ""); if (!ann) continue;
      const nbRef = this.isNotebookReference(ann);
      element.classList.toggle("ms-document-notebook-reference", nbRef);
      const isRef = nbRef || ((ann.type === "pen" || !!ann.overlay || element.hasAttribute("data-recall-ink-mask")) && this.isInkReference(ann));
      this.markReferenceElement(element, isRef, this.referenceKindFor(ann, element));
      if (element.hasAttribute("data-recall-ink")) continue;
      const occluded = active && (element.hasAttribute("data-recall-ink-mask") ? this.recall.getOption("maskHighlighter") : covered(ann));
      const key = element.dataset.recallKey ?? "excerpt:"+ann.id;
      const revealed = active && this.recall.has(key);
      element.classList.toggle("is-occluded",occluded); element.classList.toggle("is-revealed",revealed);
      if(element.hasAttribute("data-recall-ink-mask")){element.setAttribute("aria-pressed",String(revealed));element.setAttribute("aria-label",revealed?"重新遮回荧光笔":"揭开荧光笔遮挡");}
      if (occluded && !revealed) {
        if (element.title) { element.dataset.occlusionTitle = element.title; element.removeAttribute("title"); }
      } else if (element.dataset.occlusionTitle !== undefined) { element.title = element.dataset.occlusionTitle; delete element.dataset.occlusionTitle; }
    }
  }

  /** Draw view-only covers around each highlighter stroke using the rendered surface coordinates. */
  protected appendRecallInkMasks(parent: HTMLElement, ann: Annotation, strokes: Stroke[][], width: number, height: number): HTMLElement[] {
    if (ann.inkBrush !== "highlight" || ann.inkRecallPurpose === "highlight" || !width || !height) return [];
    const masks: HTMLElement[] = [];
    strokes.forEach((stroke, index) => {
      const points=stroke.filter(point=>Number.isFinite(point.x)&&Number.isFinite(point.y));if(!points.length)return;
      const xs=points.map(point=>point.x*width),ys=points.map(point=>point.y*height),pad=Math.max(4,(ann.inkWidth??16)/2+2);
      const left=Math.max(0,Math.min(...xs)-pad),top=Math.max(0,Math.min(...ys)-pad),right=Math.min(width,Math.max(...xs)+pad),bottom=Math.min(height,Math.max(...ys)+pad);
      if(right<=left||bottom<=top)return;
      const mask=el("button",{type:"button",class:"ms-ann ms-recall-ink-mask","data-recall-ink-mask":"","aria-label":"揭开荧光笔遮挡"});
      mask.dataset.annId=ann.id;mask.dataset.recallKey=`ink:${ann.id}:${index}`;
      Object.assign(mask.style,{position:"absolute",left:`${left}px`,top:`${top}px`,width:`${right-left}px`,height:`${bottom-top}px`});
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("viewBox",`0 0 ${right-left} ${bottom-top}`);svg.setAttribute("aria-hidden","true");
      const path=document.createElementNS("http://www.w3.org/2000/svg","path");
      const coords=points.map(point=>`${point.x*width-left} ${point.y*height-top}`);
      path.setAttribute("d",`M ${coords[0]} ${coords.length===1?`L ${coords[0]}`:coords.slice(1).map(point=>`L ${point}`).join(" ")}`);
      path.setAttribute("stroke-width",String(pad*2));path.setAttribute("stroke-linecap","round");path.setAttribute("stroke-linejoin","round");path.setAttribute("fill","none");svg.append(path);mask.append(svg);
      mask.addEventListener("click",event=>{if(this.handleRecallClick(ann,event))event.stopPropagation();});
      parent.append(mask);masks.push(mask);
    });
    return masks;
  }

  // ===== 抽象接口（子类提供） =====
  protected abstract getScrollContainer(): HTMLElement;
  /** 返回文档内容容器（Word 为真 body；PDF 无单一 body，返回滚动容器作占位，不直接用于渲染） */
  protected abstract getBodyEl(): HTMLElement;
  /** DOM 选区 → 标注定位信息；落在文档外返回 null */
  protected abstract resolveSelection(range: Range): SelTarget | null;
  /** 由选区定位信息 + 类型 构造并渲染一条标注 */
  protected abstract commitAnnotation(target: SelTarget, type: AnnotationType, color: string, text: string, options?: CommitAnnotationOptions): void;
  protected findNestedTextCloze(_target: SelTarget, _text: string): NestedTextCloze | undefined { return; }
  /** 增量渲染单条标注 */
  protected abstract renderOne(ann: Annotation): void;
  /** 增量移除单条标注的 DOM */
  protected abstract removeAnnotationEl(ann: Annotation): void;
  /** 跳转到标注并高亮闪烁 */
  abstract flashAnnotation(annId: string): void;
  /** 语音落点解析（子类按各自文档结构计算归一化坐标/页码） */
  protected abstract resolveVoiceTarget(e: MouseEvent): VoiceTarget | null;
  /** 保存语音 blob 并构造语音标注 */
  protected abstract commitVoice(blob: Blob, target: VoiceTarget): void | Promise<void>;
  /** 进入手写模式（子类按各自文档结构创建 PenController 并绑定 onCommit） */
  protected abstract setupPen(): void;
  /** 退出手写模式（清理 PenController） */
  protected abstract teardownPen(): void;
  protected placeTextInExtend(_event: MouseEvent): boolean { return false; }
  protected abstract resolveOverlaySurface(event: MouseEvent, width: number, height: number): OverlaySurface | null;
  protected abstract getOverlaySurface(ann: Annotation): OverlaySurface | null;
  /** 加载文档时的子类钩子（如 PDF 清 elMap） */
  protected onLoadDoc(): void {}
  /** 子类移除区域选框及其 window 监听。 */
  protected onReleaseDocument(): void { this.cancelSelectionEdit(); }
  protected onAnnotationsChanged(): void {}
  protected onDocumentNotebookChanged(): void {}
  protected prepareAnnotation(_ann: Annotation, _geometryChanged = true): void {}
  protected mapAnnotationForDisplay(ann: Annotation): Annotation { return ann; }
  /** 颜色变更时同步子类状态（如手写笔颜色） */
  protected onColorChanged(): void {}
  /** Commit an unfinished stroke before changing the parameters it was drawn with. */
  protected flushPen(_commitDrawing = true): void {}
  protected onPenToolChanged(): void {}
  /** 批注文字改完后的子类处理（PDF 重画 / Word 改 span title） */
  protected afterNoteEdited(_ann: Annotation): void {}

  // ===== 加载 / 销毁 =====
  async loadForDoc(docPath: string, preserveEditHistory = false): Promise<void> {
    if (docPath !== this.docPath) { this.continuousExcerpts.clear(); this.continuousExcerptListener?.(); }
    const revision = ++this.documentRevision;
    const annotations = await this.plugin.store.loadAnnotations(docPath);
    if (this.disposed || revision !== this.documentRevision) return;
    this.docPath = docPath;
    this.recall.clear();
    this.releasing = false;
    this.onLoadDoc();
    this.cache = annotations;
    if (!preserveEditHistory) this.clearEditHistory(); this.syncPenButtons();
    this.syncDocumentNotebooks(false);
    this.syncInkLayers(false);
    this.syncHandwritingSyncPreference();
    this.watchAnnotations();
    const pendingRegionMode = this.pendingRegionMode;
    this.pendingRegionMode = undefined;
    if (pendingRegionMode !== undefined) this.setRegionMode(pendingRegionMode);
  }
  private watchAnnotations(): void {
    this.unsubscribeAnnotations?.(); this.unsubscribeAnnotations = null;
    const path = this.docPath;
    if (path && !this.releasing) this.unsubscribeAnnotations = this.plugin.store.subscribeAnnotations(path, () => {
      if (!this.saving && !this.releasing && !this.disposed && this.docPath === path) this.onAnnotationsChanged();
    });
  }

  /** 切换前先结束输入并落盘，旧异步 OCR 不可再写入新文档。 */
  async releaseDocument(preserveEditHistory = false, preserveRegionMode = false): Promise<void> {
    this.removePop();
    this.closeSelectionSpeech?.(); this.closeSelectionSpeech = null;
    this.closeOverlayEditor?.();
    this.removeRecallHint();
    const revision = ++this.documentRevision;
    this.pendingRegionMode = preserveRegionMode ? (this.pendingRegionMode ?? this.getRegionMode()) : undefined;
    this.releasing = true;
    this.unsubscribeAnnotations?.();
    this.unsubscribeAnnotations = null;
    if (this.selTimer !== null) window.clearTimeout(this.selTimer);
    this.selTimer = null;
    this.currentTarget = null;
    this.currentText = "";
    const selection=window.getSelection();if(selection?.rangeCount&&this.getScrollContainer().contains(selection.getRangeAt(0).commonAncestorContainer))selection.removeAllRanges();
    this.recall.clear();
    this.inkLayers?.close();
    this.documentNotebooks?.close();
    this.setBlockSelectionMode(false);this.regionSession++;this.cancelOverlayPlacement(); this.closeOverlayEditor?.(); this.disposeOverlayElements();
    if (this.penMode) {
      this.penMode = false;
      this.teardownPen();
    }
    this.penBtn?.classList.remove("is-active");
    this.penEditButtons.forEach((button) => button.classList.remove("is-active"));
    this.setLassoCapture(false);
    this.onReleaseDocument();
    this.voicePlacing = false;
    this.recordingNotice?.hide(); this.recordingNotice = null;
    this.pendingMedia=null;this.closeMediaPlayer?.();this.closeMediaPlayer=null;
    this.micBtn?.classList.remove("is-recording");
    this.getScrollContainer().removeEventListener("click", this.onVoicePlaceClick, true);
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder?.isRecording) await recorder.stop().catch(() => {});
    await this.voiceCommitTask;
    await this.plugin.store.flush();
    if (revision === this.documentRevision) {
      this.docPath = null;
      this.cache = [];
      if (!preserveEditHistory) {
        this.clearEditHistory();
        this.inkLayerFingerprint = ""; this.inkLayers?.refresh();
        this.notebookFingerprint = ""; this.activeNotebookId = "default"; this.documentNotebooks?.refresh();
        this.vanishPen = false;
      }
      this.syncPenButtons();
    }
  }

  /** 视图关闭时清理：移除全局监听，退出语音/手写模式，移除浮动工具条（防内存泄漏，见 OPTIMIZATION_REVIEW A） */
  async destroy(): Promise<void> {
    this.cancelSelectionEdit();
    this.closeSelectionSpeech?.(); this.closeSelectionSpeech = null;
    this.closeOverlayEditor?.();
    this.removeRecallHint();
    this.disposed = true;
    this.unsubscribeDocumentRename?.(); this.unsubscribeDocumentRename = null;
    this.handwritingSyncListeners.clear();
    this.unsubscribeStore?.(); this.unsubscribeStore = null;
    this.getScrollContainer().ownerDocument?.removeEventListener("keydown", this.onReaderShortcut);
    this.getScrollContainer().removeEventListener("mouseup", this.onMouseUp);
    this.getScrollContainer().removeEventListener("scroll", this.onInputScroll);
    this.getScrollContainer().removeEventListener("wheel", this.onInputScroll);
    this.getScrollContainer().removeEventListener("pointerdown", this.onInputPointerDown, true);
    this.getScrollContainer().removeEventListener("pointerdown", this.onSelectionPointerDown, true);
    this.getScrollContainer().removeEventListener("mousedown", this.onSelectionMouseDown, true);
    this.onSelectionPointerCancel();
    this.lastSelectionDrag = null;
    this.onInputBlur();
    this.getScrollContainer().removeEventListener("ms-recognize-ink", this.onRecognizeInk);
    document.removeEventListener("mousedown", this.onDocMouseDown);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    this.getScrollContainer().removeEventListener("click", this.onOverlayPlace, true);
    document.removeEventListener("keydown", this.onOverlayPlacementKey);
    if (this.selTimer !== null) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
    await this.releaseDocument();
    this.handwritingModeListeners.clear();
    this.regionModeListeners.clear();
    this.editHistoryListeners.clear();
  }

  private onInputScroll = (): void => { this.plugin.store.noteInputActivity?.(); };
  private inputPointers = new Set<number>();
  private onInputPointerDown = (event: PointerEvent): void => {
    if (!event.isTrusted && event.buttons === 0) return;
    if (this.inputPointers.has(event.pointerId)) return;
    if (!this.inputPointers.size) {
      window.addEventListener("pointermove", this.onInputPointerMove, true);
      window.addEventListener("pointerup", this.onInputPointerEnd, true);
      window.addEventListener("pointercancel", this.onInputPointerEnd, true);
      window.addEventListener("blur", this.onInputBlur);
    }
    this.inputPointers.add(event.pointerId);
    this.plugin.store.noteInputActivity?.(1);
  };
  private onInputPointerMove = (event: PointerEvent): void => {
    if (this.inputPointers.has(event.pointerId)) this.plugin.store.noteInputActivity?.();
  };
  private onInputPointerEnd = (event: PointerEvent): void => {
    if (this.inputPointers.delete(event.pointerId)) this.plugin.store.noteInputActivity?.(-1);
    if (!this.inputPointers.size) this.onInputBlur();
  };
  private onInputBlur = (): void => {
    window.removeEventListener("pointermove", this.onInputPointerMove, true);
    window.removeEventListener("pointerup", this.onInputPointerEnd, true);
    window.removeEventListener("pointercancel", this.onInputPointerEnd, true);
    window.removeEventListener("blur", this.onInputBlur);
    for (const pointer of this.inputPointers) {
      this.inputPointers.delete(pointer);
      this.plugin.store.noteInputActivity?.(-1);
    }
  };

  // ===== 工具栏 =====
  private onRecognizeInk = (event: Event): void => {
    const image = (event as CustomEvent<{ image?: string }>).detail?.image;
    if (image) recognizeInk(this.plugin, image);
  };
  buildToolbar(container: HTMLElement): void {
    clear(container);
    for (const c of this.plugin.store.getEffectiveSceneSettings().colors) {
      const sw = el("button", {
        class: "ms-swatch" + (c === this.color ? " is-active" : ""),
        title: "标注颜色",
        "aria-label": `标注颜色 ${c}`,
      }) as HTMLButtonElement;
      sw.style.background = c;
      sw.addEventListener("click", () => {
        this.color = sw.dataset.color ?? c;
        this.onColorChanged();
        this.syncSwatches(container);
      });
      sw.dataset.color=c;
      sw.addEventListener("dblclick",()=>{
        if(this.plugin.store.settings.excerptLockColors){new Notice("摘录颜色快捷栏已锁定");return;}
        const input=el("input",{type:"color",value:sw.dataset.color??c,"aria-label":"修改摘录颜色快捷键"});
        const {modal,close}=createModal("Set Color");const ok=el("button",{text:"OK"});
        ok.addEventListener("click",()=>{if(this.plugin.store.settings.excerptLockColors){close();return;}
          const old=sw.dataset.color??c,colors=[...this.plugin.store.getEffectiveSceneSettings().colors],index=colors.indexOf(old);if(index>=0)colors[index]=input.value;
          const selection=this.plugin.store.activeStudySetId?this.plugin.store.getStudyScene(this.plugin.store.activeStudySetId):undefined;
          if((!selection||selection.interfaceMode!=="scenes"||["standard","read-write-recall"].includes(selection.templateId))&&this.plugin.store.settings.defaultColor===old)this.plugin.store.settings.defaultColor=input.value;
          this.plugin.store.setEffectiveSceneSettings({colors});sw.dataset.color=input.value;sw.style.background=input.value;sw.setAttribute("aria-label","标注颜色 "+input.value);close();
        });modal.append(input,ok);
      });
      markReaderMenuGroup("media", sw);
      container.append(sw);
    }
    container.append(el("span", { class: "ms-tb-sep", "data-ms-menu-group": "media" }));
    this.documentNotebooks?.close();
    this.documentNotebooks = new DocumentNotebookControls({ state: () => this.getDocumentNotebooks(), select: (id) => this.selectDocumentNotebook(id),
      create: (name) => this.createDocumentNotebook(name), overlay: (id) => this.setDocumentNotebookOverlay(id), rename: (id, name) => this.renameDocumentNotebook(id, name), remove: (id) => this.deleteDocumentNotebook(id) });
    markReaderMenuGroup("study", this.documentNotebooks.element);
    container.append(this.documentNotebooks.element);

    if (hasMic()) {
      const mic = el("button", { class: "ms-tb-btn ms-tb-mic", title: "语音批注", "aria-label": "语音批注" }) as HTMLButtonElement;
      mic.textContent = "🎙";
      mic.addEventListener("click", () => this.toggleVoice());
      this.micBtn = mic;
      markReaderMenuGroup("media", mic);
      container.append(mic);
    }
    {
      const pen = el("button", { class: "ms-tb-btn ms-tb-pen", title: "手写批注（鼠标 / 触摸笔）" }) as HTMLButtonElement;
      pen.textContent = "✎";
      pen.setAttribute("aria-label", "手写画笔");
      pen.addEventListener("click", () => this.selectPenTool("draw"));
      pen.addEventListener("dblclick", () => { if (!this.penMode) this.selectPenTool("draw"); this.openHandwritingSettings(pen); });
      this.penBtn = pen;
      this.penEditButtons.set("draw", pen);
      markReaderMenuGroup("writing", pen);
      container.append(pen);
    }
    for (const [tool, glyph, label] of [["highlight", "▰", "手写荧光笔"], ["erase", "⌫", "手写橡皮：删除整笔"], ["select", "⌁", "手写套索：移动或删除笔画"]] as const) {
      const button = el("button", { class: "ms-tb-btn", title: label, "aria-label": label, text: glyph }) as HTMLButtonElement;
      button.addEventListener("click", () => this.selectPenTool(tool)); this.penEditButtons.set(tool, button); markReaderMenuGroup("writing", button); container.append(button);
    }
    this.penUndoButton = el("button", { class: "ms-tb-btn", title: "撤销手写修改", "aria-label": "撤销手写修改", text: "↶" });
    this.penRedoButton = el("button", { class: "ms-tb-btn", title: "重做手写修改", "aria-label": "重做手写修改", text: "↷" });
    this.penUndoButton.addEventListener("click", () => this.undoPenChange()); this.penRedoButton.addEventListener("click", () => this.redoPenChange());
    markReaderMenuGroup("writing", this.penUndoButton, this.penRedoButton);
    container.append(this.penUndoButton, this.penRedoButton); this.syncPenButtons();
    this.inkLayers?.close();
    this.inkLayers = new InkLayerControls({ state: () => this.getInkLayers(), select: (id) => this.selectInkLayer(id), overlay: (id) => this.setInkOverlay(id),
      create: (name) => this.createInkLayer(name), rename: (id, name) => this.renameInkLayer(id, name), merge: (source, target) => this.mergeInkLayers(source, target), remove: (id) => this.deleteInkLayer(id),
      reorder: (order) => this.reorderInkLayers(order), move: (id, offset) => this.moveInkLayer(id, offset),
      presets: () => this.getHandwritingPresets(), activePreset: () => this.getActiveHandwritingPreset(), selectPreset: (id) => this.setActiveHandwritingPreset(id),
      activatePreset: id => { this.setActiveHandwritingPreset(id); this.setHandwritingMode(this.getHandwritingPreset().type === "highlighter" ? "highlight" : "pen"); },
      updatePreset: (id, patch) => this.updateHandwritingPreset(id, patch), movePreset: (id, offset) => this.moveHandwritingPreset(id, offset), deletePreset: (id) => this.deleteHandwritingPreset(id),
      copyPreset: id => this.copyHandwritingPreset(id),
      syncPreference: () => this.getHandwritingSyncPreference(), syncAvailable: () => this.handwritingSyncAvailable, setSyncPreference: enabled => this.setHandwritingSyncPreference(enabled), vanishPen: () => this.vanishPen, setVanishPen: enabled => this.setVanishPen(enabled) });
    markReaderMenuGroup("writing", this.inkLayers.element);
    container.append(this.inkLayers.element);
    const textOverlay = el("button", { class: "ms-tb-btn", text: "T", title: "文字批注", "aria-label": "文字批注" });
    textOverlay.addEventListener("click", () => this.beginTextAnnotation());
    const imageOverlay = el("button", { class: "ms-tb-btn", text: "▧", title: "插入图片批注", "aria-label": "插入图片批注" });
    imageOverlay.addEventListener("click", () => this.requestOverlayImage());
    this.overlayImageInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/avif", "aria-label": "选择图片批注文件" }); this.overlayImageInput.hidden = true;
    this.overlayImageInput.addEventListener("change", () => { const file = this.overlayImageInput?.files?.[0], replacement = this.overlayImageReplacement; if (this.overlayImageInput) this.overlayImageInput.value = ""; this.overlayImageReplacement = null; if (file) void this.insertImageAnnotation(file, replacement); });
    this.overlayUndoButton = el("button", { class: "ms-tb-btn", text: "↶", title: "撤销文字或图片批注", "aria-label": "撤销文字或图片批注" });
    this.overlayRedoButton = el("button", { class: "ms-tb-btn", text: "↷", title: "重做文字或图片批注", "aria-label": "重做文字或图片批注" });
    this.overlayUndoButton.addEventListener("click", () => this.undoOverlayChange()); this.overlayRedoButton.addEventListener("click", () => this.redoOverlayChange());
    const media=el("button",{class:"ms-tb-btn",text:"♫","aria-label":"添加音视频",title:"添加音视频"}),mediaInput=el("input",{type:"file",accept:"audio/*,video/*","aria-label":"选择音视频文件"});mediaInput.hidden=true;
    media.addEventListener("click",()=>mediaInput.click());mediaInput.addEventListener("change",()=>{const file=mediaInput.files?.[0];mediaInput.value="";if(file)this.insertMediaAnnotation(file);});
    markReaderMenuGroup("media", media, textOverlay, imageOverlay, this.overlayUndoButton, this.overlayRedoButton);
    container.append(media,mediaInput);
    container.append(textOverlay, imageOverlay, this.overlayImageInput, this.overlayUndoButton, this.overlayRedoButton); this.syncOverlayButtons();
    const lasso = el("button", { class: "ms-tb-btn ms-tb-lasso", title: "区域摘录：拖拽截图", "aria-label": "区域摘录：拖拽截图" }) as HTMLButtonElement;
    lasso.textContent = "▣";
    lasso.addEventListener("click", () => this.toggleLasso());
    lasso.classList.toggle("is-active", this.getRegionMode());
    lasso.setAttribute("aria-pressed", String(this.getRegionMode()));
    this.lassoBtn = lasso;
    container.append(lasso);
    const assistive=el("button",{class:"ms-tb-btn ms-tb-text-btn",text:"辅助识别摘录","aria-label":"辅助识别摘录",title:"辅助识别摘录（原有一键摘录）"});assistive.addEventListener("click",()=>this.toggleLegacyAssistive());container.append(assistive);
    markReaderMenuGroup("study", assistive);
    container.append(el("span", { class: "ms-tb-hint", text: "选中文本后浮现工具", "data-ms-menu-group": "study" }));
  }

  private syncSwatches(container: HTMLElement): void {
    const sws = container.querySelectorAll(".ms-swatch");
    sws.forEach((s, i) => {
      s.classList.toggle("is-active", this.plugin.store.getEffectiveSceneSettings().colors[i] === this.color);
    });
  }

  // ===== 选区捕获 =====
  private onMouseUp = (e: MouseEvent): void => {
    this.lastPoint = { x: e.clientX, y: e.clientY };
    if (this.voicePlacing || this.penMode) return;
  };

  private onDocMouseDown = (e: MouseEvent): void => {
    const target = e.target as Node;
    if ((this.popEl || this.sideNote) && !this.popEl?.contains(target) && !this.sideNote?.element.contains(target)) this.removePop();
  };

  private pointerSelecting = false;
  private pendingSelection = false;
  private selectionPointerId: number | null = null;
  private selectionGestureSeq = 0;
  private lastPointerDownMeta: { x: number; y: number; time: number; count: number; completedTap: boolean } | null = null;
  private selectionDragStart: {
    token: number;
    x: number;
    y: number;
    explicitDetail: number;
    fallbackDetail: number;
    downAt: number;
    pointerType: string;
  } | null = null;
  private lastSelectionDrag: {
    token: number;
    start: { x: number; y: number };
    end: { x: number; y: number };
    detail: number;
    touchLongPress: boolean;
    shiftKey: boolean;
    crossedTextMark: boolean;
    selectionText: string;
    timestamp: number;
    committed: boolean;
    committedRange?: {
      startContainer: Node;
      startOffset: number;
      endContainer: Node;
      endOffset: number;
      targetKey: string;
    };
  } | null = null;
  private selectedAnnId: string | null = null;
  private selectedAnnElements?: HTMLElement[];
  private activePopSelection: {
    startContainer: Node;
    startOffset: number;
    endContainer: Node;
    endOffset: number;
    targetKey: string;
    revision: number;
    session: number;
  } | null = null;

  private bindSelectionPointerWindowListeners(): void {
    window.addEventListener("pointerup", this.onSelectionPointerUp, true);
    window.addEventListener("pointercancel", this.onSelectionPointerCancel, true);
    window.addEventListener("blur", this.onSelectionPointerCancel);
  }

  private unbindSelectionPointerWindowListeners(): void {
    window.removeEventListener("pointerup", this.onSelectionPointerUp, true);
    window.removeEventListener("pointercancel", this.onSelectionPointerCancel, true);
    window.removeEventListener("blur", this.onSelectionPointerCancel);
  }

  private onSelectionPointerDown = (event: PointerEvent): void => {
    if (this.disposed || this.releasing || this.voicePlacing || this.penMode || this.lassoMode || this.assistiveMode === "block") return;
    if (event.button !== 0 || event.isPrimary === false) return;
    if (event.target instanceof Element && event.target.closest("[data-region-occlusion-edit],[data-mask-id],[data-cloze-range-edit]")) return;
    if (this.popEl && this.popEl.contains(event.target as Node)) return;
    if (this.popEl || this.sideNote) this.removePop();
    if (!this.pointerSelecting) this.bindSelectionPointerWindowListeners();
    const token = ++this.selectionGestureSeq;
    const now = Date.now();
    const explicitDetail = event.detail || 0;
    let fallbackDetail = explicitDetail || 1;
    const prev = this.lastPointerDownMeta;
    // Only chain stationary taps (pointerup moved <= 2px) into the detail=0 multi-click fallback;
    // consecutive micro-drags (e.g. 4px @ 65ms) must never be promoted to detail >= 2.
    if (prev && prev.completedTap && now - prev.time <= 350 && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= 8) {
      const count = prev.count + 1;
      this.lastPointerDownMeta = { x: event.clientX, y: event.clientY, time: now, count, completedTap: false };
      fallbackDetail = Math.max(fallbackDetail, count);
    } else {
      this.lastPointerDownMeta = { x: event.clientX, y: event.clientY, time: now, count: fallbackDetail, completedTap: false };
    }
    this.pointerSelecting = true;
    this.pendingSelection = false;
    this.selectionPointerId = event.pointerId;
    this.selectionDragStart = {
      token,
      x: event.clientX,
      y: event.clientY,
      explicitDetail,
      fallbackDetail,
      downAt: now,
      pointerType: event.pointerType || "mouse",
    };
    this.lastSelectionDrag = null;
    if (this.selTimer !== null) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
  };

  private onSelectionMouseDown = (event: MouseEvent): void => {
    if (this.lassoMode || !this.pointerSelecting || !this.selectionDragStart) return;
    if (event.detail > this.selectionDragStart.explicitDetail) {
      this.selectionDragStart.explicitDetail = event.detail;
      if (this.lastPointerDownMeta && event.detail > this.lastPointerDownMeta.count) {
        this.lastPointerDownMeta.count = event.detail;
      }
    }
  };

  private onSelectionPointerUp = (event: PointerEvent): void => {
    if (!this.pointerSelecting) return;
    if (this.selectionPointerId !== null && event.pointerId !== this.selectionPointerId) return;
    const start = this.selectionDragStart;
    const crossedTextMark = this.finishTextMarkDrag(event);
    this.pointerSelecting = false;
    this.selectionPointerId = null;
    this.selectionDragStart = null;
    this.unbindSelectionPointerWindowListeners();
    const sel = window.getSelection();
    const selText = sel && !sel.isCollapsed ? sel.toString() : "";
    if (start) {
      const moveDist = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      const isStationaryTap = moveDist <= 2 && !crossedTextMark;
      if (isStationaryTap && this.lastPointerDownMeta) {
        this.lastPointerDownMeta.completedTap = true;
      } else {
        this.lastPointerDownMeta = null;
      }
      const authoritativeDetail = Math.max(start.explicitDetail, event.detail || 0);
      const detail = authoritativeDetail > 0
        ? authoritativeDetail
        : (isStationaryTap ? start.fallbackDetail : 1);
      const touchLongPress = start.pointerType === "touch" && Date.now() - start.downAt >= 300;
      this.lastSelectionDrag = {
        token: start.token,
        start: { x: start.x, y: start.y },
        end: { x: event.clientX, y: event.clientY },
        detail,
        touchLongPress,
        shiftKey: event.shiftKey,
        crossedTextMark,
        selectionText: selText,
        timestamp: Date.now(),
        committed: false,
      };
    }
    const hadPending = this.pendingSelection;
    this.pendingSelection = false;
    if (hadPending || !!selText.trim()) {
      if (this.selTimer !== null) {
        window.clearTimeout(this.selTimer);
        this.selTimer = null;
      }
      this.handleSelection();
    }
  };

  private onSelectionPointerCancel = (): void => {
    this.cancelTextMarkDrag();
    this.pointerSelecting = false;
    this.pendingSelection = false;
    this.selectionPointerId = null;
    this.selectionDragStart = null;
    this.unbindSelectionPointerWindowListeners();
  };

  protected finishTextMarkDrag(_event: PointerEvent): boolean { return false; }
  protected cancelTextMarkDrag(): void {}

  protected isRecallActive(): boolean {
    return !!this.getScrollContainer().closest(".ms-reader-root.ms-recall");
  }

  protected canPassTextMarks(allowRegionMode = false): boolean {
    return !this.disposed && !this.releasing && !this.voicePlacing && !this.penMode && (allowRegionMode || !this.lassoMode) &&
      this.assistiveMode !== "block" && !this.overlayPlacement && !this.reselectingTextAnnId && !this.isRecallActive();
  }

  protected wasRecentSelectionDrag(event: MouseEvent): boolean {
    const drag = this.lastSelectionDrag;
    return !!drag && event.detail > 0 && Date.now() - drag.timestamp < 500 &&
      Math.hypot(event.clientX - drag.end.x, event.clientY - drag.end.y) < TEXT_MARK_DRAG_PX &&
      (drag.crossedTextMark || !isPointerMicroDrag(drag.start, drag.end, 1, TEXT_MARK_DRAG_PX));
  }

  // 选区变化（鼠标与平板触摸通用）触发选区捕获，200ms 防抖（体验增强 M）
  private onSelectionChange = (): void => {
    if (this.disposed || this.releasing || this.voicePlacing || this.penMode || this.lassoMode || this.assistiveMode === 'block') return;
    if (this.pointerSelecting) {
      this.pendingSelection = true;
      return;
    }
    if (this.selTimer !== null) window.clearTimeout(this.selTimer);
    const revision = this.documentRevision, path = this.docPath, session = this.selectionSession, view = this.getScrollContainer();
    this.selTimer = window.setTimeout(() => {
      this.selTimer = null;
      if (revision !== this.documentRevision || path !== this.docPath || session !== this.selectionSession || !view.isConnected || view !== this.getScrollContainer()) return;
      this.handleSelection();
    }, 200);
  };

  protected canEditRegionSelection(_ann: Annotation): boolean { return false; }
  protected beginRegionResize(_ann: Annotation): void {}
  protected beginRegionReselect(_ann: Annotation): void {}
  protected beginRegionOcclusionEdit(_ann: Annotation, _page: number): void {}
  protected beginClozeRangeEdit(_ann: Annotation, _selectId?: string): void {}

  protected onAnnDoubleClick(ann: Annotation, event: MouseEvent, page = ann.page): void {
    if (event.defaultPrevented || !this.canPassTextMarks(ann.type === "region") || !this.editableSelectionAnnotation(ann.id) ||
        !this.isAnnotationVisible(ann)) return;
    event.preventDefault();
    event.stopPropagation();
    this.removePop();
    if (ann.type === "region" && ann.docKind === "pdf") {
      if (event.shiftKey) this.beginRegionOcclusionEdit(ann, page);
      else this.beginRegionResize(ann);
    } else if (event.shiftKey) this.beginClozeRangeEdit(ann);
    else this.beginTextReselect(ann);
  }

  protected editableSelectionAnnotation(id: string): Annotation | undefined {
    if (this.disposed || this.releasing || !this.docPath) return;
    const ann = this.cache.find(item => item.id === id);
    if (ann && !ann.overlay && !this.isNotebookReference(ann)) return ann;
  }

  protected prepareSelectionEdit(preserveLasso = false): void {
    this.cancelSelectionEdit();
    this.setBlockSelectionMode(false);
    this.setHandwritingMode("off");
    if (!preserveLasso) this.setRegionMode(false);
    this.selectionSession++;
    if (this.selTimer !== null) window.clearTimeout(this.selTimer);
    this.selTimer = null;
    this.onSelectionPointerCancel();
    this.lastSelectionDrag = null;
    this.removePop();
    window.getSelection()?.removeAllRanges();
  }

  private canReselectText(ann: Annotation): boolean {
    return !ann.overlay && (["highlight", "underline", "strike", "note"].includes(ann.type) ||
      (ann.type === "region" && ann.docKind === "html" && !!ann.range && ann.range.imageIndex === undefined));
  }

  protected beginTextReselect(ann: Annotation, clozeId?: string): void {
    const stored = this.editableSelectionAnnotation(ann.id);
    if (!stored || !this.canReselectText(stored)) return;
    this.prepareSelectionEdit();
    this.reselectingTextAnnId = ann.id;
    this.onTextReselectModeChange(true);
    document.addEventListener("keydown", this.onSelectionEditEscape, true);
    if (stored.clozeSpans?.length) this.beginClozeRangeEdit(stored, clozeId);
    if (!clozeId) new Notice("请重新划选文字以替换原选区；按 Esc 取消");
  }

  protected onSelectionEditEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.cancelSelectionEdit();
  };

  private precisionEditCleanup: (() => void) | undefined;
  private editingClozeAnnId: string | undefined;

  protected isEditingCloze(ann: Annotation): boolean { return this.editingClozeAnnId === ann.id; }

  protected watchPrecisionEdit(contains: (target: Node, event: PointerEvent) => boolean, cleanup: () => void): void {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !contains(event.target, event)) this.cancelSelectionEdit();
    };
    const blur = () => this.cancelSelectionEdit();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", this.onSelectionEditEscape, true);
    window.addEventListener("blur", blur);
    this.precisionEditCleanup = () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", this.onSelectionEditEscape, true);
      window.removeEventListener("blur", blur);
      cleanup();
    };
  }

  protected cancelSelectionEdit(): void {
    this.cancelTextReselect();
    const cleanup = this.precisionEditCleanup;
    this.precisionEditCleanup = undefined;
    this.editingClozeAnnId = undefined;
    cleanup?.();
  }

  private cancelTextReselect(): void {
    if (!this.reselectingTextAnnId) return;
    this.reselectingTextAnnId = null;
    document.removeEventListener("keydown", this.onSelectionEditEscape, true);
    this.onTextReselectModeChange(false);
    this.onSelectionPointerCancel();
    if (this.selTimer !== null) window.clearTimeout(this.selTimer);
    this.selTimer = null;
    const selection = window.getSelection();
    if (selection?.rangeCount && this.getScrollContainer().contains(selection.getRangeAt(0).commonAncestorContainer)) {
      selection.removeAllRanges();
    }
  }

  protected onTextReselectModeChange(_active: boolean): void {}

  private applyTextReselect(ann: Annotation, target: SelTarget, text: string): void {
    if (!this.editableSelectionAnnotation(ann.id) || !this.canReselectText(ann) || ann.docKind !== target.kind) return;
    const patch: SelectionEditAnnotation = target.kind === "pdf"
      ? { text, page: target.pageNum, rects: target.rects, pdfGeometry: target.pdfGeometry, pdfCoordinateSpace: target.pdfCoordinateSpace }
      : { text, range: target.range };
    if ("clozeSpans" in ann) patch.clozeSpans = undefined;
    const card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    const untouchedFront = card && !hasCloze(card.front) && !card.mergedCards?.length && !card.excerptBlocks?.length &&
      card.front.trim() === ann.text.trim();
    const cardPatch: SelectionEditCard = {};
    if (card) {
      const page = patch.page ?? ann.page;
      if (untouchedFront) cardPatch.front = text;
      if (target.kind === "pdf" && (!card.anchorAnnId || card.anchorAnnId === ann.id)) cardPatch.page = page;
      if (card.sources) cardPatch.sources = card.sources.map(source =>
        source.anchorAnnId === ann.id && source.docPath === ann.docPath
          ? { ...source, ...(target.kind === "pdf" ? { page } : {}), ...(untouchedFront ? { text } : {}) }
          : source);
    }
    if (this.commitSelectionEdit(ann, patch, "重选高亮范围", cardPatch)) {
      new Notice(untouchedFront ? "已更新选区并同步卡片正文，可撤销" : card
        ? "已更新高亮选区；卡片正文已编辑或含挖空，已保留原内容"
        : "已更新高亮选区，可撤销");
    }
  }

  protected isSameSelectionImage(first?: string, second?: string): boolean {
    return first === second || (!!first && !!second && selectionMediaIdentity(first) === selectionMediaIdentity(second));
  }

  protected commitSelectionEdit(ann: Annotation, patch: SelectionEditAnnotation, label: string, cardPatch: SelectionEditCard): boolean {
    if (this.applyingEditHistory) return false;
    const path = this.docPath, revision = this.documentRevision, cardId = ann.cardId;
    const annId = ann.id;
    const store = this.plugin.store;
    const after = { ...ann, ...patch };
    if (ann.docKind === "pdf" && ("page" in patch || "rects" in patch || "pdfGeometry" in patch)) {
      this.prepareAnnotation(after);
      patch = { ...patch, pdfReferencePages: after.pdfReferencePages };
    }
    const beforeAnn = structuredClone(selectionEditFields(ann, patch));
    const afterAnn = structuredClone(patch);
    const card = cardId ? store.getCard(cardId) : undefined;
    const afterCard = card ? structuredClone(cardPatch) : undefined;
    const beforeCard = card && afterCard ? structuredClone(selectionEditFields(card, afterCard)) : undefined;
    if (selectionEditFieldsMatch(ann, afterAnn) && (!card || !afterCard || selectionEditFieldsMatch(card, afterCard))) return false;
    const apply = (redo: boolean) => {
      if (path !== this.docPath || revision !== this.documentRevision) throw new Error("文档已切换，无法修改选区");
      const current = this.editableSelectionAnnotation(annId);
      const liveCard = cardId ? store.getCard(cardId) : undefined;
      const expectedCard = redo ? beforeCard : afterCard;
      if (!current || current.cardId !== cardId || !selectionEditFieldsMatch(current, redo ? beforeAnn : afterAnn) ||
          (expectedCard && (!liveCard || !selectionEditFieldsMatch(liveCard, expectedCard)))) {
        throw new Error("批注或卡片已在其他位置修改，无法重放选区编辑");
      }
      const previous = { ...current };
      const nextCard = redo ? afterCard : beforeCard;
      if (liveCard && nextCard && !selectionEditFieldsMatch(liveCard, nextCard)) {
        store.applyLinkedSilentMutation(() => store.updateCard(liveCard.id, structuredClone(nextCard)));
      }
      Object.assign(current, structuredClone(redo ? afterAnn : beforeAnn));
      this.persist();
      this.renderSelectionEdit(previous, current);
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
    };
    try { apply(true); }
    catch (error) { new Notice(String(error)); return false; }
    this.recordDocumentEdit(label, async redo => { this.cancelSelectionEdit(); apply(redo); });
    return true;
  }

  protected renderSelectionEdit(_before: Annotation, _after: Annotation): void { this.onAnnotationsChanged(); }

  protected projectNestedClozeRange(_ann: Annotation, _start: number, _end: number):
    Partial<AnnotationClozeSpan> | null { return {}; }

  protected updateNestedClozeRange(ann: Annotation, clozeId: string, nextStart: number, nextEnd: number): boolean {
    return this.commitNestedClozeRange(ann, clozeId, { start: nextStart, end: nextEnd });
  }

  private commitNestedClozeRange(ann: Annotation, clozeId: string, next?: { start: number; end: number }): boolean {
    if (this.editableSelectionAnnotation(ann.id) !== ann) return false;
    const spans = ann.clozeSpans ?? [];
    const span = spans.find(item => item.id === clozeId);
    const card = ann.cardId && this.plugin.store.getCard(ann.cardId);
    if (!span || !card || card.groupId) return false;
    if (next && (!isWholeCharacterBoundary(ann.text, next.start) || !isWholeCharacterBoundary(ann.text, next.end) ||
        next.start >= next.end || !ann.text.slice(next.start, next.end).trim() ||
        spans.some(item => item !== span && next.start < item.end && next.end > item.start))) return false;
    try {
      const source = nestedClozeFrontRange(card.front, ann.text, span.start, span.end);
      if (source.added || card.front.slice(source.start + 2, source.end - 2) !== span.text) {
        throw new Error("卡片中的原挖空已修改，请重新选择。");
      }
      let front = card.front.slice(0, source.start) + span.text + card.front.slice(source.end);
      let updated: AnnotationClozeSpan | undefined;
      if (next) {
        const geometry = this.projectNestedClozeRange(ann, next.start, next.end);
        if (!geometry) throw new Error("原文位置已变化，请重新打开挖空调整。");
        const range = nestedClozeFrontRange(front, ann.text, next.start, next.end);
        if (!range.added) throw new Error("所选文字与已有挖空重叠。");
        front = togglePlainCloze(front, range.start, range.end);
        updated = { ...span, ...geometry, ...next, text: ann.text.slice(next.start, next.end) };
      }
      if (parseCloze(front).map(token => token.text).join("") !== source.plain) {
        throw new Error("所选文字含有挖空标记，请重新选择完整词句。");
      }
      const clozeSpans = spans.flatMap(item => item !== span ? [item] : updated ? [updated] : []);
      return this.commitSelectionEdit(ann, { clozeSpans: clozeSpans.length ? clozeSpans : undefined },
        next ? "调整挖空范围" : "取消高亮内挖空", { front, excerptBlocks: editedExcerptBlocks(card, front) });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  protected mountClozeRangeEdit(ann: Annotation, project: ClozeRangeProjection,
    marksForSpan: (id: string) => HTMLElement[], selectId?: string): void {
    if (this.editableSelectionAnnotation(ann.id) !== ann || this.isRecallActive()) return;
    const wholeRange = project(0, ann.text.length);
    if (!wholeRange.length) { new Notice("原文未能精确定位，无法调整挖空。"); return; }
    const withReselect = this.reselectingTextAnnId === ann.id;
    if (!withReselect) {
      this.prepareSelectionEdit();
      this.editingClozeAnnId = ann.id;
    }
    const originalSpans = ann.clozeSpans, originalText = ann.text;
    const spans = originalSpans ?? [];
    const anchors = wholeRange.flatMap(range => [range.startContainer, range.endContainer]);
    const scroll = this.getScrollContainer();
    const layerAttr = withReselect ? "data-cloze-reselect-edit" : "data-cloze-range-edit";
    const layer = el("div", { [layerAttr]: ann.id });
    Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "1000", pointerEvents: "none" });
    const toolbar = el("div", { role: "group", "aria-label": "调整挖空范围" });
    Object.assign(toolbar.style, {
      position: "absolute", display: "flex", alignItems: "center", gap: "4px", padding: "3px 6px",
      borderRadius: "6px", background: "var(--background-primary, #fff)", color: "var(--text-normal, #222)",
      boxShadow: "0 1px 6px #0003", pointerEvents: "auto", maxWidth: "100%",
    });
    const label = el("span", { "data-cloze-preview": "", "aria-live": "polite" });
    Object.assign(label.style, { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
    toolbar.append(label);
    const preview = el("div");
    layer.append(preview);
    if (!withReselect) layer.append(toolbar);
    const scope = new AbortController();
    const options = { signal: scope.signal };
    let active = spans.find(span => span.id === selectId) ?? spans[0];
    let edge: "start" | "end" = "end";
    let draft: { start: number; end: number } | undefined;
    let hiddenMarks: { node: HTMLElement; background: string; decoration: string; border: string }[] = [];
    const close = () => this.cancelSelectionEdit();
    const live = () => this.editableSelectionAnnotation(ann.id) === ann && ann.clozeSpans === originalSpans &&
      ann.text === originalText && anchors.every(node => node.isConnected && scroll.contains(node));
    const restoreMarks = () => {
      for (const { node, background, decoration, border } of hiddenMarks) {
        node.style.background = background;
        node.style.textDecoration = decoration;
        node.style.borderBottom = border;
      }
      hiddenMarks = [];
    };
    const handles: { span: AnnotationClozeSpan; edge: "start" | "end"; node: HTMLElement }[] = [];
    const paint = () => {
      if (!live()) { close(); return; }
      const viewport = scroll.getBoundingClientRect();
      layer.style.clipPath = `inset(${Math.max(0, viewport.top)}px ${Math.max(0, window.innerWidth - viewport.right)}px ${Math.max(0, window.innerHeight - viewport.bottom)}px ${Math.max(0, viewport.left)}px)`;
      const positions = handles.map(handle => {
        const range = handle.span === active && draft ? draft : handle.span;
        return { handle, caret: clozeCaret(project(range.start, range.end), handle.edge === "start") };
      });
      for (const { handle, caret } of positions) {
        handle.node.hidden = !caret;
        if (!caret) continue;
        const overlaps = positions.some(other => other.handle !== handle && other.handle.edge !== handle.edge &&
          other.caret && Math.abs(caret.x - other.caret.x) < 10 && Math.abs(caret.y - other.caret.y) < 8);
        const height = Math.max(14, caret.height);
        const handleHeight = overlaps ? Math.max(10, height / 2) : height;
        const separation = overlaps ? handleHeight / 2 + 1 : 0;
        const top = caret.y + (handle.edge === "start" ? -separation : separation);
        Object.assign(handle.node.style, { left: `${caret.x}px`, top: `${top}px`, height: `${handleHeight}px` });
      }
      const current = draft ?? active;
      const ranges = current ? project(current.start, current.end) : wholeRange;
      label.textContent = current ? `「${ann.text.slice(current.start, current.end)}」` : "在标注内划选文字以添加挖空";
      preview.replaceChildren();
      if (draft) for (const box of clozeClientRects(ranges)) {
        const rect = el("div", { "data-cloze-draft": "" });
        Object.assign(rect.style, {
          position: "absolute", left: `${box.left}px`, top: `${box.top}px`,
          width: `${box.width}px`, height: `${box.height}px`, boxSizing: "border-box",
          borderBottom: "2px dashed #d97706", background: "rgba(217,119,6,0.18)",
        });
        preview.append(rect);
      }
      const anchor = clozeCaret(ranges, true), last = clozeCaret(ranges, false);
      if (!withReselect && anchor && last) {
        const height = toolbar.offsetHeight;
        const below = last.y + last.height / 2 + 8;
        const above = anchor.y - anchor.height / 2 - height - 8;
        toolbar.style.top = `${below + height <= viewport.bottom ? below : Math.max(viewport.top, above)}px`;
        toolbar.style.left = `${Math.max(viewport.left, Math.min(anchor.x, viewport.right - toolbar.offsetWidth))}px`;
      }
    };
    const submit = (span: AnnotationClozeSpan, next?: { start: number; end: number }) => {
      if (!live()) { close(); return; }
      restoreMarks();
      draft = undefined;
      if (next && next.start === span.start && next.end === span.end) { paint(); return; }
      const changed = next ? this.updateNestedClozeRange(ann, span.id, next.start, next.end)
        : this.commitNestedClozeRange(ann, span.id);
      if (!changed) { paint(); return; }
      const focus = layer.contains(document.activeElement) && document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.clozeHandle : undefined;
      close();
      if (withReselect) this.beginTextReselect(ann, span.id);
      else this.beginClozeRangeEdit(ann, span.id);
      if (focus && next) document.querySelector<HTMLElement>(
        `[${layerAttr}="${CSS.escape(ann.id)}"] [data-cloze-id="${CSS.escape(span.id)}"][data-cloze-handle="${focus}"]`
      )?.focus({ preventScroll: true });
    };
    const boundaries = (span: AnnotationClozeSpan, side: typeof edge) => {
      const lower = spans.reduce((limit, item) => item.end <= span.start ? Math.max(limit, item.end) : limit, 0);
      const upper = spans.reduce((limit, item) => item.start >= span.end ? Math.min(limit, item.start) : limit, ann.text.length);
      const answer = ann.text.slice(span.start, span.end);
      const from = side === "start" ? lower : span.start + answer.search(/\S/) + 1;
      const to = side === "start" ? span.start + answer.trimEnd().length - 1 : upper;
      const offsets: number[] = [];
      for (let index = from; index <= to; index++) {
        if (isWholeCharacterBoundary(ann.text, index)) offsets.push(index);
      }
      return offsets;
    };
    const step = (span: AnnotationClozeSpan, side: typeof edge, direction: number) => {
      const allowed = boundaries(span, side);
      const offset = allowed[allowed.indexOf(span[side]) + direction];
      if (offset !== undefined) submit(span, { start: span.start, end: span.end, [side]: offset });
    };
    for (const span of spans) for (const side of ["start", "end"] as const) {
      const handle = el("button", { type: "button", "data-cloze-handle": side, "data-cloze-id": span.id,
        "aria-label": `调整挖空${side === "start" ? "起点" : "终点"}，可用方向键` });
      Object.assign(handle.style, {
        position: "absolute", width: "10px", minWidth: "0", minHeight: "0", padding: "0", margin: "0",
        background: "#d97706", border: "2px solid #fff", borderRadius: "5px",
        transform: "translate(-50%, -50%)", pointerEvents: "auto", cursor: "ew-resize", touchAction: "none",
        userSelect: "none", WebkitUserSelect: "none",
      });
      const activate = () => { active = span; edge = side; paint(); };
      handle.addEventListener("focus", activate);
      handle.addEventListener("keydown", event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        step(span, side, event.key === "ArrowLeft" ? -1 : 1);
      });
      const candidates = () => boundaries(span, side).flatMap(offset => {
        const caret = side === "start" ? clozeCaret(project(offset, span.end), true)
          : clozeCaret(project(span.start, offset), false);
        return caret ? [{ offset, ...caret }] : [];
      });
      let drag: { id: number; x: number; y: number; deltaX: number; deltaY: number;
        positions: ReturnType<typeof candidates>; moved: boolean } | undefined;
      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.isPrimary === false || drag) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        activate();
        const positions = candidates(), origin = positions.find(point => point.offset === span[side]);
        if (!origin) return;
        handle.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, positions, moved: false,
          deltaX: origin.x - event.clientX, deltaY: origin.y - event.clientY };
      });
      const move = (event: PointerEvent) => {
        if (drag?.id !== event.pointerId) return;
        if (!live()) { close(); return; }
        if (!drag.moved) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 2) return;
          drag.moved = true;
          hiddenMarks = marksForSpan(span.id).map(node => ({
            node, background: node.style.background, decoration: node.style.textDecoration, border: node.style.borderBottom,
          }));
          for (const { node } of hiddenMarks) {
            node.style.background = "transparent";
            node.style.textDecoration = "none";
            node.style.borderBottomColor = "transparent";
          }
        }
        let offset = span[side], distance = Infinity;
        for (const caret of drag.positions) {
          const d = Math.hypot(caret.x - event.clientX - drag.deltaX,
            Math.max(0, Math.abs(caret.y - event.clientY - drag.deltaY) - caret.height / 2));
          if (d < distance) { offset = caret.offset; distance = d; }
        }
        draft = { start: span.start, end: span.end, [side]: offset };
        paint();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", event => {
        if (drag?.id !== event.pointerId) return;
        move(event);
        drag = undefined;
        if (draft) submit(span, draft);
      });
      const abort = (event: PointerEvent) => {
        if (drag?.id !== event.pointerId) return;
        drag = undefined;
        draft = undefined;
        restoreMarks();
        paint();
      };
      handle.addEventListener("pointercancel", abort);
      handle.addEventListener("lostpointercapture", abort);
      const remeasure = () => { if (drag) drag.positions = candidates(); };
      document.addEventListener("scroll", remeasure, { ...options, capture: true, passive: true });
      window.addEventListener("resize", remeasure, options);
      handles.push({ span, edge: side, node: handle });
      layer.append(handle);
    }
    const button = (text: string, action: () => void, description = text) => {
      const control = el("button", { type: "button", class: "ms-btn", text, "aria-label": description });
      control.addEventListener("click", action);
      toolbar.append(control);
    };
    if (active) {
      button("←", () => step(active, edge, -1), "向左缩扩挖空");
      button("→", () => step(active, edge, 1), "向右缩扩挖空");
      button("取消此挖空", () => submit(active));
    }
    button("完成", close);
    document.body.append(layer);
    this.watchPrecisionEdit((target, event) => layer.contains(target) || (withReselect && scroll.contains(target)) ||
      (!spans.length && scroll.contains(target) &&
      clozeClientRects(wholeRange).some(rect => event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom)), () => {
      scope.abort();
      restoreMarks();
      layer.remove();
    });
    document.addEventListener("scroll", paint, { ...options, capture: true, passive: true });
    window.addEventListener("resize", paint, options);
    paint();
  }

  protected refineSelectionRange(range: Range, _drag?: TextSelectionDrag): Range { return range; }

  protected tryNestedTextCloze(target: SelTarget, type: AnnotationType, text: string, options?: CommitAnnotationOptions): boolean {
    if ((type !== "highlight" && type !== "underline") || (this.plugin.store.settings.nestedTextCloze === false && !this.editingClozeAnnId) ||
        options?.skipNestedCloze || options?.forceCard || options?.focusCloze || options?.excerptDestination ||
        this.continuousExcerpt || this.reselectingTextAnnId || this.isRecallActive() || this.applyingEditHistory) return false;
    const match = this.findNestedTextCloze(target, text);
    if (!match || (this.editingClozeAnnId && match.parent.id !== this.editingClozeAnnId) ||
        !isWholeCharacterBoundary(match.parent.text, match.span.start) ||
        !isWholeCharacterBoundary(match.parent.text, match.span.end)) return false;
    const reopen = this.isEditingCloze(match.parent);
    try {
      this.toggleNestedTextCloze(match);
      if (reopen) this.beginClozeRangeEdit(match.parent);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    }
    return true;
  }

  private toggleNestedTextCloze({ parent, span }: NestedTextCloze): void {
    const store = this.plugin.store;
    const existing = parent.cardId ? store.getCard(parent.cardId) : undefined;
    const front = existing?.front ?? parent.text;
    const range = nestedClozeFrontRange(front, parent.text, span.start, span.end);
    const nextFront = togglePlainCloze(front, range.start, range.end);
    if (parseCloze(nextFront).map(token => token.text).join("") !== range.plain) {
      throw new Error("所选文字含有挖空标记，请重新选择完整词句。");
    }
    const before = { front, excerptBlocks: structuredClone(existing ? existing.excerptBlocks : parent.excerptBlocks) };
    const beforeSpans = structuredClone(parent.clozeSpans);
    const nextSpans = (beforeSpans ?? []).filter(item => item.start !== span.start || item.end !== span.end);
    if (range.added) nextSpans.push({ ...span, id: uid("cloze") });
    const afterSpans = nextSpans.length ? nextSpans : undefined;
    const draft = { ...parent };
    let linked: LinkedCardCreationRecord | undefined;
    const cardId = store.applyLinkedSilentMutation(() => {
      if (!existing) linked = this.makeCard(draft, "excerpt", true, true, undefined, true);
      const card = existing ?? linked?.card;
      if (!card) throw new Error("无法为高亮创建卡片。");
      store.toggleTextCloze(card.id, "excerpt", range.start, range.end);
      return card.id;
    });
    if (linked) {
      // 挖空撤销后保留基础卡片。原高亮的创建历史继续拥有新关联卡片。
      const creation = this.editUndo.find(item => item.kind === "excerpt" && item.mode === "create" &&
        item.annotation.id === parent.id && annotationContentFingerprint(item.annotation) === annotationContentFingerprint(parent));
      if (creation?.kind === "excerpt" && creation.mode === "create") {
        creation.annotation.cardId = cardId;
        creation.linkedCard = linked;
      }
    }
    const after = { front: nextFront, excerptBlocks: structuredClone(store.getCard(cardId)?.excerptBlocks) };
    const path = this.docPath, revision = this.documentRevision, parentId = parent.id;
    const anchor = structuredClone({ text: parent.text, page: parent.page, rects: parent.rects, range: parent.range,
      pdfGeometry: parent.pdfGeometry, pdfCoordinateSpace: parent.pdfCoordinateSpace, pdfReferencePages: parent.pdfReferencePages });
    const paint = (ann: Annotation, clozeSpans: AnnotationClozeSpan[] | undefined) => {
      const previous = { ...ann };
      ann.cardId = cardId;
      ann.clozeSpans = structuredClone(clozeSpans);
      this.persist();
      this.renderSelectionEdit(previous, ann);
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
    };
    paint(parent, afterSpans);
    const label = range.added ? "高亮内添加挖空" : "取消高亮内挖空";
    this.recordDocumentEdit(label, async redo => {
      this.cancelSelectionEdit();
      const current = this.editableSelectionAnnotation(parentId);
      const card = store.getCard(cardId);
      const expected = redo ? before : after;
      if (path !== this.docPath || revision !== this.documentRevision || !current || current.cardId !== cardId ||
          !selectionEditFieldsMatch(current, { ...anchor, clozeSpans: redo ? beforeSpans : afterSpans }) ||
          !card || card.groupId || !selectionEditFieldsMatch(card, expected)) {
        throw new Error("高亮或卡片已在其他位置修改，无法重放挖空。");
      }
      store.applyLinkedSilentMutation(() => store.updateCard(cardId, structuredClone(redo ? after : before)));
      paint(current, redo ? afterSpans : beforeSpans);
    });
    new Notice(range.added ? "已在高亮内添加挖空，可撤销" : "已取消该处挖空，可撤销");
  }

  private onReaderShortcut = (event: KeyboardEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    const scroll = this.getScrollContainer();
    if (scroll.contains(target) || this.popEl?.contains(target)) this.handleReaderShortcut(event);
  };

  handleReaderShortcut(event: KeyboardEvent, useTool?: (tool: "region" | "text") => void): boolean {
    const shortcuts = this.plugin.store.settings.readerShortcuts;
    let action = matchReaderShortcut(event, shortcuts);
    let forceSeparate = false;
    // 优先匹配完整绑定。只有额外按下的 Shift 才表示独立标注。
    if (!action && event.shiftKey) {
      action = matchReaderShortcut(event, {
        highlight: "Shift+" + readerShortcutValue(shortcuts, "highlight"),
        underline: "Shift+" + readerShortcutValue(shortcuts, "underline"),
      });
      forceSeparate = action === "highlight" || action === "underline";
    }
    if (!action || readerInputBlocked(this.getScrollContainer().ownerDocument, event.target)) return false;
    if (!this.runReaderAction(action, event.repeat, useTool, forceSeparate)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  runReaderAction(action: ReaderAction, checking = false, useTool?: (tool: "region" | "text") => void, forceSeparate = false): boolean {
    if (this.disposed || this.releasing || !this.docPath || !this.getScrollContainer().isConnected) return false;
    if (action === "delete" && (this.penMode || !this.selectedAnnotation())) return false;
    if (checking) return true;
    if (readerInputBlocked(this.getScrollContainer().ownerDocument)) return false;
    if (action === "region" || action === "text") {
      const tool = action === "region" && !this.getRegionMode() ? "region" : "text";
      if (useTool) useTool(tool);
      else {
        this.setBlockSelectionMode(false);
        this.setHandwritingMode("off");
        this.setRegionMode(tool === "region");
      }
    } else if (action === "delete") {
      return this.deleteSelectedAnnotation();
    } else {
      this.triggerSelectionAnnotation(action, forceSeparate);
    }
    return true;
  }

  triggerSelectionAnnotation(type: "highlight" | "underline", forceSeparate = false): boolean {
    const scroll = this.getScrollContainer();
    if (this.disposed || this.releasing || !this.docPath || !scroll.isConnected || this.pointerSelecting ||
      this.voicePlacing || this.penMode || this.lassoMode || this.assistiveMode === "block" ||
      this.reselectingTextAnnId || readerInputBlocked(scroll.ownerDocument)) return false;
    const selection = scroll.ownerDocument.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    const current = range && range.startContainer.isConnected && range.endContainer.isConnected &&
      scroll.contains(range.commonAncestorContainer);
    const refined = current ? this.refineSelectionRange(range) : null;
    const text = refined?.toString() ?? "";
    const target = refined && text.trim() ? this.resolveSelection(refined) : null;
    if (!target) {
      new Notice("请先在当前文档中选择文字");
      return false;
    }
    if (type !== "highlight" || this.lastAutomaticSelection?.target !== JSON.stringify(target) ||
      this.lastAutomaticSelection.text !== text ||
      !this.cache.some(ann => ann.id === this.lastAutomaticSelection?.annotationId)) {
      this.commitAnnotation(target, type, this.color, text, { skipNestedCloze: forceSeparate, showPopup: false });
    }
    this.selectionSession++;
    selection?.removeAllRanges();
    this.removePop();
    return true;
  }

  private selectedAnnotation(): Annotation | undefined {
    return this.selectedAnnId ? this.cache.find(ann => ann.id === this.selectedAnnId &&
      !this.isNotebookReference(ann) && this.isAnnotationVisible(ann)) : undefined;
  }

  deleteSelectedAnnotation(): boolean {
    const scroll = this.getScrollContainer();
    if (this.disposed || this.releasing || this.penMode || readerInputBlocked(scroll.ownerDocument)) return false;
    const annotation = this.selectedAnnotation();
    if (!annotation) return false;
    this.removePop();
    scroll.focus({ preventScroll: true });
    this.deleteAnn(annotation, true);
    return true;
  }

  private handleSelection(fromBlock = false): void {
    if (this.disposed || this.releasing || !this.docPath || this.voicePlacing || this.penMode || this.lassoMode || this.assistiveMode === "block" || !this.getScrollContainer().isConnected) return;
    if (!fromBlock && this.pointerSelecting) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      // 选区收起时不在此移除 pop：避免点击工具条按钮时因 selectionchange 误关，
      // pop 的关闭统一由 onDocMouseDown（点击 pop 之外）处理。
      return;
    }
    let range = sel.getRangeAt(0);
    if (!range.startContainer.isConnected || !range.endContainer.isConnected || !this.getScrollContainer().contains(range.commonAncestorContainer)) return;
    let selectedText = sel.toString();
    if (!fromBlock && this.lastSelectionDrag) {
      const drag = this.lastSelectionDrag;
      if (drag.committed && drag.committedRange) {
        const cr = drag.committedRange;
        if (
          cr.startContainer === range.startContainer &&
          cr.startOffset === range.startOffset &&
          cr.endContainer === range.endContainer &&
          cr.endOffset === range.endOffset
        ) {
          return;
        }
      }
      const fresh = Date.now() - drag.timestamp < 500;
      const sameSelection = !drag.selectionText || drag.selectionText === selectedText;
      if (!drag.committed && (!fresh || !sameSelection)) {
        this.lastSelectionDrag = null;
      } else if (!drag.committed && !drag.touchLongPress && !drag.crossedTextMark && isPointerMicroDrag(drag.start, drag.end, drag.detail)) {
        this.removePop();
        return;
      }
    }
    const drag = fromBlock ? null : this.lastSelectionDrag;
    const refined = this.refineSelectionRange(range, drag && drag.detail <= 1 && !drag.touchLongPress ? drag : undefined);
    if (refined !== range) {
      sel.removeAllRanges();
      if (refined.collapsed) { this.removePop(); return; }
      sel.addRange(refined);
      range = refined;
      selectedText = sel.toString();
      if (drag) drag.selectionText = selectedText;
      if (!selectedText.trim()) { this.removePop(); return; }
    }
    const rb = range.getBoundingClientRect();
    if (!fromBlock && (rb.width || rb.height) && !isValidSelectionRect(rb)) {
      this.removePop();
      return;
    }
    if (rb.width || rb.height) this.lastPoint = { x: rb.left + rb.width / 2, y: rb.bottom + 8 };
    const target = this.resolveSelection(range);
    if (!target) {
      this.removePop();
      return;
    }
    if (this.reselectingTextAnnId) {
      const ann = this.cache.find(item => item.id === this.reselectingTextAnnId);
      this.cancelSelectionEdit();
      sel.removeAllRanges();
      this.removePop();
      if (ann) this.applyTextReselect(ann, target, selectedText);
      return;
    }
    const targetKey = JSON.stringify(target), last = this.lastAutomaticSelection;
    if (!fromBlock && this.lastSelectionDrag?.committed) {
      if (this.lastSelectionDrag.committedRange?.targetKey === targetKey) {
        return;
      }
      this.lastSelectionDrag = null;
    }
    const meetsMinLength = meetsExcerptMinLength(selectedText, this.plugin.store.settings.autoExcerptMinChars);
    const skipNestedCloze = this.lastSelectionDrag?.shiftKey;
    if ((this.automaticTextExcerpt || this.editingClozeAnnId) && !fromBlock && this.tryNestedTextCloze(target, "highlight", selectedText, { skipNestedCloze })) {
      sel.removeAllRanges();
      this.removePop();
      return;
    }
    if (this.automaticTextExcerpt && !fromBlock && !this.pointerSelecting && (this.continuousExcerpt || meetsMinLength)) {
      const unchanged = last && last.revision === this.documentRevision && last.text === selectedText && last.target === targetKey && last.range.startContainer === range.startContainer && last.range.startOffset === range.startOffset && last.range.endContainer === range.endContainer && last.range.endOffset === range.endOffset && this.cache.some(ann => ann.id === last.annotationId);
      let committedAnnId = unchanged ? last.annotationId : this.highlightForSelection(target, selectedText)?.id;
      if (!committedAnnId) {
        const before = new Set(this.cache.map(ann => ann.id));
        const continuousCount = this.continuousExcerpt?.count;
        this.commitAnnotation(target, "highlight", this.color, selectedText, { skipNestedCloze: true });
        committedAnnId = this.cache.find(ann => !before.has(ann.id))?.id;
        const session = this.continuousExcerpt;
        if (!committedAnnId && session && session.count !== continuousCount) committedAnnId = session.annotationId;
      }
      if (committedAnnId) {
        this.lastAutomaticSelection = { range:range.cloneRange(), target:targetKey, text:selectedText, annotationId:committedAnnId, revision:this.documentRevision };
        if (this.lastSelectionDrag) {
          this.lastSelectionDrag.committed = true;
          this.lastSelectionDrag.committedRange = {
            startContainer: range.startContainer,
            startOffset: range.startOffset,
            endContainer: range.endContainer,
            endOffset: range.endOffset,
            targetKey,
          };
        }
        this.removePop();
        return;
      }
    }
    const selectionKey = {
      startContainer: range.startContainer,
      startOffset: range.startOffset,
      endContainer: range.endContainer,
      endOffset: range.endOffset,
      targetKey,
      revision: this.documentRevision,
      session: this.selectionSession,
    };
    if (
      this.popEl?.isConnected &&
      this.activePopSelection &&
      this.activePopSelection.startContainer === selectionKey.startContainer &&
      this.activePopSelection.startOffset === selectionKey.startOffset &&
      this.activePopSelection.endContainer === selectionKey.endContainer &&
      this.activePopSelection.endOffset === selectionKey.endOffset &&
      this.activePopSelection.targetKey === selectionKey.targetKey &&
      this.activePopSelection.revision === selectionKey.revision &&
      this.activePopSelection.session === selectionKey.session
    ) {
      return;
    }
    this.currentTarget = target;
    this.currentText = selectedText;
    this.showSelectionPop(range.cloneRange(), selectionKey);
  }

  protected selectionActions(target: SelTarget, text: string): { id?: string; label: string; run: () => void | Promise<void> }[] { return []; }

  private highlightForSelection(target: SelTarget, text: string): Annotation | undefined {
    const notebookId = this.getDocumentNotebookId();
    const geometry = target.kind === "pdf" ? JSON.stringify(target.pdfGeometry ?? [{ page: target.pageNum, rects: target.rects }]) : JSON.stringify(target.range);
    return this.cache.find(ann => {
      if (ann.type !== "highlight" || ann.text !== text || (ann.documentNotebookId ?? "default") !== notebookId) return false;
      return target.kind === "pdf"
        ? ann.docKind === "pdf" && ann.page === target.pageNum && JSON.stringify(ann.pdfGeometry ?? [{ page: ann.page, rects: ann.rects }]) === geometry
        : ann.docKind === "html" && JSON.stringify(ann.range) === geometry;
    });
  }
  protected correctSelectionText(_target:SelTarget,text:string):Promise<string> {return Promise.resolve(text);}

  private showSelectionPop(range: Range, selectionKey?: typeof this.activePopSelection): void {
    this.removePop();
    document.dispatchEvent(new Event("ms-reader-menu-opening"));
    const pop = el("div", { class: "ms-ann-pop" });
    let skipNestedCloze = false;
    pop.addEventListener("click", event => { skipNestedCloze = event.shiftKey; }, true);
    this.watchCompetingMenus();
    const revision = this.documentRevision, path = this.docPath, session = this.selectionSession, view = this.getScrollContainer();
    const selectionIsCurrent = () => range.startContainer.isConnected && range.endContainer.isConnected && view.contains(range.commonAncestorContainer) && !this.disposed && !this.releasing && !!path && path === this.docPath && revision === this.documentRevision && session === this.selectionSession && view.isConnected && view === this.getScrollContainer() && !this.voicePlacing && !this.penMode && !this.lassoMode && this.assistiveMode !== "block";
    const target = this.currentTarget ? structuredClone(this.currentTarget) : null, text = this.currentText;
    const close = () => { window.getSelection()?.removeAllRanges(); this.removePop(); };
    const actions: ContextAction[] = [{ id: "copy", label: "复制", icon: "copy", group: "clipboard",
      run: () => navigator.clipboard.writeText(text) }];
    for (const [type, label] of [["highlight", "高亮"], ["underline", "下划线"], ["strike", "删除线"], ["note", "批注"]] as const) {
      actions.push({ id: type, label, group: "excerpt", run: async () => {
        if (!target) return;
        if (selectionIsCurrent()) this.commitAnnotation(target, type, this.color, text, { skipNestedCloze });
      }});
    }
    actions.push({ id: "excerpt-card", label: "摘录卡", group: "excerpt", run: async () => {
      if (!target) return;
      if (selectionIsCurrent()) this.commitAnnotation(target, "highlight", this.color, text, { forceCard: true, showPopup: false, skipNestedCloze: true });
    }});
    const nestedCloze = target && this.plugin.store.settings.nestedTextCloze !== false &&
      !this.continuousExcerpt && !this.reselectingTextAnnId && !this.isRecallActive()
      ? this.findNestedTextCloze(target, text) : undefined;
    const alreadyClozed = nestedCloze?.parent.clozeSpans?.some(span =>
      span.start === nestedCloze.span.start && span.end === nestedCloze.span.end);
    const clozeLabel = nestedCloze ? (alreadyClozed ? "取消挖空" : "挖空") : "填空卡";
    actions.push({ id: "cloze-card", label: clozeLabel, group: "excerpt", run: () => {
      if (!target || !selectionIsCurrent()) return;
      if (!skipNestedCloze && nestedCloze && this.tryNestedTextCloze(target, "highlight", text)) return;
      const existing = this.highlightForSelection(target, text);
      if (existing) this.openAnnotationCloze(existing);
      else this.commitAnnotation(target, "highlight", this.color, text, { forceCard: true, showPopup: false, focusCloze: true, skipNestedCloze: true });
    }});
    actions.push({ id: "choose-excerpt-destination", label: "摘录到…", group: "excerpt", run: () => {
      if (!target || !selectionIsCurrent()) return;
      return this.pickDirectExcerptDestination(destination => {
        if (selectionIsCurrent()) this.commitAnnotation(target, "highlight", this.color, text, {
          forceCard: true, showPopup: false, excerptDestination: destination, skipNestedCloze: true,
        });
      });
    }});
    if (target) actions.push(...this.selectionActions(target, text).map((action, index) => ({
      ...action, id: action.id ?? `document-${index}`, group: "document",
    })));
    for (const color of this.plugin.store.getEffectiveSceneSettings().colors.slice(0, 4)) {
      actions.push({ id: "color:" + color, label: "摘录颜色 " + color, color, group: "color", run: async () => {
        if (!target) return;
        if (selectionIsCurrent()) this.commitAnnotation(target, "highlight", color, text, { skipNestedCloze });
      }});
    }
    if(target&&this.plugin.store.settings.ocrSelectionCorrection)actions.push({id:"ocr-highlight",label:"识别选区并高亮",group:"excerpt",run:async()=>{const corrected=await this.correctSelectionText(target,text);if(selectionIsCurrent())this.commitAnnotation(target,"highlight",this.color,corrected);}});
    actions.push({ id: "ask", label: "向 AI 提问", icon: "message-circle", group: "research", run: async () => {
      const workspace = this.plugin.studyWorkspace ?? await this.plugin.openStudyWorkspace();
      if (selectionIsCurrent()) workspace.showAiContext({ text, label: "文档选区", docPath: path ?? undefined });
    }}, { id: "research", label: "研究", icon: "search", group: "research", run: async () => {
      const workspace = this.plugin.studyWorkspace ?? await this.plugin.openStudyWorkspace();
      if (selectionIsCurrent()) workspace.showResearchText(text);
    }});
    const pdfReader = this.plugin.activeReader as { getPdfPageEdits?: () => unknown; translateSelectionIntoPage?: (input: { text: string; language: string; sourceAnnId?: string }) => Promise<unknown> } | null;
    if (pdfReader?.getPdfPageEdits?.() && typeof pdfReader.translateSelectionIntoPage === "function") actions.push({ id: "translate", label: "翻译", icon: "languages", group: "more", run: async () => {
      if (!selectionIsCurrent()) return;
      const language = this.plugin.store.settings.translationTargetLanguage ?? "简体中文";
      try {
        new Notice(`正在翻译为${language}…`);
        await pdfReader.translateSelectionIntoPage!({ text, language, sourceAnnId: target?.kind === "pdf" ? undefined : undefined });
        new Notice("译文已插入当前页，可双击编辑");
      } catch (error) { new Notice("翻译失败：" + String((error as Error).message ?? error), 10000); }
    }});
    actions.push({ id: "speech", label: "朗读", icon: "volume-2", group: "more", run: () => {
      this.closeSelectionSpeech?.();
      this.closeSelectionSpeech = openExtendSpeech(this.getScrollContainer(), text, "选区朗读");
    }});
    const scene = this.plugin.store.getEffectiveSceneSettings();
    renderContextActionMenu(pop, actions, {
      renderIcon: setIcon,
      primaryIds: scene.textSelectionMenuActions ?? defaultSelectionToolbarActions(scene.colors),
      savePrimaryIds: ids => { this.plugin.store.setEffectiveSceneSettings({textSelectionMenuActions:ids}); },
      current: selectionIsCurrent, close, error: error => new Notice("操作失败：" + String(error)), layout: () => reposition(),
    });
    // Keep the captured target intact and prevent menu input from reaching the reader.
    pop.addEventListener("pointerdown", event => event.stopPropagation());
    pop.addEventListener("mousedown", event => { event.preventDefault(); event.stopPropagation(); });
    pop.addEventListener("mouseup", event => event.stopPropagation());
    pop.addEventListener("click", event => event.stopPropagation());
    document.body.append(pop);
    this.popEl = pop;
    this.activePopSelection = selectionKey ?? null;
    const boundary = view.closest<HTMLElement>(".ms-study-workspace") ?? view.closest<HTMLElement>(".ms-reader-root") ?? view;
    const reposition = () => {
      if (!selectionIsCurrent() || !boundary.isConnected) { this.removePop(); return; }
      const bounds = boundary.getBoundingClientRect();
      const left = Math.max(0, bounds.left), top = Math.max(0, bounds.top);
      const right = Math.min(window.innerWidth, bounds.right), bottom = Math.min(window.innerHeight, bounds.bottom);
      if (right <= left || bottom <= top) { this.removePop(); return; }
      pop.style.maxWidth = `${right - left}px`;
      pop.style.maxHeight = `${bottom - top}px`;
      pop.style.boxSizing = "border-box";
      pop.style.flexWrap = "wrap";
      pop.style.overflow = "auto";
      const anchor = range.getBoundingClientRect(), size = pop.getBoundingClientRect();
      const x = Math.max(left, Math.min(anchor.left + anchor.width / 2 - size.width / 2, right - size.width));
      const below = anchor.bottom + 8, above = anchor.top - size.height - 8;
      const y = Math.max(top, Math.min(below + size.height <= bottom ? below : above, bottom - size.height));
      pop.style.left = `${x}px`;
      pop.style.top = `${y}px`;
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); this.removePop();
    };
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    document.addEventListener("keydown", onEscape, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    observer?.observe(boundary);
    if (boundary !== view) observer?.observe(view);
    this.closeSelectionPop = () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("keydown", onEscape, true);
      observer?.disconnect();
    };
    reposition();
  }

  private snapshotContinuousSession(): ContinuousSessionSnapshot {
    return {
      key: this.continuousExcerptKey,
      state: this.continuousExcerpt ? { ...this.continuousExcerpt } : null,
    };
  }
  private restoreContinuousSession(snapshot: ContinuousSessionSnapshot): void {
    if (snapshot.state) this.continuousExcerpts.set(snapshot.key, { ...snapshot.state });
    else this.continuousExcerpts.delete(snapshot.key);
    this.continuousExcerptListener?.();
  }

  /** 构造标注 + 推入缓存 + 持久化 + 增量渲染 + 提示（子类 commitAnnotation 复用） */
  protected pushAnnotation(ann: Annotation, options?: CommitAnnotationOptions): void {
    if (ann.type === "pen") {
      const current = this.penRevisionIsCurrent();
      if (!current) return;
    }
    ann.documentNotebookId ??= this.activeNotebookId;
    this.prepareAnnotation(ann);
    const session = options?.focusCloze || options?.excerptDestination ? undefined : this.continuousExcerpt;
    const previous = session?.annotationId && ann.docKind === "pdf" && (ann.type === "highlight" || ann.type === "underline" || ann.type === "region")
      ? this.cache.find(item => item.id === session.annotationId) : undefined;
    if (previous && session) {
      const beforeSession = this.snapshotContinuousSession();
      const annBefore = structuredClone(previous);
      const card = session.cardId ? this.plugin.store.getCard(session.cardId) : undefined;
      const cardBefore = card ? structuredClone(card) : undefined;
      const geometry = [...(previous.pdfGeometry?.length ? previous.pdfGeometry : [{ page: previous.page, rects: previous.rects }])];
      for (const part of ann.pdfGeometry?.length ? ann.pdfGeometry : [{ page: ann.page, rects: ann.rects }]) {
        const existing = geometry.find(item => item.page === part.page);
        if (existing) existing.rects = [...existing.rects, ...part.rects];
        else geometry.push({ page: part.page, rects: [...part.rects] });
      }
      previous.pdfGeometry = geometry;
      previous.rects = geometry.find(item => item.page === previous.page)?.rects ?? previous.rects;
      previous.text = [previous.text, ann.text].filter(Boolean).join("\n\n");
      previous.images = [...new Set([...(previous.images ?? (previous.image ? [previous.image] : [])), ...(ann.image ? [ann.image] : []), ...(ann.images ?? [])])];
      if (card) {
        const sources = card.sources?.length ? card.sources : [{ docPath:card.docPath, anchorAnnId:card.anchorAnnId, page:card.page, text:card.front, image:card.image }];
        const source = { docPath:ann.docPath, documentNotebookId:ann.documentNotebookId, anchorAnnId:previous.id, page:ann.page, text:ann.text, image:ann.image };
        const update = () => {
          this.plugin.store.updateCard(card.id, { sources:[...sources, source], front:[card.front, ann.text || (ann.type === "region" ? "[区域摘录]" : "")].filter(Boolean).join("\n\n"), images:previous.images });
        };
        if (typeof this.plugin.store.applyLinkedSilentMutation === "function") this.plugin.store.applyLinkedSilentMutation(update);
        else update();
        this.plugin.refreshSidebar();
      }
      this.persist();
      this.onAnnotationsChanged();
      session.count++;
      this.continuousExcerptListener?.();
      const afterSession = this.snapshotContinuousSession();
      const liveCardAfter = card ? this.plugin.store.getCard(card.id) : undefined;
      if (this.docPath) {
        this.recordEditChange({
          kind: "excerpt",
          mode: "append-continuous",
          sequence: ++this.editSequence,
          label: "追加连续摘录",
          docPath: this.docPath,
          docRevision: this.documentRevision,
          targetAnnId: previous.id,
          annBefore,
          annAfter: structuredClone(previous),
          cardId: card?.id,
          cardBefore,
          cardAfter: liveCardAfter ? structuredClone(liveCardAfter) : undefined,
          continuous: { before: beforeSession, after: afterSession },
        });
      }
      return;
    }
    const beforeSession = session ? this.snapshotContinuousSession() : undefined;
    measurePenCommit("applyMs", () => {
      this.cache.push(ann);
      if (ann.type === "pen" && ann.strokes?.length) this.recordPenChange([{ id: ann.id, before: [], after: ann.strokes }], [ann]);
      this.persist();
      if (ann.type === "pen") {
        if (this.penMode && this.penTool === "select") this.beginPenGesture();
        else this.penRevision = null;
      }
    });
    measurePenCommit("renderMs", () => {
      if (this.isAnnotationVisible(ann)) {
        this.renderOne(ann);
        if (ann.type !== "pen") this.syncOcclusionElements();
      } else this.syncOcclusionElements();
    });
    // 高亮/下划线后自动成卡（设置开启且尚未关联卡片时）
    const activeSession = session;
    if (activeSession && ann.docKind === "pdf" && (ann.type === "highlight" || ann.type === "underline" || ann.type === "region")) {
      activeSession.annotationId = ann.id;
      let card = activeSession.cardId ? this.plugin.store.getCard(activeSession.cardId) : undefined;
      if (!card) {
        const linkedCard = this.makeCard(ann, "excerpt", true, true);
        card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
        activeSession.cardId = card?.id;
        if (card) { activeSession.count++; this.continuousExcerptListener?.(); }
        const afterSession = this.snapshotContinuousSession();
        if (this.docPath && beforeSession) {
          this.recordEditChange({
            kind: "excerpt",
            mode: "create",
            sequence: ++this.editSequence,
            label: "添加" + this.typeLabel(ann.type),
            docPath: this.docPath,
            docRevision: this.documentRevision,
            annotation: structuredClone(ann),
            insertIndex: this.cache.indexOf(ann),
            linkedCard,
            continuous: { before: beforeSession, after: afterSession },
          });
        }
      } else {
        new Notice("已添加" + this.typeLabel(ann.type));
        const cardBefore = structuredClone(card);
        const sources = card.sources?.length ? card.sources : [{ docPath:card.docPath, anchorAnnId:card.anchorAnnId, page:card.page, text:card.front, image:card.image }];
        const source = { docPath:ann.docPath, documentNotebookId:ann.documentNotebookId, anchorAnnId:ann.id, page:ann.page, text:ann.text, image:ann.image };
        const update = () => {
          this.plugin.store.updateCard(card!.id, { sources:[...sources, source], front:[card!.front, ann.text || (ann.type === "region" ? "[区域摘录]" : "")].filter(Boolean).join("\n\n"), images:[...new Set([...(card!.images ?? (card!.image ? [card!.image] : [])), ...(ann.image ? [ann.image] : [])])] });
        };
        if (typeof this.plugin.store.applyLinkedSilentMutation === "function") this.plugin.store.applyLinkedSilentMutation(update);
        else update();
        ann.cardId = card.id; this.persist(); this.plugin.refreshSidebar();
        activeSession.count++; this.continuousExcerptListener?.();
        const afterSession = this.snapshotContinuousSession();
        const liveCardAfter = this.plugin.store.getCard(card.id);
        if (this.docPath && beforeSession) {
          this.recordEditChange({
            kind: "excerpt",
            mode: "append-continuous",
            sequence: ++this.editSequence,
            label: "追加连续摘录",
            docPath: this.docPath,
            docRevision: this.documentRevision,
            targetAnnId: ann.id,
            annBefore: structuredClone(ann),
            annAfter: structuredClone(ann),
            createdAnn: { annotation: structuredClone(ann), insertIndex: this.cache.indexOf(ann) },
            cardId: card.id,
            cardBefore,
            cardAfter: liveCardAfter ? structuredClone(liveCardAfter) : undefined,
            continuous: { before: beforeSession, after: afterSession },
          });
        }
      }
      return;
    }
    let linkedCard: LinkedCardCreationRecord | undefined;
    const forceCard = options?.forceCard === true;
    if (
      (ann.type === "highlight" || ann.type === "underline") &&
      !ann.cardId &&
      (forceCard || (
        this.plugin.store.settings.autoCardOnHighlight &&
        meetsExcerptMinLength(ann.text ?? "", this.plugin.store.settings.autoExcerptMinChars)
      ))
    ) {
      linkedCard = this.makeCard(ann, options?.focusCloze ? "flashcard" : "excerpt", true, true, options?.excerptDestination);
    }
    if (!linkedCard && !options?.suppressNotice && ann.type !== "pen") new Notice("已添加" + this.typeLabel(ann.type));
    if (
      this.docPath &&
      !ann.overlay &&
      (ann.type === "highlight" || ann.type === "underline" || ann.type === "strike" || ann.type === "note")
    ) {
      this.recordEditChange({
        kind: "excerpt",
        mode: "create",
        sequence: ++this.editSequence,
        label: "添加" + this.typeLabel(ann.type),
        docPath: this.docPath,
        docRevision: this.documentRevision,
        annotation: structuredClone(ann),
        insertIndex: this.cache.indexOf(ann),
        linkedCard,
      });
    }
    if (options?.focusCloze && ann.cardId) this.openClozeCard(ann.cardId);
  }

  protected showExcerptMenu(ann: Annotation): void {
    if (this.continuousExcerpt || this.plugin.store.getEffectiveSceneSettings().excerptPopup !== true) return;
    const revision = this.documentRevision;
    queueMicrotask(() => {
      if (revision !== this.documentRevision || this.disposed || this.releasing || !this.cache.includes(ann)) return;
      this.onAnnClick(ann, new MouseEvent("click", { clientX:this.lastPoint.x, clientY:this.lastPoint.y }), {
        syncDocumentSelection: false, showSideNote: false,
      });
    });
  }
  // ===== Independent text/image overlays =====
  beginTextAnnotation(): void {
    if (!this.docPath || this.disposed || this.releasing) return;
    this.setBlockSelectionMode(false);this.setRegionMode(false);this.setHandwritingMode("off");
    this.overlayPlacement = { kind: "text" }; this.getScrollContainer().classList.add("ms-overlay-placement");
    window.getSelection()?.removeAllRanges(); new Notice("点击文档放置文字批注；Esc 取消");
  }
  private requestOverlayImage(replacement: string | null = null): void {
    if (!this.docPath || this.disposed || this.releasing) return;
    this.overlayImageReplacement = replacement; this.overlayImageInput?.click();
  }
  async insertImageAnnotation(file: File, replacement: string | null = null): Promise<void> {
    if (!this.docPath || this.disposed || this.releasing) return;
    const revision = this.documentRevision, layer = this.getInkLayers().active;
    try {
      const asset = await loadOverlayImage(file);
      if (revision !== this.documentRevision || layer !== this.getInkLayers().active || this.disposed || this.releasing) return;
      if (replacement) { this.commitOverlayUpdate(replacement, { image: asset.image }); return; }
      this.setBlockSelectionMode(false);this.setRegionMode(false);this.setHandwritingMode("off");
      this.overlayPlacement = { kind: "image", ...asset }; this.getScrollContainer().classList.add("ms-overlay-placement");
      new Notice("图片已读取，点击文档放置；Esc 取消");
    } catch (error) { if (revision === this.documentRevision && !this.disposed) new Notice(String(error)); }
  }
  private cancelOverlayPlacement(): void { this.overlayPlacement = null; this.getScrollContainer().classList.remove("ms-overlay-placement"); }
  private onOverlayPlacementKey = (event: KeyboardEvent): void => {
    if(event.key==="Escape"&&this.pendingMedia){this.pendingMedia=null;this.voicePlacing=false;this.getScrollContainer().removeEventListener("click",this.onVoicePlaceClick,true);return;} if (this.overlayPlacement && event.key === "Escape") { event.preventDefault(); this.cancelOverlayPlacement(); } };
  private onOverlayPlace = (event: MouseEvent): void => {
    const pending = this.overlayPlacement;
    if (!pending || !this.docPath || this.disposed || this.releasing) return;
    if(pending.kind==="text"&&this.placeTextInExtend(event)){event.preventDefault();event.stopImmediatePropagation();this.cancelOverlayPlacement();this.removePop();return;}
    const width = 220, height = pending.kind === "text" ? 90 : Math.min(280, width * (pending.height ?? 1) / (pending.width ?? 1));
    const surface = this.resolveOverlaySurface(event, width, height); if (!surface) return;
    const projection = surface.geometry(surface.box); if (!projection) return;
    event.preventDefault(); event.stopImmediatePropagation(); this.cancelOverlayPlacement(); this.removePop();
    const { box, ...geometry } = projection;
    const ann: Annotation = { id: uid("ann"), docPath: this.docPath, ...geometry, type: "note", text: pending.kind === "text" ? "输入文字" : "", color: "#111111",
      image: pending.image, overlay: { kind: pending.kind, ...(box ? {box} : {}), fontSize: 16, background: "transparent" },
      inkLayerId: this.getInkLayers().active, documentNotebookId: this.activeNotebookId, createdAt: todayStr() };
    this.pushAnnotation(ann);
    const before = this.cloneAnnotation(ann); before.overlay!.deleted = true; this.recordOverlayChange(before, ann);
    if (pending.kind === "text") this.editFreeOverlay(ann.id);
  };
  protected renderFreeOverlay(ann: Annotation, surface: OverlaySurface): HTMLElement {
    const readonly = this.isNotebookReference(ann) || this.isInkReference(ann);
    const orphan = isInkLayerBound(ann) && isOrphanInkLayer(ann, this.getInkLayersForNotebook(annotationNotebook(ann)));
    const rendered = createFreeOverlay(ann, surface, { readonly, orphan, imageSource: ann.image ? imageUrl(this.plugin, ann.image) : undefined,
      rotate:angle=>{const current=this.editableOverlay(ann.id);if(current)this.commitOverlayUpdate(ann.id,{overlay:{...current.overlay!,rotation:angle}});},
      toggleBind:()=>{const current=this.editableOverlay(ann.id);if(current)this.setOverlayBindToInkLayer(ann.id,current.bindToInkLayer===false);},
      commit: box => {
        const geometry = surface.geometry(box); if (!geometry) return;
        const { box: normalized, ...patch } = geometry;
        const current = this.cache.find(item => item.id === ann.id); if (!current?.overlay) return;
        this.commitOverlayUpdate(ann.id, { ...patch, overlay: { ...current.overlay, ...(normalized ? {box: normalized} : {}) } });
      }, crop: () => this.cropFreeImage(ann.id), edit: () => this.editFreeOverlay(ann.id), remove: () => this.deleteFreeOverlay(ann.id), undo: () => this.undoOverlayChange(), redo: () => this.redoOverlayChange(), card: () => { const current = this.editableOverlay(ann.id); if (current) this.makeCard(current,"excerpt"); } });
    rendered.element.classList.toggle("ms-ink-reference", readonly);
    rendered.element.style.opacity = String(inkLayerOpacity(readonly));
    this.markReferenceElement(rendered.element, readonly, this.referenceKindFor(ann, rendered.element));
    this.syncReferenceOpacityToken();
    this.overlayElements.set(rendered.element, rendered.dispose); return rendered.element;
  }
  setOverlayBindToInkLayer(id: string, bound: boolean): void {
    const ann = this.editableOverlay(id); if (!ann) return;
    const state = this.getInkLayers();
    const inkLayerId = bound
      ? (ann.inkLayerId && state.layers.some(layer => layer.id === ann.inkLayerId) ? ann.inkLayerId : state.active)
      : ann.inkLayerId;
    this.commitOverlayUpdate(id, { bindToInkLayer: bound, ...(inkLayerId !== undefined ? { inkLayerId } : {}) });
  }
  protected detachAnnotationElement(element: HTMLElement): void {
    const dispose = this.overlayElements.get(element); if (dispose) { this.overlayElements.delete(element); dispose(); } else element.remove();
  }
  protected disposeOverlayElements(): void { for (const dispose of this.overlayElements.values()) dispose(); this.overlayElements.clear(); }
  private editableOverlay(id: string): Annotation | null {
    const ann = this.cache.find(item => item.id === id);
    return ann?.overlay && !ann.overlay.deleted && !this.isNotebookReference(ann) && !this.isInkReference(ann) && !this.disposed && !this.releasing ? ann : null;
  }
  private cloneAnnotation(ann: Annotation): Annotation { return JSON.parse(JSON.stringify(ann)); }
  private overlayFingerprint(ann: Annotation): string { return JSON.stringify([ann.text,ann.image,ann.color,ann.page,ann.rects,ann.pdfGeometry,ann.pdfCoordinateSpace,ann.overlay,ann.inkLayerId,ann.bindToInkLayer,ann.documentNotebookId,ann.pdfReferencePages]); }
  protected getOverlayBoxMetrics(_ann: Annotation): { left: number; top: number; width: number; height: number; containerWidth: number; containerHeight: number } | null { return null; }
  protected projectInkForHost(_ann: Annotation, strokes: Stroke[][]): Stroke[][] { return strokes; }
  protected unprojectInkForHost(_ann: Annotation, strokes: Stroke[][]): Stroke[][] { return strokes; }
  protected findHostOverlayForStrokes(page: number, projectedStrokes: Stroke[][], layerId: string, notebookId: string): Annotation | undefined {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const stroke of projectedStrokes) for (const point of stroke) {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
    }
    if (!Number.isFinite(minX)) return undefined;
    const state = this.getInkLayers();
    const candidates = this.cache.filter(ann =>
      !!ann.overlay && !ann.overlay.deleted && isInkLayerBound(ann) && !isOrphanInkLayer(ann, state) &&
      annotationNotebook(ann) === notebookId && annotationInkLayer(ann, state) === layerId &&
      ann.page === page
    );
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = candidates[i], metrics = this.getOverlayBoxMetrics(candidate);
      if (!metrics || metrics.containerWidth <= 0 || metrics.containerHeight <= 0) continue;
      const padX = 2 / metrics.containerWidth, padY = 2 / metrics.containerHeight;
      const left = metrics.left / metrics.containerWidth - padX, top = metrics.top / metrics.containerHeight - padY;
      const right = (metrics.left + metrics.width) / metrics.containerWidth + padX, bottom = (metrics.top + metrics.height) / metrics.containerHeight + padY;
      if (minX >= left && maxX <= right && minY >= top && maxY <= bottom) return candidate;
    }
    return undefined;
  }
  protected isStrokesInsideHost(ann: Annotation, projectedStrokes: Stroke[][]): boolean {
    if (!ann.hostAnnotationId) return false;
    const host = this.cache.find(item => item.id === ann.hostAnnotationId && !!item.overlay && !item.overlay.deleted && annotationNotebook(item) === annotationNotebook(ann));
    if (!host) return false;
    const metrics = this.getOverlayBoxMetrics(host);
    if (!metrics || metrics.containerWidth <= 0 || metrics.containerHeight <= 0) return true;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const stroke of projectedStrokes) for (const point of stroke) {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
    }
    if (!Number.isFinite(minX)) return true;
    const padX = 2 / metrics.containerWidth, padY = 2 / metrics.containerHeight;
    const left = metrics.left / metrics.containerWidth - padX, top = metrics.top / metrics.containerHeight - padY;
    const right = (metrics.left + metrics.width) / metrics.containerWidth + padX, bottom = (metrics.top + metrics.height) / metrics.containerHeight + padY;
    return minX >= left && maxX <= right && minY >= top && maxY <= bottom;
  }
  bindInkToHost(penId: string, hostId?: string): boolean {
    if (!this.docPath || this.disposed || this.releasing) return false;
    const pen = this.cache.find(item => item.id === penId && item.type === "pen");
    if (!pen) return false;
    if (hostId !== undefined) {
      const host = this.cache.find(item => item.id === hostId && !!item.overlay && !item.overlay.deleted && isInkLayerBound(item) && annotationNotebook(item) === annotationNotebook(pen));
      if (!host) return false;
      // Normalize pen inkLayerId to the host's effective layer within the host's own notebook context.
      const hostState = this.getInkLayersForNotebook(annotationNotebook(host));
      if (isOrphanInkLayer(host, hostState)) return false;
      const hostLayer = annotationInkLayer(host, hostState);
      if (pen.hostAnnotationId === host.id && pen.inkLayerId === hostLayer && pen.bindToInkLayer !== false) return true;
      const change: ReaderPenChange = {
        id: pen.id,
        before: cloneStrokes(pen.strokes ?? []),
        after: cloneStrokes(pen.strokes ?? []),
        hostBinding: { before: pen.hostAnnotationId, after: host.id },
        hostMeta: { beforeLayer: pen.inkLayerId, afterLayer: hostLayer, beforeBind: pen.bindToInkLayer, afterBind: pen.bindToInkLayer === false ? undefined : pen.bindToInkLayer },
      };
      pen.hostBindingId = uid("bind");
      if (!this.applyPenChanges([change], false, true)) return false;
      this.recordPenChange([change]);
      return true;
    } else {
      if (pen.hostAnnotationId === undefined) return true;
      const change: ReaderPenChange = {
        id: pen.id,
        before: cloneStrokes(pen.strokes ?? []),
        after: cloneStrokes(pen.strokes ?? []),
        hostBinding: { before: pen.hostAnnotationId, after: undefined },
      };
      if (!this.applyPenChanges([change], false, true)) return false;
      this.recordPenChange([change]);
      return true;
    }
  }
  protected unbindInkAnnotations(penIds: string[]): void {
    if (!this.docPath || this.disposed || this.releasing || !penIds.length) return;
    const current = this.penRevisionIsCurrent();
    if (!current) return;
    const changes: ReaderPenChange[] = [];
    for (const id of penIds) {
      const pen = this.cache.find(item => item.id === id && item.type === "pen" && item.hostAnnotationId !== undefined);
      if (!pen) continue;
      changes.push({
        id: pen.id,
        before: cloneStrokes(pen.strokes ?? []),
        after: cloneStrokes(pen.strokes ?? []),
        hostBinding: { before: pen.hostAnnotationId, after: undefined },
      });
    }
    if (!changes.length) {
      if (this.penMode && this.penTool === "select") this.beginPenGesture();
      else this.penRevision = null;
      return;
    }
    if (!this.applyPenChanges(changes, false, true)) return;
    this.recordPenChange(changes);
    if (this.penMode && this.penTool === "select") this.beginPenGesture();
    else this.penRevision = null;
  }
  protected pushPastedPenAnnotations(annotations: Annotation[]): void {
    if (!this.docPath || this.disposed || this.releasing || !annotations.length) return;
    const current = this.penRevisionIsCurrent();
    if (!current) return;
    for (const ann of annotations) {
      ann.documentNotebookId ??= this.activeNotebookId;
      this.prepareAnnotation(ann);
    }
    const changes: ReaderPenChange[] = [];
    for (const ann of annotations) {
      this.cache.push(ann);
      changes.push({ id: ann.id, before: [], after: ann.strokes ?? [] });
    }
    this.recordPenChange(changes, annotations);
    this.persist();
    this.onAnnotationsChanged();
    if (this.penMode && this.penTool === "select") this.beginPenGesture();
    else this.penRevision = null;
  }
  private getBoundPenAnnotations(hostId: string, notebookId = this.activeNotebookId): Annotation[] {
    return this.cache.filter(item => item.type === "pen" && item.bindToInkLayer !== false && item.hostAnnotationId === hostId && annotationNotebook(item) === notebookId);
  }
  private transformBoundInk(pen: Annotation, beforeHost: Annotation, afterHost: Annotation): { strokes: Stroke[][]; inkWidth?: number } | null {
    const beforeM = this.getOverlayBoxMetrics(beforeHost), afterM = this.getOverlayBoxMetrics(afterHost);
    if (!beforeM || !afterM || beforeM.width <= 0 || beforeM.height <= 0 || afterM.width <= 0 || afterM.height <= 0 ||
      beforeM.containerWidth <= 0 || beforeM.containerHeight <= 0 || afterM.containerWidth <= 0 || afterM.containerHeight <= 0) return null;
    const beforeRot = beforeHost.overlay?.rotation ?? 0, afterRot = afterHost.overlay?.rotation ?? 0;
    const bx = beforeM.left / beforeM.containerWidth, by = beforeM.top / beforeM.containerHeight, bw = beforeM.width / beforeM.containerWidth, bh = beforeM.height / beforeM.containerHeight;
    const ax = afterM.left / afterM.containerWidth, ay = afterM.top / afterM.containerHeight, aw = afterM.width / afterM.containerWidth, ah = afterM.height / afterM.containerHeight;
    if (bx === ax && by === ay && bw === aw && bh === ah && beforeRot === afterRot) return null;
    const projected = this.projectInkForHost(pen, pen.strokes ?? []);
    const sx = afterM.width / beforeM.width, sy = afterM.height / beforeM.height;
    let transformed: Stroke[][];
    if (beforeRot === 0 && afterRot === 0) {
      transformed = projected.map(stroke => stroke.map(point => ({
        ...point,
        x: ax + ((point.x - bx) / bw) * aw,
        y: ay + ((point.y - by) / bh) * ah,
      })));
    } else {
      const bcx = beforeM.left + beforeM.width / 2, bcy = beforeM.top + beforeM.height / 2;
      const acx = afterM.left + afterM.width / 2, acy = afterM.top + afterM.height / 2;
      const bRad = -beforeRot * Math.PI / 180, bCos = Math.cos(bRad), bSin = Math.sin(bRad);
      const aRad = afterRot * Math.PI / 180, aCos = Math.cos(aRad), aSin = Math.sin(aRad);
      transformed = projected.map(stroke => stroke.map(point => {
        const dx = point.x * beforeM.containerWidth - bcx, dy = point.y * beforeM.containerHeight - bcy;
        const lx = (dx * bCos - dy * bSin) * sx, ly = (dx * bSin + dy * bCos) * sy;
        return {
          ...point,
          x: (acx + lx * aCos - ly * aSin) / afterM.containerWidth,
          y: (acy + lx * aSin + ly * aCos) / afterM.containerHeight,
        };
      }));
    }
    const widthScale = Math.sqrt(sx * sy);
    const nextWidth = Math.abs(widthScale - 1) > 1e-9
      ? (pen.inkWidth ?? (pen.inkBrush === "highlight" ? 16 : 3)) * widthScale
      : pen.inkWidth;
    return { strokes: this.unprojectInkForHost(pen, transformed), inkWidth: nextWidth };
  }
  private recordOverlayChange(before: Annotation, after: Annotation, boundInk?: BoundInkChange[]): void {
    this.recordEditChange({ kind: "overlay", sequence: ++this.editSequence, label: after.overlay?.kind === "image" ? "图片批注" : "自由文字批注", before: this.cloneAnnotation(before), after: this.cloneAnnotation(after), ...(boundInk?.length ? { boundInk } : {}) });
  }
  private commitOverlayUpdate(id: string, patch: Partial<Annotation>): void {
    const ann = this.editableOverlay(id); if (!ann) return;
    const before = this.cloneAnnotation(ann); Object.assign(ann, patch); this.prepareAnnotation(ann, "page" in patch || "pdfGeometry" in patch);
    if (this.overlayFingerprint(before) === this.overlayFingerprint(ann)) return;
    const boundInk: BoundInkChange[] = [];
    const boundPens = this.getBoundPenAnnotations(ann.id, annotationNotebook(ann));
    if (!before.overlay?.deleted && ann.overlay?.deleted) {
      for (const pen of boundPens) {
        if (!pen.strokes?.length) continue;
        const prev = cloneStrokes(pen.strokes);
        pen.strokes = [];
        boundInk.push({ id: pen.id, hostId: ann.id, before: prev, after: [], beforeWidth: pen.inkWidth, afterWidth: pen.inkWidth });
      }
    } else if (!ann.overlay?.deleted && boundPens.length) {
      for (const pen of boundPens) {
        if (!pen.strokes?.length) continue;
        const next = this.transformBoundInk(pen, before, ann);
        if (!next) continue;
        const prev = cloneStrokes(pen.strokes), prevWidth = pen.inkWidth;
        pen.strokes = next.strokes;
        if (next.inkWidth !== undefined) pen.inkWidth = next.inkWidth;
        boundInk.push({ id: pen.id, hostId: ann.id, before: prev, after: cloneStrokes(next.strokes), beforeWidth: prevWidth, afterWidth: pen.inkWidth });
      }
    }
    this.recordOverlayChange(before, ann, boundInk); this.persist(); this.onAnnotationsChanged();
  }
  deleteFreeOverlay(id: string): void { const ann = this.editableOverlay(id); if (ann) this.commitOverlayUpdate(id, { overlay: { ...ann.overlay!, deleted: true } }); }
  private cropFreeImage(id:string):void {
    const ann=this.editableOverlay(id);if(!ann?.image||ann.overlay?.kind!=="image")return;
    const surface=this.getOverlaySurface(ann);if(!surface)return;
    this.closeOverlayEditor?.();const baseline=this.cloneAnnotation(ann),revision=this.documentRevision;
    const parent=surface.parent,width=parent.clientWidth,height=parent.clientHeight,box=surface.box;
    this.closeOverlayEditor=openExtendImageCrop({id,src:imageUrl(this.plugin,ann.image),x:box.left/width,y:box.top/height,w:box.width/width,h:box.height/height},parent,async patch=>{
      const current=this.editableOverlay(id);
      if(revision!==this.documentRevision||!current||this.overlayFingerprint(current)!==this.overlayFingerprint(baseline))throw new Error("图片已在其他视图修改或文档已切换");
      const geometry=surface.geometry({...box,width:(patch.w??box.width/width)*width,height:(patch.h??box.height/height)*height});if(!geometry)throw new Error("图片目标位置无效");
      const {box:normalized,...coordinates}=geometry;
      this.commitOverlayUpdate(id,{...coordinates,image:patch.src??ann.image,overlay:{...current.overlay!,...(normalized?{box:normalized}:{})}});
    });
  }
  private editFreeOverlay(id: string): void {
    const ann = this.editableOverlay(id); if (!ann) return;
    if (ann.overlay!.kind === "image") { this.requestOverlayImage(id); return; }
    this.closeOverlayEditor?.(); const revision = this.documentRevision;
    const baseline = this.cloneAnnotation(ann), originalRuns = annotationTextRuns(baseline);
    let fontScale = this.getOverlaySurface(ann)?.fontScale ?? 1;
    this.closeOverlayEditor = openInlineTextEditor({ scroll: this.getScrollContainer(),
      anchor: () => [...this.overlayElements.keys()].find(element => element.dataset.annId === id && element.isConnected) ?? null,
      fontScale: () => fontScale = this.getOverlaySurface(ann)?.fontScale ?? fontScale,
      draft: { text: ann.text, runs: annotationTextRuns(ann), fontSize: ann.overlay!.fontSize ?? 16, color: ann.color, background: ann.overlay!.background ?? "transparent" },
      save: draft => {
        this.closeOverlayEditor = null;
        if (revision !== this.documentRevision) return;
        if (draft.text === baseline.text && JSON.stringify(draft.runs) === JSON.stringify(originalRuns) && draft.background === (baseline.overlay!.background ?? "transparent")) return;
        const current = this.cache.find(item => item.id === id);
        const patch = { text: draft.text, color: draft.color, overlay: { ...baseline.overlay!, fontSize: draft.fontSize, fontFamily: draft.runs?.[0]?.style.fontFamily, textRuns: draft.runs, background: draft.background } };
        if (!current || current.overlay?.deleted || this.overlayFingerprint(current) !== this.overlayFingerprint(baseline)) {
          // A stale draft is retained as an independent note, never written over a newer edit.
          const copy = { ...baseline, ...patch, id: uid("ann"), docPath: this.docPath!, inkLayerId: this.getInkLayers().active, documentNotebookId: this.activeNotebookId };
          delete copy.cardId; delete copy.overlay.deleted;
          this.pushAnnotation(copy); const before = this.cloneAnnotation(copy); before.overlay!.deleted = true; this.recordOverlayChange(before, copy);
          new Notice("原批注已在其他视图修改，当前文字草稿已另存为一条独立批注"); return;
        }
        // A scope change may already have changed the active-layer metadata. This draft
        // still belongs to the original annotation and can finish before the scope redraw.
        const before = this.cloneAnnotation(current); Object.assign(current, patch); this.prepareAnnotation(current, false);
        this.recordOverlayChange(before, current); this.persist(); this.onAnnotationsChanged();
      } });
  }

  undoOverlayChange(): void { this.applyEditHistory(false,"overlay"); }
  redoOverlayChange(): void { this.applyEditHistory(true,"overlay"); }
  private applyOverlayChange(change: Extract<ReaderEditChange,{kind:"overlay"}>, redo: boolean): boolean {
    const current = this.cache.find(ann => ann.id === change.after.id), expected = redo ? change.before : change.after, desired = redo ? change.after : change.before;
    // Only apply boundInk entries whose pen is still bound to the recorded hostId; rebound/unbound pens are skipped.
    const applicableBound = (change.boundInk ?? [])
      .map(item => ({ item, pen: this.cache.find(ann => ann.id === item.id) }))
      .filter(({ item, pen }) => !!pen && pen.type === "pen" && pen.hostAnnotationId === item.hostId);
    const boundStale = applicableBound.some(({ item, pen }) =>
      !sameStrokes(pen!.strokes ?? [], redo ? item.before : item.after) ||
      pen!.inkWidth !== (redo ? item.beforeWidth : item.afterWidth));
    if (!current || this.overlayFingerprint(current) !== this.overlayFingerprint(expected) || boundStale) { this.clearEditHistory(); new Notice("批注已在其他视图修改，已清除此视图的阅读编辑撤销记录"); return false; }
    const saved = this.cloneAnnotation(desired);
    for (const key of ["text","image","color","page","rects","pdfGeometry","pdfCoordinateSpace","overlay","inkLayerId","bindToInkLayer","pdfReferencePages"] as const) {
      if (key in saved) (current as any)[key] = saved[key]; else delete (current as any)[key];
    }
    for (const { item, pen } of applicableBound) {
      pen!.strokes = cloneStrokes(redo ? item.after : item.before);
      const targetWidth = redo ? item.afterWidth : item.beforeWidth;
      if (targetWidth === undefined) delete pen!.inkWidth; else pen!.inkWidth = targetWidth;
    }
    this.persist(); this.onAnnotationsChanged(); return true;
  }
  private syncOverlayButtons(): void { if (this.overlayUndoButton) this.overlayUndoButton.disabled = this.applyingEditHistory || !this.editUndo.some(change=>change.kind==="overlay"); if (this.overlayRedoButton) this.overlayRedoButton.disabled = this.applyingEditHistory || !this.editRedo.some(change=>change.kind==="overlay"); }

  getEditHistoryState(): ReaderEditHistoryState {
    return { canUndo: !this.applyingEditHistory && this.editUndo.length > 0, canRedo: !this.applyingEditHistory && this.editRedo.length > 0,
      undoLabel: this.editUndo[this.editUndo.length-1]?.label, redoLabel: this.editRedo[this.editRedo.length-1]?.label };
  }
  subscribeEditHistory(listener: (state: ReaderEditHistoryState) => void): () => void {
    if (this.disposed) return () => {};
    this.editHistoryListeners.add(listener); listener(this.getEditHistoryState());
    return () => this.editHistoryListeners.delete(listener);
  }
  undoLastEdit(): void | Promise<void> { return this.applyEditHistory(false); }
  redoLastEdit(): void | Promise<void> { return this.applyEditHistory(true); }
  recordDocumentEdit(label: string, apply: (redo: boolean) => Promise<void>): void {
    if (this.disposed || this.releasing || !this.docPath) return;
    this.recordEditChange({ kind: "document", sequence: ++this.editSequence, label, apply });
  }
  private recordEditChange(change: ReaderEditChange): void {
    if (!this.editUndo || !this.editHistorySizes) return;
    this.editUndo.push(change);
    if (change.kind === "pen") {
      const encoder = new TextEncoder();
      const bytes = change.changes.reduce((total, item) => {
        const creation = item.creation?.annotation;
        const metadata = creation ? { ...creation, strokes: undefined } : undefined;
        return total + strokesHistoryBytes(item.before) + strokesHistoryBytes(item.after)
          + (creation?.strokes ? strokesHistoryBytes(creation.strokes) : 0)
          + encoder.encode(JSON.stringify([item.id, metadata])).byteLength + 512;
      }, 1024);
      this.editHistorySizes.set(change, bytes);
    } else if (change.kind === "overlay") {
      const { strokes: beforeStrokes, ...before } = change.before, { strokes: afterStrokes, ...after } = change.after;
      const boundBytes = (change.boundInk ?? []).reduce((total, item) => total + strokesHistoryBytes(item.before) + strokesHistoryBytes(item.after) + 128, 0);
      const bytes = new TextEncoder().encode(JSON.stringify({ ...change, before, after, boundInk: undefined })).byteLength
        + (beforeStrokes ? strokesHistoryBytes(beforeStrokes) : 0) + (afterStrokes ? strokesHistoryBytes(afterStrokes) : 0) + boundBytes;
      this.editHistorySizes.set(change, bytes);
    } else this.editHistorySizes.set(change, new TextEncoder().encode(JSON.stringify(change)).byteLength);
    // Retain the existing forty-operation allowance for each independent tool family.
    if (this.editUndo.filter(entry=>entry.kind===change.kind).length > 40) this.editUndo.splice(this.editUndo.findIndex(entry=>entry.kind===change.kind),1);
    this.editRedo = [];
    const limit = 32 * 1024 * 1024;
    let bytes = this.editUndo.reduce((total, entry) => total + (this.editHistorySizes.get(entry) ?? 0), 0), discarded = 0;
    while (bytes > limit && this.editUndo.length) {
      const oldest = this.editUndo.shift()!;
      bytes -= this.editHistorySizes.get(oldest) ?? 0;
      discarded++;
    }
    if (discarded) console.info("MarginStudy: reader-history-byte-limit", { discarded, bytes, limit });
    this.publishEditHistory();
  }
  private clearEditHistory(): void { this.editUndo = []; this.editRedo = []; this.publishEditHistory(); }
  private publishEditHistory(): void {
    this.syncPenButtons(); this.syncOverlayButtons();
    const state = this.getEditHistoryState(); for (const listener of this.editHistoryListeners) listener(state);
  }
  private applyEditHistory(redo: boolean, kind?: ReaderEditChange["kind"]): void | Promise<void> {
    if (!this.docPath || this.disposed || this.releasing || this.applyingEditHistory) return;
    this.closeOverlayEditor?.();
    const source = redo ? this.editRedo : this.editUndo, target = redo ? this.editUndo : this.editRedo;
    let index = source.length - 1; while (index >= 0 && kind && source[index].kind !== kind) index--;
    const change = source[index]; if (!change) return;
    if (change.kind === "document") {
      const undo = this.editUndo, redoStack = this.editRedo;
      this.applyingEditHistory = true; this.publishEditHistory();
      return change.apply(redo).then(() => {
        // A document switch or conflicting edit may have invalidated this journal while awaiting I/O.
        if (this.disposed || this.editUndo !== undo || this.editRedo !== redoStack) return;
        source.splice(index,1); target.push(change);
      }).catch(error => { this.clearEditHistory(); new Notice(error instanceof Error ? error.message : String(error)); })
        .finally(() => { this.applyingEditHistory = false; this.publishEditHistory(); });
    }
    const applied =
      change.kind === "pen" ? this.applyPenChanges(change.changes, !redo)
      : change.kind === "overlay" ? this.applyOverlayChange(change, redo)
      : this.applyExcerptChange(change, redo);
    if (!applied) return;
    source.splice(index,1); target.push(change);
    // A selective legacy redo is now the most recent edit in the shared journal.
    if (redo) change.sequence = ++this.editSequence;
    this.publishEditHistory();
  }

  private isLinkedCardProtected(liveCard: Card, record: LinkedCardCreationRecord): boolean {
    if (cardContentFingerprint(liveCard) !== record.fingerprint) return true;
    if (liveCard.groupId || liveCard.mergedCards?.length) return true;
    const store = this.plugin.store;
    const initialSrs = record.initialSrs ?? {};
    for (const [key, state] of Object.entries(store.srs ?? {})) {
      if ((key === liveCard.id || key.startsWith(liveCard.id + "::")) && state && ((state.reps ?? 0) > 0 || (state.lapses ?? 0) > 0 || !!state.lastReviewed)) {
        if (key in initialSrs && JSON.stringify(state) === JSON.stringify(initialSrs[key])) continue;
        return true;
      }
    }
    const initialLogIds = new Set((record.initialReviewLogs ?? []).map((log: any) => log.id));
    if ((store.reviewLogs ?? []).some(log => log.cardId === liveCard.id && !log.undoneAt && !initialLogIds.has(log.id))) return true;
    const createdNodeIds = new Set(record.nodes.map(n => n.id));
    const cardNodeIds = new Set(store.nodes.filter(n => n.cardId === liveCard.id).map(n => n.id));
    if (store.nodes.some(n => n.parentId && cardNodeIds.has(n.parentId) && !createdNodeIds.has(n.id))) return true;
    return false;
  }

  private restoreProtectedCardAnchors(
    existingCard: Card,
    boundCard: Card,
    restored: Annotation,
    clearedAnchors?: ClearedAnchorRecord[],
  ): void {
    const isMergedMember = boundCard.id !== existingCard.id;
    const headCleared = clearedAnchors?.find(r => r.cardId === boundCard.id);
    // Reconcile boundCard.anchorAnnId with consistency check instead of blindly skipping existing anchors
    if (!boundCard.anchorAnnId) {
      boundCard.anchorAnnId = restored.id;
    } else if (boundCard.anchorAnnId !== restored.id) {
      if (headCleared?.hadCardAnchor || (boundCard.id === existingCard.id && boundCard.docPath === restored.docPath)) {
        boundCard.anchorAnnId = restored.id;
      }
    }
    if (!isMergedMember) return;
    // Restore member card's own anchor so unmergeCard -> restoreCardAnchors rebinds the annotation back to the member
    if (existingCard.anchorAnnId !== restored.id) {
      existingCard.anchorAnnId = restored.id;
    }
    // Restore merge head's source entry anchor for this member's document
    const sources = boundCard.sources ?? [];
    if (headCleared?.sourceIndices.length) {
      for (const idx of headCleared.sourceIndices) {
        const src = sources[idx];
        if (src && src.docPath === restored.docPath && src.anchorAnnId !== restored.id) {
          src.anchorAnnId = restored.id;
        }
      }
    } else {
      const match = sources.find(s => s.docPath === restored.docPath && !s.anchorAnnId && (s.page === restored.page || s.text === restored.text));
      if (match) match.anchorAnnId = restored.id;
    }
    const archivedMember = boundCard.mergedCards?.find(c => c.id === existingCard.id);
    if (archivedMember && archivedMember.anchorAnnId !== restored.id) {
      archivedMember.anchorAnnId = restored.id;
    }
  }

  private applyExcerptChange(change: ReaderExcerptChange, redo: boolean): boolean {
    if (this.docPath !== change.docPath || this.documentRevision !== change.docRevision) {
      this.clearEditHistory();
      new Notice("文档已切换或发生外部变更，标注撤销栈已清空");
      return false;
    }
    const store = this.plugin.store;
    if (change.mode === "create") {
      if (!redo) {
        const liveIdx = this.cache.findIndex(item => item.id === change.annotation.id);
        const liveAnn = liveIdx >= 0 ? this.cache[liveIdx] : undefined;
        const linkedLiveCard = change.linkedCard ? store.getCard(change.linkedCard.card.id) : undefined;
        const annComparable = liveAnn && linkedLiveCard?.groupId && liveAnn.cardId === linkedLiveCard.groupId
          ? { ...liveAnn, cardId: change.annotation.cardId }
          : liveAnn;
        if (!annComparable || annotationContentFingerprint(annComparable) !== annotationContentFingerprint(change.annotation)) {
          this.clearEditHistory();
          new Notice("标注已被其他视图修改，已拒绝覆盖并清空撤销栈");
          return false;
        }
        this.cache.splice(liveIdx, 1);
        let protectedNotice = false;
        store.applyLinkedSilentMutation(() => {
          const clearedAnchors: ClearedAnchorRecord[] = [];
          for (const c of store.cards) {
            const hadCardAnchor = c.docPath === change.annotation.docPath && c.anchorAnnId === change.annotation.id;
            const sourceIndices: number[] = [];
            for (let i = 0; i < (c.sources?.length ?? 0); i++) {
              const s = c.sources![i];
              if (s.docPath === change.annotation.docPath && s.anchorAnnId === change.annotation.id) sourceIndices.push(i);
            }
            if (hadCardAnchor || sourceIndices.length) clearedAnchors.push({ cardId: c.id, hadCardAnchor, sourceIndices });
          }
          change.clearedAnchors = clearedAnchors.length ? clearedAnchors : undefined;
          store.removeAnnotationLinks(change.annotation.docPath, change.annotation.id);
          if (change.linkedCard) {
            const liveCard = store.getCard(change.linkedCard.card.id);
            if (liveCard) {
              if (this.isLinkedCardProtected(liveCard, change.linkedCard)) {
                protectedNotice = true;
              } else {
                const removedCardNodeIds = new Set(store.nodes.filter(n => n.cardId === liveCard.id).map(n => n.id));
                if (removedCardNodeIds.size) {
                  store.nodes = store.nodes.filter(n => !removedCardNodeIds.has(n.id));
                  store.edges = store.edges.filter(e => !removedCardNodeIds.has(e.from) && !removedCardNodeIds.has(e.to));
                }
                store.removeCard(liveCard.id);
                if (change.linkedCard.reviewPendingIds.length) {
                  const pendingSet = new Set(change.linkedCard.reviewPendingIds);
                  store.reviewPending = store.reviewPending.filter(entry => !pendingSet.has(entry.id));
                }
                if (change.linkedCard.initialReviewLogs?.length) {
                  const logIdSet = new Set(change.linkedCard.initialReviewLogs.map((log: any) => log.id));
                  store.reviewLogs = store.reviewLogs.filter(log => !logIdSet.has(log.id));
                }
                for (let i = change.linkedCard.auxiliaryNodeIds.length - 1; i >= 0; i--) {
                  const auxId = change.linkedCard.auxiliaryNodeIds[i];
                  if (!store.nodes.some(n => n.parentId === auxId)) {
                    store.nodes = store.nodes.filter(n => n.id !== auxId);
                    store.edges = store.edges.filter(e => e.from !== auxId && e.to !== auxId);
                  }
                }
                restoreExcerptNodeMoves(store, change.linkedCard.nodeMoves, false);
              }
            }
          }
          if (!protectedNotice) restoreLastExcerptDestination(store, change.linkedCard?.lastDestination, false);
        });
        if (protectedNotice) new Notice("卡片已修改/合并或存在复习记录，已保留卡片与复习进度，仅撤销文档标注");
        if (change.continuous) this.restoreContinuousSession(change.continuous.before);
        this.persist();
        this.onAnnotationsChanged();
        this.plugin.refreshSidebar();
        this.plugin.refreshMindmap();
        return true;
      }
      const restored = structuredClone(change.annotation);
      restored.docPath = this.docPath;
      if (!this.cache.some(item => item.id === restored.id)) {
        this.cache.splice(Math.min(Math.max(0, change.insertIndex), this.cache.length), 0, restored);
      }
      store.applyLinkedSilentMutation(() => {
        if (change.linkedCard) {
          const existingCard = store.getCard(change.linkedCard.card.id);
          if (existingCard) {
            const boundCard = existingCard.groupId ? (store.getCard(existingCard.groupId) ?? existingCard) : existingCard;
            restored.cardId = boundCard.id;
            this.restoreProtectedCardAnchors(existingCard, boundCard, restored, change.clearedAnchors);
          } else {
            store.addCard(structuredClone(change.linkedCard.card));
            for (const node of change.linkedCard.nodes) {
              if (!store.nodes.some(existing => existing.id === node.id)) {
                store.addNode(structuredClone(node));
              }
            }
            restoreExcerptNodeMoves(store, change.linkedCard.nodeMoves, true);
            if (change.linkedCard.initialSrs) {
              for (const [k, v] of Object.entries(change.linkedCard.initialSrs)) {
                if (!(k in store.srs)) store.srs[k] = structuredClone(v) as any;
              }
            }
            if (change.linkedCard.initialReviewLogs?.length) {
              for (const log of change.linkedCard.initialReviewLogs as any[]) {
                if (!store.reviewLogs.some(existing => existing.id === log.id)) {
                  store.reviewLogs.push(structuredClone(log));
                }
              }
            }
            if (change.linkedCard.initialReviewPending?.length) {
              for (const entry of change.linkedCard.initialReviewPending as any[]) {
                if (!store.reviewPending.some(existing => existing.id === entry.id)) {
                  store.reviewPending.push(structuredClone(entry));
                }
              }
            }
            if (change.linkedCard.initialDeckIds?.length) {
              for (const deckId of change.linkedCard.initialDeckIds) {
                const deck = store.reviewDecks.find(d => d.id === deckId);
                if (deck && !deck.cardIds.includes(change.linkedCard.card.id)) {
                  deck.cardIds.push(change.linkedCard.card.id);
                }
              }
            }
          }
        }
        restoreLastExcerptDestination(store, change.linkedCard?.lastDestination, true);
      });
      if (change.continuous) this.restoreContinuousSession(change.continuous.after);
      this.persist();
      this.onAnnotationsChanged();
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
      return true;
    }
    // mode === "append-continuous"
    if (!redo) {
      if (change.createdAnn) {
        const liveIdx = this.cache.findIndex(item => item.id === change.createdAnn!.annotation.id);
        const liveAnn = liveIdx >= 0 ? this.cache[liveIdx] : undefined;
        if (!liveAnn || annotationContentFingerprint(liveAnn) !== annotationContentFingerprint(change.createdAnn.annotation)) {
          this.clearEditHistory();
          new Notice("连续摘录标注已被外部修改，撤销栈已清空");
          return false;
        }
        this.cache.splice(liveIdx, 1);
        store.applyLinkedSilentMutation(() => {
          store.removeAnnotationLinks(change.createdAnn!.annotation.docPath, change.createdAnn!.annotation.id);
          if (change.cardId && change.cardBefore) {
            const liveCard = store.getCard(change.cardId);
            if (liveCard) {
              const prev = structuredClone(change.cardBefore);
              liveCard.front = prev.front;
              liveCard.sources = prev.sources;
              liveCard.images = prev.images;
            }
          }
        });
      } else {
        const liveAnn = this.cache.find(item => item.id === change.targetAnnId);
        if (!liveAnn || annotationContentFingerprint(liveAnn) !== annotationContentFingerprint(change.annAfter)) {
          this.clearEditHistory();
          new Notice("连续摘录标注已被外部修改，撤销栈已清空");
          return false;
        }
        const prevAnn = structuredClone(change.annBefore);
        liveAnn.text = prevAnn.text;
        liveAnn.rects = prevAnn.rects;
        liveAnn.pdfGeometry = prevAnn.pdfGeometry;
        liveAnn.image = prevAnn.image;
        liveAnn.images = prevAnn.images;
        store.applyLinkedSilentMutation(() => {
          if (change.cardId && change.cardBefore) {
            const liveCard = store.getCard(change.cardId);
            if (liveCard) {
              const prev = structuredClone(change.cardBefore);
              liveCard.front = prev.front;
              liveCard.sources = prev.sources;
              liveCard.images = prev.images;
            }
          }
        });
      }
      this.restoreContinuousSession(change.continuous.before);
      this.persist();
      this.onAnnotationsChanged();
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
      return true;
    }
    if (change.cardId && change.cardBefore) {
      const liveCard = store.getCard(change.cardId);
      if (!liveCard || cardContentFingerprint(liveCard) !== cardContentFingerprint(change.cardBefore)) {
        this.clearEditHistory();
        new Notice("卡片已被外部修改，已拒绝重做连续摘录以保护最新编辑");
        return false;
      }
    }
    if (change.createdAnn) {
      if (!this.cache.some(item => item.id === change.createdAnn!.annotation.id)) {
        const restored = structuredClone(change.createdAnn.annotation);
        restored.docPath = this.docPath;
        this.cache.splice(Math.min(Math.max(0, change.createdAnn.insertIndex), this.cache.length), 0, restored);
      }
    } else {
      const liveAnn = this.cache.find(item => item.id === change.targetAnnId);
      if (!liveAnn || annotationContentFingerprint(liveAnn) !== annotationContentFingerprint(change.annBefore)) {
        this.clearEditHistory();
        new Notice("连续摘录标注已被外部修改，已拒绝重做并清空撤销栈");
        return false;
      }
      const nextAnn = structuredClone(change.annAfter);
      liveAnn.text = nextAnn.text;
      liveAnn.rects = nextAnn.rects;
      liveAnn.pdfGeometry = nextAnn.pdfGeometry;
      liveAnn.image = nextAnn.image;
      liveAnn.images = nextAnn.images;
    }
    store.applyLinkedSilentMutation(() => {
      if (change.cardId && change.cardAfter) {
        const liveCard = store.getCard(change.cardId);
        if (liveCard) {
          const next = structuredClone(change.cardAfter);
          liveCard.front = next.front;
          liveCard.sources = next.sources;
          liveCard.images = next.images;
        }
      }
    });
    this.restoreContinuousSession(change.continuous.after);
    this.persist();
    this.onAnnotationsChanged();
    this.plugin.refreshSidebar();
    this.plugin.refreshMindmap();
    return true;
  }

  // ===== 语音批注 =====
  private toggleVoice(): void {
    if (this.disposed || this.releasing || !this.docPath || this.voiceCommitTask) return;
    if (this.voicePlacing) {
      this.recordingNotice?.hide(); this.recordingNotice = null;
      this.pendingMedia=null;
      this.voicePlacing = false;
      this.micBtn?.classList.remove("is-recording");
      this.getScrollContainer().removeEventListener("click", this.onVoicePlaceClick, true);
      this.recorder?.stop().catch(() => {});
      this.recorder = null;
      new Notice("已取消录音");
      return;
    }
    if (this.recorder) return;
    const recorder = this.recorder = new VoiceRecorder();
    const revision = this.documentRevision;
    chooseVoiceInput().then(input => {
        if(input===null || this.disposed || this.releasing || revision!==this.documentRevision || this.recorder!==recorder)throw new Error("已取消录音");
        return recorder.start(input);
      })
      .then(() => {
        if (this.disposed || this.releasing || revision !== this.documentRevision || this.recorder !== recorder) {
          return recorder.stop().then(() => {}, () => {});
        }
        this.voicePlacing = true;
        this.micBtn?.classList.add("is-recording");
        this.recordingNotice = new Notice("录音中… 点击文档保存；再次选择录音可取消", 0);
        this.getScrollContainer().addEventListener("click", this.onVoicePlaceClick, true);
      })
      .catch((e: Error) => {
        if (this.recorder === recorder) this.recorder = null;
        if (!this.disposed && revision === this.documentRevision) new Notice("无法录音：" + e.message);
      });
  }

  insertMediaAnnotation(file:File):void {
    if(!this.docPath||this.disposed||this.releasing)return;
    try{mediaFileKind(file);}catch(error){new Notice(String(error));return;}
    this.setHandwritingMode("off");this.cancelOverlayPlacement();this.pendingMedia=file;this.voicePlacing=true;
    this.getScrollContainer().addEventListener("click",this.onVoicePlaceClick,true);new Notice("点击文档放置音视频；Esc 取消");
  }
  private async finishMedia(file:File,target:VoiceTarget):Promise<void> {
    const path=this.docPath,revision=this.documentRevision,notebook=this.activeNotebookId;if(!path)return;
    const mediaKind=mediaFileKind(file),audioPath=await saveMediaFile(this.plugin.app,file);
    if(path!==this.docPath||revision!==this.documentRevision)return;
    const ann:Annotation={id:uid("ann"),docPath:path,docKind:target.page?"pdf":"html",page:target.page??0,type:"voice",rects:[],text:file.name,color:this.color,pos:{x:target.x,y:target.y},audioPath,mediaKind,mediaName:file.name,documentNotebookId:notebook,createdAt:todayStr()};
    this.pushAnnotation(ann);this.recordMediaEdit(ann,true);
  }
  protected recordMediaEdit(ann:Annotation,created:boolean):void {
    const path=this.docPath,revision=this.documentRevision;
    this.recordDocumentEdit(created?"添加音视频":"删除音视频",async redo=>{
      if(path!==this.docPath||revision!==this.documentRevision)throw new Error("文档已切换，媒体撤销已取消");
      const current=this.cache.find(item=>item.id===ann.id);if(!current)throw new Error("媒体批注已在其他视图删除");
      current.mediaDeleted=created?!redo:redo;this.persist();this.onAnnotationsChanged();
    });
  }
  private onVoicePlaceClick = (e: MouseEvent): void => {
    if (!this.voicePlacing) return;
    const target = this.resolveVoiceTarget(e);
    if (!target) return;
    if(this.pendingMedia){
      e.preventDefault();e.stopImmediatePropagation();const file=this.pendingMedia;this.pendingMedia=null;this.voicePlacing=false;this.getScrollContainer().removeEventListener("click",this.onVoicePlaceClick,true);
      const task=this.finishMedia(file,target).catch(error=>{new Notice("媒体保存失败："+String(error));});this.voiceCommitTask=task;void task.finally(()=>{if(this.voiceCommitTask===task)this.voiceCommitTask=null;});return;
    }
    void this.finishVoice(target);
  };

  private async finishVoice(target: VoiceTarget): Promise<void> {
    this.recordingNotice?.hide(); this.recordingNotice = null;
    this.voicePlacing = false;
    this.micBtn?.classList.remove("is-recording");
    this.getScrollContainer().removeEventListener("click", this.onVoicePlaceClick, true);
    if (!this.docPath || !this.recorder) return;
    const recorder = this.recorder;
    this.recorder = null;
    const task = (async () => {
      try {
        const blob = await recorder.stop();
        await this.commitVoice(blob, target);
      } catch (e) {
        new Notice("录音保存失败：" + (e as Error).message);
      }
    })();
    this.voiceCommitTask = task;
    await task;
    if (this.voiceCommitTask === task) this.voiceCommitTask = null;
  }

  // ===== 手写批注 =====
  getHandwritingMode(): HandwritingMode {
    return !this.penMode ? "off" : this.penTool === "draw" ? "pen" : this.penTool === "erase" ? "eraser" : this.penTool === "select" ? "lasso" : "highlight";
  }
  getActiveHandwritingPreset(): HandwritingPresetId { return this.handwritingPreset; }
  refreshSceneSettings(): void {
    const settings=this.plugin.store.getEffectiveSceneSettings();
    if(!settings.colors.includes(this.color)){this.color=settings.defaultColor;this.onColorChanged();}
    const presets=this.getHandwritingPresets();if(!presets.some(preset=>preset.id===this.handwritingPreset)&&presets[0])this.setActiveHandwritingPreset(presets[0].id);
  }
  getHandwritingPresets(): HandwritingPresetSpec[] { return handwritingPresets(this.plugin.store.getEffectiveSceneSettings()); }
  getHandwritingPreset(): HandwritingPresetSpec {
    const presets = this.getHandwritingPresets();
    return presets.find(preset => preset.id === this.handwritingPreset) ?? presets[0] ?? DEFAULT_HANDWRITING_PRESETS[0];
  }
  setActiveHandwritingPreset(preset: HandwritingPresetId): void {
    const selected = this.getHandwritingPresets().find(item => item.id === preset);
    if (!selected) return;
    this.flushPen();
    this.handwritingPreset = preset;
    if (selected.type === "highlighter") this.highlightHandwritingPreset = preset;
    else this.normalHandwritingPreset = preset;
    if (this.penMode) this.setHandwritingMode(selected.type === "highlighter" ? "highlight" : "pen");
    this.inkLayers?.refresh();
    this.onPenToolChanged();
  }
  private updateHandwritingPreset(id: HandwritingPresetId, patch: Partial<HandwritingPresetSpec>): void {
    this.flushPen();
    const presets = this.getHandwritingPresets().map(preset => {
      if (preset.id !== id) return preset;
      const next = { ...preset, ...patch, id: preset.id };
      next.width = clampHandwritingWidth(next.type, next.width);
      next.documentWidth = clampHandwritingWidth(next.type, next.documentWidth ?? next.width);
      next.mindmapWidth = clampHandwritingWidth(next.type, next.mindmapWidth ?? preset.width);
      next.cardWidth = clampHandwritingWidth(next.type, next.cardWidth ?? preset.width);
      return next;
    });
    this.plugin.store.setEffectiveSceneSettings({handwritingPresets:presets});
    this.setActiveHandwritingPreset(this.handwritingPreset);
    this.plugin.store.save();
    this.onPenToolChanged();
  }
  private moveHandwritingPreset(id: HandwritingPresetId, offset: number): void {
    const presets = this.getHandwritingPresets().map(preset => ({ ...preset })), index = presets.findIndex(preset => preset.id === id), target = index + offset;
    if (index < 0 || target < 0 || target >= presets.length) return;
    const [moving] = presets.splice(index, 1); presets.splice(target, 0, moving);
    this.plugin.store.setEffectiveSceneSettings({handwritingPresets:presets});
    this.plugin.store.save();
    this.onPenToolChanged();
  }
  private copyHandwritingPreset(id: HandwritingPresetId): void {
    const presets = this.getHandwritingPresets(), index = presets.findIndex(item => item.id === id);
    if (index < 0) return;
    this.flushPen();
    const copy = { ...presets[index], id: uid("pen") }, next = presets.slice();
    next.splice(index + 1, 0, copy);
    this.plugin.store.setEffectiveSceneSettings({handwritingPresets:next});
    this.setActiveHandwritingPreset(copy.id);
    this.plugin.store.save();
  }
  private deleteHandwritingPreset(id: HandwritingPresetId): void {
    const presets = this.getHandwritingPresets().filter(preset => preset.id !== id);
    if (!presets.length) return;
    this.flushPen();
    this.plugin.store.setEffectiveSceneSettings({handwritingPresets:presets});
    if (this.handwritingPreset === id) this.handwritingPreset = presets[0].id;
    this.setActiveHandwritingPreset(this.handwritingPreset);
    this.plugin.store.save();
    this.onPenToolChanged();
  }
  setHandwritingMode(mode: HandwritingMode): void {
    if (this.disposed || this.releasing || !this.docPath || !["pen","highlight","eraser","lasso","off"].includes(mode)) return;
    this.cancelSelectionEdit();
    this.flushPen(mode !== "eraser" || this.getHandwritingMode() === mode);
    if (mode === "pen" || mode === "highlight") {
      const highlighted = mode === "highlight", wanted = highlighted ? this.highlightHandwritingPreset : this.normalHandwritingPreset;
      const selected = this.getHandwritingPresets().find(item => item.id === wanted && (item.type === "highlighter") === highlighted)
        ?? this.getHandwritingPresets().find(item => (item.type === "highlighter") === highlighted);
      if (!selected) return;
      this.handwritingPreset = selected.id;
    }
    this.closeOverlayEditor?.(); this.cancelOverlayPlacement();
    if (this.getHandwritingMode() === mode) return;
    this.selectionSession++; this.removePop();
    this.setBlockSelectionMode(false);this.setRegionMode(false);
    const wasActive = this.penMode;
    this.penMode = mode !== "off";
    if (mode !== "off") this.penTool = mode === "pen" ? "draw" : mode === "eraser" ? "erase" : mode === "lasso" ? "select" : "highlight";
    if (this.penMode) { if (!wasActive) this.setupPen(); else this.onPenToolChanged(); }
    else this.teardownPen();
    this.syncPenButtons();
  }
  subscribeHandwritingModeChange(listener: (mode: HandwritingMode) => void): () => void {
    if (this.disposed) return () => {};
    this.handwritingModeListeners.add(listener); return () => this.handwritingModeListeners.delete(listener);
  }
  selectPenTool(tool: PenTool): void {
    if (this.disposed || this.releasing || !this.docPath) return;
    const mode: HandwritingMode = tool === "draw" ? "pen" : tool === "erase" ? "eraser" : tool === "select" ? "lasso" : "highlight";
    this.setHandwritingMode(this.getHandwritingMode() === mode ? "off" : mode);
    new Notice(!this.penMode ? "已退出手写模式" : tool === "erase" ? "手写橡皮：划过笔画后松开，删除整笔；可撤销" : tool === "select" ? "手写套索：圈选后拖动；Delete 删除，Esc 取消" : tool === "highlight" ? "荧光笔：在文档自由划线" : this.vanishPen ? "消失笔：笔迹约 4 秒后消失，不会保存" : "手写模式：在文档书写，再次点画笔退出");
  }

  protected isVanishPen(): boolean { return this.vanishPen; }
  private setVanishPen(enabled: boolean): void { this.vanishPen = enabled; }

  protected getPenRecords(page?: number, layer = this.getInkLayers().active): InkRecord[] {
    const state = this.getInkLayers();
    return this.cache.map((ann) => this.mapAnnotationForDisplay(ann)).filter((ann) => annotationNotebook(ann) === this.activeNotebookId && ann.type === "pen" && !isOrphanInkLayer(ann, state) && annotationInkLayer(ann, state) === layer && (page === undefined || ann.page === page) && ann.strokes?.length)
      .map((ann) => ({
        id: ann.id,
        strokes: ann.strokes!,
        color: ann.color,
        brush: ann.inkBrush,
        width: ann.inkWidth,
        opacity: ann.inkOpacity,
        hostAnnotationId: ann.hostAnnotationId,
      }));
  }
  protected beginPenGesture(): void {
    this.penRevision = this.docPath ? { path: this.docPath, revision: this.plugin.store.getAnnotationsRevision(this.docPath) } : null;
  }
  protected ensurePenRevision(): void {
    if (!this.penRevision) this.beginPenGesture();
  }
  private activePenPointers = new WeakMap<SVGSVGElement, number>();
  protected resetPenGestureWatch(): void {
    this.activePenPointers = new WeakMap();
  }
  protected watchPenGestures(overlay: SVGSVGElement): void {
    overlay.addEventListener("pointerdown", event => {
      if (this.activePenPointers.has(overlay) || event.button !== 0 || event.isPrimary === false) return;
      this.activePenPointers.set(overlay, event.pointerId); this.beginPenGesture();
    }, true);
    const finish = (event: PointerEvent) => { if (this.activePenPointers.get(overlay) === event.pointerId) this.activePenPointers.delete(overlay); };
    overlay.addEventListener("pointerup", finish, true);
    overlay.addEventListener("pointercancel", finish, true);
    overlay.addEventListener("lostpointercapture", finish, true);
    overlay.addEventListener("keydown", event => {
      if (["Delete", "Backspace"].includes(event.key)) this.ensurePenRevision();
    }, true);
  }
  private penRevisionIsCurrent(): boolean {
    return measurePenCommit("staleCompareMs", () => {
      if (!this.docPath || this.releasing || this.disposed || this.penRevision && (this.penRevision.path !== this.docPath || this.plugin.store.getAnnotationsRevision(this.docPath) !== this.penRevision.revision)) {
        if (this.docPath && !this.releasing && !this.disposed) this.rejectStalePenChange();
        return false;
      }
      return true;
    });
  }
  private measurePenClone<T>(action: () => T): T {
    const section = "cloneMs" as Parameters<typeof measurePenCommit>[0];
    return measurePenCommit(section, action);
  }
  protected commitPenChanges(changes: InkChange[], coordinates?: { project: (strokes: Stroke[][]) => Stroke[][]; unproject: (strokes: Stroke[][]) => Stroke[][] }): void {
    if (!changes.length) {
      if (!(this.penMode && this.penTool === "select")) this.penRevision = null;
      return;
    }
    const current = this.penRevisionIsCurrent();
    if (!current) return;
    const originals = changes.map(change => this.cache.find(ann => ann.id === change.id));
    if (coordinates && originals.some(ann => !ann || ann.type !== "pen")) {
      this.rejectStalePenChange(); return;
    }
    const normalized: ReaderPenChange[] = changes.map((change, index) => {
      const original = originals[index];
      let hostBinding = change.hostBinding;
      const moved = !sameStrokeShape(change.before, change.after) && change.after.length > 0;
      if (!hostBinding && moved && original?.hostAnnotationId) {
        if (!this.isStrokesInsideHost(original, change.after)) {
          hostBinding = { before: original.hostAnnotationId, after: undefined };
        }
      }
      if (!coordinates) return { ...change, hostBinding };
      return {
        id: change.id,
        color: change.color,
        hostBinding,
        before: original!.strokes ?? [],
        after: change.after.map(stroke => {
          const unchanged = change.before.findIndex(before => sameStrokePoints(before, stroke));
          return unchanged < 0 ? coordinates.unproject([stroke])[0] : original!.strokes![unchanged];
        }),
      };
    });
    const changed = normalized.filter(change =>
      !sameStrokeShape(change.before, change.after)
      || (!!change.color && change.color.before !== change.color.after)
      || (!!change.hostBinding && change.hostBinding.before !== change.hostBinding.after)
    );
    if (!changed.length || !this.applyPenChanges(changed, false, true)) {
      if (!(this.penMode && this.penTool === "select")) this.penRevision = null;
      return;
    }
    this.recordPenChange(changed);
    if (this.penMode && this.penTool === "select") this.beginPenGesture();
    else this.penRevision = null;
  }
  private recordPenChange(changes: ReaderPenChange[], created?: Annotation[]): void {
    const createdById = new Map((created ?? []).map(ann => [ann.id, ann]));
    this.recordEditChange({ kind:"pen", sequence:++this.editSequence, label:"手写", changes:this.measurePenClone(() => changes.map((change) => {
      const createdAnn = createdById.get(change.id);
      return {
        id: change.id, before: cloneStrokes(change.before), after: cloneStrokes(change.after),
        color: change.color && { ...change.color },
        hostBinding: change.hostBinding && { ...change.hostBinding },
        hostMeta: change.hostMeta && { ...change.hostMeta },
        ...(createdAnn ? { creation: { annotation: structuredClone(createdAnn), index: this.cache.indexOf(createdAnn), removed: false } } : {}),
      };
    })) });
  }
  protected clearPenSelections(): void {}
  private rejectStalePenChange(): void {
    this.clearEditHistory();
    this.clearPenSelections();
    new Notice("笔画已在其他视图修改，已清除此视图的阅读编辑撤销记录");
  }
  private applyPenChanges(changes: ReaderPenChange[], reverse: boolean, currentGesture = false): boolean {
    const annotations = changes.map((change) => this.cache.find((ann) => ann.id === change.id));
    if (annotations.some((ann, index) => changes[index].creation?.removed
      ? reverse || !!ann
      : !ann || ann.type !== "pen" || !currentGesture && (
        !sameStrokes(ann.strokes ?? [], reverse ? changes[index].after : changes[index].before)
        || !!changes[index].color && ann.color !== (reverse ? changes[index].color!.after : changes[index].color!.before)
        || !!changes[index].hostBinding && ann.hostAnnotationId !== (reverse ? changes[index].hostBinding!.after : changes[index].hostBinding!.before)
      ))) {
      this.rejectStalePenChange(); return false;
    }
    annotations.forEach((ann, index) => {
      const change = changes[index], creation = change.creation;
      if (creation?.removed) {
        const restored = structuredClone(creation.annotation); restored.docPath = this.docPath!;
        this.cache.splice(Math.min(creation.index, this.cache.length), 0, restored); creation.removed = false;
      } else if (reverse && creation && this.canRemoveCreatedPen(ann!, creation.annotation)) {
        this.cache.splice(this.cache.indexOf(ann!), 1); creation.removed = true;
      } else {
        ann!.strokes = cloneStrokes(reverse ? change.before : change.after);
        if (change.color) {
          const color = reverse ? change.color.before : change.color.after;
          if (color === undefined) delete (ann as Partial<Annotation>).color;
          else ann!.color = color;
        }
        if (change.hostBinding) {
          const hostId = reverse ? change.hostBinding.before : change.hostBinding.after;
          if (hostId === undefined) delete ann!.hostAnnotationId;
          else ann!.hostAnnotationId = hostId;
        }
        if (change.hostMeta) {
          const layer = reverse ? change.hostMeta.beforeLayer : change.hostMeta.afterLayer;
          if (layer === undefined) delete ann!.inkLayerId; else ann!.inkLayerId = layer;
          const bind = reverse ? change.hostMeta.beforeBind : change.hostMeta.afterBind;
          if (bind === undefined) delete ann!.bindToInkLayer; else ann!.bindToInkLayer = bind;
        }
      }
    });
    // Erasing existing ink and linked source records still retains their annotation IDs.
    this.persist(); this.onAnnotationsChanged();
    if (!currentGesture && this.penMode && this.penTool === "select") this.beginPenGesture();
    return true;
  }
  private canRemoveCreatedPen(current: Annotation, original: Annotation): boolean {
    const { strokes: currentStrokes, ...currentMetadata } = current, { strokes: originalStrokes, ...originalMetadata } = original;
    const stable = (obj: Record<string, unknown>) => JSON.stringify(Object.keys(obj).sort().map(k => [k, obj[k]]));
    if (!sameStrokes(currentStrokes ?? [], originalStrokes ?? []) || stable(currentMetadata) !== stable({ ...originalMetadata, docPath: current.docPath }) || current.cardId) return false;
    return !this.plugin.store.cards.some(card => (card.docPath === current.docPath && card.anchorAnnId === current.id)
      || card.sources?.some(source => source.docPath === current.docPath && source.anchorAnnId === current.id));
  }
  undoPenChange(): void {
    this.applyEditHistory(false,"pen");
  }
  redoPenChange(): void {
    this.applyEditHistory(true,"pen");
  }
  private syncPenButtons(): void {
    this.penEditButtons.forEach((button, tool) => { const active = this.penMode && tool === this.penTool; button.classList.toggle("is-active", active); button.setAttribute("aria-pressed", String(active)); });
    if (this.penUndoButton) this.penUndoButton.disabled = this.applyingEditHistory || !this.editUndo.some(change=>change.kind==="pen");
    if (this.penRedoButton) this.penRedoButton.disabled = this.applyingEditHistory || !this.editRedo.some(change=>change.kind==="pen");
    const mode = this.getHandwritingMode();
    this.getScrollContainer().closest<HTMLElement>(".ms-reader-root")?.toggleAttribute("data-recall-drawing",mode!=="off");
    if (mode !== this.publishedHandwritingMode) { this.publishedHandwritingMode = mode; for (const listener of this.handwritingModeListeners) listener(mode); }
    this.getScrollContainer().dataset.handwritingMode = mode;
  }

  getDocumentNotebooks(): DocumentNotebookState { return documentNotebookState(this.docPath ? this.plugin.store.getDocMeta(this.docPath) : {}); }
  getDocumentNotebookId(): string { return this.activeNotebookId; }
  openDocumentNotebooks(): void { this.documentNotebooks?.show(); }
  protected getCurrentNotebookMeta(): DocMeta { return notebookMeta(this.docPath ? this.plugin.store.getDocMeta(this.docPath) : {}, this.activeNotebookId); }
  protected updateCurrentNotebookMeta(patch: Partial<DocMeta>): void { if (this.docPath) updateNotebookMeta(this.plugin, this.docPath, patch, this.activeNotebookId); }
  protected isNotebookReference(ann: Annotation): boolean { return annotationNotebook(ann) !== this.activeNotebookId; }
  protected isBoundToDeletedHost(ann: Annotation): boolean {
    if (ann.type !== "pen" || ann.bindToInkLayer === false || !ann.hostAnnotationId) return false;
    const notebookId = annotationNotebook(ann);
    return this.cache.some(item => item.id === ann.hostAnnotationId && !!item.overlay?.deleted && annotationNotebook(item) === notebookId);
  }
  protected isAnnotationVisible(ann: Annotation): boolean { const state = this.getDocumentNotebooks(), id = annotationNotebook(ann); return !ann.mediaDeleted && !ann.overlay?.deleted && !this.isBoundToDeletedHost(ann) && (id === state.active || id === state.overlay); }
  protected getAnnotationsForDisplay(): Annotation[] { return this.cache.filter((ann) => this.isAnnotationVisible(ann) && (!ann.overlay || this.isInkVisible(ann))).sort((a,b) => Number(this.isNotebookReference(a)) - Number(this.isNotebookReference(b))).map((ann) => this.mapAnnotationForDisplay(ann)); }
  protected markReferenceElement(element: HTMLElement, active: boolean, kind: string): void {
    if (active) element.dataset.msReference = kind;
    else delete element.dataset.msReference;
  }
  protected referenceKindFor(ann: Annotation, element?: HTMLElement): string {
    if (element?.hasAttribute?.("data-recall-ink-mask") || element?.dataset?.recallInkMask !== undefined || element?.classList?.contains?.("ms-ink-recall-mask")) return "recall-mask";
    if (element?.classList?.contains?.("ms-html-reference-range")) return "html-range";
    if (ann.overlay) {
      if (ann.overlay.kind === "image") return this.isNotebookReference(ann) ? "notebook-ink-image" : "overlay-image";
      return "overlay-text";
    }
    if (ann.type === "pen") return "ink";
    if (ann.type === "region") return "region-excerpt";
    return "document-notebook";
  }
  protected syncReferenceOpacityToken(): void {
    if (typeof document !== "undefined") document.documentElement?.style?.setProperty?.("--ms-ink-reference-opacity", String(INK_REFERENCE_OPACITY));
  }
  private syncDocumentNotebooks(redraw = true): void {
    this.syncReferenceOpacityToken();
    if (!this.docPath) return; const state = this.getDocumentNotebooks(), fingerprint = JSON.stringify(state); if (fingerprint === this.notebookFingerprint) return;
    const switched = state.active !== this.activeNotebookId; if (switched) this.closeOverlayEditor?.(); this.notebookFingerprint = fingerprint;
    if (redraw && switched && this.penMode) this.teardownPen();
    this.activeNotebookId = state.active; this.documentNotebooks?.refresh();
    if (redraw && switched) {
      this.cancelSelectionEdit();
      this.setBlockSelectionMode(false);this.setRegionMode(false);
      this.documentRevision++; this.removePop(); this.currentTarget = null; this.currentText = ""; this.recall.clear();
      this.cancelOverlayPlacement(); this.closeOverlayEditor?.(); this.clearEditHistory();
      this.inkLayerFingerprint = ""; this.syncInkLayers(false); this.onDocumentNotebookChanged();
    }
    if (redraw) { this.onAnnotationsChanged(); if (switched && this.penMode) this.setupPen(); }
  }
  selectDocumentNotebook(id: string): void {
    if (!this.docPath || this.releasing || this.disposed) return; const state = this.getDocumentNotebooks();
    if (!state.notebooks.some((item) => item.id === id)) return;
    this.closeOverlayEditor?.();
    this.plugin.store.updateDocMeta(this.docPath, { activeDocumentNotebookId: id, overlayDocumentNotebookId: state.overlay === id ? undefined : state.overlay });
    this.syncDocumentNotebooks();
  }
  createDocumentNotebook(name: string): boolean {
    if (!this.docPath || this.releasing || this.disposed) return false; const value = name.trim(), state = this.getDocumentNotebooks();
    if (!value || value.length > 80) { new Notice("请填写 1–80 字的笔记本名称"); return false; }
    const existing = state.notebooks.find((item) => item.name === value); if (existing) { this.selectDocumentNotebook(existing.id); return true; }
    if (!this.cache.some((ann) => annotationNotebook(ann) === state.active && !ann.overlay?.deleted && (ann.type !== "pen" || !!ann.strokes?.length))) { new Notice("当前笔记本为空，请先添加笔记"); return false; }
    this.closeOverlayEditor?.();
    const item = { id: uid("notebook"), name: value }; this.plugin.store.updateDocMeta(this.docPath, { documentNotebooks: [...state.notebooks, item], activeDocumentNotebookId: item.id });
    this.syncDocumentNotebooks();
    return true;
  }
  renameDocumentNotebook(id: string, name: string): boolean {
    if (!this.docPath || this.releasing || this.disposed) return false; const value = name.trim(), state = this.getDocumentNotebooks();
    if (!value || value.length > 80 || !state.notebooks.some((item) => item.id === id) || state.notebooks.some((item) => item.id !== id && item.name === value)) return false;
    this.plugin.store.updateDocMeta(this.docPath, { documentNotebooks: state.notebooks.map((item) => item.id === id ? { ...item, name: value } : item) }); return true;
  }
  setDocumentNotebookOverlay(id?: string): void {
    if (!this.docPath || this.releasing || this.disposed) return; const state = this.getDocumentNotebooks(); if (id && (id === state.active || !state.notebooks.some((item) => item.id === id))) return;
    this.plugin.store.updateDocMeta(this.docPath, { overlayDocumentNotebookId: id });
  }
  deleteDocumentNotebook(id: string): void {
    if (!this.docPath || this.releasing || this.disposed) return; const state = this.getDocumentNotebooks(); if (!state.notebooks.some((item) => item.id === id)) return;
    if (id === state.active && this.penMode) this.teardownPen();
    const removed = this.cache.filter((ann) => annotationNotebook(ann) === id);
    for (const ann of removed) { const index = this.cache.indexOf(ann); if (index >= 0) this.cache.splice(index,1); this.plugin.store.removeAnnotationLinks(this.docPath, ann.id); }
    if (this.plugin.store.settings.syncDeleteCardOnSourceRemoval) this.removeCardsForAnnotations(removed);
    this.persist(); const meta = this.plugin.store.getDocMeta(this.docPath), scoped = { ...meta.documentNotebookMeta }; delete scoped[id];
    const retain = id === state.active || id === "default";
    this.plugin.store.updateDocMeta(this.docPath, { documentNotebooks: state.notebooks.filter((item) => retain || item.id !== id), documentNotebookMeta: scoped,
      overlayDocumentNotebookId: state.overlay === id ? undefined : state.overlay,
      ...(id === "default" ? { handwritingLayers: undefined, activeHandwritingLayerId: undefined, overlayHandwritingLayerId: undefined, foldedPages: undefined, bookmarks: undefined } : {}) });
    this.clearEditHistory(); this.inkLayerFingerprint = ""; this.syncInkLayers(false); this.onDocumentNotebookChanged(); this.onAnnotationsChanged(); if (this.penMode) this.setupPen();
  }
  protected revealAnnotationNotebook(ann: Annotation): void { if (annotationNotebook(ann) !== this.activeNotebookId) this.selectDocumentNotebook(annotationNotebook(ann)); }
  protected getInkLayers(): InkLayerState { return inkLayerState(this.getCurrentNotebookMeta()); }
  protected getInkLayersForNotebook(notebookId: string): InkLayerState {
    if (notebookId === this.activeNotebookId) return this.getInkLayers();
    return inkLayerState(notebookMeta(this.docPath ? this.plugin.store.getDocMeta(this.docPath) : {}, notebookId));
  }
  openHandwritingSettings(anchor?: HTMLElement): void { this.inkLayers?.show(anchor ?? this.penBtn ?? undefined); }
  openHandwritingPresets(anchor?: HTMLElement): void { this.inkLayers?.showPresets(anchor ?? this.penBtn ?? undefined); }
  /** Document preference; the workspace supplies the live reader/map mode connection. */
  getHandwritingSyncPreference(): boolean { return !!(this.docPath && this.plugin.store.getDocMeta(this.docPath).handwritingSyncEnabled); }
  setHandwritingSyncAvailable(available: boolean): void { if (this.handwritingSyncAvailable === available) return; this.handwritingSyncAvailable = available; this.inkLayers?.refresh(); }
  setHandwritingSyncPreference(enabled: boolean): void {
    if (!this.docPath || this.disposed || this.releasing) return;
    this.plugin.store.updateDocMeta(this.docPath, { handwritingSyncEnabled: enabled });
  }
  subscribeHandwritingSyncPreference(listener: (enabled: boolean) => void): () => void {
    if (this.disposed) return () => {};
    this.handwritingSyncListeners.add(listener); listener(this.getHandwritingSyncPreference());
    return () => this.handwritingSyncListeners.delete(listener);
  }
  private syncHandwritingSyncPreference(): void {
    const value = this.getHandwritingSyncPreference(); if (value === this.handwritingSyncPreference) return;
    this.handwritingSyncPreference = value; this.inkLayers?.refresh();
    for (const listener of this.handwritingSyncListeners) listener(value);
  }
  protected isInkVisible(ann: Annotation): boolean {
    if (!this.isAnnotationVisible(ann)) return false;
    if (!isInkLayerBound(ann)) return true;
    const state = this.getInkLayersForNotebook(annotationNotebook(ann));
    if (isOrphanInkLayer(ann, state)) return true;
    const layer = annotationInkLayer(ann, state); return layer === state.active || layer === state.overlay;
  }
  protected isInkReference(ann: Annotation): boolean {
    if (this.isNotebookReference(ann)) return true;
    if (!isInkLayerBound(ann)) return false;
    const state = this.getInkLayersForNotebook(annotationNotebook(ann));
    if (isOrphanInkLayer(ann, state)) return false;
    return annotationInkLayer(ann, state) !== state.active;
  }
  rebindAnnotationInkLayer(id: string, layerId?: string): boolean {
    if (!this.docPath || this.releasing || this.disposed) return false;
    const ann = this.cache.find((item) => item.id === id);
    if (!ann || (ann.type !== "pen" && !ann.overlay) || ann.overlay?.deleted) return false;
    if (this.isNotebookReference(ann)) return false;
    const state = this.getInkLayersForNotebook(annotationNotebook(ann));
    const target = layerId ?? state.active;
    if (!state.layers.some((layer) => layer.id === target)) return false;
    ann.inkLayerId = target;
    if (ann.bindToInkLayer === false) ann.bindToInkLayer = true;
    this.persist(); this.onAnnotationsChanged(); return true;
  }
  private syncInkLayers(redraw = true): void {
    if (!this.docPath) return;
    const fingerprint = JSON.stringify(this.getInkLayers()); if (fingerprint === this.inkLayerFingerprint) return;
    this.closeOverlayEditor?.(); this.inkLayerFingerprint = fingerprint;
    if (redraw && this.penMode) this.teardownPen();
    this.clearEditHistory(); this.inkLayers?.refresh();
    this.cancelOverlayPlacement(); this.closeOverlayEditor?.();
    if (redraw) { this.onAnnotationsChanged(); if (this.penMode) this.setupPen(); }
  }
  selectInkLayer(id: string): void {
    if (!this.docPath || this.releasing || this.disposed) return;
    const state = this.getInkLayers(); if (!state.layers.some((layer) => layer.id === id)) return;
    this.closeOverlayEditor?.();
    this.updateCurrentNotebookMeta({ activeHandwritingLayerId: id, overlayHandwritingLayerId: state.overlay === id ? undefined : state.overlay });
  }
  setInkOverlay(id?: string): void {
    if (!this.docPath || this.releasing || this.disposed) return;
    const state = this.getInkLayers(); if (id && (id === state.active || !state.layers.some((layer) => layer.id === id))) return;
    this.updateCurrentNotebookMeta({ overlayHandwritingLayerId: id });
  }
  createInkLayer(name: string): void {
    if (!this.docPath || this.releasing || this.disposed) return;
    const value = name.trim(); if (!value || value.length > 80) { new Notice("请填写 1–80 字的图层名称"); return; }
    const state = this.getInkLayers(), existing = state.layers.find((layer) => layer.name === value);
    if (existing) { this.selectInkLayer(existing.id); return; }
    this.closeOverlayEditor?.();
    const layer = { id: uid("ink"), name: value };
    this.updateCurrentNotebookMeta({ handwritingLayers: [...state.layers, layer], activeHandwritingLayerId: layer.id });
  }
  renameInkLayer(id: string, name: string): void {
    if (!this.docPath || this.releasing || this.disposed) return;
    const value = name.trim(), state = this.getInkLayers(); if (!value || value.length > 80) { new Notice("请填写 1–80 字的图层名称"); return; }
    if (!state.layers.some((layer) => layer.id === id)) return;
    const existing = state.layers.find((layer) => layer.id !== id && layer.name === value);
    if (existing) { this.mergeInkLayers(id, existing.id); return; }
    this.updateCurrentNotebookMeta({ handwritingLayers: state.layers.map((layer) => layer.id === id ? { ...layer, name: value } : layer) });
  }
  reorderInkLayers(order: string[]): void {
    if (!this.docPath || this.releasing || this.disposed) return;
    const state = this.getInkLayers();
    const byId = new Map(state.layers.map(layer => [layer.id, layer]));
    const next: { id: string; name: string }[] = [], seen = new Set<string>();
    for (const id of order) {
      const layer = byId.get(id);
      if (layer && !seen.has(id)) { next.push(layer); seen.add(id); }
    }
    for (const layer of state.layers) if (!seen.has(layer.id)) next.push(layer);
    if (next.length === state.layers.length && next.every((layer, index) => layer.id === state.layers[index].id)) return;
    this.closeOverlayEditor?.();
    this.updateCurrentNotebookMeta({ handwritingLayers: next });
  }
  moveInkLayer(id: string, offset: number): void {
    const state = this.getInkLayers(), index = state.layers.findIndex(layer => layer.id === id), target = index + offset;
    if (index < 0 || target < 0 || target >= state.layers.length) return;
    const ids = state.layers.map(layer => layer.id);
    const [moving] = ids.splice(index, 1);
    ids.splice(target, 0, moving);
    this.reorderInkLayers(ids);
  }
  mergeInkLayers(source: string, target: string): void {
    if (!this.docPath || this.releasing || this.disposed || source === target) return;
    const state = this.getInkLayers(); if (![source, target].every((id) => state.layers.some((layer) => layer.id === id))) return;
    if (this.penMode) this.teardownPen();
    this.closeOverlayEditor?.();
    for (const ann of this.cache) {
      if (annotationNotebook(ann) === this.activeNotebookId && isInkLayerBound(ann) && !isOrphanInkLayer(ann, state) && annotationInkLayer(ann, state) === source) {
        ann.inkLayerId = target;
      }
    }
    this.persist();
    const active = state.active === source ? target : state.active;
    this.updateCurrentNotebookMeta({ handwritingLayers: state.layers.filter((layer) => layer.id !== source || layer.id === "default"), activeHandwritingLayerId: active,
      overlayHandwritingLayerId: state.overlay === source || state.overlay === active ? undefined : state.overlay });
    this.clearEditHistory();
    // Merge can retain an empty default layer, so metadata may compare equal; redraw explicitly as well.
    this.onAnnotationsChanged(); if (this.penMode) this.setupPen();
  }
  deleteInkLayer(id: string): void {
    if (!this.docPath || this.releasing || this.disposed || id === "default") return;
    const state = this.getInkLayers(); if (!state.layers.some((layer) => layer.id === id)) return;
    if (this.penMode) this.teardownPen();
    // As with erasing the last stroke, keep annotation identities for saved source cards.
    for (const ann of this.cache) if (annotationNotebook(ann) === this.activeNotebookId && isInkLayerBound(ann) && !isOrphanInkLayer(ann, state) && annotationInkLayer(ann, state) === id) { if (ann.type === "pen") ann.strokes = []; else if (ann.overlay) ann.overlay.deleted = true; }
    this.persist();
    this.updateCurrentNotebookMeta({ handwritingLayers: state.layers.filter((layer) => layer.id !== id),
      activeHandwritingLayerId: state.active === id ? "default" : state.active,
      overlayHandwritingLayerId: state.overlay === id ? undefined : state.overlay });
    this.clearEditHistory();
    this.onAnnotationsChanged(); if (this.penMode) this.setupPen();
  }

  // ===== 套索/区域摘录 =====
  toggleLasso(): void {
    this.setRegionMode(!(this.pendingRegionMode ?? this.lassoMode));
  }

  setRegionMode(on: boolean): void {
    if (this.disposed) return;
    if (this.releasing || !this.docPath) {
      this.pendingRegionMode = on;
      return;
    }
    if (this.lassoMode === on) return;
    this.cancelRegionGesture();
    this.setBlockSelectionMode(false);
    this.closeOverlayEditor?.(); this.cancelOverlayPlacement();
    if (this.penMode) {
      this.penMode = false;
      this.penBtn?.classList.remove("is-active");
      this.teardownPen();
      this.syncPenButtons();
    }
    this.setLassoCapture(on);
    if (on) {
      new Notice("区域摘录模式：在页面上拖拽框选区域，松开后生成摘录");
    } else {
      new Notice("已退出区域摘录模式");
    }
  }

  protected setLassoCapture(on: boolean): void {
    const changed = this.lassoMode !== on;
    this.selectionSession++;
    this.regionSession++;
    this.removePop();
    this.lassoMode = on;
    const scroll = this.getScrollContainer();
    scroll.classList.toggle("ms-region-selecting", on);
    scroll.style.touchAction = on ? "none" : "";
    scroll.style.cursor = on ? "crosshair" : "";
    for (const region of scroll.querySelectorAll<HTMLElement>(".ms-ann-region")) region.style.cursor = scroll.style.cursor;
    this.lassoBtn?.classList.toggle("is-active", on);
    this.lassoBtn?.setAttribute("aria-pressed", String(on));
    if (on) {
      if (this.selTimer !== null) window.clearTimeout(this.selTimer);
      this.selTimer = null;
      this.onSelectionPointerCancel();
      this.lastSelectionDrag = null;
      window.getSelection()?.removeAllRanges();
    }
    if (changed) for (const listener of this.regionModeListeners) listener(on);
  }

  isLassoMode(): boolean { return this.getRegionMode(); }
  getRegionMode(): boolean { return this.lassoMode; }
  subscribeRegionModeChange(listener: (on: boolean) => void): () => void {
    if (this.disposed) return () => {};
    this.regionModeListeners.add(listener);
    return () => this.regionModeListeners.delete(listener);
  }

  /**
   * 由子类在框选完成后调用：生成 region 标注并可选择直接成卡。
   * @param target 定位信息（PDF 坐标 或 HTML 字符范围）
   * @param image  区域截图（base64 data URL），可选
   * @param text   区域内文本/OCR 结果，可选
   */
  commitRegion(target: SelTarget, image?: string, text = ""): void {
    if (!this.docPath) return;
    const page = target.kind === "pdf" ? target.pageNum : 0;
    const ann: Annotation = {
      id: uid("ann"),
      docPath: this.docPath,
      docKind: target.kind === "pdf" ? "pdf" : "html",
      page,
      type: "region",
      rects: target.kind === "pdf" ? target.rects : [],
      pdfGeometry: target.kind === "pdf" ? target.pdfGeometry : undefined,
      pdfCoordinateSpace: target.kind === "pdf" ? target.pdfCoordinateSpace : undefined,
      range: target.kind === "html" ? target.range : undefined,
      text,
      color: this.color,
      image,
      createdAt: todayStr(),
    };
    const countBefore = this.cache.length;
    const wasContinuousPdf = !!this.continuousExcerpt && ann.docKind === "pdf";
    const autoCard = !wasContinuousPdf && this.plugin.store.settings.autoCardOnRegion;
    this.pushAnnotation(ann, { suppressNotice: autoCard });
    const added = this.cache.length > countBefore && this.cache.some(item => item.id === ann.id);
    this.showExcerptMenu(ann);
    // 区域摘录后默认直接生成摘录卡（可被「区域摘录自动成卡」开关关闭），方便拖到脑图
    let linkedCard: LinkedCardCreationRecord | undefined;
    if (autoCard) {
      linkedCard = this.makeCard(ann, "excerpt", false, true);
    }
    if (added && !wasContinuousPdf) {
      this.recordRegionExcerptCreate(ann, linkedCard);
    }
    if (this.penMode && this.penTool === "select") this.beginPenGesture();
  }
  protected recordRegionExcerptCreate(ann: Annotation, linkedCard?: LinkedCardCreationRecord): void {
    if (!this.docPath) return;
    this.recordEditChange({
      kind: "excerpt",
      mode: "create",
      sequence: ++this.editSequence,
      label: "添加区域摘录",
      docPath: this.docPath,
      docRevision: this.documentRevision,
      annotation: structuredClone(ann),
      insertIndex: this.cache.indexOf(ann),
      linkedCard,
    });
  }
  private prepareAnnotationDeletion(removed: Annotation[]): (() => void) | undefined {
    const { store } = this.plugin;
    const entries = this.cache.flatMap((annotation, index) => removed.includes(annotation)
      ? [{ annotation: structuredClone(annotation), index }] : []);
    if (!entries.length) return;
    const path = this.docPath, revision = this.documentRevision;
    const ids = new Set(entries.map(entry => entry.annotation.id));
    const cardIds = new Set(removed.map(ann => ann.cardId).filter((id): id is string => !!id));
    const savedCards = store.settings.syncDeleteCardOnSourceRemoval
      ? structuredClone(store.cards.filter(card => cardIds.has(card.id))) : [];
    const syncedIds = new Set(savedCards.map(card => card.id));
    const savedNodes = structuredClone(store.nodes.filter(node => syncedIds.has(node.cardId ?? "")));
    const savedNodeIds = new Set(savedNodes.map(node => node.id));
    const savedEdges = structuredClone((store.edges ?? []).filter(edge => savedNodeIds.has(edge.from) || savedNodeIds.has(edge.to)));
    const anchors = store.cards.flatMap(card => {
      const anchor = card.docPath === path && card.anchorAnnId && ids.has(card.anchorAnnId) ? card.anchorAnnId : undefined;
      const sources = (card.sources ?? []).flatMap((source, index) => source.docPath === path && source.anchorAnnId && ids.has(source.anchorAnnId)
        ? [{ index, anchor: source.anchorAnnId }] : []);
      return anchor || sources.length ? [{ id: card.id, anchor, sources }] : [];
    });
    return () => this.recordDocumentEdit("删除" + this.typeLabel(entries[0].annotation.type), async redo => {
      if (path !== this.docPath || revision !== this.documentRevision) throw new Error("文档已切换，标注删除撤销已取消");
      if (this.selectedAnnId && ids.has(this.selectedAnnId)) this.removePop();
      if (redo) {
        for (const { annotation } of entries) {
          const live = this.cache.find(item => item.id === annotation.id);
          if (!live || annotationContentFingerprint(live) !== annotationContentFingerprint(annotation)) {
            throw new Error("标注已变更，已取消重做删除");
          }
        }
        store.applyLinkedSilentMutation(() => {
          for (const { annotation } of entries) store.removeAnnotationLinks(annotation.docPath, annotation.id);
          this.removeCardsForAnnotations(savedCards.map(card => ({ cardId: card.id })));
        });
        this.cache = this.cache.filter(item => !ids.has(item.id));
      } else {
        for (const { annotation, index } of entries) {
          if (!this.cache.some(item => item.id === annotation.id)) {
            this.cache.splice(Math.min(index, this.cache.length), 0, structuredClone(annotation));
          }
        }
        store.applyLinkedSilentMutation(() => {
          for (const card of savedCards) if (!store.getCard(card.id)) store.addCard(structuredClone(card));
          for (const node of savedNodes) {
            if (!store.nodes.some(existing => existing.id === node.id)) store.addNode(structuredClone(node));
          }
          const nodeIds = new Set(store.nodes.map(node => node.id));
          for (const edge of savedEdges) {
            if (nodeIds.has(edge.from) && nodeIds.has(edge.to) && !store.edges.some(existing =>
              existing.from === edge.from && existing.to === edge.to)) {
              store.edges.push(structuredClone(edge));
            }
          }
          for (const link of anchors) {
            const card = store.getCard(link.id);
            if (!card) continue;
            if (link.anchor && card.docPath === path && !card.anchorAnnId) card.anchorAnnId = link.anchor;
            for (const { index, anchor } of link.sources) {
              const source = card.sources?.[index];
              if (source && source.docPath === path && !source.anchorAnnId) source.anchorAnnId = anchor;
            }
          }
        });
      }
      this.persist();
      this.onAnnotationsChanged();
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
    });
  }

  protected handleRecallClick(ann: Annotation, ev: MouseEvent): boolean {
    const t = ev.currentTarget as HTMLElement | null;
    const root = t?.closest(".ms-reader-root") as HTMLElement | null;
    if (root?.classList.contains("ms-recall") && t?.classList.contains("is-occluded")) {
      const key = t.dataset.recallKey ?? "excerpt:"+ann.id;
      if (this.recallAiHint && !this.recall.has(key)) {
        this.showRecallHint(ann, t, key);
        return true;
      }
      const canvas = this.plugin.store.canvases?.find(c => c.id === this.plugin.store.activeCanvasId);
      const single=this.recall.getOption("singleReveal") || (canvas?.singlePeek ?? false);
      if(single&&!this.recall.has(key))root.dispatchEvent(new CustomEvent("ms-recall-reveal",{bubbles:true,detail:{source:"reader"}}));
      this.recall.toggle(key,single);
      this.syncOcclusionElements();
      return true;
    }
    return false;
  }

  /** AI-hint mode reveals only after an explicit clue review. */
  private showRecallHint(ann: Annotation, target: HTMLElement, key: string): void {
    this.removeRecallHint();
    const card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    const node = card
      ? this.plugin.store.nodes.find(candidate => candidate.cardId === card.id && candidate.canvasId === this.plugin.store.activeCanvasId)
      : undefined;
    const parent = node?.parentId ? this.plugin.store.getNode(node.parentId) : undefined;
    const excerpt = ann.text.trim();
    const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
    const normalizedExcerpt = normalize(excerpt);
    const safeMetadata = (value: string) => !normalizedExcerpt || !normalize(value).includes(normalizedExcerpt);
    const language = this.recallHintLanguage === "auto" ? "zh" : this.recallHintLanguage;
    const request: RecallHintRequest = {
      title: card?.title && safeMetadata(card.title) ? card.title.trim() || undefined : undefined,
      parentTitle: parent?.title && safeMetadata(parent.title) ? parent.title.trim() || undefined : undefined,
      keywords: (card?.keywords ?? []).filter(safeMetadata),
      excerpt,
      excerptLength: excerpt.length,
      hasImage: !!ann.image,
      language,
    };
    const structured = this.recall.getOption("structuredHint") ? language === "en" ? [
      request.title ? `Key concept: ${request.title}` : "",
      request.parentTitle ? `Hierarchy: ${request.parentTitle}` : "",
      request.keywords.length ? `Related terms: ${request.keywords.slice(0, 4).join(", ")}` : "",
      request.excerpt ? `Context cue: this excerpt has about ${request.excerptLength} characters. Recall its definition or conclusion.` : "This is an image or area excerpt. Recall its surrounding context.",
    ].filter(Boolean) : [
      request.title ? `关键概念：${request.title}` : "",
      request.parentTitle ? `所在层级：${request.parentTitle}` : "",
      request.keywords.length ? `关联词：${request.keywords.slice(0, 4).join("、")}` : "",
      request.excerpt ? `内容提示：这段摘录约 ${request.excerptLength} 个字符，先回忆它所属的定义或结论。` : "这是一处图片或区域摘录，先回忆它所在的上下文。",
    ].filter(Boolean) : [language === "en" ? "Recall the concept and structure before revealing." : "先回忆这段内容所属的概念，再选择揭开。"];
    const hint = el("div", { class: "ms-recall-hint", role: "dialog", "aria-label": "AI 回忆提示" });
    const title = el("strong", { text: "回忆提示" });
    const text = el("p", { text: structured.slice(0, 2).join("\n") || (language === "en" ? "Recall the concept before revealing." : "先回忆这段内容所属的概念。") });
    const more = el("button", { type: "button", text: "再来一层", "aria-label": "显示更多回忆提示" });
    const reveal = el("button", { type: "button", text: "揭开", "aria-label": "揭开遮挡内容" });
    const close = el("button", { type: "button", text: "关闭", "aria-label": "关闭回忆提示" });
    more.addEventListener("click", () => {
      text.textContent = structured.join("\n");
      more.disabled = structured.length <= 2;
    });
    reveal.addEventListener("click", () => {
      this.removeRecallHint();
      const single=this.recall.getOption("singleReveal") || !!this.plugin.store.canvases?.find(c=>c.id===this.plugin.store.activeCanvasId)?.singlePeek;
      if(single&&!this.recall.has(key))target.closest(".ms-reader-root")?.dispatchEvent(new CustomEvent("ms-recall-reveal",{bubbles:true,detail:{source:"reader"}}));
      this.recall.toggle(key,single);
      this.syncOcclusionElements();
    });
    close.addEventListener("click", () => this.removeRecallHint());
    hint.append(title, text, el("div", { class: "ms-recall-hint-actions" }, [more, reveal, close]));
    document.body.append(hint);
    const bounds = target.getBoundingClientRect(), width = hint.getBoundingClientRect().width;
    hint.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, bounds.left + bounds.width / 2 - width / 2))}px`;
    hint.style.top = `${Math.max(8, Math.min(window.innerHeight - hint.getBoundingClientRect().height - 8, bounds.top - hint.getBoundingClientRect().height - 8))}px`;
    this.recallHintEl = hint;
    const revision = this.documentRevision, path = this.docPath;
    if (this.recall.getOption("onDeviceAiHint") && this.recallHintProvider) void this.recallHintProvider(request).then(result => {
      if (!hint.isConnected || revision !== this.documentRevision || path !== this.docPath || this.recallHintEl !== hint) return;
      const lines = result.lines.map(line => line.trim()).filter(Boolean).slice(0, 4);
      if (lines.length) text.textContent = lines.join("\n");
      hint.dataset.hintSource = result.source;
    }).catch(() => {
      if (hint.isConnected) hint.dataset.hintSource = "structured";
    });
  }

  private removeRecallHint(): void {
    this.recallHintEl?.remove();
    this.recallHintEl = null;
  }
  // ===== 点击标注（两控制器完全相同） =====
  private annotationMoreAnchor?: HTMLButtonElement;
  private sideNote?: { element: HTMLElement; commit: () => void };

  protected onAnnContextMenu(ann: Annotation, event: MouseEvent): void {
    if (event.defaultPrevented || !this.canPassTextMarks() || this.precisionEditCleanup ||
        !this.editableSelectionAnnotation(ann.id) || !this.isAnnotationVisible(ann)) return;
    event.preventDefault();
    this.onAnnClick(ann, event, { forceActionMenu: true, showSideNote: false });
  }

  protected onAnnClick(ann: Annotation, ev: MouseEvent, options?: AnnotationMenuOptions): void {
    ev.stopPropagation();
    if (this.isNotebookReference(ann)) return;
    if (ann.cardId && options?.syncDocumentSelection !== false) this.plugin.viewEvents?.onDocumentCardSelect?.(ann.cardId);
    if (this.handleRecallClick(ann, ev)) return;
    this.removePop();
    document.dispatchEvent(new Event("ms-reader-menu-opening"));
    const { store } = this.plugin;
    const scroll = this.getScrollContainer();
    const inReader = ev.target instanceof Node && scroll.contains(ev.target);
    this.selectedAnnId = ann.id;
    if (inReader) scroll.focus({ preventScroll: true });
    const mark = ev.target instanceof Element
      ? ev.target.closest<HTMLElement>(".ms-ann[data-ann-id],.ms-hl[data-ann-id]") : null;
    const point = new DOMRect(ev.clientX, ev.clientY);
    const anchor = () => {
      if (mark?.isConnected && mark.dataset.annId === ann.id) {
        const rects = Array.from(mark.getClientRects());
        return rects.find(rect => ev.clientX >= rect.left && ev.clientX <= rect.right &&
          ev.clientY >= rect.top && ev.clientY <= rect.bottom) ?? rects[0] ?? point;
      }
      const hits = scroll.querySelectorAll<HTMLElement>(`[data-ann-id="${CSS.escape(ann.id)}"]`);
      for (const hit of hits) {
        for (const rect of hit.getClientRects()) {
          if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) return rect;
        }
      }
      return point;
    };
    const noteOnly = store.settings.annotationLeftClickNoteOnly === true && !options?.forceActionMenu &&
      inReader && ev.button === 0 && !ann.overlay && ["highlight", "underline", "strike", "region", "note"].includes(ann.type);
    const pop = noteOnly ? undefined : el("div", { class: "ms-ann-pop", "aria-label": "标注操作" });
    const layout = () => {
      if (this.selectedAnnId === ann.id && !this.selectedAnnElements?.some(node => node.isConnected)) {
        this.selectedAnnElements = Array.from(scroll.querySelectorAll<HTMLElement>(`[data-ann-id="${CSS.escape(ann.id)}"]`));
        for (const element of this.selectedAnnElements) element.dataset.annSelected = "true";
      }
      if (pop) this.placeAnnotationMenu(pop, anchor(), ann.id);
      else if (this.sideNote) this.placeStandaloneSideNote(this.sideNote.element, anchor());
    };
    this.watchCompetingMenus();
    this.watchAnnotationPopup(layout);
    if (!pop) {
      this.showSideNotePopover(ann, anchor(), true);
      layout();
      return;
    }
    const configured = store.settings.annotationMenuActions;
    const custom = Array.isArray(configured)
      ? [...new Set(configured)].filter(id => Object.prototype.hasOwnProperty.call(ANNOTATION_MENU_CATALOG, id)) : [];
    const regular = ann.type !== "voice" && ann.type !== "pen";
    const compact = regular && store.settings.pageMenuLayout === "compact";
    const mk = (id: AnnotationMenuActionId, run: () => void, label: string = ANNOTATION_MENU_CATALOG[id][0], stay = false) => {
      const button = el("button", { type: "button", text: label, "data-ann-action": id });
      button.addEventListener("click", () => {
        if (!stay) this.removePop();
        run();
      });
      return button;
    };
    if (ann.type === "voice" && ann.audioPath) {
      pop.append(mk("play-voice", () => {const revision=this.documentRevision;this.closeMediaPlayer?.();void openMediaPlayer(this.plugin.app,ann.audioPath!,ann.mediaKind??"audio").then(close=>{if(revision!==this.documentRevision||this.disposed)close();else this.closeMediaPlayer=close;}).catch(error=>new Notice("播放失败："+String(error)));}));
      pop.append(mk("edit-transcript", () => this.editVoiceTranscript(ann)));
      pop.append(mk("transcribe", () => this.editVoiceTranscript(ann, true)));
    }
    if (ann.type !== "voice" && ann.type !== "pen") {
      pop.append(
        mk("excerpt-card", () => this.makeCard(ann, "excerpt")),
        mk("comment-card", () => this.makeCard(ann, "comment")),
        mk("flashcard", () => this.makeCard(ann, "flashcard")),
        mk("cloze-card", () => this.openAnnotationCloze(ann))
      );
      pop.append(mk("choose-excerpt-destination", () => {
        void this.chooseAnnotationExcerptDestination(ann).catch(error => new Notice("无法打开摘录位置：" + String(error)));
      }));
      const occlusionTarget = () => {
        const card = ann.cardId ? store.getCard(ann.cardId) : undefined;
        const node = card && store.nodes.find(n => n.cardId === card.id && n.canvasId === store.activeCanvasId);
        return { card, node };
      };
      const blocked = () => {
        const { card, node } = occlusionTarget();
        return !!(node?.occluded ?? card?.occluded);
      };
      const occlusion = mk("toggle-occlusion", () => {
        if (!occlusionTarget().card) this.makeCard(ann, "excerpt", true);
        const { card, node } = occlusionTarget();
        if (!card) return;
        if (node) store.toggleNodeOcclusion([node.id]); else store.toggleCardOcclusion([card.id]);
        this.syncOcclusionElements();
        if (custom.length) occlusion.setAttribute("aria-pressed", String(blocked()));
      }, undefined, !!custom.length);
      if (custom.length) occlusion.setAttribute("aria-pressed", String(blocked()));
      pop.append(occlusion);
      pop.append(mk("edit-note", () => this.editNote(ann), ann.noteText ? "编辑批注" : "加批注"));
      if (!ann.overlay && ann.type === "region" && this.canEditRegionSelection(ann)) {
        pop.append(mk("resize-selection", () => this.beginRegionResize(ann)), mk("reselect-region", () => this.beginRegionReselect(ann)));
      } else if (this.canReselectText(ann)) {
        pop.append(mk("reselect-text", () => this.beginTextReselect(ann)));
      }
      if (ann.type === "region") {
        pop.append(mk("add-to-mindmap", () => this.addRegionToMindmap(ann)));
      }
      const mapped=ann.cardId&&this.plugin.store.nodes.find(node=>node.cardId===ann.cardId&&node.canvasId===this.plugin.store.activeCanvasId);
      if(mapped)pop.append(mk("remove-from-mindmap",()=>{if(this.plugin.store.removeExcerptFromMindmap(mapped.id)){this.plugin.refreshMindmap();new Notice("已撤出脑图，文档标注保留");}}));
      Object.assign(pop.style, { flexWrap: "wrap", boxSizing: "border-box", maxWidth: "calc(100vw - 16px)" });
      pop.append(
        mk("open-mindmap", () => { void this.openAnnotationInMindmap(ann); }),
        mk("open-review", () => { void this.openAnnotationReview(ann); }),
        mk("view-card", () => { void this.openAnnotationCardDetail(ann); }),
      );
    } else if (ann.type === "pen") {
      pop.append(mk("ink-card", () => this.makeCard(ann, "excerpt")));
      if (ann.hostAnnotationId) {
        pop.append(mk("unbind-ink", () => { this.bindInkToHost(ann.id, undefined); }));
      }
      if (ann.sourceDocPath && ann.sourceDocId && ann.sourcePage) pop.append(mk("ink-source", () => {
        const workspace = this.plugin.studyWorkspace;
        if (!workspace) { new Notice("请在学习工作区中打开笔迹来源"); return; }
        void workspace.jumpToHandwritingSource(ann).catch(error => new Notice("无法跳转笔迹来源：" + String(error)));
      }));
    }
    pop.append(mk("delete", () => this.deleteAnn(ann)));
    const direct = Array.from(pop.querySelectorAll("button"));
    if (custom.length && regular) direct.push(this.annotationColorControl(ann, layout));
    const minimal = custom.length === MINIMAL_ANNOTATION_ACTIONS.length &&
      custom.every((id, index) => id === MINIMAL_ANNOTATION_ACTIONS[index]);
    const pinned = custom.length ? custom.filter(id => !(minimal && id === "excerpt-card" && ann.cardId && store.getCard(ann.cardId)))
      : compact ? COMPACT_ANNOTATION_ACTIONS : undefined;
    document.body.append(pop);
    this.popEl = pop;
    if (pinned) this.arrangeAnnotationMenu(pop, direct, pinned, !!custom.length, layout);
    layout();
    // PDF 在父方法返回后追加留白。标记其动作 ID，再按同一规则归入常用项或更多。
    queueMicrotask(() => {
      if (this.popEl !== pop) return;
      const lateAction = pop.querySelector<HTMLButtonElement>(":scope > button:not([data-ann-action])");
      if (!lateAction) return;
      lateAction.dataset.annAction = "extend";
      direct.push(lateAction);
      if (pinned) this.arrangeAnnotationMenu(pop, direct, pinned, !!custom.length, layout);
      layout();
    });
    if (regular && options?.showSideNote !== false && store.settings.annotationClickCommentPopover !== false) {
      this.showSideNotePopover(ann, anchor());
    }
  }

  private watchAnnotationPopup(layout: () => void): void {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      this.removePop();
    };
    window.addEventListener("scroll", layout, true);
    window.addEventListener("resize", layout);
    document.addEventListener("keydown", onEscape, true);
    this.closeSelectionPop = () => {
      window.removeEventListener("scroll", layout, true);
      window.removeEventListener("resize", layout);
      document.removeEventListener("keydown", onEscape, true);
    };
  }

  private annotationColorControl(ann: Annotation, layout: () => void): HTMLButtonElement {
    const button = el("button", { type: "button", "data-ann-action": "color", "aria-label": "标注颜色",
      "aria-expanded": "false", text: "颜色" });
    const dot = el("span", { "aria-hidden": "true", style: "display:inline-block;width:10px;height:10px;border-radius:50%;margin-left:4px;border:1px solid var(--background-modifier-border)" });
    dot.style.backgroundColor = ann.color;
    button.append(dot);
    button.addEventListener("click", () => {
      const pop = this.popEl;
      if (!pop) return;
      const existing = pop.querySelector(".ms-ann-colors");
      existing?.remove();
      button.setAttribute("aria-expanded", String(!existing));
      if (!existing) {
        const colors = el("div", { class: "ms-ann-colors", role: "group", "aria-label": "标注颜色",
          style: "display:flex;flex:1 0 100%;gap:4px;flex-wrap:wrap;padding:2px 0" });
        for (const color of new Set(this.plugin.store.getEffectiveSceneSettings().colors)) {
          const swatch = el("button", { type: "button", class: "ms-context-color", title: color,
            "aria-label": "标注颜色 " + color, "aria-pressed": String(ann.color === color),
            "data-ann-action": "color:" + color });
          swatch.style.backgroundColor = color;
          swatch.style.border = "1px solid var(--background-modifier-border)";
          swatch.style.outline = ann.color === color ? "2px solid var(--interactive-accent)" : "";
          swatch.addEventListener("click", () => {
            if (!this.cache.includes(ann)) return;
            if (ann.color !== color) {
              ann.color = color;
              this.persist();
              this.onAnnotationsChanged();
            }
            dot.style.backgroundColor = color;
            for (const item of colors.querySelectorAll("button")) {
              const selected = item === swatch;
              item.setAttribute("aria-pressed", String(selected));
              item.style.outline = selected ? "2px solid var(--interactive-accent)" : "";
            }
          });
          colors.append(swatch);
        }
        pop.append(colors);
      }
      layout();
    });
    return button;
  }

  private arrangeAnnotationMenu(pop: HTMLElement, controls: HTMLButtonElement[], primaryIds: readonly string[],
    custom: boolean, layout: () => void): void {
    const buttons = new Map(controls.map(button => [button.dataset.annAction, button]));
    const primary = primaryIds.flatMap(id => buttons.get(id) ?? []);
    const remaining = Object.entries(ANNOTATION_MENU_CATALOG).flatMap(([id, [, group]]) => {
      const button = buttons.get(id);
      return !button || primary.includes(button) ? [] : [{ group, button }];
    });
    const more = el("button", { type: "button", text: "更多 ▾", "data-ann-action": "more",
      "aria-haspopup": "menu", "aria-expanded": "false" });
    const customize = () => {
      this.removePop();
      openAnnotationToolbarCustomizer(this.plugin);
    };
    const groups = [...new Set(remaining.map(action => action.group))];
    if (custom) {
      more.removeAttribute("aria-haspopup");
      const overflow = el("div", { role: "group", "aria-label": "更多标注操作",
        style: "flex:1 0 100%;width:0;border-top:1px solid var(--divider-color);padding:4px 0" });
      for (const group of groups) {
        overflow.append(el("div", { text: group, style: "padding:4px 6px;color:var(--text-muted);font-size:11px" }));
        overflow.append(el("div", { style: "display:flex;flex-wrap:wrap" },
          remaining.filter(action => action.group === group).map(action => action.button)));
      }
      const configure = el("button", { type: "button", text: "自定义常用工具…", "data-ann-action": "customize" });
      configure.addEventListener("click", customize);
      overflow.append(configure);
      more.addEventListener("click", () => {
        if (overflow.isConnected) overflow.remove();
        else pop.append(overflow);
        more.setAttribute("aria-expanded", String(overflow.isConnected));
        layout();
      });
      pop.style.flexWrap = "wrap";
      pop.replaceChildren(...primary, more);
      return;
    }
    more.addEventListener("click", () => {
      showToolbarMenu(more, menu => {
        for (const group of groups) {
          menu.addItem(item => item.setTitle(group).setIsLabel(true));
          addToolbarMenuControls(menu, remaining.filter(action => action.group === group).map(action => action.button));
        }
        menu.addItem(item => item.setTitle("自定义常用工具…").onClick(customize));
      });
      this.removePop();
      this.annotationMoreAnchor = more;
    });
    pop.replaceChildren(...primary, more);
  }

  private placeAnnotationMenu(pop: HTMLElement, anchor: DOMRect, annId: string): void {
    const { innerWidth: width, innerHeight: height } = window;
    Object.assign(pop.style, { width: "max-content", maxWidth: "calc(100vw - 16px)", boxSizing: "border-box",
      maxHeight: this.sideNote ? `${Math.max(0, (height - 24) / 2)}px` : "calc(100vh - 16px)", overflow: "auto" });
    const { width: popWidth, height: popHeight } = pop.getBoundingClientRect();
    const clamp = (value: number, limit: number) => Math.max(8, Math.min(value, limit - 8));
    const x = clamp(anchor.left, width - popWidth);
    const belowAnchor = anchor.bottom + 8, aboveAnchor = anchor.top - popHeight - 8;
    const fits = (top: number) => top >= 8 && top + popHeight <= height - 8;
    const nearbyMarks = [...this.getScrollContainer().querySelectorAll<HTMLElement>(".ms-ann[data-ann-id],.ms-hl[data-ann-id]")]
      .filter(mark => mark.dataset.annId !== annId)
      .map(mark => mark.getBoundingClientRect())
      .filter(rect => rect.width && rect.height && rect.left < x + popWidth && rect.right > x && rect.bottom > 8 && rect.top < height - 8);
    const clearOfMarks = (top: number) => fits(top) &&
      !nearbyMarks.some(rect => top < rect.bottom && top + popHeight > rect.top);
    // 紧邻的标注各自保留点击区域。正上方和正下方都被占用时，查找最近的空隙。
    const gaps = () => nearbyMarks.flatMap(rect => [rect.bottom + 8, rect.top - popHeight - 8])
      .sort((a, b) => Math.abs(a - belowAnchor) - Math.abs(b - belowAnchor));
    let y = [belowAnchor, aboveAnchor].find(clearOfMarks) ?? gaps().find(clearOfMarks) ??
      clamp(fits(belowAnchor) ? belowAnchor : aboveAnchor, height - popHeight);
    const note = this.sideNote?.element;
    if (note) {
      note.style.maxHeight = `${Math.min(220, Math.max(0, (height - 24) / 2))}px`;
      const box = note.getBoundingClientRect();
      const right = anchor.right + 10, left = anchor.left - box.width - 10;
      const noteX = clamp(right + box.width <= width - 8 ? right : left, width - box.width);
      let noteY = clamp(anchor.top, height - box.height);
      if (noteX < x + popWidth && noteX + box.width > x && noteY < y + popHeight && noteY + box.height > y) {
        const below = y + popHeight + 8, noteAbove = y - box.height - 8;
        if (below + box.height <= height - 8) noteY = below;
        else if (noteAbove >= 8) noteY = noteAbove;
        else { y = 8; noteY = y + popHeight + 8; }
      }
      note.style.left = `${noteX}px`;
      note.style.top = `${noteY}px`;
    }
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;
  }

  private placeStandaloneSideNote(note: HTMLElement, anchor: DOMRect): void {
    note.style.maxHeight = `${Math.min(220, Math.max(0, window.innerHeight - 16))}px`;
    const box = note.getBoundingClientRect();
    const right = anchor.right + 10, left = anchor.left - box.width - 10;
    const x = right + box.width <= window.innerWidth - 8 ? right : left;
    note.style.left = `${Math.max(8, Math.min(x, window.innerWidth - box.width - 8))}px`;
    note.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - box.height - 8))}px`;
  }

  private showSideNotePopover(ann: Annotation, anchorRect: DOMRect, standalone = false): void {
    if (!this.cache.includes(ann)) return;
    const pop = this.popEl;
    const element = el("div", { class: "ms-ann-side-note", role: "region", "aria-label": "批注",
      style: "position:fixed;z-index:9999;box-sizing:border-box;width:min(236px,calc(100vw - 16px));max-height:220px;overflow:auto;padding:8px;display:grid;gap:4px;background:var(--background-primary);color:var(--text-normal);border:1px solid var(--divider-color);border-radius:8px;box-shadow:0 4px 16px #0004" });
    const text = el("textarea", { "aria-label": "快速批注", placeholder: "输入批注…", rows: 3,
      style: "width:100%;min-width:0;box-sizing:border-box;resize:vertical;font:inherit" });
    let saved = ann.noteText;
    text.value = saved ?? "";
    const status = el("span", { role: "status", style: "font-size:11px;color:var(--text-muted)" });
    const close = el("button", { type: "button", "aria-label": "关闭快速批注", text: "×",
      style: "min-width:24px;min-height:24px;padding:0" });
    const commit = () => {
      const value = text.value.trim() ? text.value : "";
      if (value === (saved ?? "")) return;
      const current = this.cache.find(item => item.id === ann.id);
      if (current !== ann || current.noteText !== saved || current.mediaDeleted || current.overlay?.deleted) {
        status.textContent = "批注已变化，请重新打开";
        return;
      }
      this.commitAnnotationNoteEdit(current, value);
      if (current.noteText !== value) {
        status.textContent = "批注未保存";
        return;
      }
      saved = current.noteText;
      status.textContent = "已保存";
    };
    text.addEventListener("input", () => { status.textContent = "待保存"; });
    text.addEventListener("blur", commit);
    text.addEventListener("keydown", event => {
      if (event.isComposing || event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      commit();
    });
    close.addEventListener("click", () => this.removePop());
    element.append(el("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:4px" }, [
      el("span", { text: "快速批注" }), close,
    ]), text, status);
    document.body.append(element);
    this.sideNote = { element, commit };
    if (standalone) {
      this.placeStandaloneSideNote(element, anchorRect);
      text.focus({ preventScroll: true });
    } else if (pop) this.placeAnnotationMenu(pop, anchorRect, ann.id);
  }

  private annotationExcerptCard(ann: Annotation): Card {
    const existing = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    const card = existing ?? this.makeCard(ann, "excerpt", true, false, undefined, true)?.card;
    if (!card) throw new Error("无法生成摘录卡片");
    return card;
  }

  private async openAnnotationInMindmap(ann: Annotation): Promise<void> {
    try {
      const card = this.annotationExcerptCard(ann);
      if (!await this.plugin.openCardInMindmap(card.id, ann.docPath, { ensureNode: true })) {
        throw new Error("当前脑图中找不到这张卡");
      }
    } catch (error) { new Notice("无法在脑图中查看摘录：" + String(error)); }
  }

  private async openAnnotationReview(ann: Annotation): Promise<void> {
    try {
      const card = this.annotationExcerptCard(ann);
      const { openSingleCardReview } = await import("../review/reviewView");
      await openSingleCardReview(this.plugin, card.id);
    } catch (error) { new Notice("无法打开复习卡：" + String(error)); }
  }

  private async openAnnotationCardDetail(ann: Annotation): Promise<void> {
    try {
      const card = this.annotationExcerptCard(ann);
      const { openDetail } = await import("../cards/cardView");
      openDetail(this.plugin, card, () => { this.plugin.refreshMindmap(); this.plugin.refreshSidebar(); });
    } catch (error) { new Notice("无法查看卡片：" + String(error)); }
  }

  private openAnnotationCloze(ann: Annotation): void {
    const store = this.plugin.store;
    const existing = ann.cardId ? store.getCard(ann.cardId) : undefined;
    const id = existing?.id ?? store.libraryTransaction("生成填空卡", () => this.makeCard(ann, "flashcard", true)?.card.id);
    if (id) this.openClozeCard(id);
  }

  private openClozeCard(cardId: string): void {
    const revision = this.documentRevision;
    void import("../cards/cardView").then(({ openDetail }) => {
      if (revision !== this.documentRevision || this.disposed || this.releasing) return;
      const card = this.plugin.store.getCard(cardId);
      if (!card) return;
      const refresh = () => { this.plugin.refreshMindmap(); this.plugin.refreshSidebar(); };
      openDetail(this.plugin, card, refresh, { focusCloze: true });
    }).catch(error => new Notice("无法打开填空卡：" + String(error)));
  }

  private async pickDirectExcerptDestination(
    choose: (destination: DirectExcerptDestination, move: typeof import("../mindmap/mindmapRenderer").moveMindmapNodesToParent) => void,
    movingNodeId?: string,
  ): Promise<void> {
    const { openExcerptNodePicker, moveMindmapNodesToParent } = await import("../mindmap/mindmapRenderer");
    if (this.disposed || this.releasing) return;
    const canvasId = this.docPath ? this.excerptCanvasId(this.docPath) : undefined;
    openExcerptNodePicker(this.plugin.store, "选择摘录位置", (parent, canvasId) => {
      const destination: DirectExcerptDestination = parent
        ? { mode: "last", canvasId, nodeId: parent.id, asChild: true } : { mode: "last", canvasId };
      choose(destination, moveMindmapNodesToParent);
    }, { rootLabel: "设为独立根节点（后续跟在旁边）", movingNodeId,
      canvasId: canvasId === this.plugin.store.activeCanvasId ? undefined : canvasId });
  }

  private chooseAnnotationExcerptDestination(ann: Annotation): Promise<void> {
    const store = this.plugin.store, revision = this.documentRevision;
    const canvasId = this.excerptCanvasId(ann.docPath);
    const currentNode = () => store.nodes.find(node =>
      !!ann.cardId && node.cardId === ann.cardId && node.canvasId === canvasId && !node.hidden);
    return this.pickDirectExcerptDestination((destination, move) => {
      if (this.disposed || this.releasing || revision !== this.documentRevision || !this.cache.includes(ann)) return;
      const card = ann.cardId ? store.getCard(ann.cardId) : undefined;
      if (!card) { this.makeCard(ann, "excerpt", true, false, destination); return; }
      const setId = excerptStudySet(store, destination.canvasId)?.id;
      if (!setId) return;
      store.libraryTransaction("选择摘录位置", () => {
        store.updateStudySet(setId, { excerptDestination: destination });
        const node = currentNode();
        if (!node) { this.addCardToMindmap(card, !destination.nodeId, destination.canvasId); return; }
        const parent = destination.nodeId ? store.getNode(destination.nodeId)! : null;
        move(store, store.nodes.filter(item => item.canvasId === destination.canvasId), [node], parent,
          this.plugin.studyWorkspace?.getMindmapNodeBounds?.(destination.canvasId));
        advanceLastExcerptDestination(store, setId, destination.canvasId, node.id);
      });
      this.plugin.refreshMindmap();
      showExcerptNotice(this.plugin, card.id);
    }, currentNode()?.id);
  }

  protected makeCard(ann: Annotation, type: CardType, silent = false, linkedToReaderEdit = false,
    directDestination?: DirectExcerptDestination, suppressNotice = false): LinkedCardCreationRecord | undefined {
    const front =
      ann.overlay?.kind === "image" ? ann.text || "[图片批注]" : ann.overlay?.kind === "text" ? ann.text : ann.type === "voice"
        ? "[语音批注]"
        : ann.type === "pen"
        ? "[手写批注]"
        : ann.type === "region"
        ? ann.text || "[区域摘录]"
        : ann.type === "note" && ann.noteText
        ? ann.noteText
        : ann.text;
    const card: Card = {
      id: uid("card"),
      docPath: ann.docPath,
      type,
      color: ann.color,
      front,
      back: ann.type !== "note" && ann.noteText?.trim() ? ann.noteText : type === "flashcard" ? "" : undefined,
      links: [],
      tags: [],
      anchorAnnId: ann.id,
      page: ann.page,
      image: ann.image,
      images: ann.images,
      excerptBlocks: ann.excerptBlocks,
      createdAt: todayStr(),
    };
    const store = this.plugin.store;
    const canvasId = directDestination?.canvasId ?? this.excerptCanvasId(ann.docPath);
    const beforeNodeIds = new Set((store.nodes ?? []).map(n => n.id));
    const beforePositions = linkedToReaderEdit
      ? new Map(store.nodes.filter(n => n.canvasId === canvasId)
        .map(({ id, x, y, order }) => [id, { x, y, order }])) : undefined;
    const beforePendingIds = new Set((store.reviewPending ?? []).map(p => p.id));
    const beforeSrsKeys = new Set(Object.keys(store.srs ?? {}));
    const beforeLogIds = new Set((store.reviewLogs ?? []).map(l => l.id));
    const beforeDeckMembership = new Map((store.reviewDecks ?? []).map(d => [d.id, d.cardIds.includes(card.id)]));
    const set = excerptStudySet(store, canvasId);
    const priorDestination = set?.excerptDestination;
    let autoReviewNotice = "";
    const run = () => {
      store.addCard(card);
      ann.cardId = card.id;
      if (directDestination && set) store.updateStudySet(set.id, { excerptDestination: directDestination });
      const destinationMode = set?.excerptDestination?.mode;
      if (destinationMode === "mindmap" || destinationMode === "free" || destinationMode === "parent" || destinationMode === "last" ||
          destinationMode !== "document" && store.settings?.autoNodeOnCard) {
        this.addCardToMindmap(card, !!directDestination && !directDestination.nodeId, canvasId);
      }
      if (store.settings?.autoReview) {
        const deck = store.reviewDeckForStudySet(set?.id);
        if (deck) {
          try {
            const rows = store.enqueueReviewInDeck([card.id], deck.id, canvasId);
            autoReviewNotice = rows.length ? `已加入复习卡组「${deck.name}」` : "未加入复习：当前卡组不可用";
          } catch (error) { autoReviewNotice = `未加入复习：${String(error)}`; }
        } else autoReviewNotice = "未加入复习：当前学习集没有可用复习卡组";
      }
    };
    if (linkedToReaderEdit && typeof store.applyLinkedSilentMutation === "function") store.applyLinkedSilentMutation(run);
    else if (!linkedToReaderEdit && typeof store.libraryTransaction === "function") store.libraryTransaction("生成卡片", run);
    else run();
    this.persist();
    this.plugin.refreshSidebar();
    const createdNodes = (store.nodes ?? []).filter(n => !beforeNodeIds.has(n.id)).map(n => structuredClone(n));
    const auxiliaryNodeIds = createdNodes.filter(n => n.cardId !== card.id).map(n => n.id);
    const moves = beforePositions ? store.nodes.flatMap(({ id, canvasId, parentId, x, y, order }) => {
      const before = beforePositions.get(id);
      const after = { x, y, order };
      return before && (before.x !== x || before.y !== y || before.order !== order)
        ? [{ id, canvasId, parentId, before, after }] : [];
    }) : [];
    const nextDestination = set?.excerptDestination;
    const lastDestination = set && nextDestination && createdNodes.some(node => node.id === nextDestination.nodeId)
      ? { studySetId: set.id, before: priorDestination, after: nextDestination } : undefined;
    if (lastDestination) store.save("workspaceMeta");
    const createdPending = (store.reviewPending ?? []).filter(p => !beforePendingIds.has(p.id)).map(p => structuredClone(p));
    const reviewPendingIds = createdPending.map(p => p.id);
    const initialSrs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(store.srs ?? {})) {
      if (!beforeSrsKeys.has(k)) initialSrs[k] = structuredClone(v);
    }
    const initialReviewLogs = (store.reviewLogs ?? []).filter(l => !beforeLogIds.has(l.id)).map(l => structuredClone(l));
    const initialDeckIds = (store.reviewDecks ?? []).filter(d => !beforeDeckMembership.get(d.id) && d.cardIds.includes(card.id)).map(d => d.id);
    if (!suppressNotice) {
      if (type === "excerpt") {
        // 5.0.2：摘录提示带「定位」动作；不自动切换视图。
        const notice = showExcerptNotice(this.plugin, card.id);
        if (autoReviewNotice) {
          if (linkedToReaderEdit) notice.noticeEl?.append(document.createTextNode(" " + autoReviewNotice));
          else new Notice(autoReviewNotice);
        }
      } else if (!silent) {
        const label = type === "comment" ? "评论卡" : "闪卡";
        new Notice(`已生成${label}，可在侧边栏「卡片」或脑图拖拽使用${autoReviewNotice ? `；${autoReviewNotice}` : ""}`);
      } else {
        // 5.0.2：自动摘录只给“可定位”的提示，不抢阅读视图。
        const notice = showExcerptNotice(this.plugin, card.id);
        if (autoReviewNotice.startsWith("未加入复习")) notice.noticeEl?.append(document.createTextNode(" " + autoReviewNotice));
      }
    }
    return {
      card: structuredClone(card),
      fingerprint: cardContentFingerprint(card),
      nodes: createdNodes,
      auxiliaryNodeIds,
      reviewPendingIds,
      initialSrs: Object.keys(initialSrs).length ? initialSrs : undefined,
      initialReviewLogs: initialReviewLogs.length ? initialReviewLogs : undefined,
      initialReviewPending: createdPending.length ? createdPending : undefined,
      initialDeckIds: initialDeckIds.length ? initialDeckIds : undefined,
      lastDestination,
      nodeMoves: moves.length ? moves : undefined,
    };
  }

  protected editNote(ann: Annotation): void {
    const revision = this.documentRevision;
    const before = ann.noteText;
    openTextModal({
      title: before ? "编辑批注" : "加批注",
      placeholder: "输入你的批注内容…",
      initial: before ?? "",
      onOk: (v) => {
        const current = this.cache.find(item => item.id === ann.id);
        if (this.disposed || this.releasing || revision !== this.documentRevision || !current ||
            this.isNotebookReference(current) || !this.isAnnotationVisible(current) || current.noteText !== before) {
          new Notice("批注来源已变化，请重新打开批注");
          return;
        }
        this.commitAnnotationNoteEdit(current, v);
      },
    });
  }

  protected commitAnnotationNoteEdit(ann: Annotation, nextValue: string): void {
    const beforeNote = ann.noteText ?? "";
    const afterNote = nextValue.trim() ? nextValue : "";
    if (beforeNote === afterNote) return;

    const { store } = this.plugin;
    const path = this.docPath, revision = this.documentRevision;
    const card = ann.cardId ? store.getCard(ann.cardId) : undefined;
    const beforeBack = card?.back;
    let afterBack = beforeBack;
    const separator = "\n\n";
    if (card && (beforeBack ?? "") === beforeNote) {
      afterBack = afterNote || undefined;
    } else if (beforeBack && !beforeNote && afterNote) {
      afterBack = beforeBack + separator + afterNote;
    } else if (beforeBack && beforeNote) {
      // 只替换边界完整且唯一的旧批注。多处相同内容无法确定归属。
      let match = -1;
      for (let start = beforeBack.indexOf(beforeNote); start >= 0; start = beforeBack.indexOf(beforeNote, start + 1)) {
        const end = start + beforeNote.length;
        if ((start > 0 && beforeBack.slice(start - separator.length, start) !== separator) ||
            (end < beforeBack.length && !beforeBack.startsWith(separator, end))) continue;
        if (match >= 0) { match = -1; break; }
        match = start;
      }
      if (match >= 0) {
        const end = match + beforeNote.length;
        if (afterNote) afterBack = beforeBack.slice(0, match) + afterNote + beforeBack.slice(end);
        else if (match > 0) afterBack = beforeBack.slice(0, match - separator.length) + beforeBack.slice(end);
        else afterBack = beforeBack.slice(end + separator.length);
      }
    }

    const apply = (current: Annotation, note: string, expectedBack: Card["back"], back: Card["back"]) => {
      const liveCard = card && current.cardId === card.id ? store.getCard(card.id) : undefined;
      if (liveCard && back !== expectedBack && liveCard.back === expectedBack) {
        store.applyLinkedSilentMutation(() => store.updateCard(liveCard.id, { back }));
      }
      current.noteText = note;
      this.persist();
      this.afterNoteEdited(current);
      for (const region of this.getScrollContainer().querySelectorAll<HTMLElement>(
        `.ms-ann-region[data-ann-id="${CSS.escape(current.id)}"]`,
      )) region.title = note || current.text.slice(0, 120) || "区域摘录";
      if (this.selectedAnnId === current.id) {
        const edit = this.popEl?.querySelector('[data-ann-action="edit-note"]');
        if (edit) edit.textContent = note ? "编辑批注" : "加批注";
      }
      this.plugin.refreshMindmap();
      this.plugin.refreshSidebar();
    };
    try { apply(ann, afterNote, beforeBack, afterBack); }
    catch (error) { new Notice(String(error)); return; }
    this.recordDocumentEdit("编辑批注", async redo => {
      const current = this.cache.find(item => item.id === ann.id);
      if (path !== this.docPath || revision !== this.documentRevision || !current ||
          this.isNotebookReference(current) || !this.isAnnotationVisible(current) ||
          (current.noteText ?? "") !== (redo ? beforeNote : afterNote)) {
        throw new Error("文档或批注已变化，无法撤销或重做");
      }
      if (redo) apply(current, afterNote, beforeBack, afterBack);
      else apply(current, beforeNote, afterBack, beforeBack);
    });
  }

  private editVoiceTranscript(ann: Annotation, automatic = false): void {
    const path=this.docPath,revision=this.documentRevision,before=ann.noteText;
    const abort=new AbortController();
    const {modal,close}=createModal("录音转写文字",()=>abort.abort());
    modal.setAttribute("role","dialog");modal.setAttribute("aria-label","录音转写文字");
    const text=el("textarea",{"aria-label":"录音转写内容",placeholder:"粘贴已完成的转写文字…",style:"width:100%;min-height:160px"}) as HTMLTextAreaElement;
    text.value=before??"";
    const save=el("button",{text:"保存","aria-label":"保存转写文字"});
    const status=el("p",{role:"status",text:"可在本机自动识别或粘贴文字；仅点击保存后修改批注，不上传音频。"});
    const run=el("button",{text:"本地自动转写","aria-label":"开始本地自动转写"}) as HTMLButtonElement;
    const recognize=async()=>{
      if(run.disabled||abort.signal.aborted)return;
      run.disabled=true;(save as HTMLButtonElement).disabled=true;text.disabled=true;
      try{
        const result=await transcribeVoice(this.plugin.app,ann.audioPath!,abort.signal,message=>{status.textContent=message;});
        if(!abort.signal.aborted){text.value=result;status.textContent="本地识别完成，请校对后保存；已有转写尚未修改。";}
      }catch(error){if(!abort.signal.aborted)status.textContent=(error as Error).message||String(error);}
      finally{run.disabled=false;(save as HTMLButtonElement).disabled=false;text.disabled=false;}
    };
    run.addEventListener("click",()=>{void recognize();});
    save.addEventListener("click",()=>{
      const current=this.cache.find(item=>item.id===ann.id);
      if(this.docPath!==path||revision!==this.documentRevision||!current||current.mediaDeleted||current.noteText!==before){new Notice("录音来源已变化，请关闭后重新打开；输入文字仍保留在此窗口");return;}
      const after=text.value||undefined;if(after===before){close();return;}
      current.noteText=after;this.persist();this.onAnnotationsChanged();
      this.recordDocumentEdit("编辑录音转写",async redo=>{
        const target=this.cache.find(item=>item.id===ann.id);
        if(this.docPath!==path||revision!==this.documentRevision||!target||target.mediaDeleted||target.noteText!==(redo?before:after))throw new Error("录音转写已在其他视图修改");
        target.noteText=redo?after:before;this.persist();this.onAnnotationsChanged();
      });close();
    });
    const cancel=el("button",{text:"取消"});cancel.addEventListener("click",close);
    modal.append(status,text,run,save,cancel);text.focus();if(automatic)void recognize();
  }

  protected deleteAnn(ann: Annotation, readerHistoryOnly = false): void {
    if(ann.mediaKind || ann.type === "voice" && ann.audioPath){ann.mediaDeleted=true;this.recordMediaEdit(ann,false);this.persist();this.removeAnnotationEl(ann);return;}
    const removed: Annotation[] = [ann];
    if (ann.overlay) {
      for (const pen of this.getBoundPenAnnotations(ann.id, annotationNotebook(ann))) removed.push(pen);
    }
    const recordDeletion = this.prepareAnnotationDeletion(removed);
    const { store } = this.plugin;
    const unlink = () => {
      for (const item of removed) store.removeAnnotationLinks(item.docPath, item.id);
      if (store.settings.syncDeleteCardOnSourceRemoval) this.removeCardsForAnnotations(removed);
    };
    if (readerHistoryOnly) store.applyLinkedSilentMutation(unlink);
    else unlink();
    for (const item of removed) {
      const index = this.cache.findIndex(candidate => candidate.id === item.id);
      if (index >= 0) this.cache.splice(index, 1);
    }
    this.persist();
    for (const item of removed) this.removeAnnotationEl(item);
    recordDeletion?.();
  }

  /** 学习集「同步删除卡片」：源标注删除时移除其卡片与被引用的脑图节点。 */
  protected removeCardsForAnnotations(annotations: Pick<Annotation, "cardId">[]): void {
    const ids = new Set(annotations.map(ann => ann.cardId).filter((id): id is string => !!id));
    if (!ids.size) return;
    this.plugin.store.libraryTransaction("同步删除卡片", () => {
      for (const cardId of ids) {
        for (const node of [...this.plugin.store.nodes].filter(node => node.cardId === cardId)) this.plugin.store.removeExcerptFromMindmap(node.id);
        this.plugin.store.removeCard(cardId);
      }
    });
  }

  protected typeLabel(t: AnnotationType): string {
    return t === "highlight"
      ? "高亮"
      : t === "underline"
      ? "下划线"
      : t === "strike"
      ? "删除线"
      : t === "note"
      ? "批注"
      : t === "voice"
      ? "语音"
      : t === "region"
      ? "区域摘录"
      : "手写";
  }

  private excerptCanvasId(docPath: string): string | undefined {
    const { store } = this.plugin;
    return this.getScrollContainer?.()?.closest?.(".ms-study-workspace")
      ? store.activeCanvasId : excerptDocumentCanvasId(store, docPath);
  }

  /** 把卡片同步到当前文档脑图（仿 MarginNote：摘录即节点，实时联动）。已存在对应节点则跳过。 */
  protected addCardToMindmap(card: Card, detached = false, canvasId = this.excerptCanvasId(card.docPath)): void {
    const docPath = card.docPath, store = this.plugin.store;
    if (store.nodes.some((n) => n.cardId === card.id && n.canvasId === canvasId && !n.hidden)) return;
    const set = excerptStudySet(store, canvasId);
    const mode = effectiveExcerptMode(store, set);
    if (mode === "document") return;
    const bounds = this.plugin.studyWorkspace?.getMindmapNodeBounds?.(canvasId);
    // 旧阅读器适配器缺少模式接口时沿用默认落点。
    if (mode === "free") {
      const position = this.freeExcerptPosition(canvasId, bounds);
      const rootCount = store.nodes.filter(node => node.parentId === null && node.canvasId === canvasId).length;
      store.addNode(this.placeExcerptNode({
        id: uid("node"), parentId: null, title: card.front.slice(0, 60), cardId: card.id,
        canvasId, docPath, image: card.image, collapsed: false,
        ...position, color: this.branchColor(rootCount),
      }, bounds));
      this.plugin.refreshMindmap();
      return;
    }
    const add = (arrange: boolean) => {
      const selected = mode === "selection" || mode === "last" ? this.plugin.studyWorkspace?.excerptPlacement?.() : undefined;
      const placement = detached ? { parentId: null, advanceLast: true } : connectedExcerptPlacement(
        store, canvasId, card, selected?.parentId, () => this.ensureRoot(docPath, canvasId),
        chapter => store.addNode(placeConnectedExcerptNode(store, { ...chapter, color: this.branchColor(1) }, null, bounds)),
      );
      const { parentId, pinned } = placement;
      const anchor = detached ? this.freeExcerptPosition(canvasId, bounds)
        : selected?.parentId === parentId ? selected : undefined;
      const siblings = store.nodes.filter(node => node.parentId === parentId && node.canvasId === canvasId);
      const node: MindNode = {
        id: uid("node"), parentId, title: card.front.slice(0, 60), cardId: card.id,
        canvasId, docPath, image: card.image, collapsed: false,
        x: pinned?.x ?? anchor?.x ?? (detached ? 40 : 320),
        y: pinned ? pinned.y + 150 : anchor?.y ?? 40,
        color: this.branchColor(siblings.length),
      };
      const positioned = placeConnectedExcerptNode(store, node, placement, bounds);
      insertExcerptNode(store, positioned, pinned);
      if (arrange) arrangeExcerptBranch(store, positioned, bounds);
      if (placement.advanceLast) advanceLastExcerptDestination(store, set?.id, node.canvasId, node.id);
    };
    if (typeof store.libraryTransaction === "function") {
      store.libraryTransaction(mode === "last" ? "添加跟随摘录" : "添加摘录到脑图", () => add(true));
    } else add(false);
    this.plugin.refreshMindmap();
  }

  private freeExcerptPosition(canvasId: string | undefined, live?: ReadonlyMap<string, NodeBounds>): Pick<NodeBounds, "x" | "y"> {
    const { store } = this.plugin;
    const anchor: (Pick<NodeBounds, "x" | "y"> & { viewport?: NodeBounds }) | undefined =
      canvasId === store.activeCanvasId ? this.plugin.studyWorkspace?.freeExcerptAnchor?.() : undefined;
    // Store 按入图顺序追加节点。调序不改变最近一次摘录。
    for (let index = store.nodes.length - 1; index >= 0; index--) {
      const node = store.nodes[index];
      if (node.canvasId !== canvasId || node.parentId !== null || node.hidden || !node.cardId) continue;
      const card = store.getCard(node.cardId);
      if (!card || card.groupId || (card.type !== "excerpt" && !card.anchorAnnId)) continue;
      const { width, height } = live?.get(node.id) ?? estimateNodeBounds(store, node);
      if (anchor?.viewport && !nodeBoundsOverlap({ x: node.x, y: node.y, width, height }, anchor.viewport)
          && Math.hypot(node.x - anchor.x, node.y - anchor.y) > anchor.viewport.width) break;
      return { x: node.x, y: node.y + height + NODE_VERTICAL_GAP };
    }
    return { x: anchor?.x ?? 40, y: anchor?.y ?? 40 };
  }

  /** 柔和分支色板（MarginNote 风格 pastel cards） */
  private branchColor(index: number): string {
    const palette = [
      "#ffe8d6", // 暖橙
      "#ffd6e0", // 粉红
      "#d4f5d4", // 浅绿
      "#d4e5ff", // 浅蓝
      "#f0d4ff", // 浅紫
      "#fff2cc", // 浅黄
      "#e2f0cb", // 青绿
      "#cfe8fc", // 天蓝
    ];
    return palette[index % palette.length];
  }

  /** 把区域摘录对应的卡片加入当前文档脑图（无卡片时自动建摘录卡） */
  protected addRegionToMindmap(ann: Annotation): void {
    let card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    if (!card) {
      this.makeCard(ann, "excerpt", true);
      card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    }
    if (!card) return;
    if (this.plugin.store.nodes.some((n) => n.cardId === card!.id && n.canvasId === this.excerptCanvasId(ann.docPath) && !n.hidden)) {
      new Notice("该摘录已在脑图中");
      return;
    }
    this.addCardToMindmap(card);
    this.plugin.sidebar?.setTab("mindmap");
    new Notice("已加入脑图");
  }

  private ensureRoot(docPath: string, canvasId?: string): string {
    const existing = this.plugin.store.nodes.find((n) => n.docPath === docPath && n.parentId === null && !n.cardId && n.canvasId === canvasId && !n.hidden);
    if (existing) return existing.id;
    const id = uid("node");
    const basename = docPath.split("/").pop()?.replace(/\.(pdf|docx)$/i, "") ?? docPath;
    this.plugin.store.addNode(this.placeExcerptNode({
      id,
      parentId: null,
      title: basename,
      docPath,
      canvasId,
      collapsed: false,
      x: 40,
      y: 40,
      color: this.branchColor(0),
    }));
    return id;
  }

  private placeExcerptNode(node: MindNode, live = this.plugin.studyWorkspace?.getMindmapNodeBounds?.(node.canvasId)): MindNode {
    return placeNode(this.plugin.store, node, live);
  }

  protected persist(): void {
    if (!this.docPath) return;
    this.saving = true;
    try { this.plugin.store.saveAnnotationsDebounced(this.docPath, this.cache); }
    finally { this.saving = false; }
  }

  protected removePop(): void {
    this.selectedAnnId = null;
    for (const element of this.selectedAnnElements ?? []) delete element.dataset.annSelected;
    this.selectedAnnElements = undefined;
    const note = this.sideNote;
    this.sideNote = undefined;
    if (note) {
      note.commit();
      note.element.remove();
    }
    if (this.annotationMoreAnchor) {
      closeToolbarMenu(this.annotationMoreAnchor);
      this.annotationMoreAnchor = undefined;
    }
    this.activePopSelection = null;
    this.closeCompetingMenuListener?.();this.closeCompetingMenuListener=null;
    this.closeSelectionPop?.();
    this.closeSelectionPop = null;
    if (this.popEl) {
      this.popEl.remove();
      this.popEl = null;
    }
  }

  private watchCompetingMenus():void {
    const close=()=>this.removePop();
    document.addEventListener('ms-card-menu-opening',close);
    document.addEventListener('ms-block-menu-opening',close);
    document.addEventListener('ms-reader-menu-opening',close);
    this.closeCompetingMenuListener=()=>{document.removeEventListener('ms-card-menu-opening',close);document.removeEventListener('ms-block-menu-opening',close);document.removeEventListener('ms-reader-menu-opening',close);};
  }

  protected getCache(): Annotation[] {
    return this.cache;
  }
}
