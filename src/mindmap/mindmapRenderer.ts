/**
 * [INPUT]: 依赖脑图数据、显示偏好、分支与连线几何、摘录落点、卡片挖空与图片遮盖和手写控制器。studyControls 提供删除确认。
 * [OUTPUT]: 绘制共享主干和摘录父节点旗帜。提供节点菜单与浮条、事务化分支编辑、避让排列和节点选择器。
 * [POS]: 按鼠标模式分派画布手势。联动定位按画布坐标居中。编辑视图显示挖空原文和图片遮盖位置。回忆与复习沿用揭晓行为。卡片图片和 Markdown 内联图片加载后按实测坐标重画连线。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { applyCardTypography } from "../cards/typography";
import { advanceLastExcerptDestination, connectedExcerptPlacement, excerptStudySet, insertExcerptNode, placeConnectedExcerptNode, resolveEffectiveExcerptParentId } from "../annot/baseController";
import { Menu, Notice, setIcon } from "obsidian";
import type MarginStudyPlugin from "../main";
import { MindNode, Edge, BRANCH_STYLES } from "../types";
import type { Card, EdgeArrow, EdgeLineStyle, EdgePort, EdgeStyleSpec, HandwritingPresetSpec, MindmapDisplaySettings } from "../types";
import { handwritingPresetWidth, handwritingPresets } from "../annot/handwritingPresets";
import { el, clear } from "../utils/dom";
import { openTextModal, openConfirm, createModal, openImageLightbox } from "../utils/modal";
import { uid } from "../utils/id";
import { excerptSourceButton, jumpToCardSource, openDetail } from "../cards/cardView";
import { addCardDeletionItem, cardDeletionBlockReason, confirmCardDeletion, confirmNodeDeletion, isDeleteShortcut } from "../cards/cardDeletion";
import { displayedExcerptBlocks } from "../cards/excerptBlocks";
import { renderMarkdown, parseCloze, hasCloze, clozeHint } from "../utils/markdown";
import { exportMindmapNodes, exportMindmapPng } from "../export/mindmapExport";
import { openStudySetExport, hasStudySetContent } from "../export/studySetExport";
import { exportCanvas } from "../canvas/canvasIo";
import { createSpeechSession, speechTextFromMarkdown } from "../audio/speech";
import { nodeContent } from "../study/nodeContent";
import { confirmCanvasDeletion } from "../study/studyControls";
import { cardCommentItems } from "../cards/commentOrder";
import { cardCommentImage } from "../cards/inkComment";
import { notebookMeta, updateNotebookMeta } from "../annot/documentNotebooks";
import { appendSources, collapsibleCardComment, imageUrl } from "../review/content";
import { addCardToReview, addCommonCardActions, appendCardAnnotation, clearCardRichFormat, closeCardActionMenu, convertCardTextToTitle, copyCardFragment, detachNode, openCardColorPicker, openCardEditor, openCardInk, openCardTagsEditor, openCardTitleEditor, openNodeSplit, removeCardFromMindmap, resetCardTypography, showNodeActions, speakCard, stopCardActionSpeech, toggleCardOcclusion, trackCardActionMenu } from "../study/nodeActions";
import { ReaderView } from "../pdf/readerView";
import { maskEmphasis, revealAt } from "../study/reveal";
import { validOcclusions } from "../review/questions";
import { BOARD_DRAG_TYPE, copyBoardCards } from "../board/boardModel";
import { OutlineRenderer } from "../outline/outlineRenderer";
import { CardBoardRenderer } from "../board/cardBoardRenderer";
import { reviewDrawingInput } from "../review/drawing";
import { MindmapHandwritingController } from "./handwriting";
import { recognizeInk } from "../annot/recognizeInk";
import type { HandwritingMode, MindmapInkPoint, MindmapInkStroke } from "./handwritingContracts";
import { cardClipboard } from "../study/cardClipboard";
import { CARD_COLORS } from "../model/cardColors";
import { handwritingSource } from "../documents/readingPosition";
import { enrollCardsForReview } from "../review/decks";
import { bindInlineCardLinks, cardUrl } from "../study/cardLink";
import { estimateNodeBounds, findChildNodePosition, findFreeNodePosition, nodeBoundsOverlap, NODE_IMAGE_MAX_HEIGHT, placeNode, type NodeBounds } from "./nodePlacement";
import { branchDensityScale, branchTreeRootId, findBranchChildPosition, layoutBranches, layoutTreeSubtreeGuarded } from "./branchLayout";
import {
  applyEdgeArrowMarkers, BRANCH_APPEARANCE, EDGE_ARROW_OPTIONS, EDGE_COLORS, EDGE_LINE_STYLE_OPTIONS,
  EDGE_WIDTH_PRESETS, effectiveBranchCardColor, effectiveBranchStyle, MAP_EDGE_COLOR, resolveEdgeAppearance,
} from "./edgeStyle";
import {
  computeEdgeGeometry, computeRoutedEdgeGeometries, EDGE_PORT_CYCLE, EDGE_PORT_OPTIONS, nearestPort, portPoint,
  type ComputedEdgeGeometry, type ConcreteEdgePort, type EdgeGeometryInput, type EdgeRouting, type RectBox,
} from "./edgeGeometry";

const SVG_NS = "http://www.w3.org/2000/svg";
let nextEdgeMarkerInstance = 0;
const PINCH_WHEEL_EXPONENT = 0.01346909075675091;
const WHEEL_LINE_HEIGHT_CSS_PX = 16;
const VIEW_OVERSCROLL_RATIO = 4;
const MIN_VIEW_OVERSCROLL_CSS = 240;
const VIEW_INITIAL_INSET_CSS = 52;
const EDGE_TARGET = '[data-edge-hit="true"],[data-link-edge="true"],[data-branch-node],[data-edge-port-handle]';
const BRANCH_APPEARANCE_MENU = "分支样式与外观…";
const BRANCH_APPEARANCE_OPTIONS = {
  branchConnector: { label: "连线形态", choices: [["auto", "自动（按样式）"], ["curve", "圆润曲线"], ["elbow", "圆角折线"], ["straight", "直线"]] },
  branchColorMode: { label: "分支配色", choices: [["style", "样式柔和色"], ["uniform", "统一中性色"], ["card", "跟随卡片色"]] },
  branchDensity: { label: "分支间距", choices: [["normal", "舒适"], ["compact", "紧凑"], ["relaxed", "宽松"]] },
} as const;
type BranchAppearanceSetting = keyof typeof BRANCH_APPEARANCE_OPTIONS;

const BRANCH_PREVIEWS: Record<string, { lines: string; nodes: [number, number][] }> = {
  right: { lines: "M7 14C20 14 19 5 32 5 M7 14H32 M7 14C20 14 19 23 32 23", nodes: [[7, 14], [32, 5], [32, 14], [32, 23]] },
  left: { lines: "M37 14C24 14 25 5 12 5 M37 14H12 M37 14C24 14 25 23 12 23", nodes: [[37, 14], [12, 5], [12, 14], [12, 23]] },
  both: { lines: "M22 14C15 14 16 7 7 7 M22 14C15 14 16 21 7 21 M22 14C29 14 28 7 37 7 M22 14C29 14 28 21 37 21", nodes: [[22, 14], [7, 7], [7, 21], [37, 7], [37, 21]] },
  tree: { lines: "M6 14H38 M16 14V6 M26 14V22 M37 14V6", nodes: [[6, 14], [16, 6], [26, 22], [37, 6]] },
  logic: { lines: "M7 5H36 M19 5V20Q19 23 22 23H36 M19 14H36", nodes: [[7, 5], [36, 5], [36, 14], [36, 23]] },
  mind: { lines: "M19 14C13 14 12 6 6 6 M19 14C13 14 12 22 6 22 M19 14C29 14 25 8 32 8H39 M25 13C30 14 30 21 37 21", nodes: [[19, 14], [6, 6], [6, 22], [39, 8], [37, 21]] },
  mini: { lines: "M9 14H20Q24 14 24 9H31 M9 14H31 M9 14H20Q24 14 24 19H31", nodes: [[9, 14], [31, 9], [31, 14], [31, 19]] },
  down: { lines: "M22 6C22 15 7 12 7 23 M22 6V23 M22 6C22 15 37 12 37 23", nodes: [[22, 6], [7, 23], [22, 23], [37, 23]] },
  org: { lines: "M22 5V22 M22 13H10Q7 13 7 16V22 M22 13H34Q37 13 37 16V22", nodes: [[22, 5], [7, 22], [22, 22], [37, 22]] },
  timeline: { lines: "M6 14H38 M16 14V5 M26 14V23 M37 14V5", nodes: [[6, 14], [16, 14], [26, 14], [37, 14], [16, 5], [26, 23], [37, 5]] },
};
const MODAL_SELECTOR = ".ms-modal-bg,.modal-container,[aria-modal=true]";
const CANVAS_GESTURE_EXCLUDED = "button,input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],.ms-map-floating-panel,.ms-node-toolbar,.ms-native-map-rail,.ms-toolbar,.ms-map-ink-palette,.ms-map-ink-settings";
const MARQUEE_THRESHOLD = 4;
const RIGHT_PAN_THRESHOLD = 5;
const CONTEXT_MENU_DELAY = 100;
type EdgeRef = Pick<Edge, "from" | "to"> & { kind: "structural" | "free" };
type EdgeMetadata = NonNullable<MindNode["parentEdge"]>;
type EdgeEnd = "from" | "to";
const EDGE_PORT_FIELDS = { from: "fromPort", to: "toPort" } as const;
const EDGE_PORT_LABELS = { from: "起点接口", to: "终点接口" } as const;
const EDGE_ENDS = ["from", "to"] as const;

/** 节点列表由调用方限定。选择后由调用方复核当前画布和节点。 */
export function openMindmapNodePicker(
  store: MarginStudyPlugin["store"],
  title: string,
  candidates: readonly MindNode[],
  choose: (id: string | null) => void,
  rootOption: boolean | string = false,
): void {
  const invoker = document.activeElement;
  const { modal, close } = createModal(title, () => {
    if (invoker instanceof HTMLElement && invoker.isConnected) invoker.focus({ preventScroll: true });
  });
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", title);
  const search = el("input", { class: "ms-search", type: "search", placeholder: "搜索节点", "aria-label": "搜索节点" });
  const list = el("div", { style: "max-height:50vh;overflow:auto;overscroll-behavior:contain" });
  const empty = el("div", { role: "status", text: "没有匹配的节点" });
  const option = (text: string, id: string | null) => {
    const row = el("button", { type: "button", class: "ms-native-menu-row", text });
    row.addEventListener("click", () => { close(); choose(id); });
    return row;
  };
  const entries = candidates.map(node => {
    const content = nodeContent(store, node);
    const label = content.title || "未命名节点";
    return {
      keywords: [label, content.excerpt, node.docPath].join("\n").toLowerCase(),
      row: option(label, node.id),
    };
  });
  const render = () => {
    const query = search.value.trim().toLowerCase();
    const matches = entries.filter(entry => entry.keywords.includes(query));
    list.replaceChildren(...(matches.length ? matches.map(entry => entry.row) : [empty]));
    list.scrollTop = 0;
  };
  search.addEventListener("input", render);
  const cancel = el("button", { type: "button", class: "ms-btn", text: "取消" });
  cancel.addEventListener("click", close);
  modal.append(search);
  if (rootOption) modal.append(option(typeof rootOption === "string" ? rootOption : "设为根节点（无父节点）", null));
  modal.append(list, cancel);
  modal.addEventListener("keydown", event => {
    if (event.key !== "Tab") return;
    if (event.shiftKey && event.target === search) { event.preventDefault(); cancel.focus(); }
    if (!event.shiftKey && event.target === cancel) { event.preventDefault(); search.focus(); }
  });
  render();
  search.focus();
}

function collectNodeBranches(nodes: readonly MindNode[], roots: readonly MindNode[]): MindNode[] {
  const children = new Map<string, MindNode[]>();
  for (const node of nodes) {
    if (node.parentId === null) continue;
    const siblings = children.get(node.parentId) ?? [];
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  const branch = [...roots];
  const seen = new Set(roots.map(node => node.id));
  for (const node of branch) for (const child of children.get(node.id) ?? []) {
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    branch.push(child);
  }
  return branch;
}

export function openExcerptNodePicker(
  store: MarginStudyPlugin["store"], title: string, choose: (parent: MindNode | null, canvasId: string, setId: string) => void,
  options: { rootLabel?: string; movingNodeId?: string; canvasId?: string } = {},
): void {
  const canvasId = options.canvasId ?? store.activeCanvasId;
  const setId = excerptStudySet(store, canvasId)?.id;
  if (!setId || !canvasId) { new Notice("请先选择学习集与脑图"); return; }
  const candidates = () => {
    const nodes = store.getNodesByCanvas(canvasId);
    const moving = options.movingNodeId ? store.getNode(options.movingNodeId) : undefined;
    const excluded = new Set(moving ? collectNodeBranches(nodes, [moving]).map(node => node.id) : []);
    return nodes.filter(node => !node.hidden && !excluded.has(node.id));
  };
  openMindmapNodePicker(store, title, candidates(), id => {
    const parent = id === null ? null : candidates().find(node => node.id === id);
    const canvasChanged = options.canvasId
      ? !store.canvases.some(canvas => canvas.id === canvasId && canvas.studySetId === setId)
      : store.activeCanvasId !== canvasId || store.activeStudySetId !== setId;
    if (canvasChanged || parent === undefined) {
      new Notice("脑图或节点已变化，请重新选择落点");
      return;
    }
    try { choose(parent, canvasId, setId); }
    catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
  }, options.rootLabel);
}

export function moveMindmapNodesToParent(
  store: MarginStudyPlugin["store"], all: MindNode[], selected: MindNode[], parent: MindNode | null,
  live?: ReadonlyMap<string, NodeBounds>,
): void {
  const parentId = parent?.id ?? null;
  if (selected.every(node => node.parentId === parentId)) return;
  const byId = new Map(all.map(node => [node.id, node]));
  const selectedIds = new Set(selected.map(node => node.id));
  const branch = collectNodeBranches(all, selected);
  const moving = new Set(branch.map(node => node.id));
  const bounds = (node: MindNode) => live?.get(node.id) ?? estimateNodeBounds(store, node);
  const occupied = all.filter(node => !moving.has(node.id)).map(bounds);
  const placed = new Map<string, NodeBounds>();
  // 先安置选中的分支根，再按父子顺序安置后代。
  const patches = branch.map(node => {
    const ancestor = selectedIds.has(node.id) ? parent : byId.get(node.parentId!);
    const previous = bounds(node);
    const patch = ancestor
      ? findChildNodePosition(placed.get(ancestor.id) ?? bounds(ancestor), previous, occupied)
      : findFreeNodePosition(previous.x, previous.y, previous, occupied);
    const next = { ...previous, ...patch };
    placed.set(node.id, next);
    occupied.push(next);
    return { id: node.id, patch };
  });
  store.libraryTransaction("指定父节点", () => {
    for (const node of selected) if (node.parentId !== parentId) store.reparentNode(node.id, parentId);
    store.updateNodes(patches);
    for (let ancestor = parent ?? undefined; ancestor; ancestor = byId.get(ancestor.parentId ?? "")) {
      if (ancestor.collapsed) store.updateNode(ancestor.id, { collapsed: false });
    }
  });
}

interface RenderedEdgeEntry {
  ref: EdgeRef;
  path: SVGElement;
  hitPath: SVGElement;
  label?: SVGElement;
  baseStroke: string;
  baseWidth: number;
  baseOpacity: string;
  baseArrow: EdgeArrow;
  routing: EdgeRouting;
  geometry: ComputedEdgeGeometry;
}
interface EdgeRenderSpec {
  ref: EdgeRef;
  spec?: EdgeMetadata;
  structural: boolean;
  style?: string;
  cardColor?: string;
  routing: EdgeRouting;
}

type EdgeAction = { title: string; run: () => void };
type PinchStep = { x: number; y: number; factor: number };

function edgeKey({ from, to }: Pick<Edge, "from" | "to">): string {
  return `${from}->${to}`;
}

function nodeRect(element: HTMLElement): RectBox {
  return { x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight };
}
const NODE_DROP_LABEL = {
  reparent: "设为子节点",
  merge: "合并到此卡",
  blocked: "不能拖到自己的子节点",
};
function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function branchPreview(style: string): SVGElement {
  const { lines, nodes } = BRANCH_PREVIEWS[style];
  const color = BRANCH_APPEARANCE[style].color;
  const svg = svgEl("svg", { width: 44, height: 28, viewBox: "0 0 44 28", "aria-hidden": "true", focusable: "false" });
  svg.append(svgEl("path", { d: lines, stroke: color, "stroke-width": 1.6, "stroke-linecap": "round", fill: "none" }));
  for (const [index, [x, y]] of nodes.entries()) {
    svg.append(svgEl("rect", { x: x - 3, y: y - 1.65, width: 6, height: 3.3, rx: 1.4,
      fill: index ? "var(--background-primary, #f2f2f2)" : color, stroke: color }));
  }
  return svg;
}

function basename(p: string): string {
  return p.split("/").pop()?.replace(/\.pdf$/i, "") ?? p;
}

function parseNodeColor(color: string): number[] | undefined {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    return hex.length === 3
      ? [...hex].map(digit => parseInt(digit + digit, 16) / 255)
      : [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  }
  const rgb = /^rgb\(\s*(.*?)\s*\)$/i.exec(color)?.[1]?.split(/\s*,\s*|\s+/);
  if (rgb?.length !== 3 || rgb.some(channel => !/^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(channel))) return;
  return rgb.map(channel => Math.max(0, Math.min(1, parseFloat(channel) / (channel.endsWith("%") ? 100 : 255))));
}

const headingColors = new Map<string, string | undefined>();
let colorProbe: CanvasRenderingContext2D | null | undefined;
function nodeHeadingColor(color: string): string | undefined {
  if (headingColors.has(color)) return headingColors.get(color);
  let channels = parseNodeColor(color.trim());
  if (!channels) {
    if (colorProbe === undefined) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      colorProbe = canvas.getContext("2d");
    }
    if (colorProbe) {
      colorProbe.fillStyle = "#000";
      colorProbe.fillStyle = color;
      channels = parseNodeColor(colorProbe.fillStyle);
    }
  }
  let foreground: string | undefined;
  if (channels) {
    const [red, green, blue] = channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    foreground = (luminance + 0.05) / (0.018500220128379697 + 0.05) >= 4.5
      ? "#252525" : (luminance + 0.05) / 0.05 >= 4.5 ? "#000000" : "#ffffff";
  }
  headingColors.set(color, foreground);
  return foreground;
}

export interface MindmapRendererOptions {
  /** 是否显示顶部工具栏（侧边栏集成时建议显示） */
  showToolbar?: boolean;
  /** 子脑图：仅渲染该节点子树 */
  subtreeRoot?: string;
  /** Workspace chrome based on the native app's right-hand floating controls. */
  nativeChrome?: boolean;
  activeDocumentPath?: () => string | undefined;
  onOpenOutline?: () => void;
  onOpenBoard?: () => void;
  onCloseMindmap?: () => void;
  onShowMindmap?: () => void;
  isMindmapVisible?: () => boolean;
  onOpenSceneTemplates?: () => void;
  onHandwrite?: () => void;
  onHandwritingModeChange?: (mode: HandwritingMode) => void;
  onSelectionChange?: (nodes: readonly MindNode[]) => void;
}

/**
 * 可复用的思维导图渲染器。
 * 供 MindmapView 与 SidebarView 共用，负责 DOM、事件、渲染、交互的全部逻辑。
 */
export class MindmapRenderer {
  plugin: MarginStudyPlugin;
  private options: MindmapRendererOptions;

  private root: HTMLElement | null = null;
  private world: HTMLElement | null = null;
  private canvasWrap: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private svg: SVGElement | null = null;
  private readonly svgMarkerPrefix = `ms-arr-${++nextEdgeMarkerInstance}`;
  private edgeDefs: SVGDefsElement | null = null;
  private edgeHitLayer: SVGElement | null = null;
  private edgeHandleSvg: SVGElement | null = null;
  private edgeHandleEntry: RenderedEdgeEntry | undefined;
  private finishPortDrag: (() => void) | null = null;
  private nodeEls = new Map<string, HTMLElement>();
  private nodeSignatures = new Map<string, string>();
  private nodeSizes = new Map<string, RectBox>();
  private nodePositions = new Map<string, Pick<MindNode, "x" | "y">>();
  private dirtyNodeSizes = new Set<string>();
  private nodeResize: ResizeObserver | null = null;
  private edgeEls = new Map<string, RenderedEdgeEntry>();
  private nodeToEdgeKeys = new Map<string, Set<string>>();
  private parentToStructuralEdgeKeys = new Map<string, Set<string>>();
  private edgeSignature: string | undefined;
  private appliedSelectedEdge: RenderedEdgeEntry | undefined;
  private selectedEdge: EdgeRef | null = null;
  private connectMode = false;
  private pendingFrom: string | null = null;
  private finishConnectDrag: (() => void) | null = null;
  private dragged = false;
  private selectedIds = new Set<string>();
  private appliedSelectedIds = new Set<string>();
  private appliedExcerptTargetId: string | null = null;
  private appliedExcerptAnchorId: string | null = null;
  private selectionSource: "direct" | "linked" = "direct";
  private multiSelect = false;
  private multiSelectBtn: HTMLButtonElement | null = null;
  private focusId: string | null = null;
  private reviewMode: "" | "mask" | "title" | "expand" | "recite" = "";
  private maxDepth = 1;
  private viewDepth: number | null = null;
  private recallHierarchyDepth = 8;
  private recallCollapsed = new Set<string>();
  private wasRecallActive = false;
  private revealedIds = new Set<string>();
  private layeredOpenIds = new Set<string>();
  private revealedImageMasks = new Set<string>();
  private revealedEmphasis = new Set<string>();
  private showHidden = false;
  private transientVisibleIds = new Set<string>();
  private renderedCanvasId: string | undefined;
  private reciteIdx = 0;
  private immersive = false;
  private reviewControlBtn: HTMLButtonElement | null = null;
  private toolbarEl: HTMLElement | null = null;
  private nodeToolbarEl: HTMLElement | null = null;
  private toolbarResize: ResizeObserver | null = null;
  private positionToolbarBound = (): void => this.positionNodeToolbar();
  private nativeCanvasButton: HTMLButtonElement | null = null;
  private nativeCanvasLabel: HTMLSpanElement | null = null;
  private nativeCanvasChevron: HTMLSpanElement | null = null;
  private nativePanel: HTMLElement | null = null;
  private nativePanelKind: "outline" | "board" | null = null;
  private nativePanelRenderer: OutlineRenderer | CardBoardRenderer | null = null;
  private handwriting: MindmapHandwritingController | null = null;
  private handwritingMode: HandwritingMode = "off";
  private handwritingListeners = new Set<(mode: HandwritingMode) => void>();
  private stopStore: (() => void) | null = null;
  private renderFrame = 0;
  private nodeLayoutFrame = 0;
  private loadedImageNodes = new Set<string>();
  private renderedViewKey = "";
  private renderedSelectionKey = "";
  private renderedNodesRevision = -1;
  private closeCardSpeech: (() => void) | null = null;
  private closeBranchStyle: (() => void) | null = null;

  // 视图缩放/平移
  private viewScale = 1;
  private baseW = 2000;
  private baseH = 1400;
  private renderAfterDrag = false;
  private wheelFrame = 0;
  private wheelBatch: { scale: number; steps: { x: number; y: number; scale: number }[] } | null = null;
  private pinchFrame = 0;
  private pinchPending: PinchStep | null = null;
  private pinchGeom: { scrollRect: DOMRect; worldRect: DOMRect; scrollLeft: number; scrollTop: number } | null = null;
  private viewportResize: ResizeObserver | null = null;
  private viewportResizeFrame = 0;
  private positionViewOnNextApply = true;
  private viewportW = 0;
  private viewportH = 0;
  private viewGutterX = 0;
  private viewGutterY = 0;

  // 绑定后的监听句柄，便于 destroy 移除
  private onWheelBound = (e: WheelEvent): void => this.onWheel(e);
  private onCanvasPointerDownBound = (e: PointerEvent): void => this.onCanvasPointerDown(e);
  private finishCanvasGesture: (() => void) | null = null;
  private spacePanning = false;
  private spaceKeyNodeId: string | undefined;
  private suppressSpaceClick = false;
  private rightPanPointer: number | null = null;
  private recentRightPan: { pointerId: number; until: number } | null = null;
  private finishNodeDrag: (() => void) | null = null;
  private touchPoints = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;

  constructor(plugin: MarginStudyPlugin, options: MindmapRendererOptions = {}) {
    this.plugin = plugin;
    this.options = options;
  }

  /** 将导图挂载到指定父元素（可重复调用以迁移 DOM） */
  mount(parent: HTMLElement): void {
    if (!this.root) {
      this.stopStore = this.plugin.store.subscribe(change => {
        const viewKey = this.renderViewKey();
        const revision = this.plugin.store.nodesRevision;
        if (viewKey === this.renderedViewKey && this.selectionKey() === this.renderedSelectionKey) {
          if (revision === this.renderedNodesRevision) return;
          if (change && !this.renderFrame && !this.finishNodeDrag && !this.pinchGeom) {
            this.updateMovedNodes(change.movedNodeIds);
            this.renderedNodesRevision = revision;
            return;
          }
        }
        if (!this.renderFrame) this.renderFrame = requestAnimationFrame(() => {
          this.renderFrame = 0;
          this.requestRender(false);
        });
      });
      this.root = el("div", {
        class: "ms-mindmap-root" + (this.options.nativeChrome ? " is-native-chrome" : ""),
        style: "display:flex;flex-direction:column;height:100%;overflow:hidden",
      });
      this.root.addEventListener("keydown", this.onSpaceKeyDown, true);
      this.root.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && (this.multiSelect || this.selectedIds.size)) {
          event.preventDefault();
          event.stopPropagation();
          this.exitSelection();
        }
        if (event.defaultPrevented || event.isComposing || this.handwritingMode !== "off") return;
        const target = event.target;
        if (!(target instanceof Element) || (target instanceof HTMLElement && target.isContentEditable)
          || target.closest("input,textarea,select,[role=textbox]")
          || !this.scrollEl?.contains(target)
          || target.ownerDocument.querySelector(MODAL_SELECTOR)) return;
        if (event.key === "Escape" && this.selectedEdge) {
          event.preventDefault(); event.stopPropagation();
          this.selectEdge(null);
          return;
        }
        const edgeTarget = target.matches(EDGE_TARGET);
        if ((event.key === "Tab" || event.key === "Enter") && !edgeTarget && !this.connectMode && this.selectedIds.size === 1
          && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !target.closest("button,a")) {
          const node = this.selectedNodes()[0];
          if (!node) return;
          event.preventDefault(); event.stopPropagation();
          const child = event.key === "Tab" || !node.parentId || node.id === this.options.subtreeRoot;
          if (!event.repeat) this.addRelatedNode(node, child ? "child" : "sibling");
          return;
        }
        if (!isDeleteShortcut(event)) return;
        const focusedNode = target.closest<HTMLElement>(".ms-node[data-id]")?.dataset.id;
        if (focusedNode && !this.selectedIds.has(focusedNode)) this.selectSingle(focusedNode);
        const edge = this.selectedEdge ?? (edgeTarget
          ? [...this.edgeEls.values()].find(entry => entry.path === target)?.ref : undefined);
        if (!this.selectedIds.size && edge) {
          event.preventDefault(); event.stopPropagation();
          this.disconnectEdge(edge);
          return;
        }
        if (!this.selectedIds.size || edgeTarget) return;
        event.preventDefault(); event.stopPropagation();
        this.deleteSelectedNodes();
      });

      if (this.options.showToolbar !== false && !this.options.nativeChrome) {
        const toolbar = el("div", { class: "ms-toolbar" });
        this.toolbarEl = toolbar;
        this.buildToolbar(toolbar);
        this.root.append(toolbar);
        if (this.plugin.store.settings.immersive) {
          toolbar.style.display = "none";
          this.root.classList.add("is-immersive");
          this.immersive = true;
        }
      }

      this.scrollEl = el("div", { class: "ms-mindmap", tabindex: "0", style: "flex:1;min-height:0;min-width:0;touch-action:none" });
      this.canvasWrap = el("div", { class: "ms-mindmap-canvas", style: "position:relative" });
      this.world = el("div", {
        class: "ms-mindmap-world",
        style: "position:absolute;left:0;top:0;width:2000px;height:1400px;transform-origin:0 0",
      });
      const svg = svgEl("svg", {
        class: "ms-mindmap-svg",
        style: "position:absolute;inset:0;overflow:visible;pointer-events:none",
      });
      this.edgeDefs = svg.ownerDocument.createElementNS(SVG_NS, "defs");
      this.edgeHitLayer = svgEl("g", {});
      this.svg = svgEl("g", {});
      svg.append(this.edgeDefs, this.edgeHitLayer, this.svg);
      this.edgeHandleSvg = svgEl("svg", {
        style: "position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:6",
      });
      this.world.append(svg, this.edgeHandleSvg);
      this.nodeResize = new ResizeObserver(entries => {
        for (const { target, borderBoxSize } of entries) {
          const id = (target as HTMLElement).dataset.id!;
          const size = this.nodeSizes.get(id), box = borderBoxSize[0];
          if (this.nodeEls.get(id) === target && size && box &&
            (size.width !== Math.round(box.inlineSize) || size.height !== Math.round(box.blockSize))) this.dirtyNodeSizes.add(id);
        }
        if (this.dirtyNodeSizes.size) this.queueNodeLayout();
      });
      this.canvasWrap.append(this.world);
      this.scrollEl.append(this.canvasWrap);
      this.root.append(this.scrollEl);
      this.handwriting = new MindmapHandwritingController(this.world, this.root, {
        canvasId: () => this.currentCanvasId(),
        read: (id) => this.plugin.store.canvases.find((canvas) => canvas.id === id)?.handwriting,
        write: (id, handwriting, label) => {
          this.plugin.store.libraryTransaction(label, () => this.plugin.store.updateCanvas(id, { handwriting }));
          this.render(); this.plugin.refreshSidebar();
        },
        onModeChange: (mode) => this.setHandwritingMode(mode),
        preset: (mode) => {
          const preset = this.mindmapHandwritingPreset(mode);
          return preset ? { width: handwritingPresetWidth(preset, "mindmap"), color: preset.color, opacity: preset.opacity } : undefined;
        },
        updateWidth: (mode, width) => this.updateMindmapHandwritingWidth(mode, width),
        undo: () => { this.plugin.store.undoLibraryChange(); this.render(); this.plugin.refreshSidebar(); },
        redo: () => { this.plugin.store.redoLibraryChange(); this.render(); this.plugin.refreshSidebar(); },
        binding: point => this.inkBinding(point),
        frame: stroke => this.inkTargetFrame(stroke),
        recognize: image => recognizeInk(this.plugin, image),
        source: stroke => {
          const workspace = this.plugin.studyWorkspace;
          if (!workspace) { new Notice("请在学习工作区中打开笔迹来源"); return; }
          void workspace.jumpToHandwritingSource(stroke).catch(error => new Notice("无法跳转笔迹来源：" + String(error)));
        },
      });
      this.handwriting.setMode(this.handwritingMode);
      if (this.options.nativeChrome) this.buildNativeChrome();

      this.nodeToolbarEl = el("div", {
        class: "ms-node-toolbar ms-selection-actions", role: "toolbar", "aria-label": "卡片选择操作",
        style: "display:none",
      });
      this.buildNodeToolbar(this.nodeToolbarEl);
      this.root.append(this.nodeToolbarEl);
      this.scrollEl.addEventListener("scroll", this.positionToolbarBound);
      this.toolbarResize = new ResizeObserver(this.positionToolbarBound);
      this.toolbarResize.observe(this.root);
      this.toolbarResize.observe(this.nodeToolbarEl);
      this.viewportResize = new ResizeObserver(() => {
        if (this.viewportResizeFrame) return;
        this.viewportResizeFrame = requestAnimationFrame(() => {
          this.viewportResizeFrame = 0;
          if (this.scrollEl && (this.scrollEl.clientWidth !== this.viewportW || this.scrollEl.clientHeight !== this.viewportH)) this.applyView();
        });
      });
      this.viewportResize.observe(this.scrollEl);

      this.scrollEl.addEventListener("dblclick", (e) => this.onCanvasDblClick(e));
      this.scrollEl.addEventListener("contextmenu", this.suppressRightContextMenu, true);
      this.scrollEl.addEventListener("contextmenu", (e) => this.openBackgroundMenu(e));
      this.scrollEl.addEventListener("wheel", this.onWheelBound, { passive: false });
      this.scrollEl.addEventListener("pointerdown", this.flushWheelZoom, true);
      this.scrollEl.addEventListener("pointerdown", this.onTouchPointerDown, true);
      this.scrollEl.addEventListener("pointerdown", this.onCanvasToolPointerDown, true);
      this.scrollEl.addEventListener("mousedown", this.preventMiddleDefault, true);
      this.scrollEl.addEventListener("auxclick", this.preventMiddleDefault, true);
      this.scrollEl.addEventListener("click", this.preventSpacePanClick, true);
      this.scrollEl.addEventListener("dblclick", this.preventSpacePanClick, true);
      this.scrollEl.addEventListener("pointerdown", this.onCanvasPointerDownBound);
      this.root.addEventListener("focusout", (event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Element) || !this.scrollEl?.contains(next) || next.closest(CANVAS_GESTURE_EXCLUDED)) this.resetSpacePan();
      });
      this.scrollEl.addEventListener("dragover", (e) => this.onDragOver(e));
      this.scrollEl.addEventListener("drop", (e) => this.onDrop(e));
    }

    parent.append(this.root);
    this.render();
  }

  private mindmapHandwritingPreset(mode: "pen" | "highlight"): HandwritingPresetSpec | undefined {
    const presets = handwritingPresets(this.plugin.store.getEffectiveSceneSettings());
    const activeId = this.plugin.activeReader?.getActiveHandwritingPreset?.();
    const match = presets.find(preset => preset.id === activeId);
    if ((mode === "highlight") === (match?.type === "highlighter") && match) return match;
    return presets.find(preset => (mode === "highlight") === (preset.type === "highlighter"));
  }

  private inkTargetFrame(stroke: MindmapInkStroke): { x: number; y: number; width: number; height: number } | undefined {
    const node = stroke.focusNodeId ? this.plugin.store.getNode(stroke.focusNodeId) : stroke.targetCardId ? this.scopedNodes().find(item => item.cardId === stroke.targetCardId) : undefined;
    const element = node && this.nodeEls.get(node.id);
    if (!node || !element || (stroke.targetCardId && node.cardId !== stroke.targetCardId)) return undefined;
    return { x: node.x, y: node.y, width: element.offsetWidth, height: element.offsetHeight };
  }

  private inkBinding(point: MindmapInkPoint): Partial<MindmapInkStroke> {
    const target = [...this.nodeEls.entries()].reverse().find(([, element]) => {
      const left = element.offsetLeft, top = element.offsetTop;
      return point.x >= left && point.x <= left + element.offsetWidth && point.y >= top && point.y <= top + element.offsetHeight;
    });
    const node = target ? this.plugin.store.getNode(target[0]) : undefined;
    const frame = node ? this.inkTargetFrame({ focusNodeId: node.id } as MindmapInkStroke) : undefined;
    const reader = this.plugin.activeReader, path = reader?.getFilePath(), page = reader?.getCurrentPage?.();
    return { ...(node && frame ? { focusNodeId: node.id, ...(node.cardId ? { targetCardId: node.cardId } : {}), targetFrame: frame } : {}),
      ...handwritingSource(this.plugin.store.documents, path ?? null, page) };
  }

  private updateMindmapHandwritingWidth(mode: "pen" | "highlight", width: number): void {
    const target = this.mindmapHandwritingPreset(mode);
    if (!target) return;
    const presets = handwritingPresets(this.plugin.store.getEffectiveSceneSettings()).map(preset => preset.id === target.id ? { ...preset, mindmapWidth: width } : preset);
    this.plugin.store.setEffectiveSceneSettings({handwritingPresets:presets});
    this.plugin.store.save();
  }

  /** 清理 DOM 与事件监听 */
  destroy(): void {
    this.closeCardSpeech?.();
    this.closeBranchStyle?.();
    this.stopStore?.(); this.stopStore = null;
    if (this.renderFrame) cancelAnimationFrame(this.renderFrame);
    if (this.nodeLayoutFrame) cancelAnimationFrame(this.nodeLayoutFrame);
    this.nodeLayoutFrame = 0;
    this.nodeResize?.disconnect();
    this.nodeResize = null;
    if (this.wheelFrame) cancelAnimationFrame(this.wheelFrame);
    this.renderFrame = this.wheelFrame = 0;
    this.wheelBatch = null;
    closeCardActionMenu();
    stopCardActionSpeech();
    this.finishCanvasGesture?.();
    this.recentRightPan = null;
    this.suppressSpaceClick = false;
    this.resetSpacePan();
    this.root?.removeEventListener("keydown", this.onSpaceKeyDown, true);
    this.finishNodeDrag?.();
    this.finishConnectDrag?.();
    this.finishPortDrag?.();
    this.clearTouchPointers();
    this.viewportResize?.disconnect(); this.viewportResize = null;
    if (this.viewportResizeFrame) { cancelAnimationFrame(this.viewportResizeFrame); this.viewportResizeFrame = 0; }
    this.toolbarResize?.disconnect(); this.toolbarResize = null;
    this.scrollEl?.removeEventListener("scroll", this.positionToolbarBound);
    this.handwriting?.dispose(); this.handwriting = null;
    this.handwritingListeners.clear();
    this.nativePanelRenderer?.dispose(); this.nativePanelRenderer = null;
    this.nativePanel = null; this.nativeCanvasButton = null; this.nativeCanvasLabel = null; this.nativeCanvasChevron = null;
    if (this.scrollEl) {
      this.scrollEl.removeEventListener("wheel", this.onWheelBound);
      this.scrollEl.removeEventListener("pointerdown", this.flushWheelZoom, true);
      this.scrollEl.removeEventListener("pointerdown", this.onTouchPointerDown, true);
      this.scrollEl.removeEventListener("pointerdown", this.onCanvasToolPointerDown, true);
      this.scrollEl.removeEventListener("contextmenu", this.suppressRightContextMenu, true);
      this.scrollEl.removeEventListener("mousedown", this.preventMiddleDefault, true);
      this.scrollEl.removeEventListener("auxclick", this.preventMiddleDefault, true);
      this.scrollEl.removeEventListener("click", this.preventSpacePanClick, true);
      this.scrollEl.removeEventListener("dblclick", this.preventSpacePanClick, true);
      this.scrollEl.removeEventListener("pointerdown", this.onCanvasPointerDownBound);
    }
    this.root?.remove();
    this.root = null;
    this.world = null;
    this.canvasWrap = null;
    this.scrollEl = null;
    this.svg = null;
    this.edgeDefs = null;
    this.edgeHitLayer = null;
    this.edgeHandleSvg = null;
    this.edgeHandleEntry = undefined;
    this.resetNodeCache();
    this.edgeEls.clear();
    this.nodeToEdgeKeys.clear();
    this.parentToStructuralEdgeKeys.clear();
    this.edgeSignature = undefined;
    this.appliedSelectedEdge = undefined;
    this.selectedEdge = null;
  }

  dispose(): void { this.destroy(); }

  getHandwritingMode(): HandwritingMode { return this.handwritingMode; }
  /** Recall hierarchy is a view-only mind-map depth, not the document mask scope. */
  setRecallHierarchy(level: number): void {
    if (!Number.isInteger(level) || level < 1 || level > 8) return;
    this.recallHierarchyDepth = level;
    this.revealedIds.clear();
    this.layeredOpenIds.clear();
    this.render();
  }
  getRecallHierarchy(): number { return this.recallHierarchyDepth; }

  clearTemporaryReveal(): void { this.transientVisibleIds.clear(); this.render(); }
  resetRecallState(): void { this.revealedIds.clear(); this.layeredOpenIds.clear(); this.revealedImageMasks.clear(); this.revealedEmphasis.clear(); this.recallCollapsed.clear(); this.render(); }
  resetRecallReveals(): void { this.revealedIds.clear(); this.revealedImageMasks.clear(); this.revealedEmphasis.clear(); this.render(); }
  setHandwritingMode(mode: HandwritingMode): void {
    if (mode !== "off") {
      this.finishConnectDrag?.();
      this.finishPortDrag?.();
      this.edgeHandleSvg?.replaceChildren();
      this.edgeHandleEntry = undefined;
    }
    if (this.handwritingMode === mode) return;
    this.handwritingMode = mode;
    if (mode !== "off") { this.connectMode = false; this.pendingFrom = null; this.exitSelection(); this.root?.classList.remove("is-connect-mode"); }
    this.handwriting?.setMode(mode);
    this.root?.querySelector('[data-native-tool="hand"]')?.classList.toggle("is-active", mode === "off");
    this.root?.querySelector('[data-native-tool="ink"]')?.classList.toggle("is-active", mode !== "off");
    this.options.onHandwritingModeChange?.(mode);
    for (const callback of this.handwritingListeners) callback(mode);
  }
  subscribeHandwritingModeChange(callback: (mode: HandwritingMode) => void): () => void { this.handwritingListeners.add(callback); return () => this.handwritingListeners.delete(callback); }

  captureViewport(): { scale: number; x: number; y: number } {
    return { scale: this.viewScale, x: (this.scrollEl?.scrollLeft ?? 0) - this.viewGutterX, y: (this.scrollEl?.scrollTop ?? 0) - this.viewGutterY };
  }
  viewportAnchor(): (Pick<NodeBounds, "x" | "y"> & { readonly viewport: NodeBounds }) | undefined {
    const width = this.scrollEl?.clientWidth, height = this.scrollEl?.clientHeight;
    if (!width || !height || this.renderedCanvasId !== this.currentCanvasId()) return;
    const view = this.captureViewport();
    if (!Number.isFinite(view.scale) || view.scale <= 0) return;
    const viewport = { x: view.x / view.scale, y: view.y / view.scale, width: width / view.scale, height: height / view.scale };
    const axis = (offset: number, size: number) => {
      const inset = Math.min(40, size / 2);
      return Math.max(0, Math.min((offset + size - inset) / view.scale, Math.max(40, (offset + inset) / view.scale)));
    };
    const anchor = { x: axis(view.x, width), y: axis(view.y, height), viewport };
    if (!Object.values(viewport).every(Number.isFinite) || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return;
    // 只传递视口测量，展开锚点写入节点时仅复制 x 和 y。
    return Object.defineProperty(anchor, "viewport", { enumerable: false });
  }
  restoreViewport(view: { scale: number; x: number; y: number }): void {
    if (!this.scrollEl || !Number.isFinite(view.scale) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return;
    this.viewScale = Math.max(.1, Math.min(6, view.scale)); this.positionViewOnNextApply = false; this.applyView();
    this.scrollEl.scrollLeft = this.viewGutterX + view.x; this.scrollEl.scrollTop = this.viewGutterY + view.y;
  }
  selectedViewNode(): MindNode | undefined { const selected=this.selectedNodes();return selected.length===1?selected[0]:undefined; }
  openSelectedChildMap(): void { this.openChildMap(); }
  captureBoardViewport(): { x: number; y: number } { const body=this.nativePanelKind==="board"?this.nativePanel?.querySelector<HTMLElement>(".ms-board-body"):null;return {x:body?.scrollLeft??0,y:body?.scrollTop??0}; }
  openFixedView(kind: "canvas" | "submap" | "board" | "local", nodeId: string | undefined, view: { scale: number; x: number; y: number }, boardView?: { x: number; y: number }): boolean {
    const node=nodeId?this.plugin.store.getNode(nodeId):undefined;
    if ((kind==="submap"||kind==="local")&&(!node||node.canvasId!==this.currentCanvasId())) return false;
    if (kind==="submap") {
      const {modal}=createModal("子脑图："+(node!.title||"(空)"),()=>child.destroy());
      const wrap=el("div",{style:"width:min(80vw,700px);height:70vh;position:relative"});
      const child=new MindmapRenderer(this.plugin,{showToolbar:true,subtreeRoot:nodeId});modal.append(wrap);child.mount(wrap);child.render();child.restoreViewport(view);return true;
    }
    this.focusId=kind==="local"?nodeId!:null;this.render();this.restoreViewport(view);
    if(kind==="board"&&this.nativePanelKind!=="board")this.toggleNativePanel("board");
    else if(kind!=="board"&&this.nativePanelKind==="board")this.toggleNativePanel("board");
    if(kind==="board"&&boardView){const body=this.nativePanel?.querySelector<HTMLElement>(".ms-board-body");if(body){body.scrollLeft=boardView.x;body.scrollTop=boardView.y;}}
    return true;
  }

  private nativeIcon(label: string, icon: string, action: (event: MouseEvent) => void): HTMLButtonElement {
    const button = el("button", { type: "button", class: "ms-native-map-icon", title: label, "aria-label": label });
    const glyphs: Record<string, string> = {
      hand: "M10.2 3.5a1.5 1.5 0 0 1 3 0v7.1l2.1.3 3.3.9a2.3 2.3 0 0 1 1.6 2.5l-.7 5.2a3.3 3.3 0 0 1-3.3 2.9h-4c-1.2 0-2.3-.5-3.1-1.3l-4.2-4.2a1.8 1.8 0 0 1 0-2.5c.6-.6 1.4-.7 2.1-.3l3.2 2V3.5Z",
      copy: "M4 7h2v12h12v2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm6-5h5.8L21 7.2V16a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm5 1.8V8h4.2L15 3.8Z",
      spline: "M2.5 11.8c2.4 8.2 5.5 10.1 6.2 5.8.5-3.3-4.1-7.4-1.5-8.1 2.4-.7 4.4 6.8 7.1 5.4 3-1.6-3.2-8.9.2-9.1 1.5-.1 3 3.2 4.7 2.6M19.2 3.3l2.3 1.8-1 2.3",
    };
    if (glyphs[icon]) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", glyphs[icon]);
      if (icon === "spline") {
        svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "1.7");
        svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round");
      } else { svg.setAttribute("fill", "currentColor"); svg.setAttribute("stroke", "none"); path.setAttribute("fill-rule", "evenodd"); }
      svg.append(path); button.append(svg); button.dataset.nativeGlyph = icon;
    } else setIcon(button, icon);
    button.addEventListener("click", (event) => { event.stopPropagation(); action(event); }); return button;
  }

  private buildNativeChrome(): void {
    this.nativeCanvasButton = el("button", { type: "button", class: "ms-native-canvas-menu", "aria-label": "选择脑图" });
    this.nativeCanvasLabel = el("span");
    this.nativeCanvasChevron = el("span", { class: "ms-native-canvas-chevron", "aria-hidden": "true", text: "⌄" });
    this.nativeCanvasButton.append(this.nativeCanvasLabel, this.nativeCanvasChevron);
    this.nativeCanvasButton.addEventListener("click", (event) => this.openCanvasMenu(event));
    this.root!.append(this.nativeCanvasButton);
  }

  openCanvasMenu(event: MouseEvent): void {
    const canvas = this.currentCanvas(), menu = new Menu();
    const visible = this.options.isMindmapVisible?.() ?? true;
    const toggle = visible ? this.options.onCloseMindmap : this.options.onShowMindmap;
    menu.addItem(item => item.setTitle(visible ? "关闭脑图" : "显示脑图").setDisabled(!toggle).onClick(() => toggle?.()));
    menu.addItem(item => item.setTitle(canvas?.name ?? "未选择脑图").setChecked(!!canvas).setDisabled(!canvas).onClick(() => this.options.onShowMindmap?.()));
    menu.addItem(item => item.setTitle("管理脑图").onClick(() => this.openNativeTools()));
    menu.addItem(item => item.setTitle(BRANCH_APPEARANCE_MENU).setDisabled(!canvas).onClick(() => this.openBranchStyle("canvas")));
    menu.addItem(item => item.setTitle("一键排列整理").setDisabled(!canvas).onClick(() => {
      this.options.onShowMindmap?.();
      this.autoLayout();
      this.render();
    }));
    menu.addItem(item => item.setTitle("自动整理分支").setChecked(this.plugin.store.settings.mindmapAutoLayout !== false)
      .onClick(() => this.setAutoBranchLayout(this.plugin.store.settings.mindmapAutoLayout === false)));
    menu.addItem(item => item.setTitle("大纲").onClick(() => { this.options.onShowMindmap?.(); this.options.onOpenOutline ? this.options.onOpenOutline() : this.toggleNativePanel("outline"); }));
    menu.addItem(item => item.setTitle("卡片分组看板").onClick(() => { this.options.onShowMindmap?.(); this.openBoard(); }));
    menu.addItem(item => item.setTitle("导出思维导图").onClick(() => { void exportCanvas(this.plugin).catch(error => new Notice("导出思维导图失败：" + String(error))); }));
    menu.addItem(item => item.setTitle("导出学习集").setDisabled(!hasStudySetContent(this.plugin.store)).onClick(() => {
      openStudySetExport(this.plugin, {}, () => new Notice("学习集已导出；撤销仅撤销历史记录，不删除导出文件。"));
    }));
    menu.addItem(item => item.setTitle("朗读卡片").onClick(() => this.openCardSpeech()));
    menu.addItem(item => item.setTitle("在场景模板里设置…").setDisabled(!this.options.onOpenSceneTemplates).onClick(() => this.options.onOpenSceneTemplates?.()));
    menu.showAtMouseEvent(event);
  }

  private openCardSpeech(): void {
    this.closeCardSpeech?.();
    const cards = this.plugin.store.cardsForStudySet(), session = createSpeechSession("mindmap-cards");
    const { modal, close } = createModal("朗读卡片", () => { session.dispose(); this.closeCardSpeech = null; });
    this.closeCardSpeech = close;
    const status = el("p", { role: "status", "aria-live": "polite", text: "准备朗读" });
    const pause = el("button", { type: "button", text: "暂停朗读" }) as HTMLButtonElement;
    const stop = el("button", { type: "button", text: "停止朗读" });
    pause.addEventListener("click", () => { if (session.state.status === "paused") session.resume(); else session.pause(); });
    stop.addEventListener("click", () => session.stop());
    const dismiss = el("button", { type: "button", text: "关闭" }); dismiss.addEventListener("click", close);
    session.subscribe(state => {
      status.textContent = state.error ?? ({ idle: "准备朗读", preparing: "正在准备朗读", speaking: "正在朗读" + (state.label ? "：" + state.label : ""), paused: "朗读已暂停", stopped: "朗读已停止", finished: "朗读已完成", error: "朗读失败" }[state.status]);
      pause.textContent = state.status === "paused" ? "继续朗读" : "暂停朗读";
      pause.disabled = !["preparing", "speaking", "paused"].includes(state.status);
    });
    modal.append(status, pause, stop, dismiss);
    void session.start(cards.map((card, index) => ({ label: card.title || `卡片 ${index + 1}`, text: speechTextFromMarkdown([card.title, card.front, card.back].filter(Boolean).join("\n")) })));
  }

  openBoard(): void {
    if (this.options.onOpenBoard) this.options.onOpenBoard(); else this.toggleNativePanel("board");
  }

  /** MN5 全部展开/全部折叠：一次事务，撤销恢复原折叠状态。 */
  private setAllCollapsed(collapsed: boolean): void {
    this.setBranchesCollapsed(this.scopedNodes(), collapsed);
    this.options.onShowMindmap?.(); this.render();
  }

  private setBranchesCollapsed(candidates: readonly MindNode[], collapsed: boolean): void {
    const nodes = candidates.filter(node => !!node.collapsed !== collapsed);
    if (!nodes.length) return;
    this.plugin.store.libraryTransaction(collapsed ? "全部折叠" : "全部展开", () => {
      this.plugin.store.updateNodes(nodes.map(node => ({ id: node.id, patch: { collapsed } })));
      this.arrangeChangedTrees(nodes.map(node => node.id));
    });
  }

  /** MN5 展开到层级 N：只改当前视图深度，不写任何节点的 collapsed。 */
  private setViewDepth(depth: number | null): void {
    this.viewDepth = depth === null ? null : Math.max(1, Math.min(8, Math.floor(depth)));
    this.options.onShowMindmap?.(); this.render();
  }
  getViewDepth(): number | null { return this.viewDepth; }

  /** MN5 向上/向下移动：与同级节点交换 order。 */
  private moveSelectedSibling(direction: -1 | 1): void {
    const node = this.selectedViewNode();
    if (!node) return;
    const siblings = this.scopedNodes().filter(item => item.parentId === node.parentId && item.canvasId === node.canvasId
      && !item.hidden && !this.isGroupedMember(item))
      .slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const index = siblings.findIndex(item => item.id === node.id), target = index + direction;
    if (index < 0 || target < 0 || target >= siblings.length) return;
    // Normalise every sibling order first so legacy nodes without `order` still swap visibly.
    const ids = siblings.map(item => item.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    this.plugin.store.libraryTransaction("移动卡片顺序", () => {
      ids.forEach((id, position) => this.plugin.store.updateNode(id, { order: position }));
      if (node.parentId && this.plugin.store.settings.mindmapAutoLayout !== false && !this.arrangeChangedTrees([node.id])) {
        this.swapSiblingPositionsIfClear(node, siblings[target]);
      }
    });
    this.render();
  }

  private swapSiblingPositionsIfClear(first: MindNode, second: MindNode): void {
    const store = this.plugin.store;
    const measured = this.getNodeBounds(first.canvasId);
    const bounds = (node: MindNode) => measured.get(node.id) ?? estimateNodeBounds(store, node);
    const firstTarget = { ...bounds(first), x: second.x, y: second.y };
    const secondTarget = { ...bounds(second), x: first.x, y: first.y };
    const occupied = store.getNodesByCanvas(first.canvasId).filter(node => node.id !== first.id && node.id !== second.id)
      .map(bounds);
    const clearance = 4;
    const fits = (target: NodeBounds, otherTarget: NodeBounds) =>
      findFreeNodePosition(target.x, target.y, target, [...occupied, otherTarget], clearance).y === target.y;
    if (!fits(firstTarget, secondTarget) || !fits(secondTarget, firstTarget)) {
      new Notice("卡片顺序已更新，当前空间不足，坐标保持原位");
      return;
    }
    store.updateNodes([
      { id: first.id, patch: { x: firstTarget.x, y: firstTarget.y } },
      { id: second.id, patch: { x: secondTarget.x, y: secondTarget.y } },
    ]);
  }

  /** MN5 删除卡片树：删除选中节点及其子孙的脑图引用（保留源卡片与标注）。 */
  private deleteSelectedSubtree(): void {
    const roots = this.selectedNodes();
    if (!roots.length) return;
    const ids = new Set(roots.map(node => node.id)), all = this.plugin.store.nodes;
    let grew = true;
    while (grew) { grew = false; for (const node of all) if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) { ids.add(node.id); grew = true; } }
    openConfirm("删除卡片树", `从脑图移除 ${ids.size} 个节点（含子孙）？源卡片、摘录与 PDF 标注保留。`, () => {
      // Structural nodes without a card cannot use removeExcerptFromMindmap; removeNodes drops the subtree.
      this.plugin.store.libraryTransaction("删除卡片树", () => this.plugin.store.removeNodes([...ids]));
      this.exitSelection(); this.render(); this.plugin.refreshSidebar();
    }, "删除");
  }

  private openMapToolMenu(event: MouseEvent | KeyboardEvent): void {
    const menu = new Menu();
    menu.addItem(item => item.setTitle("手形工具").setChecked(this.handwritingMode === "off" && !this.connectMode && !this.multiSelect).onClick(() => {
      this.setHandwritingMode("off"); this.connectMode = false; this.pendingFrom = null; this.exitSelection(); this.root?.classList.remove("is-connect-mode");
    }));
    menu.addItem(item => item.setTitle("复制与粘贴 ▸").onClick(click => {
      const copy = new Menu();
      copy.addItem(entry => entry.setTitle("复制选中卡片").setDisabled(!this.selectedIds.size).onClick(() => this.copyNodes()));
      copy.addItem(entry => entry.setTitle("粘贴独立副本").setDisabled(!cardClipboard.fragment).onClick(() => this.pasteNodes("clone")));
      copy.addItem(entry => entry.setTitle("粘贴共享引用").setDisabled(!cardClipboard.fragment).onClick(() => this.pasteNodes("reference")));
      copy.showAtPosition({x: click instanceof MouseEvent ? click.clientX : 0, y: click instanceof MouseEvent ? click.clientY : 0});
    }));
    menu.addItem(item => item.setTitle("连接卡片").setChecked(this.connectMode).onClick(() => this.toggleSceneConnectMode()));
    menu.addItem(item => item.setTitle("脑图手写").setChecked(this.handwritingMode !== "off").onClick(() => this.setHandwritingMode(this.handwritingMode === "off" ? "pen" : "off")));
    for (const [mode, label] of [["trackpad", "触控板优先"], ["mouse", "桌面鼠标模式"]] as const) {
      menu.addItem(item => item.setTitle(label).setChecked(this.usesDesktopMouse === (mode === "mouse")).onClick(() => {
        this.plugin.store.settings.mindmapMouseMode = mode;
        this.plugin.store.save("workspaceMeta");
      }));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("全部展开").setDisabled(this.viewDepth !== null).onClick(() => this.setAllCollapsed(false)));
    menu.addItem(item => item.setTitle("全部折叠").setDisabled(this.viewDepth !== null).onClick(() => this.setAllCollapsed(true)));
    const depth = new Menu();
    depth.addItem(entry => entry.setTitle("显示到层级").setIsLabel(true));
    for (const level of [1,2,3,4,5,6,7,8]) depth.addItem(entry => entry.setTitle(`展开到层级 ${level}`).setChecked(this.viewDepth === level).onClick(() => this.setViewDepth(level)));
    depth.addItem(entry => entry.setTitle("显示全部层级").setChecked(this.viewDepth === null).onClick(() => this.setViewDepth(null)));
    menu.addItem(item => item.setTitle("展开到层级 ▸").onClick(click => depth.showAtPosition({x: click instanceof MouseEvent ? click.clientX : 0, y: click instanceof MouseEvent ? click.clientY : 0})));
    menu.addItem(item => item.setTitle("向上移动").setDisabled(this.selectedIds.size !== 1).onClick(() => this.moveSelectedSibling(-1)));
    menu.addItem(item => item.setTitle("向下移动").setDisabled(this.selectedIds.size !== 1).onClick(() => this.moveSelectedSibling(1)));
    menu.addItem(item => item.setTitle("删除卡片树").setDisabled(!this.selectedIds.size).onClick(() => this.deleteSelectedSubtree()));
    menu.addItem(item => item.setTitle("缩放至合适大小").onClick(() => this.resetView()));
    menu.showAtPosition({x: event instanceof MouseEvent ? event.clientX : 0, y: event instanceof MouseEvent ? event.clientY : 0});
  }

  private openBackgroundMenu(event: MouseEvent): void {
    event.preventDefault();
    const menu = new Menu();
    const point = this.viewCoordinates(event.clientX, event.clientY);
    menu.addItem(item => item.setTitle("新建卡片").onClick(() => this.newNodeAt(Math.max(10, point.worldX), Math.max(10, point.worldY))));
    menu.addItem(item => item.setTitle("粘贴").setDisabled(!cardClipboard.fragment).onClick(() => this.pasteNodes(cardClipboard.mode)));
    menu.addItem(item => item.setTitle("排列").onClick(() => { this.autoLayout(); this.render(); }));
    menu.addItem(item => item.setTitle(BRANCH_APPEARANCE_MENU).onClick(() => this.openBranchStyle("canvas")));
    menu.addItem(item => item.setTitle("缩放至合适大小").onClick(() => this.resetView()));
    menu.addItem(item => item.setTitle("展开到层级").onClick(click => {
      const depth = new Menu();
      depth.addItem(entry => entry.setTitle("全部展开").onClick(() => { this.setViewDepth(null); this.setAllCollapsed(false); }));
      for (const level of [1, 2, 3, 4, 5, 6, 7, 8]) depth.addItem(entry => entry.setTitle(`展开到层级 ${level}`).onClick(() => this.setViewDepth(level)));
      depth.showAtPosition({ x: click instanceof MouseEvent ? click.clientX : event.clientX, y: click instanceof MouseEvent ? click.clientY : event.clientY });
    }));
    menu.showAtPosition({ x: event.clientX, y: event.clientY });
  }

  private toggleNativePanel(kind: "outline" | "board"): void {
    const closeOnly = this.nativePanelKind === kind;
    this.nativePanelRenderer?.dispose(); this.nativePanelRenderer = null;
    this.nativePanel?.remove(); this.nativePanel = null; this.nativePanelKind = null;
    if (closeOnly) return;
    this.nativePanelKind = kind;
    const mode = this.plugin.store.getStudyScene(this.plugin.store.activeStudySetId ?? "")?.interfaceMode;
    this.nativePanel = el("aside", { class: "ms-map-floating-panel" + (kind === "outline" ? mode === "traditional" ? " is-outline-replacement" : " is-outline-overlay" : ""), "aria-label": kind === "outline" ? "大纲面板" : "卡片分组看板面板" });
    const header = el("div", { class: "ms-map-floating-header" });
    header.append(el("span", { text: kind === "outline" ? "Outline" : "Cards" }), this.nativeIcon("关闭面板", "x", () => this.toggleNativePanel(kind)));
    const body = el("div", { class: "ms-map-floating-body" }); this.nativePanel.append(header, body); this.root!.append(this.nativePanel);
    const onSelect = (cardId: string) => {
      this.revealCard(cardId);
      this.plugin.viewEvents?.onMindmapCardSelect?.(cardId);
    };
    this.nativePanelRenderer = kind === "outline" ? new OutlineRenderer(this.plugin, { nativeChrome: true, onChange: () => this.render(), onSelect })
      : new CardBoardRenderer(this.plugin, { nativeChrome: true, onChange: () => this.render(), onSelect });
    this.nativePanelRenderer.mount(body);
  }

  private notifyUserCardSelection(cardId: string): void {
    this.nativePanelRenderer?.revealCard(cardId);
    this.plugin.viewEvents?.onMindmapCardSelect?.(cardId);
  }

  private openNativeTools(): void {
    const { modal, close } = createModal("管理脑图");
    const store = this.plugin.store;
    const maps = el("div", { class: "ms-native-tools-menu" });
    for (const canvas of store.canvases.filter(candidate => candidate.studySetId === store.activeStudySetId && candidate.kind !== "review")) {
      const row = el("div", { style: "display:flex;gap:6px;align-items:center;width:100%" });
      const select = el("button", { type: "button", style: "flex:1;min-width:0", text: canvas.name, "aria-pressed": String(canvas.id === this.currentCanvasId()) });
      select.addEventListener("click", () => { store.setActiveCanvas(canvas.id); this.options.onShowMindmap?.(); this.render(); this.plugin.refreshSidebar(); close(); });
      const remove = el("button", { type: "button", class: "ms-btn", text: "删除", "aria-label": `删除脑图：${canvas.name}` });
      remove.addEventListener("click", () => confirmCanvasDeletion(store, canvas, () => {
        close();
        this.render();
        this.plugin.refreshSidebar();
      }));
      row.append(select, remove);
      maps.append(row);
    }
    const create = el("button", { type: "button", text: "新建脑图…" });
    create.addEventListener("click", () => {
      close(); openTextModal({ title: "新建脑图", initial: "新脑图", onOk: name => {
        if (!name.trim()) return;
        if (!store.activeStudySetId) store.createStudySet(name.trim());
        else store.setActiveCanvas(store.createCanvas(store.activeStudySetId, name.trim()).id);
        this.options.onShowMindmap?.(); this.render(); this.plugin.refreshSidebar();
      } });
    });
    const multiple = el("button", { type: "button", text: "多选 ⌥⌘M" });
    multiple.addEventListener("click", () => { close(); this.options.onShowMindmap?.(); this.toggleSceneMultiSelect(); });
    const mapTools = el("button", { type: "button", text: "工具 ▸" });
    mapTools.addEventListener("click", event => { close(); this.openMapToolMenu(event); });
    const drawing = el("button", { type: "button", text: "新建手绘卡片…" });
    drawing.addEventListener("click", () => { close(); this.options.onHandwrite ? this.options.onHandwrite() : this.openDrawingCard(); });
    maps.append(create, multiple, mapTools, drawing); modal.append(maps);
    const tools = el("div", { class: "ms-native-tools-menu ms-toolbar" });
    const multi = this.multiSelectBtn, review = this.reviewControlBtn;
    this.buildToolbar(tools); this.multiSelectBtn?.remove(); this.multiSelectBtn = multi; this.reviewControlBtn = review;
    modal.append(tools);
  }

  private openDrawingCard(): void {
    const { modal, close } = createModal("手绘卡片");
    const cardPen = this.mindmapHandwritingPreset("pen");
    const drawing = reviewDrawingInput(cardPen ? { color: cardPen.color, width: handwritingPresetWidth(cardPen, "card"), opacity: cardPen.opacity } : {}); (drawing.element as HTMLDetailsElement).open = true;
    drawing.element.querySelector("summary")!.textContent = "手绘内容";
    const canvas = drawing.element.querySelector("canvas")!;
    canvas.setAttribute("aria-label", "在此绘制手绘卡片");
    const save = el("button", { class: "ms-btn primary", text: "添加到脑图" });
    save.addEventListener("click", () => {
      if (!drawing.value()?.some((stroke) => stroke.length)) { new Notice("请先绘制内容"); return; }
      this.plugin.store.libraryTransaction("添加手绘卡片", () => {
        const id = uid("card");
        this.plugin.store.addCard({ id, docPath: "", type: "comment", front: "", image: canvas.toDataURL("image/png"), tags: [], links: [], createdAt: new Date().toISOString() });
        this.addPlacedNode({ id: uid("node"), cardId: id, title: "", canvasId: this.currentCanvasId(), parentId: null, x: 100, y: 100, collapsed: false });
      });
      close(); this.render(); this.plugin.refreshSidebar();
    });
    modal.append(drawing.element, save);
  }

  /** Locate a card inside this canvas without echoing a user-selection event. */
  revealCard(cardId: string, source: "direct" | "linked" = "direct", options?: { autoZoom?: boolean }): boolean {
    if (!this.world) return false;
    const card = this.plugin.store.getCard(cardId);
    const targetId = card?.groupId ?? cardId;
    const candidates = this.scopedNodes().filter((node) => node.cardId === targetId && !this.isGroupedMember(node));
    const node = candidates.find((candidate) => this.nodeEls.has(candidate.id)) ?? candidates[0];
    if (!node) return false;
    const lineage: MindNode[] = [node];
    const visited = new Set([node.id]);
    let parentId = node.parentId;
    while (parentId && !visited.has(parentId)) {
      const parent = this.plugin.store.getNode(parentId);
      if (!parent || parent.canvasId !== node.canvasId) break;
      visited.add(parent.id); lineage.push(parent); parentId = parent.parentId;
    }
    if (this.options.subtreeRoot && !visited.has(this.options.subtreeRoot)) return false;
    this.syncCanvasState(this.currentCanvasId());
    this.focusId = null;
    this.transientVisibleIds = new Set(lineage.map((ancestor) => ancestor.id));
    if (this.reviewMode === "expand") this.maxDepth = Math.max(this.maxDepth, this.depthOf(node));
    this.setSearch("");
    const search = this.root?.querySelector<HTMLInputElement>(".ms-mm-search");
    if (search) search.value = "";
    this.multiSelect = false;
    this.selectSingle(node.id, source);
    const focus = source === "linked" || options?.autoZoom;
    if (focus) this.flushWheelZoom();
    this.render();
    const element = this.nodeEls.get(node.id);
    if (!element) return false;
    if (focus && this.scrollEl?.clientWidth && this.scrollEl.clientHeight) {
      this.focusLinkedNode(element, this.scrollEl);
    } else {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "auto" });
    }
    this.nativePanelRenderer?.revealCard(cardId);
    return true;
  }

  private focusLinkedNode(element: HTMLElement, scroll: HTMLElement): void {
    const zoom = this.plugin.store.settings.mindmapAutoFocusZoom !== false;
    const { x, y, width, height } = nodeRect(element);
    const { clientWidth, clientHeight } = scroll;
    if (zoom && this.viewScale < 1.15) {
      const readable = Math.min(1.3, clientWidth * 0.55 / Math.max(180, width), clientHeight * 0.5 / Math.max(100, height));
      this.viewScale = Math.max(this.viewScale, 1.1, Math.min(1.35, readable));
      this.applyView(true);
    }
    scroll.scrollLeft = this.viewGutterX + (x + width / 2) * this.viewScale - scroll.clientWidth / 2;
    scroll.scrollTop = this.viewGutterY + (y + height / 2) * this.viewScale - scroll.clientHeight / 2;
    this.positionNodeToolbar();
    if (zoom) {
      const strong = { outline: "4px solid var(--ms-accent, #5b6cff)", outlineOffset: "3px" };
      const soft = { ...strong, outlineWidth: "2px" };
      const reducedMotion = element.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.animate(reducedMotion ? [strong, strong] : [strong, soft, strong, soft], { duration: 1200 });
    }
  }

  // ===== 工具栏 =====
  private buildToolbar(toolbar: HTMLElement): void {
    clear(toolbar);
    const btn = (label: string, title: string, cb: () => void, toggle = false) => {
      const b = el("button", { class: "ms-tb-btn", text: label, title });
      b.style.width = "auto";
      b.style.padding = "0 8px";
      b.addEventListener("click", () => {
        cb();
        if (toggle) b.classList.toggle("is-active");
      });
      return b;
    };
    toolbar.append(
      this.multiSelectBtn = btn("多选", "进入多选模式，逐张点击卡片累计选择", () => this.setMultiSelect(!this.multiSelect)),
      btn("导入范围卡片", "把当前学习集或文档中的卡片引用到本脑图", () => this.importCards()),
      btn("新建节点", "在画布双击也可新建", () => this.newNodeAt(120, 120)),
      btn("手写", "在脑图画布上直接书写", () => this.setHandwritingMode(this.handwritingMode === "off" ? "pen" : "off")),
      btn("粘贴克隆", "把剪贴板子树作为独立内容加入本脑图", () => this.pasteNodes("clone")),
      btn("粘贴引用", "把剪贴板子树作为共享引用加入本脑图", () => this.pasteNodes("reference")),
      btn("连线模式", "开启后依次点击两个节点建立关联", () => this.toggleConnect(), true),
      btn("自动布局", "按层级重新排布", () => {
        this.autoLayout();
        this.render();
      }),
      btn("焦点", "聚焦选中节点的子树（再次点击退出）", () => this.toggleFocus(), true)
    );
    toolbar.append(btn("显示隐藏", "显示此脑图中被隐藏的节点，便于恢复", () => {
      this.showHidden = !this.showHidden;
      this.render();
    }, true));
    toolbar.append(btn("显示设置", "设置链接、卡片宽度和手写背景", () => this.openDisplaySettings()));
    toolbar.append(
      btn("撤销", "撤销上一次内容或关系变更", () => {
        if (!this.plugin.store.undoLibraryChange()) new Notice("没有可撤销的变更");
        this.plugin.refreshSidebar();
        this.plugin.refreshMindmap();
      }),
      btn("重做", "重做刚才撤销的变更", () => {
        if (!this.plugin.store.redoLibraryChange()) new Notice("没有可重做的变更");
        this.plugin.refreshSidebar();
        this.plugin.refreshMindmap();
      })
    );

    // 分支样式（10 种预设）
    const layoutSel = el("select", { class: "ms-select", title: "分支样式" }) as HTMLSelectElement;
    layoutSel.append(el("option", { value: "", text: "布局" }) as HTMLOptionElement);
    for (const s of BRANCH_STYLES) layoutSel.append(el("option", { value: s.id, text: s.name }) as HTMLOptionElement);
    layoutSel.value = this.plugin.store.settings.layout;
    layoutSel.addEventListener("change", () => this.setGlobalBranchLayout(layoutSel.value));
    toolbar.append(layoutSel);

    // 脑图复习
    const reviewSel = el("select", { class: "ms-select", title: "脑图复习模式" }) as HTMLSelectElement;
    [
      ["", "复习模式"],
      ["mask", "遮挡回忆"],
      ["title", "标题抽查"],
      ["expand", "逐级展开"],
      ["recite", "子脑图默写"],
    ].forEach(([v, l]) => reviewSel.append(el("option", { value: v, text: l }) as HTMLOptionElement));
    reviewSel.addEventListener("change", () => this.setReviewMode(reviewSel.value as any));
    toolbar.append(reviewSel);
    this.reviewControlBtn = btn("下一级", "复习：展开下一级 / 下一个分支", () => this.reviewStep());
    this.reviewControlBtn.style.display = "none";
    toolbar.append(this.reviewControlBtn);

    // 节点搜索过滤
    const search = el("input", { class: "ms-mm-search ms-tb-btn", type: "text", placeholder: "搜索节点…" }) as HTMLInputElement;
    search.style.width = "130px";
    search.addEventListener("input", () => this.setSearch(search.value.trim()));
    toolbar.append(search);

    toolbar.append(
      btn("导出图", "导出脑图为 PNG / SVG", () => exportMindmapPng(this.plugin))
    );

    toolbar.append(
      btn("放大", "放大导图", () => this.zoomBy(1.2)),
      btn("缩小", "缩小导图", () => this.zoomBy(1 / 1.2)),
      btn("适应", "重置缩放与位置", () => this.resetView()),
      btn("沉浸", "沉浸模式：隐藏工具栏专注整理", () => this.toggleImmersive(), true),
      btn("清空", "删除当前范围全部节点与连线", () => this.clearAll())
    );
  }

  // ===== 节点浮动工具栏 =====
  private nodeToolbarActions(multiple: boolean) {
    const item = (action: string, label: string, icon: string, title: string,
      run: (event: MouseEvent) => void, iconOnly = false) => ({ action, label, icon, title, run, iconOnly });
    if (multiple) {
      return [
        item("cut", "剪切", "scissors", "剪切选中卡片和子树", () => this.cutNodes(), true),
        item("copy", "复制", "copy", "复制选中卡片和子树", () => this.copyNodes(), true),
        item("color", "颜色", "palette", "设置卡片颜色", () => this.pickColor(), true),
        item("tag", "标签", "tag", "编辑卡片标签", () => this.editTags(), true),
        item("link", "链接", "link", "添加卡片链接", () => this.addLink()),
        item("summary", "概要", "brackets", "创建概要", () => this.createSummary()),
        item("regroup", "重组", "network", "重组节点", () => this.regroupNodes()),
        item("merge", "合并", "combine", "合并卡片", () => this.mergeNodes()),
        item("chat", "对话", "message-circle", "使用选中卡片对话", () => {
          const text = this.selectedNodes().map(node => {
            const content = nodeContent(this.plugin.store, node);
            return [content.heading, content.excerpt, content.note, ...content.comments].filter(Boolean).join("\n");
          }).join("\n\n");
          if (this.plugin.studyWorkspace) this.plugin.studyWorkspace.showAiContext({ text, label: "选中卡片" });
          else new Notice("请在学习工作区中打开对话");
        }),
        item("delete", "删除", "trash-2", "选择移除脑图节点或删除卡片", () => this.deleteSelectedNodes(), true),
        item("more", "更多", "ellipsis", "更多卡片操作", (event) => this.showSelectionMore(event), true)
      ];
    }
    // MN5 order: icon actions (colours/tags/delete are unlabelled icons there), then
    // 分支布局 / 焦点 / 链接 / 添加复习, then 更多. Self-made 退出多选 stays at the end.
    return [
      item("cut", "剪切", "scissors", "剪切选中卡片和子树", () => this.cutNodes(), true),
      item("copy", "复制", "copy", "复制选中卡片和子树", () => this.copyNodes(), true),
      item("color", "颜色", "palette", "设置卡片颜色", () => this.pickColor(), true),
      item("tag", "标签", "tag", "编辑卡片标签", () => this.editTags(), true),
      item("edit", "编辑", "pencil", "编辑卡片与批注", () => {
        const cardId = this.selectedCardId();
        if (cardId) openCardEditor(this.plugin, cardId, () => this.render());
      }),
      item("delete", "删除", "trash-2", "选择移除脑图节点或删除卡片", () => this.deleteSelectedNodes(), true),
      item("layout", "分支布局", "git-branch", "选择分支布局样式", (event) => this.openBranchLayoutMenu(event)),
      item("focus", "焦点", "focus", "聚焦选中节点的子树（再次点击退出）", () => this.toggleFocus()),
      item("link", "链接", "link", "添加卡片链接", () => this.addLink()),
      item("review", "添加复习", "graduation-cap", "把选中卡片加入当前复习卡组", () => this.enrollSelectedForReview()),
      item("more", "更多", "ellipsis", "更多卡片操作", (event) => this.showSelectionMore(event), true),
      item("close", "退出多选", "x", "退出选择模式", () => this.exitSelection(), true)
    ];
  }

  private buildNodeToolbar(toolbar: HTMLElement, multiple = false): void {
    clear(toolbar);
    for (const { action, label, icon, title, run, iconOnly } of this.nodeToolbarActions(multiple)) {
      const b = el("button", { class: "ms-node-tb-item", title, "aria-label": label, "data-action": action, type: "button" });
      // MN5 keeps the first cluster icon-only; the four named actions stay as text.
      if (iconOnly) b.dataset.iconOnly = "true";
      const glyph = el("span", { class: "ms-selection-icon", "aria-hidden": "true" });
      setIcon(glyph, icon);
      b.append(glyph, el("span", { class: "ms-selection-label", text: label }));
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        run(e);
      });
      toolbar.append(b);
    }
  }

  private selectedCardId(): string | undefined {
    const nodes = this.selectedNodes();
    return nodes.length === 1 ? nodes[0].cardId : undefined;
  }

  /** MN5 分支布局：列出预设样式并标出当前选中节点/画布的样式。 */
  private openBranchLayoutMenu(event: MouseEvent): void {
    const nodes = this.selectedNodes();
    const fallback = this.plugin.store.settings.layout;
    const current = BRANCH_STYLES.find(style => nodes.length && nodes.every(node => (node.layout ?? fallback) === style.id))
      ?? BRANCH_STYLES.find(style => style.id === fallback) ?? BRANCH_STYLES[0];
    const menu = new Menu();
    for (const style of BRANCH_STYLES) {
      menu.addItem(item => item.setTitle(style.name).setChecked(style.id === current.id).onClick(() =>
        nodes.length ? this.applyBranchStyle(nodes, style.id) : this.setGlobalBranchLayout(style.id)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle(`应用「${current.name}」到整张脑图并排列`).onClick(() => this.applyWholeMapStyle(current.id)));
    menu.addItem(item => item.setTitle("更多分支样式…").onClick(() => this.openBranchStyle(nodes.length ? "selection" : "canvas")));
    menu.showAtMouseEvent(event);
  }

  private setGlobalBranchLayout(style: string): void {
    const store = this.plugin.store;
    store.settings.layout = style;
    store.save();
    this.autoLayout();
    this.render();
  }

  private enrollSelectedForReview(): void {
    const cardIds = [...new Set(this.selectedNodes().map(node => node.cardId).filter((id): id is string => !!id))];
    if (!cardIds.length) { new Notice("选中的节点没有关联卡片"); return; }
    enrollCardsForReview(this.plugin, cardIds, () => this.render());
  }

  /** 选中整个分支：当前选中节点及其全部子孙节点。 */
  private selectWholeBranch(): void {
    const roots = this.selectedNodes();
    if (!roots.length) return;
    const all = this.plugin.store.nodes, ids = new Set<string>(roots.map(node => node.id));
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of all) {
        if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) { ids.add(node.id); grew = true; }
      }
    }
    this.multiSelect = ids.size > 1 || this.multiSelect;
    this.selectionSource = "direct";
    this.selectedIds = ids;
    this.applySelectionClasses(); this.render();
    new Notice(`已选中整个分支（${ids.size} 个节点）`);
  }

  private setSelectedCollapsed(collapsed: boolean): void {
    this.setBranchesCollapsed(this.selectedNodes().filter(node => this.plugin.store.hasChildNodes(node.id)), collapsed);
    this.render();
  }

  private exportSelected(kind: "branch" | "card"): void {
    const nodes = this.selectedNodes();
    if (!nodes.length) { new Notice("请先选中卡片"); return; }
    if (kind === "card") { void exportMindmapNodes(this.plugin, [nodes[0].id], "card"); return; }
    const all = this.plugin.store.nodes, ids = new Set<string>(nodes.map(node => node.id));
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of all) if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) { ids.add(node.id); grew = true; }
    }
    void exportMindmapNodes(this.plugin, [...ids], "branch");
  }

  /** MN5 更多菜单：16 项按基准顺序，插件自有动作收在「更多操作…」。 */
  private showSelectionMore(event: MouseEvent): void {
    const nodes = this.selectedNodes();
    if (!nodes.length) return;
    const menu = new Menu();
    trackCardActionMenu(menu);
    const cardId = nodes.length === 1 ? nodes[0].cardId : undefined;
    const card = cardId ? this.plugin.store.getCard(cardId) : undefined;
    const item = (label: string, action: () => void, disabled = false) => menu.addItem(entry => entry.setTitle(label).setDisabled(disabled).onClick(action));
    const refresh = () => this.render();
    item("剪切", () => this.cutNodes());
    item("复制", () => this.copyNodes());
    item("粘贴", () => this.pasteNodes(cardClipboard.mode), !cardClipboard.fragment);
    item("整卡截图批注", () => cardId && openCardInk(this.plugin, cardId, "snapshot", refresh), !cardId);
    item("导出分支", () => this.exportSelected("branch"));
    item("导出本卡", () => this.exportSelected("card"), nodes.length !== 1);
    item("选中整个分支", () => this.selectWholeBranch());
    item("塌缩成子脑图", () => this.collapseToSubmap(), nodes.length !== 1);
    item("复制克隆到剪贴板", () => {
      if (!copyCardFragment(this.plugin, nodes[0].id, "clone")) new Notice("该节点没有可复制的卡片");
    }, !cardId);
    item("重置尺寸和字体比例", () => cardId && resetCardTypography(this.plugin, cardId, refresh), !cardId);
    item("从脑图中移除", () => removeCardFromMindmap(this.plugin, nodes[0], refresh));
    item("清除富文本格式", () => cardId && clearCardRichFormat(this.plugin, cardId, refresh), !cardId);
    item("展开", () => this.setSelectedCollapsed(false));
    item("折叠", () => this.setSelectedCollapsed(true));
    if (this.multiSelect) {
      item("分支布局", () => this.openBranchLayoutMenu(event));
      item("焦点", () => this.toggleFocus());
      item("添加复习", () => this.enrollSelectedForReview());
      item("退出多选", () => this.exitSelection());
    }
    item("更多操作…", () => this.showSelectionExtra(event, nodes));
    item("自定义…", () => this.openDisplaySettings());
    menu.showAtMouseEvent(event);
  }

  /** 更多操作…：插件自有与高级动作，保持不删。 */
  private showSelectionExtra(event: MouseEvent, captured?: MindNode[]): void {
    const nodes = captured?.length ? captured : this.selectedNodes();
    if (!nodes.length) return;
    const menu = new Menu();
    trackCardActionMenu(menu);
    const cardId = nodes.length === 1 ? nodes[0].cardId : undefined;
    const card = cardId ? this.plugin.store.getCard(cardId) : undefined;
    const item = (label: string, action: () => void, disabled = false) => menu.addItem(entry => entry.setTitle(label).setDisabled(disabled).onClick(action));
    const refresh = () => this.render();
    this.addParentNodeActions(menu, nodes);
    if (nodes.length === 1) this.addNodeCreationItems(menu, nodes[0]);
    item("粘贴克隆", () => this.pasteNodes("clone"), !cardClipboard.fragment);
    item("粘贴引用", () => this.pasteNodes("reference"), !cardClipboard.fragment);
    item("复制卡片克隆", () => { if (!copyCardFragment(this.plugin, nodes[0].id, "clone")) new Notice("该节点没有可复制的卡片"); }, !cardId);
    item("复制卡片引用", () => { if (!copyCardFragment(this.plugin, nodes[0].id, "reference")) new Notice("该节点没有可复制的卡片"); }, !cardId);
    item("复制卡片URL", () => {
      if (!card) return;
      void navigator.clipboard.writeText(cardUrl(this.plugin.app.vault.getName(), card.id)).then(() => new Notice("已复制卡片链接")).catch(error => new Notice("无法复制卡片链接：" + String(error)));
    }, !card);
    item("断开引用", () => detachNode(this.plugin, nodes[0], refresh), nodes.length !== 1 || !nodes[0].cardId);
    item("按内容拆分…", () => openNodeSplit(this.plugin, nodes[0], () => { this.revealedIds.clear(); refresh(); }), nodes.length !== 1);
    item("连续摘录", () => {
      const reader = this.plugin.activeReader;
      if (!(reader instanceof ReaderView) || !card || !reader.continueExcerptInCard(card.id)) new Notice("请先在同一 PDF 中选择摘录笔");
    }, nodes.length !== 1 || !card || !(this.plugin.activeReader instanceof ReaderView) || this.plugin.activeReader.getFilePath() !== card.docPath);
    item("解除合并", () => { if (card) { this.plugin.store.unmergeCard(card.id); refresh(); } }, nodes.length !== 1 || !card?.mergedCards?.length);
    item("概要", () => this.createSummary(), nodes.length < 2);
    item("重新分组", () => this.regroupNodes(), nodes.length < 2);
    item("合并", () => this.mergeNodes(), nodes.length < 2);
    item("颜色", () => cardId && openCardColorPicker(this.plugin, cardId, refresh), !cardId);
    item("标签", () => cardId && openCardTagsEditor(this.plugin, cardId, refresh), !cardId);
    item("编辑标题", () => cardId && openCardTitleEditor(this.plugin, cardId, refresh), !cardId);
    item("编辑卡片", () => cardId && openCardEditor(this.plugin, cardId, refresh), !cardId);
    item("空白手写", () => cardId && openCardInk(this.plugin, cardId, "blank", refresh), !cardId);
    item("追加批注", () => cardId && appendCardAnnotation(this.plugin, cardId, refresh), !cardId);
    item("文本转标题", () => cardId && convertCardTextToTitle(this.plugin, cardId, refresh), !cardId || !!card?.image || !!card?.images?.length || !card?.front.trim());
    item("朗读", () => cardId && speakCard(this.plugin, cardId), !cardId);
    item("添加到复习", () => cardId && addCardToReview(this.plugin, cardId, refresh), !cardId);
    item("设为标题", () => cardId && openCardTitleEditor(this.plugin, cardId, refresh), !cardId);
    const notesForCard = () => card?.anchorAnnId ? (notebookMeta(this.plugin.store.getDocMeta(card.docPath)).pdfExtendNotes ?? []).filter(note => note.sourceAnnId === card.anchorAnnId) : [];
    const toggleNotes = (collapsed: boolean) => {
      if (!card) return;
      const notes = notesForCard();
      if (!notes.length) { new Notice("这张卡还没有留白评论"); return; }
      updateNotebookMeta(this.plugin, card.docPath, { pdfExtendNotes: (notebookMeta(this.plugin.store.getDocMeta(card.docPath)).pdfExtendNotes ?? []).map(note => notes.some(target => target.id === note.id) ? { ...note, collapsed } : note) });
      refresh();
    };
    item("展开留白", () => toggleNotes(false), !card || !notesForCard().length);
    item("折叠留白", () => toggleNotes(true), !card || !notesForCard().length);
    item("添加到脑图", () => {
      if (!card) return;
      const store = this.plugin.store, canvasId = store.activeCanvasId;
      const existing = store.getNodesByCard(card.id).find(node => node.canvasId === canvasId);
      if (existing) { if (existing.hidden) this.plugin.store.setNodeHidden(existing.id, false); refresh(); return; }
      const free = store.isFreeExcerptMode?.(), anchor = free ? this.viewportAnchor() ?? { x: 40, y: 40 } : { x: 320, y: 40 };
      const root = free ? undefined : store.getNodesByCanvas(canvasId).find(node => node.docPath === card.docPath && !node.parentId && !node.cardId && !node.hidden);
      const parentId = free ? null : root?.id ?? uid("node");
      if (parentId && !root) this.addPlacedNode({ id: parentId, parentId: null, title: card.docPath.split("/").pop() ?? "文档",
        docPath: card.docPath, canvasId, collapsed: false, x: 40, y: 40 });
      this.addPlacedNode({ id: uid("node"), parentId, cardId: card.id, title: card.front.slice(0, 60) || "卡片",
        docPath: card.docPath, canvasId, collapsed: false, ...anchor });
      refresh();
    }, !card);
    const pickTarget = (label: string, run: (targetId: string) => void) => {
      if (!card) return;
      const candidates = this.plugin.store.cards.filter(candidate => candidate.id !== card.id && !candidate.groupId);
      if (!candidates.length) { new Notice("没有可选的其它卡片"); return; }
      const { modal, close } = createModal(label);
      const list = el("div", { style: "max-height:50vh;overflow:auto" });
      for (const candidate of candidates.slice(0, 200)) {
        const button = el("button", { class: "ms-native-menu-row", text: (candidate.title || candidate.front || "(空卡)").slice(0, 80) });
        button.addEventListener("click", () => { close(); run(candidate.id); });
        list.append(button);
      }
      const cancel = el("button", { class: "ms-btn", text: "取消" }); cancel.addEventListener("click", close);
      modal.append(el("p", { class: "ms-muted", text: "选择目标卡片；操作可用一次撤销恢复。" }), list, cancel);
    };
    item("加为评论", () => pickTarget("加为评论", targetId => {
      if (!card) return;
      const target = this.plugin.store.getCard(targetId);
      if (!target) return;
      this.plugin.store.libraryTransaction("加为评论", () => {
        this.plugin.store.updateCard(targetId, { back: [target.back, card.front].filter(Boolean).join("\n\n") });
        for (const node of this.plugin.store.getNodesByCard(card.id)) this.plugin.store.setNodeHidden(node.id, true);
        this.plugin.store.updateCard(card.id, { hidden: true });
      });
      refresh();
    }), !card);
    item("合并到", () => pickTarget("合并到", targetId => {
      if (!card) return;
      this.plugin.store.mergeCards(targetId, [card.id]);
      refresh();
    }), !card);
    item("文本优先", () => {
      if (!card) return;
      this.plugin.store.updateCard(card.id, { textFirst: !card.textFirst }); refresh();
    }, !card);
    item("摘录遮挡", () => toggleCardOcclusion(this.plugin, nodes, refresh));
    item("整卡遮挡", () => this.toggleSelectedOcclusion());
    item("在此处隐藏", () => this.hideSelected());
    item("评论", () => this.editComments(), nodes.length !== 1);
    item("打开子脑图", () => this.openChildMap(), nodes.length !== 1);
    item("创建子脑图…", () => this.createSelectedSubmap(), nodes.length !== 1 || !!nodes[0].submapId);
    item("重命名子脑图…", () => this.renameSelectedSubmap(), nodes.length !== 1 || !nodes[0].submapId);
    item("删除子脑图…", () => this.deleteSelectedSubmap(), nodes.length !== 1 || !nodes[0].submapId);
    item("展开子脑图", () => this.expandSubmap(), nodes.length !== 1);
    item("设置分支样式…", () => this.openBranchStyle(), nodes.length !== 1);
    item(nodes[0].titleOnly ? "显示卡片正文" : "仅显示标题", () => {
      this.plugin.store.updateNode(nodes[0].id, { titleOnly: !nodes[0].titleOnly }); refresh();
    }, nodes.length !== 1);
    if (card) addCardDeletionItem(menu, card, () => confirmCardDeletion(this.plugin.store, card.id, refresh), "删除");
    else item("删除", () => {}, true);
    menu.showAtMouseEvent(event);
  }

  private updateNodeToolbar(): void {
    if (!this.nodeToolbarEl) return;
    const count = this.selectedIds.size;
    const multiple = this.multiSelect || count >= 2;
    if (this.nodeToolbarEl.dataset.mode !== String(multiple)) {
      this.nodeToolbarEl.dataset.mode = String(multiple);
      this.buildNodeToolbar(this.nodeToolbarEl, multiple);
    }
    this.nodeToolbarEl.style.display = this.plugin.store.settings.mindmapNodeMenuTrigger === "select" &&
      this.selectionSource === "direct" && (multiple || count > 0) ? "flex" : "none";
    this.nodeToolbarEl.setAttribute("data-selection", String(count));
    this.nodeToolbarEl.setAttribute("aria-label", `${multiple ? "多选" : "卡片"}操作，已选 ${count} 张卡片`);
    this.root?.setAttribute("data-selection-mode", multiple ? "multiple" : "single");
    this.root?.classList.toggle("is-multi-select", this.multiSelect);
    this.multiSelectBtn?.classList.toggle("is-active", this.multiSelect);
    this.multiSelectBtn?.setAttribute("aria-pressed", String(this.multiSelect));
    for (const button of this.nodeToolbarEl.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
      if (button.dataset.action === "edit") {
        const cardId = this.selectedCardId();
        button.disabled = !cardId || !this.plugin.store.getCard(cardId);
        button.style.display = button.disabled ? "none" : "";
      } else if (["summary", "regroup", "merge"].includes(button.dataset.action ?? "")) {
        button.disabled = count < 2;
      } else button.disabled = button.dataset.action !== "close" && count === 0;
    }
    this.positionNodeToolbar();
  }

  /** Screen rectangles include zoom and scroll; overlay coordinates stay local to the map root. */
  private positionNodeToolbar(): void {
    if (this.pinchGeom) return;
    const bar = this.nodeToolbarEl, root = this.root, viewport = this.scrollEl;
    if (!bar || !root || !viewport || bar.style.display === "none") return;
    const area = viewport.getBoundingClientRect(), origin = root.getBoundingClientRect();
    const inset = 12, left = area.left + inset, right = area.right - inset;
    const top = area.top + inset, bottom = area.bottom - inset;
    bar.style.maxWidth = `${Math.max(1, right - left)}px`;
    bar.style.maxHeight = `${Math.max(1, bottom - top)}px`;
    const width = bar.offsetWidth, height = bar.offsetHeight;
    const visible = [...this.selectedIds].map(id => this.nodeEls.get(id)?.getBoundingClientRect())
      .filter((box): box is DOMRect => !!box && box.right > area.left && box.left < area.right && box.bottom > area.top && box.top < area.bottom);
    const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, Math.max(low, high)));
    let x = left + (right - left - width) / 2, y = top;
    if (visible.length) {
      const card = { left: Math.min(...visible.map(box => box.left)), right: Math.max(...visible.map(box => box.right)), top: Math.min(...visible.map(box => box.top)), bottom: Math.max(...visible.map(box => box.bottom)) };
      x = (card.left + card.right - width) / 2;
      if (card.top - height - 12 >= top) y = card.top - height - 12;
      else if (card.bottom + height + 12 <= bottom) y = card.bottom + 12;
      else if (card.right + width + 12 <= right) { x = card.right + 12; y = card.top; }
      else if (card.left - width - 12 >= left) { x = card.left - width - 12; y = card.top; }
      else y = card.top + card.bottom > top + bottom ? top : bottom - height;
    }
    bar.style.left = `${clamp(x, left, right - width) - origin.left}px`;
    bar.style.top = `${clamp(y, top, bottom - height) - origin.top}px`;
  }

  private setMultiSelect(enabled: boolean): void {
    if (enabled) this.selectEdge(null);
    if (enabled) this.setHandwritingMode("off");
    this.selectionSource = "direct";
    this.multiSelect = enabled;
    this.dragged = false;
    if (enabled) { this.connectMode = false; this.pendingFrom = null; }
    else this.clearSelection();
    this.updateNodeToolbar();
  }

  /** Scene-shell entry points. Keep organizer actions owned by the mindmap, anchored to the caller's tool row. */
  openSceneCopyMoveMenu(anchor: HTMLElement): void {
    const bounds = anchor.getBoundingClientRect();
    const menu = new Menu();
    menu.addItem(item => item.setTitle("复制选中卡片").setDisabled(!this.selectedIds.size).onClick(() => this.copyNodes()));
    menu.addItem(item => item.setTitle("粘贴独立副本").setDisabled(!cardClipboard.fragment).onClick(() => this.pasteNodes("clone")));
    menu.addItem(item => item.setTitle("粘贴共享引用").setDisabled(!cardClipboard.fragment).onClick(() => this.pasteNodes("reference")));
    menu.showAtPosition({ x: bounds.left, y: bounds.bottom });
  }

  toggleSceneConnectMode(): void {
    this.toggleConnect();
    this.root?.classList.toggle("is-connect-mode", this.connectMode);
  }

  toggleSceneMultiSelect(): void {
    this.setMultiSelect(!this.multiSelect);
  }

  private exitSelection(): void {
    this.multiSelect = false;
    this.clearSelection();
  }

  // ===== 缩放/平移 =====
  private get usesDesktopMouse(): boolean {
    return this.plugin.store.settings.mindmapMouseMode === "mouse";
  }

  private onWheel(e: WheelEvent): void {
    const target = e.target as Element | null;
    if (target?.closest("input, textarea, select, [contenteditable='true'], .ms-map-floating-panel, .ms-node-toolbar, .ms-native-map-rail, .ms-toolbar, .ms-map-ink-palette, .ms-map-ink-settings")) return;
    const scroll = this.scrollEl;
    const mode = e.deltaMode;
    const deltaY = this.normalizedWheelDelta(e.deltaY, mode, this.viewportH || window.innerHeight);
    const desktop = this.usesDesktopMouse;
    if (desktop ? e.shiftKey : !e.ctrlKey && !e.metaKey) {
      const deltaX = this.normalizedWheelDelta(e.deltaX, mode, this.viewportW || window.innerWidth);
      if (!scroll || !Number.isFinite(deltaX) || !Number.isFinite(deltaY) || (!desktop && (deltaX === 0 || deltaY === 0))) return;
      e.preventDefault();
      if (desktop && deltaX === 0) scroll.scrollLeft += deltaY;
      else {
        scroll.scrollLeft += deltaX;
        scroll.scrollTop += deltaY;
      }
      return;
    }
    if (desktop && !deltaY && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (!Number.isFinite(deltaY) || deltaY === 0 || this.pinchGeom || !this.world) return;
    const factor = Math.exp(-PINCH_WHEEL_EXPONENT * deltaY);
    const next = Math.max(0.1, Math.min(6, this.viewScale * factor));
    if (next === this.viewScale) return;
    const batch = this.wheelBatch ??= { scale: this.viewScale, steps: [] };
    batch.steps.push({ x: e.clientX, y: e.clientY, scale: next });
    // 每步只预览比例。帧末提交画布尺寸、滚动锚点和工具条位置。
    this.viewScale = next;
    this.world.style.transform = `scale(${next})`;
    if (!this.wheelFrame) this.wheelFrame = requestAnimationFrame(this.flushWheelZoom);
  }

  private flushWheelZoom = (): void => {
    if (this.wheelFrame) cancelAnimationFrame(this.wheelFrame);
    this.wheelFrame = 0;
    const batch = this.wheelBatch;
    this.wheelBatch = null;
    const scroll = this.scrollEl;
    if (!scroll || !batch) return;
    const rect = scroll.getBoundingClientRect();
    let scale = batch.scale;
    let left = scroll.scrollLeft - this.viewGutterX, top = scroll.scrollTop - this.viewGutterY;
    for (const step of batch.steps) {
      const x = step.x - rect.left, y = step.y - rect.top;
      left = (left + x) * step.scale / scale - x;
      top = (top + y) * step.scale / scale - y;
      scale = step.scale;
    }
    this.applyView(false);
    scroll.scrollLeft = this.viewGutterX + left;
    scroll.scrollTop = this.viewGutterY + top;
    this.positionNodeToolbar();
  };

  /** Wheel line is 16 CSS px; wheel page spans the current map viewport on that axis. */
  private normalizedWheelDelta(delta: number, deltaMode: number, pageSize: number): number {
    if (deltaMode === 1) return delta * WHEEL_LINE_HEIGHT_CSS_PX;
    if (deltaMode === 2) return delta * Math.max(1, pageSize);
    return delta;
  }

  private onTouchPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || this.handwritingMode !== "off") return;
    if ((event.target as Element).closest("button,input,textarea,select,[contenteditable=true],.ms-map-floating-panel")) return;
    this.touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.touchPoints.size === 1) {
      window.addEventListener("pointermove", this.onTouchPointerMove, true);
      window.addEventListener("pointerup", this.onTouchPointerEnd, true);
      window.addEventListener("pointercancel", this.onTouchPointerEnd, true);
      window.addEventListener("blur", this.clearTouchPointers);
    }
    if (this.touchPoints.size === 2) {
      this.finishNodeDrag?.(); this.finishCanvasGesture?.(); this.finishPortDrag?.();
      if (this.scrollEl && this.world && this.canvasWrap) {
        this.pinchGeom = {
          scrollRect: this.scrollEl.getBoundingClientRect(), worldRect: this.world.getBoundingClientRect(),
          scrollLeft: this.scrollEl.scrollLeft, scrollTop: this.scrollEl.scrollTop,
        };
        this.prepareGestureSurface(Math.max(0.1, this.viewScale * 0.5));
      }
      this.world?.classList.add("is-pinching");
      const [a,b] = [...this.touchPoints.values()]; this.pinchDistance = Math.hypot(a.x-b.x,a.y-b.y);
      event.preventDefault(); event.stopPropagation();
    }
  };
  private onTouchPointerMove = (event: PointerEvent): void => {
    if (!this.touchPoints.has(event.pointerId)) return;
    this.touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.touchPoints.size !== 2) return;
    const [a,b] = [...this.touchPoints.values()], distance = Math.hypot(a.x-b.x,a.y-b.y);
    if (distance > 0 && this.pinchDistance > 0) {
      const factor = distance / this.pinchDistance;
      this.pinchPending = { x: (a.x+b.x)/2, y: (a.y+b.y)/2, factor: (this.pinchPending?.factor ?? 1) * factor };
      if (!this.pinchFrame) this.pinchFrame = requestAnimationFrame(() => {
        this.pinchFrame = 0;
        const pending = this.pinchPending; this.pinchPending = null;
        if (pending) this.zoomAt(pending.x, pending.y, pending.factor);
      });
    }
    this.pinchDistance = distance; event.preventDefault(); event.stopPropagation();
  };
  private onTouchPointerEnd = (event: PointerEvent): void => {
    if (!this.touchPoints.has(event.pointerId)) return;
    if (this.pinchFrame) {
      cancelAnimationFrame(this.pinchFrame); this.pinchFrame = 0;
      const pending = this.pinchPending; this.pinchPending = null;
      if (event.type !== "pointercancel" && pending) this.zoomAt(pending.x, pending.y, pending.factor);
    }
    this.touchPoints.delete(event.pointerId); this.pinchDistance = 0;
    this.finishPinch();
    this.world?.classList.remove("is-pinching");
    if (!this.touchPoints.size) this.clearTouchPointers();
  };
  private clearTouchPointers = (): void => {
    if (this.pinchFrame) cancelAnimationFrame(this.pinchFrame);
    this.pinchFrame = 0; this.pinchPending = null;
    this.touchPoints.clear(); this.pinchDistance = 0;
    this.finishPinch();
    this.world?.classList.remove("is-pinching");
    window.removeEventListener("pointermove", this.onTouchPointerMove, true);
    window.removeEventListener("pointerup", this.onTouchPointerEnd, true);
    window.removeEventListener("pointercancel", this.onTouchPointerEnd, true);
    window.removeEventListener("blur", this.clearTouchPointers);
  };

  private onSpaceKeyDown = (event: KeyboardEvent): void => {
    const scroll = this.scrollEl, target = event.target;
    if (event.code !== "Space" || event.defaultPrevented || event.isComposing
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || !scroll || !(target instanceof Element) || !scroll.contains(target) || !this.canPanFrom(event)
      || target.closest(`a,${EDGE_TARGET}`)) return;
    event.preventDefault();
    if (this.spacePanning) return;
    this.spacePanning = true;
    this.spaceKeyNodeId = target.matches(".ms-node[data-id]") ? (target as HTMLElement).dataset.id : undefined;
    scroll.style.cursor = "grab";
    window.addEventListener("keyup", this.onSpaceKeyUp, true);
    window.addEventListener("blur", this.resetSpacePan);
  };

  private onSpaceKeyUp = (event: KeyboardEvent): void => {
    if (event.code !== "Space" || !this.spacePanning) return;
    const id = this.spaceKeyNodeId;
    this.resetSpacePan();
    if (!id) return;
    const nodeEl = this.nodeEls.get(id);
    // Space 单独按下时，沿用原来的键盘选卡行为。
    if (!nodeEl || nodeEl.ownerDocument.activeElement !== nodeEl || !this.canPanFrom(event)) return;
    const node = this.plugin.store.getNode(id);
    if (node) this.selectNodeFromKeyboard(node, event);
  };

  private resetSpacePan = (): void => {
    if (!this.spacePanning) return;
    this.spacePanning = false;
    this.spaceKeyNodeId = undefined;
    window.removeEventListener("keyup", this.onSpaceKeyUp, true);
    window.removeEventListener("blur", this.resetSpacePan);
    this.scrollEl?.style.removeProperty("cursor");
  };

  private preventMiddleDefault = (event: MouseEvent): void => {
    if (event.button === 1 && this.canPanFrom(event)) event.preventDefault();
  };

  private preventSpacePanClick = (event: MouseEvent): void => {
    // pointerdown 的 preventDefault 不会阻止随后生成的 click。
    if (!this.suppressSpaceClick || !event.detail) return;
    event.preventDefault();
    event.stopPropagation();
  };

  private canPanFrom(event: Event): boolean {
    const target = event.target;
    return this.handwritingMode === "off" && target instanceof Element
      && !target.closest(CANVAS_GESTURE_EXCLUDED) && !target.ownerDocument.querySelector(MODAL_SELECTOR);
  }

  private onCanvasToolPointerDown = (event: PointerEvent): void => {
    const spacePan = event.button === 0 && this.spacePanning;
    const rightPan = event.button === 2 && this.usesDesktopMouse;
    if (event.button === 0) this.suppressSpaceClick = false;
    if (event.button === 2) this.recentRightPan = null;
    if (!spacePan && !rightPan && event.button !== 1) return;
    if (!this.canPanFrom(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (spacePan) {
      this.spaceKeyNodeId = undefined;
      this.suppressSpaceClick = true;
    }
    if (this.finishCanvasGesture || this.finishNodeDrag || this.pinchGeom) return;
    this.startCanvasPan(event);
  };

  private suppressRightContextMenu = (event: MouseEvent): void => {
    if (!this.usesDesktopMouse || event.button !== 2) return;
    const recent = this.recentRightPan;
    // 合成菜单和键盘菜单没有对应的右键手势，继续交给原菜单入口。
    const followsRightPan = recent && performance.now() < recent.until
      && (event.isTrusted || (event instanceof PointerEvent && event.pointerId === recent.pointerId));
    if (this.rightPanPointer === null && !followsRightPan) return;
    event.preventDefault();
    event.stopPropagation();
  };

  private onCanvasPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !this.canPanFrom(event) || this.finishCanvasGesture || this.pinchGeom) return;
    if ((event.target as Element).closest(`.ms-node,${EDGE_TARGET}`)) return;
    if (this.selectedEdge) this.selectEdge(null);
    if (this.connectMode) return;
    this.scrollEl?.focus({ preventScroll: true });
    if (this.usesDesktopMouse && !this.spacePanning && event.pointerType !== "touch") {
      this.startMarqueeSelection(event);
    } else {
      if (!this.addsToSelection(event)) this.clearSelection();
      this.startCanvasPan(event);
    }
  }

  private addsToSelection(event: MouseEvent): boolean {
    return this.multiSelect || event.shiftKey || event.ctrlKey || event.metaKey;
  }

  private startCanvasPan(event: PointerEvent): void {
    const scroll = this.scrollEl;
    if (!scroll) return;
    const left = scroll.scrollLeft, top = scroll.scrollTop;
    const rightPan = event.button === 2;
    const nodeId = rightPan ? (event.target as Element).closest<HTMLElement>(".ms-node")?.dataset.id : undefined;
    if (rightPan) this.rightPanPointer = event.pointerId;
    let moved = false;
    const move = (next: PointerEvent) => {
      const dx = next.clientX - event.clientX, dy = next.clientY - event.clientY;
      if (!moved && rightPan && Math.hypot(dx, dy) < RIGHT_PAN_THRESHOLD) return;
      moved = true;
      scroll.scrollLeft = left - dx;
      scroll.scrollTop = top - dy;
    };
    this.trackCanvasGesture(event, move, (up) => {
      if (!rightPan) return;
      this.rightPanPointer = null;
      if (!up) return;
      move(up);
      // 部分系统在 pointerup 后才发 contextmenu，短按的菜单也已由此处打开。
      this.recentRightPan = { pointerId: event.pointerId, until: performance.now() + CONTEXT_MENU_DELAY };
      if (moved) return;
      const node = nodeId ? this.plugin.store.getNode(nodeId) : undefined;
      const nodeEl = nodeId ? this.nodeEls.get(nodeId) : undefined;
      if (node && nodeEl) this.showNodeContextMenu(up, node, nodeEl);
      else this.openBackgroundMenu(up);
    });
  }

  private startMarqueeSelection(event: PointerEvent): void {
    const root = this.root;
    if (!root) return;
    const append = this.addsToSelection(event);
    const initialIds = append ? new Set(this.selectedIds) : [];
    let box: HTMLElement | undefined;
    const move = (next: PointerEvent) => {
      const x = next.clientX, y = next.clientY;
      if (!box && Math.hypot(x - event.clientX, y - event.clientY) <= MARQUEE_THRESHOLD) return;
      const left = Math.min(x, event.clientX), right = Math.max(x, event.clientX);
      const top = Math.min(y, event.clientY), bottom = Math.max(y, event.clientY);
      const origin = root.getBoundingClientRect();
      const selected = new Set(initialIds);
      for (const [id, node] of this.nodeEls) {
        const rect = node.getBoundingClientRect();
        if (rect.left <= right && rect.right >= left && rect.top <= bottom && rect.bottom >= top) selected.add(id);
      }
      if (!box) {
        box = el("div", { class: "ms-lasso", "aria-hidden": "true" });
        root.append(box);
      }
      box.style.left = `${left - origin.left}px`;
      box.style.top = `${top - origin.top}px`;
      box.style.width = `${right - left}px`;
      box.style.height = `${bottom - top}px`;
      if (this.selectionSource === "direct" && selected.size === this.selectedIds.size
        && [...selected].every(id => this.selectedIds.has(id))) return;
      this.selectionSource = "direct";
      this.selectedIds = selected;
      this.applySelectionClasses();
    };
    this.trackCanvasGesture(event, move, (up) => {
      if (up) {
        move(up);
        if (!box && !append) this.clearSelection();
      }
      box?.remove();
      this.positionNodeToolbar();
    });
  }

  private trackCanvasGesture(
    start: PointerEvent,
    move: (event: PointerEvent) => void,
    complete: (event?: PointerEvent) => void,
  ): void {
    start.preventDefault();
    const onMove = (event: PointerEvent) => {
      if (event.pointerId === start.pointerId) move(event);
    };
    const finish = (event?: PointerEvent) => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
      window.removeEventListener("blur", abort);
      this.finishCanvasGesture = null;
      complete(event);
    };
    const abort = () => finish();
    const onEnd = (event: PointerEvent) => {
      if (event.pointerId === start.pointerId) finish(event.type === "pointerup" ? event : undefined);
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    window.addEventListener("blur", abort);
    this.finishCanvasGesture = abort;
  }

  private zoomAt(clientX: number, clientY: number, factor: number): void {
    if (!this.scrollEl) return;
    const next = Math.max(0.1, Math.min(6, this.viewScale * factor));
    if (next === this.viewScale) return;
    const geom = this.pinchGeom;
    if (geom && this.world) {
      const left = geom.worldRect.left + geom.scrollLeft - this.scrollEl.scrollLeft;
      const top = geom.worldRect.top + geom.scrollTop - this.scrollEl.scrollTop;
      const pointX = (clientX - left) / this.viewScale;
      const pointY = (clientY - top) / this.viewScale;
      this.viewScale = next;
      this.world.style.transform = `scale(${next})`;
      this.scrollEl.scrollLeft = this.viewGutterX + pointX * next - (clientX - geom.scrollRect.left);
      this.scrollEl.scrollTop = this.viewGutterY + pointY * next - (clientY - geom.scrollRect.top);
      return;
    }
    const point = this.viewCoordinates(clientX, clientY), rect = this.scrollEl.getBoundingClientRect();
    this.viewScale = next;
    this.applyView(false);
    this.scrollEl.scrollLeft = this.viewGutterX + point.worldX * next - (clientX - rect.left);
    this.scrollEl.scrollTop = this.viewGutterY + point.worldY * next - (clientY - rect.top);
    this.positionNodeToolbar();
  }

  private zoomBy(factor: number): void {
    this.flushWheelZoom();
    if (!this.scrollEl) return;
    const rect = this.scrollEl.getBoundingClientRect();
    this.zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  private resetView(): void {
    this.flushWheelZoom();
    this.viewScale = 1;
    this.positionViewOnNextApply = true;
    this.applyView();
  }

  private prepareGestureSurface(minScale: number): void {
    if (!this.canvasWrap || !this.world) return;
    const surfaceW = Math.max(this.baseW, this.viewportW / minScale);
    const surfaceH = Math.max(this.baseH, this.viewportH / minScale);
    this.world.style.width = `${surfaceW}px`;
    this.world.style.height = `${surfaceH}px`;
    this.world.style.left = `${this.viewGutterX}px`;
    this.world.style.top = `${this.viewGutterY}px`;
    this.canvasWrap.style.width = `${Math.ceil(Math.max(this.viewportW, surfaceW * 6 + this.viewGutterX * 2))}px`;
    this.canvasWrap.style.height = `${Math.ceil(Math.max(this.viewportH, surfaceH * 6 + this.viewGutterY * 2))}px`;
  }

  private finishPinch(): void {
    if (!this.pinchGeom) return;
    this.pinchGeom = null;
    this.applyView();
    if (this.renderAfterDrag) { this.renderAfterDrag = false; this.render(); }
  }

  private applyView(positionToolbar = true): void {
    if (!this.canvasWrap || !this.world || !this.scrollEl) return;
    const viewportW = this.scrollEl.clientWidth, viewportH = this.scrollEl.clientHeight;
    const gutterX = Math.max(MIN_VIEW_OVERSCROLL_CSS, viewportW * VIEW_OVERSCROLL_RATIO);
    const gutterY = Math.max(MIN_VIEW_OVERSCROLL_CSS, viewportH * VIEW_OVERSCROLL_RATIO);
    // Preserve world coordinates until the expanded canvas can accommodate them.
    const previousX = this.scrollEl.scrollLeft - this.viewGutterX;
    const previousY = this.scrollEl.scrollTop - this.viewGutterY;
    const preservePosition = !!(this.viewportW && this.viewportH && !this.positionViewOnNextApply);
    const surfaceW = Math.max(this.baseW, viewportW / this.viewScale), surfaceH = Math.max(this.baseH, viewportH / this.viewScale);
    const contentW = Math.max(1, surfaceW * this.viewScale), contentH = Math.max(1, surfaceH * this.viewScale);
    this.world.style.width = `${surfaceW}px`;
    this.world.style.height = `${surfaceH}px`;
    this.world.style.left = `${gutterX}px`;
    this.world.style.top = `${gutterY}px`;
    this.world.style.transform = `scale(${this.viewScale})`;
    this.canvasWrap.style.width = `${Math.max(viewportW, Math.ceil(contentW + gutterX * 2))}px`;
    this.canvasWrap.style.height = `${Math.max(viewportH, Math.ceil(contentH + gutterY * 2))}px`;
    this.viewportW = viewportW; this.viewportH = viewportH;
    this.viewGutterX = gutterX; this.viewGutterY = gutterY;
    if (preservePosition) {
      this.scrollEl.scrollLeft = gutterX + previousX;
      this.scrollEl.scrollTop = gutterY + previousY;
    }
    if (this.positionViewOnNextApply && viewportW > 0 && viewportH > 0) {
      this.scrollEl.scrollLeft = gutterX - Math.min(VIEW_INITIAL_INSET_CSS, viewportW / 2);
      this.scrollEl.scrollTop = gutterY - Math.min(VIEW_INITIAL_INSET_CSS, viewportH / 2);
      this.positionViewOnNextApply = false;
    }
    if (positionToolbar) this.positionNodeToolbar();
  }

  private viewCoordinates(clientX: number, clientY: number): { worldX: number; worldY: number } {
    if (!this.world) return { worldX: 0, worldY: 0 };
    const worldRect = this.world.getBoundingClientRect();
    const scale = this.world.offsetWidth > 0 ? worldRect.width / this.world.offsetWidth : this.viewScale;
    return {
      worldX: (clientX - worldRect.left) / scale,
      worldY: (clientY - worldRect.top) / scale,
    };
  }

  private toggleConnect(): void {
    this.finishConnectDrag?.();
    this.setHandwritingMode("off");
    this.connectMode = !this.connectMode;
    this.pendingFrom = null;
    this.clearSelection();
    // Notice 通过 plugin 调用
    new Notice(this.connectMode ? "连线模式：依次点击两个节点，或用笔从源节点拖至目标节点" : "已退出连线模式");
  }

  // ===== 数据范围 =====
  private currentScope(): string | null {
    return this.plugin.activeReader?.getFilePath() ?? null;
  }

  private currentCanvasId(): string | undefined {
    return this.options.subtreeRoot
      ? this.plugin.store.getNode(this.options.subtreeRoot)?.canvasId
      : this.plugin.store.activeCanvasId;
  }

  private scopedNodes(): readonly MindNode[] {
    const store = this.plugin.store;
    if (this.options.subtreeRoot) {
      const root = store.getNode(this.options.subtreeRoot);
      if (!root) return [];
      const nodes = store.getNodesByCanvas(root.canvasId);
      return root.canvasId ? nodes : nodes.filter(node => node.docPath === root.docPath);
    }
    if (!store.activeStudySetId) return store.getNodesByCanvas(undefined);
    return store.activeCanvasId ? store.getNodesByCanvas(store.activeCanvasId) : [];
  }

  private visibleNodes(scoped = this.scopedNodes().filter(node => !this.isGroupedMember(node))): MindNode[] {
    let all = scoped;
    const subtreeRoot = this.options.subtreeRoot;
    const collectDescendants = (id: string, candidates: readonly MindNode[]) => {
      const keep = new Set([id]);
      const children = this.nodesByParent(candidates);
      for (const parent of keep) for (const child of children.get(parent) ?? []) keep.add(child.id);
      return candidates.filter(node => keep.has(node.id));
    };
    if (subtreeRoot) all = collectDescendants(subtreeRoot, all);
    if (this.focusId) all = collectDescendants(this.focusId, all);
    const recallHierarchyActive = this.isRecallHierarchyActive();
    if (!recallHierarchyActive) { this.recallCollapsed.clear(); this.revealedImageMasks.clear(); this.revealedEmphasis.clear(); }
    // MN4 level 1 shows only roots; each higher level reveals one additional child layer.
    if (recallHierarchyActive) {
      all = all.filter((n) => this.depthOf(n) < this.recallHierarchyDepth);
    }
    // 复习-逐级展开：按深度限制
    if (this.reviewMode === "expand") {
      all = all.filter((n) => this.depthOf(n) <= this.maxDepth);
    }
    // MN5 脑图「展开到层级 N」：只影响当前视图，不写 collapsed
    if (this.viewDepth !== null) all = all.filter((n) => this.depthOf(n) <= this.viewDepth!);
    const hidden = new Set<string>();
    const children = all.some(node => node.collapsed || node.submap || node.hidden) || recallHierarchyActive
      ? this.nodesByParent(all) : undefined;
    const markHidden = (id: string, preserveTransient = false) => {
      for (const c of children?.get(id) ?? []) {
        if (preserveTransient && this.transientVisibleIds.has(c.id)) continue;
        if (hidden.has(c.id)) continue;
        hidden.add(c.id);
        markHidden(c.id);
      }
    };
    for (const n of all) if (n.id !== this.options.subtreeRoot && ((recallHierarchyActive ? this.recallCollapsed.has(n.id) || (this.isLayeredRecall() && !this.layeredOpenIds.has(n.id)) : n.collapsed) || n.submap)) markHidden(n.id, true);
    if (!this.showHidden) for (const n of all) if (n.hidden && !this.transientVisibleIds.has(n.id)) { hidden.add(n.id); markHidden(n.id); }
    return all.filter((n) => !hidden.has(n.id));
  }

  private nodesByParent<T extends MindNode>(nodes: readonly T[]): Map<string, T[]> {
    const children = new Map<string, T[]>();
    for (const node of nodes) {
      if (!node.parentId) continue;
      const siblings = children.get(node.parentId);
      if (siblings) siblings.push(node);
      else children.set(node.parentId, [node]);
    }
    return children;
  }

  // ===== 渲染 =====
  private renderViewKey(): string {
    const store = this.plugin.store;
    const workspace = this.root?.closest(".ms-study-workspace");
    return JSON.stringify([this.currentCanvasId(), store.activeStudySetId, store.cardsRevision, store.reviewRevision,
      this.focusId, this.viewDepth, this.showHidden, this.reviewMode, this.maxDepth, this.recallHierarchyDepth,
      this.currentCanvas()?.display, store.settings.layout, store.settings.defaultBranchConnector, store.settings.mindmapShowClozeAnswers,
      store.settings.theme, store.settings.readingTheme,
      excerptStudySet(store, this.currentCanvasId())?.excerptDestination, store.settings.defaultExcerptDestination,
      store.settings.excerptAutoConnect, this.excerptDocumentPath(), this.currentCanvas()?.lastDocumentPath,
      this.isRecallHierarchyActive(), workspace?.hasAttribute("data-recall-layered"),
      workspace?.hasAttribute("data-recall-mask-body"), workspace?.hasAttribute("data-recall-mask-emphasis-images")]);
  }

  private selectionKey(): string { return JSON.stringify([[...this.selectedIds], this.selectedEdge]); }

  requestRender(force = true): void {
    if (!force && this.renderedNodesRevision === this.plugin.store.nodesRevision
      && this.renderedViewKey === this.renderViewKey() && this.renderedSelectionKey === this.selectionKey()) return;
    if (this.finishNodeDrag || this.pinchGeom) { this.renderAfterDrag = true; return; }
    this.render();
  }

  render(): void {
    if (this.finishNodeDrag || this.pinchGeom) { this.renderAfterDrag = true; return; }
    if (!this.world || !this.svg) return;
    const canvasId = this.currentCanvasId();
    const display = this.currentCanvas()?.display;
    if (this.scrollEl) this.scrollEl.dataset.handwritingBackground = display?.handwritingBackground ?? "plain";
    this.root?.classList.toggle("ms-map-hide-links", !!display?.hideLinks);
    const recallActive=this.isRecallHierarchyActive();if(this.wasRecallActive&&!recallActive){this.revealedIds.clear();this.layeredOpenIds.clear();}this.wasRecallActive=recallActive;
    this.syncCanvasState(canvasId);
    if (this.currentCanvas()?.singlePeek && this.revealedIds.size > 1) this.revealedIds.clear();
    const scoped = this.scopedNodes().filter(node => !this.isGroupedMember(node));
    const scope = new Set(scoped.map(node => node.id));
    this.selectedIds = new Set([...this.selectedIds].filter(id => scope.has(id)));
    if (this.focusId && !scope.has(this.focusId)) this.focusId = null;
    if (this.pendingFrom && !scope.has(this.pendingFrom)) this.pendingFrom = null;
    const nodes = this.visibleNodes(scoped);
    const ids = new Set(nodes.map(node => node.id));
    const destination = this.effectiveExcerptParent();
    const positions = new Set<string>();
    const membershipChanged = this.updateNodeElements(nodes, ids, recallActive, destination, positions);
    this.syncNodeSelection(destination);
    const geometryDirty = this.measureCanvasExtent(positions);
    if (this.loadedImageNodes.size) this.measureCanvasExtent(this.tidyLoadedImageBranches(nodes), geometryDirty);
    const edges = this.collectEdges(nodes, ids);
    const edgeSignature = JSON.stringify([display?.branchColorMode, edges]);
    if (membershipChanged || edgeSignature !== this.edgeSignature) {
      this.drawEdges(edges);
      this.edgeSignature = edgeSignature;
      if (this.selectedEdge && !this.getRenderedEdge(this.selectedEdge)) this.selectedEdge = null;
    } else if (geometryDirty.size) this.drawEdgesForNodes(geometryDirty);
    this.applyEdgeSelectionVisuals();
    this.applyView();
    this.handwriting?.render();
    this.updateNodeToolbar();
    if (this.nativeCanvasButton && this.nativeCanvasLabel) {
      const canvas = this.currentCanvas();
      const name = canvas?.name || "Main";
      if (this.nativeCanvasLabel.textContent !== name) this.nativeCanvasLabel.textContent = name;
    }
    this.nativePanelRenderer?.render();
    this.renderedNodesRevision = this.plugin.store.nodesRevision;
    this.renderedViewKey = this.renderViewKey();
    this.renderedSelectionKey = this.selectionKey();
  }

  private syncCanvasState(canvasId: string | undefined): void {
    if (canvasId === this.renderedCanvasId) return;
    this.renderedCanvasId = canvasId;
    this.selectedEdge = null;
    this.edgeSignature = undefined;
    this.revealedIds.clear();
    this.layeredOpenIds.clear();
    this.revealedImageMasks.clear();
    this.revealedEmphasis.clear();
    this.recallCollapsed.clear();
    this.transientVisibleIds.clear();
    this.resetNodeCache();
  }

  private resetNodeCache(): void {
    for (const node of this.nodeEls.values()) {
      this.nodeResize?.unobserve(node);
      node.remove();
    }
    this.nodeEls.clear();
    this.nodeSignatures.clear();
    this.nodeSizes.clear();
    this.nodePositions.clear();
    this.dirtyNodeSizes.clear();
    this.loadedImageNodes.clear();
    this.appliedSelectedIds.clear();
    this.appliedExcerptTargetId = this.appliedExcerptAnchorId = null;
  }

  private cardFaceSignature(card: Card): string {
    const store = this.plugin.store;
    return JSON.stringify([card.title, card.front, card.back, card.type, card.docPath, card.color, card.tags,
      card.tags.map(tag => store.settings.tagColors[tag]), card.occluded, card.image, card.images, card.textFirst,
      card.excerptBlocks, card.sources, card.anchorAnnId, card.documentNotebookId, card.page, card.occlusions,
      card.extendMedia, card.extendText, this.mediaBeforeNote(card), card.commentOrder, card.commentMedia,
      card.typography, card.mergedCards?.length, store.cardReviewDecks(card.id)]);
  }

  private mediaBeforeNote(card?: Card): boolean {
    if (!card?.extendMedia?.length) return false;
    const notes = notebookMeta(this.plugin.store.getDocMeta(card.docPath), card.documentNotebookId ?? "default").pdfExtendNotes;
    return card.extendMedia.some(media => media.noteId === card.anchorAnnId ? media.composed :
      notes?.some(note => note.id === media.noteId && note.sourceAnnId === card.anchorAnnId &&
        !note.text.trim() && (note.ink?.length || note.images?.length)));
  }

  private updateNodeElements(
    nodes: readonly MindNode[], ids: ReadonlySet<string>, recallActive: boolean,
    destination: ReturnType<typeof resolveEffectiveExcerptParentId>, geometryDirty: Set<string>,
  ): boolean {
    const world = this.world!;
    const store = this.plugin.store, settings = store.settings, canvas = this.currentCanvas();
    const workspace = this.root?.closest(".ms-study-workspace");
    const display = canvas?.display;
    const shared = JSON.stringify([recallActive, this.reviewMode, settings.mindmapShowClozeAnswers,
      display?.cardWidth, display?.hideLinks, settings.cardFontFamily, settings.cardBaseFontSize,
      settings.cardTitleUppercase, settings.theme, settings.readingTheme, canvas?.emphasisCloze,
      workspace?.hasAttribute("data-recall-layered"),
      workspace?.hasAttribute("data-recall-mask-body"), workspace?.hasAttribute("data-recall-mask-emphasis-images")]);
    const submapNames = new Map(canvas?.submaps?.map(item => [item.id, item.name]));
    const cardSignatures = new Map<string, string>();
    const rebuilt = new Set<string>();
    let membershipChanged = false;
    for (const [id, element] of this.nodeEls) {
      if (ids.has(id)) continue;
      this.nodeResize?.unobserve(element);
      element.remove();
      this.nodeEls.delete(id);
      this.nodePositions.delete(id);
      this.nodeSignatures.delete(id);
      this.nodeSizes.delete(id);
      this.dirtyNodeSizes.delete(id);
      this.loadedImageNodes.delete(id);
      membershipChanged = true;
    }
    for (const node of nodes) {
      const { id, cardId, submapId } = node;
      const card = cardId ? store.getCard(cardId) : undefined;
      if (card && !cardSignatures.has(card.id)) cardSignatures.set(card.id, this.cardFaceSignature(card));
      const hasChildren = store.hasChildNodes(id);
      const recallMarks = recallActive && (this.revealedImageMasks.size || this.revealedEmphasis.size)
        ? [...this.revealedImageMasks, ...this.revealedEmphasis].filter(mark => mark.startsWith(id + ":")) : undefined;
      // 摘录旗帜和选区是独立的 DOM 状态。仅内容签名改变时替换卡片。
      const signature = shared + JSON.stringify([node.title, cardId, cardId && cardSignatures.get(cardId),
        node.parentId, node.color, node.tags, !card && node.tags?.map(tag => settings.tagColors[tag]), node.collapsed,
        node.hidden, node.submap, submapId, submapId && submapNames.get(submapId), node.reference, node.kind,
        node.titleOnly, node.docPath, node.occluded, node.image, node.comments, hasChildren,
        this.revealedIds.has(id), this.layeredOpenIds.has(id), this.recallCollapsed.has(id), recallMarks]);
      let element = this.nodeEls.get(id);
      if (!element || this.nodeSignatures.get(id) !== signature) {
        if (element) {
          this.nodeResize?.unobserve(element);
          element.remove();
          this.loadedImageNodes.delete(id);
        } else membershipChanged = true;
        element = this.makeNodeDiv(node, recallActive, hasChildren, destination, true);
        this.nodeEls.set(id, element);
        this.nodeSignatures.set(id, signature);
        this.dirtyNodeSizes.add(id);
        rebuilt.add(id);
        this.placeRenderedNode(node, element);
        geometryDirty.add(id);
      } else {
        const position = this.nodePositions.get(id)!;
        if (position.x !== node.x || position.y !== node.y) {
          this.placeRenderedNode(node, element);
          geometryDirty.add(id);
        }
      }
    }
    // 按画布顺序挂载连续的脏节点。复用的卡片保留 DOM 和焦点。
    if (rebuilt.size) {
      const fragment = world.ownerDocument.createDocumentFragment();
      for (const { id } of nodes) {
        const element = this.nodeEls.get(id)!;
        if (rebuilt.has(id)) fragment.append(element);
        else if (fragment.childNodes.length) world.insertBefore(fragment, element);
      }
      if (fragment.childNodes.length) world.append(fragment);
      for (const id of rebuilt) this.nodeResize?.observe(this.nodeEls.get(id)!, { box: "border-box" });
    }
    return membershipChanged;
  }

  private placeRenderedNode(node: MindNode, element: HTMLElement): void {
    element.style.left = `${node.x}px`;
    element.style.top = `${node.y}px`;
    this.nodePositions.set(node.id, { x: node.x, y: node.y });
  }

  private measureNodeRects(positions: Set<string>, geometryDirty: Set<string>): void {
    for (const id of this.dirtyNodeSizes) positions.add(id);
    for (const id of positions) {
      const div = this.nodeEls.get(id);
      if (!div) continue;
      const cached = this.nodeSizes.get(id);
      const rect = !cached || this.dirtyNodeSizes.has(id) ? nodeRect(div) :
        { ...cached, x: div.offsetLeft, y: div.offsetTop };
      if (!cached || rect.x !== cached.x || rect.y !== cached.y || rect.width !== cached.width || rect.height !== cached.height) {
        geometryDirty.add(id);
        this.nodeSizes.set(id, rect);
      }
    }
    this.dirtyNodeSizes.clear();
  }

  private measureCanvasExtent(positions: Set<string>, geometryDirty = new Set<string>()): Set<string> {
    this.measureNodeRects(positions, geometryDirty);
    let maxX = 200, maxY = 200;
    for (const { x, y, width, height } of this.nodeSizes.values()) {
      maxX = Math.max(maxX, x + width + 80);
      maxY = Math.max(maxY, y + height + 80);
    }
    const inkExtent = this.handwriting?.getExtent();
    this.baseW = Math.max(maxX + 200, (inkExtent?.right ?? 0) + 120);
    this.baseH = Math.max(maxY + 200, (inkExtent?.bottom ?? 0) + 120);
    return geometryDirty;
  }

  private queueImageLayout(id: string, element: HTMLElement): void {
    if (this.nodeEls.get(id) !== element || !element.isConnected) return;
    this.loadedImageNodes.add(id);
    this.dirtyNodeSizes.add(id);
    this.queueNodeLayout();
  }

  private queueNodeLayout(): void {
    if (this.nodeLayoutFrame) return;
    this.nodeLayoutFrame = requestAnimationFrame(() => {
      this.nodeLayoutFrame = 0;
      if (this.finishNodeDrag || this.pinchGeom) { this.renderAfterDrag = true; return; }
      if (!this.dirtyNodeSizes.size && !this.loadedImageNodes.size) return;
      const geometryDirty = this.measureCanvasExtent(new Set());
      if (this.loadedImageNodes.size) this.measureCanvasExtent(this.tidyLoadedImageBranches(this.visibleNodes()), geometryDirty);
      if (geometryDirty.size) this.drawEdgesForNodes(geometryDirty);
      this.applyView();
      this.handwriting?.render();
    });
  }

  private tidyLoadedImageBranches(nodes: readonly MindNode[]): Set<string> {
    const changed = new Set<string>();
    const measured = nodes.flatMap(node => {
      const rect = this.nodeSizes.get(node.id);
      return rect ? [{ ...node, ...rect }] : [];
    });
    const byId = new Map(measured.map(node => [node.id, node]));
    const roots = new Set<string>();
    const children = this.nodesByParent(measured);
    for (const id of this.loadedImageNodes) {
      const node = byId.get(id);
      if (!node?.parentId || !children.get(node.parentId)?.some(sibling => sibling.id !== id &&
          nodeBoundsOverlap(node, sibling))) continue;
      const rootId = branchTreeRootId(byId, id);
      if (rootId) roots.add(rootId);
    }
    this.loadedImageNodes.clear();
    for (const rootId of roots) {
      const positions = layoutTreeSubtreeGuarded(measured, rootId, this.plugin.store.settings.layout,
        branchDensityScale(this.currentCanvas()?.display?.branchDensity));
      if (!positions) continue;
      for (const [id, point] of positions) {
        const node = byId.get(id)!;
        const element = this.nodeEls.get(id)!;
        if (node.x === point.x && node.y === point.y) continue;
        Object.assign(node, point);
        element.style.left = `${point.x}px`;
        element.style.top = `${point.y}px`;
        changed.add(id);
      }
    }
    return changed;
  }

  private excerptDocumentPath(): string | undefined {
    return this.options.activeDocumentPath?.() ?? this.currentScope() ?? undefined;
  }

  private effectiveExcerptParent(): ReturnType<typeof resolveEffectiveExcerptParentId> {
    const selected = this.selectedIds.size === 1 ? this.selectedIds.values().next().value : undefined;
    return resolveEffectiveExcerptParentId(this.plugin.store, this.currentCanvasId(), selected, this.excerptDocumentPath());
  }

  private syncExcerptIndicator(element: HTMLElement, id: string, destination: ReturnType<typeof resolveEffectiveExcerptParentId>,
    header = element.querySelector<HTMLElement>(".ms-node-header")): void {
    if (!header) return;
    element.toggleAttribute("data-excerpt-last-anchor", id === destination?.anchorNodeId);
    if (id === destination?.anchorNodeId) element.dataset.excerptLastAnchor = "true";
    const existing = header.querySelector(".ms-node-anchor-flag");
    if (id !== destination?.nodeId) { existing?.remove(); return; }
    if (existing) return;
    const flag = el("button", {
      type: "button", class: "ms-node-anchor-flag", "data-excerpt-parent-flag": "true",
      "aria-label": "当前摘录父节点", "aria-haspopup": "menu", title: "当前摘录父节点",
      style: "display:inline-grid;place-items:center;width:22px;background:#e9edff;color:#343fb0",
    });
    setIcon(flag, "flag");
    const icon = flag.querySelector("svg");
    if (icon) {
      icon.setAttribute("aria-hidden", "true");
      icon.style.width = icon.style.height = "14px";
    }
    flag.addEventListener("click", event => {
      event.stopPropagation();
      this.openExcerptFlagMenu(flag, id);
    });
    header.append(flag);
  }

  private openExcerptFlagMenu(flag: HTMLElement, nodeId: string): void {
    const store = this.plugin.store, canvasId = this.currentCanvasId();
    const set = excerptStudySet(store, canvasId);
    if (!canvasId || !set) return;
    const setDestination = (destination: typeof set.excerptDestination) => {
      if (this.currentCanvasId() !== canvasId) return;
      store.updateStudySet(set.id, { excerptDestination: destination });
      this.requestRender(false);
      this.plugin.refreshMindmap();
    };
    const menu = new Menu();
    menu.addItem(item => item.setTitle("恢复默认").onClick(() => setDestination(undefined)));
    menu.addItem(item => item.setTitle("选择其他父节点…").onClick(() => {
      openExcerptNodePicker(store, "选择其他父节点", parent => {
        if (parent) setDestination({ mode: "parent", canvasId, nodeId: parent.id });
      }, { canvasId });
    }));
    menu.addItem(item => item.setTitle("切换跟随上次摘录").onClick(() => {
      const node = store.getNode(nodeId);
      if (node && !node.hidden && node.canvasId === canvasId) {
        setDestination({ mode: "last", canvasId, nodeId, asChild: true });
      }
    }));
    const box = flag.getBoundingClientRect();
    menu.showAtPosition({ x: box.left, y: box.bottom });
  }

  private makeNodeDiv(n: MindNode, recallActive = this.isRecallHierarchyActive(),
    hasChildren = this.plugin.store.hasChildNodes(n.id),
    destination?: ReturnType<typeof resolveEffectiveExcerptParentId>, rendering = false): HTMLElement {
    const content = nodeContent(this.plugin.store, n);
    const card = n.cardId ? this.plugin.store.getCard(n.cardId) : undefined;
    const reviewing = this.reviewMode !== "";
    const revealCloze = !recallActive && !reviewing && this.plugin.store.settings.mindmapShowClozeAnswers !== false;
    let cls = "ms-node" + (n.parentId === null ? " is-root" : "");
    if (this.selectedIds.has(n.id)) cls += " is-selected";
    const div = el("div", { class: cls, "data-id": n.id, tabindex: "0", role: "group", "aria-label": "脑图卡片" });
    const display = this.currentCanvas()?.display;
    if (display?.cardWidth) { div.style.width = `${display.cardWidth}px`; div.style.maxWidth = "600px"; }
    div.setAttribute("data-selected", String(this.selectedIds.has(n.id)));
    if (content.color) {
      div.style.setProperty("--ms-node-color", content.color);
      div.classList.add("has-color");
      const foreground = nodeHeadingColor(content.color);
      if (foreground) div.style.setProperty("--ms-node-heading-text", foreground);
    }
    if (n.hidden) { div.style.opacity = "0.55"; div.style.borderStyle = "dashed"; }
    if (n.hidden) div.append(el("div", { class: "ms-muted", text: "此处已隐藏" }));

    const header = el("div", { class: "ms-node-header" });
    const more = el("button", { class: "ms-node-menu", text: "•••", type: "button", "aria-label": "卡片更多操作", title: "卡片更多操作" });
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.selectedIds.has(n.id)) this.multiSelect ? this.toggleSelect(n.id) : this.selectSingle(n.id);
      showNodeActions(this.plugin, [...this.selectedIds], event, () => { this.revealedIds.clear(); this.render(); });
    });
    header.append(more);
    this.syncExcerptIndicator(div, n.id, destination, header);
    if (n.reference) header.append(el("span", { class: "ms-node-reference", text: "↔", title: "共享引用：内容与其他引用同步", "aria-label": "共享引用" }));
    if (!display?.hideLinks && card && (card.docPath || card.sources?.some((source) => source.docPath))) {
      const jump = el("button", { class: "ms-node-source", text: "›", type: "button", "aria-label": "跳转到原文", title: "跳转到原文" });
      jump.addEventListener("click", (event) => { event.stopPropagation(); jumpToCardSource(this.plugin, card); });
      header.append(jump);
    }
    div.append(header);

    // L4: an ink/image-only source Extend precedes text added independently to its card.
    const composed = !!card?.extendMedia?.some(media => media.noteId === card.anchorAnnId && media.composed);
    const excerptBlocks = !composed ? card?.excerptBlocks : undefined;
    const mediaBeforeNote = this.mediaBeforeNote(card);
    const orderedComments=card?.commentOrder ? cardCommentItems(card) : undefined;
    const orderedImages=new Set(orderedComments?.flatMap(item=>item.image?[item.image]:[])??[]);
    const attachedImages = new Set(card?.commentMedia?.map(media => media.image) ?? []);
    const leadingImages = mediaBeforeNote ? content.images.filter(image => !attachedImages.has(image)) : [];
    let imageIndex = 0;
    const appendImages = (values: string[], blockId?: string) => {
      if (!values.length) return;
      // MN5 「文本优先」: hide image media on the node face and keep text visible.
      if (card?.textFirst) { imageIndex += values.length; return; }
      const images = el("div", { class: "ms-node-images" });
      for (const image of values) {
        const source = imageUrl(this.plugin, image);
        const img = el("img", { src: source, class: "ms-node-img", alt: "卡片图片" }) as HTMLImageElement;
        if(blockId)img.dataset.excerptBlock=blockId;
        img.title = "点击查看全景 / 放大";
        img.addEventListener("click", (event) => { event.stopPropagation(); openImageLightbox(source); });
        const firstImage = imageIndex++ === 0;
        const recallMasks = !this.revealedIds.has(n.id) && recallActive
          && this.root?.closest(".ms-study-workspace")?.hasAttribute("data-recall-mask-emphasis-images");
        const masks = firstImage && card && (revealCloze || recallMasks) ? validOcclusions(card) : [];
        {
          const frame = el("div", { class: "ms-node-image-frame", style: "position:relative;width:fit-content;max-width:100%" });
          const media = card && collapsibleCardComment(card, image);
          const display = media ? cardCommentImage(this.plugin, media, { className: "ms-node-img", alt: "卡片图片" }) : img;
          const renderedImage = display instanceof HTMLImageElement ? display : display.querySelector("img");
          if (media) renderedImage?.addEventListener("click", event => { event.stopPropagation(); openImageLightbox(source); });
          if (renderedImage) {
            renderedImage.style.maxHeight = `${NODE_IMAGE_MAX_HEIGHT}px`;
            if (renderedImage.complete && renderedImage.naturalHeight) {
              if (n.parentId && rendering) this.loadedImageNodes.add(n.id);
            } else renderedImage.addEventListener("load", () => this.queueImageLayout(n.id, div), { once: true });
          }
          frame.append(display);
          for (const mask of masks) {
            const points = mask.points?.map(point => `${((point.x-mask.x)/mask.width)*100}% ${((point.y-mask.y)/mask.height)*100}%`).join(",");
            const position = { position: "absolute", left: `${mask.x * 100}%`, top: `${mask.y * 100}%`,
              width: `${mask.width * 100}%`, height: `${mask.height * 100}%`, clipPath: points ? `polygon(${points})` : "" };
            if (revealCloze) {
              const preview = el("span", { class: "ms-node-image-mask is-preview", "data-image-mask-preview": mask.id, "aria-hidden": "true" });
              Object.assign(preview.style, position, { boxSizing: "border-box", background: "rgba(255, 213, 79, 0.24)",
                border: "1.5px solid rgba(217, 119, 6, 0.8)", pointerEvents: "none" });
              frame.append(preview);
              continue;
            }
            const key = `${n.id}:${mask.id}`, shown = this.revealedImageMasks.has(key);
            const button = el("button", { type: "button", class: "ms-node-image-mask", "data-image-mask": mask.id, "aria-pressed": String(shown), "aria-label": shown ? "重新遮回图片区域" : "揭开图片区域" });
            Object.assign(button.style, position, { padding: "0", background: shown ? "transparent" : "var(--interactive-accent, #5b6cff)", opacity: shown ? "0" : "1" });
            button.addEventListener("click",event=>{event.stopPropagation();if(shown)this.revealedImageMasks.delete(key);else {this.clearOtherRecalls();this.revealedImageMasks.add(key);}this.render();});
            frame.append(button);
          }
          images.append(frame);
        }
      }
      div.append(images);
    };

    const depth = this.depthOf(n);
    const maskBody = !!this.root?.closest<HTMLElement>(".ms-study-workspace")?.hasAttribute("data-recall-mask-body");
    const maskable = !!(n.occluded ?? card?.occluded) || (recallActive && maskBody && card?.type === "flashcard" && !!card.back?.trim()) || this.reviewMode === "mask" || (this.reviewMode === "title" && depth > 0);
    const masked = maskable && !this.revealedIds.has(n.id);
    const layeredRecall = recallActive && this.root?.closest(".ms-study-workspace")?.hasAttribute("data-recall-layered");
    const layeredClosed=layeredRecall&&!this.layeredOpenIds.has(n.id);
    const showQuestion = masked && this.reviewMode !== "title" && !content.heading && card?.type === "flashcard" && !!content.note;
    if (n.titleOnly) {
      const title = el("div", { class: "ms-node-title ms-node-heading", "data-field": "title" });
      applyCardTypography(title, this.plugin.store.settings, card, true);
      this.renderNodeText(title, content.heading || n.title || content.title || "(空)", n, false, revealCloze); div.append(title);
    } else {
      let sectionIndex=0;
      const section = (field: string, text: string, classes: string) => {
        if (!text) return;
        const body = el("div", { class: classes, "data-field": field });
        body.dataset.recallSection=String(sectionIndex++);
        applyCardTypography(body, this.plugin.store.settings, card, field === "title");
        this.renderNodeText(body, !revealCloze && field === "excerpt" && hasCloze(text) ? clozeHint(text) : text,
          n, showQuestion && field === "excerpt", revealCloze);
        div.append(body);
      };
      section("title", content.heading, "ms-node-title ms-node-heading");
      if(card && excerptBlocks?.length){
        if(!excerptBlocks.some(block=>block.text))section("excerpt",content.excerpt,"ms-node-excerpt" + (!content.heading ? " ms-node-title" : ""));
        for(const block of displayedExcerptBlocks(card, { revealCloze })){
          if(block.text)section("excerpt",block.text,"ms-node-excerpt" + (!content.heading ? " ms-node-title" : ""));
          if(block.image)appendImages([block.image],block.id);
          if(block.target && !display?.hideLinks)div.append(excerptSourceButton(this.plugin,card,block));
        }
      }else section("excerpt", content.excerpt, "ms-node-excerpt" + (!content.heading ? " ms-node-title" : ""));
      if(orderedComments){
        appendImages((excerptBlocks?.length ? content.images.slice(excerptBlocks.filter(block=>block.image).length) : content.images).filter(image=>!orderedImages.has(image)));
        for(const item of orderedComments){if(item.image)appendImages([item.image]);if(item.text)section(item.key==="back"?"note":"comment",item.text,item.key==="back"?"ms-node-body ms-node-note":"ms-node-body ms-node-comment");}
        for(const comment of n.comments??[])section("comment",comment,"ms-node-body ms-node-comment");
      }else{
        appendImages(leadingImages);
        section("note", content.note, "ms-node-body ms-node-note");
        for (const comment of content.comments) section("comment", comment, "ms-node-body ms-node-comment");
      }
      if (!content.heading && !content.excerpt && !content.note && !content.images.length && !content.comments.length) {
        section("empty", reviewing ? "•••" : "(空)", "ms-node-title");
      }
    }

    if (!n.titleOnly && content.tags.length) {
      const tags = el("div", { class: "ms-node-tags" });
      for (const t of content.tags) {
        const tagEl = el("span", { class: "ms-node-tag", text: t });
        const col = this.plugin.store.settings.tagColors[t];
        if (col) {
          tagEl.style.background = col;
          tagEl.style.color = "#fff";
        }
        tags.append(tagEl);
      }
      div.append(tags);
    }

    if (!n.titleOnly && !orderedComments) appendImages((excerptBlocks?.length ? content.images.slice(excerptBlocks.filter(block=>block.image).length) : content.images).filter(image => !leadingImages.includes(image)));
    if (!n.titleOnly && !display?.hideLinks && (card?.sources?.length ?? 0) > 1) {
      const sources = el("div", { class: "ms-node-sources" });
      sources.addEventListener("click", (event) => event.stopPropagation());
      appendSources(sources, this.plugin, card!);
      div.append(sources);
    }
    if(layeredClosed){
      for(const child of [...div.children])if(child!==header&&child instanceof HTMLElement&&!child.classList.contains("ms-node-heading")&&!( !content.heading&&child.classList.contains("ms-node-excerpt")))child.style.visibility="hidden";
      const open=el("button",{type:"button",text:"揭开下一层","aria-label":"揭开下一层",class:"ms-cloze"});Object.assign(open.style,{position:"absolute",right:"8px",bottom:"8px",zIndex:"3"});open.addEventListener("click",event=>{event.stopPropagation();this.afterImagesReady(div,open,()=>{this.layeredOpenIds.add(n.id);this.revealNode(n.id);this.recallCollapsed.delete(n.id);this.render();});});div.append(open);
    }

    if (masked && !layeredClosed) {
      for (const child of [...div.children]) if (child !== header && child instanceof HTMLElement && (this.reviewMode === "title" || (!child.classList.contains("ms-node-heading") && !(showQuestion && child.classList.contains("ms-node-excerpt"))))) child.style.visibility = "hidden";
      const reveal = el("button", { class: "ms-cloze ms-node-reveal-overlay", text: "••• 揭晓", "aria-label": "揭晓整卡内容", type: "button" });
      Object.assign(reveal.style, { position: "absolute", right: "8px", bottom: "8px", zIndex: "2" });
      reveal.addEventListener("click", (event) => { event.stopPropagation(); this.afterImagesReady(div,reveal,()=>{this.revealNode(n.id);this.render();}); });
      div.append(reveal);
    }
    this.updateCardRemaining(div, n.id, masked);

    if (n.submap || (n.submapId && this.options.subtreeRoot !== n.id)) {
      div.classList.add("is-submap");
      const badge = el("button", {
        class: "ms-node-submap-badge",
        text: "⊞ " + (this.currentCanvas()?.submaps?.find(item => item.id === n.submapId)?.name || "子脑图"),
        title: "在浮动视图打开该节点子树",
      });
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectedIds.clear();
        this.selectedIds.add(n.id);
        this.openChildMap();
      });
      div.append(badge);
    }

    const actions = el("div", { class: "ms-node-actions" });
    if (n.hidden) {
      const restore = el("button", { class: "ms-node-del", text: "显示", title: "在此处恢复显示" });
      restore.addEventListener("click", (event) => { event.stopPropagation(); this.plugin.store.setNodeHidden(n.id, false); this.render(); });
      actions.append(restore);
    }
    if (hasChildren) {
      const isCollapsed=recallActive ? this.recallCollapsed.has(n.id) || layeredClosed : n.collapsed;
      const toggle = el("button", {
        class: "ms-node-del",
        text: isCollapsed ? "▸" : "▾",
        title: "折叠/展开",
      });
      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.isLayeredRecall()) {
          if(isCollapsed){this.afterImagesReady(div,toggle as HTMLButtonElement,()=>{this.layeredOpenIds.add(n.id);this.revealNode(n.id);this.recallCollapsed.delete(n.id);this.render();});return;}else{this.layeredOpenIds.delete(n.id);this.revealedIds.delete(n.id);this.recallCollapsed.add(n.id);}
        } else if (this.isRecallHierarchyActive()) {
          if (this.recallCollapsed.has(n.id)) this.recallCollapsed.delete(n.id); else this.recallCollapsed.add(n.id);
        } else if (!n.collapsed) this.setBranchesCollapsed([this.plugin.store.getNode(n.id) ?? n], true);
        this.render();
      });
      actions.append(toggle);
    }
    if (card?.mergedCards?.length) actions.append(el("span", { class: "ms-node-merged", text: "•••", title: `已合并 ${card.mergedCards.length} 张卡片，可在更多操作中解除合并`, "aria-label": `已合并 ${card.mergedCards.length} 张卡片` }));
    if (actions.childElementCount) div.append(actions);
    if (card) {
      const decks = this.plugin.store.cardReviewDecks(card.id);
      if (decks.length) {
        const badges = el("div", { class: "ms-node-review-badges" });
        for (const deck of decks) badges.append(el("span", { class: "ms-node-review-badge", text: deck.name, "data-deck-id": deck.id, title: `已加入复习卡组：${deck.name}` }));
        div.append(badges);
      }
    }

    const currentNode = () => this.plugin.store.getNode(n.id) ?? n;
    const connectAnchor = el("button", { type: "button", class: "ms-node-connect-anchor", "aria-label": "拖动连接节点", title: "拖动连接节点" });
    setIcon(connectAnchor, "link");
    connectAnchor.addEventListener("pointerdown", (event) => {
      if (event.button === 0 && (event.pointerType === "mouse" || event.pointerType === "pen")) this.startConnectDrag(event, currentNode(), true);
    });
    connectAnchor.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); });
    div.append(connectAnchor);
    div.addEventListener("pointerdown", (e) => this.onNodePointerDown(e, currentNode(), div));
    div.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      if (!this.multiSelect) this.editNode(currentNode());
    });
    div.addEventListener("contextmenu", (event) => {
      event.stopPropagation();
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input,textarea,select"))) return;
      event.preventDefault();
      this.showNodeContextMenu(event, currentNode(), div);
    });
    div.addEventListener("click", (e) => {
      if(this.isLayeredRecall()&&!this.layeredOpenIds.has(n.id)&&!(e.target instanceof Element && e.target.closest("button,a,input"))){const open=div.querySelector<HTMLButtonElement>('[aria-label="揭开下一层"]');if(open&&!open.disabled)open.click();return;}
      if (this.dragged) { this.dragged = false; return; }
      if (this.connectMode) {
        this.onConnectClick(currentNode(), div);
        return;
      }
      if (e.target instanceof Element && !e.target.closest("button,a,input,textarea,select,[contenteditable=true]")) {
        div.focus({ preventScroll: true });
      }
      if (this.multiSelect || e.ctrlKey || e.metaKey) {
        this.toggleSelect(n.id);
      } else {
        this.selectSingle(n.id);
        if (n.cardId) this.notifyUserCardSelection(n.cardId);
      }
    });
    div.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.target !== div || (event.key !== " " && event.key !== "Enter")) return;
      if (event.key === "Enter" && this.selectedIds.size === 1 && this.selectedIds.has(n.id)
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) return;
      event.preventDefault();
      this.selectNodeFromKeyboard(currentNode(), event);
    });
    return div;
  }

  private selectNodeFromKeyboard(node: MindNode, event: KeyboardEvent): void {
    if (this.multiSelect || event.ctrlKey || event.metaKey) this.toggleSelect(node.id);
    else {
      this.selectSingle(node.id);
      if (node.cardId) this.notifyUserCardSelection(node.cardId);
    }
  }

  private onNodePointerDown(e: PointerEvent, n: MindNode, div: HTMLElement): void {
    if (this.connectMode && e.pointerType === "pen" && e.button === 0 && !(e.target as HTMLElement).closest("button, a, input, textarea, [contenteditable=true]")) {
      this.startConnectDrag(e, n); return;
    }
    if ((e.target as HTMLElement).closest("button, a, input, textarea, [contenteditable=true]") || this.multiSelect || this.connectMode
      || this.handwritingMode !== "off" || e.button !== 0 || this.finishNodeDrag || this.finishPortDrag) return;
    e.preventDefault(); e.stopPropagation();
    this.dragged = false;
    const pointerId = e.pointerId, startX = e.clientX, startY = e.clientY;
    const dragRect = nodeRect(div);
    const dragScale = this.viewScale, ox = dragRect.x, oy = dragRect.y;
    let latestX = startX, latestY = startY, frame = 0;
    let activated = false;
    let branch: MindNode[] = [];
    const branchIds = new Set<string>();
    const badge = el("span", { class: "ms-node-drop-badge", role: "status" });
    let highlighted: HTMLElement | undefined;
    const dropAt = (clientX: number, clientY: number) => {
      const hit = div.ownerDocument.elementsFromPoint(clientX, clientY)
        .map(element => element.closest<HTMLElement>(".ms-node[data-id]"))
        .find(element => {
          const id = element?.dataset.id;
          return id && id !== n.id && this.nodeEls.get(id) === element;
        });
      const target = hit && this.plugin.store.getNode(hit.dataset.id!);
      if (!hit || !target || target.canvasId !== n.canvasId) return;
      const rect = hit.getBoundingClientRect();
      const x = (clientX - rect.left) / rect.width, y = (clientY - rect.top) / rect.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      const center = x >= 0.22 && x <= 0.78 && y >= 0.25 && y <= 0.75;
      const action = branchIds.has(target.id) ? "blocked" : center ? "merge" : "reparent";
      return { hit, target, action } as const;
    };
    const clearDropHint = () => {
      highlighted?.removeAttribute("data-drop-action");
      highlighted = undefined;
      badge.remove();
    };
    const prepareBranch = () => {
      if (branch.length) return;
      branch = this.draggedBranch(n);
      for (const node of branch) branchIds.add(node.id);
    };
    const paintDrag = () => {
      frame = 0;
      prepareBranch();
      const drop = dropAt(latestX, latestY);
      if (!div.classList.contains("is-dragging")) {
        if (this.nodeToolbarEl) this.nodeToolbarEl.style.display = "none";
        div.classList.add("is-dragging");
      }
      if (drop?.hit !== highlighted) clearDropHint();
      if (drop && drop.hit.dataset.dropAction !== drop.action) {
        highlighted = drop.hit;
        highlighted.dataset.dropAction = drop.action;
        badge.textContent = NODE_DROP_LABEL[drop.action];
        highlighted.append(badge);
      }
      const dx = (latestX - startX) / dragScale, dy = (latestY - startY) / dragScale;
      div.style.transform = `translate(${dx}px, ${dy}px)`;
      this.handwriting?.moveTarget(n.id, n.cardId, dx, dy);
      this.drawEdgesFor(n.id, { ...dragRect, x: ox + dx, y: oy + dy });
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      latestX = ev.clientX;
      latestY = ev.clientY;
      if (!activated && Math.hypot(latestX - startX, latestY - startY) < (e.pointerType === "touch" ? 12 : 4)) return;
      activated = this.dragged = true;
      if (!frame) frame = requestAnimationFrame(paintDrag);
    };
    const finish = (release?: PointerEvent) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel); window.removeEventListener("blur", blur);
      if (frame) cancelAnimationFrame(frame);
      if (this.finishNodeDrag === abort) this.finishNodeDrag = null;
      if (activated) {
        if (release) prepareBranch();
        const drop = release ? dropAt(release.clientX, release.clientY) : undefined;
        clearDropHint();
        div.classList.remove("is-dragging");
        div.style.transform = "";
        this.handwriting?.moveTarget(n.id, n.cardId, 0, 0);
        let moved = false;
        if (release) {
          window.setTimeout(() => { this.dragged = false; }, 0);
          try {
            if (drop?.action === "blocked") new Notice(NODE_DROP_LABEL.blocked);
            else if (drop?.action === "merge") this.mergeNodes([drop.target, n]);
            else if (drop?.action === "reparent") this.reparentDraggedBranch(branch, branchIds, drop.target);
            else {
              const x = ox + (release.clientX - startX) / dragScale;
              const y = oy + (release.clientY - startY) / dragScale;
              this.plugin.store.moveNode(n.id, x, y);
              this.updateMovedNodes([n.id]);
              moved = true;
            }
          } catch (error) { new Notice("无法移动节点：" + String(error)); }
        } else this.dragged = false;
        if (!moved) this.drawEdgesFor(n.id);
        this.handwriting?.render();
        this.updateNodeToolbar();
      }
      if (this.renderAfterDrag) { this.renderAfterDrag = false; this.render(); }
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(ev); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(); };
    const abort = () => finish(), blur = () => abort();
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel); window.addEventListener("blur", blur);
    this.finishNodeDrag = abort;
  }

  private draggedBranch(root: MindNode): MindNode[] {
    const children = new Map<string, MindNode[]>();
    for (const node of this.scopedNodes()) {
      if (!node.parentId) continue;
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node);
      children.set(node.parentId, siblings);
    }
    const branch = [root];
    const seen = new Set([root.id]);
    for (const node of branch) {
      for (const child of children.get(node.id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        branch.push(child);
      }
    }
    return branch;
  }

  private nodeBounds(node: MindNode): NodeBounds {
    const element = this.nodeEls.get(node.id);
    return { x: node.x, y: node.y, width: element?.offsetWidth || this.currentCanvas()?.display?.cardWidth || 230,
      height: element?.offsetHeight || 80 };
  }

  getNodeBounds(canvasId = this.currentCanvasId()): ReadonlyMap<string, NodeBounds> {
    const bounds = new Map<string, NodeBounds>();
    if (canvasId !== this.renderedCanvasId || canvasId !== this.currentCanvasId()) return bounds;
    for (const [id, element] of this.nodeEls) {
      const node = this.plugin.store.getNode(id);
      if (!node || !element.isConnected || [...element.querySelectorAll("img")].some(image => !image.complete)) continue;
      const width = element.offsetWidth, height = element.offsetHeight;
      if (width && height) bounds.set(id, { x: node.x, y: node.y, width, height });
    }
    return bounds;
  }

  private addPlacedNode(node: MindNode): void {
    const store = this.plugin.store;
    store.addNode(placeNode(store, node, this.getNodeBounds(node.canvasId)));
  }

  private reparentDraggedBranch(branch: MindNode[], branchIds: Set<string>, parent: MindNode): void {
    const store = this.plugin.store;
    const oldParentId = branch[0].parentId;
    const { layout } = store.settings, density = branchDensityScale(this.currentCanvas()?.display?.branchDensity);
    store.libraryTransaction("拖拽调整层级", () => {
      store.reparentNode(branch[0].id, parent.id);
      if (parent.collapsed) store.updateNode(parent.id, { collapsed: false });
      if (!this.arrangeChangedTrees([parent.id])) {
        const occupied = this.scopedNodes().filter(node => !branchIds.has(node.id) && !this.isGroupedMember(node))
          .map(node => ({ ...node, ...this.nodeBounds(node) }));
        const patches = branch.map(node => {
          const live = store.getNode(node.id)!;
          const size = this.nodeBounds(live);
          const position = findBranchChildPosition(occupied, live.parentId!, size, layout, density);
          const patch = position.x >= 0 && position.y >= 0 ? position
            : findFreeNodePosition(Math.max(0, position.x), Math.max(0, position.y), size, occupied);
          occupied.push({ ...live, ...size, ...patch });
          return { id: node.id, patch };
        });
        store.updateNodes(patches);
      }
      if (oldParentId) this.arrangeChangedTrees([oldParentId]);
    });
  }

  private startConnectDrag(event: PointerEvent, source: MindNode, fromAnchor = false): void {
    if (!this.world || !this.svg || this.finishConnectDrag) return;
    event.preventDefault(); event.stopPropagation();
    const pointerId = event.pointerId, startX = event.clientX, startY = event.clientY, canvasId = this.currentCanvasId();
    const start = this.viewCoordinates(startX, startY), preview = svgEl("path", { fill: "none", stroke: "#eab308", "stroke-width": 2, "stroke-dasharray": "6 4", "pointer-events": "none" });
    let moved = false; this.svg.append(preview);
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      moved ||= Math.hypot(next.clientX - startX, next.clientY - startY) >= 6;
      const point = this.viewCoordinates(next.clientX, next.clientY);
      preview.setAttribute("d", `M ${start.worldX} ${start.worldY} L ${point.worldX} ${point.worldY}`);
    };
    const cleanup = () => {
      preview.remove(); window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true); window.removeEventListener("blur", cleanup); this.finishConnectDrag = null;
    };
    const up = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      move(next); cleanup(); if (!moved || (!fromAnchor && !this.connectMode) || this.currentCanvasId() !== canvasId) return;
      this.dragged = true; this.pendingFrom = null;
      const target = [...this.nodeEls.entries()].reverse().find(([id, element]) => {
        const rect = element.getBoundingClientRect();
        return id !== source.id && next.clientX >= rect.left && next.clientX <= rect.right && next.clientY >= rect.top && next.clientY <= rect.bottom;
      });
      if (target) { this.connectSelectedNodes(source.id, target[0]); this.render(); this.plugin.refreshSidebar(); }
      else new Notice("请连接同一脑图中的两张不同卡片");
      window.setTimeout(() => { this.dragged = false; }, 0);
    };
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) cleanup(); };
    window.addEventListener("pointermove", move, true); window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true); window.addEventListener("blur", cleanup); this.finishConnectDrag = cleanup;
  }

  private onConnectClick(n: MindNode, div: HTMLElement): void {
    if (!this.pendingFrom) {
      this.pendingFrom = n.id;
      div.classList.add("is-selected");
    } else if (this.pendingFrom !== n.id) {
      this.connectSelectedNodes(this.pendingFrom, n.id);
      this.pendingFrom = null;
      this.clearSelection();
      this.render();
      this.plugin.refreshSidebar();
    }
  }

  private connectSelectedNodes(from: string, to: string): void {
    const source = this.plugin.store.getNode(from), target = this.plugin.store.getNode(to);
    if (source?.cardId && target?.cardId) {
      if (source.cardId === target.cardId) { new Notice("不能关联同一张卡片的两个引用"); return; }
      const structural = source.parentId === to || target.parentId === from;
      const existing = this.plugin.store.edges.some(edge => edge.from === from && edge.to === to);
      if (structural && existing) this.plugin.store.addEdge(from, to);
      else if (!this.plugin.store.connectNodes(from, to) && structural) new Notice("父子节点已由结构线连接，不能重复创建关联线");
    } else this.plugin.store.addEdge(from, to);
  }

  private clearSelection(): void {
    this.selectEdge(null);
    this.selectedIds.clear();
    this.applySelectionClasses();
  }

  /** 焦点模式：仅显示选中节点子树 */
  private toggleFocus(): void {
    if (this.focusId) {
      this.focusId = null;
      new Notice("已退出焦点模式");
      this.render();
      return;
    }
    const sel = this.selectedNodes();
    if (!sel.length) {
      new Notice("请先选中一个节点再聚焦");
      return;
    }
    this.focusId = sel[0].id;
    new Notice("已进入焦点模式（仅显示该节点子树）");
    this.render();
  }

  private depthOf(n: MindNode): number {
    if (n.id === this.options.subtreeRoot) return 0;
    let d = 0;
    let p = n.parentId;
    const visited = new Set<string>([n.id]);
    while (p && !visited.has(p)) {
      visited.add(p);
      d++;
      if (p === this.options.subtreeRoot) break;
      p = this.plugin.store.getNode(p)?.parentId ?? null;
    }
    return d;
  }

  private isRecallHierarchyActive(): boolean {
    return !!this.root?.closest<HTMLElement>(".ms-study-workspace")?.querySelector(".ms-reader-root.ms-recall");
  }
  private isLayeredRecall(): boolean { return this.isRecallHierarchyActive() && !!this.root?.closest<HTMLElement>(".ms-study-workspace")?.hasAttribute("data-recall-layered"); }

  /** 脑图复习模式 */
  private setReviewMode(mode: "" | "mask" | "title" | "expand" | "recite"): void {
    this.reviewMode = mode;
    this.revealedIds.clear();
    this.maxDepth = 1;
    this.reciteIdx = 0;
    if (mode) {
      new Notice(`脑图复习：${this.reviewModeName(mode)}`);
      if (mode === "recite") this.applyRecite();
    } else {
      this.focusId = null;
    }
    if (this.reviewControlBtn)
      this.reviewControlBtn.style.display = mode === "expand" || mode === "recite" ? "" : "none";
    this.render();
  }
  private reviewModeName(m: string): string {
    return m === "mask" ? "遮挡回忆" : m === "title" ? "标题抽查" : m === "expand" ? "逐级展开" : m === "recite" ? "子脑图默写" : "关闭";
  }

  /** 节点搜索过滤：不匹配的节点淡化显示 */
  private setSearch(q: string): void {
    const lower = q.toLowerCase();
    this.nodeEls.forEach((div, id) => {
      const node = this.plugin.store.getNode(id);
      const hit = !lower || (node && nodeContent(this.plugin.store, node).title.toLowerCase().includes(lower));
      div.classList.toggle("ms-dim", !hit);
    });
  }
  private reviewStep(): void {
    if (this.reviewMode === "expand") {
      this.maxDepth += 1;
      this.render();
    } else if (this.reviewMode === "recite") {
      this.applyRecite();
    }
  }
  private applyRecite(): void {
    const scoped = this.scopedNodes();
    const ids = new Set(scoped.map((node) => node.id));
    const roots = scoped.filter((node) => !node.parentId || !ids.has(node.parentId));
    if (!roots.length) return;
    this.reciteIdx = (this.reciteIdx + 1) % roots.length;
    this.focusId = roots[this.reciteIdx].id;
    this.render();
  }

  /** 沉浸模式 */
  private toggleImmersive(): void {
    this.immersive = !this.immersive;
    this.plugin.store.settings.immersive = this.immersive;
    this.plugin.store.save();
    this.root?.classList.toggle("is-immersive", this.immersive);
    if (this.immersive) {
      this.toolbarEl?.style.setProperty("display", "none");
      this.nodeToolbarEl?.style.setProperty("display", "none");
    }
    new Notice(this.immersive ? "已进入沉浸模式" : "已退出沉浸模式");
  }

  /** 子脑图：在浮动视图打开选中节点的子树 */
  private openChildMap(): void {
    const sel = this.selectedNodes();
    if (sel.length !== 1) {
      new Notice("请选中单个节点以打开子脑图");
      return;
    }
    const { bg, modal, close } = createModal(
      "子脑图：" + (this.currentCanvas()?.submaps?.find(item => item.id === sel[0].submapId)?.name || nodeContent(this.plugin.store, sel[0]).title || "(空)"),
      () => child.destroy()
    );
    const wrap = el("div", { style: "width:min(80vw,700px);height:70vh;position:relative" });
    const child = new MindmapRenderer(this.plugin, { showToolbar: true, subtreeRoot: sel[0].id });
    const pin=el("button",{text:"固定此子脑图视角", "aria-label":"固定此子脑图视角"});
    pin.addEventListener("click",()=>{const store=this.plugin.store,node=store.getNode(sel[0].id),canvas=store.canvases.find(item=>item.id===node?.canvasId),set=store.studySets.find(item=>item.id===canvas?.studySetId);if(!node||!canvas||!set)return;store.updateStudySet(set.id,{fixedViews:[...(set.fixedViews??[]),{id:uid("fixed"),name:(node.title||"未命名节点")+" · 子脑图",kind:"submap",canvasId:canvas.id,nodeId:node.id,viewport:child.captureViewport()}]});new Notice("已固定子脑图视角");});
    modal.append(pin,wrap);
    child.mount(wrap);
  }

  private createSelectedSubmap(): void {
    const node = this.selectedViewNode(); if (!node) return;
    openTextModal({ title: "创建子脑图", initial: nodeContent(this.plugin.store, node).title || "未命名子脑图", onOk: name => {
      if (!name.trim()) { new Notice("子脑图名称不能为空"); return; }
      try { this.plugin.store.createSubmap(node.id, name); this.render(); }
      catch (error) { new Notice("无法创建子脑图：" + String(error)); }
    } });
  }
  private renameSelectedSubmap(): void {
    const node = this.selectedViewNode(), submap = this.currentCanvas()?.submaps?.find(item => item.id === node?.submapId);
    if (!node?.canvasId || !submap) return;
    openTextModal({ title: "重命名子脑图", initial: submap.name, onOk: name => {
      if (!name.trim()) { new Notice("子脑图名称不能为空"); return; }
      try { this.plugin.store.renameSubmap(node.canvasId!, submap.id, name); this.render(); }
      catch (error) { new Notice("无法重命名子脑图：" + String(error)); }
    } });
  }
  private deleteSelectedSubmap(): void {
    const node = this.selectedViewNode(), submap = this.currentCanvas()?.submaps?.find(item => item.id === node?.submapId);
    if (!node?.canvasId || !submap) return;
    openConfirm("删除子脑图", `删除子脑图“${submap.name}”并恢复节点显示？源卡片和子节点不会删除。`, () => {
      try { this.plugin.store.deleteSubmap(node.canvasId!, submap.id); this.render(); }
      catch (error) { new Notice("无法删除子脑图：" + String(error)); }
    }, "删除子脑图");
  }
  private openBranchStyle(scope: "selection" | "canvas" = "selection"): void {
    const store = this.plugin.store, canvas = this.currentCanvas();
    const selected = scope === "selection" ? this.selectedNodes() : [];
    if (!canvas) return;
    this.closeBranchStyle?.();
    const titleId = uid("branch-style-title");
    const dialog = el("dialog", { class: "ms-modal-bg", "aria-labelledby": titleId,
      style: "width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;padding:0;background:transparent" });
    const modal = el("div", { class: "ms-modal",
      style: "box-sizing:border-box;width:min(540px,calc(100% - 24px));max-height:86dvh;border:1px solid var(--divider-color,#d7dce4);overscroll-behavior:contain;font-family:var(--font-interface,system-ui,sans-serif)" });
    const close = () => {
      dialog.close();
      dialog.remove();
      if (this.closeBranchStyle === close) this.closeBranchStyle = null;
    };
    this.closeBranchStyle = close;
    dialog.addEventListener("close", close, { once: true });
    dialog.addEventListener("pointerdown", event => { if (event.target === dialog) close(); });
    modal.append(el("h3", { id: titleId, text: "分支样式与外观", style: "margin:0 0 12px" }));

    const grid = el("div", { role: "group", "aria-label": "图形分支样式",
      style: "display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px" });
    const select = el("select", { "aria-label": "节点分支样式" });
    select.append(el("option", { value: "", text: "默认" }));
    for (const style of BRANCH_STYLES) select.append(el("option", { value: style.id, text: style.name }));
    const selectedStyle = selected[0]?.layout;
    const roots = scope === "canvas" ? this.scopedBranches().filter(node => !node.parentId) : [];
    const rootStyle = roots[0]?.layout;
    const inheritedStyle = selected[0]?.parentId
      ? effectiveBranchStyle(store, store.getNode(selected[0].parentId)) : undefined;
    select.value = (scope === "canvas" && roots.every(root => root.layout === rootStyle) ? rootStyle
      : selected.every(node => node.layout === selectedStyle) ? selectedStyle : undefined) ?? "";
    const currentStyle = () => BRANCH_STYLES.find(style => style.id === (select.value || inheritedStyle || store.settings.layout)) ?? BRANCH_STYLES[0];

    const apply = el("button", { type: "button", class: selected.length ? "ms-btn primary" : "ms-btn",
      text: "应用样式", style: selected.length ? "" : "opacity:0.5;cursor:default" });
    const wholeMap = el("button", { type: "button", class: scope === "canvas" ? "ms-btn primary" : "ms-btn" });
    apply.disabled = !selected.length;
    apply.addEventListener("click", () => { if (this.applyBranchStyle(selected, select.value || undefined)) close(); });
    wholeMap.addEventListener("click", () => { if (this.applyWholeMapStyle(currentStyle().id)) close(); });
    const previews = BRANCH_STYLES.map(({ id, name }) => {
      const button = el("button", { type: "button", class: "ms-btn", "data-branch-preview": id,
        style: "display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0;height:auto;min-height:56px;padding:5px 2px;white-space:normal;line-height:1.2" },
        [branchPreview(id), name]);
      button.addEventListener("click", () => { select.value = id; syncStyle(); });
      grid.append(button);
      return { id, button };
    });
    const setPressed = (button: HTMLButtonElement, pressed: boolean) => {
      button.classList.toggle("is-active", pressed);
      button.setAttribute("aria-pressed", String(pressed));
    };
    const syncStyle = () => {
      const { id, name } = currentStyle();
      for (const item of previews) {
        setPressed(item.button, item.id === id);
        item.button.autofocus = item.id === id;
      }
      wholeMap.textContent = `应用「${name}」到整张脑图并排列`;
    };
    syncStyle();
    select.addEventListener("change", syncStyle);
    const styleChoice = el("label", { style: "display:flex;align-items:center;gap:8px;margin:10px 0 0" }, ["节点分支样式", select]);

    const fields = el("div", { class: "ms-map-display-settings" });
    const defaultAppearance = (key: BranchAppearanceSetting, initial: string) =>
      key === "branchConnector" ? store.settings.defaultBranchConnector ?? initial : initial;
    const appearanceButtons: { key: BranchAppearanceSetting; value: string; initial: string; button: HTMLButtonElement }[] = [];
    const syncAppearance = () => {
      const display = this.currentCanvas()?.display;
      for (const { key, value, initial, button } of appearanceButtons) {
        setPressed(button, value === (display?.[key] ?? defaultAppearance(key, initial)));
      }
    };
    for (const key of Object.keys(BRANCH_APPEARANCE_OPTIONS) as BranchAppearanceSetting[]) {
      const { label, choices } = BRANCH_APPEARANCE_OPTIONS[key];
      const [initial] = choices[0];
      const title = el("div", { id: uid(key), text: label, style: "margin-bottom:5px;font-weight:600" });
      const group = el("div", { role: "group", "aria-labelledby": title.id, style: "display:flex;gap:6px;flex-wrap:wrap" });
      for (const [value, name] of choices) {
        const button = el("button", { type: "button", class: "ms-btn", text: name });
        button.addEventListener("click", () => {
          if (button.getAttribute("aria-pressed") === "true") return;
          this.updateBranchAppearance(canvas.id, { [key]: value === defaultAppearance(key, initial) ? undefined : value });
          syncAppearance();
        });
        appearanceButtons.push({ key, value, initial, button });
        group.append(button);
      }
      fields.append(el("div", {}, [title, group]));
    }
    syncAppearance();
    const reset = el("button", { type: "button", class: "ms-btn", text: "恢复默认", title: "恢复连线形态、分支配色和间距" });
    reset.addEventListener("click", () => {
      this.updateBranchAppearance(canvas.id, { branchConnector: undefined, branchColorMode: undefined, branchDensity: undefined });
      syncAppearance();
    });
    const dismiss = el("button", { type: "button", class: "ms-btn", text: "关闭" });
    dismiss.addEventListener("click", close);
    const auto = el("input", { type: "checkbox" });
    auto.checked = store.settings.mindmapAutoLayout !== false;
    auto.addEventListener("change", () => this.setAutoBranchLayout(auto.checked));
    const autoChoice = el("label", { style: "display:flex;align-items:center;gap:8px;min-height:44px" }, [auto, "自动整理分支"]);
    const orderly = el("button", { type: "button", class: "ms-btn", text: "套用 MarginNote 规整风格" });
    orderly.addEventListener("click", () => {
      if (this.applyWholeMapStyle("logic", { branchConnector: "elbow", branchColorMode: "uniform" })) close();
    });
    modal.append(grid, styleChoice, fields, autoChoice, el("div", { class: "ms-modal-actions" }, [apply, wholeMap, orderly, reset, dismiss]));
    dialog.append(modal);
    (this.root?.ownerDocument ?? document).body.append(dialog);
    dialog.showModal();
  }

  private setAutoBranchLayout(value: boolean): void {
    this.plugin.store.settings.mindmapAutoLayout = value;
    this.plugin.store.save("workspaceMeta");
    this.plugin.refreshMindmap();
  }

  private updateBranchAppearance(canvasId: string, patch: Partial<Pick<MindmapDisplaySettings, BranchAppearanceSetting>>): void {
    const canvas = this.currentCanvas();
    if (!canvas || canvas.id !== canvasId) return;
    const display = { ...canvas.display, ...patch };
    const keys = Object.keys(patch) as BranchAppearanceSetting[];
    if (keys.every(key => canvas.display?.[key] === patch[key])) return;
    for (const key of keys) if (display[key] === undefined) delete display[key];
    const store = this.plugin.store;
    const density = branchDensityScale(display.branchDensity);
    let positions: Map<string, Pick<NodeBounds, "x" | "y">> | undefined;
    if (density !== branchDensityScale(canvas.display?.branchDensity)) {
      const nodes = this.scopedBranches();
      if (nodes.some(node => node.parentId)) {
        const measured = this.layoutSizes(nodes, nodes);
        if (!measured) return;
        positions = layoutBranches(measured, this.layoutRootIds(measured), store.settings.layout, false, density);
      }
    }
    store.libraryTransaction("调整分支外观", () => {
      store.updateCanvas(canvasId, { display: Object.keys(display).length ? display : undefined });
      if (positions) store.updateNodes([...positions].map(([id, patch]) => ({ id, patch })));
    });
    this.render();
  }
  private openDisplaySettings(): void {
    const canvasId = this.currentCanvasId(), canvas = this.currentCanvas();
    if (!canvasId || !canvas) { new Notice("请先打开脑图"); return; }
    const { modal, close } = createModal("脑图显示设置");
    const save = (patch: Partial<MindmapDisplaySettings>) => {
      const current = this.plugin.store.canvases.find(item => item.id === canvasId); if (!current) return;
      this.plugin.store.updateCanvas(canvasId, { display: { ...current.display, ...patch } }); this.render();
    };
    const hide = el("input", { type: "checkbox", "aria-label": "隐藏链接" }) as HTMLInputElement;
    hide.checked = !!canvas.display?.hideLinks; hide.addEventListener("change", () => save({ hideLinks: hide.checked }));
    const hideLabel = el("label"); hideLabel.append(hide, document.createTextNode(" 隐藏关联线与来源链接"));
    const width = el("input", { type: "number", min: "120", max: "600", step: "10", "aria-label": "卡片宽度" }) as HTMLInputElement;
    width.value = String(canvas.display?.cardWidth ?? 230);
    width.addEventListener("change", () => { const value = Number(width.value); if (!Number.isFinite(value)) return; width.value = String(Math.max(120, Math.min(600, value))); save({ cardWidth: Number(width.value) }); });
    const widthLabel = el("label", { text: "卡片宽度 " }); widthLabel.append(width, document.createTextNode(" px"));
    const background = el("select", { "aria-label": "手写背景" }) as HTMLSelectElement;
    for (const [value, name] of [["plain", "纯色"], ["lines", "横线"], ["grid", "方格"], ["dots", "点阵"]]) background.append(el("option", { value, text: name }));
    background.value = canvas.display?.handwritingBackground ?? "plain";
    background.addEventListener("change", () => save({ handwritingBackground: background.value as MindmapDisplaySettings["handwritingBackground"] }));
    const backgroundLabel = el("label", { text: "手写背景 " }); backgroundLabel.append(background);
    const done = el("button", { type: "button", text: "关闭" }); done.addEventListener("click", close);
    const fields = el("div", { class: "ms-map-display-settings" }); fields.append(hideLabel, widthLabel, backgroundLabel); modal.append(fields, done);
  }

  /** 折叠为子脑图：把选中节点的子树收拢（主视图隐藏，点击 ⊞ 在浮动视图打开） */
  private collapseToSubmap(): void {
    const sel = this.selectedNodes();
    if (sel.length !== 1) {
      new Notice("请选中单个有子节点的节点");
      return;
    }
    const n = sel[0];
    const kids = this.plugin.store.getChildNodes(n.id);
    if (!kids.length) {
      new Notice("该节点没有子节点，无法折叠为子脑图");
      return;
    }
    if (n.submapId) this.plugin.store.updateNode(n.id, { submap: true });
    else this.plugin.store.createSubmap(n.id, nodeContent(this.plugin.store, n).title || "未命名子脑图");
    this.selectSingle(n.id);
    this.render();
    new Notice("已折叠为子脑图，点击节点上的 ⊞ 展开子树");
  }

  /** 展开子脑图：恢复为正展开的节点树 */
  private expandSubmap(): void {
    const sel = this.selectedNodes();
    if (sel.length !== 1) {
      new Notice("请选中单个节点");
      return;
    }
    this.plugin.store.updateNode(sel[0].id, { submap: false });
    this.render();
    new Notice("已展开子脑图");
  }

  private selectSingle(id: string, source: "direct" | "linked" = "direct"): void {
    this.selectEdge(null);
    this.selectionSource = source;
    this.selectedIds.clear();
    this.selectedIds.add(id);
    this.applySelectionClasses();
  }

  private toggleSelect(id: string): void {
    this.selectEdge(null);
    this.selectionSource = "direct";
    if (this.selectedIds.has(id)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
    this.applySelectionClasses();
  }

  private syncNodeSelection(destination: ReturnType<typeof resolveEffectiveExcerptParentId>): void {
    for (const ids of [this.appliedSelectedIds, this.selectedIds]) {
      for (const id of ids) {
        const selected = this.selectedIds.has(id);
        if (selected === this.appliedSelectedIds.has(id)) continue;
        const element = this.nodeEls.get(id);
        element?.classList.toggle("is-selected", selected);
        element?.setAttribute("data-selected", String(selected));
      }
    }
    this.appliedSelectedIds = new Set(this.selectedIds);

    const targetId = destination?.nodeId ?? null, anchorId = destination?.anchorNodeId ?? null;
    const changed = new Set<string>();
    if (targetId !== this.appliedExcerptTargetId) {
      if (targetId) changed.add(targetId);
      if (this.appliedExcerptTargetId) changed.add(this.appliedExcerptTargetId);
    }
    if (anchorId !== this.appliedExcerptAnchorId) {
      if (anchorId) changed.add(anchorId);
      if (this.appliedExcerptAnchorId) changed.add(this.appliedExcerptAnchorId);
    }
    for (const id of changed) {
      const element = this.nodeEls.get(id);
      if (element) this.syncExcerptIndicator(element, id, destination);
    }
    this.appliedExcerptTargetId = targetId;
    this.appliedExcerptAnchorId = anchorId;
  }

  private applySelectionClasses(): void {
    this.syncNodeSelection(this.effectiveExcerptParent());
    this.renderedSelectionKey = this.selectionKey();
    this.updateNodeToolbar();
    this.options.onSelectionChange?.(this.selectedNodes().map(node => ({ ...node })));
  }

  private selectedNodes(): MindNode[] {
    if (this.selectedIds.size <= 1) {
      const id = this.selectedIds.values().next().value;
      if (!id) return [];
      const store = this.plugin.store;
      const node = store.getNode(id);
      if (!node) return [];
      const root = this.options.subtreeRoot ? store.getNode(this.options.subtreeRoot) : undefined;
      if (this.options.subtreeRoot) {
        return root && (root.canvasId ? node.canvasId === root.canvasId : !node.canvasId && node.docPath === root.docPath)
          ? [node] : [];
      }
      if (!store.activeStudySetId) return !node.canvasId ? [node] : [];
      return store.activeCanvasId && node.canvasId === store.activeCanvasId ? [node] : [];
    }
    return this.scopedNodes().filter(node => this.selectedIds.has(node.id)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  private getRenderedEdge(ref: EdgeRef): RenderedEdgeEntry | undefined {
    const entry = this.edgeEls.get(edgeKey(ref));
    return entry?.ref.kind === ref.kind ? entry : undefined;
  }

  private selectEdge(ref: EdgeRef | null, focusPath = false): void {
    const previous = this.selectedEdge && this.getRenderedEdge(this.selectedEdge);
    if (!ref || this.getRenderedEdge(ref) !== previous) this.finishPortDrag?.();
    this.selectedEdge = ref;
    if (ref && (this.multiSelect || this.selectedIds.size)) {
      this.multiSelect = false;
      this.selectedIds.clear();
      this.applySelectionClasses();
    }
    this.renderedSelectionKey = this.selectionKey();
    if (ref || previous) this.applyEdgeSelectionVisuals();
    if (ref && focusPath) this.getRenderedEdge(ref)?.path.focus({ preventScroll: true });
    if (!ref && previous && previous.path.ownerDocument.activeElement === previous.path) {
      this.scrollEl?.focus({ preventScroll: true });
    }
  }

  private applyEdgeSelectionVisuals(): void {
    const defs = this.edgeDefs;
    if (!defs) return;
    const selected = this.selectedEdge && this.getRenderedEdge(this.selectedEdge);
    const previous = this.appliedSelectedEdge;
    this.appliedSelectedEdge = selected || undefined;
    for (const entry of new Set([previous, this.appliedSelectedEdge])) {
      if (!entry || this.getRenderedEdge(entry.ref) !== entry) continue;
      const isSelected = entry === selected;
      const { path } = entry;
      if (path.hasAttribute("data-edge-selected") === isSelected) continue;
      if (isSelected) path.setAttribute("data-edge-selected", "true");
      else path.removeAttribute("data-edge-selected");
      const stroke = isSelected ? "var(--ms-map-selection)" : entry.baseStroke;
      path.setAttribute("stroke", stroke);
      path.setAttribute("stroke-width", String(isSelected ? Math.max(entry.baseWidth + 1.5, 4) : entry.baseWidth));
      path.setAttribute("stroke-opacity", isSelected ? "1" : entry.baseOpacity);
      path.style.filter = isSelected ? "drop-shadow(0 0 3px var(--ms-map-selection))" : "";
      applyEdgeArrowMarkers(path, entry.baseArrow, defs, this.svgMarkerPrefix, stroke);
    }
    this.renderSelectedEdgeHandles(selected || undefined);
  }

  private makeEdgePath(
    { ref, spec, structural, style, cardColor, routing }: EdgeRenderSpec, defs: SVGDefsElement,
    branchColorMode: MindmapDisplaySettings["branchColorMode"], geometry: ComputedEdgeGeometry,
  ): RenderedEdgeEntry {
    const { from, to, kind } = ref;
    const {
      stroke: baseStroke, width: baseWidth, opacity: baseOpacity, arrow: baseArrow, dasharray, linecap,
    } = resolveEdgeAppearance({ spec, structural, layout: style, fallbackColor: MAP_EDGE_COLOR, branchColorMode, cardColor });
    const path = svgEl("path", {
      fill: "none", stroke: baseStroke, "stroke-width": baseWidth, "stroke-opacity": baseOpacity,
      "pointer-events": "stroke", cursor: "pointer", tabindex: 0, role: "button",
      "aria-label": kind === "free" ? "管理此关联线" : "管理此连接线",
      ...(structural ? { "data-branch-node": to, "data-branch-style": style ?? "default" } : {}),
      ...(kind === "free" ? { "data-link-edge": "true", "data-link-from": from, "data-link-to": to } : {}),
      ...(dasharray ? { "stroke-dasharray": dasharray } : {}),
      ...(linecap ? { "stroke-linecap": linecap } : {}),
    });
    applyEdgeArrowMarkers(path, baseArrow, defs, this.svgMarkerPrefix, baseStroke);
    const hitPath = svgEl("path", {
      fill: "none", stroke: "transparent", "stroke-width": 14, "pointer-events": "stroke",
      cursor: "pointer", "data-edge-hit": "true", "aria-hidden": "true",
    });
    const label = spec?.label ? svgEl("text", { class: "ms-edge-label", "pointer-events": "none" }) : undefined;
    if (label) label.textContent = spec?.label ?? "";
    const entry = { ref, path, hitPath, label, baseStroke, baseWidth, baseOpacity, baseArrow, routing, geometry };
    this.updateEdgeGeometry(entry, geometry);
    return entry;
  }

  private updateEdgeGeometry(entry: RenderedEdgeEntry, geometry: ComputedEdgeGeometry): void {
    entry.geometry = geometry;
    entry.path.setAttribute("d", geometry.d);
    entry.hitPath.setAttribute("d", geometry.d);
    if (entry.label) {
      entry.label.setAttribute("x", String(geometry.labelX));
      entry.label.setAttribute("y", String(geometry.labelY));
    }
    if (this.selectedEdge && entry === this.getRenderedEdge(this.selectedEdge)) {
      for (const end of EDGE_ENDS) {
        const handle = this.edgeHandle(end);
        if (handle) this.positionEdgeHandle(handle, end, geometry);
      }
    }
  }

  private edgeHandle(end: EdgeEnd): SVGElement | null | undefined {
    return this.edgeHandleSvg?.querySelector<SVGElement>(`[data-edge-port-handle="${end}"]`);
  }

  private positionEdgeHandle(handle: SVGElement, end: EdgeEnd, geometry: ComputedEdgeGeometry): void {
    const port = geometry[EDGE_PORT_FIELDS[end]];
    const direction = EDGE_PORT_OPTIONS.find(option => option.value === port)?.label;
    handle.setAttribute("cx", String(end === "from" ? geometry.sx : geometry.tx));
    handle.setAttribute("cy", String(end === "from" ? geometry.sy : geometry.ty));
    handle.setAttribute("data-edge-port", port);
    handle.setAttribute("aria-label", `调整${EDGE_PORT_LABELS[end]}（当前：${direction}）`);
  }

  private renderSelectedEdgeHandles(entry?: RenderedEdgeEntry): void {
    const layer = this.edgeHandleSvg;
    if (!layer) return;
    if (this.handwritingMode !== "off") entry = undefined;
    if (entry === this.edgeHandleEntry) return;
    const focus = layer.ownerDocument.activeElement?.getAttribute("data-edge-port-handle");
    const preserveFocus = entry && this.edgeHandleEntry?.ref.kind === entry.ref.kind
      && edgeKey(this.edgeHandleEntry.ref) === edgeKey(entry.ref);
    this.edgeHandleEntry = entry;
    layer.replaceChildren();
    if (!entry) {
      if (focus) this.scrollEl?.focus({ preventScroll: true });
      return;
    }
    for (const end of EDGE_ENDS) {
      const handle = svgEl("circle", {
        r: 6, fill: "#ffffff", stroke: "var(--ms-map-selection)", "stroke-width": 2.5,
        "pointer-events": "all", cursor: "grab", tabindex: 0, role: "button", "data-edge-port-handle": end,
        style: "touch-action:none;user-select:none",
      });
      this.positionEdgeHandle(handle, end, entry.geometry);
      handle.addEventListener("pointerdown", event => this.startEdgePortDrag(event, entry, end, handle));
      handle.addEventListener("keydown", event => {
        if ((event.key !== "Enter" && event.key !== " ") || event.isComposing || event.defaultPrevented
          || handle.ownerDocument.querySelector(MODAL_SELECTOR)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !this.finishPortDrag) this.commitEdgePort(entry, end, this.nextEdgePort(entry, end));
      });
      handle.addEventListener("click", event => {
        event.stopPropagation();
        if (event.detail === 0 && !this.finishPortDrag) this.commitEdgePort(entry, end, this.nextEdgePort(entry, end));
      });
      layer.append(handle);
      if (preserveFocus && focus === end) handle.focus({ preventScroll: true });
    }
  }

  private nextEdgePort(entry: RenderedEdgeEntry, end: EdgeEnd): ConcreteEdgePort {
    const index = EDGE_PORT_CYCLE.indexOf(entry.geometry[EDGE_PORT_FIELDS[end]]);
    return EDGE_PORT_CYCLE[(index + 1) % EDGE_PORT_CYCLE.length];
  }

  private commitEdgePort(entry: RenderedEdgeEntry, end: EdgeEnd, port: ConcreteEdgePort): void {
    const field = EDGE_PORT_FIELDS[end];
    if (entry.routing[field] !== port) this.updateEdgeMetadata(entry.ref, { [field]: port });
    this.edgeHandle(end)?.focus({ preventScroll: true });
  }

  private startEdgePortDrag(event: PointerEvent, entry: RenderedEdgeEntry, end: EdgeEnd, handle: SVGElement): void {
    const layer = this.edgeHandleSvg;
    if (!layer || !this.world || event.button !== 0 || this.handwritingMode !== "off" || this.finishPortDrag || this.finishNodeDrag) return;
    const from = this.nodeEls.get(entry.ref.from), to = this.nodeEls.get(entry.ref.to);
    if (!from || !to) return;
    event.preventDefault();
    event.stopPropagation();
    handle.focus({ preventScroll: true });
    const { pointerId, clientX: startX, clientY: startY } = event;
    const original = entry.geometry;
    const input = {
      ...entry.routing, from: nodeRect(from), to: nodeRect(to),
    };
    const rect = input[end];
    const field = EDGE_PORT_FIELDS[end];
    let snapped: ConcreteEdgePort | undefined;
    const guides = svgEl("g", { "pointer-events": "none", "aria-hidden": "true" });
    const move = (current: PointerEvent) => {
      if (current.pointerId !== pointerId) return;
      if (!snapped && Math.hypot(current.clientX - startX, current.clientY - startY) < 4) return;
      const { worldX, worldY } = this.viewCoordinates(current.clientX, current.clientY);
      const port = nearestPort(rect, worldX, worldY);
      if (port === snapped) return;
      snapped = port;
      guides.replaceChildren(...EDGE_PORT_CYCLE.map(side => {
        const { x, y } = portPoint(rect, side);
        return svgEl("circle", {
          cx: x, cy: y, r: side === port ? 9 : 4, fill: side === port ? "none" : "var(--ms-map-selection)",
          stroke: "var(--ms-map-selection)", "data-edge-port-guide": side,
        });
      }));
      if (!guides.parentNode) layer.prepend(guides);
      this.updateEdgeGeometry(entry, computeEdgeGeometry({ ...input, [field]: port }));
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", finish);
      this.finishPortDrag = null;
      guides.remove();
      if (snapped) this.updateEdgeGeometry(entry, original);
    };
    const up = (current: PointerEvent) => {
      if (current.pointerId !== pointerId) return;
      move(current);
      finish();
      this.commitEdgePort(entry, end, snapped ?? this.nextEdgePort(entry, end));
    };
    const cancel = (current: PointerEvent) => { if (current.pointerId === pointerId) finish(); };
    this.finishPortDrag = finish;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", finish);
  }

  private collectEdges(nodes: readonly MindNode[], ids: ReadonlySet<string>): EdgeRenderSpec[] {
    const store = this.plugin.store, settings = store.settings, display = this.currentCanvas()?.display;
    const edges = new Map<string, { ref: EdgeRef; spec?: EdgeMetadata }>();
    if (!display?.hideLinks) {
      for (const edge of store.edges) {
        const { from, to } = edge;
        if (ids.has(from) && ids.has(to)) edges.set(edgeKey(edge), { ref: { kind: "free", from, to }, spec: edge });
      }
    }
    for (const node of nodes) {
      if (!node.parentId || !ids.has(node.parentId)) continue;
      const ref: EdgeRef = { kind: "structural", from: node.parentId, to: node.id };
      const key = edgeKey(ref);
      if (!edges.has(key)) edges.set(key, { ref, spec: node.parentEdge });
    }
    return [...edges.values()].map(({ ref, spec }) => {
      const source = store.getNode(ref.from), target = store.getNode(ref.to);
      // 旧库的显式父子重边保留结构边样式与识别属性。
      const structural = target?.parentId === ref.from;
      const style = structural ? effectiveBranchStyle(store, source, target) : undefined;
      const cardColor = structural && display?.branchColorMode === "card"
        ? effectiveBranchCardColor(store, source, target) : undefined;
      const routing: EdgeRouting = {
        fromPort: spec?.fromPort, toPort: spec?.toPort, reverseStructural: source?.parentId === ref.to,
        branchStyle: style ?? (structural ? settings.layout : undefined),
        connector: structural ? display?.branchConnector ?? settings.defaultBranchConnector : undefined,
      };
      return { ref, spec, structural, style, cardColor, routing };
    });
  }

  private drawEdges(edges: readonly EdgeRenderSpec[]): void {
    const defs = this.edgeDefs;
    if (!this.svg || !this.edgeHitLayer || !defs) return;
    this.finishPortDrag?.();
    defs.replaceChildren();
    const visible = this.svg.ownerDocument.createDocumentFragment();
    const hitAreas = this.svg.ownerDocument.createDocumentFragment();
    this.edgeEls.clear();
    this.nodeToEdgeKeys.clear();
    this.parentToStructuralEdgeKeys.clear();
    const rows = new Map<string, RectBox[]>();
    const rect = (id: string) => this.nodeSizes.get(id);
    const routes = edges.flatMap(edge => {
      const { ref: { from, to }, routing, structural } = edge;
      const a = rect(from), b = rect(to);
      if (!a || !b) return [];
      return [{ id: edgeKey(edge.ref), fromId: from, structural, edge,
        input: this.edgeGeometryInput(from, a, b, routing, rect, rows) }];
    });
    const geometries = computeRoutedEdgeGeometries(routes);
    const colorMode = this.currentCanvas()?.display?.branchColorMode;
    const index = (keys: Map<string, Set<string>>, nodeId: string, key: string) => {
      const bucket = keys.get(nodeId);
      if (bucket) bucket.add(key);
      else keys.set(nodeId, new Set([key]));
    };
    for (const { id, edge, input } of routes) {
      const { from, to } = edge.ref;
      const entry = this.makeEdgePath({ ...edge, routing: { ...edge.routing, timelineRow: input.timelineRow } },
        defs, colorMode, geometries.get(id)!);
      this.bindEdgeEvents(entry);
      hitAreas.append(entry.hitPath);
      visible.append(entry.path);
      if (entry.label) visible.append(entry.label);
      this.edgeEls.set(id, entry);
      index(this.nodeToEdgeKeys, from, id);
      index(this.nodeToEdgeKeys, to, id);
      if (edge.structural) index(this.parentToStructuralEdgeKeys, from, id);
      if (input.reverseStructural) index(this.parentToStructuralEdgeKeys, to, id);
    }
    // 所有可见路径先于透明热区命中，重叠时仍可点击细线中线。
    this.edgeHitLayer.replaceChildren(hitAreas);
    this.svg.replaceChildren(visible);
  }

  private bindEdgeEvents({ ref, path, hitPath }: RenderedEdgeEntry): void {
    const openManager = () => {
      if (ref.kind === "free") this.manageEdge(ref);
      else this.manageStructuralEdge(ref);
    };
    for (const target of [hitPath, path]) {
      target.addEventListener("click", event => {
        event.stopPropagation();
        if (this.handwritingMode !== "off") return;
        this.selectEdge(ref, ref.kind === "structural");
        if (ref.kind === "free" && !path.ownerDocument.querySelector(MODAL_SELECTOR)) openManager();
      });
      target.addEventListener("dblclick", event => {
        event.stopPropagation();
        if (this.handwritingMode !== "off" || ref.kind === "free") return;
        this.selectEdge(ref);
        openManager();
      });
      target.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        if (this.handwritingMode !== "off") return;
        this.selectEdge(ref, true);
        const menu = new Menu();
        trackCardActionMenu(menu);
        for (const { title, run } of this.edgeActions(ref)) {
          menu.addItem(item => item.setTitle(title).onClick(run));
        }
        menu.showAtMouseEvent(event);
      });
    }
    path.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (this.handwritingMode !== "off" || event.defaultPrevented || event.isComposing
        || path.ownerDocument.querySelector(MODAL_SELECTOR)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      this.selectEdge(ref);
      openManager();
    });
    path.addEventListener("focus", () => {
      if (path.matches(":focus-visible")) path.style.stroke = "var(--ms-map-selection)";
    });
    path.addEventListener("blur", () => { path.style.stroke = ""; });
  }

  private edgeActions(ref: EdgeRef): EdgeAction[] {
    if (ref.kind === "structural") return [
      { title: "断开连线（变为游离节点）", run: () => this.disconnectEdge(ref) },
      { title: "转为自由关联线", run: () => {
        if (this.plugin.store.getNode(ref.to)?.parentId === ref.from && this.plugin.store.convertParentEdgeToFreeEdge(ref.to)) {
          this.finishEdgeEdit({ ...ref, kind: "free" });
        }
      } },
      { title: "更改父节点…", run: () => this.pickEdgeNode(ref, "parent") },
      { title: "编辑标签…", run: () => this.editEdgeLabel(ref) },
      { title: "编辑样式…", run: () => this.openEdgeStyleModal(ref) },
      { title: "接口方向…", run: () => this.openEdgePortsModal(ref) },
    ];
    return [
      { title: "编辑标签…", run: () => this.editEdgeLabel(ref) },
      { title: "编辑样式…", run: () => this.openEdgeStyleModal(ref) },
      { title: "接口方向…", run: () => this.openEdgePortsModal(ref) },
      { title: "更改起点…", run: () => this.pickEdgeNode(ref, "from") },
      { title: "更改终点…", run: () => this.pickEdgeNode(ref, "to") },
      { title: "翻转方向", run: () => {
        const edge = this.findStoredEdge(ref);
        if (edge) this.updateFreeEdge(ref, {
          nextFrom: ref.to, nextTo: ref.from, fromPort: edge.toPort, toPort: edge.fromPort,
        });
      } },
      { title: "断开此关联", run: () => this.disconnectEdge(ref) },
    ];
  }

  private findStoredEdge(ref: EdgeRef): Edge | undefined {
    return this.plugin.store.edges.find(edge => edge.from === ref.from && edge.to === ref.to);
  }

  private disconnectEdge(ref: EdgeRef): void {
    const store = this.plugin.store;
    const disconnected = ref.kind === "free" ? store.disconnectNodes(ref.from, ref.to)
      : store.getNode(ref.to)?.parentId === ref.from && store.detachParentEdge(ref.to);
    if (disconnected) this.finishEdgeEdit(null);
  }

  private finishEdgeEdit(ref: EdgeRef | null): void {
    this.selectedEdge = ref;
    this.render();
    this.plugin.refreshSidebar();
    const path = ref && this.getRenderedEdge(ref)?.path;
    (path || this.scrollEl)?.focus({ preventScroll: true });
  }

  private updateFreeEdge(ref: EdgeRef, patch: EdgeMetadata & { nextFrom?: string; nextTo?: string }): void {
    try {
      if (this.plugin.store.updateEdge(ref.from, ref.to, patch)) {
        this.finishEdgeEdit({ kind: "free", from: patch.nextFrom ?? ref.from, to: patch.nextTo ?? ref.to });
      }
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    }
  }

  private updateEdgeMetadata(ref: EdgeRef, patch: EdgeStyleSpec): void {
    const { store } = this.plugin;
    if (ref.kind === "free") this.updateFreeEdge(ref, patch);
    else if (store.getNode(ref.to)?.parentId === ref.from && store.updateParentEdge(ref.to, patch)) this.finishEdgeEdit(ref);
  }

  private editEdgeLabel(ref: EdgeRef): void {
    const store = this.plugin.store;
    const initial = ref.kind === "free" ? this.findStoredEdge(ref)?.label : store.getNode(ref.to)?.parentEdge?.label;
    openTextModal({
      title: "编辑连线标签",
      initial: initial ?? "",
      onOk: value => {
        const label = value.trim() || undefined;
        if (ref.kind === "free") this.updateFreeEdge(ref, { label });
        else if (store.getNode(ref.to)?.parentId === ref.from && store.updateParentEdge(ref.to, { label })) this.finishEdgeEdit(ref);
      },
    });
  }

  private createEdgeSettingsModal(ref: EdgeRef, title: string) {
    const { modal, close } = createModal(title, () => this.getRenderedEdge(ref)?.path.focus({ preventScroll: true }));
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", title);
    const fields = el("div", { class: "ms-map-display-settings" });
    const addChoices = <T extends string | number>(
      label: string, attribute: string, options: readonly { label: string; value: T }[],
      onChoose: (value: T) => void,
    ) => {
      const group = el("div", { role: "group", "aria-label": label });
      const row = el("div", { class: "ms-modal-actions", style: "justify-content:flex-start;align-items:center;margin:6px 0 0" });
      const setPressed = (value: T | undefined) => {
        for (const button of row.querySelectorAll("button")) {
          const pressed = button.getAttribute(attribute) === String(value);
          button.classList.toggle("primary", pressed);
          button.setAttribute("aria-pressed", String(pressed));
        }
      };
      for (const { label: name, value } of options) {
        const button = el("button", { type: "button", class: "ms-btn", [attribute]: value, text: name });
        if (attribute === "data-edge-color") {
          button.setAttribute("aria-label", `连线颜色：${name}`);
          if (value) {
            button.title = name;
            button.replaceChildren(el("span", {
              "aria-hidden": "true",
              style: `display:block;width:18px;height:18px;border-radius:50%;background:${value};border:1px solid var(--background-modifier-border)`,
            }));
          }
        }
        button.addEventListener("click", () => { onChoose(value); setPressed(value); });
        row.append(button);
      }
      group.append(el("div", { text: label }), row);
      fields.append(group);
      return { row, setPressed };
    };
    const addPortChoices = (stored: EdgeStyleSpec | undefined, draft: EdgeStyleSpec) => {
      for (const end of EDGE_ENDS) {
        const field = EDGE_PORT_FIELDS[end];
        addChoices<EdgePort>(EDGE_PORT_LABELS[end], `data-edge-${end}-port`, EDGE_PORT_OPTIONS, value => {
          draft[field] = value === "auto" ? undefined : value;
        }).setPressed(stored?.[field] ?? "auto");
      }
    };
    const commit = (patch: EdgeStyleSpec) => {
      close();
      this.updateEdgeMetadata(ref, patch);
    };
    const show = (reset: HTMLButtonElement, apply: HTMLButtonElement) => {
      const cancel = el("button", { type: "button", class: "ms-btn", text: "取消" });
      cancel.addEventListener("click", close);
      modal.append(fields, el("div", { class: "ms-modal-actions" }, [reset, cancel, apply]));
      const first = fields.querySelector("button")!;
      modal.addEventListener("keydown", event => {
        if (event.key !== "Tab") return;
        if (event.shiftKey ? event.target !== first : event.target !== apply) return;
        event.preventDefault();
        (event.shiftKey ? apply : first).focus();
      });
      first.focus();
    };
    return { addChoices, addPortChoices, commit, show };
  }

  private openEdgePortsModal(ref: EdgeRef): void {
    const entry = this.getRenderedEdge(ref);
    if (!entry) return;
    const draft: EdgeStyleSpec = {};
    const { addPortChoices, commit, show } = this.createEdgeSettingsModal(ref, "连线接口方向");
    addPortChoices(entry.routing, draft);
    const reset = el("button", { type: "button", class: "ms-btn", text: "重置为自动" });
    reset.addEventListener("click", () => commit({ fromPort: undefined, toPort: undefined }));
    const apply = el("button", { type: "button", class: "ms-btn primary", text: "应用接口" });
    apply.addEventListener("click", () => commit(draft));
    show(reset, apply);
  }

  private openEdgeStyleModal(ref: EdgeRef): void {
    const { store } = this.plugin;
    const target = store.getNode(ref.to);
    if (!target || (ref.kind === "structural" && target.parentId !== ref.from)) return;
    const stored = ref.kind === "free" ? this.findStoredEdge(ref) : target.parentEdge;
    if (ref.kind === "free" && !stored) return;
    const draft: EdgeStyleSpec = {
      color: stored?.color, lineStyle: stored?.lineStyle, width: stored?.width, arrow: stored?.arrow,
    };
    const { addChoices, addPortChoices, commit, show } = this.createEdgeSettingsModal(ref, "连线样式");
    const colors = addChoices<string>("颜色", "data-edge-color", [...EDGE_COLORS, { value: "", label: "默认" }],
      value => { draft.color = value || undefined; });
    colors.setPressed(draft.color?.trim().toLowerCase() ?? "");
    const styles = (Object.keys(EDGE_LINE_STYLE_OPTIONS) as EdgeLineStyle[]).map(value => ({
      value, label: EDGE_LINE_STYLE_OPTIONS[value].label,
    }));
    addChoices("线型", "data-edge-line-style", styles, value => { draft.lineStyle = value; }).setPressed(draft.lineStyle);

    const initialWidth = this.getRenderedEdge(ref)?.baseWidth ?? 2.5;
    const width = el("input", { type: "number", min: 1, max: 8, step: 0.5, "aria-label": "连线粗细" });
    width.value = String(initialWidth);
    let widthEdited = false;
    const widths = addChoices<number>("粗细", "data-edge-width", EDGE_WIDTH_PRESETS, value => {
      width.value = String(value);
      widthEdited = true;
    });
    widths.setPressed(initialWidth);
    width.addEventListener("input", () => {
      widthEdited = true;
      widths.setPressed(width.valueAsNumber);
    });
    widths.row.append(width);
    addChoices("箭头", "data-edge-arrow", EDGE_ARROW_OPTIONS, value => { draft.arrow = value; }).setPressed(draft.arrow ?? "none");

    addPortChoices(stored, draft);
    const reset = el("button", { type: "button", class: "ms-btn", text: "重置默认样式" });
    reset.addEventListener("click", () => commit({ color: undefined, lineStyle: undefined, width: undefined, arrow: undefined }));
    const apply = el("button", { type: "button", class: "ms-btn primary", text: "应用样式" });
    apply.addEventListener("click", () => {
      const value = width.valueAsNumber;
      if (!Number.isFinite(value)) {
        new Notice("请输入 1 到 8 之间的连线粗细");
        width.focus();
        return;
      }
      if (widthEdited || value !== initialWidth) draft.width = Math.max(1, Math.min(8, value));
      commit(draft);
    });
    show(reset, apply);
  }

  private pickEdgeNode(ref: EdgeRef, endpoint: "parent" | "from" | "to"): void {
    const store = this.plugin.store;
    const child = store.getNode(ref.to);
    if (!child) return;
    const parent = endpoint === "parent";
    const title = parent ? "更改父节点" : endpoint === "from" ? "更改起点" : "更改终点";
    const excluded = new Set([ref.from, ref.to]);
    if (parent) for (const node of this.draggedBranch(child)) excluded.add(node.id);
    else for (const edge of store.edges) {
      if (endpoint === "from" && edge.to === ref.to) excluded.add(edge.from);
      if (endpoint === "to" && edge.from === ref.from) excluded.add(edge.to);
    }
    const candidates = this.scopedNodes().filter(node => node.canvasId === child.canvasId && !excluded.has(node.id));
    if (!candidates.length) {
      new Notice(parent ? "没有可改接的其他父节点" : "没有可改接的其他节点");
      return;
    }
    const { modal, close } = createModal(title, () => this.getRenderedEdge(ref)?.path.focus({ preventScroll: true }));
    const list = el("div", { style: "max-height:50vh;overflow:auto" });
    for (const candidate of candidates) {
      const button = el("button", { type: "button", class: "ms-native-menu-row", text: nodeContent(store, candidate).title || "未命名节点" });
      button.addEventListener("click", () => {
        close();
        if (!parent) {
          this.updateFreeEdge(ref, endpoint === "from" ? { nextFrom: candidate.id } : { nextTo: candidate.id });
          return;
        }
        try {
          if (store.getNode(ref.to)?.parentId !== ref.from) return;
          store.reparentNode(ref.to, candidate.id);
          this.finishEdgeEdit({ ...ref, from: candidate.id });
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error));
        }
      });
      list.append(button);
    }
    const cancel = el("button", { type: "button", class: "ms-btn", text: "取消" });
    cancel.addEventListener("click", close);
    modal.append(list, cancel);
    list.querySelector("button")?.focus();
  }

  private manageEdge(ref: EdgeRef): void {
    this.openEdgeManager(ref, "关联线");
  }

  private manageStructuralEdge(ref: EdgeRef): void {
    this.openEdgeManager(ref, "连接线");
  }

  private openEdgeManager(ref: EdgeRef, title: string): void {
    const { store } = this.plugin;
    const source = store.getNode(ref.from), target = store.getNode(ref.to);
    if (!source || !target) return;
    const { modal, close } = createModal(title, () => this.getRenderedEdge(ref)?.path.focus({ preventScroll: true }));
    modal.append(el("p", { text: `${nodeContent(store, source).title} → ${nodeContent(store, target).title}` }));
    if (ref.kind === "free" && (source.parentId === ref.to || target.parentId === ref.from)) {
      modal.append(el("p", { class: "ms-muted", text: "这是额外关联，断开后父子结构线仍会保留。" }));
    }
    const actions = el("div", { class: "ms-modal-actions", style: "flex-wrap:wrap" });
    for (const { title, run } of this.edgeActions(ref)) {
      const button = el("button", { type: "button", class: "ms-btn", text: title.replace(/…$/, "") });
      button.addEventListener("click", () => { close(); run(); });
      actions.append(button);
    }
    const cancel = el("button", { type: "button", class: "ms-btn", text: "取消" });
    cancel.addEventListener("click", close);
    actions.append(cancel);
    modal.append(actions);
    cancel.focus();
  }

  private edgeGeometryInput(
    from: string, a: RectBox, b: RectBox, routing: EdgeRouting,
    rect: (id: string) => RectBox | undefined, rows: Map<string, RectBox[]>,
  ): EdgeGeometryInput {
    let timelineRow: RectBox[] | undefined;
    if (routing.branchStyle === "timeline") {
      timelineRow = rows.get(from);
      if (!timelineRow) {
        timelineRow = this.plugin.store.getChildNodes(from, this.currentCanvasId()).flatMap(({ id }) => {
          const bounds = rect(id);
          return bounds ? [bounds] : [];
        });
        rows.set(from, timelineRow);
      }
    }
    return { ...routing, from: a, to: b, timelineRow };
  }

  /** 节点尺寸或位置变动时，统一更新端点与兄弟主干。 */
  private drawEdgesFor(nodeId: string, movedRect?: RectBox): void {
    this.drawEdgesForNodes([nodeId], movedRect && { id: nodeId, rect: movedRect });
  }

  private drawEdgesForNodes(ids: Iterable<string>, moved?: { id: string; rect: RectBox }): void {
    const keys = new Set<string>();
    for (const id of ids) {
      for (const key of this.nodeToEdgeKeys.get(id) ?? []) keys.add(key);
      const parentId = this.plugin.store.getNode(id)?.parentId;
      if (parentId) for (const key of this.parentToStructuralEdgeKeys.get(parentId) ?? []) keys.add(key);
      // 父节点移动时也需把反向关联线纳入同一批路由计算。
      for (const key of this.parentToStructuralEdgeKeys.get(id) ?? []) keys.add(key);
    }
    if (!keys.size) return;
    const rect = (id: string) => id === moved?.id ? moved.rect : this.nodeSizes.get(id);
    const rows = new Map<string, RectBox[]>();
    const routes = [...keys].flatMap(id => {
      const entry = this.edgeEls.get(id)!;
      const { from, to } = entry.ref;
      const a = rect(from), b = rect(to);
      if (!a || !b) return [];
      const input = this.edgeGeometryInput(from, a, b, entry.routing, rect, rows);
      if (!moved) entry.routing.timelineRow = input.timelineRow;
      return [{ id, fromId: from, entry, structural: entry.path.hasAttribute("data-branch-node"), input }];
    });
    const geometries = computeRoutedEdgeGeometries(routes);
    for (const { id, entry } of routes) this.updateEdgeGeometry(entry, geometries.get(id)!);
  }

  updateMovedNodes(ids: readonly string[]): void {
    const positions = new Set<string>();
    for (const id of ids) {
      const node = this.plugin.store.getNode(id), element = this.nodeEls.get(id);
      if (!node || !element) continue;
      this.placeRenderedNode(node, element);
      positions.add(id);
    }
    const geometryDirty = new Set(positions);
    this.measureNodeRects(positions, geometryDirty);
    this.drawEdgesForNodes(geometryDirty);
    this.positionNodeToolbar();
  }

  // ===== 操作 =====
  private importCards(): void {
    const ad = this.currentScope();
    if (!ad && !this.plugin.store.activeStudySetId) {
      new Notice("请先选择学习集，或在 MarginStudy 中打开一份文档");
      return;
    }
    const store = this.plugin.store, canvasId = this.currentCanvasId();
    const cards = store.activeStudySetId ? store.getScopedCards() : store.cardsOfDoc(ad!);
    const existing = new Set<string>();
    const roots = new Map<string, string>();
    const counts = new Map<string | null, number>();
    for (const node of this.scopedNodes()) {
      if (node.cardId) existing.add(node.cardId);
      if (node.parentId === null && !node.cardId && node.docPath !== undefined && !roots.has(node.docPath)) {
        roots.set(node.docPath, node.id);
      }
      counts.set(node.parentId, (counts.get(node.parentId) ?? 0) + 1);
    }
    const pending = cards.filter(card => !existing.has(card.id));
    if (!pending.length) {
      new Notice("没有可导入的新卡片（已存在对应节点）");
      return;
    }
    let added = 0;
    store.libraryTransaction("导入卡片到脑图", () => {
      for (const card of pending) {
        if (existing.has(card.id)) continue;
        let rootId = roots.get(card.docPath);
        if (!rootId) {
          const order = counts.get(null) ?? 0;
          rootId = this.addDocumentRoot(card.docPath, order);
          roots.set(card.docPath, rootId);
          counts.set(null, order + 1);
          added++;
        }
        const order = counts.get(rootId) ?? 0;
        store.addNode({
          id: uid("node"), parentId: rootId, title: card.front, cardId: card.id, docPath: card.docPath, canvasId,
          reference: true, collapsed: false, x: 0, y: 0, order, color: this.branchColor(order),
        });
        existing.add(card.id);
        counts.set(rootId, order + 1);
        added++;
      }
      this.autoLayout();
    });
    new Notice(`已导入 ${added} 个节点`);
    this.render();
  }

  private ensureRoot(ad: string): string {
    const existing = this.scopedNodes().find((n) => n.docPath === ad && n.parentId === null && !n.cardId);
    return existing?.id ?? this.addDocumentRoot(ad);
  }

  private addDocumentRoot(ad: string, order?: number): string {
    const id = uid("node");
    this.addPlacedNode({
      id,
      parentId: null,
      order,
      title: basename(ad),
      docPath: ad,
      canvasId: this.currentCanvasId(),
      collapsed: false,
      x: 40,
      y: 40,
      color: this.branchColor(0),
    });
    return id;
  }

  private newNodeAt(x: number, y: number): void {
    const ad = this.currentScope() ?? undefined;
    openTextModal({
      title: "新建节点",
      placeholder: "输入节点标题",
      onOk: (v) => {
        if (!v.trim()) return;
        const sibs = this.scopedNodes().filter((n) => n.parentId === null);
        this.plugin.store.addNode({
          id: uid("node"),
          parentId: null,
          title: v.trim(),
          docPath: ad,
          canvasId: this.currentCanvasId(),
          collapsed: false,
          x,
          y,
          color: this.branchColor(sibs.length),
        });
        this.render();
      },
    });
  }

  private addRelatedNode(reference: MindNode, relation: "child" | "sibling"): void {
    const store = this.plugin.store;
    const anchor = store.getNode(reference.id);
    if (!anchor || anchor.canvasId !== this.currentCanvasId()) return;
    const parentId = relation === "child" ? anchor.id : anchor.parentId;
    const parent = parentId ? store.getNode(parentId) : undefined;
    const label = relation === "child" ? "新建子节点" : "新建同级节点";
    const node: MindNode = {
      id: uid("node"), parentId, canvasId: anchor.canvasId, docPath: anchor.docPath,
      title: "新节点", color: anchor.color, x: 0, y: 0, collapsed: false,
    };
    const scoped = this.scopedNodes().filter(item => !this.isGroupedMember(item));
    const occupied = scoped.map(item => ({ ...item, ...this.nodeBounds(item) }));
    if (parent && !occupied.some(item => item.id === parent.id)) occupied.push({ ...parent, ...this.nodeBounds(parent) });
    const size = this.measureLayoutNode(node) ?? this.nodeBounds(node);
    Object.assign(node, parent
      ? findBranchChildPosition(occupied, parent.id, size, store.settings.layout, branchDensityScale(this.currentCanvas()?.display?.branchDensity))
      : findFreeNodePosition(anchor.x, anchor.y, size, occupied));
    try {
      store.libraryTransaction(label, () => {
        store.addNode(node);
        if (parent?.collapsed) store.updateNode(parent.id, { collapsed: false });
        if (parent && !this.arrangeChangedTrees([node.id]) && (node.x < 0 || node.y < 0)) {
          store.updateNode(node.id, findFreeNodePosition(Math.max(0, node.x), Math.max(0, node.y), size, occupied));
        }
      });
    } catch (error) {
      new Notice("无法新建节点：" + String(error));
      return;
    }
    this.selectSingle(node.id);
    this.render();
    this.nodeEls.get(node.id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.scrollEl?.focus({ preventScroll: true });
  }

  private addNodeCreationItems(menu: Menu, node: MindNode): void {
    menu.addItem(item => item.setTitle("新建子节点").onClick(() => this.addRelatedNode(node, "child")));
    menu.addItem(item => item.setTitle("新建同级节点").onClick(() => this.addRelatedNode(node, "sibling")));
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

  private editNode(n: MindNode): void {
    const card = n.cardId ? this.plugin.store.getCard(n.cardId) : undefined;
    if (card) {
      openDetail(this.plugin, card, () => { this.plugin.refreshMindmap(); this.render(); });
      return;
    }
    openTextModal({
      title: "编辑节点",
      initial: nodeContent(this.plugin.store, n).title,
      onOk: (v) => {
        this.plugin.store.updateNode(n.id, { title: v.trim() });
        this.plugin.refreshMindmap();
        this.render();
      },
    });
  }

  private onCanvasDblClick(e: MouseEvent): void {
    if (this.handwritingMode !== "off") return;
    if ((e.target as Element).closest(EDGE_TARGET)) return;
    if (!this.world) return;
    const point = this.viewCoordinates(e.clientX, e.clientY);
    const x = point.worldX;
    const y = point.worldY;
    this.newNodeAt(Math.max(10, x), Math.max(10, y));
  }

  private onDragOver(e: DragEvent): void {
    e.preventDefault();
  }

  private onDrop(e: DragEvent): void {
    e.preventDefault();
    const aiReply = e.dataTransfer?.getData("application/x-marginstudy-ai-reply");
    if (aiReply && this.world) {
      try {
        if (aiReply.length > 1000000) throw new Error("回复内容过长");
        const payload = JSON.parse(aiReply) as { text?: unknown; docPath?: unknown };
        if (typeof payload.text !== "string" || !payload.text.trim() || typeof payload.docPath !== "string") throw new Error("回复内容无效");
        const text = payload.text.trim(), point = this.viewCoordinates(e.clientX, e.clientY), id = uid("card");
        this.plugin.store.libraryTransaction("AI 回复加入脑图", () => {
          this.plugin.store.addCard({ id, docPath: payload.docPath as string, type: "comment", front: text, tags: [], links: [], createdAt: new Date().toISOString() });
          this.plugin.store.addNode({ id: uid("node"), cardId: id, title: text.slice(0, 60), docPath: payload.docPath as string, canvasId: this.currentCanvasId(), parentId: null, x: Math.max(10, point.worldX - 60), y: Math.max(10, point.worldY - 20), collapsed: false });
        });
        this.render();
        new Notice("AI 回复已加入脑图");
      } catch (error) { new Notice("无法将 AI 回复加入脑图：" + String(error)); }
      return;
    }
    const boardData = e.dataTransfer?.getData(BOARD_DRAG_TYPE);
    if (boardData && this.world) {
      try {
        if (boardData.length > 65536) return;
        const payload = JSON.parse(boardData) as { version?: number; cardIds?: unknown };
        if (payload.version !== 1 || !Array.isArray(payload.cardIds) || payload.cardIds.length > 1000 || payload.cardIds.some((id) => typeof id !== "string")) return;
        const point = this.viewCoordinates(e.clientX, e.clientY);
        const ids = copyBoardCards(this.plugin.store, payload.cardIds, { canvasId: this.currentCanvasId(),
          x: Math.max(10, point.worldX - 60), y: Math.max(10, point.worldY - 20) });
        this.selectedIds = new Set(ids); this.render();
        if (ids.length) new Notice(`已从看板复制 ${ids.length} 张卡片到脑图`);
      } catch (error) { new Notice("无法从看板生成脑图：" + String(error)); }
      return;
    }
    const cardId = e.dataTransfer?.getData("text/plain").trim() || undefined;
    const annId = e.dataTransfer?.getData("application/margin-study-ann-id").trim() || undefined;
    if (!cardId && !annId) return;

    let card = cardId ? this.plugin.store.getCard(cardId) : undefined;
    if (!card && annId && this.currentScope()) {
      // 从标注 id 反查卡片（region 标注的 cardId 通常在 dragstart 时已传，但兜底）
      // Read the canonical card rather than starting an unobserved annotation load.
      card = this.plugin.store.cards.find((c) => c.anchorAnnId === annId);
    }
    if (!card) return;

    const docPath = card.docPath;
    if (this.scopedNodes().some((n) => n.cardId === card!.id)) {
      new Notice("该卡片已在当前脑图中；可复制节点后粘贴引用或独立克隆");
      return;
    }

    if (!this.world) return;
    const store = this.plugin.store;
    const canvasId = this.currentCanvasId();
    const studySetId = this.currentCanvas()?.studySetId ?? store.activeStudySetId;
    const destination = store.studySets.find(set => set.id === studySetId)?.excerptDestination;
    const point = this.viewCoordinates(e.clientX, e.clientY);
    const excerpt = card;
    store.libraryTransaction("摘录拖入脑图", () => {
      const placement = store.isFreeExcerptMode?.(studySetId)
        ? { parentId: null }
        : connectedExcerptPlacement(store, canvasId, excerpt, this.selectedViewNode()?.id,
          () => this.ensureRoot(docPath), chapter => this.addPlacedNode({ ...chapter, color: this.branchColor(1) }));
      const node: MindNode = {
        id: uid("node"),
        parentId: placement.parentId,
        title: excerpt.front,
        cardId: excerpt.id,
        docPath,
        canvasId,
        reference: true,
        image: excerpt.image,
        collapsed: false,
        x: Math.max(10, point.worldX - 60),
        y: Math.max(10, point.worldY - 20),
      };
      const positioned = destination?.mode === "parent" || placement.advanceLast
        ? placeConnectedExcerptNode(store, node, placement, this.getNodeBounds(canvasId)) : node;
      insertExcerptNode(store, positioned, placement.pinned);
      if (placement.advanceLast) advanceLastExcerptDestination(store, studySetId, canvasId, node.id);
    });
    this.plugin.sidebar?.setTab("mindmap");
    this.render();
    new Notice("已加入脑图");
  }

  private measureLayoutNode(node: MindNode): Pick<NodeBounds, "width" | "height"> | undefined {
    const live = this.nodeEls.get(node.id);
    let element = live;
    if (!element && this.world) {
      element = this.makeNodeDiv(node);
      element.style.visibility = "hidden";
      this.world.append(element);
    }
    const width = element?.offsetWidth ?? 0, height = element?.offsetHeight ?? 0;
    if (!live) element?.remove();
    if (width && height) return { width, height };
    return undefined;
  }

  private scopedBranches(seeds?: readonly MindNode[]): MindNode[] {
    const scoped = this.scopedNodes().filter(node => !this.isGroupedMember(node));
    if (!seeds) return scoped;
    const children = new Map<string, MindNode[]>();
    for (const node of scoped) {
      if (!node.parentId) continue;
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node);
      children.set(node.parentId, siblings);
    }
    const ids = new Set(seeds.map(node => node.id));
    for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child.id);
    return scoped.filter(node => ids.has(node.id));
  }

  private layoutSizes(nodes: readonly MindNode[], moving: readonly MindNode[]) {
    const ids = new Set(moving.map(node => node.id));
    const measured = [];
    for (const node of nodes) {
      const size = ids.has(node.id) ? this.measureLayoutNode(node) : this.nodeBounds(node);
      if (!size) {
        new Notice("无法测量节点尺寸，请显示脑图后重试自动布局");
        return undefined;
      }
      measured.push({ ...node, ...size });
    }
    return measured;
  }

  private layoutRootIds(nodes: readonly MindNode[]): string[] {
    const ids = new Set(nodes.map(node => node.id));
    return nodes.filter(node => !node.parentId || !ids.has(node.parentId)).map(node => node.id);
  }

  private arrangeChangedTrees(nodeIds: readonly string[]): boolean {
    const store = this.plugin.store;
    if (store.settings.mindmapAutoLayout === false) return false;
    const nodes = this.scopedBranches(), byId = new Map(nodes.map(node => [node.id, node]));
    const roots = new Set(nodeIds.map(id => branchTreeRootId(byId, id)).filter(id => id !== undefined));
    if (!roots.size) return false;
    const density = branchDensityScale(this.currentCanvas()?.display?.branchDensity);
    const sizes = nodes.map(node => ({
      node, size: branchTreeRootId(byId, node.id) ? this.measureLayoutNode(node) ?? estimateNodeBounds(store, node) : null,
    }));
    let arranged = false;
    for (const root of roots) {
      const measured = sizes.flatMap(({ node, size }) => size ? [{ ...node, width: size.width, height: size.height }] : []);
      const positions = layoutTreeSubtreeGuarded(measured, root, store.settings.layout, density);
      if (!positions?.size) continue;
      store.updateNodes([...positions].map(([id, patch]) => ({ id, patch })));
      arranged = true;
    }
    return arranged;
  }

  private applyBranchStyle(selected: readonly MindNode[], style: string | undefined): boolean {
    const scope = this.scopedBranches();
    const selectedIds = new Set(selected.map(node => node.id));
    const overrides = scope.filter(node => selectedIds.has(node.id));
    if (!overrides.length) return false;
    const branch = this.scopedBranches(overrides);
    const parents = new Set(branch.map(node => node.parentId));
    const roots = this.layoutRootIds(branch).filter(id => parents.has(id));
    const store = this.plugin.store;
    let positions = new Map<string, Pick<NodeBounds, "x" | "y">>();
    if (roots.length) {
      const rootIds = new Set(roots);
      const moving = this.scopedBranches(branch.filter(node => rootIds.has(node.id)));
      const measured = this.layoutSizes(scope, moving);
      if (!measured) return false;
      for (const node of measured) if (selectedIds.has(node.id)) node.layout = style;
      positions = layoutBranches(measured, roots, store.settings.layout, true,
        branchDensityScale(this.currentCanvas()?.display?.branchDensity), { redistributeSides: true });
    }
    store.libraryTransaction("切换分支布局", () => {
      store.updateNodes(overrides.map(node => ({ id: node.id, patch: { layout: style } })));
      store.updateNodes([...positions].map(([id, patch]) => ({ id, patch })));
    });
    if (overrides.length === 1 && !parents.has(overrides[0].id)) {
      const name = BRANCH_STYLES.find(item => item.id === style)?.name ?? "默认";
      new Notice(`已设为「${name}」，添加子节点或在父节点切换时立即排布`);
    }
    this.render();
    return true;
  }

  private applyWholeMapStyle(style: string, appearance?: Partial<Pick<MindmapDisplaySettings, BranchAppearanceSetting>>): boolean {
    const nodes = this.scopedBranches();
    const measured = this.layoutSizes(nodes, nodes);
    if (!measured) return false;
    const roots = this.layoutRootIds(measured), rootIds = new Set(roots);
    for (const node of measured) node.layout = rootIds.has(node.id) ? style : undefined;
    const positions = layoutBranches(measured, roots, style, false, branchDensityScale(this.currentCanvas()?.display?.branchDensity));
    this.plugin.store.libraryTransaction("切换分支布局", () => {
      this.plugin.store.updateNodes(measured.map(node => ({
        id: node.id, patch: { ...positions.get(node.id), layout: node.layout },
      })));
      const canvas = this.currentCanvas();
      if (canvas && appearance) this.plugin.store.updateCanvas(canvas.id, { display: { ...canvas.display, ...appearance } });
    });
    this.render();
    return true;
  }

  private autoLayout(): void {
    const scopeRoot = this.focusId ?? this.options.subtreeRoot;
    const root = scopeRoot ? this.plugin.store.getNode(scopeRoot) : undefined;
    const nodes = this.scopedBranches(root ? [root] : undefined);
    const measured = this.layoutSizes(nodes, nodes);
    if (!measured?.length) return;
    const store = this.plugin.store;
    const positions = layoutBranches(measured, this.layoutRootIds(measured), store.settings.layout, false, branchDensityScale(this.currentCanvas()?.display?.branchDensity));
    store.libraryTransaction("排列脑图", () => {
      store.updateNodes([...positions].map(([id, patch]) => ({ id, patch })));
    });
  }

  private clearAll(): void {
    openConfirm("清空导图", "将删除当前范围的所有节点与连线，确定？", () => {
      this.plugin.store.removeNodes(this.scopedNodes().map((node) => node.id));
      this.render();
    });
  }

  // ===== 节点操作 =====
  private isGroupedMember(node: MindNode): boolean { return !!(node.cardId && this.plugin.store.getCard(node.cardId)?.groupId); }
  private currentCanvas() {
    const id = this.currentCanvasId();
    return id ? this.plugin.store.getCanvas(id) : undefined;
  }
  private singleRecall(): boolean { return !!this.currentCanvas()?.singlePeek || !!this.root?.closest<HTMLElement>(".ms-study-workspace")?.hasAttribute("data-recall-single"); }
  private clearOtherRecalls(): void { if(this.singleRecall()){this.revealedIds.clear();this.revealedImageMasks.clear();this.revealedEmphasis.clear();this.root?.dispatchEvent(new CustomEvent("ms-recall-reveal",{bubbles:true,detail:{source:"map"}}));} }
  private revealNode(id: string): void { this.clearOtherRecalls(); revealAt(this.revealedIds, id, false); }
  private afterImagesReady(div:HTMLElement,button:HTMLButtonElement,action:()=>void):void {
    const images=[...div.querySelectorAll<HTMLImageElement>("img.ms-node-img")];if(images.every(image=>image.complete)){action();return;}
    button.disabled=true;
    const pending=images.filter(image=>!image.complete);
    let finished=false;
    const cleanup=()=>{clearTimeout(timeout);for(const image of pending){image.removeEventListener("load",check);image.removeEventListener("error",check);}};
    const check=()=>{if(finished||!pending.every(image=>image.complete))return;finished=true;cleanup();if(div.isConnected)action();};
    const timeout=window.setTimeout(()=>{if(finished)return;finished=true;cleanup();if(div.isConnected){button.disabled=false;button.title="图片仍在加载，请稍后重试";}},10000);
    for(const image of pending){image.addEventListener("load",check);image.addEventListener("error",check);}
    check();
  }
  private updateCardRemaining(div: HTMLElement, nodeId: string, bodyMasked: boolean): void {
    let remaining = div.querySelector<HTMLElement>("[data-card-remaining]");
    const imageMasks = [...div.querySelectorAll<HTMLButtonElement>('[data-image-mask][aria-pressed="false"]')];
    const hiddenByBody = (element: Element) => bodyMasked && !!element.closest<HTMLElement>('[style*="visibility: hidden"]');
    const count = Number(bodyMasked) + imageMasks.filter(mask=>!hiddenByBody(mask)).length + [...div.querySelectorAll('[aria-label="揭晓强调内容"]')].filter(mask=>!hiddenByBody(mask)).length;
    let action=div.querySelector<HTMLButtonElement>("[data-recall-all]");
    if (!bodyMasked && (count || this.revealedIds.has(nodeId)) && this.isRecallHierarchyActive()) {
      if(!action){action=el("button",{type:"button",class:"ms-cloze","data-recall-all":""}) as HTMLButtonElement;Object.assign(action.style,{position:"absolute",left:"8px",bottom:"100%",zIndex:"2"});div.append(action);}
      const allShown=this.revealedIds.has(nodeId);action.textContent=allShown?"重新遮回":"揭开本卡全部遮挡";
      action.onclick=event=>{event.stopPropagation();this.afterImagesReady(div,action!,()=>{if(allShown){this.revealedIds.delete(nodeId);for(const key of [...this.revealedImageMasks])if(key.startsWith(nodeId+":"))this.revealedImageMasks.delete(key);for(const key of [...this.revealedEmphasis])if(key.startsWith(nodeId+":"))this.revealedEmphasis.delete(key);}else this.revealNode(nodeId);this.render();});};
    } else if (!bodyMasked && this.revealedIds.has(nodeId)) {
      if(!action){action=el("button",{type:"button",class:"ms-cloze","data-recall-all":""}) as HTMLButtonElement;Object.assign(action.style,{position:"absolute",right:"8px",bottom:"100%",zIndex:"2"});div.append(action);}action.textContent="重新遮回";action.setAttribute("aria-label","重新遮回卡片内容");action.onclick=event=>{event.stopPropagation();this.revealedIds.delete(nodeId);this.render();};
    } else action?.remove();
    if (!count) { remaining?.remove(); return; }
    if (!remaining) { remaining = el("span", { "data-card-remaining": "" }); Object.assign(remaining.style, { position: "absolute", right: "8px", bottom: "100%", zIndex: "2" }); div.append(remaining); }
    remaining.textContent = `还有 ${count} 处`;remaining.setAttribute("aria-label",`本卡还有 ${count} 处遮挡`);
  }
  private renderNodeText(target: HTMLElement, text: string, node: MindNode, firstBlockOnly = false, revealCloze = false): void {
    bindInlineCardLinks(this.plugin, target);
    // 保留外层 Markdown。答案作为文本节点插入，避免被解释为 HTML。
    const answers: string[] = [];
    let marker = "\uE000";
    while (text.includes(marker)) marker += "\uE000";
    const markdown = revealCloze && text.includes("{{") ? parseCloze(text).map(token => {
      if (token.type === "text") return token.text;
      const index = answers.push(token.text) - 1;
      return `${marker}${index}\uE001`;
    }).join("") : text;
    void renderMarkdown(this.plugin.app, markdown, target, nodeContent(this.plugin.store, node).docPath).then(() => {
      if (answers.length) {
        const pattern = new RegExp(`${marker}(\\d+)\uE001`, "g");
        const walker = target.ownerDocument.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        const matched: Text[] = [];
        while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(marker)) matched.push(walker.currentNode as Text);
        for (const leaf of matched) {
          const fragment = target.ownerDocument.createDocumentFragment();
          let offset = 0;
          for (const match of leaf.data.matchAll(pattern)) {
            fragment.append(leaf.data.slice(offset, match.index));
            const answer = el("span", { class: "ms-cloze", "data-mindmap-cloze": "visible", text: answers[Number(match[1])] });
            Object.assign(answer.style, { color: "inherit", background: "rgba(255, 213, 79, 0.24)", cursor: "inherit",
              textDecoration: "underline dashed", textUnderlineOffset: "0.18em", whiteSpace: "pre-wrap" });
            fragment.append(answer);
            offset = match.index + match[0].length;
          }
          fragment.append(leaf.data.slice(offset));
          leaf.replaceWith(fragment);
        }
      }
      if (this.currentCanvas()?.display?.hideLinks) for (const link of target.querySelectorAll("a")) link.replaceWith(...link.childNodes);
      if (firstBlockOnly) for (const child of [...target.children].slice(1)) if (child instanceof HTMLElement) { child.style.visibility = "hidden"; child.setAttribute("aria-hidden", "true"); }
      const recall = this.isRecallHierarchyActive() && this.root?.closest<HTMLElement>(".ms-study-workspace")?.hasAttribute("data-recall-mask-emphasis-images");
      if (recall && !this.revealedIds.has(node.id)) {
        const field=target.dataset.recallSection??target.dataset.field??"text",prefix=`${node.id}:${field}:`;
        const shown=new Set([...this.revealedEmphasis].filter(key=>key.startsWith(prefix)).map(key=>Number(key.slice(prefix.length))));
        maskEmphasis(target, index=>{this.clearOtherRecalls();this.revealedEmphasis.add(prefix+index);this.render();},true,shown);
      } else if (this.reviewMode && this.currentCanvas()?.emphasisCloze && !this.revealedIds.has(node.id)) {
        maskEmphasis(target, () => { this.revealNode(node.id); this.render(); }, true);
      }
      const div = target.closest<HTMLElement>(".ms-node");
      if (!div) return;
      for (const img of target.querySelectorAll<HTMLImageElement>("img")) {
        img.style.maxWidth = "100%";
        img.style.maxHeight = NODE_IMAGE_MAX_HEIGHT + "px";
        img.style.height = "auto";
        if (img.complete && img.naturalWidth) this.queueImageLayout(node.id, div);
        else img.addEventListener("load", () => this.queueImageLayout(node.id, div), { once: true });
      }
      this.updateCardRemaining(div, node.id, !!div.querySelector('[aria-label="揭晓整卡内容"]'));
    });
  }
  private detachSelectedReference(): void {
    const nodes = this.selectedOrWarn();
    if (nodes.length !== 1) { if (nodes.length) new Notice("请选中单个节点以断开引用"); return; }
    detachNode(this.plugin, nodes[0], () => this.render());
  }
  private splitSelectedContent(): void {
    const nodes = this.selectedOrWarn();
    if (nodes.length !== 1) { if (nodes.length) new Notice("请选中单个节点以拆分内容"); return; }
    openNodeSplit(this.plugin, nodes[0], (newId) => { if (newId) this.selectSingle(newId); this.render(); });
  }
  private toggleSelectedOcclusion(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    this.plugin.store.toggleNodeOcclusion(nodes.map((node) => node.id));
    this.revealedIds.clear();
    this.render();
  }
  private hideSelected(): void {
    const nodes = this.selectedOrWarn();
    for (const node of nodes) this.plugin.store.setNodeHidden(node.id, true);
    this.clearSelection();
    this.render();
  }
  private selectedOrWarn(): MindNode[] {
    const nodes = this.selectedNodes();
    if (!nodes.length) new Notice("请先选中节点");
    return nodes;
  }

  private addParentNodeActions(menu: Menu, nodes: MindNode[]): void {
    menu.addItem(item => item.setTitle("指定 / 更改父节点…").onClick(() => this.pickParentForNodes(nodes)));
    if (nodes.length !== 1) return;
    const store = this.plugin.store;
    const { id, canvasId } = nodes[0];
    const setId = store.canvases.find(canvas => canvas.id === canvasId)?.studySetId;
    const set = store.studySets.find(item => item.id === setId);
    if (!set) return;
    const destination = set.excerptDestination;
    const isTarget = destination?.mode === "parent" && destination.canvasId === canvasId && destination.nodeId === id;
    menu.addItem(item => item.setTitle(isTarget ? "取消摘录父节点" : "设为摘录父节点").onClick(() => {
      const node = store.getNode(id);
      if (!node || node.hidden || node.canvasId !== canvasId) return;
      store.updateStudySet(set.id, { excerptDestination: isTarget ? undefined : { mode: "parent", canvasId, nodeId: id } });
      this.requestRender(false);
      this.plugin.refreshMindmap();
      new Notice(isTarget ? "已恢复默认摘录落点" : `固定父节点 · 连到「${nodeContent(store, node).title || "未命名节点"}」下`);
    }));
    const isLast = destination?.mode === "last" && destination.nodeId === id &&
      (!destination.canvasId || destination.canvasId === canvasId);
    menu.addItem(item => item.setTitle(isLast ? "取消跟随此节点" : "从此节点继续摘录（后续跟随）").onClick(() => {
      const node = store.getNode(id);
      if (!node || node.hidden || node.canvasId !== canvasId) return;
      store.updateStudySet(set.id, { excerptDestination: isLast ? undefined : { mode: "last", canvasId, nodeId: id, asChild: true } });
      this.requestRender(false);
      this.plugin.refreshMindmap();
      new Notice(isLast ? "已恢复默认摘录落点" : "下一条摘录将放在此节点下");
    }));
  }

  private pickParentForNodes(nodes: MindNode[]): void {
    const canvasId = this.currentCanvasId();
    const selectedIds = new Set(nodes.map(node => node.id));
    const currentNodes = () => this.scopedNodes().filter(node => node.canvasId === canvasId);
    const initial = currentNodes();
    const excluded = new Set(collectNodeBranches(initial, nodes).map(node => node.id));
    openMindmapNodePicker(this.plugin.store, "指定 / 更改父节点", initial.filter(node => !excluded.has(node.id)), parentId => {
      const store = this.plugin.store;
      const all = currentNodes();
      const byId = new Map(all.map(node => [node.id, node]));
      const selected = all.filter(node => selectedIds.has(node.id));
      const parent = parentId === null ? undefined : byId.get(parentId);
      const branch = collectNodeBranches(all, selected);
      const moving = new Set(branch.map(node => node.id));
      if (this.currentCanvasId() !== canvasId || selected.length !== selectedIds.size ||
          (parentId !== null && (!parent || moving.has(parentId)))) {
        new Notice("节点已发生变化，请重新选择父节点");
        return;
      }
      if (selected.every(node => node.parentId === parentId)) return;

      try {
        moveMindmapNodesToParent(store, all, selected, parent ?? null, this.getNodeBounds(canvasId));
        this.render();
      } catch (error) {
        new Notice(error instanceof Error ? error.message : String(error));
      }
    }, true);
  }

  private showNodeContextMenu(event: MouseEvent, node: MindNode, nodeEl: HTMLElement): void {
    nodeEl.focus({ preventScroll: true });
    if (!this.selectedIds.has(node.id)) this.toggleSelect(node.id);
    else if (this.selectionSource === "linked") {
      this.selectionSource = "direct";
      this.applySelectionClasses();
    }
    this.openNodeContextMenu(event, node);
  }

  private openNodeContextMenu(event: MouseEvent, node: MindNode): void {
    const store = this.plugin.store;
    const nodes = this.selectedNodes();
    const ids = nodes.map(selected => selected.id);
    const card = node.cardId ? store.getCard(node.cardId) : undefined;
    const cards = nodes.flatMap(selected => {
      const entry = selected.cardId ? store.getCard(selected.cardId) : undefined;
      return entry ? [entry] : [];
    });
    const reason = cards.map(cardDeletionBlockReason).find(Boolean);
    const menu = new Menu();
    trackCardActionMenu(menu);
    const refresh = () => this.render();
    menu.addItem(item => item.setTitle("编辑卡片 / 批注").setDisabled(!card)
      .onClick(() => { if (card) openCardEditor(this.plugin, card.id, refresh); }));
    menu.addItem(item => item.setTitle("节点评论").onClick(() => this.editComments(node)));
    menu.addItem(item => item.setTitle("仅从脑图移除")
      .onClick(() => confirmNodeDeletion(store, ids, () => this.finishNodeDeletion(), "remove")));
    menu.addItem(item => item.setTitle("删除卡片（含脑图引用）").setDisabled(!cards.length || !!reason)
      .onClick(() => confirmNodeDeletion(store, ids, () => this.finishNodeDeletion(), "delete")));
    this.addParentNodeActions(menu, nodes);
    if (reason) menu.addItem(item => item.setTitle(reason).setIsLabel(true));
    for (const { action, label, run } of this.nodeToolbarActions(nodes.length > 1)) {
      if (["edit", "more", "close"].includes(action) || (action === "delete" && nodes.length === 1)) continue;
      const title = action === "link" ? "添加链接" : label;
      menu.addItem(item => item.setTitle(title).onClick(() => run(event)));
    }
    if (nodes.length === 1) this.addNodeCreationItems(menu, node);
    if (nodes.length === 1 && node.parentId) {
      const ref: EdgeRef = { kind: "structural", from: node.parentId, to: node.id };
      menu.addItem(item => item.setTitle("断开与父节点的连线").onClick(() => this.disconnectEdge(ref)));
    }
    menu.addItem(item => item.setTitle("分支样式…").onClick(() => this.openBranchStyle()));
    menu.addItem(item => item.setTitle("更多…").onClick(() => this.showSelectionMore(event)));
    menu.showAtPosition({ x: event.clientX, y: event.clientY });
  }

  private deleteSelectedNodes(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    confirmNodeDeletion(this.plugin.store, nodes.map(node => node.id), () => this.finishNodeDeletion());
  }

  private finishNodeDeletion(): void {
    this.clearSelection();
    this.render();
    this.scrollEl?.focus({ preventScroll: true });
  }

  private pickColor(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    const { bg, modal, close } = createModal("选择节点颜色");
    const row = el("div", { style: "display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px" });
    for (const [index, c] of CARD_COLORS.entries()) {
      const b = el("button", {
        style: `width:32px;height:32px;border-radius:50%;background:${c};border:2px solid var(--background-modifier-border)`,
        title: c,
      });
      b.addEventListener("click", () => {
        this.plugin.store.libraryTransaction("设置节点颜色", () => {
          for (const n of nodes) {
            if (n.cardId && this.plugin.store.getCard(n.cardId)) this.plugin.store.updateCard(n.cardId, { color: c, colorIndex: index });
            else this.plugin.store.updateNode(n.id, { color: c });
          }
        });
        this.plugin.refreshMindmap();
        this.render();
        close();
      });
      row.append(b);
    }
    const clearBtn = el("button", { class: "ms-btn", text: "清除颜色" });
    clearBtn.addEventListener("click", () => {
      this.plugin.store.libraryTransaction("清除节点颜色", () => {
        for (const n of nodes) {
          if (n.cardId && this.plugin.store.getCard(n.cardId)) this.plugin.store.updateCard(n.cardId, { color: undefined });
          else this.plugin.store.updateNode(n.id, { color: undefined });
        }
      });
      this.plugin.refreshMindmap();
      this.render();
      close();
    });
    modal.append(row, clearBtn);
    bg.append(modal);
  }

  private editTags(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    const allTags = Array.from(new Set(nodes.flatMap((n) => nodeContent(this.plugin.store, n).tags)));
    const { bg, modal, close } = createModal("编辑标签");
    const ta = el("textarea", {
      placeholder: "每行一个标签，或英文逗号分隔",
      style: "min-height:80px;width:100%;font-family:inherit",
    }) as HTMLTextAreaElement;
    ta.value = allTags.join(", ");
    const ok = el("button", { class: "ms-btn primary", text: "确定" });
    ok.addEventListener("click", () => {
      const tags = ta.value
        .split(/[\n,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      this.plugin.store.libraryTransaction("编辑节点标签", () => {
        for (const n of nodes) {
          if (n.cardId && this.plugin.store.getCard(n.cardId)) this.plugin.store.updateCard(n.cardId, { tags });
          else this.plugin.store.updateNode(n.id, { tags });
        }
      });
      this.plugin.refreshMindmap();
      this.render();
      close();
    });
    const cancel = el("button", { class: "ms-btn", text: "取消" });
    cancel.addEventListener("click", close);
    const actions = el("div", { class: "ms-modal-actions" });
    actions.append(cancel, ok);
    modal.append(ta, actions);
    bg.append(modal);
    setTimeout(() => ta.focus(), 0);
  }

  private addLink(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    if (nodes.length === 2) {
      this.connectSelectedNodes(nodes[0].id, nodes[1].id);
      this.render();
      this.plugin.refreshSidebar();
      new Notice("已添加关联线");
      return;
    }
    // 单选时进入连线模式
    this.toggleConnect();
  }

  private createSummary(): void {
    const nodes = this.selectedOrWarn();
    if (nodes.length < 2) {
      new Notice("请至少选中两个同级节点以创建概要");
      return;
    }
    const parentId = nodes[0].parentId;
    if (!nodes.every((n) => n.parentId === parentId)) {
      new Notice("概要只能为同一父节点下的兄弟节点创建");
      return;
    }
    openTextModal({
      title: "概要节点",
      placeholder: "输入概要内容",
      onOk: (v) => {
        if (!v.trim()) return;
        const summaryId = uid("node");
        const docPath = nodes[0].docPath;
        // 计算位置：位于选中节点上方居中
        const minX = Math.min(...nodes.map((n) => n.x));
        const maxX = Math.max(...nodes.map((n) => n.x + 220));
        const minY = Math.min(...nodes.map((n) => n.y));
        this.plugin.store.addNode({
          id: summaryId,
          parentId,
          title: v.trim(),
          docPath,
          canvasId: nodes[0].canvasId,
          order: Math.min(...nodes.map((node) => node.order ?? 0)),
          collapsed: false,
          x: (minX + maxX) / 2 - 80,
          y: Math.max(10, minY - 100),
        });
        nodes.forEach((node, index) => this.plugin.store.reparentNode(node.id, summaryId, index));
        this.clearSelection();
        this.selectSingle(summaryId);
        this.render();
      },
    });
  }

  private regroupNodes(): void {
    const nodes = this.selectedOrWarn();
    if (nodes.length < 2) {
      new Notice("请至少选中两个节点进行重组");
      return;
    }
    if (!nodes.every((node) => node.parentId === nodes[0].parentId)) {
      new Notice("请选中同级节点进行重组，以保留完整层级");
      return;
    }
    openTextModal({
      title: "重组：新建父节点",
      placeholder: "输入新父节点标题",
      onOk: (v) => {
        if (!v.trim()) return;
        const parentId = uid("node");
        const docPath = nodes[0].docPath;
        const minX = Math.min(...nodes.map((n) => n.x));
        const minY = Math.min(...nodes.map((n) => n.y));
        this.plugin.store.addNode({
          id: parentId,
          parentId: nodes[0].parentId,
          title: v.trim(),
          docPath,
          canvasId: nodes[0].canvasId,
          order: Math.min(...nodes.map((node) => node.order ?? 0)),
          collapsed: false,
          x: minX,
          y: Math.max(10, minY - 100),
        });
        nodes.forEach((node, index) => this.plugin.store.reparentNode(node.id, parentId, index));
        this.clearSelection();
        this.selectSingle(parentId);
        this.render();
      },
    });
  }

  private mergeNodes(nodes = this.selectedNodes()): void {
    if (nodes.length < 2) {
      new Notice("请选中至少两张卡片");
      return;
    }
    try {
      const keepId = this.plugin.store.mergeNodes(nodes.map((node) => node.id));
      if (!keepId) {
        new Notice("这些节点无法合并，请重新选择同一脑图内的节点");
        return;
      }
      this.clearSelection();
      this.selectSingle(keepId);
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
      this.render();
    } catch (error) { new Notice("无法合并：" + String(error)); }
  }

  private editComments(node = this.selectedOrWarn()[0]): void {
    const target = node && this.plugin.store.getNode(node.id);
    if (!target) return;
    const { bg, modal, close } = createModal("节点评论");
    const list = el("div", { style: "max-height:200px;overflow:auto;margin-bottom:10px" });
    const refresh = () => {
      clear(list);
      const comments = target.comments ?? [];
      if (!comments.length) {
        list.append(el("div", { text: "暂无评论", style: "color:var(--text-muted);padding:8px 0" }));
      } else {
        comments.forEach((c, i) => {
          const row = el("div", { style: "padding:6px 0;border-bottom:1px solid var(--background-modifier-border)" });
          row.append(el("div", { text: c, style: "white-space:pre-wrap" }));
          const del = el("button", { class: "ms-node-del", text: "删除", style: "margin-top:4px" });
          del.addEventListener("click", () => {
            const next = [...(target.comments ?? [])];
            next.splice(i, 1);
            this.plugin.store.updateNode(target.id, { comments: next.length ? next : undefined });
            refresh();
            this.render();
          });
          row.append(del);
          list.append(row);
        });
      }
    };
    refresh();
    const ta = el("textarea", {
      placeholder: "添加新评论…",
      style: "min-height:60px;width:100%;font-family:inherit",
    }) as HTMLTextAreaElement;
    const add = el("button", { class: "ms-btn primary", text: "添加" });
    add.addEventListener("click", () => {
      const text = ta.value.trim();
      if (!text) return;
      const next = [...(target.comments ?? []), text];
      this.plugin.store.updateNode(target.id, { comments: next });
      ta.value = "";
      refresh();
      this.render();
    });
    modal.append(list, ta, add);
    bg.append(modal);
  }

  private copyNodes(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    cardClipboard.fragment = this.plugin.store.copySubtree(nodes.map((n) => n.id));
    cardClipboard.mode = "clone";
    cardClipboard.cut = null;
    new Notice(`已复制 ${cardClipboard.fragment.nodes.length} 个节点，可切换脑图后粘贴`);
  }

  private cutNodes(): void {
    const nodes = this.selectedOrWarn();
    if (!nodes.length) return;
    cardClipboard.fragment = this.plugin.store.copySubtree(nodes.map((n) => n.id));
    cardClipboard.cut = {store:this.plugin.store,roots:nodes.map(node=>node.id),snapshot:JSON.stringify(cardClipboard.fragment)};
    new Notice(`已剪切 ${cardClipboard.fragment.nodes.length} 个节点；成功粘贴后移动原卡片`);
  }

  private pasteNodes(mode: "reference" | "clone"): void {
    if (!cardClipboard.fragment) {
      new Notice("剪贴板为空");
      return;
    }
    const ref = this.selectedNodes()[0];
    const parentId = ref?.id ?? null;
    let newIds:string[];
    const moving = !!cardClipboard.cut;
    try {
      if (cardClipboard.cut) {
        if (cardClipboard.cut.store !== this.plugin.store) throw new Error("请在同一资料库粘贴剪切卡片");
        if (JSON.stringify(this.plugin.store.copySubtree(cardClipboard.cut.roots)) !== cardClipboard.cut.snapshot) throw new Error("待剪切卡片已变化，请重新剪切");
        newIds = this.plugin.store.moveSubtrees(cardClipboard.cut.roots,{canvasId:this.currentCanvasId(),parentId,offset:{x:40,y:40}});
        cardClipboard.cut = null; cardClipboard.fragment = null;
      } else newIds = this.plugin.store.pasteSubtree(cardClipboard.fragment, {
        canvasId: this.currentCanvasId(), parentId, mode, offset: { x: 40, y: 40 },
      });
    } catch (error) { new Notice("粘贴失败："+String(error)); return; }
    this.clearSelection();
    newIds.forEach((id) => this.selectedIds.add(id));
    this.applySelectionClasses();
    this.render();
    new Notice(moving ? `已移动 ${newIds.length} 个剪切节点` : `已粘贴 ${newIds.length} 个${mode === "reference" ? "共享引用" : "独立克隆"}节点`);
  }
}
