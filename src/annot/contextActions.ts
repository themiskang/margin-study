/**
 * [INPUT]: 依赖插件设置、场景选区偏好和阅读器提供的图标渲染。
 * [OUTPUT]: 提供标注动作目录、工具条定制面板与划词菜单。
 * [POS]: 标注和划词菜单共享排序编辑器。阅读器决定动作可用性。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { el } from "../utils/dom";
import { createModal } from "../utils/modal";
import type MarginStudyPlugin from "../main";

export const ANNOTATION_MENU_CATALOG = {
  "excerpt-card": ["摘录卡", "卡片与摘录"],
  "comment-card": ["评论卡", "卡片与摘录"],
  "flashcard": ["闪卡", "卡片与摘录"],
  "choose-excerpt-destination": ["摘录到…", "卡片与摘录"],
  "view-card": ["查看卡片", "卡片与摘录"],
  "cloze-card": ["填空卡", "卡片与摘录"],
  "open-review": ["打开复习卡", "卡片与摘录"],
  "toggle-occlusion": ["切换整卡遮挡", "编辑与选区"],
  "edit-note": ["加批注 / 编辑批注", "编辑与选区"],
  "resize-selection": ["调整选区", "编辑与选区"],
  "reselect-region": ["重新框选", "编辑与选区"],
  "reselect-text": ["重选范围", "编辑与选区"],
  "color": ["标注颜色", "编辑与选区"],
  "add-to-mindmap": ["加入脑图", "脑图与留白"],
  "remove-from-mindmap": ["撤出脑图", "脑图与留白"],
  "open-mindmap": ["在脑图中查看", "脑图与留白"],
  "extend": ["留白", "脑图与留白"],
  "play-voice": ["播放", "录音与手写"],
  "edit-transcript": ["转写文字（粘贴/编辑）", "录音与手写"],
  "transcribe": ["本地自动转写", "录音与手写"],
  "ink-card": ["变成卡片", "录音与手写"],
  "unbind-ink": ["解除绑定", "录音与手写"],
  "ink-source": ["笔迹回源", "录音与手写"],
  "delete": ["删除", "删除"],
} as const;

export type AnnotationMenuActionId = keyof typeof ANNOTATION_MENU_CATALOG;
export const COMPACT_ANNOTATION_ACTIONS = ["open-mindmap", "open-review", "cloze-card", "edit-note", "delete"];
export const MINIMAL_ANNOTATION_ACTIONS = ["open-mindmap", "excerpt-card", "edit-note", "color", "toggle-occlusion"];
const STANDARD_ANNOTATION_ACTIONS = [
  "excerpt-card", "comment-card", "flashcard", "cloze-card", "choose-excerpt-destination", "toggle-occlusion",
  "edit-note", "resize-selection", "reselect-region", "reselect-text", "add-to-mindmap", "remove-from-mindmap",
  "open-mindmap", "open-review", "view-card", "play-voice", "edit-transcript", "transcribe",
  "ink-card", "unbind-ink", "ink-source", "delete", "extend",
];

export function defaultSelectionToolbarActions(colors: readonly string[]): string[] {
  return ["highlight", "excerpt-card", "cloze-card", "choose-excerpt-destination", "copy",
    ...colors.slice(0, 4).map(color => "color:" + color), "fold", "extend-ink", "extend-text", "ask", "research"];
}

export function openAnnotationToolbarCustomizer(plugin: MarginStudyPlugin): void {
  const { store } = plugin;
  const effective = store.getEffectiveSceneSettings();
  const annotationCatalog = new Map(Object.entries(ANNOTATION_MENU_CATALOG).map(([id, [label]]) => [id, label]));
  const selectionCatalog = new Map([
    ["copy", "复制"], ["highlight", "高亮"], ["underline", "下划线"], ["strike", "删除线"], ["note", "批注"],
    ["excerpt-card", "摘录卡"], ["cloze-card", "填空卡"], ["choose-excerpt-destination", "摘录到…"],
    ["fold", "折叠"], ["insert-toc", "插入目录"], ["extend", "留白"], ["extend-text", "文本"],
    ["extend-ink", "手写留白"], ["ocr-highlight", "识别选区并高亮"], ["ask", "向 AI 提问"],
    ["research", "研究"], ["translate", "翻译"], ["speech", "朗读"],
  ]);
  for (const color of effective.colors.slice(0, 4)) selectionCatalog.set("color:" + color, "摘录颜色 " + color);
  const configs = {
    annotation: {
      catalog: annotationCatalog,
      defaults: store.settings.pageMenuLayout === "compact" ? COMPACT_ANNOTATION_ACTIONS : STANDARD_ANNOTATION_ACTIONS,
      minimal: MINIMAL_ANNOTATION_ACTIONS,
      value: store.settings.annotationMenuActions,
    },
    selection: {
      catalog: selectionCatalog,
      defaults: defaultSelectionToolbarActions(effective.colors),
      minimal: ["highlight", "excerpt-card", "copy"],
      value: effective.textSelectionMenuActions,
    },
  };
  type Toolbar = keyof typeof configs;
  const drafts: Partial<Record<Toolbar, string[] | undefined>> = {};
  const focus = document.activeElement;
  const title = "自定义常用工具";
  const { bg, modal, close } = createModal(title, () => {
    if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
  });
  bg.style.zIndex = "10000";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", title);
  const select = el("select", { "aria-label": "工具条" }, [
    el("option", { value: "annotation", text: "标注工具条" }),
    el("option", { value: "selection", text: "划词选区工具条" }),
  ]);
  const list = el("div", { style: "max-height:min(48vh,360px);overflow:auto;margin:8px 0" });
  const button = (text: string, run: () => void, primary = false) => {
    const control = el("button", { type: "button", class: primary ? "ms-btn primary" : "ms-btn", text });
    control.addEventListener("click", run);
    return control;
  };
  const kind = () => select.value === "selection" ? "selection" : "annotation";
  const draw = () => {
    const key = kind(), config = configs[key];
    const value = key in drafts ? drafts[key] : config.value;
    const checked = [...new Set(value ?? config.defaults)].filter(id => config.catalog.has(id));
    const set = (ids: string[]) => { drafts[key] = ids; draw(); };
    list.replaceChildren();
    for (const id of [...checked, ...Array.from(config.catalog.keys()).filter(id => !checked.includes(id))]) {
      const label = config.catalog.get(id)!;
      const index = checked.indexOf(id);
      const input = el("input", { type: "checkbox", "data-toolbar-action": id });
      input.checked = index >= 0;
      input.addEventListener("change", () => {
        set(input.checked ? [...checked, id] : checked.filter(action => action !== id));
        list.querySelector<HTMLInputElement>(`[data-toolbar-action="${CSS.escape(id)}"]`)?.focus();
      });
      const row = el("div", { style: "display:flex;gap:4px;align-items:center;padding:2px 0" }, [
        el("label", { style: "flex:1;display:flex;gap:8px;align-items:center" }, [input, label]),
      ]);
      for (const [delta, direction] of [[-1, "上移"], [1, "下移"]] as const) {
        const move = button(direction, () => {
          const next = [...checked];
          [next[index], next[index + delta]] = [next[index + delta], next[index]];
          set(next);
          const replacement = list.querySelector<HTMLElement>(`[data-move="${CSS.escape(id + delta)}"]`);
          if (replacement instanceof HTMLButtonElement && !replacement.disabled) replacement.focus();
          else list.querySelector<HTMLInputElement>(`[data-toolbar-action="${CSS.escape(id)}"]`)?.focus();
        });
        move.dataset.move = id + delta;
        move.setAttribute("aria-label", direction + label);
        move.disabled = index < 0 || index + delta < 0 || index + delta >= checked.length;
        row.append(move);
      }
      list.append(row);
    }
  };
  select.addEventListener("change", draw);
  modal.append(select, list, el("div", { class: "ms-modal-actions", style: "flex-wrap:wrap" }, [
    button("极简预设", () => { drafts[kind()] = [...configs[kind()].minimal]; draw(); }),
    button("恢复默认", () => { drafts[kind()] = undefined; draw(); }),
    button("取消", close),
    button("保存", () => {
      if ("annotation" in drafts) {
        store.settings.annotationMenuActions = drafts.annotation?.length ? drafts.annotation : undefined;
        store.save("workspaceMeta");
      }
      if ("selection" in drafts) {
        store.setEffectiveSceneSettings({ textSelectionMenuActions: drafts.selection?.length ? drafts.selection : undefined });
      }
      close();
    }, true),
  ]));
  draw();
  select.focus();
}

export interface ContextAction {
  id: string;
  label: string;
  icon?: string;
  color?: string;
  group: string;
  visible?: boolean;
  disabled?: boolean;
  run: () => void | Promise<void>;
}

/** Menu actions keep their captured context and cannot execute twice after dismissal. */
export function contextActionButton(action: ContextAction, lifecycle: {
  renderIcon: (host: HTMLElement, icon: string) => void;
  current: () => boolean;
  close: () => void;
  error: (error: unknown) => void;
}): HTMLButtonElement | null {
  if (action.visible === false) return null;
  const button = el("button", { type: "button", title: action.label, "aria-label": action.label,
    "data-action-id": action.id, "data-action-group": action.group });
  if (action.icon && !action.color) {
    const glyph = el("span", { class: "ms-context-glyph", "aria-hidden": "true" });
    lifecycle.renderIcon(glyph, action.icon); button.append(glyph); button.classList.add("has-icon");
  }
  button.append(el("span", { class: "ms-context-label", text: action.label }));
  button.disabled = !!action.disabled;
  if (action.color) {
    button.classList.add("ms-context-color");
    button.style.backgroundColor = action.color;
    button.style.color = "transparent";
    button.title = action.label;
  }
  let consumed = false;
  button.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", event => {
    event.stopPropagation();
    if (consumed || button.disabled || !button.isConnected || !lifecycle.current()) return;
    consumed = true;
    button.disabled = true;
    try {
      const result = action.run();
      lifecycle.close();
      void Promise.resolve(result).catch(error => { if (lifecycle.current()) lifecycle.error(error); });
    } catch (error) {
      consumed = false;
      button.disabled = !!action.disabled;
      if (lifecycle.current()) lifecycle.error(error);
    }
  });
  return button;
}

export function renderContextActionMenu(host: HTMLElement, actions: ContextAction[], options: {
  renderIcon: (host: HTMLElement, icon: string) => void;
  primaryIds: readonly string[];
  savePrimaryIds: (ids: string[]) => void;
  current: () => boolean;
  close: () => void;
  error: (error: unknown) => void;
  layout: () => void;
}): void {
  let ids = [...new Set(options.primaryIds)], more = false, customizing = false;
  host.classList.add("ms-context-selection");
  host.setAttribute("aria-label", "文字选区菜单");
  const available = actions.filter(action => action.visible !== false);
  const draw = () => {
    host.replaceChildren();
    const primary = el("div", { class: "ms-context-primary", role: "toolbar", "aria-label": "选区操作" });
    const append = (parent: HTMLElement, action: ContextAction) => {
      const button = contextActionButton(action, options); if (button) parent.append(button);
    };
    const trailingResearch = ids[ids.length - 1] === "research";
    for (const id of trailingResearch ? ids.slice(0, -1) : ids) {
      const action = available.find(action => action.id === id); if (action) append(primary, action);
    }
    const toggle = el("button", { type: "button", text: "更多", "aria-label": "更多", "aria-expanded": String(more), "data-action-id": "more" });
    toggle.addEventListener("click", () => { if (!options.current()) return; more = !more; customizing = false; draw(); options.layout(); });
    primary.append(toggle);
    const research = available.find(action => action.id === "research");
    if (research && trailingResearch) append(primary, research);
    host.append(primary);
    if (!more) return;
    const secondary = el("div", { class: "ms-context-secondary", "aria-label": customizing ? "自定义选区菜单" : "更多选区操作" });
    if (customizing) {
      for (const action of available.filter(action => action.id !== "copy")) {
        const row = el("label", { class: "ms-context-pin", text: action.label });
        const input = el("input", { type: "checkbox", "aria-label": "常驻：" + action.label });
        input.checked = ids.includes(action.id);
        input.addEventListener("change", () => {
          if (!options.current()) return;
          ids = input.checked ? [...new Set([...ids, action.id])] : ids.filter(id => id !== action.id);
          options.savePrimaryIds(ids);
        });
        row.append(input); secondary.append(row);
      }
    } else for (const action of available.filter(action => !ids.includes(action.id))) append(secondary, action);
    const customize = el("button", { type: "button", text: customizing ? "完成自定义" : "自定义", "aria-label": customizing ? "完成自定义" : "自定义" });
    customize.addEventListener("click", () => { if (!options.current()) return; customizing = !customizing; if (!customizing) more = false; draw(); options.layout(); });
    secondary.append(customize); host.append(secondary);
  };
  draw();
}
