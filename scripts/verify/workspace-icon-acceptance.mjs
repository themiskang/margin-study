/**
 * [INPUT]: 依赖插件启动入口、合成 Obsidian 宿主和公开验收浏览器。
 * [OUTPUT]: 核对工作区图标注册顺序、重复加载、五处入口和 16 px SVG。
 * [POS]: 在浏览器中执行插件启动与菜单回调。以宿主的 100 × 100 坐标系渲染注册内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const obsidian = await readFile(new URL("src/workspace/obsidian-fixture.txt", root), "utf8");
const source = `
import MarginStudyPlugin from "./src/main";
import { TFile, registeredIcons } from "obsidian";

const iconId = "marginstudy-workspace";
const file = new TFile("验收笔记.md");
function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadPlugin() {
  const actions = new Map();
  const events = new Map();
  const ribbon = new Map();
  const leaf = { view: {
    file,
    getViewType: () => "markdown",
    addAction(icon, title) {
      actions.set(title, icon);
      return document.createElement("button");
    },
  } };
  const app = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file], on: () => ({ off() {} }),
      getAbstractFileByPath: path => path === file.path ? file : null,
      adapter: { exists: async () => false },
    },
    workspace: {
      activeLeaf: leaf, onLayoutReady() {}, iterateAllLeaves: cb => cb(leaf),
      on(name, callback) { events.set(name, callback); return { off() {} }; },
    },
  };
  leaf.app = app;
  const plugin = new MarginStudyPlugin(app);
  const registerView = plugin.registerView.bind(plugin);
  plugin.registerView = (type, factory) => {
    check(registeredIcons.has(iconId), "视图注册早于图标注册");
    registerView(type, factory);
  };
  plugin.addRibbonIcon = (icon, title) => {
    check(registeredIcons.has(iconId), "Ribbon 注册早于图标注册");
    ribbon.set(title, icon);
  };
  await plugin.onload();

  function menuIcon(event, title, ...args) {
    const items = new Map();
    const menu = { addItem(callback) {
      const item = {
        setTitle(value) { this.title = value; return this; },
        setIcon(value) { this.icon = value; return this; },
        onClick() { return this; },
      };
      callback(item);
      items.set(item.title, item.icon);
    } };
    events.get(event)(menu, ...args);
    return items.get(title);
  }

  try {
    events.get("layout-change")();
    const viewIcon = type => plugin.views.get(type)(leaf).getIcon();
    const entries = {
      ribbon: ribbon.get("MarginStudy 学习工作区"),
      tab: viewIcon("margin-study-workspace"),
      markdownHeader: actions.get("在学习工作区中打开"),
      editorMenu: menuIcon("editor-menu", "在学习工作区中打开", { getSelection: () => "选区" }, { file }),
      fileMenu: menuIcon("file-menu", "在 MarginStudy 中打开", file),
    };
    for (const [entry, icon] of Object.entries(entries)) {
      check(icon === iconId, entry + " 图标错误: " + icon);
    }
    check(viewIcon("margin-study-reader") === "book-open", "PDF 阅读器图标变化");
    check(viewIcon("margin-study-word") === "file-text", "Word 阅读器图标变化");
    check(viewIcon("margin-study-document") === "book-open", "文档阅读器图标变化");
    return entries;
  } finally {
    plugin.onunload();
  }
}

async function verifySvg(content) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = content;
  const [group] = svg.children;
  check(svg.children.length === 1 && group.localName === "g", "SVG 必须有一个图形组");
  const attributes = {
    fill: "none", stroke: "currentColor", "stroke-width": "7.5",
    "stroke-linecap": "round", "stroke-linejoin": "round",
  };
  check(group.attributes.length === Object.keys(attributes).length, "图形组含多余属性");
  for (const [name, value] of Object.entries(attributes)) {
    check(group.getAttribute(name) === value, "SVG 图形组属性错误: " + name);
  }
  const cards = [...group.querySelectorAll("rect")];
  const branches = [...group.querySelectorAll("path")];
  check(group.querySelectorAll("*").length === 5 && cards.length === 3 && branches.length === 2,
    "SVG 应只含三张卡片和两条分支");
  check(cards.every(card => card.attributes.length === 5 &&
    ["x", "y", "width", "height", "rx"].every(name => Number(card.getAttribute(name)) > 0)),
    "卡片应为无附加属性的圆角矩形");
  check(branches.every(path => path.attributes.length === 1 && /^M[\\d. ]+C[\\d. ]+$/.test(path.getAttribute("d"))),
    "分支应为无附加属性的三次贝塞尔曲线");

  const host = document.querySelector("#fixtures");
  host.append(svg);
  for (const color of ["rgb(32, 32, 32)", "rgb(224, 224, 224)"]) {
    host.style.color = color;
    check(getComputedStyle(cards[0]).stroke === color, "SVG 未继承宿主颜色");
  }
  const { x, y, width, height } = group.getBBox();
  const radius = Number(attributes["stroke-width"]) / 2;
  const bounds = [x - radius, y - radius, x + width + radius, y + height + radius];
  check(bounds.every(value => value >= 6 && value <= 94), "SVG 描边超出安全坐标");

  const image = new Image();
  image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const alpha = (x, y) => context.getImageData(x, y, 1, 1).data[3];
  const centersClear = cards.every(card => {
    const box = card.getBBox();
    return alpha(Math.floor((box.x + box.width / 2) * .16), Math.floor((box.y + box.height / 2) * .16)) === 0;
  });
  check(centersClear && alpha(8, 8) === 0, "16 px 图标的卡片或分支间隙粘连");
  check([4, 5, 6].some(y => alpha(8, y) > 128) && [9, 10, 11].some(y => alpha(8, y) > 128),
    "16 px 图标缺少清晰的上下分支");
  return bounds;
}

async function verify() {
  const entries = await loadPlugin();
  const content = registeredIcons.get(iconId);
  check(typeof content === "string", "SVG 未注册");
  await loadPlugin();
  check(registeredIcons.size === 1 && registeredIcons.get(iconId) === content, "重复启动改变了图标注册结果");
  return { entries, reload: "PASS", size: 16, bounds: await verifySvg(content) };
}
verify().then(result => { window.iconReport = { result }; })
  .catch(error => { window.iconReport = { error: error.stack }; });
`;

const modules = new Map([
  ["obsidian", obsidian],
  ["pdfjs", "export function registerPdfWorkerApp() {} export function loadPdf() { throw new Error('Unexpected PDF load'); } export const pdfjsLib = {};"],
  ["node-builtins", "export const createHash = undefined, randomBytes = undefined, request = undefined, createServer = undefined;"],
]);
const { outputFiles: [bundle] } = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(root) },
  bundle: true, format: "esm", platform: "browser", target: "chrome120", write: false,
  plugins: [{
    name: "workspace-icon-host",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
      builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: "pdfjs", namespace: "fixture" }));
      builder.onResolve({ filter: /^(crypto|http|https)$/ }, () => ({ path: "node-builtins", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
        contents: modules.get(path), loader: "ts", resolveDir: fileURLToPath(root),
      }));
    },
  }],
});

const server = createServer((request, response) => {
  if (request.url === "/fixture.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.text);
  } else if (request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html" })
      .end('<!doctype html><meta charset="utf-8"><main id="fixtures"></main><script type="module" src="/fixture.js"></script>');
  } else {
    response.writeHead(404).end();
  }
});
const browser = (...args) => runBrowser(`marginstudy-workspace-icon-${process.pid}`, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  await browser("wait", "--fn", "Boolean(window.iconReport)");
  const { result, error } = JSON.parse((await browser("eval", "window.iconReport")).stdout);
  assert.equal(error, undefined, error);
  console.log("PASS BILI2-03 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
