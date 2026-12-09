/**
 * [INPUT]: 公开合成 PDF、DOCX、Markdown、Chromium 和隔离 Obsidian 宿主。
 * [OUTPUT]: 七段工作流断言、跨库数据核对及冷重开写入计数。
 * [POS]: TEST-02 公开端到端门禁。同一学习集贯穿阅读、整理、复习和归档。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { syntheticHost, withChromium } from "./perf-benchmark-acceptance.mjs";

const source = syntheticHost + String.raw`
import { importLocalDocuments } from "./src/import/webImport";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";
import { startReview } from "./src/review/reviewView";
import { openReviewDeckBrowser } from "./src/review/decks";
import { exportCanvas } from "./src/canvas/canvasIo";
import { exportStudySet } from "./src/export/studySetExport";
import { readStudySetPackage } from "./src/export/studySetImport";
import { REVIEW_ALGORITHM } from "./src/srs";
import { sha256Hex } from "./src/utils/sha256";

const name = "考研公开验收";
const note = "读者批注：复习核心定义";
const fullText = "Public study passage 1 for the exam";
const repo = library();
const { plugin, store, leaf, sidecars, blobs, app } = repo;
let view, inputs, pdfPath, deckId;
const children = (selector, root = document) => [...root.querySelectorAll(selector)];
const must = (selector, root = document) => {
  const found = root.querySelector(selector);
  ensure(found, "缺少控件 " + selector);
  return found;
};
function button(root, label) {
  const found = children("button", root).find(node => node.textContent.trim() === label);
  ensure(found && !found.disabled, "缺少可用按钮 " + label);
  found.click();
}
function fill(selector, value) {
  const input = must(selector);
  input.focus();
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return input;
}
const annotations = () => store.loadAnnotations(pdfPath);
const highlight = async () => (await annotations()).find(ann => ann.type === "highlight");
const region = async () => (await annotations()).find(ann => ann.type === "region");
const cardOf = ann => store.getCard(ann.cardId);
const nodeOf = card => store.getNodesByCard(card.id).find(node => node.canvasId === store.activeCanvasId && !node.hidden);
const nodeEl = node => must('.ms-node[data-id="' + node.id + '"]');
const clones = items => structuredClone(items);
async function openDocuments() {
  await store.load();
  const set = store.createStudySet(name);
  store.settings.autoReview = false;
  store.settings.autoCardOnHighlight = true;
  store.settings.autoCardOnRegion = true;
  store.settings.defaultExcerptDestination = "mindmap";
  store.settings.autoNodeOnCard = true;
  store.settings.nestedTextCloze = true;
  store.settings.mindmapAutoLayout = false;
  store.settings.reviewModalBounds = { x: 160, y: 100, width: 620, height: 500 };
  const pdf = await fetch("/study.pdf").then(response => response.arrayBuffer());
  inputs = [
    new File([pdf], "Study.pdf", { type: "application/pdf" }),
    new File([fixtureDocx("<h1>DOCX 考研资料</h1><p>这是 Word 复习段落。</p>")], "Study.docx"),
    new File(["# Markdown 考研资料\n\n这是 Markdown 复习段落。"], "Study.md", { type: "text/markdown" }),
  ];
  const files = await importLocalDocuments(plugin, inputs, { studySetId: set.id, conflict: "reject" });
  ensure(files.length === 3 && files.every(file => store.studySets[0].docPaths.includes(file.path)), "原件未加入同一学习集");
  pdfPath = files[0].path;
  view = leaf.view = plugin.studyWorkspace = new StudyWorkspaceView(leaf, plugin);
  view.load();
  await view.setState({ tabs: [], reader: true, mindmap: false, auxiliary: "none" });
  await view.onOpen();
  const opened = [];
  for (const [index, marker] of [[1, "这是 Word 复习段落。"], [2, "这是 Markdown 复习段落。"], [0, fullText]]) {
    const reader = await view.openFile(files[index]);
    const path = reader.getFilePath();
    for (let i = 0; i < 90 && !reader.getScrollContainer().textContent.includes(marker); i++) await frame();
    ensure(path === files[index].path && reader.getScrollContainer().textContent.includes(marker), "阅读器未显示 " + files[index].path);
    opened.push({ path, marker });
  }
  await store.flush();
  return { name, opened, tabs: view.getState().tabs.map(tab => tab.path) };
}

function selectText(start, end) {
  const text = must(".ms-text-layer span").firstChild;
  ensure(text.textContent === fullText, "PDF 文本层内容不符");
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
}

async function markState() {
  const ann = await highlight(), box = await region();
  return { highlight: ann || null, region: box || null, textCard: ann ? cardOf(ann) : null, regionCard: box ? cardOf(box) : null };
}

async function editAnnotationNote() {
  const ann = await highlight();
  const mark = must('[data-ann-id="' + ann.id + '"]');
  const { x, y, width, height } = mark.getBoundingClientRect();
  mark.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x + width / 2, clientY: y + height / 2 }));
  const noteSelector = '.ms-ann-side-note textarea[aria-label="快速批注"]';
  const editor = fill(noteSelector, note);
  editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true }));
  must('.ms-ann-side-note button[aria-label="关闭快速批注"]').click();
  return true;
}

async function checkAnnotations() {
  await store.flush();
  const saved = sidecars.get(store.sidecarPath(pdfPath));
  const savedData = JSON.parse(saved);
  const items = savedData.annotations ?? savedData;
  const ann = await highlight(), box = await region();
  ensure(ann?.clozeSpans?.length === 1 && cardOf(ann)?.front.includes("{{study}}"), "挖空未同步到关联卡片");
  ensure(ann.noteText === note && cardOf(ann).anchorAnnId === ann.id && cardOf(box)?.anchorAnnId === box.id,
    "批注与卡片来源未双向关联");
  ensure(items.some(item => item.id === ann.id && item.noteText === note && item.clozeSpans.length === 1) &&
    items.some(item => item.id === box.id && item.cardId === cardOf(box).id && !!item.image), "侧车缺少批注或区域图像");
  return { annotations: items.length, cards: store.cards.length, sidecar: store.sidecarPath(pdfPath) };
}

async function mapNodes() {
  view.showMindmap();
  await settle();
  const text = nodeOf(cardOf(await highlight())), box = nodeOf(cardOf(await region()));
  ensure(text && box && nodeEl(text).isConnected && nodeEl(box).isConnected, "摘录没有自动进入当前脑图");
  return { text: text.id, box: box.id };
}

async function editGraph(ids) {
  const text = store.getNode(ids.text), box = store.getNode(ids.box);
  const card = store.getCard(text.cardId), oldColor = card.color;
  const menu = label => {
    nodeEl(text).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    button(must("#test-menu"), label);
  };
  menu("颜色");
  const color = children('.ms-modal button[title^="#"]').find(option => option.title !== oldColor && option.title !== store.getCard(box.cardId).color);
  ensure(color, "缺少区分两张卡片的颜色");
  color.click();
  menu("标签");
  fill('.ms-modal textarea[placeholder="每行一个标签，或英文逗号分隔"]', "考研重点");
  button(must(".ms-modal"), "确定");
  ensure(store.getCard(text.cardId).color !== oldColor && store.getCard(text.cardId).tags.includes("考研重点"), "脑图改色或打标签未提交");

  const renderer = view.renderer;
  renderer.toggleSceneConnectMode();
  nodeEl(text).click();
  nodeEl(box).click();
  renderer.toggleSceneConnectMode();
  ensure(store.edges.some(edge => edge.from === text.id && edge.to === box.id) &&
    children("path[data-link-edge]", renderer.svg).length > 0, "自由连线没有同时写入 Store 与 SVG");

  const menuButton = must('[aria-label="选择脑图"]', view.containerEl);
  menuButton.click();
  button(must("#test-menu"), "自动整理分支");
  ensure(store.settings.mindmapAutoLayout === true, "自动整理分支没有打开");
  menuButton.click();
  button(must("#test-menu"), "一键排列整理");
  await settle();
  return { cardId: text.cardId, nodeIds: [text.id, box.id], edges: store.edges.length, tidy: store.settings.mindmapAutoLayout };
}

async function boardFlow() {
  view.renderer.openBoard();
  await settle();
  const target = cardOf(await highlight()), box = cardOf(await region());
  const root = must(".ms-card-board");
  const itemIds = () => [...new Set(children(".ms-board-card[data-card-id]", root).map(card => card.dataset.cardId))];
  const all = itemIds().sort();
  const cardEl = id => must('.ms-board-card[data-card-id="' + id + '"]', root);
  ensure(all.includes(target.id) && all.includes(box.id), "看板缺少两张摘录卡");
  must('[aria-label="看板来源与分组"]', root).click();
  const grouping = must('select[aria-label="一级分组"]', root);
  const change = value => { grouping.value = value; grouping.dispatchEvent(new Event("change", { bubbles: true })); };
  const filter = label => {
    must('[aria-label="筛选一级分组组别"]', root).click();
    const panel = must(".ms-board-filter-panel", root);
    const wanted = "显示组别 " + label;
    const options = children('input[type="checkbox"]', panel).map(input => input.getAttribute("aria-label"));
    ensure(options.includes(wanted) && options.length > 1, "没有可区分的筛选项 " + label);
    for (const option of options.filter(option => option !== wanted)) {
      must('[aria-label="' + option + '"]', panel).click();
    }
    ensure(itemIds().join() === target.id, "筛选应只显示目标卡片：" + label);
    must('[aria-label="重置组别筛选"]', panel).click();
    must('[aria-label="筛选一级分组组别"]', root).click();
  };
  change("color");
  filter(target.color.toUpperCase());
  change("tag");
  filter("#考研重点");
  change("none");
  ensure(itemIds().sort().join() === all.join(), "清空筛选后未恢复看板卡片");
  must('[aria-label="选择看板卡片"]', root).click();
  cardEl(target.id).click();
  cardEl(box.id).click();
  must('[data-action="tags"]', root).click();
  fill(".ms-modal [aria-label='批量标签']", "批量复习");
  button(must(".ms-modal"), "确定");
  ensure([target.id, box.id].every(id => store.getCard(id).tags.includes("批量复习")), "批量标签未写入两张卡");
  must('[data-action="undo"]', root).click();
  ensure([target.id, box.id].every(id => !store.getCard(id).tags.includes("批量复习")), "一次撤销未恢复两张卡");

  const card = cardEl(target.id);
  const before = store.getCard(target.id).back ?? "";
  must(".ms-card-inline-note", card).click();
  const editor = must(".ms-card-inline-note textarea", card);
  const edited = "看板批注同步至脑图";
  editor.value = edited;
  editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true }));
  await settle();
  ensure(store.getCard(target.id).back === edited, "行内批注未保存");
  ensure(nodeEl(nodeOf(target)).textContent.includes(edited), "行内批注未同步到脑图节点");
  must('[data-action="undo"]', root).click();
  await settle();
  ensure((store.getCard(target.id).back ?? "") === before && !nodeEl(nodeOf(target)).textContent.includes(edited),
    "行内批注单步撤销未同步脑图");
  must('[aria-label="关闭面板"]', root.closest('[aria-label="卡片分组看板面板"]')).click();
  return { filteredBy: ["color", "tag"], bulkUndo: 2, noteUndo: true };
}

async function openReview(mode) {
  if (!deckId) {
    const target = cardOf(await highlight());
    ensure(!store.reviewDeckForStudySet(), "学习集必须先无复习卡组");
    const node = nodeEl(nodeOf(target));
    node.click();
    node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    button(must("#test-menu"), "添加复习");
    fill('.ms-deck-modal input[aria-label="新卡组名称"]', "考研复习卡组");
    button(must(".ms-deck-modal"), "新建卡组");
    deckId = store.reviewDeckForStudySet()?.id;
    ensure(deckId && !store.getReviewDeck(deckId).cardIds.includes(target.id), "新卡组应为空");
    button(must(".ms-deck-modal"), "加入此卡组");
    ensure(store.getReviewDeck(deckId).cardIds.includes(target.id), "卡片未加入复习卡组");
  }
  if (mode === "score") await startReview(plugin, { deckId, presentation: "score" });
  else await openReviewDeckBrowser(plugin, deckId);
  return deckId;
}

async function reviewResult() {
  const log = store.getLatestReviewLog();
  ensure(log?.cardId === (await highlight()).cardId && log.deckId === deckId && log.rating === 4,
    "正确卡组的摘录卡未记录评分");
  const scheduled = store.getReviewState(log.cardId, log.questionId);
  ensure(log.algorithm === REVIEW_ALGORITHM && Date.parse(scheduled.due) > Date.parse(log.reviewedAt) &&
    scheduled.due === log.after.due, "FSRS 排期没有推进");
  await store.flush();
  return { algorithm: log.algorithm, due: scheduled.due, bounds: store.settings.reviewModalBounds };
}

async function archive() {
  await store.flush();
  const archives = new Map();
  const original = window.require;
  window.require = module => {
    if (module === "@electron/remote") return { dialog: { showSaveDialog: async options => ({ filePath: options.defaultPath }) } };
    if (module === "fs") return { promises: {
      writeFile: async (path, bytes) => archives.set(path, Uint8Array.from(bytes).buffer),
      link: async (from, to) => archives.set(to, archives.get(from)),
      unlink: async path => archives.delete(path),
    } };
    if (module === "path") return { dirname: () => ".", join: (...parts) => parts.join("/") };
    throw new Error("未知的导出宿主模块 " + module);
  };
  let path;
  try { path = await exportStudySet(plugin, { history: "all" }); }
  finally { window.require = original; }
  ensure(path?.endsWith(".marginstudy-set.zip"), "学习集文件后缀不正确：" + path);
  const bytes = archives.get(path);
  const pkg = await readStudySetPackage(bytes);
  const sourceNodes = store.getScopedNodes();
  await exportCanvas(plugin);
  const canvasFile = [...blobs.keys()].find(path => path.endsWith(".canvas"));
  const canvas = JSON.parse(await app.vault.adapter.read(canvasFile));
  ensure(canvas.nodes.length === sourceNodes.length && sourceNodes.every(node => canvas.nodes.some(item => item.id === node.id)) &&
    store.edges.every(edge => canvas.edges.some(item => item.fromNode === edge.from && item.toNode === edge.to)), "Canvas 丢失节点或自由连线");

  const blank = library();
  await blank.store.load();
  ensure(!blank.store.cards.length && !blank.store.nodes.length && !blank.blobs.size, "导入目标库应为空");
  const imported = await blank.plugin.importStudySetBytes(bytes);
  const loadedAnnotations = await blank.store.loadAnnotations(pdfPath);
  const originalAnnotations = await annotations();
  ensure(imported.cards === store.cards.length && imported.nodes === sourceNodes.length && imported.annotations === originalAnnotations.length,
    "冷导入计数不符：" + JSON.stringify(imported));
  for (const file of inputs) {
    const sourcePath = "MarginStudyImports/" + file.name;
    const importedBytes = blank.blobs.get(sourcePath);
    ensure(importedBytes && sha256Hex(new Uint8Array(importedBytes)) === sha256Hex(new Uint8Array(await file.arrayBuffer())),
      "冷导入原件字节不同：" + sourcePath);
  }

  // ID 可由导入器重映射。以卡片正文、坐标和批注关系核对所有实体。
  const linked = (libraryStore, list) => list.map(ann => ({
    type: ann.type, page: ann.page, text: ann.text, noteText: ann.noteText,
    cloze: ann.clozeSpans?.map(({ start, end }) => [start, end]),
    card: libraryStore.getCard(ann.cardId)?.front,
    anchored: libraryStore.getCard(ann.cardId)?.anchorAnnId === ann.id,
    image: !!ann.image,
  }));
  const graph = libraryStore => {
    const cleanCards = libraryStore.cards.map(card => [card.front, card.back ?? "", card.color, card.tags, !!card.image]);
    const nodeKey = id => { const n = libraryStore.getNode(id); return [n.title, libraryStore.getCard(n.cardId)?.front ?? "", n.x, n.y]; };
    return {
      cards: cleanCards, nodes: libraryStore.nodes.map(node => [nodeKey(node.id), node.parentId ? nodeKey(node.parentId) : null]),
      edges: libraryStore.edges.map(edge => [nodeKey(edge.from), nodeKey(edge.to), edge.label ?? ""]),
    };
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  ensure(same(graph(blank.store), graph(store)), "冷导入改变卡片、坐标或连线");
  ensure(same(linked(blank.store, loadedAnnotations), linked(store, originalAnnotations)), "冷导入改变批注或卡片关联");
  const originalRegion = originalAnnotations.find(ann => ann.type === "region");
  const importedRegion = loadedAnnotations.find(ann => ann.type === "region");
  const imageBytes = (habitat, image) => image.startsWith("data:") ? fetch(image).then(response => response.arrayBuffer()) :
    habitat.app.vault.adapter.readBinary(image);
  const sourceHash = sha256Hex(new Uint8Array(await imageBytes(repo, originalRegion.image)));
  const importHash = sha256Hex(new Uint8Array(await imageBytes(blank, importedRegion.image)));
  ensure(sourceHash === importHash, "区域截图在冷导入后字节不同");

  await blank.store.flush();
  const persisted = clones(blank.plugin.disk);
  const restored = new Store(blank.plugin);
  blank.writes.length = 0;
  await restored.load();
  const restoredAnnotations = await restored.loadAnnotations(pdfPath);
  await restored.flush();
  ensure(blank.writes.length === 0 && same(blank.plugin.disk, persisted), "冷重开后发生写盘");
  ensure(same(graph(restored), graph(blank.store)) && same(restoredAnnotations, loadedAnnotations) &&
    same(restored.studySets, blank.store.studySets) && same(restored.documents, blank.store.documents),
    "冷重开数据与已导入状态不一致");
  return { path, canvasFile, packageFiles: pkg.files.size, imported, coldWrites: blank.writes.length, imageSHA256: importHash };
}

async function undoRedo() {
  const card = cardOf(await highlight()), node = nodeOf(card);
  const studyId = store.activeStudySetId, originalPaths = [...store.studySets.find(set => set.id === studyId).docPaths];
  const snapshot = async () => ({
    title: store.getCard(card.id).title, node: clones(store.getNode(node.id)),
    paths: [...store.studySets.find(set => set.id === studyId).docPaths], annotations: clones(await annotations()),
  });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const before = await snapshot(), states = [before];
  store.updateCard(card.id, { title: "撤重核对标题" });
  states.push(await snapshot());
  store.moveNode(node.id, node.x + 17, node.y + 13);
  states.push(await snapshot());
  await store.changeStudySetDocuments(studyId, originalPaths.filter(path => !path.endsWith(".md")), { mode: "replace" });
  states.push(await snapshot());
  ensure(states[1].title !== before.title && states[2].node.x !== before.node.x && states[3].paths.length === 2, "撤重测试的三项操作未提交");
  for (let step = 2; step >= 0; step--) {
    ensure(store.undoLibraryChange(), "操作无法撤销 " + step);
    await store.flush();
    ensure(same(await snapshot(), states[step]), "撤销未逐步还原卡片、节点、文档和批注 " + step);
  }
  for (let step = 1; step <= 3; step++) {
    ensure(store.redoLibraryChange(), "操作无法重做 " + step);
    await store.flush();
    ensure(same(await snapshot(), states[step]), "重做未逐步还原卡片、节点、文档和批注 " + step);
  }
  return { undone: 3, redone: 3 };
}

window.fixture = {
  openDocuments, selectText, markState, editAnnotationNote, checkAnnotations, mapNodes, editGraph, boardFlow,
  openReview, reviewResult, archive, undoRedo, runtimeErrors, settle,
  nodePosition: id => {
    const { x, y } = store.getNode(id);
    return { x, y };
  },
  setRegion: value => { view.getReader().setRegionMode(value); return view.getReader().getRegionMode(); },
  setText: () => { view.getReader().setRegionMode(false); return true; },
  finish: async () => { await view.onClose(); view.unload(); await store.flush(); return true; },
};
`;


const results = [];
async function step(name, run) {
  try {
    results.push({ name, passed: true, value: await run() });
  } catch (error) {
    throw new Error(name, { cause: error });
  }
}

await withChromium("test-02-workflow", source, 1, async ({ browser, evaluate, wait }) => {
  const query = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
  const rect = selector => evaluate(query(selector) + ".getBoundingClientRect().toJSON()");
  const click = selector => browser("click", selector);
  const drag = async (from, to) => {
    await browser("mouse", "move", ...from.map(value => String(Math.round(value))));
    await browser("mouse", "down");
    try {
      await browser("mouse", "move", ...to.map(value => String(Math.round(value))), "--steps", "4");
    } finally {
      await browser("mouse", "up");
    }
  };
  const dragElement = async (selector, dx, dy) => {
    const { x, y, width, height } = await rect(selector);
    const from = [x + width / 2, y + height / 2];
    await drag(from, [from[0] + dx, from[1] + dy]);
  };
  const selectAction = async (start, end, id) => {
    await evaluate(`fixture.selectText(${start}, ${end})`);
    const selector = `.ms-ann-pop [data-action-id="${id}"]`;
    await wait(query(selector) + "?.checkVisibility()");
    await click(selector);
  };

  await step("学习集与多格式文档", () => evaluate("fixture.openDocuments()"));
  await step("摘录、挖空与行内批注", async () => {
    await selectAction(0, 35, "excerpt-card");
    await wait("fixture.markState().then(state => state.textCard != null)");
    await selectAction(7, 12, "highlight");
    await wait("fixture.markState().then(state => state.highlight?.clozeSpans?.length === 1)");
    await evaluate("fixture.editAnnotationNote()");
    assert.equal(await evaluate("fixture.setRegion(true)"), true);
    const { x, y, width, height } = await rect('.ms-page[data-page="1"] canvas');
    await drag([x + width * 0.18, y + height * 0.55], [x + width * 0.38, y + height * 0.78]);
    await wait("fixture.markState().then(state => state.regionCard != null)");
    await evaluate("fixture.setText()");
    return evaluate("fixture.checkAnnotations()");
  });
  await step("脑图节点与自动整理", async () => {
    const ids = await evaluate("fixture.mapNodes()");
    const position = () => evaluate("fixture.nodePosition(" + JSON.stringify(ids.text) + ")");
    const before = await position();
    const title = `.ms-node[data-id="${ids.text}"] .ms-node-title`;
    await evaluate(`${query(title)}.scrollIntoView({ block: "center", inline: "center" }); true`);
    const { x, y, width, height } = await rect(title);
    const from = [x + width / 2, y + height / 2];
    const hit = coords => evaluate(`(() => {
      const el = document.elementFromPoint(${coords[0]}, ${coords[1]});
      return { node: el?.closest(".ms-node")?.dataset.id, target: el?.className, control: !!el?.closest("button, a, input, textarea") };
    })()`);
    const origin = await hit(from);
    assert.equal(origin.node, ids.text, JSON.stringify(origin));
    assert.equal(origin.control, false, JSON.stringify(origin));
    const to = [from[0] + 45, from[1] + 34];
    const destination = await hit(to);
    assert.ok(!destination.node || destination.node === ids.text, JSON.stringify(destination));
    await drag(from, to);
    await evaluate("fixture.settle().then(() => true)");
    const after = await position();
    assert.notDeepEqual(after, before, "拖拽未保存脑图节点坐标");
    return { ...await evaluate("fixture.editGraph(" + JSON.stringify(ids) + ")"), dragged: { before, after } };
  });
  await step("看板筛选、批量撤销和行内批注", () => evaluate("fixture.boardFlow()"));
  await step("复习排期与窗口布局", async () => {
    const modal = ".ms-native-review";
    const bounds = async () => {
      const { x, y, width, height } = await rect(modal);
      return { x, y, width, height };
    };
    await evaluate('fixture.openReview("score")');
    await wait(query(".ms-native-review-reveal") + "?.checkVisibility()");
    const before = await bounds();
    await dragElement(modal + " .ms-review-identity", 52, 36);
    await dragElement(modal + ' [data-review-resize="se"]', 40, 32);
    const after = await bounds();
    assert.deepEqual(after, { x: before.x + 52, y: before.y + 36, width: before.width + 40, height: before.height + 32 });
    await click(".ms-native-review-reveal");
    await wait(query(".ms-grade.easy") + "?.checkVisibility()");
    await click(".ms-grade.easy");
    const result = await evaluate("fixture.reviewResult()");
    assert.deepEqual(result.bounds, after);
    if (await evaluate("!!" + query(modal))) await browser("press", "Escape");
    await evaluate('fixture.openReview("browse")');
    await wait(query("[data-browse-card]") + "?.checkVisibility()");
    assert.deepEqual(await bounds(), after);
    await browser("press", "Escape");
    return result;
  });
  await step("学习集导出、Canvas 和空库冷导入", () => evaluate("fixture.archive()"));
  await step("多步撤销重做", () => evaluate("fixture.undoRedo()"));
  await evaluate("fixture.finish()");
  assert.deepEqual(await evaluate("fixture.runtimeErrors"), []);
});
console.log(JSON.stringify(results, null, 2));
console.log(results.length + "/" + results.length + " 工作流阶段通过");
