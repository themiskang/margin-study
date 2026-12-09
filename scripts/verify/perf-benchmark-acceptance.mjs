/**
 * [INPUT]: Store、阅读器、脑图、看板、工作区、公开宿主替身和 Chromium。
 * [OUTPUT]: 性能实测、基线、预算与逐指标判定。提供同一合成宿主入口供工作流验收使用。
 * [POS]: TEST-02 公开性能门禁，测量产品入口及浏览器渲染工作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const host = await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8");
const offline = `
export function createServer() { throw new Error("Unexpected host HTTP"); }
export function request() { throw new Error("Unexpected host network"); }
export function randomBytes() { throw new Error("Unexpected host crypto"); }
`;

async function bundle(source, platform) {
  const { outputFiles } = await build({
    stdin: { contents: source, sourcefile: "test-02-fixture.ts", resolveDir: project, loader: "ts" },
    bundle: true, platform, target: platform === "browser" ? "chrome120" : "node22",
    format: "esm", write: false,
    plugins: [{ name: "test-02-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "host" }));
      if (platform === "browser") {
        builder.onResolve({ filter: /^(?:node:)?(?:http|https|crypto)$/ }, () => ({ path: "offline", namespace: "host" }));
      }
      builder.onLoad({ filter: /.*/, namespace: "host" }, ({ path }) => ({
        contents: path === "obsidian" ? host : offline, loader: "ts",
      }));
    } }],
  });
  return outputFiles[0];
}

export async function withChromium(name, source, pageCount, run) {
  const output = await bundle(source, "browser");
  const pdf = await PDFDocument.create();
  for (let page = 1; page <= pageCount; page++) {
    pdf.addPage([600, 240]).drawText("Public study passage " + page + " for the exam", { x: 36, y: 178, size: 18 });
  }
  const assets = new Map([
    ["/", ["text/html; charset=utf-8", `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css">
      <style>body{margin:0;--background-primary:#fff;--background-secondary:#f4f6fb;--text-normal:#222;--text-muted:#555}
      #fixtures,.test-item-view{height:100dvh}.test-item-view{display:flex;flex-direction:column}
      .test-item-view>.view-content{flex:1;min-height:0}#surface{height:100dvh;overflow:auto}</style>
      <body class="theme-light"><main id="fixtures"><section id="surface" hidden></section></main>
      <script type="module" src="/fixture.js"></script>`]],
    ["/fixture.js", ["text/javascript", output.contents]],
    ["/styles.css", ["text/css", await readFile(join(project, "styles.css"))]],
    ["/study.pdf", ["application/pdf", await pdf.save()]],
  ]);
  const server = createServer((request, response) => {
    const asset = assets.get(request.url);
    if (asset) response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
    else response.writeHead(404).end();
  });
  const scratch = join(project, ".tmp");
  await mkdir(scratch, { recursive: true });
  const temporary = await mkdtemp(join(scratch, name + "-"));
  const previousTmp = process.env.TMPDIR;
  const previousTemp = process.env.TEMP;
  process.env.TMPDIR = temporary;
  if (process.platform === "win32") process.env.TEMP = temporary;
  const browser = (...args) => runBrowser(name + "-" + process.pid, ...args);
  const evaluate = async script => JSON.parse((await browser("eval", script)).stdout);
  const wait = expression => browser("wait", "--fn", expression);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    await browser("open", "http://127.0.0.1:" + server.address().port + "/");
    await browser("set", "viewport", "1440", "900");
    await wait("!!(window.fixture || window.fixtureError)");
    const error = await evaluate("window.fixtureError ?? null");
    if (error) throw new Error(error);
    await run({ browser, evaluate, wait });
  } finally {
    await browser("close").catch(() => {});
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    if (process.platform === "win32") {
      if (previousTemp === undefined) delete process.env.TEMP;
      else process.env.TEMP = previousTemp;
    }
    await rm(temporary, { recursive: true, force: true });
  }
}

export const syntheticHost = String.raw`
import { TFile } from "obsidian";
import { Store } from "./src/model/store";
import MarginStudyPlugin from "./src/main";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const settle = async () => { await frame(); await frame(); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ensure = (value, message) => { if (!value) throw new Error(message); };
const surface = document.querySelector("#surface");
const runtimeErrors = [];
window.addEventListener("error", event => runtimeErrors.push(event.message));
window.addEventListener("unhandledrejection", event => runtimeErrors.push(String(event.reason)));

function library(initial = {}) {
  const files = new Map(), blobs = new Map(), sidecars = new Map(), dirs = new Set();
  const writes = [];
  const copy = bytes => bytes instanceof ArrayBuffer ? bytes.slice(0) : Uint8Array.from(bytes).buffer;
  const add = (path, bytes) => {
    const file = new TFile(path, bytes.byteLength);
    files.set(path, file);
    blobs.set(path, copy(bytes));
    return file;
  };
  const event = () => ({ off() {} });
  const adapter = {
    exists: async path => files.has(path) || sidecars.has(path) || dirs.has(path),
    mkdir: async path => { writes.push(["mkdir", path]); dirs.add(path); },
    list: async path => ({
      files: [...files.keys(), ...sidecars.keys()].filter(key => key.startsWith(path + "/")),
      folders: [...dirs].filter(key => key.startsWith(path + "/")),
    }),
    rmdir: async path => { writes.push(["rmdir", path]); dirs.delete(path); },
    read: async path => sidecars.get(path) ?? new TextDecoder().decode(blobs.get(path)),
    write: async (path, text) => { writes.push(["write", path]); sidecars.set(path, text); },
    readBinary: async path => copy(blobs.get(path)),
    writeBinary: async (path, bytes) => { writes.push(["writeBinary", path]); add(path, bytes); },
    stat: async path => files.get(path)?.stat ?? (sidecars.has(path) ? {mtime:1, ctime:1, size:sidecars.get(path).length} : null),
    remove: async path => { writes.push(["remove", path]); sidecars.delete(path); },
    rename: async (from, to) => { writes.push(["rename", from, to]); sidecars.set(to, sidecars.get(from)); sidecars.delete(from); },
  };
  const vault = {
    adapter, configDir: ".obsidian", getName: () => "TEST-02", getFiles: () => [...files.values()],
    getAbstractFileByPath: path => files.get(path) ?? null,
    getFileByPath: path => files.get(path) ?? null,
    read: file => adapter.read(file.path), cachedRead: file => adapter.read(file.path),
    readBinary: file => adapter.readBinary(file.path),
    createBinary: async (path, bytes) => { writes.push(["createBinary", path]); return add(path, bytes); },
    create: async (path, text) => { writes.push(["create", path]); return add(path, new TextEncoder().encode(text)); },
    createFolder: path => adapter.mkdir(path),
    rename: async (file, path) => {
      const from = file.path, bytes = blobs.get(from);
      writes.push(["rename file", from, path]); files.delete(from); blobs.delete(from);
      Object.assign(file, new TFile(path, bytes.byteLength));
      files.set(path, file); blobs.set(path, bytes);
    },
    delete: async file => { writes.push(["delete", file.path]); files.delete(file.path); blobs.delete(file.path); },
    on: event,
  };
  const app = {
    vault,
    workspace: { on: event, getMostRecentLeaf: () => leaf, requestSaveLayout() {}, revealLeaf: async () => {},
      getLeavesOfType: () => leaf.view ? [leaf] : [], getLeaf: () => leaf, getRightLeaf: () => leaf, setActiveLeaf() {} },
    metadataCache: { getFirstLinkpathDest: path => files.get(path) ?? null, getFileCache: () => null },
  };
  const leaf = { app, getRoot: () => app.workspace.rootSplit, updateHeader() {}, async setViewState() {} };
  app.workspace.activeLeaf = leaf;
  const plugin = new MarginStudyPlugin(app);
  plugin.manifest = { id: "margin-study" };
  plugin.disk = { settings: { backupEnabled: false }, ...initial };
  const save = plugin.saveData.bind(plugin);
  plugin.saveData = async data => { writes.push(["saveData"]); await save(data); };
  const store = plugin.store = new Store(plugin);
  plugin.refreshSidebar = () => {};
  return { app, leaf, plugin, store, add, writes, blobs, sidecars };
}
`;

const stamp = "2026-12-01T00:00:00Z";
const dataSource = String.raw`
const N = 1000;
const cards = Array.from({ length: N }, (_, i) => ({
  id: "card-" + i, type: "excerpt", docPath: "Doc-" + i % 10 + ".pdf", page: i % 50 + 1,
  title: "标题 " + i + " 民法典条款",
  front: ("第 " + i + " 条摘录正文内容，包含核心法条和重点知识分析。").repeat(3),
  back: "批注解析 " + i + "：注意区分构成要件与法律后果。",
  color: ["#ffeb3b", "#8bc34a", "#03a9f4", "#ff9800"][i % 4],
  tags: ["tag-" + i % 20, i % 3 === 0 ? "重点" : "基础"], links: i ? ["card-" + (i - 1)] : [],
  createdAt: "2026-12-0" + (i % 9 + 1) + "T10:00:00Z", updatedAt: "2026-12-0" + (i % 9 + 1) + "T12:00:00Z",
}));
const nodes = cards.map((card, i) => ({
  id: "node-" + i, cardId: card.id, canvasId: i < 600 ? "canvas-0" : "canvas-1",
  parentId: i === 0 || i === 600 ? null : "node-" + (i < 600 ? Math.floor((i - 1) / 3) : 600 + Math.floor((i - 601) / 3)),
  x: i % 20 * 260, y: Math.floor(i / 20) * 140, title: "", collapsed: false, order: i % 3,
}));
const reviewDecks = Array.from({ length: 10 }, (_, i) => ({
  id: "deck-" + i, name: "卡组 " + i, studySetIds: i === 0 ? ["set-0"] : [],
  cardIds: cards.filter((_, j) => j % 10 === i || i === 0 && j < 500).map(card => card.id), createdAt: stamp,
}));
const studySets = [{
  id: "set-0", name: "大型考研学习集", docPaths: Array.from({ length: 10 }, (_, i) => "Doc-" + i + ".pdf"),
  cardIds: cards.map(card => card.id), reviewDeckId: "deck-0", createdAt: stamp,
}];
const canvases = [
  { id: "canvas-0", name: "主脑图", studySetId: "set-0", createdAt: stamp },
  { id: "canvas-1", name: "副脑图", studySetId: "set-0", createdAt: stamp },
];
let disk = {
  schemaVersion: 3, revision: 1, cards, nodes, edges: [], srs: {}, studySets, canvases, reviewDecks,
  activeStudySetId: "set-0", activeCanvasId: "canvas-0", activeReviewDeckId: "deck-0",
  documents: studySets[0].docPaths.map((path, i) => ({ id: "doc-" + i, path, addedAt: stamp })),
};
`;

const storeSource = `
import assert from "node:assert/strict";
import { Store } from "./src/model/store";
import { cardsFromBoardSource, boardMatchesQuery, groupBoardCards } from "./src/board/boardModel";
const stamp = ${JSON.stringify(stamp)};
${dataSource}
export async function benchStore() {
  const files = new Map();
  let writes = 0;
  const adapter = {
    exists: async path => files.has(path), read: async path => files.get(path),
    mkdir: async () => { writes++; }, write: async (path, value) => { writes++; files.set(path, value); },
    remove: async path => { writes++; files.delete(path); },
    rename: async (from, to) => { writes++; files.set(to, files.get(from)); files.delete(from); },
  };
  const storage = {
    app: { vault: { getFiles: () => [], getAbstractFileByPath: () => null, adapter } },
    loadData: async () => JSON.parse(JSON.stringify(disk)),
    saveData: async value => { writes++; disk = JSON.parse(JSON.stringify(value)); },
  };
  const now = () => performance.now();
  const measure = run => { const start = now(); run(); return now() - start; };
  const store = new Store(storage);
  const start = now();
  await store.load();
  const coldLoadMs = now() - start;
  await store.flush();
  const coldWrites = writes;
  assert.equal(store.cards.length, N);
  assert.equal(store.nodes.length, N);
  assert.equal(store.reviewDecks.length, 10);
  for (let d = 0; d < 10; d++) {
    store.saveAnnotationsDebounced("Doc-" + d + ".pdf", Array.from({ length: 50 }, (_, j) => ({
      id: "ann-" + d + "-" + j, type: "highlight", page: j % 20 + 1,
      rects: [[10, 20, 100, 14]], text: "高亮文本 " + d + "-" + j, color: "#ffeb3b",
      cardId: "card-" + (d + j * 10), createdAt: stamp,
    })));
  }
  await store.flush();

  let found = 0;
  const getCardAndNode10kMs = measure(() => {
    for (let i = 0; i < 10000; i++) {
      const id = i * 97 % N;
      if (store.getCard("card-" + id)?.id && store.getNode("node-" + id)?.cardId) found++;
    }
  });
  assert.equal(found, 10000);
  // 保持规划基准中查询、更新与保存的执行顺序。
  for (let i = 0; i < N; i++) store.cardReviewDecks("card-" + i);
  for (let i = 0; i < 50; i++) store.cardsForStudySet("set-0");
  const updateCard20xMs = measure(() => {
    for (let i = 0; i < 20; i++) store.updateCard("card-" + i, { back: "更新批注 " + i + " v2" });
  });
  const revision = disk.revision;
  const persistStart = now();
  for (let i = 0; i < 5; i++) {
    store.moveNode("node-0", 10 + i, 20 + i);
    await store.flush();
  }
  const persistMain5xMs = now() - persistStart;
  assert.equal(disk.revision - revision, 5);
  assert.equal(disk.cards[19].back, "更新批注 19 v2");

  // 每轮重跑完整查询与分组。取中位数，避免单次调度抖动左右门禁。
  const boardQueryAndGroupSamplesMs = Array.from({ length: 7 }, () => {
    let count, grouped;
    const elapsed = measure(() => {
      const source = cardsFromBoardSource(store, { kind: "studyset", id: "set-0" });
      count = source.length;
      const matched = source.filter(card => boardMatchesQuery(store, card, "重点 -不存在词"));
      grouped = groupBoardCards(store, matched, "color", "tag");
    });
    assert.equal(count, 1000);
    assert.ok(grouped.length > 0);
    return elapsed;
  });
  const sortedSamples = boardQueryAndGroupSamplesMs.slice().sort((left, right) => left - right);
  const boardQueryAndGroup1kMs = sortedSamples[Math.floor(sortedSamples.length / 2)];
  return { coldLoadMs, coldWrites, getCardAndNode10kMs, updateCard20xMs, persistMain5xMs, boardQueryAndGroup1kMs,
    boardQueryAndGroupSamplesMs };
}
`;

const browserSource = syntheticHost + String.raw`
import { ReaderView } from "./src/pdf/readerView";
import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
import { CardBoardRenderer } from "./src/board/cardBoardRenderer";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";

const measure = action => { const start = performance.now(); action(); return performance.now() - start; };
const p95 = values => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const stamp = "2026-12-01T00:00:00Z";
const ids = Array.from({ length: 500 }, (_, i) => "card-" + i);
const cards = ids.map((id, i) => ({
  id, type: "excerpt", docPath: "Study.pdf", title: "考点 " + i, front: "考点 " + i + " 的第一条摘录。\n\n第二段摘录。",
  back: "批注", color: ["#c48266", "#577aa5", "#3c8d63"][i % 3],
  tags: [i % 2 ? "奇数" : "偶数"], links: [], createdAt: stamp,
}));
const nodes = ids.map((cardId, i) => ({
  id: "node-" + i, cardId, canvasId: "map", parentId: i ? "node-" + Math.floor((i - 1) / 3) : null,
  x: 80 + i % 4 * 310, y: 80 + Math.floor(i / 4) * 220, title: "", collapsed: false,
}));
const initial = {
  schemaVersion: 3, cards, nodes,
  studySets: [{ id: "study", name: "公开性能样本", docPaths: ["Study.pdf"], cardIds: ids }],
  canvases: [{ id: "map", name: "公开脑图", studySetId: "study", display: { cardWidth: 230 } }],
  activeStudySetId: "study", activeCanvasId: "map",
};
const fixture = library(initial);

async function withSurface(action) {
  surface.hidden = false;
  try { return await action(); }
  finally { surface.replaceChildren(); surface.hidden = true; }
}

async function mindmap() {
  return withSurface(async () => {
    const { store, plugin } = fixture;
    store.settings.mindmapNodeMenuTrigger = "select";
    const renderer = new MindmapRenderer(plugin, { nativeChrome: true });
    renderer.mount(surface);
    await settle();
    const node = index => renderer.nodeEls.get("node-" + index);
    ensure(renderer.nodeEls.size === 500 && renderer.svg.querySelectorAll("path[data-branch-node]").length === 499,
      "脑图未挂载全部节点与结构线");
    try {
      const edit = [], reuse = [], selection = [];
      // 沿用 PERF-02 的四次预热，单独保留冷加载指标。
      for (let i = -4; i < 8; i++) {
        const id = 1 + Math.abs(i % 2);
        const before = new Map(renderer.nodeEls);
        store.updateCard("card-" + id, { title: "单卡编辑 " + i, color: i % 2 ? "#774433" : "#446644" });
        const editMs = measure(() => renderer.render());
        const reused = [...before].filter(([key, element]) => renderer.nodeEls.get(key) === element).length / 500;
        ensure(node(id).textContent.includes("单卡编辑 " + i), "编辑没有在脑图呈现");
        const other = 3 - id;
        node(other).click();
        const selectionMs = measure(() => node(id).click());
        if (i >= 0) { edit.push(editMs); reuse.push(reused); selection.push(selectionMs); }
        ensure(node(id).classList.contains("is-selected") && !node(other).classList.contains("is-selected"), "选区没有切换");
        await settle();
      }

      const source = node(0), bounds = source.getBoundingClientRect();
      const x = bounds.left + bounds.width * .4, y = bounds.top + bounds.height * .5;
      const dispatch = (type, clientX, clientY, target = window) => target.dispatchEvent(new PointerEvent(type, {
        pointerId: 196, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1,
        bubbles: true, cancelable: true, clientX, clientY,
      }));
      const original = document.elementsFromPoint, raf = window.requestAnimationFrame;
      const startPosition = store.getNode("node-0").x;
      let hits = 0, peakHits = 0;
      const drag = [];
      document.elementsFromPoint = function (...args) { hits++; return original.apply(this, args); };
      try {
        dispatch("pointerdown", x, y, source);
        for (let i = 1; i <= 60; i++) {
          const before = hits;
          let frameWork = 0;
          window.requestAnimationFrame = callback => raf.call(window, timestamp => {
            frameWork += measure(() => callback(timestamp));
          });
          const inputWork = measure(() => {
            for (let sample = 0; sample < 3; sample++) dispatch("pointermove", x + i + sample / 3, y + i * 2);
          });
          window.requestAnimationFrame = raf;
          await frame();
          drag.push(inputWork + frameWork);
          peakHits = Math.max(peakHits, hits - before);
        }
        dispatch("pointerup", x + 60, y + 120);
      } finally {
        document.elementsFromPoint = original;
        window.requestAnimationFrame = raf;
      }
      ensure(store.getNode("node-0").x !== startPosition && peakHits > 0, "拖拽没有提交或未触发命中检测");
      return { editMs: Math.max(...edit), reuse: Math.min(...reuse), selectionMs: Math.max(...selection),
        dragP95Ms: p95(drag), dragHitTests: peakHits, dragSteps: drag.length };
    } finally { renderer.destroy(); await store.flush(); }
  });
}

async function pdf() {
  const { leaf, plugin, store } = fixture;
  const reader = new ReaderView(leaf, plugin);
  const method = typeof reader.renderPageNow === "function" ? "renderPageNow" : "renderPage";
  const render = reader[method].bind(reader);
  let active = 0, peak = 0, starts = 0;
  reader[method] = async (...args) => {
    peak = Math.max(peak, ++active);
    starts++;
    try { return await render(...args); }
    finally { active--; }
  };
  reader.load();
  try {
    await reader.onOpen();
    await reader.onLoadFile(fixture.app.vault.getAbstractFileByPath("Study.pdf"));
    const controller = reader.annController;
    const scroll = reader.getScrollContainer();
    const quiet = async () => {
      for (let i = 0; i < 180 && (active || reader.queuedPageRenders?.size); i++) await frame();
      ensure(!active && !reader.queuedPageRenders?.size, "PDF 队列未清空");
    };
    await settle();
    await quiet();
    peak = 0;
    starts = 0;
    let offscreenCachedPages = 0;
    const sampleCache = () => {
      const count = [...reader.pages].filter(([page, rec]) => !reader.visiblePages.has(page) && rec.canvas.width > 0 && rec.canvas.height > 0).length;
      offscreenCachedPages = Math.max(offscreenCachedPages, count);
    };
    const maxScroll = scroll.scrollHeight - scroll.clientHeight;
    for (let i = 1; i <= 30; i++) {
      scroll.scrollTop = Math.round(maxScroll * i / 30);
      await frame();
      sampleCache();
    }
    await quiet();
    sampleCache();
    const pdfRenderPeak = peak;
    ensure(reader.getDoc().numPages === 50 && starts >= 10 && scroll.scrollTop > 0, "PDF 快滚未覆盖足够页面");

    const annotations = Array.from({ length: 50 }, (_, i) => ({
      id: "ann-" + i, type: "highlight", docPath: "Study.pdf", page: 1 + i,
      rects: [{ x: 25, y: 155, w: 60, h: 16 }], pdfCoordinateSpace: "pdf",
      color: "#fde093", text: "Public annotation " + i, noteText: "Public note " + i, createdAt: stamp,
    }));
    controller.cache.push(...annotations);
    controller.refreshAll();
    await settle();
    await quiet();
    const counts = { syncOcclusionElements: 0, renderTitleLinks: 0 };
    for (const name of Object.keys(counts)) {
      const impl = controller[name].bind(controller);
      controller[name] = (...args) => { counts[name]++; return impl(...args); };
    }
    for (let i = 0; i < 5; i++) controller.onAnnotationsChanged();
    await settle();
    const marks = reader.containerEl.querySelectorAll(".ms-ann-highlight").length;
    ensure(marks > 0, "已渲染页没有批注 DOM");
    return { pdfRenderPeak, offscreenCachedPages, ...counts, scrollSteps: 30, starts, marks };
  } finally { await reader.onClose(); reader.unload(); await store.flush(); reader.containerEl.remove(); }
}

async function board() {
  return withSurface(async () => {
    const renderer = new CardBoardRenderer(fixture.plugin, { nativeChrome: true });
    const visible = () => [...surface.querySelectorAll(".ms-board-card")];
    const firstScreenMs = measure(() => renderer.mount(surface));
    const firstScreenCards = visible().length;
    try {
      for (let i = 0; i < 45 && visible().length < 500; i++) await frame();
      ensure(visible().length === 500 && new Set(visible().map(card => card.dataset.cardId)).size === 500,
        "看板没有渲染全部 500 张唯一卡片");
      const input = surface.querySelector('input[aria-label="搜索看板卡片"]');
      const select = surface.querySelector("select");
      const options = Array.from(select.options);
      let sourceRebuilds = 0, searchRenders = 0;
      const observer = new MutationObserver(records => {
        sourceRebuilds += records.filter(record => record.removedNodes.length > 0).length;
      });
      observer.observe(select, { childList: true });
      const render = renderer.render.bind(renderer);
      renderer.render = (...args) => { searchRenders++; return render(...args); };
      try {
        for (const value of ["考", "考点", "考点 499"]) {
          input.value = value;
          input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
        const synchronousSearchRenders = searchRenders;
        await sleep(180);
        await settle();
        ensure(visible().length === 1 && visible()[0].dataset.cardId === "card-499", "防抖后的看板未应用最后一次检索");
        return { firstScreenMs, firstScreenCards, searchRenders, synchronousSearchRenders, sourceRebuilds,
          sourceReused: select === surface.querySelector("select") && options.every((option, i) => option === select.options[i]) };
      } finally { observer.disconnect(); }
    } finally { renderer.dispose(); }
  });
}

async function workspace() {
  const { store, plugin, leaf } = fixture;
  store.getCanvas("map").handwriting = {
    version: 1, activeLayerId: "ink", layers: [{ id: "ink", name: "Ink",
      strokes: Array.from({ length: 500 }, (_, j) => ({
        id: "ink-" + j, tool: "pen", color: "#333", width: 2,
        points: Array.from({ length: 60 }, (_, i) => ({ x: i, y: j, pressure: .5 })),
      })),
    }],
  };
  const ws = plugin.studyWorkspace = new StudyWorkspaceView(leaf, plugin);
  ws.load();
  try {
    await ws.setState({ tabs: [], reader: false, mindmap: true, auxiliary: "none" });
    await ws.onOpen();
    await settle();
    const renderer = ws.renderer;
    ensure(renderer.nodeEls.size === 500 && store.getCanvas("map").handwriting.layers[0].strokes.length === 500, "工作区大画布未挂载");
    const render = renderer.render.bind(renderer);
    const drawLibrary = ws.drawLibrary.bind(ws);
    let noopRedraws = 0, libraryRedraws = 0;
    renderer.render = (...args) => { noopRedraws++; return render(...args); };
    ws.drawLibrary = (...args) => { libraryRedraws++; return drawLibrary(...args); };
    const samples = [];
    for (let i = 0; i < 10; i++) {
      samples.push(measure(() => ws.refresh(false)));
      await settle();
    }
    return { noopMs: Math.max(...samples), noopRedraws, libraryRedraws, strokes: 500 };
  } finally { await ws.onClose(); ws.unload(); await store.flush(); }
}

(async () => {
  fixture.add("Study.pdf", await fetch("/study.pdf").then(response => response.arrayBuffer()));
  await fixture.store.load();
  window.fixture = { mindmap, pdf, board, workspace, runtimeErrors };
})().catch(error => { window.fixtureError = error.stack; });
`;

async function runBenchmarks() {
  const compiled = await bundle(storeSource, "node");
  const { benchStore } = await import("data:text/javascript;base64," + Buffer.from(compiled.contents).toString("base64"));
  const data = await benchStore();
  let browserMetrics;
  await withChromium("test-02-perf", browserSource, 50, async ({ evaluate }) => {
    browserMetrics = {};
    for (const group of ["mindmap", "pdf", "board", "workspace"]) {
      browserMetrics[group] = await evaluate("fixture." + group + "()");
    }
    browserMetrics.errors = await evaluate("fixture.runtimeErrors");
  });
  const { mindmap, pdf, board, workspace, errors } = browserMetrics;
  const max = (value, limit) => value <= limit;
  const equal = (value, limit) => value === limit;
  const min = (value, limit) => value >= limit;
  const thresholds = [
    ["P1", "coldLoadMs", data.coldLoadMs, 10.25, max, 30],
    ["P1", "coldWrites", data.coldWrites, null, equal, 0],
    ["P1", "getCardAndNode10kMs", data.getCardAndNode10kMs, 25.88, max, 2.5],
    ["P1", "updateCard20xMs", data.updateCard20xMs, 121.88, max, 40],
    ["P1", "persistMain5xMs", data.persistMain5xMs, 761.61, max, 300],
    ["P2", "editMs", mindmap.editMs, null, max, 6],
    ["P2", "domReuseRatio", mindmap.reuse, 0, min, .99],
    ["P2", "selectionMs", mindmap.selectionMs, null, max, 3],
    ["P2", "dragP95FrameWorkMs", mindmap.dragP95Ms, null, max, 16.6],
    ["P2", "dragHitTestsPerFrame", mindmap.dragHitTests, null, max, 1],
    ["P3", "pdfRenderPeak", pdf.pdfRenderPeak, null, max, 2],
    ["P3", "offscreenCachedPages", pdf.offscreenCachedPages, null, max, 4],
    ["P3", "syncOcclusionElements", pdf.syncOcclusionElements, null, equal, 1],
    ["P3", "renderTitleLinks", pdf.renderTitleLinks, null, equal, 1],
    ["P4", "boardQueryAndGroup1kMs", data.boardQueryAndGroup1kMs, 27.31, max, 5],
    ["P4", "firstScreenMs", board.firstScreenMs, null, max, 30],
    ["P4", "firstScreenCards", board.firstScreenCards, 500, equal, 80],
    ["P4", "searchRenders", board.searchRenders, 3, equal, 1],
    ["P4", "synchronousSearchRenders", board.synchronousSearchRenders, 3, equal, 0],
    ["P4", "sourceRebuilds", board.sourceRebuilds, null, equal, 0],
    ["P4", "sourceReused", board.sourceReused, false, equal, true],
    ["P5", "noopMs", workspace.noopMs, null, max, 1],
    ["P5", "noopRedraws", workspace.noopRedraws, null, equal, 0],
    ["P5", "libraryRedraws", workspace.libraryRedraws, null, equal, 0],
  ];
  const checks = thresholds.map(([group, metric, actual, baseline, compare, limit]) => ({
    group, metric, baseline, actual, limit, comparison: compare.name, pass: compare(actual, limit),
  }));
  const passed = checks.filter(check => check.pass).length;
  console.log(JSON.stringify({ baselineCommit: "3a6960c", checks, boardQueryAndGroupSamplesMs: data.boardQueryAndGroupSamplesMs, browserMetrics }, null, 2));
  console.log(passed + "/" + checks.length + " 性能断言通过");
  if (passed !== checks.length || errors.length) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await runBenchmarks();
}
