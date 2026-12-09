/**
 * [INPUT]: 真实 Store、脑图渲染器、摘录控制器和公开内存夹具。
 * [OUTPUT]: FB6-01 分支行为、几何和单次撤重的浏览器断言。
 * [POS]: 在隔离宿主验证分支编辑、共享主干和 SVG 导出。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

async function runCases() {
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const host = document.querySelector("#fixtures");
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const equal = (actual, expected, message) => {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
      message + "。实际 " + JSON.stringify(actual) + "，预期 " + JSON.stringify(expected));
  };
  const get = (selector, parent = host) => {
    const result = parent.querySelector(selector);
    assert(result, "缺少 " + selector);
    return result;
  };
  const node = id => get('.ms-node[data-id="' + id + '"]');
  const path = (id, parent = host) => get('path[data-branch-node="' + id + '"]', parent);
  const rect = id => {
    const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = node(id);
    return { x, y, width, height };
  };
  const button = (name, parent = document) => {
    const result = [...parent.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name);
    assert(result && !result.disabled, "缺少可用按钮 " + name);
    return result;
  };
  const capsule = () => get(".ms-native-canvas-menu").click();
  const menu = name => button(name, get("#test-menu", document));
  const tools = name => {
    capsule();
    menu("管理脑图").click();
    button("工具 ▸", get(".ms-modal", document)).click();
    menu(name).click();
  };
  const panel = () => {
    capsule();
    menu("分支样式与外观…").click();
    return get(".ms-modal", document);
  };
  const press = (id, key) => {
    node(id).click();
    node(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  const assertClear = () => {
    const ids = [...host.querySelectorAll(".ms-node[data-id]")].map(element => element.dataset.id);
    for (const [index, id] of ids.entries()) for (const other of ids.slice(index + 1)) {
      assert(!overlaps(rect(id), rect(other)), id + " 与 " + other + " 重叠");
    }
  };
  const assertPathClear = (id, blockers) => {
    const edge = path(id), length = edge.getTotalLength();
    for (const blocker of blockers) {
      const { x, y, width, height } = rect(blocker);
      for (let offset = 0; offset <= Math.ceil(length); offset++) {
        const p = edge.getPointAtLength(Math.min(offset, length));
        assert(p.x <= x || p.x >= x + width || p.y <= y || p.y >= y + height, id + " 的线穿过 " + blocker);
      }
    }
  };

  let activeMap;
  let activeReader;
  async function fresh(rows, settings = {}) {
    const docPath = "branches.pdf";
    const file = new TFile(docPath);
    const files = new Map();
    const app = { vault: { configDir: ".obsidian", getFiles: () => [file],
      getAbstractFileByPath: path => path === docPath ? file : null,
      adapter: {
        exists: async path => files.has(path),
        mkdir: async path => files.set(path, ""),
        read: async path => files.get(path),
        write: async (path, data) => files.set(path, data),
        remove: async path => files.delete(path),
      } } };
    const storage = { app, loadData: async () => null, saveData: async () => {} };
    const store = new Store(storage);
    await store.load();
    store.settings.mindmapNodeMenuTrigger = "select";
    const studySet = store.createStudySet("FB6-01", [docPath]);
    const canvasId = store.activeCanvasId;
    Object.assign(store.settings, settings);
    for (const [id, parentId, x, y, layout] of rows) {
      store.addNode({ id, title: id, docPath, parentId, canvasId, x, y, layout, collapsed: false });
    }
    const plugin = { app, store, refreshSidebar() {}, refreshMindmap: () => map.requestRender(false), studyWorkspace: {
      getMindmapNodeBounds: id => map.getNodeBounds(id),
    } };
    const map = new MindmapRenderer(plugin, { nativeChrome: true });
    activeMap = map;
    map.mount(host);
    await frame();
    const snapshot = () => JSON.stringify({ nodes: store.nodes, cards: store.cards, display: store.canvases[0].display });
    const revision = () => store.getLibraryHistoryState().revision;
    const undo = async (before, priorRevision) => {
      equal(revision(), priorRevision + 1, "一次修改对应一条库历史");
      assert(store.undoLibraryChange(), "单次库撤销可用");
      await frame();
      equal(snapshot(), before, "一次库撤销恢复层级、顺序、坐标和画布显示设置");
    };
    return { store, map, plugin, canvasId, studySet, docPath, snapshot, revision, undo };
  }

  class ExcerptReader extends BaseAnnotationController {
    getScrollContainer() { return host; }
    getBodyEl() { return host; }
    resolveSelection() { return null; }
    renderOne() {}
    removeAnnotationEl() {}
    flashAnnotation() {}
    resolveVoiceTarget() { return null; }
    commitVoice() {}
    setupPen() {}
    teardownPen() {}
    resolveOverlaySurface() { return null; }
    getOverlaySurface() { return null; }
    excerpt(text) {
      this.pushAnnotation({
        id: "ann-" + text, docPath: this.docPath, docKind: "pdf", page: 1,
        rects: [{ x: 10, y: 10, w: 100, h: 12 }], text, type: "highlight",
        color: "#ffd54f", createdAt: "2026-12-07",
      }, { forceCard: true, showPopup: false });
    }
  }

  const branched = [
    ["root", null, 70, 140], ["first", "root", 385, 140], ["second", "root", 370, 255],
  ];
  const checks = [
    ["摘录与快捷键", async () => {
      const { store, plugin, canvasId, studySet, docPath, snapshot, revision, undo } = await fresh(branched, {
        layout: "logic", autoNodeOnCard: true,
      });
      const reader = activeReader = new ExcerptReader(plugin);
      await reader.loadForDoc(docPath);
      const setParent = nodeId => store.updateStudySet(studySet.id, { excerptDestination: { mode: "parent", canvasId, nodeId } });
      setParent("first");
      let before = snapshot(), prior = revision();
      const startY = rect("second").y;
      reader.excerpt("第一分支摘录");
      await frame();
      equal(revision(), prior, "阅读器接管撤销时库历史不增");
      equal(rect("first").x, rect("second").x, "首次摘录对齐兄弟列");
      let excerpt = store.nodes.find(item => item.cardId);
      equal(excerpt.parentId, "first", "摘录落在指定分支");
      const firstExcerpt = excerpt.id;
      const after = snapshot();
      await reader.undoLastEdit();
      await frame();
      equal(snapshot(), before, "阅读器一次撤销恢复全部旧节点坐标与顺序");
      await reader.redoLastEdit();
      await frame();
      equal(snapshot(), after, "阅读器一次重做恢复全部新坐标与摘录");

      setParent("second");
      reader.excerpt("第二分支摘录");
      await frame();
      assert(store.nodes.some(item => item.cardId && item.parentId === "second"), "第二次摘录未接入第二分支");
      before = snapshot(); prior = revision();
      press("first", "Tab");
      await frame();
      const tabChild = store.nodes.find(item => item.title === "新节点");
      equal(tabChild.parentId, "first", "Tab 在首分支添加子节点");
      assert(rect("second").y > startY, "首分支增长后第二分支向下让位");
      equal(rect(tabChild.id).x, rect(firstExcerpt).x, "同层摘录与快捷键节点对齐");
      assertClear();
      for (const id of ["first", "second", firstExcerpt, tabChild.id]) {
        assertPathClear(id, [...host.querySelectorAll(".ms-node[data-id]")].map(item => item.dataset.id)
          .filter(other => other !== id && other !== store.getNode(id).parentId));
      }
      await undo(before, prior);
      before = snapshot(); prior = revision();
      press(firstExcerpt, "Enter");
      await frame();
      const sibling = store.nodes.find(item => item.title === "新节点");
      equal([sibling.parentId, rect(sibling.id).x], ["first", rect(firstExcerpt).x], "Enter 新建同级节点并对齐");
      assertClear();
      await undo(before, prior);

      before = snapshot(); prior = revision();
      excerptMarkdownSelection(plugin, new TFile("notes.md"), "Markdown 选区追加一条摘录");
      await frame();
      excerpt = store.nodes.find(item => item.docPath === "notes.md");
      equal(excerpt.parentId, "second", "Markdown 选区也接入指定树");
      assertClear();
      await undo(before, prior);
      return "PDF 摘录交替接入两枝，阅读器撤重恢复坐标，Tab/Enter 与 Markdown 一次撤销";
    }],
    ["改挂与调序", async () => {
      const { store, map, canvasId, snapshot, revision, undo } = await fresh([
        ...branched, ["movable", "first", 660, 170], ["prior", null, 540, 365, "org"],
        ["prior-child", "prior", 590, 515], ["unrelated", null, 95, 620],
      ], { layout: "logic" });
      map.restoreViewport({ scale: 0.7, x: 0, y: 0 });
      store.updateCanvas(canvasId, { display: { branchDensity: "relaxed" } });
      await frame();
      const drag = async (from, to) => {
        const source = node(from), start = source.getBoundingClientRect(), target = node(to).getBoundingClientRect();
        const pointer = { pointerId: 1, pointerType: "mouse", button: 0, bubbles: true, cancelable: true };
        source.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1, clientX: start.left + 30, clientY: start.top + 20 }));
        const point = { clientX: target.left + target.width / 2, clientY: target.top + target.height * 0.1 };
        window.dispatchEvent(new PointerEvent("pointermove", { ...pointer, ...point, buttons: 1 }));
        await new Promise(resolve => requestAnimationFrame(resolve));
        assert(node(to).dataset.dropAction === "reparent", "目标外缘应显示改挂");
        window.dispatchEvent(new PointerEvent("pointerup", { ...pointer, ...point }));
      };
      for (const [layout, axis, gap] of [["org", "y", 56], ["left", "x", 48]]) {
        store.updateNode("prior", { layout });
        await frame();
        const before = snapshot(), prior = revision(), bystander = rect("unrelated");
        await drag("movable", "prior");
        await frame();
        equal(store.getNode("movable").parentId, "prior", "拖拽改挂层级");
        const parent = rect("prior"), child = rect("movable");
        const measured = axis === "y" ? child.y - parent.y - parent.height : parent.x - child.x - child.width;
        assert(Math.abs(measured - gap * 1.32) <= 1, layout + " 未按配置方向与密度排列，实测 " + measured);
        equal(rect("unrelated"), bystander, "改挂保持无关根坐标");
        assertClear();
        await undo(before, prior);
      }
      for (const [name, id, beforeId] of [["向上移动", "second", "first"], ["向下移动", "first", "second"]]) {
        const before = snapshot(), prior = revision();
        node(id).click();
        tools(name);
        await frame();
        assert(store.getNode("second").order < store.getNode("first").order, name + " 顺序没有改变");
        assert(rect("second").y < rect("first").y, id + " 与 " + beforeId + " 未交换视图位置");
        assertClear();
        await undo(before, prior);
      }
      return "org/left 按 1.32 倍间距改挂，菜单上下调序同步交换视觉顺序，逐次撤销";
    }],
    ["调序回退净空", async () => {
      const { store, snapshot, revision, undo } = await fresh([
        ["root", null, 60, 100, "logic"], ["tall", "root", 500, 100],
        ["short", "root", 500, 300], ["below", null, 500, 360], ["blocker", null, 230, 100],
      ]);
      const sizes = document.createElement("style");
      sizes.textContent = '#fixtures .ms-node { box-sizing: border-box; width: 120px !important; height: 40px !important; min-height: 0 !important; }'
        + ' #fixtures .ms-node[data-id="tall"] { height: 100px !important; }';
      host.append(sizes);
      await frame();
      const height = id => rect(id).height;
      equal([rect("root").width, height("tall"), height("short")], [120, 100, 40], "实测复核场景卡片尺寸");
      const upperLeft = ({ x, y }) => [x, y];
      for (const [belowY, willSwap] of [[360, false], [403, false], [404, true]]) {
        if (rect("below").y !== belowY) store.updateNode("below", { y: belowY });
        await frame();
        assertClear();
        const measured = store.nodes.map(item => ({
          ...item, ...rect(item.id), order: item.id === "short" ? 0 : item.id === "tall" ? 1 : item.order,
        }));
        equal(layoutTreeSubtreeGuarded(measured, "root", store.settings.layout), null, "独立卡阻挡整树重排");
        const original = ["tall", "short"].map(id => upperLeft(rect(id)));
        const before = snapshot(), prior = revision();
        node("short").click();
        tools("向上移动");
        await frame();
        assertClear();
        assert(rect("below").y - rect("tall").y - height("tall") >= 4, "换位后高卡至少留出 4px");
        equal(["tall", "short"].map(id => upperLeft(rect(id))), willSwap ? original.slice().reverse() : original,
          "有足够净空才交换两兄弟坐标");
        equal([store.getNode("short").order, store.getNode("tall").order], [0, 1], "落盘顺序已调整");
        equal([upperLeft(rect("blocker")), upperLeft(rect("below"))], [[230, 100], [500, belowY]], "无关卡坐标保持");
        await undo(before, prior);
      }
      return "覆盖重叠、3px 与 4px 净空，独立卡坐标保持，每种情况一步撤销";
    }],
    ["邻树与折叠", async () => {
      const { store, canvasId, snapshot, revision, undo } = await fresh([
        ["root", null, 30, 70, "logic"], ["peer", null, 310, 70],
      ]);
      store.updateCanvas(canvasId, { display: { cardWidth: 230 } });
      await frame();
      let before = snapshot(), prior = revision();
      const peer = rect("peer");
      press("root", "Tab");
      await frame();
      const child = store.nodes.find(item => item.parentId === "root");
      assert(rect(child.id).y >= peer.y + peer.height, "碰撞时应保留单点避让位置");
      equal(rect("peer"), peer, "避让时无关树坐标不变");
      assertClear();
      await undo(before, prior);
      store.removeNode("peer");
      for (const [id, parentId, x, y] of [
        ...branched.slice(1), ["top-child", "first", 665, 140], ["top-child-2", "first", 665, 350],
      ]) store.addNode({ id, parentId, x, y, title: id, canvasId });
      capsule();
      menu("一键排列整理").click();
      await frame();
      before = snapshot(); prior = revision();
      const expandedY = rect("second").y;
      get('button[title="折叠/展开"]', node("first")).click();
      await frame();
      assert(!host.querySelector('[data-id="top-child"]') && rect("second").y < expandedY, "折叠时应收拢下方分支");
      const collapsed = snapshot();
      await undo(before, prior);
      assert(store.redoLibraryChange(), "可重做折叠");
      await frame();
      equal(snapshot(), collapsed, "重做同步折叠与坐标");
      prior = revision();
      node("first").click();
      button("更多", get(".ms-node-toolbar")).click();
      menu("展开").click();
      await frame();
      assert(node("top-child").isConnected && rect("second").y === expandedY, "展开时下方分支重新让位");
      await undo(collapsed, prior);
      before = snapshot(); prior = revision();
      tools("全部折叠");
      await frame();
      equal(host.querySelectorAll(".ms-node").length, 1, "全部折叠只显示根");
      await undo(before, prior);
      return "无关根有碰撞时单点落位，单枝折叠和展开、全部折叠均可原子撤重";
    }],
    ["共享主干与 SVG", async () => {
      const { store, map, plugin } = await fresh([
        ["root", null, 70, 300], ["a", "root", 440, 80], ["b", "root", 465, 185], ["c", "root", 490, 440],
      ]);
      const paths = () => ["a", "b", "c"].map(id => path(id).getAttribute("d"));
      const knees = () => paths().map(d => Number(d.match(/ Q ([\d.]+) /)?.[1]));
      assert(paths().every(d => d.includes(" C ")), "默认 right 保持旧曲线");
      store.settings.defaultBranchConnector = "elbow";
      store.save("workspaceMeta");
      await frame();
      equal(knees(), Array(3).fill(rect("root").x + rect("root").width + 24), "兄弟折线主干横坐标偏差应为 0px");
      for (const id of ["a", "b", "c"]) equal(path(id).dataset.branchStyle, "default", "路由回退不写显式分支样式");
      store.moveNode("a", rect("root").x + rect("root").width + 26, rect("a").y);
      map.updateMovedNodes(["a"]);
      equal(knees(), Array(3).fill(rect("root").x + rect("root").width + 13), "移动端点后同批更新兄弟主干");
      store.settings.defaultBranchConnector = "auto";
      store.settings.layout = "logic";
      store.save("workspaceMeta");
      await frame();
      assert(paths().every(d => d.includes(" Q ")), "全局逻辑图应即时使用折线");
      const create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
      let blob;
      try {
        URL.createObjectURL = value => { blob = value; return create.call(URL, value); };
        HTMLAnchorElement.prototype.click = () => {};
        await exportMindmapPng(plugin);
        button("SVG 矢量", get(".ms-modal", document)).click();
        assert(blob, "SVG 导出必须生成文件");
        const svg = new DOMParser().parseFromString(await blob.text(), "image/svg+xml");
        for (const id of ["a", "b", "c"]) equal(path(id, svg).getAttribute("d"), path(id).getAttribute("d"), id + " 的 SVG 路径字面一致");
      } finally {
        URL.createObjectURL = create;
        HTMLAnchorElement.prototype.click = click;
      }
      return "设置即时生效，三个兄弟共享 0px 偏差主干，移动后全组同步，SVG 字面一致";
    }],
    ["鱼骨与边界", async () => {
      const { store } = await fresh([
        ["root", null, 70, 310, "tree"], ["front", "root", 370, 150],
        ["lower", "root", 610, 450], ["far", "root", 845, 145],
      ]);
      for (const id of ["front", "lower", "far"]) {
        const parent = rect("root"), child = rect(id);
        const startX = parent.x + parent.width, startY = parent.y + parent.height / 2;
        const endX = child.x + child.width / 2, endY = child.y < parent.y ? child.y + child.height : child.y;
        const d = path(id).getAttribute("d");
        assert(d.startsWith("M " + startX + " " + startY) && d.endsWith("L " + endX + " " + endY), "鱼骨端口应接入子卡顶边或底边");
        equal((d.match(/ Q /g) ?? []).length, 1, "每条鱼骨线只有一个拐角");
        const bounds = path(id).getBBox();
        equal([bounds.x, bounds.x + bounds.width], [startX, endX], "路径包围盒横轴无折返");
        assertPathClear(id, ["front", "lower", "far"].filter(other => other !== id));
      }
      const from = { x: 100, y: 100, width: 150, height: 100 };
      for (const [fromPort, toPort, axis, first, second, coord] of [
        ["right", "left", "x", 310, 365, 274], ["left", "right", "x", -100, -160, 76],
        ["bottom", "top", "y", 270, 310, 228], ["top", "bottom", "y", -60, -100, 72],
      ]) {
        const inputs = [first, second].map((value, id) => ({ id, fromId: "root", fromRect: from,
          toRect: { ...from, [axis]: value }, fromPort, toPort, connector: "elbow" }));
        equal([...computeSiblingBusCoords(inputs).values()], [coord, coord], fromPort + " 主干间距公式");
      }
      const tight = computeEdgeGeometry({ from, to: { ...from, x: 256, y: 135 }, fromPort: "right", toPort: "left",
        connector: "elbow", busCoord: 260 });
      equal([tight.c1x, tight.c2x], [253, 253], "主干越过子卡端口时回退中点");
      assert(store.canvases[0].display === undefined, "路由与测量不会产生默认画布字段");
      return "鱼骨路径逐像素采样零穿卡，getBBox 无折返，四个方向与窄间隙公式通过";
    }],
    ["一键入口与规整预设", async () => {
      const { store, snapshot, revision, undo } = await fresh(branched);
      capsule();
      equal(menu("自动整理分支").getAttribute("aria-checked"), "true", "默认打开增量整理");
      menu("自动整理分支").click();
      let dialog = panel();
      const auto = get('input[type="checkbox"]', dialog);
      assert(!auto.checked && auto.labels[0].textContent === "自动整理分支", "菜单与面板共享开关与可访问标签");
      button("关闭", dialog).click();
      const manual = snapshot(), manualRevision = revision();
      const unchanged = rect("second");
      press("first", "Tab");
      await frame();
      equal(rect("second"), unchanged, "关闭自动整理后保留既有兄弟坐标");
      await undo(manual, manualRevision);
      dialog = panel();
      const enabled = get('input[type="checkbox"]', dialog);
      enabled.click();
      equal(store.settings.mindmapAutoLayout, true, "面板开关更新全局设置");
      button("关闭", dialog).click();
      const before = snapshot(), prior = revision();
      dialog = panel();
      button("套用 MarginNote 规整风格", dialog).click();
      await frame();
      equal(store.getNode("root").layout, "logic", "预设设置逻辑图根节点");
      equal(store.canvases[0].display, { branchConnector: "elbow", branchColorMode: "uniform" }, "预设写入画布连线形态与配色");
      equal(rect("first").x, rect("second").x, "预设立即对齐分支");
      equal(path("second").getAttribute("stroke"), "var(--ms-map-edge)", "预设立即显示统一配色");
      await undo(before, prior);
      capsule();
      menu("一键排列整理").click();
      await frame();
      equal(rect("first").x, rect("second").x, "一键入口重排画布");
      await undo(before, prior + 2);
      return "开关同步，规整预设与一键排列即时生效，分别一步撤销";
    }],
  ];

  window.results = [];
  for (const [name, run] of checks) {
    try {
      window.results.push({ name, passed: true, detail: await run() });
    } catch (error) {
      window.results.push({ name, passed: false, detail: error.stack });
    } finally {
      await activeReader?.destroy();
      activeReader = undefined;
      activeMap?.destroy();
      host.replaceChildren();
      document.querySelector("#test-menu")?.remove();
    }
  }
  host.textContent = window.results.map(result => (result.passed ? "PASS " : "FAIL ") + result.name).join(" · ");
  window.done = true;
}

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "fb6-orderly-"));
Object.assign(process.env, { TMPDIR: temporary, TEMP: temporary, TMP: temporary });
try {
  await writeFile(join(temporary, "scenario.txt"), `
import { TFile } from "obsidian";
import { Store } from "__PROJECT__/src/model/store";
import { MindmapRenderer } from "__PROJECT__/src/mindmap/mindmapRenderer";
import { BaseAnnotationController } from "__PROJECT__/src/annot/baseController";
import { excerptMarkdownSelection } from "__PROJECT__/src/documents/markdownQuickExcerpt";
import { computeEdgeGeometry, computeSiblingBusCoords } from "__PROJECT__/src/mindmap/edgeGeometry";
import { layoutTreeSubtreeGuarded } from "__PROJECT__/src/mindmap/branchLayout";
import { exportMindmapPng } from "__PROJECT__/src/export/mindmapExport";
(${runCases.toString()})().catch(error => { window.fatal = error.stack; window.done = true; });
`);
  const result = await runUIAcceptance({
    fixtureName: "../../.tmp/" + basename(temporary) + "/scenario.txt",
    prefix: "mindmap-orderly-branch", label: "FB6-01",
  });
  assert.equal(result.results?.length, 7);
  for (const { name, passed, detail } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail}`);
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporary, { recursive: true, force: true });
}
