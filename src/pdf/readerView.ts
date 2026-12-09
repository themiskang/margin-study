/**
 * [INPUT]: 依赖 PDF.js、PDF 大纲、Store 偏好、共享页面菜单、滚轮输入契约、批注与留白控制器。
 * [OUTPUT]: PDF 阅读器、框选状态订阅、独立目录、可配置滚轮缩放、宽度适配、页坐标与导出入口。视图状态同步非空 filePath 与宿主 file。
 * [POS]: 文档级队列限制页渲染并发，显式请求优先。双缓冲提交前保持底图与叠加层同步。文本层末尾屏障约束原生拖选。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readerWheelIntent, readerWheelPixels, scrollReaderVertically } from "../annot/readerInput";
import { applyReaderToolbarLayout, markReaderMenuGroup, subscribeReaderToolbarLayout, readerMenuAnchor } from "../annot/readerMenuGroups";
import { pdfImageRegions } from "./imageRegions";
import { orderTextColumns } from "./textColumns";
import { syncStandaloneWorkspaceActions } from "../documents/markdownQuickExcerpt";
import { recognizeImage,mergeOcrWords } from "../ocr/ocr";
import type { OcrWord } from "../ocr/ocr";
import { getOutline } from "./outline";
import type { DocumentOutlineItem, HandwritingPresetId, HandwritingPresetSpec } from "../types";
import { exportExtendCard } from "./extendExport";
import { ItemView, Notice, TFile, WorkspaceLeaf, setIcon, Menu, Platform } from "obsidian";
import type MarginStudyPlugin from "../main";
import type { HandwritingMode } from "../annot/penGeometry";
import type { ReaderEditHistoryState } from "../annot/baseController";
import { loadPdf, pdfjsLib } from "./pdfjs";
import { AnnotationController } from "./annotationLayer";
import { el, clear, hasBlockingHistoryOverlay } from "../utils/dom";
import { attachReaderSwipeGuard } from "../utils/swipeGuard";
import { createModal } from "../utils/modal";
import type { Annotation, DocMeta, PdfRect, PdfCrop, PdfPageEdits, PdfExtendMode, PdfExtendNote, Stroke } from "../types";
import { EditedPdfDocument, originalPdfPages, remapEditedPdfMetadata, validatePdfPageEdits, mapEditedPdfAnnotation } from "./editedDocument";
import { uid } from "../utils/id";
import { imagePagesPdf } from "./imagePages";
import { openPdfPageEditor } from "./pageEditor";
import { buildEditedPdf } from "./editedPdfExport";
import type { EditedPdfExportOptions } from "./editedPdfExport";
import { buildEditedPdfLongImage } from "./pdfLongImage";
import type { LongImageOptions, LongImageResult } from "./pdfLongImage";
import { openPdfExport } from "./pdfExportUi";
import { croppedPageViewport, fullPageCrop, readPageCrop, projectPagePoint } from "./pageCrop";
import { ExtendNotes, extendProjection } from "./extendNotes";
import { regionFoldBands, foldCoordinates, renderRegionFolds } from "./regionFolds";
import { extendDisplayPages, renderExtendThumbnail } from "./extendNavigation";
import { openPageCropEditor } from "./cropEditor";
import { clientRectToPdfRect, legacyRectToCssRect, pdfRectToCssRect, pdfRectsIntersect, unionCssRects } from "../anchors/pdfGeometry";
import type { CssRect, PdfViewport } from "../anchors/pdfGeometry";
import { NavigationHistory } from "../anchors/navigationHistory";
import { ReadingSpeechControls } from "../audio/speechControls";
import type { SpeechSection } from "../audio/speech";
import { readNotebookMetadata } from "../documents/notebookFormat";
import type { NotebookMetadata, NotebookStyle } from "../documents/notebookFormat";
import { renderNotebookControls, updateNotebook } from "../documents/notebook";
import { notebookMeta, updateNotebookMeta } from "../annot/documentNotebooks";
import { PageCollectionDocument, openPageCollectionDocument, openPageReorganization, collectionPageIndex, mapCollectionAnnotation } from "../documents/pageCollection";
import type { PageReferenceInput, PageReference } from "../documents/pageCollection";

export const VIEW_TYPE_READER = "margin-study-reader";

interface PageRecord {
  wrapper: HTMLElement;
  canvas: HTMLCanvasElement;
  textLayer: HTMLElement;
  annLayer: HTMLElement;
  handlesLayer: HTMLElement;
  imageRects?: import("../types").PdfRect[];
  textLayoutKey?: string;
  renderedScale: number;
  renderedWidth?: number;
  renderedHeight?: number;
  renderTask: any | null;
  textTask: any | null;
  cancelPendingRenderIO?: () => void;
  renderPromise: Promise<void> | null;
  renderingScale: number | null;
  revision: number;
  lastUsed: number;
  viewport: PdfViewport | null;
  baseViewport: any | null;
}

interface PageRenderRequest {
  loadRevision: number;
  explicit: boolean;
  promise: Promise<void>;
  resolve: () => void;
}

interface PdfReadingLocation { page: number; pageOffset: number; left: number; }
interface PdfScrollGeometry { viewport: DOMRect; rowOrigin: number; }
type PdfLayout = "single" | "spread";
type PdfWidthFit = "initial" | "width";
interface PdfViewRestore { path: string; fitMode?: PdfWidthFit; scale?: number; layout?: PdfLayout; continuous?: boolean; position?: PdfReadingLocation; referenceId?: string; pdfPageId?: string; }
function restoredScale(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) && value >= 0.3 && value <= 4 ? Number(value.toFixed(3)) : undefined; }

const PDF_INITIAL_MAX_SCALE = 1.5;
const PDF_MIN_FIT_VIEWPORT_WIDTH = 32;
const PDF_MIN_SCALE = 0.3;
const PDF_MAX_SCALE = 4;
const WHEEL_ZOOM_SETTLE_MS = 130;
const MAX_CONCURRENT_PAGE_RENDERS = 2;
const FOLDED_PAGE_HEIGHT = 34; // styles-base.css 的折叠页高度
const EXTEND_MARGIN_WIDTH_RATIO = .4;
const PAGE_SCALE_CONTAINERS = ":scope > .ms-extend-layer, :scope > .ms-ink-masks";
const PAGE_SCALE_ITEMS = ":scope > .ms-margin-notes > :is(.ms-margin-number, .ms-margin-footnote), :scope > .ms-region-fold";

type ZoomAnchor = { page: number; u: number; v: number };
type ZoomPreviewRow = { el: HTMLElement; left: number; top: number };
type ZoomRowSize = { widths: number[]; height: number; folded: boolean };
type ZoomRowOffset = { height: number; folded: number; rows: number };
interface ZoomBoundsSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
  padding: { left: number; right: number; top: number; bottom: number };
  gap: number;
  scale: number;
  pages: Map<number, DOMRect>;
  rows: Map<number, { size: ZoomRowSize; before: ZoomRowOffset }>;
  total: ZoomRowOffset;
  widestRow: ZoomRowSize;
  lastRow: ZoomRowSize;
  margin: number;
  canClamp: boolean;
}
interface WheelZoomState {
  scale: number;
  x: number;
  y: number;
  originX: number;
  originY: number;
  dx: number;
  dy: number;
  anchor: ZoomAnchor;
  bounds: ZoomBoundsSnapshot;
  rows: Map<HTMLElement, ZoomPreviewRow>;
  observedDuringPreview: Set<HTMLElement>;
  timer: number;
  frame: number;
}

// 硬内存预算（每像素 4 字节 RGBA）：同时约束在屏缓存 + 活跃离屏双缓冲总峰值
const DESKTOP_MAX_CACHED_PAGES = 4;
const MOBILE_MAX_CACHED_PAGES = 3;
const DESKTOP_HARD_TOTAL_PIXELS = 16_000_000; // 64 MB 总硬上限
const MOBILE_HARD_TOTAL_PIXELS = 4_000_000;   // 16 MB 移动低清总硬上限
const DESKTOP_MAX_PAGE_PIXELS = 8_000_000;    // 32 MB 单页画布硬上限（单页双缓冲峰值 <= 64 MB）
const MOBILE_MAX_PAGE_PIXELS = 2_000_000;     // 8 MB 移动低清单页硬上限（单页双缓冲峰值 <= 16 MB）
const MAX_PAGE_PIXELS = DESKTOP_MAX_PAGE_PIXELS;
const MIN_DEGRADED_DPR = 0.25;
const MIN_DOUBLE_BUFFER_DPR = 0.05; // 仅作放弃双缓冲阈值，绝不强制抬高突破硬预算
const PLACEHOLDER_SHRINK_THRESHOLD_PIXELS = 262_144; // 1 MB 以上旧画布在极端压力下可同步降采样占位
const MAX_TEXT_CONTENT_CACHE_PAGES = 16; // 页级 TextContent LRU 缓存上限，防止超大 PDF 无限增长

export class ReaderView extends ItemView {
  plugin: MarginStudyPlugin;
  private filePath: string | null = null;
  private loadedPath: string | null = null;
  private loadRevision = 0;
  private renderLoadRevision = 0;
  private queuedPageRenders = new Map<number, PageRenderRequest>();
  private activePageRenders = new Map<number, PageRenderRequest>();
  private loadAbort: AbortController | null = null;
  private pendingLoad: { path: string; promise: Promise<void> } | null = null;
  private searchRevision = 0;
  private thumbTasks = new Set<any>();
  private doc: any = null;
  private scale = 1.4;
  private widthFit: { mode: PdfWidthFit; viewportWidth: number } | null = null;
  private fitRevision = 0;
  private activeOffscreenCanvases = new Map<number, Set<HTMLCanvasElement>>();
  private activeTempCanvases = new Set<HTMLCanvasElement>();
  private pendingUpgradePages = new Map<number, number>();
  private idleUpgradeTimer: number | null = null;
  private idleUpgradeRunning = false;
  private peakTotalPixels = 0;
  private lastRenderBudget = new Map<number, {
    dpr: number;
    targetDpr: number;
    compositePeakArea: number;
    degraded: boolean;
    downsampledPlaceholder: boolean;
    skippedDoubleBuffer: boolean;
    allocationFailed: boolean;
    allocatedPixels: number;
    hardBudgetPixels: number;
  }>();
  private fitPending = 0;
  private pages = new Map<number, PageRecord>();
  private pageSizes = new Map<number, { w: number; h: number }>();
  private originalPageSizes = new Map<number, { w: number; h: number }>();
  private crop: PdfCrop = { ...fullPageCrop };
  private cropRevision = 0;
  private cropEditorRevision = 0;
  private closeCropEditor: (() => void) | null = null;
  private stopCropSync: (() => void) | null = null;
  private applyingCrop = false;
  private applyingPageEdits = false;
  private exportingPdf = false;
  private closePdfExport: (() => void) | null = null;
  private syncingPageEdits = false;
  private closePageEditor: (() => void) | null = null;
  private extendBtn: HTMLButtonElement | null = null;
  private closeExtendPopover: (() => void) | null = null;
  private syncExtendPopover: (() => void) | null = null;
  private pageChangeListeners = new Set<() => void>();
  private currentPageListeners = new Set<() => void>();
  private readingStateListeners = new Set<() => void>();
  private observer: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  // 书页折叠 / 书签（MN4 风格）
  private folded = new Set<number>();
  private bookmarked = new Set<number>();
  private thumbPanel: HTMLElement | null = null;
  private tocEl: HTMLElement | null = null;
  private tocButton: HTMLButtonElement | null = null;
  private scrollEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private pageInfoEl!: HTMLElement;
  private scaleEl!: HTMLElement;
  private annController!: AnnotationController;
  private currentPage = 1;
  private visiblePages = new Set<number>();
  // 文档内搜索（体验增强 N）
  private pageTextCache = new Map<number, string>();
  private pageTextContentCache = new Map<number, any>();
  private pageTextColumnCache = new Map<number, { key: string; order: ReturnType<typeof orderTextColumns> }>();
  private recognizedPages = new Map<number, OcrWord[]>();
  private ocrRequest = 0;
  private searchTerm = "";
  private searchHits: { page: number; start: number; end: number }[] = [];
  private searchIdx = 0;
  private searchBoxEl: HTMLElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private searchCountEl: HTMLElement | null = null;
  private searchDebounce: number | null = null;
  private destroyed = false;
  private navigationRevision = 0;
  private navigationPage: number | null = null;
  private notebookSyncPending: Promise<void> = Promise.resolve();
  private navListenerAbort: AbortController | null = null;
  private activeTextBoundary: HTMLElement | null = null;
  private touchNavStart: { x: number; y: number } | null = null;
  private touchPointerStart: { id: number; x: number; y: number } | null = null;
  // A restored last page can be visible below an earlier page when scrolling is
  // clamped at the document end. Keep its identity until the viewport moves.
  private locationAnchor: {page:number;top:number;left:number;width:number;height:number;location:PdfReadingLocation} | null = null;
  private navigationHistory = new NavigationHistory<PdfReadingLocation>((first, second) =>
    first.page === second.page && Math.abs(first.pageOffset - second.pageOffset) < 0.002 && Math.abs(first.left - second.left) < 2);
  private historyBackEl: HTMLButtonElement | null = null;
  private historyForwardEl: HTMLButtonElement | null = null;
  private recallCoverAll = true;
  private recallScopeEl: HTMLButtonElement | null = null;
  private layout: PdfLayout = "single";
  private continuous = true;
  private pageRows = new Map<number, HTMLElement>();
  private restoredState: PdfViewRestore | null = null;
  private lastLocation: PdfReadingLocation = { page: 1, pageOffset: 0, left: 0 };
  private pendingLocation: PdfReadingLocation | null = null;
  private positionObserver: ResizeObserver | null = null;
  private layoutSelect: HTMLSelectElement | null = null;
  private continuousSelect: HTMLSelectElement | null = null;
  private pageTotalEl: HTMLElement | null = null;
  private prevPageEl: HTMLButtonElement | null = null;
  private nextPageEl: HTMLButtonElement | null = null;
  private savePositionTimer: number | null = null;
  private scrollSyncFrame = 0;
  private committedZoomScroll: { top: number; left: number } | null = null;
  private extendScrollTail: { px: number; active: boolean } | null = null;
  private speech: ReadingSpeechControls | null = null;
  private notebook: NotebookMetadata | null = null;
  private notebookTools: HTMLElement | null = null;
  private workspaceChrome = false;
  private stopMenuLayoutSync?: () => void;
  private extendNotes = new ExtendNotes(this);
  private pinchPointers = new Map<number, { x: number; y: number }>();
  private pinchState: {
    startDistance: number;
    startCenter: { x: number; y: number };
    lastCenter: { x: number; y: number };
    startScale: number;
    currentScale: number;
    anchor: ZoomAnchor;
    bounds: ZoomBoundsSnapshot;
    rows: ZoomPreviewRow[];
  } | null = null;
  private pinchFrame = 0;
  private pinchSettling = false;
  private wheelZoomState: WheelZoomState | null = null;
  private disposeSwipeGuard: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: MarginStudyPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_READER;
  }
  getDisplayText(): string {
    return this.filePath ? `📖 ${this.filePath.split("/").pop()}` : "MarginStudy 阅读器";
  }
  getIcon(): string {
    return "book-open";
  }

  /** The workspace owns the common top bar; the original controls remain callable. */
  getReaderToolbar(): HTMLElement { return this.toolbarEl; }
  getHandwritingOnTop(): boolean {
    return !!this.loadedPath && this.plugin.store.getDocMeta(this.loadedPath).handwritingOnTop === true;
  }
  setHandwritingOnTop(enabled: boolean): void {
    if (!this.loadedPath) return;
    this.plugin.store.updateDocMeta(this.loadedPath, { handwritingOnTop: enabled });
    this.syncPdfDisplay();
  }
  getBlankBackground(): boolean {
    return !!this.loadedPath && this.plugin.store.getDocMeta(this.loadedPath).blankBackground === true;
  }
  setBlankBackground(enabled: boolean): void {
    if (!this.loadedPath) return;
    this.plugin.store.updateDocMeta(this.loadedPath, { blankBackground: enabled });
    this.syncPdfDisplay();
  }
  private syncPdfDisplay(): void {
    const handwritingOnTop = this.getHandwritingOnTop();
    const blankBackground = this.getBlankBackground();
    this.scrollEl?.classList.toggle("ms-handwriting-on-top", handwritingOnTop);
    this.scrollEl?.classList.toggle("ms-blank-bg", blankBackground);
    for (const rec of this.pages.values()) rec.wrapper.classList.toggle("ms-blank-bg", blankBackground);
    if (this.extendBtn) {
      const supported = !!this.getPdfPageEdits();
      this.extendBtn.disabled = !supported;
      this.extendBtn.classList.toggle("is-active", supported && (this.getExtendMode() !== "normal" || this.getMarginCommentArea()));
    }
    this.syncExtendPopover?.();
  }
  private toggleExtendPopover(): void {
    if (this.closeExtendPopover) { this.closeExtendPopover(); return; }
    const control = this.extendBtn, path = this.loadedPath, notebook = this.getDocumentNotebookId();
    if (!control || !path || !this.getPdfPageEdits()) return;
    const anchor = readerMenuAnchor(control);
    const current = () => !this.destroyed && this.loadedPath === path && this.getDocumentNotebookId() === notebook && !!this.getPdfPageEdits();
    const popover = el("div", { class: "ms-reader-extend-popover", role: "dialog", "aria-label": "留白设置", "data-ms-reader-extend-popover": "" });
    const title = el("div", { class: "ms-reader-extend-title", text: "留白 / 页边设置" });
    const modes = el("div", { class: "ms-reader-extend-modes", role: "group", "aria-label": "留白" });
    const modeButtons: { mode: PdfExtendMode; button: HTMLButtonElement }[] = [];
    for (const [mode, label] of [["normal", "Normal"], ["margin", "Margin"], ["collapse", "Collapse"]] as const) {
      const button = el("button", { type: "button", text: label, "aria-label": label, "data-ms-extend-mode": mode, "aria-pressed": String(this.getExtendMode() === mode) }) as HTMLButtonElement;
      button.addEventListener("click", async () => {
        if (!current()) return;
        setBusy(true);
        try { await this.setExtendMode(mode); }
        catch (error) { if (current()) new Notice("切换留白失败：" + String(error)); }
        finally { setBusy(false); sync(); }
      });
      modeButtons.push({ mode, button });
      modes.append(button);
    }
    const marginBtn = el("button", { type: "button", class: "ms-reader-extend-check", role: "menuitemcheckbox", "aria-label": "Margin Comment Area", "data-ms-margin-comment-area": "", "aria-checked": String(this.getMarginCommentArea()) }) as HTMLButtonElement;
    const marginCheck = el("span", { class: "ms-reader-extend-mark", "aria-hidden": "true" });
    marginBtn.append(el("span", { text: "Margin Comment Area" }), marginCheck);
    marginBtn.addEventListener("click", async () => {
      if (!current()) return;
      setBusy(true);
      try { await this.setMarginCommentArea(!this.getMarginCommentArea()); }
      catch (error) { if (current()) new Notice("切换页边批注区失败：" + String(error)); }
      finally { setBusy(false); sync(); }
    });
    const addBtn = el("button", { type: "button", class: "ms-reader-extend-add", text: "添加留白", "aria-label": "添加留白", "data-ms-reader-extend-add": "" }) as HTMLButtonElement;
    addBtn.addEventListener("click", () => { close(); if (current()) this.beginExtend(); });
    popover.append(title, modes, marginBtn, addBtn);
    document.body.append(popover);

    const setBusy = (busy: boolean) => {
      for (const item of modeButtons) item.button.disabled = busy || !current();
      marginBtn.disabled = busy || !current();
      addBtn.disabled = busy || !current();
    };
    const sync = () => {
      if (!current()) { close(); return; }
      const mode = this.getExtendMode(), margin = this.getMarginCommentArea();
      for (const item of modeButtons) item.button.setAttribute("aria-pressed", String(mode === item.mode));
      marginBtn.setAttribute("aria-checked", String(margin));
      marginCheck.textContent = margin ? "✓" : "";
    };
    const place = () => {
      const bounds = anchor.getBoundingClientRect();
      const width = popover.offsetWidth || 236, height = popover.offsetHeight || 132;
      const left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8));
      const top = Math.max(8, Math.min(bounds.bottom + 6, window.innerHeight - height - 8));
      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (popover.contains(target) || anchor.contains(target))) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); anchor.focus(); }
    };
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.closeExtendPopover = null;
      this.syncExtendPopover = null;
      control.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", place);
      popover.remove();
    };
    this.closeExtendPopover = close;
    this.syncExtendPopover = sync;
    control.setAttribute("aria-expanded", "true");
    sync();
    place();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", place);
  }
  private openPdfDisplayMenu(anchor: HTMLElement): void {
    const path = this.loadedPath;
    const menu = new Menu();
    menu.addItem(item => item.setTitle("Blank Background").setChecked(this.getBlankBackground())
      .setDisabled(!path).onClick(() => {
        if (path && path === this.loadedPath) this.setBlankBackground(!this.getBlankBackground());
      }));
    menu.addItem(item => item.setTitle("Handwriting on Top").setChecked(this.getHandwritingOnTop())
      .setDisabled(!path).onClick(() => {
        if (path && path === this.loadedPath) this.setHandwritingOnTop(!this.getHandwritingOnTop());
      }));
    const bounds = readerMenuAnchor(anchor).getBoundingClientRect();
    menu.showAtPosition({ x: bounds.left, y: bounds.bottom });
  }
  setWorkspaceChrome(enabled: boolean): void {
    this.workspaceChrome = enabled;
    syncStandaloneWorkspaceActions(this.toolbarEl, this.plugin, () => this.getFilePath(), !this.workspaceChrome);
    this.refreshMenuLayout();
    const root = this.containerEl.children[1] as HTMLElement | undefined;
    root?.classList.toggle("ms-reader-native-chrome", enabled);
    if (this.tocButton) this.tocButton.hidden = enabled;
    if (enabled) this.setTocOpen(false);
    if (this.searchBoxEl && root) {
      this.searchBoxEl.classList.toggle("ms-native-reader-search", enabled);
      (enabled ? root : this.toolbarEl).append(this.searchBoxEl);
    }
  }
  openHandwritingSettings(anchor?: HTMLElement): void { this.annController.openHandwritingSettings(anchor); }
  getContinuousExcerpt(): {active:boolean;count:number} { return this.annController.getContinuousExcerpt(); }
  setContinuousExcerpt(on:boolean): void { this.annController.setContinuousExcerpt(on); }
  setContinuousExcerptPen(key:string):void { this.annController.setContinuousExcerptPen(key); }
  continueExcerptInCard(cardId:string):boolean { return this.annController.continueExcerptInCard(cardId); }
  setContinuousExcerptListener(listener:(()=>void)|null):void { this.annController.setContinuousExcerptListener(listener); }
  getTitleLinksEnabled(): boolean { return this.annController.getTitleLinksEnabled(); }
  setTitleLinksEnabled(on: boolean): void { this.annController.setTitleLinksEnabled(on); }
  getRecallMode(): boolean { return !!(this.containerEl.children[1] as HTMLElement | undefined)?.classList.contains("ms-recall"); }
  setRecallMode(on: boolean): void { this.annController.setRecallMode(on); }
  clearRecallReveals(): void { this.annController.clearRecallReveals(); }
  getRecallCoverAll(): boolean { return this.recallCoverAll; }
  setRecallCoverAll(on: boolean): void { this.recallCoverAll = on; this.annController.setRecallCoverAll(on); this.syncRecallScopeButton(); }
  getRecallHierarchy(): number { return this.annController.getRecallHierarchy(); }
  setRecallHierarchy(level: number): void { this.annController.setRecallHierarchy(level); }
  getRecallAiHint(): boolean { return this.annController.getRecallAiHint(); }
  setRecallAiHint(on: boolean): void { this.annController.setRecallAiHint(on); }
  getRecallHintLanguage(): "auto" | "zh" | "en" { return this.annController.getRecallHintLanguage(); }
  setRecallHintLanguage(language: "auto" | "zh" | "en"): void { this.annController.setRecallHintLanguage(language); }
  setRecallHintProvider(provider?: (request: import("../types").RecallHintRequest) => Promise<import("../types").RecallHintResult>): void { this.annController.setRecallHintProvider(provider); }
  getRecallSetting(key: import("../types").RecallOptionKey): boolean { return this.annController.getRecallSetting(key); }
  setRecallSetting(key: import("../types").RecallOptionKey, on: boolean): void { this.annController.setRecallSetting(key, on); }
  getHandwritingColor(): string { return this.annController.getInkColor(); }
  getHandwritingMode(): HandwritingMode { return this.annController.getHandwritingMode(); }
  getActiveHandwritingPreset(): HandwritingPresetId { return this.annController.getActiveHandwritingPreset(); }
  refreshSceneSettings(): void { this.annController.refreshSceneSettings();const tools=this.toolbarEl?.querySelector<HTMLElement>(".ms-tb-ann");if(tools)this.annController.buildToolbar(tools); this.refreshMenuLayout(); }
  getHandwritingPreset(): HandwritingPresetSpec { return this.annController.getHandwritingPreset(); }
  openHandwritingPresets(anchor?: HTMLElement): void { this.annController.openHandwritingPresets(anchor); }
  setActiveHandwritingPreset(preset: HandwritingPresetId): void { this.annController.setActiveHandwritingPreset(preset); }
  getBlockSelectionMode():boolean { return this.annController.getBlockSelectionMode(); }
  setBlockSelectionMode(on:boolean):void { this.annController.setBlockSelectionMode(on); }
  setAutomaticTextExcerpt(on:boolean):void { this.annController.setAutomaticTextExcerpt(on); }
  setRegionMode(on:boolean):void { this.annController.setRegionMode(on); }
  getRegionMode(): boolean { return this.annController.getRegionMode(); }
  getAnnotationController(): AnnotationController | undefined { return this.annController; }
  subscribeRegionModeChange(listener: (on: boolean) => void): () => void { return this.annController.subscribeRegionModeChange(listener); }
  setHandwritingMode(mode: HandwritingMode): void { this.annController.setHandwritingMode(mode); }
  subscribeHandwritingModeChange(listener: (mode: HandwritingMode) => void): () => void { return this.annController.subscribeHandwritingModeChange(listener); }
  getHandwritingSyncPreference(): boolean { return this.annController.getHandwritingSyncPreference(); }
  setHandwritingSyncAvailable(available: boolean): void { this.annController.setHandwritingSyncAvailable(available); }
  setHandwritingSyncPreference(enabled: boolean): void { this.annController.setHandwritingSyncPreference(enabled); }
  subscribeHandwritingSyncPreference(listener: (enabled: boolean) => void): () => void { return this.annController.subscribeHandwritingSyncPreference(listener); }
  openDocumentNotebooks(): void { if(this.extendNotes.hasEditor())void this.finishExtendEditing().then(()=>this.annController.openDocumentNotebooks());else this.annController.openDocumentNotebooks(); }
  async selectDocumentNotebook(id: string): Promise<void> { await this.finishExtendEditing(); this.annController.selectDocumentNotebook(id); await this.extendNotes.sync(); }
  createDocumentNotebook(name: string): boolean { return this.annController.createDocumentNotebook(name); }
  getDocumentNotebookId(): string { return this.annController.getDocumentNotebookId(); }
  beginTextAnnotation(): void { this.annController.beginTextAnnotation(); }
  placeExtendText(event: MouseEvent): boolean { return this.extendNotes.placeText(event); }
  insertImageAnnotation(file: File): Promise<void> { return this.annController.insertImageAnnotation(file); }
  setOverlayBindToInkLayer(id: string, bound: boolean): void { this.annController.setOverlayBindToInkLayer(id, bound); }
  bindInkToHost(penId: string, hostId?: string): boolean { return this.annController.bindInkToHost(penId, hostId); }
  reorderInkLayers(order: string[]): void { this.annController.reorderInkLayers(order); }
  moveInkLayer(id: string, offset: number): void { this.annController.moveInkLayer(id, offset); }
  undoOverlayChange(): void { this.annController.undoOverlayChange(); }
  redoOverlayChange(): void { this.annController.redoOverlayChange(); }
  getEditHistoryState(): ReaderEditHistoryState { return this.annController.getEditHistoryState(); }
  undoLastEdit(): void | Promise<void> { return this.extendNotes.hasEditor() ? this.finishExtendEditing().then(() => this.annController.undoLastEdit()) : this.annController.undoLastEdit(); }
  redoLastEdit(): void | Promise<void> { return this.extendNotes.hasEditor() ? this.finishExtendEditing().then(() => this.annController.redoLastEdit()) : this.annController.redoLastEdit(); }
  private onStandaloneHistoryKey = (event: KeyboardEvent): void => {
    if (this.destroyed || this.workspaceChrome || event.defaultPrevented) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    const root = this.containerEl.children[1] as HTMLElement | undefined;
    if (root?.closest(".ms-study-workspace") || this.containerEl.closest(".ms-study-workspace")) return;
    const target = event.target;
    if (target instanceof Element && target.closest("input,textarea,[contenteditable=true]")) return;
    const active = document.activeElement;
    if (active instanceof Element && active.closest("input,textarea,[contenteditable=true]")) return;
    if (event.currentTarget === window && this.app.workspace.activeLeaf !== this.leaf && !(target instanceof Node && this.containerEl.contains(target))) return;
    if (hasBlockingHistoryOverlay(document)) { event.preventDefault(); return; }
    event.preventDefault();
    void (event.shiftKey ? this.redoLastEdit() : this.undoLastEdit());
  };
  subscribeEditHistory(listener: (state: ReaderEditHistoryState) => void): () => void { return this.annController.subscribeEditHistory(listener); }
  beginExtend(): void { if (this.getPdfPageEdits()) this.extendNotes.begin(); }
  stopExtend(): void { this.extendNotes.stop(); }
  getExtendMode(): PdfExtendMode { return this.extendNotes.mode(); }
  getMarginCommentArea(): boolean { return this.extendNotes.marginVisible(); }
  setMarginCommentArea(visible: boolean): Promise<void> { return this.extendNotes.setMarginVisible(visible); }
  getPageBaseSize(page:number):{width:number;height:number} {
    const original=this.originalPageSizes.get(page),base=this.getPageRecord(page)?.baseViewport;
    if(base)return{width:base.width/this.scale,height:base.height/this.scale};
    const rotated=this.getPdfPageRotation(page)%180!==0,w=(original?.w??600)*(this.crop.right-this.crop.left),h=(original?.h??800)*(this.crop.bottom-this.crop.top);
    return{width:rotated?h:w,height:rotated?w:h};
  }
  getExtendGaps(page:number,base:{width:number;height:number}) { return this.extendNotes.gaps(page,base,1); }
  getDisplayPages() { return extendDisplayPages(this); }
  getCurrentDisplayPage():number {
    return this.currentDisplayPage(this.getDisplayPages());
  }
  private currentDisplayPage(all: ReturnType<ReaderView["getDisplayPages"]>):number {
    if(this.doc&&all.length===this.doc.numPages)return this.currentPage;
    const location=this.captureLocation(),entries=all.filter(entry=>entry.page===location.page),height=this.pageSizes.get(location.page)?.h??1,y=Math.max(0,location.pageOffset*height);
    return [...entries].reverse().find(entry=>entry.top<=y+1)?.number??entries[0]?.number??1;
  }
  async gotoDisplayPage(number:number):Promise<void>{
    const entry=this.getDisplayPages().find(entry=>entry.number===number);if(!entry)return;
    await this.navigateToReference(entry.page,[]);const rec=this.getPageRecord(entry.page);if(!rec)return;
    const bounds=rec.wrapper.getBoundingClientRect(),scroll=this.scrollEl.getBoundingClientRect();this.scrollEl.scrollTop+=bounds.top-scroll.top+entry.top*this.scale;
    this.onScroll();this.syncDisplayPageControls();
  }
  renderDisplayThumbnail(number:number,canvas:HTMLCanvasElement):Promise<void>{return renderExtendThumbnail(this,number,canvas);}
  getExtendNotes(): PdfExtendNote[] { return this.extendNotes.notes(); }

  /** 页内翻译：AI 生成译文后作为可编辑文字框插入当前页；一次历史，撤销只移除本次译文。 */
  async translateSelectionIntoPage(input: { text: string; language: string; sourceAnnId?: string; signal?: AbortSignal }): Promise<{ noteId: string; boxId: string }> {
    if (!this.getPdfPageEdits()) throw new Error("页内翻译只支持 PDF 文档");
    const page = this.getCurrentPage(), path = this.getFilePath();
    const { translateSelection } = await import("../ai/translate");
    const result = await translateSelection(this.plugin, { text: input.text, language: input.language, signal: input.signal });
    if (this.destroyed || this.getFilePath() !== path) throw new Error("文档已切换，译文未写入");
    const current = this.getCurrentPage();
    const target = page === current ? page : current;
    return this.extendNotes.addTranslation(target, { x: .06, y: .06, w: .88, h: .18 }, result.text, {
      sourceText: input.text.trim(), language: input.language.trim(), service: result.service, model: result.model,
      sourceAnnId: input.sourceAnnId, createdAt: new Date().toISOString(),
    });
  }
  setExtendMode(mode: PdfExtendMode): Promise<void> { return this.extendNotes.setMode(mode); }
  createExtend(page: number, anchor: { x: number; y: number }): Promise<string> { return this.extendNotes.create(page, anchor); }
  createLinkedExtend(page: number, anchor: {x:number;y:number}, sourceAnnId: string): Promise<string> { return this.extendNotes.create(page, anchor, sourceAnnId); }
  extendAnnotation(id: string): Promise<void> { return this.annController.extendAnnotation(id); }
  hasExtendSource(id: string): boolean { return this.annController.hasExtendSource(id); }
  addExtendSourceToMindmap(id: string): void { this.annController.addExtendSourceToMindmap(id); }
  ensureExtendSourceCard(id: string) { return this.annController.ensureExtendSourceCard(id); }
  createRegionExtend(page: number, rect: DOMRect): Promise<void> { return this.annController.createRegionExtend(page,rect); }
  updateExtend(id: string, patch: Partial<Pick<PdfExtendNote, "anchor" | "height" | "text" | "runs" | "collapsed" | "ink" | "color" | "tags" | "images">>): Promise<void> { return this.extendNotes.update(id, patch); }
  removeExtend(id: string): Promise<void> { return this.extendNotes.remove(id); }
  exportExtendCard(id: string, format: "pdf"|"png"): Promise<Uint8Array> { return exportExtendCard(this,id,format); }
  addExtendToMindmap(id: string): Promise<void> { return this.extendNotes.addToMindmap(id); }
  finishExtendEditing(): Promise<void> { return this.extendNotes.finish(); }
  insertExtendImages(id: string, files: File[], signal?: AbortSignal): Promise<void> { return this.extendNotes.insertImages(id,files,signal); }
  recordExtendEdit(label: string, apply: (redo: boolean) => Promise<void>): void { this.annController.recordDocumentEdit(label, apply); }
  async foldSelection(parts: {page:number;rects:PdfRect[]}[]): Promise<void> {
    const path = this.loadedPath; if (!path || this.filePath !== path) return;
    const before = structuredClone(notebookMeta(this.plugin.store.getDocMeta(path)).pdfRegionFolds);
    const added = parts.flatMap(part => {
      const pageId = this.getPdfPageId(part.page);
      return pageId && part.rects.length ? [{id:uid("fold"),pageId,rects:structuredClone(part.rects)}] : [];
    });
    if (!added.length) return;
    await this.commitRegionFolds(before, [...(before ?? []),...added], "折叠选区");
  }
  async expandRegionFolds(ids: string[]): Promise<void> {
    const path = this.loadedPath; if (!path) return;
    const before = structuredClone(notebookMeta(this.plugin.store.getDocMeta(path)).pdfRegionFolds);
    if (!before?.some(item => ids.includes(item.id))) return;
    const next = before.filter(item => !ids.includes(item.id));
    await this.commitRegionFolds(before,next.length ? next : undefined,"展开折叠区域");
  }
  private async commitRegionFolds(before:DocMeta["pdfRegionFolds"], next:DocMeta["pdfRegionFolds"], label:string):Promise<void> {
    const path=this.loadedPath,notebook=this.getDocumentNotebookId(); if(!path)return;
    const apply=async(value:DocMeta["pdfRegionFolds"],expected:DocMeta["pdfRegionFolds"])=>{
      if(this.destroyed||this.loadedPath!==path||this.filePath!==path||this.getDocumentNotebookId()!==notebook) return;
      if(JSON.stringify(notebookMeta(this.plugin.store.getDocMeta(path),notebook).pdfRegionFolds)!==JSON.stringify(expected)) throw new Error("折叠区域已变化，请重新操作");
      updateNotebookMeta(this.plugin,path,{pdfRegionFolds:structuredClone(value)},notebook);await this.extendNotes.sync();
    };
    const task=apply(next,before);this.recordExtendEdit(label,redo=>apply(redo?next:before,redo?before:next));await task;
  }
  projectAnnotationPoint<T extends {x:number;y:number}>(page: number, point: T, inverse = false): T { return this.extendNotes.projectPoint(page, point, inverse); }
  projectAnnotationInk(page: number, strokes: Stroke[][], inverse = false): Stroke[][] { return this.extendNotes.projectInk(page, strokes, inverse); }
  async refreshExtendLayout(): Promise<void> {
    if (!this.doc || !this.loadedPath || this.destroyed || !this.pages.size) return;
    const path = this.loadedPath, revision = this.loadRevision, location = this.captureLocation(), mode = this.getHandwritingMode();
    this.setHandwritingMode("off");
    for (const [page, rec] of this.pages) {
      const base = rec.baseViewport, original = this.originalPageSizes.get(page);
      const rotated = this.getPdfPageRotation(page) % 180 !== 0;
      const rawW = (original?.w ?? 600) * (this.crop.right - this.crop.left), rawH = (original?.h ?? 800) * (this.crop.bottom - this.crop.top);
      const width = base?.width ?? (rotated ? rawH : rawW) * this.scale, height = base?.height ?? (rotated ? rawW : rawH) * this.scale;
      const expanded = foldCoordinates(regionFoldBands(this,page,base ?? {width,height})).down(height) + this.extendNotes.gaps(page, base ?? {width,height}).reduce((sum,gap)=>sum+gap.height,0);
      this.releasePage(page, rec); this.pageSizes.set(page,{w:width/this.scale,h:expanded/this.scale});
      rec.wrapper.style.width = `${Math.floor(width)}px`; rec.wrapper.style.height = `${Math.floor(expanded)}px`;
    }
    await this.restoreHistoryLocation(location, false);
    if (this.destroyed || this.loadedPath !== path || this.loadRevision !== revision) return;
    if (mode !== "off" && !this.getRegionMode() && this.getHandwritingMode() === "off") this.setHandwritingMode(mode);
    if (this.widthFit) {
      await this.fitPageWidth(this.widthFit.mode);
      await this.renderPageUnit(location.page);
    }
    for (const listener of this.pageChangeListeners) listener();
    this.thumbObserver?.disconnect();this.thumbPanel?.replaceChildren();this.syncDisplayPageControls();
  }
  openPageReorganization(): void { openPageReorganization(this.plugin,this); }
  openPdfPageEditor(): void {
    if (!this.getPdfPageEdits()) return;
    this.closeCropEditor?.(); this.closePageEditor?.(); this.closePageEditor = openPdfPageEditor(this);
  }
  getPdfPageEdits(): PdfPageEdits | null {
    if (!this.doc || !this.loadedPath?.toLowerCase().endsWith(".pdf")) return null;
    return this.doc instanceof EditedPdfDocument ? structuredClone(this.doc.edits) : originalPdfPages(this.doc.numPages);
  }
  getPdfExportPageEdits(): PdfPageEdits | null {
    if (this.doc instanceof PageCollectionDocument) return { version: 1, pages: this.doc.pageCollection.pages.map(page => ({ id: page.id, imported: { path: page.sourcePath, page: page.sourcePage } })) };
    return this.getPdfPageEdits();
  }
  async exportEditedPdf(options: EditedPdfExportOptions = {}): Promise<Uint8Array> {
    await this.finishExtendEditing();
    await this.plugin.store.flush();
    const edits = this.getPdfExportPageEdits(), document = this.doc, path = this.loadedPath, revision = this.loadRevision;
    if (!edits || !path || this.destroyed || this.pendingLoad || this.applyingPageEdits) throw new Error("请等待 PDF 加载完成");
    if (this.exportingPdf) throw new Error("PDF 正在导出，请稍后重试");
    const crop = JSON.stringify(this.crop), pages = JSON.stringify(edits), notes = JSON.stringify(this.getExtendNotes()), notebook=this.getDocumentNotebookId(), outline=JSON.stringify(this.plugin.store.getDocMeta(path).documentOutline);
    const current = () => {
      if (options.signal?.aborted || this.destroyed || this.doc !== document || this.loadedPath !== path || this.filePath !== path || this.loadRevision !== revision
        || JSON.stringify(this.getPdfExportPageEdits()) !== pages || JSON.stringify(this.crop) !== crop || JSON.stringify(this.getExtendNotes())!==notes || this.getDocumentNotebookId()!==notebook || JSON.stringify(this.plugin.store.getDocMeta(path).documentOutline)!==outline) throw new Error("导出已取消：文档或页面发生变化");
    };
    current(); this.exportingPdf = true;
    try { return await buildEditedPdf(this,edits,options,current); }
    finally { this.exportingPdf = false; }
  }
  async exportEditedPdfLongImage(options: LongImageOptions = {}): Promise<LongImageResult> {
    await this.finishExtendEditing();
    await this.plugin.store.flush();
    const edits = this.getPdfExportPageEdits(), document = this.doc, path = this.loadedPath, revision = this.loadRevision;
    if (!edits || !path || this.destroyed || this.pendingLoad || this.applyingPageEdits) throw new Error("请等待 PDF 加载完成");
    if (this.exportingPdf) throw new Error("PDF 正在导出，请稍后重试");
    const crop = JSON.stringify(this.crop), pages = JSON.stringify(edits), notes = JSON.stringify(this.getExtendNotes()), notebook=this.getDocumentNotebookId(), outline=JSON.stringify(this.plugin.store.getDocMeta(path).documentOutline);
    const current = () => {
      if (options.signal?.aborted || this.destroyed || this.doc !== document || this.loadedPath !== path || this.filePath !== path || this.loadRevision !== revision
        || JSON.stringify(this.getPdfExportPageEdits()) !== pages || JSON.stringify(this.crop) !== crop || JSON.stringify(this.getExtendNotes())!==notes || this.getDocumentNotebookId()!==notebook || JSON.stringify(this.plugin.store.getDocMeta(path).documentOutline)!==outline) throw new Error("导出已取消：文档或页面发生变化");
    };
    current(); this.exportingPdf = true;
    try { return await buildEditedPdfLongImage(this,edits,options,current); }
    finally { this.exportingPdf = false; }
  }
  getPdfExportAnnotations(): import("./exportAnnotations").PdfExportAnnotation[] { return this.annController.getPdfExportAnnotations(); }
  openPdfExport(): void { if(!this.getPdfExportPageEdits())return;this.closePdfExport?.();this.closePdfExport=openPdfExport(this); }
  getPdfPageId(page: number): string | undefined { return this.doc instanceof EditedPdfDocument ? this.doc.edits.pages[page - 1]?.id : this.doc instanceof PageCollectionDocument ? this.doc.pageCollection.pages[page - 1]?.id : this.doc && this.loadedPath?.toLowerCase().endsWith(".pdf") && page > 0 && page <= this.doc.numPages ? `source:${page}` : undefined; }
  getPdfPageRotation(page: number): number { return this.doc instanceof EditedPdfDocument ? this.doc.edits.pages[page - 1]?.rotation ?? 0 : 0; }
  getDisplayAnnotation(annotation: Annotation): Annotation { return this.doc instanceof EditedPdfDocument ? mapEditedPdfAnnotation(annotation,this.doc.edits) : this.doc instanceof PageCollectionDocument ? mapCollectionAnnotation(annotation,this.doc.pageCollection) : annotation; }
  subscribePageChanges(listener: () => void): () => void { this.pageChangeListeners.add(listener); return () => this.pageChangeListeners.delete(listener); }
  subscribeCurrentPageChange(listener: () => void): () => void { this.currentPageListeners.add(listener); return () => this.currentPageListeners.delete(listener); }
  /** The workspace keeps a recovery copy independently of Obsidian's saved layout. */
  subscribeReadingStateChange(listener: () => void): () => void {
    this.readingStateListeners.add(listener); return () => this.readingStateListeners.delete(listener);
  }
  private saveReadingState(): void {
    if (this.destroyed) return;
    for (const listener of this.readingStateListeners) listener();
    this.app.workspace.requestSaveLayout();
  }
  gotoSourcePage(sourcePage: number): void {
    const page = this.doc instanceof EditedPdfDocument ? this.doc.edits.pages.findIndex(entry => entry.sourcePage === sourcePage) + 1 : sourcePage;
    if (page < 1) { new Notice("来源页面已移除；原 PDF 和批注仍保留"); return; } this.gotoPage(page);
  }
  async rotatePdfPage(page: number): Promise<void> {
    const edits = this.getPdfPageEdits(); if (!edits || !Number.isInteger(page) || !edits.pages[page - 1]) throw new Error("PDF 页码超出范围");
    const next = structuredClone(edits), entry = next.pages[page - 1]; entry.rotation = ((entry.rotation ?? 0) + 90) % 360 as 0 | 90 | 180 | 270;
    await this.applyPdfPageEdits(edits, next, entry.id, "旋转页面");
  }
  async insertBlankPage(afterPage: number): Promise<void> {
    const edits = this.getPdfPageEdits(); if (!edits) throw new Error("请先打开 PDF");
    if (!Number.isInteger(afterPage) || afterPage < 1 || afterPage > edits.pages.length) throw new Error("PDF 页码超出范围");
    const document = this.doc, path = this.loadedPath;
    const source = await document.getPage(afterPage), size = source.getViewport({ scale: 1 });
    if (this.doc !== document || this.loadedPath !== path || this.destroyed) throw new Error("文档已切换，插页已取消");
    const next = structuredClone(edits), entry = { id: `blank:${uid("page")}`, width: size.width, height: size.height };
    next.pages.splice(afterPage, 0, entry); await this.applyPdfPageEdits(edits, next, entry.id, "插入空白页");
  }
  /** Decode images before committing any library asset or page metadata. */
  async insertImagePages(afterPage: number, files: File[]): Promise<void> {
    const previous = this.getPdfPageEdits(), document = this.doc, path = this.loadedPath;
    if (!previous || !path || !Number.isInteger(afterPage) || afterPage < 1 || afterPage > previous.pages.length) throw new Error("PDF 页码超出范围");
    const current = () => {
      if (this.destroyed || this.doc !== document || this.loadedPath !== path || this.filePath !== path || JSON.stringify(this.getPdfPageEdits()) !== JSON.stringify(previous)) throw new Error("文档或页面已切换，插页已取消");
    };
    const pdf = await imagePagesPdf(files,current); current();
    await this.insertPdfPages(afterPage,pdf,files.map((_,index)=>index+1));
  }

  /** Copy selected source sheets; subsequent changes to the picked file cannot alter this document. */
  async insertPdfPages(afterPage: number, file: File, selectedPages: number[]): Promise<void> {
    const previous = this.getPdfPageEdits(), document = this.doc, path = this.loadedPath, signal = this.loadAbort?.signal;
    if (!previous || !path) throw new Error("请先打开 PDF");
    if (!Number.isInteger(afterPage) || afterPage < 1 || afterPage > previous.pages.length) throw new Error("PDF 页码超出范围");
    if (!/\.pdf$/i.test(file.name)) throw new Error("请选择 PDF 文件");
    const current = () => {
      if (this.destroyed || this.doc !== document || this.loadedPath !== path || this.filePath !== path || signal?.aborted) throw new Error("文档已切换，插页已取消");
      if (JSON.stringify(this.getPdfPageEdits()) !== JSON.stringify(previous)) throw new Error("页面已在其他窗口更新，请重新操作");
    };
    const bytes = await file.arrayBuffer(); current();
    const imported = await loadPdf(bytes.slice(0),signal);
    const pages = [...new Set(selectedPages)].sort((a,b)=>a-b), entries: PdfPageEdits["pages"] = [];
    const assetPath = `MarginStudyImports/page-assets/${uid("pdf")}.pdf`;
    try {
      if (!pages.length || previous.pages.length + pages.length > 10000 || pages.some(page=>!Number.isInteger(page) || page < 1 || page > imported.numPages)) throw new Error("请选择有效的 PDF 页面");
      for (const page of pages) {
        const source = await imported.getPage(page), size = source.getViewport({scale:1}); current();
        entries.push({id:`import:${uid("page")}`,imported:{path:assetPath,page},width:size.width,height:size.height});
      }
    } finally { await imported.destroy(); }
    current();
    for (const folder of ["MarginStudyImports","MarginStudyImports/page-assets"]) {
      if (!await this.app.vault.adapter.exists(folder)) {
        try { await this.app.vault.createFolder(folder); }
        catch (error) { if (!await this.app.vault.adapter.exists(folder)) throw error; }
      }
      current();
    }
    const asset = await this.app.vault.createBinary(assetPath,bytes);
    try {
      current(); const next = structuredClone(previous); next.pages.splice(afterPage,0,...entries);
      await this.applyPdfPageEdits(previous,next,entries[0].id,"插入页面");
    } catch (error) {
      // Only discard an uncommitted copy. A saved edit must always keep its source asset.
      if (!this.plugin.store.getDocMeta(path).pdfPageEdits?.pages.some(page=>page.imported?.path === assetPath)) {
        try { await this.app.vault.trash(asset,true); } catch { /* preserve a recoverable copy if trash is unavailable */ }
      }
      throw error;
    }
  }
  async movePdfPage(page: number, target: number): Promise<void> {
    const edits = this.getPdfPageEdits(); if (!edits) throw new Error("请先打开 PDF");
    if (![page, target].every(number => Number.isInteger(number) && number > 0 && number <= edits.pages.length)) throw new Error("PDF 页码超出范围");
    if (page === target) return;
    const next = structuredClone(edits), [entry] = next.pages.splice(page - 1, 1); next.pages.splice(target - 1, 0, entry);
    await this.applyPdfPageEdits(edits, next, entry.id, "移动页面");
  }
  async removePdfPage(page: number): Promise<void> {
    const edits = this.getPdfPageEdits(); if (!edits) throw new Error("请先打开 PDF");
    if (!Number.isInteger(page) || page <= 1 || page > edits.pages.length) throw new Error("第一页不能移除");
    const next = structuredClone(edits); next.pages.splice(page - 1, 1);
    await this.applyPdfPageEdits(edits, next, next.pages[Math.min(page - 1, next.pages.length - 1)].id, "移除页面");
  }
  private async applyPdfPageEdits(previous: PdfPageEdits, next: PdfPageEdits, selectedId: string, label?: string, restored?: DocMeta): Promise<void> {
    const path = this.loadedPath, document = this.doc;
    if (!path || !document || this.destroyed || this.applyingPageEdits || this.pendingLoad || this.filePath !== path) throw new Error("页面正在更新，请稍后重试");
    if (JSON.stringify(this.getPdfPageEdits()) !== JSON.stringify(previous)) throw new Error("页面已在其他窗口更新，请重新操作");
    validatePdfPageEdits(next, document instanceof EditedPdfDocument ? document.source.numPages : document.numPages);
    const mode = this.getHandwritingMode(); this.applyingPageEdits = true;
    try {
      this.closeCropEditor?.(); this.setHandwritingMode("off");
      const meta = this.plugin.store.getDocMeta(path), beforeMeta = structuredClone(meta);
      const beforeId = previous.pages[this.captureLocation().page - 1]?.id ?? previous.pages[0].id;
      if (JSON.stringify(meta.pdfPageEdits ?? originalPdfPages(document instanceof EditedPdfDocument ? document.source.numPages : document.numPages)) !== JSON.stringify(previous)) throw new Error("页面已在其他窗口更新，请重新操作");
      const page = next.pages.findIndex(entry => entry.id === selectedId) + 1;
      this.restoredState = { path, scale: this.scale, fitMode: this.widthFit?.mode, layout: this.layout, continuous: this.continuous, pdfPageId: selectedId, position: { page: page || 1, pageOffset: 0, left: 0 } };
      this.plugin.store.updateDocMeta(path, { ...remapEditedPdfMetadata(meta, previous, next, restored), pdfPageEdits: next });
      await this.plugin.store.flush();
      if (this.destroyed || this.loadedPath !== path || this.doc !== document) return;
      await this.loadFileByPath(path, true, true);
      if (this.loadedPath === path && mode !== "off" && !this.getRegionMode() && this.getHandwritingMode() === "off") this.setHandwritingMode(mode);
      this.saveReadingState();
      if (label && !this.destroyed && this.loadedPath === path && this.filePath === path && JSON.stringify(this.getPdfPageEdits()) === JSON.stringify(next)) {
        let undoMeta = beforeMeta, redoMeta = structuredClone(this.plugin.store.getDocMeta(path));
        this.annController.recordDocumentEdit(label, async redo => {
          if (this.destroyed || this.loadedPath !== path || this.filePath !== path) throw new Error("文档已切换，页面撤销已取消");
          const activeDocument = this.doc, revision = this.loadRevision, target = redo ? next : previous;
          const current = () => { if (this.destroyed || this.loadedPath !== path || this.filePath !== path || this.doc !== activeDocument || this.loadRevision !== revision) throw new Error("文档已切换，页面撤销已取消"); };
          // Validate returning assets before committing metadata or releasing the usable paper.
          const imports = new Map<string, number[]>();
          for (const page of target.pages) if (page.imported) imports.set(page.imported.path,[...(imports.get(page.imported.path) ?? []),page.imported.page]);
          for (const [assetPath, numbers] of imports) {
            const asset = this.app.vault.getAbstractFileByPath(assetPath);
            if (!(asset instanceof TFile)) throw new Error(`插页源文件缺失，无法恢复：${assetPath}`);
            const bytes = await this.app.vault.readBinary(asset); current();
            const imported = await loadPdf(bytes,this.loadAbort?.signal);
            try { for (const number of new Set(numbers)) { await imported.getPage(number); current(); } }
            finally { await imported.destroy(); }
          }
          current();
          const snapshot = structuredClone(this.plugin.store.getDocMeta(path));
          await this.applyPdfPageEdits(redo ? previous : next, redo ? next : previous, redo ? selectedId : beforeId, undefined, redo ? redoMeta : undoMeta);
          if (redo) undoMeta = snapshot; else redoMeta = snapshot;
        });
      }
    } finally { this.applyingPageEdits = false; this.syncPdfPageEdits(); }
  }
  private syncPdfPageEdits(): void {
    if (this.destroyed || this.applyingPageEdits || this.syncingPageEdits || this.pendingLoad || !this.loadedPath || !this.doc) return;
    const previous = this.getPdfPageEdits(); if (!previous) return;
    const incoming = this.plugin.store.getDocMeta(this.loadedPath).pdfPageEdits;
    const sourceCount = this.doc instanceof EditedPdfDocument ? this.doc.source.numPages : this.doc.numPages;
    if (JSON.stringify(previous) === JSON.stringify(incoming ?? originalPdfPages(sourceCount))) return;
    const path = this.loadedPath, location = this.captureLocation(), id = previous.pages[location.page - 1]?.id;
    const page = incoming?.pages.findIndex(entry => entry.id === id) ?? location.page - 1;
    this.closePageEditor?.(); this.closePageEditor = null;
    this.restoredState = {path,scale:this.scale,fitMode:this.widthFit?.mode,layout:this.layout,continuous:this.continuous,pdfPageId:id,position:{...location,page:page < 0 ? Math.min(location.page,incoming?.pages.length ?? sourceCount) : page+1}};
    this.syncingPageEdits = true;
    void this.loadFileByPath(path,true).finally(() => { this.syncingPageEdits = false; });
  }
  getPageCrop(): PdfCrop { return { ...this.crop }; }
  getPageViewport(page: any, scale: number): any { return croppedPageViewport(page, scale, this.crop); }
  async openCrop(): Promise<void> {
    if (!this.doc || this.destroyed) return;
    this.closePageEditor?.(); this.closePageEditor = null;
    this.closeCropEditor?.();
    const revision = ++this.cropEditorRevision, doc = this.doc;
    const page = await doc.getPage(this.captureLocation().page);
    if (this.destroyed || doc !== this.doc || revision !== this.cropEditorRevision) return;
    const editor = openPageCropEditor(this, page, () => { if (revision === this.cropEditorRevision) this.closeCropEditor = null; });
    this.closeCropEditor = editor.close; await editor.ready;
  }
  async setPageCrop(value: PdfCrop): Promise<void> {
    await this.applyPageCrop(readPageCrop(value), true);
  }
  private syncPageCrop(): void {
    if (this.destroyed || this.applyingCrop || !this.loadedPath || !this.doc) return;
    const crop = readPageCrop(this.plugin.store.getDocMeta(this.loadedPath).pdfCrop);
    if (JSON.stringify(crop) === JSON.stringify(this.crop)) return;
    this.closeCropEditor?.();
    void this.applyPageCrop(crop, false).catch(error => console.error("MarginStudy crop sync:", error));
  }
  private async applyPageCrop(crop: PdfCrop, persist: boolean): Promise<void> {
    if (!this.loadedPath || !this.doc || this.destroyed) return;
    if (JSON.stringify(crop) === JSON.stringify(this.crop)) return;
    this.clearWheelZoom();
    const location = this.captureLocation(), path = this.loadedPath, mode = this.getHandwritingMode();
    const revision = ++this.cropRevision;
    this.applyingCrop = true;
    try {
      this.setHandwritingMode("off");
      this.navigationRevision++; this.navigationPage = null; this.widthFit = null;
      this.crop = crop;
      for (const [page, rec] of this.pages) {
        this.releasePage(page, rec);
        const original = this.originalPageSizes.get(page)!;
        const rotated = this.getPdfPageRotation(page) % 180 !== 0, width = original.w * (crop.right - crop.left), height = original.h * (crop.bottom - crop.top);
        const size = { w: rotated ? height : width, h: rotated ? width : height };
        this.pageSizes.set(page, size);
        rec.wrapper.style.width = `${Math.floor(size.w * this.scale)}px`;
        rec.wrapper.style.height = `${Math.floor(size.h * this.scale)}px`;
      }
      for (const task of this.thumbTasks) { try { task.cancel(); } catch { /* noop */ } }
      this.thumbTasks.clear(); if (this.thumbPanel) clear(this.thumbPanel);
      if (persist) this.plugin.store.updateDocMeta(path, { pdfCrop: { ...crop } });
      this.reflowPages(location.page);
      await this.restoreHistoryLocation(location, false);
      if (this.destroyed || this.loadedPath !== path || revision !== this.cropRevision) return;
      if (mode !== "off" && !this.getRegionMode() && this.getHandwritingMode() === "off") this.setHandwritingMode(mode);
      this.app.workspace.requestSaveLayout();
    } finally { if (revision === this.cropRevision) { this.applyingCrop = false; this.syncPageCrop(); } }
  }
  getPageReference(page: number): PageReference | undefined { return this.doc instanceof PageCollectionDocument ? this.doc.pageCollection.pages[page-1] : undefined; }
  getPageReferences(pages: number[]): PageReferenceInput[] {
    if (!this.loadedPath) return [];
    return pages.map((page) => { const entry = this.getPageReference(page), edited = this.doc instanceof EditedPdfDocument ? this.doc.edits.pages[page-1] : undefined;
      if (edited?.imported) return {sourcePath:edited.imported.path,sourcePage:edited.imported.page,sourceNotebookId:this.getDocumentNotebookId(),collectionSource:{path:this.loadedPath!,page,referenceId:edited.id,notebookId:this.getDocumentNotebookId(),hadSourceSnapshots:false}};
      const sourcePage = this.doc instanceof EditedPdfDocument ? edited?.sourcePage : page;
      if (!entry && !sourcePage) throw new Error("空白插页暂不能用于书页重组");
      return entry ? {sourcePath:entry.sourcePath,sourcePage:entry.sourcePage,sourceNotebookId:entry.sourceNotebookId,collectionSource:{path:this.loadedPath!,page,referenceId:entry.id,notebookId:this.getDocumentNotebookId(),hadSourceSnapshots:entry.annotations==="include"}} : {sourcePath:this.loadedPath!,sourcePage:sourcePage!,sourceNotebookId:this.getDocumentNotebookId()}; });
  }
  async openPageSource(page = this.currentPage): Promise<void> {
    const entry = this.getPageReference(page); if (!entry) return; const file = this.app.vault.getAbstractFileByPath(entry.sourcePath);
    if (!(file instanceof TFile)) { new Notice("源文档已不存在：" + entry.sourcePath); return; }
    const reader = await this.plugin.openDocument(file); await (reader as any).selectDocumentNotebook?.(entry.sourceNotebookId); if (reader.gotoSourcePage) reader.gotoSourcePage(entry.sourcePage); else reader.gotoPage?.(entry.sourcePage);
  }
  async refreshPageCollection(referenceId = this.getPageReference(this.currentPage)?.id, preserveEditHistory = false): Promise<void> {
    if (!this.loadedPath || !(this.doc instanceof PageCollectionDocument)) return;
    const path=this.loadedPath; this.restoredState={path,scale:this.scale,fitMode:this.widthFit?.mode,layout:this.layout,continuous:this.continuous,position:this.captureLocation(),referenceId}; await this.loadFileByPath(path,true,preserveEditHistory);
  }

  async setState(state: any): Promise<void> {
    const p = typeof state?.filePath === "string" && state.filePath.length ? state.filePath
      : typeof state?.file === "string" && state.file.length ? state.file : null;
    if (p) {
      const position = state.position;
      this.restoredState = { path: p,
        scale: restoredScale(state.scale),
        fitMode: state.pdfFitWidth === true ? state.pdfInitialFit === true ? "initial" : "width" : undefined,
        referenceId: typeof state.referenceId === "string" ? state.referenceId : undefined,
        pdfPageId: typeof state.pdfPageId === "string" ? state.pdfPageId : undefined,
        layout: state.pdfLayout === "single" || state.pdfLayout === "spread" ? state.pdfLayout : undefined,
        continuous: typeof state.pdfContinuous === "boolean" ? state.pdfContinuous : undefined,
        position: position && Number.isFinite(position.page) && Number.isFinite(position.pageOffset) ? {
          page: Math.max(1, Math.floor(position.page)), pageOffset: Math.max(-1, Math.min(1, position.pageOffset)),
          left: Number.isFinite(position.left) ? Math.max(0, position.left) : 0 } : undefined };
      if (this.scrollEl && !this.destroyed) {
        const alreadyLoaded = this.loadedPath === p;
        await this.loadFileByPath(p);
        if (alreadyLoaded && this.restoredState?.path === p) await this.applyRestoredState();
      }
      else this.filePath = p;
    }
  }

  /** 双击文件（registerExtensions 接管默认打开）时由 Obsidian 调用 */
  async onLoadFile(file: TFile): Promise<void> {
    if (!["pdf","msref"].includes(file.extension.toLowerCase())) return;
    if (this.loadedPath !== file.path && this.restoredState?.path !== file.path) {
      this.restoredState = { path: file.path };
    }
    if (this.scrollEl && !this.destroyed) await this.loadFileByPath(file.path);
    else this.filePath = file.path;
  }

  getState(): Record<string, unknown> {
    const fitMode = this.doc ? this.widthFit?.mode : this.restoredState?.fitMode;
    return { filePath: this.filePath, ...(this.filePath ? { file: this.filePath } : {}),
      scale: this.doc ? this.scale : this.restoredState?.scale ?? this.scale, pdfLayout: this.layout, pdfContinuous: this.continuous, pdfFitWidth: !!fitMode,
      ...(fitMode === "initial" ? { pdfInitialFit: true } : {}),
      referenceId: this.getPageReference(this.currentPage)?.id,
      ...(this.doc instanceof EditedPdfDocument ? { pdfPageId: this.getPdfPageId(this.captureLocation().page) } : {}),
      position: this.doc ? this.captureLocation() : this.restoredState?.position };
  }

  async onOpen(): Promise<void> {
    this.destroyed = false;
    window.addEventListener("marginstudy-reading-layout", this.onGlobalReadingLayout);
    this.stopCropSync?.(); this.stopCropSync = this.plugin.store.subscribe(() => {
      this.syncPdfPageEdits();
      this.syncPageCrop();
      this.syncPdfDisplay();
      if (this.doc && this.loadedPath) void this.extendNotes.sync();
    });
    this.register(this.plugin.store.subscribeDocumentRename?.((oldPath, newPath) => {
      if (this.destroyed) return;
      if (this.filePath === oldPath) this.filePath = newPath;
      if (this.loadedPath === oldPath) this.loadedPath = newPath;
    }) ?? (() => {}));
    this.scale = restoredScale(this.restoredState?.scale) ?? restoredScale(this.plugin.store.settings.scale) ?? 1.4;
    const root = this.containerEl.children[1] as HTMLElement;
    clear(root);
    root.classList.add("ms-reader-root", "ms-reader-pdf");
    root.classList.toggle("ms-reader-native-chrome", this.workspaceChrome);

    this.toolbarEl = el("div", { class: "ms-toolbar", role: "toolbar", "aria-label": "阅读与批注工具" });
    this.tocEl = el("nav", { class: "ms-pdf-toc", id: uid("pdf-toc"), "aria-label": "文档目录", hidden: true });
    this.scrollEl = el("div", { class: "ms-scroll" });
    this.extendScrollTail = null;
    // Keep document gestures inside the reader on mobile; do not cancel native scrolling or text selection.
    if (Platform.isMobile) {
      this.scrollEl.addEventListener("contextmenu", event => {
        if ((event.target as Element).closest(".ms-text-layer")) event.preventDefault();
      });
    }
    this.disposeSwipeGuard?.();
    this.disposeSwipeGuard = attachReaderSwipeGuard(this.scrollEl, this.plugin.store);
    this.scrollEl.addEventListener("click", this.extendNotes.onPlace, true);
    this.scrollEl.addEventListener("click",event=>{
      if(!this.plugin.store.settings.tapPageEdges||this.annController?.getHandwritingMode()!=="off"||this.annController?.isLassoMode()||!(event.target instanceof HTMLElement)||!event.target.matches(".ms-page-canvas,.ms-text-layer")||window.getSelection()?.toString())return;
      const paper=event.target.closest<HTMLElement>('[data-page]'),canvas=paper?.querySelector<HTMLCanvasElement>('.ms-page-canvas');if(!canvas)return;
      const box=canvas.getBoundingClientRect(),x=event.clientX-box.left,edge=Math.min(48,box.width*.08),page=Number(paper?.dataset.page);
      if(x<edge&&page>1)void this.gotoDisplayPage(page-1);else if(x>box.width-edge&&page<this.doc?.numPages)void this.gotoDisplayPage(page+1);
    });
    this.scrollEl.addEventListener("pointerdown", this.onPinchPointerDown, true);
    this.scrollEl.addEventListener("pointerdown", this.extendNotes.onRegionStart, true);
    this.scrollEl.tabIndex = 0;
    this.scrollEl.setAttribute("aria-label", "PDF 正文；方向键和 PageUp / PageDown 翻页");
    this.scrollEl.addEventListener("keydown", this.onPageKey);
    this.containerEl.addEventListener("keydown", this.onStandaloneHistoryKey);
    window.addEventListener("keydown", this.onStandaloneHistoryKey);
    this.scrollEl.style.setProperty("--ms-page-gap", this.plugin.store.settings.pageGap + "px");
    this.thumbPanel = el("div", { class: "ms-thumb-panel" });
    root.append(this.thumbPanel, this.toolbarEl, this.tocEl, this.scrollEl);
    this.positionObserver = new ResizeObserver(() => {
      if (this.wheelZoomState) return;
      const width = this.scrollEl.clientWidth;
      const anchor = this.locationAnchor;
      const resized = anchor && (anchor.width !== width || anchor.height !== this.scrollEl.clientHeight);
      this.updateExtendScrollSpace();
      if (!this.refitAfterResize() && this.canMeasureLocation() && !this.fitPending && this.navigationPage === null) {
        const location = this.pendingLocation ?? (resized ? anchor.location : null);
        if (location) void this.restoreHistoryLocation(location, false);
      }
      this.enqueueEligibleVisibleUpgrades(80, true);
    });
    this.positionObserver.observe(this.scrollEl);

    this.annController = new AnnotationController(this.plugin, this);
    this.register(this.annController.subscribeHandwritingModeChange(() => this.extendNotes.syncHandwriting()));
    this.speech = new ReadingSpeechControls({ owner: `pdf-${Math.random().toString(36).slice(2)}`,
      selectionRoot: () => this.scrollEl, documentSource: () => this.speechSource(), ready: () => !!this.doc });
    this.abortNavListeners();
    this.navListenerAbort = new AbortController();
    this.register(() => this.abortNavListeners());
    const { signal } = this.navListenerAbort;
    this.scrollEl.addEventListener("mousedown", this.activateTextBoundary, { signal });
    for (const type of ["mouseup", "pointerup", "pointercancel"]) {
      window.addEventListener(type, this.resetTextBoundary, { capture: true, signal });
    }
    window.addEventListener("blur", this.resetTextBoundary, { signal });
    const isScrollbarTrackHit = (event: PointerEvent): boolean => {
      if (event.target !== this.scrollEl) return false;
      const rect = this.scrollEl.getBoundingClientRect();
      return event.clientX >= rect.left + this.scrollEl.clientWidth || event.clientY >= rect.top + this.scrollEl.clientHeight;
    };
    this.scrollEl.addEventListener("pointerdown", (event) => {
      this.plugin.activeReader = this;
      if (event.pointerType === "pen") return;
      if (isScrollbarTrackHit(event)) {
        this.touchPointerStart = null;
        this.releaseNavigationOnUserInput();
        return;
      }
      if (event.pointerType === "touch") {
        this.touchPointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }
    }, { signal });
    this.scrollEl.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "touch" || !this.touchPointerStart || this.touchPointerStart.id !== event.pointerId) return;
      const dx = event.clientX - this.touchPointerStart.x;
      const dy = event.clientY - this.touchPointerStart.y;
      if (Math.abs(dy) >= 8 && Math.abs(dy) >= Math.abs(dx)) {
        this.touchPointerStart = null;
        this.releaseNavigationOnUserInput();
      }
    }, { passive: true, signal });
    const clearTouchPointer = (event: PointerEvent) => {
      if (this.touchPointerStart?.id === event.pointerId) this.touchPointerStart = null;
    };
    this.scrollEl.addEventListener("pointerup", clearTouchPointer, { passive: true, signal });
    this.scrollEl.addEventListener("pointercancel", clearTouchPointer, { passive: true, signal });
    this.scrollEl.addEventListener("touchstart", (event) => {
      if (event.touches.length === 1) {
        this.touchNavStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      } else {
        this.touchNavStart = null;
        if (event.touches.length >= 2 && this.locationAnchor) {
          this.releaseNavigationOnUserInput();
        }
      }
    }, { passive: true, signal });
    this.scrollEl.addEventListener("touchmove", (event) => {
      if (event.touches.length >= 2) {
        this.touchNavStart = null;
        if (this.locationAnchor) this.releaseNavigationOnUserInput();
        return;
      }
      if (event.touches.length !== 1 || !this.touchNavStart) return;
      const dx = event.touches[0].clientX - this.touchNavStart.x;
      const dy = event.touches[0].clientY - this.touchNavStart.y;
      if (Math.abs(dy) >= 8 && Math.abs(dy) >= Math.abs(dx)) {
        this.touchNavStart = null;
        this.releaseNavigationOnUserInput();
      }
    }, { passive: true, signal });
    const clearTouchNav = () => { this.touchNavStart = null; };
    this.scrollEl.addEventListener("touchend", clearTouchNav, { passive: true, signal });
    this.scrollEl.addEventListener("touchcancel", clearTouchNav, { passive: true, signal });
    this.scrollEl.addEventListener("wheel", (event) => {
      const mode = this.plugin.store.settings.documentWheelZoom ?? "ctrl";
      const intent = readerWheelIntent(event, this.scrollEl, mode);
      if (intent === "zoom") {
        this.zoomFromWheel(event);
        return;
      }
      // 输入框内的修饰滚轮不属于文档滚动，保留跳页锚点。
      if (mode === "ctrl" && (event.ctrlKey || event.metaKey)) return;
      if (this.wheelZoomState) this.commitWheelZoom();
      if (intent === "scroll") {
        this.releaseNavigationOnUserInput();
        scrollReaderVertically(event, this.scrollEl);
        return;
      }
      const absY = Math.abs(event.deltaY);
      const absX = Math.abs(event.deltaX);
      if (absY > 0 && absY >= absX) this.releaseNavigationOnUserInput();
    }, { passive: false, signal });
    this.scrollEl.addEventListener("scroll", this.onScroll, { passive: true, signal });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.scrollEl.addEventListener("focusin", () => { this.plugin.activeReader = this; }, { signal });

    this.buildToolbar();
    this.stopMenuLayoutSync?.();
    this.stopMenuLayoutSync = subscribeReaderToolbarLayout(this.plugin.store, () => this.refreshMenuLayout());

    this.observer = new IntersectionObserver(
      (entries) => {
        if (this.pinchState) return;
        for (const e of entries) {
          const num = Number((e.target as HTMLElement).dataset.page);
          const rec = this.pages.get(num);
          if (rec?.wrapper !== e.target || this.destroyed || !this.isPageShown(num)) continue;
          if (this.wheelZoomState) {
            this.wheelZoomState.observedDuringPreview.add(rec.wrapper);
            continue;
          }
          if (e.isIntersecting) {
            this.visiblePages.add(num);
            const pageScale = rec.renderingScale ?? rec.renderedScale;
            if (pageScale !== this.scale) void this.queuePageRender(num, false);
          } else {
            this.visiblePages.delete(num);
            this.cancelOffscreenRender(num, rec);
          }
        }
        if (this.wheelZoomState) return;
        if (this.continuous) this.queueScrollSync();
        this.drainPageRenders();
        this.evictOffscreenPages();
        this.enqueueEligibleVisibleUpgrades(80, false);
      },
      { root: this.scrollEl, threshold: [0, 0.1, 0.5, 1] }
    );

    this.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            this.renderThumb(e.target as HTMLElement);
            this.thumbObserver?.unobserve(e.target);
          }
        }
      },
      { root: this.thumbPanel, threshold: 0.01 }
    );

    if (this.filePath) await this.loadFileByPath(this.filePath);
  }

  private activateTextBoundary = (event: MouseEvent): void => {
    if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element)) return;
    this.resetTextBoundary();
    const layer = event.target.closest(".ms-text-layer");
    if (!layer) return;
    const end = layer.lastElementChild;
    if (!(end instanceof HTMLElement) || !end.classList.contains("ms-text-end-of-content")) return;
    const { top, height } = layer.getBoundingClientRect();
    if (height <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientY - top) / height));
    end.style.top = (ratio * 100).toFixed(2) + "%";
    end.classList.add("is-active");
    this.activeTextBoundary = end;
  };

  private resetTextBoundary = (): void => {
    const end = this.activeTextBoundary;
    if (!end) return;
    end.style.top = "";
    end.classList.remove("is-active");
    this.activeTextBoundary = null;
  };

  private abortNavListeners(): void {
    this.navListenerAbort?.abort();
    this.navListenerAbort = null;
    this.resetTextBoundary();
    this.touchNavStart = null;
    this.touchPointerStart = null;
    this.cancelScrollSync();
    this.clearWheelZoom();
  }

  unload(): void {
    this.abortNavListeners();
    super.unload();
  }

  onunload(): void {
    this.abortNavListeners();
  }

  async onClose(): Promise<void> {
    this.stopMenuLayoutSync?.();
    this.stopMenuLayoutSync = undefined;
    applyReaderToolbarLayout(this.toolbarEl, this.plugin.store, false);
    syncStandaloneWorkspaceActions(this.toolbarEl, this.plugin, () => this.getFilePath(), false);
    this.abortNavListeners();
    window.removeEventListener("marginstudy-reading-layout", this.onGlobalReadingLayout);
    await this.finishExtendEditing(); this.extendNotes.reset();
    this.clearPinchState();
    this.disposeSwipeGuard?.();
    this.disposeSwipeGuard = null;
    this.scrollEl?.removeEventListener("click", this.extendNotes.onPlace, true);
    this.scrollEl?.removeEventListener("pointerdown", this.onPinchPointerDown, true);
    this.scrollEl?.removeEventListener("pointerdown", this.extendNotes.onRegionStart, true);
    this.closePdfExport?.();this.closePdfExport=null;
    this.closePageEditor?.(); this.closePageEditor = null;
    this.closeExtendPopover?.();
    this.pageChangeListeners.clear();
    this.currentPageListeners.clear();
    this.readingStateListeners.clear();
    this.stopCropSync?.(); this.stopCropSync = null;
    this.speech?.dispose(); this.speech = null;
    this.clearNavigationAnchors();
    if (this.savePositionTimer !== null) window.clearTimeout(this.savePositionTimer);
    this.savePositionTimer = null;
    if (this.idleUpgradeTimer !== null) window.clearTimeout(this.idleUpgradeTimer);
    this.idleUpgradeTimer = null;
    this.pendingUpgradePages.clear();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.scrollEl?.removeEventListener("keydown", this.onPageKey);
    this.containerEl?.removeEventListener("keydown", this.onStandaloneHistoryKey);
    window.removeEventListener("keydown", this.onStandaloneHistoryKey);
    this.destroyed = true;
    this.positionObserver?.disconnect(); this.positionObserver = null;
    this.loadRevision++;
    this.resetPageRenders();
    this.ocrRequest++;this.recognizedPages.clear();
    this.searchRevision++;
    this.loadAbort?.abort();
    if (this.searchDebounce !== null) {
      window.clearTimeout(this.searchDebounce);
      this.searchDebounce = null;
    }
    if (this.plugin.activeReader === this) this.plugin.activeReader = null;
    this.observer?.disconnect();
    this.observer = null;
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
    try { await this.annController?.destroy(); }
    finally { await this.disposeDocument(); }
  }

  // ===== 工具栏 =====
  private refreshMenuLayout(): void {
    const wasCompact = this.toolbarEl?.hasAttribute("data-ms-compact-toolbar");
    applyReaderToolbarLayout(this.toolbarEl, this.plugin.store, !this.workspaceChrome);
    if (wasCompact !== this.toolbarEl?.hasAttribute("data-ms-compact-toolbar")) this.closeExtendPopover?.();
    if (this.searchBoxEl) {
      const host = this.searchHost();
      this.searchBoxEl.classList.toggle("ms-native-reader-search", host !== this.toolbarEl);
      if (this.searchBoxEl.parentElement !== host) host.append(this.searchBoxEl);
    }
  }

  private searchHost(): Element {
    return this.workspaceChrome || this.toolbarEl.hasAttribute("data-ms-compact-toolbar")
      ? this.containerEl.children[1] : this.toolbarEl;
  }

  private buildToolbar(): void {
    clear(this.toolbarEl);
    const btn = (icon: string, title: string, cb: () => void) => {
      const b = el("button", { class: "ms-tb-btn", title, "aria-label": title });
      setIcon(b, icon);
      b.addEventListener("click", cb);
      return b;
    };

    const prev = this.prevPageEl = btn("chevron-left", "上一页", () => this.stepPage(-1)) as HTMLButtonElement;
    const next = this.nextPageEl = btn("chevron-right", "下一页", () => this.stepPage(1)) as HTMLButtonElement;
    this.historyBackEl = btn("undo-2", "返回上次阅读位置", () => { void this.goBack(); }) as HTMLButtonElement;
    this.historyForwardEl = btn("redo-2", "前进到下一阅读位置", () => { void this.goForward(); }) as HTMLButtonElement;
    this.updateHistoryButtons();
    this.pageInfoEl = el("input", {
      class: "ms-tb-page",
      type: "number",
      min: "1",
      value: "1",
      "aria-label": "跳转到页码",
    });
    this.pageInfoEl.addEventListener("change", () => {
      const v = parseInt((this.pageInfoEl as HTMLInputElement).value, 10);
      if (!isNaN(v)) void this.gotoDisplayPage(v);
    });
    this.pageInfoEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") (e.target as HTMLElement).blur();
    });

    const zoomOut = btn("minus", "缩小", () => this.setScale(this.getScale() / 1.2));
    this.scaleEl = el("span", { class: "ms-tb-scale", text: Math.round(this.scale * 100) + "%" });
    const zoomIn = btn("plus", "放大", () => this.setScale(this.getScale() * 1.2));
    const fit = btn("maximize", "适应宽度", () => this.fitWidth());
    const display = btn("layers", "PDF 显示设置", () => this.openPdfDisplayMenu(display));
    this.extendBtn = btn("between-horizontal-start", "留白 / 页边设置", () => this.toggleExtendPopover()) as HTMLButtonElement;
    this.extendBtn.setAttribute("data-ms-reader-extend-btn", "");
    this.extendBtn.setAttribute("aria-haspopup", "true");
    this.extendBtn.setAttribute("aria-expanded", "false");
    this.pageTotalEl = el("span", { class: "ms-page-total", text: "/ 0" });
    this.layoutSelect = el("select", { class: "ms-layout-select", "aria-label": "页面布局", title: "页面布局" });
    this.layoutSelect.append(el("option", { value: "single", text: "单页" }), el("option", { value: "spread", text: "双页" }));
    this.continuousSelect = el("select", { class: "ms-layout-select", "aria-label": "翻页方式", title: "翻页方式" });
    this.continuousSelect.append(el("option", { value: "continuous", text: "连续滚动" }), el("option", { value: "paged", text: "逐组翻页" }));
    this.layoutSelect.addEventListener("change", () => { void this.setPageLayout(this.layoutSelect!.value as PdfLayout, this.continuous); });
    this.continuousSelect.addEventListener("change", () => { void this.setPageLayout(this.layout, this.continuousSelect!.value === "continuous"); });
    this.notebookTools = el("div", { class: "ms-notebook-controls" }); this.notebookTools.hidden = true;
    const searchBtn = btn("search", "文档内搜索", () => this.toggleSearch());
    const scanBtn = btn("scan-text", "识别当前扫描页", () => { void this.recognizeCurrentPage(); });
    const thumbBtn = btn("image", "缩略图", () => this.toggleThumb());
    const tocButton = this.tocButton = btn("list", "目录", () => this.setTocOpen(this.tocEl!.hidden));
    tocButton.classList.add("ms-pdf-toc-toggle", "ms-tb-text-btn");
    tocButton.append("目录");
    tocButton.hidden = this.workspaceChrome;
    tocButton.setAttribute("aria-controls", this.tocEl!.id);
    tocButton.setAttribute("aria-expanded", "false");
    const prevBm = btn("arrow-up", "上一书签", () => this.gotoBookmark(-1));
    const nextBm = btn("arrow-down", "下一书签", () => this.gotoBookmark(1));
    const compareBtn = btn("columns", "对照", () => this.compare());
    const reorganizeBtn = btn("files", "书页重组", () => this.openPageReorganization());
    const recallBtn = btn("eye-off", "忆模式：遮住摘录，点击揭示", () => this.toggleRecall());
    this.recallScopeEl = el("button", { class: "ms-btn", text: "全部摘录", title: "忆模式遮挡范围：全部摘录", "aria-label": "切换忆模式遮挡范围", "aria-pressed": "true" });
    this.recallScopeEl.addEventListener("click", () => this.setRecallCoverAll(!this.recallCoverAll));
    this.syncRecallScopeButton();

    const spacer = el("div", { class: "ms-tb-spacer" });
    const annTools = el("div", { class: "ms-tb-ann" });
    this.annController.buildToolbar(annTools);

    markReaderMenuGroup("view", this.historyBackEl, this.historyForwardEl, display,
      this.layoutSelect, this.continuousSelect, thumbBtn, prevBm, nextBm, compareBtn, recallBtn, this.recallScopeEl);
    markReaderMenuGroup("study", this.extendBtn, searchBtn, scanBtn, reorganizeBtn, this.speech!.element);

    this.toolbarEl.append(
      prev,
      this.pageInfoEl,
      this.pageTotalEl,
      next,
      this.historyBackEl,
      this.historyForwardEl,
      el("span", { class: "ms-tb-sep" }),
      zoomOut,
      this.scaleEl,
      zoomIn,
      fit,
      display,
      this.extendBtn,
      this.layoutSelect,
      this.continuousSelect,
      this.notebookTools,
      searchBtn,
      scanBtn,
      thumbBtn,
      tocButton,
      prevBm,
      nextBm,
      compareBtn,
      reorganizeBtn,
      recallBtn,
      this.recallScopeEl,
      this.speech!.element,
      spacer,
      annTools
    );
    syncStandaloneWorkspaceActions(this.toolbarEl, this.plugin, () => this.getFilePath(), !this.workspaceChrome);
    this.refreshMenuLayout();
  }

  private setTocOpen(open: boolean): void {
    const panel = this.tocEl, button = this.tocButton;
    if (!panel || !button) return;
    open = open && !this.workspaceChrome && !this.destroyed;
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    button.classList.toggle("is-active", open);
    if (open) void this.renderToc(panel);
    else clear(panel);
  }

  private async renderToc(panel: HTMLElement): Promise<void> {
    const status = el("p", { role: "status", class: "ms-muted", text: "正在读取目录…" });
    panel.replaceChildren(status);
    try {
      const items = await this.getEditableOutline();
      if (status.parentElement !== panel) return;
      if (!items.length) {
        status.textContent = "该 PDF 没有内嵌目录";
        return;
      }
      const root = el("ul");
      const lists = [root];
      for (const item of items) {
        const level = Math.max(0, Math.min(item.level, lists.length));
        if (level < lists.length) lists.length = level + 1;
        else {
          const parent = lists[level - 1].lastElementChild;
          if (parent) {
            const nested = el("ul");
            parent.append(nested);
            lists.push(nested);
          }
        }
        const entry = el("li");
        const button = el("button", { type: "button", text: item.title, disabled: item.page < 1 });
        button.addEventListener("click", () => this.gotoPage(item.page));
        entry.append(button);
        lists[lists.length - 1].append(entry);
      }
      panel.replaceChildren(root);
    } catch {
      if (status.parentElement === panel) status.textContent = "无法读取 PDF 目录";
    }
  }

  /** 忆模式（对齐 MN4「沉浸·忆」）：模糊全部高亮，点击揭示，主动回忆后再看答案 */
  toggleRecall(): void {
    const on = !this.getRecallMode();
    this.setRecallMode(on);
    new Notice(on ? "已进入忆模式：摘录已遮住，点击揭示" : "已退出忆模式");
  }
  private syncRecallScopeButton(): void {
    if(!this.recallScopeEl)return;
    this.recallScopeEl.textContent=this.recallCoverAll?"全部摘录":"仅标记遮挡";
    this.recallScopeEl.title=`忆模式遮挡范围：${this.recallScopeEl.textContent}`;
    this.recallScopeEl.setAttribute("aria-pressed",String(this.recallCoverAll));
  }

  // ===== 文档内搜索（体验增强 N） =====
  private toggleSearch(): void {
    if (this.searchBoxEl) {
      this.searchBoxEl.remove();
      this.searchBoxEl = null;
      if (this.searchDebounce !== null) {
        window.clearTimeout(this.searchDebounce);
        this.searchDebounce = null;
      }
      return;
    }
    const box = el("div", { class: "ms-search-box" + (this.searchHost() !== this.toolbarEl ? " ms-native-reader-search" : "") });
    const input = el("input", {
      class: "ms-tb-page ms-search-input",
      type: "text",
      placeholder: "搜索本文档…",
      "aria-label": "搜索本文档",
    }) as HTMLInputElement;
    input.addEventListener("input", () => {
      this.scheduleSearch(input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) this.prevHit();
        else this.nextHit();
      } else if (e.key === "Escape") {
        this.toggleSearch();
      }
    });
    const prev = el("button", { class: "ms-tb-btn", text: "↑", title: "上一处" });
    prev.addEventListener("click", () => this.prevHit());
    const next = el("button", { class: "ms-tb-btn", text: "↓", title: "下一处" });
    next.addEventListener("click", () => this.nextHit());
    const count = el("span", { class: "ms-search-count", text: "0/0" });
    const close = el("button", { class: "ms-tb-btn", title: "关闭文档搜索", "aria-label": "关闭文档搜索" });
    setIcon(close, "x"); close.addEventListener("click", () => this.toggleSearch());
    box.append(input, prev, next, count, close);
    this.searchHost().append(box);
    this.searchBoxEl = box;
    this.searchInputEl = input;
    this.searchCountEl = count;
    input.focus();
  }

  openSearch(): void {
    if (!this.searchBoxEl) this.toggleSearch();
    else this.searchInputEl?.focus();
  }

  private async runSearch(term: string): Promise<void> {
    const revision = ++this.searchRevision;
    const doc = this.doc;
    const loadRevision = this.loadRevision;
    this.searchTerm = term.trim();
    this.searchHits = [];
    this.searchIdx = 0;
    if (!this.searchTerm || !this.doc) {
      this.clearSearchHighlight();
      this.updateSearchCount();
      return;
    }
    const lower = this.searchTerm.toLowerCase();
    const hits: { page: number; start: number; end: number }[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const text = await this.getPageText(p, doc, loadRevision);
      if (revision !== this.searchRevision || loadRevision !== this.loadRevision || this.destroyed) return;
      const tl = text.toLowerCase();
      let from = 0;
      let i: number;
      while ((i = tl.indexOf(lower, from)) >= 0) {
        hits.push({ page: p, start: i, end: i + lower.length });
        from = i + lower.length;
      }
    }
    this.searchHits = hits;
    this.updateSearchCount();
    if (this.searchHits.length) await this.gotoHit(0);
    else {
      this.clearSearchHighlight();
      new Notice("未找到：" + this.searchTerm);
    }
  }

  /** 输入防抖：避免每敲一键就全文档扫描（大 PDF 直接卡死） */
  private scheduleSearch(term: string): void {
    if (this.searchDebounce !== null) window.clearTimeout(this.searchDebounce);
    this.searchDebounce = window.setTimeout(() => {
      this.searchDebounce = null;
      void this.runSearch(term).catch((error) => console.warn("MarginStudy search:", error));
    }, 300);
  }

  private async getPageText(pageNum: number, doc = this.doc, revision = this.loadRevision): Promise<string> {
    if(doc===this.doc&&revision===this.loadRevision&&this.recognizedPages.has(pageNum))return mergeOcrWords(this.recognizedPages.get(pageNum)!);
    const cached = this.pageTextCache.get(pageNum);
    if (cached !== undefined) return cached;
    if (!doc) return "";
    let tc = doc === this.doc && revision === this.loadRevision ? this.getCachedTextContent(pageNum) : undefined;
    if (tc === undefined) {
      const page = await doc.getPage(pageNum);
      tc = await page.getTextContent({ includeMarkedContent: true });
      if (revision === this.loadRevision && doc === this.doc) this.setCachedTextContent(pageNum, tc);
    }
    const text = (tc.items as Array<{ str?: string }>).flatMap(({ str }) => str === undefined ? [] : [str]).join(" ");
    if (revision === this.loadRevision && doc === this.doc) this.pageTextCache.set(pageNum, text);
    return text;
  }

  private async gotoHit(idx: number): Promise<void> {
    if (!this.searchHits.length) return;
    const len = this.searchHits.length;
    this.searchIdx = ((idx % len) + len) % len;
    const hit = this.searchHits[this.searchIdx];
    const revision = this.searchRevision;
    const loadRevision = this.loadRevision;
    this.gotoPage(hit.page);
    await this.renderPage(hit.page);
    if (revision !== this.searchRevision || loadRevision !== this.loadRevision || this.destroyed) return;
    this.applySearchHighlight(hit.page);
    this.updateSearchCount();
  }

  private async waitPageTextLayer(pageNum: number): Promise<void> {
    const rec = this.pages.get(pageNum);
    if (!rec) return;
    for (let t = 0; t < 30; t++) {
      if (rec.textLayer.querySelector("span")) return;
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  private applySearchHighlight(pageNum: number): void {
    const rec = this.pages.get(pageNum);
    if (!rec || !this.searchTerm) return;
    this.clearSearchHighlightIn(rec.textLayer);
    const lower = this.searchTerm.toLowerCase();
    const walker = document.createTreeWalker(rec.textLayer, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let n: Node | null;
    while ((n = walker.nextNode())) nodes.push(n as Text);
    for (const node of nodes) {
      const txt = node.textContent || "";
      const tl = txt.toLowerCase();
      let from = 0;
      let i: number;
      let found = false;
      const frag = document.createDocumentFragment();
      let last = 0;
      while ((i = tl.indexOf(lower, from)) >= 0) {
        found = true;
        const before = txt.slice(last, i);
        const mid = txt.slice(i, i + this.searchTerm.length);
        if (before) frag.append(document.createTextNode(before));
        const span = document.createElement("span");
        span.className = "ms-search-hit";
        span.textContent = mid;
        frag.append(span);
        last = i + this.searchTerm.length;
        from = last;
      }
      if (found) {
        const after = txt.slice(last);
        if (after) frag.append(document.createTextNode(after));
        const parent = node.parentNode;
        if (parent) parent.replaceChild(frag, node);
      }
    }
  }

  private clearSearchHighlight(): void {
    for (const rec of this.pages.values()) this.clearSearchHighlightIn(rec.textLayer);
  }
  private clearSearchHighlightIn(layer: HTMLElement): void {
    layer.querySelectorAll(".ms-search-hit").forEach((e) => {
      const parent = e.parentNode;
      if (parent) parent.replaceChild(document.createTextNode(e.textContent || ""), e);
    });
  }

  private nextHit(): void {
    if (!this.searchHits.length) return;
    void this.gotoHit(this.searchIdx + 1);
  }
  private prevHit(): void {
    if (!this.searchHits.length) return;
    void this.gotoHit(this.searchIdx - 1);
  }
  private updateSearchCount(): void {
    if (this.searchCountEl)
      this.searchCountEl.textContent = `${this.searchHits.length ? this.searchIdx + 1 : 0}/${this.searchHits.length}`;
  }

  getPageLayout(): { layout: PdfLayout; continuous: boolean } { return { layout: this.layout, continuous: this.continuous }; }
  private onGlobalReadingLayout = (event: Event): void => {
    if ((event as CustomEvent).detail !== this.plugin.store || !this.scrollEl) return;
    const continuous = this.plugin.store.settings.readingMode !== "paged";
    const fitVertical = continuous && !this.continuous;
    const layout = !continuous && this.plugin.store.settings.doublePage ? "spread" : "single";
    const fitLayout = this.widthFit && this.layout !== layout;
    this.continuous = continuous;
    this.layout = layout;
    this.reflowPages(this.currentPage);
    if (this.doc) void this.renderPageUnit(this.currentPage);
    if (fitLayout || fitVertical) void this.fitPageWidth(this.widthFit?.mode ?? "width");
  };
  getCurrentPage(): number { return this.currentPage; }
  async restoreExactReadingPosition(page: number, top: number, left: number): Promise<boolean> {
    if (!await this.navigateToReference(page, [], undefined, false)) return false;
    this.scrollEl.scrollTo({ top, left, behavior: "instant" as ScrollBehavior });
    const rec = this.pages.get(page); if (!rec) return false;
    const bounds = rec.wrapper.getBoundingClientRect();
    this.setCurrentPage(page);
    this.lastLocation = { page, pageOffset: (this.scrollEl.getBoundingClientRect().top - bounds.top) / Math.max(1, bounds.height), left: this.scrollEl.scrollLeft };
    this.locationAnchor = { page, top: this.scrollEl.scrollTop, left: this.scrollEl.scrollLeft, width: this.scrollEl.clientWidth, height: this.scrollEl.clientHeight, location: { ...this.lastLocation } };
    this.saveReadingState(); return true;
  }

  /** Reparent the existing page shells: annotations keep their original canvas coordinate system. */
  async setPageLayout(layout: PdfLayout, continuous: boolean): Promise<void> {
    if (layout !== "single" && layout !== "spread") return;
    const location = this.doc ? this.captureLocation() : { page: this.currentPage, pageOffset: 0, left: 0 };
    const settings = this.plugin.store.settings;
    const modeChanged = continuous !== this.continuous;
    const previousLayout = this.layout;
    if (continuous && !modeChanged && layout === "spread") { new Notice("请先切回翻页阅读"); this.syncLayoutControls(); return; }
    if (!continuous && (layout === "spread" || !modeChanged) && (layout === "spread") !== !!settings.doublePage) {
      settings.doublePage = layout === "spread";
      new Notice("对所有学习集生效");
    }
    settings.readingMode = continuous ? "vertical" : "paged";
    this.layout = !continuous && settings.doublePage ? "spread" : "single"; this.continuous = continuous;
    this.plugin.store.save();
    this.reflowPages(location.page);
    window.dispatchEvent(new CustomEvent("marginstudy-reading-layout", { detail: this.plugin.store }));
    if (this.doc) await this.restoreHistoryLocation(location, false);
    if ((this.widthFit && this.layout !== previousLayout) || (continuous && modeChanged)) {
      await this.fitPageWidth(this.widthFit?.mode ?? "width");
    }
    this.app.workspace.requestSaveLayout();
  }

  private unitPages(page: number): number[] {
    const width = this.layout === "spread" ? 2 : 1;
    const start = Math.floor((page - 1) / width) * width + 1;
    return Array.from({ length: width }, (_, index) => start + index).filter((number) => this.pages.has(number));
  }
  private isPageShown(page: number): boolean { return !!this.pages.get(page) && !this.pageRows.get(page)?.hidden; }
  private reflowPages(page: number): void {
    this.clearWheelZoom();
    this.observer?.disconnect(); this.pageRows.clear(); this.visiblePages.clear();
    this.scrollEl.classList.toggle("ms-pdf-spread", this.layout === "spread");
    this.scrollEl.classList.toggle("ms-pdf-paged", !this.continuous);
    const fragment = document.createDocumentFragment();
    let row: HTMLElement | null = null;
    for (const [number, rec] of this.pages) {
      if (!row || this.layout === "single" || number % 2 === 1) {
        row = el("div", { class: "ms-page-spread", "data-first-page": String(number), role: "group", "aria-label": this.layout === "spread" ? `第 ${number}–${Math.min(number + 1, this.pages.size)} 页` : `第 ${number} 页` });
        fragment.append(row);
      }
      row.append(rec.wrapper); this.pageRows.set(number, row);
    }
    this.scrollEl.replaceChildren(fragment);
    this.showPageUnit(page);
    for (const rec of this.pages.values()) this.observer?.observe(rec.wrapper);
    this.syncLayoutControls();
  }
  private showPageUnit(page: number): void {
    const active = this.pageRows.get(page);
    for (const row of new Set(this.pageRows.values())) row.hidden = !this.continuous && row !== active;
    for (const [number, rec] of this.pages) if (!this.isPageShown(number)) {
      this.visiblePages.delete(number);
      if (rec.canvas.width || rec.renderPromise || this.queuedPageRenders.has(number)) this.releasePage(number, rec);
    }
    if (!this.continuous) {
      this.visiblePages.clear();
      this.unitPages(page).forEach((number) => this.visiblePages.add(number));
    }
    this.setCurrentPage(page);
    this.enqueueEligibleVisibleUpgrades(80, false);
  }
  private async renderPageUnit(page: number): Promise<void> {
    await Promise.all(this.unitPages(page).map((number) => this.renderPage(number)));
  }
  private syncLayoutControls(): void {
    if (this.layoutSelect) { this.layoutSelect.value = this.layout; this.layoutSelect.disabled = this.continuous; this.layoutSelect.title = this.continuous ? "请先切回翻页阅读" : "页面布局"; }
    if (this.continuousSelect) this.continuousSelect.value = this.continuous ? "continuous" : "paged";
  }
  private stepPage(direction: 1 | -1): void {
    if(this.getDisplayPages().length!==(this.doc?.numPages??0)){void this.gotoDisplayPage(this.getCurrentDisplayPage()+direction);return;}
    const pages = this.unitPages(this.currentPage);
    const target = direction > 0 ? (pages[pages.length - 1] ?? 0) + 1 : (pages[0] ?? 1) - (this.layout === "spread" ? 2 : 1);
    this.gotoPage(target);
  }
  private onPageKey = (event: KeyboardEvent): void => {
    if(!event.defaultPrevented&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==="f") {event.preventDefault();this.openSearch();return;}
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !this.doc) return;
    const target = event.target as HTMLElement;
    if (target.closest("input,textarea,select,button,[contenteditable=true]") || window.getSelection()?.toString()) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === " " || event.code === "Space") { this.releaseNavigationOnUserInput(); return; }
    if (["ArrowLeft", "PageUp"].includes(event.key)) { event.preventDefault(); this.releaseNavigationOnUserInput(); this.stepPage(-1); }
    else if (["ArrowRight", "PageDown"].includes(event.key)) { event.preventDefault(); this.releaseNavigationOnUserInput(); this.stepPage(1); }
    else if (event.key === "Home") { event.preventDefault(); this.releaseNavigationOnUserInput(); this.gotoPage(1); }
    else if (event.key === "End") { event.preventDefault(); this.releaseNavigationOnUserInput(); this.gotoPage(this.doc.numPages); }
  };
  private onScroll = (): void => {
    if (this.wheelZoomState) return;
    this.queueScrollSync();
    const committed = this.committedZoomScroll;
    if (committed && committed.top === this.scrollEl.scrollTop && committed.left === this.scrollEl.scrollLeft) return;
    this.committedZoomScroll = null;
    if (this.isPinching()) return;
    this.cancelScrollSave();
    this.savePositionTimer = window.setTimeout(() => {
      this.savePositionTimer = null;
      if (!this.isPinching() && !this.wheelZoomState) this.saveReadingState();
    }, 250);
  };

  private queueScrollSync(): void {
    if (this.scrollSyncFrame) return;
    this.scrollSyncFrame = requestAnimationFrame(() => {
      this.scrollSyncFrame = 0;
      if (this.destroyed || !this.doc || this.wheelZoomState || this.pinchState) return;
      const geometry = this.measureScrollGeometry();
      if (!geometry) return;
      const previous = this.currentPage;
      this.syncCurrentPageFromScroll(geometry);
      this.captureLocation(geometry);
      if (previous === this.currentPage) this.syncDisplayPageControls();
      this.enqueueEligibleVisibleUpgrades(100, true);
    });
  }

  private cancelScrollSave(): void {
    if (this.savePositionTimer !== null) window.clearTimeout(this.savePositionTimer);
    this.savePositionTimer = null;
  }

  private cancelScrollSync(): void {
    if (this.scrollSyncFrame) cancelAnimationFrame(this.scrollSyncFrame);
    this.scrollSyncFrame = 0;
    this.committedZoomScroll = null;
    this.cancelScrollSave();
  }
  private async applyRestoredState(initialLoad = false): Promise<void> {
    const saved = this.restoredState;
    if (!saved || saved.path !== this.loadedPath) return;
    this.restoredState = null;
    if (saved.referenceId && this.doc instanceof PageCollectionDocument && saved.position) {
      const page = collectionPageIndex(this.doc.pageCollection,saved.referenceId); if (page) saved.position.page=page;
    }
    if (saved.pdfPageId && this.doc instanceof EditedPdfDocument && saved.position) {
      const index = this.doc.edits.pages.findIndex(entry => entry.id === saved.pdfPageId); if (index >= 0) saved.position.page = index + 1;
    }
    this.continuous = this.plugin.store.settings.readingMode !== "paged";
    this.layout = !this.continuous && this.plugin.store.settings.doublePage ? "spread" : "single";
    if (saved.scale !== undefined) {
      this.widthFit = null;
      if (saved.scale !== this.scale) this.applyScale(saved.scale, false);
    }
    const page = Math.min(this.pages.size, saved.position?.page ?? 1);
    this.reflowPages(page);
    const fitMode = saved.fitMode ?? (initialLoad && saved.scale === undefined ? "initial" : undefined);
    const previous = this.scale;
    if (fitMode) {
      this.widthFit = { mode: fitMode, viewportWidth: 0 };
      await this.fitPageWidth(fitMode, page);
    }
    if (saved.position) await this.restoreHistoryLocation({ ...saved.position, page, left: saved.position.left * this.scale / previous }, false);
    else await this.renderPageUnit(this.currentPage);
  }

  setScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.clearWheelZoom();
    const previous = this.scale;
    const location = this.doc ? this.captureLocation() : null;
    this.applyScale(Math.max(PDF_MIN_SCALE, Math.min(PDF_MAX_SCALE, scale)), true);
    if (location) void this.restoreHistoryLocation({ ...location, left: location.left * this.scale / previous }, false);
  }

  private syncPageLayersToScale(rec: PageRecord, nextW: number, nextH: number): void {
    if (!rec.renderedWidth || !rec.renderedHeight) return;
    const sx = nextW / rec.renderedWidth, sy = nextH / rec.renderedHeight;
    if (sx === 1 && sy === 1) {
      this.clearPageLayerScaleSync(rec);
      return;
    }
    const scale = `scale(${sx}, ${sy})`;
    for (const layer of [rec.annLayer, rec.handlesLayer]) {
      layer.style.transformOrigin = "0 0";
      layer.style.transform = scale;
    }
    const rotation = rec.textLayer.dataset.mainRotation;
    const rotationTransform = rotation === "90" ? " rotate(90deg) translateY(-100%)"
      : rotation === "180" ? " rotate(180deg) translate(-100%, -100%)"
      : rotation === "270" ? " rotate(270deg) translateX(-100%)" : "";
    rec.textLayer.style.transformOrigin = "0 0";
    rec.textLayer.style.transform = scale + rotationTransform;

    for (const layer of rec.wrapper.querySelectorAll<HTMLElement>(PAGE_SCALE_CONTAINERS)) {
      layer.dataset.msScaleLocked = "1";
      layer.style.right = layer.style.bottom = "auto";
      layer.style.width = `${rec.renderedWidth}px`;
      layer.style.height = `${rec.renderedHeight}px`;
      layer.style.transformOrigin = "0 0";
      layer.style.transform = scale;
      if (layer.classList.contains("ms-extend-layer") && rec.wrapper.classList.contains("ms-extend-margin")) {
        const baseWidth = rec.baseViewport?.width ?? rec.renderedWidth;
        layer.style.setProperty("--ms-extend-margin-width", `${baseWidth * EXTEND_MARGIN_WIDTH_RATIO}px`);
      }
    }

    // 贴边层随页面改变宽度，仅缩放其纵向坐标。
    for (const item of rec.wrapper.querySelectorAll<HTMLElement>(PAGE_SCALE_ITEMS)) {
      const top = parseFloat(item.dataset.msBaseTop ?? item.style.top);
      if (Number.isFinite(top)) {
        item.dataset.msBaseTop ??= String(top);
        item.style.top = `${top * sy}px`;
      }
      if (item.classList.contains("ms-region-fold")) {
        const height = parseFloat(item.dataset.msBaseHeight ?? item.style.height);
        if (Number.isFinite(height)) {
          item.dataset.msBaseHeight ??= String(height);
          item.style.height = `${height * sy}px`;
        }
      }
    }
  }

  private clearPageLayerScaleSync(rec: PageRecord): void {
    if (!rec.annLayer.style.transform) return;
    for (const layer of [rec.annLayer, rec.handlesLayer, rec.textLayer]) {
      layer.style.transform = layer.style.transformOrigin = "";
    }
    for (const layer of rec.wrapper.querySelectorAll<HTMLElement>(PAGE_SCALE_CONTAINERS)) {
      if (!layer.dataset.msScaleLocked) continue;
      layer.style.right = layer.style.bottom = layer.style.width = layer.style.height = "";
      layer.style.transform = layer.style.transformOrigin = "";
      layer.style.removeProperty("--ms-extend-margin-width");
      delete layer.dataset.msScaleLocked;
    }
    for (const item of rec.wrapper.querySelectorAll<HTMLElement>(PAGE_SCALE_ITEMS)) {
      if (item.dataset.msBaseTop !== undefined) item.style.top = `${item.dataset.msBaseTop}px`;
      if (item.dataset.msBaseHeight !== undefined) item.style.height = `${item.dataset.msBaseHeight}px`;
      delete item.dataset.msBaseTop;
      delete item.dataset.msBaseHeight;
    }
  }

  private applyScale(scale: number, saveDefault: boolean): void {
    if (!Number.isFinite(scale)) return;
    this.clearWheelZoom();
    this.widthFit = null;
    this.navigationRevision++;
    this.navigationPage = null;
    this.pendingLocation = null;
    this.clearNavigationAnchors();
    this.scale = Number(scale.toFixed(3));
    if (saveDefault) { this.plugin.store.settings.scale = this.scale; this.plugin.store.save(); this.app.workspace.requestSaveLayout(); }
    if (this.scaleEl) this.scaleEl.textContent = Math.round(this.scale * 100) + "%";
    // 仅重渲当前视口内页；视口外页置 -1，待滚动/observer 自然重渲（性能优化 C）
    for (const [num, rec] of this.pages) {
      const size = this.pageSizes.get(num);
      if (size) {
        const nextW = Math.floor(size.w * this.scale);
        const nextH = Math.floor(size.h * this.scale);
        rec.wrapper.style.width = `${nextW}px`;
        rec.wrapper.style.height = `${nextH}px`;
        // 行布局使用新页边宽度。旧留白层在缩放锁内保留自己的基准宽度。
        if (rec.wrapper.classList.contains("ms-extend-margin")) {
          rec.wrapper.style.setProperty("--ms-extend-margin-width", `${size.w * this.scale * EXTEND_MARGIN_WIDTH_RATIO}px`);
        }
        // 双缓冲过渡：旧位图按新尺寸 CSS 拉伸占位，避免新帧提交前露白边或跳动
        if (this.visiblePages.has(num) && rec.canvas.width > 0 && rec.canvas.height > 0) {
          rec.canvas.style.width = `${nextW}px`;
          rec.canvas.style.height = `${nextH}px`;
          this.syncPageLayersToScale(rec, nextW, nextH);
          this.annController.refreshPenSelection(num);
        }
      }
      if (this.visiblePages.has(num)) {
        if (rec.renderedScale !== this.scale || (rec.renderPromise && rec.renderingScale !== this.scale)) {
          void this.renderPage(num);
        }
      } else if (rec.canvas.width || rec.renderPromise || rec.viewport || this.queuedPageRenders.has(num)) {
        this.releasePage(num, rec);
      }
    }
    this.enqueueEligibleVisibleUpgrades(80, false);
  }

  setScaleAtPoint(scale: number, anchorPage: number, anchorU: number, anchorV: number, clientX: number, clientY: number): void {
    if (!Number.isFinite(scale) || !this.doc) return;
    this.clearWheelZoom();
    this.clearNavigationAnchors();
    const clamped = Math.max(PDF_MIN_SCALE, Math.min(PDF_MAX_SCALE, Number(scale.toFixed(3))));
    const anchorRec = this.pages.get(anchorPage);
    if (anchorRec && this.isPageShown(anchorPage) && !this.folded.has(anchorPage)) {
      this.visiblePages.add(anchorPage);
    }
    this.applyScale(clamped, false);
    this.plugin.store.settings.scale = this.scale;
    this.updateExtendScrollSpace();
    if (anchorRec && this.isPageShown(anchorPage) && !this.folded.has(anchorPage)) {
      const bounds = anchorRec.wrapper.getBoundingClientRect();
      const dx = bounds.left + anchorU * bounds.width - clientX;
      const dy = bounds.top + anchorV * bounds.height - clientY;
      const moveX = Number.isFinite(dx) && Math.abs(dx) > 0.01;
      const moveY = Number.isFinite(dy) && Math.abs(dy) > 0.01;
      if (moveX) this.scrollEl.scrollLeft += dx;
      if (moveY) this.scrollEl.scrollTop += dy;
    }
    this.committedZoomScroll = { top: this.scrollEl.scrollTop, left: this.scrollEl.scrollLeft };
    this.cancelScrollSave();
    this.captureLocation();
    this.syncDisplayPageControls();
    if (!this.workspaceChrome || this.readingStateListeners.size === 0) {
      this.plugin.store.save();
    }
    this.saveReadingState();
  }

  private zoomFromWheel(event: WheelEvent): void {
    if (!this.doc || this.isPinching()) return;
    const pixels = readerWheelPixels(event, this.scrollEl);
    if (!pixels) return;
    event.preventDefault();
    const previous = this.getScale();
    const scale = Math.max(PDF_MIN_SCALE, Math.min(PDF_MAX_SCALE, Number((previous * Math.exp(-pixels * .002)).toFixed(3))));
    const { clientX: x, clientY: y } = event;
    let state = this.wheelZoomState;
    if (!state) {
      if (scale === previous) return;
      state = this.startWheelZoom(x, y);
      if (!state) return;
    } else if (state.x !== x || state.y !== y) {
      // 用上一帧的逆变换定位光标，无需读取已变换的 DOM。
      const ratio = previous / state.bounds.scale;
      const anchor = this.findZoomAnchor(
        state.originX + (x - state.originX - state.dx) / ratio,
        state.originY + (y - state.originY - state.dy) / ratio,
        state.bounds.pages,
      );
      if (!anchor) return;
      state.anchor = anchor;
    }
    if (scale !== previous) {
      const ratio = scale / previous;
      const translation = this.clampPreviewTranslation(state.bounds, scale, state.anchor, x, y, state.originX, state.originY);
      state.dx = translation?.x ?? state.dx * ratio + (x - state.originX) * (1 - ratio);
      state.dy = translation?.y ?? state.dy * ratio + (y - state.originY) * (1 - ratio);
      state.scale = scale;

      // 锚点页立即更新，供同一事件内的坐标读取。其余预览行每帧更新一次。
      const row = state.rows.get(this.pageRows.get(state.anchor.page)!);
      if (row) this.paintWheelZoomRow(state, row);
      if (!state.frame) {
        state.frame = requestAnimationFrame(() => {
          state.frame = 0;
          this.paintWheelZoom(state);
        });
      }
    }
    state.x = x;
    state.y = y;
    window.clearTimeout(state.timer);
    state.timer = window.setTimeout(this.commitWheelZoom, WHEEL_ZOOM_SETTLE_MS);
  }

  private startWheelZoom(x: number, y: number): WheelZoomState | null {
    const view = this.scrollEl.getBoundingClientRect();
    const rows = this.captureZoomPreviewRows(view);
    const bounds = this.captureZoomBounds(view, rows);
    const anchor = this.findZoomAnchor(x, y, bounds.pages);
    if (!anchor) return null;
    this.navigationRevision++;
    this.navigationPage = null;
    this.pendingLocation = null;
    this.clearNavigationAnchors();
    this.cancelScrollSync();
    const state = this.wheelZoomState = {
      scale: this.scale, x, y, originX: x, originY: y, dx: 0, dy: 0, anchor, bounds,
      rows: new Map(rows.map(row => [row.el, row])),
      timer: 0, frame: 0, observedDuringPreview: new Set(),
    };
    for (const row of rows) {
      row.el.style.transformOrigin = `${x - row.left}px ${y - row.top}px`;
    }
    window.addEventListener("blur", this.clearWheelZoom);
    return state;
  }

  private captureZoomPreviewRows(view: DOMRect): ZoomPreviewRow[] {
    const unit = this.unitPages(this.currentPage);
    const step = this.layout === "spread" ? 2 : 1;
    const origin = this.pageRowClientOrigin();
    // 预量最小倍率下仍可能进入视口的邻行，手势中无需扫描整份文档。
    const reach = view.height * this.scale / PDF_MIN_SCALE;
    const first = this.continuous ? this.rowPageAtOffset(view.top - reach - origin) : unit[0];
    const last = this.continuous ? this.rowPageAtOffset(view.bottom + reach - origin) : unit[0];
    const rows: ZoomPreviewRow[] = [];
    for (let page = first; page <= last; page += step) {
      const row = this.pageRows.get(page);
      if (!row || row.hidden) continue;
      const { left, top } = row.getBoundingClientRect();
      rows.push({ el: row, left, top });
    }
    return rows;
  }

  private captureZoomBounds(view: DOMRect, previewRows: ZoomPreviewRow[]): ZoomBoundsSnapshot {
    const scroll = this.scrollEl;
    const style = getComputedStyle(scroll);
    const padding = {
      left: parseFloat(style.paddingLeft) || 0, right: parseFloat(style.paddingRight) || 0,
      top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0,
    };
    const gap = parseFloat(style.rowGap) || 0;
    const pages = new Map<number, DOMRect>();
    const rows: ZoomBoundsSnapshot["rows"] = new Map();
    const previewPages = new Set(previewRows.map(row => Number(row.el.dataset.firstPage)));
    const step = this.layout === "spread" ? 2 : 1;
    const first = this.continuous ? 1 : this.unitPages(this.currentPage)[0];
    const end = this.continuous ? this.pages.size : first;
    const total = { height: 0, folded: 0, rows: 0 };
    let lastRow: ZoomRowSize = { widths: [], height: 0, folded: false };
    let widestRow = lastRow, maxWidth = 0;
    const margin = this.getMarginCommentArea() ? EXTEND_MARGIN_WIDTH_RATIO : 0;
    for (let page = first; page <= end; page += step) {
      const size: ZoomRowSize = { widths: [], height: 0, folded: false };
      const capture = previewPages.has(page);
      for (let number = page; number < page + step && number <= this.pages.size; number++) {
        const dimensions = this.pageSizes.get(number);
        if (!dimensions) continue;
        size.widths.push(dimensions.w);
        if (this.folded.has(number)) size.folded = true;
        else {
          size.height = Math.max(size.height, dimensions.h);
          if (capture) pages.set(number, this.pages.get(number)!.wrapper.getBoundingClientRect());
        }
      }
      if (capture) rows.set(page, { size, before: { ...total } });
      total.height += size.height;
      total.folded += Number(size.folded && !size.height);
      total.rows++;
      lastRow = size;
      const width = size.widths.reduce((sum, value) => sum + value, 0);
      if (width > maxWidth) { widestRow = size; maxWidth = width; }
    }
    // 留白拆分段的逻辑页末端位于物理页内，沿用原始手势平移。
    const split = this.getExtendNotes().length > 0 && this.getDisplayPages().some(entry => entry.noteId && this.isPageShown(entry.page));
    return {
      left: view.left + scroll.clientLeft, top: view.top + scroll.clientTop,
      width: scroll.clientWidth, height: scroll.clientHeight, padding, gap, scale: this.scale,
      pages, rows, total, widestRow, lastRow, margin, canClamp: !split,
    };
  }

  private clampPreviewTranslation(bounds: ZoomBoundsSnapshot, targetScale: number, anchor: ZoomAnchor,
    x: number, y: number, originX: number, originY: number): { x: number; y: number } | null {
    if (!bounds.canClamp) return null;
    const index = this.layout === "spread" ? (anchor.page - 1) % 2 : 0;
    const row = bounds.rows.get(anchor.page - index);
    const start = bounds.pages.get(anchor.page);
    if (!row || !start) return null;
    const { padding, gap, total, margin } = bounds;
    const pageWidth = (width: number) => Math.floor(width * targetScale);
    const rowWidth = (size: ZoomRowSize) => size.widths.reduce((sum, width) =>
      sum + pageWidth(width) + width * targetScale * margin, Math.max(0, size.widths.length - 1) * gap);
    const width = pageWidth(row.size.widths[index]);
    const height = Math.floor(this.pageSizes.get(anchor.page)!.h * targetScale);
    const contentWidth = rowWidth(row.size);
    const innerWidth = bounds.width - padding.left - padding.right;
    const left = padding.left + Math.max(0, (innerWidth - contentWidth) / 2) +
      (index ? pageWidth(row.size.widths[0]) + row.size.widths[0] * targetScale * margin + gap : 0);
    const maxLeft = Math.max(0, rowWidth(bounds.widestRow) - innerWidth);

    const rowStackHeight = (offset: ZoomRowOffset) =>
      Math.floor(offset.height * targetScale) + offset.folded * FOLDED_PAGE_HEIGHT;
    const top = padding.top + rowStackHeight(row.before) + row.before.rows * gap;
    const lastHeight = Math.max(Math.floor(bounds.lastRow.height * targetScale), bounds.lastRow.folded ? FOLDED_PAGE_HEIGHT : 0);
    const tail = Math.max(0, bounds.height - lastHeight);
    const maxTop = Math.max(0, padding.top + rowStackHeight(total) + Math.max(0, total.rows - 1) * gap +
      (tail ? gap + tail : 0) + padding.bottom - bounds.height);
    const scrollLeft = Math.max(0, Math.min(maxLeft, left + anchor.u * width - (x - bounds.left)));
    const scrollTop = Math.max(0, Math.min(maxTop, top + anchor.v * height - (y - bounds.top)));
    const ratio = targetScale / bounds.scale;
    return {
      x: bounds.left + left - scrollLeft - originX - (start.left - originX) * ratio,
      y: bounds.top + top - scrollTop - originY - (start.top - originY) * ratio,
    };
  }

  private paintWheelZoomRow(state: WheelZoomState, row: ZoomPreviewRow): void {
    row.el.style.transform = `translate3d(${state.dx}px, ${state.dy}px, 0) scale(${state.scale / this.scale})`;
  }

  private paintWheelZoom(state: WheelZoomState): void {
    const anchorRow = this.pageRows.get(state.anchor.page);
    for (const row of state.rows.values()) {
      if (row.el !== anchorRow) this.paintWheelZoomRow(state, row);
    }
    const label = Math.round(state.scale * 100) + "%";
    if (this.scaleEl && this.scaleEl.textContent !== label) this.scaleEl.textContent = label;
  }

  private clearWheelZoom = (): void => {
    const state = this.wheelZoomState;
    if (!state) return;
    this.wheelZoomState = null;
    window.clearTimeout(state.timer);
    if (state.frame) cancelAnimationFrame(state.frame);
    window.removeEventListener("blur", this.clearWheelZoom);
    for (const { el: row } of state.rows.values()) {
      row.style.transform = "";
      row.style.transformOrigin = "";
    }
    if (this.scaleEl) this.scaleEl.textContent = Math.round(this.scale * 100) + "%";
    // 预览期间的交叉比基于变换后的坐标。解除变换后重新取样。
    for (const target of state.observedDuringPreview) {
      this.observer?.unobserve(target);
      this.observer?.observe(target);
    }
    if (this.queuedPageRenders.size) queueMicrotask(() => this.drainPageRenders());
  };

  private commitWheelZoom = (): void => {
    const state = this.wheelZoomState;
    if (!state) return;
    const { scale, anchor, x, y } = state;
    this.setScaleAtPoint(scale, anchor.page, anchor.u, anchor.v, x, y);
  };

  private findZoomAnchor(cx: number, cy: number, pages: ReadonlyMap<number, DOMRect>): ZoomAnchor | null {
    let best: { page: number; rect: DOMRect; dist: number } | null = null;
    for (const [num, rect] of pages) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      const dx = cx < rect.left ? rect.left - cx : cx > rect.right ? cx - rect.right : 0;
      const dy = cy < rect.top ? rect.top - cy : cy > rect.bottom ? cy - rect.bottom : 0;
      const dist = dx * dx + dy * dy;
      if (dist === 0) {
        return { page: num, u: (cx - rect.left) / rect.width, v: (cy - rect.top) / rect.height };
      }
      if (!best || dist < best.dist) best = { page: num, rect, dist };
    }
    if (!best) return null;
    return {
      page: best.page,
      u: (cx - best.rect.left) / best.rect.width,
      v: (cy - best.rect.top) / best.rect.height,
    };
  }

  private applyPinchPreview(): void {
    const state = this.pinchState;
    if (!state) return;
    const ratio = state.currentScale / Math.max(0.001, state.startScale);
    const translation = this.clampPreviewTranslation(state.bounds, state.currentScale, state.anchor,
      state.lastCenter.x, state.lastCenter.y, state.startCenter.x, state.startCenter.y);
    const tx = translation?.x ?? state.lastCenter.x - state.startCenter.x;
    const ty = translation?.y ?? state.lastCenter.y - state.startCenter.y;
    for (const row of state.rows) {
      row.el.style.transformOrigin = `${state.startCenter.x - row.left}px ${state.startCenter.y - row.top}px`;
      row.el.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`;
      row.el.style.willChange = "transform";
    }
  }

  private clearPinchPreview(): void {
    if (this.pinchFrame) {
      cancelAnimationFrame(this.pinchFrame);
      this.pinchFrame = 0;
    }
    if (this.pinchState) {
      for (const row of this.pinchState.rows) {
        row.el.style.transform = "";
        row.el.style.transformOrigin = "";
        row.el.style.willChange = "";
      }
    }
  }

  private clearPinchState = (): void => {
    this.clearPinchPreview();
    if (this.pinchState && this.scaleEl) {
      this.scaleEl.textContent = Math.round(this.scale * 100) + "%";
    }
    this.pinchState = null;
    this.pinchSettling = false;
    if (this.queuedPageRenders.size) queueMicrotask(() => this.drainPageRenders());
    this.pinchPointers.clear();
    window.removeEventListener("pointermove", this.onPinchPointerMove, true);
    window.removeEventListener("pointerup", this.onPinchPointerEnd, true);
    window.removeEventListener("pointercancel", this.onPinchPointerEnd, true);
    window.removeEventListener("blur", this.clearPinchState);
  };

  isPinching(): boolean {
    return this.pinchState !== null || this.pinchSettling || this.pinchPointers.size >= 2;
  }

  private onPinchPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || !this.doc || this.destroyed) return;
    if (this.pinchPointers.size === 0 && (event.target as Element | null)?.closest("button,input,textarea,select,[contenteditable=true]")) return;
    this.pinchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pinchPointers.size === 1) {
      window.addEventListener("pointermove", this.onPinchPointerMove, true);
      window.addEventListener("pointerup", this.onPinchPointerEnd, true);
      window.addEventListener("pointercancel", this.onPinchPointerEnd, true);
      window.addEventListener("blur", this.clearPinchState);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.clearWheelZoom();
    this.cancelScrollSave();
    this.annController?.abortActiveGestures();
    this.extendNotes.cancelActiveGesture();
    if (this.pinchPointers.size >= 3) {
      this.clearPinchPreview();
      if (this.scaleEl) this.scaleEl.textContent = Math.round(this.scale * 100) + "%";
      this.pinchState = null;
      this.pinchSettling = true;
      return;
    }
    if (this.pinchSettling) return;
    const [a, b] = [...this.pinchPointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const view = this.scrollEl.getBoundingClientRect();
    const rows = this.captureZoomPreviewRows(view);
    const bounds = this.captureZoomBounds(view, rows);
    const anchor = this.findZoomAnchor(cx, cy, bounds.pages);
    if (!anchor) return;
    this.releaseNavigationOnUserInput();
    this.pinchState = {
      startDistance: Math.max(1, dist),
      startCenter: { x: cx, y: cy },
      lastCenter: { x: cx, y: cy },
      startScale: this.scale,
      currentScale: this.scale,
      anchor, bounds, rows,
    };
  };

  private onPinchPointerMove = (event: PointerEvent): void => {
    if (!this.pinchPointers.has(event.pointerId)) return;
    this.pinchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pinchSettling) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const state = this.pinchState;
    if (!state || this.pinchPointers.size !== 2) return;
    event.preventDefault();
    event.stopPropagation();
    const [a, b] = [...this.pinchPointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (!Number.isFinite(dist) || dist <= 0) return;
    const rawScale = state.startScale * (dist / state.startDistance);
    if (!Number.isFinite(rawScale)) return;
    state.currentScale = Math.max(0.3, Math.min(4, Number(rawScale.toFixed(3))));
    state.lastCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (this.scaleEl) this.scaleEl.textContent = Math.round(state.currentScale * 100) + "%";
    if (!this.pinchFrame) {
      this.pinchFrame = requestAnimationFrame(() => {
        this.pinchFrame = 0;
        this.applyPinchPreview();
      });
    }
  };

  private onPinchPointerEnd = (event: PointerEvent): void => {
    if (!this.pinchPointers.has(event.pointerId)) return;
    this.pinchPointers.delete(event.pointerId);
    if (this.pinchState && this.pinchPointers.size < 2) {
      const state = this.pinchState;
      this.clearPinchPreview();
      this.pinchState = null;
      this.pinchSettling = this.pinchPointers.size > 0;
      if (event.type !== "pointercancel" && Number.isFinite(state.currentScale)) {
        this.setScaleAtPoint(state.currentScale, state.anchor.page, state.anchor.u, state.anchor.v, state.lastCenter.x, state.lastCenter.y);
      } else if (this.scaleEl) {
        this.scaleEl.textContent = Math.round(this.scale * 100) + "%";
      }
    }
    if (this.pinchPointers.size === 0) {
      this.clearPinchState();
    }
  };

  /** Includes the whole spread; a manually zoomed page keeps its scale on pane changes. */
  isFittedToWidth(): boolean {
    if (!this.doc || this.wheelZoomState || !this.scrollEl.clientWidth) return false;
    if (this.widthFit) return true;
    const pages = this.unitPages(this.captureLocation().page);
    const style = getComputedStyle(this.scrollEl);
    const gap = Math.max(0, parseFloat(style.getPropertyValue("--ms-page-gap")) || 0);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const width = pages.reduce((sum, page) => sum + (this.pages.get(page)?.wrapper.getBoundingClientRect().width ?? 0) * (this.getMarginCommentArea() ? 1.4 : 1), 0);
    return width > 0 && Math.abs(width + Math.max(0, pages.length - 1) * gap + padding - this.scrollEl.clientWidth) < 4;
  }

  fitWidth(): Promise<void> {
    this.clearWheelZoom();
    return this.fitPageWidth("width");
  }

  private refitAfterResize(): boolean {
    const fit = this.widthFit;
    const width = this.scrollEl.clientWidth;
    if (this.destroyed || this.wheelZoomState || !fit || this.fitPending || this.navigationPage !== null ||
        width <= PDF_MIN_FIT_VIEWPORT_WIDTH || width === fit.viewportWidth) return false;
    void this.fitPageWidth(fit.mode);
    return true;
  }

  private async fitPageWidth(mode: PdfWidthFit, openingPage?: number): Promise<void> {
    if (!this.doc || this.scrollEl.clientWidth <= PDF_MIN_FIT_VIEWPORT_WIDTH) return;
    const doc = this.doc;
    const revision = this.loadRevision;
    const navigationRevision = this.navigationRevision;
    const fitRevision = ++this.fitRevision;
    this.fitPending = fitRevision;
    const pages = this.unitPages(openingPage ?? this.captureLocation().page);
    try {
      const loaded = await Promise.all(pages.map((page) => doc.getPage(page)));
      const viewportWidth = this.scrollEl.clientWidth;
      if (revision !== this.loadRevision || fitRevision !== this.fitRevision || navigationRevision !== this.navigationRevision ||
          this.destroyed || viewportWidth <= PDF_MIN_FIT_VIEWPORT_WIDTH) return;
      const width = loaded.reduce((sum, page) => sum + this.getPageViewport(page, 1).width * (this.getMarginCommentArea() ? 1.4 : 1), 0);
      const style = getComputedStyle(this.scrollEl);
      const gap = Math.max(0, parseFloat(style.getPropertyValue("--ms-page-gap")) || 0);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const available = viewportWidth - padding - Math.max(0, pages.length - 1) * gap;
      if (width <= 0 || available <= 0) return;
      const widthScale = Math.floor(1000 * available / width) / 1000;
      const scale = Math.max(0.3, mode === "initial" ? Math.min(PDF_INITIAL_MAX_SCALE, widthScale) : widthScale);
      const previous = this.scale;
      if (scale !== previous) {
        const location = openingPage === undefined ? this.captureLocation() : null;
        this.applyScale(scale, false);
        if (location) void this.restoreHistoryLocation({ ...location, left: location.left * scale / previous }, false);
      }
      this.widthFit = { mode, viewportWidth };
      if (openingPage === undefined) this.saveReadingState();
    } catch {
      // 页面在测宽期间关闭或切换时，保留原缩放。
    } finally {
      if (this.fitPending === fitRevision) {
        this.fitPending = 0;
        if (navigationRevision !== this.navigationRevision) this.refitAfterResize();
      }
    }
  }

  private setCurrentPage(num: number): void {
    const changed=this.currentPage!==num;
    this.currentPage = num;
    const unit = this.unitPages(num);
    if (this.prevPageEl) this.prevPageEl.disabled = !this.doc || (unit[0] ?? 1) <= 1;
    if (this.nextPageEl) this.nextPageEl.disabled = !this.doc || (unit[unit.length - 1] ?? 1) >= this.doc.numPages;
    this.syncDisplayPageControls();
    this.plugin.viewEvents?.onPageChange?.(num);
    if(changed)for(const listener of this.currentPageListeners)listener();
  }
  private syncDisplayPageControls():void {
    if (this.wheelZoomState) return;
    const entries = this.getDisplayPages();
    this.updateExtendScrollSpace(entries);
    const total=entries.length,current=this.doc?this.currentDisplayPage(entries):1;
    if(this.pageInfoEl){
      const input=this.pageInfoEl as HTMLInputElement;
      if(input.value!==String(current))input.value=String(current);
      if(input.max!==String(total||1))input.max=String(total||1);
    }
    if(this.pageTotalEl&&this.pageTotalEl.textContent!==`/ ${total}`)this.pageTotalEl.textContent=`/ ${total}`;
    if(total!==(this.doc?.numPages??0)){if(this.prevPageEl)this.prevPageEl.disabled=current<=1;if(this.nextPageEl)this.nextPageEl.disabled=current>=total;}
  }

  /** Let a short last page or Extend segment reach the viewport top instead of bottom-clamping. */
  private updateExtendScrollSpace(entries = this.getDisplayPages()):void {
    if(!this.scrollEl || this.wheelZoomState)return;
    let index = entries.length - 1;
    while (index >= 0 && !this.isPageShown(entries[index].page)) index--;
    const last = entries[index];
    const split=!!last&&entries.some(entry=>entry.page===last.page&&entry.noteId);
    const rowHeight=last?(this.pageRows.get(last.page)?.offsetHeight??last.height*this.scale):0;
    const remainingHeight=Math.max(0,rowHeight-(split?last.top*this.scale:0));
    const tail=last?Math.max(0,this.scrollEl.clientHeight-remainingHeight):0;
    const active=split||tail>0;
    if(this.extendScrollTail?.px!==tail)this.scrollEl.style.setProperty("--ms-extend-scroll-tail",`${tail}px`);
    if(this.extendScrollTail?.active!==active)this.scrollEl.classList.toggle("ms-extend-scroll-tail",active);
    this.extendScrollTail={px:tail,active};
  }

  gotoPage(num: number): void {
    void this.navigateToReference(num, [], undefined, false);
  }

  /** Record the old view before expanding/rendering; return only after the destination is usable. */
  async navigateToReference(pageNum: number, rects: PdfRect[], coordinateSpace?: Annotation["pdfCoordinateSpace"], _smooth = false): Promise<boolean> {
    if (!this.doc || !Number.isFinite(pageNum) || this.destroyed) return false;
    const loadRevision = this.loadRevision;
    await this.notebookSyncPending;
    if (!this.doc || this.destroyed || loadRevision !== this.loadRevision) return false;
    this.clearWheelZoom();
    const page = Math.max(1, Math.min(this.doc.numPages, Math.floor(pageNum)));
    const rec = this.pages.get(page);
    if (!rec) return false;
    this.pendingLocation = null;
    const revision = ++this.navigationRevision;
    this.navigationHistory.record(this.captureLocation());
    this.clearNavigationAnchors();
    this.updateHistoryButtons();
    this.navigationPage = page;
    try {
      this.showPageUnit(page);
      if (this.folded.has(page)) this.toggleFold(page);
      await this.renderPageUnit(page);
      if (this.destroyed || loadRevision !== this.loadRevision || revision !== this.navigationRevision || rec.renderedScale !== this.scale) return false;
      const resolved = this.computeNavigationTarget({ page, rects, coordinateSpace });
      if (resolved) {
        this.scrollToNavigationTarget({
          page,
          targetTop: resolved.targetTop,
          targetLeft: resolved.targetLeft,
        });
      }
      this.setCurrentPage(page);
      this.saveReadingState();
      return true;
    } finally { this.finishNavigation(revision); }
  }

  /** Single projection gate for overlays and source jumps, including legacy sidecars. */
  projectRect(pageNum: number, rect: PdfRect, coordinateSpace?: Annotation["pdfCoordinateSpace"]): CssRect | null {
    const rec = this.pages.get(pageNum);
    if (!rec) return null;
    if (coordinateSpace !== "pdf") {
      const projected = legacyRectToCssRect(rect, this.getPagePdfHeight(pageNum), this.scale);
      if (!projected) return null;
      const extend = (value: CssRect): CssRect => {
        const down = (rec.viewport as any)?.extendDown ?? ((y: number) => y);
        return {...value, top: down(value.top), height: down(value.top+value.height)-down(value.top)};
      };
      const rotation = this.getPdfPageRotation(pageNum);
      if (rotation) {
        const width = this.getPagePdfWidth(pageNum) * this.scale, height = this.getPagePdfHeight(pageNum) * this.scale;
        const a = projectPagePoint({x:projected.left/width,y:projected.top/height},this.crop,rotation),b = projectPagePoint({x:(projected.left+projected.width)/width,y:(projected.top+projected.height)/height},this.crop,rotation);
        return extend({left:Math.min(a.x,b.x)*(rec.baseViewport?.width ?? rec.canvas.clientWidth),top:Math.min(a.y,b.y)*(rec.baseViewport?.height ?? rec.canvas.clientHeight),width:Math.abs(a.x-b.x)*(rec.baseViewport?.width ?? rec.canvas.clientWidth),height:Math.abs(a.y-b.y)*(rec.baseViewport?.height ?? rec.canvas.clientHeight)});
      }
      return extend({ ...projected, left: projected.left - this.crop.left * this.getPagePdfWidth(pageNum) * this.scale,
        top: projected.top - this.crop.top * this.getPagePdfHeight(pageNum) * this.scale });
    }
    return rec.viewport ? pdfRectToCssRect(rect, rec.viewport, { width: rec.canvas.clientWidth, height: rec.canvas.clientHeight }) : null;
  }

  private referenceBounds(page: number, rects: PdfRect[], space?: Annotation["pdfCoordinateSpace"]): CssRect | null {
    const rec = this.pages.get(page);
    if (!rec?.viewport) return null;
    const projected = rects.map((rect) => this.projectRect(page, rect, space)).filter((rect): rect is CssRect => rect !== null);
    const reference = unionCssRects(projected);
    if (!reference) return null;
    const canvas = rec.canvas.getBoundingClientRect();
    const canonical = space === "pdf" ? rects : projected.map((rect) => clientRectToPdfRect({ ...rect,
      left: canvas.left + rect.left, top: canvas.top + rect.top, right: canvas.left + rect.left + rect.width,
      bottom: canvas.top + rect.top + rect.height }, canvas, rec.viewport!)).filter((rect): rect is PdfRect => rect !== null);
    const hits: CssRect[] = [];
    for (const span of Array.from(rec.textLayer.querySelectorAll("span"))) {
      for (const client of Array.from(span.getClientRects())) {
        const candidate = clientRectToPdfRect(client, canvas, rec.viewport);
        if (candidate && canonical.some((rect) => pdfRectsIntersect(rect, candidate, 2))) hits.push({
          left: client.left - canvas.left, top: client.top - canvas.top, width: client.width, height: client.height });
      }
    }
    const text = unionCssRects(hits);
    // On 90°/270° rotated pages a single text span runs vertically, so a partial-line
    // highlight is much shorter than the full span; only snap vertically when heights match.
    return text && Math.abs(text.height - reference.height) <= Math.max(8, reference.height * 0.5)
      ? { ...reference, top: text.top, height: text.height }
      : reference;
  }

  private canMeasureLocation(): boolean {
    return !!this.scrollEl?.isConnected && this.scrollEl.clientHeight > 0 && this.scrollEl.clientWidth > 0
      && /^(auto|scroll|overlay)$/.test(getComputedStyle(this.scrollEl).overflowY);
  }
  private clearNavigationAnchors(): void {
    this.locationAnchor = null;
  }
  private finishNavigation(revision: number): void {
    if (revision !== this.navigationRevision) return;
    this.navigationPage = null;
    // 先提交跳转目标，再用最终阅读位置重新适配窗格。
    this.refitAfterResize();
  }
  private releaseNavigationOnUserInput(): void {
    this.navigationRevision++;
    this.navigationPage = null;
    this.pendingLocation = null;
    this.clearNavigationAnchors();
    this.queueScrollSync();
    this.refitAfterResize();
  }
  private pageRowClientOrigin(): number {
    const row = this.pageRows.get(1);
    // offsetTop 共用同一参照，首行矩形用于换算到视口坐标。
    return row ? row.getBoundingClientRect().top - row.offsetTop : 0;
  }

  private measureScrollGeometry(): PdfScrollGeometry | null {
    if (!this.canMeasureLocation()) return null;
    return {
      viewport: this.scrollEl.getBoundingClientRect(),
      rowOrigin: this.continuous ? this.pageRowClientOrigin() : 0,
    };
  }

  /** 连续模式的行按页码与 offsetTop 同序，分页模式只读当前行。 */
  private rowPageAtOffset(offset: number): number {
    const step = this.layout === "spread" ? 2 : 1;
    let low = 0, high = Math.floor((this.pages.size - 1) / step);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.pageRows.get(mid * step + 1)!.offsetTop <= offset) low = mid;
      else high = mid - 1;
    }
    return low * step + 1;
  }

  private syncCurrentPageFromScroll({ viewport, rowOrigin }: PdfScrollGeometry): void {
    if (!this.continuous || this.navigationPage !== null || this.hasLocationAnchor()) return;
    let bestPage: number | null = null;
    let bestRatio = -1;
    let currentRatio = -1;
    const step = this.layout === "spread" ? 2 : 1;
    for (let page = this.rowPageAtOffset(viewport.top - rowOrigin); page <= this.pages.size; page += step) {
      const row = this.pageRows.get(page)!;
      const top = row.offsetTop + rowOrigin;
      if (top >= viewport.bottom) break;
      for (const num of this.unitPages(page)) {
        const height = this.pages.get(num)!.wrapper.offsetHeight;
        const visibleH = Math.max(0, Math.min(top + height, viewport.bottom) - Math.max(top, viewport.top));
        const ratio = visibleH / Math.max(1, height);
        if (num === this.currentPage) currentRatio = ratio;
        if (visibleH > 0 && ratio > bestRatio) {
          bestRatio = ratio;
          bestPage = num;
        }
      }
    }
    if (bestPage !== null && (!this.unitPages(bestPage).includes(this.currentPage) || currentRatio <= 0) && bestRatio > currentRatio + 0.001) {
      this.setCurrentPage(bestPage);
    }
  }
  getNavigationDebugState(): {
    hasSmoothNavigation: boolean;
    hasLocationAnchor: boolean;
    pendingSettleTimerCount: number;
    pendingRafCount: number;
  } {
    return {
      hasSmoothNavigation: false,
      hasLocationAnchor: this.locationAnchor !== null,
      pendingSettleTimerCount: 0,
      pendingRafCount: 0,
    };
  }
  private computeNavigationTarget(target: {
    page: number;
    rects?: PdfRect[];
    coordinateSpace?: Annotation["pdfCoordinateSpace"];
    location?: PdfReadingLocation;
  }): { targetTop: number; targetLeft: number } | null {
    const rec = this.pages.get(target.page);
    if (!rec || !this.canMeasureLocation() || !this.isPageShown(target.page)) return null;
    const scroll = this.scrollEl.getBoundingClientRect();
    const maxTop = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    if (target.location) {
      const bounds = rec.wrapper.getBoundingClientRect();
      const targetTop = Math.max(0, Math.min(maxTop,
        this.scrollEl.scrollTop + bounds.top - scroll.top + target.location.pageOffset * bounds.height));
      return { targetTop, targetLeft: target.location.left };
    }
    const bounds = this.referenceBounds(target.page, target.rects ?? [], target.coordinateSpace);
    const canvas = rec.canvas.getBoundingClientRect();
    const wrapper = rec.wrapper.getBoundingClientRect();
    const targetTop = Math.max(0, Math.min(maxTop,
      this.scrollEl.scrollTop + (bounds ? canvas.top + bounds.top + bounds.height / 2 - scroll.top - this.scrollEl.clientHeight / 2 : wrapper.top - scroll.top)));
    const targetLeft = bounds && canvas.width > this.scrollEl.clientWidth
      ? this.scrollEl.scrollLeft + canvas.left + bounds.left + bounds.width / 2 - scroll.left - this.scrollEl.clientWidth / 2
      : this.scrollEl.scrollLeft;
    return { targetTop, targetLeft };
  }
  private establishLocationAnchor(page: number, location?: PdfReadingLocation): void {
    const rec = this.pages.get(page);
    if (!rec || !this.scrollEl) return;
    const destination = rec.wrapper.getBoundingClientRect();
    const loc: PdfReadingLocation = location
      ? { ...location }
      : {
          page,
          pageOffset: (this.scrollEl.getBoundingClientRect().top - destination.top) / Math.max(1, destination.height),
          left: this.scrollEl.scrollLeft,
        };
    this.lastLocation = { ...loc };
    this.locationAnchor = {
      page,
      top: this.scrollEl.scrollTop,
      left: this.scrollEl.scrollLeft,
      width: this.scrollEl.clientWidth,
      height: this.scrollEl.clientHeight,
      location: loc,
    };
  }
  private scrollToNavigationTarget(params: {
    page: number;
    location?: PdfReadingLocation;
    targetTop: number;
    targetLeft: number;
  }): void {
    this.scrollEl.scrollTo({
      top: params.targetTop,
      left: params.targetLeft,
      behavior: "instant" as ScrollBehavior,
    });
    this.establishLocationAnchor(params.page, params.location);
  }
  private hasLocationAnchor(): boolean {
    const anchor = this.locationAnchor;
    if (anchor && this.isPageShown(anchor.page) && Math.abs(this.scrollEl.scrollTop-anchor.top)<1 && Math.abs(this.scrollEl.scrollLeft-anchor.left)<1) return true;
    this.locationAnchor = null; return false;
  }
  private captureLocation(measured?: PdfScrollGeometry): PdfReadingLocation {
    if (this.pendingLocation) return { ...this.pendingLocation };
    // Host chrome can resize after restoration and trigger browser scroll anchoring.
    // Keep the requested reading point until ResizeObserver reapplies it; user input releases it.
    const anchor = this.locationAnchor;
    if (anchor && (anchor.width !== this.scrollEl.clientWidth || anchor.height !== this.scrollEl.clientHeight)) return { ...anchor.location };
    if (this.wheelZoomState || this.pinchState) return { ...this.lastLocation };
    const geometry = measured ?? this.measureScrollGeometry();
    if (!geometry) return { ...(this.restoredState?.position ?? this.lastLocation) };
    const { viewport: { top }, rowOrigin } = geometry;
    const rowPage = this.continuous ? this.rowPageAtOffset(top + 1 - rowOrigin) : this.currentPage;
    const unit = this.unitPages(rowPage);
    const page = this.hasLocationAnchor() ? this.locationAnchor!.page : unit.includes(this.currentPage) ? this.currentPage : unit[0];
    const rec = this.pages.get(page);
    if (!rec) return { page: 1, pageOffset: 0, left: this.scrollEl.scrollLeft };
    const bounds = rec.wrapper.getBoundingClientRect();
    this.lastLocation = { page, pageOffset: (top - bounds.top) / Math.max(1, bounds.height), left: this.scrollEl.scrollLeft };
    return { ...this.lastLocation };
  }
  /** Delete one annotation by id through the same path as the annotation menu. */
  deleteAnnotationById(id: string): boolean { return this.annController.deleteAnnotation(id); }
  canGoBack(): boolean { return this.navigationHistory.canBack; }
  canGoForward(): boolean { return this.navigationHistory.canForward; }
  async goBack(): Promise<void> { const target = this.navigationHistory.back(this.captureLocation()); this.updateHistoryButtons(); if (target) await this.restoreHistoryLocation(target); }
  async goForward(): Promise<void> { const target = this.navigationHistory.forward(this.captureLocation()); this.updateHistoryButtons(); if (target) await this.restoreHistoryLocation(target); }
  private async restoreHistoryLocation(target: PdfReadingLocation, _smooth = false): Promise<void> {
    this.clearWheelZoom();
    this.clearNavigationAnchors();
    const rec = this.pages.get(target.page);
    if (!rec) return;
    this.pendingLocation = { ...target }; this.lastLocation = { ...target };
    if (!this.canMeasureLocation()) { this.setCurrentPage(target.page); return; }
    const revision = ++this.navigationRevision;
    const loadRevision = this.loadRevision;
    this.navigationPage = target.page;
    try {
      this.showPageUnit(target.page);
      if (this.folded.has(target.page)) this.toggleFold(target.page);
      await this.renderPageUnit(target.page);
      if (this.destroyed || loadRevision !== this.loadRevision || revision !== this.navigationRevision || this.pages.get(target.page) !== rec) return;
      const resolved = this.computeNavigationTarget({ page: target.page, location: target });
      if (resolved) {
        this.scrollToNavigationTarget({
          page: target.page,
          location: target,
          targetTop: resolved.targetTop,
          targetLeft: resolved.targetLeft,
        });
      }
      this.pendingLocation = null;
      this.setCurrentPage(target.page);
    } finally { this.finishNavigation(revision); }
  }
  private updateHistoryButtons(): void {
    if (this.historyBackEl) this.historyBackEl.disabled = !this.navigationHistory.canBack;
    if (this.historyForwardEl) this.historyForwardEl.disabled = !this.navigationHistory.canForward;
  }

  // ===== 文件加载 =====
  async loadFileByPath(path: string, force = false, preserveEditHistory = false): Promise<void> {
    this.closePdfExport?.();this.closePdfExport=null;
    if (!force && this.loadedPath === path && this.doc) return;
    if (!force && this.pendingLoad?.path === path) return this.pendingLoad.promise;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || !["pdf","msref"].includes(file.extension.toLowerCase())) {
      new Notice("请选择 PDF 或重组文档");
      return;
    }
    this.clearWheelZoom();
    if (this.extendNotes.hasEditor()) await this.finishExtendEditing();
    const revision = ++this.loadRevision;
    this.resetPageRenders();
    this.setTocOpen(false);
    this.ocrRequest++;this.recognizedPages.clear();
    this.speech?.stop();
    this.loadAbort?.abort();
    const abort = this.loadAbort = new AbortController();
    this.filePath = path;
    const sameDocument = this.loadedPath === path;
    const preserveRegionMode = sameDocument || this.pendingLoad?.path === path;
    const promise = this.loadFile(file, revision, abort.signal, preserveEditHistory && sameDocument, preserveRegionMode);
    this.pendingLoad = { path, promise };
    try { await promise; }
    finally { if (this.pendingLoad?.promise === promise) this.pendingLoad = null; if (!this.syncingPageEdits) this.syncPdfPageEdits(); }
  }

  private async loadFile(file: TFile, revision: number, signal: AbortSignal, preserveEditHistory: boolean, preserveRegionMode: boolean): Promise<void> {
    const current = () => revision === this.loadRevision && !this.destroyed && !signal.aborted;
    let candidate: any = null;
    try {
      await this.annController.releaseDocument(preserveEditHistory, preserveRegionMode);
      if (!current()) return;
      await this.disposeDocument();
      if (!current()) return;
      this.searchRevision++;
      if (this.searchDebounce !== null) window.clearTimeout(this.searchDebounce);
      this.searchDebounce = null;
      this.pageTextCache.clear();
      this.searchTerm = "";
      this.searchHits = [];
      this.searchBoxEl?.remove();
      this.searchBoxEl = null;
      this.searchInputEl = null;
      this.searchCountEl = null;
      new Notice(`正在加载 ${file.name} …`);
      const buf = await this.app.vault.readBinary(file);
      if (!current()) return;
      const notebook = file.extension.toLowerCase() === "pdf" ? readNotebookMetadata(buf) : null;
      candidate = file.extension.toLowerCase() === "msref" ? await openPageCollectionDocument(this.plugin,buf,signal) : await loadPdf(buf, signal);
      const edits = this.plugin.store.getDocMeta(file.path).pdfPageEdits;
      if (file.extension.toLowerCase() === "pdf" && edits) candidate = new EditedPdfDocument(candidate, edits, signal, async (path,abort) => {
        const asset = this.app.vault.getAbstractFileByPath(path);
        if (!(asset instanceof TFile)) throw new Error(`插页源文件缺失：${path}`);
        return loadPdf(await this.app.vault.readBinary(asset),abort);
      });
      if (!current()) return;
      const first = await candidate.getPage(1);
      if (!current()) return;
      const base = (first.marginStudySourcePage ?? first).getViewport({ scale: 1 });
      await this.annController.loadForDoc(file.path, preserveEditHistory);
      if (!current()) return;
      this.doc = candidate;
      this.renderLoadRevision = revision;
      if (this.doc instanceof PageCollectionDocument) { const document=this.doc; document.onReferencesChanged=()=>{if(this.doc===document&&!this.destroyed)this.annController.refreshAll();}; }
      candidate = null;
      this.loadedPath = file.path;
      this.syncPdfDisplay();
      this.crop = readPageCrop(this.plugin.store.getDocMeta(file.path).pdfCrop);
      this.notebook = edits ? null : notebook;
      if (this.notebookTools) renderNotebookControls(this.notebookTools, this.notebook, (patch) => this.updateNotebook(patch));
      const activeLeaf = this.app.workspace?.activeLeaf;
      if (!activeLeaf || activeLeaf === this.leaf) this.plugin.activeReader = this;
      this.extendNotes.acceptLoaded();
      await this.buildPageShells({ w: base.width, h: base.height });
      if (!current()) return;
      if (this.tocEl && !this.tocEl.hidden) void this.renderToc(this.tocEl);
      for (const listener of this.pageChangeListeners) listener();
      this.plugin.refreshSidebar();
      new Notice(`已加载 ${this.doc.numPages} 页`);
      void this.plugin.ensureSplitLayout();
    } catch (error) {
      if (current()) {
        console.error(error);
        new Notice("PDF 加载失败：" + (error as Error).message);
      }
    } finally {
      if (candidate) await candidate.destroy().catch(() => {});
    }
  }

  private async disposeDocument(): Promise<void> {
    this.resetTextBoundary();
    this.clearWheelZoom();
    this.cancelScrollSync();
    this.setTocOpen(false);
    await this.finishExtendEditing(); this.extendNotes.reset();
    if (!this.applyingPageEdits) { this.closePageEditor?.(); this.closePageEditor = null; }
    this.cropEditorRevision++; this.closeCropEditor?.(); this.closeCropEditor = null;
    this.clearNavigationAnchors();
    this.pendingLocation = null; this.lastLocation = { page: 1, pageOffset: 0, left: 0 };
    this.navigationRevision++;
    this.navigationPage = null;
    this.navigationHistory.clear();
    this.updateHistoryButtons();
    this.observer?.disconnect();
    this.thumbObserver?.disconnect();
    for (const task of this.thumbTasks) { try { task.cancel(); } catch { /* noop */ } }
    this.thumbTasks.clear();
    for (const [num, rec] of this.pages) this.releasePage(num, rec);
    this.clearPinchState();
    this.pages.clear();
    this.pageTextContentCache.clear();
    this.pageTextColumnCache.clear();
    this.pageTextCache.clear();
    this.recognizedPages.clear();
    this.pageRows.clear();
    this.visiblePages.clear();
    this.pageSizes.clear();
    this.originalPageSizes.clear(); this.cropRevision++; this.applyingCrop = false; this.crop = { ...fullPageCrop };
    this.closeExtendPopover?.();
    this.loadedPath = null;
    this.syncPdfDisplay();
    this.widthFit = null;
    this.notebook = null;
    if (this.notebookTools) { clear(this.notebookTools); this.notebookTools.hidden = true; }
    const doc = this.doc;
    this.doc = null;
    clear(this.scrollEl);
    if (this.thumbPanel) clear(this.thumbPanel);
    if (doc) await doc.destroy().catch(() => {});
  }

  private speechSource(): (signal: AbortSignal) => AsyncGenerator<SpeechSection> {
    const doc = this.doc, revision = this.loadRevision;
    return async function* (this: ReaderView, signal: AbortSignal) {
      for (let number = 1; doc && number <= doc.numPages; number++) {
        if (signal.aborted || revision !== this.loadRevision || doc !== this.doc || this.destroyed) return;
        // Use the same ordered text/OCR layer the reader can select, and reveal
        // its source before queuing speech. Raw PDF producer order can interleave columns.
        await this.navigateToReference(number, [], undefined, false);
        if (signal.aborted || revision !== this.loadRevision) return;
        const layer = this.pages.get(number)?.textLayer;
        const text = Array.from(layer?.querySelectorAll("span:not(.markedContent)") ?? [])
          .map(span => span.textContent ?? "").join("\n") || this.pageTextCache.get(number) || "";
        yield { text, label: `第 ${number} 页` };
      }
    }.bind(this);
  }

  private async updateNotebook(patch: { style?: NotebookStyle; pageCount?: number }): Promise<void> {
    if (!this.loadedPath || !this.notebook) return;
    const path = this.loadedPath, state = this.getState(), file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error("笔记本文件已不存在");
    await updateNotebook(this.plugin, file, patch);
    if (this.destroyed || this.loadedPath !== path) return;
    this.restoredState = { path, scale: this.scale, fitMode: this.widthFit?.mode, layout: this.layout, continuous: this.continuous, position: state.position as PdfReadingLocation };
    await this.loadFileByPath(path, true);
  }

  private async buildPageShells(estimatedSize: { w: number; h: number }): Promise<void> {
    clear(this.scrollEl);
    this.pages.clear();
    this.visiblePages.clear();
    this.folded.clear();
    this.bookmarked.clear();
    const meta = notebookMeta(this.plugin.store.getDocMeta(this.filePath ?? ""));
    this.continuous = this.plugin.store.settings.readingMode !== "paged";
    this.layout = !this.continuous && this.plugin.store.settings.doublePage ? "spread" : "single";
    (meta.foldedPages ?? []).forEach((p) => this.folded.add(p));
    (meta.bookmarks ?? []).forEach((p) => this.bookmarked.add(p));
    for (let i = 1; i <= this.doc.numPages; i++) {
      const wrapper = el("div", { class: "ms-page", "data-page": String(i) });
      if (Platform.isMobile) wrapper.classList.add("ms-mobile-page");
      const entry = this.doc instanceof EditedPdfDocument ? this.doc.edits.pages[i - 1] : undefined;
      const original = entry && !entry.sourcePage ? {w:entry.width!,h:entry.height!} : estimatedSize;
      this.originalPageSizes.set(i, original);
      const width = original.w * (this.crop.right - this.crop.left), height = original.h * (this.crop.bottom - this.crop.top), rotated = this.getPdfPageRotation(i) % 180 !== 0;
      const size = { w: rotated ? height : width, h: rotated ? width : height };
      this.pageSizes.set(i, size);
      wrapper.style.width = `${Math.floor(size.w * this.scale)}px`;
      wrapper.style.height = `${Math.floor(size.h * this.scale)}px`;
      const bar = el("div", { class: "ms-page-bar" });
      const label = el("span", { class: "ms-page-num", text: `第 ${i} 页` });
      const foldBtn = el("button", { class: "ms-page-btn", title: "折叠 / 展开此页" });
      setIcon(foldBtn, "chevron-down");
      foldBtn.addEventListener("click", () => this.toggleFold(i));
      const bmBtn = el("button", { class: "ms-page-btn is-bm", title: "书签此页" });
      setIcon(bmBtn, "bookmark");
      bmBtn.addEventListener("click", () => this.toggleBookmark(i));
      bar.append(label, foldBtn, bmBtn);
      const reference = this.getPageReference(i);
      if (reference) {
        label.title = `${reference.sourcePath} · 第 ${reference.sourcePage} 页`; wrapper.dataset.referenceId = reference.id;
        const source = el("button",{class:"ms-page-btn",title:"查看原页面","aria-label":`查看第 ${i} 页的原页面`});setIcon(source,"arrow-up-right");source.addEventListener("click",()=>{void this.openPageSource(i).catch(error=>new Notice(String(error)));});bar.append(source);
      }
      const canvas = el("canvas", { class: "ms-page-canvas" }) as HTMLCanvasElement;
      canvas.width = canvas.height = 0;
      const textLayer = el("div", { class: "ms-text-layer" });
      const annLayer = el("div", { class: "ms-ann-layer" });
      const handlesLayer = el("div", { class: "ms-overlay-handles-layer" });
      wrapper.append(bar, canvas, textLayer, annLayer, handlesLayer);
      if (this.folded.has(i)) wrapper.classList.add("ms-page-folded");
      if (this.bookmarked.has(i)) wrapper.classList.add("ms-page-bookmarked");
      if (this.getBlankBackground()) wrapper.classList.add("ms-blank-bg");
      this.scrollEl.append(wrapper);
      this.pages.set(i, {
        wrapper,
        canvas,
        textLayer,
        annLayer,
        handlesLayer,
        renderedScale: -1,
        renderTask: null,
        textTask: null,
        renderPromise: null,
        renderingScale: null,
        revision: 0,
        lastUsed: 0,
        viewport: null,
        baseViewport: null,
      });
      this.observer?.observe(wrapper);
    }
    this.reflowPages(1);
    if (this.restoredState?.path === this.loadedPath) await this.applyRestoredState(true);
    else await this.renderPageUnit(1);
  }

  // ===== 单页渲染与有上限的页面缓存 =====
  refreshOcr(clearRecognized = false):void {
    this.clearWheelZoom();
    if(clearRecognized){this.ocrRequest++;this.recognizedPages.clear();}
    this.pageTextCache.clear();
    this.pageTextContentCache.clear();
    this.pageTextColumnCache.clear();
    for(const rec of this.pages.values()){this.cancelPage(rec);rec.renderingScale=null;rec.renderedScale=-1;rec.textLayoutKey=undefined;}
    for(const page of new Set([...this.visiblePages,...this.unitPages(this.currentPage)]))void this.renderPage(page);
  }
  async recognizeCurrentPage():Promise<void> {
    const doc=this.doc,pageNum=this.currentPage,path=this.loadedPath,revision=this.loadRevision,request=++this.ocrRequest;
    const current=()=>!!doc&&this.doc===doc&&this.loadedPath===path&&this.loadRevision===revision&&this.ocrRequest===request&&!this.destroyed;
    if(!doc||!path)return;
    if(this.plugin.store.settings.appleOcrEngine===false){new Notice("请先在阅读设置中启用 OCR");return;}
    const canvas=document.createElement("canvas");
    try{
      const page=await doc.getPage(pageNum);if(!current())return;
      const base=this.getPageViewport(page,1),scale=Math.min(2,Math.sqrt(MAX_PAGE_PIXELS/Math.max(1,base.width*base.height))),viewport=this.getPageViewport(page,scale);
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);const context=canvas.getContext("2d");if(!context)throw new Error("无法渲染页面");
      await page.render({canvasContext:context,viewport}).promise;if(!current())return;
      const words=await recognizeImage(this.app,canvas.toDataURL("image/png"),true,current);if(!current())return;
      this.recognizedPages.set(pageNum,words);this.refreshOcr();
      if(this.searchTerm)void this.runSearch(this.searchTerm);
      new Notice(words.length?`已识别第 ${pageNum} 页`:`第 ${pageNum} 页未识别到文字`);
    }catch(error){if(current())new Notice("识别失败："+String(error));}
    finally{canvas.width=canvas.height=0;}
  }
  renderPage(pageNum: number): Promise<void> {
    const promise = this.queuePageRender(pageNum, true);
    this.drainPageRenders();
    return promise;
  }

  private queuePageRender(pageNum: number, explicit: boolean): Promise<void> {
    if (this.pinchState || this.wheelZoomState) return Promise.resolve();
    const rec = this.pages.get(pageNum);
    if (!rec || !this.doc || this.destroyed || this.renderLoadRevision !== this.loadRevision ||
        this.folded.has(pageNum) || !this.isPageShown(pageNum)) return Promise.resolve();
    rec.lastUsed = Date.now();
    const active = this.activePageRenders.get(pageNum);
    if (active && rec.renderingScale === this.scale) {
      active.explicit ||= explicit;
      return active.promise;
    }
    if (active && rec.renderingScale !== null) this.cancelPage(rec);
    const queued = this.queuedPageRenders.get(pageNum);
    if (queued) {
      queued.explicit ||= explicit;
      return queued.promise;
    }
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    this.queuedPageRenders.set(pageNum, { loadRevision: this.loadRevision, explicit, promise, resolve });
    return promise;
  }

  private drainPageRenders(): void {
    if (this.pinchState || this.wheelZoomState || this.destroyed || this.renderLoadRevision !== this.loadRevision) return;
    while (this.activePageRenders.size < MAX_CONCURRENT_PAGE_RENDERS) {
      let next: [number, PageRenderRequest] | undefined;
      for (const entry of this.queuedPageRenders) {
        const [page, request] = entry;
        if (this.activePageRenders.has(page)) continue;
        if (request.explicit) { next = entry; break; }
        if (!next || Math.abs(page - this.currentPage) < Math.abs(next[0] - this.currentPage)) next = entry;
      }
      if (!next) return;
      const [page, request] = next;
      this.queuedPageRenders.delete(page);
      const rec = this.pages.get(page);
      if (!rec || !this.doc || request.loadRevision !== this.loadRevision || this.folded.has(page) || !this.isPageShown(page) ||
          (!request.explicit && page !== this.navigationPage && !this.visiblePages.has(page))) {
        request.resolve();
        continue;
      }
      this.activePageRenders.set(page, request);
      const rendering = this.renderPageNow(page, rec);
      void rendering.finally(() => {
        if (rec.renderPromise === rendering) rec.renderPromise = null;
        if (this.activePageRenders.get(page) === request) {
          this.activePageRenders.delete(page);
          request.resolve();
          this.drainPageRenders();
        }
      });
    }
  }

  private dropQueuedRender(page: number): void {
    const request = this.queuedPageRenders.get(page);
    this.queuedPageRenders.delete(page);
    request?.resolve();
  }

  private cancelOffscreenRender(page: number, rec: PageRecord): void {
    if (page === this.navigationPage) return;
    if (!this.queuedPageRenders.get(page)?.explicit) this.dropQueuedRender(page);
    if (this.activePageRenders.get(page)?.explicit === false && rec.renderingScale !== null) {
      this.cancelPage(rec);
      this.releaseAllOffscreenCanvases(page);
    }
  }

  private resetPageRenders(): void {
    for (const page of this.queuedPageRenders.keys()) this.dropQueuedRender(page);
    for (const [page, request] of this.activePageRenders) {
      const rec = this.pages.get(page);
      if (rec) this.cancelPage(rec);
      this.releaseAllOffscreenCanvases(page);
      request.resolve();
    }
    this.activePageRenders.clear();
  }

  private renderPageNow(pageNum: number, rec: PageRecord): Promise<void> {
    const doc = this.doc;
    const scale = this.scale;
    const budgetSnap = this.getMemoryBudget();
    const curShare = Math.min(budgetSnap.maxPagePixels, Math.floor(budgetSnap.hardTotalPixels / Math.max(2, this.getRenderableVisiblePageCount() * 2)));
    const curNativeDpr = Math.min(window.devicePixelRatio || 1, budgetSnap.mobileLowRes ? 1.25 : Infinity);
    const canUpgradeResolution = this.canPageUpgrade(pageNum, rec, curShare, curNativeDpr);
    const needsUpgrade = this.pendingUpgradePages.has(pageNum) || canUpgradeResolution;
    if (rec.renderedScale === scale && !needsUpgrade) return Promise.resolve();
    const revision = rec.revision;
    const loadRevision = this.loadRevision;
    rec.renderingScale = scale;
    // getPage、文本和图片元数据请求没有 cancel()。取消时结束当前渲染对它们的等待。
    const cancelled = new Promise<undefined>(resolve => { rec.cancelPendingRenderIO = () => resolve(undefined); });
    const current = () => !this.destroyed && !this.wheelZoomState && this.doc === doc && this.loadRevision === loadRevision &&
      this.pages.get(pageNum) === rec && rec.revision === revision;
    const promise = (async () => {
      let bufferCanvas: HTMLCanvasElement | null = null;
      let composedCanvas: HTMLCanvasElement | null = null;
      let bufferCommitted = false;
      try {
        if (!current()) return;
        const page = await Promise.race([doc.getPage(pageNum), cancelled]);
        if (!current() || !page) return;
        const original = (page.marginStudySourcePage ?? page).getViewport({ scale: 1 });
        this.originalPageSizes.set(pageNum, { w: original.width, h: original.height });
        const baseViewport = this.getPageViewport(page, scale);
        const extendGaps = this.extendNotes.gaps(pageNum, baseViewport, scale);
        const foldBands = regionFoldBands(this, pageNum, baseViewport);
        const viewport = extendProjection(baseViewport, extendGaps, foldBands);
        const ocrWords = this.recognizedPages.get(pageNum);
        const textLayoutKey = [
          scale,
          Math.round(baseViewport.width * 100),
          Math.round(baseViewport.height * 100),
          baseViewport.rotation ?? 0,
          Math.round(viewport.width * 100),
          Math.round(viewport.height * 100),
          this.cropRevision,
          this.getPdfPageRotation(pageNum),
          extendGaps.map(g => `${Math.round(g.y * 100)}:${Math.round(g.height * 100)}`).join(","),
          foldBands.map(b => `${Math.round(b.top * 100)}:${Math.round(b.bottom * 100)}:${Math.round(b.height * 100)}`).join(","),
          ocrWords ? `ocr:${ocrWords.length}:${this.ocrRequest}` : "ocr:0",
        ].join("|");
        const canReuseTextLayer = rec.textLayoutKey === textLayoutKey && rec.renderedScale === scale && rec.textLayer.isConnected;
        const budget = this.getMemoryBudget();
        const hasComposite = this.extendNotes.hasComposite(pageNum, baseViewport);
        // 统一尺寸口径：DPR 限幅与实际分配使用同一组尺寸（含合成态源+目标瞬时总面积）
        const srcW = Math.max(1, viewport.width);
        const srcH = Math.max(1, baseViewport.height);
        const dstW = Math.max(1, viewport.width);
        const dstH = Math.max(1, viewport.height);
        const srcArea = srcW * srcH;
        const compositePeakArea = hasComposite ? srcArea + dstW * dstH : srcArea;
        const visibleCount = this.getRenderableVisiblePageCount();
        const perPageShare = Math.min(budget.maxPagePixels, Math.floor(budget.hardTotalPixels / Math.max(2, visibleCount * 2)));
        const nativeDpr = Math.min(window.devicePixelRatio || 1, budget.mobileLowRes ? 1.25 : Infinity);
        const soloTargetDpr = this.computeTargetDpr(compositePeakArea, budget.maxPagePixels, nativeDpr);
        const targetDpr = this.computeTargetDpr(compositePeakArea, perPageShare, nativeDpr);

        // 硬预算回收：分配离屏画布前先驱逐非可见页并同步物理归零
        const desiredPeakPixels = Math.ceil(compositePeakArea * targetDpr * targetDpr);
        this.evictOffscreenPages(desiredPeakPixels, pageNum);
        let availablePixels = Math.max(0, budget.hardTotalPixels - this.getTotalActivePixels());
        let downsampledPlaceholder = false;
        const hasOldBitmap = rec.canvas.width > 0 && rec.canvas.height > 0;
        // 极端内存压力兜底：仅当确认降采样后新图能达到可读性下限时才允许压缩旧画布，绝不为了放弃渲染而毁掉清晰旧图
        const minNeededPixels = Math.ceil(compositePeakArea * MIN_DEGRADED_DPR * MIN_DEGRADED_DPR);
        if (hasOldBitmap && availablePixels < minNeededPixels && rec.canvas.width * rec.canvas.height > PLACEHOLDER_SHRINK_THRESHOLD_PIXELS) {
          const oldPixels = rec.canvas.width * rec.canvas.height;
          const projectedAvailable = Math.max(0, budget.hardTotalPixels - (this.getTotalActivePixels() - oldPixels + PLACEHOLDER_SHRINK_THRESHOLD_PIXELS));
          const projectedAllowed = Math.min(perPageShare, projectedAvailable);
          const projectedDpr = projectedAllowed > 0 ? Math.min(targetDpr, Math.sqrt(projectedAllowed / compositePeakArea)) : 0;
          const canRenderReadableAfterShrink = projectedDpr >= MIN_DOUBLE_BUFFER_DPR && Math.floor(srcW * projectedDpr) >= 1 && Math.floor(srcH * projectedDpr) >= 1;
          if (canRenderReadableAfterShrink) {
            downsampledPlaceholder = this.downsampleOnscreenPlaceholder(rec, budget.hardTotalPixels);
            availablePixels = Math.max(0, budget.hardTotalPixels - this.getTotalActivePixels());
          }
        }
        const allowedPixels = Math.min(perPageShare, availablePixels);
        // 严禁任何下限突破预算：dpr 严格受 allowedPixels / compositePeakArea 上界约束
        const dpr = allowedPixels > 0 ? Math.min(targetDpr, Math.sqrt(allowedPixels / compositePeakArea)) : 0;
        const bufW = Math.floor(srcW * dpr);
        const bufH = Math.floor(srcH * dpr);
        const dstHpx = hasComposite && bufH > 0 ? Math.max(1, Math.floor(dstH * (bufH / Math.max(1, srcH)))) : 0;
        const exactNeedPixels = bufW >= 1 && bufH >= 1 ? (hasComposite ? bufW * bufH + bufW * dstHpx : bufW * bufH) : Infinity;

        // 若低于可读性下限或剩余预算不足：有旧位图时放弃该页双缓冲（保留原清晰旧位图 CSS 拉伸占位，0 白闪），并登记空闲自动升级
        if (
          (hasOldBitmap && dpr < MIN_DOUBLE_BUFFER_DPR) ||
          bufW < 1 ||
          bufH < 1 ||
          this.getTotalActivePixels() + exactNeedPixels > budget.hardTotalPixels
        ) {
          this.lastRenderBudget.set(pageNum, {
            dpr: 0,
            targetDpr: nativeDpr,
            compositePeakArea,
            degraded: true,
            downsampledPlaceholder,
            skippedDoubleBuffer: true,
            allocationFailed: false,
            allocatedPixels: 0,
            hardBudgetPixels: budget.hardTotalPixels,
          });
          if (soloTargetDpr >= MIN_DOUBLE_BUFFER_DPR) {
            this.queuePageUpgrade(pageNum, soloTargetDpr);
            this.scheduleIdleUpgrade();
          }
          this.recordPeakPixels();
          return;
        }
        const degraded = dpr < nativeDpr - 1e-4 || downsampledPlaceholder;

        // 双缓冲离屏渲染：安全分配并校验尺寸与 2D 上下文，失败一律保留旧位图不替换 DOM
        const alloc = this.allocateOffscreenCanvas(bufW, bufH, budget.hardTotalPixels, viewport.width, baseViewport.height);
        if (!alloc) {
          this.lastRenderBudget.set(pageNum, {
            dpr,
            targetDpr: nativeDpr,
            compositePeakArea,
            degraded: true,
            downsampledPlaceholder,
            skippedDoubleBuffer: false,
            allocationFailed: true,
            allocatedPixels: 0,
            hardBudgetPixels: budget.hardTotalPixels,
          });
          this.queuePageUpgrade(pageNum, targetDpr);
          this.scheduleIdleUpgrade();
          this.recordPeakPixels();
          return;
        }
        bufferCanvas = alloc.canvas;
        const context = alloc.ctx;
        this.registerOffscreenCanvas(pageNum, bufferCanvas);

        let bufferTextLayer: HTMLElement | null = null;
        if (!canReuseTextLayer) {
          bufferTextLayer = el("div", { class: "ms-text-layer" });
          bufferTextLayer.style.width = `${Math.floor(viewport.width)}px`;
          bufferTextLayer.style.height = `${Math.floor(viewport.height)}px`;
          bufferTextLayer.style.setProperty("--scale-factor", String(viewport.scale));
        }
        const task = page.render({ canvasContext: context, viewport: baseViewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        rec.renderTask = task;
        await task.promise;
        if (!current()) return;
        rec.renderTask = null;
        if (bufferTextLayer) {
          try {
            let text = this.getCachedTextContent(pageNum);
            if (text === undefined) {
              text = await Promise.race([page.getTextContent({ includeMarkedContent: true }), cancelled]);
              if (!current() || text === undefined) return;
              this.setCachedTextContent(pageNum, text);
            }
            // PDF.js 3 的流式入口在标记容器内落地字形。复用同一份缓存。
            const marked = text.items.some((item: { type?: string }) =>
              item.type === "beginMarkedContent" || item.type === "beginMarkedContentProps");
            const textContentSource = marked ? new ReadableStream({
              start(controller) {
                controller.enqueue(text);
                controller.close();
              },
            }) : text;
            rec.textTask = pdfjsLib.renderTextLayer({ textContentSource, container: bufferTextLayer, viewport: baseViewport });
            await rec.textTask.promise;
            const words=this.recognizedPages.get(pageNum);
            if(current()&&!bufferTextLayer.querySelector('span:not(.markedContent)')&&words){
              bufferTextLayer.removeAttribute("data-main-rotation");
              const fontFamily = "system-ui, sans-serif";
              for(const word of words){
                const width=word.w*viewport.width,height=word.h*baseViewport.height;
                if(!word.text.trim()||width<=0||height<=0)continue;
                const span=el("span",{text:word.text}),fontSize=height;
                span.style.cssText=`left:${word.x*viewport.width}px;top:${(1-word.y-word.h)*baseViewport.height}px;font-family:${fontFamily};font-size:${fontSize}px;line-height:1;height:${height}px;transform-origin:0 0;`;
                context.font=`${fontSize}px ${fontFamily}`;const measured=context.measureText(word.text).width;
                if(measured)span.style.transform=`scaleX(${width/measured})`;
                bufferTextLayer.append(span,document.createElement("br"));
              }
              if(words.length)this.pageTextCache.set(pageNum,mergeOcrWords(words));
            }
          } catch { /* 没有文字层的扫描 PDF 仍可阅读及区域摘录。 */ }
          if (!current()) return;
          bufferTextLayer.append(el("div", { class: "ms-text-end-of-content", "aria-hidden": "true" }));
        }
        let imageRects: import("../types").PdfRect[];
        if (rec.imageRects !== undefined) {
          imageRects = rec.imageRects;
        } else {
          try {
            const regions = await Promise.race([pdfImageRegions(page), cancelled]);
            if (!current() || !regions) return;
            imageRects = regions;
            rec.imageRects = imageRects;
          } catch {
            imageRects = [];
          }
        }
        if (!current()) return;

        // 离屏完成折叠/留白合成（零中间拷贝），合成前校验硬预算、失败保留旧位图
        let finalCanvas = bufferCanvas;
        if (hasComposite) {
          const ratio = bufferCanvas.height / Math.max(1, baseViewport.height);
          const expectedTargetPixels = bufferCanvas.width * Math.max(1, Math.floor(Math.max(1, viewport.height) * ratio));
          if (this.getTotalActivePixels() + expectedTargetPixels > budget.hardTotalPixels) {
            this.lastRenderBudget.set(pageNum, {
              dpr,
              targetDpr: nativeDpr,
              compositePeakArea,
              degraded: true,
              downsampledPlaceholder,
              skippedDoubleBuffer: true,
              allocationFailed: false,
              allocatedPixels: 0,
              hardBudgetPixels: budget.hardTotalPixels,
            });
            this.queuePageUpgrade(pageNum, targetDpr);
            this.scheduleIdleUpgrade();
            return;
          }
          composedCanvas = this.extendNotes.composeCanvas(pageNum, baseViewport, viewport, bufferCanvas);
          if (!composedCanvas) {
            this.lastRenderBudget.set(pageNum, {
              dpr,
              targetDpr: nativeDpr,
              compositePeakArea,
              degraded: true,
              downsampledPlaceholder,
              skippedDoubleBuffer: false,
              allocationFailed: true,
              allocatedPixels: 0,
              hardBudgetPixels: budget.hardTotalPixels,
            });
            this.queuePageUpgrade(pageNum, targetDpr);
            this.scheduleIdleUpgrade();
            return;
          }
          if (composedCanvas !== bufferCanvas) {
            this.registerOffscreenCanvas(pageNum, composedCanvas);
            this.releaseSingleOffscreenCanvas(pageNum, bufferCanvas);
            bufferCanvas = null;
            finalCanvas = composedCanvas;
          }
        }
        const finalAllocatedPixels = finalCanvas.width * finalCanvas.height;
        this.lastRenderBudget.set(pageNum, {
          dpr,
          targetDpr: nativeDpr,
          compositePeakArea,
          degraded,
          downsampledPlaceholder,
          skippedDoubleBuffer: false,
          allocationFailed: false,
          allocatedPixels: finalAllocatedPixels,
          hardBudgetPixels: budget.hardTotalPixels,
        });

        // 若因并发/跨页压力低于当前布局目标清晰度，登记空闲自动升级；达到目标清晰度则清除升级标记
        if (dpr < targetDpr - 0.01) {
          this.queuePageUpgrade(pageNum, targetDpr);
          this.scheduleIdleUpgrade();
        } else {
          this.pendingUpgradePages.delete(pageNum);
        }

        // 单帧原子替换：一次性切换 DOM 节点并同步各层尺寸与叠加层
        const prevCanvas = rec.canvas;
        const prevTextLayer = rec.textLayer;
        rec.baseViewport = baseViewport;
        rec.viewport = viewport;
        rec.imageRects = imageRects;
        this.pageSizes.set(pageNum, { w: viewport.width / scale, h: viewport.height / scale });
        rec.renderedWidth = Math.floor(viewport.width);
        rec.renderedHeight = Math.floor(viewport.height);
        rec.wrapper.style.width = rec.annLayer.style.width = rec.handlesLayer.style.width = `${rec.renderedWidth}px`;
        rec.wrapper.style.height = rec.annLayer.style.height = rec.handlesLayer.style.height = `${rec.renderedHeight}px`;
        this.clearPageLayerScaleSync(rec);
        prevCanvas.replaceWith(finalCanvas);
        if (bufferTextLayer) {
          if (this.activeTextBoundary?.parentElement === prevTextLayer) this.resetTextBoundary();
          prevTextLayer.replaceWith(bufferTextLayer);
          rec.textLayer = bufferTextLayer;
          rec.textLayoutKey = textLayoutKey;
        }
        rec.canvas = finalCanvas;
        prevCanvas.width = prevCanvas.height = 0;
        // finalCanvas 已转入在屏 rec.canvas，从离屏登记表移除（不归零）
        this.unregisterOffscreenCanvas(pageNum, finalCanvas);
        this.recordPeakPixels();
        bufferCommitted = true;
        if (bufferTextLayer) {
          try {
            const cached = this.pageTextColumnCache.get(pageNum);
            const order = orderTextColumns(rec.textLayer, baseViewport, cached?.key === textLayoutKey ? cached.order : undefined);
            if (!this.pinchState && this.pageTextContentCache.has(pageNum)) this.pageTextColumnCache.set(pageNum, { key: textLayoutKey, order });
          } catch { /* noop */ }
        }
        this.extendNotes.paint(pageNum, baseViewport);
        this.extendNotes.render(pageNum);
        renderRegionFolds(this, pageNum);
        rec.renderedScale = scale;
        if (this.searchTerm) this.applySearchHighlight(pageNum);
        this.annController.renderPage(pageNum);
      } catch (error: any) {
        if (current() && error?.name !== "RenderingCancelledException" && error?.name !== "AbortException") {
          console.error("MarginStudy render page:", error);
        }
      } finally {
        if (!bufferCommitted) {
          if (bufferCanvas) this.releaseSingleOffscreenCanvas(pageNum, bufferCanvas);
          if (composedCanvas && composedCanvas !== bufferCanvas) this.releaseSingleOffscreenCanvas(pageNum, composedCanvas);
        }
        if (rec.revision === revision) {
          rec.cancelPendingRenderIO = undefined;
          rec.renderTask = null;
          rec.textTask = null;
          rec.renderPromise = null;
          rec.renderingScale = null;
          if (this.wheelZoomState) this.wheelZoomState.observedDuringPreview.add(rec.wrapper);
          else this.evictOffscreenPages();
        }
      }
    })();
    rec.renderPromise = promise;
    return promise;
  }

  private onVisibilityChange = (): void => {
    if (document.hidden) this.clearWheelZoom();
    else this.enqueueEligibleVisibleUpgrades(80, false);
  };

  private getRenderableVisiblePageCount(): number {
    let count = 0;
    for (const num of this.visiblePages) {
      if (!this.isPageShown(num) || this.folded.has(num)) continue;
      const size = this.pageSizes.get(num);
      if (size && (size.w <= 0 || size.h <= 0)) continue;
      count++;
    }
    return Math.max(1, count);
  }

  private computeTargetDpr(compositePeakArea: number, sharePixels: number, nativeDpr: number): number {
    return Math.min(nativeDpr, Math.sqrt(Math.max(1, sharePixels) / Math.max(1, compositePeakArea)));
  }

  private queuePageUpgrade(pageNum: number, targetDpr: number): boolean {
    const quantized = Number(targetDpr.toFixed(4));
    const existing = this.pendingUpgradePages.get(pageNum);
    if (existing !== undefined && Math.abs(existing - quantized) < 1e-4) return false;
    this.pendingUpgradePages.set(pageNum, quantized);
    return true;
  }

  private targetDprForUpgrade(pageNum: number, curShare: number, nativeDpr: number): number | null {
    const prevBudget = this.lastRenderBudget.get(pageNum);
    if (!prevBudget) return null;
    const nextTargetDpr = this.computeTargetDpr(prevBudget.compositePeakArea, curShare, nativeDpr);
    if (prevBudget.allocationFailed) return nextTargetDpr;
    if (prevBudget.skippedDoubleBuffer) {
      return nextTargetDpr >= MIN_DOUBLE_BUFFER_DPR ? nextTargetDpr : null;
    }
    return prevBudget.dpr < nextTargetDpr - 0.01 ? nextTargetDpr : null;
  }

  private canPageUpgrade(pageNum: number, _rec: PageRecord, curShare: number, nativeDpr: number): boolean {
    return this.targetDprForUpgrade(pageNum, curShare, nativeDpr) !== null;
  }

  private enqueueEligibleVisibleUpgrades(delayMs = 80, debounce = false): void {
    if (this.destroyed || !this.doc || this.pinchState || this.wheelZoomState) return;
    const budget = this.getMemoryBudget();
    const visibleCount = this.getRenderableVisiblePageCount();
    const curShare = Math.min(budget.maxPagePixels, Math.floor(budget.hardTotalPixels / Math.max(2, visibleCount * 2)));
    const nativeDpr = Math.min(window.devicePixelRatio || 1, budget.mobileLowRes ? 1.25 : Infinity);
    let enqueued = false;
    for (const num of this.visiblePages) {
      if (!this.isPageShown(num) || this.folded.has(num)) continue;
      const rec = this.pages.get(num);
      if (!rec || rec.renderPromise) continue;
      const nextTarget = this.targetDprForUpgrade(num, curShare, nativeDpr);
      if (nextTarget !== null) {
        if (this.queuePageUpgrade(num, nextTarget)) enqueued = true;
      } else {
        this.pendingUpgradePages.delete(num);
      }
    }
    if (enqueued || this.pendingUpgradePages.size > 0) {
      this.scheduleIdleUpgrade(delayMs, debounce);
    }
  }

  private scheduleIdleUpgrade(delayMs = 80, debounce = false): void {
    if (this.destroyed || this.idleUpgradeRunning) return;
    if (this.idleUpgradeTimer !== null) {
      if (!debounce) return;
      window.clearTimeout(this.idleUpgradeTimer);
      this.idleUpgradeTimer = null;
    }
    this.idleUpgradeTimer = window.setTimeout(() => {
      this.idleUpgradeTimer = null;
      void this.runIdleUpgrade();
    }, delayMs);
  }

  private async runIdleUpgrade(): Promise<void> {
    if (this.destroyed || !this.doc || this.idleUpgradeRunning || this.pendingUpgradePages.size === 0) return;
    if (this.pinchState || this.wheelZoomState) {
      this.scheduleIdleUpgrade(80, false);
      return;
    }
    this.idleUpgradeRunning = true;
    try {
      const budget = this.getMemoryBudget();
      const candidates = [...this.pendingUpgradePages.keys()].filter(p => this.visiblePages.has(p) && this.isPageShown(p) && !this.folded.has(p));
      for (const pageNum of candidates) {
        if (this.destroyed || !this.doc || this.pinchState || this.wheelZoomState) return;
        const rec = this.pages.get(pageNum);
        if (!rec || rec.renderPromise) continue;
        // 二次核验：仅当此刻仍低于目标清晰度时才执行升级，避免无收益重绘
        const curShare = Math.min(budget.maxPagePixels, Math.floor(budget.hardTotalPixels / Math.max(2, this.getRenderableVisiblePageCount() * 2)));
        const nativeDpr = Math.min(window.devicePixelRatio || 1, budget.mobileLowRes ? 1.25 : Infinity);
        if (!this.canPageUpgrade(pageNum, rec, curShare, nativeDpr)) {
          this.pendingUpgradePages.delete(pageNum);
          continue;
        }
        // 先同步驱逐并物理释放所有非可见页，腾出完整单页预算后再升级清晰度
        this.evictOffscreenPages(budget.hardTotalPixels, pageNum);
        await this.renderPage(pageNum);
      }
    } finally {
      this.idleUpgradeRunning = false;
      if (!this.destroyed && this.doc && this.pendingUpgradePages.size > 0) {
        this.scheduleIdleUpgrade(80, false);
      }
    }
  }

  private getMemoryBudget() {
    const mobileLowRes = Platform.isMobile && this.plugin.store.settings.mobileLowRes !== false;
    return {
      mobileLowRes,
      hardTotalPixels: mobileLowRes ? MOBILE_HARD_TOTAL_PIXELS : DESKTOP_HARD_TOTAL_PIXELS,
      maxPagePixels: mobileLowRes ? MOBILE_MAX_PAGE_PIXELS : DESKTOP_MAX_PAGE_PIXELS,
      maxCachedPages: mobileLowRes ? MOBILE_MAX_CACHED_PAGES : DESKTOP_MAX_CACHED_PAGES,
    };
  }

  private getTotalCachedPixels(): number {
    let total = 0;
    for (const rec of this.pages.values()) {
      if (rec.canvas.width > 0 && rec.canvas.height > 0) total += rec.canvas.width * rec.canvas.height;
    }
    return total;
  }

  private getTotalActivePixels(): number {
    let total = this.getTotalCachedPixels();
    const counted = new Set<HTMLCanvasElement>();
    for (const rec of this.pages.values()) counted.add(rec.canvas);
    for (const set of this.activeOffscreenCanvases.values()) {
      for (const c of set) {
        if (!counted.has(c) && c.width > 0 && c.height > 0) {
          counted.add(c);
          total += c.width * c.height;
        }
      }
    }
    for (const c of this.activeTempCanvases) {
      if (!counted.has(c) && c.width > 0 && c.height > 0) {
        counted.add(c);
        total += c.width * c.height;
      }
    }
    return total;
  }

  private recordPeakPixels(): void {
    const total = this.getTotalActivePixels();
    if (total > this.peakTotalPixels) this.peakTotalPixels = total;
  }

  private registerOffscreenCanvas(pageNum: number, canvas: HTMLCanvasElement): void {
    let set = this.activeOffscreenCanvases.get(pageNum);
    if (!set) {
      set = new Set();
      this.activeOffscreenCanvases.set(pageNum, set);
    }
    set.add(canvas);
    this.recordPeakPixels();
  }

  private unregisterOffscreenCanvas(pageNum: number, canvas: HTMLCanvasElement): void {
    const set = this.activeOffscreenCanvases.get(pageNum);
    if (!set) return;
    set.delete(canvas);
    if (set.size === 0) this.activeOffscreenCanvases.delete(pageNum);
  }

  /** 先物理归零，确认 width===0 && height===0 后才销账，杜绝销账早于释放。 */
  private releaseSingleOffscreenCanvas(pageNum: number, canvas: HTMLCanvasElement): void {
    try { canvas.width = canvas.height = 0; } catch { /* noop */ }
    if (canvas.width === 0 && canvas.height === 0) {
      this.unregisterOffscreenCanvas(pageNum, canvas);
    }
  }

  private releaseAllOffscreenCanvases(pageNum: number): void {
    const set = this.activeOffscreenCanvases.get(pageNum);
    if (!set) return;
    for (const canvas of [...set]) {
      this.releaseSingleOffscreenCanvas(pageNum, canvas);
    }
  }

  private allocateOffscreenCanvas(
    width: number,
    height: number,
    hardBudgetPixels: number,
    cssWidth: number,
    cssHeight: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const pixels = w * h;
    if (this.getTotalActivePixels() + pixels > hardBudgetPixels) return null;
    const canvas = el("canvas", { class: "ms-page-canvas" }) as HTMLCanvasElement;
    canvas.style.width = `${Math.floor(cssWidth)}px`;
    canvas.style.height = `${Math.floor(cssHeight)}px`;
    try {
      canvas.width = 0;
      canvas.height = 0;
      canvas.width = w;
      canvas.height = h;
    } catch {
      try { canvas.width = canvas.height = 0; } catch { /* noop */ }
      return null;
    }
    if (canvas.width !== w || canvas.height !== h) {
      try { canvas.width = canvas.height = 0; } catch { /* noop */ }
      return null;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      try { canvas.width = canvas.height = 0; } catch { /* noop */ }
      return null;
    }
    return { canvas, ctx };
  }

  private downsampleOnscreenPlaceholder(rec: PageRecord, hardBudgetPixels: number): boolean {
    const oldW = rec.canvas.width, oldH = rec.canvas.height;
    const oldPixels = oldW * oldH;
    if (oldW <= 0 || oldH <= 0) return false;
    const remaining = hardBudgetPixels - this.getTotalActivePixels();
    const maxPlaceholderPixels = Math.min(PLACEHOLDER_SHRINK_THRESHOLD_PIXELS, remaining);
    if (maxPlaceholderPixels < 1 || oldPixels <= maxPlaceholderPixels) return false;
    const shrink = Math.min(0.25, Math.sqrt(maxPlaceholderPixels / oldPixels));
    const nextW = Math.max(1, Math.floor(oldW * shrink));
    const nextH = Math.max(1, Math.floor(oldH * shrink));
    const nextPixels = nextW * nextH;
    if (nextPixels > remaining || nextPixels >= oldPixels) return false;
    const placeholder = el("canvas", { class: "ms-page-canvas" }) as HTMLCanvasElement;
    placeholder.style.width = rec.canvas.style.width;
    placeholder.style.height = rec.canvas.style.height;
    let committed = false;
    try {
      placeholder.width = 0;
      placeholder.height = 0;
      placeholder.width = nextW;
      placeholder.height = nextH;
      if (placeholder.width !== nextW || placeholder.height !== nextH) {
        try { placeholder.width = placeholder.height = 0; } catch { /* noop */ }
        return false;
      }
      this.activeTempCanvases.add(placeholder);
      this.recordPeakPixels();
      const ctx = placeholder.getContext("2d");
      if (!ctx) {
        try { placeholder.width = placeholder.height = 0; } catch { /* noop */ }
        return false;
      }
      ctx.drawImage(rec.canvas, 0, 0, oldW, oldH, 0, 0, nextW, nextH);
      const prev = rec.canvas;
      prev.replaceWith(placeholder);
      rec.canvas = placeholder;
      prev.width = prev.height = 0;
      committed = true;
      return true;
    } catch {
      try { placeholder.width = placeholder.height = 0; } catch { /* noop */ }
      return false;
    } finally {
      if (!committed) {
        try { placeholder.width = placeholder.height = 0; } catch { /* noop */ }
      }
      if (committed || (placeholder.width === 0 && placeholder.height === 0)) {
        this.activeTempCanvases.delete(placeholder);
      }
    }
  }

  resetMemoryPeak(): void {
    this.peakTotalPixels = this.getTotalActivePixels();
  }

  getMemoryStats(): {
    cachedPixels: number;
    activeOffscreenPixels: number;
    currentTotalPixels: number;
    peakTotalPixels: number;
    hardBudgetPixels: number;
    maxPagePixels: number;
    cachedPages: number;
    pages: Record<number, { dpr: number; targetDpr: number; degraded: boolean; downsampledPlaceholder: boolean; skippedDoubleBuffer: boolean; allocationFailed: boolean; allocatedPixels: number; hardBudgetPixels: number }>;
  } {
    const budget = this.getMemoryBudget();
    const cachedPixels = this.getTotalCachedPixels();
    const currentTotalPixels = this.getTotalActivePixels();
    const offscreen = Math.max(0, currentTotalPixels - cachedPixels);
    let cachedPages = 0;
    for (const rec of this.pages.values()) if (rec.canvas.width > 0 && rec.canvas.height > 0) cachedPages++;
    const pages: Record<number, any> = {};
    for (const [k, v] of this.lastRenderBudget) pages[k] = { ...v };
    return {
      cachedPixels,
      activeOffscreenPixels: offscreen,
      currentTotalPixels,
      peakTotalPixels: Math.max(this.peakTotalPixels, currentTotalPixels),
      hardBudgetPixels: budget.hardTotalPixels,
      maxPagePixels: budget.maxPagePixels,
      cachedPages,
      pages,
    };
  }

  private getCachedTextContent(pageNum: number): any | undefined {
    const cached = this.pageTextContentCache.get(pageNum);
    if (cached === undefined) return undefined;
    // LRU touch：命中移至队尾
    this.pageTextContentCache.delete(pageNum);
    this.pageTextContentCache.set(pageNum, cached);
    return cached;
  }

  private setCachedTextContent(pageNum: number, textContent: any): void {
    if (this.pageTextContentCache.has(pageNum)) {
      this.pageTextContentCache.delete(pageNum);
    }
    this.pageTextContentCache.set(pageNum, textContent);
    while (this.pageTextContentCache.size > MAX_TEXT_CONTENT_CACHE_PAGES) {
      const oldest = this.pageTextContentCache.keys().next().value;
      if (oldest === undefined) break;
      this.pageTextContentCache.delete(oldest);
      this.pageTextColumnCache.delete(oldest);
    }
  }

  getRenderCacheStats(): { textContentCacheSize: number; imageRectsCachedPages: number } {
    let imageRectsCachedPages = 0;
    for (const rec of this.pages.values()) {
      if (rec.imageRects !== undefined) imageRectsCachedPages++;
    }
    return {
      textContentCacheSize: this.pageTextContentCache.size,
      imageRectsCachedPages,
    };
  }

  private cancelPage(rec: PageRecord): void {
    rec.revision++;
    rec.cancelPendingRenderIO?.();
    rec.cancelPendingRenderIO = undefined;
    try { rec.renderTask?.cancel(); } catch { /* noop */ }
    try { rec.textTask?.cancel(); } catch { /* noop */ }
    rec.renderTask = null;
    rec.textTask = null;
    rec.renderingScale = null;
  }

  private releasePage(pageNum: number, rec: PageRecord): void {
    this.dropQueuedRender(pageNum);
    const pending = rec.renderPromise;
    this.cancelPage(rec);
    this.clearPageLayerScaleSync(rec);
    this.extendNotes.releasePage(pageNum);
    this.annController?.releasePage(pageNum);
    rec.canvas.width = rec.canvas.height = 0;
    // 先物理归零该页所有在途离屏画布，归零后再从预算账本销账
    this.releaseAllOffscreenCanvases(pageNum);
    this.pendingUpgradePages.delete(pageNum);
    rec.renderedScale = -1;
    rec.renderedWidth = rec.renderedHeight = undefined;
    rec.textLayoutKey = undefined;
    rec.viewport = null; rec.baseViewport = null;
    rec.wrapper.querySelectorAll(":scope > .ms-extend-layer, :scope > .ms-region-fold, :scope > .ms-margin-notes").forEach(node => node.remove());
    rec.renderingScale = null;
    if (this.activeTextBoundary?.parentElement === rec.textLayer) this.resetTextBoundary();
    clear(rec.textLayer);
    clear(rec.annLayer);
    clear(rec.handlesLayer);
    if (pending) void pending.finally(() => {
      if (rec.renderPromise === pending) rec.renderPromise = null;
    });
    this.enqueueEligibleVisibleUpgrades(80, false);
  }

  private evictOffscreenPages(reservePixels = 0, keepPage?: number): void {
    const budget = this.getMemoryBudget();
    const cached = [...this.pages.entries()].filter(([num, rec]) =>
      (rec.canvas.width > 0 && rec.canvas.height > 0) || this.activeOffscreenCanvases.has(num),
    );
    let count = cached.filter(([, rec]) => rec.canvas.width > 0 && rec.canvas.height > 0).length;
    const candidates = cached.filter(([num]) => !this.visiblePages.has(num) && num !== this.navigationPage && num !== keepPage
      && !this.activePageRenders.get(num)?.explicit && !this.queuedPageRenders.get(num)?.explicit)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [num, rec] of candidates) {
      if (count <= budget.maxCachedPages && this.getTotalActivePixels() + reservePixels <= budget.hardTotalPixels) break;
      if (rec.canvas.width > 0 && rec.canvas.height > 0) count--;
      this.releasePage(num, rec);
    }
  }

  // ===== 供标注层使用的访问器 =====
  async getEditableOutline(): Promise<DocumentOutlineItem[]> {
    const path = this.loadedPath, doc = this.doc;
    if (!path || !doc) return [];
    const saved = this.plugin.store.getDocMeta(path).documentOutline;
    const items = saved ?? (await getOutline(doc)).map((item, index) => ({ ...item, id: "embedded:" + index, pageId: this.getPdfPageId(item.page) }));
    if (this.loadedPath !== path || this.doc !== doc) throw new Error("文档已切换，目录读取已取消");
    return structuredClone(items).map(item => ({ ...item, page: item.pageId ? this.doc instanceof PageCollectionDocument ? this.doc.pageCollection.pages.findIndex(page => page.id === item.pageId) + 1 : (this.getPdfPageEdits()?.pages.findIndex(page => page.id === item.pageId) ?? -1) + 1 : item.page }));
  }
  async setEditableOutline(items: DocumentOutlineItem[]): Promise<void> {
    const path = this.loadedPath, doc = this.doc;
    if (!path || !doc || this.destroyed || this.pendingLoad) throw new Error("文档正在更新，请稍后重试");
    const ids = new Set<string>(); let level = -1;
    const next = items.map(item => {
      if (!item.id || ids.has(item.id) || !item.title.trim() || !Number.isInteger(item.level) || item.level < 0 || item.level > level + 1 || !Number.isInteger(item.page) || item.page < 0 || item.page > doc.numPages) throw new Error("目录标题、层级或目标页面无效");
      ids.add(item.id); level = item.level;
      return { ...structuredClone(item), title: item.title.trim(), pageId: item.pageId ?? this.getPdfPageId(item.page) };
    });
    const previous = structuredClone(this.plugin.store.getDocMeta(path).documentOutline);
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.plugin.store.updateDocMeta(path, { documentOutline: next });
    this.annController.recordDocumentEdit("编辑目录", async redo => {
      if (this.destroyed || this.loadedPath !== path || this.pendingLoad) throw new Error("文档已切换，目录撤销已取消");
      const expected = redo ? previous : next;
      if (JSON.stringify(this.plugin.store.getDocMeta(path).documentOutline) !== JSON.stringify(expected)) throw new Error("目录已在其他视图修改，请重新操作");
      this.plugin.store.updateDocMeta(path, { documentOutline: structuredClone(redo ? next : previous) });
    });
  }
  navigateToOutline(item: DocumentOutlineItem): void {
    if (item.page > 0) void this.navigateToReference(item.page, item.rects ?? [], "pdf", false);
  }
  async toggleOutlineFold(item: DocumentOutlineItem, items: DocumentOutlineItem[]): Promise<void> {
    const path=this.loadedPath,doc=this.doc,notebook=this.getDocumentNotebookId(),index=items.findIndex(entry=>entry.id===item.id);
    if(!path||!doc||index<0||item.page<1)throw new Error("目录没有有效的目标页面");
    const next=items.slice(index+1).find(entry=>entry.level<=item.level&&entry.page>0),end=next?.page??doc.numPages+1;
    if(end<=item.page)throw new Error("相邻章节位于同一页或页序无效，无法按整页折叠");
    const before=structuredClone(notebookMeta(this.plugin.store.getDocMeta(path),notebook).foldedPages),pages=Array.from({length:end-item.page},(_,offset)=>item.page+offset),folded=new Set(before??[]);
    const expand=pages.every(page=>folded.has(page));for(const page of pages)expand?folded.delete(page):folded.add(page);
    const after=[...folded].sort((first,second)=>first-second);
    const apply=async(value:number[]|undefined,expected:number[]|undefined)=>{
      if(this.destroyed||this.loadedPath!==path||this.doc!==doc||this.getDocumentNotebookId()!==notebook)throw new Error("文档已切换，章节折页已取消");
      if(JSON.stringify(notebookMeta(this.plugin.store.getDocMeta(path),notebook).foldedPages)!==JSON.stringify(expected))throw new Error("折页状态已变化，请重新操作");
      updateNotebookMeta(this.plugin,path,{foldedPages:structuredClone(value)},notebook);this.applyDocumentNotebookView();
    };
    await apply(after,before);this.recordExtendEdit(expand?"展开章节":"折叠章节",redo=>apply(redo?after:before,redo?before:after));
  }
  getDoc(): any {
    return this.doc;
  }
  getScale(): number {
    return this.wheelZoomState?.scale ?? this.scale;
  }
  getPagePdfHeight(pageNum: number): number {
    return this.originalPageSizes.get(pageNum)?.h ?? 0;
  }
  getPagePdfWidth(pageNum: number): number {
    return this.originalPageSizes.get(pageNum)?.w ?? 0;
  }
  getPageRecord(pageNum: number): PageRecord | undefined {
    return this.pages.get(pageNum);
  }
  getPageNumbers(): number[] {
    return Array.from(this.pages.keys());
  }
  getFilePath(): string | null {
    return this.filePath;
  }
  getScrollContainer(): HTMLElement {
    return this.scrollEl;
  }

  /** 触发某页重绘（标注变更后调用） */
  redrawPage(pageNum: number): void {
    this.annController?.renderPage(pageNum);
  }

  /** 跳转到标注并闪烁高亮 */
  flashAnnotation(annId: string): void {
    if(this.getExtendNotes().some(note=>note.id===annId)){void this.extendNotes.focus(annId);return;}
    this.annController?.flashAnnotation(annId);
  }

  flashExcerptBlock(annId: string, block: import("../types").ExcerptBlock): void {
    this.annController?.flashAnnotation(annId, block);
  }

  applyDocumentNotebookView(): void {
    this.clearWheelZoom();
    const sync = this.finishExtendEditing().then(() => this.extendNotes.sync()).catch(() => {});
    this.notebookSyncPending = sync;
    if (!this.doc || !this.loadedPath) return; const meta = notebookMeta(this.plugin.store.getDocMeta(this.loadedPath));
    this.folded = new Set(meta.foldedPages ?? []); this.bookmarked = new Set(meta.bookmarks ?? []);
    this.continuous = this.plugin.store.settings.readingMode !== "paged"; this.layout = !this.continuous && this.plugin.store.settings.doublePage ? "spread" : "single";
    for (const [number, rec] of this.pages) {
      rec.wrapper.classList.toggle("ms-page-folded", this.folded.has(number)); rec.wrapper.classList.toggle("ms-page-bookmarked", this.bookmarked.has(number));
      rec.wrapper.querySelector(".ms-page-btn.is-bm")?.classList.toggle("is-on", this.bookmarked.has(number));
      if (this.folded.has(number)) this.releasePage(number, rec);
      else { const size = this.pageSizes.get(number); if (size) rec.wrapper.style.height = `${Math.floor(size.h * this.scale)}px`; }
    }
    if (this.thumbPanel) clear(this.thumbPanel); this.reflowPages(this.currentPage); this.speech?.stop();
    for (const number of this.unitPages(this.currentPage)) if (!this.folded.has(number)) void this.renderPage(number);
  }

  // ===== 书页折叠（MN4 风格） =====
  private toggleFold(pageNum: number): void {
    this.clearWheelZoom();
    if (this.folded.has(pageNum)) this.folded.delete(pageNum);
    else this.folded.add(pageNum);
    if (this.filePath) updateNotebookMeta(this.plugin, this.filePath, { foldedPages: [...this.folded].sort((a,b) => a-b) });
    const rec = this.pages.get(pageNum);
    if (!rec) return;
    const folded = this.folded.has(pageNum);
    rec.wrapper.classList.toggle("ms-page-folded", folded);
    if (folded) this.releasePage(pageNum, rec);
    else {
      const size = this.pageSizes.get(pageNum);
      if (size) rec.wrapper.style.height = `${Math.floor(size.h * this.scale)}px`;
      void this.renderPage(pageNum);
    }
    // 同步缩略图状态
    this.thumbPanel
      ?.querySelector(`.ms-thumb-item[data-page="${pageNum}"]`)
      ?.classList.toggle("is-folded", folded);
    this.enqueueEligibleVisibleUpgrades(80, false);
  }

  // ===== 书签 =====
  isPageBookmarked(page: number): boolean { return this.bookmarked.has(page); }
  setPageBookmarked(page: number, bookmarked: boolean): void {
    if (!this.doc || !Number.isInteger(page) || page < 1 || page > this.doc.numPages) return;
    if (this.bookmarked.has(page) !== bookmarked) this.toggleBookmark(page);
  }
  private toggleBookmark(pageNum: number): void {
    if (this.bookmarked.has(pageNum)) this.bookmarked.delete(pageNum);
    else this.bookmarked.add(pageNum);
    if (this.filePath) updateNotebookMeta(this.plugin, this.filePath, { bookmarks: [...this.bookmarked].sort((a,b) => a-b) });
    const rec = this.pages.get(pageNum);
    rec?.wrapper.classList.toggle("ms-page-bookmarked", this.bookmarked.has(pageNum));
    rec?.wrapper.querySelector(".ms-page-btn.is-bm")?.classList.toggle("is-on", this.bookmarked.has(pageNum));
    this.thumbPanel
      ?.querySelector(`.ms-thumb-item[data-page="${pageNum}"]`)
      ?.classList.toggle("is-bookmarked", this.bookmarked.has(pageNum));
  }

  private gotoBookmark(dir: 1 | -1): void {
    const list = [...this.bookmarked].sort((a, b) => a - b);
    if (!list.length) {
      new Notice("暂无书签");
      return;
    }
    let target: number;
    if (dir === 1) {
      target = list.find((p) => p > this.currentPage) ?? list[0];
    } else {
      const before = list.filter((p) => p < this.currentPage);
      target = before.length ? before[before.length - 1] : list[list.length - 1];
    }
    this.gotoPage(target);
  }

  // ===== 缩略图面板 =====
  private toggleThumb(): void {
    if (!this.thumbPanel) return;
    const root = this.containerEl.children[1] as HTMLElement;
    if (!this.thumbPanel.childElementCount) this.renderThumbs();
    const open = !this.thumbPanel.classList.contains("is-open");
    this.thumbPanel.classList.toggle("is-open", open);
    root.classList.toggle("is-thumb", open);
    if (open) {
      // 面板展开后触发懒渲染
      this.thumbPanel
        .querySelectorAll(".ms-thumb-item")
        .forEach((it) => this.thumbObserver?.observe(it));
    }
  }

  private renderThumbs(): void {
    if (!this.thumbPanel || !this.doc || this.thumbPanel.childElementCount) return;
    const wrap = el("div", { class: "ms-thumb-list" });
    for (let i = 1; i <= this.getDisplayPages().length; i++) {
      const item = el("div", { class: "ms-thumb-item", "data-page": String(i) });
      const cv = el("canvas", { class: "ms-thumb-canvas" }) as HTMLCanvasElement;
      cv.width = cv.height = 0;
      const lab = el("span", { class: "ms-thumb-num", text: String(i) });
      item.append(cv, lab);
      if (this.bookmarked.has(i)) item.classList.add("is-bookmarked");
      if (this.folded.has(i)) item.classList.add("is-folded");
      item.addEventListener("click", () => {void this.gotoDisplayPage(i);});
      wrap.append(item);
      (item as any)._page = i;
      (item as any)._cv = cv;
      (item as any)._done = false;
    }
    this.thumbPanel.append(wrap);
  }

  private renderThumb(item: HTMLElement): void {
    if ((item as any)._done) return;
    (item as any)._done = true;
    const n = (item as any)._page as number;
    const cv = (item as any)._cv as HTMLCanvasElement;
    if(this.getDisplayPages().length!==(this.doc?.numPages??0)){void this.renderDisplayThumbnail(n,cv).catch(()=>{(item as any)._done=false;});return;}
    const doc = this.doc;
    const revision = this.loadRevision;
    if (!doc) return;
    void doc.getPage(n).then((pg: any) => {
      if (this.destroyed || revision !== this.loadRevision || doc !== this.doc || !item.isConnected) return;
      const vp = this.getPageViewport(pg, 1);
      const tw = 104;
      const scale = tw / vp.width;
      const v = this.getPageViewport(pg, scale);
      cv.width = Math.floor(v.width);
      cv.height = Math.floor(v.height);
      cv.style.width = cv.width + "px";
      cv.style.height = cv.height + "px";
      const ctx = cv.getContext("2d");
      if (ctx) {
        const task = pg.render({ canvasContext: ctx, viewport: v });
        this.thumbTasks.add(task);
        void task.promise.catch(() => {}).finally(() => this.thumbTasks.delete(task));
      }
    }).catch(() => { (item as any)._done = false; });
  }

  // ===== 双文对照（split） =====
  compare(openInWorkspace?: (file: TFile, sync: boolean) => Promise<void>): void {
    if (!this.filePath) return;
    const current = this.filePath;
    const { modal, close } = createModal("选择对照文档");
    const syncLabel = el("label");
    const sync = el("input", { type: "checkbox", "aria-label": "同步滚动" }) as HTMLInputElement;
    syncLabel.append(sync, document.createTextNode("同步滚动")); modal.append(syncLabel);
    const files = this.app.vault.getFiles().filter(file => file.path !== current && ["pdf", "msref", "docx", "epub", "html", "htm", "md"].includes(file.extension.toLowerCase()));
    if (!files.length) modal.append(el("p", { text: "没有其他可对照文档" }));
    for (const file of files) {
      const button = el("button", { text: file.path, "aria-label": "对照文档：" + file.path });
      button.addEventListener("click", () => {
        close();
        if (openInWorkspace) { void openInWorkspace(file, sync.checked).catch(error => new Notice(String(error))); return; }
        if (this.plugin.studyWorkspace) { void this.plugin.studyWorkspace.openMobileComparison(file, sync.checked).catch(error => new Notice("打开对照文档失败：" + String(error))); return; }
        const leaf = Platform.isMobile ? this.app.workspace.getLeaf("split", "horizontal") : this.app.workspace.openPopoutLeaf();
        void this.plugin.openDocument(file, { leaf }).then(reader => {
          if (!sync.checked) return;
          const left = this.getScrollContainer(), right = reader.getScrollContainer();
          let busy = false;
          const transfer = (source: HTMLElement, target: HTMLElement) => {
            if (busy || !source.isConnected || !target.isConnected) { if (!source.isConnected || !target.isConnected) { left.removeEventListener("scroll", fromLeft); right.removeEventListener("scroll", fromRight); } return; }
            busy = true; const range = source.scrollHeight - source.clientHeight; target.scrollTop = range > 0 ? source.scrollTop / range * Math.max(0, target.scrollHeight - target.clientHeight) : 0; requestAnimationFrame(() => { busy = false; });
          };
          const fromLeft = () => transfer(left, right), fromRight = () => transfer(right, left);
          left.addEventListener("scroll", fromLeft); right.addEventListener("scroll", fromRight);
        }).catch(error => new Notice("打开对照文档失败：" + String(error)));
      });
      modal.append(button);
    }
  }

  /** 供卡片关键词点击：在本文档内高亮搜索（蓝虚线） */
  searchInDoc(term: string): void {
    if (!term) return;
    void this.runSearch(term).catch((error) => console.warn("MarginStudy search:", error));
  }
}
