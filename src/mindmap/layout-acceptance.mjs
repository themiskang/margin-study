/**
 * [INPUT]: 使用分支布局引擎、脑图渲染器、Store 和混合尺寸节点。
 * [OUTPUT]: 验证十种样式坐标、方向、净空和撤销。
 * [POS]: 用合成矩形检查布局几何与持久化边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scratch = new URL("../../.tmp/", import.meta.url);
await mkdir(scratch, { recursive: true });
const temp = await mkdtemp(fileURLToPath(new URL("mindmap-layout-", scratch)));
process.once("exit", () => rmSync(temp, { recursive: true, force: true }));
const stub = join(temp, "obsidian.mjs");
await writeFile(stub, "export class Notice {} export class Menu {} export class ItemView {} export class Plugin {} export class Modal {} export class PluginSettingTab {} export class Setting {} export class TFile {} export class TFolder {} export class Component {} export const MarkdownRenderer = {}; export const Platform = {}; export function sanitizeHTMLToDom() {} export function setIcon() {} export function normalizePath(x){return x} export function addIcon() {}");
await writeFile(join(temp, "unused-network.mjs"), "export function request(){throw new Error('network outside layout fixture')}");
await build({ stdin: { contents: 'export { MindmapRenderer } from "./src/mindmap/mindmapRenderer"; export { layoutBranches } from "./src/mindmap/branchLayout"; export { BRANCH_STYLES } from "./src/types"; export { Store } from "./src/model/store";', resolveDir: resolve("."), loader: "ts" }, outfile: join(temp, "renderer.mjs"), bundle: true, platform: "browser", format: "esm", plugins: [{ name: "host", setup(builder) { builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: stub }));builder.onResolve({ filter: /^(?:http|https|node:http|node:https)$/ }, () => ({ path: join(temp, "unused-network.mjs") })); if (process.env.LAYOUT_BASELINE) builder.onLoad({ filter: /mindmapRenderer\.ts$/ }, async args => ({ contents: await readFile(process.env.LAYOUT_BASELINE, "utf8"), loader: "ts", resolveDir: resolve(args.path, "..") })); } }] });
const { MindmapRenderer, Store, BRANCH_STYLES, layoutBranches } = await import(pathToFileURL(join(temp, "renderer.mjs")));
const make = (id, parentId, width = 230, height = 76, collapsed = false) => ({ id, parentId, title: id, width, height, collapsed, x: 1000 + id.length * 300, y: 1000 });
const shapes = {
  two_roots: [make("a", null), make("a1", "a"), make("a2", "a"), make("b", null), make("b1", "b"), make("b2", "b")],
  tall: [make("root", null), make("tall", "root", 230, 183), make("short", "root"), make("grand", "tall", 230, 94)],
  collapsed: [make("root", null), make("fold", "root", 230, 76, true), make("hidden", "fold", 230, 94), make("hidden2", "fold"), make("sibling", "root")],
  deep_roots: [make("a", null), make("a1", "a"), make("a2", "a1"), make("a3", "a2"), make("b", null), make("b1", "b"), make("b2", "b1"), make("b3", "b2"), make("c", null), make("c1", "c"), make("c2", "c1"), make("c3", "c2")],
};
function overlap(nodes) {
  let pairs = 0, area = 0;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j], intersection = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    if (intersection) { pairs++; area += intersection; }
  }
  return { pairs, area };
}
let failed = false;
for (const [name, fixture] of Object.entries(shapes)) for (const { id: direction } of BRANCH_STYLES) {
  let disk = { nodes: structuredClone(fixture) };
  const files = new Map();
  const store = new Store({ loadData: async () => structuredClone(disk), saveData: async value => { disk = structuredClone(value); }, app: { vault: { adapter: { exists: async name => files.has(name), mkdir: async name => files.set(name, ""), write: async (name, value) => files.set(name, value), read: async name => files.get(name) } } } });
  await store.load();
  store.settings.layout = direction;
  const nodes = () => store.nodes;
  const visible = () => nodes().filter(node => { let parent = nodes().find(candidate => candidate.id === node.parentId); while (parent) { if (parent.collapsed) return false; parent = nodes().find(candidate => candidate.id === parent.parentId); } return true; });
  const element = node => ({ offsetWidth: node.width, offsetHeight: node.height, style: {}, remove() {} });
  const renderer = Object.create(MindmapRenderer.prototype);
  renderer.plugin = { store };
  renderer.options = {};
  renderer.world = { append() {} };
  renderer.nodeEls = new Map(visible().map(node => [node.id, element(node)]));
  renderer.visibleNodes = visible;
  renderer.scopedNodes = nodes;
  renderer.isGroupedMember = () => false;
  renderer.isRecallHierarchyActive = () => false;
  renderer.makeNodeDiv = element;
  const before = JSON.stringify(nodes().map(({ x, y }) => ({ x, y })));
  renderer.autoLayout();
  const result = overlap(nodes()), first = JSON.stringify(nodes().map(({ x, y }) => ({ x, y })));
  const roots = nodes().filter(node => node.parentId === null);
  const separatedRoots = new Set(roots.map(node => node.y)).size === roots.length;
  const orientation = nodes().every(node => {
    const parent = nodes().find(candidate => candidate.id === node.parentId);
    if (!parent) return true;
    if (["right", "logic", "mini"].includes(direction)) return node.x > parent.x + parent.width;
    if (direction === "left") return node.x + node.width < parent.x;
    if (["down", "org"].includes(direction)) return node.y > parent.y + parent.height;
    return true; // 双侧与主轴样式在混合尺寸夹具中单独验证方向。
  });
  const inset = nodes().every(node => node.x >= 40 && node.y >= 40);
  const hiddenMoved = name !== "collapsed" || nodes().find(node => node.id === "hidden").y !== fixture.find(node => node.id === "hidden").y;
  const undo = store.undoLibraryChange() && before === JSON.stringify(nodes().map(({ x, y }) => ({ x, y })));
  renderer.autoLayout();
  const deterministic = first === JSON.stringify(nodes().map(({ x, y }) => ({ x, y })));
  await store.flush();
  const pass = !result.pairs && deterministic && undo && separatedRoots && orientation && hiddenMoved && inset;
  console.log(JSON.stringify({ name, direction, ...result, deterministic, undo, separatedRoots, orientation, hiddenMoved, inset, pass }));
  if (!pass) failed = true;
}
const rich = [
  make("root", null, 180, 80), make("a", "root", 125, 150), make("b", "root", 160, 64),
  make("c", "root", 190, 92), make("a1", "a", 115, 180), make("a2", "a", 125, 55),
  make("b1", "b", 170, 76), make("c1", "c", 80, 60), make("deep", "a1", 90, 85),
];
const signatures = new Set();
for (const { id } of BRANCH_STYLES) {
  const arrange = () => layoutBranches(rich, ["root"], id);
  const positions = arrange();
  assert.deepEqual(positions, arrange(), `${id} deterministic`);
  const nodes = rich.map(node => ({ ...node, ...positions.get(node.id) }));
  const [root, a, b, c, a1, a2, b1, c1] = nodes;
  const below = (parent, child) => child.y > parent.y + parent.height;
  const above = (parent, child) => child.y + child.height < parent.y;
  const rightOf = (parent, child) => child.x > parent.x + parent.width;
  const leftOf = (parent, child) => child.x + child.width < parent.x;
  const middleX = node => node.x + node.width / 2;
  const middleY = node => node.y + node.height / 2;
  assert.equal(overlap(nodes).pairs, 0, `${id} overlaps`);
  assert(nodes.every(node => node.x >= 40 && node.y >= 40), `${id} canvas inset`);
  switch (id) {
    case "right": case "left": case "logic": case "mini": {
      const [gapX, gapY] = { right: [48, 24], left: [48, 24], logic: [44, 16], mini: [28, 12] }[id];
      const sameDirection = id === "left" ? leftOf : rightOf;
      assert([[root, a], [root, b], [root, c], [a, a1], [a, a2]].every(pair => sameDirection(...pair)), id);
      assert.deepEqual([a, b, c].map(child => id === "left" ? root.x - child.x - child.width : child.x - root.x - root.width), [gapX, gapX, gapX]);
      assert.equal(a2.y - a1.y - a1.height, gapY);
      if (id === "logic") assert.equal(root.y, a.y);
      else assert.equal(middleY(root), (a.y + c.y + c.height) / 2);
      break;
    }
    case "down": case "org": {
      const [gapX, gapY] = id === "down" ? [28, 48] : [32, 56];
      assert.deepEqual([a, b, c].map(child => child.y - root.y - root.height), [gapY, gapY, gapY]);
      assert.equal(a2.x - a1.x - a1.width, gapX);
      assert.equal(middleX(root), (a.x + c.x + c.width) / 2);
      break;
    }
    case "both":
      assert(rightOf(root, a) && leftOf(root, b) && rightOf(root, c) && leftOf(b, b1));
      break;
    case "mind":
      assert(rightOf(root, a) && leftOf(root, b) && leftOf(root, c) && leftOf(c, c1));
      assert.equal(a.x - root.x - root.width, 56);
      assert.equal(a2.y - a1.y - a1.height, 28);
      break;
    case "timeline":
      assert(a.x < b.x && b.x < c.x && [a, b, c].every(node => middleY(node) === middleY(root)));
      assert(below(a, a1) && above(b, b1) && below(c, c1));
      break;
    case "tree":
      assert(rightOf(root, a) && rightOf(a, b) && rightOf(b, c));
      assert(above(root, a) && below(root, b) && above(root, c) && above(a, a1) && below(b, b1));
      break;
    default: assert.fail(`Missing geometry assertion for ${id}`);
  }
  signatures.add(JSON.stringify(nodes.map(({ x, y }) => [x - root.x, y - root.y])));
  const anchored = layoutBranches(rich, ["root"], id, true);
  assert.deepEqual(anchored.get("root"), { x: rich[0].x, y: rich[0].y }, `${id} anchor`);
  console.log(JSON.stringify({ style: id, overlaps: 0, geometry: true, anchor: true, deterministic: true, pass: true }));
}
assert.equal(signatures.size, 10, "Ten distinct geometry signatures");
if (failed) process.exitCode = 1;
