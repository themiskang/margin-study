/**
 * [INPUT]: 依赖生产脑图、PDF 与 HTML 标注控制器、设置、Store 和公开 Obsidian 宿主替身。
 * [OUTPUT]: 验证右键菜单、侧边批注生命周期、工具排序、恢复默认和就地动作。
 * [POS]: 在隔离 Chromium 中用同一学习库核对 FB7-06 端到端操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const host = await readFile(resolve(project, "src/workspace/obsidian-fixture.txt"), "utf8");
const settingsHost = await readFile(resolve(project, "src/search/feature-obsidian.txt"), "utf8");
const source = String.raw`
import { TFile } from "obsidian";
import { Store } from "./src/model/store";
import { MarginStudySettingTab } from "./src/settings";
import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
import { ReaderView } from "./src/pdf/readerView";
import { HtmlAnnotationController } from "./src/word/htmlAnnot";

const pdf = new TFile("fixture.pdf");
const html = new TFile("fixture.html");
const narrow = new TFile("narrow.html");
const sidecars = new Map<string, string>();
const stamp = "2026-12-09T00:00:00Z";
let disk = { settings: { backupEnabled: false, autoCardOnHighlight: false, autoCardOnRegion: false, autoNodeOnCard: false } };
let map: MindmapRenderer | undefined, reader: ReaderView | undefined, annot: any;
let settingTab: MarginStudySettingTab | undefined;
const files = [pdf, html, narrow];
const app: any = {
  vault: {
    configDir: ".obsidian", getFiles: () => files, getName: () => "FB7-06",
    getAbstractFileByPath: (path: string) => files.find(file => file.path === path),
    readBinary: async () => (await fetch("/fixture.pdf")).arrayBuffer(),
    on: () => ({ off() {} }),
    adapter: {
      exists: async (path: string) => sidecars.has(path), read: async (path: string) => sidecars.get(path),
      write: async (path: string, value: string) => sidecars.set(path, value), mkdir: async () => {},
      remove: async (path: string) => sidecars.delete(path),
      rename: async (from: string, to: string) => { sidecars.set(to, sidecars.get(from)!); sidecars.delete(from); },
    },
  },
  workspace: { requestSaveLayout() {}, getLeavesOfType: () => [] },
};
const storage = { app, loadData: async () => structuredClone(disk),
  saveData: async (value: typeof disk) => { disk = structuredClone(value); } };
const store = new Store(storage as any);
const plugin: any = { app, store, viewEvents: {}, manifest: { id: "margin-study" }, refreshMindmap: () => map?.render(),
  refreshSidebar() {}, ensureSplitLayout: async () => {} };
const leaf: any = { app, updateHeader() {} };
const fixtures = document.querySelector("#fixtures")!;
const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
const ready = (async () => {
  await store.load();
  store.createStudySet("FB7-06", files.map(file => file.path));
  for (const [id, x] of [["a", 70], ["b", 340], ["c", 610]] as const) {
    store.addCard({ id, docPath: pdf.path, type: "excerpt", front: "Fixture " + id, tags: [], links: [], createdAt: stamp });
    store.addNode({ id, cardId: id, canvasId: store.activeCanvasId!, parentId: null, title: id, x, y: 140, collapsed: false });
  }
})();
async function close() {
  (document.querySelector("#test-menu") as HTMLElement)?.remove();
  settingTab?.hide();
  settingTab = undefined;
  if (map) map.dispose();
  if (reader) { await reader.onClose(); reader.unload(); }
  else if (annot) await annot.destroy();
  map = reader = annot = undefined;
  fixtures.replaceChildren();
  document.querySelector("#settings")!.replaceChildren();
  await store.flush();
}
function openSettings() {
  settingTab?.hide();
  settingTab = new MarginStudySettingTab(app, plugin);
  document.querySelector("#settings")!.replaceChildren(settingTab.containerEl);
  settingTab.display();
}
async function open(format: string) {
  await ready;
  await close();
  if (format === "map") {
    map = new MindmapRenderer(plugin);
    map.mount(fixtures as HTMLElement);
  } else if (format === "pdf") {
    reader = new ReaderView(leaf, plugin);
    reader.load();
    await reader.onOpen();
    await reader.onLoadFile(pdf);
    await reader.renderPage(1);
    annot = (reader as any).annController;
  } else {
    fixtures.innerHTML = '<div class="ms-reader-root"><div class="ms-scroll"><article class="ms-doc-body"></article></div></div>';
    const scroll = fixtures.querySelector<HTMLElement>(".ms-scroll")!;
    const body = fixtures.querySelector<HTMLElement>("article")!;
    const file = format === "narrow" ? narrow : html;
    annot = new HtmlAnnotationController(plugin, { getScrollContainer: () => scroll, getBodyEl: () => body, getFilePath: () => file.path } as any);
    await annot.loadForDoc(file.path);
    annot.setHtml(format === "narrow" ? "<p>右侧短标注</p>" : "<p>HTML annotation target</p><p>Available text for selection</p>");
  }
  await frame();
}
function selection(index = 0) {
  const selector = reader ? '.ms-text-layer span' : 'article p';
  const range = document.createRange();
  range.selectNodeContents(fixtures.querySelectorAll(selector)[index]);
  return range;
}
function seed(type = "highlight") {
  const range = selection();
  if (type === "region") {
    annot.commitRegion({ kind: "pdf", pageNum: 1, rects: [{ x: 86, y: 540, w: 210, h: 110 }], pdfCoordinateSpace: "pdf" },
      undefined, "PDF region fixture");
  } else {
    annot.commitAnnotation(annot.resolveSelection(range), "highlight", "#ffe48a", range.toString());
  }
  return annot.cache[annot.cache.length - 1].id;
}
async function saved(id: string) {
  await store.flush();
  const reloaded = new Store(storage as any);
  await reloaded.load();
  const all = await reloaded.loadAnnotations(reader ? pdf.path : html.path);
  return all.find(item => item.id === id);
}
Object.assign(window, { fixture: {
  open, close, openSettings, seed, saved, store,
  reselecting: () => !!annot.reselectingTextAnnId,
  selectText() {
    const selected = window.getSelection()!;
    selected.removeAllRanges();
    selected.addRange(selection(1));
  },
  async savedSettings() {
    await store.flush();
    const reopened = new Store(storage as any);
    await reopened.load();
    return reopened.settings;
  },
} });
`;
const bundle = await build({
  stdin: { contents: source, sourcefile: "quiet-menus-fixture.ts", resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
    builder.onLoad({ filter: /^obsidian$/, namespace: "fixture" }, () => ({
      contents: host.replace(/^export class (?:PluginSettingTab|Setting) .*\n/gm, "") +
        "\n" + settingsHost.slice(settingsHost.indexOf("export class Setting")), loader: "ts",
    }));
  } }],
});
const pdf = await PDFDocument.create();
pdf.addPage([595, 842]).drawText("PDF annotation target", { x: 80, y: 730, size: 18 });
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css">
<style>
html,body,#fixtures{margin:0;height:100%}
body{--background-primary:#fff;--background-modifier-border:#ddd;--background-modifier-hover:#eee;--text-normal:#222;--text-muted:#555;--interactive-accent:#7056b6}
.test-item-view{height:100%;display:flex;flex-direction:column}
.test-item-view>.view-content{flex:1;min-height:0;overflow:hidden}
article{padding:65px;font:22px sans-serif}
#settings:not(:empty){position:fixed;inset:25px 30px;overflow:auto;background:#fff;z-index:20;padding:8px}
#test-menu{position:fixed;left:8px;top:6px;background:white;z-index:10001;display:flex;flex-direction:column;max-height:95vh;overflow:auto}
</style><main id="fixtures"></main><div id="settings"></div><script src="/fixture.js"></script>`;
const assets = new Map([
  ["/", ["text/html", html]], ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
  ["/styles.css", ["text/css", await readFile(resolve(project, "styles.css"))]],
  ["/fixture.pdf", ["application/pdf", await pdf.save()]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const browser = (...args) => runBrowser("quiet-menus-side-note-" + process.pid, ...args);
const evalJS = async expression => JSON.parse((await browser("eval", expression)).stdout);
const call = (method, ...args) => evalJS(`Promise.resolve(fixture.${method}(${args.map(arg => JSON.stringify(arg)).join(",")})).then(value => value ?? true)`);
const wait = expression => browser("wait", "--fn", expression);
const click = selector => browser("click", selector);
const press = key => browser("press", key);
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const box = selector => evalJS(`${query(selector)}?.getBoundingClientRect().toJSON() ?? null`);
const exists = selector => evalJS(`Boolean(${query(selector)})`);
const visible = selector => evalJS(`Boolean(${query(selector)}?.checkVisibility())`);
const label = (scope, text) =>
  `[...${query(scope)}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(text)})`;
const choose = (scope, text) => evalJS(`(button => { if (!button || button.disabled) throw Error("动作不可用：" + ${JSON.stringify(text)}); button.click(); return true; })(${label(scope, text)})`);
const setting = text => `[...document.querySelectorAll('#settings .setting-item')].find(row => row.querySelector('.setting-item-name').textContent === ${JSON.stringify(text)})`;
const node = id => `.ms-node[data-id="${id}"]`;
const mark = id => `.ms-ann[data-ann-id="${id}"],.ms-hl[data-ann-id="${id}"]`;
const action = id => `.ms-ann-pop [data-ann-action="${id}"]`;
const menu = "#test-menu", pop = ".ms-ann-pop", side = ".ms-ann-side-note", bar = ".ms-node-toolbar";
const textarea = side + ' textarea[aria-label="快速批注"]';
const dialog = '[role="dialog"][aria-label="自定义常用工具"]';
const ids = () => evalJS(`[...document.querySelectorAll('${pop} > button')].map(button => button.dataset.annAction)`);
const draft = value => browser("fill", textarea, value);
const hit = async (selector, button = "left", count = 1, modifiers = 0) => {
  const bounds = await box(selector);
  assert.ok(bounds?.width && bounds.height, selector);
  const x = Math.round(bounds.left + bounds.width / 2), y = Math.round(bounds.top + bounds.height / 2);
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({
        type, x, y, button, clickCount, modifiers, buttons: type === "mouseReleased" ? 0 : button === "right" ? 2 : 1,
      }));
    }
  }
};
const overlaps = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
const rows = () => evalJS(`[...document.querySelectorAll('${menu} button')].map(button => button.textContent)`);
const requireLabels = (actual, expected) => expected.forEach(value => assert.ok(actual.includes(value), JSON.stringify({ value, actual })));
const results = [];
const check = async (name, run) => {
  try { const detail = await run(); results.push(true); console.log("PASS", name, JSON.stringify(detail)); }
  catch (error) { results.push(false); console.error("FAIL", name, error.stack); }
};

await new Promise(done => server.listen(0, "127.0.0.1", done));
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1120", "780");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await wait("!!window.fixture");

  await check("PR-10 默认右键菜单、批量标签单步撤销、浮条兼容", async () => {
    await call("open", "map");
    assert.equal(await evalJS("fixture.store.settings.mindmapNodeMenuTrigger"), "right-click");
    await hit(node("a"));
    assert.ok(await exists(node("a") + ".is-selected"));
    assert.equal(await visible(bar), false);
    await hit(node("a"), "right");
    const single = await rows();
    requireLabels(single, ["编辑卡片 / 批注", "节点评论", "剪切", "复制", "颜色", "标签", "分支布局", "焦点", "添加链接",
      "添加复习", "新建子节点", "新建同级节点", "设为摘录父节点", "仅从脑图移除", "删除卡片（含脑图引用）", "更多…"]);
    await choose(menu, "分支布局");
    await choose(menu, "向右");
    assert.equal(await evalJS("fixture.store.getNode('a').layout"), "right");
    await choose(".ms-mindmap-root > .ms-toolbar", "多选");
    await hit(node("b"));
    assert.equal(await evalJS("document.querySelectorAll('.ms-node.is-selected').length"), 2);
    await hit(node("a"), "right");
    const batch = await rows();
    assert.equal(await visible(bar), false);
    requireLabels(batch, ["剪切", "复制", "颜色", "标签", "添加链接", "合并", "重组", "概要", "对话", "删除", "更多…"]);
    await choose(menu, "标签");
    await browser("fill", ".ms-modal textarea", "方向");
    await choose(".ms-modal", "确定");
    const tags = () => evalJS("['a','b'].map(id => fixture.store.getCard(id).tags)");
    assert.deepEqual(await tags(), [["方向"], ["方向"]]);
    assert.equal(await evalJS("fixture.store.undoLibraryChange()"), true);
    assert.deepEqual(await tags(), [[], []]);
    await call("open", "map");
    await hit(node("c"), "right");
    assert.deepEqual(await evalJS("[...document.querySelectorAll('.ms-node.is-selected')].map(node => node.dataset.id)"), ["c"]);
    await evalJS(`(${query(menu)}.remove(), true)`);
    await click(node("c") + " .ms-node-menu");
    requireLabels(await rows(), ["编辑卡片", "复制卡片URL", "添加到复习"]);
    await call("openSettings");
    await evalJS(`(control => { control.value = 'select'; control.dispatchEvent(new Event('change')); return true; })(${setting("脑图节点菜单触发方式")}.querySelector("select"))`);
    assert.equal((await call("savedSettings")).mindmapNodeMenuTrigger, "select");
    await call("open", "map");
    await hit(node("a"));
    assert.equal(await visible(bar), true);
    return { single, batch, tagsUndo: true };
  });

  for (const [format, type] of [["pdf", "highlight"], ["pdf", "region"], ["html", "highlight"]]) {
    await check(`PR-14/PR-11 ${format} ${type} 快速批注、双击清理与自动摘录`, async () => {
      await call("open", format);
      await evalJS("(fixture.store.settings.excerptPopup=true, true)");
      const id = await call("seed", type);
      await wait(`!!${query(pop)}`);
      assert.equal(await exists(side), false);
      await press("Escape");
      await hit(mark(id));
      assert.equal(await exists(".ms-modal-bg"), false);
      const geometry = { tools: await box(pop), note: await box(side) };
      assert.equal(geometry.note.width, 236);
      assert.equal(overlaps(geometry.tools, geometry.note), 0);
      await click(textarea);
      assert.equal(await exists(pop), true);
      const first = format + " " + type + " 快速批注";
      await draft(first);
      await press("Control+Enter");
      assert.equal((await call("saved", id)).noteText, first);
      assert.equal(await evalJS(`${query(mark(id))}.title`), first);
      await draft(first + " 失焦");
      await evalJS(`(${query(textarea)}.blur(), true)`);
      assert.equal((await call("saved", id)).noteText, first + " 失焦");
      await draft(first + " 关闭前保存");
      await click(side + ' button[aria-label="关闭快速批注"]');
      assert.equal((await call("saved", id)).noteText, first + " 关闭前保存");
      await hit(mark(id), "left", 2);
      assert.equal(await exists(pop), false);
      assert.equal(await exists(side), false);
      assert.equal(type === "region" ? await exists("[data-region-resize]") : await call("reselecting"), true);
      await press("Escape");
      return geometry;
    });
  }

  await check("PR-14 窄窗靠右标注向左翻转，设置可关闭侧边批注", async () => {
    await browser("set", "viewport", "540", "640");
    try {
      await call("open", "narrow");
      await evalJS("(fixture.store.settings.excerptPopup=false, true)");
      const id = await call("seed");
      await wait(`!!${query(mark(id))}?.getBoundingClientRect().width`);
      await evalJS("(Object.assign(document.querySelector('article p').style, {position:'relative', left:'100px'}), true)");
      await hit(mark(id));
      const note = await box(side), annotation = await box(mark(id));
      const tools = await box(pop);
      assert.ok(note.right <= annotation.left && note.left >= 0 && note.bottom <= 640, JSON.stringify({ note, annotation, tools }));
      assert.equal(overlaps(note, tools), 0);
      await press("Escape");
      await call("openSettings");
      const toggle = setting("点击文档标注侧边直接弹出批注框") + ".querySelector('input')";
      assert.equal(await evalJS(toggle + ".checked"), true);
      await evalJS(`(${toggle}.click(), ${query("#settings")}.replaceChildren(), true)`);
      await hit(mark(id));
      assert.equal(await exists(pop), true);
      assert.equal(await exists(side), false);
      assert.equal((await call("savedSettings")).annotationClickCommentPopover, false);
      await evalJS("(fixture.store.settings.annotationClickCommentPopover=true, true)");
      return { annotation, note, tools };
    } finally {
      await browser("set", "viewport", "1120", "780");
    }
  });

  await check("PR-17 设置与更多入口、排序与重载、就地换色与遮挡", async () => {
    await call("open", "pdf");
    await evalJS("(fixture.store.settings.excerptPopup=false,fixture.store.settings.pageMenuLayout='standard',true)");
    const highlight = await call("seed");
    const region = await call("seed", "region");
    await hit(mark(highlight));
    assert.deepEqual(await ids(), ["excerpt-card", "comment-card", "flashcard", "cloze-card", "choose-excerpt-destination",
      "toggle-occlusion", "edit-note", "reselect-text", "open-mindmap", "open-review", "view-card", "delete", "extend"]);
    await press("Escape");
    await evalJS("(fixture.store.settings.pageMenuLayout='compact',true)");
    const populate = async () => {
      await evalJS(`([...document.querySelectorAll('${dialog} input:checked')].map(input => input.dataset.toolbarAction).forEach(id => document.querySelector('[data-toolbar-action="' + id + '"]').click()), true)`);
      for (const id of ["open-mindmap", "edit-note", "color", "toggle-occlusion"]) await click(`[data-toolbar-action="${id}"]`);
      await click('[aria-label="上移切换整卡遮挡"]');
      await choose(dialog, "保存");
    };
    await call("openSettings");
    await evalJS(`(${setting("自定义标注弹窗常用工具")}.querySelector("button").click(), true)`);
    await populate();
    const pref = ["open-mindmap", "edit-note", "toggle-occlusion", "color"];
    assert.deepEqual((await call("savedSettings")).annotationMenuActions, pref);
    await evalJS(`(${query("#settings")}.replaceChildren(), true)`);
    for (const id of [highlight, region]) {
      await hit(mark(id));
      assert.deepEqual(await ids(), [...pref, "more"]);
      await click(action("more"));
      assert.ok(await visible(action("extend")));
      assert.ok(await visible(action("delete")));
      if (id === region) assert.ok(await visible(action("resize-selection")));
      await click(action("customize"));
      assert.equal(await exists(dialog), true);
      await choose(dialog, "取消");
    }
    await hit(mark(region));
    await click(action("color"));
    await click(action("color:#ff8a80"));
    assert.equal((await call("saved", region)).color, "#ff8a80");
    await click(action("toggle-occlusion"));
    assert.equal(await evalJS(`${query(action("toggle-occlusion"))}.getAttribute("aria-pressed")`), "true");
    assert.equal(await exists(".ms-modal-bg"), false);
    await click(action("toggle-occlusion"));
    assert.equal(await evalJS(`${query(action("toggle-occlusion"))}.getAttribute("aria-pressed")`), "false");
    await click(action("more"));
    await click(action("customize"));
    await choose(dialog, "极简预设");
    await choose(dialog, "保存");
    await hit(mark(region));
    assert.ok(!(await ids()).includes("excerpt-card"));
    await click(action("more"));
    assert.ok(await visible(action("excerpt-card")));
    await click(action("customize"));
    await choose(dialog, "恢复默认");
    await choose(dialog, "保存");
    assert.equal((await call("savedSettings")).annotationMenuActions, undefined);
    await hit(mark(region));
    assert.deepEqual(await ids(), ["open-mindmap", "open-review", "cloze-card", "edit-note", "delete", "more"]);
    await click(action("more"));
    await choose(menu, "自定义常用工具…");
    await evalJS(`(select => { select.value="selection"; select.dispatchEvent(new Event("change")); return true; })(${query(dialog + " select")})`);
    await choose(dialog, "极简预设");
    await click('[aria-label="上移复制"]');
    await choose(dialog, "保存");
    assert.deepEqual((await call("savedSettings")).textSelectionMenuActions, ["highlight", "copy", "excerpt-card"]);
    await call("open", "html");
    await call("selectText");
    await wait("!!document.querySelector('.ms-context-primary')");
    assert.deepEqual(await evalJS("[...document.querySelectorAll('.ms-context-primary button')].map(button => button.dataset.actionId)"),
      ["highlight", "copy", "excerpt-card", "more"]);
    return { ordered: pref, reset: true, selection: ["highlight", "copy", "excerpt-card"] };
  });
} finally {
  try { await call("close"); } finally { await browser("close"); server.close(); }
}
console.log(`${results.filter(Boolean).length}/${results.length} FB7-06 checks passed`);
if (results.some(passed => !passed)) process.exitCode = 1;
