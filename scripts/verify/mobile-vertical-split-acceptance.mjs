/**
 * [INPUT]: 复用工作区合成宿主、生产样式与浏览器输入通道。
 * [OUTPUT]: 核对首屏文档入口可读与菜单命中、触控拖动与写盘恢复、抽屉与底栏净空、冻结几何。
 * [POS]: 公开工作区布局验收入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";
import { isEgoBrowserBackend } from "./browser-backend.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const workspace = join(project, "src/workspace");
const selectors = {
  toolbar: ".ms-workspace-toolbar",
  body: ".ms-workspace-body",
  reader: ".ms-workspace-reader",
  scroll: ".ms-workspace-reader .ms-scroll",
  map: ".ms-workspace-map",
  splitter: ".ms-workspace-splitter-main",
  visibility: ".ms-native-divider-visibility",
  link: ".ms-native-divider-link",
  library: ".ms-workspace-library",
  auxiliary: ".ms-workspace-auxiliary",
  capsule: ".ms-bottom-capsule-shell",
  tools: ".ms-bottom-primary",
  floating: ".ms-workspace-floating-actions",
};
// FB-01 与 FB-02 合入后的 5e85a96 基线。两种界面各记录 13 个区域。
const frozen = new Map([
  ["756/false", {"viewport": [756, 851], "isStackedVertically": false, "touchHeight": 778, "clearance": 95,
    boxes: {"toolbar": [0, 22.5, 756, 73], "body": [0, 95.5, 756, 778], "reader": [0, 95.5, 257, 778], "scroll": [0, 127.5, 257, 651], "map": [258, 95.5, 257, 778], "splitter": [257, 95.5, 1, 778], "visibility": [227.5, 727.515625, 60, 43], "link": [243, 666.5, 29, 25], "library": null, "auxiliary": [516, 95.5, 240, 778], "capsule": [237, 786.5, 282, 63], "tools": [237, 804.5, 282, 45], "floating": [455, 391, 44, 100]}}],
  ["756/true", {"viewport": [756, 851], "isStackedVertically": true, "touchHeight": 1, "clearance": 0,
    boxes: {"toolbar": [0, 22.5, 756, 44], "body": [0, 85.5, 756, 719.5], "reader": [0, 85.5, 756, 393.015625], "scroll": [0, 117.5, 756, 361.015625], "map": [0, 479.515625, 756, 325.484375], "splitter": [0, 478.515625, 756, 1], "visibility": [348, 432.515625, 60, 43], "link": [363.5, 397.515625, 29, 25], "library": null, "auxiliary": null, "capsule": [68, 786.5, 620, 63], "tools": [67, 804.5, 604, 45], "floating": [696, 386, 44, 100]}}],
  ["1280/false", {"viewport": [1280, 800], "isStackedVertically": false, "touchHeight": 727, "clearance": 0,
    boxes: {"toolbar": [0, 22.5, 1280, 73], "body": [0, 95.5, 1280, 727], "reader": [0, 95.5, 479, 727], "scroll": [0, 127.5, 479, 695], "map": [480, 95.5, 479, 727], "splitter": [479, 95.5, 1, 727], "visibility": [449.5, 680.5, 60, 43], "link": [465, 628.25, 29, 25], "library": null, "auxiliary": [960, 95.5, 320, 727], "capsule": [499, 735.5, 282, 63], "tools": [499, 753.5, 282, 45], "floating": [899, 365.5, 44, 100]}}],
  ["1280/true", {"viewport": [1280, 800], "isStackedVertically": false, "touchHeight": 737, "clearance": 95,
    boxes: {"toolbar": [0, 22.5, 1280, 44], "body": [0, 85.5, 1280, 737], "reader": [0, 85.5, 637.25, 737], "scroll": [0, 117.5, 637.25, 610], "map": [642.75, 85.5, 637.25, 737], "splitter": [637.25, 85.5, 5.5, 737], "visibility": [610, 680.5, 60, 43], "link": [625.5, 625.75, 29, 25], "library": null, "auxiliary": null, "capsule": [270, 735.5, 740, 63], "tools": [269, 753.5, 724, 45], "floating": [1220, 360.5, 44, 100]}}],
  ["1512/false", {"viewport": [1512, 949], "isStackedVertically": false, "touchHeight": 876, "clearance": 0,
    boxes: {"toolbar": [0, 22.5, 1512, 73], "body": [0, 95.5, 1512, 876], "reader": [0, 95.5, 595, 876], "scroll": [0, 127.5, 595, 844], "map": [596, 95.5, 595, 876], "splitter": [595, 95.5, 1, 876], "visibility": [565.5, 809.8359375, 60, 43], "link": [581, 740, 29, 25], "library": null, "auxiliary": [1192, 95.5, 320, 876], "capsule": [615, 884.5, 282, 63], "tools": [615, 902.5, 282, 45], "floating": [1131, 440, 44, 100]}}],
  ["1512/true", {"viewport": [1512, 949], "isStackedVertically": false, "touchHeight": 886, "clearance": 95,
    boxes: {"toolbar": [0, 22.5, 1512, 44], "body": [0, 85.5, 1512, 886], "reader": [0, 85.5, 753.25, 886], "scroll": [0, 117.5, 753.25, 759], "map": [758.75, 85.5, 753.25, 886], "splitter": [753.25, 85.5, 5.5, 886], "visibility": [726, 808.234375, 60, 43], "link": [741.5, 737.5, 29, 25], "library": null, "auxiliary": null, "capsule": [386, 884.5, 740, 63], "tools": [385, 902.5, 724, 45], "floating": [1452, 435, 44, 100]}}],
]);

const fixtureApi = `
Element.prototype.setPointerCapture = nativeSetPointerCapture;
Element.prototype.releasePointerCapture = nativeReleasePointerCapture;
let current;
let touchStarts = [];
const settle = async () => { for (let i=0; i<3; i++) await frame(); };
window.mobileSplit = {
  async open(options) {
    await closeAll();
    current = await fresh({tabs:[{path:"Alpha.html"}], activePath:"Alpha.html", ...options.state});
    if (options.scenes) current.store.setStudyInterface(current.set.id, "scenes");
    current.store.settings.theme = options.dark ? "dark" : "light";
    applyTheme(current.plugin);
    if (options.documentPath) {
      const { content } = current.sources.get("Alpha.html")!;
      const file = new TFile(options.documentPath, content.length);
      current.sources.set(file.path, { file, content });
      await current.view.openFile(file);
    }
    current.view.refresh(true);
    await until(() => current.root.querySelector(".ms-document-body p"), "文档内容未打开");
    touchStarts = [];
    current.root.querySelector(".ms-workspace-splitter-main").addEventListener("pointerdown", event => {
      touchStarts.push({ type:event.pointerType, trusted:event.isTrusted, target:event.target.className });
    });
    await settle();
  },
  async persistedState() {
    await current.store.flush();
    return (await current.reloadStore()).getWorkspaceState();
  },
  touchStarts() { return touchStarts; },
  hitClass({x, y}) { return document.elementFromPoint(x, y)?.className; },
  setLeftRibbon(widthPx) {
    target.style.boxSizing = widthPx ? "border-box" : "";
    target.style.paddingLeft = widthPx ? widthPx + "px" : "";
  },
  topDocumentEntry() {
    const context = current.root.querySelector(".ms-workspace-context");
    const entries = [...context.querySelectorAll("button.ms-workspace-context-item")].slice(0, 3);
    const documentButton = entries[2];
    const follow = current.root.querySelector(".ms-workspace-follow-selection");
    const box = node => node.getBoundingClientRect();
    const clip = box(context), doc = box(documentButton), followRect = box(follow);
    const tolerance = 0.5;
    const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const inside = (rect, bounds) => rect.left >= bounds.left - tolerance && rect.right <= bounds.right + tolerance
      && rect.top >= bounds.top - tolerance && rect.bottom <= bounds.bottom + tolerance;
    const center = (node, rect) => {
      const x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
      return { point: { x, y }, hit: node.contains(document.elementFromPoint(x, y)) };
    };
    const labels = entries.map(button => {
      const label = button.querySelector(".ms-workspace-context-label");
      const range = document.createRange();
      range.selectNodeContents(label);
      const rect = range.getBoundingClientRect();
      const visibleWidth = overlap(rect, clip);
      const chevron = box(button.querySelector(".ms-workspace-context-chevron"));
      return {
        text: label.textContent,
        width: rect.width,
        visibleWidth,
        readable: rect.width > 0 && visibleWidth >= rect.width - tolerance && inside(rect, clip)
          && label.scrollWidth <= label.clientWidth + tolerance
          && rect.right <= chevron.left + tolerance,
        clearFade: clip.right - 16 - rect.right,
      };
    });
    return {
      workspaceWidth: box(current.root).width,
      scrollLeft: context.scrollLeft,
      labels,
      documentTitle: documentButton.title,
      insideClip: inside(doc, clip),
      documentCenter: center(documentButton, doc),
      followCenter: center(follow, followRect),
      contextFollowOverlap: overlap(clip, followRect),
      documentFollowOverlap: overlap(doc, followRect),
    };
  },
  point(selector) {
    const node = current.root.querySelector(selector);
    if (!node?.checkVisibility()) return null;
    const rect = node.getBoundingClientRect();
    const clip = node.closest(".ms-workspace-context")?.getBoundingClientRect() ?? rect;
    const left = Math.max(rect.left, clip.left);
    const right = Math.min(rect.right, clip.right);
    if (left >= right) return null;
    const center = {x: (left + right) / 2, y: rect.top + rect.height / 2};
    return node.contains(document.elementFromPoint(center.x, center.y)) ? center : null;
  },
  async scrollToEnd() {
    const scroll = current.root.querySelector(".ms-workspace-reader .ms-scroll");
    scroll.scrollTop = scroll.scrollHeight;
    await settle();
    const last = scroll.querySelector(".ms-document-body p:last-child").getBoundingClientRect();
    return {
      reached: scroll.scrollTop > 0 && Math.abs(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop) <= 1,
      last: [last.x,last.y,last.width,last.height],
      viewportBottom: scroll.getBoundingClientRect().bottom,
    };
  },
  async scrollMapToEnd() {
    const scroll = current.root.querySelector(".ms-workspace-map .ms-mindmap");
    scroll.scrollTop = scroll.scrollHeight;
    await settle();
    const rect = scroll.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + 12, rect.bottom - 2);
    return {
      reached: scroll.scrollTop > 0 && Math.abs(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop) <= 1,
      hitMap: hit === scroll || scroll.contains(hit),
      viewportBottom: rect.bottom,
    };
  },
  async measure() {
    await settle();
    const q = selector => current.root.querySelector(selector);
    const rect = node => {
      if (!node || !node.checkVisibility()) return null;
      const {x,y,width,height} = node.getBoundingClientRect();
      return [x,y,width,height];
    };
    const boxes = Object.fromEntries(Object.entries(${JSON.stringify(selectors)}).map(([key, selector]) => [key,rect(q(selector))]));
    const splitter = q(".ms-workspace-splitter-main");
    return {
      viewport:[innerWidth,innerHeight],
      isStackedVertically: !!boxes.reader && !!boxes.map && getComputedStyle(q(".ms-workspace-body")).flexDirection === "column",
      boxes,
      touchHeight: parseFloat(getComputedStyle(splitter,"::before").height) || 0,
      clearance: parseFloat(getComputedStyle(current.root).getPropertyValue("--ms-bottom-bar-clearance")) || 0,
      errors: errors.splice(0),
    };
  },
};
`;

const session = `marginstudy-mobile-vertical-split-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
const evaluate = async code => JSON.parse((await browser("eval", code)).stdout);
const measure = async () => {
  const result = await evaluate("mobileSplit.measure()");
  assert.deepEqual(result.errors, []);
  const { errors, ...layout } = result;
  return layout;
};
const viewport = (width, height) => browser("set", "viewport", String(width), String(height));
const open = options => evaluate(`mobileSplit.open(${JSON.stringify(options)}).then(() => true)`);
function relativeToWorkspace({ boxes, ...layout }) {
  // 合成宿主标题行在不同后端的高度相差半个像素。
  const top = boxes.toolbar[1];
  const relative = Object.fromEntries(Object.entries(boxes).map(([key, rect]) =>
    [key, rect && [rect[0], rect[1] - top, rect[2], rect[3]]]));
  return { ...layout, boxes: relative };
}
function assertFrozenLayout(layout, baseline, caption) {
  const { boxes: actual, ...metrics } = relativeToWorkspace(layout);
  const { boxes: expected, ...frozenMetrics } = relativeToWorkspace(baseline);
  assert.deepEqual(metrics, frozenMetrics, caption);
  for (const [key, rect] of Object.entries(expected)) {
    if (!rect) assert.equal(actual[key], null, `${caption}/${key}`);
    else assert.ok(actual[key]?.every((value, index) => Math.abs(value - rect[index]) <= 1 / 64),
      `${caption}/${key}: ${actual[key]} 与基线 ${rect} 不同`);
  }
}
const bottom = rect => rect[1] + rect[3];
const ratio = ({ boxes }) => boxes.reader[3] / (boxes.reader[3] + boxes.map[3]);
const touchParams = (type, point) => ({ type, touchPoints: point ? [{ ...point, id: 1 }] : [] });
let touch = (type, point) => browser("cdp", "Input.dispatchTouchEvent", JSON.stringify(touchParams(type, point)));
let touchSocket;
async function connectFallbackTouch() {
  const cdpUrl = new URL((await browser("get", "cdp-url")).stdout.trim());
  const pageUrl = (await browser("get", "url")).stdout.trim();
  const targets = await (await fetch(`http://${cdpUrl.host}/json/list`)).json();
  const target = targets.find(item => item.type === "page" && item.url === pageUrl);
  assert.ok(target?.webSocketDebuggerUrl, "找不到验收页的 CDP 目标");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  touchSocket = socket;
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  // 触点属于 CDP 会话。CI 的无头后端在整条手势中复用连接。
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const receive = event => {
      const response = JSON.parse(event.data);
      if (response.id !== id) return;
      clearTimeout(timeout);
      socket.removeEventListener("message", receive);
      if (response.error) reject(new Error(JSON.stringify(response.error)));
      else resolve(response.result);
    };
    const timeout = setTimeout(() => {
      socket.removeEventListener("message", receive);
      reject(new Error(`CDP 触控超时 ${method}`));
    }, 5000);
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  touch = (type, point) => send("Input.dispatchTouchEvent", touchParams(type, point));
}
async function tap(selector) {
  const point = await evaluate(`mobileSplit.point(${JSON.stringify(selector)})`);
  assert.ok(point, `无法点击 ${selector}`);
  await tapPoint(point);
}
async function tapPoint(point) {
  await touch("touchStart", point);
  await touch("touchEnd");
}
async function assertTopDocumentEntry(caption) {
  const entry = await evaluate("mobileSplit.topDocumentEntry()");
  assert.equal(entry.scrollLeft, 0, caption);
  assert.deepEqual(entry.labels.map(label => label.text), ["学习集", "场景模板", "文档"], caption);
  assert.ok(entry.labels.every(label => label.readable), `${caption} 标签被裁切或遮挡：${JSON.stringify(entry.labels)}`);
  assert.ok(entry.labels[2].clearFade >= -0.5, caption);
  assert.ok(entry.insideClip && entry.documentCenter.hit && entry.followCenter.hit, `${caption}：${JSON.stringify(entry)}`);
  assert.equal(entry.contextFollowOverlap, 0, caption);
  assert.equal(entry.documentFollowOverlap, 0, caption);
  return entry;
}
function assertClearance({ boxes, clearance }) {
  assert.ok(boxes.capsule && clearance > 0);
  for (const name of ["reader", "map", "visibility", "link", "floating"]) {
    if (boxes[name]) assert.ok(bottom(boxes[name]) <= boxes.capsule[1], `${name} 撞到底栏 ${JSON.stringify(boxes)}`);
  }
}
const server = createServer();

try {
  const [fixture, host, pdf, mammoth, styles] = await Promise.all([
    readFile(join(workspace, "acceptance-fixture.txt"), "utf8"),
    readFile(join(workspace, "obsidian-fixture.txt"), "utf8"),
    readFile(join(project, "src/documents/acceptance-fixtures/fakePdf.txt"), "utf8"),
    readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8"),
    readFile(join(project, "styles.css"), "utf8"),
  ]);
  const adapters = {
    obsidian: host,
    pdfjs: pdf + "\nexport async function initPdfWorker() {}",
    mammoth,
    crypto: 'export function createHash(){return {update(){return this;},digest(){return "fb08-mobile-split";}};}',
    http: 'export function request(){throw new Error("Unexpected network request");}',
    https: 'export function request(){throw new Error("Unexpected network request");}',
  };
  const end = fixture.indexOf("\nfunction mindmapScale");
  assert.ok(end > 0, "Missing shared workspace fixture setup");
  const bundled = await build({
    stdin: { contents: fixture.slice(0, end).replaceAll("__PROJECT__", resolve(project)) + fixtureApi, resolveDir: project, loader: "ts" },
    bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
    plugins: [{name: "mobile-vertical-split-host", setup(builder) {
      builder.onResolve({filter:/^(?:obsidian|crypto|http|https|mammoth)$|\/pdfjs$/}, args => ({
        path: args.path.split("/").pop(), namespace: "mobile-split-fixture",
      }));
      builder.onLoad({filter:/.*/, namespace:"mobile-split-fixture"}, args => ({
        loader: "ts", contents: adapters[args.path],
      }));
    }}],
  });
  const assets = new Map([
    ["/", ["text/html", '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures,.test-item-view,.test-item-view>.view-content{margin:0;width:100%;height:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
    ["/styles.css", ["text/css", styles]],
    ["/fixture.js", ["text/javascript", bundled.outputFiles[0].contents]],
  ]);
  server.on("request", (request, response) => {
    const asset = assets.get(request.url);
    if (!asset) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": asset[0] }).end(asset[1]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", "about:blank");
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  await browser("wait", "--fn", "window.mobileSplit !== undefined");
  if (!isEgoBrowserBackend()) await connectFallbackTouch();

  for (const [width, height] of [[756, 851], [1280, 800], [1512, 949]]) {
    await viewport(width, height);
    for (const scenes of [false, true]) {
      const options = { scenes, state: scenes ? { auxiliary: "none" } : {} };
      await open(options);
      const layout = await measure();
      assertFrozenLayout(layout, frozen.get(`${width}/${scenes}`),
        `冻结几何变化 ${width}×${height} scenes=${scenes}`);
      console.log(JSON.stringify({ case: "frozen", scenes, ...layout }));
    }
  }
  for (const [width, height] of [[360, 800], [390, 844], [430, 932]]) {
    await viewport(width, height);
    for (const dark of [false, true]) {
      const options = { scenes: true, dark };
      await open(options);
      const initial = await measure();
      const entry = await assertTopDocumentEntry(`${width}×${height} dark=${dark}`);
      assert.deepEqual(initial.viewport, [width, height]);
      assert.ok(initial.isStackedVertically, "手机打开后未上下分屏");
      for (const pane of [initial.boxes.reader, initial.boxes.map]) {
        assert.ok(pane[2] >= width - 2 && pane[3] >= 220, `手机分屏尺寸不足 ${pane}`);
      }
      assert.ok(bottom(initial.boxes.reader) <= initial.boxes.map[1]);
      assert.ok(Math.abs(ratio(initial) - 0.5) < 0.01);
      assert.equal(initial.boxes.library, null);
      assert.equal(initial.boxes.auxiliary, null);
      assertClearance(initial);
      assert.ok(await evaluate('mobileSplit.point(".ms-workspace-follow-selection")'), "顶栏摘录落点被遮挡");
      assert.ok(await evaluate('mobileSplit.point(\'[aria-label^="文档："]\')'), "顶栏文档入口被裁切");
      assert.ok(initial.touchHeight >= 24);

      // 从细线上方 10px 起拖，命中透明热区。
      const start = { x: width - 24, y: Math.round(initial.boxes.splitter[1] + initial.boxes.splitter[3] / 2 - 10) };
      const splitterClass = "ms-workspace-splitter ms-workspace-splitter-main";
      assert.equal(await evaluate(`mobileSplit.hitClass(${JSON.stringify(start)})`), splitterClass);
      const delta = Math.round((initial.boxes.reader[3] + initial.boxes.map[3]) * 0.15);
      await touch("touchStart", start);
      for (const step of [0.25, 0.5, 0.75, 1]) await touch("touchMove", { ...start, y: start.y - Math.round(delta * step) });
      await touch("touchEnd");
      const starts = await evaluate("mobileSplit.touchStarts()");
      assert.deepEqual(starts, [{ type: "touch", trusted: true, target: splitterClass }]);
      const dragged = await measure();
      assert.ok(Math.abs(ratio(dragged) - 0.35) < 0.02, `拖动后的文档比例 ${ratio(dragged)}`);
      assertClearance(dragged);
      const mapScroll = await evaluate("mobileSplit.scrollMapToEnd()");
      assert.ok(mapScroll.reached && mapScroll.hitMap && mapScroll.viewportBottom < dragged.boxes.capsule[1]);

      await tap('[aria-label="仅文档"]');
      const readerOnly = await measure();
      assert.ok(readerOnly.boxes.reader && !readerOnly.boxes.map && readerOnly.boxes.reader[3] > dragged.boxes.reader[3]);
      assertClearance(readerOnly);
      await tap('[aria-label="仅脑图"]');
      const mapOnly = await measure();
      assert.ok(!mapOnly.boxes.reader && mapOnly.boxes.map && mapOnly.boxes.map[3] > dragged.boxes.map[3]);
      assertClearance(mapOnly);
      await tap('[aria-label="上下分屏"]');
      assert.equal((await measure()).isStackedVertically, true);
      await tap('[aria-label="上脑图下文档"]');
      const reversed = await measure();
      assert.ok(bottom(reversed.boxes.map) <= reversed.boxes.reader[1]);
      assertClearance(reversed);
      assert.ok(await evaluate('mobileSplit.point(".ms-workspace-follow-selection")'), "交换分屏后摘录落点被遮挡");
      const scroll = await evaluate("mobileSplit.scrollToEnd()");
      assert.ok(scroll.reached && bottom(scroll.last) <= scroll.viewportBottom && bottom(scroll.last) < reversed.boxes.capsule[1]);
      await tap(".ms-bottom-collapse");
      const collapsed = await measure();
      assert.equal(collapsed.boxes.tools, null);
      assertClearance(collapsed);
      await tap(".ms-bottom-collapse");

      const state = await evaluate("mobileSplit.persistedState()");
      await open({ ...options, state });
      const reopened = await measure();
      assert.ok(reopened.isStackedVertically && bottom(reopened.boxes.map) <= reopened.boxes.reader[1]);
      assert.ok(Math.abs(ratio(reopened) - ratio(dragged)) < 0.005);
      assertClearance(reopened);
      console.log(JSON.stringify({ case: "phone", dark, initial, entry, starts, dragged, mapScroll, readerOnly, mapOnly, reversed, scroll, collapsed, reopened }));
    }
  }
  await viewport(390, 844);
  const documentPath = "深度阅读与记忆巩固指南.html";
  const setLeftRibbon = width => evaluate(`mobileSplit.setLeftRibbon(${width}); true`);
  try {
    await setLeftRibbon(43);
    for (const dark of [false, true]) {
      await open({ scenes: true, dark, documentPath });
      const layout = await measure();
      assert.deepEqual(layout.viewport, [390, 844]);
      assert.deepEqual([layout.boxes.toolbar[0], layout.boxes.toolbar[2]], [43, 347]);
      assert.ok(layout.isStackedVertically && bottom(layout.boxes.reader) <= layout.boxes.map[1]);
      const entry = await assertTopDocumentEntry(`390×844 左功能区 43px dark=${dark}`);
      assert.equal(entry.workspaceWidth, 347);
      assert.equal(entry.documentTitle, documentPath);

      await tapPoint(entry.documentCenter.point);
      await browser("wait", "--fn", 'document.querySelector("#test-menu")?.textContent.includes("关闭文档视图")');
      const documentMenu = await evaluate('document.querySelector("#test-menu").textContent');
      // 合成宿主菜单由夹具关闭。
      await evaluate('document.querySelector("#test-menu").remove(); true');
      await tapPoint(entry.followCenter.point);
      await browser("wait", "--fn", 'document.querySelector("#test-menu")?.textContent.includes("摘录去向")');
      const followMenu = await evaluate('document.querySelector("#test-menu").textContent');
      await evaluate('document.querySelector("#test-menu").remove(); true');
      await measure();
      console.log(JSON.stringify({ case: "phone-left-ribbon", dark, layout, entry, documentMenu, followMenu }));
    }
  } finally {
    await setLeftRibbon(0);
  }
  await open({ state: { library: true, auxiliary: "review", placement: "right", ratio: 0.7 } });
  const drawersClosed = await measure();
  assert.ok(drawersClosed.isStackedVertically && Math.abs(ratio(drawersClosed) - 0.5) < 0.01);
  assert.ok(drawersClosed.boxes.library === null && drawersClosed.boxes.auxiliary === null);
  await tap('[aria-label="选择文档与笔记本"]');
  const libraryOpen = await measure();
  assert.ok(libraryOpen.boxes.library);
  assert.deepEqual(libraryOpen.boxes.reader, drawersClosed.boxes.reader);
  assert.deepEqual(libraryOpen.boxes.map, drawersClosed.boxes.map);
  await tapPoint({ x: 370, y: bottom(libraryOpen.boxes.map) - 12 });
  assert.equal((await measure()).boxes.library, null);
  await tap('[aria-label="卡片列表"]');
  const auxiliaryOpen = await measure();
  assert.ok(auxiliaryOpen.boxes.auxiliary && bottom(auxiliaryOpen.boxes.auxiliary) < auxiliaryOpen.boxes.capsule[1]);
  assert.deepEqual(auxiliaryOpen.boxes.reader, drawersClosed.boxes.reader);
  assert.deepEqual(auxiliaryOpen.boxes.map, drawersClosed.boxes.map);
  await tap('[aria-label="关闭卡片面板"]');
  assert.equal((await measure()).boxes.auxiliary, null);
  await viewport(1280, 800);
  const resized = await measure();
  assert.ok(!resized.isStackedVertically && resized.boxes.library && resized.boxes.auxiliary);
  assert.ok(resized.boxes.reader[0] > resized.boxes.map[0]);
  console.log(JSON.stringify({ case: "drawers", drawersClosed, libraryOpen, auxiliaryOpen, resized }));
  console.log("PASS 6 组手机浅暗触控验收，6 组平板与桌面冻结几何，1 组传统界面抽屉和跨断点恢复。");
  console.log("PASS 6 组全宽与 2 组左功能区首屏文档入口几何，左功能区浅暗双主题实际点击两个菜单。");
} finally {
  touchSocket?.close();
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
}
