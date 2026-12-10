/**
 * [INPUT]: 依赖 Obsidian 视图、脑图渲染器和卡片原文跳转。
 * [OUTPUT]: 提供独立脑图视图及默认的单选联动。
 * [POS]: 工作区未接管选择事件时，将脑图单选转发给原文跳转入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { ItemView, WorkspaceLeaf } from "obsidian";
import type MarginStudyPlugin from "../main";
import { MindmapRenderer } from "./mindmapRenderer";
import { jumpToCardSource } from "../cards/cardView";
import { renderStudyControls } from "../study/studyControls";
import { clear, el } from "../utils/dom";

export const VIEW_TYPE_MINDMAP = "margin-study-mindmap";

export class MindmapView extends ItemView {
  plugin: MarginStudyPlugin;
  private renderer: MindmapRenderer | null = null;
  private studyControlsEl: HTMLElement | null = null;
  private readonly jumpFromSelection = (cardId: string) => {
    const card = this.plugin.store.getCard(cardId);
    if (card) jumpToCardSource(this.plugin, card);
  };

  constructor(leaf: WorkspaceLeaf, plugin: MarginStudyPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_MINDMAP;
  }
  getDisplayText(): string {
    return "MarginStudy 导图";
  }
  getIcon(): string {
    return "git-branch";
  }

  async onOpen(): Promise<void> {
    const root = this.containerEl.children[1] as HTMLElement;
    clear(root);
    root.classList.add("ms-mindmap-view");
    root.style.display = "flex";
    root.style.flexDirection = "column";
    this.studyControlsEl = el("div", { class: "ms-study-controls" });
    const map = el("div", { style: "flex:1;min-height:0" });
    root.append(this.studyControlsEl, map);
    this.renderer = new MindmapRenderer(this.plugin, { showToolbar: true });
    this.renderer.mount(map);
    this.plugin.mindmapView = this;
    this.bindDefaultSourceJump();
    this.refresh();
  }

  bindDefaultSourceJump(): void {
    this.plugin.viewEvents.onMindmapCardSelect ??= this.jumpFromSelection;
  }

  refresh(): void {
    if (this.studyControlsEl) renderStudyControls(this.studyControlsEl, this.plugin, () => {
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
    });
    this.renderer?.requestRender();
  }

  updateMovedNodes(ids: readonly string[]): void { this.renderer?.updateMovedNodes(ids); }

  async onClose(): Promise<void> {
    if (this.plugin.mindmapView === this) this.plugin.mindmapView = null;
    if (this.plugin.viewEvents.onMindmapCardSelect === this.jumpFromSelection) {
      delete this.plugin.viewEvents.onMindmapCardSelect;
    }
    this.renderer?.destroy();
    this.renderer = null;
    this.studyControlsEl = null;
  }
}
