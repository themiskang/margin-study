/**
 * [INPUT]: 读取摘录落点、脑图可见状态和新摘录节点。使用脑图选择器改挂摘录。
 * [OUTPUT]: 提供脑图定位、撤回、摘录去向、复习和卡片详情。
 * [POS]: 跟着选中时保留脑图选区，由用户点击通知定位新节点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Menu, Notice } from "obsidian";
import { advanceLastExcerptDestination } from "../annot/baseController";
import type MarginStudyPlugin from "../main";

export function showExcerptNotice(plugin: MarginStudyPlugin, cardId: string, options: { timeout?: number } = {}): Notice {
  const notice = new Notice("已加入脑图", options.timeout ?? 6000);
  const host = notice.noticeEl;
  if (!host) return notice;
  const workspace = plugin.studyWorkspace;
  const node = plugin.store.nodes.find(item => item.cardId === cardId && item.canvasId === plugin.store.activeCanvasId);
  const addButton = (label: string, action: (button: HTMLButtonElement) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ms-excerpt-notice-locate";
    button.textContent = label;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", event => { event.stopPropagation(); action(button); });
    host.append(button);
  };
  if (workspace && node) {
    const visible = workspace.isMindmapVisible();
    const studySet = plugin.store.studySets.find(set => set.id === plugin.store.activeStudySetId);
    if (!visible || studySet?.excerptDestination?.mode === "selection") {
      addButton(visible ? "定位" : "打开脑图", () => {
        notice.hide();
        const locate = plugin.locateCard;
        void Promise.resolve(locate ? locate.call(plugin, cardId) : workspace.revealCardInMap(cardId))
          .then(found => { if (!found) throw new Error("no card"); })
          .catch(() => new Notice("未能定位摘录卡"));
      });
    } else {
      workspace.revealCardInMap(cardId);
    }
  } else if (!workspace) {
    addButton("打开脑图", () => {
      notice.hide();
      const card = plugin.store.getCard(cardId);
      void plugin.openCardInMindmap(cardId, card?.docPath, { ensureNode: true })
        .then(found => { if (!found) new Notice("未能定位摘录卡"); })
        .catch(error => new Notice("未能定位摘录卡：" + String(error)));
    });
  }
  addButton("撤回", () => {
    if (!node || !plugin.store.removeExcerptFromMindmap(node.id)) {
      new Notice("未找到摘录节点");
      return;
    }
    plugin.refreshMindmap();
    notice.setMessage("已撤回入图，原文摘录保留");
  });
  addButton("摘录操作", button => {
    const menu = new Menu();
    menu.addItem(item => item.setTitle("复制摘录文本").onClick(() => {
      const text = plugin.store.getCard(cardId)?.front ?? "";
      void navigator.clipboard.writeText(text).catch(() => new Notice("复制失败"));
    }));
    const store = plugin.store;
    const liveNode = () => {
      const current = node && store.getNode(node.id);
      return current && !current.hidden && current.canvasId === store.activeCanvasId ? current : undefined;
    };
    menu.addItem(item => item.setTitle("后续摘录跟随此位置").setDisabled(!liveNode()).onClick(() => {
      const current = liveNode(), setId = store.activeStudySetId;
      if (!current || !setId) return;
      store.updateStudySet(setId, { excerptDestination: { mode: "last", canvasId: current.canvasId, nodeId: current.id } });
      new Notice("后续摘录将跟随此位置");
    }));
    menu.addItem(item => item.setTitle("移动到其他节点…").setDisabled(!liveNode()).onClick(() => {
      const moving = liveNode();
      if (!moving) return;
      void import("../mindmap/mindmapRenderer").then(({ moveMindmapNodesToParent, openExcerptNodePicker }) => {
        if (!liveNode()) return;
        openExcerptNodePicker(store, "移动到其他节点", (parent, canvasId, setId) => {
          const current = liveNode();
          if (!current || !parent) return;
          store.libraryTransaction("移动摘录", () => {
            moveMindmapNodesToParent(store, store.nodes.filter(item => item.canvasId === canvasId), [current], parent,
              workspace?.getMindmapNodeBounds?.(canvasId));
            advanceLastExcerptDestination(store, setId, canvasId, current.id);
          });
          plugin.refreshMindmap();
        }, { movingNodeId: moving.id });
      }).catch(error => new Notice("无法打开摘录位置：" + String(error)));
    }));
    menu.addItem(item => item.setTitle("打开复习卡").onClick(() => {
      notice.hide();
      void import("../review/reviewView").then(({ openSingleCardReview }) => openSingleCardReview(plugin, cardId))
        .catch(error => new Notice("无法打开复习卡：" + String(error)));
    }));
    menu.addItem(item => item.setTitle("查看卡片详情").onClick(() => {
      notice.hide();
      void import("../cards/cardView").then(({ openDetail }) => {
        const card = store.getCard(cardId);
        if (!card) { new Notice("找不到摘录卡片"); return; }
        openDetail(plugin, card, () => { plugin.refreshMindmap(); plugin.refreshSidebar(); });
      }).catch(error => new Notice("无法查看卡片：" + String(error)));
    }));
    const box = button.getBoundingClientRect();
    menu.showAtPosition({ x: box.left, y: box.bottom });
  });
  addButton("摘录去向", () => {
    if (workspace) {
      const target = workspace.containerEl.querySelector<HTMLButtonElement>('[aria-label="跟着选中"]');
      if (target) target.click();
      else workspace.chooseExcerptDestination();
      return;
    }
    void openStandaloneExcerptDestination(plugin, cardId).catch(error => new Notice("无法打开摘录去向：" + String(error)));
  });
  return notice;
}

async function openStandaloneExcerptDestination(plugin: MarginStudyPlugin, cardId: string): Promise<void> {
  const { store } = plugin;
  const card = store.getCard(cardId);
  if (!card) { new Notice("找不到摘录卡片"); return; }
  if (!store.activeCanvasId) await plugin.openCardInMindmap(cardId, card.docPath, { ensureNode: true });
  const { openExcerptNodePicker } = await import("../mindmap/mindmapRenderer");
  openExcerptNodePicker(store, "选择脑图摘录位置", (parent, canvasId, setId) => {
    if (!parent) return;
    store.updateStudySet(setId, { excerptDestination: { mode: "last", canvasId, nodeId: parent.id, asChild: true } });
    new Notice("后续摘录将跟随此位置");
  });
}
