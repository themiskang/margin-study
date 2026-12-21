/**
 * [INPUT]: 真实工作区、Markdown 摘录入口、脑图和复习渲染器，合成 Obsidian 库及双帧 GIF。
 * [OUTPUT]: 检查图片信任边界、原始动画字节、标注锚点、卡片和脑图重开。
 * [POS]: FB18-03 公开浏览器回归，禁止依赖画布导出库内动图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const [obsidian, fakePdf, styles] = await Promise.all([
  read("src/workspace/obsidian-fixture.txt"),
  read("src/documents/acceptance-fixtures/fakePdf.txt"),
  read("styles.css"),
]);
// GIF89a, 1×1 black/white frames, 100 ms each, infinite loop.
const gif = Buffer.from("47494638396101000100800000000000ffffff21ff0b4e45545343415045322e300301000000" +
  "21f904000a0000002c0000000001000100000202440100" +
  "21f904000a0000002c00000000010001000002024c01003b", "hex");

async function verify() {
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function until(probe, message) {
    const deadline = performance.now() + 4000;
    while (!probe()) { check(performance.now() < deadline, message); await frame(); }
    return probe();
  }
  const bytes = await (await fetch("/anim.gif")).arrayBuffer();
  const data = "data:image/gif;base64," + btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const decoder = new ImageDecoder({ data: bytes, type: "image/gif" });
  await decoder.tracks.ready;
  check(decoder.tracks.selectedTrack.frameCount === 2, "夹具不是双帧动图");
  for (const frameIndex of [0, 1]) (await decoder.decode({ frameIndex })).image.close();
  decoder.close();
  let canvasExports = 0;
  HTMLCanvasElement.prototype.toDataURL = () => {
    canvasExports++;
    throw new DOMException("Tainted canvases may not be exported", "SecurityError");
  };
  const violations = [];
  document.addEventListener("securitypolicyviolation", e => {
    if (e.effectiveDirective === "img-src") violations.push(e.blockedURI);
  });
  const note = new TFile("notes/lesson.md");
  const file = new TFile("attachments/anim.gif", bytes.byteLength);
  const url = "app://local-vault/" + file.path;
  const front = "看动图\n![[anim.gif]]";
  const markdown = [
    "![[anim.gif]]", "![[attachments/anim.gif|180]]", "| 动图 |", "| --- |", "| ![[anim.gif\\|120]] |",
    '图前 ![desc](./anim.gif) 中间 <img src="anim.gif" width="200" alt="原图" onload="window.bad=1" srcset="https://evil.test/set"> 图后',
    '<img src="https://evil.test/x.gif" onload="window.bad=1" data-ms-img-ref="forged">',
    '<img src="app://local-vault/attachments/anim.gif">', '<img src="blob:forged">',
    "~~~html", '<img src="anim.gif">', "![[anim.gif]]", "~~~",
  ].join("\n");
  const disk = new Map();
  const app = {
    vault: {
      configDir: ".obsidian", on: () => ({ off() {} }), getFiles: () => [note, file],
      getAbstractFileByPath: path => [note, file].find(item => item.path === path) ?? null,
      getResourcePath: item => "app://local-vault/" + item.path,
      read: async () => markdown, readBinary: async item => item === file ? bytes.slice(0) : Promise.reject(Error("未知文件")),
      adapter: {
        exists: async path => disk.has(path), read: async path => disk.get(path),
        mkdir: async () => {}, write: async (path, value) => disk.set(path, value),
        remove: async path => disk.delete(path),
        rename: async (a, b) => { disk.set(b, disk.get(a)); disk.delete(a); },
      },
    },
    metadataCache: { getFirstLinkpathDest: (link, base) => base === note.path && link === file.name ? file : null },
    workspace: { on: () => ({ off() {} }), requestSaveLayout() {}, getLeavesOfType: () => [] },
  };
  const plugin = Object.assign(new Plugin(app), {
    viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {},
  });
  HTMLElement.prototype.empty = function () { this.replaceChildren(); };
  const render = MarkdownRenderer.render;
  const parents = [];
  MarkdownRenderer.render = async (...args) => {
    const [, source, host, , component] = args;
    await render(...args);
    // Simulate a host that leaves an empty image shell even when its parent is loaded.
    if (source.includes("![[anim.gif]]")) {
      parents.push(component);
      check(component.loaded, "父组件未加载");
      const span = document.createElement("span");
      span.className = "internal-embed image-embed";
      span.setAttribute("src", "anim.gif");
      span.setAttribute("width", "96");
      span.setAttribute("alt", "动图");
      host.lastElementChild.replaceChildren(span);
    }
  };
  const container = document.createElement("div");
  await renderMarkdown(app, front, container, note.path);
  await renderMarkdown(app, front, container, note.path);
  check(!parents[0].loaded && parents[1].loaded && container.querySelector("img")?.alt === "动图", "组件重复挂载或图片未恢复");
  const mobile = "capacitor://localhost/attachments/anim.gif";
  check(imageUrl({}, mobile) === mobile, "移动端地址被当成库路径");

  async function decode(img, expected) {
    check(img?.getAttribute("src") === expected, "动图地址不匹配 " + img?.getAttribute("src"));
    // Chromium has no Electron app: handler. Check the original URL before supplying exactly the same bytes.
    if (expected === url) img.srcset = "/anim.gif";
    img.loading = "eager";
    await img.decode();
    await until(() => img.naturalWidth && img.checkVisibility() && img.getBoundingClientRect().width > 0,
      "动图不可见 " + img.closest(".ms-card-front, .ms-node, .ms-native-card-rich-preview")?.className);
  }
  const ids = [];
  for (const reopen of [false, true]) {
    const store = plugin.store = new Store(plugin);
    await store.load();
    if (!reopen) {
      const set = store.createStudySet("动图", [note.path]);
      store.setStudyInterface(set.id, "traditional");
      Object.assign(store.settings, { autoNodeOnCard: true, autoCardOnRegion: true, autoCardOnHighlight: false });
    }
    const leaf = app.workspace.activeLeaf = { app, updateHeader() {}, getRoot: () => ({}) };
    const view = leaf.view = new StudyWorkspaceView(leaf, plugin);
    await view.setState({ tabs: [], mindmap: false, library: false, auxiliary: "none" });
    await view.onOpen();
    const reader = await view.openFile(note);
    const body = reader.getBodyEl(), ann = reader.getAnnotationController();
    const images = [...body.querySelectorAll("img")];
    check(images.length === 5 && images.map(img => img.getAttribute("width")).join() === ",180,120,,200",
      "五种图片语法或尺寸不符 " + images.map(img => img.outerHTML));
    check(!body.querySelector("[data-ms-img-ref], [onload], [srcset]") && images[4].alt === "原图", "图片属性未净化");
    await Promise.all(images.map(img => decode(img, url)));
    if (!reopen) {
      const readBinary = app.vault.readBinary;
      app.vault.readBinary = undefined;
      check(await ann.resolveExcerptImageAsync(images[0]) === file.path, "缺少读取接口时丢图");
      app.vault.readBinary = readBinary;
      file.stat.size = 16 * 1024 * 1024 + 1;
      check(await ann.resolveExcerptImageAsync(images[0]) === file.path, "大图未回退到库路径");
      file.stat.size = bytes.byteLength;
      const probe = new Image();
      probe.src = data;
      check(ann.resolveExcerptImageSync(probe) === data, "嵌入 GIF 字节改变");
      probe.src = URL.createObjectURL(new Blob([bytes], { type: "image/gif" }));
      check(await ann.resolveExcerptImageAsync(probe) === data, "blob 动画字节改变");
      URL.revokeObjectURL(probe.src);

      excerptMarkdownSelection(plugin, note, front);
      check(store.cards.at(-1)?.front === front, "原生 Markdown 摘录未保存");
      ids.push(store.cards.at(-1).id);
      reader.setRegionMode(true);
      const box = images[1].getBoundingClientRect();
      const pointer = (type, x, y) => new PointerEvent(type, { bubbles: true, button: 0, pointerId: 11, isPrimary: true, clientX: x, clientY: y });
      images[1].dispatchEvent(pointer("pointerdown", box.left + 5, box.top + 5));
      window.dispatchEvent(pointer("pointermove", box.right - 5, box.bottom - 5));
      window.dispatchEvent(pointer("pointerup", box.right - 5, box.bottom - 5));
      await until(() => store.cards.length === 2, "纯图框选未成卡");
      reader.setRegionMode(false);
      ids.push(store.cards.at(-1).id);
      reader.setBlockSelectionMode(true);
      const imageBlock = () => [...document.querySelectorAll(".ms-assistive-frame.is-image")]
        .find(button => JSON.parse(button.dataset.blockKey)[0].range.imageIndex === 2);
      (await until(imageBlock, "缺少图片块")).click();
      document.querySelector('[aria-label="块选择：选择"]').click();
      await until(() => store.cards.length === 3, "辅助块未成卡");
      ids.push(store.cards.at(-1).id);
      const line = [...body.querySelectorAll("p")].find(p => p.textContent.startsWith("图前"));
      const range = document.createRange();
      range.setStart(line.firstChild, 0);
      range.setEnd(line.lastChild, line.lastChild.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      (await until(() => document.querySelector('.ms-context-selection [data-action-id="excerpt-card"]'), "跨图摘录菜单未出现")).click();
      await until(() => store.cards.length === 4, "跨图文字摘录未成卡");
      ids.push(store.cards.at(-1).id);
    }
    await store.flush();
    const saved = await store.loadAnnotations(note.path);
    const map = new MindmapRenderer(plugin, { nativeChrome: true });
    map.mount(document.querySelector("#map"));
    await frame();
    for (const [index, id] of ids.entries()) {
      const card = store.getCard(id);
      const node = store.nodes.find(item => item.cardId === id);
      check(card && node, "卡片或节点丢失 " + index);
      const img = document.querySelector('#map .ms-node[data-id="' + node.id + '"] img');
      await decode(img, index === 1 ? data : url);
      if (!index) {
        check(img.style.maxWidth === "100%" && img.style.height === "auto" && img.style.maxHeight && img.getAttribute("width") === "96", "内联动图尺寸");
        const review = document.querySelector("#review");
        review.replaceChildren();
        await renderQuestion(review, plugin, card, { kind: "basic" }, false);
        await decode(review.querySelector("img"), url);
        renderCardList(review, plugin);
        await frame();
        await decode(await until(() => review.querySelector(".ms-card-front img"), "侧栏缺少动图"), url);
        openDetail(plugin, card);
        document.querySelector('[aria-label="切换 Markdown / 预览"]').click();
        const preview = await until(() => document.querySelector(".ms-native-card-rich-preview img"), "详情预览缺少动图");
        await decode(preview, url);
        preview.closest(".ms-modal-bg").dispatchEvent(new MouseEvent("mousedown"));
        continue;
      }
      const item = saved.find(value => value.id === card.anchorAnnId);
      const expected = index === 1 ? data : file.path;
      check(item?.image === expected && card.image === expected, "标注或卡片动图丢失 " + index);
      if (index < 3) {
        check(item.range.imageIndex === index && item.range.imageSource === url && item.range.start === 0 && item.range.end === 0, "纯图锚点错误 " + index + JSON.stringify(item.range));
        check(ann.regionSourceImage(item) === body.querySelectorAll("img")[index], "图片定位失败");
      } else check(item.images?.[0] === file.path && card.images?.[0] === file.path && card.front.includes("图后"), "跨图选区漏图或丢字");
    }
    check(saved.length === 3 && !ann.unresolved.size && !notices.some(text => text.includes("未定位")), "标注未定位 " + notices);
    map.destroy();
    await view.onClose();
    view.unload();
    view.containerEl.remove();
    check(!ann.vaultImagePaths.size, "文档路径映射未释放");
    await store.flush();
  }
  await frame();
  check(!canvasExports && !window.bad && !violations.length, "误用画布、执行脚本或外部请求 " + violations);
  return { frames: 2, localForms: 5, cards: ids.length, reopened: true, unresolved: 0, canvasExports, cspViolations: violations.length };
}

const modules = new Map([
  ["obsidian", obsidian],
  ["pdfjs", fakePdf + "\nexport function registerPdfWorkerApp() {}\n"],
  ["node-stub", "export const request = () => { throw new Error('Unexpected host I/O'); }; export const createHash = request; export const randomBytes = request;"],
]);
const bundle = await build({
  stdin: {
    contents: `
      import { MarkdownRenderer, Plugin, TFile, notices } from "obsidian";
      import { Store } from "./src/model/store";
      import { renderCardList, openDetail } from "./src/cards/cardView";
      import { imageUrl, renderQuestion } from "./src/review/content";
      import { renderMarkdown } from "./src/utils/markdown";
      import { excerptMarkdownSelection } from "./src/documents/markdownQuickExcerpt";
      import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
      import { MindmapRenderer } from "./src/mindmap/mindmapRenderer";
      (${verify.toString()})().then(result => { window.fb1803 = { result }; },
        error => { window.fb1803 = { error: error.stack }; });
    `,
    resolveDir: fileURLToPath(root),
  },
  bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
  plugins: [{
    name: "fb18-03-synthetic-host",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
      builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: "pdfjs", namespace: "fixture" }));
      builder.onResolve({ filter: /^(?:crypto|https?)$/ }, () => ({ path: "node-stub", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        contents: modules.get(path), loader: "ts", resolveDir: fileURLToPath(root),
      }));
    },
  }],
});
const assets = new Map([
  ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures,.test-item-view,.view-content{margin:0;height:100%}</style><main id="fixtures"></main><div id="map" style="width:960px;height:720px"></div><div id="review"></div><script type="module" src="/fixture.js"></script>']],
  ["/styles.css", ["text/css", styles]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].text]],
  ["/anim.gif", ["image/gif", gif]],
]);
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset) { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": asset[0],
    // 夹具允许行内事件执行，确保事件哨兵能捕获净化回归。
    "Content-Security-Policy": "default-src 'none'; connect-src 'self' blob:; script-src 'self'; script-src-attr 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: app: capacitor:",
  }).end(asset[1]);
});
const browser = (...args) => runBrowser("marginstudy-fb18-03-" + process.pid, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("set", "viewport", "1280", "900");
  await browser("wait", "--fn", "Boolean(window.fb1803)");
  const { result, error } = JSON.parse((await browser("eval", "window.fb1803")).stdout);
  assert.equal(error, undefined, error);
  assert.equal(result.cards, 4);
  console.log("PASS FB18-03 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
