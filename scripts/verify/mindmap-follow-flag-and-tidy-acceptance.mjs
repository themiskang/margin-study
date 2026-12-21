/**
 * [INPUT]: 生产阅读器、工作区、设置、脑图和样式。使用合成 PDF、Markdown 与延时加载图片。
 * [OUTPUT]: 生产样式体积上限、跟随落点、旗帜菜单、分支几何和旧库冷启动断言。
 * [POS]: FB7-03 公开浏览器验收。每次运行使用隔离宿主和仓库内临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const fixture = String.raw`
import { TFile } from "obsidian";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { Store } from "./src/model/store";
import { ReaderView } from "./src/pdf/readerView";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { MarginStudySettingTab } from "./src/settings";
import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
import { layoutTreeSubtreeGuarded } from "./src/mindmap/branchLayout";
import { nodeBoundsOverlap } from "./src/mindmap/nodePlacement";
import { excerptMarkdownSelection } from "./src/documents/markdownQuickExcerpt";
import { resolveEffectiveExcerptParentId } from "./src/annot/baseController";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const frame = () => Promise.resolve().then(() => new Promise(resolve => requestAnimationFrame(resolve)));
const paints = async () => { await frame(); await frame(); };
const flag = 'button[data-excerpt-parent-flag="true"]';
const follow = ".ms-workspace-follow-selection";
const pdf = new TFile("Follow flag.pdf");
const markdown = new TFile("Follow flag.md");
const lines = ["Workspace first excerpt", "Workspace second excerpt", "Standalone first excerpt",
  "Standalone second excerpt", "Excerpt after reopening", "Excerpt after restoring default"];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function equal(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected),
    message + "，实得 " + JSON.stringify(actual) + "，预期 " + JSON.stringify(expected));
}
function element(selector, root = document) {
  const found = root.querySelector(selector);
  assert(found, "找不到 " + selector);
  return found;
}
function action(label, scope = "#test-menu") {
  const button = [...element(scope).querySelectorAll("button")]
    .find(item => (item.getAttribute("aria-label") ?? item.textContent) === label);
  assert(button && !button.disabled, "菜单项不可用 " + label);
  button.click();
}
function nodeElement(id) {
  return element('.ms-node[data-id="' + id + '"]');
}
function flagAt(id, anchorId) {
  const parents = [...document.querySelectorAll(flag)].map(button => button.closest(".ms-node").dataset.id);
  equal(parents, id ? [id] : [], "当前父节点旗帜");
  const anchors = [...document.querySelectorAll('[data-excerpt-last-anchor="true"]')].map(node => node.dataset.id);
  equal(anchors, anchorId ? [anchorId] : [], "最近摘录锚点");
  if (id) {
    const button = element(flag);
    equal([button.getAttribute("aria-label"), button.dataset.icon], ["当前摘录父节点", "flag"], "旗帜名称和 Lucide 图标");
  }
}
function selectMapNode(id) {
  nodeElement(id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}
function context(id) {
  nodeElement(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
}
function pointer(target, type, x, y, buttons) {
  target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, buttons, pointerId: 1,
    pointerType: "mouse", isPrimary: true, button: 0, bubbles: true, cancelable: true }));
}

async function harness() {
  const generated = await PDFDocument.create();
  const page = generated.addPage([440, 560]);
  const font = await generated.embedFont(StandardFonts.Helvetica);
  lines.forEach((text, index) => page.drawText(text, { x: 34, y: 503 - 53 * index, size: 14, font }));
  const bytes = await generated.save();
  const disk = new Map();
  let saved = { settings: { backupEnabled: false } };
  let writes = 0;
  const files = [pdf, markdown];
  const app = {
    vault: {
      configDir: ".obsidian", getFiles: () => files,
      getAbstractFileByPath: path => files.find(file => file.path === path) ?? null,
      readBinary: async () => bytes.slice().buffer,
      read: async () => "# Markdown",
      on: () => ({ off() {} }),
      adapter: {
        exists: async path => disk.has(path), read: async path => disk.get(path),
        write: async (path, value) => { writes++; disk.set(path, value); },
        writeBinary: async (path, value) => { writes++; disk.set(path, value.slice(0)); },
        rename: async (from, to) => { writes++; disk.set(to, disk.get(from)); disk.delete(from); },
        remove: async path => { writes++; disk.delete(path); },
        mkdir: async () => { writes++; },
      },
    },
    workspace: {
      activeLeaf: null, getMostRecentLeaf: () => app.workspace.activeLeaf,
      on: () => ({ off() {} }), onLayoutReady: callback => callback(), requestSaveLayout() {},
    },
  };
  const storage = {
    app, loadData: async () => structuredClone(saved),
    saveData: async value => { saved = structuredClone(value); writes++; },
  };
  const plugin = {
    app, manifest: { id: "margin-study" }, viewEvents: {}, activeReader: null,
    refreshMindmap() { this.studyWorkspace?.refresh(); },
    refreshSidebar() { this.studyWorkspace?.refresh(); },
    ensureSplitLayout: async () => {},
    openDocument: file => plugin.studyWorkspace.openFile(file),
  };
  async function reload() {
    const store = new Store(storage);
    await store.load();
    plugin.store = store;
    return store;
  }
  const store = await reload();
  const set = store.createStudySet("落点旗帜", files.map(file => file.path));
  store.setStudyInterface(set.id, "scenes");
  const canvasId = store.activeCanvasId;
  store.setEffectiveSceneSettings({ autoCardOnHighlight: false, excerptPopup: false });
  const add = (id, parentId, x, y, patch = {}) => store.addNode({ id, parentId, x, y,
    canvasId, title: id, collapsed: false, ...patch });
  return { app, store, plugin, set, canvasId, add, reload, writes: () => writes };
}

async function openView({ app, plugin }, workspace) {
  const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
  const view = workspace ? new StudyWorkspaceView(leaf, plugin) : new ReaderView(leaf, plugin);
  leaf.view = view;
  app.workspace.activeLeaf = leaf;
  view.containerEl.style.height = "100%";
  if (workspace) plugin.studyWorkspace = view;
  view.load();
  await view.onOpen();
  return view;
}
async function closeView(view, plugin) {
  await view.onClose();
  view.unload();
  view.containerEl.remove();
  if (plugin.studyWorkspace === view) plugin.studyWorkspace = undefined;
  document.querySelectorAll(".notice, #test-menu").forEach(item => item.remove());
}
async function pdfExcerpt(reader, store, index, canvasId) {
  await reader.renderPage(1);
  await paints();
  const text = lines[index];
  const span = [...reader.getPageRecord(1).textLayer.querySelectorAll("span")].find(node => node.textContent === text);
  assert(span, "PDF 缺少文本 " + text);
  const { left, right, top, height } = span.getBoundingClientRect();
  const range = document.createRange(), selection = window.getSelection(), y = top + height / 2;
  pointer(reader.getScrollContainer(), "pointerdown", left, y, 1);
  range.selectNodeContents(span);
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  pointer(window, "pointerup", right, y, 0);
  await paints();
  action("摘录卡", ".ms-context-selection");
  await paints();
  return excerptNode(store, text, canvasId);
}
function excerptNode(store, text, canvasId) {
  const card = store.cards.find(item => item.front === text);
  const node = card && store.nodes.find(item => item.cardId === card.id);
  assert(node && node.canvasId === canvasId, "摘录未写入所属画布 " + text);
  return node;
}
function adjacent(first, next, parentId) {
  equal([first.parentId, next.parentId, next.order], [parentId, parentId, first.order + 1], "同级连续摘录");
}
function setGlobalDefault(plugin, value) {
  const tab = new MarginStudySettingTab(plugin.app, plugin);
  tab.display();
  const row = [...tab.containerEl.querySelectorAll(".setting-item")]
    .find(item => item.querySelector(".setting-item-name")?.textContent === "默认摘录落点");
  assert(row, "设置缺少默认摘录落点");
  const select = element("select", row);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  tab.hide();
  tab.containerEl.remove();
}

async function checkFollow() {
  const fixture = await harness();
  const { store, set, canvasId, add, plugin } = fixture;
  add("doc-root", null, 40, 180, { docPath: pdf.path });
  add("topic", "doc-root", 330, 150);
  const view = await openView(fixture, true);
  const reader = await view.openFile(pdf);
  setGlobalDefault(plugin, "last");
  await paints();
  flagAt("doc-root");
  const first = await pdfExcerpt(reader, store, 0, canvasId);
  equal(first.parentId, "doc-root", "全局默认跟随从文档根开始");
  equal(set.excerptDestination, { mode: "default", canvasId, nodeId: first.id }, "继承模式保存锚点");
  flagAt("doc-root", first.id);

  selectMapNode("topic");
  element(follow).click();
  await paints();
  action("跟随上次摘录（后续自动跟着前一条位置）");
  equal(set.excerptDestination, { mode: "last", canvasId, nodeId: "topic", asChild: true }, "首次启用捕获选中节点");
  flagAt("topic");
  assert(element(follow).classList.contains("is-active") && element(follow).title.includes("topic"), "顶栏落点同步");
  const second = await pdfExcerpt(reader, store, 1, canvasId);
  equal(second.parentId, "topic", "工作区 PDF 摘录进入选中父节点");
  flagAt("topic", second.id);
  await closeView(view, plugin);

  const unrelated = store.createStudySet("另一学习集", ["unrelated.pdf"]);
  const wrongCanvas = store.activeCanvasId;
  const standalone = await openView(fixture, false);
  await standalone.onLoadFile(pdf);
  const third = await pdfExcerpt(standalone, store, 2, canvasId);
  adjacent(second, third, "topic");
  equal([store.activeStudySetId, store.activeCanvasId], [unrelated.id, wrongCanvas], "独立阅读无需切换学习集");
  store.setActiveStudySet();
  const fourth = await pdfExcerpt(standalone, store, 3, canvasId);
  adjacent(third, fourth, "topic");
  const toast = [...document.querySelectorAll(".notice")].at(-1);
  element('button[aria-label="摘录操作"]', toast).click();
  action("后续摘录跟随此位置");
  equal(set.excerptDestination.nodeId, fourth.id, "独立阅读器通知记录所属画布锚点");
  excerptMarkdownSelection(plugin, markdown, "Native Markdown follows PDF");
  const md = excerptNode(store, "Native Markdown follows PDF", canvasId);
  adjacent(fourth, md, "topic");
  await closeView(standalone, plugin);
  await store.flush();

  const reloaded = await fixture.reload();
  const saved = reloaded.studySets.find(item => item.id === set.id);
  equal(saved.excerptDestination, { mode: "last", canvasId, nodeId: md.id }, "重建 Store 后锚点保留");
  reloaded.setActiveCanvas(canvasId);
  const reopened = await openView(fixture, true);
  const reopenedReader = await reopened.openFile(pdf);
  await paints();
  flagAt("topic", md.id);
  const next = await pdfExcerpt(reopenedReader, reloaded, 4, canvasId);
  adjacent(reloaded.getNode(md.id), next, "topic");
  setGlobalDefault(plugin, "default");
  element(flag).click();
  action("恢复默认");
  flagAt("doc-root");
  const reset = await pdfExcerpt(reopenedReader, reloaded, 5, canvasId);
  equal(reset.parentId, "doc-root", "恢复默认连到当前文档根");
  await closeView(reopened, plugin);
  return "工作区 PDF、独立 PDF（无学习集和错误学习集）、Markdown 正序跟随。重建 Store 与工作区后继续跟随，恢复默认回文档根。";
}

async function checkFlags() {
  const fixture = await harness();
  const { store, set, add, canvasId, plugin } = fixture;
  add("doc-root", null, 40, 100, { docPath: pdf.path });
  add("parent", "doc-root", 330, 100);
  add("other", "doc-root", 330, 320);
  const view = await openView(fixture, true);
  await view.openFile(pdf);
  await paints();
  flagAt("doc-root");
  selectMapNode("parent");
  context("parent");
  action("设为摘录父节点");
  await frame();
  flagAt("parent");
  element(flag).click();
  action("选择其他父节点…");
  action("other", ".ms-modal");
  flagAt("other");
  element(flag).click();
  action("切换跟随上次摘录");
  flagAt("other");
  equal(set.excerptDestination, { mode: "last", canvasId, nodeId: "other", asChild: true }, "旗帜菜单可继续摘录");
  element(flag).click();
  action("恢复默认");
  flagAt("doc-root");
  selectMapNode("parent");
  context("parent");
  action("从此节点继续摘录（后续跟随）");
  await frame();
  flagAt("parent");
  excerptMarkdownSelection(plugin, markdown, "Fallback excerpt");
  const latest = excerptNode(store, "Fallback excerpt", canvasId);
  await paints();
  flagAt("parent", latest.id);
  store.updateStudySet(set.id, { excerptDestination: { mode: "last", canvasId, nodeId: "missing" } });
  element(".ms-mindmap").dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await frame();
  equal(resolveEffectiveExcerptParentId(store, canvasId, undefined, pdf.path)?.nodeId, "parent", "失效锚点回退到画布最近摘录");
  element(follow).click();
  await paints();
  action("自由摘录（不自动连线）");
  flagAt();
  store.updateStudySet(set.id, { excerptDestination: { mode: "document" } });
  await frame();
  flagAt();
  store.updateStudySet(set.id, { excerptDestination: { mode: "selection" } });
  await frame();
  selectMapNode("other");
  flagAt("other");
  await closeView(view, plugin);
  return "一帧内迁移父节点旗帜和最近摘录标记。旗帜菜单支持重选、继续与恢复。自由和仅文档落点隐藏旗帜。";
}

function rect(id) {
  const node = nodeElement(id);
  return { x: node.offsetLeft, y: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight };
}
function assertDisjoint(rects) {
  for (const [index, a] of rects.entries()) {
    assert(!rects.slice(index + 1).some(b => nodeBoundsOverlap(a, b)), "规整后卡片重叠 " + JSON.stringify(a));
  }
}

async function checkTidy() {
  const fixture = await harness();
  const { store, add, plugin, reload, writes } = fixture;
  const tall = location.origin + "/late-tall.svg";
  add("root", null, 40, 215, { docPath: pdf.path });
  add("tall", "root", 330, 130, { image: tall });
  add("sibling", "root", 330, 245);
  add("grandchild", "sibling", 625, 245);
  add("bottom-root", null, 330, 900);
  store.settings.layout = "right";
  await store.flush();

  const before = writes();
  const fresh = await reload();
  const state = JSON.stringify(fresh.nodes);
  const history = fresh.getLibraryHistoryState();
  const map = new MindmapRenderer(plugin, { activeDocumentPath: () => pdf.path });
  const host = document.createElement("div");
  host.style.height = "100%";
  element("#fixtures").append(host);
  map.mount(host);
  map.render();
  const ids = ["root", "tall", "sibling", "grandchild", "bottom-root"];
  const image = element("img.ms-node-img", nodeElement("tall"));
  assert(!image.complete, "图片必须在首屏渲染后加载");
  assertDisjoint(ids.map(rect));
  const initial = rect("sibling");
  const loaded = new Promise(resolve => image.addEventListener("load", resolve, { once: true }));
  await fetch("/release-fixture-image");
  await loaded;
  await paints();
  assert(image.naturalHeight === 2880 && image.offsetHeight <= 240, "竖长图片未限高");
  assertDisjoint(ids.map(rect));
  equal(rect("tall").x, rect("sibling").x, "视觉重排同列左对齐");
  assert(initial.y !== rect("sibling").y, "兄弟卡片没有视觉避让");
  equal(rect("bottom-root").y, 900, "无关根树保持坐标");
  const buses = ["tall", "sibling"].map(id => Number(element('path[data-branch-node="' + id + '"]')
    .getAttribute("d").match(/ Q ([-\d.]+) /)?.[1]));
  assert(buses.every(Number.isFinite), "右向同列结构线缺少折线主干");
  equal(buses[0] - buses[1], 0, "共享主干偏差");
  equal(JSON.stringify(fresh.nodes), state, "加载前后存储坐标一致");
  equal(fresh.getLibraryHistoryState(), history, "加载前后库历史一致");
  await fresh.flush();
  equal(writes(), before, "旧库重建、首屏渲染、图片加载与重排零写盘");
  flagAt("root");

  const box = (id, parentId, x, y, order = 0) => ({ id, parentId, x, y, order, width: 230, height: 80 });
  const upper = [box("p", null, 40, 245), box("a", "p", 330, 80), box("b", "p", 330, 250, 1),
    box("c", "p", 330, 380, 2), box("d", "p", 330, 490, 3)];
  const lower = box("lower", null, 330, 425);
  const moved = layoutTreeSubtreeGuarded([...upper, lower], "p", "right");
  assert(moved?.get("p").y < 245 && moved.get("p").y >= 0, "下方根树阻挡时须尝试往上避让");
  equal(moved.get("p").x, 40, "避让保留根节点左边缘");
  assertDisjoint(upper.map(node => ({ ...node, ...moved.get(node.id) })).concat(lower));
  equal(layoutTreeSubtreeGuarded([...upper, lower, box("block", null, 330, 70)], "p", "right"),
    null, "上方与下方同时受阻时拒绝增量重排");
  window.showAcceptanceScene = () => map.restoreViewport({ x: 3, y: 3, scale: 0.86 });
  return "三层实测矩形零重叠，图片限高 " + image.offsetHeight + "px，共享主干偏差 0px，多根零碰撞，库历史和冷启写盘增量 0。";
}

window.results = [];
async function run() {
  for (const [name, test] of [["跟随摘录与重开", checkFollow], ["旗帜和落点菜单", checkFlags], ["图片规整与零写盘", checkTidy]]) {
    try { window.results.push({ name, passed: true, detail: await test() }); }
    catch (error) {
      window.results.push({ name, passed: false, detail: String(error.stack ?? error) });
      element("#fixtures").replaceChildren();
      document.querySelectorAll(".notice, #test-menu, .ms-modal").forEach(item => item.remove());
    }
  }
}
void run().finally(() => { window.done = true; });
`;

const project = fileURLToPath(new URL("../..", import.meta.url));
const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "fb7-03-"));
process.env.TMPDIR = temporary;
if (process.platform === "win32") process.env.TEMP = temporary;
const browser = (...args) => runBrowser(`mindmap-follow-flag-and-tidy-${process.pid}`, ...args);
const hostFixture = join(temporary, "obsidian.ts");
const keep = process.argv.includes("--keep-evidence");

try {
  const workspaceHost = await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8");
  const settingsHost = await readFile(join(project, "src/search/feature-obsidian.txt"), "utf8");
  await writeFile(hostFixture, workspaceHost.replace(/^export class (?:PluginSettingTab|Setting) .*\n/gm, "")
    + "\n" + settingsHost.slice(settingsHost.indexOf("export class Setting")));
  const { outputFiles } = await build({
    stdin: { contents: fixture, resolveDir: project, loader: "ts" },
    write: false, bundle: true, platform: "browser", target: "chrome120", format: "esm", external: ["canvas"],
    plugins: [{ name: "workspace-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: hostFixture }));
      builder.onResolve({ filter: /^(?:crypto|https?|node:https?)$/ }, args => ({ path: args.path, namespace: "offline" }));
      builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({
        contents: "export function request(){throw new Error('fixture is offline');} export function createHash(){throw new Error('hash unavailable');}",
      }));
    } }],
  });
  const css = await readFile(join(project, "styles.css"));
  assert.ok(css.length > 0 && css.length <= 335_000);
  const assets = new Map([
    ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
    ["/fixture.js", ["text/javascript", outputFiles[0].contents]],
    ["/styles.css", ["text/css", css]],
  ]);
  let releaseImage;
  const imageReady = new Promise(resolve => { releaseImage = resolve; });
  const server = createServer(async (request, response) => {
    if (request.url === "/release-fixture-image") { releaseImage(); response.end(); return; }
    if (request.url === "/late-tall.svg") {
      await imageReady;
      response.setHeader("Content-Type", "image/svg+xml");
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="2880"><rect width="960" height="2880" fill="#5462bf"/></svg>');
      return;
    }
    const asset = assets.get(request.url);
    if (!asset) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", asset[0]);
    response.end(asset[1]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1360", "960");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    try { await browser("wait", "--fn", "window.done === true"); }
    catch (error) { console.error((await browser("errors")).stdout); throw error; }
    const results = JSON.parse((await browser("eval", "window.results")).stdout);
    await writeFile(join(temporary, "results.json"), JSON.stringify(results, null, 2) + "\n");
    for (const { name, passed, detail } of results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail}`);
    assert.equal(results.length, 3);
    assert.ok(results.every(check => check.passed), "FB7-03 专项断言须全部通过");
    if (keep) {
      await browser("eval", "window.showAcceptanceScene()");
      await browser("screenshot", join(temporary, "follow-flag-and-tidy.png"));
      console.log(`证据目录 ${temporary}`);
    }
  } finally {
    releaseImage();
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
} finally {
  if (!keep) await rm(temporary, { recursive: true, force: true });
}
