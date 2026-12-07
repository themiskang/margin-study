/**
 * [INPUT]: 依赖 Obsidian 编辑器、学习库事务和脑图落点。
 * [OUTPUT]: 提供原生 Markdown 入口、选区摘录和独立阅读器的工作区按钮。入图时推进锚点并整理连接分支。
 * [POS]: 原生笔记保留编辑器。显式摘录把选区文字及来源路径写入当前脑图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Notice, TFile } from "obsidian";
import type { MarkdownView, View } from "obsidian";
import type MarginStudyPlugin from "../main";
import { advanceLastExcerptDestination, arrangeExcerptBranch, connectedExcerptPlacement, insertExcerptNode, placeConnectedExcerptNode } from "../annot/baseController";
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
  const { activeCanvasId: canvasId, activeStudySetId } = store;
  const card: Card = {
    id: uid("card"), docPath: file.path, type: "excerpt", front: text,
    color: store.settings.defaultColor, tags: [], links: [], createdAt: todayStr(),
  };
  const destination = store.studySets.find(set => set.id === activeStudySetId)?.excerptDestination;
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
  try {
    store.libraryTransaction("摘录 Markdown 选区", () => {
      store.addCard(card);
      const free = store.isFreeExcerptMode() || destination?.mode === "document";
      const selected = destination?.mode === "selection" || destination?.mode === "last" ? studyWorkspace?.excerptPlacement() : undefined;
      const placement = free ? null : connectedExcerptPlacement(
        store, destination, canvasId, card, selected?.parentId, ensureRoot, node => store.addNode(place(node)),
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
      if (placement?.advanceLast) advanceLastExcerptDestination(store, activeStudySetId, canvasId, node.id);
    });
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
  open.addEventListener("click", () => {
    const path = getPath();
    const file = path ? plugin.app.vault.getAbstractFileByPath(path) : null;
    openFileInStudyWorkspace(plugin, file instanceof TFile ? file : null);
  });
  toggle.addEventListener("click", () => toggleAutoExcerptToMindmap(plugin));
  syncAutoExcerptButton(toggle, plugin);
  const unsubscribe = plugin.store.subscribe?.(() => syncAutoExcerptButton(toggle, plugin));
  const spacer = toolbar.querySelector(".ms-tb-spacer");
  toolbar.insertBefore(open, spacer);
  toolbar.insertBefore(toggle, spacer);
  standaloneActions.set(toolbar, () => {
    unsubscribe?.();
    open.remove();
    toggle.remove();
  });
}
