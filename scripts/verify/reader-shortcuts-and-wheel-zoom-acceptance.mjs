/**
 * [INPUT]: 使用真实阅读器、Store、工作区、公开 Obsidian 宿主替身及合成五格式文件。
 * [OUTPUT]: 验证快捷键、焦点隔离、删除撤销、滚轮模式与缩放恢复。
 * [POS]: 在隔离 Chromium 中覆盖 FB7-07。普通滚轮使用浏览器原生输入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zipSync, strToU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const formats = ["pdf", "docx", "md", "html", "epub"];
const paragraphs = Array.from({ length: 100 }, (_, index) => `Reading passage ${index + 1}. Text remains selectable after zoom.`);
const html = paragraphs.map(text => `<p>${text}</p>`).join("");
const pdf = await PDFDocument.create();
for (let index = 0; index < 5; index++) {
  const page = pdf.addPage([540, 740]);
  for (let line = 0; line < 20; line++) {
    page.drawText(paragraphs[index * 20 + line], { x: 40, y: 680 - line * 23, size: 14 });
  }
}
const epub = zipSync({
  mimetype: strToU8("application/epub+zip"),
  "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
  "book.opf": strToU8('<package><metadata><title>Reading fixture</title></metadata><manifest><item id="one" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  "chapter.xhtml": strToU8(`<html><body>${html}</body></html>`),
});

function fixture() {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const files = ["pdf", "docx", "md", "html", "epub"].map(ext => new TFile("Reading." + ext));
  const sidecars = new Map();
  const off = () => ({ off() {} });
  const app = {
    vault: {
      configDir: ".obsidian",
      on: off,
      getFiles: () => files,
      getAbstractFileByPath: path => files.find(file => file.path === path) ?? null,
      readBinary: async file => {
        const response = await fetch("/" + file.path);
        return file.extension === "docx" ? fixtureDocx(await response.text()).buffer : response.arrayBuffer();
      },
      read: async file => (await fetch("/" + file.path)).text(),
      adapter: {
        exists: async path => sidecars.has(path), read: async path => sidecars.get(path),
        write: async (path, data) => sidecars.set(path, data), mkdir: async () => {},
        remove: async path => sidecars.delete(path),
        rename: async (a, b) => { sidecars.set(b, sidecars.get(a)); sidecars.delete(a); },
      },
    },
    workspace: { activeLeaf: null, on: off, requestSaveLayout() {}, getLeavesOfType: () => [] },
  };
  const leaf = { app, updateHeader() {}, getRoot: () => ({}) };
  app.workspace.activeLeaf = leaf;
  const plugin = new Plugin(app);
  plugin.manifest = { id: "margin-study" };
  Object.assign(plugin, {
    viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {},
  });
  const store = plugin.store = new Store(plugin);
  const ready = store.load().then(() => {
    Object.assign(store.settings, { autoCardOnHighlight: false, autoCardOnRegion: false, autoNodeOnCard: false });
    const studySet = store.createStudySet("FB7-07", files.map(file => file.path));
    store.setStudyInterface(studySet.id, "traditional");
  });
  let workspace, reader, file;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const scroll = () => reader.getScrollContainer();
  const scale = () => file.extension === "pdf" ? reader.getScale() : reader.getState().fontScale;
  const saved = () => store.loadAnnotations(file.path);
  const key = (value, options = {}, target = document.activeElement) =>
    !target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options }));
  const wheel = (deltaY, options = {}, target = scroll()) => {
    const rect = scroll().getBoundingClientRect();
    return !target.dispatchEvent(new WheelEvent("wheel", { deltaY, clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true, ...options }));
  };
  const controller = () => reader.getAnnotationController();
  async function close() {
    if (!reader) return;
    if (workspace) {
      await workspace.onClose();
      workspace.unload();
      workspace.containerEl.remove();
      plugin.studyWorkspace = workspace = undefined;
    } else {
      await reader.onClose();
      reader.unload();
      reader.containerEl.remove();
    }
    reader = undefined;
    await store.flush();
  }
  async function open(ext, embedded = false, state = {}) {
    await ready;
    await close();
    file = files.find(item => item.extension === ext);
    if (embedded) {
      workspace = plugin.studyWorkspace = new StudyWorkspaceView(leaf, plugin);
      leaf.view = workspace;
      workspace.load();
      await workspace.onOpen();
      reader = await workspace.openFile(file);
    } else {
      const View = ext === "pdf" ? ReaderView : ext === "docx" ? WordReaderView : DocumentReaderView;
      reader = leaf.view = new View(leaf, plugin);
      reader.load();
      await reader.setState({ filePath: file.path, ...(ext === "pdf" ? { scale: 1.2 } : {}), ...state });
      await reader.onOpen();
    }
    if (ext === "pdf") await reader.renderPage(1);
    await frame();
    check(reader.getFilePath() === file.path, "reader did not open " + file.path);
    return stateOfWheel();
  }
  function select(index) {
    scroll().focus({ preventScroll: true });
    const node = scroll().querySelectorAll(file.extension === "pdf" ? ".ms-text-layer span" : ".ms-word-body p")[index];
    check(node?.textContent.trim(), "text layer is missing");
    const range = document.createRange();
    range.selectNodeContents(node);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
  function mark(id) {
    const el = scroll().querySelector(`[data-ann-id="${CSS.escape(id)}"]`);
    check(el, "missing annotation element");
    el.click();
    check(el.dataset.annSelected === "true", "annotation selection marker missing");
  }
  function tool(expected) {
    check(reader.getRegionMode() === expected, "region mode out of sync");
    if (!workspace) return;
    const root = workspace.containerEl.querySelector(".ms-study-workspace");
    const buttons = root.querySelectorAll('button[data-reader-tool="region"], .ms-bottom-action[aria-label="矩形"]');
    check((root.dataset.readerTool === "region") === expected && buttons.length > 0 &&
      [...buttons].every(button => button.getAttribute("aria-pressed") === String(expected)), "workspace region controls out of sync");
  }
  async function settings() {
    await ready;
    const panel = new MarginStudySettingTab(app, plugin);
    document.body.append(panel.containerEl);
    panel.display();
    const row = name => [...panel.containerEl.querySelectorAll(".setting-item")].find(el =>
      el.querySelector(".setting-item-name").textContent === name);
    const shortcutRow = row("阅读器标注快捷键");
    const inputs = [...shortcutRow.querySelectorAll("input")];
    const assign = (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    check(inputs.map(input => input.value).join() === "Alt+R,Alt+H,Alt+U,Alt+T", "shortcut defaults");
    assign(inputs[0], "Alt+H");
    check(inputs[0].getAttribute("aria-invalid") === "true" && /同一快捷键/.test(shortcutRow.querySelector('[role="status"]').textContent)
      && store.settings.readerShortcuts.region === "Alt+R", "duplicate shortcut was accepted");
    assign(inputs[0], "Ctrl+Z");
    check(inputs[0].getAttribute("aria-invalid") === "true" && /已被/.test(shortcutRow.querySelector('[role="status"]').textContent), "reserved shortcut accepted");
    assign(inputs[0], "r");
    check(store.settings.readerShortcuts.region === "R", "custom single key not saved");
    const zoom = row("文档滚轮缩放模式").querySelector("select");
    check(zoom.value === "ctrl" && [...zoom.options].map(option => option.value).join() === "ctrl,wheel,off", "wheel settings lifecycle");
    zoom.value = "wheel";
    zoom.dispatchEvent(new Event("change"));
    await store.flush();
    const reloaded = new Store(plugin);
    await reloaded.load();
    check(reloaded.settings.documentWheelZoom === "wheel" && reloaded.settings.readerShortcuts.region === "R", "settings did not persist");
    shortcutRow.querySelector("button").click();
    check(store.settings.readerShortcuts.region === "Alt+R" && inputs[0].value === "Alt+R", "reset shortcut");
    panel.hide();
    panel.containerEl.remove();
    store.settings.documentWheelZoom = "ctrl";
    return true;
  }
  async function shortcuts(ext, embedded) {
    await close();
    await store.saveAnnotationsNow("Reading." + ext, []);
    await open(ext, embedded);
    scroll().focus({ preventScroll: true });
    check(key("®", { code: "KeyR", altKey: true }), "macOS Option+R was missed");
    tool(true);
    check(key("†", { code: "KeyT", altKey: true }), "text shortcut was missed");
    tool(false);
    store.settings.readerShortcuts = { region: "R" };
    check(key("r"), "event.key fallback did not match custom single key");
    tool(true);
    check(key("r", { repeat: true }), "repeat was not consumed");
    tool(true);
    check(key("r"), "region toggle off");
    tool(false);
    store.settings.readerShortcuts = { ...DEFAULT_READER_SHORTCUTS };
    select(0);
    check(key("˙", { code: "KeyH", altKey: true }), "highlight shortcut");
    let anns = await saved();
    const highlight = anns.find(item => item.type === "highlight");
    check(highlight?.text.includes("Reading passage 1"), "highlight missing or incorrect");
    select(1);
    check(key("¨", { code: "KeyU", altKey: true }), "underline shortcut");
    const underline = (await saved()).find(item => item.type === "underline");
    check(underline?.text.includes("Reading passage 2"), "underline missing or incorrect");
    // 旧库已有连到卡片来源的标注。
    store.addCard({ id: "linked-" + highlight.id, docPath: file.path, anchorAnnId: highlight.id, type: "excerpt",
      front: highlight.text, links: [], tags: [], createdAt: "2026-12-09" });
    mark(highlight.id);
    const textarea = document.querySelector(".ms-ann-side-note textarea");
    check(textarea, "quick note textarea missing");
    textarea.focus();
    textarea.value = "abcd";
    textarea.setSelectionRange(2, 2);
    check(!key("Backspace") && !key("Delete") && !key("®", { code: "KeyR", altKey: true }),
      "quick-note input was intercepted");
    tool(false);
    check((await saved()).some(item => item.id === highlight.id), "annotation deleted from side note");
    for (const tag of ["input", "select", "div"]) {
      const input = document.createElement(tag);
      if (tag === "div") input.contentEditable = "plaintext-only";
      scroll().append(input);
      input.focus();
      check(!key("Backspace") && !key("®", { code: "KeyR", altKey: true }), tag + " intercepted");
      input.remove();
    }
    scroll().focus({ preventScroll: true });
    check(!key("Delete", { isComposing: true }) && !key("®", { code: "KeyR", altKey: true, isComposing: true }), "IME intercepted");
    const modal = document.createElement("dialog");
    document.body.append(modal);
    modal.showModal();
    check(!key("Delete", {}, scroll()) && !key("®", { code: "KeyR", altKey: true }, scroll()), "modal focus leaked");
    modal.close();
    modal.remove();
    tool(false);
    check((await saved()).length === 2, "editor guards left incorrect annotation count");
    const before = (await saved()).find(item => item.id === highlight.id);
    check(before?.id, "annotation not selected");
    return { highlight: highlight.id, underline: underline.id };
  }
  async function deleteAndUndo(highlight, underline) {
    scroll().focus({ preventScroll: true });
    check(key("Delete"), "Delete was not consumed");
    check(!(await saved()).some(item => item.id === highlight), "Delete did not remove selection");
    check(!document.querySelector(".ms-ann-pop,.ms-ann-side-note,[data-ann-selected]"), "selection or floating controls survived deletion");
    const undo = { scope: workspace?.historyScope, edit: reader.getEditHistoryState(), popup: workspace?.popup?.className };
    check(key("z", { ctrlKey: true }), "reader undo key was not handled");
    await pause(35);
    check((await saved()).some(item => item.id === highlight), "undo did not restore deleted highlight: " + JSON.stringify({ undo, after: reader.getEditHistoryState() }));
    check(store.getCard("linked-" + highlight).anchorAnnId === highlight, "undo did not restore source link");
    check(key("Z", { metaKey: true, shiftKey: true }), "reader redo key was not handled");
    await pause(35);
    check(!(await saved()).some(item => item.id === highlight), "redo did not delete highlight");
    mark(underline);
    check(key("Backspace"), "Backspace was not consumed");
    check(!(await saved()).some(item => item.id === underline), "Backspace did not remove underline");
    check(key("z", { metaKey: true }), "Cmd+Z was not handled");
    await pause(35);
    check((await saved()).some(item => item.id === underline), "undo did not restore deleted underline");
    if (file.extension !== "pdf") return true;
    controller().commitRegion({ kind: "pdf", pageNum: 1, rects: [{ x: 90, y: 460, w: 150, h: 45 }],
      pdfCoordinateSpace: "pdf" }, undefined, "Selected region");
    const region = (await saved()).find(item => item.type === "region");
    check(region?.id, "region fixture did not persist");
    mark(region.id);
    check(key("Backspace") && !(await saved()).some(item => item.id === region.id), "region deletion failed");
    check(key("z", { ctrlKey: true }), "region undo not handled");
    await pause(35);
    check((await saved()).some(item => item.id === region.id), "region undo failed");
    return true;
  }
  async function deletionScopes() {
    await open("html", true);
    const annotation = (await saved()).find(item => item.type === "underline");
    check(annotation, "scope fixture requires an existing underline");
    mark(annotation.id);
    const cardId = "scope-card", nodeId = "scope-node";
    store.addCard({ id: cardId, docPath: file.path, type: "excerpt", front: "Map scope",
      links: [], tags: [], createdAt: "2026-12-09" });
    store.addNode({ id: nodeId, cardId, canvasId: store.activeCanvasId, parentId: null,
      x: 150, y: 130, title: "Map scope", collapsed: false });
    workspace.showMindmap();
    await frame();
    const node = workspace.containerEl.querySelector(`.ms-node[data-id="${nodeId}"]`);
    check(node, "mind map node missing");
    node.focus();
    check(key("Delete"), "map deletion did not handle focus");
    const dialog = document.querySelector('[role="dialog"][aria-label="删除脑图节点"]');
    const remove = [...(dialog?.querySelectorAll("button") ?? [])].find(button => button.textContent.startsWith("仅从脑图移除"));
    check(remove, "mind map deletion did not show existing choices");
    remove.click();
    check(!store.getNode(nodeId) && store.getCard(cardId) && (await saved()).some(item => item.id === annotation.id),
      "map deletion changed document annotations");

    reader.setHandwritingMode("lasso");
    const body = reader.getBodyEl();
    const box = body.getBoundingClientRect();
    const y = 120 / box.height;
    controller().createPenAnnotation([[{ x: 0.15, y }, { x: 0.25, y }]]);
    const pen = body.querySelector(".ms-pen-overlay");
    const penId = (await saved()).find(item => item.type === "pen")?.id;
    check(pen && penId, "ink fixture missing");
    const points = [[0.08, 80], [0.33, 80], [0.33, 160], [0.08, 160], [0.08, 80]];
    points.forEach(([x, top], index) => {
      const type = index === 0 ? "pointerdown" : index === points.length - 1 ? "pointerup" : "pointermove";
      pen.dispatchEvent(new PointerEvent(type, { pointerId: 10, pointerType: "mouse", isPrimary: true,
        bubbles: true, cancelable: true, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1,
        clientX: box.left + x * box.width, clientY: box.top + top }));
    });
    check(pen.querySelector(".ms-pen-selection"), "ink lasso selection missing");
    check(key("Backspace", {}, pen), "ink lasso did not consume Backspace");
    const remaining = await saved();
    check(!remaining.find(item => item.id === penId)?.strokes?.length && remaining.some(item => item.id === annotation.id),
      "ink deletion crossed into document annotation scope");

    reader.setHandwritingMode("off");
    mark(annotation.id);
    await workspace.openFile(files.find(item => item.extension === "md"));
    reader = workspace.getReader();
    scroll().focus({ preventScroll: true });
    check(!key("Delete") && !document.querySelector("[data-ann-selected]"), "document switch retained annotation selection");
    return true;
  }
  function stateOfWheel() {
    const el = scroll();
    const rect = el.getBoundingClientRect();
    return { scale: scale(), top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight,
      x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  }
  async function wheelModes() {
    const ctrlStart = scale();
    check(wheel(-130, { ctrlKey: true }), "Ctrl+wheel was not captured");
    await pause(290);
    check(scale() > ctrlStart && scale() === reader.getState()[file.extension === "pdf" ? "scale" : "fontScale"], "Ctrl+wheel did not commit zoom");
    check(wheel(130, { metaKey: true }), "Cmd+wheel was not captured");
    await pause(290);
    check(Math.abs(scale() - ctrlStart) < 0.01, "Cmd+wheel did not zoom out");
    store.settings.documentWheelZoom = "wheel";
    scroll().scrollTop = 160;
    const before = stateOfWheel();
    check(wheel(-120), "plain wheel was not captured");
    await pause(290);
    let after = stateOfWheel();
    check(after.scale > before.scale, "plain wheel did not zoom");
    if (file.extension !== "pdf") check(Math.abs(before.top / before.height - after.top / after.height) < 0.005, "scroll ratio jumped");
    const zoomed = after.scale, oldTop = after.top;
    check(wheel(0, { shiftKey: true, deltaX: 120 }), "Shift+wheel did not convert horizontal delta");
    after = stateOfWheel();
    check(after.scale === zoomed && after.top > oldTop, "Shift+wheel did not scroll vertically");
    const input = document.createElement("textarea");
    scroll().append(input);
    check(!wheel(-120, {}, input) && scale() === zoomed, "wheel in textarea was captured");
    input.remove();
    store.settings.documentWheelZoom = "off";
    check(!wheel(-130) && !wheel(-130, { ctrlKey: true }) && scale() === zoomed, "off mode resized text");
    const state = reader.getState(), ext = file.extension, oldScroll = scroll();
    await close();
    store.settings.documentWheelZoom = "wheel";
    check(oldScroll.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 })), "closed view retained wheel listener");
    await open(ext, false, state);
    check(Math.abs(scale() - zoomed) < 0.01, "zoom did not persist on reopening");
    if (ext === "docx") {
      const body = reader.getBodyEl();
      reader.beginTextAnnotation();
      const bounds = body.getBoundingClientRect();
      body.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: bounds.left + 130, clientY: bounds.top + 125 }));
      const overlay = body.querySelector(".ms-free-overlay");
      check(overlay, "Word free overlay missing");
      key("Escape");
      scroll().focus({ preventScroll: true });
      const top = parseFloat(overlay.style.top);
      reader.getReaderToolbar().querySelector('[aria-label="增大字号"]').click();
      await frame();
      check(scale() > zoomed && parseFloat(overlay.style.top) > top, "Word overlay did not follow toolbar zoom");
      wheel(-10000);
      await frame();
      check(scale() === 2.4, "Word maximum font scale");
      wheel(10000);
      await frame();
      check(scale() === 0.6, "Word minimum font scale");
    }
    store.settings.documentWheelZoom = "ctrl";
    return { zoomed, reopened: state.fontScale ?? state.scale, shifted: after.top - oldTop };
  }
  Object.assign(window, { fixture: {
    open, close, settings, shortcuts, deleteAndUndo, deletionScopes, wheelModes, stateOfWheel,
    nativeNote: () => document.querySelector(".ms-ann-side-note textarea").value,
  } });
}
const host = await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8");
const settingsHost = await readFile(join(project, "src/search/feature-obsidian.txt"), "utf8");
const bundle = await build({
  stdin: { resolveDir: project, loader: "ts", contents: `
    import { Plugin, TFile } from "obsidian";
    import { ReaderView } from "./src/pdf/readerView";
    import { WordReaderView } from "./src/word/wordReader";
    import { DocumentReaderView } from "./src/documents/documentReader";
    import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
    import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";
    import { Store } from "./src/model/store";
    import { MarginStudySettingTab } from "./src/settings";
    import { DEFAULT_READER_SHORTCUTS } from "./src/types";
    (${fixture.toString()})();
  ` },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "isolated-host", setup(builder) {
    builder.onResolve({ filter: /^(obsidian|http|https|crypto)$/ }, ({ path }) => ({ path, namespace: "host" }));
    builder.onLoad({ filter: /.*/, namespace: "host" }, ({ path }) => ({
      contents: path === "obsidian" ? host.replace(/^export class (?:PluginSettingTab|Setting) .*\n/gm, "")
        + "\n" + settingsHost.slice(settingsHost.indexOf("export class Setting"))
        : "export function createServer(){throw Error('Unexpected network');} export function randomBytes(){throw Error('Unexpected host crypto');}",
      loader: "ts",
    }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
    <style>html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;display:flex;flex-direction:column}
    .test-item-view>.view-content{flex:1;min-width:0;min-height:0;overflow:hidden}</style>
    <main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(join(project, "styles.css"))]],
  ["/Reading.pdf", ["application/pdf", await pdf.save()]],
  ["/Reading.docx", ["text/html", html]],
  ["/Reading.md", ["text/plain", paragraphs.join("\n\n")]],
  ["/Reading.html", ["text/html", html]],
  ["/Reading.epub", ["application/epub+zip", epub]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const browser = (...args) => runBrowser("reader-shortcuts-wheel-" + process.pid, ...args);
const evaluate = async source => JSON.parse((await browser("eval", source)).stdout);
const call = (method, ...args) => evaluate(`fixture.${method}(${args.map(arg => JSON.stringify(arg)).join(",")})`);
const results = [];
async function check(name, run) {
  try {
    const result = await run();
    console.log("PASS", name, JSON.stringify(result));
    results.push(true);
  } catch (error) {
    console.error("FAIL", name, error.stack);
    results.push(false);
  }
}

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("set", "viewport", "1360", "860");
  await browser("wait", "--fn", "!!window.fixture");
  await check("设置实时校验冲突、保留有效值和重置", () => call("settings"));
  for (const [ext, embedded] of [["pdf", true], ["html", true], ["pdf", false], ["html", false]]) {
    await check(`PR-15 ${ext} ${embedded ? "工作区" : "独立"} 快捷键、文本编辑、删除、撤销重做`, async () => {
      const { highlight, underline } = await call("shortcuts", ext, embedded);
      await evaluate(`(() => {
        const note = document.querySelector('.ms-ann-side-note textarea');
        note.focus(); note.value = 'abcd'; note.setSelectionRange(2, 2); return true;
      })()`);
      await browser("press", "Backspace");
      await browser("press", "Delete");
      assert.equal(await call("nativeNote"), "ad");
      return call("deleteAndUndo", highlight, underline);
    });
  }
  await check("脑图与手写删除优先、切换文档清除选中态", () => call("deletionScopes"));
  for (const ext of formats) {
    await check(`PR-16 ${ext} 原生滚动、三模式、保存恢复及关闭清理`, async () => {
      const before = await call("open", ext);
      assert.ok(before.height > before.client);
      await browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({
        type: "mouseWheel", x: before.x, y: before.y, deltaY: 128, deltaX: 0,
      }));
      await browser("wait", "--fn", `fixture.stateOfWheel().top > ${before.top + 10}`);
      assert.equal((await call("stateOfWheel")).scale, before.scale);
      return call("wheelModes");
    });
  }
} finally {
  await call("close").catch(() => {});
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
console.log(`${results.filter(Boolean).length}/${results.length} FB7-07 checks passed`);
if (results.some(passed => !passed)) process.exitCode = 1;
