/**
 * [INPUT]: 真实 Store、摘录控制器和脑图渲染器，使用公开内存夹具。
 * [OUTPUT]: FB17-03 根坐标、分支方向、碰撞与视口落位断言。
 * [POS]: 通过共用浏览器入口验证摘录写盘坐标和实测节点几何。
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
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const same = (actual, expected, message) => {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
      message + "。实际 " + JSON.stringify(actual) + "，预期 " + JSON.stringify(expected));
  };
  const point = ({ x, y }) => [x, y];
  const docPath = "excerpt-stability.pdf";
  let map;
  let reader;

  class ExcerptReader extends BaseAnnotationController {
    getScrollContainer() { return host; }
    getBodyEl() { return host; }
    renderOne() {}
    setupPen() {}
    teardownPen() {}
    excerpt(text, excerptDestination) {
      const ann = {
        id: "ann-" + text, docPath, docKind: "pdf", page: 1, type: "highlight", text,
        rects: [{ x: 10, y: 10, w: 100, h: 12 }], color: "#ffd54f", createdAt: "2026-12-10",
      };
      this.pushAnnotation(ann, { forceCard: true, showPopup: false, excerptDestination });
      return ann.cardId;
    }
  }

  async function fresh(mode = "mindmap", layout = "right") {
    const file = new TFile(docPath);
    const files = new Map();
    const app = { vault: { configDir: ".obsidian", getFiles: () => [file],
      getAbstractFileByPath: path => path === docPath ? file : null,
      adapter: {
        exists: async path => files.has(path), read: async path => files.get(path),
        mkdir: async path => files.set(path, ""), write: async (path, data) => files.set(path, data),
        remove: async path => files.delete(path),
      } } };
    const store = new Store({ app, loadData: async () => null, saveData: async () => {} });
    await store.load();
    const set = store.createStudySet("FB17-03", [docPath]);
    const canvasId = store.activeCanvasId;
    store.updateStudySet(set.id, { excerptDestination: { mode, canvasId } });
    Object.assign(store.settings, { autoNodeOnCard: true, mindmapAutoLayout: true, layout });
    const plugin = {
      app, store, refreshSidebar() {}, refreshMindmap: () => map.requestRender(false),
      studyWorkspace: {
        getMindmapNodeBounds: id => map.getNodeBounds(id), freeExcerptAnchor: () => map.viewportAnchor(),
      },
    };
    map = new MindmapRenderer(plugin, { nativeChrome: true });
    map.mount(host);
    reader = new ExcerptReader(plugin);
    await reader.loadForDoc(docPath);
    await frame();
    const add = (id, x, y, rest = {}) => store.addNode({
      id, x, y, docPath, canvasId, title: id, parentId: null, collapsed: false, ...rest,
    });
    const excerpt = async (text, detached = false) => {
      const cardId = reader.excerpt(text, detached ? { mode: "last", canvasId } : undefined);
      await frame();
      const node = cardId && store.getNodesByCard(cardId).find(item => item.canvasId === canvasId);
      assert(node, "摘录节点未写入 " + text);
      return node;
    };
    const bounds = id => {
      const box = map.getNodeBounds(canvasId).get(id);
      assert(box, "缺少实测节点 " + id);
      return box;
    };
    return { store, canvasId, add, excerpt, bounds };
  }

  const checks = [
    ["根节点与顶边", async () => {
      const { store, excerpt, bounds } = await fresh();
      const roots = [], positions = [];
      for (let index = 0; index < 8; index++) {
        const child = await excerpt("根节点连续摘录 " + index);
        const root = store.getNode(child.parentId);
        roots.push(point(bounds(root.id)));
        same(roots[index], [40, 40], "文档根移动，第 " + (index + 1) + " 次摘录");
        positions.push(point(bounds(child.id)));
        const children = store.nodes.filter(node => node.parentId === root.id).map(node => bounds(node.id));
        assert(children.length === index + 1 && children.every(box => box.y >= 40), "子树越过画布顶边");
        assert(children.every((box, i) => i === 0 || box.y >= children[i - 1].y + children[i - 1].height), "摘录矩形重叠");
      }
      const root = store.nodes.find(node => !node.parentId);
      const measured = store.nodes.map(node => ({ ...node, ...bounds(node.id) }));
      const arranged = layoutBranches(measured, [root.id], "right", false);
      const children = measured.filter(node => node.parentId === root.id);
      const first = children[0], last = children.at(-1);
      same(arranged.get(root.id).y + bounds(root.id).height / 2,
        (arranged.get(first.id).y + arranged.get(last.id).y + last.height) / 2, "显式整理仍将根垂直居中");
      return { roots, positions };
    }],
    ["双侧增量排列", async () => {
      const result = {};
      for (const style of ["mind", "both"]) {
        const { store, add, excerpt, bounds } = await fresh("mindmap", style);
        add("root", 620, 40);
        add("left", 310, 40, { parentId: "root" });
        add("right", 930, 40, { parentId: "root" });
        await frame();
        const side = (child, root) => child.x + child.width / 2 < root.x + root.width / 2 ? "left" : "right";
        const sides = { left: "left", right: "right" };
        for (let index = 0; index < 4; index++) {
          const node = await excerpt(style + " 摘录 " + index);
          const root = bounds("root");
          same(point(root), [620, 40], style + " 根锚点");
          for (const [id, expected] of Object.entries(sides)) same(side(bounds(id), root), expected, style + " 旧子节点换侧");
          sides[node.id] = side(bounds(node.id), root);
        }
        const measured = store.nodes.map(node => ({ ...node, ...bounds(node.id) }));
        const root = measured[0], first = measured[1];
        const undecided = { ...first, id: "new", x: root.x, y: root.y, order: -1 };
        const positions = layoutBranches([...measured, undecided], [root.id], style, true);
        same(side({ ...undecided, ...positions.get("new") }, { ...root, ...positions.get(root.id) }), "right", style + " 未定侧子节点应按权重或交替分配");
        const explicit = layoutBranches(measured, [root.id], style, false);
        same(side({ ...first, ...explicit.get(first.id) }, { ...root, ...explicit.get(root.id) }), "right", style + " 显式整理应重新分侧");
        result[style] = Object.values(sides);
        await reset();
      }
      return result;
    }],
    ["可见碰撞边界", async () => {
      const { store, canvasId, add, excerpt, bounds } = await fresh("free");
      const anchor = map.viewportAnchor();
      add("hidden", anchor.x, anchor.y, { hidden: true });
      store.addCard({ id: "member", type: "excerpt", front: "组员", groupId: "group",
        docPath, createdAt: "2026-12-10", tags: [], links: [] });
      add("grouped", anchor.x, anchor.y, { cardId: "member" });
      same(collectCanvasNodeBounds(store, canvasId, new Map([["hidden", { ...anchor, width: 230, height: 80 }]])),
        [], "隐藏节点与组员占用了碰撞空间");
      const first = await excerpt("忽略隐藏节点和组员");
      same(point(first), point(anchor), "不可见节点挤开了摘录");
      const nextY = first.y + bounds(first.id).height + NODE_VERTICAL_GAP;
      add("blocker", first.x, nextY);
      await frame();
      const blocker = bounds("blocker"), next = await excerpt("仍避让独立可见卡");
      same(point(next), [first.x, blocker.y + blocker.height + NODE_VERTICAL_GAP], "可见障碍碰撞应推到下方");
      const guarded = layoutTreeSubtreeGuarded([
        { id: "root", parentId: null, x: 40, y: 100, width: 100, height: 100 },
        { id: "child", parentId: "root", x: 400, y: 100, width: 100, height: 100 },
        { id: "visible", parentId: null, x: 188, y: 100, width: 100, height: 100 },
      ], "root", "right");
      same(guarded, null, "同高度独立卡阻挡时返回 null");
      return { anchor: point(anchor), blocker, next: point(next) };
    }],
    ["自由与游离摘录列", async () => {
      const result = [];
      for (const detached of [false, true]) {
        for (const scale of [0.6, 1, 1.5]) {
          const { store, excerpt, bounds } = await fresh(detached ? "last" : "free");
          map.restoreViewport({ scale, x: 12, y: 25 });
          const firstAnchor = map.viewportAnchor();
          const first = await excerpt("同列首条", detached);
          same(point(first), point(firstAnchor), "首条摘录落在视口锚点");
          // 小幅平移改变锚点。后续摘录仍接续刚才的列。
          map.restoreViewport({ scale, x: 90, y: 45 });
          assert(map.viewportAnchor().x !== first.x, "近距离平移须改变视口锚点");
          const second = await excerpt("同列正文较长".repeat(12), detached);
          const third = await excerpt("同列第三条", detached);
          for (const [previous, next] of [[first, second], [second, third]]) {
            same(point(next), [previous.x, previous.y + bounds(previous.id).height + NODE_VERTICAL_GAP],
              "跨视口偏移保持纵列与实测间距");
          }
          map.restoreViewport({ scale, x: 2400, y: 1600 });
          const far = map.viewportAnchor();
          assert(Math.hypot(far.x - third.x, far.y - third.y) > far.viewport.width, "远距离平移须越过一屏");
          const newColumn = await excerpt("远移后新列", detached);
          same(point(newColumn), point(far), "远离旧列须从新视口落位");
          assert(store.nodes.every(node => node.parentId === null && !Object.hasOwn(node, "viewport")), "游离摘录节点只存落点坐标");
          result.push({ detached, scale, column: [first, second, third].map(point), newColumn: point(newColumn) });
          await reset();
        }
      }
      return result;
    }],
    ["视口缩放边界", async () => {
      host.style.width = "180px";
      host.style.height = "225px";
      await fresh("free");
      const scroll = host.querySelector(".ms-mindmap");
      const measured = [];
      for (const scale of [0.1, 6]) {
        map.restoreViewport({ scale, x: -12, y: -15 });
        const view = map.captureViewport(), anchor = map.viewportAnchor();
        const screen = [anchor.x * scale - view.x, anchor.y * scale - view.y];
        for (const [index, size] of [scroll.clientWidth, scroll.clientHeight].entries()) {
          const inset = Math.min(size / 2, 40);
          assert(screen[index] >= inset - 0.01 && screen[index] <= size - inset + 0.01, "极端缩放落点超出视口安全区");
        }
        assert(anchor.x >= 0 && anchor.y >= 0, "落点坐标必须非负");
        same(Object.keys({ ...anchor }), ["x", "y"], "展开落点须舍去临时视口测量");
        measured.push({ scale, screen, anchor: point(anchor) });
      }
      for (const scale of [0, -1, NaN, Infinity, Number.MIN_VALUE]) {
        map.captureViewport = () => ({ scale, x: 1, y: 1 });
        same(map.viewportAnchor(), undefined, "非法或溢出的缩放须回退 " + scale);
      }
      return measured;
    }],
  ];

  async function reset() {
    await reader?.destroy();
    reader = undefined;
    map?.destroy();
    map = undefined;
    host.replaceChildren();
    host.style.width = "";
    host.style.height = "95vh";
  }
  window.results = [];
  for (const [name, run] of checks) {
    try {
      window.results.push({ name, passed: true, detail: await run() });
    } catch (error) {
      window.results.push({ name, passed: false, detail: error.stack });
    } finally {
      await reset();
    }
  }
  host.textContent = window.results.map(({ name, passed }) => (passed ? "PASS " : "FAIL ") + name).join(" · ");
  window.done = true;
}

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "fb17-excerpt-stability-"));
Object.assign(process.env, { TMPDIR: temporary, TEMP: temporary, TMP: temporary });
try {
  await writeFile(join(temporary, "scenario.txt"), `
import { TFile } from "obsidian";
import { Store } from "__PROJECT__/src/model/store";
import { MindmapRenderer } from "__PROJECT__/src/mindmap/mindmapRenderer";
import { BaseAnnotationController } from "__PROJECT__/src/annot/baseController";
import { layoutBranches, layoutTreeSubtreeGuarded } from "__PROJECT__/src/mindmap/branchLayout";
import { collectCanvasNodeBounds, NODE_VERTICAL_GAP } from "__PROJECT__/src/mindmap/nodePlacement";
(${runCases.toString()})().catch(error => { window.fatal = error.stack; window.done = true; });
`);
  const result = await runUIAcceptance({
    fixtureName: "../../.tmp/" + basename(temporary) + "/scenario.txt",
    prefix: "mindmap-excerpt-stability", label: "FB17-03",
  });
  assert.equal(result.results?.length, 5);
  for (const { name, passed, detail } of result.results) {
    console.log(`${passed ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  }
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporary, { recursive: true, force: true });
}
