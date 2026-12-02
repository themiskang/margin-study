/**
 * [INPUT]: 合成库、Obsidian 宿主替身、生产样式和 Chromium 性能计数器。
 * [OUTPUT]: 工作区保存、脑图渲染、失焦刷新和滚轮缩放的二值断言及测量值。
 * [POS]: PERF-02 公开门禁，通过真实 Store 与工作区入口观察跨视图行为。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { isEgoBrowserBackend } from "./browser-backend.mjs";
import { runBrowser } from "./ego-harness.mjs";

const project = new URL("../../", import.meta.url);
const source = String.raw`
import { TFile } from "obsidian";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const settle = async () => { await frame(); await frame(); };
const pdf = new TFile("Reading.pdf");
const files = new Map();
const adapter = {
  exists: async path => files.has(path),
  mkdir: async path => files.set(path, ""),
  write: async (path, bytes) => files.set(path, bytes),
  read: async path => files.get(path),
  remove: async path => files.delete(path),
  rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
};
const event = () => ({ off() {} });
const app = {
  vault: { adapter, configDir: ".obsidian", on: event, getFiles: () => [pdf],
    getAbstractFileByPath: path => path === pdf.path ? pdf : null,
    readBinary: async () => new TextEncoder().encode('{"name":"Reading","pages":3}').buffer },
  workspace: { on: event, getMostRecentLeaf: () => leaf, requestSaveLayout() {} },
};
const leaf = { app, getRoot: () => app.workspace.rootSplit };
app.workspace.activeLeaf = leaf;
const palette = ["#a05", "#ee9944", "rgb(10, 42, 100)"];
const ids = Array.from({ length: 150 }, (_, index) => String(index));
const cards = ids.map((id, i) => ({
  id, type: "excerpt", title: "卡片 " + id, front: "摘录正文 " + id,
  docPath: pdf.path, color: palette[i % palette.length], tags: [], links: [], createdAt: "2026-12-01T00:00:00Z",
}));
const nodes = ids.map((id, i) => ({
  id, cardId: id, canvasId: "map", parentId: i ? String(Math.floor((i - 1) / 3)) : null,
  x: 100 + i % 6 * 260, y: 60 + Math.floor(i / 6) * 140, title: "", collapsed: false,
}));
let disk = JSON.stringify({
  schemaVersion: 3, cards, nodes,
  studySets: [{ id: "study", name: "PERF-02", docPaths: [pdf.path], cardIds: ids }],
  canvases: [{ id: "map", name: "PERF-02", studySetId: "study", display: { cardWidth: 230 } }],
  activeStudySetId: "study", activeCanvasId: "map",
});
const host = { app, loadData: async () => JSON.parse(disk), saveData: async value => { disk = JSON.stringify(value); } };
const store = new Store(host);
const plugin = { app, store, viewEvents: {}, activeReader: null, refreshSidebar() {}, refreshMindmap() {} };
let view, renderer, refreshes = 0, renders = 0;
window.startPerf = async () => {
  await store.load();
  view = new StudyWorkspaceView(leaf, plugin);
  view.load();
  await view.setState({ tabs: [], reader: true, mindmap: true, auxiliary: "none" });
  await view.onOpen();
  renderer = view.renderer;
  const refresh = view.refresh.bind(view), render = renderer.render.bind(renderer);
  view.refresh = force => { refreshes++; refresh(force); };
  renderer.render = () => { renders++; render(); };
  await wait(100);
  await settle();
  return renderer.world.querySelectorAll(".ms-node").length;
};

window.savePerf = async () => {
  const before = renders;
  const revision = store.dataRevision;
  let broadcasts = 0;
  const stop = store.subscribe(() => { broadcasts++; });
  let state;
  try {
    for (let i = 0; i < 20; i++) {
      state = { activePath: pdf.path, placement: "left", split: 0.44, cleanView: true,
        tabs: [{ path: pdf.path, state: { page: 2, scale: 1.4, position: { top: i * 17, left: i } } }] };
      store.saveWorkspaceState(state);
      await Promise.resolve();
    }
    await store.flush();
    await settle();
    const restored = new Store(host);
    await restored.load();
    return { broadcasts, renders: renders - before, sameRevision: store.dataRevision === revision,
      restored: JSON.stringify(restored.getWorkspaceState()) === JSON.stringify(state) };
  } finally { stop(); }
};

window.renderPerf = () => {
  // 让第一次命名色解析落在计数窗口内。其余节点覆盖三种纯解析格式。
  store.cards[0].color = "royalblue";
  store.cards[1].color = "rebeccapurple";
  const create = document.createElement;
  let canvases = 0;
  document.createElement = function (tag, ...args) {
    if (tag === "canvas") canvases++;
    return create.call(this, tag, ...args);
  };
  try {
    const start = performance.now();
    renderer.render();
    return { ms: performance.now() - start, canvases, nodes: renderer.world.querySelectorAll(".ms-node").length,
      edges: renderer.svg.querySelectorAll("path").length };
  } finally { document.createElement = create; }
};

window.focusPerf = async () => {
  const first = document.createElement("button"), second = document.createElement("button");
  const editor = document.createElement("input");
  view.root.append(first, second, editor);
  first.focus();
  const before = { refreshes, renders };
  second.focus();
  await wait(100);
  const ordinary = { refreshes: refreshes - before.refreshes, renders: renders - before.renders };
  editor.focus();
  editor.value = "编辑中的内容";
  editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  const editing = { refreshes, renders };
  const revisions = { cards: store.cardsRevision, nodes: store.nodesRevision };
  store.updateCard("2", { title: "更新卡片" });
  await Promise.resolve();
  store.updateNode("3", { title: "更新节点" });
  await wait(100);
  const during = { refreshes: refreshes - editing.refreshes, renders: renders - editing.renders,
    focusKept: document.activeElement === editor && editor.value === "编辑中的内容" };
  first.focus();
  await wait(100);
  return { ordinary, during, deferredRefreshes: refreshes - editing.refreshes, totalRenders: renders - editing.renders,
    cardsRevision: store.cardsRevision - revisions.cards, nodesRevision: store.nodesRevision - revisions.nodes };
};

window.refreshPerf = async () => {
  await settle();
  const before = renders, start = performance.now();
  view.refresh(false);
  const ms = performance.now() - start;
  await settle();
  return { ms, renders: renders - before };
};

window.wheelPerf = async () => {
  const scroll = renderer.scrollEl, rect = scroll.getBoundingClientRect();
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  const point = () => renderer.viewCoordinates(x, y);
  const before = point(), scale = renderer.viewScale, beforeRender = renders;
  const applyView = renderer.applyView.bind(renderer);
  let applies = 0;
  renderer.applyView = (...args) => { applies++; applyView(...args); };
  try {
    for (let i = 0; i < 20; i++) {
      scroll.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, clientX: x, clientY: y, deltaY: -1, bubbles: true, cancelable: true }));
    }
    const appliesBeforeFrame = applies;
    await settle();
    const after = point();
    return { appliesBeforeFrame, applies, renders: renders - beforeRender, zoomed: renderer.viewScale > scale,
      anchorDrift: Math.hypot(after.worldX - before.worldX, after.worldY - before.worldY) * renderer.viewScale };
  } finally { renderer.applyView = applyView; }
};

window.closePerf = async () => {
  await view.openFile(pdf);
  const reader = view.getReader();
  let layoutSaves = 0;
  const saveLayout = view.saveLayout.bind(view);
  view.saveLayout = () => { layoutSaves++; saveLayout(); };
  for (let i = 0; i < 20; i++) reader.saveReadingState();
  const immediate = layoutSaves;
  await wait(300);
  const debounced = layoutSaves;
  if (!await reader.navigateToReference(2)) throw new Error("PDF page 2 could not be opened");
  reader.saveReadingState();
  const expected = view.getState();
  await view.onClose();
  view.unload();
  await store.flush();
  const restored = new Store(host);
  await restored.load();
  return { immediate, debounced, page: expected.tabs[0].state.position.page,
    restored: JSON.stringify(restored.getWorkspaceState()) === JSON.stringify(expected) };
};
`;

const mocks = {
  obsidian: await readFile(new URL("src/workspace/obsidian-fixture.txt", project), "utf8"),
  pdfjs: (await readFile(new URL("src/documents/acceptance-fixtures/fakePdf.txt", project), "utf8")) + "\nexport async function initPdfWorker() {}",
  mammoth: await readFile(new URL("src/documents/acceptance-fixtures/fakeMammoth.txt", project), "utf8"),
  network: "export function request() { throw new Error('No network in the performance fixture'); }",
};
const { outputFiles } = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(project) },
  bundle: true, write: false, platform: "browser", format: "esm", target: "chrome120",
  plugins: [{ name: "synthetic-workspace", setup(builder) {
    const alias = (filter, path) => builder.onResolve({ filter }, () => ({ path, namespace: "fixture" }));
    alias(/^obsidian$/, "obsidian");
    alias(/\/pdfjs$/, "pdfjs");
    alias(/^mammoth$/, "mammoth");
    alias(/^(?:node:)?https?$/, "network");
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks[path], loader: "ts" }));
  } }],
});
const css = await readFile(new URL("styles.css", project), "utf8");
const scratch = fileURLToPath(new URL(".tmp/", project));
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "perf-02-"));
process.env.TMPDIR = temporary;
if (process.platform === "win32") process.env.TEMP = temporary;
const server = createServer((request, response) => {
  if (request.url === "/fixture.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(outputFiles[0].text);
  } else if (request.url === "/styles.css") {
    response.setHeader("Content-Type", "text/css");
    response.end(css);
  } else if (request.url === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures,.test-item-view,.view-content{margin:0;height:100%}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>');
  } else {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = (...args) => runBrowser(`perf-02-${process.pid}`, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
let cdpSocket;
async function performanceSession() {
  if (isEgoBrowserBackend()) {
    return async method => JSON.parse((await browser("cdp", method, "{}")).stdout);
  }
  const address = new URL((await browser("get", "cdp-url")).stdout.trim());
  const targets = await (await fetch(`http://${address.host}/json/list`)).json();
  const target = targets.find(item => item.type === "page" && item.url === url);
  if (!target?.webSocketDebuggerUrl) throw new Error("Chromium performance target is missing");
  cdpSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    cdpSocket.addEventListener("open", resolve, { once: true });
    cdpSocket.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  return method => new Promise((resolve, reject) => {
    const commandId = ++id;
    const timeout = setTimeout(() => reject(new Error("CDP timeout: " + method)), 10000);
    cdpSocket.addEventListener("message", function receive(event) {
      const message = JSON.parse(event.data);
      if (message.id !== commandId) return;
      cdpSocket.removeEventListener("message", receive);
      clearTimeout(timeout);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    });
    cdpSocket.send(JSON.stringify({ id: commandId, method }));
  });
}

const results = [];
function check(name, details, passed) {
  results.push({ name, passed, details });
  console.log(`${passed ? "PASS" : "FAIL"} ${name} ${JSON.stringify(details)}`);
}

try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "800");
  await browser("open", url);
  await browser("wait", "--fn", "typeof window.startPerf === 'function'");
  const count = await evaluate("window.startPerf()");
  if (count !== 150) throw new Error("Expected 150 mounted nodes, got " + count);

  const a = await evaluate("window.savePerf()");
  check("A", a, a.broadcasts === 0 && a.renders === 0 && a.restored && a.sameRevision);
  const cdp = await performanceSession();
  await cdp("Performance.enable");
  const layouts = async () => {
    const { metrics } = await cdp("Performance.getMetrics");
    const count = metrics.find(metric => metric.name === "LayoutCount")?.value;
    if (!Number.isFinite(count)) throw new Error("Chromium did not report LayoutCount");
    return count;
  };
  const before = await layouts();
  const b = await evaluate("window.renderPerf()");
  b.layouts = await layouts() - before;
  await cdp("Performance.disable");
  check("B", b, b.nodes === 150 && b.edges === 149 && b.canvases <= 1 && b.layouts <= 5 && b.ms <= 15);

  const c = await evaluate("window.focusPerf()");
  check("C", c, c.ordinary.refreshes === 0 && c.ordinary.renders === 0 && c.during.refreshes === 0
    && c.during.focusKept && c.deferredRefreshes === 1 && c.totalRenders === 1 && c.cardsRevision === 1 && c.nodesRevision === 1);
  const d = await evaluate("window.refreshPerf()");
  check("D", d, d.ms <= 5 && d.renders === 0);
  const wheel = await evaluate("window.wheelPerf()");
  check("wheel", wheel, wheel.appliesBeforeFrame === 0 && wheel.applies === 1 && wheel.renders === 0
    && wheel.zoomed && wheel.anchorDrift <= 2);
  const close = await evaluate("window.closePerf()");
  check("close", close, close.immediate === 0 && close.debounced === 1 && close.page === 2 && close.restored);
  const passed = results.filter(result => result.passed).length;
  console.log(`${passed}/${results.length} workspace and mindmap performance checks passed`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  cdpSocket?.close();
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
