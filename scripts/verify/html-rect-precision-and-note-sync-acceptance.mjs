/**
 * [INPUT]: 生产阅读器、批注控制器、Store、脑图和卡片看板。公开夹具在内存中生成。
 * [OUTPUT]: 验证矩形字符范围、视觉行吸附、图片摘录、批注同步和文档撤重。
 * [POS]: FB17-04 浏览器门禁。通过阅读器矩形指针事件和批注菜单检验写入与显示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { build } from "esbuild";
import { zipSync, strToU8 } from "fflate";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const line = "AB😀CDEFG";
const paragraph = line + " HIJKLMNO";
const docx = zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
    paragraph + '</w:t></w:r></w:p></w:body></w:document>'),
});
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aN0AAAAASUVORK5CYII=";

async function verify({ line, paragraph, docx, image }) {
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const checks = [];
  const same = (actual, expected, label) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(label + "。实际 " + JSON.stringify(actual) + "，预期 " + JSON.stringify(expected));
    }
  };
  const get = (selector, scope = document) => {
    const node = scope.querySelector(selector);
    if (!node) throw new Error("缺少界面元素 " + selector);
    return node;
  };
  async function waitFor(predicate, label) {
    const deadline = performance.now() + 4000;
    do {
      const value = await predicate();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (performance.now() < deadline);
    throw new Error(label);
  }
  const contents = {
    "笔记.md": paragraph,
    "文档.docx": Uint8Array.from(docx),
    "批注.pdf": JSON.stringify({ name: "批注.pdf", pages: 1 }),
    "图片.html": '<p>图片附近的文字</p><img width="72" height="72" alt="测试图" src="' + image + '">',
  };

  async function withReader(path, run) {
    const files = Object.keys(contents).map(name => new TFile(name));
    const sidecars = new Map();
    let data = { settings: { backupEnabled: false } };
    const app = {
      vault: {
        configDir: ".obsidian", getName: () => "FB17-04", getFiles: () => files,
        getAbstractFileByPath: name => files.find(file => file.path === name) ?? null,
        read: async file => contents[file.path],
        readBinary: async file => {
          const value = contents[file.path];
          return (typeof value === "string" ? new TextEncoder().encode(value) : value).slice().buffer;
        },
        adapter: {
          exists: async name => sidecars.has(name), read: async name => sidecars.get(name),
          mkdir: async () => {}, write: async (name, value) => sidecars.set(name, value),
          remove: async name => sidecars.delete(name),
          rename: async (from, to) => { sidecars.set(to, sidecars.get(from)); sidecars.delete(from); },
        },
      },
      metadataCache: { getFirstLinkpathDest: () => null },
      commands: { commands: {}, executeCommandById: () => false },
      workspace: {
        on() { return { off() {} }; }, offref() {}, requestSaveLayout() {},
        getMostRecentLeaf: () => null, getLeavesOfType: () => [],
      },
    };
    const store = new Store({ app, loadData: async () => structuredClone(data), saveData: async value => { data = structuredClone(value); } });
    await store.load();
    store.createStudySet("框选与批注验收", [path]);
    Object.assign(store.settings, {
      autoNodeOnCard: true, autoCardOnHighlight: false, autoCardOnRegion: false,
      annotationMenuActions: ["edit-note", "flashcard"],
    });
    let map, board;
    const plugin = {
      app, store, viewEvents: {}, async ensureSplitLayout() {},
      refreshMindmap: () => map?.render(), refreshSidebar: () => board?.render(),
    };
    const Pdf = path.endsWith(".pdf");
    const View = Pdf ? ReaderView : path.endsWith(".docx") ? WordReaderView : DocumentReaderView;
    const leaf = { app };
    const reader = new View(leaf, plugin);
    leaf.view = reader;
    reader.containerEl.style.cssText = "position:relative;width:760px;height:620px";
    try {
      reader.load();
      await reader.onOpen();
      await reader.setState({ filePath: path });
      if (Pdf) {
        reader.setScale(1);
        await reader.renderPage(1);
      }
      await document.fonts.ready;
      const controller = reader.getAnnotationController();
      const annotations = () => store.loadAnnotations(path);
      const panels = () => {
        map = new MindmapRenderer(plugin, { nativeChrome: true });
        map.mount(get("#map"));
        board = new CardBoardRenderer(plugin, { nativeChrome: true });
        board.mount(get("#board"));
      };
      return await run({ reader, controller, annotations, store, panels });
    } finally {
      await reader.onClose();
      reader.unload();
      reader.containerEl.remove();
      map?.destroy();
      board?.destroy();
      get("#map").replaceChildren();
      get("#board").replaceChildren();
      await store.flush();
    }
  }

  function measure(text, start, end) {
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    return range.getBoundingClientRect();
  }

  async function drag({ reader, annotations }, destination, box) {
    const count = (await annotations()).length;
    reader.setRegionMode(true);
    const event = (type, x, y) => new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: 11, isPrimary: true,
      clientX: x, clientY: y,
    });
    destination.dispatchEvent(event("pointerdown", box.left, box.top));
    window.dispatchEvent(event("pointermove", box.right, box.bottom));
    window.dispatchEvent(event("pointerup", box.right, box.bottom));
    const annotation = await waitFor(async () => {
      const items = await annotations();
      return items.length === count + 1 && items.at(-1);
    }, "矩形框选未写入批注");
    reader.setRegionMode(false);
    return annotation;
  }

  for (const path of ["笔记.md", "文档.docx"]) {
    await check(path + " 精确框选与视觉行吸附", () => withReader(path, async env => {
      const p = [...env.reader.getBodyEl().querySelectorAll("p")].find(node => node.textContent === paragraph);
      if (!p) throw new Error("未打开夹具段落");
      Object.assign(p.style, { width: "10ch", font: "24px/48px monospace", whiteSpace: "normal" });
      const text = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode();
      const emoji = measure(text, 2, 4);
      const end = measure(text, 5, 6);
      const secondLine = measure(text, line.length + 1, line.length + 2);
      if (secondLine.top <= emoji.bottom) throw new Error("夹具段落未折为两行");
      const first = { left: emoji.left + emoji.width * 0.56, top: emoji.top,
        right: end.right + 1, bottom: emoji.bottom };
      const precise = await drag(env, p, first);
      same(precise.text, "😀CD", "精确框选文本");
      same([precise.range.start, precise.range.end, precise.range.exact], [2, 6, "😀CD"], "精确 UTF-16 字符范围");
      env.store.settings.excerptAutoExpandRect = true;
      const snapped = await drag(env, p, first);
      same(snapped.text, line, "吸附限于命中视觉行");
      same([snapped.range.start, snapped.range.end, snapped.range.exact], [0, line.length, line], "视觉行字符范围");
      return { precise: precise.range, snapped: snapped.range };
    }));
  }

  await check("纯图片矩形摘录", () => withReader("图片.html", async env => {
    const img = get("img[alt='测试图']", env.reader.getBodyEl());
    await img.decode();
    const annotation = await drag(env, img, img.getBoundingClientRect());
    same(annotation.text, "", "图片框选不得提取附近文字");
    same([annotation.range.start, annotation.range.end], [0, 0], "图片摘录没有文字范围");
    same(annotation.image?.startsWith("data:image/jpeg;base64,"), true, "图片摘录保留 JPEG");
    return { text: annotation.text, image: true };
  }));

  for (const path of ["笔记.md", "批注.pdf"]) {
    await check(path + " 批注编辑、联动与单步撤重", () => withReader(path, async env => {
      const { reader, controller, store, annotations, panels } = env;
      const Pdf = path.endsWith(".pdf");
      const rect = { x: 80, y: 500, w: 160, h: 20 };
      const target = Pdf
        ? { kind: "pdf", pageNum: 1, rects: [rect], pdfGeometry: [{ page: 1, rects: [rect] }], pdfCoordinateSpace: "pdf" }
        : { kind: "html", range: { start: 0, end: 2, exact: "AB" } };
      await controller.commitAnnotation(target, "highlight", "#ffd54f", Pdf ? "原文摘录" : "AB");
      const [ann] = await annotations();
      const clickMark = async () => {
        const mark = await waitFor(() => reader.containerEl.querySelector(
          '[data-ann-id="' + ann.id + '"]:is(.ms-hl,.ms-ann-highlight)'), "缺少原文高亮");
        const { left, top, width, height } = mark.getBoundingClientRect();
        mark.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: left + width / 2, clientY: top + height / 2 }));
      };
      const quick = async value => {
        await clickMark();
        const textarea = get(".ms-ann-side-note textarea");
        textarea.value = value;
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true }));
        same(get(".ms-ann-side-note [role=status]").textContent, "已保存", "快速批注保存状态");
        get(".ms-ann-side-note button").click();
      };
      const modal = async value => {
        await clickMark();
        get('[data-ann-action="edit-note"]').click();
        get(".ms-modal textarea").value = value;
        get(".ms-modal-actions .primary").click();
      };
      const history = () => store.getLibraryHistoryState().revision;
      if (ann.cardId) throw new Error("夹具中的先批注后建卡用例已有卡片");
      await quick("初始批注");
      await clickMark();
      get('[data-ann-action="flashcard"]').click();
      const cardId = (await annotations())[0].cardId;
      same(store.getCard(cardId)?.back, "初始批注", "先批注后建闪卡");
      panels();
      const show = async (note, back, label) => {
        same((await annotations())[0].noteText, note, label + " 文档批注");
        same(store.getCard(cardId).back, back, label + " 卡片批注");
        const text = selector => [...document.querySelectorAll(selector)].map(node => node.textContent).join(" ");
        await waitFor(() => back
          ? back.split("\n\n").every(part => text("#map .ms-node-note").includes(part) && text("#board .ms-board-card-note").includes(part))
          : !text("#map .ms-node-note") && !text("#board .ms-board-card-note"), label + " 脑图和看板未刷新");
      };
      const before = history();
      const beforeEdit = controller.getEditHistoryState();
      await modal("初始批注");
      same(controller.getEditHistoryState(), beforeEdit, "原值保存不新增撤销记录");
      await modal("弹窗修改");
      await show("弹窗修改", "弹窗修改", "弹窗");
      same(controller.getEditHistoryState().undoLabel, "编辑批注", "文档撤销标签");
      await reader.undoLastEdit();
      await show("初始批注", "初始批注", "单步撤销");
      await reader.redoLastEdit();
      await show("弹窗修改", "弹窗修改", "单步重做");
      same(history(), before, "批注编辑、撤销和重做不得创建全局历史");

      const independent = "独立评论含弹窗修改这几个字";
      store.updateCard(cardId, { back: independent });
      await quick("仅改文档");
      await show("仅改文档", independent, "保护独立评论中的部分匹配");
      await modal(" ");
      await quick("同步段落");
      await show("同步段落", independent + "\n\n同步段落", "独立评论后追加");
      const tail = "\n\n末尾独立评论";
      store.updateCard(cardId, { back: independent + "\n\n同步段落" + tail });
      await modal("替换段落");
      await show("替换段落", independent + "\n\n替换段落" + tail, "精确替换中间段落");
      await quick("  ");
      await show("", independent + tail, "清空中间段落");
      await reader.undoLastEdit();
      await show("替换段落", independent + "\n\n替换段落" + tail, "撤销清空");
      store.updateCard(cardId, { back: "外部新评论" });
      await reader.redoLastEdit();
      await show("", "外部新评论", "重做保护外部修改");
      await reader.undoLastEdit();
      await show("替换段落", "外部新评论", "撤销保护外部修改");
      return { initialized: true, quick: true, modal: true, undo: true, redo: true, independentPreserved: true };
    }));
  }
  return checks;

  async function check(name, run) {
    try { checks.push({ name, passed: true, detail: await run() }); }
    catch (error) { checks.push({ name, passed: false, detail: error.stack }); }
  }
}

const read = path => readFile(new URL(path, root), "utf8");
const [obsidian, fakePdf, styles] = await Promise.all([
  read("src/workspace/obsidian-fixture.txt"),
  read("src/documents/acceptance-fixtures/fakePdf.txt"),
  read("styles.css"),
]);
const fixture = `
  import { TFile } from "obsidian";
  import { Store } from "./src/model/store";
  import { ReaderView } from "./src/pdf/readerView";
  import { WordReaderView } from "./src/word/wordReader";
  import { DocumentReaderView } from "./src/documents/documentReader";
  import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
  import { CardBoardRenderer } from "./src/board/cardBoardRenderer";
  (${verify.toString()})(${JSON.stringify({ line, paragraph, docx: [...docx], image })})
    .then(result => { window.results = result; })
    .catch(error => { window.fatal = error.stack; });
`;
const stubs = new Map([
  ["obsidian", obsidian],
  ["pdfjs", fakePdf + "\nexport function registerPdfWorkerApp() {}"],
  ["http", "export function request() { throw new Error('Network disabled in fixture'); }"],
]);
const bundle = await build({
  stdin: { contents: fixture, sourcefile: "fb17-04-fixture.js", resolveDir: fileURLToPath(root) },
  bundle: true, platform: "browser", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^(?:obsidian|https?|node:https?)$|\/pdfjs$/ }, ({ path }) => ({
      path: path.endsWith("/pdfjs") ? "pdfjs" : path === "obsidian" ? path : "http", namespace: "fixture",
    }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: stubs.get(path), loader: "ts" }));
  } }],
});
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>矩形框选与批注同步验收</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><style>
body{--background-primary:#fff;--background-secondary:#f4f6fb;--text-normal:#222;--text-muted:#555;--divider-color:#ddd}
main{display:grid;grid-template-columns: minmax(760px, 2fr) 1fr;grid-template-rows: 320px 300px}
#fixtures{grid-row:span 2}main>section{min-width:0;overflow:hidden}.test-item-view>.view-content{height:100%}
</style><main><section id="fixtures"></section><section id="map"></section><section id="board"></section></main>
<script src="/fixture.js"></script>`;
const assets = new Map([
  ["/", ["text/html; charset=utf-8", html]],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (asset) response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  else response.writeHead(404).end();
});
const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const browserTemp = await mkdtemp(join(scratch, "fb17-04-"));
Object.assign(process.env, { TMPDIR: browserTemp, TEMP: browserTemp, TMP: browserTemp });
const browser = (...args) => runBrowser("html-rect-precision-and-note-sync-" + process.pid, ...args);
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "Boolean(window.results || window.fatal)");
  const { results, fatal } = JSON.parse((await browser("eval", "({ results: window.results, fatal: window.fatal })")).stdout);
  assert.ifError(fatal);
  for (const { name, passed, detail } of results) console.log(passed ? "PASS" : "FAIL", name, JSON.stringify(detail));
  const passed = results.filter(result => result.passed).length;
  console.log(`${passed}/${results.length} FB17-04 浏览器断言通过`);
  assert.equal(passed, 5);
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
  await rm(browserTemp, { recursive: true, force: true });
}
