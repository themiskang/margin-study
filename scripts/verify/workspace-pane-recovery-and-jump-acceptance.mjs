/**
 * [INPUT]: 依赖生产工作区、脑图、阅读器和样式，以及合成 Obsidian 宿主与文档。
 * [OUTPUT]: 验证顶栏高度、窗格重开、跨格式批注与页码定位。
 * [POS]: 用共用 Chromium 后端执行 FB17-02 公开验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const source = String.raw`
import { TFile, notices } from "obsidian";
import MarginStudyPlugin from "./src/main";
import { Store } from "./src/model/store";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { MindmapView } from "./src/mindmap/mindmapView";
import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const pdf = new TFile("Three pages.pdf");
const word = new TFile("Long Word.docx");
const markdown = new TFile("Long Markdown.md");
const files = [pdf, word, markdown];
const pdfBytes = fetch("/fixture.pdf").then(response => response.arrayBuffer());
const paragraphs = Array.from({ length: 120 }, (_, index) => "Paragraph " + index + " as reading context.");
const anchorLine = 76;
const quote = paragraphs[anchorLine];
const wordBytes = fixtureDocx(paragraphs.map(text => "<p>" + text + "</p>").join("")).buffer;
const sidecars = new Map();
const readCounts = new Map();
let pdfLoadGate, releasePdfLoad;
const adapter = {
  exists: async path => sidecars.has(path) || files.some(file => file.path === path),
  read: async path => sidecars.get(path),
  write: async (path, data) => { sidecars.set(path, data); },
  writeBinary: async (path, data) => { sidecars.set(path, data); },
  mkdir: async () => {},
  remove: async path => { sidecars.delete(path); },
  rename: async (oldPath, newPath) => { sidecars.set(newPath, sidecars.get(oldPath)); sidecars.delete(oldPath); },
};
const countRead = file => readCounts.set(file.path, (readCounts.get(file.path) ?? 0) + 1);
const app = {
  vault: {
    configDir: ".obsidian", getFiles: () => files, adapter, on: () => ({ off() {} }),
    getAbstractFileByPath: path => files.find(file => file.path === path) ?? null,
    read: async file => { countRead(file); return paragraphs.join("\n"); },
    readBinary: async file => {
      countRead(file);
      if (file === word) return wordBytes.slice(0);
      await pdfLoadGate;
      return (await pdfBytes).slice(0);
    },
  },
  metadataCache: { getFirstLinkpathDest: () => null },
  workspace: {
    on: () => ({ off() {} }), requestSaveLayout() {}, revealLeaf: async () => {},
    getMostRecentLeaf: () => leaf, getLeavesOfType: () => [leaf], setActiveLeaf() {},
  },
};
const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
const plugin = new MarginStudyPlugin(app);
plugin.manifest = { id: "margin-study" };
const store = plugin.store = new Store(plugin);
let workspace, standalone, set, lastReader, realOpenDocument;
const standaloneJumps = [];
let lastClick;
document.addEventListener("click", event => { lastClick = event.target?.outerHTML?.slice(0, 160); }, true);
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

function addCard(id, file, patch) {
  store.addCard({ id, type: "excerpt", docPath: file.path, front: id,
    tags: [], links: [], createdAt: "2026-12-10", ...patch });
}
async function open() {
  await store.load();
  store.settings.autoReview = false;
  store.settings.autoNodeOnCard = false;
  set = store.createStudySet("Source jump", files.map(file => file.path));
  store.setStudyInterface(set.id, "traditional");
  addCard("pdf", pdf, { anchorAnnId: "pdf-anchor", page: 1 });
  addCard("missing", pdf, { anchorAnnId: "removed-anchor", page: 3 });
  addCard("group", pdf, { page: 1 });
  addCard("word", word, { anchorAnnId: "word-anchor" });
  addCard("markdown", pdf, { page: 1, excerptBlocks: [
    { id: "page-only", text: "Page", source: { docPath: pdf.path, page: 1 } },
    { id: "precise", text: quote, source: { docPath: markdown.path, anchorAnnId: "markdown-anchor" } },
  ] });
  for (const [index, id] of ["pdf", "missing", "group", "markdown"].entries()) {
    store.addNode({ id: "node-" + id, cardId: id, canvasId: store.activeCanvasId,
      x: 900 + index * 240, y: 750, parentId: null, collapsed: false, title: id });
  }
  store.mergeCards("group", ["word"]);
  const group = store.getCard("group");
  if (!group.mergedCards?.length || group.sources?.[0]?.anchorAnnId
      || group.sources?.[1]?.anchorAnnId !== "word-anchor") throw new Error("Invalid merged source fixture");
  const mark = { type: "highlight", color: "#ffffad", createdAt: "2026-12-10" };
  await store.saveAnnotationsNow(pdf.path, [{ ...mark, id: "pdf-anchor", docPath: pdf.path, docKind: "pdf",
    page: 2, text: "Page 2 jump target", pdfCoordinateSpace: "pdf", rects: [{ x: 55, y: 420, w: 135, h: 20 }] }]);
  const start = paragraphs.slice(0, anchorLine).join("").length;
  for (const [file, id] of [[word, "word-anchor"], [markdown, "markdown-anchor"]]) {
    await store.saveAnnotationsNow(file.path, [{ ...mark, id, docPath: file.path, docKind: "html",
      page: 0, text: quote, rects: [], range: { start, end: start + quote.length, exact: quote } }]);
  }
  workspace = plugin.studyWorkspace = leaf.view = new StudyWorkspaceView(leaf, plugin);
  workspace.load();
  await workspace.onOpen();
  lastReader = await workspace.openFile(pdf);
  await paint();
  return true;
}

const toolbar = () => document.querySelector(".ms-workspace-toolbar");
function metrics() {
  const bar = toolbar();
  const row = bar.querySelector(".ms-workspace-toolbar-top");
  const controls = bar.querySelector(".ms-workspace-toolbar-controls");
  return { height: bar.offsetHeight, minHeight: bar.style.minHeight, row: row?.style.minHeight, controls: controls?.style.minHeight };
}
function state(anchor) {
  const reader = workspace.getReader(), scroll = reader?.getScrollContainer();
  const view = scroll?.getBoundingClientRect(), root = toolbar().closest(".ms-study-workspace");
  const mark = anchor && root.querySelector('[data-ann-id="' + anchor + '"]');
  const bounds = mark?.getBoundingClientRect();
  const page = reader?.getCurrentPage?.();
  const paper = page && reader.getPageRecord?.(page)?.wrapper.getBoundingClientRect();
  const pane = kind => {
    const button = toolbar().querySelector('[data-reopen-pane="' + kind + '"]');
    const box = button?.getBoundingClientRect();
    return button ? { label: button.getAttribute("aria-label"), text: button.textContent,
      hit: !!box?.height && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) } : null;
  };
  const first = document.querySelector("#test-menu > button");
  return { path: reader?.getFilePath(), ready: !!reader && reader === plugin.activeReader,
    cached: reader === lastReader, reads: readCounts.get(pdf.path),
    reader: root.dataset.reader, mindmap: root.dataset.mindmap, viewport: scroll?.clientHeight,
    scrollTop: scroll?.scrollTop, page,
    pageVisible: !!(paper?.height && view && paper.bottom > view.top && paper.top < view.bottom),
    flashed: !!mark?.classList.contains("ms-ann-flash"), visible: !!(bounds?.height && view &&
      bounds.top >= view.top && bounds.bottom <= view.bottom && bounds.left >= view.left && bounds.right <= view.right),
    openReader: pane("reader"), openMindmap: pane("mindmap"), first: first?.textContent, disabled: first?.disabled,
    notices: notices.slice(-5), lastClick };
}
async function closeWorkspace() {
  await workspace.onClose();
  workspace.unload();
  workspace.containerEl.remove();
  workspace = null;
}
async function openStandalone() {
  standalone = new MindmapView(leaf, plugin);
  standalone.load();
  await standalone.onOpen();
  // Exercise the standalone renderer's source dispatch without emulating Obsidian leaf replacement.
  realOpenDocument = plugin.openDocument;
  plugin.openDocument = async file => ({ flashAnnotation: id => standaloneJumps.push([file.path, id]) });
  await closeWorkspace();
  standalone.renderer.revealCard("pdf");
  await paint();
  return true;
}
Object.assign(window, { fixture: {
  open, metrics, state, openStandalone, standaloneJumps,
  mode: async mode => { store.setStudyInterface(set.id, mode); workspace.refresh(true); await paint(); return metrics(); },
  clearReader: async () => {
    await workspace.setState({ ...workspace.getState(), tabs: [], activePath: undefined, reader: false, mindmap: true });
    await paint();
    return state();
  },
  showCard: async id => { workspace.renderer.revealCard(id); await paint(); return true; },
  rememberReader: () => { lastReader = workspace.getReader(); return true; },
  delayPdfLoad: () => { pdfLoadGate = new Promise(resolve => { releasePdfLoad = resolve; }); return true; },
  releasePdfLoad: () => { releasePdfLoad(); pdfLoadGate = null; return true; },
  close: async () => {
    if (workspace) await closeWorkspace();
    if (standalone) { await standalone.onClose(); standalone.unload(); plugin.openDocument = realOpenDocument; }
    await store.flush();
    return !plugin.viewEvents.onMindmapCardSelect;
  },
} });
`;
const pdf = await PDFDocument.create();
for (let number = 1; number <= 3; number++) {
  const page = pdf.addPage([595, 842]);
  page.drawText(`Page ${number} jump target`, { x: 55, y: 426, size: 14 });
}
const host = await readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8");
const bundle = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(root), sourcefile: "pane-recovery-fixture.ts", loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "isolated-host", setup(builder) {
    builder.onResolve({ filter: /^(obsidian|http|crypto)$/ }, args => ({ path: args.path, namespace: "isolated-host" }));
    builder.onLoad({ filter: /.*/, namespace: "isolated-host" }, ({ path }) => ({
      contents: path === "obsidian" ? host : "export function createServer() {} export function randomBytes() {}",
      loader: "ts", resolveDir: fileURLToPath(root),
    }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
    <style>body{margin:0}.test-item-view{height:100dvh;display:flex;flex-direction:column}
    .test-item-view>.view-content{flex:1;min-height:0}#test-menu{position:fixed;inset:46px auto auto 0;z-index:5000;display:grid}</style>
    <body class="theme-light"><main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/styles.css", ["text/css", await readFile(new URL("styles.css", root))]],
  ["/fixture.pdf", ["application/pdf", await pdf.save()]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
const browser = (...args) => runBrowser(`marginstudy-pane-recovery-${process.pid}`, ...args);
const evaluate = async script => JSON.parse((await browser("eval", script)).stdout);
const wait = script => browser("wait", "--fn", script);
const click = selector => browser("click", selector);
const state = anchor => evaluate(`fixture.state(${JSON.stringify(anchor) ?? ""})`);
const openMenu = pane => click(`.ms-workspace-context-item[aria-label^="${pane === "reader" ? "文档" : "脑图"}："]`);
const opener = pane => `[data-reopen-pane="${pane}"]`;
const node = id => `.ms-node[data-id="node-${id}"]`;
const beginMenu = async (pane, label) => {
  await openMenu(pane);
  const current = await state();
  assert.equal(current.first, label, JSON.stringify(current));
  assert.equal(current.disabled, false);
};
const activateMenu = () => click("#test-menu > button:first-child");
const closeReader = async () => {
  await beginMenu("reader", "关闭文档视图");
  await activateMenu();
  await wait("fixture.state().reader === 'false'");
};
let passed = 0;
const check = async (name, run) => {
  const evidence = await run();
  passed++;
  console.log(`PASS ${name} ${JSON.stringify(evidence)}`);
};
const verifyAnchor = async (path, id) => {
  const expression = `fixture.state(${JSON.stringify(id)})`;
  try {
    await wait(`${expression}.path === ${JSON.stringify(path)} && ${expression}.flashed`);
    await wait(`${expression}.visible`);
  } catch (error) {
    throw new Error(`Anchor ${id}: ${JSON.stringify(await state(id))}`, { cause: error });
  }
  const current = await state(id);
  assert.equal(current.reader, "true");
  assert.equal(current.openReader, null);
  assert.ok(current.viewport > 0 && current.scrollTop > 0, JSON.stringify(current));
  return current;
};

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("set", "viewport", "1400", "920");
  await wait("typeof window.fixture?.open === 'function'");
  assert.equal(await evaluate("fixture.open()"), true);

  for (const mode of ["traditional", "scenes"]) {
    await check(`${mode} 顶栏高度与两窗格重开`, async () => {
      const dimensions = await evaluate(`fixture.mode("${mode}")`);
      if (mode === "traditional") {
        assert.deepEqual([dimensions.minHeight, dimensions.row, dimensions.controls], ["58px", "28px", "30px"]);
        assert.ok(dimensions.height < 70, JSON.stringify(dimensions));
      } else {
        assert.equal(dimensions.minHeight, "");
        assert.ok(dimensions.height <= 46, JSON.stringify(dimensions));
      }
      assert.equal((await state()).openReader, null);
      assert.equal((await state()).openMindmap, null);
      await closeReader();
      const hidden = await state();
      assert.equal(hidden.viewport, 0);
      assert.deepEqual(hidden.openReader, { label: "打开文档视图", text: "打开文档", hit: true });
      await beginMenu("reader", "打开文档视图");
      await activateMenu();
      assert.equal((await state()).reader, "true");
      await closeReader();
      await click(opener("reader"));
      const reopened = await state();
      assert.ok(reopened.viewport > 0 && reopened.cached && reopened.reads === hidden.reads, JSON.stringify(reopened));
      await beginMenu("mindmap", "关闭脑图");
      await activateMenu();
      const hiddenMap = await state();
      assert.equal(hiddenMap.mindmap, "false");
      assert.equal(hiddenMap.openMindmap?.hit, true);
      assert.equal(hiddenMap.openMindmap?.text, mode === "scenes" ? "显示脑图" : "脑图");
      await beginMenu("mindmap", "显示脑图");
      await activateMenu();
      assert.equal((await state()).openMindmap, null);
      await beginMenu("mindmap", "关闭脑图");
      await activateMenu();
      await click(opener("mindmap"));
      assert.equal((await state()).mindmap, "true");
      return { dimensions, hidden, reopened, hiddenMap };
    });
  }

  await check("窄屏场景顶栏保留可直接点击的重开入口", async () => {
    await browser("set", "viewport", "390", "844");
    await closeReader();
    const reader = await state();
    const metrics = await evaluate("fixture.metrics()");
    assert.equal(reader.openReader?.hit, true, JSON.stringify(reader));
    assert.ok(metrics.height <= 46, JSON.stringify(metrics));
    await click(opener("reader"));
    return { reader, metrics };
  });
  await browser("set", "viewport", "1400", "920");

  await check("无缓存时打开首篇，加载期间关闭后仍能跳转", async () => {
    const empty = await evaluate("fixture.clearReader()");
    assert.equal(empty.path, undefined, JSON.stringify(empty));
    assert.equal(empty.openReader?.hit, true);
    await evaluate("fixture.delayPdfLoad()");
    await click(opener("reader"));
    await wait(`fixture.state().reads === ${empty.reads + 1}`);
    assert.equal((await state()).ready, false);
    await closeReader();
    await evaluate('fixture.showCard("missing")');
    await click(`${node("missing")} .ms-node-header`);
    await evaluate("fixture.releasePdfLoad()");
    await wait("fixture.state().path === 'Three pages.pdf' && fixture.state().page === 3 && fixture.state().pageVisible");
    const current = await state();
    assert.equal(current.reads, empty.reads + 1);
    assert.equal(current.reader, "true");
    await evaluate("fixture.rememberReader()");
    return current;
  });

  await check("PDF 同文档隐藏后点箭头复显并精准定位", async () => {
    await closeReader();
    await evaluate('fixture.showCard("pdf")');
    await click(`${node("pdf")} .ms-node-source`);
    const current = await verifyAnchor("Three pages.pdf", "pdf-anchor");
    assert.equal(current.page, 2);
    assert.equal(current.cached, true);
    return current;
  });

  await check("PDF 同文档隐藏后单选缺失锚点并降级到第 3 页", async () => {
    await closeReader();
    await evaluate('fixture.showCard("missing")');
    await click(`${node("missing")} .ms-node-header`);
    await wait("fixture.state().reader === 'true' && fixture.state().page === 3 && fixture.state().pageVisible");
    const current = await state();
    assert.ok(current.viewport > 0 && current.scrollTop > 0 && !current.openReader, JSON.stringify(current));
    return current;
  });

  await check("合并组卡越过无锚点首来源并跨文档定位 Word", async () => {
    await closeReader();
    await evaluate('fixture.showCard("group")');
    await click(`${node("group")} .ms-node-source`);
    return verifyAnchor("Long Word.docx", "word-anchor");
  });

  await check("摘录块优先定位 Markdown 锚点", async () => {
    await closeReader();
    await evaluate('fixture.showCard("markdown")');
    await click(`${node("markdown")} .ms-node-header`);
    return verifyAnchor("Long Markdown.md", "markdown-anchor");
  });

  await check("独立脑图接回单选跳转，保留多选与箭头", async () => {
    assert.equal(await evaluate("fixture.openStandalone()"), true);
    await evaluate(`document.querySelector('${node("pdf")}').dispatchEvent(
      new MouseEvent("click", { bubbles: true, ctrlKey: true }))`);
    assert.deepEqual(await evaluate("fixture.standaloneJumps"), []);
    await click(`${node("pdf")} .ms-node-header`);
    await click(`${node("pdf")} .ms-node-source`);
    const jumps = await evaluate("fixture.standaloneJumps");
    assert.deepEqual(jumps, Array(2).fill(["Three pages.pdf", "pdf-anchor"]));
    assert.equal(await evaluate("fixture.close()"), true);
    return jumps;
  });
  console.log(`workspace-pane-recovery-and-jump: ${passed}/9 passed`);
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
