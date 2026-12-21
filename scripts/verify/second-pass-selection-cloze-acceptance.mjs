/**
 * [INPUT]: 合成 PDF、DOCX、Markdown 和 HTML，生产阅读器、工作区、Store 和公开宿主夹具。
 * [OUTPUT]: 检查选区菜单、快捷键、独立编辑器、复习队列和单步撤销重做。
 * [POS]: FB18-02 公开浏览器验收，覆盖五种阅读环境的二次划词。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const line = "Alpha beta gamma delta";
const pdf = await PDFDocument.create();
pdf.addPage([540, 740]).drawText(line, { x: 50, y: 640, size: 20 });

async function exercise(mode, line) {
  const check = (ok, message) => { if (!ok) throw Error(mode + " " + message); };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function until(probe, message) {
    const deadline = performance.now() + 3000;
    while (!probe()) {
      check(performance.now() < deadline, message);
      await frame();
    }
  }
  const embedded = mode === "workspace";
  const ext = embedded ? "pdf" : mode;
  const file = new TFile("Reading." + ext);
  const sidecars = new Map();
  const on = () => ({ off() {} });
  const app = {
    vault: {
      configDir: ".obsidian", on, getFiles: () => [file],
      getAbstractFileByPath: path => path === file.path ? file : null,
      readBinary: async () => ext === "docx" ? fixtureDocx("<p>" + line + "</p>").buffer : (await fetch("/" + file.path)).arrayBuffer(),
      read: async () => (await fetch("/" + file.path)).text(),
      adapter: {
        exists: async path => sidecars.has(path), read: async path => sidecars.get(path),
        write: async (path, data) => sidecars.set(path, data), mkdir: async () => {},
        remove: async path => sidecars.delete(path),
        rename: async (a, b) => { sidecars.set(b, sidecars.get(a)); sidecars.delete(a); },
      },
    },
    workspace: { on, requestSaveLayout() {}, getLeavesOfType: () => [] },
  };
  const leaf = app.workspace.activeLeaf = { app, updateHeader() {}, getRoot: () => ({}) };
  const plugin = Object.assign(new Plugin(app), {
    manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {},
  });
  const store = plugin.store = new Store(plugin);
  await store.load();
  check(store.settings.autoHighlightOnSelect === false && store.settings.nestedTextCloze === true, "划词默认配置");
  store.settings.autoNodeOnCard = false;
  const set = store.createStudySet("FB18-02", [file.path]);
  store.setStudyInterface(set.id, "traditional");
  const View = embedded ? StudyWorkspaceView : ext === "pdf" ? ReaderView : ext === "docx" ? WordReaderView : DocumentReaderView;
  const view = leaf.view = new View(leaf, plugin);
  view.load();
  if (embedded) plugin.studyWorkspace = view;
  else await view.setState({ filePath: file.path });
  await view.onOpen();
  const reader = embedded ? await view.openFile(file) : view;
  if (ext === "pdf") await reader.renderPage(1);
  const scroll = reader.getScrollContainer();
  const saved = () => store.loadAnnotations(file.path);
  const button = id => document.querySelector('.ms-context-selection [data-action-id="' + id + '"]');
  async function select(text, expected) {
    scroll.focus({ preventScroll: true });
    const root = scroll.querySelector(ext === "pdf" ? ".ms-text-layer span" : ".ms-word-body p");
    check(root?.textContent === line, "正文不匹配 " + root?.textContent);
    const range = document.createRange();
    range.selectNodeContents(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = 0;
    const start = line.indexOf(text), end = start + text.length;
    while (walker.nextNode()) {
      const node = walker.currentNode, next = offset + node.length;
      if (start >= offset && start < next) range.setStart(node, start - offset);
      if (end <= next) { range.setEnd(node, end - offset); break; }
      offset = next;
    }
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    await until(() => button("cloze-card"), "未显示选区菜单 " + text);
    const cloze = button("cloze-card");
    check(window.getSelection().toString() === text, "选区错误 " + window.getSelection());
    check(cloze.previousElementSibling === button("excerpt-card") && cloze.dataset.actionGroup === "excerpt", "填空入口顺序或分组");
    check(cloze.textContent === expected, text + " 应显示 " + expected + "，实际 " + cloze.textContent);
  }
  const parentText = "Alpha beta gamma";
  await select(parentText, "填空卡");
  button("highlight").click();
  await frame();
  const [parent] = await saved();
  check(parent?.text === parentText && store.cards.length === 1, "首次高亮建卡");
  const deck = store.reviewDeckForStudySet() ?? store.createReviewDeck("回归", set.id);
  store.enqueueReviewInDeck([parent.cardId], deck.id, store.activeCanvasId);
  async function verify(clozed) {
    await frame();
    await frame();
    const annotations = await saved();
    const card = store.getCard(parent.cardId);
    check(annotations.length === 1 && annotations[0].id === parent.id && store.cards.length === 1 &&
      annotations[0].cardId === card.id, "重复或替换标注、卡片 " + annotations.length + "/" + store.cards.length);
    check(card.front === (clozed ? "Alpha {{beta}} gamma" : parentText), "卡片原文 " + card.front);
    const marks = scroll.querySelectorAll(".ms-ann-cloze-sub,.ms-hl-cloze");
    check(marks.length === Number(clozed) && (!clozed || (ext === "pdf" ? marks[0].style.borderBottomStyle :
      marks[0].style.textDecorationStyle) === "dashed"), "文档虚线标记");
    const pending = store.pendingQuestionsForDeck(deck.id).filter(q => q.cardId === card.id);
    check(pending.length === 1 && pending[0].kind === (clozed ? "cloze" : "basic"), "复习题未同步 " + JSON.stringify(pending));
    check(!document.querySelector(".ms-ann-pop,.ms-card-detail,.ms-native-card-editor"), "残留菜单或编辑器");
  }
  await verify(false);
  await select("beta", "挖空");
  button("cloze-card").click();
  await verify(true);
  await reader.undoLastEdit();
  await verify(false);
  await reader.redoLastEdit();
  await verify(true);
  await select("beta", "取消挖空");
  button("cloze-card").click();
  await verify(false);
  await select("beta", "挖空");
  button("highlight").click();
  await verify(true);
  await select("beta", "取消挖空");
  document.querySelector(".ms-context-selection .ms-context-color").click();
  await verify(false);

  async function shortcut(key, shiftKey = false) {
    const event = new KeyboardEvent("keydown", {
      key, code: "Key" + key, altKey: true, shiftKey, bubbles: true, cancelable: true,
    });
    check(!scroll.dispatchEvent(event), "快捷键未触发 " + key);
    await frame();
  }
  await select("beta", "挖空");
  await shortcut("H");
  await verify(true);
  await reader.undoLastEdit();
  await verify(false);
  await reader.redoLastEdit();
  await verify(true);
  await select("beta", "取消挖空");
  await shortcut("U");
  await verify(false);
  await reader.undoLastEdit();
  await verify(true);
  await reader.redoLastEdit();
  await verify(false);

  // 额外的 Shift 强制独立标注，用户绑定中的 Shift 仍按原键位执行挖空。
  await select("beta", "挖空");
  await shortcut("H", true);
  const separate = await saved();
  check(separate.length === 2 && separate.some(a => a.type === "highlight" && a.text === "beta") &&
    store.getCard(parent.cardId).front === parentText, "Shift 快捷键未独立高亮");
  await reader.undoLastEdit();
  await verify(false);
  const shortcuts = store.settings.readerShortcuts;
  store.settings.readerShortcuts = { ...shortcuts, underline: "Alt+Shift+H" };
  await select("beta", "挖空");
  await shortcut("H", true);
  await verify(true);
  await reader.undoLastEdit();
  await verify(false);
  store.settings.readerShortcuts = shortcuts;

  async function standalone(text, label, shiftKey = false) {
    await select(text, label);
    button("cloze-card").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey }));
    await until(() => document.activeElement.matches(".ms-native-card-excerpt"), "未打开独立填空编辑器 " + text);
    const annotations = await saved();
    const created = annotations.find(a => a.id !== parent.id);
    check(document.activeElement.value === text && document.querySelector(".ms-native-card-formatbar")?.checkVisibility() &&
      annotations.length === 2 && created?.text === text && store.cards.length === 2 &&
      store.getCard(created.cardId)?.anchorAnnId === created.id && store.getCard(parent.cardId).front === parentText,
      "独立填空卡或来源错误 " + text);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await until(() => !document.querySelector(".ms-native-card-excerpt"), "关闭编辑器");
    await reader.undoLastEdit();
    await verify(false);
  }
  await standalone("delta", "填空卡");
  await standalone("beta", "挖空", true);
  store.settings.nestedTextCloze = false;
  await standalone("beta", "填空卡");
  await view.onClose();
  view.unload();
  await store.flush();
  return true;
}

const bundle = await build({
  stdin: { resolveDir: project, loader: "ts", contents: `
    import { Plugin, TFile } from "obsidian";
    import { ReaderView } from "./src/pdf/readerView";
    import { WordReaderView } from "./src/word/wordReader";
    import { DocumentReaderView } from "./src/documents/documentReader";
    import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
    import { Store } from "./src/model/store";
    import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";
    window.exercise = ${exercise.toString()};
  ` },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "isolated-host", setup(builder) {
    builder.onResolve({ filter: /^(obsidian|http|https|crypto)$/ }, ({ path }) => ({ path, namespace: "host" }));
    builder.onLoad({ filter: /.*/, namespace: "host" }, async ({ path }) => ({
      contents: path === "obsidian" ? await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8")
        : "export function createServer(){throw Error('Unexpected network');} export function randomBytes(){throw Error('Unexpected host crypto');}",
      loader: "ts",
    }));
  } }],
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
    <style>html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;display:flex;flex-direction:column}
    .test-item-view>.view-content{flex:1;min-width:0;min-height:0;overflow:hidden}</style>
    <main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(join(project, "styles.css"))]],
  ["/Reading.pdf", ["application/pdf", await pdf.save()]],
  ["/Reading.md", ["text/plain", line]],
  ["/Reading.html", ["text/html", "<p>" + line + "</p>"]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const browser = (...args) => runBrowser("second-pass-selection-cloze-" + process.pid, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  for (const mode of ["pdf", "workspace", "html", "docx", "md"]) {
    await browser("open", "http://127.0.0.1:" + server.address().port + "/");
    await browser("set", "viewport", "1360", "860");
    const result = await browser("eval", `exercise("${mode}", ${JSON.stringify(line)}).catch(error => String(error.stack))`);
    assert.equal(JSON.parse(result.stdout), true, mode + " " + result.stdout);
    console.log("PASS", mode, "正文建卡、二次挖空与撤重、取消、Shift 独立建卡、快捷键、关闭嵌套");
  }
  console.log("30/30 second-pass selection cloze scenarios passed");
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
