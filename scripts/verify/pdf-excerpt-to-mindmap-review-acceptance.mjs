/**
 * [INPUT]: 使用合成 PDF、内存 Store、Obsidian 宿主替身和隔离 Chromium。
 * [OUTPUT]: 核对标注菜单、脑图选中目标和单卡复习的可见状态。
 * [POS]: 从独立阅读器和学习工作区的可点入口验证 FB6-02。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tempRoot = join(root, ".tmp");
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "pdf-excerpt-review-"));
const browser = (...args) => runBrowser(`marginstudy-pdf-excerpt-review-${process.pid}`, ...args);
const evaluate = async (script) => JSON.parse((await browser("eval", script)).stdout);
const waitFor = (script) => browser("wait", "--fn", script);

const source = `
import { TFile, notices } from "obsidian";
import MarginStudyPlugin from "../../src/main";
import { ReaderView } from "../../src/pdf/readerView";
import { Store } from "../../src/model/store";
import { StudyWorkspaceView } from "../../src/workspace/studyWorkspace";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const file = new TFile("Excerpt.pdf");
const emptyFile = new TFile("Empty.pdf");
const files = [file, emptyFile];
const pdf = fetch("/fixture.pdf").then(response => response.arrayBuffer());
let plugin, store, reader, leaf, activeLeaf;

async function open(options = {}) {
  for (const modal of [...document.querySelectorAll(".ms-modal-bg")].reverse()) {
    modal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  }
  if (leaf?.view) { await leaf.view.onClose(); leaf.view.unload(); }
  if (reader) { await reader.onClose(); reader.unload(); }
  if (store) await store.flush();
  document.querySelector("#fixtures").replaceChildren();
  document.querySelectorAll(".notice,.ms-modal-bg,#test-menu").forEach(element => element.remove());
  notices.length = 0;
  leaf = undefined;
  activeLeaf = undefined;
  const sidecars = new Map();
  const app = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => files,
      getAbstractFileByPath: path => files.find(item => item.path === path) ?? null,
      readBinary: async () => (await pdf).slice(0),
      on: () => ({ off() {} }),
      adapter: {
        exists: async path => sidecars.has(path) || files.some(item => item.path === path),
        read: async path => sidecars.get(path),
        write: async (path, data) => { sidecars.set(path, data); },
        mkdir: async () => {},
        remove: async path => { sidecars.delete(path); },
        rename: async (from, to) => { sidecars.set(to, sidecars.get(from)); sidecars.delete(from); },
      },
    },
    workspace: {
      on: () => ({ off() {} }), getMostRecentLeaf: () => activeLeaf,
      requestSaveLayout() {}, revealLeaf: async () => {},
      setActiveLeaf: next => {
        activeLeaf = next;
        if (reader) reader.containerEl.hidden = true;
      },
      getLeavesOfType: () => leaf ? [leaf] : [],
      getLeaf: () => leaf = {
        app, updateHeader() {},
        setViewState: async () => {
          const view = leaf.view = new StudyWorkspaceView(leaf, plugin);
          view.load();
          await view.onOpen();
        },
      },
    },
  };
  plugin = new MarginStudyPlugin(app);
  plugin.manifest = { id: "margin-study" };
  store = plugin.store = new Store(plugin);
  await store.load();
  store.settings.autoReview = false;
  store.setEffectiveSceneSettings({ autoCardOnHighlight: false, excerptPopup: false });
  store.settings.autoNodeOnCard = options.autoNode !== false;
  const path = options.empty ? emptyFile : file;
  if (options.region) {
    await store.saveAnnotationsNow(path.path, [{
      id: "region", docPath: path.path, docKind: "pdf", type: "region", text: "PDF region excerpt", page: 1,
      color: "#ffffad", createdAt: "2026-12-07", rects: [{ x: 54, y: 730, w: 180, h: 25 }],
      pdfCoordinateSpace: "pdf",
    }]);
  }
  if (options.workspace || options.studySet) store.createStudySet("Existing set", [file.path]);
  if (options.workspace) {
    const view = await plugin.openStudyWorkspace(path);
    reader = undefined;
    return view.getReader().getFilePath();
  }
  reader = new ReaderView({ app, updateHeader() {} }, plugin);
  reader.load();
  await reader.onOpen();
  await reader.onLoadFile(path);
  return reader.getFilePath();
}

function selectPassage() {
  const text = document.querySelector(".ms-text-layer span");
  const range = document.createRange();
  range.selectNodeContents(text);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
}

function crossCanvas() {
  const card = store.cards.at(-1);
  const current = store.activeCanvasId;
  const original = store.nodes.find(node => node.cardId === card.id && node.canvasId === current);
  store.setNodeHidden(original.id, true);
  const other = store.createCanvas(store.activeStudySetId, "Second canvas");
  store.addNode({ id: "target", cardId: card.id, docPath: file.path, canvasId: other.id, parentId: null,
    x: 1600, y: 1000, title: card.front, collapsed: false });
  return other.id;
}

function mergeWithExisting() {
  const member = store.cards.at(-1);
  const node = store.nodes.find(item => item.cardId === member.id);
  store.addCard({ id: "group-head", docPath: file.path, type: "excerpt", front: "Existing group head",
    tags: [], links: [], createdAt: "2026-12-07" });
  store.addNode({ id: "group-node", cardId: "group-head", canvasId: store.activeCanvasId, parentId: null,
    title: "Existing group head", x: 580, y: 90, collapsed: false });
  store.mergeNodes(["group-node", node.id]);
  store.setActiveStudySet();
  return store.getCard(member.id).groupId;
}

function seedMixedDeck() {
  const original = store.cards.at(-1);
  store.addCard({ id: "same-document", docPath: file.path, type: "excerpt", front: "Second excerpt",
    tags: [], links: [], createdAt: "2026-12-07" });
  store.addCard({ id: "different-document", docPath: emptyFile.path, type: "excerpt", front: "Different document excerpt",
    tags: [], links: [], createdAt: "2026-12-07" });
  const deck = store.createReviewDeck("Mixed deck");
  store.enqueueReviewInDeck([original.id, "same-document", "different-document"], deck.id);
  return true;
}

function state() {
  const view = plugin.studyWorkspace;
  const selected = view?.containerEl.querySelector(".ms-node.is-selected");
  const scroller = selected?.closest(".ms-mindmap");
  const box = selected?.getBoundingClientRect();
  const viewport = scroller?.getBoundingClientRect();
  return {
    cards: store.cards.map(({ id, docPath, anchorAnnId }) => ({ id, docPath, anchorAnnId })),
    nodes: store.nodes.filter(node => node.cardId).map(({ id, cardId, canvasId, hidden }) => ({ id, cardId, canvasId, hidden })),
    sets: store.studySets.map(({ name, docPaths, reviewDeckId, excerptDestination }) => ({ name, docPaths, reviewDeckId, excerptDestination })),
    canvas: store.activeCanvasId ?? null,
    decks: store.reviewDecks.map(({ id, name, cardIds }) => ({ id, name, cardIds })),
    lastRating: store.getLatestReviewLog()?.rating ?? null,
    selected: selected?.dataset.id ?? null,
    inView: !!box && !!viewport && box.left < viewport.right && box.right > viewport.left
      && box.top < viewport.bottom && box.bottom > viewport.top,
    mindmap: view?.isMindmapVisible() ?? false,
    home: !!view?.containerEl.querySelector(".ms-study-home-screen"),
    workspaceReader: view?.getReader()?.getFilePath() ?? null,
    focused: !!view && activeLeaf === leaf,
    standaloneActionsInWorkspace: view?.containerEl.querySelectorAll('.ms-toolbar [aria-label="打开脑图"],.ms-toolbar [aria-label="打开复习卡"]').length ?? 0,
    notices: [...notices],
  };
}

Object.assign(window, { fixture: {
  open, selectPassage, state, crossCanvas, mergeWithExisting, seedMixedDeck,
  hideMindmap: () => plugin.studyWorkspace.setState({ ...plugin.studyWorkspace.getState(), mindmap: false }),
  showHome: () => plugin.studyWorkspace.showStudyHome(),
  seedOtherCard: () => store.addCard({
    id: "different-document", docPath: file.path, type: "excerpt",
    front: "Only a different document has a card", tags: [], links: [], createdAt: "2026-12-07",
  }),
} });
`;

const pdf = await PDFDocument.create();
pdf.addPage([595, 842]).drawText("A PDF excerpt goes into study", { x: 52, y: 770, size: 18 });
const assets = new Map([
  ["/", ["text/html", `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="/styles.css"><style>
    body{margin:0}.test-item-view{height:100dvh;display:flex;flex-direction:column}
    .test-item-view>.view-content{flex:1;min-height:0}</style>
    <body class="theme-light"><main id="fixtures"></main><script src="/fixture.js"></script>`]],
  ["/styles.css", ["text/css", await readFile(join(root, "styles.css"))]],
  ["/fixture.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});

const passage = "A PDF excerpt goes into study";
const highlight = ".ms-ann-highlight[data-ann-id]";
const region = ".ms-ann-region[data-ann-id=region]";
const score = ".ms-review-modal.ms-review-score";
const browse = ".ms-review-browser";
const toolbar = ".ms-reader-pdf > .ms-toolbar";
const selected = ".ms-study-workspace .ms-node.is-selected";
const cardDetail = '.ms-native-card-editor[aria-label="卡片详情"]';
const button = (label, scope) => `${scope} button:text-is(${JSON.stringify(label)})`;
const clickButton = (label, scope) => browser("click", button(label, scope));
const readState = () => evaluate("fixture.state()");
const waitForText = (selector, content) => waitFor(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(content)})`);
const press = (...args) => browser("press", ...args);

async function openPdf(options = {}) {
  assert.equal(await evaluate(`fixture.open(${JSON.stringify(options)})`), options.empty ? "Empty.pdf" : "Excerpt.pdf");
  await waitFor("!!document.querySelector('.ms-text-layer span')?.textContent");
}

async function markPassage() {
  assert.equal(await evaluate("fixture.selectPassage()"), passage);
  await waitFor("!!document.querySelector('[data-action-id=highlight]')");
  await browser("click", "[data-action-id=highlight]");
  await waitFor(`!!document.querySelector(${JSON.stringify(highlight)})`);
}

const clickMark = (selector = highlight) => browser("click", selector);
const menuAction = (label) => clickButton(label, ".ms-ann-pop");

async function makeExcerpt(selector = highlight) {
  await clickMark(selector);
  await menuAction("摘录卡");
  const state = await readState();
  assert.equal(state.cards.length, 1);
  return state.cards[0].id;
}

function assertMenuOrder(labels, adjustments, inMap = false) {
  const flash = labels.indexOf("闪卡");
  const remove = labels.indexOf("删除");
  assert.ok(flash >= 0 && remove >= 0);
  assert.deepEqual(labels.slice(flash, flash + 3), ["闪卡", "填空卡", "摘录到…"]);
  assert.deepEqual(labels.slice(remove - 3, remove + 1), ["在脑图中查看", "打开复习卡", "查看卡片", "删除"]);
  const note = labels.indexOf("加批注");
  assert.ok(note >= 0 && adjustments.every((label, index) => labels[note + index + 1] === label), labels.join("|"));
  if (adjustments.includes("重新框选")) assert.equal(labels[note + adjustments.length + 1], "加入脑图");
  if (inMap) assert.equal(labels[remove - 4], "撤出脑图");
}

async function mapResult(cardId, canvasId) {
  await waitFor(`!!document.querySelector(${JSON.stringify(selected)}) && !document.querySelector('.ms-study-home-screen')`);
  const state = await readState();
  assert.equal(state.mindmap, true);
  assert.equal(state.home, false);
  assert.equal(state.workspaceReader, "Excerpt.pdf");
  assert.equal(state.focused, true);
  assert.equal(state.standaloneActionsInWorkspace, 0);
  assert.equal(state.inView, true, "选中节点的矩形位于脑图视口");
  if (canvasId) assert.equal(state.canvas, canvasId);
  assert.ok(state.nodes.some(node => !node.hidden && node.id === state.selected && node.cardId === cardId && node.canvasId === state.canvas));
  return state;
}

async function clickNotice(label) {
  // 通用宿主替身把通知排除出布局，用 DOM 点击触发实际通知按钮回调。
  assert.equal(await evaluate(`(() => {
    const target = [...document.querySelectorAll('.notice button')].reverse().find(button => button.textContent === ${JSON.stringify(label)});
    target?.click(); return !!target;
  })()`), true);
}

const results = [];
async function check(name, run) {
  try {
    results.push({ name, passed: true, data: await run() });
    console.log(`PASS ${name}`);
  } catch (error) {
    const state = await readState().catch(() => null);
    results.push({ name, passed: false, error: String(error), state });
    console.error(`FAIL ${name}: ${error}\n${JSON.stringify(state)}`);
  }
}

try {
  await writeFile(join(temp, "fixture.ts"), source);
  await writeFile(join(temp, "obsidian.ts"), await readFile(join(root, "src/workspace/obsidian-fixture.txt")));
  await build({
    entryPoints: [join(temp, "fixture.ts")], bundle: true, platform: "browser", target: "chrome120",
    outfile: join(temp, "fixture.js"), alias: { obsidian: join(temp, "obsidian.ts") },
    plugins: [{ name: "synthetic-host", setup(builder) {
      builder.onResolve({ filter: /^(http|crypto)$/ }, args => ({ path: args.path, namespace: "unused-host" }));
      builder.onLoad({ filter: /.*/, namespace: "unused-host" }, () => ({
        contents: "export function createServer() { throw new Error('Unexpected host HTTP'); } export function randomBytes() { throw new Error('Unexpected host crypto'); }",
      }));
    } }],
  });
  assets.set("/fixture.js", ["text/javascript", await readFile(join(temp, "fixture.js"))]);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("set", "viewport", "1440", "900");
  await waitFor("typeof window.fixture?.open === 'function'");
  const labels = () => evaluate("[...document.querySelectorAll('.ms-ann-pop button')].map(button => button.textContent)");
  await check("菜单 · 文字标注与区域标注直达及顺序", async () => {
    await openPdf({ region: true, studySet: true });
    await markPassage();
    await makeExcerpt();
    await clickMark();
    const text = await labels();
    assertMenuOrder(text, ["重选范围"], true);
    await clickMark(region);
    const area = await labels();
    assertMenuOrder(area, ["调整选区", "重新框选"]);
    return { text, area };
  });

  await check("脑图 · 工作区隐藏脑图、主画布隐藏副本与跨画布居中", async () => {
    await openPdf({ workspace: true, region: true });
    const id = await makeExcerpt(region);
    const target = await evaluate("fixture.crossCanvas()");
    await evaluate("fixture.hideMindmap().then(() => true)");
    assert.equal((await readState()).mindmap, false);
    await clickMark(region);
    await evaluate("fixture.showHome() ?? true");
    assert.equal((await readState()).home, true);
    // 已开菜单的命令可以被键盘或宿主触发，即使工作区随后打开了主页。
    await evaluate("[...document.querySelectorAll('.ms-ann-pop button')].find(button => button.textContent === '在脑图中查看').click() ?? true");
    return mapResult(id, target);
  });

  await check("脑图 · 独立阅读器空库通过标注自动建卡、建学习集", async () => {
    await openPdf();
    await markPassage();
    assert.equal((await readState()).cards.length, 0);
    await clickMark();
    await menuAction("在脑图中查看");
    await waitFor("fixture.state().cards.some(card => card.anchorAnnId)");
    const state = await mapResult((await readState()).cards.find(card => card.anchorAnnId).id);
    assert.equal(state.cards.filter(card => card.anchorAnnId).length, 1);
    assert.deepEqual(state.sets.map(({ name, docPaths }) => ({ name, docPaths })), [{ name: "Excerpt", docPaths: ["Excerpt.pdf"] }]);
    assert.deepEqual(state.notices.filter(text => /已加入脑图|已生成|无法|未能/.test(text)), [], "直接打开时静默建卡");
    return state;
  });

  await check("脑图 · Toast 打开空学习集中的未归属节点", async () => {
    await openPdf();
    await markPassage();
    const id = await makeExcerpt();
    const before = await readState();
    assert.equal(before.sets.length, 0);
    assert.ok(before.nodes.some(node => node.cardId === id && !node.canvasId));
    await clickNotice("打开脑图");
    return mapResult(id);
  });

  await check("脑图 · 关闭自动入图及撤出后均可重新定位", async () => {
    await openPdf({ workspace: true, region: true, autoNode: false });
    const id = await makeExcerpt(region);
    assert.equal((await readState()).nodes.length, 0);
    await clickMark(region);
    await menuAction("在脑图中查看");
    const first = await mapResult(id);
    await clickMark(region);
    await menuAction("撤出脑图");
    assert.equal((await readState()).nodes.length, 0);
    await clickMark(region);
    await menuAction("在脑图中查看");
    const next = await mapResult(id);
    assert.notEqual(next.selected, first.selected);
    assert.equal(next.cards.length, 1);
    return next;
  });

  await check("脑图 · 独立顶栏命中当前文档的摘录", async () => {
    await openPdf({ autoNode: false });
    await markPassage();
    const id = await makeExcerpt();
    await browser("click", `${toolbar} [aria-label="打开脑图"]`);
    return mapResult(id);
  });

  await check("脑图与复习 · 合并卡片定位主卡，恢复最近学习集", async () => {
    await openPdf({ region: true, studySet: true });
    await makeExcerpt(region);
    assert.equal(await evaluate("fixture.mergeWithExisting()"), "group-head");
    assert.equal((await readState()).canvas, null);
    await clickMark(region);
    await menuAction("在脑图中查看");
    const map = await mapResult("group-head");
    await clickMark(`.ms-study-workspace ${region}`);
    await menuAction("打开复习卡");
    await waitForText(score, "Existing group head");
    const review = await readState();
    assert.deepEqual(review.decks[0].cardIds, ["group-head"]);
    return { selected: map.selected, deck: review.decks[0] };
  });

  await check("摘录去向 · 独立阅读器空学习集可打开落点选择器", async () => {
    await openPdf();
    await markPassage();
    const id = await makeExcerpt();
    await clickNotice("摘录去向");
    await waitForText(".ms-modal", "选择脑图摘录位置");
    assert.match(await evaluate("document.querySelector('.ms-modal').textContent"), /A PDF excerpt goes into study/);
    return mapResult(id);
  });

  await check("复习 · 空卡组即刻出题，评分后再次点击进入单卡浏览", async () => {
    await openPdf();
    await markPassage();
    assert.equal((await readState()).decks.length, 0);
    await clickMark();
    await menuAction("打开复习卡");
    await waitForText(score, passage);
    const first = await readState();
    assert.equal(first.cards.length, 1);
    assert.deepEqual(first.decks.map(deck => [deck.name, deck.cardIds]), [["默认复习卡组", [first.cards[0].id]]]);
    await clickButton("显示答案", score);
    await browser("click", `${score} .ms-grade.easy`);
    await waitForText(score, "已到最后一张卡片");
    await clickButton("完成", score);
    assert.equal((await readState()).lastRating, 4);
    await clickMark();
    await menuAction("打开复习卡");
    await waitForText(browse, passage);
    assert.match(await evaluate("document.querySelector('.ms-review-browser .ms-native-review-counter').textContent"), /1 \/ 1/);
    assert.equal(await evaluate("document.querySelector('.ms-review-browser [aria-label=仅浏览到期卡片]').checked"), false);
    const second = await readState();
    assert.deepEqual(second.decks, first.decks);
    assert.equal(second.lastRating, 4, "重复浏览保留评分");
    return second;
  });

  await check("复习 · 有活动学习集的卡片详情可复习此卡", async () => {
    await openPdf({ studySet: true });
    await markPassage();
    await clickMark();
    await menuAction("查看卡片");
    await waitFor(`!!document.querySelector(${JSON.stringify(cardDetail)})`);
    await browser("click", `${cardDetail} button[aria-label="更多卡片操作"]`);
    await clickButton("复习此卡", cardDetail);
    await waitForText(score, passage);
    const state = await readState();
    assert.equal(state.decks[0].id, state.sets[0].reviewDeckId);
    assert.deepEqual(state.decks[0].cardIds, [state.cards[0].id]);
    return state;
  });

  await check("复习 · Toast 摘录操作直达卡片详情和复习", async () => {
    await openPdf();
    await markPassage();
    await makeExcerpt();
    await clickNotice("摘录操作");
    await clickButton("查看卡片详情", "#test-menu");
    await waitFor(`!!document.querySelector(${JSON.stringify(cardDetail)})`);
    await press("Escape");
    await openPdf();
    await markPassage();
    await makeExcerpt();
    await clickNotice("摘录操作");
    await clickButton("打开复习卡", "#test-menu");
    await waitForText(score, passage);
    return readState();
  });

  await check("复习 · 独立顶栏直达当前文档，零卡提示可打开卡组管理", async () => {
    await openPdf();
    await markPassage();
    await makeExcerpt();
    await browser("click", `${toolbar} [aria-label="打开复习卡"]`);
    await waitForText(score, passage);
    await openPdf({ empty: true });
    await evaluate("fixture.seedOtherCard() ?? true");
    await browser("click", `${toolbar} [aria-label="打开复习卡"]`);
    const state = await readState();
    assert.ok(state.notices.includes("当前文档还没有摘录卡片，先在页面划选文字或框选区域生成摘录"));
    assert.equal(state.decks.length, 0);
    await clickNotice("打开卡组管理");
    await waitForText(".ms-deck-modal", "复习卡组");
    return state;
  });

  await check("复习 · 独立顶栏在混合卡组中只出当前文档的题", async () => {
    await openPdf();
    await markPassage();
    await makeExcerpt();
    await evaluate("fixture.seedMixedDeck()");
    await browser("click", `${toolbar} [aria-label="打开复习卡"]`);
    await waitForText(score, passage);
    const count = await evaluate("document.querySelector('.ms-review-score .ms-native-review-counter').textContent");
    assert.match(count, /1 \/ 2/);
    return { count };
  });

  await check("顶栏 · 四种视口的新增入口可命中且无重叠", async () => {
    await openPdf();
    const measurements = [];
    for (const width of [800, 1000, 1440, 2560]) {
      await browser("set", "viewport", String(width), "900");
      const geometry = await evaluate(`(() => {
        const bar = document.querySelector(${JSON.stringify(toolbar)});
        const targets = [...bar.querySelectorAll('button,input,select,.ms-tb-hint')].filter(node => node.checkVisibility());
        const added = ['打开脑图', '打开复习卡'].map(label => {
          const button = targets.find(node => node.getAttribute('aria-label') === label);
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          const overlaps = targets.filter(other => {
            const box = other.getBoundingClientRect();
            return other !== button && Math.min(rect.right, box.right) > Math.max(rect.left, box.left)
              && Math.min(rect.bottom, box.bottom) > Math.max(rect.top, box.top);
          }).length;
          return { label, hit: button.contains(hit), width: rect.width, height: rect.height, overlaps };
        });
        return { width: innerWidth, added };
      })()`);
      assert.equal(geometry.width, width);
      assert.ok(geometry.added.every(item => item.hit && !item.overlaps && item.width >= 24 && item.height >= 24),
        JSON.stringify(geometry));
      measurements.push(geometry);
    }
    return measurements;
  });

  console.log(JSON.stringify(results, null, 2));
  const passed = results.filter(item => item.passed).length;
  console.log(`${passed}/${results.length} FB6-02 PDF 摘录直达断言通过`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  await browser("close").catch(() => {});
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
