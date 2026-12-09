/**
 * [INPUT]: 依赖 Obsidian 编辑器、学习库事务、脑图落点和阅读器菜单分组。
 * [OUTPUT]: 提供 Markdown 选区摘录和独立阅读器的工作区、脑图与复习按钮。沿文档所属画布推进锚点。保存落点并整理分支。
 * [POS]: 原生笔记保留编辑器。显式摘录把选区文字及来源路径写入当前脑图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { markReaderMenuGroup } from "../annot/readerMenuGroups";
import { Notice, TFile } from "obsidian";
import type { MarkdownView, View } from "obsidian";
import type MarginStudyPlugin from "../main";
import { advanceLastExcerptDestination, arrangeExcerptBranch, connectedExcerptPlacement, effectiveExcerptMode, excerptDocumentCanvasId, excerptStudySet, insertExcerptNode, placeConnectedExcerptNode } from "../annot/baseController";
import { placeNode } from "../mindmap/nodePlacement";
import { showExcerptNotice } from "../study/excerptNotice";
import { todayStr } from "../srs";
import type { Card, MindNode } from "../types";
import { el } from "../utils/dom";
import { uid } from "../utils/id";
import { WORKSPACE_ICON_ID } from "../workspace/workspaceIcon";

export const OPEN_IN_STUDY_WORKSPACE = "在学习工作区中打开";
export const EXCERPT_MARKDOWN_SELECTION = "摘录选中内容到脑图";
export const AUTO_EXCERPT_TO_MINDMAP = "摘录自动进脑图";

export function documentExcerptCards(store: MarginStudyPlugin["store"], path: string): Card[] {
  return store.cardsForStudySet("*").filter(card =>
    (card.docPath === path && (card.type === "excerpt" || !!card.anchorAnnId)) ||
    card.sources?.some(source => source.docPath === path && (card.type === "excerpt" || !!source.anchorAnnId)));
}

export function isMarkdownView(view: View | undefined): view is MarkdownView {
  return view?.getViewType?.() === "markdown";
}

export function openFileInStudyWorkspace(plugin: MarginStudyPlugin, file: TFile | null): void {
  if (!file) { new Notice("请先打开文档"); return; }
  void plugin.openStudyWorkspace(file).catch(error => new Notice("打开学习工作区失败：" + String(error)));
}

export function toggleAutoExcerptToMindmap(plugin: MarginStudyPlugin): void {
  const settings = plugin.store.settings;
  settings.autoNodeOnCard = !settings.autoNodeOnCard;
  plugin.store.save("workspaceMeta");
  new Notice(`${AUTO_EXCERPT_TO_MINDMAP}已${settings.autoNodeOnCard ? "开启" : "关闭"}`);
}

function syncAutoExcerptButton(button: HTMLElement, plugin: MarginStudyPlugin): void {
  const enabled = !!plugin.store.settings.autoNodeOnCard;
  button.setAttribute("aria-pressed", String(enabled));
  button.classList.toggle("is-active", enabled);
}

export class MarkdownQuickActions {
  private installed = new WeakSet<MarkdownView>();
  private buttons = new Map<MarkdownView, { open: HTMLElement; toggle: HTMLElement }>();

  constructor(private readonly plugin: MarginStudyPlugin) {}

  refresh(): void {
    const current = new Set<MarkdownView>();
    this.plugin.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (!isMarkdownView(view) || typeof view.addAction !== "function") return;
      current.add(view);
      if (this.installed.has(view)) return;
      this.installed.add(view);
      const open = view.addAction(WORKSPACE_ICON_ID, OPEN_IN_STUDY_WORKSPACE,
        () => openFileInStudyWorkspace(this.plugin, view.file));
      const toggle = view.addAction("git-branch", AUTO_EXCERPT_TO_MINDMAP,
        () => toggleAutoExcerptToMindmap(this.plugin));
      syncAutoExcerptButton(toggle, this.plugin);
      this.buttons.set(view, { open, toggle });
    });
    for (const view of this.buttons.keys()) if (!current.has(view)) this.remove(view);
  }

  syncToggleState(): void {
    for (const { toggle } of this.buttons.values()) syncAutoExcerptButton(toggle, this.plugin);
  }

  dispose(): void {
    for (const view of this.buttons.keys()) this.remove(view);
  }

  private remove(view: MarkdownView): void {
    const buttons = this.buttons.get(view);
    buttons?.open.remove();
    buttons?.toggle.remove();
    this.buttons.delete(view);
    this.installed.delete(view);
  }
}

export function excerptMarkdownSelection(plugin: MarginStudyPlugin, file: TFile, selection: string): void {
  const text = selection.trim();
  if (!text || file.extension.toLowerCase() !== "md") return;
  const { store, studyWorkspace } = plugin;
  const canvasId = excerptDocumentCanvasId(store, file.path);
  const set = excerptStudySet(store, canvasId);
  const card: Card = {
    id: uid("card"), docPath: file.path, type: "excerpt", front: text,
    color: store.settings.defaultColor, tags: [], links: [], createdAt: todayStr(),
  };
  const mode = effectiveExcerptMode(store, set);
  const place = (node: MindNode) => placeNode(store, node, studyWorkspace?.getMindmapNodeBounds(canvasId));
  const ensureRoot = () => {
    const root = store.nodes.find(node => node.canvasId === canvasId && node.docPath === file.path &&
      node.parentId === null && !node.cardId && !node.hidden);
    if (root) return root.id;
    const id = uid("node");
    store.addNode(place({ id, parentId: null, title: file.basename, docPath: file.path, canvasId,
      x: 40, y: 40, collapsed: false }));
    return id;
  };
  const beforeDestination = set?.excerptDestination;
  try {
    store.libraryTransaction("摘录 Markdown 选区", () => {
      store.addCard(card);
      const free = mode === "free" || mode === "document";
      const selected = mode === "selection" || mode === "last" ? studyWorkspace?.excerptPlacement() : undefined;
      const placement = free ? null : connectedExcerptPlacement(
        store, canvasId, card, selected?.parentId, ensureRoot, node => store.addNode(place(node)),
      );
      const position = free ? studyWorkspace?.freeExcerptAnchor() : placement?.pinned ?? selected;
      const node: MindNode = {
        id: uid("node"), parentId: placement?.parentId ?? null, title: text.slice(0, 60), cardId: card.id,
        docPath: file.path, canvasId, collapsed: false,
        x: position?.x ?? (free ? 40 : 320), y: placement?.pinned ? placement.pinned.y + 150 : position?.y ?? 40,
      };
      const bounds = studyWorkspace?.getMindmapNodeBounds(canvasId);
      const positioned = placeConnectedExcerptNode(store, node, placement, bounds);
      insertExcerptNode(store, positioned, placement?.pinned);
      arrangeExcerptBranch(store, positioned, bounds);
      if (placement?.advanceLast) advanceLastExcerptDestination(store, set?.id, canvasId, node.id);
    });
    if (set?.excerptDestination !== beforeDestination) store.save("workspaceMeta");
  } catch (error) {
    new Notice("摘录失败：" + String(error));
    return;
  }
  plugin.refreshSidebar();
  plugin.refreshMindmap();
  showExcerptNotice(plugin, card.id);
}

const standaloneActions = new WeakMap<HTMLElement, () => void>();

export function syncStandaloneWorkspaceActions(
  toolbar: HTMLElement | undefined,
  plugin: MarginStudyPlugin,
  getPath: () => string | null,
  visible: boolean,
): void {
  if (!toolbar) return;
  const mounted = standaloneActions.get(toolbar);
  if (!visible) { mounted?.(); standaloneActions.delete(toolbar); return; }
  if (mounted) return;

  const open = el("button", {
    type: "button", class: "ms-tb-btn ms-tb-text-btn", text: "学习工作区",
    title: OPEN_IN_STUDY_WORKSPACE, "aria-label": OPEN_IN_STUDY_WORKSPACE,
  });
  const toggle = el("button", {
    type: "button", class: "ms-tb-btn ms-tb-text-btn", text: AUTO_EXCERPT_TO_MINDMAP,
    title: AUTO_EXCERPT_TO_MINDMAP,
  });
  const mindmap = el("button", {
    type: "button", class: "ms-tb-btn ms-tb-text-btn", text: "脑图",
    title: "在学习工作区中打开脑图", "aria-label": "打开脑图",
  });
  const review = el("button", {
    type: "button", class: "ms-tb-btn ms-tb-text-btn", text: "复习",
    title: "复习当前文档摘录卡", "aria-label": "打开复习卡",
  });
  open.addEventListener("click", () => {
    const path = getPath();
    const file = path ? plugin.app.vault.getAbstractFileByPath(path) : null;
    openFileInStudyWorkspace(plugin, file instanceof TFile ? file : null);
  });
  mindmap.addEventListener("click", () => {
    const path = getPath();
    if (!path) { new Notice("请先打开文档"); return; }
    void plugin.openDocumentMindmap(path)
      .then(found => { if (!found) new Notice("未能定位文档摘录卡"); })
      .catch(error => new Notice("无法打开脑图：" + String(error)));
  });
  review.addEventListener("click", () => {
    const path = getPath();
    if (!path) { new Notice("请先打开文档"); return; }
    void reviewDocumentExcerpt(plugin, path).catch(error => new Notice("无法打开复习卡：" + String(error)));
  });
  toggle.addEventListener("click", () => toggleAutoExcerptToMindmap(plugin));
  markReaderMenuGroup("study", toggle);
  syncAutoExcerptButton(toggle, plugin);
  const unsubscribe = plugin.store.subscribe?.(() => syncAutoExcerptButton(toggle, plugin));
  const spacer = toolbar.querySelector(".ms-tb-spacer");
  const buttons = [open, mindmap, review, toggle];
  for (const button of buttons) toolbar.insertBefore(button, spacer);
  standaloneActions.set(toolbar, () => {
    unsubscribe?.();
    for (const button of buttons) button.remove();
  });
}

async function reviewDocumentExcerpt(plugin: MarginStudyPlugin, path: string): Promise<void> {
  const { store } = plugin;
  const cards = documentExcerptCards(store, path);
  if (cards.length) {
    const { openSingleCardReview, questionsForReview, startReview } = await import("../review/reviewView");
    const deck = store.reviewDeckForStudySet()
      ?? store.reviewDecks.find(item => cards.some(card => item.cardIds.includes(card.id)));
    const enrolled = deck ? cards.filter(card => deck.cardIds.includes(card.id)) : [];
    if (deck && enrolled.length > 1) {
      const options = { deckId: deck.id, studySetId: "*", cardIds: enrolled.map(card => card.id) };
      await store.flush();
      if (questionsForReview(plugin, options).length) await startReview(plugin, { ...options, presentation: "score" });
      else {
        const { openReviewDeckBrowser } = await import("../review/decks");
        await openReviewDeckBrowser(plugin, deck.id, { ...options, presentation: "browse" });
      }
      return;
    }
    await openSingleCardReview(plugin, enrolled[0]?.id ?? cards[cards.length - 1].id);
    return;
  }
  const notice = new Notice("当前文档还没有摘录卡片，先在页面划选文字或框选区域生成摘录", 8000);
  const manage = el("button", { type: "button", class: "ms-excerpt-notice-locate", text: "打开卡组管理" });
  manage.addEventListener("click", event => {
    event.stopPropagation();
    notice.hide();
    void import("../review/decks").then(({ openReviewDecks }) => openReviewDecks(plugin))
      .catch(error => new Notice("无法打开卡组管理：" + String(error)));
  });
  notice.noticeEl?.append(manage);
}
