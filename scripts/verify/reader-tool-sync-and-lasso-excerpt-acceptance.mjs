/**
 * [INPUT]: 依赖公开合成 Obsidian 宿主、真实阅读器、生产样式与生成的 PDF、HTML、DOCX。
 * [OUTPUT]: 验证空套索摘录、撤销重做、笔迹优先与框选状态双向同步。
 * [POS]: 通过浏览器运行 FB7-02 的公开交互验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { strToU8, zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const [obsidian, styles] = await Promise.all([
  readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8"),
  readFile(new URL("styles.css", root)),
]);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aN0AAAAASUVORK5CYII=";
const html = '<h1>区域摘录</h1><p>Text to excerpt from the document.</p><img width="140" height="110" src="data:image/png;base64,' + png + '">';
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const officeRels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relsNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
const docx = zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  "_rels/.rels": strToU8(`<Relationships xmlns="${relsNamespace}"><Relationship Id="doc" Type="${officeRels}/officeDocument" Target="word/document.xml"/></Relationships>`),
  "word/_rels/document.xml.rels": strToU8(`<Relationships xmlns="${relsNamespace}"><Relationship Id="pic" Type="${officeRels}/image" Target="media/test.png"/></Relationships>`),
  "word/document.xml": strToU8(`<w:document xmlns:w="${wordNamespace}" xmlns:r="${officeRels}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:t>Word region excerpt fixture.</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="1333500" cy="1047750"/><wp:docPr id="1" name="Picture"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="pic"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`),
  "word/media/test.png": Buffer.from(png, "base64"),
});
const pdf = await PDFDocument.create();
for (let index = 0; index < 2; index++) {
  const page = pdf.addPage([450, 620]);
  page.drawText("Visible text across the PDF's content layer", { x: 42, y: 480, size: 16 });
}
const pdfBytes = await pdf.save();

async function run() {
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const check = (value, message) => {
    if (!value) throw new Error(message);
    return value;
  };
  const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function waitFor(read, message) {
    const deadline = performance.now() + 5000;
    do {
      const value = read();
      if (value) return value;
      await tick();
    } while (performance.now() < deadline);
    throw new Error(message);
  }
  const files = ["First.pdf", "Second.pdf", "Diagram.html", "Diagram.docx"].map(path => new TFile(path));
  const disk = new Map();
  let saved = { settings: { backupEnabled: false, autoCardOnRegion: true, autoNodeOnCard: true, autoHighlightOnSelect: true } };
  let gate, release;
  const app = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => files,
      getAbstractFileByPath: path => files.find(file => file.path === path) ?? null,
      read: async () => fixtureHtml,
      readBinary: async file => {
        if (file.path === "Second.pdf" && gate) await gate;
        return fetch(file.extension === "docx" ? "/diagram.docx" : "/paper.pdf").then(response => response.arrayBuffer());
      },
      on: () => ({ off() {} }),
      adapter: {
        exists: async path => disk.has(path), read: async path => disk.get(path),
        write: async (path, value) => disk.set(path, value),
        writeBinary: async (path, value) => disk.set(path, value.slice(0)),
        rename: async (from, to) => { disk.set(to, disk.get(from)); disk.delete(from); },
        remove: async path => disk.delete(path), mkdir: async () => {},
        getResourcePath: path => URL.createObjectURL(new Blob([disk.get(path) ?? ""])),
      },
    },
    workspace: { activeLeaf: null, on: () => ({ off() {} }), requestSaveLayout() {} },
  };
  const store = new Store({
    app, loadData: async () => structuredClone(saved), saveData: async value => { saved = structuredClone(value); },
  });
  await store.load();
  const set = store.createStudySet("FB7-02", files.map(file => file.path));
  const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
  app.workspace.activeLeaf = leaf;
  const plugin = {
    app, store, viewEvents: {}, manifest: { id: "margin-study" }, activeReader: null,
    refreshMindmap() { view.refresh(); }, refreshSidebar() { view.refresh(); }, ensureSplitLayout: async () => {},
  };
  const view = new StudyWorkspaceView(leaf, plugin);
  plugin.studyWorkspace = view; leaf.view = view; view.load();
  const results = [];
  const target = selector => check(view.containerEl.querySelector(selector), "Missing element: " + selector);
  const active = () => check(view.getReader(), "Reader is missing");
  const state = expected => {
    const reader = active();
    const actual = target(".ms-study-workspace").dataset.readerTool;
    check((actual === "region") === reader.getRegionMode() && reader.getRegionMode() === expected,
      "Workspace and reader region mode differ: " + JSON.stringify({ actual, expected, mode: reader.getRegionMode() }));
    const buttons = view.containerEl.querySelectorAll('button[data-reader-tool="region"], .ms-bottom-action[aria-label="矩形"]');
    check([...buttons].every(button => button.getAttribute("aria-pressed") === String(expected)), "A rectangle button is out of sync");
  };
  const regionButton = () => target('button[data-reader-tool="region"], .ms-bottom-action[aria-label="矩形"]');
  const annotations = reader => store.loadAnnotations(reader.getFilePath());
  const penOverlay = reader => check(reader.getScrollContainer().querySelector(".ms-pen-overlay"), "Pen overlay missing");
  function pointer(element, type, x, y) {
    const press = type !== "pointerup";
    element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 41, pointerType: "mouse", isPrimary: true,
      button: type === "pointermove" ? -1 : 0, buttons: press ? 1 : 0, clientX: x, clientY: y,
    }));
  }
  function drag(element, points) {
    pointer(element, "pointerdown", ...points[0]);
    for (const point of points.slice(1, -1)) pointer(element, "pointermove", ...point);
    pointer(element, "pointerup", ...points.at(-1));
  }
  const loop = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]];

  async function checkLasso(reader, x, y) {
    check((await annotations(reader)).length === 0, "Fixture must start with no annotations");
    const before = store.cards.length;
    view.setReaderHandwritingMode("lasso", false);
    state(false);
    drag(penOverlay(reader), loop(x, y, 19, 54));
    drag(penOverlay(reader), loop(x, y, 54, 19));
    await tick();
    check((await annotations(reader)).length === 0 && store.cards.length === before, "Micro-lasso created an excerpt");
    drag(penOverlay(reader), loop(x, y, 20, 20));
    await waitFor(() => store.cards.length === before + 1, "Empty lasso did not create a card");
    const [region] = await annotations(reader);
    const card = store.cards.find(item => item.anchorAnnId === region?.id);
    check(region?.type === "region" && /^data:image\//.test(region.image ?? "") && card?.image,
      "Lasso requires a region with a captured image and a linked image card");
    const image = new Image(); image.src = region.image; await image.decode();
    check(image.naturalWidth > 0 && image.naturalHeight > 0, "Region image cannot be decoded");
    check(store.nodes.some(node => node.cardId === card.id), "Lasso did not create a mind map node");
    const historyKey = shiftKey => penOverlay(reader).dispatchEvent(new KeyboardEvent("keydown", {
      key: "z", ctrlKey: true, shiftKey, bubbles: true, cancelable: true,
    }));
    historyKey(false);
    check((await annotations(reader)).length === 0 && store.cards.length === before &&
      !store.nodes.some(node => node.cardId === card.id), "Undo left part of the lasso excerpt behind");
    historyKey(true);
    check((await annotations(reader)).some(item => item.id === region.id && item.image === region.image) &&
      store.cards.some(item => item.id === card.id) && store.nodes.some(node => node.cardId === card.id),
    "Redo did not restore the region, card and node");
    results.push({ file: reader.getFilePath(), imageWidth: image.naturalWidth, imageHeight: image.naturalHeight, undoRedo: true, microDrags: 2 });
  }

  try {
    await view.onOpen();
    const first = await view.openFile(files[0]);
    await first.renderPage(1);
    const canvas = first.getPageRecord(1).canvas;
    const page = canvas.getBoundingClientRect();
    await checkLasso(first, page.left + 45, page.top + 80);
    first.setHandwritingMode("pen");
    drag(penOverlay(first), [[page.left + 156, page.top + 220], [page.left + 175, page.top + 229], [page.left + 190, page.top + 236]]);
    check((await annotations(first)).filter(item => item.type === "pen").length === 1, "The ink fixture stroke was not stored");
    first.setHandwritingMode("lasso");
    drag(penOverlay(first), loop(page.left + 145, page.top + 205, 65, 60));
    check(first.getScrollContainer().querySelector(".ms-pen-selection-toolbar:not([hidden])") &&
      (await annotations(first)).filter(item => item.type === "region").length === 1, "Ink hit did not retain the selection toolbar or created another excerpt");
    results.push({ inkPriority: true });

    store.setStudyInterface(set.id, "scenes");
    store.selectStudyScene(set.id, "standard", "excerpt");
    view.refresh(true);
    first.setHandwritingMode("pen");
    regionButton().click();
    state(true);
    check(first.getHandwritingMode() === "off", "Switching from pen left handwriting active");
    first.setBlockSelectionMode(true);
    state(false);
    first.setBlockSelectionMode(false);
    regionButton().click();
    first.beginTextAnnotation();
    state(false);
    first.setRegionMode(true);
    state(true);
    const pdfController = first.annController;
    const region = (await annotations(first)).find(item => item.type === "region");
    pdfController.beginRegionResize(region);
    state(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    pdfController.beginRegionReselect(region);
    state(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    state(false);
    check(pdfController.automaticTextExcerpt, "Auto text excerpt must be enabled for the text-mode control case");
    first.setRegionMode(true);
    target('[data-scene-id="recall"][role="tab"]').click();
    state(false);
    target('[data-scene-id="excerpt"][role="tab"]').click();
    results.push({ penToRegion: true, blockExit: true, textAnnotationExit: true, resizeExit: true, reselectExit: true, recallExit: true });

    gate = new Promise(resolve => { release = resolve; });
    const opening = view.openFile(files[1]);
    const second = await waitFor(() => {
      const reader = view.getReader();
      return reader && reader !== first && reader.annController && reader;
    }, "Second tab did not start loading");
    regionButton().click();
    state(false);
    check(second.annController.pendingRegionMode === true, "Region request was lost while loading");
    release();
    await opening;
    state(true);
    check(!second.annController.automaticTextExcerpt, "Rectangle mode left automatic text excerpt on");
    await second.renderPage(1);
    const text = await waitFor(() => second.getScrollContainer().querySelector(".ms-text-layer span"), "PDF text layer did not render");
    const bounds = text.getBoundingClientRect();
    const pageRecord = second.getPageRecord(1), renderedScale = pageRecord.renderedScale;
    pageRecord.renderedScale = renderedScale / 1.2;
    drag(text, [[bounds.left + 1, bounds.top + 1], [bounds.left + 75, bounds.top + 55], [bounds.left + 92, bounds.top + 63]]);
    pageRecord.renderedScale = renderedScale;
    check(notices.some(message => message.includes("页面正在缩放")) &&
      (await annotations(second)).length === 0, "Interrupted zoom should give feedback and leave no excerpt");
    const range = document.createRange(); range.selectNodeContents(text); window.getSelection().addRange(range);
    drag(text, [[bounds.left + 1, bounds.top + 1], [bounds.left + 75, bounds.top + 55], [bounds.left + 92, bounds.top + 63]]);
    await new Promise(resolve => setTimeout(resolve, 240));
    const selected = await annotations(second);
    check(selected.length === 1 && selected[0].type === "region" && selected[0].image, "Rectangle over PDF text must capture one region and no highlight");
    await second.loadFileByPath(files[1].path, true);
    state(true);
    await second.movePdfPage(1, 2);
    state(true);
    await second.refreshExtendLayout();
    state(true);
    target('[role="tab"][title="First.pdf"]').click();
    await waitFor(() => view.getReader()?.getFilePath() === files[0].path && view.getReader()?.getRegionMode(), "First PDF did not restore region after tab switch");
    state(true);
    results.push({ loading: true, zoomFeedback: true, dragAcrossPdfText: true, reload: true, pageEdit: true, pageLayoutRefresh: true, tabSwitch: true });

    for (const file of files.slice(2)) {
      const reader = await view.openFile(file);
      state(file.extension === "html");
      const picture = check(reader.getBodyEl().querySelector("img"), "Fixture document picture missing: " + file.path);
      await picture.decode();
      const bounds = picture.getBoundingClientRect();
      await checkLasso(reader, bounds.left + 4, bounds.top + 4);
    }
    return results;
  } finally {
    release?.();
    await view.onClose();
    view.unload();
  }
}

const bundle = await build({
  stdin: {
    contents: [
      'import { TFile, notices } from "obsidian";',
      'import { Store } from "./src/model/store";',
      'import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";',
      "const fixtureHtml = " + JSON.stringify(html) + ";",
      run.toString(),
      "run().then(result => { window.fb702 = { result }; }, error => { window.fb702 = { error: error.stack }; });",
    ].join("\n"),
    resolveDir: fileURLToPath(root),
  },
  bundle: true, platform: "browser", target: "chrome120", format: "esm", external: ["canvas"], write: false,
  plugins: [{
    name: "fb7-02-public-host",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
      builder.onResolve({ filter: /^(?:crypto|(?:node:)?https?)$/ }, () => ({ path: "offline", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        contents: path === "obsidian" ? obsidian : "export function request(){throw new Error('fixture is offline');} export function createHash(){throw new Error('hash unavailable');}",
        loader: "ts", resolveDir: fileURLToPath(root),
      }));
    },
  }],
});
const assets = new Map([
  ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures,.test-item-view,.view-content{margin:0;height:100%}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/paper.pdf", ["application/pdf", pdfBytes]],
  ["/diagram.docx", ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
const browser = (...args) => runBrowser("marginstudy-fb7-02-" + process.pid, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("set", "viewport", "1280", "900");
  await browser("wait", "--fn", "Boolean(window.fb702)");
  const { result, error } = JSON.parse((await browser("eval", "window.fb702")).stdout);
  assert.equal(error, undefined, error);
  assert.equal(result.length, 6);
  console.log("PASS FB7-02 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
