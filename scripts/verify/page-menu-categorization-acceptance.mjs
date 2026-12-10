/**
 * [INPUT]: 使用真实 PDF、DOCX、HTML、EPUB、Store 与隔离 Obsidian 宿主。
 * [OUTPUT]: 验证页面菜单设置、阅读器工具、工作区工具与标注浮窗。
 * [POS]: 通过界面开关、原动作结果和矩形测量验证 FB6-03。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { strToU8, zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tempRoot = join(root, ".tmp");
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "page-menu-"));
const browser = (...args) => runBrowser(`marginstudy-page-menu-${process.pid}`, ...args);
const evaluate = async script => JSON.parse((await browser("eval", script)).stdout);
const wait = script => browser("wait", "--fn", script);

const fixture = `
import { TFile, Plugin, notices } from "obsidian";
import { ReaderView } from "../../src/pdf/readerView";
import { WordReaderView } from "../../src/word/wordReader";
import { DocumentReaderView } from "../../src/documents/documentReader";
import { StudyWorkspaceView } from "../../src/workspace/studyWorkspace";
import { MarginStudySettingTab } from "../../src/settings";
import { Store } from "../../src/model/store";
import { fixtureDocx } from "../../scripts/verify/docx-fixture.mjs";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
const files = Object.fromEntries(["pdf", "docx", "html", "epub"].map(ext => [ext, new TFile("Menu." + ext)]));
const payloads = {
  pdf: fetch("/fixture.pdf").then(response => response.arrayBuffer()),
  docx: Promise.resolve(fixtureDocx("<h1>Word menu</h1><p>Searchable Word passage</p>").buffer),
  epub: fetch("/fixture.epub").then(response => response.arrayBuffer()),
};
const sidecars = new Map();
const off = () => ({ off() {} });
const app = {
  vault: {
    configDir: ".obsidian",
    on: off,
    getFiles: () => Object.values(files),
    getAbstractFileByPath: path => Object.values(files).find(file => file.path === path) ?? null,
    readBinary: async file => (await payloads[file.extension]).slice(0),
    read: async () => "<h1>HTML menu</h1><p>Searchable HTML passage</p>",
    adapter: {
      exists: async path => sidecars.has(path) || Object.values(files).some(file => file.path === path),
      read: async path => sidecars.get(path),
      write: async (path, data) => { sidecars.set(path, data); },
      mkdir: async () => {},
      remove: async path => { sidecars.delete(path); },
      rename: async (oldPath, newPath) => { sidecars.set(newPath, sidecars.get(oldPath)); sidecars.delete(oldPath); },
    },
  },
  workspace: { on: off, requestSaveLayout() {}, getMostRecentLeaf: () => null, getLeavesOfType: () => [] },
};
const plugin = new Plugin(app);
plugin.manifest = { id: "margin-study" };
Object.assign(plugin, { viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {} });
let store = plugin.store = new Store(plugin);
let readers = [];
let workspace;
let tab;
let lifecycle = [];
const leaf = { app, updateHeader() {} };

async function openReaders() {
  const classes = [ReaderView, WordReaderView, DocumentReaderView, DocumentReaderView];
  const names = Object.keys(files);
  for (const [i, View] of classes.entries()) {
    const reader = new View(leaf, plugin);
    const before = store.listeners.size;
    reader.containerEl.dataset.format = names[i];
    reader.load();
    await reader.onOpen();
    await reader.onLoadFile(files[names[i]]);
    lifecycle.push(store.listeners.size - before);
    readers.push(reader);
  }
  showReader("pdf");
  return readers.map(reader => reader.getFilePath());
}

function showReader(format) {
  readers.forEach(reader => { reader.containerEl.hidden = reader.containerEl.dataset.format !== format; });
}

function newSettings() {
  tab?.hide();
  tab = new MarginStudySettingTab(app, plugin);
  document.querySelector("#settings").replaceChildren(tab.containerEl);
  tab.display();
}

function setting(label) {
  return [...tab.containerEl.querySelectorAll(".setting-item")].find(row =>
    row.querySelector(".setting-item-name").textContent === label).querySelector("input, select");
}

async function openWorkspace() {
  readers.forEach(reader => { reader.containerEl.hidden = true; });
  const set = store.createStudySet("Page menu", [files.pdf.path]);
  store.setStudyInterface(set.id, "traditional");
  workspace = new StudyWorkspaceView(leaf, plugin);
  plugin.studyWorkspace = workspace;
  workspace.load();
  await workspace.onOpen();
  await workspace.openPath(files.pdf.path);
  return workspace.getReader().getFilePath();
}

async function seedRegion() {
  const region = {
    id: "region", docPath: files.pdf.path, docKind: "pdf", type: "region", text: "PDF menu excerpt", page: 1,
    color: "#ffffad", createdAt: "2026-12-07", rects: [{ x: 54, y: 660, w: 185, h: 25 }],
    pdfCoordinateSpace: "pdf", cardId: "excerpt",
  };
  store.libraryTransaction("Fixture region", () => {
    store.addCard({ id: "excerpt", docPath: files.pdf.path, anchorAnnId: region.id, type: "excerpt", front: region.text,
      tags: [], links: [], createdAt: region.createdAt });
    store.addNode({ id: "region-node", cardId: "excerpt", docPath: files.pdf.path, canvasId: store.activeCanvasId,
      parentId: null, x: 400, y: 300, title: region.text });
  });
  await store.saveAnnotationsNow(files.pdf.path, [region]);
}

function toolbarGeometry(format) {
  const scope = document.querySelector('[data-format="' + format + '"]');
  const toolbar = scope.querySelector(".ms-toolbar");
  const buttons = Array.from(toolbar.querySelectorAll("button")).filter(button => button.getClientRects().length);
  const bounds = toolbar.getBoundingClientRect();
  const rects = buttons.map(button => button.getBoundingClientRect());
  const overlaps = rects.flatMap((a, index) => rects.slice(index + 1).filter(b =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)).length;
  return {
    height: bounds.height, buttons: buttons.length, overlaps, scroll: toolbar.scrollWidth - toolbar.clientWidth,
    singleLine: Math.max(...rects.map(rect => rect.top)) < Math.min(...rects.map(rect => rect.bottom)),
    groups: Array.from(toolbar.querySelectorAll('button[data-ms-reader-menu]'), button => button.textContent),
  };
}

function workspaceGeometry() {
  const bar = workspace.containerEl.querySelector(".ms-workspace-toolbar");
  const bounds = bar.getBoundingClientRect();
  const reader = workspace.containerEl.querySelector(".ms-workspace-reader").getBoundingClientRect();
  const tools = Array.from(bar.querySelectorAll(".ms-native-main-tools button")).map(button => button.getBoundingClientRect());
  return { height: bounds.height, controls: !!bar.querySelector(".ms-workspace-toolbar-controls"),
    singleLine: Math.max(...tools.map(rect => rect.top)) < Math.min(...tools.map(rect => rect.bottom)),
    noCover: reader.top >= bounds.bottom, topContext: bar.querySelector(".ms-workspace-context").getBoundingClientRect().height };
}

async function cleanAndReload() {
  document.querySelector("#settings").replaceChildren();
  tab.hide();
  if (workspace) {
    await workspace.onClose();
    workspace.unload();
    workspace.containerEl.remove();
    plugin.studyWorkspace = workspace = null;
  }
  const menuAnchors = readers.map(reader => Array.from(reader.getReaderToolbar().querySelectorAll("[data-ms-reader-menu]")));
  const released = [];
  for (const reader of readers) {
    const before = store.listeners.size;
    await reader.onClose();
    reader.unload();
    released.push(before - store.listeners.size);
    reader.containerEl.remove();
  }
  const activeAfterClose = store.listeners.size;
  readers = [];
  await store.flush();
  store = plugin.store = new Store(plugin);
  await store.load();
  await openReaders();
  const settings = store.settings;
  return { released, lifecycle: lifecycle.slice(0, released.length), activeAfterClose,
    menusAfterClose: menuAnchors.flat().filter(button => button.isConnected).length,
    settings: [settings.pageMenuLayout, settings.showReaderHandwritingGroup, settings.compactWorkspaceBar],
    restored: readers.every(reader => reader.getReaderToolbar().hasAttribute("data-ms-compact-toolbar")
      && !reader.getReaderToolbar().querySelector(".ms-tb-pen").hidden) };
}

Object.assign(window, { fixture: {
  openReaders, showReader, openWorkspace, seedRegion, toolbarGeometry, workspaceGeometry, newSettings, setting, cleanAndReload,
  settings: () => store.settings,
  recall: () => readers.find(reader => !reader.containerEl.hidden).getRecallMode(),
  nodeCount: () => store.nodes.filter(node => node.cardId === "excerpt").length,
  cardCount: () => store.cards.length,
  occluded: () => Boolean(store.getCard("excerpt").occluded || store.nodes.find(node => node.id === "region-node")?.occluded),
  notices: () => notices,
  layout: () => readers[0].getPageLayout().layout,
  continuous: () => readers[0].getPageLayout().continuous,
  set: (label, value) => {
    const control = setting(label);
    if (typeof value === "boolean") control.checked = value;
    else control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
} });
await store.load();
window.fixture.ready = true;
`;

const pdf = await PDFDocument.create();
pdf.addPage([612, 792]).drawText("Searchable PDF passage", { x: 54, y: 720, size: 14 });
const bytes = zipSync({
  mimetype: strToU8("application/epub+zip"),
  "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'),
  "OPS/book.opf": strToU8('<package><metadata><title>EPUB menu</title></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  "OPS/one.xhtml": strToU8('<html><body><h1>EPUB menu</h1><p>Searchable EPUB passage</p></body></html>'),
});
const assets = new Map([
  ["/", ["text/html", `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
  <style>body{margin:0}.test-item-view:not([hidden]){height:100dvh;display:flex;flex-direction:column}
  .test-item-view>.view-content{flex:1;min-width:0;min-height:0}#settings{position:absolute;left:-9999px}
  #test-menu{position:fixed;top:56px;right:8px;z-index:10000;display:grid;max-height:calc(100dvh - 64px);overflow:auto;background:white}</style>
  <body class="theme-light"><main id="fixtures"></main><section id="settings"></section><script type="module" src="/fixture.js"></script>`]],
  ["/styles.css", ["text/css", await readFile(join(root, "styles.css"))]],
  ["/fixture.pdf", ["application/pdf", await pdf.save()]],
  ["/fixture.epub", ["application/epub+zip", bytes]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});

const layoutLabel = "页面菜单布局";
const handwritingLabel = "精简模式下保留阅读器手写工具栏";
const workspaceLabel = "工作区传统界面单行顶栏";
const tool = (label, scope) => browser("click", `${scope} button:text-is(${JSON.stringify(label)})`);
const menu = label => tool(label, "#test-menu");
const set = (label, value) => evaluate(`fixture.set(${JSON.stringify(label)},${JSON.stringify(value)})`);
const toolbar = ".test-item-view:not([hidden]) > .view-content > .ms-toolbar";
const workspaceBar = ".ms-workspace-toolbar";
const ann = ".ms-ann-pop";
const region = '.ms-ann-region[data-ann-id="region"]';
const read = (selector, prop) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.${prop} ?? null`);
const exists = selector => wait(`!!document.querySelector(${JSON.stringify(selector)})`);
const formatList = ["pdf", "docx", "html", "epub"];
const results = [];

async function check(name, action) {
  try {
    results.push({ name, passed: true, data: await action() });
    console.log("PASS", name);
  } catch (error) {
    results.push({ name, passed: false, error: String(error) });
    console.error("FAIL", name, error);
  }
}

try {
  await writeFile(join(temp, "fixture.ts"), fixture);
  const host = await readFile(join(root, "src/workspace/obsidian-fixture.txt"), "utf8");
  const settings = await readFile(join(root, "src/search/feature-obsidian.txt"), "utf8");
  await writeFile(join(temp, "obsidian.ts"), host.replace(/^export class (?:PluginSettingTab|Setting) .*\n/gm, "")
    + "\n" + settings.slice(settings.indexOf("export class Setting")));
  await build({ entryPoints: [join(temp, "fixture.ts")], bundle: true, format: "esm", platform: "browser", target: "chrome120",
    outfile: join(temp, "fixture.js"), alias: { obsidian: join(temp, "obsidian.ts") },
    plugins: [{ name: "isolated-host", setup(builder) {
      builder.onResolve({ filter: /^(http|https|crypto)$/ }, args => ({ path: args.path, namespace: "unused-host" }));
      builder.onLoad({ filter: /.*/, namespace: "unused-host" }, () => ({
        contents: "export function createServer(){throw Error('Unexpected host HTTP');} export function randomBytes(){throw Error('Unexpected host crypto');}",
      }));
    } }],
  });
  assets.set("/fixture.js", ["text/javascript", await readFile(join(temp, "fixture.js"))]);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await wait("window.fixture?.ready");
  assert.deepEqual(await evaluate("fixture.openReaders()"), ["Menu.pdf", "Menu.docx", "Menu.html", "Menu.epub"]);
  await evaluate("(fixture.newSettings(), true)");

  await check("设置 · 五组、44 项、默认值", async () => {
    const state = await evaluate(`({
      headings: [...document.querySelectorAll('#settings h3.ms-settings-heading')].map(heading => heading.textContent),
      rows: [...document.querySelectorAll('#settings .setting-item')].filter(row => row.offsetParent).length,
      defaults: [fixture.settings().pageMenuLayout, fixture.settings().showReaderHandwritingGroup, fixture.settings().compactWorkspaceBar,
        fixture.settings().mindmapAutoFocusZoom, fixture.settings().mindmapShowClozeAnswers]
    })`);
    assert.deepEqual(state.headings, ["界面与页面菜单", "阅读与文档", "摘录、标注与卡片", "思维导图与手写", "数据、备份与本地连接"]);
    assert.equal(state.rows, 44);
    assert.deepEqual(state.defaults, ["standard", false, false, true, true]);
    return state;
  });

  for (const [width, height] of [[1000, 900], [1280, 800]]) {
    await check(`阅读器几何 · ${width}×${height}`, async () => {
      await browser("set", "viewport", String(width), String(height));
      const sizes = {};
      for (const format of formatList) {
        const geometry = () => evaluate(`fixture.toolbarGeometry("${format}")`);
        await evaluate(`(fixture.showReader("${format}"), true)`);
        await set(layoutLabel, "standard");
        const standard = await geometry();
        assert.ok(standard.buttons >= 25 && standard.overlaps === 0, JSON.stringify({ format, standard }));
        await tool("精简菜单", toolbar);
        const compact = await geometry();
        sizes[format] = { standard, compact };
        assert.deepEqual(compact.groups, ["视图 ▾", "标注与手写 ▾", "工具 ▾", "完整菜单"]);
        assert.ok(compact.buttons <= 16 && compact.overlaps === 0 && compact.singleLine && compact.scroll <= 1
          && compact.height <= 52 && compact.height <= standard.height * .65, JSON.stringify({ format, standard, compact }));
        const pen = `${toolbar} [aria-label="手写画笔"]`;
        assert.equal(await read(pen, "hidden"), true);
        await set(handwritingLabel, true);
        assert.equal(await read(pen, "hidden"), false);
        await set(handwritingLabel, false);
        assert.equal(await read(pen, "hidden"), true);
        await tool("完整菜单", toolbar);
        assert.deepEqual(await geometry(), standard);
      }
      return sizes;
    });
  }

  await check("阅读器 · 分类菜单调用原工具", async () => {
    await set(layoutLabel, "compact");
    for (const format of formatList) {
      await evaluate(`(fixture.showReader("${format}"), true)`);
      await tool("视图 ▾", toolbar);
      const recall = await evaluate("[...document.querySelectorAll('#test-menu button')].find(item => item.textContent.startsWith('忆模式：')).textContent");
      await menu(recall);
      assert.equal(await evaluate("fixture.recall()"), true);
      await tool("视图 ▾", toolbar);
      await menu(recall);
      assert.equal(await evaluate("fixture.recall()"), false);
      await tool("标注与手写 ▾", toolbar);
      await menu("手写画笔");
      assert.equal(await read(`${toolbar} [aria-label="手写画笔"]`, "classList.contains('is-active')"), true, format);
      await tool("标注与手写 ▾", toolbar);
      await menu("手写画笔");
      await tool("标注与手写 ▾", toolbar);
      await menu("文字批注");
      await exists(".test-item-view:not([hidden]) .ms-overlay-placement");
      await browser("press", "Escape");
      if (format === "pdf") {
        await tool("视图 ▾", toolbar);
        await menu("缩略图");
        await exists(".ms-thumb-panel .ms-thumb-item");
        await tool("视图 ▾", toolbar);
        await menu("缩略图");
        await tool("视图 ▾", toolbar);
        await menu("翻页方式 · 逐组翻页");
        await wait("!fixture.continuous()");
        await tool("视图 ▾", toolbar);
        await menu("页面布局 · 双页");
        await wait("fixture.layout() === 'spread'");
        await tool("工具 ▾", toolbar);
        await menu("文档内搜索");
        await exists(".ms-native-reader-search");
        await browser("press", "Escape");
      }
    }
    const original = (await evaluate("fixture.settings()")).autoNodeOnCard;
    await tool("工具 ▾", toolbar);
    await menu("摘录自动进脑图");
    assert.equal((await evaluate("fixture.settings()")).autoNodeOnCard, !original);
    await tool("工具 ▾", toolbar);
    await menu("摘录自动进脑图");
    return { formats: formatList, recall: true, thumbnail: true, selectForwarding: true, handwriting: true, overlay: true, autoExcerpt: true };
  });

  await check("工作区 · 单排、分类工具与双向设置", async () => {
    await set(layoutLabel, "standard");
    assert.equal(await evaluate("fixture.openWorkspace()"), "Menu.pdf");
    const standard = await evaluate("fixture.workspaceGeometry()");
    await set(workspaceLabel, true);
    const compact = await evaluate("fixture.workspaceGeometry()");
    assert.ok(standard.controls && !compact.controls && compact.singleLine && compact.noCover
      && standard.height - compact.height >= 30, JSON.stringify({ standard, compact }));
    await tool("工具 ▾", workspaceBar);
    const labels = await evaluate("[...document.querySelectorAll('#test-menu button')].map(button => button.textContent)");
    for (const label of ["撤销", "重做", "文档与脑图联动设置", "留白", "文字批注", "双文对照", "文档内搜索", "识别当前扫描页", "文档目录与书签", "专注工作区", "AI 学习助手", "学习集更多设置", "手写设置"]) {
      assert.ok(labels.includes(label), label);
    }
    await menu("文档内搜索");
    await exists(".ms-study-workspace .ms-native-reader-search");
    await browser("press", "Escape");
    await tool("工具 ▾", workspaceBar);
    await menu("手写设置");
    await exists(".ms-ink-layer-modal");
    await browser("press", "Escape");
    await tool("工具 ▾", workspaceBar);
    await menu("文字批注");
    await exists(".ms-study-workspace .ms-overlay-placement");
    await tool("工具 ▾", workspaceBar);
    await menu("文档与工作区设置");
    await browser("click", '.ms-document-more [aria-label="精简页面菜单"]');
    assert.equal(await read('.ms-document-more [aria-label="精简页面菜单"]', "checked"), true);
    assert.equal(await evaluate(`fixture.setting("${layoutLabel}").value`), "compact");
    await browser("click", '.ms-document-more [aria-label="阅读设置"]');
    await browser("click", '.ms-read-settings [aria-label="更多设置"]');
    await browser("click", '.ms-reading-preferences nav [aria-label="页面菜单"]');
    const preference = `.ms-reading-preferences select[aria-label="${layoutLabel}"]`;
    assert.equal(await read(preference, "value"), "compact");
    await set(layoutLabel, "standard");
    assert.equal(await read(preference, "value"), "standard");
    await browser("eval", `(() => {
      const select = document.querySelector(${JSON.stringify(preference)});
      select.value = "compact"; select.dispatchEvent(new Event("change", { bubbles: true })); return true;
    })()`);
    assert.equal(await evaluate(`fixture.setting("${layoutLabel}").value`), "compact");
    await set(workspaceLabel, false);
    assert.equal((await evaluate("fixture.workspaceGeometry()")).controls, false);
    await set(layoutLabel, "standard");
    assert.deepEqual(await evaluate("fixture.workspaceGeometry()"), standard);
    return { standard, compact, labels };
  });

  await check("标注 · 六个常用操作、全部分组和二级动作", async () => {
    await evaluate("fixture.seedRegion().then(() => true)");
    await exists(`.ms-study-workspace ${region}`);
    await browser("press", "Escape");
    await browser("click", `.ms-study-workspace ${region}`);
    const standard = await read(ann, "getBoundingClientRect().width");
    await set(layoutLabel, "compact");
    await browser("click", `.ms-study-workspace ${region}`);
    const compact = await read(ann, "getBoundingClientRect().width");
    assert.ok(compact < standard, JSON.stringify({ compact, standard }));
    const buttons = await evaluate("[...document.querySelectorAll('.ms-ann-pop button')].map(button => button.textContent)");
    assert.deepEqual(buttons, ["在脑图中查看", "打开复习卡", "填空卡", "加批注", "删除", "更多 ▾"]);
    const openMore = async () => {
      await browser("click", `.ms-study-workspace ${region}`);
      await tool("更多 ▾", ann);
    };
    await tool("更多 ▾", ann);
    const labels = await evaluate("[...document.querySelectorAll('#test-menu button')].map(button => button.textContent)");
    for (const label of ["卡片与摘录", "摘录到…", "查看卡片", "编辑与选区", "调整选区", "重新框选", "切换整卡遮挡", "脑图与留白", "撤出脑图"]) {
      assert.ok(labels.includes(label), label);
    }
    await menu("调整选区");
    await exists("[data-region-resize=region]");
    await browser("press", "Escape");
    await openMore();
    await menu("重新框选");
    await wait("fixture.notices().some(item => item.includes('请重新框选区域'))");
    await browser("press", "Escape");
    await openMore();
    await menu("切换整卡遮挡");
    assert.equal(await evaluate("fixture.occluded()"), true);
    await openMore();
    await menu("摘录到…");
    const picker = '[role="dialog"][aria-label="选择摘录位置"]';
    await exists(picker);
    await tool("设为独立根节点（后续跟在旁边）", picker);
    await openMore();
    await menu("撤出脑图");
    assert.equal(await evaluate("fixture.nodeCount()"), 0);
    assert.equal(await evaluate("fixture.cardCount()"), 1);
    return { standard, compact, buttons, labels };
  });

  await check("生命周期 · 关闭移除订阅，重开读取落盘设置", async () => {
    await set(layoutLabel, "compact");
    await set(handwritingLabel, true);
    await set(workspaceLabel, true);
    const state = await evaluate("fixture.cleanAndReload()");
    assert.deepEqual(state.released, state.lifecycle);
    assert.ok(state.released.every(count => count >= 2));
    assert.equal(state.activeAfterClose, 0);
    assert.equal(state.menusAfterClose, 0);
    assert.deepEqual(state.settings, ["compact", true, true]);
    assert.equal(state.restored, true);
    return state;
  });

  console.log(JSON.stringify(results, null, 2));
  const passed = results.filter(item => item.passed).length;
  console.log(`${passed}/${results.length} FB6-03 页面菜单断言组通过`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  await browser("close").catch(() => {});
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
