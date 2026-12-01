/**
 * [INPUT]: 卡片与节点 ID、Store 历史与模态容器。
 * [OUTPUT]: 卡片删除菜单、删除快捷键判断与事务确认。
 * [POS]: 卡片详情、列表与脑图共用删除边界。Store 保留原文标注。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Menu } from "obsidian";
import type { Store } from "../model/store";
import type { Card } from "../types";
import { el } from "../utils/dom";
import { createModal } from "../utils/modal";

export const cardDeletionBlockReason = (card: Card | undefined): string | undefined =>
  card?.groupId || card?.mergedCards?.length ? "请先解除合并，再删除卡片" : undefined;

export function isDeleteShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && !event.repeat
    && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    && (event.key === "Delete" || event.key === "Backspace");
}

export function addCardDeletionItem(menu: Menu, card: Card, onClick: () => void, label = "删除卡片"): void {
  const reason = cardDeletionBlockReason(card);
  menu.addItem(item => item.setTitle(label).setDisabled(!!reason).onClick(onClick));
  if (reason) menu.addItem(item => item.setTitle(reason).setIsLabel(true));
}

export function confirmCardDeletion(store: Store, cardId: string, onChange: () => void): void {
  if (!store.getCard(cardId)) return;
  openDeletionDialog(store, [], [cardId], onChange);
}

export function confirmNodeDeletion(
  store: Store, nodeIds: readonly string[], onChange: () => void, choice: "both" | "remove" | "delete" = "both",
): void {
  const nodes = nodeIds.flatMap(id => {
    const node = store.getNode(id);
    return node ? [node] : [];
  });
  if (!nodes.length) return;
  const cardIds = [...new Set(nodes.flatMap(node => node.cardId && store.getCard(node.cardId) ? [node.cardId] : []))];
  if (choice === "delete" && !cardIds.length) return;
  openDeletionDialog(store, choice === "delete" ? [] : nodes.map(node => node.id),
    choice === "remove" ? [] : cardIds, onChange);
}

function openDeletionDialog(store: Store, nodeIds: string[], cardIds: string[], onChange: () => void): void {
  const dual = nodeIds.length > 0 && cardIds.length > 0;
  const title = dual ? "删除脑图节点" : cardIds.length ? "删除卡片" : "从脑图移除";
  const focus = document.activeElement;
  const { modal, close } = createModal(title, () => {
    if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
  });
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", title);
  if (nodeIds.length) modal.append(el("p", {
    text: `移除 ${nodeIds.length} 个选中节点。未选中的子节点提升到原父节点，卡片和原文标注保留。`,
  }));
  if (cardIds.length) modal.append(el("p", {
    text: `删除 ${cardIds.length} 张卡片及其各脑图引用，并从复习卡组移除。子节点提升到原父节点，源文档和标注保留。`,
  }));
  const reason = cardIds.map(id => cardDeletionBlockReason(store.getCard(id))).find(Boolean);
  const message = el("p", { class: "ms-muted", role: "status", text: reason ?? "" });
  message.hidden = !reason;
  modal.append(message);
  const actions = el("div", { class: "ms-modal-actions", style: "flex-wrap:wrap" });
  const cancel = el("button", { type: "button", class: "ms-btn", text: "取消" });
  cancel.addEventListener("click", close);
  actions.append(cancel);
  const showMessage = (text: string) => {
    message.hidden = false;
    message.textContent = text;
  };
  function commit(label: string, button: HTMLButtonElement, change: () => void): void {
    button.disabled = true;
    try {
      store.libraryTransaction(label, change);
    } catch (error) {
      button.disabled = false;
      showMessage(`无法完成：${String(error)}`);
      return;
    }
    close();
    onChange();
  }
  if (nodeIds.length) {
    const remove = el("button", { type: "button", class: "ms-btn primary", text: "仅从脑图移除（保留卡片与标注）" });
    remove.addEventListener("click", () => commit("从脑图移除节点", remove, () => {
      for (const id of nodeIds) {
        const node = store.getNode(id);
        if (!node || store.removeExcerptFromMindmap(id)) continue;
        for (const child of store.nodes.filter(child => child.parentId === id)) {
          store.updateNode(child.id, { parentId: node.parentId });
        }
        store.removeNode(id);
      }
    }));
    actions.append(remove);
  }
  if (cardIds.length) {
    const remove = el("button", { type: "button", class: "ms-btn",
      text: dual ? "彻底删除卡片（同步移除脑图引用，保留原文标注）" : "确认删除卡片",
    });
    remove.disabled = !!reason;
    remove.addEventListener("click", () => {
      const blocked = cardIds.map(id => cardDeletionBlockReason(store.getCard(id))).find(Boolean);
      if (blocked) {
        remove.disabled = true;
        showMessage(blocked);
        return;
      }
      commit("删除卡片及脑图引用", remove, () => {
        const ids = new Set(cardIds);
        for (const node of store.nodes) {
          if (node.cardId && ids.has(node.cardId)) store.removeExcerptFromMindmap(node.id);
        }
        for (const id of ids) store.removeCard(id);
      });
    });
    actions.append(remove);
  }
  modal.append(actions);
  cancel.focus();
}
