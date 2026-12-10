/**
 * [INPUT]: 使用宿主视口、DOM 工具及 Store 工作区设置。
 * [OUTPUT]: 提供复习界面控件、主舞台和通用弹窗的窗口控制器。
 * [POS]: 问答评分与卡组浏览共享持久几何。附属弹窗在关闭前保留本次几何。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { el } from "../utils/dom";
import type { Store } from "../model/store";
import type { MarginStudySettings } from "../types";

type ReviewIcon = "star" | "star-filled" | "notes" | "close" | "aq" | "previous" | "next";
const ICONS: Record<ReviewIcon, string> = {
  star: '<path d="m12 2.5 2.8 6 6.6.7-4.9 4.5 1.4 6.5-5.9-3.4-5.9 3.4 1.4-6.5-4.9-4.5 6.6-.7Z"/>',
  "star-filled": '<path fill="currentColor" d="m12 2.5 2.8 6 6.6.7-4.9 4.5 1.4 6.5-5.9-3.4-5.9 3.4 1.4-6.5-4.9-4.5 6.6-.7Z"/>',
  notes: '<circle cx="10" cy="6.2" r="3.2" fill="currentColor" stroke="none"/><path d="M3 18v-2.2c0-3 3.1-4.4 7-4.4 1.6 0 3 .2 4.2.7L10 18Z" fill="currentColor" stroke="none"/><path d="m13 19 1-3.6 6.1-6.1 2.1 2.1-6.1 6.1L13 19ZM18.8 10.6l2.1 2.1"/>',
  close: '<path d="m5 5 14 14M19 5 5 19"/>',
  aq: '<rect x="3" y="10" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/><path d="M8 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6m1 4 3 3" stroke="#727272" stroke-width="1.3"/><rect x="8" y="2" width="14" height="13" rx="1.5" fill="currentColor" stroke="#727272" stroke-width=".7"/><path d="m12 11 3-6 3 6m-5-2h4" stroke="#727272" stroke-width="1.2"/>',
  previous: '<path d="m14.5 4.5-7 7.5 7 7.5"/>',
  next: '<path d="m9.5 4.5 7 7.5-7 7.5"/>',
};

/** Native review chrome, measured from the 1512 × 949 desktop reference. */
export function reviewIconButton(label: string, icon: ReviewIcon, className = ""): HTMLButtonElement {
  const button = el("button", { class: `ms-native-review-icon ${className}`, type: "button", "aria-label": label, title: label });
  button.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon]}</svg>`;
  return button;
}

export function setReviewFavorite(button: HTMLButtonElement, favorite: boolean): void {
  const label = favorite ? "★ 已收藏" : "☆ 收藏";
  button.setAttribute("aria-label", label); button.title = label;
  button.setAttribute("aria-pressed", String(favorite));
  button.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true">${ICONS[favorite ? "star-filled" : "star"]}</svg>`;
}

export function nativeReviewStage(modal: HTMLElement, bg: HTMLElement, options: { name: string; count: string; detail: string; closeLabel: string; presentation?: "browse" | "score"; onClose(): void }) {
  bg.classList.add("ms-native-review-bg");
  modal.classList.add("ms-review-modal", "ms-native-review");
  modal.classList.toggle("ms-native-review-browse", options.presentation === "browse");
  modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); modal.setAttribute("aria-label", options.name);
  const identity = el("div", { class: "ms-review-identity ms-native-review-counter", "aria-live": "polite" });
  identity.append(el("h3", { class: "ms-review-visually-hidden", text: options.name }), el("span", { text: options.count }), el("span", { class: "ms-review-visually-hidden", text: ` · ${options.detail}` }));
  const paper = el("article", { class: "ms-native-review-paper" });
  const toolbar = el("div", { class: "ms-native-review-paper-tools" });
  const edit = el("button", { class: "ms-native-review-edit", text: "编辑", type: "button", "aria-label": "编辑卡片", title: "编辑卡片" });
  const favorite = reviewIconButton("☆ 收藏", "star", "ms-native-review-favorite");
  const notes = reviewIconButton("批注与工具", "notes", "ms-native-review-notes"); notes.setAttribute("aria-expanded", "false");
  toolbar.append(edit, favorite, notes);
  const content = el("div", { class: "ms-native-review-content" });
  const inspector = el("div", { class: "ms-native-review-inspector", "aria-label": "复习工具" }); inspector.hidden = true;
  const hideTools = () => { inspector.hidden = true; notes.setAttribute("aria-expanded", "false"); };
  notes.addEventListener("click", () => { inspector.hidden = !inspector.hidden; notes.setAttribute("aria-expanded", String(!inspector.hidden)); });
  paper.append(toolbar, content, inspector);
  const footer = el("div", { class: "ms-native-review-footer" });
  const exit = reviewIconButton(options.closeLabel, "close", "ms-native-review-close"); exit.addEventListener("click", options.onClose);
  modal.append(identity, paper, footer);
  return { identity, paper, content, inspector, footer, edit, favorite, notes, exit, hideTools };
}

type ReviewBounds = NonNullable<MarginStudySettings["reviewModalBounds"]>;
type ReviewWindowStage = Pick<ReturnType<typeof nativeReviewStage>, "paper" | "content" | "footer" | "inspector"> & {
  onBoundsSaved?: () => void;
};
type ResizeEdge = "e" | "s" | "se" | "w" | "n" | "nw" | "ne" | "sw";
const resizeEdges: Record<ResizeEdge, string> = {
  e: "right:0;top:14px;bottom:14px;width:8px", w: "left:0;top:14px;bottom:14px;width:8px",
  s: "bottom:0;left:14px;right:14px;height:8px", n: "top:0;left:14px;right:14px;height:8px",
  se: "right:0;bottom:0", nw: "left:0;top:0", ne: "right:0;top:0", sw: "left:0;bottom:0",
};
const interactive = "button,a,input,select,textarea,[contenteditable],[role=button]";
const dragHandleStyles = { touchAction: "none", userSelect: "none", webkitUserSelect: "none" };
const moveKeys: Readonly<Record<string, [number, number]>> = {
  ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16],
};
const pointerEndEvents = ["pointerup", "pointercancel", "lostpointercapture"] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function modalBounds(modal: HTMLElement): ReviewBounds {
  const { x, y, width, height } = modal.getBoundingClientRect();
  return { x, y, width, height };
}

function clampReviewBounds(bounds: ReviewBounds, vw: number, vh: number, edge?: ResizeEdge): ReviewBounds {
  const width = clamp(bounds.width, 360, Math.max(360, vw - 16));
  const height = clamp(bounds.height, 320, Math.max(320, vh - 16));
  const x = bounds.x + (edge?.includes("w") ? bounds.width - width : 0);
  const y = bounds.y + (edge?.includes("n") ? bounds.height - height : 0);
  return { x: clamp(x, 8 - width + 120, vw - 120), y: clamp(y, 8, Math.max(8, vh - 64)), width, height };
}

const reviewWindows = new WeakMap<HTMLElement, ReturnType<typeof mountReviewWindow>>();

/** 同一弹窗只绑定一次全局监听。每次换卡重新挂载当前卡面的手柄。 */
export function applyReviewWindowGeometry(modal: HTMLElement, bg: HTMLElement, dragHandle: HTMLElement,
  store: Pick<Store, "settings" | "save">, options: ReviewWindowStage): () => void {
  let windowGeometry = reviewWindows.get(modal);
  if (!windowGeometry) {
    windowGeometry = mountReviewWindow(modal, bg, store);
    reviewWindows.set(modal, windowGeometry);
  }
  windowGeometry.mountStage(dragHandle, options);
  return windowGeometry.dispose;
}

function mountReviewWindow(modal: HTMLElement, bg: HTMLElement, store: Pick<Store, "settings" | "save">) {
  const view = modal.ownerDocument.defaultView!;
  const controller = new AbortController();
  const { signal } = controller;
  const saved = store.settings.reviewModalBounds;
  let bounds = saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite) ? { ...saved } : undefined;
  let handle: HTMLElement, stage: ReviewWindowStage, fullscreen: HTMLButtonElement;
  let floatControls: HTMLButtonElement[];
  let gesture: { id: number; x: number; y: number; start: ReviewBounds; edge?: ResizeEdge; moved: boolean } | undefined;
  const isFullscreen = () => bg.classList.contains("is-fullscreen");
  const fit = (value: ReviewBounds, edge?: ResizeEdge) => clampReviewBounds(value, view.innerWidth, view.innerHeight, edge);
  const floatBounds = (point?: Pick<PointerEvent, "clientX" | "clientY">): ReviewBounds => {
    const width = Math.min(760, view.innerWidth - 48), height = Math.min(580, view.innerHeight - 64);
    return fit({
      x: (point?.clientX ?? view.innerWidth / 2) - width / 2,
      y: point ? Math.max(8, point.clientY - 18) : (view.innerHeight - height) / 2,
      width, height,
    });
  };
  const save = () => {
    const previous = store.settings.reviewModalBounds;
    if (previous?.x === bounds?.x && previous?.y === bounds?.y &&
        previous?.width === bounds?.width && previous?.height === bounds?.height) return;
    if (bounds) store.settings.reviewModalBounds = { ...bounds };
    else delete store.settings.reviewModalBounds;
    store.save("workspaceMeta");
    stage.onBoundsSaved?.();
  };
  const renderBounds = () => {
    const custom = !isFullscreen() && bounds;
    for (const [name, value] of Object.entries({
      position: "fixed", left: `${bounds?.x}px`, top: `${bounds?.y}px`,
      width: `${bounds?.width}px`, height: `${bounds?.height}px`,
      "box-sizing": "border-box", "border-radius": "10px", background: "#383a40",
      "box-shadow": "0 8px 32px #0006", "--review-edge": "clamp(12px, 5%, 48px)",
      "--review-gap": "clamp(5px, 1.3%, 12px)",
    })) {
      if (custom) modal.style.setProperty(name, value, "important");
      else modal.style.removeProperty(name);
    }
    if (custom) bg.style.setProperty("background", "rgba(0,0,0,.16)", "important");
    else bg.style.removeProperty("background");
    Object.assign(handle.style, { top: custom ? "10px" : "", cursor: gesture?.moved && !gesture.edge ? "grabbing" : "grab" });
    Object.assign(stage.paper.style, { top: custom ? "42px" : "", bottom: custom ? "60px" : "" });
    Object.assign(stage.content.style, { top: custom ? "52px" : "", left: custom ? "16px" : "", right: custom ? "16px" : "" });
    Object.assign(stage.footer.style, { bottom: custom ? "12px" : "", height: custom ? "40px" : "" });
    for (const grip of modal.querySelectorAll<HTMLElement>("[data-review-resize]")) grip.hidden = isFullscreen();
    fullscreen.textContent = isFullscreen() ? "退出全屏" : "全屏";
    for (const button of floatControls) {
      button.textContent = custom ? "铺满窗口" : "浮动窗口";
      button.setAttribute("aria-pressed", String(Boolean(custom)));
    }
    floatControls[1].style.top = custom ? "10px" : modal.classList.contains("ms-native-review-browse") ? "28px" : "3.2vh";
  };
  const finish = () => {
    const previous = gesture;
    gesture = undefined;
    if (!previous) return;
    if (modal.hasPointerCapture(previous.id)) modal.releasePointerCapture(previous.id);
    handle.style.cursor = "grab";
    if (previous.moved) save();
  };
  const reset = () => {
    if (isFullscreen() || gesture || !bounds) return;
    bounds = undefined;
    renderBounds();
    save();
  };
  const onResize = () => {
    if (!bounds || isFullscreen()) return;
    bounds = fit(bounds);
    renderBounds();
  };
  view.addEventListener("resize", onResize, { signal });
  view.addEventListener("blur", finish, { signal });
  const moveTarget = (target: Element) => handle.contains(target) && target.closest(interactive) === handle;
  modal.addEventListener("pointerdown", event => {
    if (gesture || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const edge = event.target.closest<HTMLElement>("[data-review-resize]")?.dataset.reviewResize as ResizeEdge | undefined;
    if (edge ? isFullscreen() : !moveTarget(event.target)) return;
    event.preventDefault();
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, start: modalBounds(modal), edge, moved: false };
  }, { signal });
  view.addEventListener("pointermove", event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { edge } = gesture;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) <= 4) return;
      gesture.moved = true;
      modal.setPointerCapture(event.pointerId);
      if (!edge && (!bounds || isFullscreen())) {
        bg.classList.remove("is-fullscreen");
        bounds = floatBounds(event);
        gesture.start = bounds;
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        renderBounds();
        return;
      }
    }
    let { x, y, width, height } = gesture.start;
    if (!edge) { x += dx; y += dy; }
    else {
      if (edge.includes("e")) width += dx;
      if (edge.includes("s")) height += dy;
      if (edge.includes("w")) { x += dx; width -= dx; }
      if (edge.includes("n")) { y += dy; height -= dy; }
    }
    bounds = fit({ x, y, width, height }, edge);
    renderBounds();
  }, { signal });
  const endPointer = (event: PointerEvent) => { if (event.pointerId === gesture?.id) finish(); };
  for (const type of pointerEndEvents) view.addEventListener(type, endPointer, { signal });
  bg.addEventListener("mousedown", event => {
    if (gesture && event.target === bg) event.stopImmediatePropagation();
  }, { capture: true, signal });
  modal.addEventListener("dblclick", event => {
    if (event.target instanceof Element && moveTarget(event.target)) reset();
  }, { signal });
  modal.addEventListener("keydown", event => {
    if (event.target !== handle || event.ctrlKey || event.metaKey || event.altKey) return;
    const offset = moveKeys[event.key];
    if (!offset && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (!offset) { reset(); return; }
    const start = !bounds || isFullscreen() ? floatBounds() : modalBounds(modal);
    bg.classList.remove("is-fullscreen");
    bounds = fit({ ...start, x: start.x + offset[0], y: start.y + offset[1] });
    renderBounds();
    save();
  }, { signal });
  return {
    mountStage(dragHandle: HTMLElement, options: ReviewWindowStage) {
      handle = dragHandle;
      stage = options;
      Object.assign(handle.style, dragHandleStyles);
      handle.tabIndex = 0;
      handle.setAttribute("role", "button");
      handle.setAttribute("aria-label", "移动复习窗口（方向键移动，回车复位）");
      handle.title = "拖动复习窗口，双击复位";
      for (const [edge, placement] of Object.entries(resizeEdges)) {
        const grip = el("div", { "data-review-resize": edge, "aria-hidden": "true",
          style: `position:absolute;width:14px;height:14px;z-index:3;touch-action:none;cursor:${edge}-resize;${placement}` });
        if (edge === "se") grip.innerHTML = '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="white" opacity=".65" style="pointer-events:none"><path d="m3 11 8-8m-4 8 4-4"/></svg>';
        modal.append(grip);
      }
      fullscreen = el("button", { class: "ms-btn", type: "button" });
      fullscreen.addEventListener("click", () => {
        finish();
        bg.classList.toggle("is-fullscreen");
        if (bounds && !isFullscreen()) bounds = fit(bounds);
        renderBounds();
      });
      floatControls = Array.from({ length: 2 }, () => {
        const button = el("button", { class: "ms-btn", type: "button", "aria-label": "切换浮动窗口" });
        button.addEventListener("click", () => {
          finish();
          const float = !bounds || isFullscreen();
          bg.classList.remove("is-fullscreen");
          bounds = float ? floatBounds() : undefined;
          renderBounds();
          save();
        });
        return button;
      });
      Object.assign(floatControls[1].style, {
        position: "absolute", left: "var(--review-edge)", zIndex: "2",
        color: "#fff", background: "#545b66", padding: "1px 7px", fontSize: "12px", lineHeight: "18px",
      });
      stage.inspector.append(fullscreen, floatControls[0]);
      modal.append(floatControls[1]);
      if (bounds && !isFullscreen()) bounds = fit(bounds);
      renderBounds();
    },
    dispose() {
      controller.abort();
      finish();
      reviewWindows.delete(modal);
    },
  };
}

/** 为已挂载内容的弹窗绑定本次打开的移动和缩放。关闭时调用返回的清理函数。 */
export function makeModalDraggable(modal: HTMLElement, bg: HTMLElement, dragHandle: HTMLElement): () => void {
  const view = modal.ownerDocument.defaultView!;
  const controller = new AbortController();
  const { signal } = controller;
  const grip = el("div", {
    "data-modal-resize": "se", "aria-hidden": "true",
    style: "position:absolute;right:0;bottom:0;width:16px;height:16px;touch-action:none;cursor:se-resize",
  });
  grip.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" opacity=".65" style="pointer-events:none"><path d="m3 13 10-10m-5 10 5-5"/></svg>';
  // 内容独立滚动，拖动标题和缩放手柄始终留在窗口边缘。
  const content = el("div", { style: "min-height:0;overflow:auto" });
  content.append(...[...modal.childNodes].filter(node => node !== dragHandle));
  modal.append(content, grip);
  Object.assign(modal.style, { display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" });
  Object.assign(dragHandle.style, { ...dragHandleStyles, flexShrink: "0", cursor: "grab" });
  dragHandle.tabIndex = 0;
  dragHandle.setAttribute("role", "button");
  dragHandle.setAttribute("aria-label", `${dragHandle.textContent}（方向键移动，回车复位）`);
  dragHandle.title = "拖动窗口，双击复位";

  let bounds: ReviewBounds | undefined;
  let gesture: { id: number; x: number; y: number; start: ReviewBounds; resize: boolean; moved: boolean } | undefined;
  let suppressBackdropClick = false;
  const fit = (value: ReviewBounds, resize = false): ReviewBounds => {
    const maxWidth = Math.max(1, view.innerWidth - 16), maxHeight = Math.max(1, view.innerHeight - 16);
    const width = clamp(value.width, resize ? Math.min(360, maxWidth) : 1, maxWidth);
    const height = clamp(value.height, resize ? Math.min(260, maxHeight) : 1, maxHeight);
    return { x: clamp(value.x, 8, 8 + maxWidth - width), y: clamp(value.y, 8, 8 + maxHeight - height), width, height };
  };
  const render = () => {
    for (const [name, value] of Object.entries({
      position: "fixed", left: `${bounds?.x}px`, top: `${bounds?.y}px`,
      width: `${bounds?.width}px`, height: `${bounds?.height}px`, margin: "0",
      "max-width": "none", "max-height": "none", "box-sizing": "border-box",
    })) {
      if (bounds) modal.style.setProperty(name, value, "important");
      else modal.style.removeProperty(name);
    }
    if (bounds) bg.style.setProperty("background", "rgba(0,0,0,.16)", "important");
    else {
      modal.style.position = "relative";
      bg.style.removeProperty("background");
    }
  };
  const moveTarget = (target: Element) => dragHandle.contains(target) && target.closest(interactive) === dragHandle;
  const reset = () => {
    if (gesture || !bounds) return;
    bounds = undefined;
    render();
  };
  const finish = () => {
    const previous = gesture;
    gesture = undefined;
    if (previous && modal.hasPointerCapture(previous.id)) modal.releasePointerCapture(previous.id);
    dragHandle.style.cursor = "grab";
  };
  modal.addEventListener("pointerdown", event => {
    if (gesture || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const resize = grip.contains(event.target);
    if (!resize && !moveTarget(event.target)) return;
    event.preventDefault();
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, start: modalBounds(modal), resize, moved: false };
  }, { signal });
  view.addEventListener("pointermove", event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) <= 4) return;
      gesture.moved = true;
      suppressBackdropClick = true;
      modal.setPointerCapture(event.pointerId);
      if (!gesture.resize) dragHandle.style.cursor = "grabbing";
    }
    const { start } = gesture;
    bounds = fit(gesture.resize
      ? { ...start, width: start.width + dx, height: start.height + dy }
      : { ...start, x: start.x + dx, y: start.y + dy }, gesture.resize);
    render();
  }, { signal });
  const endPointer = (event: PointerEvent) => { if (event.pointerId === gesture?.id) finish(); };
  for (const type of pointerEndEvents) view.addEventListener(type, endPointer, { signal });
  view.addEventListener("blur", finish, { signal });
  view.addEventListener("resize", () => {
    if (!bounds) return;
    bounds = fit(bounds);
    render();
  }, { signal });
  bg.addEventListener("pointerdown", () => { suppressBackdropClick = false; }, { capture: true, signal });
  bg.addEventListener("mousedown", event => {
    if (event.target === bg && gesture) event.stopImmediatePropagation();
  }, { capture: true, signal });
  bg.addEventListener("click", event => {
    if (event.target === bg && suppressBackdropClick) event.stopImmediatePropagation();
  }, { capture: true, signal });
  dragHandle.addEventListener("dblclick", event => {
    if (event.target instanceof Element && moveTarget(event.target)) reset();
  }, { signal });
  dragHandle.addEventListener("keydown", event => {
    if (event.target !== dragHandle || event.ctrlKey || event.metaKey || event.altKey) return;
    const offset = moveKeys[event.key];
    if (!offset && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (!offset) { reset(); return; }
    const start = modalBounds(modal);
    bounds = fit({ ...start, x: start.x + offset[0], y: start.y + offset[1] });
    render();
  }, { signal });
  return () => {
    controller.abort();
    finish();
  };
}
