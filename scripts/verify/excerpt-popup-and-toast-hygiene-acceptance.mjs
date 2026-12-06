/**
 * [INPUT]: 依赖 PDF 和 HTML 阅读器、设置面板、功能搜索与合成 Obsidian 宿主。
 * [OUTPUT]: 核对摘录菜单、单条提示、连续摘录与中文设置持久化。
 * [POS]: 公开验收在 Chromium 使用内存资料库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const fixture = String.raw`
import { TFile, notices } from "obsidian";
import { DEFAULT_SETTINGS } from "./src/types";
import { Store } from "./src/model/store";
import { ReaderView } from "./src/pdf/readerView";
import { DocumentReaderView } from "./src/documents/documentReader";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { MarginStudySettingTab } from "./src/settings";
import { openSettingAndReveal, queryFeatures } from "./src/search/featureSearch";

HTMLElement.prototype.empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const host = document.querySelector("#fixtures");
const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
const popupLabel = "摘录后自动弹出操作菜单";
const snapLabel = "矩形框选时自动横向吸附整行";
const lines = ["这是八个中文字符", "另一组高亮文字", "三个字", "第四组高亮文字", "第五组高亮文字"];

function equal(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(message + "｜期望 " + JSON.stringify(expected) + "，实际 " + JSON.stringify(actual));
  }
}

function requireElement(element, label) {
  if (!element) throw new Error("缺少 " + label);
  return element;
}

async function memoryLibrary(path = "excerpt.pdf", settings = {}) {
  const textItems = lines.map((str, i) => ({ str, x: 80, y: 700 - i * 40, w: 160, h: 18, hasEOL: true }));
  const pdf = new TextEncoder().encode(JSON.stringify({ name: "excerpt", pages: 1, textItems })).buffer;
  const html = lines.map((text, i) => '<p id="line-' + i + '">' + text + '</p>').join("");
  const file = new TFile(path, path.endsWith(".pdf") ? pdf.byteLength : html.length);
  const files = new Map();
  const folders = new Set();
  let disk = { settings: { ...settings } };
  const app = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [file],
      getAbstractFileByPath: name => name === path ? file : null,
      readBinary: async () => pdf.slice(0),
      read: async () => html,
      getResourcePath: () => "/" + path,
      on: () => ({ off() {} }),
      adapter: {
        exists: async name => files.has(name) || folders.has(name),
        read: async name => files.get(name),
        write: async (name, content) => files.set(name, content),
        mkdir: async name => folders.add(name),
        remove: async name => files.delete(name),
        rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      on: () => ({ off() {} }),
      offref() {},
      getMostRecentLeaf: () => null,
      requestSaveLayout() {},
      getLeavesOfType: () => [],
    },
  };
  const plugin = {
    app,
    manifest: { id: "margin-study" },
    loadData: async () => structuredClone(disk),
    saveData: async value => { disk = structuredClone(value); },
    refreshSidebar() {},
    refreshMindmap() {},
    async ensureSplitLayout() {},
    viewEvents: {},
  };
  const reload = async () => {
    const store = new Store(plugin);
    await store.load();
    return store;
  };
  plugin.store = await reload();
  return { app, plugin, store: plugin.store, reload };
}

async function withReader(path, run, settings) {
  const env = await memoryLibrary(path, settings);
  const isPdf = path.endsWith(".pdf");
  const leaf = { app: env.app };
  const view = isPdf ? new ReaderView(leaf, env.plugin) : new DocumentReaderView(leaf, env.plugin);
  leaf.view = view;
  env.plugin.activeReader = view;
  host.replaceChildren(view.containerEl);
  try {
    await view.onOpen();
    await view.loadFileByPath(path);
    if (isPdf) {
      view.setScale(1);
      await view.renderPage(1);
    }
    await frame();
    return await run({ ...env, view, path });
  } finally {
    clearInteraction();
    await view.onClose();
    view.unload();
    host.replaceChildren();
  }
}

function clearInteraction() {
  window.getSelection().removeAllRanges();
  document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
}

function resetNotices() {
  notices.length = 0;
  document.querySelectorAll(".notice").forEach(node => node.remove());
}

function pointer(target, type, x, y) {
  target.dispatchEvent(new PointerEvent(type, {
    pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0,
    buttons: type === "pointerup" ? 0 : 1, detail: 1,
    clientX: x, clientY: y, bubbles: true, cancelable: true,
  }));
}

async function selectText(view, index) {
  clearInteraction();
  const scroll = view.getScrollContainer();
  const element = view instanceof ReaderView
    ? [...scroll.querySelectorAll(".ms-text-layer span")].find(span => span.textContent === lines[index])
    : view.getBodyEl().querySelector("#line-" + index);
  const text = requireElement(element, lines[index]).firstChild;
  const range = document.createRange();
  range.selectNodeContents(text);
  const box = range.getBoundingClientRect();
  pointer(scroll, "pointerdown", box.left, box.top);
  window.getSelection().addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  pointer(window, "pointerup", box.right, box.top);
  await frame();
}

function popupCount() { return document.querySelectorAll(".ms-ann-pop").length; }
function selectionCount() { return document.querySelectorAll(".ms-ann-pop.ms-context-selection").length; }

async function manualHighlight(view, index) {
  await selectText(view, index);
  equal(selectionCount(), 1, "选中文字应显示选区菜单");
  requireElement(document.querySelector('.ms-ann-pop [data-action-id="highlight"]'), "高亮操作").click();
  await frame();
}

async function boxRegion(view, offset = 0) {
  clearInteraction();
  const isPdf = view instanceof ReaderView;
  const target = isPdf ? view.getPageRecord(1).canvas : view.getBodyEl().querySelector("#line-1");
  const box = target.getBoundingClientRect();
  const x = box.left + (isPdf ? 110 : 1) + offset;
  const y = box.top + (isPdf ? 210 : 1) + offset;
  view.setRegionMode(true);
  resetNotices();
  pointer(target, "pointerdown", x, y);
  pointer(window, "pointermove", x + 70, y + 40);
  pointer(window, "pointerup", x + 70, y + 40);
  await frame();
}

async function lastAnnotation(env, type, count, cards) {
  const annotations = await env.store.loadAnnotations(env.path);
  equal(annotations.length, count, "批注数量");
  equal(env.store.cards.length, cards, "卡片数量");
  const last = annotations.at(-1);
  equal(last?.type, type, "批注类型");
  return last;
}

function expectExcerptNotice() {
  equal(notices.length, 1, "每次成卡只构造一条 Notice");
  equal(document.querySelectorAll('.notice button[aria-label="撤回"]').length, 1, "成卡提示可撤回");
}

async function expectClickMenu(view, annotation) {
  clearInteraction();
  const element = requireElement(view.containerEl.querySelector('[data-ann-id="' + annotation.id + '"]'), "已有标注");
  const box = element.getBoundingClientRect();
  element.dispatchEvent(new MouseEvent("click", {
    clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true,
  }));
  await frame();
  equal(popupCount(), 1, "点击已有标注应打开菜单");
  equal(selectionCount(), 0, "点击已有标注打开标注操作");
}

async function checkPdfHighlights(env) {
  equal(DEFAULT_SETTINGS.excerptPopup, false, "新配置默认关闭二次菜单");
  equal(env.store.getEffectiveSceneSettings().excerptPopup, false, "生效的默认设置关闭二次菜单");
  resetNotices();
  await manualHighlight(env.view, 0);
  const highlighted = await lastAnnotation(env, "highlight", 1, 1);
  equal(popupCount(), 0, "默认 PDF 高亮后无二次菜单");
  expectExcerptNotice();
  await expectClickMenu(env.view, highlighted);

  env.store.settings.autoCardOnHighlight = false;
  env.store.settings.excerptPopup = true;
  resetNotices();
  await manualHighlight(env.view, 1);
  await lastAnnotation(env, "highlight", 2, 1);
  equal(popupCount(), 1, "开启开关后高亮会打开二次菜单");
  equal(selectionCount(), 0, "二次菜单是标注菜单");
  equal(notices, ["已添加高亮"], "纯高亮只有添加提示");
}

async function checkPdfRegions(env) {
  await boxRegion(env.view);
  const region = await lastAnnotation(env, "region", 1, 1);
  equal(Boolean(region.image), true, "框选生成截图");
  equal(popupCount(), 0, "默认区域摘录后无二次菜单");
  expectExcerptNotice();
  env.view.setRegionMode(false);
  await expectClickMenu(env.view, region);

  env.store.settings.excerptPopup = true;
  env.store.settings.autoCardOnRegion = false;
  await boxRegion(env.view, 80);
  await lastAnnotation(env, "region", 2, 1);
  equal(popupCount(), 1, "开启开关后区域摘录会打开二次菜单");
  equal(notices.length, 1, "纯框选只有添加提示");
  equal(notices[0].startsWith("已添加"), true, "纯框选提示内容");
}

async function checkHtmlExcerpts(env) {
  resetNotices();
  await manualHighlight(env.view, 0);
  const highlighted = await lastAnnotation(env, "highlight", 1, 1);
  equal(popupCount(), 0, "默认 HTML 高亮后无二次菜单");
  expectExcerptNotice();
  await expectClickMenu(env.view, highlighted);
  await boxRegion(env.view);
  const region = await lastAnnotation(env, "region", 2, 2);
  equal(popupCount(), 0, "默认 HTML 框选后无二次菜单");
  expectExcerptNotice();
  env.view.setRegionMode(false);
  await expectClickMenu(env.view, region);
}

async function checkAutomatic(env) {
  const { view, store } = env;
  view.setAutomaticTextExcerpt(true);
  resetNotices();
  await selectText(view, 0);
  await lastAnnotation(env, "highlight", 1, 1);
  equal(popupCount(), 0, "自动高亮松手后无选区浮窗");
  expectExcerptNotice();

  resetNotices();
  await selectText(view, 0);
  await lastAnnotation(env, "highlight", 1, 1);
  equal(popupCount(), 0, "命中已有自动高亮时无选区浮窗");
  equal(notices.length, 0, "命中已有高亮不重复提示");

  await selectText(view, 2);
  await lastAnnotation(env, "highlight", 1, 1);
  equal(selectionCount(), 1, "三个字未自动提交时保留选区菜单");

  store.settings.excerptPopup = true;
  resetNotices();
  await selectText(view, 3);
  await lastAnnotation(env, "highlight", 2, 2);
  equal(popupCount(), 1, "开启二次菜单后自动提交只显示标注菜单");
  equal(selectionCount(), 0, "选区菜单不顶替标注菜单");
  expectExcerptNotice();
}

async function checkContinuous(env) {
  const { view, store } = env;
  store.settings.excerptPopup = true;
  view.setContinuousExcerpt(true);
  resetNotices();
  await selectText(view, 0);
  const first = await lastAnnotation(env, "highlight", 1, 1);
  equal(popupCount(), 0, "连续摘录首笔抑制二次菜单");
  expectExcerptNotice();
  await expectClickMenu(view, first);

  resetNotices();
  await selectText(view, 2);
  const merged = await lastAnnotation(env, "highlight", 1, 1);
  equal(merged.text, lines[0] + "\n\n" + lines[2], "连续摘录合并短片段");
  equal(view.getContinuousExcerpt().count, 2, "连续摘录保留两笔");
  equal(popupCount(), 0, "连续摘录追加后无浮窗");

  view.setContinuousExcerpt(false);
  view.setContinuousExcerptPen("region");
  view.setContinuousExcerpt(true);
  await boxRegion(view);
  await lastAnnotation(env, "region", 2, 2);
  equal(popupCount(), 0, "连续区域摘录抑制二次菜单");
  expectExcerptNotice();
}

async function checkSettings() {
  const { app, plugin, store, reload } = await memoryLibrary();
  const workspace = new StudyWorkspaceView({ app }, plugin);
  workspace.root = workspace.contentEl;
  const tab = new MarginStudySettingTab(app, plugin);
  host.append(tab.containerEl);
  app.setting = { open() {}, openTabById: () => tab.display(), containerEl: tab.containerEl };

  try {
    const mainInput = label => {
      const item = [...tab.containerEl.querySelectorAll(".setting-item-name")].find(node => node.textContent === label);
      return requireElement(item?.closest(".setting-item")?.querySelector('input[type="checkbox"]'), label);
    };
    for (const [query, id, label] of [
      ["减少弹窗", "settings.excerpt-popup", popupLabel],
      ["excerptAutoExpandRect", "settings.excerpt-auto-expand-rect", snapLabel],
    ]) {
      const entry = queryFeatures(query).find(hit => hit.id === id);
      equal(entry?.setting, label, "搜索定位中文设置");
      equal(openSettingAndReveal(plugin, entry.setting), true, "打开插件设置");
      equal(mainInput(label).closest(".setting-item").classList.contains("ms-setting-flash"), true, "搜索滚动定位实际设置行");
    }

    equal(mainInput(popupLabel).checked, false, "主设置默认关");
    mainInput(popupLabel).click();
    mainInput(snapLabel).click();
    workspace.openReadingPreferences();
    requireElement(workspace.root.querySelector('button[aria-label="Excerpt"]'), "Excerpt").click();
    const workspaceInput = label => requireElement(
      workspace.root.querySelector('input[aria-label="' + label + '"]'), label,
    );
    equal([...workspace.root.querySelectorAll("h3")].some(head => head.textContent === "高亮与框选操作"), true, "工作区中文分组");
    workspaceInput("Assistive Excerpt");
    workspaceInput("Lock excerpt color shortcuts");
    equal(workspaceInput(popupLabel).checked, true, "主设置保存后工作区读到已开启");
    equal(workspaceInput(snapLabel).checked, true, "工作区读取框选吸附开关");
    await store.flush();
    const opened = await reload();
    equal(opened.settings.excerptPopup, true, "重载保留主设置开启状态");
    equal(opened.settings.excerptAutoExpandRect, true, "重载保留框选吸附开启状态");

    workspaceInput(popupLabel).click();
    workspaceInput(snapLabel).click();
    tab.display();
    equal(mainInput(popupLabel).checked, false, "工作区保存后主设置读到已关闭");
    equal(mainInput(snapLabel).checked, false, "主设置读到工作区关闭框选吸附");
    await store.flush();
    const closed = await reload();
    equal(closed.settings.excerptPopup, false, "重载保留工作区关闭状态");
    equal(closed.settings.excerptAutoExpandRect, false, "重载保留框选吸附关闭状态");

    const existing = await memoryLibrary("old.pdf", { excerptPopup: true });
    equal(existing.store.getEffectiveSceneSettings().excerptPopup, true, "保留旧库显式开启状态");
  } finally {
    workspace.dismissPopup();
    host.replaceChildren();
  }
}

window.runAcceptance = async () => {
  const results = [];
  for (const [label, run] of [
    ["PDF 手动高亮菜单与单条提示", () => withReader("excerpt.pdf", checkPdfHighlights)],
    ["PDF 框选菜单与单条提示", () => withReader("excerpt.pdf", checkPdfRegions)],
    ["HTML 手动高亮与框选菜单及单条提示", () => withReader("excerpt.html", checkHtmlExcerpts)],
    ["自动高亮、已有高亮与碎词", () => withReader("excerpt.pdf", checkAutomatic)],
    ["连续文字与区域摘录", () => withReader("excerpt.pdf", checkContinuous)],
    ["中文设置、搜索跳转、双向保存与重载", checkSettings],
    ["自动加入复习时仍只提示一次", () => withReader("excerpt.pdf", async ({ view }) => {
      resetNotices();
      await manualHighlight(view, 0);
      expectExcerptNotice();
      equal(document.querySelector(".notice").textContent.includes("复习"), true, "同一提示保留加入复习结果");
    }, { autoReview: true })],
  ]) {
    try {
      await run();
      results.push({ label, passed: true });
    } catch (error) {
      results.push({ label, passed: false, error: error.stack });
    }
  }
  return results;
};
`;

const [workspaceHost, searchHost, fakePdf, styles] = await Promise.all([
  "src/workspace/obsidian-fixture.txt",
  "src/search/feature-obsidian.txt",
  "src/documents/acceptance-fixtures/fakePdf.txt",
  "styles.css",
].map(path => readFile(join(root, path), "utf8")));
const obsidian = workspaceHost.replace(
  "export class Setting { constructor(_container:any){} }",
  () => searchHost.slice(searchHost.indexOf("export class Setting"), searchHost.indexOf("export class PluginSettingTab")),
);
const adapters = new Map([
  ["obsidian", obsidian],
  ["pdfjs", fakePdf],
  ["crypto", "export function createHash(){ throw new Error('不应在验收中调用 Node crypto'); }"],
  ["http", "export function request(){ throw new Error('合成宿主无外部网络'); }"],
  ["https", "export function request(){ throw new Error('合成宿主无外部网络'); }"],
]);
const { outputFiles } = await build({
  stdin: { contents: fixture, resolveDir: root, sourcefile: "excerpt-hygiene-fixture.ts", loader: "ts" },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome120",
  write: false,
  plugins: [{
    name: "excerpt-hygiene-host",
    setup(builder) {
      builder.onResolve({ filter: /^(?:obsidian|crypto|https?)$|\/pdfjs$/ }, args => ({
        namespace: "fixture",
        path: args.path.endsWith("/pdfjs") ? "pdfjs" : args.path,
      }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
        contents: adapters.get(args.path), loader: "ts", resolveDir: root,
      }));
    },
  }],
});

const html = '<!doctype html><meta charset="utf-8"><title>FB5-02</title><link rel="stylesheet" href="/styles.css">'
  + '<style>html,body,#fixtures,.test-item-view,.view-content{height:100%;margin:0}.test-item-view>.view-content{overflow:hidden}</style>'
  + '<main id="fixtures"></main><script type="module" src="/fixture.js"></script>';
const assets = new Map([
  ["/", ["text/html; charset=utf-8", html]],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));

const session = "marginstudy-excerpt-hygiene-" + process.pid;
const browser = (...args) => runBrowser(session, ...args);
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "900");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "typeof window.runAcceptance === 'function'");
  const result = JSON.parse((await browser("eval", "window.runAcceptance()")).stdout);
  for (const row of result) console.log(row.passed ? "PASS" : "FAIL", row.label, row.error ?? "");
  assert.equal(result.filter(row => row.passed).length, 7);
} finally {
  await browser("close").catch(() => {});
  await new Promise(done => server.close(done));
}
