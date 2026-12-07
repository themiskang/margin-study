/**
 * [INPUT]: 依赖 Obsidian 菜单、页面菜单偏好和各阅读器标记的工具。
 * [OUTPUT]: 渲染分类菜单并同步独立阅读器工具栏。
 * [POS]: 分类菜单调用原控件。阅读器保有控件、状态与事件监听。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Menu } from "obsidian";
import type { Store } from "../model/store";
import { el } from "../utils/dom";

type ReaderMenuGroup = "view" | "writing" | "media" | "study";
type MenuStore = Pick<Store, "settings" | "subscribe" | "save">;

const readerGroups = [
  { id: "view", label: "视图 ▾", groups: ["view"] },
  { id: "writing", label: "标注与手写 ▾", groups: ["writing", "media"] },
  { id: "study", label: "工具 ▾", groups: ["study"] },
] as const;

const menuControls = "button,select";
const toolbarMenus = new WeakMap<HTMLElement, Menu>();
const hiddenControls = new WeakMap<HTMLElement, { display: string; priority: string }>();

export function markReaderMenuGroup(group: ReaderMenuGroup, ...controls: HTMLElement[]): void {
  for (const control of controls) control.dataset.msMenuGroup = group;
}

export function closeToolbarMenu(anchor: HTMLElement): void {
  toolbarMenus.get(anchor)?.hide();
}

export function showToolbarMenu(anchor: HTMLElement, populate: (menu: Menu) => void): void {
  closeToolbarMenu(anchor);
  const menu = new Menu();
  populate(menu);
  toolbarMenus.set(anchor, menu);
  anchor.setAttribute("aria-expanded", "true");
  menu.onHide(() => {
    if (toolbarMenus.get(anchor) !== menu) return;
    toolbarMenus.delete(anchor);
    anchor.setAttribute("aria-expanded", "false");
  });
  const bounds = anchor.getBoundingClientRect();
  menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, anchor.ownerDocument);
}

export function addToolbarMenuControls(menu: Menu, controls: Iterable<HTMLElement>): void {
  for (const control of controls) {
    const label = control.getAttribute("aria-label") ?? (control.textContent?.trim() || control.title);
    if (!label) continue;
    if (control instanceof HTMLSelectElement) {
      for (const option of Array.from(control.options)) {
        menu.addItem(item => item.setTitle(label + " · " + option.text)
          .setDisabled(control.disabled || option.disabled).setChecked(option.selected).onClick(() => {
            menu.hide();
            if (control.disabled || option.disabled) return;
            control.value = option.value;
            control.dispatchEvent(new Event("change", { bubbles: true }));
          }));
      }
    } else if (control instanceof HTMLButtonElement) {
      const pressed = control.getAttribute("aria-pressed") ??
        (control.classList.contains("ms-swatch") ? String(control.classList.contains("is-active")) : null);
      menu.addItem(item => item.setTitle(label).setDisabled(control.disabled)
        .setChecked(pressed === null ? null : pressed === "true").onClick(() => {
          menu.hide();
          control.click();
        }));
    }
  }
}

function hideForCompact(control: HTMLElement, hide: boolean): void {
  const original = hiddenControls.get(control);
  if (hide && !original && !control.hidden) {
    hiddenControls.set(control, {
      display: control.style.getPropertyValue("display"),
      priority: control.style.getPropertyPriority("display"),
    });
    control.hidden = true;
    control.style.setProperty("display", "none", "important");
  } else if (!hide && original) {
    control.hidden = false;
    control.style.setProperty("display", original.display, original.priority);
    hiddenControls.delete(control);
  }
}

function getGroupedControls(toolbar: HTMLElement, groups: readonly ReaderMenuGroup[]): HTMLElement[] {
  return Array.from(toolbar.querySelectorAll<HTMLElement>(menuControls)).filter(control => {
    const group = control.closest<HTMLElement>("[data-ms-menu-group]");
    return group && groups.some(id => group.dataset.msMenuGroup === id)
      && (hiddenControls.has(group) || !group.hidden)
      && (hiddenControls.has(control) || !control.hidden);
  });
}

export function readerMenuAnchor(control: HTMLElement): HTMLElement {
  const group = control.closest<HTMLElement>("[data-ms-menu-group]");
  if (!group || !hiddenControls.has(group)) return control;
  const id = readerGroups.find(item => item.groups.some(value => value === group.dataset.msMenuGroup))?.id;
  return group.closest(".ms-toolbar")?.querySelector<HTMLElement>(`[data-ms-reader-menu="${id}"]`) ?? control;
}

export function togglePageMenuLayout(store: Pick<MenuStore, "settings" | "save">): void {
  store.settings.pageMenuLayout = store.settings.pageMenuLayout === "compact" ? "standard" : "compact";
  store.save("workspaceMeta");
}

export function subscribeReaderToolbarLayout(store: MenuStore, refresh: () => void): () => void {
  let compact = store.settings.pageMenuLayout === "compact";
  let handwriting = store.settings.showReaderHandwritingGroup === true;
  return store.subscribe?.(() => {
    const nextCompact = store.settings.pageMenuLayout === "compact";
    const nextHandwriting = store.settings.showReaderHandwritingGroup === true;
    if (compact === nextCompact && handwriting === nextHandwriting) return;
    compact = nextCompact;
    handwriting = nextHandwriting;
    refresh();
  }) ?? (() => {});
}

export function applyReaderToolbarLayout(toolbar: HTMLElement | undefined, store: MenuStore, standalone: boolean): void {
  if (!toolbar) return;
  const compact = standalone && store.settings.pageMenuLayout === "compact";
  const handwriting = compact && store.settings.showReaderHandwritingGroup === true;
  const hint = toolbar.querySelector<HTMLElement>(".ms-tb-hint[data-ms-menu-group]");
  const controls = toolbar.querySelectorAll<HTMLElement>("[data-ms-menu-group]");
  for (const control of controls) {
    const hide = compact && !(handwriting && control.dataset.msMenuGroup === "writing");
    hideForCompact(control, hide || (standalone && control === hint));
  }
  if (toolbar.hasAttribute("data-ms-compact-toolbar") !== compact) {
    toolbar.toggleAttribute("data-ms-compact-toolbar", compact);
    toolbar.style.flexWrap = compact ? "nowrap" : "";
    toolbar.style.overflowX = compact ? "auto" : "";
    toolbar.style.scrollbarWidth = compact ? "none" : "";
    toolbar.style.paddingBlock = compact ? "4px" : "";
    const annotationTools = toolbar.querySelector<HTMLElement>(".ms-tb-ann");
    if (annotationTools) {
      annotationTools.style.flexWrap = compact ? "nowrap" : "";
      annotationTools.style.flexShrink = compact ? "0" : "";
    }
  }
  for (const { id, label, groups } of readerGroups) {
    let button = toolbar.querySelector<HTMLButtonElement>(`[data-ms-reader-menu="${id}"]`);
    if (compact && !button) {
      button = el("button", {
        type: "button", class: "ms-tb-btn ms-tb-text-btn", text: label,
        "aria-haspopup": "menu", "aria-expanded": "false", "data-ms-reader-menu": id,
      });
      const anchor = button;
      anchor.addEventListener("click", () => {
        showToolbarMenu(anchor, menu => addToolbarMenuControls(menu, getGroupedControls(toolbar, groups)));
      });
      toolbar.insertBefore(anchor, toolbar.querySelector(".ms-tb-spacer"));
    } else if (!compact && button) {
      closeToolbarMenu(button);
      button.remove();
    }
  }
  let toggle = toolbar.querySelector<HTMLButtonElement>('[data-ms-reader-menu="layout"]');
  if (!standalone) { toggle?.remove(); return; }
  if (!toggle) {
    toggle = el("button", { type: "button", "data-ms-reader-menu": "layout" });
    toggle.addEventListener("click", () => togglePageMenuLayout(store));
  }
  const focused = toggle.ownerDocument.activeElement === toggle;
  toggle.textContent = compact ? "完整菜单" : "精简菜单";
  if (compact || !hint) {
    toggle.className = "ms-tb-btn ms-tb-text-btn";
    toggle.removeAttribute("style");
    toggle.removeAttribute("title");
    toolbar.insertBefore(toggle, toolbar.querySelector(".ms-tb-spacer"));
  } else {
    // 使用原提示的宽度，避免标准工具栏在窄窗增加一行。
    toggle.className = "ms-tb-hint";
    toggle.title = hint.textContent ?? "";
    toggle.style.cssText = "height:auto; min-height:0; padding:0; border:0; box-shadow:none; background:transparent; font:inherit; font-size:11px; text-align:start; text-decoration:underline; white-space:nowrap; cursor:pointer";
    toggle.style.inlineSize = `${toggle.title.length}em`;
    hint.before(toggle);
  }
  if (focused) toggle.focus({ preventScroll: true });
}
