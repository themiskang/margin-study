/**
 * [INPUT]: 依赖 Obsidian 工作区、学习集数据、阅读器组件、快捷键与页面菜单偏好与浏览器视口。studyControls 提供删除确认。脑图提供摘录节点选择器。libraryTree 提供资料库目录树与筛选。
 * [OUTPUT]: 提供学习集工作区、摘录落点选择及提示、跨画布定位与脑图节点尺寸。复习侧栏按当前筛选结果多选、复习和导出。
 * [POS]: 协调导航、面板和专注态。文档点选仅定位已打开的脑图或卡片面板。工具栏订阅阅读器框选状态。文档焦点接收阅读器快捷键。阅读偏好保存成卡、连线、区域遮盖与文字挖空设置。合并阅读状态保存，延后编辑期间的工作区刷新。资料库按 Store 版本刷新。脑图独立订阅数据。先应用分栏再挂载阅读器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { addToolbarMenuControls, closeToolbarMenu, showToolbarMenu, togglePageMenuLayout } from "../annot/readerMenuGroups";
import type { ReaderAction } from "../annot/readerInput";
import { ItemView, Menu, Notice, Scope, TFile, WorkspaceLeaf, setIcon, Platform } from "obsidian";
import { saveFeedback } from "../model/saveFeedback";
import { setNativeIcon } from "./nativeIcons";
import { WORKSPACE_ICON_ID } from "./workspaceIcon";
import { buildLibraryTree, collectFolderPaths, filterLibraryPaths } from "./libraryTree";
import type { LibraryTree } from "./libraryTree";
import { builtinSceneTemplates, installableSceneTemplateIds } from "./scenes";
import { openVocabularyLookup } from "../vocabulary/view";
import { clearOcrBuffer } from "../ocr/ocr";
import { hideFloatingClaudianWhileStudying } from "./hostSidebars";
import { DocumentNavigation, documentNavigationTabs } from "./documentNavigation";
import { appendPageReferences, cleanupCreatedPageCollection, createMergePageCollection, parsePageRange, readPageCollection, recreatePageCollection, restorePageCollectionSnapshot } from "../documents/pageCollection";
import type { PageReferenceInput } from "../documents/pageCollection";
import { documentNotebookState } from "../annot/documentNotebooks";
import type { DocumentNavigationTab } from "./documentNavigation";
import type MarginStudyPlugin from "../main";
import { handwritingPresets } from "../annot/handwritingPresets";
import { confirmCanvasDeletion, confirmStudySetDeletion, editDocuments } from "../study/studyControls";
import { closeCardActionMenu } from "../study/nodeActions";
import type { HandwritingPresetId, HandwritingPresetSpec, MindNode, ReaderLike, ReadingTheme, StudySceneId, StudySceneSelection, StudySceneTemplate, StudySet } from "../types";
import { CardBoardRenderer } from "../board/cardBoardRenderer";
import { openNewNotebook } from "../documents/notebook";
import { openStudySetImport } from "../export/studySetImport";
import { openStudySetExport } from "../export/studySetExport";
import { exportStudySetToNotes } from "../export/studySetNotes";
import { ReaderView } from "../pdf/readerView";
import { WordReaderView } from "../word/wordReader";
import { DocumentReaderView } from "../documents/documentReader";
import { attachReaderSwipeGuard } from "../utils/swipeGuard";
import { isStudyDocumentPath } from "../documents/formats";
import { MindmapRenderer, openExcerptNodePicker, openMindmapNodePicker } from "../mindmap/mindmapRenderer";
import { effectiveExcerptMode, lastExcerptAnchor, recentExcerptNode, resolveEffectiveExcerptParentId } from "../annot/baseController";
import { nodeContent } from "../study/nodeContent";
import type { NodeBounds } from "../mindmap/nodePlacement";
import { jumpToCardSource, openDetail, renderCardList, startReview } from "../cards/cardView";
import { cardAction, cardExportButtons, openReviewDeckBrowser, openReviewDecks } from "../review/decks";
import { imageUrl } from "../review/content";
import { mountResearchBrowser, researchSession } from "../research/browser";
import type { ResearchHandle, ResearchSession } from "../research/browser";
import { mountAiPanel, openAiSettings } from "../ai";
import type { AiPanelHandle, AiContext } from "../ai";
import { importLocalDocuments, openWebImport } from "../import/webImport";
import { noticeDocumentImportFailure, openLocalDocumentPicker } from "../import/desktopDocumentPicker";
import { openBaiduNetdisk } from "../import/baiduNetdiskUi";
import { openExternalSources } from "../import/externalSources";
import type { ImportConflictPolicy } from "../import/webImport";
import { openGlobalSearch } from "../search/globalSearch";
import { FEATURE_INDEX, favoriteFeatureIds, openSettingAndReveal, runFeature } from "../search/featureSearch";
import { toggleStudyInterface } from "./scenes";
import { createModal, openConfirm, openTextModal } from "../utils/modal";
import { el, hasBlockingHistoryOverlay } from "../utils/dom";
import { hasDeviceRecallHintProvider, requestDeviceRecallHint } from "../recall/deviceProvider";
import { uid } from "../utils/id";
import type { HandwritingSource, ReaderReturnPosition } from "../documents/readingPosition";
import { INLINE_TEXT_EDITOR_CHANGE_EVENT } from "../annot/inlineTextEditor";
import { BottomToolbarOverflowController, computeBottomBarClearance, computeMaxBottomOverlayClearance, type BottomBarClearanceInput } from "./bottomToolbarOverflow";

export const VIEW_TYPE_STUDY_WORKSPACE = "margin-study-workspace";
type ChildReader = ReaderView | WordReaderView | DocumentReaderView;
type AuxiliaryKind="cards"|"review"|"research"|"ai"|"none";
type LinkMode = "both" | "document" | "mindmap" | "off";
type BottomMode = "reading" | "writing" | "recall";
interface DocumentTab { path: string; documentId?: string; state?: Record<string, unknown>; }
interface ComparisonView { reader: ChildReader; panel: HTMLElement; divider: HTMLElement; cleanup: (() => void) | null; }
interface WorkspaceState {
  tabs: DocumentTab[]; activePath?: string;
  library: boolean; auxiliary: AuxiliaryKind;
  auxiliaryWidths: Record<Exclude<AuxiliaryKind,"none">,number>;
  researchUrl?: string;
  researchSession?: ResearchSession;
  reader: boolean; mindmap: boolean; ratio: number;
  mobileRatio: number; mobileMapFirst: boolean;
  libraryWidth: number; auxiliaryWidth: number; linkMode: LinkMode;
  placement: "left" | "right" | "bottom"; tabLimit: number; showTabs: boolean;
  documentNavigation: boolean; documentNavigationTab: DocumentNavigationTab;
  bottomMode: BottomMode; bottomCollapsed: boolean;
  cleanView: boolean;
}
const defaults = (): WorkspaceState => ({
  tabs: [], library: false, auxiliary: "cards", reader: true, mindmap: true, ratio: 0.5,
  mobileRatio: 0.5, mobileMapFirst: false,
  libraryWidth: 206, auxiliaryWidth: 320, auxiliaryWidths:{cards:320,review:320,research:440,ai:440}, linkMode: "both", placement: "left", tabLimit: 7, showTabs: true, documentNavigation: false, documentNavigationTab: "contents",
  bottomMode: "reading", bottomCollapsed: false, cleanView: false,
});
const supported = (file: TFile) => isStudyDocumentPath(file.path);
const studyDocumentDragType = "application/x-marginstudy-document-paths";
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const readingThemes: {id: ReadingTheme; label: string}[] = [
  {id:"white",label:"白色"},{id:"sepia",label:"棕褐色"},{id:"gray",label:"灰色"},{id:"dark",label:"暗黑"},{id:"green",label:"绿色"},
];

/** One owned reader at a time; its public view state survives tab switches. */
export class StudyWorkspaceView extends ItemView {
  private state: WorkspaceState = defaults();
  private stateProvided = false;
  private root!: HTMLElement;
  private toolbar!: HTMLElement;
  private bottomCapsule!: HTMLElement;
  private workspaceFloatingActions!: HTMLElement;
  private body!: HTMLElement;
  private mobileViewport?: MediaQueryList;
  private mobileLibraryOpen = false;
  private mobileAuxiliary: AuxiliaryKind = "none";
  private library!: HTMLElement;
  private libraryList!: HTMLElement;
  private libraryQuery = "";
  private readerPane!: HTMLElement;
  private readerHost!: HTMLElement;
  private comparisons: ComparisonView[] = [];
  private comparisonDirection: "auto" | "horizontal" | "vertical" = "auto";
  private comparisonSwapped = false;
  private cleanHandleEl: HTMLButtonElement | null = null;
  private cleanHandleDispose: (() => void) | null = null;
  private cleanPenStrip: HTMLElement | null = null;
  private tabBar!: HTMLElement;
  private readerTabRow!: HTMLElement;
  private documentNavigation: DocumentNavigation | null = null;
  private tabResize: ResizeObserver | null = null;
  private releaseFloatingClaudianGuard: (() => void) | null = null;
  private mapPane!: HTMLElement;
  private mapHost!: HTMLElement;
  private fixedViewsHost!: HTMLElement;
  private fixedViewsOpen = false;
  private fixedViewsSignature = "";
  private recallSettingsSetId: string | undefined | null = null;
  private recallDisplayMode: "in-place" | "layered" = "in-place";
  private auxiliary!: HTMLElement;
  private renderer: MindmapRenderer | null = null;
  private board: CardBoardRenderer | null = null;
  private research: ResearchHandle | null = null;
  private ai: AiPanelHandle | null = null;
  private selection: { text: string; at: number } | null = null;
  private mapAiContext?: AiContext;
  private contextSource: "reader" | "mindmap" | "note" | null = null;
  private readerHandwritingDisposers:(()=>void)[]=[];
  private syncingHandwriting=false;
  private historyScope:"reader"|"library"|"workspace"="library";
  private libraryHistorySignature="";
  private workspaceUndo: { label: string; apply: (redo: boolean) => Promise<void> }[] = [];
  private workspaceRedo: { label: string; apply: (redo: boolean) => Promise<void> }[] = [];
  private applyingWorkspaceHistory = false;
  private undoButton:HTMLButtonElement|null=null;
  private redoButton:HTMLButtonElement|null=null;
  private auxiliaryKind = "";
  private popup: HTMLElement | null = null;
  private closePageDialog: (() => void) | null = null;
  private closeSpeechDialog: (() => void) | null = null;
  private readerTool = "text";
  private focusedStage = false;
  private focusAnchor: Comment | null = null;
  private deckFilter = false;
  private deckQuery = "";
  private reviewSelectionDeck?: string;
  private reviewSelecting = false;
  private reviewSelectedIds = new Set<string>();
  private outsidePopup = (event: PointerEvent) => {
    this.bottomOverflow?.handleOutsidePointerDown(event.target as Node);
    if (this.isMobileSplit && event.target instanceof Node && this.body.contains(event.target) &&
        !this.library.contains(event.target) && !this.auxiliary.contains(event.target) &&
        !this.readerTabRow.contains(event.target) && (this.mobileLibraryOpen || this.mobileAuxiliary !== "none")) {
      this.closeMobileDrawers();
    }
    if (this.popup && !this.popup.classList.contains("ms-study-home-screen") && !this.popup.contains(event.target as Node) && !(event.target as HTMLElement).closest("[data-popup-trigger]")) this.dismissPopup();
  };
  private reader: ChildReader | null = null;
  private handwritingReturn: ReaderReturnPosition | null = null;
  private handwritingReturnButton: HTMLButtonElement | null = null;
  private openChain: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<ReaderLike>>();
  private closed = true;
  private renderTimer: number | null = null;
  private readingLayoutTimer: number | null = null;
  private pendingRefreshAfterEdit = false;
  private renderedScope: string | undefined;
  private linkedCard: string | null = null;
  private librarySignature = "";
  private toolbarSignature = "";
  private auxiliarySignature = "";
  private headerTitle = "";
  private workspaceNoticeLayer: HTMLElement | null = null;
  private workspaceNoticeTimer: number | null = null;
  private bottomPressDisposers: (() => void)[] = [];
  private lastBottomClearance: string | null = null;
  private bottomOverflow: BottomToolbarOverflowController | null = null;
  private bottomLayoutResize: ResizeObserver | null = null;
  private bottomLayoutRaf: number | null = null;
  private lastDocumentPopupAnchor: HTMLElement | null = null;
  private inlineEditRestoreHandwritingMode: "pen" | "highlight" | "eraser" | "lasso" | null = null;
  private documentHook = (cardId: string) => {
    if (this.state.linkMode !== "both" && this.state.linkMode !== "document") return;
    if (this.state.mindmap) this.renderer?.revealCard(cardId, "linked");
    else if (this.state.auxiliary === "cards") this.board?.revealCard(cardId);
  };
  private mindmapHook = (cardId: string) => {
    if (this.state.linkMode !== "both" && this.state.linkMode !== "mindmap") return;
    const card = this.plugin.store.getCard(cardId);
    // 由 openFile 复显阅读器、同步顶栏并等待布局。
    if (card) jumpToCardSource(this.plugin, card);
  };

  constructor(leaf: WorkspaceLeaf, readonly plugin: MarginStudyPlugin) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "f", event => {
      const target=event.target;
      if(target instanceof Element&&target.closest("input,textarea,[contenteditable=true]"))return;
      this.openReaderSearch();return false;
    });
  }
  getViewType(): string { return VIEW_TYPE_STUDY_WORKSPACE; }
  getIcon(): string { return WORKSPACE_ICON_ID; }
  getDisplayText(): string {
    const set = this.plugin.store.studySets.find(set => set.id === this.plugin.store.activeStudySetId);
    return set ? set.name + " · MarginStudy" : "MarginStudy 学习工作区";
  }
  getReader(): ReaderLike | null { return this.reader; }
  runReaderAction(action: ReaderAction, checking: boolean): boolean {
    if (this.closed || !this.state.reader || !this.reader) return false;
    const active = this.root.ownerDocument.activeElement;
    if (this.mapPane.contains(active) || this.auxiliary.contains(active) || this.library.contains(active)) return false;
    const focusedComparison = this.comparisons.find(({ reader }) => reader.containerEl.contains(active));
    const reader = focusedComparison?.reader ?? this.reader;
    return reader.getAnnotationController()?.runReaderAction(action, checking,
      focusedComparison ? undefined : tool => this.useReaderTool(tool)) ?? false;
  }
  async revealReviewCardContext(cardId: string, scopeId?: string, studySetId?: string): Promise<boolean> {
    const store = this.plugin.store;
    const setId = studySetId ?? store.activeStudySetId ?? (scopeId ? store.canvases.find(canvas => canvas.id === scopeId)?.studySetId : undefined);
    const candidates = store.nodes.filter(node => node.cardId === cardId && !node.hidden && node.canvasId
      && store.canvases.some(canvas => canvas.id === node.canvasId && (!setId || setId === "*" || canvas.studySetId === setId)));
    const node = candidates.find(item => item.canvasId === scopeId) ?? candidates.find(item => item.canvasId === store.activeCanvasId) ?? candidates[0];
    if (!node?.canvasId || this.closed) return false;
    if (store.activeCanvasId !== node.canvasId) store.setActiveCanvas(node.canvasId);
    this.dismissPopup(); this.state.mindmap = true; this.applyLayout(); this.refresh(true);
    await this.app.workspace.revealLeaf(this.leaf); this.app.workspace.setActiveLeaf(this.leaf, { focus: true });
    return this.renderer?.revealCard(cardId, "direct", { autoZoom: true }) ?? false;
  }
  getState(): Record<string, unknown> {
    if(!this.closed)this.captureReader();
    if(this.research){this.state.researchUrl=this.research.currentUrl();this.state.researchSession=this.research.session();}
    return this.plugin.store.normalizeWorkspaceState({ ...this.state, auxiliaryWidths:{...this.state.auxiliaryWidths}, tabs: this.state.tabs.map(tab => ({ ...tab })) });
  }
  async setState(value: any): Promise<void> {
    if (!value || typeof value !== "object") return;
    // Obsidian can reopen the command with no custom view state after a plugin reload.
    // An explicit [] is the user's closed-tabs state and must not use the fallback.
    if (!Array.isArray(value.tabs)) value = { ...this.plugin.store.getWorkspaceState(), ...value };
    value = this.plugin.store.normalizeWorkspaceState(value);
    this.stateProvided = true;
    const next = defaults();
    if (Array.isArray(value.tabs)) next.tabs = value.tabs.filter((tab: any) => tab && typeof tab.path === "string")
      .map((tab: any) => ({ path: tab.path, documentId: typeof tab.documentId === "string" ? tab.documentId : undefined, state: tab.state && typeof tab.state === "object" ? tab.state : undefined }))
      .filter((tab: DocumentTab, index: number, tabs: DocumentTab[]) => tabs.findIndex(item => item.path === tab.path) === index).slice(0, 100);
    if (typeof value.activePath === "string") next.activePath = value.activePath;
    if(typeof value.researchUrl==="string"&&/^https?:\/\//.test(value.researchUrl))next.researchUrl=value.researchUrl;
    if(value.researchSession)next.researchSession=researchSession(value.researchSession);
    for (const key of ["library", "reader", "mindmap", "showTabs"] as const) if (typeof value[key] === "boolean") next[key] = value[key];
    if (!next.reader && !next.mindmap) next.reader = true;
    if (["cards", "review", "research", "ai", "none"].includes(value.auxiliary)) next.auxiliary = value.auxiliary;
    if (["both", "document", "mindmap", "off"].includes(value.linkMode)) next.linkMode = value.linkMode;
    if (["left", "right", "bottom"].includes(value.placement)) next.placement = value.placement;
    if (Number.isFinite(value.ratio)) next.ratio = clamp(value.ratio, 0.2, 0.8);
    if (Number.isFinite(value.mobileRatio)) next.mobileRatio = clamp(value.mobileRatio, 0.2, 0.8);
    if (typeof value.mobileMapFirst === "boolean") next.mobileMapFirst = value.mobileMapFirst;
    if (Number.isFinite(value.libraryWidth)) next.libraryWidth = clamp(value.libraryWidth, 160, 420);
    if (Number.isFinite(value.auxiliaryWidth)) next.auxiliaryWidth = clamp(value.auxiliaryWidth, 240, 640);
    for(const kind of ["cards","review","research","ai"] as const)if(Number.isFinite(value.auxiliaryWidths?.[kind]))next.auxiliaryWidths[kind]=clamp(value.auxiliaryWidths[kind],240,640);
    if(next.auxiliary!=="none"){if(!value.auxiliaryWidths&&Number.isFinite(value.auxiliaryWidth))next.auxiliaryWidths[next.auxiliary]=next.auxiliaryWidth;next.auxiliaryWidth=next.auxiliaryWidths[next.auxiliary];}
    if (Number.isFinite(value.tabLimit)) next.tabLimit = clamp(Math.floor(value.tabLimit), 1, 30);
    if (typeof value.documentNavigation === "boolean") next.documentNavigation = value.documentNavigation;
    if (documentNavigationTabs.some(tab => tab.id === value.documentNavigationTab)) next.documentNavigationTab = value.documentNavigationTab;
    if (["reading", "writing", "recall"].includes(value.bottomMode)) next.bottomMode = value.bottomMode;
    if (typeof value.bottomCollapsed === "boolean") next.bottomCollapsed = value.bottomCollapsed;
    if (typeof value.cleanView === "boolean") next.cleanView = value.cleanView;
    if (!this.closed) await this.openChain.catch(() => {});
    this.state = next;
    if (!this.closed) {
      this.applyLayout(); this.refresh(true);
      const file = this.app.vault.getAbstractFileByPath(next.activePath ?? next.tabs[0]?.path ?? "");
      if (file instanceof TFile && supported(file)) {
        if (this.reader?.getFilePath() === file.path) {
          await this.reader.setState({ ...next.tabs.find(tab => tab.path === file.path)?.state, filePath: file.path, file: file.path });
          this.saveLayout();
        } else {
          // Incoming host state owns all tab positions; do not capture the old view over it.
          await this.releaseReader(); await this.openFile(file);
        }
      }
      else if (this.reader) { await this.releaseReader(); this.showEmptyReader("上次打开的文档已移动或不存在，请从文档列表重新打开。"); }
    }
  }
  async onOpen(): Promise<void> {
    if (!this.stateProvided) await this.setState({});
    this.closed = false;
    this.plugin.studyWorkspace = this;
    this.root = this.contentEl ?? this.containerEl.children[1] as HTMLElement;
    this.root.replaceChildren(); this.root.classList.add("ms-study-workspace");
    this.mobileViewport = this.root.ownerDocument.defaultView?.matchMedia("(max-width: 700px) and (orientation: portrait)");
    if (this.mobileViewport) {
      const viewport = this.mobileViewport;
      const updateLayout = () => {
        this.mobileLibraryOpen = false;
        this.mobileAuxiliary = "none";
        this.applyLayout();
        this.refresh(true);
      };
      viewport.addEventListener("change", updateLayout);
      this.register(() => viewport.removeEventListener("change", updateLayout));
    }
    this.root.dataset.hideHostTabBar = String(this.plugin.store.settings.hideHostTabBar ?? false);
    this.toolbar = el("header", { class: "ms-workspace-toolbar", "aria-label": "学习工作区" });
    this.body = el("div", { class: "ms-workspace-body" });
    this.library = el("aside", { class: "ms-workspace-library", "aria-label": "学习集文档" });
    const libraryHead = el("div", { class: "ms-workspace-panel-head" });
    libraryHead.append(el("strong", { text: "学习集" }), this.toolbarButton("plus", "添加文档", () => this.chooseDocument()), this.toolbarButton("download", "从电脑导入文档", () => this.importFiles()));
    const search = el("input", { type: "search", class: "ms-search", placeholder: "查找文档", "aria-label": "查找学习集文档" });
    search.addEventListener("input", () => { this.libraryQuery = search.value; this.drawLibrary(); });
    this.libraryList = el("div", { class: "ms-workspace-document-list" });
    const web = el("button", { class: "ms-btn ms-workspace-import-web", text: "导入网页 / 微信文章" });
    web.addEventListener("click", () => openWebImport(this.plugin));
    this.library.append(libraryHead, search, this.libraryList, web);
    this.readerPane = el("section", { class: "ms-workspace-reader", "aria-label": "文档阅读区" });
    this.tabBar = el("nav", { class: "ms-workspace-tabs", "aria-label": "已打开的文档", role: "tablist" });
    this.readerHost = el("div", { class: "ms-workspace-reader-host" });
    this.readerTabRow = el("div", { class: "ms-workspace-reader-tab-row" }); this.readerTabRow.append(this.tabBar);
    this.readerPane.append(this.readerTabRow, this.readerHost);
    this.tabResize = new ResizeObserver(() => this.revealActiveTab());
    this.tabResize.observe(this.tabBar);
    // Pen and overlay controls stop bubbling; observe their original gesture first.
    this.registerDomEvent(this.readerHost,"pointerdown",()=>{this.historyScope="reader";this.syncHistoryButtons();},true);
    this.register(attachReaderSwipeGuard(this.readerHost, this.plugin.store));
    const blockSelectionChanged=()=>this.drawToolbar();this.readerHost.addEventListener("ms-block-selection-change",blockSelectionChanged);this.register(()=>this.readerHost.removeEventListener("ms-block-selection-change",blockSelectionChanged));
    const recallReveal=(event:Event)=>{const source=(event as CustomEvent<{source:string}>).detail?.source;if(source==="reader")this.renderer?.resetRecallReveals();else if(source==="map")this.reader?.clearRecallReveals();};
    this.root.addEventListener("ms-recall-reveal",recallReveal);this.register(()=>this.root.removeEventListener("ms-recall-reveal",recallReveal));
    this.mapPane = el("section", { class: "ms-workspace-map", "aria-label": "脑图区" });
    this.mapHost = el("div", { class: "ms-workspace-map-host" }); this.mapPane.append(this.mapHost);
    this.auxiliary = el("aside", { class: "ms-workspace-auxiliary", "aria-label": "卡片与复习" });
    for(const pane of [this.mapPane,this.auxiliary])this.registerDomEvent(pane,"pointerdown",()=>{this.historyScope="library";this.syncHistoryButtons();},true);
    this.body.append(this.library, this.splitter("library"), this.readerPane, this.splitter("main"), this.mapPane, this.splitter("auxiliary"), this.auxiliary);
    this.bottomCapsule = el("nav", { class: "ms-bottom-capsule-shell", "aria-label": "MN4 阅读工具栏" });
    this.workspaceNoticeLayer = el("div", { class: "ms-workspace-notice-layer", "aria-live": "polite", "aria-atomic": "true" });
    this.workspaceFloatingActions=el("div",{class:"ms-workspace-floating-actions",role:"toolbar","aria-label":"文档与 AI 快捷入口"});
    const documentShortcut=this.toolbarButton("file-search","immersiveDocs",()=>this.toggleDocumentNavigation());
    const aiShortcut=this.toolbarButton("sparkles","immersiveAI",()=>this.openAuxiliary("ai"));
    documentShortcut.classList.add("ms-workspace-floating-action");aiShortcut.classList.add("ms-workspace-floating-action");
    this.workspaceFloatingActions.append(documentShortcut,aiShortcut);
    this.mapPane.append(this.workspaceFloatingActions);
    this.root.append(this.toolbar, this.body, this.bottomCapsule, this.workspaceNoticeLayer, this.cleanViewHandle(), this.drawCleanPenStrip());
    const toolbarResize = new ResizeObserver(() => {
      const context = this.toolbar.querySelector<HTMLElement>(":scope > .ms-workspace-context");
      if (context) this.syncTopContextOverflow(context);
    });
    toolbarResize.observe(this.toolbar);
    this.register(() => toolbarResize.disconnect());
    const positionFloatingActions = () => {
      const root = this.root.getBoundingClientRect();
      const map = this.mapPane.getBoundingClientRect();
      const useWorkspaceCenter = !this.isMobileSplit && this.root.classList.contains("has-scene-header") && root.width <= 900 &&
        this.state.placement === "left" && this.state.reader && this.state.mindmap && this.state.auxiliary === "none";
      this.workspaceFloatingActions.style.top = useWorkspaceCenter
        ? `${root.top + root.height / 2 - (window.innerHeight <= 600 ? 38 : 62) - map.top}px` : "";
    };
    const floatingResize = new ResizeObserver(positionFloatingActions);
    floatingResize.observe(this.root); floatingResize.observe(this.mapPane);
    this.register(() => floatingResize.disconnect());
    this.bottomOverflow = new BottomToolbarOverflowController(this.root, this.bottomCapsule, () => this.syncBottomClearance());
    this.bottomLayoutResize = new ResizeObserver(() => this.scheduleBottomLayoutSync());
    this.bottomLayoutResize.observe(this.root);
    this.bottomLayoutResize.observe(this.bottomCapsule);
    this.registerDomEvent(window, "resize", () => this.scheduleBottomLayoutSync());
    const visualViewport = window.visualViewport;
    if (visualViewport) {
      const onVisualViewportResize = () => this.scheduleBottomLayoutSync();
      visualViewport.addEventListener("resize", onVisualViewportResize);
      this.register(() => visualViewport.removeEventListener("resize", onVisualViewportResize));
    }
    const inlineEditorChanged = () => {
      if (this.root.dataset.inlineTextEditing === "true") {
        this.bottomOverflow?.closeMenu();
      } else if (this.inlineEditRestoreHandwritingMode) {
        const restoreMode = this.inlineEditRestoreHandwritingMode;
        this.inlineEditRestoreHandwritingMode = null;
        if (this.state.cleanView && this.reader) this.setReaderHandwritingMode(restoreMode, false);
      }
      this.syncCleanPenStrip();
      this.syncBottomLayout();
    };
    this.root.addEventListener(INLINE_TEXT_EDITOR_CHANGE_EVENT, inlineEditorChanged);
    this.register(() => {
      this.root.removeEventListener(INLINE_TEXT_EDITOR_CHANGE_EVENT, inlineEditorChanged);
      this.bottomLayoutResize?.disconnect(); this.bottomLayoutResize = null;
      this.lastBottomClearance = null;
      if (this.bottomLayoutRaf !== null) { window.cancelAnimationFrame(this.bottomLayoutRaf); this.bottomLayoutRaf = null; }
      this.bottomOverflow?.dispose(); this.bottomOverflow = null;
    });
    this.renderer = new MindmapRenderer(this.plugin, { nativeChrome: true, activeDocumentPath: () => this.state.activePath ?? undefined, onSelectionChange: nodes => this.onMindmapSelectionChange(nodes),
      onCloseMindmap: () => { this.state.mindmap=false; this.state.reader=true; this.layoutChanged(); },
      onShowMindmap: () => { if(!this.state.mindmap){this.state.mindmap=true;this.layoutChanged();} },
      isMindmapVisible: () => this.state.mindmap,
      onOpenSceneTemplates: () => this.openSceneTemplateManager() }); this.renderer.mount(this.mapHost);
    this.fixedViewsHost=el("div",{class:"ms-fixed-views"});this.mapPane.append(this.fixedViewsHost);this.drawFixedViews();
    this.register(this.renderer.subscribeHandwritingModeChange(mode=>{if(this.reader&&!this.syncingHandwriting&&this.reader.getHandwritingSyncPreference()){this.syncingHandwriting=true;try{this.reader.setHandwritingMode(mode);}finally{this.syncingHandwriting=false;}}}));
    this.readerHost.append(this.readerLayersButton());
    this.registerDomEvent(document, "pointerdown", this.outsidePopup);
    const captureSelection=()=>{const selection=document.getSelection();if(selection?.rangeCount&&this.root.contains(selection.anchorNode)&&this.root.contains(selection.focusNode)&&selection.toString().trim()&&!selection.anchorNode?.parentElement?.closest("input,textarea,[contenteditable=true],.ms-ai-panel,.ms-research-panel")){this.selection={text:selection.toString().slice(0,4000),at:Date.now()};this.contextSource="reader";this.ai?.setContext(this.selectedContext());}};
    this.registerDomEvent(document,"pointerup",captureSelection);this.registerDomEvent(document,"keyup",captureSelection);
    // Child editors and reader placements handle Escape at the document first.
    this.registerDomEvent(window, "keydown", event => {
      if(!event.defaultPrevented&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==="f"&&this.app.workspace.activeLeaf===this.leaf&&!document.querySelector(".ms-modal-bg,.modal-container")){
        const target=event.target;if(!(target instanceof Element&&target.closest("input,textarea,[contenteditable=true]"))){event.preventDefault();event.stopPropagation();this.openReaderSearch();return;}
      }
    },true);
    const isEditableKeyTarget=(target:EventTarget|null)=>target instanceof Element&&!!target.closest("input,textarea,[contenteditable=true]");
    const handleWorkspaceHistoryKey=(event:KeyboardEvent,fromWindow:boolean):boolean=>{
      if(this.closed||event.defaultPrevented||!(event.ctrlKey||event.metaKey)||event.altKey||event.key.toLowerCase()!=="z")return false;
      if(isEditableKeyTarget(event.target)||isEditableKeyTarget(document.activeElement))return false;
      if(fromWindow&&this.app.workspace.activeLeaf!==this.leaf&&!(event.target instanceof Node&&this.root.contains(event.target)))return false;
      if(this.popup||this.bottomOverflow?.isOpen()||hasBlockingHistoryOverlay(document)){event.preventDefault();return true;}
      event.preventDefault();
      void this.applyHistory(event.shiftKey);
      return true;
    };
    this.registerDomEvent(window, "keydown", event => {
      if (handleWorkspaceHistoryKey(event, true)) return;
      if (!event.defaultPrevented && event.metaKey && event.altKey && !event.shiftKey && (event.code==="KeyM" || event.key.toLowerCase()==="m") && this.app.workspace.activeLeaf===this.leaf) {
        const target=event.target;
        if (!(target instanceof Element && target.closest("input,textarea,[contenteditable=true]"))) { event.preventDefault(); event.stopPropagation(); this.renderer?.toggleSceneMultiSelect(); return; }
      }
      if (!event.defaultPrevented && event.metaKey && event.altKey && (event.code==="KeyK" || event.key.toLowerCase()==="k")) {
        const target=event.target;
        if (!(target instanceof Element && target.closest("input,textarea,[contenteditable=true]")) && this.canContinuousExcerpt()) { event.preventDefault(); this.toggleContinuousExcerpt(); return; }
      }
      if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && (event.code==="KeyH" || event.key.toLowerCase()==="h") && !document.querySelector(".ms-modal-bg,.modal-container")) {
        const target=event.target;
        const activeWorkspace=this.app.workspace.activeLeaf===this.leaf||(target instanceof Node&&this.root.contains(target));
        if (activeWorkspace && !(target instanceof Element && target.closest("input,textarea,[contenteditable=true]"))) { event.preventDefault(); event.stopPropagation(); this.toggleCleanView(); return; }
      }
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".ms-modal-bg,.modal-container")) return;
      if (this.bottomOverflow?.handleEscape()) { event.preventDefault(); return; }
      if (this.popup) { event.preventDefault(); this.dismissPopup(); return; }
      if (this.isMobileSplit && this.closeMobileDrawers()) { event.preventDefault(); return; }
      if (this.reader?.getBlockSelectionMode()) { event.preventDefault();this.reader.setBlockSelectionMode(false);this.drawToolbar();return; }
      const escTarget=event.target;
      if (this.state.cleanView && !(escTarget instanceof Element && escTarget.closest("input,textarea,[contenteditable=true]"))) { event.preventDefault(); this.setCleanView(false); return; }
      if (this.focusedStage) { event.preventDefault(); this.toggleFocus(); }
    });
    this.plugin.viewEvents.onDocumentCardSelect = this.documentHook;
    this.plugin.viewEvents.onMindmapCardSelect = this.mindmapHook;
    this.libraryHistorySignature=JSON.stringify(this.plugin.store.getLibraryHistoryState());
    this.register(this.plugin.store.subscribe(change => {
      const signature=JSON.stringify(this.plugin.store.getLibraryHistoryState());
      if(signature!==this.libraryHistorySignature){this.libraryHistorySignature=signature;this.historyScope="library";}
      this.syncHistoryButtons();
      if (!change) {
        this.syncPageMenuPreferences?.();
        if (!this.toolbar.classList.contains("has-scene-header")
          && !!this.compactWorkspaceTools !== this.prefersCompactWorkspaceBar()) this.drawToolbar();
        this.syncAutomaticTextExcerpt();
        this.scheduleRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on("create", file => { if (file.path !== "_marginstudy-recovery" && !file.path.startsWith("_marginstudy-recovery/")) this.scheduleRefresh(); }));
    this.registerEvent(this.app.vault.on("delete", file => { if (file.path !== "_marginstudy-recovery" && !file.path.startsWith("_marginstudy-recovery/")) this.scheduleRefresh(); }));
    this.registerDomEvent(this.root, "keydown", event => {
      const reader = this.reader;
      if (reader && this.state.reader && event.target instanceof Node && reader.containerEl.contains(event.target) &&
        reader.getAnnotationController()?.handleReaderShortcut(event, tool => this.useReaderTool(tool))) return;
      if(!event.defaultPrevented&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==="f"&&!isEditableKeyTarget(event.target)){event.preventDefault();this.openReaderSearch();return;}
      if(handleWorkspaceHistoryKey(event, false))return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "w" && this.state.activePath) {
        event.preventDefault(); event.stopPropagation(); void this.closeTab(this.state.activePath);
      }
    });
    this.registerDomEvent(this.root, "focusout", event => {
      if (!this.pendingRefreshAfterEdit) return;
      const next = event.relatedTarget;
      if (!(next instanceof Node && this.root.contains(next) && isEditableKeyTarget(next))) this.scheduleRefresh();
    });
    this.readerHost.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    this.readerHost.addEventListener("drop", event => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault(); void this.importFileList([...event.dataTransfer.files]);
    });
    this.showEmptyReader(); this.applyLayout(); this.refresh(true);
    this.releaseFloatingClaudianGuard = hideFloatingClaudianWhileStudying(this.app.workspace, this.leaf);
    this.register(() => { this.releaseFloatingClaudianGuard?.(); this.releaseFloatingClaudianGuard = null; });
    const initial = this.app.vault.getAbstractFileByPath(this.state.activePath ?? this.state.tabs[0]?.path ?? "");
    if (initial instanceof TFile && supported(initial)) await this.openFile(initial);
  }
  async onClose(): Promise<void> {
    if (this.compactWorkspaceTools) closeToolbarMenu(this.compactWorkspaceTools);
    this.cleanHandleDispose?.(); this.cleanHandleDispose = null; this.cleanHandleEl = null;
    this.bottomPressDisposers.splice(0).forEach(dispose=>dispose());
    this.bottomOverflow?.dispose(); this.bottomOverflow = null;
    this.bottomLayoutResize?.disconnect(); this.bottomLayoutResize = null;
    if (this.bottomLayoutRaf !== null) { window.cancelAnimationFrame(this.bottomLayoutRaf); this.bottomLayoutRaf = null; }
    this.closePageDialog?.();
    if (this.readingLayoutTimer !== null) {
      window.clearTimeout(this.readingLayoutTimer);
      this.readingLayoutTimer = null;
    }
    this.captureReader(); this.closed = true;
    this.releaseFloatingClaudianGuard?.(); this.releaseFloatingClaudianGuard = null;
    this.tabResize?.disconnect(); this.tabResize = null;
    this.plugin.store.saveWorkspaceState(this.getState());
    if(this.focusedStage)this.toggleFocus(false);
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    if (this.workspaceNoticeTimer !== null) window.clearTimeout(this.workspaceNoticeTimer);
    this.workspaceNoticeTimer = null; this.workspaceNoticeLayer = null;
    if (this.plugin.studyWorkspace === this) this.plugin.studyWorkspace = null;
    if (this.plugin.viewEvents.onDocumentCardSelect === this.documentHook) delete this.plugin.viewEvents.onDocumentCardSelect;
    if (this.plugin.viewEvents.onMindmapCardSelect === this.mindmapHook) {
      delete this.plugin.viewEvents.onMindmapCardSelect;
      this.plugin.mindmapView?.bindDefaultSourceJump();
    }
    this.dismissPopup(); this.board?.dispose(); this.board = null; this.research?.dispose(); this.research=null; this.ai?.dispose(); this.ai=null;
    await this.openChain.catch(() => {});
    await this.closeComparison();
    await this.releaseReader();
    this.handwritingReturn = null; this.handwritingReturnButton?.remove(); this.handwritingReturnButton = null;
    this.renderer?.destroy(); this.renderer = null;
  }
  async jumpToHandwritingSource(source: Partial<HandwritingSource>): Promise<void> {
    if (!source.sourceDocId || !source.sourceDocPath || !Number.isInteger(source.sourcePage) || source.sourcePage! < 1) throw new Error("笔迹缺少完整来源快照");
    const document = this.plugin.store.documents.find(item => item.id === source.sourceDocId);
    if (!document) throw new Error("来源文档 ID 已不存在");
    const file = this.app.vault.getAbstractFileByPath(document.path);
    if (!(file instanceof TFile)) throw new Error("来源文档不存在");
    const current = this.reader, path = current?.getFilePath(), currentDocument = this.plugin.store.documents.find(item => item.path === path);
    if (!current || !path || !currentDocument) throw new Error("当前阅读位置不可用");
    const scroll = current.getScrollContainer();
    const previous: ReaderReturnPosition = { path, documentId: currentDocument.id, page: current instanceof ReaderView ? current.getCurrentPage() : undefined, scrollTop: scroll.scrollTop, scrollLeft: scroll.scrollLeft };
    this.handwritingReturn = previous;
    if (!this.handwritingReturnButton) {
      this.handwritingReturnButton = el("button", { type: "button", class: "ms-handwriting-return", text: "返回原阅读位置", "aria-label": "返回原阅读位置" });
      this.handwritingReturnButton.addEventListener("click", () => { void this.returnFromHandwritingSource().catch(error => new Notice("无法恢复阅读位置：" + String(error))); });
      this.readerPane.append(this.handwritingReturnButton);
    }
    const reader = await this.openFile(file);
    if (!(reader instanceof ReaderView) || source.sourcePage! > (reader.getDoc()?.numPages ?? 0)) throw new Error("来源页码不存在");
    if (!await reader.navigateToReference(source.sourcePage!, [], undefined, false)) throw new Error("来源页面未能打开");
  }
  private async returnFromHandwritingSource(): Promise<void> {
    const position = this.handwritingReturn; if (!position) return;
    const document = this.plugin.store.documents.find(item => item.id === position.documentId), file = document && this.app.vault.getAbstractFileByPath(document.path);
    if (!(file instanceof TFile)) throw new Error("原阅读文档不存在");
    const reader = await this.openFile(file);
    if (position.page !== undefined && reader instanceof ReaderView) {
      if (!await reader.restoreExactReadingPosition(position.page, position.scrollTop, position.scrollLeft)) throw new Error("原阅读页码不存在");
    } else reader.getScrollContainer().scrollTo({ top: position.scrollTop, left: position.scrollLeft, behavior: "instant" as ScrollBehavior });
    this.handwritingReturn = null; this.handwritingReturnButton?.remove(); this.handwritingReturnButton = null;
  }
  openFile(file: TFile): Promise<ReaderLike> {
    if (!supported(file)) return Promise.reject(new Error("不支持的文档格式：" + file.extension));
    const pending = this.pending.get(file.path);
    // 加载期间关闭文档后，仍按调用顺序排队执行复显。
    if (pending && this.state.reader) return pending;
    const task = this.openChain.catch(() => {}).then(async () => {
      if (this.closed) throw new Error("学习工作区已关闭");
      if (this.reader?.getFilePath() === file.path) {
        this.plugin.activeReader = this.reader;
        if (!this.state.reader) {
          this.state.reader = true;
          this.applyLayout();
          this.drawToolbar();
          this.saveLayout();
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
        return this.reader;
      }
      const preserveRegionMode = this.reader?.getRegionMode() ?? false;
      this.dismissPopup(); this.captureReader(); await this.closeComparison(); await this.releaseReader();
      if (this.closed) throw new Error("学习工作区已关闭");
      let tab = this.state.tabs.find(tab => tab.path === file.path);
      if (!tab) { tab = { path: file.path }; this.state.tabs.push(tab); }
      const restoredTabState = tab.state;
      tab.documentId ??= this.plugin.store.registerDocument(file.path)?.id;
      this.state.activePath = file.path; this.state.reader = true; this.linkedCard = null;
      this.applyLayout();
      this.readerHost.replaceChildren(el("p", { class: "ms-workspace-loading", text: "正在打开 " + file.name + "…" }));
      const reader = ["pdf", "msref"].includes(file.extension.toLowerCase()) ? new ReaderView(this.leaf, this.plugin)
        : file.extension.toLowerCase() === "docx" ? new WordReaderView(this.leaf, this.plugin) : new DocumentReaderView(this.leaf, this.plugin);
      const host = el("div", { class: "ms-workspace-child-view" }), content = el("div", { class: "view-content" });
      host.append(el("div", { class: "ms-workspace-child-header", style: "display:none" }), content);
      // ItemView exposes both containers publicly; no fake WorkspaceLeaf or private view APIs.
      reader.containerEl.replaceWith(host); reader.containerEl = host; reader.contentEl = content;
      this.readerHost.replaceChildren(host); this.reader = reader; this.addChild(reader);
      try {
        // Reserve the saved navigation column before the reader measures its restored position.
        this.readerPane.classList.toggle("has-document-navigation", this.state.documentNavigation);
        reader.setWorkspaceChrome(true);
        await reader.setState({ ...restoredTabState, filePath: file.path, file: file.path });
        // onOpen 在等待文档 I/O 前挂载批注控制器，工具可在加载期间接受切换。
        const opened = reader.onOpen();
        this.connectHandwriting(reader);
        if (preserveRegionMode) reader.setRegionMode(true);
        this.drawToolbar();
        await opened;
        reader.setWorkspaceChrome(true);
        if (this.closed) throw new Error("学习工作区已关闭");
        if (reader.getFilePath() !== file.path) throw new Error("文档未完成加载");
        this.plugin.activeReader = reader; this.plugin.store.registerDocument(file.path);
        const canvas = this.plugin.store.canvases.find(canvas => canvas.id === this.plugin.store.activeCanvasId);
        if (canvas && canvas.lastDocumentPath !== file.path) { canvas.lastDocumentPath = file.path; this.plugin.store.save("workspaceMeta"); }
        this.drawTabs(); this.drawLibrary();
        reader.setRecallHintProvider?.(this.recallHintProvider);
        this.recallSettingsSetId = null;
        this.restoreRecallSettings();
        this.readerHost.append(this.readerLayersButton()); this.drawToolbar(); this.syncDocumentNavigation();
        this.saveLayout(); return reader;
      } catch (error) {
        await this.releaseReader();
        if (!this.closed) { this.showEmptyReader("文档未能打开：" + String(error)); this.drawTabs(); }
        throw error;
      }
    });
    this.openChain = task; this.pending.set(file.path, task);
    void task.finally(() => { if (this.pending.get(file.path) === task) this.pending.delete(file.path); }).catch(() => {});
    return task;
  }
  async openMobileComparison(file: TFile, sync: boolean): Promise<void> {
    await this.closeComparison();
    await this.appendComparison(file, sync);
  }
  private async appendComparison(file: TFile, sync: boolean): Promise<void> {
    const primaryReader = this.reader;
    if (!primaryReader || file.path === primaryReader.getFilePath() || this.comparisons.some(item => item.reader.getFilePath() === file.path)) throw new Error("请选择另一份文档");
    const reader = ["pdf", "msref"].includes(file.extension.toLowerCase()) ? new ReaderView(this.leaf, this.plugin) : file.extension.toLowerCase() === "docx" ? new WordReaderView(this.leaf, this.plugin) : new DocumentReaderView(this.leaf, this.plugin);
    const panel = el("section", { "aria-label": "对照阅读面板", "data-document-path": file.path });
    panel.style.cssText = "display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--background-primary);overflow:hidden";
    const close = el("button", { text: "关闭对照", "aria-label": "关闭对照" }); close.addEventListener("click", () => { void this.closeComparison(); });
    const syncLabel = el("label", { text: "同步滚动" }), syncToggle = el("input", { type: "checkbox", "aria-label": "同步滚动" }) as HTMLInputElement;
    syncToggle.checked = sync; syncLabel.prepend(syncToggle);
    const host = el("div", { class: "ms-workspace-child-view", style: "flex:1;min-height:0" }), content = el("div", { class: "view-content" });
    host.append(el("div", { style: "display:none" }), content); reader.containerEl.replaceWith(host); reader.containerEl = host; reader.contentEl = content;
    panel.append(close, syncLabel, host);
    const divider = el("div", { role: "separator", "aria-label": "调整对照文档宽度" });
    this.readerHost.append(divider, panel);
    const entry: ComparisonView = { reader, panel, divider, cleanup: null }; this.comparisons.push(entry); this.addChild(reader);
    divider.addEventListener("pointerdown", event => { event.preventDefault(); divider.setPointerCapture(event.pointerId); });
    divider.addEventListener("pointermove", event => {
      if (!divider.hasPointerCapture(event.pointerId) || !this.reader) return;
      const rect = this.readerHost.getBoundingClientRect(), vertical = this.readerHost.style.flexDirection === "column";
      const ratio = clamp(vertical ? (event.clientY - rect.top) / Math.max(1, rect.height) : (event.clientX - rect.left) / Math.max(1, rect.width), .2, .8);
      this.reader.containerEl.style.flex = "0 0 " + ratio * 100 + "%"; panel.style.flex = "0 0 " + (1 - ratio) * 100 + "%";
    });
    try {
      reader.setWorkspaceChrome(true); await reader.setState({ filePath: file.path, file: file.path }); await reader.onOpen();
      if (reader.getFilePath() !== file.path) throw new Error("对照文档未加载");
      const a = primaryReader.getScrollContainer(), b = reader.getScrollContainer(); let busy = false;
      const move = (from: HTMLElement, to: HTMLElement) => { if (busy || !syncToggle.checked) return; busy = true; const range = from.scrollHeight - from.clientHeight; to.scrollTop = range > 0 ? from.scrollTop / range * Math.max(0, to.scrollHeight - to.clientHeight) : 0; requestAnimationFrame(() => busy = false); };
      const ab = () => move(a, b), ba = () => move(b, a); a.addEventListener("scroll", ab); b.addEventListener("scroll", ba);
      entry.cleanup = () => { a.removeEventListener("scroll", ab); b.removeEventListener("scroll", ba); };
      this.layoutComparisons();
    } catch (error) { await this.closeComparison(); throw error; }
  }
  private async setDocumentViewCount(count: 1 | 2 | 3): Promise<void> {
    if (!this.reader) throw new Error("请先打开文档");
    this.state.reader = true; this.applyLayout();
    const candidates = this.documents().filter(file => file.path !== this.reader?.getFilePath());
    if (candidates.length < count - 1) throw new Error("单/双/三视图需要学习集中有足够文档");
    await this.closeComparison();
    for (const file of candidates.slice(0, count - 1)) await this.appendComparison(file, false);
    this.layoutComparisons();
  }
  private setComparisonDirection(direction: "auto" | "horizontal" | "vertical"): void {
    this.comparisonDirection = direction; this.layoutComparisons();
  }
  private layoutComparisons(): void {
    if (!this.readerHost) return;
    const vertical = this.comparisonDirection === "vertical";
    this.readerHost.style.flexDirection = vertical ? "column" : "row";
    this.readerHost.dataset.viewCount = String(this.comparisons.length + 1); this.readerHost.dataset.comparisonDirection = vertical ? "vertical" : "horizontal";
    const primary = this.reader?.containerEl;
    if (primary) { primary.style.flex = "1 1 0"; primary.style.width = ""; primary.style.height = ""; primary.style.maxWidth = "none"; primary.style.maxHeight = "none"; }
    for (const item of this.comparisons) {
      item.panel.style.flex = "1 1 0"; item.panel.style.maxWidth = "none"; item.panel.style.maxHeight = "none";
      item.panel.style.borderLeft = vertical ? "none" : "1px solid var(--background-modifier-border)"; item.panel.style.borderTop = vertical ? "1px solid var(--background-modifier-border)" : "none";
      item.divider.style.cssText = vertical ? "height:8px;flex:0 0 8px;cursor:row-resize;touch-action:none;background:var(--background-modifier-border)" : "width:8px;flex:0 0 8px;cursor:col-resize;touch-action:none;background:var(--background-modifier-border)";
    }
  }
  private swapComparisonPositions(): void {
    const item = this.comparisons[0], primary = this.reader?.containerEl;
    if (!item || this.comparisons.length !== 1 || !primary) return;
    if (this.comparisonSwapped) { this.readerHost.insertBefore(primary, item.panel); this.readerHost.insertBefore(item.divider, item.panel); }
    else { this.readerHost.insertBefore(item.panel, primary); this.readerHost.insertBefore(item.divider, primary); }
    this.comparisonSwapped = !this.comparisonSwapped; this.layoutComparisons();
  }
  private async closeComparison(): Promise<void> {
    const items = this.comparisons.splice(0).reverse();
    for (const item of items) { item.cleanup?.(); item.cleanup = null; try { await item.reader.onClose(); } finally { this.removeChild(item.reader); item.divider.remove(); item.panel.remove(); } }
    this.comparisonSwapped = false;
    if (this.reader) { this.plugin.activeReader = this.reader; const primary = this.reader.containerEl; primary.style.flex = ""; primary.style.width = ""; primary.style.height = ""; primary.style.maxWidth = ""; primary.style.maxHeight = ""; }
    if (this.readerHost) { this.readerHost.style.flexDirection = ""; this.readerHost.dataset.viewCount = "1"; delete this.readerHost.dataset.comparisonDirection; }
  }
  private captureReader(): void {
    if (!this.reader) return;
    const path = this.reader.getFilePath();
    const tab = this.state.tabs.find(tab => tab.path === path || tab.documentId && this.plugin.store.documents.some(doc => doc.id === tab.documentId && doc.path === path));
    if (tab) tab.state = this.reader.getState();
  }
  private async releaseReader(): Promise<void> {
    this.closePageDialog?.();
    this.closeSpeechDialog?.();
    if (this.popup?.classList.contains("ms-read-settings")) this.dismissPopup();
    this.documentNavigation?.dispose(); this.documentNavigation = null; this.readerPane?.classList.remove("has-document-navigation");
    const reader = this.reader; if (!reader) return;
    this.readerHandwritingDisposers.splice(0).forEach(dispose=>dispose());
    if("setHandwritingSyncAvailable"in reader)(reader as ChildReader & {setHandwritingSyncAvailable(value:boolean):void}).setHandwritingSyncAvailable(false);
    this.reader = null;
    if (this.readerTool === "region") {
      this.readerTool = "text";
      this.root.dataset.readerTool = "text";
      if (!this.closed) this.drawToolbar();
    }
    try { await reader.onClose(); } finally { this.removeChild(reader); reader.containerEl.remove(); }
  }
  /** The plugin serializes source and reference updates before refreshing open documents. */
  async remapDocuments(renames: {oldPath:string;newPath:string}[], collections: Set<string>): Promise<void> {
    await this.openChain.catch(()=>{}); if(this.closed)return;
    this.captureReader();
    for(const {oldPath,newPath} of renames){
      for (const tab of this.state.tabs) {
        if (tab.path !== oldPath) continue;
        tab.path = newPath;
        if (tab.state) {
          tab.state.filePath = newPath;
          if (typeof tab.state.file === "string") tab.state.file = newPath;
        }
      }
      if(this.state.activePath===oldPath)this.state.activePath=newPath;
    }
    const path=this.state.activePath;
    if(path&&this.reader?.getFilePath()!==path){const file=this.app.vault.getAbstractFileByPath(path);if(file instanceof TFile)await this.openFile(file);}
    else if(path&&collections.has(path)&&this.reader instanceof ReaderView)await this.reader.refreshPageCollection();
    this.refresh(true);this.saveLayout();
  }
  private shouldEnableAutomaticTextExcerpt(reader: ChildReader | null = this.reader): boolean {
    if (!reader || this.readerTool !== "text" || reader.getRegionMode()) return false;
    if (reader.getBlockSelectionMode?.()) return false;
    // P0: 连续摘录会话（文本笔激活）——最高优先级，逐笔自动提交
    if (reader instanceof ReaderView && reader.getContinuousExcerpt().active) return true;
    // P1: 显式设置「拖选文本自动高亮」（默认 false）+ 场景为摘录或书写
    if (!this.plugin.store.settings.autoHighlightOnSelect) return false;
    const scene = this.plugin.store.getStudyScene(this.plugin.store.activeStudySetId ?? "");
    return scene?.interfaceMode === "scenes" && (scene.sceneId === "excerpt" || scene.sceneId === "writing");
  }
  private syncAutomaticTextExcerpt(reader: ChildReader | null = this.reader): void {
    reader?.setAutomaticTextExcerpt(this.shouldEnableAutomaticTextExcerpt(reader));
  }
  private readerCaptureTool(reader: ChildReader): string {
    if (reader.getRegionMode()) return "region";
    const mode = reader.getHandwritingMode();
    return mode === "off" ? "text" : mode;
  }
  private connectHandwriting(reader:ChildReader):void {
    const scene = this.plugin.store.getStudyScene(this.plugin.store.activeStudySetId ?? "");
    if (scene?.interfaceMode === "scenes") reader.setRecallMode(scene.sceneId === "recall");
    this.readerHandwritingDisposers.splice(0).forEach(dispose=>dispose());
    if(reader instanceof ReaderView){reader.setContinuousExcerptListener(()=>{if(!this.closed&&this.reader===reader){this.syncAutomaticTextExcerpt(reader);this.drawToolbar();}});this.readerHandwritingDisposers.push(()=>reader.setContinuousExcerptListener(null));}
    if (reader instanceof ReaderView) {
      const saveReadingLayout = () => {
        this.readingLayoutTimer = null;
        if (this.closed || this.reader !== reader) return;
        if (reader.isPinching()) this.readingLayoutTimer = window.setTimeout(saveReadingLayout, 250);
        else this.saveLayout();
      };
      this.readerHandwritingDisposers.push(reader.subscribeReadingStateChange(() => {
        if (this.closed || this.reader !== reader) return;
        if (this.readingLayoutTimer !== null) window.clearTimeout(this.readingLayoutTimer);
        this.readingLayoutTimer = window.setTimeout(saveReadingLayout, 250);
      }));
    }
    this.readerHandwritingDisposers.push(reader.subscribeHandwritingModeChange(mode=>{
      this.readerTool=this.readerCaptureTool(reader);
      if(!this.syncingHandwriting&&reader.getHandwritingSyncPreference()&&this.renderer){this.syncingHandwriting=true;try{this.renderer.setHandwritingMode(mode);}finally{this.syncingHandwriting=false;}}
      this.syncAutomaticTextExcerpt(reader);
      this.drawToolbar();
    }),reader.subscribeRegionModeChange(on=>{
      if (on || this.readerTool === "region") this.readerTool = this.readerCaptureTool(reader);
      this.syncAutomaticTextExcerpt(reader);
      this.drawToolbar();
    }),reader.subscribeHandwritingSyncPreference(enabled=>{if(enabled&&this.renderer)this.renderer.setHandwritingMode(reader.getHandwritingMode());}),reader.subscribeEditHistory(state=>{if(state.canUndo||state.canRedo)this.historyScope="reader";this.syncHistoryButtons();}));
    if("setHandwritingSyncAvailable"in reader)(reader as ChildReader & {setHandwritingSyncAvailable(value:boolean):void}).setHandwritingSyncAvailable(!!this.renderer);
    if(reader.getHandwritingSyncPreference())this.renderer?.setHandwritingMode(reader.getHandwritingMode());
    this.readerTool=this.readerCaptureTool(reader);
    this.syncAutomaticTextExcerpt(reader);
    this.syncCleanPenStrip();
  }
  private recallHintProvider = async (request: import("../types").RecallHintRequest): Promise<import("../types").RecallHintResult> => {
    const english = request.language === "en";
    const fallback = english ? [
      request.title ? `Key concept: ${request.title}` : "",
      request.parentTitle ? `Hierarchy: ${request.parentTitle}` : "",
      request.keywords.length ? `Related terms: ${request.keywords.slice(0, 4).join(", ")}` : "",
      request.excerpt ? `Context cue: recall the definition, structure, or conclusion of this ${request.excerptLength}-character excerpt.` : "This is an image or area excerpt. Recall its surrounding context.",
    ].filter(Boolean) : [
      request.title ? `关键概念：${request.title}` : "",
      request.parentTitle ? `所在层级：${request.parentTitle}` : "",
      request.keywords.length ? `关联词：${request.keywords.slice(0, 4).join("、")}` : "",
      request.excerpt ? `内容提示：先回忆这段 ${request.excerptLength} 字摘录的定义、结构或结论。` : "这是一处图片或区域摘录，先回忆它所在的上下文。",
    ].filter(Boolean);
    if (!hasDeviceRecallHintProvider(this.plugin.app)) return { lines: fallback, source: "structured" };
    const lines = await requestDeviceRecallHint(request, this.plugin.app);
    return lines.length ? { lines, source: "device" } : { lines: fallback, source: "structured" };
  };
  private showEmptyReader(message = "选择学习文档，边读边摘录到脑图。"): void {
    const empty = el("div", { class: "ms-workspace-empty" });
    const open = el("button", { class: "ms-btn primary", text: "打开文档" }); open.addEventListener("click", () => this.chooseDocument());
    const load = el("button", { class: "ms-btn", text: "从电脑导入" }); load.addEventListener("click", () => this.importFiles());
    empty.append(el("strong", { text: "文档阅读" }), el("p", { text: message }), open, load);
    this.readerHost.replaceChildren(empty);
  }
  refresh(force = false): void {
    if (this.closed) return;
    const focused = this.root.ownerDocument.activeElement;
    const editing = this.isEditing();
    if (!force && editing) { this.pendingRefreshAfterEdit = true; return; }
    this.pendingRefreshAfterEdit = false;
    const title=this.getDisplayText();
    if(title!==this.headerTitle){
      const previous=this.headerTitle,owner=this.containerEl.ownerDocument;
      this.headerTitle=title;
      // Obsidian caches the leaf title separately from the view's display text.
      (this.leaf as WorkspaceLeaf & {updateHeader?:()=>void}).updateHeader?.();
      const heading=this.containerEl.querySelector<HTMLElement>(".view-header-title");
      if(heading)heading.textContent=title;
      // Preserve the host's vault/version suffix and never rename another active view.
      if(previous&&this.app.workspace.activeLeaf===this.leaf&&owner.title.startsWith(previous+" - "))owner.title=title+owner.title.slice(previous.length);
    }
    this.applyReadingTheme();
    const store = this.plugin.store;
    this.restoreRecallSettings();
    this.syncAutomaticTextExcerpt();
    const scope = JSON.stringify([store.activeStudySetId, store.activeCanvasId]);
    const fixedKey=JSON.stringify([scope,store.workspaceMetaRevision,store.nodesRevision]);
    if(fixedKey!==this.fixedViewsSignature){this.fixedViewsSignature=fixedKey;this.drawFixedViews();}
    const toolbarKey = this.currentToolbarSignature();
    if (force || toolbarKey !== this.toolbarSignature) {
      if (editing && this.toolbar.contains(focused)) this.pendingRefreshAfterEdit = true;
      else { this.drawToolbar(); this.toolbarSignature = toolbarKey; }
    }
    const libraryKey = JSON.stringify([store.activeStudySetId, store.activeCanvasId, store.workspaceMetaRevision, store.nodesRevision, this.state.activePath]);
    if (force || libraryKey !== this.librarySignature) { this.drawLibrary(); this.librarySignature = libraryKey; }
    if (force || this.renderedScope !== scope) {
      this.renderer?.requestRender(force);
      this.renderedScope = scope;
    }
    const auxiliary = this.activeAuxiliary;
    if (auxiliary !== "none" || this.auxiliaryKind !== "none") {
      const auxiliaryKey = JSON.stringify([auxiliary, scope, store.activeReviewDeckId, store.cardsRevision,
        store.reviewRevision, store.workspaceMetaRevision, store.cards.length, store.reviewDecks.length]);
      if (force || this.auxiliaryKind !== auxiliary || auxiliaryKey !== this.auxiliarySignature) {
        if (this.auxiliaryKind === auxiliary && editing && this.auxiliary.contains(focused)) this.pendingRefreshAfterEdit = true;
        else { this.drawAuxiliary(); this.auxiliarySignature = auxiliaryKey; }
      }
    }
    this.drawTabs(); this.syncDocumentNavigation();
  }
  private syncDocumentNavigation(): void {
    if (!this.reader || !this.state.documentNavigation) {
      this.documentNavigation?.dispose(); this.documentNavigation = null;
      this.readerPane?.classList.remove("has-document-navigation"); return;
    }
    if (this.documentNavigation) { this.documentNavigation.setTab(this.state.documentNavigationTab); return; }
    this.documentNavigation = new DocumentNavigation(this.plugin, this.reader, this.state.documentNavigationTab, tab => { this.state.documentNavigationTab = tab; this.saveLayout(); });
    this.readerTabRow.append(this.documentNavigation.tabs); this.readerPane.append(this.documentNavigation.element);
    this.readerPane.classList.add("has-document-navigation");
  }
  private toggleDocumentNavigation(tab?: DocumentNavigationTab): void {
    if (!this.reader) { this.chooseDocument(); return; }
    this.dismissPopup();
    if (tab) {
      this.state.documentNavigationTab = tab;
      this.state.documentNavigation = true;
    } else this.state.documentNavigation = !this.state.documentNavigation;
    this.syncDocumentNavigation();
    this.drawToolbar(); this.saveLayout();
  }
  private scheduleRefresh(): void {
    if (this.closed || this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.isEditing()) { this.pendingRefreshAfterEdit = true; return; }
      this.refresh();
    }, 60);
  }
  private isEditing(): boolean {
    const focused = this.root.ownerDocument.activeElement;
    return focused instanceof HTMLElement && this.root.contains(focused)
      && !!focused.closest("input,textarea,[contenteditable=true]");
  }
  private toolbarButton(icon: string, label: string, callback: () => void, active?: boolean): HTMLButtonElement {
    const button = el("button", { type: "button", class: "ms-tb-btn" + (active ? " is-active" : ""), title: label, "aria-label": label });
    if (active !== undefined) button.setAttribute("aria-pressed", String(active));
    button.style.setProperty("padding", "5px", "important");setNativeIcon(button, icon); button.addEventListener("click", callback); return button;
  }
  private getWorkspaceEditHistoryState(): { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string } {
    return {
      canUndo: !this.applyingWorkspaceHistory && this.workspaceUndo.length > 0,
      canRedo: !this.applyingWorkspaceHistory && this.workspaceRedo.length > 0,
      undoLabel: this.workspaceUndo[this.workspaceUndo.length - 1]?.label,
      redoLabel: this.workspaceRedo[this.workspaceRedo.length - 1]?.label,
    };
  }
  private recordWorkspaceEdit(label: string, apply: (redo: boolean) => Promise<void>): void {
    this.workspaceUndo.push({ label, apply });
    if (this.workspaceUndo.length > 40) this.workspaceUndo.shift();
    this.workspaceRedo = [];
    this.historyScope = "workspace";
    this.syncHistoryButtons();
  }
  private async applyWorkspaceHistory(redo: boolean): Promise<void> {
    if (this.closed || this.applyingWorkspaceHistory) return;
    const source = redo ? this.workspaceRedo : this.workspaceUndo;
    const target = redo ? this.workspaceUndo : this.workspaceRedo;
    const change = source[source.length - 1];
    if (!change) return;
    this.applyingWorkspaceHistory = true;
    this.syncHistoryButtons();
    try {
      await change.apply(redo);
      if (this.closed) return;
      source.pop();
      target.push(change);
      this.historyScope = "workspace";
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      this.applyingWorkspaceHistory = false;
      this.syncHistoryButtons();
      this.scheduleRefresh();
    }
  }
  private async refreshOpenPageCollection(path: string, preserveEditHistory = true): Promise<void> {
    const tasks: Promise<void>[] = [];
    if (this.reader instanceof ReaderView && this.reader.getFilePath() === path) {
      tasks.push(this.reader.refreshPageCollection(undefined, preserveEditHistory));
    }
    for (const item of this.comparisons) {
      if (item.reader instanceof ReaderView && item.reader.getFilePath() === path) {
        tasks.push(item.reader.refreshPageCollection(undefined, preserveEditHistory));
      }
    }
    await Promise.all(tasks);
  }
  private syncHistoryButtons():void {
    const state=this.currentHistoryState();
    const isLibrary=this.historyScope==="library";
    const undoTitle=state?.undoLabel?"撤销"+state.undoLabel:!isLibrary?"没有可撤销的手写、批注或页编辑":"没有可撤销的卡片或脑图变更";
    const redoTitle=state?.redoLabel?"重做"+state.redoLabel:!isLibrary?"没有可重做的手写、批注或页编辑":"没有可重做的卡片或脑图变更";
    if(this.undoButton){this.undoButton.disabled=!state?.canUndo;this.undoButton.title=undoTitle;}
    if(this.redoButton){this.redoButton.disabled=!state?.canRedo;this.redoButton.title=redoTitle;}
    for(const undo of this.bottomCapsule?.querySelectorAll<HTMLButtonElement>('[data-bottom-action="undo"]')??[]){undo.disabled=!state?.canUndo;undo.title=undoTitle;}
    for(const redo of this.bottomCapsule?.querySelectorAll<HTMLButtonElement>('[data-bottom-action="redo"]')??[]){redo.disabled=!state?.canRedo;redo.title=redoTitle;}
    this.bottomOverflow?.syncItemStates();
  }
  private async applyHistory(redo:boolean):Promise<void> {
    if(this.historyScope==="library"){if(redo)this.plugin.store.redoLibraryChange();else this.plugin.store.undoLibraryChange();}
    else if(this.historyScope==="workspace"){
      const ws=this.getWorkspaceEditHistoryState();
      if(redo?ws.canRedo:ws.canUndo)await this.applyWorkspaceHistory(redo);
      else if(redo)await this.reader?.redoLastEdit();
      else await this.reader?.undoLastEdit();
    }else{
      const readerState=this.reader?.getEditHistoryState();
      if(redo?readerState?.canRedo:readerState?.canUndo){if(redo)await this.reader?.redoLastEdit();else await this.reader?.undoLastEdit();}
      else{
        const ws=this.getWorkspaceEditHistoryState();
        if(redo?ws.canRedo:ws.canUndo)await this.applyWorkspaceHistory(redo);
      }
    }
    this.syncHistoryButtons();this.scheduleRefresh();
  }
  private compactWorkspaceTools?: HTMLButtonElement;
  private syncPageMenuPreferences?: () => void;

  private drawToolbar(): void {
    this.root.dataset.readerTool=this.readerTool;
    const store = this.plugin.store;
    if (this.compactWorkspaceTools) {
      closeToolbarMenu(this.compactWorkspaceTools);
      this.compactWorkspaceTools = undefined;
    }
    this.toolbar.replaceChildren();
    const activeSet=store.studySets.find(set=>set.id===store.activeStudySetId);
    const selection=activeSet?store.getStudyScene(activeSet.id):undefined;
    const template=selection?store.getSceneTemplates().find(item=>item.id===selection.templateId):undefined;
    const sceneHeader=selection?.interfaceMode==="scenes";
    const compactBar = !sceneHeader && this.prefersCompactWorkspaceBar();
    this.toolbar.style.minHeight = sceneHeader ? "" : compactBar ? "34px" : "58px";
    this.toolbar.style.paddingBlock = compactBar ? "0" : "";
    this.toolbar.classList.toggle("has-scene-header",sceneHeader);
    this.root.classList.toggle("has-scene-header",sceneHeader);
    this.root.dataset.statusBar = sceneHeader ? (template?.statusBar ?? "full") : "full";
    const canvas=store.canvases.find(item=>item.id===store.activeCanvasId);
    const context=el("div",{class:"ms-workspace-context", "aria-label":"当前工作区信息"});
    const contextIcon=(icon:string,label:string,action:()=>void)=>{const button=this.toolbarButton(icon,label,action);button.classList.add("ms-workspace-context-icon","clickable-icon");return button;};
    context.append(contextIcon("house","打开学习集与文档",()=>this.showStudyHome()));
    const contextItem=(label:string,value:string,icon:string|undefined,action:(item:HTMLButtonElement,event:MouseEvent)=>void)=>{
      const item=el("button",{type:"button",class:"ms-workspace-context-item clickable-icon","aria-label":label+"："+value,title:value}) as HTMLButtonElement;
      if(icon){const glyph=el("span",{class:"ms-workspace-context-glyph","aria-hidden":"true"});setNativeIcon(glyph,icon);item.append(glyph);}
      const text=el("span",{class:"ms-workspace-context-text"});text.append(el("span",{class:"ms-workspace-context-label",text:label}),el("span",{class:"ms-workspace-context-value",text:value}));
      const chevron=el("span",{class:"ms-workspace-context-chevron","aria-hidden":"true"});setNativeIcon(chevron,"chevron-down");
      item.append(text,chevron);item.addEventListener("click",event=>action(item,event));context.append(item);
    };
    contextItem("学习集",activeSet?.name??"未选择",undefined,()=>this.openStudyMenu());
    contextItem("场景模板",template?.name??"传统界面",undefined,item=>this.openSceneTemplateMenu(item));
    contextItem("文档",this.state.activePath?.split("/").pop()??"未打开","file-text",item=>this.openDocumentMenu(item));
    contextItem("脑图",canvas?.name??"未选择","share-2",(_item,event)=>this.renderer?.openCanvasMenu(event));
    const favoritesButton=contextIcon("star","收藏",()=>this.openFavoritesMenu(favoritesButton));
    const searchButton=contextIcon("search","全局搜索",()=>openGlobalSearch(this.plugin,()=>this.reader,true));
    const followButton=el("button",{type:"button",class:"ms-workspace-follow-selection clickable-icon","aria-label":"跟着选中"});
    const destinationMode = effectiveExcerptMode(store, activeSet);
    const targetActive = destinationMode === "last" || destinationMode === "parent";
    followButton.classList.toggle("is-active", targetActive);
    if (targetActive) followButton.style.color = "var(--text-accent, #4d55ca)";
    const refreshFollowTitle = () => { followButton.title = this.excerptDestinationFeedback(activeSet); };
    refreshFollowTitle();
    followButton.addEventListener("pointerenter", refreshFollowTitle);
    followButton.addEventListener("focus", refreshFollowTitle);
    const followChevron=el("span",{class:"ms-workspace-follow-selection-chevron","aria-hidden":"true"});setNativeIcon(followChevron,"chevron-down");
    followButton.append(el("span",{class:"ms-workspace-follow-selection-label",text:"跟着选中"}),followChevron);
    followButton.addEventListener("click",()=>this.openExcerptDestinationMenu(followButton));
    context.append(favoritesButton, searchButton);
    const exitFocus = this.focusedStage
      ? el("button", { type: "button", class: "ms-native-text-tool ms-exit-focus", text: "退出专注（Esc）" })
      : null;
    exitFocus?.addEventListener("click", () => this.toggleFocus());
    const reopenButton = (pane: "reader" | "mindmap", text: string, label: string, action: () => void) => {
      const button = el("button", {
        type: "button", class: "ms-native-text-tool is-active", text, "aria-label": label, "data-reopen-pane": pane,
      });
      button.style.flex = "none";
      button.addEventListener("click", action);
      return button;
    };
    const reopenReader = this.state.reader ? null
      : reopenButton("reader", "打开文档", "打开文档视图", () => { void this.reopenDocumentPane(); });
    if(sceneHeader){
      if (exitFocus) this.toolbar.append(exitFocus);
      this.toolbar.append(context);
      if (reopenReader) this.toolbar.append(reopenReader);
      if (!this.state.mindmap) this.toolbar.append(reopenButton("mindmap", "显示脑图", "显示脑图", () => this.showMindmap()));
      this.toolbar.append(followButton);
      context.addEventListener("scroll", () => this.syncTopContextOverflow(context), { passive: true });
      context.addEventListener("focusin", ({ target }) => {
        if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
        const viewport = context.getBoundingClientRect();
        const button = target.getBoundingClientRect();
        // 键盘进入半露出的入口时，把按钮与内侧焦点环一起滚入视野。
        const left = button.left - viewport.left;
        const right = button.right - viewport.right;
        if (left < 0 || right > 0) context.scrollBy({ left: left < 0 ? left : right, behavior: "instant" });
      });
      this.syncTopContextOverflow(context);
      this.undoButton=null;
      this.redoButton=null;
      const destination=activeSet?.excerptDestination,target=destination?.nodeId&&destination.mode!=="document"&&destination.canvasId===store.activeCanvasId?store.getNode(destination.nodeId):undefined;
      const label=targetActive?this.excerptDestinationFeedback(activeSet):destination?.mode==="free"?"自由摘录（不自动连线）":destination?.mode==="mindmap"?"自动加入脑图":destination?.mode==="document"?"只留在文档":destination?.mode==="contents"?"跟着目录":destination?.mode==="selection"?"跟着选中":target?`固定 · ${target.title}`:"目录 · 屏幕位置";
      const button=el("button",{type:"button",class:"ms-excerpt-destination clickable-icon","aria-label":"摘录落点："+label,title:label});
      setNativeIcon(button,"crosshair");
      button.addEventListener("click",()=>this.openExcerptDestinationMenu(button));
      this.toolbar.append(button);
    }else{
      const topRow=el("div",{class:"ms-workspace-toolbar-top"});
      if (exitFocus) topRow.append(exitFocus);
      if (reopenReader) topRow.append(reopenReader);
      topRow.append(context,followButton);
      this.toolbar.append(topRow);
      const main = el("div", { class: "ms-native-main-tools" });
      const divider = () => el("span", { class: "ms-native-tool-divider", "aria-hidden": "true" });
      const tool = (icon: string, label: string, action: () => void, active?: boolean) => this.toolbarButton(icon,label,action,active);
      const map = el("button", { class: "ms-native-text-tool" + (this.state.mindmap ? " is-active" : ""), text: "脑图", "aria-label": "显示或隐藏脑图", "aria-pressed": String(this.state.mindmap) });
      if (!this.state.mindmap) {
        map.title = "显示脑图";
        map.dataset.reopenPane = "mindmap";
        map.style.boxShadow = "inset 0 0 0 1px var(--ms-top-focus-ring)";
      }
      map.addEventListener("click", () => { this.state.mindmap=!this.state.mindmap; if(!this.state.mindmap)this.state.reader=true; this.layoutChanged(); });
      const selectTool = (icon:string, label:string, mode:string) => {
        const button=tool(icon,label,()=>this.useReaderTool(mode),this.readerTool===mode);
        button.dataset.readerTool=mode; return button;
      };
      const pen=selectTool("pencil","手写画笔与设置","pen"); pen.addEventListener("dblclick",()=>this.reader?.openHandwritingSettings(pen));
      this.undoButton=tool("undo-2","撤销",()=>this.applyHistory(false));
      this.redoButton=tool("redo-2","重做",()=>this.applyHistory(true));
      main.append(
        tool("panel-left","显示或隐藏学习集列表",()=>this.toggleLibrary(),this.libraryVisible),
        tool("house","学习集与文档",()=>this.showStudyHome()),
        this.undoButton,this.redoButton,
        map,divider(),tool("settings-2","文档与脑图联动设置",()=>this.cycleLinkMode()),
        selectTool("hand","移动与选择","hand"),selectTool("baseline","文本摘录","text"),
        selectTool("scan","区域摘录","region"),selectTool("between-horizontal-start","留白","extend"),divider(),pen,
        tool("type","文字批注",()=>this.readerAction("文字批注")),tool("image","插入图片批注",()=>this.readerAction("插入图片批注")),divider(),
        el("span",{class:"ms-workspace-spacer"}),
        ...(!this.focusedStage ? [tool("scan-line","专注工作区",()=>this.toggleFocus(),false)] : []),
        tool("columns","双文对照",()=>{if(this.reader instanceof ReaderView)this.reader.compare((file,sync)=>this.openMobileComparison(file,sync));else new Notice("请先打开 PDF 文档");}),
        tool("file-search","文档内搜索",()=>this.openReaderSearch()),
        tool("scan-text","识别当前扫描页",()=>{if(this.reader instanceof ReaderView)void this.reader.recognizeCurrentPage();else new Notice("请先打开 PDF 文档");}),
        tool("book-marked","文档目录与书签",()=>this.toggleDocumentNavigation(),this.state.documentNavigation),
        tool("more-vertical","文档与工作区设置",()=>this.openLayoutMenu(this.compactWorkspaceTools))
      );
      const side=el("div",{class:"ms-native-side-tools"});
      const auxiliary = this.activeAuxiliary;
      if(auxiliary!=="none"||this.isMobileSplit)for(const [key,label] of [["cards","卡片"],["review","复习"]] as const){
        const button=el("button",{class:"ms-native-text-tool"+(auxiliary===key?" is-active":""),text:label,"aria-label":key==="cards"?"卡片列表":"复习卡组","aria-pressed":String(auxiliary===key)});
        button.addEventListener("click",()=>{this.selectAuxiliary(auxiliary===key?"none":key);}); side.append(button);
      }
      side.append(tool("sparkles","AI 学习助手",()=>this.openAuxiliary("ai"),auxiliary==="ai"));
      if(auxiliary!=="none")side.append(tool("globe","研究浏览器",()=>this.openAuxiliary("research"),auxiliary==="research"));
      side.append(tool("ellipsis","学习集更多设置",()=>this.openStudyMore()));
      if (compactBar) {
        const core = [map, ...main.querySelectorAll<HTMLButtonElement>('[data-reader-tool]:not([data-reader-tool="extend"])')];
        const readerTools = Array.from(main.querySelectorAll("button")).filter(button =>
          !core.includes(button) && button.getAttribute("aria-label") !== "学习集与文档");
        const workspaceTools = Array.from(side.querySelectorAll("button"));
        const tools = this.compactWorkspaceTools = el("button", {
          type: "button", class: "ms-native-text-tool", text: "工具 ▾",
          "aria-haspopup": "menu", "aria-expanded": "false",
        });
        tools.style.flexShrink = "0";
        tools.addEventListener("click", () => {
          showToolbarMenu(tools, menu => {
            menu.addItem(item => item.setTitle("阅读与摘录").setIsLabel(true));
            addToolbarMenuControls(menu, readerTools);
            menu.addItem(item => item.setTitle("手写设置").setDisabled(!this.reader).onClick(() => {
              menu.hide();
              this.reader?.openHandwritingSettings(pen);
            }));
            menu.addItem(item => item.setTitle("学习集").setIsLabel(true));
            addToolbarMenuControls(menu, workspaceTools);
          });
        });
        main.replaceChildren(...core, tools);
        Object.assign(main.style, { flex: "none", padding: "0", gap: "2px" });
        topRow.style.gap = "4px";
        topRow.style.overflowX = "auto";
        topRow.style.scrollbarWidth = "none";
        topRow.insertBefore(main, context);
      } else {
        const controlsId=uid("workspace-tools");
        const controls=el("div",{class:"ms-workspace-toolbar-controls",id:controlsId});controls.append(main,side);
        topRow.style.minHeight = "28px";
        controls.style.minHeight = "30px";
        this.toolbar.append(controls);
      }
    }
    this.syncHistoryButtons();
    this.drawBottomCapsule();
    this.syncCleanPenStrip();
    this.toolbarSignature=this.currentToolbarSignature();
  }
  private syncTopContextOverflow(context: HTMLElement): void {
    const { scrollLeft, scrollWidth, clientWidth } = context;
    context.toggleAttribute("data-overflow-left", scrollLeft > 0.5);
    context.toggleAttribute("data-overflow-right", scrollWidth - clientWidth - scrollLeft > 0.5);
  }
  private prefersCompactWorkspaceBar(): boolean {
    const { settings } = this.plugin.store;
    return settings.compactWorkspaceBar === true || settings.pageMenuLayout === "compact";
  }

  private currentToolbarSignature():string {
    const store=this.plugin.store;
    const activeSet = store.studySets.find(set => set.id === store.activeStudySetId);
    const destinationFeedback = this.excerptDestinationFeedback(activeSet);
    return JSON.stringify([store.settings.pageMenuLayout ?? "standard",store.settings.compactWorkspaceBar === true,store.activeStudySetId,store.activeCanvasId,store.studySets.map(set=>[set.id,set.name,set.excerptDestination]),destinationFeedback,store.getStudyScene(store.activeStudySetId??""),store.canvases.map(canvas=>[canvas.id,canvas.name]),this.libraryVisible,this.state.reader,this.state.mindmap,this.activeAuxiliary,this.state.linkMode,this.state.bottomMode,this.state.bottomCollapsed,this.getReadingTheme(),this.readerTool,this.reader?.getFilePath(),this.reader?.getBlockSelectionMode(),this.historyScope,this.handwritingPresets(),this.reader?.getActiveHandwritingPreset?.()]);
  }
  /** 跟随摘录去向时的“跟着选中”定位；未选中时由调用方回退到当前画面。 */
  public isMindmapVisible(): boolean { return this.state.mindmap; }
  public showMindmap(): void {
    this.dismissPopup();
    this.state.mindmap = true;
    this.layoutChanged();
  }

  /** 打开目标卡片所在的脑图并选中节点。 */
  public revealCardInMap(cardId: string): boolean {
    this.dismissPopup();
    const { store } = this.plugin;
    const card = store.getCard(cardId);
    if (!card) return false;
    const targetId = card.groupId ?? cardId;
    const candidates = store.nodes.filter(node => node.cardId === targetId && !node.hidden);
    const node = candidates.find(item => item.canvasId === store.activeCanvasId)
      ?? candidates.find(item => item.canvasId && store.canvases.some(canvas => canvas.id === item.canvasId));
    if (!node) return false;
    if (node.canvasId && node.canvasId !== store.activeCanvasId) store.setActiveCanvas(node.canvasId);
    this.state.reader = true; this.state.mindmap = true; this.applyLayout(); this.refresh(true);
    const revealed = this.renderer?.revealCard(targetId, "direct", { autoZoom: true }) ?? false;
    this.saveLayout();
    return revealed;
  }
  public getMindmapNodeBounds(canvasId?: string): ReadonlyMap<string, NodeBounds> | undefined {
    return this.renderer?.getNodeBounds(canvasId);
  }

  public freeExcerptAnchor(): { x: number; y: number } | undefined {
    return this.renderer?.viewportAnchor();
  }

  public excerptPlacement(): { parentId?: string; x?: number; y?: number } {
    const node = this.renderer?.selectedViewNode();
    if (!node) return {};
    return { parentId: node.id, x: node.x, y: node.y + 150 };
  }
  /** MN5「摘录与手写工具」：把前 4 个摘录颜色与前 4 个手写预设做成槽位面板。 */
  private openExcerptToolSlots(reader: ReaderLike | null): void {
    if (!reader) return;
    const { modal: pane, close } = createModal("摘录与手写工具");
    const colors = this.plugin.store.getEffectiveSceneSettings().colors.slice(0, 4);
    pane.append(el("h4", { text: "摘录工具" }));
    colors.forEach((color, index) => {
      const button = el("button", { class: "ms-native-menu-row", text: `摘录工具${index + 1}`, "data-excerpt-color": color });
      button.addEventListener("click", () => {
        const toolbar = (reader as unknown as { getReaderToolbar?: () => HTMLElement }).getReaderToolbar?.();
        const swatch = toolbar ? [...toolbar.querySelectorAll<HTMLButtonElement>(".ms-swatch")].find(item => item.getAttribute("aria-label") === "标注颜色 " + color) : undefined;
        if (swatch) swatch.click();
        this.plugin.store.settings.defaultColor = color; this.plugin.store.save();
        close();
      });
      pane.append(button);
    });
    pane.append(el("h4", { text: "手写工具" }));
    const presets = (this.plugin.store.settings.handwritingPresets ?? []).slice(0, 4);
    presets.forEach((preset, index) => {
      const button = el("button", { class: "ms-native-menu-row", text: `手写工具${index + 1}`, "data-pen-preset": preset.id });
      if ((reader as unknown as { getActiveHandwritingPreset?: () => string }).getActiveHandwritingPreset?.() === preset.id) button.classList.add("is-active");
      button.addEventListener("click", () => {
        (reader as unknown as { setActiveHandwritingPreset?: (id: string) => void }).setActiveHandwritingPreset?.(preset.id);
        close(); this.drawToolbar();
      });
      pane.append(button);
    });
  }

  /** 5.0.2 简洁显示：顶部把手长按临时隐藏工具栏与浮窗，轻点恢复。 */
  private cleanViewHandle(): HTMLElement {
    const LONG_PRESS_MS = 420;
    const handle = el("button", {
      type: "button",
      class: "ms-clean-view-handle",
      "aria-label": this.state.cleanView ? "恢复全部按钮" : "简洁显示把手",
      title: "点顶部把手恢复，按住把手再次隐藏",
    }) as HTMLButtonElement;
    handle.append(el("span", { "aria-hidden": "true" }));
    this.cleanHandleEl = handle;
    let timer: number | null = null, pointerId: number | null = null, startX = 0, startY = 0, longPressed = false;
    const clear = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      pointerId = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 8) clear();
    };
    const onUp = (event: PointerEvent) => {
      if (pointerId !== null && event.pointerId !== pointerId) return;
      clear();
      // The click generated by the long-press release must be swallowed once; the next tap restores.
      if (longPressed) window.setTimeout(() => { longPressed = false; }, 0);
    };
    const onCancel = () => { clear(); longPressed = false; };
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.isPrimary === false) return;
      clear();
      longPressed = false;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      timer = window.setTimeout(() => {
        timer = null;
        if (this.closed || !handle.isConnected) { clear(); return; }
        longPressed = true;
        this.setCleanView(true);
      }, LONG_PRESS_MS);
    });
    handle.addEventListener("pointercancel", onCancel);
    handle.addEventListener("click", event => {
      event.stopPropagation();
      if (longPressed) { longPressed = false; return; }
      if (this.state.cleanView) this.setCleanView(false);
    });
    handle.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault(); this.toggleCleanView();
    });
    this.cleanHandleDispose = () => { clear(); longPressed = false; };
    this.register(() => { this.cleanHandleDispose?.(); this.cleanHandleDispose = null; });
    return handle;
  }
  private isHandwritingTool(tool = this.readerTool): boolean {
    return tool === "pen" || tool === "highlight" || tool === "eraser" || tool === "lasso";
  }
  /** 5.0.2 手写时的精简笔条：只保留笔/荧光笔/铅笔/橡皮，直连阅读器手写预设与模式。 */
  private drawCleanPenStrip(): HTMLElement {
    const strip = el("div", { class: "ms-clean-pen-strip", role: "toolbar", "aria-label": "精简笔条" });
    strip.hidden = true;
    const actions: { id: "pen" | "highlighter" | "pencil" | "eraser"; label: string; text: string }[] = [
      { id: "pen", label: "普通笔 1", text: "笔" },
      { id: "highlighter", label: "荧光笔", text: "荧光" },
      { id: "pencil", label: "铅笔", text: "铅笔" },
      { id: "eraser", label: "橡皮擦", text: "橡皮" },
    ];
    for (const item of actions) {
      const button = el("button", { type: "button", class: "ms-clean-pen-action", text: item.text, "aria-label": item.label, title: item.label, "aria-pressed": "false" }) as HTMLButtonElement;
      button.dataset.cleanPenAction = item.id;
      button.addEventListener("click", () => {
        if (!this.reader) { this.chooseDocument(); return; }
        const presets = this.handwritingPresets();
        if (item.id === "pen") {
          const preset = presets.find(preset => preset.type !== "pencil" && preset.type !== "highlighter");
          if (preset) this.setReaderHandwritingPreset(preset.id, false);
          else this.setReaderHandwritingMode("pen", false);
        } else if (item.id === "highlighter") {
          const marker = presets.find(preset => preset.type === "highlighter");
          if (marker) this.setReaderHandwritingPreset(marker.id, false);
          else this.setReaderHandwritingMode("highlight", false);
        } else if (item.id === "pencil") {
          const pencil = presets.find(preset => preset.type === "pencil");
          if (pencil) this.setReaderHandwritingPreset(pencil.id, false);
          else this.setReaderHandwritingMode("pen", false);
        } else {
          this.setReaderHandwritingMode("eraser", false);
        }
      });
      strip.append(button);
    }
    this.cleanPenStrip = strip;
    return strip;
  }
  private syncCleanPenStrip(): void {
    if (!this.cleanPenStrip) return;
    const visible = this.state.cleanView && this.isHandwritingTool();
    this.cleanPenStrip.hidden = !visible;
    const presets = this.handwritingPresets();
    const penOne = presets.find(preset => preset.type !== "pencil" && preset.type !== "highlighter");
    const marker = presets.find(preset => preset.type === "highlighter");
    const pencil = presets.find(preset => preset.type === "pencil");
    const activePreset = this.reader?.getActiveHandwritingPreset?.();
    const pressed: Record<string, boolean> = {
      pen: this.readerTool === "pen" && (!!penOne ? activePreset === penOne.id : true),
      highlighter: this.readerTool === "highlight" && (!marker || !activePreset || activePreset === marker.id),
      pencil: this.readerTool === "pen" && !!pencil && activePreset === pencil.id,
      eraser: this.readerTool === "eraser",
    };
    for (const button of this.cleanPenStrip.querySelectorAll<HTMLButtonElement>(".ms-clean-pen-action")) {
      const active = !!pressed[button.dataset.cleanPenAction ?? ""];
      button.setAttribute("aria-pressed", String(active));
      button.classList.toggle("is-active", active);
    }
  }
  private syncCleanViewDom(): void {
    const enabled = this.state.cleanView;
    this.root.classList.toggle("is-clean-view", enabled);
    this.root.dataset.cleanView = String(enabled);
    if (this.cleanHandleEl) this.cleanHandleEl.setAttribute("aria-label", enabled ? "恢复全部按钮" : "简洁显示把手");
    if (enabled) this.bottomOverflow?.closeMenu();
    this.syncCleanPenStrip();
    this.syncBottomClearance();
  }
  public setCleanView(enabled: boolean): void {
    if (this.state.cleanView === enabled) return;
    this.state.cleanView = enabled;
    this.syncCleanViewDom();
    if (enabled) this.dismissPopup();
    this.showWorkspaceNotice(enabled ? "已进入简洁显示，点顶部把手恢复" : "已退出简洁显示");
    this.saveLayout();
  }
  public toggleCleanView(): void { this.setCleanView(!this.state.cleanView); }
  public isCleanView(): boolean { return this.state.cleanView; }

  private openFavoritesMenu(anchor: HTMLElement): void {
    const menu = new Menu();
    for (const id of favoriteFeatureIds(this.plugin.store.settings)) {
      const feature = FEATURE_INDEX.find(item => item.id === id)!;
      menu.addItem(item => item.setTitle(feature.title).onClick(() => { if (!runFeature(this.plugin, id)) new Notice("该功能当前不可用：" + feature.title); }));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("编辑收藏…").onClick(() => this.openFavoriteFeaturesEditor()));
    const box = anchor.getBoundingClientRect(); menu.showAtPosition({ x: box.left, y: box.bottom });
  }
  private openFavoriteFeaturesEditor(): void {
    const selected = new Set(favoriteFeatureIds(this.plugin.store.settings));
    const { modal, close } = createModal("编辑收藏");
    modal.append(el("p", { class: "ms-muted", text: "勾选后显示在顶部「收藏」菜单；顺序与这里一致。" }));
    const list = el("div", { style: "max-height:55vh;overflow:auto" });
    for (const feature of FEATURE_INDEX) {
      const label = el("label", { class: "ms-study-row ms-row" });
      const box = el("input", { type: "checkbox", "aria-label": "收藏功能：" + feature.title }) as HTMLInputElement;
      box.checked = selected.has(feature.id);
      box.addEventListener("change", () => { if (box.checked) selected.add(feature.id); else selected.delete(feature.id); });
      label.append(box, el("span", { text: feature.title })); list.append(label);
    }
    const cancel = el("button", { class: "ms-btn", text: "取消" }); cancel.addEventListener("click", close);
    const save = el("button", { class: "ms-btn primary", text: "保存收藏" });
    save.addEventListener("click", () => {
      this.plugin.store.settings.favoriteFeatures = FEATURE_INDEX.filter(feature => selected.has(feature.id)).map(feature => feature.id);
      this.plugin.store.save(); this.drawToolbar(); close();
    });
    modal.append(list, cancel, save);
  }
  private excerptDestinationFeedback(set: StudySet | undefined): string {
    if (!set) return "请先选择学习集";
    const store = this.plugin.store;
    const destination = set.excerptDestination;
    const mode = effectiveExcerptMode(store, set);
    if (mode === "last") {
      const canvasId = store.activeCanvasId;
      const resolved = resolveEffectiveExcerptParentId(store, canvasId, this.renderer?.selectedViewNode()?.id,
        this.state.activePath ?? undefined);
      const saved = lastExcerptAnchor(store, { ...destination, mode: "last" }, canvasId);
      const anchor = resolved ? store.getNode(resolved.anchorNodeId ?? resolved.nodeId) : saved ?? recentExcerptNode(store, canvasId);
      if (!anchor) return "跟随上次摘录 · 从选中节点、最近摘录或文档根节点开始";
      const title = nodeContent(store, anchor).title || "未命名节点";
      const position = resolved?.nodeId === anchor.id ? "下一条挂在其下" : "后续跟在其后";
      return `跟随上次摘录 · 锚点「${title}」（${position}）`;
    }
    if (mode === "document") return "只留在文档 · 不自动连线";
    if (mode === "free") return destination?.mode === "free" ? "自由摘录 · 不自动连线" : "跟随默认 · 自由摘录，不自动连线";
    if (mode === "selection") return "跟着选中 · 自动连线，未选中时连到文档根节点";
    if (mode === "contents") return "跟着目录 · 自动连线，无对应章节时连到文档根节点";
    if (mode === "parent") {
      const target = destination?.nodeId && destination.canvasId === store.activeCanvasId
        ? store.getNode(destination.nodeId) : undefined;
      return target && !target.hidden && target.canvasId === store.activeCanvasId
        ? `固定父节点 · 连到「${nodeContent(store, target).title || "未命名节点"}」下`
        : "固定父节点不可用 · 自动连到文档根节点";
    }
    if (mode === "fixed" && destination?.nodeId && destination.canvasId === store.activeCanvasId) {
      const pinned = store.getNode(destination.nodeId);
      if (pinned && pinned.canvasId === store.activeCanvasId) {
        return pinned.parentId === null ? `连到「${pinned.title}」 · 自动连线` : `插在「${pinned.title}」之后 · 自动连到上级`;
      }
    }
    if (mode === "fixed") return "固定卡片不可用 · 自动连到文档根节点";
    return mode === "default" ? "跟随默认 · 自动连到文档根节点" : "自动加入脑图 · 连到文档根节点";
  }
  public chooseExcerptDestination(): void {
    const store = this.plugin.store;
    openExcerptNodePicker(store, "选择脑图摘录位置", (parent, canvasId, setId) => {
      const set = store.studySets.find(item => item.id === setId);
      if (!parent || !set) return;
      store.updateStudySet(setId, { excerptDestination: { mode: "last", canvasId, nodeId: parent.id, asChild: true } });
      this.drawToolbar();
      this.renderer?.requestRender(false);
      new Notice(this.excerptDestinationFeedback(set));
    });
  }
  private async openExcerptDestinationMenu(anchor: HTMLElement): Promise<void> {
    const store = this.plugin.store, set = store.studySets.find(item => item.id === store.activeStudySetId);
    if (!set) { new Notice("请先选择学习集"); return; }
    const destination = set.excerptDestination, mode = destination?.mode ?? (destination?.nodeId ? "fixed" : "default");
    const reader = this.reader instanceof ReaderView ? this.reader : null;
    const outline = reader ? await reader.getEditableOutline() : this.plugin.store.getDocMeta(this.state.activePath ?? "").documentOutline ?? [];
    const selected = this.renderer?.selectedViewNode();
    const canvasId = store.activeCanvasId;
    const setDestination = (excerptDestination: StudySet["excerptDestination"]) => {
      if (store.activeCanvasId !== canvasId || store.activeStudySetId !== set.id) return;
      store.updateStudySet(set.id, { excerptDestination });
      this.drawToolbar();
      this.renderer?.requestRender(false);
      new Notice(this.excerptDestinationFeedback(set));
    };
    const menu = new Menu();
    menu.addItem(item => item.setTitle("摘录去向").setIsLabel(true));
    menu.addItem(item => item.setTitle("后续摘录 · 跟随默认").setChecked(mode === "default").onClick(() => {
      setDestination(undefined);
    }));
    menu.addItem(item => item.setTitle("自动加入脑图").setChecked(mode === "mindmap").onClick(() => {
      setDestination({ mode: "mindmap" });
    }));
    menu.addItem(item => item.setTitle("自由摘录（不自动连线）").setChecked(mode === "free").onClick(() => {
      setDestination({ mode: "free" });
    }));
    menu.addItem(item => item.setTitle("只留在文档").setChecked(mode === "document").onClick(() => {
      setDestination({ mode: "document" });
    }));
    menu.addItem(item => item.setTitle("加入时放在哪里（保留设置）").setIsLabel(true));
    menu.addItem(item => item.setTitle("跟随上次摘录（后续自动跟着前一条位置）").setChecked(mode === "last").onClick(() => {
      if (lastExcerptAnchor(store, set.excerptDestination, canvasId)) {
        setDestination(set.excerptDestination);
        return;
      }
      const selected = this.renderer?.selectedViewNode();
      if (selected && selected.canvasId === canvasId && !selected.hidden) {
        setDestination({ mode: "last", canvasId, nodeId: selected.id, asChild: true });
        return;
      }
      const recent = recentExcerptNode(store, canvasId);
      setDestination(recent ? { mode: "last", canvasId, nodeId: recent.id } : { mode: "last" });
    }));
    menu.addItem(item => item.setTitle("选择摘录位置（后续摘录跟随）…").setDisabled(!canvasId).onClick(() => {
      if (store.activeCanvasId === canvasId && store.activeStudySetId === set.id) this.chooseExcerptDestination();
    }));
    menu.addItem(item => item.setTitle(outline.length ? "跟着目录" : "跟着目录，这本书没有目录").setChecked(mode === "contents").setDisabled(!outline.length).onClick(() => {
      setDestination({ mode: "contents" });
    }));
    menu.addItem(item => item.setTitle("跟着选中，没选中时，新卡放在当前画面").setChecked(mode === "selection").onClick(() => {
      setDestination({ mode: "selection" });
    }));
    menu.addItem(item => item.setTitle(selected?.cardId ? `固定到「${selected.title}」` : "固定到一张卡，先在脑图上选中一张卡").setChecked(mode === "fixed").setDisabled(!selected?.cardId || selected.canvasId !== store.activeCanvasId).onClick(() => {
      if (!selected?.cardId || selected.canvasId !== store.activeCanvasId) return;
      setDestination({ mode: "fixed", canvasId: selected.canvasId!, nodeId: selected.id });
    }));
    const setParent = (nodeId: string | null) => {
      const node = nodeId && store.getNode(nodeId);
      if (!node || node.hidden || !canvasId || node.canvasId !== canvasId || store.activeCanvasId !== canvasId || store.activeStudySetId !== set.id) return;
      setDestination({ mode: "parent", canvasId, nodeId: node.id });
    };
    const selectedParent = selected && !selected.hidden && selected.canvasId === canvasId ? selected : undefined;
    menu.addItem(item => item.setTitle(selectedParent
      ? `固定为父节点「${nodeContent(store, selectedParent).title || "未命名节点"}」（新摘录挂在其下）`
      : "固定为父节点，先在脑图上选中一个节点")
      .setChecked(mode === "parent" && !!selectedParent && destination?.nodeId === selectedParent.id && destination.canvasId === canvasId)
      .setDisabled(!selectedParent || !canvasId)
      .onClick(() => { if (selectedParent) setParent(selectedParent.id); }));
    menu.addItem(item => item.setTitle("选择节点作为摘录父节点…").setDisabled(!canvasId).onClick(() => {
      if (!canvasId || store.activeCanvasId !== canvasId || store.activeStudySetId !== set.id) return;
      openMindmapNodePicker(store, "选择节点作为摘录父节点", store.nodes.filter(node => node.canvasId === canvasId), setParent);
    }));
    const box = anchor.getBoundingClientRect(); menu.showAtPosition({ x: box.left, y: box.bottom });
  }
  private drawBottomCapsule(): void {
    if (!this.bottomCapsule) return;
    this.bottomPressDisposers.splice(0).forEach(dispose=>dispose());
    this.bottomOverflow?.closeMenu();
    const dock=this.bottomCapsule;
    const effectiveMode = this.state.cleanView && this.isHandwritingTool() ? "writing" : this.state.bottomMode;
    dock.dataset.mode=effectiveMode;
    dock.dataset.collapsed=String(this.state.bottomCollapsed);
    dock.replaceChildren();
    const collapse=el("button",{type:"button",class:"ms-bottom-collapse",title:this.state.bottomCollapsed?"展开底部工具栏":"收合底部工具栏","aria-label":this.state.bottomCollapsed?"展开底部工具栏":"收合底部工具栏","aria-expanded":String(!this.state.bottomCollapsed)});
    collapse.dataset.msCollapse="true";
    collapse.append(el("span",{"aria-hidden":"true"}));
    collapse.addEventListener("click",()=>{this.state.bottomCollapsed=!this.state.bottomCollapsed;if(this.state.bottomCollapsed)this.reader?.setBlockSelectionMode(false);this.drawToolbar();this.saveLayout();});

    const action=(icon:string,label:string,callback:(button:HTMLButtonElement)=>void,active?:boolean,disabled=false)=>{
      const item=el("button",{type:"button",class:"ms-bottom-action",title:disabled?label+"（暂不可用）":label,"aria-label":label}) as HTMLButtonElement;
      if(active!==undefined)item.setAttribute("aria-pressed",String(active));
      item.disabled=disabled;setNativeIcon(item,icon);
      item.addEventListener("click",()=>{
        const anchor = item.classList.contains("is-bottom-overflowed") ? (this.bottomOverflow?.getToggle() ?? item) : item;
        callback(anchor);
      });
      return item;
    };
    const store=this.plugin.store,activeSet=store.studySets.find(set=>set.id===store.activeStudySetId),selection=activeSet?store.getStudyScene(activeSet.id):undefined;
    const sceneTemplate=selection?store.getSceneTemplates().find(template=>template.id===selection.templateId):undefined;
    if(selection?.interfaceMode==="scenes"&&sceneTemplate&&activeSet){
      dock.setAttribute("aria-label","学习场景工具栏");
      this.drawSceneBottomCapsule(dock,collapse,action,sceneTemplate,selection,activeSet.id);
      this.syncHistoryButtons();
      this.syncBottomLayout();
      return;
    }
    dock.setAttribute("aria-label","MN4 阅读工具栏");
    const primary=el("div",{class:"ms-bottom-primary",role:"group","aria-label":"阅读模式"});
    primary.append(
      action("book-open","阅读",()=>this.activateBottomMode("reading"),this.state.bottomMode==="reading"),
      action("bottom-writing","书写",()=>this.activateBottomMode("writing"),this.state.bottomMode==="writing"),
      action("bottom-recall","回忆",()=>this.activateBottomMode("recall"),this.state.bottomMode==="recall"),
      el("span",{class:"ms-bottom-divider",role:"separator","aria-hidden":"true"}),
    );
    const reading=el("div",{class:"ms-bottom-reading",role:"group","aria-label":"阅读工具"});
    reading.append(action("circle-half","主题",()=>this.cycleReadingTheme()));
    const titleLinksOn=this.reader?.getTitleLinksEnabled?.()??false;
    const titleLinks=action(titleLinksOn?"bottom-title-link-on":"bottom-title-link","标题链接",()=>{
      if(!this.reader)return;
      const on=!this.reader.getTitleLinksEnabled?.();
      this.reader.setTitleLinksEnabled?.(on);
      this.drawToolbar();
      this.showWorkspaceNotice(on?"已启用标题链接\n文档中的标题匹配现在可点击":"已关闭标题链接\n文档标题链接已隐藏");
    },titleLinksOn,!this.reader);
    titleLinks.title=titleLinksOn?"关闭标题链接":"开启标题链接";
    reading.append(titleLinks);
    const block=action("bottom-blocks","块选择",()=>this.toggleBlockSelection(),this.reader?.getBlockSelectionMode()??false,!this.reader);reading.append(block);

    const hasReader=!!this.reader;
    const canExtend=hasReader&&this.reader instanceof ReaderView&&!!this.reader.getPdfPageEdits();
    const normalPens=this.handwritingPresets().filter(preset=>preset.type!=="pencil"&&preset.type!=="highlighter");
    const penOne=normalPens[0],penTwo=normalPens[1];
    const marker=this.handwritingPresets().find(preset=>preset.type==="highlighter");
    const writing=el("div",{class:"ms-bottom-expanded ms-bottom-writing",role:"toolbar","aria-label":"书写工具","aria-hidden":String(effectiveMode!=="writing")});
    writing.append(
      action("baseline","文本",()=>this.useReaderTool("text"),this.readerTool==="text",!hasReader),
      action("scan","矩形",()=>this.useReaderTool("region"),this.readerTool==="region",!hasReader),
      action("between-horizontal-start","留白",()=>this.useReaderTool("extend"),this.readerTool==="extend",!canExtend),
      el("span",{class:"ms-bottom-divider",role:"separator","aria-hidden":"true"}),
      action("bottom-pen","普通笔 1",()=>{if(penOne)this.setReaderHandwritingPreset(penOne.id);},this.readerTool==="pen"&&!!penOne&&this.reader?.getActiveHandwritingPreset?.()===penOne.id,!hasReader||!penOne),
      action("bottom-pen","普通笔 2",()=>{if(penTwo)this.setReaderHandwritingPreset(penTwo.id);},this.readerTool==="pen"&&!!penTwo&&this.reader?.getActiveHandwritingPreset?.()===penTwo.id,!hasReader||!penTwo),
      action("bottom-highlighter","荧光笔",()=>{if(marker)this.setReaderHandwritingPreset(marker.id);},this.readerTool==="highlight",!hasReader||!marker),
      action("bottom-more","更多",button=>this.openHandwritingPresets(button),false,!hasReader),
      action("bottom-lasso","套索",()=>this.setReaderHandwritingMode("lasso"),this.readerTool==="lasso",!hasReader),
      action("eraser","橡皮",()=>this.setReaderHandwritingMode("eraser"),this.readerTool==="eraser",!hasReader),
      action("bottom-hand","手形",()=>this.useReaderTool("hand"),this.readerTool==="hand",!hasReader),
      el("span",{class:"ms-bottom-divider",role:"separator","aria-hidden":"true"}),
      action("bottom-undo","撤销",()=>{this.applyHistory(false);this.drawToolbar();},false,!this.currentHistoryState()?.canUndo),
      action("bottom-redo","重做",()=>{this.applyHistory(true);this.drawToolbar();},false,!this.currentHistoryState()?.canRedo),
    );
    writing.querySelector('[aria-label="撤销"]')?.setAttribute("data-bottom-action","undo");
    writing.querySelector('[aria-label="重做"]')?.setAttribute("data-bottom-action","redo");
    for(const [label,preset] of [["普通笔 1",penOne],["普通笔 2",penTwo],["荧光笔",marker]] as const){
      const button=writing.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      if(button&&preset)this.bindPresetLongPress(button,preset.id,label);
    }

    const recall=el("div",{class:"ms-bottom-expanded ms-bottom-recall",role:"toolbar","aria-label":"回忆工具","aria-hidden":String(this.state.bottomMode!=="recall")});
    const hierarchy=action("bottom-hierarchy","层级",button=>this.openRecallHierarchy(button),false,!hasReader);
    hierarchy.title="应用脑图层级";
    const aiHintActive=this.reader?.getRecallAiHint?.()??false;
    const aiHint=action(aiHintActive?"bottom-hint-on":"bottom-hint","AI提示",()=>{
      if(!this.reader)return;
      const on=!this.reader.getRecallAiHint?.();
      this.reader.setRecallAiHint?.(on);
      this.drawToolbar();
      this.showWorkspaceNotice(on?"已启用 AI 提示模式\n遮挡内容会先打开 AI 提示。":"已关闭 AI 提示模式\n点遮挡内容会直接揭开。");
    },aiHintActive,!hasReader);
    aiHint.title=aiHintActive?"关闭 AI 提示模式":"开启 AI 提示模式";
    recall.append(
      hierarchy,
      action("bottom-reset","重置",()=>this.resetRecall(),false,!this.isRecallActive()),
      aiHint,
      action("sliders-horizontal","回忆设置",button=>this.openRecallSettings(button),false,!hasReader),
      action("bottom-writing","手写",()=>{this.setRecallActive(false);this.setReaderHandwritingMode("pen");},this.readerTool==="pen",!hasReader),
    );
    primary.append(reading,writing,recall);
    const status=this.createContinuousExcerptStatus();
    dock.append(...(status?[status,collapse,primary]:[collapse,primary]));
    this.syncHistoryButtons();
    this.syncBottomLayout();
  }
  private drawSceneBottomCapsule(
    dock:HTMLElement,
    collapse:HTMLButtonElement,
    action:(icon:string,label:string,callback:(button:HTMLButtonElement)=>void,active?:boolean,disabled?:boolean)=>HTMLButtonElement,
    template:StudySceneTemplate,
    selection:StudySceneSelection,
    studySetId:string,
  ):void {
    const primary=el("div",{class:"ms-bottom-primary ms-bottom-scenes",role:"group","aria-label":"学习场景"});
    const sceneNav=el("div",{class:"ms-bottom-scene-nav",role:"tablist","aria-label":"场景模板："+template.name});
    const activateScene=(sceneId:StudySceneId)=>{
      if(sceneId!==selection.sceneId)this.plugin.store.selectStudyScene(studySetId,template.id,sceneId);
      if(sceneId==="recall"){this.reader?.setRegionMode(false);this.reader?.setHandwritingMode("off");this.readerTool="text";if(this.reader instanceof ReaderView)this.reader.stopExtend();}
      this.setRecallActive(sceneId==="recall");
      this.syncAutomaticTextExcerpt();
      this.drawToolbar();this.saveLayout();
    };
    const openScenePicker=()=>{
      const pane=this.popover("切换场景");
      for(const scene of template.scenes){const option=el("button",{type:"button",class:"ms-native-menu-row","aria-pressed":String(scene.id===selection.sceneId),text:scene.label});option.addEventListener("click",()=>{this.dismissPopup();activateScene(scene.id);});pane.append(option);}
    };
    for(const scene of template.scenes){
      const active=scene.id===selection.sceneId;
      const tab=el("button",{type:"button",class:"ms-bottom-action ms-bottom-scene-tab"+(active?" is-active":""),title:scene.label,"aria-label":scene.label,role:"tab","aria-selected":String(active),"aria-pressed":String(active),"data-scene-id":scene.id}) as HTMLButtonElement;
      if(template.scenes.some(item=>item.id==="excerpt")) tab.textContent=scene.label;
      else setNativeIcon(tab,scene.id==="reading"?"book-open":scene.id==="writing"||scene.id==="handwriting"?"bottom-writing":scene.id==="organize"?"panels-top-left":scene.id==="recall"?"bottom-recall":"example");
      tab.setAttribute("aria-expanded","false");
      tab.addEventListener("click",()=>{if(active&&this.root.clientWidth<=900){openScenePicker();tab.setAttribute("aria-expanded","true");return;}if(active&&(scene.id!=="recall"||this.isRecallActive()))return;closeCardActionMenu();activateScene(scene.id);});
      sceneNav.append(tab);
    }
    const navDivider=el("span",{class:"ms-bottom-divider ms-bottom-nav-divider",role:"separator","aria-hidden":"true"});
    const tools=el("div",{class:"ms-bottom-scene-tools",role:"toolbar","aria-label":template.scenes.find(scene=>scene.id===selection.sceneId)?.label+"工具","data-scene-id":selection.sceneId});
    const hasReader=!!this.reader;
    const toolKeys:Record<string,string>=selection.sceneId==="reading"?{"主题":"theme","标题链接":"title-links","块选择":"block-selection","撤销":"undo","重做":"redo","更多":"scene.more"}:selection.sceneId==="excerpt"?{"手型（摘录笔盒）":"excerpt.hand","文本":"excerpt.text","矩形":"excerpt.rectangle","留白":"excerpt.extend","套索":"lasso","连续摘录":"continuous-excerpt","铅笔笔尖":"ink","撤销":"undo","重做":"redo","标题链接":"title-links","块选择":"block-selection","文档笔记本":"document-notebook","更多":"excerpt.more"}:selection.sceneId==="handwriting"?{"普通笔 1":"pen.1","普通笔 2":"pen.2","荧光笔":"highlighter","铅笔":"pencil","套索":"lasso","橡皮擦":"eraser","手形工具":"hand","文本框":"text-box","图片框":"image-box","撤销":"undo","重做":"redo","手写层":"ink-layers","更多":"scene.more"}:selection.sceneId==="writing"?{"文本":"excerpt.text","矩形":"excerpt.rectangle","留白":"excerpt.extend","连续摘录":"continuous-excerpt","普通笔 1":"pen.1","普通笔 2":"pen.2","荧光笔":"highlighter","更多":"pen.more","套索":"lasso","橡皮擦":"eraser","手形工具":"hand","撤销":"undo","重做":"redo","工作区与文档更多":"scene.more"}:selection.sceneId==="organize"?{"卡片分组看板":"board","层级":"hierarchy","复制移动":"copy-move","链接":"links","选择":"selection","铅笔笔尖":"ink","撤销":"undo","重做":"redo","更多":"scene.more"}: {"层级":"hierarchy","重置":"recall-reset","AI提示":"ai-hint","回忆设置":"recall-settings","手写":"ink","自动加入复习":"auto-review","复习":"review","撤销":"undo","重做":"redo","更多":"scene.more"};
    const add=(icon:string,label:string,callback:(button?:HTMLButtonElement)=>void,active?:boolean,disabled=false)=>{const item=action(icon,label,button=>callback(button),active,disabled);const key=toolKeys[label];if(key)item.dataset.msTool=key;if(key==="undo"||key==="redo")item.dataset.bottomAction=key;if((selection.sceneId==="excerpt"||selection.sceneId==="writing")&&(key==="excerpt.text"||key==="excerpt.rectangle"))item.setAttribute("aria-current",String(!!active));tools.append(item);return item;};
    if(selection.sceneId==="excerpt"){
      add("hand","手型（摘录笔盒）",()=>this.useReaderTool("hand"),this.readerTool==="hand",!hasReader);
      add("baseline","文本",()=>this.useReaderTool("text"),this.readerTool==="text",!hasReader);
      add("scan","矩形",()=>this.useReaderTool("region"),this.readerTool==="region",!hasReader);
      add("between-horizontal-start","留白",()=>this.useReaderTool("extend"),this.readerTool==="extend",!(this.reader instanceof ReaderView&&!!this.reader.getPdfPageEdits()));
      add("bottom-lasso","套索",()=>this.setReaderHandwritingMode("lasso"),this.readerTool==="lasso",!hasReader);
      add("copy-plus","连续摘录",()=>this.toggleContinuousExcerpt(),this.continuousExcerptActive(),!this.canContinuousExcerpt());
      add("pencil","铅笔笔尖",()=>this.setReaderHandwritingMode("pen"),this.readerTool==="pen",!hasReader);
      add("undo-2","撤销",()=>this.applyHistory(false),false,!this.currentHistoryState()?.canUndo);
      add("redo-2","重做",()=>this.applyHistory(true),false,!this.currentHistoryState()?.canRedo);
      add("character-bubble","标题链接",()=>{const on=!this.reader?.getTitleLinksEnabled?.();this.reader?.setTitleLinksEnabled?.(on);this.drawToolbar();},this.reader?.getTitleLinksEnabled?.()??false,!hasReader);
      add("bottom-blocks","块选择",()=>this.toggleBlockSelection(),this.reader?.getBlockSelectionMode()??false,!hasReader);
      add("notebook","文档笔记本",()=>this.toggleDocumentNavigation(),false,!hasReader);
      add("chevron-right","更多",button=>this.openLayoutMenu(button),false,false);
    }else if(selection.sceneId==="handwriting"||selection.sceneId==="writing"){
      const normalPens=this.handwritingPresets().filter(preset=>preset.type!=="pencil"&&preset.type!=="highlighter"),marker=this.handwritingPresets().find(preset=>preset.type==="highlighter");
      const pencil=this.handwritingPresets().find(preset=>preset.type==="pencil");
      if(selection.sceneId==="writing"){
        add("baseline","文本",()=>this.useReaderTool("text"),this.readerTool==="text",!hasReader);
        add("scan","矩形",()=>this.useReaderTool("region"),this.readerTool==="region",!hasReader);
        add("between-horizontal-start","留白",()=>this.useReaderTool("extend"),this.readerTool==="extend",!(this.reader instanceof ReaderView&&this.reader.getPdfPageEdits()));
        add("copy-plus","连续摘录",()=>this.toggleContinuousExcerpt(),this.continuousExcerptActive(),!this.canContinuousExcerpt());
      }
      add("bottom-pen","普通笔 1",()=>{const preset=normalPens[0];if(preset)this.setReaderHandwritingPreset(preset.id);},this.readerTool==="pen"&&!!normalPens[0]&&this.reader?.getActiveHandwritingPreset?.()===normalPens[0].id,!hasReader||!normalPens[0]);
      add("bottom-pen","普通笔 2",()=>{const preset=normalPens[1];if(preset)this.setReaderHandwritingPreset(preset.id);},this.readerTool==="pen"&&!!normalPens[1]&&this.reader?.getActiveHandwritingPreset?.()===normalPens[1].id,!hasReader||!normalPens[1]);
      add("bottom-highlighter","荧光笔",()=>{if(marker)this.setReaderHandwritingPreset(marker.id);},this.readerTool==="highlight",!hasReader||!marker);
      if(selection.sceneId==="writing")add("bottom-more","更多",button=>{if(button)this.openHandwritingPresets(button);},false,!hasReader);
      if(selection.sceneId==="handwriting"){
        add("pencil","铅笔",()=>{if(pencil)this.setReaderHandwritingPreset(pencil.id);},this.readerTool==="pen"&&!!pencil&&this.reader?.getActiveHandwritingPreset?.()===pencil.id,!hasReader||!pencil);
      }
      add("bottom-lasso","套索",()=>this.setReaderHandwritingMode("lasso"),this.readerTool==="lasso",!hasReader);
      add("eraser","橡皮擦",()=>this.setReaderHandwritingMode("eraser"),this.readerTool==="eraser",!hasReader);
      add("bottom-hand","手形工具",()=>this.useReaderTool("hand"),this.readerTool==="hand",!hasReader);
      if(selection.sceneId==="handwriting"){
        add("type","文本框",()=>this.readerAction("文字批注"),false,!hasReader);
        add("image","图片框",()=>this.readerAction("插入图片批注"),false,!hasReader);
      }
      add("undo-2","撤销",()=>this.applyHistory(false),false,!this.currentHistoryState()?.canUndo);
      add("redo-2","重做",()=>this.applyHistory(true),false,!this.currentHistoryState()?.canRedo);
      if(selection.sceneId==="handwriting"){
        add("layers","手写层",button=>this.reader?.openHandwritingSettings(button),false,!hasReader);
        add("chevron-right","更多",button=>this.openLayoutMenu(button),false,false);
      }else{
        add("chevron-right","工作区与文档更多",button=>this.openLayoutMenu(button),false,false);
      }
    }else if(selection.sceneId==="organize"){
      add("panels-top-left","卡片分组看板",()=>this.renderer?.openBoard());
      add("bottom-hierarchy","层级",()=>this.openRecallHierarchy(tools));
      add("copy","复制移动",button=>{if(button)this.renderer?.openSceneCopyMoveMenu(button);});
      add("link","链接",()=>this.renderer?.toggleSceneConnectMode());
      add("pencil","铅笔笔尖",()=>this.setReaderHandwritingMode("pen"),this.readerTool==="pen",!hasReader);
      add("undo-2","撤销",()=>this.applyHistory(false),false,!this.currentHistoryState()?.canUndo);
      add("redo-2","重做",()=>this.applyHistory(true),false,!this.currentHistoryState()?.canRedo);
      add("chevron-right","更多",button=>this.openLayoutMenu(button),false,false);
    }else if(selection.sceneId==="recall"){
      add("bottom-hierarchy","层级",button=>{if(button)this.openRecallHierarchy(button);},false,!hasReader);
      add("bottom-reset","重置",()=>this.resetRecall(),false,!this.isRecallActive());
      add("bottom-hint","AI提示",()=>{const on=!this.reader?.getRecallAiHint?.();this.reader?.setRecallAiHint?.(on);this.drawToolbar();},this.reader?.getRecallAiHint?.()??false,!hasReader);
      add("sliders-horizontal","回忆设置",button=>{if(button)this.openRecallSettings(button);},false,!hasReader);
      add("bottom-writing","手写",()=>this.setReaderHandwritingMode("pen"),this.readerTool==="pen",!hasReader);
      add("clipboard-check","自动加入复习",()=>{
        const store=this.plugin.store;
        store.settings.autoReview=!store.settings.autoReview;store.save();this.drawToolbar();
        const currentDeck=store.reviewDeckForStudySet()??(!store.activeStudySetId&&store.activeReviewDeckId?store.getReviewDeck(store.activeReviewDeckId):undefined);
        if(store.settings.autoReview&&!currentDeck)openReviewDecks(this.plugin);
      },this.plugin.store.settings.autoReview,!hasReader);
      add("clipboard-list","复习",()=>this.selectAuxiliary("review"),false,!hasReader);
      add("undo-2","撤销",()=>this.applyHistory(false),false,!this.currentHistoryState()?.canUndo);
      add("redo-2","重做",()=>this.applyHistory(true),false,!this.currentHistoryState()?.canRedo);
      add("chevron-right","更多",button=>this.openLayoutMenu(button),false,false);
    }else if(selection.sceneId!=="reading"){
      for(const scene of template.scenes.filter(scene=>scene.id===selection.sceneId))for(const tool of scene.tools)tools.append(el("span",{class:"ms-bottom-scene-capability",text:tool,"aria-label":tool}));
    }
    if(selection.sceneId==="reading"){
      add("circle-half","主题",()=>this.cycleReadingTheme());
      add("character-bubble","标题链接",()=>{const on=!this.reader?.getTitleLinksEnabled?.();this.reader?.setTitleLinksEnabled?.(on);this.drawToolbar();},this.reader?.getTitleLinksEnabled?.()??false,!hasReader);
      add("bottom-blocks","块选择",()=>this.toggleBlockSelection(),this.reader?.getBlockSelectionMode()??false,!hasReader);
      add("undo-2","撤销",()=>this.applyHistory(false),false,!this.currentHistoryState()?.canUndo);
      add("redo-2","重做",()=>this.applyHistory(true),false,!this.currentHistoryState()?.canRedo);
      add("chevron-right","更多",button=>this.openLayoutMenu(button),false,false);
    }
    if(!["standard","read-write-recall"].includes(template.id)){
      const order=template.scenes.find(scene=>scene.id===selection.sceneId)?.tools??[];
      const items=[...tools.querySelectorAll<HTMLElement>("[data-ms-tool]")];
      for(const item of items)if(!order.includes(item.dataset.msTool!))item.remove();
      for(const key of order){const item=items.find(candidate=>candidate.dataset.msTool===key);if(item&&item.parentElement===tools)tools.append(item);}
    }
    primary.append(sceneNav,navDivider,tools);
    const status=this.createContinuousExcerptStatus();
    dock.replaceChildren(...(status?[status,collapse,primary]:[collapse,primary]));
  }
  private createContinuousExcerptStatus():HTMLElement|null {
    const continuous=this.reader instanceof ReaderView?this.reader.getContinuousExcerpt():null;
    if(!continuous?.active)return null;
    const status=el("div",{class:"ms-bottom-continuous-status",role:"status"});
    status.append(el("span",{class:"ms-bottom-continuous-label",text:`连续摘录中 · ${continuous.count} 段`}));
    const finish=el("button",{type:"button",class:"ms-bottom-continuous-finish clickable-icon",text:"完成","aria-label":"完成连续摘录"});
    finish.addEventListener("click",()=>this.finishContinuousExcerpt());
    status.append(finish);
    return status;
  }
  private readElementBottomOffset(element: HTMLElement): number {
    const parsed = parseFloat(getComputedStyle(element).bottom);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }
  private isReaderStackedAboveMap(): boolean {
    if (!this.body || !this.state.reader || !this.state.mindmap) return false;
    if (this.state.placement === "bottom") return false;
    return getComputedStyle(this.body).flexDirection === "column";
  }
  private getReaderBottomInset(rootRect: DOMRect): number {
    if (!this.isReaderStackedAboveMap() || !this.mapPane) return 0;
    const mapRect = this.mapPane.getBoundingClientRect();
    if (mapRect.height <= 0) return 0;
    return Math.max(0, rootRect.bottom - mapRect.top);
  }
  private hasHorizontalOverlapWithReader(barRect: DOMRect): boolean {
    if (this.isMobileSplit) return barRect.width > 0;
    if (!this.readerPane) return true;
    const readerRect = this.readerPane.getBoundingClientRect();
    if (readerRect.width <= 0 || barRect.width <= 0) return false;
    return barRect.left < readerRect.right && barRect.right > readerRect.left;
  }
  private writeBottomClearance(clearance: number): void {
    const nextValue = `${clearance}px`;
    if (
      this.lastBottomClearance !== nextValue ||
      this.root.style.getPropertyValue("--ms-bottom-bar-clearance") !== nextValue
    ) {
      this.lastBottomClearance = nextValue;
      this.root.style.setProperty("--ms-bottom-bar-clearance", nextValue);
    }
  }
  private syncBottomClearance(): void {
    if (!this.root || !this.bottomCapsule) return;
    const splitter = this.body.querySelector<HTMLElement>(".ms-workspace-splitter-main");
    if (this.root.dataset.inlineTextEditing === "true") {
      splitter?.style.removeProperty("--ms-divider-bottom-safe");
      const stylebar = this.root.querySelector<HTMLElement>(".ms-overlay-stylebar");
      const stylebarRect = stylebar?.getBoundingClientRect() ?? null;
      const stylebarHeight = stylebar
        ? Math.max(stylebar.offsetHeight, stylebarRect?.height ?? 0)
        : 0;
      const stylebarBottom = stylebar ? this.readElementBottomOffset(stylebar) : 0;
      const stylebarVisible =
        !!stylebar &&
        stylebarHeight > 0 &&
        getComputedStyle(stylebar).display !== "none";
      const clearance = computeBottomBarClearance({
        barHeight: stylebarHeight,
        barBottomOffset: stylebarBottom,
        gap: 4,
        cleanView: false,
        statusBarHidden: false,
        collapsed: false,
        barVisible: stylebarVisible,
        horizontalOverlap: stylebarRect ? this.hasHorizontalOverlapWithReader(stylebarRect) : false,
        readerBottomInset: 0,
        containerHeight: this.root.clientHeight,
      });
      this.writeBottomClearance(clearance);
      return;
    }
    const capsuleStyle = getComputedStyle(this.bottomCapsule);
    const capsuleVisible =
      capsuleStyle.display !== "none" &&
      capsuleStyle.visibility !== "hidden" &&
      (typeof this.bottomCapsule.checkVisibility !== "function" ||
        this.bottomCapsule.checkVisibility());
    const rootRect = this.root.getBoundingClientRect();
    const readerBottomInset = this.isMobileSplit ? 0 : this.getReaderBottomInset(rootRect);
    const baseFlags = {
      cleanView: this.state.cleanView,
      statusBarHidden: this.root.dataset.statusBar === "hidden",
      collapsed: this.state.bottomCollapsed && !this.isMobileSplit,
      readerBottomInset,
      containerHeight: this.root.clientHeight,
    };
    const capsuleRect = this.bottomCapsule.getBoundingClientRect();
    if (splitter) {
      // 分栏控件与底栏的坐标原点不同，竖排时分隔线只有 1px 高。
      const safe = capsuleVisible && !baseFlags.collapsed && capsuleRect.height > 0
        ? Math.max(0, splitter.getBoundingClientRect().bottom - capsuleRect.top + 8) : 0;
      const inset = `${safe}px`;
      if (splitter.style.getPropertyValue("--ms-divider-bottom-safe") !== inset) {
        splitter.style.setProperty("--ms-divider-bottom-safe", inset);
      }
    }
    const capsuleHeight = Math.max(this.bottomCapsule.offsetHeight, capsuleRect.height);
    const capsuleBottom = this.readElementBottomOffset(this.bottomCapsule);
    const overlays: BottomBarClearanceInput[] = [
      {
        ...baseFlags,
        barHeight: capsuleHeight,
        barBottomOffset: capsuleBottom,
        gap: 8,
        barVisible: capsuleVisible && capsuleHeight > 0,
        horizontalOverlap: this.hasHorizontalOverlapWithReader(capsuleRect),
      },
    ];
    const extraMenus: HTMLElement[] = [];
    const overflowMenu = this.bottomOverflow?.getMenuElement();
    if (overflowMenu) extraMenus.push(overflowMenu);
    if (this.popup?.isConnected && this.popup.dataset.bottomAnchored === "true") {
      extraMenus.push(this.popup);
    }
    for (const menu of extraMenus) {
      const menuStyle = getComputedStyle(menu);
      const menuVisible =
        menuStyle.display !== "none" &&
        menuStyle.visibility !== "hidden" &&
        (typeof menu.checkVisibility !== "function" || menu.checkVisibility());
      if (!menuVisible) continue;
      const menuRect = menu.getBoundingClientRect();
      const menuHeight = Math.max(menu.offsetHeight, menuRect.height);
      if (menuHeight <= 0) continue;
      const menuBottomOffset = Math.max(0, rootRect.bottom - menuRect.bottom);
      overlays.push({
        ...baseFlags,
        barHeight: menuHeight,
        barBottomOffset: menuBottomOffset,
        gap: 8,
        barVisible: true,
        horizontalOverlap: this.hasHorizontalOverlapWithReader(menuRect),
      });
    }
    const clearance = computeMaxBottomOverlayClearance(overlays);
    this.writeBottomClearance(clearance);
  }
  private syncBottomLayout(): void {
    this.bottomOverflow?.sync();
    this.syncBottomClearance();
    this.scheduleBottomLayoutSync();
  }
  private scheduleBottomLayoutSync(): void {
    if (this.closed || this.bottomLayoutRaf !== null) return;
    this.bottomLayoutRaf = window.requestAnimationFrame(() => {
      this.bottomLayoutRaf = null;
      if (this.closed) return;
      this.bottomOverflow?.sync();
      this.syncBottomClearance();
    });
  }
  private bindPresetLongPress(button:HTMLButtonElement,presetId:HandwritingPresetId,label:string):void {
    let timer:number|null=null,pointerId:number|null=null,startX=0,startY=0,consumed=false;
    const cancel=()=>{if(timer!==null)window.clearTimeout(timer);timer=null;pointerId=null;window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",release);window.removeEventListener("pointercancel",release);window.removeEventListener("blur",cancel);window.removeEventListener("keydown",key);};
    const open=()=>{
      if(this.closed||button.disabled||!button.isConnected||!this.reader)return;
      consumed=true;
      const mode=this.handwritingPresets().find(item=>item.id===presetId)?.type==="highlighter"?"highlight":"pen";
      this.reader.setActiveHandwritingPreset?.(presetId);this.reader.setHandwritingMode(mode);
      const anchor=this.bottomCapsule.querySelector<HTMLElement>(`[aria-label="${label}"]`)??button;
      this.reader.openHandwritingSettings(anchor);
    };
    const down=(event:PointerEvent)=>{if(event.button!==0||event.isPrimary===false||button.disabled)return;cancel();consumed=false;pointerId=event.pointerId;startX=event.clientX;startY=event.clientY;window.addEventListener("pointermove",move);window.addEventListener("pointerup",release);window.addEventListener("pointercancel",release);window.addEventListener("blur",cancel);window.addEventListener("keydown",key);timer=window.setTimeout(()=>{timer=null;open();},650);};
    const move=(event:PointerEvent)=>{if(event.pointerId===pointerId&&Math.hypot(event.clientX-startX,event.clientY-startY)>8)cancel();};
    const release=(event:PointerEvent)=>{if(event.pointerId===pointerId)cancel();};
    const click=(event:MouseEvent)=>{if(consumed){consumed=false;event.preventDefault();event.stopImmediatePropagation();}};
    const menu=(event:MouseEvent)=>{event.preventDefault();cancel();open();};
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape")cancel();};
    button.addEventListener("pointerdown",down);button.addEventListener("click",click,true);button.addEventListener("contextmenu",menu);
    this.bottomPressDisposers.push(()=>{cancel();button.removeEventListener("pointerdown",down);button.removeEventListener("click",click,true);button.removeEventListener("contextmenu",menu);window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",release);window.removeEventListener("pointercancel",release);window.removeEventListener("blur",cancel);window.removeEventListener("keydown",key);});
  }
  private currentHistoryState():{canUndo?:boolean;canRedo?:boolean;undoLabel?:string;redoLabel?:string}|undefined {
    if(this.historyScope==="library")return this.plugin.store.getLibraryHistoryState();
    const readerState=this.reader?.getEditHistoryState();
    const wsState=this.getWorkspaceEditHistoryState();
    if(this.historyScope==="workspace"){
      return {
        canUndo: wsState.canUndo || !!readerState?.canUndo,
        canRedo: wsState.canRedo || !!readerState?.canRedo,
        undoLabel: wsState.canUndo ? wsState.undoLabel : readerState?.undoLabel,
        redoLabel: wsState.canRedo ? wsState.redoLabel : readerState?.redoLabel,
      };
    }
    return {
      canUndo: !!readerState?.canUndo || wsState.canUndo,
      canRedo: !!readerState?.canRedo || wsState.canRedo,
      undoLabel: readerState?.canUndo ? readerState.undoLabel : wsState.undoLabel,
      redoLabel: readerState?.canRedo ? readerState.redoLabel : wsState.redoLabel,
    };
  }
  private activateBottomMode(mode:BottomMode):void {
    this.reader?.setBlockSelectionMode(false);this.reader?.setRegionMode(false);
    this.reader?.setRecallHintProvider?.(this.recallHintProvider);
    if(mode!=="recall")this.setRecallActive(false);
    if(mode==="reading"||mode==="recall"){
      this.reader?.setHandwritingMode("off");this.readerTool="text";
      if(this.reader instanceof ReaderView)this.reader.stopExtend();
    }
    this.state.bottomMode=mode;this.state.bottomCollapsed=false;
    if(mode==="recall")this.setRecallActive(true);
    this.drawToolbar();this.saveLayout();
  }
  private isRecallActive():boolean {
    return this.reader?.getRecallMode()??false;
  }
  private setRecallActive(on:boolean):void {
    if(!this.reader||this.isRecallActive()===on)return;
    this.reader.setRecallMode(on);
    this.renderer?.requestRender();
  }
  private resetRecall():void {
    if(!this.isRecallActive())return;
    this.setRecallActive(false);this.setRecallActive(true);this.renderer?.resetRecallState();this.drawBottomCapsule();
  }
  /** MN4 places these two-line confirmations above the bottom capsule. */
  private showWorkspaceNotice(text:string,duration=5000):void {
    if(!this.workspaceNoticeLayer)return;
    if(this.workspaceNoticeTimer!==null)window.clearTimeout(this.workspaceNoticeTimer);
    const notice=el("div",{class:"ms-workspace-notice",role:"status"});
    notice.textContent=text;
    this.workspaceNoticeLayer.replaceChildren(notice);
    this.workspaceNoticeTimer=window.setTimeout(()=>{
      this.workspaceNoticeTimer=null;
      if(this.workspaceNoticeLayer?.contains(notice))this.workspaceNoticeLayer.replaceChildren();
    },duration);
  }
  private setReaderHandwritingMode(mode:"pen"|"highlight"|"eraser"|"lasso"|"off",toggle=true):void {
    if(!this.reader){this.chooseDocument();return;}
    if(this.reader instanceof ReaderView)this.reader.setContinuousExcerptPen("inactive");
    this.reader.setBlockSelectionMode(false);this.reader.setRegionMode(false);
    const current=this.reader.getHandwritingMode();
    this.reader.setHandwritingMode(toggle&&current===mode?"off":mode);
    this.readerTool=this.readerCaptureTool(this.reader);
    this.syncAutomaticTextExcerpt();
    this.state.bottomMode="writing";this.drawToolbar();
  }
  private setReaderHandwritingPreset(preset:HandwritingPresetId,toggle=true):void {
    if(!this.reader){this.chooseDocument();return;}
    if(this.reader instanceof ReaderView)this.reader.setContinuousExcerptPen("inactive");
    this.reader.setBlockSelectionMode(false);this.reader.setRegionMode(false);
    const mode=this.handwritingPresets().find(item=>item.id===preset)?.type==="highlighter"?"highlight":"pen";
    const same=this.reader.getHandwritingMode()===mode&&this.reader.getActiveHandwritingPreset?.()===preset;
    this.reader.setActiveHandwritingPreset?.(preset);
    this.reader.setHandwritingMode(toggle&&same?"off":mode);
    this.readerTool=this.readerCaptureTool(this.reader);
    this.syncAutomaticTextExcerpt();
    this.state.bottomMode="writing";this.drawToolbar();
  }
  private handwritingPresets():HandwritingPresetSpec[] {
    return handwritingPresets(this.plugin.store.getEffectiveSceneSettings());
  }
  private openHandwritingPresets(anchor:HTMLElement):void {
    this.reader?.openHandwritingPresets(anchor);
  }
  private canContinuousExcerpt():boolean { return this.reader instanceof ReaderView && !!this.reader.getFilePath() && (this.readerTool==="text"||this.readerTool==="region"); }
  private continuousExcerptActive():boolean { return this.reader instanceof ReaderView && this.reader.getContinuousExcerpt().active; }
  private finishContinuousExcerpt():void { if(!(this.reader instanceof ReaderView))return;const count=this.reader.getContinuousExcerpt().count;this.reader.setContinuousExcerpt(false);if(count>=2)new Notice(`已合并 ${count} 段`); }
  private toggleContinuousExcerpt():void { if(this.canContinuousExcerpt() && this.reader instanceof ReaderView){if(this.reader.getContinuousExcerpt().active)this.finishContinuousExcerpt();else this.reader.setContinuousExcerpt(true);} }
  private cycleReadingTheme():void {
    const index=readingThemes.findIndex(theme=>theme.id===this.getReadingTheme());
    this.setReadingTheme(readingThemes[(index+1)%readingThemes.length].id);this.drawToolbar();
  }
  private toggleBlockSelection():void {
    if(!this.reader)return;
    const on=!this.reader.getBlockSelectionMode();
    if(on){closeCardActionMenu();if(this.reader instanceof ReaderView)this.reader.stopExtend();this.setRecallActive(false);this.reader.setRegionMode(false);this.reader.setHandwritingMode("off");this.readerTool="text";}
    this.reader.setBlockSelectionMode(on);this.syncAutomaticTextExcerpt();this.drawToolbar();
  }
  private openRecallSettings(anchor:HTMLElement):void {
    if(!this.reader){new Notice("当前阅读器没有可用的回忆设置");return;}
    const all=this.reader.getRecallCoverAll(),menu=new Menu();
    for(const [mode,label] of [["in-place","原位遮挡"],["layered","逐层回忆"]] as const)menu.addItem(item=>item.setTitle(label).setChecked(this.recallDisplayMode===mode).onClick(()=>{this.recallDisplayMode=mode;this.syncRecallDisplayMode();}));
    menu.addItem(item=>item.setTitle("遮挡全部摘录").setChecked(all).onClick(()=>{if(!all)this.reader?.setRecallCoverAll(true);}));
    menu.addItem(item=>item.setTitle("仅标记遮挡").setChecked(!all).onClick(()=>{if(all)this.reader?.setRecallCoverAll(false);}));
    const setting=(key:import("../types").RecallOptionKey,title:string)=>menu.addItem(item=>item.setTitle(title).setChecked(this.reader?.getRecallSetting?.(key)??false).onClick(()=>{
      if(this.reader)this.reader.setRecallSetting?.(key,!this.reader.getRecallSetting?.(key));this.renderer?.requestRender();
    }));
    setting("maskCardBody","遮挡卡片正文");
    setting("maskEmphasisImages","遮挡划重点与图片");
    setting("maskHighlighter","遮挡荧光笔笔迹");
    setting("maskDocumentExcerpts","遮挡文档摘录");
    setting("maskMindMapTitles","遮挡脑图（仅标题）");
    setting("blurExcerpts","模糊摘录");
    setting("singleReveal","单项揭示");
    setting("structuredHint","结构化提示");
    setting("onDeviceAiHint","设备端 AI 提示");
    const setId=this.plugin.store.activeStudySetId;
    if(setId)menu.addItem(item=>item.setTitle("保存回忆设置到当前学习集").onClick(()=>{
      const reader=this.reader;if(!reader)return;
      const keys: import("../types").RecallOptionKey[]=["maskCardBody","maskEmphasisImages","maskHighlighter","maskDocumentExcerpts","maskMindMapTitles","blurExcerpts","singleReveal","structuredHint","onDeviceAiHint"];
      const options=Object.fromEntries(keys.map(key=>[key,reader.getRecallSetting?.(key)??false])) as Record<import("../types").RecallOptionKey,boolean>;
      this.plugin.store.updateStudySet(setId,{recallSettings:{options,coverAll:reader.getRecallCoverAll(),hintLanguage:reader.getRecallHintLanguage?.()??"auto",mode:this.recallDisplayMode}});
      new Notice(saveFeedback(this.plugin.store, "已保存当前学习集的回忆设置"));
    }));
    if(setId&&this.plugin.store.studySets.find(set=>set.id===setId)?.recallSettings)menu.addItem(item=>item.setTitle("恢复默认回忆设置").onClick(()=>{
      this.recallSettingsSetId=null;
      this.plugin.store.updateStudySet(setId,{recallSettings:undefined});
      this.restoreRecallSettings();
      new Notice("已恢复默认回忆设置");
    }));
    const language=this.reader.getRecallHintLanguage?.()??"auto";
    const nextLanguage=language==="auto"?"zh":language==="zh"?"en":"auto";
    const languageLabels={auto:"自动",zh:"简体中文",en:"English"} as const;
    menu.addItem(item=>item.setTitle(`提示语言：${languageLabels[language]}`).onClick(()=>{
      this.reader?.setRecallHintLanguage?.(nextLanguage);
      this.showWorkspaceNotice(nextLanguage==="auto"?"提示语言：自动\n按摘录语言选择中文或 English。":`提示语言：${languageLabels[nextLanguage]}\n新提示将使用此语言。`);
    }));
    const box=anchor.getBoundingClientRect();menu.showAtPosition({x:box.left,y:box.top-8});
  }
  private restoreRecallSettings():void {
    const reader=this.reader,id=this.plugin.store.activeStudySetId;
    if(!reader||this.recallSettingsSetId===id)return;
    this.recallSettingsSetId=id;
    const saved=this.plugin.store.studySets.find(set=>set.id===id)?.recallSettings;
    this.recallDisplayMode=saved?.mode==="layered"?"layered":"in-place";
    const defaults:Record<import("../types").RecallOptionKey,boolean>={maskCardBody:true,maskEmphasisImages:true,maskHighlighter:true,maskDocumentExcerpts:true,maskMindMapTitles:false,blurExcerpts:false,singleReveal:false,structuredHint:true,onDeviceAiHint:false};
    for(const key of Object.keys(defaults) as import("../types").RecallOptionKey[])reader.setRecallSetting?.(key,typeof saved?.options?.[key]==="boolean"?saved.options[key]:defaults[key]);
    reader.setRecallCoverAll(saved?.coverAll??true);
    reader.setRecallHintLanguage?.(saved?.hintLanguage??"auto");
    this.syncRecallDisplayMode();
  }
  private syncRecallDisplayMode():void { this.root?.toggleAttribute("data-recall-layered",this.recallDisplayMode==="layered");this.renderer?.resetRecallState(); }
  private openRecallHierarchy(anchor:HTMLElement):void {
    if(!this.reader)return;
    const menu=new Menu(),current=this.reader.getRecallHierarchy?.()??1;
    menu.addItem(item=>item.setTitle("应用脑图层级").setDisabled(true));
    for(let level=1;level<=8;level++)menu.addItem(item=>item.setTitle(`层级 ${level}`).setChecked(current===level).onClick(()=>{
      this.reader?.setRecallHierarchy?.(level);this.renderer?.setRecallHierarchy(level);
      if (this.state.mindmap) this.refresh(true);
    }));
    const box=anchor.getBoundingClientRect();menu.showAtPosition({x:box.left,y:box.top-8});
  }
  private get isMobileSplit(): boolean { return this.mobileViewport?.matches ?? false; }
  private get libraryVisible(): boolean { return this.isMobileSplit ? this.mobileLibraryOpen : this.state.library; }
  private get activeAuxiliary(): AuxiliaryKind { return this.isMobileSplit ? this.mobileAuxiliary : this.state.auxiliary; }
  private toggleLibrary(): void {
    if (this.isMobileSplit) {
      this.mobileLibraryOpen = !this.mobileLibraryOpen;
      this.mobileAuxiliary = "none";
    } else {
      this.state.library = !this.state.library;
    }
    this.layoutChanged();
  }
  private closeMobileDrawers(): boolean {
    if (!this.mobileLibraryOpen && this.mobileAuxiliary === "none") return false;
    this.mobileLibraryOpen = false;
    this.mobileAuxiliary = "none";
    this.applyLayout();
    this.refresh(true);
    return true;
  }
  private selectAuxiliary(kind:AuxiliaryKind):void {
    if(this.isMobileSplit){
      this.mobileAuxiliary=kind;
      this.mobileLibraryOpen=false;
      this.layoutChanged();
      return;
    }
    if(this.state.auxiliary!=="none")this.state.auxiliaryWidths[this.state.auxiliary]=this.state.auxiliaryWidth;
    this.state.auxiliary=kind;
    if(kind!=="none")this.state.auxiliaryWidth=this.state.auxiliaryWidths[kind];
    this.layoutChanged();
  }
  openAuxiliary(kind:"ai"|"research"): void { this.selectAuxiliary(this.activeAuxiliary===kind?"none":kind); }
  showResearchText(text:string):void {
    const query=text.trim().slice(0,4000);if(!query)return;
    // An explicit paper action must not first navigate a previously selected passage.
    this.selection=null;this.state.researchUrl=undefined;this.state.researchSession=undefined;this.selectAuxiliary("research");
    this.selection={text:query,at:Date.now()};this.research?.search(query);
  }
  private noteAiContext?: AiContext;
  showAiContext(context: AiContext): void { this.noteAiContext=context;this.contextSource="note";this.ai?.setContext(context);this.selectAuxiliary("ai"); }
  private onMindmapSelectionChange(nodes: readonly MindNode[]): void {
    if(this.fixedViewsOpen)this.drawFixedViews();
    const set = this.plugin.store.studySets.find(item => item.id === this.plugin.store.activeStudySetId);
    const follow = this.toolbar?.querySelector<HTMLElement>(".ms-workspace-follow-selection");
    if (follow && effectiveExcerptMode(this.plugin.store, set) === "last") follow.title = this.excerptDestinationFeedback(set);
    const entries=nodes.map((node,index)=>{
      const card=node.cardId?this.plugin.store.getCard(node.cardId):undefined;
      const content=[`脑图卡片 ${index+1}：${node.title}`,card?.title&&card.title!==node.title?`卡片标题：${card.title}`:"",card?.front?`正文：${card.front}`:"",card?.back?`笔记/答案：${card.back}`:"",...(node.comments??[]).map((comment,commentIndex)=>`卡片评论 ${commentIndex+1}：${comment}`)].filter(Boolean);
      return {node,card,text:content.join("\n")};
    }).filter(entry=>entry.text);
    this.mapAiContext=entries.length?{
      label:`脑图中 ${entries.length} 张卡片`,
      text:entries.map(entry=>entry.text).join("\n\n"),
      ...(entries.length&&entries.every(entry=>(entry.node.docPath??entry.card?.docPath)===(entries[0].node.docPath??entries[0].card?.docPath))&&(entries[0].node.docPath??entries[0].card?.docPath)?{docPath:entries[0].node.docPath??entries[0].card?.docPath}:{}),
    }:undefined;
    if(entries.length)this.contextSource="mindmap";
    else if(this.contextSource==="mindmap")this.contextSource=null;
    this.ai?.setContext(this.selectedContext());
  }

  private drawFixedViews(): void {
    if(!this.fixedViewsHost)return;
    this.fixedViewsHost.replaceChildren();
    if(!this.fixedViewsOpen)return;
    const panel=el("div",{class:"ms-fixed-views-panel","aria-label":"固定视图列表"});this.fixedViewsHost.append(panel);this.positionFixedPanel();
    const store=this.plugin.store,set=store.studySets.find(item=>item.id===store.activeStudySetId),canvas=store.canvases.find(item=>item.id===store.activeCanvasId);
    const chosen=this.renderer?.selectedViewNode();
    for(const [kind,label] of [["canvas","固定当前脑图"],["submap","固定选中子脑图"],["board","固定当前看板"],["local","固定局部视角"]] as const){
      const add=el("button",{text:label}) as HTMLButtonElement;add.disabled=!set||!canvas||((kind==="submap"||kind==="local")&&!chosen);
      add.addEventListener("click",()=>{if(!set||!canvas||!this.renderer)return;const node=this.renderer.selectedViewNode();if((kind==="submap"||kind==="local")&&!node)return;if(kind==="submap"){this.renderer.openSelectedChildMap();return;}const name=kind==="canvas"?canvas.name:kind==="board"?canvas.name+" · 看板":(node!.title||"未命名节点")+" · 局部";store.updateStudySet(set.id,{fixedViews:[...(set.fixedViews??[]),{id:uid("fixed"),name,kind,canvasId:canvas.id,...(node&&kind==="local"?{nodeId:node.id}:{}),viewport:this.renderer.captureViewport(),...(kind==="board"?{boardViewport:this.renderer.captureBoardViewport()}:{})}]});this.drawFixedViews();});panel.append(add);
    }
    for(const fixed of set?.fixedViews??[]){const row=el("div",{class:"ms-fixed-view-row"});const entry=el("button",{text:fixed.name,"data-fixed-view":fixed.id}) as HTMLButtonElement;entry.disabled=!store.canvases.some(item=>item.id===fixed.canvasId&&item.studySetId===set?.id)||!!(fixed.nodeId&&!store.nodes.some(node=>node.id===fixed.nodeId&&node.canvasId===fixed.canvasId));entry.addEventListener("click",()=>{if(entry.disabled)return;store.setActiveCanvas(fixed.canvasId);this.state.mindmap=true;this.applyLayout();this.renderer?.openFixedView(fixed.kind,fixed.nodeId,fixed.viewport,fixed.boardViewport);});const remove=el("button",{"aria-label":`移除固定视图：${fixed.name}`,text:"×"});remove.addEventListener("click",()=>{if(set)store.updateStudySet(set.id,{fixedViews:(set.fixedViews??[]).filter(item=>item.id!==fixed.id)});this.drawFixedViews();});row.append(entry,remove);panel.append(row);}
  }
  private positionFixedPanel(): void {
    const panel=this.fixedViewsHost.querySelector<HTMLElement>(".ms-fixed-views-panel");if(!panel)return;
    const host=this.fixedViewsHost.getBoundingClientRect(),pane=this.mapPane.getBoundingClientRect();
    panel.style.left=host.left-pane.left>pane.width*.55?"auto":"46px";panel.style.right=host.left-pane.left>pane.width*.55?"46px":"auto";
    panel.style.top=host.top-pane.top<pane.height*.3?"0":"auto";panel.style.bottom=host.top-pane.top<pane.height*.3?"auto":"0";
  }
  private selectedContext(): AiContext|undefined {
    const recent=this.selection&&Date.now()-this.selection.at<=5000?this.selection:undefined;
    if(this.contextSource==="mindmap"&&this.mapAiContext)return this.mapAiContext;
    if(this.contextSource==="note"&&this.noteAiContext?.docPath===this.state.activePath)return this.noteAiContext;
    if(this.contextSource==="reader"&&recent)return{text:recent.text,label:"选中文字",docPath:this.state.activePath};
    if(recent)return{text:recent.text,label:"选中文字",docPath:this.state.activePath};
    return this.noteAiContext?.docPath===this.state.activePath?this.noteAiContext:undefined;
  }
  public toggleInterfaceMode(): void {
    if (!toggleStudyInterface(this.plugin.store)) { new Notice("请先选择学习集"); return; }
    this.syncAutomaticTextExcerpt();
    this.reader?.refreshSceneSettings?.();
    this.refresh(true);
  }
  private async reopenDocumentPane(): Promise<void> {
    if (this.reader) {
      this.state.reader = true;
      this.layoutChanged();
      return;
    }
    const activeFile = this.state.activePath && this.app.vault.getAbstractFileByPath(this.state.activePath);
    const file = activeFile instanceof TFile && supported(activeFile) ? activeFile : this.documents()[0];
    if (file) await this.openPath(file.path);
    else this.chooseDocument();
  }

  private openDocumentMenu(anchor: HTMLElement): void {
    const menu = new Menu(), reader = this.reader, pdf = reader instanceof ReaderView ? reader : null;
    const activePath = this.state.activePath, activeFile = activePath ? this.app.vault.getAbstractFileByPath(activePath) : null;
    const run = (callback: () => void | Promise<void>) => {
      try { void Promise.resolve(callback()).catch(error => new Notice("文档操作失败：" + String(error), 10000)); }
      catch (error) { new Notice("文档操作失败：" + String(error), 10000); }
    };
    const action = (title: string, callback: () => void | Promise<void>, enabled = true, checked?: boolean) => menu.addItem(item => {
      item.setTitle(title).setDisabled(!enabled).onClick(() => run(callback)); if (checked !== undefined) item.setChecked(checked);
    });
    const displayName = (path: string) => (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "");
    if (this.state.reader) {
      action("关闭文档视图", async () => { await this.closeComparison(); this.state.reader = false; this.state.mindmap = true; this.layoutChanged(); }, !!reader);
    } else {
      action("打开文档视图", () => this.reopenDocumentPane());
    }
    action("文档浮窗", async () => {
      if (!(activeFile instanceof TFile)) throw new Error("请先打开文档");
      const leaf = this.app.workspace.openPopoutLeaf(); await leaf.openFile(activeFile);
    }, activeFile instanceof TFile);
    menu.addSeparator();
    const documents = this.documents(), others = documents.filter(file => file.path !== activePath);
    for (const file of others) action(`和《${file.basename}》对照`, () => this.openMobileComparison(file, false), !!reader);
    menu.addSeparator();
    action("单视图", () => this.setDocumentViewCount(1), !!reader, this.comparisons.length === 0);
    action("双视图", () => this.setDocumentViewCount(2), !!reader && others.length >= 1, this.comparisons.length === 1);
    action("三视图", () => this.setDocumentViewCount(3), !!reader && others.length >= 2, this.comparisons.length === 2);
    action("自动方向", () => this.setComparisonDirection("auto"), this.comparisons.length > 0, this.comparisonDirection === "auto");
    action("左右排列", () => this.setComparisonDirection("horizontal"), this.comparisons.length > 0, this.comparisonDirection === "horizontal");
    action("上下排列", () => this.setComparisonDirection("vertical"), this.comparisons.length > 0, this.comparisonDirection === "vertical");
    action("交换两篇文档的位置", () => this.swapComparisonPositions(), this.comparisons.length === 1);
    action("结束对照，保留此文档", () => this.closeComparison(), this.comparisons.length > 0);
    menu.addSeparator();
    const orderedDocuments = [...documents.filter(file => file.path === activePath), ...others];
    for (const file of orderedDocuments) action(file.basename, () => this.openPath(file.path), true, file.path === activePath);
    menu.addSeparator();
    action("文档与目录", () => this.toggleDocumentNavigation("contents"), !!reader, this.state.documentNavigation);
    action("从资料库…", () => { this.homeSection = "资料库"; this.showStudyHome(); });
    action("从文件", () => this.importFiles());
    action("新建笔记本", () => openNewNotebook(this.plugin));
    action("从Web", () => openWebImport(this.plugin));
    action("从百度网盘", () => openBaiduNetdisk(this.plugin, { activePath: () => this.state.activePath, onChanged: () => this.refresh(true) }));
    action("添加外部源", () => openExternalSources(this.plugin));
    action("管理文档…", () => {
      const set = this.plugin.store.studySets.find(item => item.id === this.plugin.store.activeStudySetId);
      if (set) editDocuments(this.plugin, set.id, () => this.refresh(true), () => this.importFiles(set.id)); else this.chooseDocument();
    });
    action("AI 拆书", () => { this.toggleDocumentNavigation("contents"); this.documentNavigation?.openAiOutline(); }, !!pdf);

    action("转到指定页码", () => { if (pdf) this.openPageJump(pdf); }, !!pdf);
    const set = this.plugin.store.studySets.find(item => item.id === this.plugin.store.activeStudySetId);
    for (const path of set?.documentAttachments?.[activePath ?? ""] ?? []) {
      const file = this.app.vault.getAbstractFileByPath(path);
      action("附件 · " + displayName(path), () => this.openPath(path), file instanceof TFile);
    }
    const layout = pdf?.getPageLayout();
    action("竖向阅读", async () => { if (pdf) { await pdf.setPageLayout(pdf.getPageLayout().layout, true); this.saveLayout(); } }, !!pdf, layout?.continuous === true);
    action("翻页阅读", async () => { if (pdf) { await pdf.setPageLayout(pdf.getPageLayout().layout, false); this.saveLayout(); } }, !!pdf, layout?.continuous === false);
    action(layout?.continuous ? "双页模式 (PDF)（请先切回翻页阅读）" : "双页模式 (PDF)", async () => { if (pdf) { await pdf.setPageLayout(layout?.layout === "spread" ? "single" : "spread", false); this.saveLayout(); } }, !!pdf && !layout?.continuous, !!this.plugin.store.settings.doublePage);
    action("裁边", async () => { if (pdf) await pdf.openCrop(); }, !!pdf);
    action("PDF OCR设置", () => this.openReadingPreferences("OCR"), !!pdf);
    action("编辑PDF页面", () => pdf?.openPdfPageEditor(), !!pdf?.getPdfPageEdits());
    action("导出文档", () => pdf?.openPdfExport(), !!pdf?.getPdfExportPageEdits());
    menu.addSeparator();
    action("在场景模板里设置…", () => this.openSceneTemplateManager());
    const box = anchor.getBoundingClientRect(); menu.showAtPosition({ x: box.left, y: box.bottom });
  }
  private openSceneTemplateMenu(anchor:HTMLElement):void {
    const store=this.plugin.store,studySetId=store.activeStudySetId,selection=studySetId?store.getStudyScene(studySetId):undefined;
    const templates=store.getSceneTemplates(),systemIds=new Set(builtinSceneTemplates().filter(template=>template.id!=="read-write-recall").map(template=>template.id));
    const menu=new Menu();
    const group=(label:string,items:StudySceneTemplate[])=>{
      menu.addItem(item=>item.setTitle(label).setIsLabel(true));
      for(const template of items)menu.addItem(item=>item.setTitle(template.name).setChecked(selection?.templateId===template.id).setDisabled(!studySetId).onClick(()=>{
        if(!studySetId)return;
        store.selectStudyScene(studySetId,template.id,template.scenes[0].id);this.syncAutomaticTextExcerpt();this.reader?.refreshSceneSettings?.();this.drawToolbar();this.saveLayout();
      }));
    };
    group("系统场景模板",templates.filter(template=>systemIds.has(template.id)));
    group("我的场景模板",templates.filter(template=>!systemIds.has(template.id)));
    menu.addSeparator();
    menu.addItem(item=>item.setTitle("摆放界面").onClick(()=>this.openWorkspaceSettings()));
    menu.addItem(item=>item.setTitle("更多场景模板…").onClick(()=>this.openSceneTemplateManager()));
    menu.addItem(item=>item.setTitle("编辑场景模板…").onClick(()=>this.openSceneTemplateManager()));
    menu.addSeparator();
    menu.addItem(item=>item.setTitle(selection?.interfaceMode==="traditional"?"切换到场景界面":"切换到传统界面").setDisabled(!selection).onClick(()=>this.toggleInterfaceMode()));
    const box=anchor.getBoundingClientRect();menu.showAtPosition({x:box.left,y:box.bottom});
  }
  /** MN5「UI状态URL」：深链恢复学习集/脑图/文档/页码。 */
  public uiStateUrl(): string {
    const store = this.plugin.store, params = new URLSearchParams();
    const vaultName = typeof (this.app.vault as { getName?: () => string }).getName === "function" ? this.app.vault.getName() : "";
    if (vaultName) params.set("vault", vaultName);
    if (store.activeStudySetId) params.set("set", store.activeStudySetId);
    if (store.activeCanvasId) params.set("canvas", store.activeCanvasId);
    const path = this.state.activePath ?? this.reader?.getFilePath();
    if (path) params.set("doc", path);
    const page = this.reader instanceof ReaderView ? this.reader.getCurrentPage() : undefined;
    if (page) params.set("page", String(page));
    return `obsidian://margin-study-state?${params.toString()}`;
  }
  private async copyUiStateUrl(): Promise<void> {
    const url = this.uiStateUrl();
    try { await navigator.clipboard.writeText(url); new Notice("已复制 UI 状态链接：" + url); }
    catch { new Notice("无法写入剪贴板。状态链接为：" + url, 10000); }
  }
  /** 协议入口：按链接恢复学习集、脑图、文档与页码。 */
  public async openFromStateParams(params: Record<string, string | undefined>): Promise<boolean> {
    const store = this.plugin.store, setId = params.set, canvasId = params.canvas, doc = params.doc;
    if (setId && store.studySets.some(set => set.id === setId)) {
      if (store.activeStudySetId !== setId) store.setActiveStudySet(setId);
      if (canvasId && store.canvases.some(canvas => canvas.id === canvasId && canvas.studySetId === setId)) store.setActiveCanvas(canvasId);
    }
    this.refresh(true);
    if (!doc) return true;
    await this.openPath(decodeURIComponent(doc));
    const page = Number(params.page);
    if (Number.isInteger(page) && page > 0 && this.reader instanceof ReaderView) await this.reader.navigateToReference(page, [], undefined, false);
    return true;
  }
  private openStudyMore():void {
    const pane=this.popover("学习集");pane.classList.add("ms-native-study-more");
    const action=(text:string,icon:string,callback:()=>void)=>{const row=el("button",{class:"ms-native-menu-row",text});const glyph=el("span",{class:"ms-native-menu-icon"});setIcon(glyph,icon);row.prepend(glyph);row.addEventListener("click",()=>{this.dismissPopup();callback();});pane.append(row);};
    action(this.focusedStage?"退出沉浸模式":"进入沉浸模式","scan-line",()=>this.toggleFocus());
    action("显示/隐藏学习集侧栏","panel-left",()=>this.toggleLibrary());
    action("显示/隐藏脑图","share-2",()=>{this.state.mindmap=!this.state.mindmap;if(!this.state.mindmap)this.state.reader=true;this.layoutChanged();});
    action("卡片","panels-top-left",()=>this.selectAuxiliary("cards"));
    action("复习","clipboard-list",()=>this.selectAuxiliary("review"));
    action("研究","globe",()=>this.selectAuxiliary("research"));
    action("AI","sparkles",()=>this.selectAuxiliary("ai"));
    action("自定义 AI…","settings-2",()=>openAiSettings(this.plugin));
    action("全局搜索…","search",()=>openGlobalSearch(this.plugin));
    action("管理复习卡组…","clipboard-list",()=>openReviewDecks(this.plugin));
    action("导入网页 / 微信文章…","download",()=>openWebImport(this.plugin));
    action("外刊生词 · 离线查询…","book-open",()=>openVocabularyLookup(this.plugin,this.selectedContext()?.text?.trim()??"",this.state.activePath??""));
    action("切换界面模式","layout-template",()=>this.toggleInterfaceMode());
    action("固定视图…","pin",()=>{this.fixedViewsOpen=!this.fixedViewsOpen;this.drawFixedViews();});
    const syncDelete=el("button",{class:"ms-native-menu-row",text:(this.plugin.store.settings.syncDeleteCardOnSourceRemoval?"✓ ":"")+"删除源标注时同步删除卡片"});
    syncDelete.addEventListener("click",()=>{const settings=this.plugin.store.settings;settings.syncDeleteCardOnSourceRemoval=!settings.syncDeleteCardOnSourceRemoval;this.plugin.store.save();this.dismissPopup();this.drawToolbar();});
    pane.append(syncDelete);
    action("复制 UI 状态链接","link",()=>{void this.copyUiStateUrl();});
    action("导出学习集备份","upload",()=>openStudySetExport(this.plugin,{},()=>new Notice("学习集备份已导出")));
    action("导出学习集备份（不含 PDF）","upload",()=>openStudySetExport(this.plugin,{includePdf:false},()=>new Notice("备份未包含 PDF；当前导入功能不能自动恢复其批注。",10000)));
    action("导出到笔记数据库","file-output",()=>{void exportStudySetToNotes(this.plugin).then(path=>new Notice("已导出笔记："+path)).catch(error=>new Notice("导出笔记失败："+String(error),10000));});
    action("导入学习集…","download",()=>openStudySetImport(this.plugin,()=>this.refresh(true)));
    action("工作区设置…","settings-2",()=>this.openWorkspaceSettings());
  }
  private openSceneTemplateManager():void {
    const pane=this.popover("场景模板管理"),store=this.plugin.store;
    pane.append(el("p",{text:"复制模板后可编辑；从学习集复制会带入当前颜色。"}));
    const setId=store.activeStudySetId;
    if(setId){const copy=el("button",{text:"从当前学习集复制"});copy.addEventListener("click",()=>this.editSceneTemplate(store.copyStudySetSceneTemplate(setId)));pane.append(copy);}
    for(const template of builtinSceneTemplates().filter(item=>installableSceneTemplateIds.some(id=>id===item.id))){
      const install=el("button",{text:`安装${template.name}`,"data-install-template":template.id});
      install.addEventListener("click",()=>{try{store.installBuiltinSceneTemplate(template.id);new Notice(`已安装${template.name}`);this.openSceneTemplateManager();}catch(error){new Notice("安装失败："+String(error));}});pane.append(install);
    }
    for(const template of store.getSceneTemplates()){
      const row=el("div",{class:"ms-scene-template-row"});row.append(el("span",{text:template.name}));
      const copy=el("button",{text:"复制"+template.name});copy.addEventListener("click",()=>this.editSceneTemplate(store.copySceneTemplate(template.id)));row.append(copy);
      if(!builtinSceneTemplates().some(item=>item.id===template.id)){
        const edit=el("button",{text:"编辑"+template.name});edit.addEventListener("click",()=>this.editSceneTemplate(template));row.append(edit);
        const remove=el("button",{text:"删除"+template.name});remove.addEventListener("click",()=>{
          const active=setId&&store.getStudyScene(setId)?.templateId===template.id;
          openConfirm("删除场景模板",`删除「${template.name}」？仅删除模板，已使用该模板的学习集数据会保留。${active?"当前活动模板将先切回标准（standard）。":""}其他使用此模板的学习集也将切回标准。`,()=>{
            try{store.removeSceneTemplate(template.id);this.reader?.refreshSceneSettings?.();this.drawToolbar();this.openSceneTemplateManager();new Notice("模板已删除");}
            catch(error){new Notice("删除失败："+String(error));}
          },"删除模板");
        });row.append(remove);
      }
      const download=el("button",{text:"导出"+template.name});download.addEventListener("click",()=>{const url=URL.createObjectURL(new Blob([store.exportSceneTemplate(template.id)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="margin-study-scene-template.json";a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);});row.append(download);
      const mn5Download=el("button",{text:"导出 MN5"});mn5Download.addEventListener("click",()=>{const url=URL.createObjectURL(new Blob([store.exportSceneTemplate(template.id,"mn5")],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="mn5-scene-template.json";a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);});row.append(mn5Download);pane.append(row);
    }
    const input=el("input",{type:"file",accept:"application/json,.json","aria-label":"导入模板文件"}) as HTMLInputElement;
    input.addEventListener("change",()=>{const file=input.files?.[0];if(!file)return;void file.text().then(text=>{const imported=store.importSceneTemplate(text);new Notice("模板已导入");this.editSceneTemplate(imported);}).catch(error=>new Notice("导入失败："+String(error)));});pane.append(input);
  }
  private editSceneTemplate(template:StudySceneTemplate):void {
    const pane=this.popover("编辑场景模板"),draft:StudySceneTemplate=JSON.parse(JSON.stringify(template));
    pane.append(el("p",{text:"修改名称、场景工具及颜色，保存后可在场景模板菜单中使用。"}));
    const name=el("input",{type:"text","aria-label":"模板名称"}) as HTMLInputElement;name.value=draft.name;pane.append(name);
    let cardFields:HTMLInputElement|undefined,cardFront:HTMLTextAreaElement|undefined,cardBack:HTMLTextAreaElement|undefined;
    if(draft.cardTemplate){
      const group=el("fieldset");group.append(el("legend",{text:"卡片字段配置"}));
      cardFields=el("input",{type:"text","aria-label":"卡片字段（逗号分隔）"});cardFields.value=draft.cardTemplate.fields.join(", ");
      cardFront=el("textarea",{"aria-label":"卡片模板正面"});cardFront.value=draft.cardTemplate.front;
      cardBack=el("textarea",{"aria-label":"卡片模板答案"});cardBack.value=draft.cardTemplate.back;
      group.append(cardFields,cardFront,cardBack,el("p",{text:"正面和答案支持 {{front}}、{{back}}、{{source}}、{{date}}。"}));pane.append(group);
    }
    for(const scene of draft.scenes){
      const group=el("fieldset");group.append(el("legend",{text:scene.label}));
      const choices=[...new Set([...builtinSceneTemplates().flatMap(item=>item.scenes.filter(source=>source.id===scene.id).flatMap(source=>source.tools)),...scene.tools])];
      const toolLabels:Record<string,string>={"excerpt.hand":"手型","excerpt.text":"文本","excerpt.rectangle":"矩形","excerpt.extend":"留白","excerpt.more":"更多摘录工具","continuous-excerpt":"连续摘录","pen.1":"普通笔 1","pen.2":"普通笔 2","pen.more":"更多手写工具",highlighter:"荧光笔",pencil:"铅笔",lasso:"套索",eraser:"橡皮擦",hand:"手形工具",ink:"手写",undo:"撤销",redo:"重做","title-links":"标题链接","block-selection":"块选择","document-notebook":"文档笔记本","text-box":"文本框","image-box":"图片框","ink-layers":"手写层",board:"看板",hierarchy:"层级","copy-move":"复制移动",links:"链接",selection:"选择",theme:"主题","recall-reset":"重置","ai-hint":"AI 提示","recall-settings":"回忆设置","auto-review":"自动加入复习",review:"复习",more:"更多"};
      for(const tool of choices.filter(item=>item!=="more")){const label=el("label"),checkbox=el("input",{type:"checkbox","data-template-tool":tool}) as HTMLInputElement;checkbox.checked=scene.tools.includes(tool);checkbox.addEventListener("change",()=>{if(checkbox.checked&&!scene.tools.includes(tool))scene.tools.push(tool);else if(!checkbox.checked)scene.tools=scene.tools.filter(item=>item!==tool);});label.append(checkbox,document.createTextNode(toolLabels[tool]??tool));group.append(label);}
      pane.append(group);
    }
    const colors=el("input",{type:"text","aria-label":"摘录颜色"}) as HTMLInputElement;colors.value=(draft.colors??this.plugin.store.settings.colors).join(", ");pane.append(el("label",{text:"摘录颜色（#RRGGBB，逗号分隔）"}),colors);
    const popup=el("input",{type:"checkbox","aria-label":"摘录后显示浮窗"}) as HTMLInputElement;popup.checked=draft.excerptPopup??this.plugin.store.settings.excerptPopup??false;const popupLabel=el("label",{text:"摘录后显示浮窗"});popupLabel.prepend(popup);pane.append(popupLabel);
    // 5.0.2：每个场景模板可单独设置状态栏
    const statusBar=el("select",{"aria-label":"状态栏",class:"ms-select"}) as HTMLSelectElement;
    for(const [value,text] of [["full","完整状态栏"],["compact","精简状态栏"],["hidden","隐藏状态栏"]] as const)statusBar.append(el("option",{value,text}));
    statusBar.value=draft.statusBar??"full";
    const statusLabel=el("label",{text:"状态栏 "});statusLabel.append(statusBar);pane.append(statusLabel);
    const menuGroup=el("fieldset");menuGroup.append(el("legend",{text:"选区菜单"}));const menuIds=draft.textSelectionMenuActions??this.plugin.store.settings.textSelectionMenuActions??["highlight","excerpt-card","copy","fold","extend-ink","extend-text","ask","research"];
    let menuChanged=false;const menuOptions=[["highlight","高亮"],["excerpt-card","摘录卡"],["copy","复制"],["fold","折叠"],["extend-ink","手写留白"],["extend-text","文字留白"],["ask","向 AI 提问"],["research","研究"],["speech","朗读"]] as const;const menuInputs=menuOptions.map(([id,label])=>{const box=el("input",{type:"checkbox","aria-label":"选区菜单："+label}) as HTMLInputElement;box.checked=menuIds.includes(id);box.addEventListener("change",()=>{menuChanged=true;});const row=el("label",{text:label});row.prepend(box);menuGroup.append(row);return{id,box};});pane.append(menuGroup);
    const presets=JSON.parse(JSON.stringify(draft.handwritingPresets??handwritingPresets(this.plugin.store.settings))) as HandwritingPresetSpec[];
    const penInputs=presets.map(preset=>{const row=el("div"),label=el("input",{type:"text","aria-label":"笔名称 "+preset.id}) as HTMLInputElement,color=el("input",{type:"color","aria-label":"笔颜色 "+preset.id}) as HTMLInputElement,width=el("input",{type:"number",min:"0.5",max:preset.type==="highlighter"?"64":"24",step:"0.1","aria-label":"笔宽 "+preset.id}) as HTMLInputElement;label.value=preset.label;color.value=preset.color;width.value=String(preset.width);row.append(label,color,width);pane.append(row);return{preset,label,color,width};});
    const save=el("button",{class:"ms-scene-template-save",text:"保存模板"});save.addEventListener("click",()=>{try{draft.name=name.value.trim();draft.colors=colors.value.split(",").map(value=>value.trim());draft.excerptPopup=popup.checked;draft.statusBar=statusBar.value as "full"|"compact"|"hidden";if(cardFields&&cardFront&&cardBack)draft.cardTemplate={fields:cardFields.value.split(/[,，]/).map(value=>value.trim()).filter(Boolean),front:cardFront.value,back:cardBack.value};if(menuChanged||draft.textSelectionMenuActions)draft.textSelectionMenuActions=[...menuInputs.filter(item=>item.box.checked).map(item=>item.id),...menuIds.filter(id=>!menuOptions.some(option=>option[0]===id))];draft.handwritingPresets=penInputs.map(({preset,label,color,width})=>({...preset,label:label.value.trim(),color:color.value,width:Number(width.value),...(Number(width.value)===preset.width?{}:{documentWidth:Number(width.value),mindmapWidth:Number(width.value),cardWidth:Number(width.value)})}));this.plugin.store.saveSceneTemplate(draft);this.reader?.refreshSceneSettings?.();this.drawToolbar();new Notice(saveFeedback(this.plugin.store, "模板已保存"));this.openSceneTemplateManager();}catch(error){new Notice("保存失败："+String(error));}});pane.append(save);
  }
  private toggleFocus(restoreReader = true): void {
    const reader=this.reader, state=restoreReader?reader?.getState():null;
    this.focusedStage=!this.focusedStage;
    if(this.focusedStage){this.focusAnchor=document.createComment("MarginStudy workspace host");this.root.before(this.focusAnchor);document.body.append(this.root);}
    else if(this.focusAnchor){this.focusAnchor.replaceWith(this.root);this.focusAnchor=null;}
    this.root.classList.toggle("is-focused-stage",this.focusedStage);this.drawToolbar();
    if(reader&&state)void reader.setState(state).catch(error=>{if(!this.closed&&this.reader===reader)new Notice("恢复阅读位置失败："+String(error));});
  }
  private dismissPopup(): void {
    this.syncPageMenuPreferences = undefined;
    const hadBottomAnchored = this.popup?.dataset.bottomAnchored === "true";
    this.popup?.remove();
    this.popup = null;
    this.homeLibraryQuery = "";
    if (hadBottomAnchored) this.syncBottomClearance();
  }
  private popover(title:string): HTMLElement {
    this.dismissPopup();
    const pane=el("section",{class:"ms-native-popover",role:"dialog","aria-label":title});
    const head=el("header",{class:"ms-native-popover-head"});head.append(el("strong",{text:title}),this.toolbarButton("x","关闭工具面板",()=>this.dismissPopup()));
    pane.append(head);this.root.append(pane);this.popup=pane;return pane;
  }
  private homeSection: "学习集" | "卡组" | "资料库" = "学习集";
  private homeSelectMode=false;
  private homeSearchQuery="";
  private homeLibraryQuery = "";
  private homeLibraryCollapsed = new Set<string>();
  public showStudyHome(): void { this.openStudyMenu();if(this.popup&&!this.popup.classList.contains("ms-study-home-screen"))this.enhanceStudyHome(this.popup); }
  private enhanceStudyHome(pane:HTMLElement):void {
    pane.classList.add("ms-study-home-screen");
    const navigation=el("nav",{class:"ms-study-home-navigation","aria-label":"主页导航"});
    navigation.append(el("strong",{class:"ms-study-home-brand",text:"MarginStudy"}));
    const messages=this.toolbarButton("bell","消息",()=>new Notice("暂无新消息"));messages.classList.add("ms-study-home-header-action");
    const guide=this.toolbarButton("circle-help","引导",()=>new Notice("选择学习集进入工作区；顶部切换场景，底部选择工具。"));guide.classList.add("ms-study-home-header-action");
    navigation.append(messages,guide);
    const heading=pane.querySelector<HTMLElement>(".ms-native-popover-head strong");if(heading)heading.textContent=this.homeSection;
    const header=pane.querySelector<HTMLElement>(".ms-native-popover-head");
    const filters=[...pane.querySelectorAll<HTMLElement>(".ms-study-home-filter")];
    if(header&&filters.length){
      const tools=el("div",{class:"ms-study-home-header-tools"});tools.append(...filters);
      const choose=el("button",{type:"button",class:"ms-study-home-select","aria-label":"选择学习集","aria-pressed":String(this.homeSelectMode),text:"选择"}) as HTMLButtonElement;
      choose.addEventListener("click",()=>{this.homeSelectMode=!this.homeSelectMode;pane.classList.toggle("is-select-mode",this.homeSelectMode);choose.setAttribute("aria-pressed",String(this.homeSelectMode));});tools.append(choose);
      const search=el("button",{type:"button",class:"ms-study-home-search-button","aria-label":"搜索学习集",title:"搜索学习集"}) as HTMLButtonElement;setNativeIcon(search,"search");
      search.addEventListener("click",()=>{let input=tools.querySelector<HTMLInputElement>(".ms-study-home-search");if(input){this.homeSearchQuery="";input.remove();for(const card of pane.querySelectorAll<HTMLElement>(".ms-study-home-card"))card.hidden=false;return;}input=el("input",{type:"search",class:"ms-study-home-search","aria-label":"搜索学习集名称",placeholder:"搜索学习集"}) as HTMLInputElement;input.addEventListener("input",()=>{const query=input!.value.trim().toLocaleLowerCase("zh-CN");this.homeSearchQuery=query;for(const card of pane.querySelectorAll<HTMLElement>(".ms-study-home-card")){const set=this.plugin.store.studySets.find(item=>item.id===card.dataset.studyCover);card.hidden=!!query&&!(set?.name??"").toLocaleLowerCase("zh-CN").includes(query);}});tools.append(input);input.focus();});tools.append(search);
      const create=el("button",{type:"button",class:"ms-study-home-create","aria-label":"新建学习集",text:"新建"}) as HTMLButtonElement;create.addEventListener("click",()=>this.openNewStudySet());tools.append(create);
      header.insertBefore(tools,header.lastElementChild);
    }
    const sections=[...pane.querySelectorAll<HTMLElement>("[data-home-section]")];
    const chooseSection=(label:"学习集"|"卡组"|"资料库")=>{this.homeSection=label;if(heading)heading.textContent=label;for(const section of sections)section.hidden=section.dataset.homeSection!==label;for(const button of navigation.querySelectorAll<HTMLButtonElement>("[data-home-section-button]"))button.setAttribute("aria-pressed",String(button.dataset.homeSectionButton===label));};
    for(const label of ["学习集","卡组"] as const){const control=el("button",{type:"button",text:label==="卡组"?"复习卡组":label,"aria-label":label==="卡组"?"复习卡组":label,"aria-pressed":String(this.homeSection===label),"data-home-section-button":label}) as HTMLButtonElement;
      control.addEventListener("click",()=>chooseSection(label));navigation.append(control);}
    const recent=el("section",{class:"ms-study-home-recent","aria-label":"最近"});recent.append(el("span",{class:"ms-study-home-recent-label",text:"最近"}));
    for(const source of [...pane.querySelectorAll<HTMLElement>(".ms-study-home-card")].slice(0,5)){
      const setId=source.dataset.studyCover,sourceButton=source.querySelector<HTMLButtonElement>(".ms-native-menu-row");if(!setId||!sourceButton)continue;
      const item=el("button",{type:"button",class:"ms-study-home-recent-item",text:sourceButton.textContent?.trim()??"", "aria-label":`最近学习集：${sourceButton.textContent?.trim()??""}`});
      item.addEventListener("click",()=>{const current=this.plugin.store.canvases.find(canvas=>canvas.id===this.plugin.store.activeCanvasId&&canvas.studySetId===setId&&canvas.kind!=="review");if(setId!==this.plugin.store.activeStudySetId||!current)this.plugin.store.setActiveStudySet(setId);this.dismissPopup();this.refresh(true);this.saveLayout();});recent.append(item);
    }
    navigation.append(recent);
    const footer=el("div",{class:"ms-study-home-footer","aria-label":"主页底部导航"});
    const library=el("button",{type:"button",text:"资料库","aria-label":"资料库","aria-pressed":String(this.homeSection==="资料库"),"data-home-section-button":"资料库"}) as HTMLButtonElement;
    library.addEventListener("click",()=>chooseSection("资料库"));
    const versions=el("button",{type:"button",class:"ms-study-home-version-link",text:"版本库","aria-label":"版本库"});versions.addEventListener("click",()=>this.openVersionLibrary());
    const bottom=el("div",{class:"ms-study-home-footer-bottom"});
    const settings=this.toolbarButton("settings-2","设置",()=>{openSettingAndReveal(this.plugin,"每日自动备份");});settings.classList.add("ms-study-home-footer-icon");
    const more=this.toolbarButton("more-horizontal","主页更多",()=>this.openStudyMore());more.classList.add("ms-study-home-footer-icon");
    bottom.append(settings,more);footer.append(library,versions,bottom);navigation.append(footer);
    for(const section of sections)section.hidden=section.dataset.homeSection!==this.homeSection;
    pane.prepend(navigation);
  }
  private openVersionLibrary():void {
    const pane=this.popover("版本库");
    pane.append(el("p",{text:"MarginStudy 学习库备份"}));
    const commands=(this.app as unknown as {commands:{executeCommandById(id:string):boolean}}).commands;
    const backup=el("button",{class:"ms-native-menu-row",text:"立即备份"});backup.addEventListener("click",()=>{this.dismissPopup();void commands.executeCommandById("margin-study:backup-data");});pane.append(backup);
    const restore=el("button",{class:"ms-native-menu-row",text:"从备份恢复选定对象"});restore.addEventListener("click",()=>{this.dismissPopup();void commands.executeCommandById("margin-study:restore-backup");});pane.append(restore);
  }
  private formatHomeRelativeTime(iso?: string): string {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffMin = Math.floor((Date.now() - ts) / 60000);
    if (diffMin < 1) return "刚刚";
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return "昨天";
    if (diffDay < 30) return `${diffDay} 天前`;
    return iso.slice(0, 10);
  }
  private libraryFileMeta(path: string, isWeb: boolean): { icon: string; badge: string } {
    if (isWeb) return { icon: "globe", badge: "网页" };
    const lower = path.toLowerCase();
    if (lower.endsWith(".pdf")) return { icon: "file-text", badge: "PDF" };
    if (lower.endsWith(".docx") || lower.endsWith(".doc")) return { icon: "file-text", badge: "Word" };
    if (lower.endsWith(".epub")) return { icon: "book-open", badge: "EPUB" };
    if (lower.endsWith(".md")) return { icon: "file-code", badge: "MD" };
    if (lower.endsWith(".html") || lower.endsWith(".htm")) return { icon: "globe", badge: "HTML" };
    return { icon: "file", badge: "文档" };
  }
  private homeLibraryIcon(name: string): HTMLElement {
    const icon = el("span", { class: "ms-study-home-library-icon", "aria-hidden": "true" });
    setNativeIcon(icon, name);
    return icon;
  }
  private homeLibraryFileRow(path: string, isWeb: boolean, depth = 0): HTMLButtonElement {
    const file = this.app.vault.getAbstractFileByPath(path);
    const meta = this.libraryFileMeta(path, isWeb);
    const slash = path.lastIndexOf("/");
    const item = el("button", {
      type: "button", class: "ms-native-menu-row ms-study-home-library-row", "aria-label": `打开资料：${path}`,
    });
    item.disabled = !(file instanceof TFile);
    item.style.setProperty("--ms-d", String(Math.min(depth, 6)));
    const text = el("span", { class: "ms-study-home-library-meta" });
    text.append(el("span", { class: "ms-study-home-library-name", text: path.slice(slash + 1) }));
    if (slash >= 0) text.append(el("span", { class: "ms-study-home-library-path", text: path.slice(0, slash) }));
    item.append(this.homeLibraryIcon(meta.icon), text, el("span", { class: "ms-study-home-library-badge", text: meta.badge }));
    item.addEventListener("click", () => {
      if (file instanceof TFile) {
        this.dismissPopup();
        void this.openFile(file);
      }
    });
    return item;
  }
  private mountHomeLibrary(library: HTMLElement): void {
    const store = this.plugin.store;
    const paths = [...new Set([
      ...this.app.vault.getFiles().filter(supported).map(file => file.path),
      ...store.documents.map(doc => doc.path),
    ])].filter(path => !path.startsWith("MarginStudyBackups/") && !path.startsWith("_marginstudy-recovery/"))
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
    const webPaths = new Set(store.documents.filter(doc => doc.sourceUrl).map(doc => doc.path));
    const groups = ([
      ["local", "本地文档"], ["web", "网页来源"],
    ] as const).map(([kind, title]) => {
      const groupPaths = paths.filter(path => webPaths.has(path) === (kind === "web"));
      const node = el("div", { "data-library-source": kind, class: "ms-study-home-library" });
      return { kind, title, paths: groupPaths, tree: buildLibraryTree(groupPaths), node, list: el("div") };
    });

    const grid = el("div", { class: "ms-study-home-library-grid" });
    const bar = el("div", { class: "ms-study-home-lbar" });
    const search = el("input", { type: "search", "aria-label": "筛选资料库文档", placeholder: "筛选文档或文件夹…" });
    const folderView = el("button", { type: "button", "data-library-view": "folder", text: "按文件夹" });
    const flatView = el("button", { type: "button", "data-library-view": "flat", text: "平铺" });
    const fold = el("button", { type: "button" });
    bar.append(search, folderView, flatView, fold);
    grid.append(bar, ...groups.map(group => group.node));
    library.append(grid);

    // 每次筛选从展开的命中树开始，搜索中的折展与浏览状态各自保存。
    const searchCollapsed = new Set<string>();
    const render = () => {
      const query = this.homeLibraryQuery;
      const collapsed = query ? searchCollapsed : this.homeLibraryCollapsed;
      const inFolders = store.settings.studyHomeLibraryView !== "flat";
      const folderKeys: string[] = [];
      for (const group of groups) {
        const { kind, title } = group;
        const matches = query ? filterLibraryPaths(group.paths, query) : group.paths;
        const tree = query && inFolders ? buildLibraryTree(matches) : group.tree;
        const list = el("div", { class: "ms-study-home-library-list" });
        const appendTree = (branch: LibraryTree, depth: number): void => {
          for (const folder of branch.folders) {
            const key = `${kind}:${folder.path}`;
            const expanded = !collapsed.has(key);
            const row = el("button", {
              type: "button", class: "ms-native-menu-row ms-study-home-library-row is-folder",
              "data-library-folder": folder.path, "aria-expanded": String(expanded),
              "aria-label": `文件夹：${folder.path}（${folder.totalFiles}）`,
            });
            row.style.setProperty("--ms-d", String(Math.min(depth, 6)));
            const label = el("span", { class: "ms-study-home-library-meta" }, [
              el("span", { class: "ms-study-home-library-name", text: folder.name }),
            ]);
            row.append(this.homeLibraryIcon(expanded ? "chevron-down" : "chevron-right"),
              this.homeLibraryIcon(expanded ? "folder-open" : "folder"), label,
              el("span", { class: "ms-study-home-library-badge", text: folder.totalFiles }));
            row.addEventListener("click", () => {
              if (expanded) collapsed.add(key);
              else collapsed.delete(key);
              const focused = row.ownerDocument.activeElement === row;
              render();
              if (focused) group.list.querySelector<HTMLButtonElement>(
                `[data-library-folder="${CSS.escape(folder.path)}"]`,
              )?.focus({ preventScroll: true });
            });
            list.append(row);
            if (expanded) appendTree(folder, depth + 1);
          }
          for (const path of branch.files) list.append(this.homeLibraryFileRow(path, kind === "web", depth));
        };
        if (inFolders) {
          for (const path of collectFolderPaths(tree)) folderKeys.push(`${kind}:${path}`);
          appendTree(tree, 0);
        } else {
          for (const path of matches) list.append(this.homeLibraryFileRow(path, kind === "web"));
        }
        if (!matches.length) {
          const empty = el("div", { class: "ms-study-home-empty is-compact" });
          const message = query ? "没有匹配的文档"
            : kind === "web" ? "暂无网页摘录来源" : "暂无本地文档，拖拽文件或点击打开导入";
          const icon = this.homeLibraryIcon(query ? "search" : kind === "web" ? "globe" : "file-plus");
          icon.className = "ms-study-home-empty-icon";
          empty.append(icon, el("p", { class: "ms-study-home-empty-text", text: message }));
          if (!query && kind === "local") {
            const open = el("button", { type: "button", class: "ms-study-home-empty-action", text: "打开文档…" });
            open.addEventListener("click", () => { this.dismissPopup(); this.chooseDocument(); });
            empty.append(open);
          }
          list.append(empty);
        }
        const next = el("div", { "data-library-source": kind, class: "ms-study-home-library" }, [
          el("h4", { text: `${title}（${inFolders ? tree.totalFiles : matches.length}）` }), list,
        ]);
        const scrollTop = group.list.scrollTop;
        group.node.replaceWith(next);
        list.scrollTop = scrollTop;
        group.node = next;
        group.list = list;
      }
      folderView.setAttribute("aria-pressed", String(inFolders));
      flatView.setAttribute("aria-pressed", String(!inFolders));
      const allCollapsed = folderKeys.every(key => collapsed.has(key));
      fold.hidden = folderKeys.length === 0;
      fold.textContent = allCollapsed ? "全部展开" : "全部折叠";
      fold.onclick = () => {
        for (const key of folderKeys) {
          if (allCollapsed) collapsed.delete(key);
          else collapsed.add(key);
        }
        render();
      };
    };
    search.addEventListener("input", () => {
      const query = search.value.trim();
      if (query === this.homeLibraryQuery) return;
      this.homeLibraryQuery = query;
      searchCollapsed.clear();
      render();
    });
    for (const [button, mode] of [[folderView, "folder"], [flatView, "flat"]] as const) {
      button.addEventListener("click", () => {
        if (button.getAttribute("aria-pressed") === "true") return;
        store.settings.studyHomeLibraryView = mode;
        store.save("workspaceMeta");
        render();
      });
    }
    render();
  }
  private openStudyMenu(): void {
    const homeScreen=!!this.popup?.classList.contains("ms-study-home-screen");
    const pane=this.popover("学习集");
    pane.classList.add("ms-study-home");
    if(homeScreen)pane.classList.add("ms-study-home-screen");
    const store=this.plugin.store;
    const sections=el("div",{class:"ms-study-home-sections"});pane.append(sections);
    const section=(label:string)=>{const node=el("section",{"data-home-section":label,"aria-label":label,class:"ms-study-home-section"});node.append(el("h3",{text:label}));sections.append(node);return node;};
    const study=section("学习集"),review=section("卡组"),library=section("资料库");
    const group=(label:string)=>{const node=el("div",{"data-home-group":label});node.append(el("h4",{text:label}));study.append(node);return node;};
    const pinned=group("置顶学习集"),all=group("全部学习集");
    const filter=el("select",{class:"ms-select ms-study-home-filter","aria-label":"筛选学习集分类"}) as HTMLSelectElement;
    filter.append(el("option",{value:"",text:"全部分类"}));
    for(const category of [...new Set(store.studySets.map(set=>set.category?.trim()).filter((value):value is string=>!!value))].sort((a,b)=>a.localeCompare(b,"zh-CN")))filter.append(el("option",{value:category,text:category}));
    filter.value=store.settings.studyHomeCategory??"";
    filter.addEventListener("change",()=>{store.settings.studyHomeCategory=filter.value;store.save();this.openStudyMenu();});all.append(filter);
    const sorting=el("select",{class:"ms-select ms-study-home-filter","aria-label":"学习集排序"}) as HTMLSelectElement;
    sorting.append(el("option",{value:"recent",text:"最近创建"}),el("option",{value:"name",text:"名称"}));sorting.value=store.settings.studyHomeSort??"recent";
    sorting.addEventListener("change",()=>{store.settings.studyHomeSort=sorting.value==="name"?"name":"recent";store.save();this.openStudyMenu();});all.append(sorting);
    const matches=(set:typeof store.studySets[number])=>(!store.settings.studyHomeCategory||set.category===store.settings.studyHomeCategory)&&(!this.homeSearchQuery||set.name.toLocaleLowerCase("zh-CN").includes(this.homeSearchQuery.toLocaleLowerCase("zh-CN")));
    const sorted=[...store.studySets].sort((a,b)=>store.settings.studyHomeSort==="name"?a.name.localeCompare(b.name,"zh-CN"):b.createdAt.localeCompare(a.createdAt));
    const drawSet=(set:typeof store.studySets[number],target:HTMLElement)=>{
      const isActiveSet=set.id===store.activeStudySetId;
      const card=el("article",{class:"ms-study-home-card"+(isActiveSet?" is-active":""),"data-study-cover":set.id});
      card.addEventListener("dragover",event=>{if(event.dataTransfer?.types.includes(studyDocumentDragType)){event.preventDefault();event.dataTransfer.dropEffect="copy";}});
      card.addEventListener("drop",event=>{
        if(!event.dataTransfer?.types.includes(studyDocumentDragType))return;
        event.preventDefault();event.stopPropagation();
        try {
          const payload=JSON.parse(event.dataTransfer.getData(studyDocumentDragType)) as {setId?:unknown;paths?:unknown};
          const source=store.studySets.find(item=>item.id===payload.setId);
          if(!source||!Array.isArray(payload.paths)||payload.paths.some(path=>typeof path!=="string"||!source.docPaths.includes(path)))throw new Error("拖动来源已变化，请重新选择文档。");
          void store.changeStudySetDocuments(set.id,payload.paths,{mode:"append"}).then(()=>{new Notice("文档已复用，源文件未复制。");this.openStudyMenu();}).catch(error=>new Notice("复用文档失败："+String(error),10000));
        } catch(error) {new Notice("复用文档失败："+String(error),10000);}
      });
      const cover=el("div",{class:"ms-study-home-cover"});
      const docCount=new Set(set.docPaths).size;
      const docs=el("div",{class:"ms-study-home-cover-doc","data-cover-documents":"true","data-document-count":String(docCount)});
      const docsHead=el("div",{class:"ms-study-home-cover-head"});
      const docsIcon=el("span",{class:"ms-study-home-cover-icon","aria-hidden":"true"});setNativeIcon(docsIcon,"file-text");
      docsHead.append(docsIcon,el("span",{text:"文档"}),el("strong",{text:String(docCount)}));
      docs.append(docsHead);
      if(set.docPaths[0])docs.append(el("span",{class:"ms-study-home-preview",text:set.docPaths[0].split('/').pop()??set.docPaths[0]}));
      const webCount=new Set(set.docPaths.filter(path=>!!store.documents.find(doc=>doc.path===path)?.sourceUrl)).size;
      const docChips=el("div",{class:"ms-study-home-cover-chips"});
      docChips.append(el("span",{class:"ms-study-home-chip","data-source-group":"local",text:`本地 ${docCount-webCount}`}),el("span",{class:"ms-study-home-chip","data-source-group":"web",text:`网页 ${webCount}`}));
      docs.append(docChips);
      const canvas=store.canvases.find(item=>item.studySetId===set.id&&item.kind!=="review");
      const map=el("div",{class:"ms-study-home-cover-map","data-cover-mindmap":"true"});
      const mapHead=el("div",{class:"ms-study-home-cover-head"});
      const mapIcon=el("span",{class:"ms-study-home-cover-icon","aria-hidden":"true"});setNativeIcon(mapIcon,"brain");
      mapHead.append(mapIcon,el("span",{text:"脑图"}));
      map.append(mapHead,el("strong",{text:canvas?.name??"暂无脑图"}));
      const canvasNodes=canvas?store.nodes.filter(node=>node.canvasId===canvas.id&&!node.hidden):[];
      const firstNode=canvasNodes[0];
      if(firstNode)map.append(el("span",{class:"ms-study-home-preview",text:firstNode.title}));
      const mapChips=el("div",{class:"ms-study-home-cover-chips"});
      mapChips.append(el("span",{class:"ms-study-home-chip",text:`节点 ${canvasNodes.length}`}));
      map.append(mapChips);
      cover.append(docs,map);card.append(cover);
      const itemGroup=el("div",{class:"ms-study-home-item",style:"grid-template-columns:minmax(0,1fr) 30px auto 30px"});
      const row=el("button",{class:"ms-native-menu-row"+(isActiveSet?" is-active":""),text:set.name});
      row.addEventListener("click",()=>{
        const current=store.canvases.find(canvas=>canvas.id===store.activeCanvasId&&canvas.studySetId===set.id&&canvas.kind!=="review");
        if(set.id!==store.activeStudySetId||!current)store.setActiveStudySet(set.id);
        this.dismissPopup();this.refresh(true);this.saveLayout();
      });itemGroup.append(row);
      const removeSet=(action?: "移除")=>confirmStudySetDeletion(store,set,()=>{this.dismissPopup();this.refresh(true);this.saveLayout();},action);
      row.addEventListener("contextmenu",event=>{event.preventDefault();event.stopPropagation();removeSet("移除");});
      const pin=el("button",{type:"button",class:"ms-study-home-pin"+(set.pinned?" is-pinned":""),"aria-label":`${set.pinned?"取消置顶":"置顶"}学习集：${set.name}`,"aria-pressed":String(!!set.pinned)}) as HTMLButtonElement;
      setNativeIcon(pin,"star");
      pin.addEventListener("click",()=>{store.updateStudySet(set.id,{pinned:!set.pinned});this.openStudyMenu();});itemGroup.append(pin);
      const members=el("button",{type:"button",class:"ms-study-home-members",draggable:"true","aria-label":`管理文档：${set.name}`,title:"点击管理文档；拖到其他学习集复用全部文档",text:"文档"});members.addEventListener("click",()=>{this.dismissPopup();editDocuments(this.plugin,set.id,()=>this.refresh(true),()=>this.importFiles(set.id));});
      members.addEventListener("dragstart",event=>{if(!event.dataTransfer||!set.docPaths.length){event.preventDefault();return;}event.dataTransfer.effectAllowed="copy";event.dataTransfer.setData(studyDocumentDragType,JSON.stringify({setId:set.id,paths:set.docPaths}));});itemGroup.append(members);
      const remove=el("button",{type:"button",class:"ms-study-home-pin","aria-label":`删除学习集：${set.name}`,title:"删除学习集"});
      setNativeIcon(remove,"trash-2");
      remove.addEventListener("click",()=>removeSet());
      itemGroup.append(remove);
      const metaRow=el("div",{class:"ms-study-home-meta-row"});
      const category=el("input",{type:"text",class:"ms-study-home-category","data-home-category-for":set.id,"aria-label":`学习集分类：${set.name}`,placeholder:"添加分类"}) as HTMLInputElement;category.value=set.category??"";
      category.addEventListener("change",()=>{const old=set.category;store.updateStudySet(set.id,{category:category.value.trim()||undefined});if(old&&store.settings.studyHomeCategory===old&&!store.studySets.some(item=>item.category===old)){store.settings.studyHomeCategory="";store.save();}this.openStudyMenu();});
      const stampText=this.formatHomeRelativeTime((set as {updatedAt?:string}).updatedAt??set.createdAt);
      metaRow.append(category);
      if(stampText)metaRow.append(el("span",{class:"ms-study-home-time",text:stampText}));
      itemGroup.append(metaRow);card.append(itemGroup);target.append(card);
    };
    const matchedSets=sorted.filter(matches);
    for(const set of matchedSets.filter(set=>set.pinned))drawSet(set,pinned);
    for(const set of matchedSets)drawSet(set,all);
    if(!matchedSets.length){
      const empty=el("div",{class:"ms-study-home-empty"});
      const emptyIcon=el("span",{class:"ms-study-home-empty-icon","aria-hidden":"true"});setNativeIcon(emptyIcon,"folder-open");
      const emptyText=el("p",{class:"ms-study-home-empty-text",text:store.studySets.length?"没有匹配当前筛选条件的学习集":"还没有学习集，创建一个开始阅读与整理"});
      const emptyBtn=el("button",{type:"button",class:"ms-study-home-empty-action is-primary",text:"新建学习集"});
      emptyBtn.addEventListener("click",()=>this.openNewStudySet());
      empty.append(emptyIcon,emptyText,emptyBtn);
      all.append(empty);
    }

    // 复习卡组区：今日待复习强调卡 + 卡组列表网格
    const activeStudySet=store.studySets.find(set=>set.id===store.activeStudySetId);
    const due=store.reviewDeckForStudySet();const count=due?store.reviewDeckSummary(due.id).due:0;
    const reviewHero=el("div",{class:"ms-study-home-review-hero","data-home-deck-summary":"true"});
    const reviewHeroInfo=el("div",{class:"ms-study-home-review-info"});
    reviewHeroInfo.append(
      el("span",{class:"ms-study-home-review-eyebrow",text:activeStudySet?`${activeStudySet.name} · 今日待复习`:"当前学习集 · 今日待复习"}),
      el("div",{class:"ms-study-home-review-metric"})
    );
    const metricEl=reviewHeroInfo.lastElementChild!;
    metricEl.append(el("strong",{class:"ms-study-home-review-count",text:String(count)}),el("span",{class:"ms-study-home-review-unit",text:"张待复习卡片"}));
    const reviewHeroActions=el("div",{class:"ms-study-home-review-actions"});
    const reviewButton=el("button",{type:"button",class:"ms-study-home-review-cta","aria-label":"打开今日复习"});
    const reviewIcon=el("span",{class:"ms-study-home-btn-icon","aria-hidden":"true"});setNativeIcon(reviewIcon,"play");
    reviewButton.append(reviewIcon,el("span",{text:count>0?"开始复习":"进入复习"}));
    reviewButton.addEventListener("click",()=>{this.dismissPopup();this.selectAuxiliary("review");});
    const decks=el("button",{type:"button",class:"ms-study-home-review-secondary",text:`管理卡组（${store.reviewDecks.length}）`,"aria-label":"管理首页卡组"});
    decks.addEventListener("click",()=>{this.dismissPopup();openReviewDecks(this.plugin);});
    reviewHeroActions.append(reviewButton,decks);
    reviewHero.append(reviewHeroInfo,reviewHeroActions);
    review.append(reviewHero);

    const deckListWrap=el("div",{class:"ms-study-home-deck-list-wrap"});
    deckListWrap.append(el("h4",{text:`全部复习卡组（${store.reviewDecks.length}）`}));
    const deckList=el("div",{class:"ms-study-home-deck-list","data-home-deck-list":"true"});
    for(const deck of store.reviewDecks){
      const dueCount=store.reviewDeckSummary(deck.id).due;
      const row=el("div",{style:"display:flex;gap:6px;align-items:center"});
      const entry=el("button",{type:"button",class:"ms-study-home-deck-item",style:"flex:1;min-width:0","aria-label":`打开卡组：${deck.name}`});
      const deckIcon=el("span",{class:"ms-study-home-deck-icon","aria-hidden":"true"});setNativeIcon(deckIcon,"layers");
      const deckName=el("span",{class:"ms-study-home-deck-name",text:deck.name});
      const deckBadge=el("span",{class:"ms-study-home-deck-badge"+(dueCount>0?" has-due":""),text:dueCount>0?`待复习 ${dueCount}`:"已清空"});
      entry.append(deckIcon,deckName,deckBadge);
      const openDeck=()=>{this.dismissPopup();void openReviewDeckBrowser(this.plugin,deck.id);};
      const removeDeck=()=>openConfirm("删除复习卡组",`删除复习卡组「${deck.name}」？源卡片会保留，待复习队列将随卡组移除。可撤销。`,()=>{
        if(store.deleteReviewDeck(deck.id))this.openStudyMenu();
      },"删除卡组");
      entry.addEventListener("click",openDeck);
      entry.addEventListener("contextmenu",event=>{
        event.preventDefault();event.stopPropagation();
        const menu=new Menu();
        menu.addItem(item=>item.setTitle("打开卡组").onClick(openDeck));
        menu.addItem(item=>item.setTitle("删除卡组…").setIcon("trash-2").onClick(removeDeck));
        menu.showAtMouseEvent(event);
      });
      const remove=el("button",{type:"button",class:"ms-study-home-pin",style:"flex:none","aria-label":`删除卡组：${deck.name}`,title:"删除卡组"});
      setNativeIcon(remove,"trash-2");
      remove.addEventListener("click",removeDeck);
      row.append(entry,remove);
      deckList.append(row);
    }
    if(!store.reviewDecks.length){
      const emptyDecks=el("div",{class:"ms-study-home-empty is-compact"});
      const emptyDeckIcon=el("span",{class:"ms-study-home-empty-icon","aria-hidden":"true"});setNativeIcon(emptyDeckIcon,"layers");
      emptyDecks.append(emptyDeckIcon,el("p",{class:"ms-study-home-empty-text",text:"暂无复习卡组，摘录卡片后可自动加入复习队列"}));
      deckList.append(emptyDecks);
    }
    deckListWrap.append(deckList);
    review.append(deckListWrap);

    this.mountHomeLibrary(library);

    const quickAction=(iconName:string,label:string,onClick:()=>void,ariaLabel?:string)=>{
      const btn=el("button",{type:"button",class:"ms-native-menu-row ms-study-home-quick-action",...(ariaLabel?{"aria-label":ariaLabel}:{})});
      const iconEl=el("span",{class:"ms-study-home-btn-icon","aria-hidden":"true"});setNativeIcon(iconEl,iconName);
      btn.append(iconEl,el("span",{text:label}));
      btn.addEventListener("click",onClick);
      return btn;
    };
    const create=quickAction("plus","新建学习集",()=>this.openNewStudySet(),"＋ 新建学习集");
    const open=quickAction("folder-open","打开文档…",()=>{this.dismissPopup();this.chooseDocument();});
    const notebook=quickAction("file-plus","新建空白笔记本…",()=>{this.dismissPopup();openNewNotebook(this.plugin);});
    const createOptions=el("div",{class:"ms-study-home-create-options"});
    createOptions.append(create,open,notebook);pane.append(createOptions);
    const sourceUrl=store.documents.find(doc=>doc.path===this.state.activePath)?.sourceUrl;
    if(sourceUrl){
      const source=el("button",{class:"ms-native-menu-row",text:"打开来源网页","aria-label":"打开来源网页"});
      source.addEventListener("click",()=>{this.dismissPopup();this.selectAuxiliary("research");this.research?.navigate(sourceUrl);this.saveLayout();});pane.append(source);
    }
    const reader=this.reader;
    if(reader instanceof ReaderView&&reader.getPdfExportPageEdits()){
      const path=reader.getFilePath(),exportDocument=el("button",{class:"ms-native-menu-row",text:"导出文档…","aria-label":"Export Document"});
      exportDocument.addEventListener("click",()=>{this.dismissPopup();if(this.reader===reader&&reader.getFilePath()===path)reader.openPdfExport();});pane.append(exportDocument);
    }
    if(homeScreen)this.enhanceStudyHome(pane);
  }
  private openNewStudySet(): void {
    this.dismissPopup();
    const paths=this.state.tabs.map(tab=>tab.path),{modal,close}=createModal("新建学习集");
    modal.setAttribute("role","dialog");modal.setAttribute("aria-label","新建学习集");
    const form=el("form",{class:"ms-workspace-new-study"});
    const name=el("input",{type:"text","aria-label":"学习集名称",placeholder:"学习集名称"});
    const include=el("input",{type:"checkbox","aria-label":"包含当前打开的文档"});include.disabled=!paths.length;
    const choice=el("label",{class:"ms-workspace-study-choice"});choice.append(include,el("span",{text:`包含当前打开的 ${paths.length} 份文档`}));
    const cancel=el("button",{type:"button",class:"ms-btn",text:"取消"});cancel.addEventListener("click",close);
    const submit=el("button",{type:"submit",class:"ms-btn primary",text:"创建学习集"});
    const actions=el("div",{class:"ms-modal-actions"});actions.append(cancel,submit);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(!name.value.trim()){name.setAttribute("aria-invalid","true");name.focus();return;}
      this.plugin.store.createStudySet(name.value.trim(),include.checked?paths:[]);
      close();this.refresh(true);this.saveLayout();
    });
    name.addEventListener("input",()=>name.removeAttribute("aria-invalid"));
    form.append(name,choice,el("p",{class:"ms-muted",text:"默认创建空学习集。当前阅读标签仍可使用，勾选后会将这些文档加入新学习集。"}),actions);
    modal.append(form);name.focus();
  }
  private useReaderTool(mode:string): void {
    if(!this.reader){this.chooseDocument();return;}
    if(this.reader instanceof ReaderView)this.reader.setContinuousExcerptPen(mode);
    this.reader.setBlockSelectionMode(false);
    const controls=this.reader.getReaderToolbar();
    if (this.reader instanceof ReaderView) this.reader.stopExtend();
    if(mode==="text"||mode==="hand"||mode==="extend") {
      this.reader.setHandwritingMode("off");
      this.reader.setRegionMode(false);
      for(const active of controls.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]'))
        if(/手写画笔|手写橡皮|手写套索|区域摘录/.test(active.getAttribute("aria-label")??""))active.click();
    } else if(mode==="pen") {this.reader.setRegionMode(false);this.reader.setHandwritingMode(this.reader.getHandwritingMode()==="pen"?"off":"pen");mode=this.readerCaptureTool(this.reader);}
    else if(mode==="region") {this.reader.setRegionMode(true);mode=this.readerCaptureTool(this.reader);}
    if (mode === "extend") { if (!(this.reader instanceof ReaderView) || !this.reader.getPdfPageEdits()) { new Notice("请先打开 PDF 后添加留白"); return; } this.reader.beginExtend(); }
    this.readerTool=mode;this.syncAutomaticTextExcerpt();this.drawToolbar();
  }
  private readerAction(label:string): void {
    if(!this.reader){this.chooseDocument();return;}
    if (label === "文字批注" && this.state.cleanView && this.isHandwritingTool()) {
      const mode = this.reader.getHandwritingMode();
      if (mode !== "off") this.inlineEditRestoreHandwritingMode = mode;
    }
    const control=[...this.reader.getReaderToolbar().querySelectorAll<HTMLButtonElement>("button")].find(button=>button.getAttribute("aria-label")===label||button.title===label);
    if(control&&!control.disabled)control.click();
  }
  private openSpeechControls(): void {
    this.closeSpeechDialog?.();
    const reader=this.reader,control=reader?.getReaderToolbar().querySelector<HTMLElement>('.ms-speech-controls');
    if(!reader||!control){new Notice("当前文档不支持朗读");return;}
    const anchor=control.ownerDocument.createComment("speech toolbar location");control.before(anchor);
    const {modal,close}=createModal("Speech",()=>{
      control.querySelector<HTMLButtonElement>('[aria-label="停止朗读"]')?.click();
      if(anchor.parentNode)anchor.replaceWith(control);else control.remove();
      this.closeSpeechDialog=null;
    },this.root.ownerDocument);
    this.closeSpeechDialog=close;modal.setAttribute("role","dialog");modal.setAttribute("aria-label","文档朗读");
    control.style.flexWrap="wrap";
    const dismiss=el("button",{text:"关闭","aria-label":"关闭朗读"});dismiss.addEventListener("click",close);modal.append(control,dismiss);
  }
  private openReaderSearch(): void {
    if(!this.reader){this.chooseDocument();return;}
    if(this.reader instanceof ReaderView){this.reader.openSearch();return;}
    this.openReaderTools("search");
  }
  private openReaderTools(kind:"all"|"annotation"|"document"|"search"="all"): void {
    if(!this.reader){this.chooseDocument();return;}
    const pane=this.popover(kind==="annotation"?"Excerpt & Handwriting":kind==="search"?"Search":"Document");
    const list=el("div",{class:"ms-native-reader-actions"});pane.append(list);
    const source=this.reader.getReaderToolbar();
    for(const control of source.querySelectorAll<HTMLButtonElement|HTMLSelectElement|HTMLInputElement>("button,select,input")){
      const name=control.getAttribute("aria-label")||control.title||control.textContent?.trim()||"";if(!name)continue;
      const isAnnotation=/手写|标注|摘录|笔记本|图层|纸张|朗读|语音/.test(name),isSearch=/查找|搜索|结果/.test(name);
      if(kind==="annotation"&&!isAnnotation||kind==="document"&&(isAnnotation||isSearch)||kind==="search"&&!isSearch)continue;
      if(control instanceof HTMLButtonElement){
        const button=el("button",{class:"ms-native-menu-row",text:name,"aria-label":name});button.disabled=control.disabled;
        if(control.classList.contains("ms-swatch")){button.classList.add("ms-native-color-choice");button.style.setProperty("--swatch",control.style.background);}
        button.addEventListener("click",()=>{control.click();this.dismissPopup();});list.append(button);
      }else{
        const label=el("label",{class:"ms-native-control-row",text:name});const input=control.cloneNode(true) as HTMLSelectElement|HTMLInputElement;input.value=control.value;
        for(const event of ["input","change"])input.addEventListener(event,()=>{control.value=input.value;control.dispatchEvent(new Event(event,{bubbles:true}));});label.append(input);list.append(label);
      }
    }
    if(kind==="annotation"){
      const settings=el("button",{class:"ms-native-menu-row",text:"手写设置…","aria-label":"手写设置"});settings.addEventListener("click",()=>{this.dismissPopup();this.reader?.openHandwritingSettings();});list.append(settings);
    }
    if(!list.childElementCount)list.append(el("p",{class:"ms-muted",text:"此类文档没有可用的相关工具。"}));
  }
  private readerLayersButton(): HTMLElement {
    const button=this.toolbarButton("layers","文档笔记本",()=>this.reader?.openDocumentNotebooks());button.classList.add("ms-native-reader-layers");return button;
  }
  private cycleLinkMode(): void {
    if (!this.state.reader || !this.state.mindmap) return;
    const modes: LinkMode[] = ["both", "document", "mindmap", "off"];
    this.state.linkMode = modes[(modes.indexOf(this.state.linkMode) + 1) % modes.length];
    this.renderer?.clearTemporaryReveal();
    this.layoutChanged();
    new Notice(this.linkModeLabel(), 1200);
  }
  private linkModeLabel(): string {
    return {both:"Two-way Sync", document:"Doc → Mind Map", mindmap:"Mind Map → Doc", off:"Sync Off"}[this.state.linkMode];
  }
  private drawTabs(): void {
    if (!this.tabBar) return;
    let visible = this.state.tabs.slice(0, this.state.tabLimit);
    const current = this.state.tabs.find(tab => tab.path === this.state.activePath);
    if (current && !visible.includes(current)) visible = [...visible.slice(0, Math.max(0,this.state.tabLimit - 1)),current];
    const set = this.plugin.store.studySets.find(item => item.id === this.plugin.store.activeStudySetId);
    const activeAttachments = set?.documentAttachments?.[this.state.activePath ?? ""] ?? [];
    const tabSig = JSON.stringify([
      visible.map(t => t.path),
      this.state.activePath ?? "",
      set?.id ?? "",
      activeAttachments.map(p => [p, this.app.vault.getAbstractFileByPath(p) instanceof TFile]),
      this.root.classList.contains("has-scene-header"),
    ]);
    if (this.tabBar.dataset.tabSig === tabSig && this.tabBar.childElementCount > 0) {
      this.revealActiveTab();
      return;
    }
    this.tabBar.dataset.tabSig = tabSig;
    this.tabBar.replaceChildren();
    const tabIcon=(icon:string,label:string,callback:()=>void)=>{const b=this.toolbarButton(icon,label,callback);b.classList.add("clickable-icon");return b;};
    this.tabBar.append(tabIcon("panel-left", "选择文档与笔记本", () => this.toggleLibrary()));
    const strip = el("div", { class: "ms-workspace-tab-strip", role: "presentation" });
    this.tabBar.append(strip);
    for (const tab of visible) {
      const item = el("div", { class: "ms-workspace-tab" + (tab.path === this.state.activePath ? " is-active" : ""), draggable: "true", "data-path": tab.path });
      const open = el("button", { type: "button", class: "clickable-icon", role: "tab", "aria-selected": String(tab.path === this.state.activePath), title: tab.path, text: (tab.path.split("/").pop() ?? tab.path).replace(/\.[^.]+$/, "") });
      open.addEventListener("click", () => this.openPath(tab.path));
      const close = tabIcon("x", "关闭文档标签：" + (tab.path.split("/").pop() ?? ""), () => { void this.closeTab(tab.path); });
      item.append(open, close);
      const relation = tabIcon("chevron-down", "文档附件：" + tab.path, () => {
        const store = this.plugin.store, set = store.studySets.find(s => s.id === store.activeStudySetId);
        if (!set) { new Notice("请先选择学习集"); return; }
        const menu = new Menu();
        const parents = Object.entries(set.documentAttachments ?? {}).filter(([, paths]) => paths.includes(tab.path));
        for (const [parent] of parents) menu.addItem(entry => entry.setTitle("从 " + parent + " 取下附件").onClick(() => {
          const links = { ...(set.documentAttachments ?? {}) }; links[parent] = (links[parent] ?? []).filter(path => path !== tab.path); if (!links[parent].length) delete links[parent]; store.updateStudySet(set.id, { documentAttachments: links }); this.drawTabs();
        }));
        for (const parent of set.docPaths.filter(path => path !== tab.path && !parents.some(([existing]) => existing === path))) menu.addItem(entry => entry.setTitle("夹到 " + parent).onClick(() => {
          const links = { ...(set.documentAttachments ?? {}) }; for (const key of Object.keys(links)) { links[key] = links[key].filter(path => path !== tab.path); if (!links[key].length) delete links[key]; } links[parent] = [...(links[parent] ?? []), tab.path]; store.updateStudySet(set.id, { documentAttachments: links }); this.drawTabs();
        }));
        const bounds = relation.getBoundingClientRect();
        menu.showAtPosition({ x: bounds.left, y: bounds.bottom });
      });
      item.append(relation);
      item.addEventListener("dragstart", event => { event.dataTransfer?.setData("application/x-marginstudy-tab",tab.path); });
      item.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("application/x-marginstudy-tab")) event.preventDefault(); });
      item.addEventListener("drop", event => {
        const from = event.dataTransfer?.getData("application/x-marginstudy-tab"); if (!from || from === tab.path) return;
        event.preventDefault(); const old = this.state.tabs.findIndex(item => item.path === from), target = this.state.tabs.indexOf(tab);
        if (old < 0 || target < 0) return; this.state.tabs.splice(target,0,this.state.tabs.splice(old,1)[0]); this.drawTabs(); this.saveLayout();
      }); strip.append(item);
    }
    for (const path of activeAttachments) {
      const attachment = tabIcon("paperclip", "附件：" + path, () => { void this.openPath(path); });
      const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) attachment.setAttribute("disabled", "");
      this.tabBar.append(attachment);
    }
    this.tabBar.append(tabIcon("library", "书脊：滚动与检索文档", () => this.openDocumentSpine()), tabIcon("chevrons-up-down", "管理文档标签", () => this.manageTabs()), tabIcon("plus", "打开或添加文档", () => this.chooseDocument()));
    this.drawReaderAttachmentCapsule();
    this.revealActiveTab();
  }
  private drawReaderAttachmentCapsule():void {
    const existing=this.readerPane?.querySelector<HTMLButtonElement>(".ms-workspace-attachment-capsule");existing?.remove();
    if(!this.readerPane||!this.root.classList.contains("has-scene-header"))return;
    const set=this.plugin.store.studySets.find(item=>item.id===this.plugin.store.activeStudySetId),paths=set?.documentAttachments?.[this.state.activePath??""]??[];
    if(!paths.length)return;
    const path=paths[0],button=this.toolbarButton("paperclip","附件 · "+(path.split("/").pop()??path),()=>{void this.openPath(path);});
    button.classList.add("ms-workspace-attachment-capsule");button.title=path;this.readerPane.append(button);
  }
  private revealActiveTab(): void {
    const strip = this.tabBar?.querySelector<HTMLElement>(".ms-workspace-tab-strip");
    const active = strip?.querySelector<HTMLElement>(".ms-workspace-tab.is-active");
    if (!strip || !active || strip.clientWidth <= 0) return;
    const viewport = strip.getBoundingClientRect(), tab = active.getBoundingClientRect();
    if (tab.left < viewport.left || tab.width > viewport.width) strip.scrollLeft += tab.left - viewport.left;
    else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right;
  }
  private async closeTab(path: string): Promise<void> {
    await this.openChain.catch(() => {}); this.captureReader();
    const index = this.state.tabs.findIndex(tab => tab.path === path); if (index < 0) return;
    this.state.tabs.splice(index,1);
    if (path === this.state.activePath) {
      await this.releaseReader(); this.state.activePath = undefined;
      const next = this.state.tabs[Math.min(index,this.state.tabs.length-1)];
      if (next) await this.openPath(next.path); else this.showEmptyReader();
    }
    this.drawTabs(); this.drawLibrary(); this.saveLayout();
  }
  private async openPath(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice("文档不存在：" + path); return; }
    try { await this.openFile(file); } catch(error) { new Notice("打开文档失败：" + String(error)); }
  }
  private documents(): TFile[] {
    const set = this.plugin.store.studySets.find(set => set.id === this.plugin.store.activeStudySetId);
    const paths = set?.docPaths ?? this.plugin.store.documents.map(doc => doc.path);
    return paths.map(path => this.app.vault.getAbstractFileByPath(path)).filter((file): file is TFile => file instanceof TFile && supported(file));
  }
  private drawLibrary(): void {
    if (!this.libraryList) return; this.libraryList.replaceChildren();
    const store=this.plugin.store,set=store.studySets.find(item=>item.id===store.activeStudySetId);
    const current=el("button",{type:"button",class:"ms-workspace-study-name",text:set?.name??"选择学习集","aria-label":set?`当前学习集：${set.name}`:"选择学习集"});
    current.addEventListener("click",()=>this.openStudyMenu());this.libraryList.append(current);
    if(set){
      const maps=el("div",{class:"ms-workspace-library-group"});
      maps.append(el("strong",{text:"脑图"}),this.toolbarButton("plus","新建脑图",()=>openTextModal({title:"新建脑图",initial:"新脑图",onOk:name=>{
        if(!name.trim()||!store.studySets.some(item=>item.id===set.id))return;
        store.setActiveCanvas(store.createCanvas(set.id,name.trim()).id);this.refresh(true);this.saveLayout();
      }})));this.libraryList.append(maps);
      for(const canvas of store.canvases.filter(item=>item.studySetId===set.id&&item.kind!=="review")){
        const row=el("button",{type:"button",class:"ms-workspace-canvas","aria-label":`打开脑图：${canvas.name}`,"aria-current":String(canvas.id===store.activeCanvasId)});
        row.append(el("span",{class:"ms-workspace-file-name",text:canvas.name}));
        row.addEventListener("click",()=>{if(store.activeCanvasId!==canvas.id)store.setActiveCanvas(canvas.id);this.refresh(true);this.saveLayout();});
        row.addEventListener("contextmenu",event=>{
          event.preventDefault();event.stopPropagation();
          const menu=new Menu();
          menu.addItem(item=>item.setTitle("重命名脑图…").onClick(()=>openTextModal({title:"重命名脑图",initial:canvas.name,onOk:name=>{
            if(!name.trim())return;
            store.updateCanvas(canvas.id,{name:name.trim()});
            this.refresh(true);
          }})));
          menu.addItem(item=>item.setTitle("删除脑图…").setIcon("trash-2").onClick(()=>confirmCanvasDeletion(store,canvas,()=>{
            this.refresh(true);this.saveLayout();
          })));
          menu.showAtMouseEvent(event);
        });
        this.libraryList.append(row);
      }
    }
    const documents=el("div",{class:"ms-workspace-library-group"});
    documents.append(el("strong",{text:"文档"}),this.toolbarButton("plus","添加学习集文档",()=>this.chooseDocument()));this.libraryList.append(documents);
    const files = this.documents().filter(file => file.path.toLocaleLowerCase().includes(this.libraryQuery.toLocaleLowerCase()));
    for (const file of files) {
      const row = el("button", { class: "ms-workspace-document" + (file.path === this.state.activePath ? " is-active" : ""), title: file.path });
      const icon = el("span", { class: "ms-workspace-file-icon", text: file.extension.toUpperCase() });
      const text = el("span", { class: "ms-workspace-file-name", text: file.basename });
      row.append(icon,text); row.addEventListener("click", () => { void this.openPath(file.path); });
      row.addEventListener("contextmenu", event => {
        event.preventDefault(); const menu = new Menu();
        menu.addItem(item => item.setTitle("在文档标签中打开").onClick(() => { void this.openPath(file.path); }));
        const set = this.plugin.store.studySets.find(set => set.id === this.plugin.store.activeStudySetId);
        if (set) menu.addItem(item => item.setTitle("从此学习集移除文档").onClick(() => {
          this.plugin.store.updateStudySet(set.id,{docPaths:set.docPaths.filter(path => path !== file.path)}); this.refresh(true);
        }));
        menu.showAtMouseEvent(event);
      }); this.libraryList.append(row);
    }
    if (!files.length) this.libraryList.append(el("p", { class: "ms-workspace-library-empty", text: this.libraryQuery ? "没有匹配的文档" : "点击 + 添加学习资料" }));
  }
  private chooseDocument(): void {
    const set = this.plugin.store.studySets.find(candidate => candidate.id === this.plugin.store.activeStudySetId);
    if (set) { editDocuments(this.plugin, set.id, () => this.refresh(true), () => this.importFiles(set.id)); return; }
    const {modal,close} = createModal("添加学习文档");
    const query = el("input", { type: "search", class: "ms-search", placeholder: "按名称查找库内文档", "aria-label": "按名称查找库内文档" });
    const list = el("div", { class: "ms-workspace-file-picker" });
    const draw = () => {
      list.replaceChildren();
      const files = this.app.vault.getFiles().filter(supported).filter(file => file.path.toLocaleLowerCase().includes(query.value.toLocaleLowerCase()));
      for (const file of files) {
        const button = el("button", { class: "ms-workspace-picker-row", text: file.path });
        button.addEventListener("click", () => { void this.plugin.store.changeStudySetDocuments(undefined,[file.path]).then(()=>{close();return this.openPath(file.path);}).catch(error=>new Notice("添加文档失败："+String(error),10000)); }); list.append(button);
      }
      if (!files.length) list.append(el("p", { text: "没有找到文档，可从电脑导入。" }));
    };
    const load = el("button", { class: "ms-btn", text: "从电脑导入文档" }); load.addEventListener("click", () => { close(); this.importFiles(); });
    query.addEventListener("input",draw); modal.append(query,list,load); draw(); query.focus();
  }
  private importFiles(studySetId: string | null = this.plugin.store.activeStudySetId ?? null): void {
    openLocalDocumentPicker(this.root.ownerDocument, files => { void this.importFileList(files, studySetId); });
  }
  private async importFileList(files: File[], setId: string | null = this.plugin.store.activeStudySetId ?? null): Promise<void> {
    const run = async (conflict: ImportConflictPolicy) => {
      try {
        const imported = await importLocalDocuments(this.plugin, files, { studySetId: setId, conflict });
        this.refresh(true); const latest = imported[imported.length - 1];
        if (latest && setId === (this.plugin.store.activeStudySetId ?? null)) try { await this.openFile(latest); } catch (error) { new Notice("文档已导入，但打开失败：" + String(error), 10000); }
        else if (latest) new Notice("文档已导入目标学习集。");
      } catch(error) { noticeDocumentImportFailure(error); }
    };
    const {modal,close}=createModal("导入文档 · 同名处理");
    modal.append(el("p",{text:`将导入 ${files.length} 份文档。目标已有同名文件时请选择处理方式；不会覆盖原文件。`}));
    const actions=el("div",{class:"ms-modal-actions"});
    for(const [label,policy] of [["拒绝覆盖","reject"],["复用既有文件","reuse"],["重命名新文件","rename"]] as const){const button=el("button",{class:"ms-btn",text:label});button.addEventListener("click",()=>{close();void run(policy);});actions.append(button);}
    const cancel=el("button",{class:"ms-btn",text:"取消"});cancel.addEventListener("click",close);actions.append(cancel);modal.append(actions);
  }
  private drawAuxiliary(): void {
    const { plugin, auxiliary } = this;
    const kind=this.activeAuxiliary;
    if(kind==="cards"&&this.auxiliaryKind===kind&&this.board){this.board.render();return;}
    if(kind==="research"&&this.auxiliaryKind===kind&&this.research)return;
    if(kind==="ai"&&this.auxiliaryKind===kind&&this.ai)return;
    if(this.research){this.state.researchUrl=this.research.currentUrl();this.state.researchSession=this.research.session();}
    this.research?.dispose();this.research=null;this.ai?.suspend();
    this.board?.dispose();this.board=null;auxiliary.replaceChildren();this.auxiliaryKind=kind;
    if(kind!=="review"){this.reviewSelecting=false;this.reviewSelectedIds.clear();}
    if(kind==="none")return;
    const close=()=>this.selectAuxiliary("none");
    if(kind==="research"){this.research=mountResearchBrowser(auxiliary,plugin,{initialUrl:this.state.researchUrl,session:this.state.researchSession,onSessionChanged:session=>{this.state.researchSession=session;this.state.researchUrl=session.entries[session.index];this.saveLayout();},selection:this.selection??undefined,selectionRoot:this.root,onClose:close,onNewWindow:url=>{void plugin.openResearchBrowser(url,true);},onPdfSaved:file=>{this.refresh(true);void this.openFile(file);}});return;}
    if(kind==="ai"){
      if(this.ai)this.ai.resume(auxiliary);
      else this.ai=mountAiPanel(auxiliary,plugin,{context:this.selectedContext(),getContext:()=>this.selectedContext(),getSelectedNodeId:()=>this.renderer?.selectedViewNode()?.id,onClose:close,onExternalView:()=>{if(this.focusedStage)this.toggleFocus();},onSaved:()=>this.refresh(true)});
      return;
    }
    if(kind==="cards"){
      this.board=new CardBoardRenderer(plugin,{nativeChrome:true,onChange:()=>this.refresh(true),onSelect:id=>{this.renderer?.revealCard(id);if(this.state.linkMode==="both"||this.state.linkMode==="mindmap"){const card=plugin.store.getCard(id);if(card)jumpToCardSource(plugin,card);}},onCreateMindmap:()=>this.refresh(true)});
      this.board.mount(auxiliary);const closeCards=this.toolbarButton("x","关闭卡片面板",close);closeCards.style.cssText="position:absolute;top:8px;right:8px;z-index:10;width:36px;height:36px;padding:5px!important;background:var(--background-primary,#fff)";auxiliary.style.position="relative";auxiliary.append(closeCards);return;
    }
    const store=plugin.store, selected=store.reviewDeckForStudySet()?.id??(!store.activeStudySetId?store.activeReviewDeckId:undefined);
    const deck=store.getReviewDeck(selected??"");
    if (deck?.id !== this.reviewSelectionDeck) {
      this.reviewSelectionDeck = deck?.id;
      this.deckQuery = "";
      this.reviewSelectedIds.clear();
      this.reviewSelecting = false;
    }
    const head=el("header",{class:"ms-native-deck-head"});
    const play=this.toolbarButton("play","浏览复习卡组",()=>{if(deck)openReviewDeckBrowser(plugin,deck.id,{presentation:"browse"});});play.disabled=!deck;
    const choose=el("button",{class:"ms-native-deck-name",text:(deck?.name??"Select Review Card Deck")+" ▾","aria-label":"选择复习卡组"});choose.addEventListener("click",()=>openReviewDecks(plugin));
    head.append(play,choose,this.toolbarButton("x","关闭复习面板",()=>this.selectAuxiliary("none")));auxiliary.append(head);
    const controls=el("div",{class:"ms-native-deck-controls"});
    const sort=el("button",{class:"ms-native-quiet",text:"排序","aria-label":"复习卡片排序"});sort.addEventListener("click",()=>{this.deckFilter=!this.deckFilter;this.drawAuxiliary();});
    const count=deck?store.reviewDeckSummary(deck.id).due:0;
    const filter=this.toolbarButton("filter",`筛选到期复习卡片（${count}）`,()=>{this.deckFilter=!this.deckFilter;this.drawAuxiliary();},this.deckFilter);filter.prepend(el("span",{text:`(${count})`}));
    controls.append(sort,el("span",{class:"ms-workspace-spacer"}),filter);auxiliary.append(controls);
    if(this.deckFilter){const query=el("input",{type:"search",class:"ms-search ms-native-deck-search",placeholder:"搜索卡片","aria-label":"筛选复习卡片"});query.value=this.deckQuery;query.addEventListener("input",()=>{this.deckQuery=query.value;draw();});auxiliary.append(query);}
    const list = el("div", { class: "ms-native-deck-list" });
    auxiliary.append(list);
    const selectedIds = this.reviewSelectedIds;
    const batch = el("div", { class: "ms-board-actions", role: "toolbar", "aria-label": "复习卡片批量操作",
      style: "flex-wrap:wrap;max-height:40%;background:var(--ms-aux-card-surface,var(--background-primary))" });
    const status = el("span", { class: "ms-muted", role: "status" });
    const rows = new Map<string, HTMLElement>();
    const all = cardAction("全选", () => {
      for (const id of rows.keys()) selectedIds.add(id);
      syncSelection();
    });
    const clearSelection = cardAction("清空", () => { selectedIds.clear(); syncSelection(); });
    const start = cardAction("开始复习", () => {
      if (deck && selectedIds.size) void startReview(plugin, { deckId: deck.id, cardIds: [...selectedIds] });
    });
    const [pdf, word] = cardExportButtons(plugin, () => [...selectedIds].map(id => store.getCard(id))
      .filter((card): card is NonNullable<typeof card> => !!card && !card.hidden && !card.groupId), deck?.name ?? "复习卡组");
    batch.append(all, clearSelection, status, start, pdf, word);
    const footer = el("footer", { class: "ms-native-deck-footer" });
    const select = el("button", { class: "ms-native-quiet", "aria-label": "选择复习卡片" });
    select.disabled = !deck;
    const syncSelection = (changedId?: string) => {
      status.textContent = `已选 ${selectedIds.size} 张`;
      all.disabled = !rows.size;
      clearSelection.disabled = start.disabled = pdf.disabled = word.disabled = !selectedIds.size;
      const syncRow = (row: HTMLElement, id: string) => {
        const checked = selectedIds.has(id);
        row.classList.toggle("is-selected", checked);
        row.setAttribute("aria-selected", String(checked));
        row.style.outline = checked ? "2px dashed var(--interactive-accent, var(--ms-native-blue))" : "";
        const input = row.querySelector("input");
        if (input) input.checked = checked;
      };
      if (changedId && rows.has(changedId)) syncRow(rows.get(changedId)!, changedId);
      else rows.forEach(syncRow);
    };
    const draw = () => {
      rows.clear();
      list.replaceChildren();
      select.textContent = this.reviewSelecting ? "完成" : "选择";
      select.setAttribute("aria-pressed", String(this.reviewSelecting));
      select.classList.toggle("is-active", this.reviewSelecting);
      if (this.reviewSelecting) list.after(batch);
      else batch.remove();
      if (!deck) {
        const add = el("button", { class: "ms-native-add-deck", text: "＋ 添加复习卡组" });
        add.addEventListener("click", () => openReviewDecks(plugin));
        list.append(add);
        return;
      }
      const ids = new Set(store.pendingQuestionsForDeck(deck.id).map(question => question.cardId));
      const query = this.deckQuery.trim().toLowerCase();
      for (const id of deck.cardIds) {
        const card = store.getCard(id);
        if (!card || card.hidden || card.groupId || !ids.has(id)) continue;
        if (query && ![card.title, card.front, card.back, card.tags.join(" ")].join(" ").toLowerCase().includes(query)) continue;
        const row = el("article", { class: "ms-native-list-card", "data-review-card": id, tabindex: "0" });
        rows.set(id, row);
        row.style.setProperty("--card-color", card.color ?? "#ffffad");
        const toggle = () => {
          selectedIds.has(id) ? selectedIds.delete(id) : selectedIds.add(id);
          syncSelection(id);
        };
        if (this.reviewSelecting) {
          const check = el("input", { type: "checkbox", "aria-label": `选择复习卡片：${card.title || card.front.slice(0, 30) || id}` });
          check.addEventListener("change", toggle);
          row.append(check);
        }
        if (card.title) row.append(el("strong", { text: card.title }));
        row.append(el("div", { text: card.front }));
        if (card.image) row.append(el("img", { src: imageUrl(plugin, card.image), alt: "卡片图片" }));
        if (this.reviewSelecting) {
          row.addEventListener("click", event => { if (event.target !== row.querySelector("input")) toggle(); });
          row.addEventListener("keydown", event => {
            if (event.target === row && [" ", "Enter"].includes(event.key)) { event.preventDefault(); toggle(); }
          });
        } else {
          row.addEventListener("dblclick", () => openDetail(plugin, card, () => this.refresh(true)));
          row.addEventListener("click", () => this.renderer?.revealCard(id));
          row.append(this.toolbarButton("chevron-right", "回到卡片原文", () => jumpToCardSource(plugin, card)));
        }
        list.append(row);
      }
      for (const id of selectedIds) if (!rows.has(id)) selectedIds.delete(id);
      if (this.reviewSelecting) syncSelection();
    };
    select.addEventListener("click", () => {
      this.reviewSelecting = !this.reviewSelecting;
      selectedIds.clear();
      draw();
    });
    draw();
    footer.append(this.toolbarButton("list-filter","复习筛选与排序",()=>{this.deckFilter=!this.deckFilter;this.drawAuxiliary();}),select,el("span",{class:"ms-workspace-spacer"}),this.toolbarButton("ellipsis","管理复习卡组",()=>openReviewDecks(plugin)));auxiliary.append(footer);
  }
  private openLayoutMenu(anchor?: HTMLElement): void {
    this.lastDocumentPopupAnchor = anchor ?? null;
    const pane = this.popover("文档 - 更多"); pane.classList.add("ms-document-more");
    pane.querySelector(".ms-native-popover-head button")?.remove();
    const list = el("div", { class: "ms-document-more-list" }); pane.append(list);
    const reader = this.reader, path = reader?.getFilePath(), notebook = reader?.getDocumentNotebookId();
    const current = () => this.reader === reader && reader?.getFilePath() === path && reader?.getDocumentNotebookId() === notebook;
    const checks: Array<() => void> = [];
    const syncChecks = () => { if (current()) checks.forEach(sync => sync()); };
    const row = (text: string, icon: string, callback: () => void | Promise<void>, disabled = false, checked?: () => boolean) => {
      const button = el("button", { class: "ms-document-more-row", text, "aria-label": text });
      const glyph = el("span", { class: "ms-document-more-icon", "aria-hidden": "true" }); setNativeIcon(glyph, icon); button.prepend(glyph); button.disabled = disabled;
      if (checked) {
        button.setAttribute("role", "checkbox"); button.setAttribute("aria-checked", String(checked()));
        checks.push(() => button.setAttribute("aria-checked", String(checked())));
        button.append(el("span", { class: "ms-document-more-checkbox", "aria-hidden": "true", text: "✓" }));
      }
      button.addEventListener("click", async () => {
        if (!checked) this.dismissPopup();
        if (!current()) return;
        if (checked) button.disabled = true;
        try {
          await callback();
        } catch (error) {
          if (current()) new Notice("操作失败：" + String(error));
        } finally {
          if (checked && current()) {
            syncChecks();
            button.disabled = disabled;
          }
        }
      }); list.append(button);
    };
    for (const tab of documentNavigationTabs) {
      row(tab.label, tab.icon, () => this.toggleDocumentNavigation(tab.id), !reader);
    }
    list.append(el("div", { class: "ms-document-more-divider", role: "separator" }));
    const pdf = reader instanceof ReaderView ? reader : null;
    const page = Number((pdf?.getState().position as {page?: number} | undefined)?.page ?? 1);
    if (pdf) {
      const bookmarked = pdf.isPageBookmarked(page);
      row(bookmarked ? "删除书签" : "添加书签", "bookmark", () => pdf.setPageBookmarked(page, !bookmarked));
      if (pdf.getPdfPageEdits()) row("编辑PDF页面", "file-pen", () => pdf.openPdfPageEditor());
      row("裁边", "crop", () => { void pdf.openCrop().catch(error => new Notice("无法打开裁边：" + String(error))); });
      row("转到指定页码", "file-input", () => this.openPageJump(pdf));
      const shortcut = (label: string, icon: string, run: () => void, disabled = false) => {
        const button = el("button", { class: "ms-document-more-row", text: label, "aria-label": label });
        const glyph = el("span", { class: "ms-document-more-icon", "aria-hidden": "true" }); setNativeIcon(glyph, icon); button.prepend(glyph);
        button.disabled = disabled;
        button.addEventListener("click", () => { if (button.disabled) return; this.dismissPopup(); run(); });
        list.append(button);
      };
      shortcut("回源", "undo-2", () => {
        const node = this.renderer?.selectedViewNode(), card = node?.cardId ? this.plugin.store.getCard(node.cardId) : undefined;
        if (!card) { new Notice("请先在脑图选中一张卡片"); return; }
        jumpToCardSource(this.plugin, card);
      }, !this.renderer?.selectedViewNode()?.cardId);
      shortcut("摘录与手写工具", "pen-tool", () => this.openExcerptToolSlots(reader), !reader);
      shortcut("合并到另一份文档…", "copy-plus", () => this.openMergeIntoDocument(), !pdf);
      row("返回", "undo-2", () => pdf.goBack(), !pdf.canGoBack());
      row("前进", "redo-2", () => pdf.goForward(), !pdf.canGoForward());
    }
    row("文档笔记本", "layers", () => reader?.openDocumentNotebooks(), !reader);
    row("卡片分组看板", "panels-top-left", () => this.selectAuxiliary("cards"), !reader);
    const divider = el("div", { class: "ms-document-more-divider", role: "separator" }); list.append(divider);
    if (pdf?.getPdfPageEdits()) {
      const row = el("div", {class:"ms-document-more-extend"});
      const glyph = el("span",{class:"ms-document-more-icon","aria-hidden":"true"});setNativeIcon(glyph,"between-horizontal-start");
      const choices = el("div",{class:"ms-reading-segments",role:"group","aria-label":"留白"});
      row.append(glyph,el("span",{text:"留白"}),choices);list.append(row);
      for (const [mode,label] of [["normal","Normal"],["margin","Margin"],["collapse","Collapse"]] as const) {
        const button = el("button",{text:label,"aria-label":label,"aria-pressed":String(pdf.getExtendMode()===mode)});
        button.addEventListener("click",async()=>{
          if(!current())return;choices.querySelectorAll<HTMLButtonElement>("button").forEach(node=>node.disabled=true);
          try { await pdf.setExtendMode(mode);if(current()){choices.querySelectorAll<HTMLButtonElement>("button").forEach(node=>node.setAttribute("aria-pressed",String(node===button)));syncChecks();} }
          catch(error){if(current())new Notice("切换留白失败："+String(error));}
          finally{if(current())choices.querySelectorAll<HTMLButtonElement>("button").forEach(node=>node.disabled=false);}
        });choices.append(button);
      }
    }
    if(pdf?.getPdfPageEdits())row("Margin Comment Area","panel-right",()=>pdf.setMarginCommentArea(!pdf.getMarginCommentArea()),false,()=>pdf.getMarginCommentArea());
    if(pdf)row("Blank Background","square",()=>pdf.setBlankBackground(!pdf.getBlankBackground()),false,()=>pdf.getBlankBackground());
    row("Audio & Video", "music", () => this.readerAction("添加音视频"), !reader);
    row("录制语音批注", "mic", () => this.readerAction("语音批注"), !reader?.getReaderToolbar().querySelector('[aria-label="语音批注"]'));
    row("朗读控制", "volume-2", () => this.openSpeechControls(), !reader);
    row("翻译", "languages", async () => {
      const text = this.selection?.text?.trim();
      if (!text) throw new Error("请先在文档中选择要翻译的文字");
      const { translateIntoPage } = await import("../ai/translate");
      await translateIntoPage(this.plugin, { text, language: this.plugin.store.settings.translationTargetLanguage ?? "简体中文" });
      new Notice("译文已插入当前页，可双击编辑");
    }, !pdf);
    row("阅读设置", "type", () => this.openReadSettings(anchor), !reader);
    row("Show Document Tabs", "panel-top", () => { this.state.showTabs = !this.state.showTabs; this.layoutChanged(); }, false, () => this.state.showTabs);
    if (pdf) row("Handwriting on Top", "layers", () => pdf.setHandwritingOnTop(!pdf.getHandwritingOnTop()), false, () => pdf.getHandwritingOnTop());
    if (this.toolbar.classList.contains("has-scene-header")) {
      list.append(el("div", { class: "ms-document-more-divider", role: "separator" }));
      row("文档内搜索", "file-search", () => this.openReaderSearch(), !reader);
      row("识别当前扫描页", "scan-text", () => { if (this.reader instanceof ReaderView) void this.reader.recognizeCurrentPage(); else new Notice("请先打开 PDF 文档"); }, !pdf);
      row("文字批注", "type", () => this.readerAction("文字批注"), !reader);
      row("插入图片批注", "image", () => this.readerAction("插入图片批注"), !reader);
      row("双文对照", "columns", () => { if (this.reader instanceof ReaderView) this.reader.compare((file, sync) => this.openMobileComparison(file, sync)); else new Notice("请先打开 PDF 文档"); }, !pdf);
      row("显示/隐藏学习集侧栏", "panel-left", () => this.toggleLibrary(), false, () => this.libraryVisible);
      row("显示/隐藏脑图", "share-2", () => { this.state.mindmap = !this.state.mindmap; if (!this.state.mindmap) this.state.reader = true; this.layoutChanged(); }, false, () => this.state.mindmap);
      row("文档与脑图联动设置", "settings-2", () => this.cycleLinkMode(), false);
      row(this.focusedStage ? "退出沉浸模式" : "专注工作区", this.focusedStage ? "minimize" : "scan-line", () => this.toggleFocus(), false);
      row("学习集更多设置…", "ellipsis", () => this.openStudyMore(), false);
    }
    list.append(el("div", { class: "ms-document-more-divider", role: "separator" }));
    const store = this.plugin.store;
    const compactLabel = "精简页面菜单";
    const compactRow = el("label", { class: "ms-reading-preference-row" });
    const compact = el("input", { type: "checkbox", "aria-label": compactLabel });
    const syncCompact = () => { compact.checked = store.settings.pageMenuLayout === "compact"; };
    compact.addEventListener("change", () => {
      if (current()) togglePageMenuLayout(store);
    });
    compactRow.append(el("span", { text: compactLabel }), compact);
    list.append(compactRow);
    syncCompact();
    checks.push(syncCompact);
    this.syncPageMenuPreferences = syncChecks;
    this.anchorDocumentPopup(pane, 320, anchor);
  }
  private getReadingTheme(): ReadingTheme {
    const saved = this.plugin.store.settings.readingTheme;
    return readingThemes.some(theme => theme.id === saved) ? saved! : "white";
  }
  private applyReadingTheme(): void {
    if (this.root) this.root.dataset.readingTheme = this.getReadingTheme();
  }
  private setReadingTheme(theme: ReadingTheme): void {
    this.plugin.store.settings.readingTheme = theme; this.applyReadingTheme(); this.plugin.store.save();
  }
  private openReadSettings(anchor?: HTMLElement): void {
    const pane = this.popover("阅读设置"); pane.classList.add("ms-read-settings");
    pane.querySelector(".ms-native-popover-head")?.remove();
    const reader = this.reader, path = reader?.getFilePath(), notebook = reader?.getDocumentNotebookId();
    const current = () => this.reader === reader && reader?.getFilePath() === path && reader?.getDocumentNotebookId() === notebook;
    const group = (label: string) => {
      const section = el("section", {class:"ms-reading-setting-group"}); section.append(el("h3",{text:label}));
      const choices = el("div",{class:"ms-reading-segments",role:"group","aria-label":label});section.append(choices);pane.append(section);return choices;
    };
    const pages = group("文档翻页方式"), pdf = reader instanceof ReaderView ? reader : null;
    for (const [continuous,label] of [[false,"横向翻页"],[true,"纵向滚动"]] as const) {
      const button = el("button", {text:label,"aria-label":label,"aria-pressed":String(pdf?.getPageLayout().continuous === continuous)});
      button.disabled = !pdf;
      button.addEventListener("click", async () => {
        if (!pdf || !current()) return;
        pages.querySelectorAll<HTMLButtonElement>("button").forEach(node => node.disabled = true);
        try {
          await pdf.setPageLayout(pdf.getPageLayout().layout, continuous);
          if (current()) { this.saveLayout(); pages.querySelectorAll<HTMLButtonElement>("button").forEach(node => node.setAttribute("aria-pressed",String(node === button))); }
        } catch (error) { if (current()) new Notice("切换翻页方式失败：" + String(error)); }
        finally { if (current()) pages.querySelectorAll<HTMLButtonElement>("button").forEach(node => node.disabled = false); }
      });pages.append(button);
    }
    const themes = group("主题");
    for (const theme of readingThemes) {
      const button = el("button", {text:theme.label,title:theme.label,"aria-label":theme.label,"aria-pressed":String(this.getReadingTheme() === theme.id)});
      button.addEventListener("click", () => { if (current()) { this.setReadingTheme(theme.id); this.dismissPopup(); } });themes.append(button);
    }
    const more = el("button",{class:"ms-reading-more",text:"更多设置","aria-label":"更多设置"});
    more.addEventListener("click",()=>{if(current())this.openReadingPreferences();});pane.append(more);
    this.anchorDocumentPopup(pane, 350, anchor ?? this.lastDocumentPopupAnchor ?? undefined);
  }
  private openReadingPreferences(initialCategory = "UI Theme"): void {
    const pane = this.popover("设置"); pane.classList.add("ms-reading-preferences");
    pane.querySelector(".ms-native-popover-head")?.remove();
    const close = el("button",{text:"关闭","aria-label":"关闭"});close.addEventListener("click",()=>this.dismissPopup());
    const head = el("header",{class:"ms-reading-preferences-head"}), title = el("div");
    title.append(close,el("strong",{text:"设置"}));head.append(title,el("strong",{text:"界面主题"}));
    const body = el("div",{class:"ms-reading-preferences-body"}), sidebar = el("nav",{"aria-label":"设置类别"});
    const content = el("section",{class:"ms-reading-theme-preferences","aria-label":"界面主题"});
    const categories: HTMLButtonElement[]=[];
    const show=(name:string)=>{
      this.syncPageMenuPreferences = undefined;
      content.replaceChildren();content.setAttribute("aria-label",name==="UI Theme"?"界面主题":name);head.lastElementChild!.textContent=name==="UI Theme"?"界面主题":name;
      categories.forEach(button=>button.setAttribute("aria-pressed",String(button.textContent===(name==="UI Theme"?"界面主题":name))));
      const heading=(text:string)=>content.append(el("h3",{text}));
      const toggle=(label:string,key:"showFootnotesLinksOnMargin"|"hideMarginNumbers"|"tapPageEdges"|"assistiveExcerpt"|"autoHighlightOnSelect"|"excerptPopup"|"excerptLockColors"|"excerptAutoExpandRect"|"nestedRegionOcclusion"|"nestedTextCloze"|"autoCardOnHighlight"|"autoCardOnRegion"|"autoNodeOnCard"|"excerptAutoConnect"|"appleOcrEngine"|"ocrSelectionCorrection")=>{
        const row=el("label",{class:"ms-reading-preference-row"}),input=el("input",{type:"checkbox","aria-label":label});
        const defaultsOn = key === "excerptAutoConnect" || key === "nestedRegionOcclusion" || key === "nestedTextCloze";
        input.checked = defaultsOn ? this.plugin.store.settings[key] !== false : !!this.plugin.store.settings[key];
        input.addEventListener("change",()=>{this.plugin.store.settings[key]=input.checked;this.plugin.store.save();if(key==="autoHighlightOnSelect")this.syncAutomaticTextExcerpt();if(key==="appleOcrEngine"&&this.reader instanceof ReaderView)this.reader.refreshOcr();});row.append(el("span",{text:label}),input);content.append(row);
      };
      if(name==="Card Style"){
        const fontLabel="Card font - (Title & Highlight & Comments)",row=el("label",{class:"ms-reading-preference-row"}),font=el("select",{"aria-label":fontLabel});
        for(const face of ["Helvetica","Georgia","Courier New"])font.append(el("option",{text:face,value:face}));
        font.value=this.plugin.store.settings.cardFontFamily??"Helvetica";
        font.addEventListener("change",()=>{this.plugin.store.settings.cardFontFamily=font.value as "Helvetica"|"Georgia"|"Courier New";this.plugin.store.save();});row.append(el("span",{text:fontLabel}),font);content.append(row);
        const upperRow=el("label",{class:"ms-reading-preference-row"}),upper=el("input",{type:"checkbox","aria-label":"标题大写"});upper.checked=!!this.plugin.store.settings.cardTitleUppercase;
        upper.addEventListener("change",()=>{this.plugin.store.settings.cardTitleUppercase=upper.checked;this.plugin.store.save();});upperRow.append(el("span",{text:"标题大写"}),upper);content.append(upperRow);
        const sizeRow=el("label",{class:"ms-reading-preference-row"}),size=el("input",{type:"number",min:"12",max:"32",step:"1","aria-label":"基础字号",value:String(this.plugin.store.settings.cardBaseFontSize??16)});
        size.addEventListener("change",()=>{const value=Number(size.value);if(!Number.isInteger(value)||value<12||value>32){size.value=String(this.plugin.store.settings.cardBaseFontSize??16);return;}this.plugin.store.settings.cardBaseFontSize=value;this.plugin.store.save();});sizeRow.append(el("span",{text:"基础字号"}),size);content.append(sizeRow);
      }else if(name==="Margin"){
        heading("Footnotes & Links");toggle("Show footnotes & links on margin","showFootnotesLinksOnMargin");toggle("Hide margin numbers on document","hideMarginNumbers");heading("Turning Pages");toggle("Tap Page Edges to Turn Pages (Legacy)","tapPageEdges");
      }else if(name==="页面菜单"){
        const { store } = this.plugin;
        const layoutLabel = "页面菜单布局";
        const layoutRow = el("label", { class: "ms-reading-preference-row" });
        const layout = el("select", { "aria-label": layoutLabel });
        layout.append(el("option", { value: "standard", text: "标准" }), el("option", { value: "compact", text: "精简归类" }));
        layoutRow.append(el("span", { text: layoutLabel }), layout);
        layout.addEventListener("change", () => {
          store.settings.pageMenuLayout = layout.value === "compact" ? "compact" : "standard";
          store.save("workspaceMeta");
        });
        content.append(layoutRow);
        const toggles = [
          ["精简模式下保留阅读器手写工具栏", "showReaderHandwritingGroup"],
          ["工作区传统界面单行顶栏", "compactWorkspaceBar"],
        ] as const;
        const checks = toggles.map(([label, key]) => {
          const row = el("label", { class: "ms-reading-preference-row" });
          const input = el("input", { type: "checkbox", "aria-label": label });
          input.addEventListener("change", () => {
            store.settings[key] = input.checked;
            store.save("workspaceMeta");
          });
          row.append(el("span", { text: label }), input);
          content.append(row);
          return () => { input.checked = store.settings[key] === true; };
        });
        this.syncPageMenuPreferences = () => {
          layout.value = store.settings.pageMenuLayout ?? "standard";
          checks.forEach(sync => sync());
        };
        this.syncPageMenuPreferences();
      }else if(name==="OCR"){
        heading("OCR");toggle("Selection Correction","ocrSelectionCorrection");toggle("Apple OCR Engine","appleOcrEngine");
        const clear=el("button",{text:"清除 OCR 缓存","aria-label":"清除 OCR 缓存"});clear.addEventListener("click",()=>{clearOcrBuffer(this.app);if(this.reader instanceof ReaderView)this.reader.refreshOcr(true);new Notice("已清除 OCR 缓存");});content.append(clear);
      }else if(name==="Keyboard"){
        heading("隐藏辅助栏");const row=el("label",{class:"ms-reading-preference-row"}),hide=el("input",{type:"checkbox","aria-label":"隐藏辅助栏"});hide.checked=!!this.plugin.store.settings.hideKeyboardAccessoryBar;
        hide.addEventListener("change",()=>{this.plugin.store.settings.hideKeyboardAccessoryBar=hide.checked;this.plugin.store.save();});row.append(el("span",{text:"隐藏辅助栏"}),hide);content.append(row);
      }else if(name==="UI Theme"){
        heading("UI theme select");
        for(const theme of readingThemes){
          const row=el("button",{text:theme.label,title:theme.label,"aria-label":theme.label,"aria-pressed":String(this.getReadingTheme()===theme.id)});row.append(el("span",{text:"✓","aria-hidden":"true"}));
          row.addEventListener("click",()=>{this.setReadingTheme(theme.id);content.querySelectorAll("button").forEach(button=>button.setAttribute("aria-pressed",String(button===row)));});content.append(row);
        }
      }else if(name==="Excerpt"){
        heading("Assistive Excerpt");toggle("Assistive Excerpt","assistiveExcerpt");
        heading("高亮与框选操作");
        toggle("拖选文本自动高亮","autoHighlightOnSelect");
        toggle("摘录后自动弹出操作菜单","excerptPopup");
        toggle("矩形框选时自动横向吸附整行","excerptAutoExpandRect");
        toggle("区域摘录内再框选默认添加图片遮盖","nestedRegionOcclusion");
        toggle("高亮内再次高亮或划线默认挖空","nestedTextCloze");
        heading("Excerpt color shortcuts");
        const reset=el("button",{text:"重置摘录颜色快捷键","aria-label":"重置摘录颜色快捷键"});reset.addEventListener("click",()=>{
          this.plugin.store.settings.colors=["#ffd54f","#ff8a80","#80cbc4","#9fa8da","#ce93d8","#a5d6a7"];this.plugin.store.settings.defaultColor="#ffd54f";this.plugin.store.save();new Notice("已重置摘录颜色快捷栏");
        });content.append(reset);toggle("Lock excerpt color shortcuts","excerptLockColors");
        heading("摘录卡片");toggle("文字摘录自动成卡","autoCardOnHighlight");toggle("区域摘录自动成卡","autoCardOnRegion");
        toggle("生成卡片自动进脑图","autoNodeOnCard");toggle("摘录自动连到中心节点","excerptAutoConnect");
      }else if(name==="Handwriting"){
        heading("Document Handwriting");const open=el("button",{text:"文档手写设置…","aria-label":"文档手写设置"});open.disabled=!this.reader;
        open.addEventListener("click",()=>{this.dismissPopup();this.reader?.openHandwritingSettings();});content.append(open);
      }
    };
    sidebar.append(el("h3",{text:"界面样式"}));
    for(const name of ["Card Style","UI Theme","页面菜单","Handwriting","Keyboard","OCR","Margin","Excerpt"]){if(name==="OCR")sidebar.append(el("h3",{text:"阅读与摘录"}));const label=name==="UI Theme"?"界面主题":name;const button=el("button",{text:label,"aria-label":label});button.addEventListener("click",()=>show(name));categories.push(button);sidebar.append(button);}
    show(["Card Style","UI Theme","页面菜单","Handwriting","Keyboard","OCR","Margin","Excerpt"].includes(initialCategory) ? initialCategory : "UI Theme");
    body.append(sidebar,content);pane.append(head,body);
  }
  private anchorDocumentPopup(pane: HTMLElement, preferredWidth = 320, triggerEl?: HTMLElement): void {
    const resolvedTrigger =
      (triggerEl && triggerEl.isConnected && triggerEl.getBoundingClientRect().width > 0 ? triggerEl : null) ??
      this.toolbar.querySelector<HTMLElement>('[aria-label="文档与工作区设置"]') ??
      this.bottomCapsule?.querySelector<HTMLElement>('[data-ms-tool="excerpt.more"], [data-ms-tool="scene.more"], .ms-bottom-overflow-toggle') ??
      this.bottomCapsule ??
      this.toolbar.querySelector<HTMLElement>(".ms-workspace-context");
    const root = this.root.getBoundingClientRect();
    const width = Math.min(preferredWidth, Math.max(120, root.width - 24));
    let anchor = resolvedTrigger?.getBoundingClientRect();
    if (!anchor || (anchor.width === 0 && anchor.height === 0)) {
      anchor = this.bottomCapsule?.getBoundingClientRect() ?? root;
    }
    const center = anchor.left + anchor.width / 2 - root.left;
    const left = clamp(center - width / 2, 12, Math.max(12, root.width - width - 12));
    pane.style.left = left + "px";
    pane.style.width = width + "px";
    pane.style.setProperty("--ms-document-menu-arrow", clamp(center - left, 16, width - 16) + "px");
    const inLowerHalf = anchor.top - root.top > root.height / 2;
    if (inLowerHalf) {
      const ctxBottom = this.toolbar.querySelector<HTMLElement>(".ms-workspace-context")?.getBoundingClientRect().bottom ?? 0;
      const headerBottom = Math.max(this.toolbar.getBoundingClientRect().bottom, ctxBottom) - root.top;
      const tabHeight = this.readerTabRow ? this.readerTabRow.offsetHeight : 0;
      const bottomOffset = Math.max(12, Math.round(root.bottom - anchor.top + 8));
      const desiredTopGuard = Math.ceil(headerBottom + tabHeight + 140);
      const maxTopGuard = Math.max(Math.ceil(headerBottom) + 8, Math.floor(root.height - bottomOffset - 160));
      const topGuard = Math.max(12, Math.min(desiredTopGuard, maxTopGuard));
      const availHeight = Math.max(120, Math.floor(root.height - bottomOffset - topGuard));
      pane.style.top = "auto";
      pane.style.bottom = bottomOffset + "px";
      pane.style.maxHeight = availHeight + "px";
      pane.style.setProperty("--ms-document-menu-height", availHeight + "px");
      pane.dataset.bottomAnchored = "true";
    } else {
      delete pane.dataset.bottomAnchored;
      const top = clamp(anchor.bottom - root.top + 12, 12, Math.max(12, root.height - 140));
      const availHeight = Math.max(70, Math.floor(root.height - top - 12));
      pane.style.bottom = "auto";
      pane.style.top = top + "px";
      pane.style.maxHeight = availHeight + "px";
      pane.style.setProperty("--ms-document-menu-height", availHeight + "px");
    }
    this.syncBottomClearance();
  }
  /** 5.0.2 合并：把当前页 / 页范围 / 整本 PDF 或重组文档合并进另一份文档（目标为 .msref 时追加引用，否则新建集合）。 */
  private openMergeIntoDocument(): void {
    const reader = this.reader;
    if (!(reader instanceof ReaderView) || !reader.getDoc()) { new Notice("合并需要先打开 PDF 或重组文档"); return; }
    const sourcePath = reader.getFilePath()!, sourcePages = reader.getDoc()?.numPages || 0;
    if (!sourcePages) { new Notice("当前文档尚未加载完成"); return; }
    const targets = this.documents().filter(file => file.path !== sourcePath && ["pdf", "msref"].includes(file.extension.toLowerCase()));
    if (!targets.length) { new Notice("当前学习集里没有可合并到的另一份文档"); return; }
    const { modal, close } = createModal("合并到另一份文档");
    const scope = el("select", { class: "ms-select", "aria-label": "合并范围" }) as HTMLSelectElement;
    scope.append(el("option", { value: "page", text: "当前页" }), el("option", { value: "range", text: "页范围" }), el("option", { value: "document", text: sourcePath.toLowerCase().endsWith(".msref") ? "整份重组文档" : "整本 PDF" }));
    const range = el("input", { type: "text", class: "ms-search", "aria-label": "合并页范围", placeholder: "例如 1-3, 5" }) as HTMLInputElement;
    range.disabled = true;
    scope.addEventListener("change", () => { range.disabled = scope.value !== "range"; });
    const target = el("select", { class: "ms-select", "aria-label": "合并目标文档" }) as HTMLSelectElement;
    for (const file of targets) target.append(el("option", { value: file.path, text: `${file.basename}（${file.extension.toUpperCase()}）` }));
    const status = el("p", { class: "ms-muted", role: "status" });
    const cancel = el("button", { class: "ms-btn", text: "取消" }); cancel.addEventListener("click", close);
    const confirm = el("button", { class: "ms-btn primary", text: "合并" });
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      void (async () => {
        const targetPath = target.value, file = this.app.vault.getAbstractFileByPath(targetPath);
        if (!(file instanceof TFile)) throw new Error("目标文档不存在");
        let pages: number[];
        if (scope.value === "page") pages = [Number((reader.getState().position as { page?: number } | undefined)?.page ?? reader.getCurrentPage())];
        else if (scope.value === "range") pages = [...new Set<number>(parsePageRange(range.value, sourcePages))].sort((a, b) => a - b);
        else pages = Array.from({ length: sourcePages }, (_, index) => index + 1);
        if (!pages.length) throw new Error("请选择至少一页");
        const origin = scope.value === "document" ? "document" as const : "page" as const;
        const inputs: PageReferenceInput[] = reader.getPageReferences(pages).map((entry) => ({
          ...entry,
          annotations: "include",
          origin,
        }));
        if (file.extension.toLowerCase() === "msref") {
          const before = await readPageCollection(this.plugin, file);
          const beforeMeta = structuredClone(this.plugin.store.getDocMeta(targetPath));
          const beforeAnnotations = structuredClone(await this.plugin.store.loadAnnotations(targetPath));
          const after = await appendPageReferences(this.plugin, file, inputs);
          const afterMeta = structuredClone(this.plugin.store.getDocMeta(targetPath));
          const afterAnnotations = structuredClone(await this.plugin.store.loadAnnotations(targetPath));
          await this.refreshOpenPageCollection(targetPath, true);
          reader.recordExtendEdit("合并到文档", async (redo) => {
            const latestFile = this.app.vault.getAbstractFileByPath(targetPath);
            if (!(latestFile instanceof TFile)) throw new Error("目标重组文档已不存在，合并撤销已取消");
            await restorePageCollectionSnapshot(
              this.plugin,
              latestFile,
              redo ? before : after,
              redo ? after : before,
              redo ? afterMeta : beforeMeta,
              redo ? beforeAnnotations : afterAnnotations,
              redo ? afterAnnotations : beforeAnnotations,
            );
            await this.refreshOpenPageCollection(targetPath, true);
          });
          this.syncHistoryButtons();
          status.textContent = `已合并 ${pages.length} 页到「${file.basename}」`;
          new Notice(`已合并 ${pages.length} 页到「${file.basename}」`);
        } else {
          const targetPages = await this.pdfPageCount(file);
          const targetNotebookId = documentNotebookState(this.plugin.store.getDocMeta(file.path)).active;
          const targetPageInputs: PageReferenceInput[] = Array.from({ length: targetPages }, (_, index) => ({
            sourcePath: file.path,
            sourcePage: index + 1,
            sourceNotebookId: targetNotebookId,
            annotations: "include",
            origin: "document",
          }));
          const activeCanvas = this.plugin.store.canvases.find((c) => c.id === this.plugin.store.activeCanvasId);
          const previousLastDocPath = activeCanvas?.lastDocumentPath;
          const { file: created, guardSnapshot: initialGuard } = await createMergePageCollection(this.plugin, {
            title: `${file.basename} + ${(sourcePath.split("/").pop() ?? "文档").replace(/\.[^.]+$/, "")}`,
            sourcePath,
            pages: [...targetPageInputs, ...inputs],
            studySetId: this.plugin.store.activeStudySetId ?? undefined,
          });
          const createdPath = created.path;
          const createdSetId = this.plugin.store.activeStudySetId;
          let guardSnapshot = initialGuard;
          status.textContent = `已新建合并文档「${created.basename}」`;
          new Notice(`已新建合并文档「${created.basename}」`);
          this.refresh(true);
          try {
            await this.openPath(createdPath);
          } catch (error) {
            new Notice("合并文档已创建，但未能打开：" + String(error));
          }
          this.recordWorkspaceEdit("合并新建文档", async (redo) => {
            if (!redo) {
              await cleanupCreatedPageCollection(this.plugin, guardSnapshot, {
                studySetId: createdSetId,
                previousLastDocPath,
                beforeVerify: async () => {
                  if (this.comparisons.some((item) => item.reader.getFilePath() === createdPath)) await this.closeComparison();
                  if (this.reader?.getFilePath() === createdPath) {
                    await this.releaseReader();
                    this.state.activePath = undefined;
                  }
                },
                onConflictAfterClose: async (existing) => {
                  await this.openFile(existing);
                  this.drawTabs();
                  this.drawLibrary();
                  this.refresh(true);
                },
              });
              const tabIndex = this.state.tabs.findIndex((tab) => tab.path === createdPath);
              if (tabIndex >= 0) this.state.tabs.splice(tabIndex, 1);
              const prevFile = this.app.vault.getAbstractFileByPath(sourcePath);
              if (prevFile instanceof TFile) await this.openFile(prevFile);
              else this.showEmptyReader();
              this.drawTabs();
              this.drawLibrary();
              this.refresh(true);
              this.saveLayout();
            } else {
              const recreated = await recreatePageCollection(
                this.plugin,
                guardSnapshot,
                createdSetId,
              );
              guardSnapshot = recreated.guardSnapshot;
              await this.openFile(recreated.file);
              this.drawTabs();
              this.drawLibrary();
              this.refresh(true);
              this.saveLayout();
            }
          });
        }
        close();
      })().catch(error => { status.textContent = "合并失败：" + String((error as Error).message ?? error); confirm.disabled = false; });
    });
    const actions = el("div", { class: "ms-modal-actions" }); actions.append(cancel, confirm);
    modal.append(el("p", { class: "ms-muted", text: "合并只写入新的页集合引用，不修改源 PDF 与目标原文件。" }), el("label", { text: "范围 " }), scope, range, el("label", { text: "目标 " }), target, status, actions);
    scope.focus();
  }
  private async pdfPageCount(file: TFile): Promise<number> {
    const { loadPdf } = await import("../pdf/pdfjs");
    const bytes = await this.app.vault.readBinary(file);
    const doc = await loadPdf(bytes, undefined);
    try { return doc.numPages; } finally { void doc.destroy(); }
  }

  private openPageJump(reader: ReaderView): void {
    this.closePageDialog?.();
    const path = reader.getFilePath(), notebook = reader.getDocumentNotebookId();
    const { bg, modal, close } = createModal("Go to Page", () => { this.closePageDialog = null; });
    this.closePageDialog = close; bg.classList.add("ms-native-page-jump-bg"); modal.classList.add("ms-native-page-jump");
    modal.setAttribute("role", "dialog"); modal.setAttribute("aria-label", "Go to Page"); modal.setAttribute("aria-modal", "true");
    const input = el("input", { type: "text", inputmode: "numeric", "aria-label": "跳转到页码", autocomplete: "off" });
    const error = el("p", { class: "ms-native-page-jump-error", role: "status" }); error.hidden = true;
    const submit = () => {
      if (this.reader !== reader || reader.getFilePath() !== path || reader.getDocumentNotebookId() !== notebook) { close(); return; }
      const value = input.value.trim(), page = Number(value), total = reader.getDisplayPages().length;
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1 || page > total) {
        input.setAttribute("aria-invalid", "true"); error.textContent = `请输入 1 至 ${total} 的页码`; error.hidden = false; input.focus(); return;
      }
      void reader.gotoDisplayPage(page); close();
    };
    input.addEventListener("input", () => { input.removeAttribute("aria-invalid"); error.hidden = true; });
    input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); submit(); } });
    const ok = el("button", { text: "OK", class: "ms-native-page-jump-ok" }); ok.addEventListener("click", submit);
    modal.append(input, error, ok); input.focus();
  }
  private openWorkspaceSettings(): void {
    const menu = new Menu();
    menu.addItem(item=>item.setTitle("阅读与批注的全部工具").onClick(()=>this.openReaderTools()));
    menu.addItem(item=>item.setTitle("文档笔记本…").onClick(()=>this.reader?.openDocumentNotebooks()));
    if(this.reader instanceof ReaderView)menu.addItem(item=>item.setTitle("书页重组…").onClick(()=>{if(this.reader instanceof ReaderView)this.reader.openPageReorganization();}));
    menu.addItem(item=>item.setTitle("新建空白笔记本…").onClick(()=>openNewNotebook(this.plugin)));
    menu.addItem(item=>item.setTitle("导入网页 / 微信文章…").onClick(()=>openWebImport(this.plugin)));
    if (this.isMobileSplit) {
      for (const [mapFirst, label] of [[false,"上文档下脑图"],[true,"上脑图下文档"]] as const)
        menu.addItem(item => item.setTitle(label).setChecked(this.state.mobileMapFirst === mapFirst).onClick(() => {
          this.state.mobileMapFirst = mapFirst;
          this.setMobilePaneMode("split");
        }));
    } else {
      for (const [value,label] of [["left","文档置于左侧"],["right","文档置于右侧"],["bottom","文档置于底部"]] as const)
        menu.addItem(item => item.setTitle((this.state.placement === value ? "✓ " : "") + label).onClick(() => { this.state.placement=value; this.layoutChanged(); }));
    }
    menu.addItem(item => item.setTitle(this.state.showTabs ? "隐藏文档标签" : "显示文档标签").onClick(() => { this.state.showTabs=!this.state.showTabs; this.layoutChanged(); }));
    menu.addItem(item => item.setTitle("管理文档标签与数量").onClick(() => this.manageTabs()));
    menu.addItem(item => item.setTitle("恢复工作区布局").onClick(() => {
      this.mobileLibraryOpen = false;
      this.mobileAuxiliary = "none";
      this.state={...defaults(),tabs:this.state.tabs,activePath:this.state.activePath};
      this.layoutChanged();
    }));
    const bounds = this.toolbar.lastElementChild?.getBoundingClientRect();
    menu.showAtPosition({x:bounds?.left ?? 0,y:bounds?.bottom ?? 0});
  }
  /** 5.0.2 书脊：竖向滚动列出学习集文档，按标题/路径检索后打开（封面位待补）。 */
  private openDocumentSpine(): void {
    const pane = this.popover("书脊");
    const query = el("input", { type: "search", class: "ms-search", placeholder: "搜索文档标题或路径", "aria-label": "搜索书脊文档" }) as HTMLInputElement;
    const list = el("div", { class: "ms-document-spine-list", role: "list", "aria-label": "书脊文档列表", tabindex: "0" });
    const status = el("p", { class: "ms-muted", role: "status" });
    const files = this.documents();
    const draw = () => {
      list.replaceChildren();
      const term = query.value.trim().toLocaleLowerCase();
      const matches = files.filter(file => !term || file.path.toLocaleLowerCase().includes(term) || file.basename.toLocaleLowerCase().includes(term));
      for (const file of matches) {
        const row = el("button", { type: "button", class: "ms-document-spine-row", role: "listitem", "data-document-path": file.path, title: file.path });
        row.append(el("span", { class: "ms-document-spine-cover", "aria-hidden": "true", text: file.extension.toUpperCase() }));
        const text = el("span", { class: "ms-document-spine-title" });
        text.append(el("strong", { text: file.basename }), el("span", { class: "ms-muted", text: file.path }));
        row.append(text);
        if (file.path === this.state.activePath) row.classList.add("is-active");
        row.addEventListener("click", () => { this.dismissPopup(); void this.openPath(file.path); });
        list.append(row);
      }
      if (!matches.length) list.append(el("p", { class: "ms-muted", text: "没有匹配的文档" }));
      status.textContent = `${matches.length} / ${files.length} 份文档`;
    };
    query.addEventListener("input", draw);
    pane.append(query, status, list);
    draw();
    query.focus();
  }
  private manageTabs(): void {
    const {modal} = createModal("管理文档标签");
    modal.append(el("p",{class:"ms-muted",text:"关闭标签只收起阅读页面。文档与笔记仍保留在学习集中。拖动顶部标签可调整顺序。"}));
    const label = el("label",{text:"最多显示标签数 "}), limit = el("input",{type:"number",min:"1",max:"30","aria-label":"最多显示标签数"});
    limit.value=String(this.state.tabLimit); limit.addEventListener("change",() => { this.state.tabLimit=clamp(Number(limit.value)||7,1,30); this.drawTabs(); this.saveLayout(); }); label.append(limit); modal.append(label);
    for(const tab of [...this.state.tabs]) {
      const row=el("div",{class:"ms-workspace-manage-tab"}), close=el("button",{class:"ms-btn",text:"关闭标签"});
      close.addEventListener("click",() => { void this.closeTab(tab.path); row.remove(); });
      row.append(el("span",{text:tab.path}),close); modal.append(row);
    }
  }
  private layoutChanged(): void { this.applyLayout(); this.refresh(true); this.saveLayout(); }
  private setMobilePaneMode(mode: "split" | "reader" | "mindmap"): void {
    this.state.reader = mode !== "mindmap";
    this.state.mindmap = mode !== "reader";
    this.layoutChanged();
  }
  private applyLayout(): void {
    if (!this.body) return;
    this.root.toggleAttribute("data-mobile-split", this.isMobileSplit);
    this.root.toggleAttribute("data-mobile-map-first", this.isMobileSplit && this.state.mobileMapFirst);
    this.root.dataset.library=String(this.libraryVisible); this.root.dataset.auxiliary=this.activeAuxiliary;
    this.root.dataset.reader=String(this.state.reader); this.root.dataset.mindmap=String(this.state.mindmap);
    this.root.dataset.placement=this.state.placement; this.root.dataset.tabs=String(this.state.showTabs);
    this.root.dataset.readerTool = this.readerTool;
    this.syncCleanViewDom();
    const link=this.root.querySelector<HTMLElement>(".ms-native-divider-link");if(link){(link as HTMLButtonElement).disabled=!this.state.reader||!this.state.mindmap;link.title=this.linkModeLabel();link.setAttribute("aria-description",this.linkModeLabel());link.textContent=this.state.linkMode==="both"?"⇄":this.state.linkMode==="document"?"→":this.state.linkMode==="mindmap"?"←":"·";link.dataset.link=this.state.linkMode;}
    this.root.dataset.link=this.state.linkMode;
    this.root.style.setProperty("--ms-library-width",this.state.libraryWidth+"px");
    if(this.state.auxiliary!=="none")this.state.auxiliaryWidths[this.state.auxiliary]=this.state.auxiliaryWidth;
    const auxiliary = this.activeAuxiliary;
    const auxiliaryWidth = auxiliary === "none" ? this.state.auxiliaryWidth : this.state.auxiliaryWidths[auxiliary];
    this.root.style.setProperty("--ms-auxiliary-width",auxiliaryWidth+"px");
    this.root.style.setProperty("--ms-reader-ratio",String(this.state.ratio));
    this.root.style.setProperty("--ms-map-ratio",String(1-this.state.ratio));
    this.root.style.setProperty("--ms-mobile-reader-ratio",String(this.state.mobileRatio));
    for (const button of this.body.querySelectorAll<HTMLButtonElement>("[data-mobile-pane-mode]")) {
      const mode = button.dataset.mobilePaneMode;
      const current = this.state.reader && this.state.mindmap ? "split" : this.state.reader ? "reader" : "mindmap";
      const label = this.isMobileSplit ? button.dataset.mobileLabel! : button.dataset.desktopLabel!;
      button.setAttribute("aria-label", label);
      button.title = label;
      if (this.isMobileSplit) button.setAttribute("aria-pressed", String(mode === current));
      else button.removeAttribute("aria-pressed");
    }
    const swap = this.body.querySelector<HTMLButtonElement>(".ms-mobile-split-swap");
    if (swap) {
      const label = this.state.mobileMapFirst ? "上文档下脑图" : "上脑图下文档";
      swap.title = label;
      swap.setAttribute("aria-label", label);
    }
    this.scheduleBottomLayoutSync();
  }
  private splitter(kind:"library"|"main"|"auxiliary"): HTMLElement {
    const node=el("div",{class:"ms-workspace-splitter ms-workspace-splitter-"+kind,role:"separator",tabindex:"0","aria-label":kind==="main"?"调整文档与脑图比例":kind==="library"?"调整文档列表宽度":"调整卡片面板宽度","aria-orientation":"vertical"});
    const adjust=(delta:number) => {
      if(kind==="library") this.state.libraryWidth=clamp(this.state.libraryWidth+delta,160,420);
      else if(kind==="auxiliary") this.state.auxiliaryWidth=clamp(this.state.auxiliaryWidth-delta,240,640);
      else if(this.isMobileSplit) this.state.mobileRatio=clamp(this.state.mobileRatio+delta,0.2,0.8);
      else this.state.ratio=clamp(this.state.ratio+delta,0.2,0.8);
      this.applyLayout();
    };
    if(kind==="main"){
      node.setAttribute("role","group");
      const link=el("button",{class:"ms-native-divider-link",text:"⇄","aria-label":"设置文档与脑图联动",title:"联动模式"});link.addEventListener("pointerdown",event=>event.stopPropagation());link.addEventListener("click",()=>this.cycleLinkMode());
      const visibility=el("div",{class:"ms-native-divider-visibility"});
      const hide = (icon: string, label: string, mobileLabel: string, key: "reader" | "mindmap") => {
        const mode = key === "reader" ? "mindmap" : "reader";
        const button = this.toolbarButton(icon, label, () => {
          if (this.isMobileSplit) { this.setMobilePaneMode(mode); return; }
          this.state[key] = !this.state[key];
          if (!this.state.reader && !this.state.mindmap) this.state[mode] = true;
          this.layoutChanged();
        });
        button.dataset.mobilePaneMode = mode;
        button.dataset.mobileLabel = mobileLabel;
        button.dataset.desktopLabel = label;
        return button;
      };
      const split = el("button", {type:"button", class:"ms-mobile-split-mode", text:"上下分屏",
        "data-mobile-pane-mode":"split", "data-mobile-label":"上下分屏", "data-desktop-label":"上下分屏"});
      split.addEventListener("click", () => this.setMobilePaneMode("split"));
      const swap = this.toolbarButton("arrow-down-up", "上脑图下文档", () => {
        this.state.mobileMapFirst = !this.state.mobileMapFirst;
        this.layoutChanged();
      });
      swap.classList.add("ms-mobile-split-swap");
      visibility.addEventListener("pointerdown", event => event.stopPropagation());
      visibility.append(hide("chevron-left","隐藏文档","仅脑图","reader"),el("span",{text:"·"}),
        split,hide("chevron-right","隐藏脑图","仅文档","mindmap"),swap);
      node.append(link,visibility);
    }
    node.addEventListener("keydown",event => {
      if(event.target!==node||!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) return;
      if(kind==="main"&&this.isMobileSplit&&(!this.state.reader||!this.state.mindmap))return;
      event.preventDefault(); const direction=event.key==="ArrowRight"||event.key==="ArrowDown"?1:-1;
      const reverse = kind === "main" && this.isMobileSplit && this.state.mobileMapFirst;
      adjust(direction*(kind==="main"?0.025:10)*(reverse?-1:1)); this.saveLayout();
    });
    node.addEventListener("pointerdown",event => {
      const mobile = kind === "main" && this.isMobileSplit;
      if(event.button!==0||mobile&&(!event.isPrimary||!this.state.reader||!this.state.mindmap))return;
      event.preventDefault(); node.setPointerCapture(event.pointerId);
      const startX=event.clientX,startY=event.clientY;
      const original=kind==="library"?this.state.libraryWidth:kind==="auxiliary"?this.state.auxiliaryWidth:mobile?this.state.mobileRatio:this.state.ratio;
      const move=(next:PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        const vertical=kind==="main"&&(mobile||this.state.placement==="bottom"||getComputedStyle(this.body).flexDirection==="column");
        const reverse=kind==="main"&&(mobile?this.state.mobileMapFirst:this.state.placement!=="left");
        const size=vertical?this.readerPane.clientHeight+this.mapPane.clientHeight:this.readerPane.clientWidth+this.mapPane.clientWidth;
        const delta=(vertical?next.clientY-startY:next.clientX-startX)*(reverse?-1:1);
        if(mobile)this.state.mobileRatio=clamp(original+delta/Math.max(1,size),0.2,0.8);
        else if(kind==="main")this.state.ratio=clamp(original+delta/Math.max(1,size),0.2,0.8);
        else if(kind==="library")this.state.libraryWidth=clamp(original+delta,160,420);
        else this.state.auxiliaryWidth=clamp(original-delta,240,640);
        this.applyLayout();
      };
      const end=(next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        node.removeEventListener("pointermove",move); node.removeEventListener("pointerup",end);
        node.removeEventListener("pointercancel",end); node.removeEventListener("lostpointercapture",end);
        this.saveLayout();
      };
      node.addEventListener("pointermove",move); node.addEventListener("pointerup",end);
      node.addEventListener("pointercancel",end); node.addEventListener("lostpointercapture",end);
    }); return node;
  }
  private saveLayout(): void {
    if (this.readingLayoutTimer !== null) {
      window.clearTimeout(this.readingLayoutTimer);
      this.readingLayoutTimer = null;
    }
    this.plugin.store.saveWorkspaceState(this.getState()); this.app.workspace.requestSaveLayout();
  }
}
