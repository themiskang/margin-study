/**
 * [INPUT]: 生产设置、Store、工作区、PDF 与 HTML 批注控制器。PDF 文本由公开夹具提供。
 * [OUTPUT]: 真实指针事件验证拖选、单击、挖空位置、复习题、撤重和落盘。
 * [POS]: 公开浏览器套件。复用验收后端与 Obsidian 宿主夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const browser = (...args) => runBrowser("nested-text-cloze-" + process.pid, ...args);
const parentText = "甲乙甲乙甲";
const line = "起点 " + parentText + " 结尾和额外文字";
const start = line.indexOf(parentText);
const second = start + 2;
const wrapped = "甲乙{{甲}}乙甲";
const settingsLabel = "高亮内再次高亮或划线默认挖空";

const source = String.raw`
import { TFile, notices } from "obsidian";
import { ReaderView } from "./src/pdf/readerView";
import { HtmlAnnotationController } from "./src/word/htmlAnnot";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { Store } from "./src/model/store";
import { DEFAULT_SETTINGS } from "./src/types";
import { questionsForCard } from "./src/review/questions";
import { validateAnnotationExtras } from "./src/model/annotationValidation";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const line = ${JSON.stringify(line)};
const start = ${start};
const label = ${JSON.stringify(settingsLabel)};
const host = document.querySelector("#fixtures")!;
const stamp = "2026-12-06T00:00:00Z";
const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
const errors: string[] = [];
window.addEventListener("error", e => errors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));

let view: StudyWorkspaceView | undefined, reader: ReaderView | undefined;
let store: Store, controller: any, file: TFile, disk: any, memory: any, scroll: HTMLElement;
let root: HTMLElement, kind = "", parentId = "";
const files = new Map<string, string | ArrayBuffer>();
const documentText = () => reader ? Array.from(reader.getPageRecord(1)!.textLayer.querySelectorAll("span"))
  .find(span => !span.children.length && span.textContent === line)! : host.querySelector("article")!;

async function close() {
  window.getSelection()?.removeAllRanges();
  if (view) { await view.onClose(); view.unload(); }
  else if (reader) { await reader.onClose(); reader.unload(); }
  else if (controller) await controller.destroy();
  view = reader = controller = undefined;
  host.replaceChildren();
}

async function open(mode: string, reload = false) {
  await close();
  kind = mode;
  notices.length = 0;
  file = new TFile(mode.startsWith("html") ? "cloze.html" : "cloze.pdf");
  if (!reload) {
    files.clear();
    disk = { settings: { backupEnabled: false, readingMode: "paged", excerptPopup: true, assistiveExcerpt: false,
      autoCardOnHighlight: false, autoNodeOnCard: false, autoReview: false, tapPageEdges: false },
      studySets: [{ id: "set", name: "挖空夹具", docPaths: [file.path], createdAt: stamp }],
      canvases: [{ id: "canvas", studySetId: "set", name: "夹具脑图", createdAt: stamp }],
      activeStudySetId: "set", activeCanvasId: "canvas" };
    parentId = "";
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ name: "cloze", pages: 1,
    textItems: [{ str: line, x: 90, y: 680, w: 400, h: 22 }] }));
  const app: any = { vault: { configDir: ".obsidian", getFiles: () => [file],
    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
    readBinary: async () => bytes.slice().buffer, on: () => ({ off() {} }),
    adapter: { exists: async (path: string) => files.has(path), read: async (path: string) => files.get(path),
      write: async (path: string, data: string) => files.set(path, data), mkdir: async () => {},
      readBinary: async (path: string) => files.get(path), writeBinary: async (path: string, data: ArrayBuffer) => files.set(path, data),
      remove: async (path: string) => files.delete(path), rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); },
    } },
    metadataCache: { getFirstLinkpathDest: () => null }, commands: { commands: {}, executeCommandById: () => false },
    workspace: { rootSplit: {}, leftSplit: {}, rightSplit: {}, getMostRecentLeaf: () => leaf, getLeavesOfType: () => [],
      on: () => ({ off() {} }), offref(ref: any) { ref.off(); }, onLayoutReady(cb: () => void) { cb(); }, requestSaveLayout() {},
      getLeaf() { return { setViewState: async () => {} }; }, revealLeaf: async () => {} } };
  const leaf: any = { app, getRoot: () => app.workspace.rootSplit, updateHeader() {}, setViewState: async () => {} };
  app.workspace.activeLeaf = leaf;
  memory = { app, loadData: async () => structuredClone(disk), saveData: async (data: object) => { disk = structuredClone(data); } };
  store = new Store(memory);
  await store.load();
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {},
    refreshSidebar() { view?.refresh(); }, refreshMindmap() { view?.refresh(); }, ensureSplitLayout: async () => {} };
  if (mode.startsWith("html")) {
    host.innerHTML = '<div class="ms-reader-root"><div class="ms-scroll"><article class="ms-doc-body"></article></div></div>';
    root = host.querySelector(".ms-reader-root")!;
    scroll = host.querySelector(".ms-scroll")!;
    const body = host.querySelector<HTMLElement>("article")!;
    controller = new HtmlAnnotationController(plugin, { getScrollContainer: () => scroll, getBodyEl: () => body, getFilePath: () => file.path });
    await controller.loadForDoc(file.path);
    controller.setHtml(mode === "html-blocks"
      ? "<p>" + line.slice(0, start + 2) + "</p><p>" + line.slice(start + 2) + "</p>"
      : "<p>" + line.slice(0, start + 3) + "<em>" + line.slice(start + 3) + "</em></p>");
    await frame();
    return state();
  }
  if (mode === "workspace") {
    view = new StudyWorkspaceView(leaf, plugin);
    plugin.studyWorkspace = view;
    plugin.openDocument = (source: TFile) => view!.openFile(source);
    leaf.view = view;
    view.load();
    host.append(view.containerEl);
    await view.setState({ tabs: [{ path: file.path }], activePath: file.path, library: false,
      auxiliary: "none", reader: true, mindmap: false, placement: "left", bottomCollapsed: false, cleanView: false });
    await view.onOpen();
    reader = (view as any).reader;
    root = host.querySelector(".ms-study-workspace")!;
    if (!(reader instanceof ReaderView) || !root) throw new Error("工作区未挂载 PDF");
  } else {
    reader = new ReaderView(leaf, plugin);
    leaf.view = reader;
    reader.load();
    host.append(reader.containerEl);
    await reader.setState({ filePath: file.path, scale: 1, pdfContinuous: false }, {} as any);
    await reader.onOpen();
    root = host.querySelector(".ms-reader-root")!;
  }
  scroll = reader.getScrollContainer();
  reader.setScale(1);
  await reader.navigateToReference(1, [], undefined, false);
  await reader.renderPage(1);
  controller = (reader as any).annController;
  await frame();
  return state();
}

function textRange(start: number, end: number): Range {
  const result = document.createRange(), nodes = document.createTreeWalker(documentText(), NodeFilter.SHOW_TEXT);
  let offset = 0, found = false;
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text, next = offset + node.length;
    if (!found && start < next) { result.setStart(node, start - offset); found = true; }
    if (end <= next) { result.setEnd(node, end - offset); return result; }
    offset = next;
  }
  throw new Error("文字超出夹具");
}

function seed(forceCard = true) {
  const range = textRange(start, start + 5);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const text = selection.toString();
  selection.removeAllRanges();
  controller.commitAnnotation(controller.resolveSelection(range), "highlight", "#ffe48a", text,
    { forceCard, showPopup: false, suppressNotice: true });
  parentId = controller.cache[0].id;
  // 预先加入复习队列，观察同一张卡的待复习题随挖空立即更新。
  const deck = store.reviewDeckForStudySet();
  const cardId = controller.cache[0].cardId;
  if (cardId) store.enqueueReviewInDeck([cardId], (deck ?? store.createReviewDeck("夹具复习", "set")).id, store.activeCanvasId);
  notices.length = 0;
  return state();
}

function coords(from: number, to: number) {
  const a = textRange(from, from + 1).getBoundingClientRect();
  const b = textRange(to - 1, to).getBoundingClientRect();
  return [[a.left + a.width * .18, a.top + a.height / 2], [b.right - b.width * .18, b.top + b.height / 2]];
}

async function state() {
  await frame();
  const annotations = await store.loadAnnotations(file.path);
  const card = store.getCard(annotations.find(item => item.id === parentId)?.cardId ?? "");
  const deck = store.reviewDeckForStudySet();
  const selector = '[data-ann-id="' + CSS.escape(parentId) + '"]:is(.ms-ann-highlight,.ms-hl-highlight)';
  const mark = host.querySelector<HTMLElement>(selector);
  const children = [...host.querySelectorAll<HTMLElement>(".ms-ann-cloze-sub,.ms-hl-cloze")];
  return { annotations, front: card?.front, cards: store.cards.length,
    questions: card ? (deck ? store.deckQuestionsForCard(card.id, deck.id) : questionsForCard(card)).map(q => q.kind) : [],
    queue: card ? store.reviewPending.filter(p => p.cardId === card.id).map(p => p.questionId.includes("::cloze:") ? "cloze" : "basic") : [],
    pointer: mark ? getComputedStyle(mark).pointerEvents : null,
    mark: mark?.getBoundingClientRect().toJSON(),
    children: children.map(child => ({ id: child.dataset.clozeId, text: child.textContent, box: child.getBoundingClientRect().toJSON(),
      decoration: kind.startsWith("html") ? child.style.textDecorationStyle : child.style.borderBottomStyle })),
    text: documentText()?.textContent, settings: store.settings.nestedTextCloze, default: DEFAULT_SETTINGS.nestedTextCloze,
    selection: window.getSelection()?.toString(), menus: document.querySelectorAll(".ms-ann-pop").length,
    selectionMenu: !!document.querySelector(".ms-context-selection"),
    annotationMenu: [...document.querySelectorAll(".ms-ann-pop:not(.ms-context-selection) button")].map(btn => btn.textContent),
    detail: !!document.querySelector(".ms-card-detail"), notices: notices.slice(), errors: errors.slice() };
}

(window as any).cloze = { open, close, seed, coords, state,
  tool(mode: string) { (view as any).useReaderTool(mode); return state(); },
  clear() { controller.removePop(); window.getSelection()?.removeAllRanges(); return true; },
  resetNotices() { notices.length = 0; return true; },
  auto(on: boolean) { controller.setAutomaticTextExcerpt(on); return true; },
  continuous(on: boolean) { reader!.setContinuousExcerpt(on); controller.setAutomaticTextExcerpt(on); return true; },
  setFront(front: string) { store.updateCard(controller.cache[0].cardId, { front }); return state(); },
  recordWithoutSelection(from: number, to: number) {
    const range = textRange(from, to);
    window.getSelection()?.removeAllRanges();
    controller.commitAnnotation(controller.resolveSelection(range), "underline", "#ffe48a", range.toString());
    return state();
  },
  switchPreference() {
    (view as any).openReadingPreferences("Excerpt");
    const checkbox = Array.from(document.querySelectorAll<HTMLInputElement>(".ms-reading-preferences input")).find(input => input.getAttribute("aria-label") === label)!;
    const before = checkbox.checked;
    checkbox.click();
    (view as any).dismissPopup();
    return { before, after: store.settings.nestedTextCloze };
  },
  validates() {
    validateAnnotationExtras({ text: "旧批注" });
    validateAnnotationExtras({ text: "旧批注", clozeSpans: [{ start: 0, end: 1 }] });
    try { validateAnnotationExtras({ text: "旧批注", clozeSpans: [{ id: 3, start: 0, end: 1 }] }); }
    catch { return true; }
    return false;
  },
  async history(redo: boolean) { await (redo ? controller.redoLastEdit() : controller.undoLastEdit()); return state(); },
  async reload() { await store.flush(); return open(kind, true); },
};
`;

const bundle = await build({
  stdin: { contents: source, sourcefile: "nested-text-cloze.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: resolve(project, "src/workspace/obsidian-fixture.txt"), namespace: "fixture" }));
    builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: resolve(project, "src/documents/acceptance-fixtures/fakePdf.txt"), namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "ts" }));
    builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "offline", namespace: "offline" }));
    builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({ contents: "export function request(){throw new Error('offline fixture');}" }));
  } }],
});
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{flex:1;min-height:0;overflow:hidden}article{padding:80px;font:24px sans-serif}</style><main id="fixtures"></main><script src="/fixture.js"></script>';
const css = await readFile(resolve(project, "styles.css"));
const assets = new Map([
  ["/", ["text/html", html]], ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]], ["/styles.css", ["text/css", css]],
]);
const server = createServer((req, res) => {
  const asset = assets.get(req.url);
  if (asset) res.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else res.writeHead(404).end();
});

const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const fixture = (method, ...args) => evaluate("window.cloze." + method + "(" + args.map(arg => JSON.stringify(arg)).join(",") + ")");
const move = (xy, steps = 1) => browser("mouse", "move", ...xy.map(value => String(Math.round(value))), "--steps", String(steps));
const center = box => [box.left + box.width / 2, box.top + box.height / 2];
const markerSpot = box => [box.left + box.width * .25, box.top + box.height / 2];
async function click(xy) {
  await move(xy);
  await browser("mouse", "down");
  await browser("mouse", "up");
}
async function drag(from = second, to = second + 1, reverse = false) {
  const coords = await fixture("coords", from, to);
  if (reverse) coords.reverse();
  await move(coords[0]);
  await browser("mouse", "down");
  try { await move(coords[1], 6); }
  finally { await browser("mouse", "up"); }
  return fixture("state");
}
async function action(id, shiftKey = false) {
  const selector = '.ms-context-selection [data-action-id="' + id + '"]';
  const box = expression => evaluate("document.querySelector(" + JSON.stringify(expression) + ")?.getBoundingClientRect().toJSON() ?? null");
  let position = await box(selector);
  if (!position) {
    await click(center(await box('.ms-context-selection [data-action-id="more"]')));
    position = await box(selector);
  }
  assert.ok(position?.width, "未找到选区操作 " + id);
  if (shiftKey) {
    const [x, y] = center(position);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({ type, x, y, button: "left", modifiers: 8, clickCount: 1 }));
    }
  } else await click(center(position));
  return fixture("state");
}
function assertSelection(state, text = "甲") {
  assert.equal(state.selection, text);
  assert.equal(state.selectionMenu, true);
  assert.deepEqual(state.annotationMenu, []);
}
function assertCloze(state, expected = wrapped) {
  assert.equal(state.front, expected);
  assert.equal(state.annotations.length, 1);
  assert.equal(state.cards, 1);
  assert.equal(state.children.length, 1);
  assert.equal(state.children[0].decoration, "dashed");
  assert.deepEqual(state.questions, ["cloze"]);
  if (state.queue.length) assert.deepEqual(state.queue, ["cloze"]);
  assert.equal(state.menus, 0);
  assert.equal(state.detail, false);
  assert.equal(state.text, line);
}
async function assertClickAtMark(state) {
  await click(markerSpot(state.mark));
  const clicked = await fixture("state");
  assert.ok(clicked.annotationMenu.includes("重选范围"), JSON.stringify(clicked.annotationMenu));
  await fixture("clear");
}
const failures = [];
let passed = 0;
async function check(name, test) {
  try { await test(); passed++; console.log("PASS", name); }
  catch (error) { failures.push(name); console.error("FAIL", name, error.stack); }
}

await new Promise(done => server.listen(0, "127.0.0.1", done));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "900");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "!!window.cloze");
  await check("独立 PDF 反向穿透、单击菜单、重复字和复习题原子撤重", async () => {
    const opened = await fixture("open", "pdf");
    assert.equal(opened.default, true);
    assert.equal(opened.settings, true);
    assert.equal(await fixture("validates"), true);
    const seeded = await fixture("seed", true);
    assert.equal(seeded.pointer, "auto");
    assert.deepEqual(seeded.queue, ["basic"]);
    await assertClickAtMark(seeded);
    assertSelection(await drag(second, second + 1, true));
    const added = await action("highlight");
    assertCloze(added);
    assert.deepEqual(added.queue, ["cloze"]);
    assert.equal(added.notices.length, 1);
    assert.equal(added.annotations[0].clozeSpans[0].start, 2);
    assert.ok(added.children[0].box.left > added.mark.left + added.mark.width * .25);
    const undone = await fixture("history", false);
    assert.equal(undone.front, parentText);
    assert.deepEqual(undone.questions, ["basic"]);
    assert.deepEqual(undone.queue, ["basic"]);
    assert.equal(undone.children.length, 0);
    assertCloze(await fixture("history", true));
    assertCloze(await fixture("reload"));
    assertSelection(await drag());
    const removed = await action("underline");
    assert.equal(removed.front, parentText);
    assert.equal(removed.children.length, 0);
    assert.equal(removed.menus, 0);
  });
  await check("工作区手形与文本穿透、单击菜单和设置持久化", async () => {
    await fixture("open", "workspace");
    await fixture("seed", true);
    for (const [tool, pointer] of [["hand", "auto"], ["text", "none"]]) {
      const info = await fixture("tool", tool);
      assert.equal(info.pointer, pointer);
      await assertClickAtMark(info);
      assertSelection(await drag());
      if (tool === "hand") assertCloze(await action("underline"));
      else assert.equal((await action("highlight")).front, parentText);
    }
    assert.deepEqual(await fixture("switchPreference"), { before: true, after: false });
    assertSelection(await drag());
    const separate = await action("highlight");
    assert.equal(separate.front, parentText);
    assert.equal(separate.annotations.length, 2);
    assert.equal((await fixture("reload")).settings, false);
  });
  await check("HTML 保留正文、默认自动挖空单字、再次松手取消、无卡静默成卡", async () => {
    await fixture("open", "html");
    const seeded = await fixture("seed", false);
    assert.equal(seeded.cards, 0);
    await assertClickAtMark(seeded);
    assertSelection(await drag());
    assertCloze(await action("underline"));
    assertSelection(await drag());
    assert.equal((await action("highlight")).front, parentText);
    await fixture("auto", true);
    assertCloze(await drag());
    assertCloze(await fixture("reload"));
    await fixture("auto", true);
    assert.equal((await drag()).front, parentText);
  });
  await check("编辑正文与部分交叉保护，编号挖空后偏移和几何消歧", async () => {
    await fixture("open", "pdf");
    await fixture("seed");
    await fixture("setFront", "自己编辑的正文");
    assertSelection(await drag());
    const protectedCard = await action("highlight");
    assert.equal(protectedCard.front, "自己编辑的正文");
    assert.match(protectedCard.notices.at(-1), /正文已手动编辑/);
    assert.equal(protectedCard.annotations.length, 1);
    await fixture("setFront", "{{c2::甲::提示}}乙甲乙甲");
    const mapped = await fixture("recordWithoutSelection", second, second + 1);
    assert.equal(mapped.front, "{{c2::甲::提示}}乙{{甲}}乙甲");
    assert.equal(mapped.annotations[0].clozeSpans[0].start, 2);
    assertSelection(await drag(second, second + 2), "甲乙");
    const conflict = await action("underline");
    assert.equal(conflict.front, mapped.front);
    assert.match(conflict.notices.at(-1), /与已有挖空重叠/);
    assert.equal(conflict.annotations.length, 1);
  });
  await check("HTML 跨段高亮使用含换行正文的字符偏移", async () => {
    await fixture("open", "html-blocks");
    const seeded = await fixture("seed");
    assert.equal(seeded.front, "甲乙\n\n甲乙甲");
    assertSelection(await drag());
    const added = await action("highlight");
    assertCloze(added, "甲乙\n\n{{甲}}乙甲");
    assert.equal(added.annotations[0].clozeSpans[0].start, 4);
    assert.equal(added.children[0].text, "甲");
  });
  await check("Shift、显式摘录卡与连续摘录保留独立标注", async () => {
    for (const mode of ["shift", "excerpt-card", "continuous"]) {
      await fixture("open", "pdf");
      await fixture("seed");
      if (mode === "continuous") await fixture("continuous", true);
      const selected = await drag(second, mode === "continuous" ? second + 2 : second + 1);
      if (mode !== "continuous") assertSelection(selected);
      const done = mode === "continuous" ? selected : await action(mode === "shift" ? "underline" : mode, mode === "shift");
      assert.equal(done.front, parentText, mode);
      assert.equal(done.annotations.length, 2, mode);
      assert.equal(done.children.length, 0, mode);
      if (mode === "excerpt-card") assert.equal(done.cards, 2);
    }
  });
  await check("文字重新选区清除旧子标记且撤销可恢复", async () => {
    await fixture("open", "html");
    await fixture("seed");
    assertSelection(await drag());
    const added = await action("highlight");
    assertCloze(added);
    await click(markerSpot(added.mark));
    const label = "重选范围";
    const button = await evaluate(
      "[...document.querySelectorAll('.ms-ann-pop button')].find(btn => btn.textContent === " + JSON.stringify(label) + ").getBoundingClientRect().toJSON()");
    await click(center(button));
    const changed = await drag(start + 5, line.length);
    assert.equal(changed.children.length, 0);
    assert.equal(changed.annotations[0].clozeSpans, undefined);
    assert.equal(changed.front, wrapped);
    assertCloze(await fixture("history", false));
  });
  const final = await fixture("state");
  assert.deepEqual(final.errors, []);
  assert.deepEqual(failures, []);
  console.log("PASS nested-text-cloze " + passed + "/7");
} finally {
  await fixture("close").catch(() => {});
  await browser("close").catch(() => {});
  await new Promise(done => server.close(done));
}
