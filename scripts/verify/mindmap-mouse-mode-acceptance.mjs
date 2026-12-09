/**
 * [INPUT]: 真实脑图渲染器、设置页、Store 和内存 Obsidian 宿主。
 * [OUTPUT]: 核对模式持久化、选区几何、画布手势及监听器清理。
 * [POS]: 在隔离 Chromium 分别验证合成事件时序和浏览器指针输入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

async function acceptance() {
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const host = document.querySelector("#fixtures");
  const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const equal = (actual, expected, message) => {
    assert(JSON.stringify(actual) === JSON.stringify(expected), message + "。实际 " + JSON.stringify(actual));
  };
  const results = [];
  const check = async (name, run) => {
    try { await run(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.stack }); }
  };
  const query = selector => host.querySelector(selector);
  const node = id => query('.ms-node[data-id="' + id + '"]');
  const selected = () => [...host.querySelectorAll('.ms-node[data-selected="true"]')].map(el => el.dataset.id).sort();
  const menu = () => document.querySelector("#test-menu");
  const button = (root, label) => [...root.querySelectorAll("button")].find(el => el.textContent === label);
  let shown = 0;
  let menuPosition;
  const showAtPosition = Menu.prototype.showAtPosition;
  Menu.prototype.showAtPosition = function (position) {
    shown++;
    menuPosition = position;
    return showAtPosition.call(this, position);
  };

  const files = new Map();
  let disk = { settings: {} };
  const app = { vault: { configDir: ".obsidian", getFiles: () => [], adapter: {
    exists: async path => files.has(path),
    mkdir: async path => { files.set(path, ""); },
    read: async path => files.get(path),
    write: async (path, value) => { files.set(path, value); },
    remove: async path => { files.delete(path); },
  } } };
  const plugin = {
    app, loadData: async () => structuredClone(disk),
    saveData: async data => { disk = structuredClone(data); },
    refreshSidebar() {}, refreshMindmap() {},
  };
  const reload = async () => {
    const store = new Store(plugin);
    await store.load();
    return store;
  };
  const store = plugin.store = await reload();
  store.settings.mindmapNodeMenuTrigger = "select";
  store.createStudySet("脑图鼠标验收");
  for (const [id, x, y, parentId] of [["a", 110, 160, null], ["b", 390, 160, "a"], ["c", 675, 160, null]]) {
    store.addNode({ id, x, y, parentId, title: id, canvasId: store.activeCanvasId, collapsed: false });
  }
  store.updateCanvas(store.activeCanvasId, { display: { cardWidth: 160 } });
  const mount = async () => {
    const map = new MindmapRenderer(plugin, { nativeChrome: true });
    map.mount(host);
    await frame();
    return map;
  };
  const map = await mount();
  const scroll = query(".ms-mindmap");
  const viewport = () => [scroll.scrollLeft, scroll.scrollTop];
  const blank = (canvas = scroll) => {
    const rect = canvas.getBoundingClientRect();
    return { x: Math.round(rect.left + 32), y: Math.round(rect.top + 40) };
  };
  const pointOnNode = id => {
    const rect = node(id).getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  };
  function pointer(type, target, point, init = {}) {
    const { pointerId = 17, button = 0, pointerType = "mouse", ...modifiers } = init;
    const buttons = type === "pointermove" || type === "pointerdown" ? [1, 4, 2][button] : 0;
    return !target.dispatchEvent(new PointerEvent(type, {
      pointerId, pointerType, button, buttons, isPrimary: pointerId !== 19,
      clientX: point.x, clientY: point.y, bubbles: true, cancelable: true, ...modifiers,
    }));
  }
  const drag = (target, from, to, init) => {
    pointer("pointerdown", target, from, init);
    pointer("pointermove", window, to, init);
    pointer("pointerup", window, to, init);
  };
  const wheel = init => !scroll.dispatchEvent(new WheelEvent("wheel", {
    clientX: 360, clientY: 340, bubbles: true, cancelable: true, ...init,
  }));
  const key = (target, type) => !target.dispatchEvent(new KeyboardEvent(type, {
    code: "Space", key: " ", bubbles: true, cancelable: true,
  }));
  const context = (target, point, init = {}) => {
    const Constructor = init.pointerId ? PointerEvent : MouseEvent;
    target.dispatchEvent(new Constructor("contextmenu", {
      button: 2, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true, ...init,
    }));
  };
  const marq = (first, last) => {
    const left = node(first).getBoundingClientRect(), right = node(last).getBoundingClientRect();
    return [{ x: left.left - 8, y: left.top - 8 }, { x: right.right + 8, y: Math.max(left.bottom, right.bottom) + 8 }];
  };

  await check("旧设置和触控板默认交互", async () => {
    equal(DEFAULT_SETTINGS.mindmapMouseMode, "trackpad", "默认模式");
    equal(store.settings.mindmapMouseMode, "trackpad", "旧设置加载");
    const start = blank();
    const before = viewport();
    drag(scroll, start, { x: start.x + 13, y: start.y + 9 });
    equal(viewport(), [before[0] - 13, before[1] - 9], "左键平移");
    const panned = viewport();
    assert(wheel({ deltaX: 11, deltaY: 16 }), "双轴滚动由画布接收");
    equal(viewport(), [panned[0] + 11, panned[1] + 16], "双轴滚动保持原比例");
    assert(!wheel({ deltaY: 20 }), "单轴滚动交给浏览器");
    equal(map.captureViewport().scale, 1, "无修饰滚轮保持原比例");
    assert(wheel({ ctrlKey: true, deltaY: -12 }), "Ctrl+滚轮由画布接收");
    await frame();
    assert(map.captureViewport().scale > 1, "Ctrl+滚轮缩放");
    const zoomed = viewport();
    drag(scroll, start, { x: start.x + 36, y: start.y + 22 }, { button: 2 });
    equal(viewport(), zoomed, "右键按下不平移");
    context(scroll, start);
    assert(button(menu(), "新建卡片"), "空白菜单");
    menu().remove();
    context(node("a"), pointOnNode("a"));
    assert(button(menu(), "节点评论"), "节点菜单");
    menu().remove();
  });

  await check("设置页、功能搜索与脑图工具菜单双向持久化", async () => {
    const tab = new MarginStudySettingTab(app, plugin);
    tab.display();
    const setting = [...tab.containerEl.querySelectorAll(".setting-item")].find(item =>
      item.querySelector(".setting-item-name").textContent === "脑图鼠标操作模式");
    const select = setting.querySelector("select");
    equal([...select.options].map(option => option.value), ["trackpad", "mouse"], "设置选项");
    equal(select.value, "trackpad", "下拉默认值");
    assert(queryFeatures("脑图鼠标").some(item => item.id === "settings.mindmap-mouse-mode"), "搜索索引");
    select.value = "mouse";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await store.flush();
    equal((await reload()).settings.mindmapMouseMode, "mouse", "设置页保存后重载");
    const tools = () => {
      query(".ms-native-canvas-menu").click();
      button(menu(), "管理脑图").click();
      button(document.querySelector(".ms-modal"), "工具 ▸").click();
      return menu();
    };
    equal(button(tools(), "桌面鼠标模式").getAttribute("aria-checked"), "true", "菜单反映设置页更改");
    button(menu(), "触控板优先").click();
    await store.flush();
    equal((await reload()).settings.mindmapMouseMode, "trackpad", "菜单保存后重载");
    equal(button(tools(), "触控板优先").getAttribute("aria-checked"), "true", "菜单反映当前模式");
    button(menu(), "桌面鼠标模式").click();
    await frame();
  });

  await check("缩放和滚动后的框选、实时求交与修饰键并集", () => {
    map.restoreViewport({ scale: 1.25, x: 50, y: 72 });
    const [from, to] = marq("a", "b");
    const startScroll = viewport();
    pointer("pointerdown", scroll, from);
    pointer("pointermove", window, { x: from.x + 4, y: from.y });
    assert(!query(".ms-lasso"), "4 px 不启动框选");
    pointer("pointermove", window, to);
    const rect = query(".ms-lasso").getBoundingClientRect();
    assert(Math.abs(rect.left - from.x) < 0.1 && Math.abs(rect.right - to.x) < 0.2, "框选矩形使用视口坐标");
    equal(selected(), ["a", "b"], "拖动实时命中");
    const [, aEnd] = marq("a", "a");
    pointer("pointermove", window, aEnd);
    equal(selected(), ["a"], "框选缩回时移除离开矩形的卡片");
    pointer("pointerup", window, to);
    equal(selected(), ["a", "b"], "松手使用最终坐标");
    equal(query(".ms-node-toolbar").dataset.selection, "2", "多选工具条同步");
    assert(query(".ms-node-toolbar").checkVisibility(), "多选工具条可见");
    assert(!query(".ms-lasso"), "松手移除框选矩形");
    equal(viewport(), startScroll, "左键框选不平移");

    const [cStart, cEnd] = marq("c", "c");
    const point = blank();
    for (const modifier of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      drag(scroll, cStart, cEnd, modifier);
      equal(selected(), ["a", "b", "c"], "修饰键框选追加选区");
      drag(scroll, from, to);
    }
    map.toggleSceneMultiSelect();
    drag(scroll, cStart, cEnd);
    equal(selected(), ["a", "b", "c"], "多选模式追加选区");
    map.toggleSceneMultiSelect();
    drag(scroll, from, to);
    drag(scroll, point, point, { shiftKey: true });
    equal(selected(), ["a", "b"], "带修饰的空白点击保留选区");
    drag(scroll, point, point);
    equal(selected(), [], "空白点击取消选区");
    drag(scroll, from, to);
  });

  await check("中键从空白、节点和连线上平移并保留选区", () => {
    for (const mode of ["trackpad", "mouse"]) {
      store.settings.mindmapMouseMode = mode;
      for (const target of [scroll, node("a"), query('path[data-branch-node="b"]')]) {
        const position = viewport(), point = blank();
        assert(pointer("pointerdown", target, point, { button: 1 }), "中键阻止默认 pointerdown");
        for (const type of ["mousedown", "auxclick"]) {
          assert(!target.dispatchEvent(new MouseEvent(type, { button: 1, cancelable: true, bubbles: true })), type + " 阻止默认行为");
        }
        const end = { x: point.x + 7, y: point.y - 9 };
        pointer("pointermove", window, end, { button: 1 });
        pointer("pointerup", window, end, { button: 1 });
        equal(viewport(), [position[0] - 7, position[1] + 9], "中键平移");
        equal(selected(), ["a", "b"], "中键平移保留选区");
      }
    }
  });

  await check("桌面滚轮定点缩放与 Shift 平移", async () => {
    const scale = map.captureViewport().scale;
    const world = query(".ms-mindmap-world");
    const atCursor = () => {
      const rect = world.getBoundingClientRect();
      const ratio = map.captureViewport().scale;
      return [(360 - rect.left) / ratio, (340 - rect.top) / ratio];
    };
    const anchor = atCursor();
    assert(wheel({ deltaY: -14 }), "无修饰滚轮启动缩放");
    await frame();
    assert(map.captureViewport().scale > scale, "滚轮直接缩放");
    assert(atCursor().every((pos, i) => Math.abs(pos - anchor[i]) < 1), "鼠标锚点保持");
    const beforeShift = viewport();
    const zoomed = map.captureViewport().scale;
    assert(wheel({ shiftKey: true, deltaY: 21 }), "Shift 纵向滚轮启动水平滚动");
    equal(viewport(), [beforeShift[0] + 21, beforeShift[1]], "纵向滚轮映射到水平");
    assert(wheel({ shiftKey: true, deltaX: 3, deltaY: 4 }), "Shift 双轴滚轮启动平移");
    equal(viewport(), [beforeShift[0] + 24, beforeShift[1] + 4], "保留双轴分量");
    equal(map.captureViewport().scale, zoomed, "Shift 保持比例");
    wheel({ metaKey: true, deltaY: 8 });
    await frame();
    assert(map.captureViewport().scale < zoomed, "Cmd+滚轮继续缩放");
  });

  await check("右键拖拽和短按兼容两种菜单事件时序", () => {
    for (const [target, early, start] of [[scroll, true, blank()], [node("b"), false, pointOnNode("b")]]) {
      const before = viewport(), up = { x: start.x + 3, y: start.y + 4 };
      pointer("pointerdown", target, start, { button: 2 });
      if (early) context(target, start, { pointerId: 17 });
      assert(!menu(), "按下右键时菜单未提前打开");
      pointer("pointermove", window, { x: start.x + 4, y: start.y }, { button: 2 });
      equal(viewport(), before, "未到 5 px 不平移");
      pointer("pointermove", window, up, { button: 2 });
      pointer("pointerup", window, up, { button: 2 });
      if (!early) context(target, up, { pointerId: 17 });
      equal(viewport(), [before[0] - 3, before[1] - 4], "达到 5 px 开始平移");
      equal(selected(), ["a", "b"], "右键拖拽保留选区");
      assert(!menu(), "右键拖拽不打开菜单");
    }
    for (const [target, label, start] of [[scroll, "新建卡片", blank()], [node("c"), "节点评论", pointOnNode("c")]]) {
      menu()?.remove();
      const before = viewport(), shownBefore = shown, up = { x: start.x + 4, y: start.y };
      pointer("pointerdown", target, start, { button: 2 });
      context(target, start, { pointerId: 17 });
      assert(!menu(), "短按菜单等到松手");
      pointer("pointerup", window, up, { button: 2 });
      equal(viewport(), before, "短按不平移");
      assert(button(menu(), label), "短按打开预期菜单");
      equal(menuPosition, { x: up.x, y: up.y }, "菜单定位到松手位置");
      context(target, up, { pointerId: 17 });
      equal(shown, shownBefore + 1, "松手后的原生菜单事件不重复打开");
      menu().remove();
      context(target, up);
      assert(button(menu(), label), "冷却期独立合成菜单仍可打开");
      menu().remove();
    }
    equal(selected(), ["a", "b", "c"], "短按节点进入菜单选区");
    context(node("a"), pointOnNode("a"), { button: -1 });
    assert(button(menu(), "节点评论"), "键盘触发菜单");
    menu().remove();
  });

  await check("双模式 Space 临时平移与输入防护", () => {
    const input = document.createElement("input");
    scroll.append(input);
    for (const mode of ["mouse", "trackpad"]) {
      store.settings.mindmapMouseMode = mode;
      for (const target of [scroll, node("b")]) {
        const position = viewport(), point = blank();
        target.focus({ preventScroll: true });
        assert(key(target, "keydown"), "Space 不滚动页面");
        equal(scroll.style.cursor, "grab", "Space 按下提示平移");
        drag(target, point, { x: point.x + 11, y: point.y + 7 });
        equal(viewport(), [position[0] - 11, position[1] - 7], "按住 Space 时左键平移");
        equal(selected(), ["a", "b", "c"], "Space 平移保留选区");
        key(window, "keyup");
        equal(scroll.style.cursor, "", "松开 Space 恢复光标");
      }
      input.focus({ preventScroll: true });
      assert(!key(input, "keydown"), "输入框中的 Space 保留");
      scroll.focus({ preventScroll: true });
      const modal = document.createElement("div");
      modal.className = "ms-modal-bg";
      document.body.append(modal);
      assert(!key(scroll, "keydown"), "存在模态框时不进入临时平移");
      modal.remove();
      key(scroll, "keydown");
      window.dispatchEvent(new Event("blur"));
      equal(scroll.style.cursor, "", "切出窗口清除 Space 状态");
    }
    input.remove();
    node("b").focus({ preventScroll: true });
    key(node("b"), "keydown");
    key(node("b"), "keyup");
    equal(selected(), ["b"], "单独按 Space 保留键盘选卡行为");
  });

  await check("框选在取消、失焦、捏合和卸载时清理", async () => {
    store.settings.mindmapMouseMode = "mouse";
    const [start, end] = marq("a", "a");
    const startMarquee = target => {
      pointer("pointerdown", target, start);
      pointer("pointermove", window, end);
      assert(query(".ms-lasso"), "拖动显示框选框");
    };
    startMarquee(scroll);
    pointer("pointercancel", window, end);
    assert(!query(".ms-lasso"), "pointercancel 移除框选框");
    startMarquee(scroll);
    window.dispatchEvent(new Event("blur"));
    assert(!query(".ms-lasso"), "blur 移除框选框");
    startMarquee(scroll);
    pointer("pointerdown", scroll, start, { pointerId: 18, pointerType: "touch" });
    pointer("pointerdown", scroll, end, { pointerId: 19, pointerType: "touch" });
    assert(!query(".ms-lasso"), "双指捏合移除框选框");
    pointer("pointerup", window, start, { pointerId: 18, pointerType: "touch" });
    pointer("pointerup", window, end, { pointerId: 19, pointerType: "touch" });
    map.destroy();

    const added = [];
    const types = new Set(["keyup", "blur", "pointermove", "pointerup", "pointercancel"]);
    const add = window.addEventListener, remove = window.removeEventListener;
    window.addEventListener = function (type, listener, options) {
      if (types.has(type)) added.push({ listener, type, options });
      return add.call(this, type, listener, options);
    };
    window.removeEventListener = function (type, listener, options) {
      const index = added.findIndex(entry => entry.listener === listener && entry.type === type && entry.options === options);
      if (index >= 0) added.splice(index, 1);
      return remove.call(this, type, listener, options);
    };
    try {
      const disposable = await mount();
      const canvas = query(".ms-mindmap"), root = query(".ms-mindmap-root");
      startMarquee(canvas);
      equal(added.length, 4, "框选临时绑定四个窗口监听器");
      key(canvas, "keydown");
      equal(added.length, 6, "Space 激活时临时绑定键盘和失焦监听器");
      disposable.destroy();
      assert(!root.querySelector(".ms-lasso"), "卸载清理分离 DOM 中的框选框");
      equal(added.length, 0, "卸载移除窗口监听器");
    } finally {
      window.addEventListener = add;
      window.removeEventListener = remove;
    }
  });

  window.prepareBrowserInput = async () => {
    store.settings.mindmapMouseMode = "trackpad";
    const liveMap = await mount();
    const canvas = query(".ms-mindmap");
    liveMap.restoreViewport({ scale: 1, x: 0, y: 0 });
    node("a").click();
    window.inputState = () => ({
      x: canvas.scrollLeft, y: canvas.scrollTop, selected: selected(), scale: liveMap.captureViewport().scale,
    });
    window.prepareSpace = () => {
      canvas.focus({ preventScroll: true });
      assert(key(canvas, "keydown"), "Space 进入平移");
      const point = pointOnNode("b");
      equal(document.elementFromPoint(point.x, point.y).closest(".ms-node")?.dataset.id, "b", "指针命中未选节点");
      return point;
    };
    return blank(canvas);
  };
  return results;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const [workspaceHost, searchHost, fakePdf, css] = await Promise.all([
  readFile(join(root, "src/workspace/obsidian-fixture.txt"), "utf8"),
  readFile(join(root, "src/search/feature-obsidian.txt"), "utf8"),
  readFile(join(root, "src/documents/acceptance-fixtures/fakePdf.txt"), "utf8"),
  readFile(join(root, "styles.css"), "utf8"),
]);
const obsidian = workspaceHost.replace(
  "export class Setting { constructor(_container:any){} }",
  () => searchHost.slice(searchHost.indexOf("export class Setting"), searchHost.indexOf("export class PluginSettingTab")),
);
const { outputFiles } = await build({
  stdin: {
    contents: `
      import { Menu } from "obsidian";
      import { DEFAULT_SETTINGS } from "./src/types";
      import { Store } from "./src/model/store";
      import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
      import { MarginStudySettingTab } from "./src/settings";
      import { queryFeatures } from "./src/search/featureSearch";
      window.runAcceptance = (${acceptance});
    `,
    resolveDir: root, sourcefile: "mindmap-mouse-mode-fixture.js", loader: "js",
  },
  bundle: true, format: "esm", platform: "browser", target: "chrome120", write: false,
  plugins: [{
    name: "mouse-mode-host",
    setup(builder) {
      builder.onResolve({ filter: /^(?:obsidian|crypto|https?)$|\/pdfjs$/ }, args => ({ namespace: "fixture", path: args.path }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => {
        if (path === "obsidian") return { contents: obsidian, loader: "ts" };
        if (path === "crypto") return { contents: "export function createHash(){throw new Error('此场景无需散列文件');}" };
        if (path.endsWith("/pdfjs")) return { contents: fakePdf, loader: "ts" };
        return { contents: "export function request(){throw new Error('此场景无需访问外部网络');}" };
      });
    },
  }],
});
const assets = new Map([
  ["/", ["text/html; charset=utf-8", '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>脑图鼠标模式验收</title><link rel="stylesheet" href="/styles.css"><main id="fixtures" style="width:1040px;height:660px;margin:16px"></main><script type="module" src="/fixture.js"></script>']],
  ["/styles.css", ["text/css", css]],
  ["/fixture.js", ["text/javascript", outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const browser = (...args) => runBrowser("marginstudy-mindmap-mouse-mode-" + process.pid, ...args);
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "860");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "typeof window.runAcceptance === 'function'");
  const result = JSON.parse((await browser("eval", "window.runAcceptance()")).stdout);
  for (const row of result) console.log(row.passed ? "PASS" : "FAIL", row.name, row.error ?? "");
  assert.deepEqual([result.length, result.filter(row => row.passed).length], [8, 8]);
  const evaluate = async source => JSON.parse((await browser("eval", source)).stdout);
  const mouse = (type, options) => browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({ type, ...options }));
  const blank = await evaluate("window.prepareBrowserInput()");
  const beforeWheel = await evaluate("window.inputState()");
  await mouse("mouseWheel", { ...blank, deltaX: 0, deltaY: 28 });
  await browser("wait", "--fn", "window.inputState().y > " + beforeWheel.y);
  const beforePan = await evaluate("window.inputState()");
  assert.equal(beforePan.scale, 1, "触控板无修饰单轴滚轮原生滚动");
  const point = await evaluate("window.prepareSpace()");
  const end = { x: point.x + 18, y: point.y + 10 };
  await mouse("mousePressed", { ...point, button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseMoved", { ...end, buttons: 1 });
  await mouse("mouseReleased", { ...end, button: "left", buttons: 0, clickCount: 1 });
  assert.deepEqual(await evaluate("window.inputState()"), { ...beforePan, x: beforePan.x - 18, y: beforePan.y - 10 });
  console.log("PASS Chromium 原生滚轮与 Space 平移后 click 保留选区");
} finally {
  await browser("close").catch(() => {});
  await new Promise(done => server.close(done));
}
