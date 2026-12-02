/**
 * [INPUT]: HTML 与 PDF 批注控制器、默认色板、插件样式和 Obsidian 宿主样式。
 * [OUTPUT]: 截图对比度、旧样式对照、忆模式、PDF 参考层与缩放锁验收结果。
 * [POS]: 公开浏览器验收套件，覆盖正文和 PDF 在工作区及独立阅读器的高亮。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";
import { loadRealObsidianAppCss } from "./obsidian-app-css.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const session = `marginstudy-html-highlight-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
const evaluate = async (expression) => JSON.parse((await browser("eval", expression)).stdout);
const read = (path) => readFile(join(project, path), "utf8");
const themes = ["white", "sepia", "green", "gray", "dark"];
const fixture = `
import { HtmlAnnotationController } from "./src/word/htmlAnnot";
import { AnnotationController as PdfAnnotationController } from "./src/pdf/annotationLayer";
import { DEFAULT_SETTINGS } from "./src/types";

const glyph = "██";
const colors = [...DEFAULT_SETTINGS.colors, "#2453ac", "#f15b1f"];
const controllers = new Map();
const mount = document.querySelector("main");

async function addPaper(paper) {
  const standalone = paper === "standalone";
  const workspace = document.createElement("section");
  workspace.className = standalone ? "" : "ms-study-workspace";
  if (!standalone) workspace.dataset.readingTheme = paper;
  workspace.innerHTML = '<div class="ms-workspace-reader"><div class="ms-workspace-child-view"><div class="ms-reader-root"><div class="ms-scroll ms-word-scroll"><div class="ms-word-body markdown-rendered"></div></div></div></div></div>';
  const body = workspace.querySelector(".ms-word-body");
  const scroll = workspace.querySelector(".ms-word-scroll");
  const path = paper + ".html";
  const annotations = colors.map((color, index) => ({
    id: paper + "-" + index, docPath: path, docKind: "html", type: "highlight",
    rects: [], page: 0, range: { start: index * glyph.length, end: (index + 1) * glyph.length },
    color, text: glyph, createdAt: "2026-12-02",
  }));
  annotations.push({
    ...annotations[0], id: paper + "-reference", documentNotebookId: "reference",
    range: { start: colors.length * glyph.length, end: (colors.length + 1) * glyph.length },
  });
  const store = {
    getEffectiveSceneSettings: () => DEFAULT_SETTINGS,
    getDocMeta: () => ({
      documentNotebooks: [{ id: "reference", name: "参考" }], overlayDocumentNotebookId: "reference",
    }),
    loadAnnotations: async () => annotations,
    subscribeAnnotations: () => () => {},
  };
  const legacy = DEFAULT_SETTINGS.colors.map((color, index) =>
    '<span class="ms-hl ms-hl-highlight" data-sample="legacy-' + index +
    '" style="background:' + color + '">' + glyph + '</span>').join("");
  mount.append(workspace);
  const controller = new HtmlAnnotationController({ store }, {
    getBodyEl: () => body, getScrollContainer: () => scroll, getFilePath: () => path,
  });
  await controller.loadForDoc(path);
  controller.setHtml('<div>' + glyph.repeat(colors.length + 1) + legacy + '</div>');
  controllers.set(paper, controller);
  for (const [index, color] of colors.entries()) {
    const span = body.querySelector('[data-ann-id="' + paper + "-" + index + '"]');
    span.dataset.sample = (index < DEFAULT_SETTINGS.colors.length ? "default-" : "custom-") + index;
    span.dataset.color = color;
  }
}

const params = new URLSearchParams(location.search);
async function addPdfPaper(paper) {
  const workspace = document.createElement("section");
  if (paper !== "standalone") {
    workspace.className = "ms-study-workspace";
    workspace.dataset.readingTheme = paper;
  }
  workspace.innerHTML = '<div class="ms-workspace-child-view"><div class="ms-reader-root ms-reader-pdf"><div class="ms-scroll"><div class="ms-page"><canvas class="ms-page-canvas" width="960" height="56"></canvas><div class="ms-ann-layer"></div></div></div></div></div>';
  const scroll = workspace.querySelector(".ms-scroll");
  const wrapper = workspace.querySelector(".ms-page");
  const annLayer = workspace.querySelector(".ms-ann-layer");
  const canvas = workspace.querySelector("canvas");
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "rgb(32, 41, 58)";
  const path = paper + ".pdf";
  const annotations = [...colors, colors[0]].map((color, index) => {
    const x = 24 + index * 104;
    // 实色墨迹与留白采样点均远离边缘，避免缩放锁改变亚像素覆盖。
    context.fillRect(x + 12, 20, 24, 16);
    return {
      id: String(index), docPath: path, docKind: "pdf", type: "highlight", color,
      text: glyph, rects: [{ x, y: 12, w: 80, h: 32 }], page: 1, createdAt: "2026-12-02",
      documentNotebookId: index === colors.length ? "reference" : "default",
    };
  });
  const store = {
    settings: { ...DEFAULT_SETTINGS, hideMarginNumbers: true },
    getEffectiveSceneSettings: () => DEFAULT_SETTINGS,
    getDocMeta: () => ({
      documentNotebooks: [{ id: "reference", name: "参考" }], overlayDocumentNotebookId: "reference",
    }),
    loadAnnotations: async () => annotations,
    subscribeAnnotations: () => () => {},
  };
  const reader = {
    getDoc: () => null,
    getPageRecord: () => ({ wrapper, annLayer, canvas, renderedScale: 1 }),
    getScale: () => 1,
    getScrollContainer: () => scroll,
    projectRect: (_page, { x, y, w, h }) => ({ left: x, top: y, width: w, height: h }),
  };
  mount.append(workspace);
  const controller = new PdfAnnotationController({ store }, reader);
  await controller.loadForDoc(path);
  controller.renderPage(1);
}

const host = params.get("host");
document.body.className = host === "dark" ? "theme-dark ms-theme-dark" : "theme-light";
window.fixtureReady = (async () => {
  if (params.has("red")) {
    mount.id = "red";
    mount.innerHTML = '<div class="ms-word-body" data-reading-theme="reported"><span class="ms-hl ms-hl-highlight" data-sample="old" style="background:#ffe082">██</span></div>';
  } else if (params.has("pdf")) {
    mount.className = "pdf-fixture";
    for (const paper of ${JSON.stringify([...themes, "standalone"])}) await addPdfPaper(paper);
  } else {
    for (const paper of ${JSON.stringify([...themes, "standalone"])}) await addPaper(paper);
  }
  await document.fonts.ready;
  return true;
})();
window.recall = (blur) => {
  const controller = controllers.get("gray");
  controller.setRecallSetting("blurExcerpts", blur);
  controller.setRecallMode(true);
};
`;

const styles = `
html, body { margin: 0; overflow: hidden; }
main .ms-study-workspace { display: block; height: auto; }
main .ms-word-scroll { padding: 0; overflow: visible; }
main .ms-word-body.markdown-rendered, main#red .ms-word-body {
  box-sizing: border-box; width: 100%; max-width: none; min-height: 0;
  margin: 0; padding: 4px 16px; border: 0; border-radius: 0;
  font: 24px/32px monospace;
}
main [data-sample] { display: inline-block; margin-right: 6px; padding: 0 14px 0 4px; }
.pdf-fixture .ms-scroll { padding: 0; overflow: visible; }
.pdf-fixture .ms-ann-layer { inset: 0; }
/* 冻结规划报告记录的旧 DOM、规则与纸面色。 */
#red .ms-hl-highlight { background-image: none !important; color: inherit; opacity: .38; mix-blend-mode: multiply; }
body.theme-light #red .ms-word-body { background: #f9f9f9; color: #161616; }
body.theme-dark #red .ms-word-body { background: #1e2128; color: #e7e9ed; }
`;

const page = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/plugin.css">
<style>${styles}</style><main></main><script src="/fixture.js"></script>`;

async function measure(pdf = false) {
  const image = new Image();
  image.src = `/capture.png?${Date.now()}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const scale = image.width / innerWidth;
  const pixel = (x, y) => [...context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data].slice(0, 3);
  const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
  if (pdf) {
    return [...document.querySelectorAll(".ms-ann-highlight")].map((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const mid = (top + bottom) / 2;
      const paperPixel = pixel(element.closest(".ms-page").getBoundingClientRect().left + 5, mid);
      const ink = pixel(left + 24, mid);
      const fill = pixel(right - 12, mid);
      const { opacity, mixBlendMode } = getComputedStyle(element);
      return {
        paper: element.closest("[data-reading-theme]")?.dataset.readingTheme ?? "standalone",
        index: Number(element.dataset.annId),
        reference: element.classList.contains("ms-document-notebook-reference"),
        opacity, mixBlendMode, ink, fill, paperPixel, distance: distance(fill, paperPixel),
      };
    });
  }
  return [...document.querySelectorAll("[data-sample]")].map((span) => {
    const { left, right, top, bottom } = span.getBoundingClientRect();
    if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) {
      throw new Error(`采样点超出视口 ${span.dataset.sample}`);
    }
    const paper = span.closest(".ms-word-body");
    const paperPixel = pixel(paper.getBoundingClientRect().left + 5, (top + bottom) / 2);
    const fill = pixel(right - 7, (top + bottom) / 2);
    // 实心字形提供足量实色像素。取距底色最远的像素以排除抗锯齿边缘。
    let ink = fill;
    for (let y = top + 4; y < bottom - 4; y += 1) {
      for (let x = left + 5; x < right - 15; x += 1) {
        const sample = pixel(x, y);
        if (distance(sample, fill) > distance(ink, fill)) ink = sample;
      }
    }
    const { opacity, mixBlendMode } = getComputedStyle(span);
    return {
      paper: span.closest("[data-reading-theme]")?.dataset.readingTheme ?? "standalone",
      sample: span.dataset.sample, color: span.dataset.color,
      opacity, mixBlendMode, ink, fill, paperPixel, distance: distance(fill, paperPixel),
    };
  });
}

function readRecall() {
  const span = document.querySelector('[data-ann-id="gray-0"]');
  const style = getComputedStyle(span);
  const reference = document.querySelector('[data-ann-id="gray-reference"]');
  return {
    occluded: span.classList.contains("is-occluded"),
    revealed: span.classList.contains("is-revealed"),
    color: style.color, background: style.backgroundColor, image: style.backgroundImage,
    filter: style.filter, userSelect: style.userSelect,
    reference: {
      display: getComputedStyle(reference).display, opacity: getComputedStyle(reference).opacity,
      color: getComputedStyle(reference.firstElementChild).backgroundColor,
    },
  };
}

function luminance(rgb) {
  const weights = [0.2126, 0.7152, 0.0722];
  return rgb.reduce((sum, channel, index) => {
    const srgb = channel / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * weights[index];
  }, 0);
}

function contrast(a, b) {
  const luma = [luminance(a), luminance(b)].sort((first, second) => second - first);
  return (luma[0] + 0.05) / (luma[1] + 0.05);
}

async function checkPdf(open, capture) {
  const activeRows = [];
  const referenceRows = [];
  const zoomRows = [];
  for (const host of ["light", "dark"]) {
    await open(host, false, true);
    const samples = await capture(true);
    for (const paper of ["dark", "gray", "white", "sepia", "green", "standalone"]) {
      const onPaper = samples.filter((sample) => sample.paper === paper);
      const active = onPaper.filter((sample) => !sample.reference);
      const references = onPaper.filter((sample) => sample.reference);
      assert.deepEqual(active.map(({ index }) => index), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.equal(references.length, 1, `${host}/${paper} 参考高亮数`);
      for (const row of active) {
        assert.ok(row.opacity === "1" && row.mixBlendMode === "normal" && row.contrast >= 4.5 && row.distance >= 20,
          `${host}/${paper} PDF 活跃高亮不达标 ${JSON.stringify(row)}`);
        activeRows.push({ host, ...row });
      }
      assert.equal(new Set(active.map(({ fill }) => fill.join(","))).size, active.length,
        `${host}/${paper} PDF 高亮底色必须可区分`);
      const [reference] = references;
      assert.ok(reference.opacity === "0.35" && reference.contrast >= 4.5 && reference.distance < active[0].distance,
        `${host}/${paper} PDF 参考高亮不达标 ${JSON.stringify(reference)}`);
      referenceRows.push({ host, ...reference });
    }
    if (host !== "dark") continue;
    const lockLayers = (locked) => {
      for (const layer of document.querySelectorAll(".ms-study-workspace .ms-ann-layer")) {
        layer.style.transformOrigin = locked ? "0 0" : "";
        layer.style.transform = locked ? "scale(1.001, 1.001)" : "";
      }
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    };
    await evaluate(`(${lockLayers})(true)`);
    const locked = await capture(true);
    await evaluate(`(${lockLayers})(false)`);
    const unlocked = await capture(true);
    for (const paper of themes) {
      let maxChannelDelta = 0;
      for (const [index, before] of samples.entries()) {
        if (before.paper !== paper) continue;
        for (const after of [locked[index], unlocked[index]]) {
          assert.equal(after.paper, before.paper);
          assert.equal(after.index, before.index);
          for (const field of ["ink", "fill"]) {
            maxChannelDelta = Math.max(maxChannelDelta,
              ...before[field].map((channel, i) => Math.abs(channel - after[field][i])));
          }
        }
      }
      assert.ok(maxChannelDelta <= 1, `${paper} PDF 缩放锁像素差 ${maxChannelDelta}`);
      zoomRows.push({ paper, maxChannelDelta });
    }
  }
  assert.equal(activeRows.length, 96);
  assert.equal(referenceRows.length, 12);
  assert.equal(zoomRows.length, 5);
  console.log(JSON.stringify({ mode: "pdf", activeRows, referenceRows, zoomRows }));
  console.log("PASS 96/96 PDF 活跃高亮，12/12 PDF 参考高亮，5/5 PDF 缩放锁");
}

const hostCss = await loadRealObsidianAppCss();
if (!hostCss.appCssReal) console.log("SKIP 真实 Obsidian app.css 缺失，使用公开宿主样式");
console.log(`Obsidian app.css: real=${hostCss.appCssReal} bytes=${hostCss.appCssBytes}`);
const pluginCss = (await Promise.all(["base", "reader", "workspace"].map((name) =>
  read(`src/styles/styles-${name}.css`)))).join("\n");
const bundle = await build({
  stdin: { contents: fixture, resolveDir: project, loader: "ts" },
  bundle: true, write: false, platform: "browser",
  plugins: [{
    name: "obsidian-test-adapter",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "test-adapter" }));
      builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: "network", namespace: "test-adapter" }));
      builder.onLoad({ filter: /^network$/, namespace: "test-adapter" }, () => ({
        contents: 'export function request() { throw new Error("验收夹具禁用外部请求"); }',
      }));
      builder.onLoad({ filter: /.*/, namespace: "test-adapter" }, async () => ({
        contents: await read("src/documents/acceptance-fixtures/obsidian.txt"), loader: "ts",
      }));
    },
  }],
});

const temporaryRoot = join(project, ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "html-highlight-"));
const screenshot = join(temporary, "capture.png");
const resources = new Map([
  ["/", ["text/html", page]],
  ["/app.css", ["text/css", hostCss.css]],
  ["/plugin.css", ["text/css", pluginCss]],
  ["/fixture.js", ["text/javascript", bundle.outputFiles[0].text]],
]);
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const resource = resources.get(path);
  if (resource) {
    response.writeHead(200, { "content-type": resource[0] }).end(resource[1]);
  } else if (path === "/capture.png") {
    response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(await readFile(screenshot));
  } else response.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const open = async (host, red = false, pdf = false) => {
    await browser("open", `${origin}/?host=${host}${red ? "&red" : ""}${pdf ? "&pdf" : ""}`);
    assert.equal(await evaluate("window.fixtureReady"), true);
  };
  const capture = async (pdf = false) => {
    await browser("screenshot", screenshot);
    const samples = await evaluate(`(${measure})(${pdf})`);
    return samples.map((sample) => ({ ...sample, contrast: contrast(sample.ink, sample.fill) }));
  };
  await browser("set", "viewport", "1080", "640");
  const failures = [];
  const rows = [];
  const recall = [];
  for (const [host, oldContrast] of [["light", 2.18], ["dark", 1.01]]) {
    await open(host, true);
    const [old] = await capture();
    console.log(JSON.stringify({ host, mode: "red", ...old }));
    assert.equal(old.opacity, "0.38");
    assert.equal(old.mixBlendMode, "multiply");
    assert.ok(Math.abs(old.contrast - oldContrast) <= 0.08 && old.contrast < 4.5,
      `旧样式 ${host} 对比度 ${old.contrast}，预期约 ${oldContrast}`);

    await open(host);
    const samples = await capture();
    for (const sample of samples) {
      const row = { host, ...sample };
      rows.push(row);
      if (row.opacity !== "1" || row.mixBlendMode !== "normal" || row.contrast < 4.5 || row.distance < 20) failures.push(row);
    }
    const paperPixels = new Set();
    for (const paper of [...themes, "standalone"]) {
      const onPaper = samples.filter((sample) => sample.paper === paper);
      const current = onPaper.filter((sample) => !sample.sample.startsWith("legacy-"));
      assert.equal(current.length, 8, `${host}/${paper} 当前渲染的色板数量`);
      assert.equal(new Set(current.map(({ fill }) => fill.join(","))).size, current.length,
        `${host}/${paper} 每个色板颜色应产生不同的底色`);
      for (const legacy of onPaper.filter((sample) => sample.sample.startsWith("legacy-"))) {
        const modern = current.find((sample) => sample.sample === legacy.sample.replace("legacy-", "default-"));
        // 渐变与纯色底在 Chromium 合成时存在至多一档通道量化差异。
        assert.ok(legacy.fill.every((channel, index) => Math.abs(channel - modern.fill[index]) <= 1),
          `${host}/${paper} 旧内联背景应与当前渲染一致`);
      }
      if (themes.includes(paper)) paperPixels.add(current[0].paperPixel.join(","));
    }
    assert.equal(paperPixels.size, themes.length, `${host} 的五种纸面必须使用不同底色`);
    const before = await evaluate(`(${readRecall})()`);
    for (const blur of [false, true]) {
      await evaluate(`window.recall(${blur}); null`);
      const hidden = await evaluate(`(${readRecall})()`);
      await browser("click", '[data-ann-id="gray-0"]');
      const shown = await evaluate(`(${readRecall})()`);
      recall.push({ host, blur, before, hidden, shown });
      assert.equal(hidden.occluded, true);
      assert.equal(hidden.revealed, false);
      assert.equal(hidden.reference.display, "none");
      assert.equal(hidden.userSelect, "none");
      assert.equal(hidden.image, "none");
      assert.equal(hidden.background, blur ? "rgba(0, 0, 0, 0)" : "rgb(65, 65, 65)");
      assert.equal(blur ? hidden.filter : hidden.color, blur ? "blur(4px)" : "rgba(0, 0, 0, 0)");
      assert.equal(shown.revealed, true);
      assert.equal(shown.color, before.color);
      assert.equal(shown.background, before.background);
      assert.equal(shown.image, before.image);
      assert.equal(shown.userSelect, before.userSelect);
      assert.equal(before.reference.opacity, "0.35");
      assert.equal(before.reference.color, "rgb(255, 213, 79)");
    }
  }
  const defaults = rows.filter((row) => themes.includes(row.paper) && row.sample.startsWith("default-"));
  assert.equal(defaults.length, 60);
  assert.equal(rows.length, 168);
  console.log(JSON.stringify({ mode: "green", rows, recall }));
  assert.equal(failures.length, 0,
    `高亮透明度、混合模式、文字对比度或底色辨识度不达标。首项 ${JSON.stringify(failures[0])}`);
  console.log(`PASS ${rows.length}/${rows.length} 高亮组合，${recall.length}/4 忆模式，2/2 旧样式对照`);
  await checkPdf(open, capture);
} finally {
  await browser("close").catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
