/**
 * [INPUT]: ReaderView、WordReaderView、DocumentReaderView、生产样式、PDF Worker 与公开浏览器夹具。
 * [OUTPUT]: 输出独立 PDF 批注、目录开关逐帧对比度与工具栏几何断言，以及独立 Word 和文档阅读器的双主题几何与工作区隐藏断言。
 * [POS]: 通过阅读器公开交互验证 FB-07 和 REL-FIX-07。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const tempRoot = join(project, ".tmp");
await mkdir(tempRoot, { recursive: true });
const temp = await mkdtemp(join(tempRoot, "standalone-pdf-"));
const session = `marginstudy-standalone-pdf-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
const evaluate = async (script) => JSON.parse((await browser("eval", script)).stdout);
const waitFor = (script) => browser("wait", "--fn", script);
const click = (selector) => browser("click", selector);
const button = (name) => browser("find", "role", "button", "click", "--name", name, "--exact");

const source = `
import { TFile } from "obsidian";
import { ReaderView } from "../../src/pdf/readerView";
import { WordReaderView } from "../../src/word/wordReader";
import { DocumentReaderView } from "../../src/documents/documentReader";
import { registerPdfWorkerApp } from "../../src/pdf/pdfjs";
import { Store } from "../../src/model/store";
import { fixtureDocx } from "../../scripts/verify/docx-fixture.mjs";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const html = "<h1>标题</h1><p>正文示例</p>";
const docxPath = "学案.docx";
const htmlPath = "示例.html";
const files = new Map(["chapters.pdf", "plain.pdf", docxPath, htmlPath].map(path => [path, new TFile(path)]));
const sidecars = new Map<string, string>();
let disk = {};
let reader: ReaderView | undefined;
let documentReader: WordReaderView | DocumentReaderView | undefined;
let store: Store;
const app: any = {
  vault: {
    configDir: ".obsidian",
    getFiles: () => [...files.values()],
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    read: async () => html,
    readBinary: async (file: TFile) => file.path === docxPath
      ? fixtureDocx(html).buffer
      : (await fetch("/" + file.path)).arrayBuffer(),
    on: () => ({ off() {} }),
    adapter: {
      exists: async (path: string) => sidecars.has(path),
      read: async (path: string) => path.endsWith("/pdf.worker.js") ? (await fetch("/pdf.worker.js")).text() : sidecars.get(path),
      write: async (path: string, data: string) => { sidecars.set(path, data); },
      mkdir: async () => {},
      remove: async (path: string) => { sidecars.delete(path); },
      rename: async (from: string, to: string) => { sidecars.set(to, sidecars.get(from)!); sidecars.delete(from); },
    },
  },
  workspace: { requestSaveLayout() {} },
};
registerPdfWorkerApp(app);

async function close() {
  const current = reader ?? documentReader;
  if (!current) return;
  await current.onClose();
  current.unload();
  current.containerEl.remove();
  await store.flush();
  reader = undefined;
  documentReader = undefined;
}
async function readerContext() {
  await close();
  store = new Store({ app, loadData: async () => structuredClone(disk), saveData: async (value: object) => { disk = structuredClone(value); } } as any);
  await store.load();
  store.setEffectiveSceneSettings({ excerptPopup: false, autoCardOnHighlight: false });
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
  return { leaf: { app, updateHeader() {} } as any, plugin };
}
async function open(path: string, workspaceChrome = false) {
  const { leaf, plugin } = await readerContext();
  reader = new ReaderView(leaf, plugin);
  reader.setWorkspaceChrome(workspaceChrome);
  reader.load();
  await reader.onOpen();
  await reader.onLoadFile(files.get(path)!);
  if (!reader.getDoc()) throw new Error("Fixture PDF did not load");
  return true;
}
async function openReader(kind: "word" | "html", workspaceChrome = false) {
  const { leaf, plugin } = await readerContext();
  documentReader = kind === "word" ? new WordReaderView(leaf, plugin) : new DocumentReaderView(leaf, plugin);
  documentReader.setWorkspaceChrome(workspaceChrome);
  documentReader.load();
  await documentReader.onOpen();
  await documentReader.onLoadFile(files.get(kind === "word" ? docxPath : htmlPath)!);
  if (documentReader.getBodyEl().querySelector("h1")?.textContent !== "标题") {
    throw new Error("Fixture document did not load: " + kind);
  }
  return true;
}
Object.assign(window, { fixture: {
  open,
  openReader,
  switchFile: async (path: string) => { await reader!.onLoadFile(files.get(path)!); return true; },
  workspace: (value: boolean) => reader!.setWorkspaceChrome(value),
  close,
  annotations: (path: string) => store.loadAnnotations(path),
} });
`;

async function createPdf(withOutline) {
  const pdf = await PDFDocument.create();
  const pages = ["Select this PDF passage", "Chapter two starts here", "Third page for navigation"].map(text => {
    const page = pdf.addPage([595, 842]);
    page.drawText(text, { x: 52, y: 770, size: 18 });
    return page;
  });
  if (withOutline) {
    const { context } = pdf;
    const root = context.nextRef();
    const first = context.nextRef();
    const child = context.nextRef();
    const second = context.nextRef();
    const entry = (title, page, next) => context.obj({
      Title: PDFHexString.fromText(title),
      Dest: [pages[page - 1].ref, "Fit"],
      ...next,
    });
    context.assign(first, entry("第 1 章", 1, { Parent: root, Next: second, First: child, Last: child, Count: 1 }));
    context.assign(child, entry("第 1.1 节", 1, { Parent: first }));
    context.assign(second, entry("第 2 章", 2, { Parent: root, Prev: first }));
    context.assign(root, context.obj({ Type: "Outlines", First: first, Last: second, Count: 3 }));
    pdf.catalog.set(PDFName.of("Outlines"), root);
  }
  return pdf.save();
}

const results = [];
async function check(name, run) {
  try { results.push({ name, passed: true, measurements: await run() }); }
  catch (error) { results.push({ name, passed: false, error: String(error) }); }
  finally { await evaluate("fixture.close().then(() => true)"); }
}

const files = {
  "/": ["index.html", "text/html"],
  "/fixture.js": ["fixture.js", "text/javascript"],
  "/styles.css": ["../../styles.css", "text/css"],
  "/pdf.worker.js": ["../../pdf.worker.js", "text/javascript"],
  "/chapters.pdf": ["chapters.pdf", "application/pdf"],
  "/plain.pdf": ["plain.pdf", "application/pdf"],
};
const server = createServer(async (request, response) => {
  if (!Object.hasOwn(files, request.url)) { response.writeHead(404).end(); return; }
  const [path, type] = files[request.url];
  try {
    const bytes = await readFile(join(temp, path));
    response.writeHead(200, { "content-type": type }).end(bytes);
  } catch {
    response.writeHead(500).end();
  }
});

const highlight = '.ms-ann-highlight[data-ann-id]';
const noteText = "保存到 PDF 高亮的批注";
const toc = 'nav[aria-label="文档目录"]';
const tocButton = 'button[aria-label="目录"]';
const open = (path = "chapters.pdf", workspaceChrome = false) => evaluate(`fixture.open(${JSON.stringify(path)}, ${workspaceChrome})`);
const visible = (selector) => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`);

function measureDocumentToolbar() {
  const toolbar = document.querySelector(".ms-reader-root > .ms-toolbar");
  const nodes = [...toolbar.querySelectorAll("button, input, select, .ms-tb-hint")]
    .filter(node => node.checkVisibility());
  const control = node => {
    const box = node.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(node);
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      label: node.getAttribute("aria-label") || node.title || node.textContent.trim(),
      box: box.toJSON(),
      caption: node.textContent.trim() ? range.getBoundingClientRect().toJSON() : null,
      scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      hit: node.contains(hit),
    };
  };
  const controls = nodes.map(control);
  const intersection = (a, b) => a && b
    ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
    : 0;
  const select = selector => controls[nodes.indexOf(toolbar.querySelector(selector))];
  const assistive = select('button[aria-label="辅助识别摘录"]');
  const hint = select(".ms-tb-hint");
  const lasso = select(".ms-tb-lasso");
  const overlaps = [];
  for (const [index, first] of controls.entries()) {
    for (const second of controls.slice(index + 1)) {
      const box = intersection(first.box, second.box);
      const text = intersection(first.caption, second.caption);
      if (box || text) overlaps.push({ first: first.label, second: second.label, box, text });
    }
  }
  return {
    width: innerWidth, height: innerHeight, toolbar: toolbar.getBoundingClientRect().toJSON(),
    scrollWidth: toolbar.scrollWidth, clientWidth: toolbar.clientWidth,
    assistive, hint, lasso, controls, overlaps,
    hintOverlap: intersection(assistive?.box, hint?.caption),
    lassoOverlap: intersection(assistive?.caption, lasso?.box),
  };
}

function captureTocContrast(selector) {
  const button = document.querySelector(selector);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
  const paint = color => {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
  };
  const luminance = () => {
    const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const pixels = color => {
    context.clearRect(0, 0, 1, 1);
    paint(color);
    return context.getImageData(0, 0, 1, 1).data.join(",");
  };

  window.tocContrast = null;
  button.addEventListener("click", event => {
    const start = performance.now();
    const frames = [];
    const sample = () => {
      const elapsed = performance.now() - start;
      const style = getComputedStyle(button);
      const backgrounds = [];
      for (let node = button; node; node = node.parentElement) {
        backgrounds.unshift(getComputedStyle(node).backgroundColor);
      }
      paint(getComputedStyle(document.body).getPropertyValue("--background-primary").trim());
      backgrounds.forEach(paint);
      const background = luminance();
      paint(style.color);
      const foreground = luminance();
      frames.push({
        elapsed, expanded: button.getAttribute("aria-expanded") === "true", hovered: button.matches(":hover"),
        ratio: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05),
      });
      if (elapsed < 340) {
        requestAnimationFrame(sample);
      } else {
        window.tocContrast = {
          trusted: event.isTrusted,
          transition: style.transitionProperty,
          accentBorder: pixels(style.borderTopColor) === pixels(style.getPropertyValue("--ms-accent-ink").trim()),
          frames,
        };
      }
    };
    sample();
  }, { once: true });
  return true;
}

try {
  await Promise.all([
    writeFile(join(temp, "chapters.pdf"), await createPdf(true)),
    writeFile(join(temp, "plain.pdf"), await createPdf(false)),
    writeFile(join(temp, "obsidian.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt"))),
    writeFile(join(temp, "fixture.ts"), source),
    writeFile(join(temp, "index.html"), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
      <style>
        body{margin:0}
        /* Obsidian 1.15.1 默认桌面主题 */
        body.theme-light{--background-primary:#fff;--background-secondary:#f6f6f6;--background-modifier-hover:rgba(0,0,0,.067);--text-normal:#222}
        body.theme-dark{--background-primary:#1c1c1c;--background-secondary:#282828;--background-modifier-hover:rgba(255,255,255,.067);--text-normal:#dadada}
        .test-item-view{height:100dvh;display:flex;flex-direction:column}
        .test-item-view > .view-content{flex:1;min-height:0}
      </style>
      <body class="theme-light"><main id="fixtures"></main><script src="/fixture.js"></script>`),
  ]);
  await build({
    entryPoints: [join(temp, "fixture.ts")],
    bundle: true,
    platform: "browser",
    target: "chrome120",
    outfile: join(temp, "fixture.js"),
    alias: { obsidian: join(temp, "obsidian.ts") },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", "about:blank");
  await browser("set", "viewport", "1440", "900");
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await waitFor("typeof window.fixture?.open === 'function'");

  await check("普通 PDF 高亮的批注提示与冷重开", async () => {
    await open();
    await waitFor('Boolean(document.querySelector(\'[data-page="1"] .ms-text-layer span\')?.textContent)');
    const selected = await evaluate(`(() => {
      const text = document.querySelector('[data-page="1"] .ms-text-layer span');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    assert.equal(selected, "Select this PDF passage");
    await waitFor('!!document.querySelector(\'[data-action-id="highlight"]\')');
    await click('[data-action-id="highlight"]');
    assert.equal(await visible(highlight), true);
    await click(highlight);
    await button("加批注");
    await browser("fill", ".ms-modal textarea", noteText);
    await button("确定");
    assert.equal(await visible(".ms-ann-note-indicator"), true);
    await open();
    await waitFor('!!document.querySelector(".ms-ann-highlight[data-ann-id]")');
    assert.equal(await visible(".ms-ann-note-indicator"), true);
    const annotations = await evaluate('fixture.annotations("chapters.pdf")');
    assert.deepEqual(annotations.map(({ type, text, noteText: saved }) => [type, text, saved]), [["highlight", selected, noteText]]);
    await click(highlight);
    await button("编辑批注");
    assert.equal(await evaluate('document.querySelector(".ms-modal textarea").value'), noteText);
    await button("取消");
    return { selected, noteText, reloadedFromSidecar: true };
  });

  await check("层级目录跳页、折叠与无目录空态", async () => {
    await open();
    assert.equal(await visible(toc), false);
    assert.equal(await visible(tocButton), true);
    await button("目录");
    await waitFor('!!document.querySelector(\'nav[aria-label="文档目录"] li li button\')');
    const titles = await evaluate(`[...document.querySelectorAll(${JSON.stringify(toc + " li button")})].map(button => button.textContent)`);
    assert.deepEqual(titles, ["第 1 章", "第 1.1 节", "第 2 章"]);
    await button("第 2 章");
    await waitFor(`(() => {
      const page = document.querySelector('.ms-page[data-page="2"]');
      const scroll = document.querySelector(".ms-reader-pdf > .ms-scroll");
      return document.querySelector('[aria-label="跳转到页码"]').value === "2" &&
        Math.abs(page.getBoundingClientRect().top - scroll.getBoundingClientRect().top) <= 32;
    })()`);
    const landing = await evaluate(`(() => {
      const page = document.querySelector('.ms-page[data-page="2"]').getBoundingClientRect();
      const scroll = document.querySelector(".ms-reader-pdf > .ms-scroll");
      return {
        pageOffset: page.top - scroll.getBoundingClientRect().top,
        scrollTop: scroll.scrollTop, clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight,
        gridRows: getComputedStyle(scroll.parentElement).gridTemplateRows,
        overflow: getComputedStyle(scroll).overflowY,
      };
    })()`);
    assert.ok(Math.abs(landing.pageOffset) <= 32, `Chapter page did not land in the scroll viewport: ${JSON.stringify(landing)}`);
    await button("目录");
    assert.equal(await visible(toc), false);
    await evaluate('fixture.switchFile("plain.pdf")');
    await button("目录");
    await waitFor(`document.querySelector(${JSON.stringify(toc)})?.textContent.includes("该 PDF 没有内嵌目录")`);
    return { titles, navigatedPage: 2, landing, emptyState: true };
  });

  await check("工作区阅读器不显示独立目录", async () => {
    await open("chapters.pdf", true);
    assert.equal(await visible(tocButton), false);
    assert.equal(await visible(toc), false);
    await evaluate("fixture.workspace(false) ?? true");
    assert.equal(await visible(tocButton), true);
    await button("目录");
    assert.equal(await visible(toc), true);
    await evaluate("fixture.workspace(true) ?? true");
    assert.equal(await visible(tocButton), false);
    assert.equal(await visible(toc), false);
    return { standaloneToggle: true, workspacePanels: 0 };
  });

  for (const width of [1000, 1440, 2560]) {
    await check(`${width}px 工具栏按钮与文字无重叠`, async () => {
      await browser("set", "viewport", String(width), "900");
      await open();
      const geometry = await evaluate(`(() => {
        const toolbar = document.querySelector(".ms-reader-pdf > .ms-toolbar");
        const buttons = [...toolbar.querySelectorAll("button")].filter(button => button.checkVisibility());
        return { width: innerWidth, toolbar: toolbar.getBoundingClientRect().toJSON(), buttons: buttons.map(button => {
          const label = button.getAttribute("aria-label") || button.title || button.textContent;
          const box = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const caption = button.textContent.trim() ? range.getBoundingClientRect().toJSON() : null;
          return { label, box: box.toJSON(), caption };
        }) };
      })()`);
      assert.equal(geometry.width, width);
      assert.ok(geometry.buttons.length >= 25, "Standalone toolbar controls were absent");
      assert.ok(geometry.buttons.some(button => button.label === "辅助识别摘录" && button.caption?.width > 30));
      let maxIntersection = 0;
      for (const [index, { label, box, caption }] of geometry.buttons.entries()) {
        assert.ok(box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= width, label);
        if (caption) assert.ok(caption.left >= box.left && caption.right <= box.right &&
          caption.top >= box.top && caption.bottom <= box.bottom, `${label} text exceeds its button`);
        for (const other of geometry.buttons.slice(index + 1)) {
          const x = Math.max(0, Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left));
          const y = Math.max(0, Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top));
          maxIntersection = Math.max(maxIntersection, x * y);
        }
      }
      assert.equal(maxIntersection, 0);
      return { ...geometry, maxIntersection };
    });
  }

  await check("独立 PDF 激活按钮与弹窗主按钮双主题全配色对比度", async () => {
    const primary = ".ms-modal .ms-btn.primary";
    const pen = ".ms-tb-pen";
    const lasso = ".ms-tb-lasso";
    const active = selector => selector + ".is-active";
    const panels = ["#20232e", "#3f3f3f"];
    const palettes = ["", "indigo", "blue", "green", "purple", "amber", "rose"];
    const cases = [];
    const measure = (theme, selector) => evaluate(`(async () => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button?.checkVisibility()) throw new Error("对比度目标不可见");
      const context = document.createElement("canvas").getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
      const srgb = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      const paint = color => {
        if (!CSS.supports("color", color)) throw new Error("无效颜色 " + color);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      const luminance = rgb => rgb.map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      const contrast = (first, second) => {
        const a = luminance(first);
        const b = luminance(second);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const dark = ${theme === "dark"};
      const samples = [];
      for (const palette of ${JSON.stringify(palettes)}) {
        document.body.className = ${JSON.stringify(`theme-${theme} ms-theme-${theme}`)} +
          (palette ? " ms-accent-" + palette : "");
        await frame();
        getComputedStyle(button).color;
        await Promise.allSettled(button.getAnimations().filter(animation => animation.playState !== "finished").map(animation => animation.finished));
        const layers = [];
        for (let element = button; element; element = element.parentElement) {
          layers.unshift(getComputedStyle(element).backgroundColor);
        }
        paint(dark ? "#1e1e1e" : "#fff");
        layers.forEach(paint);
        const background = srgb();
        paint(getComputedStyle(button).color);
        const foreground = srgb();
        const ink = getComputedStyle(button).getPropertyValue("--ms-accent-ink").trim();
        const inkRatios = dark ? ${JSON.stringify(panels)}.map(panel => {
          paint(panel);
          const surface = srgb();
          paint(ink);
          return contrast(srgb(), surface);
        }) : [];
        samples.push({ palette: palette || "root", foreground, background, ratio: contrast(foreground, background), inkRatios });
      }
      return samples;
    })()`);

    try {
      for (const [width, height] of [[1440, 900], [1000, 760]]) {
        await browser("set", "viewport", String(width), String(height));
        for (const theme of ["light", "dark"]) {
          await evaluate(`document.body.className = "theme-${theme} ms-theme-${theme}"`);
          await open();
          await button("目录");
          await waitFor(`document.querySelector(${JSON.stringify(toc + " li li button")})?.checkVisibility()`);
          const controls = { toc: await measure(theme, active(tocButton)) };

          await click(pen);
          controls.pen = await measure(theme, active(pen));
          await click(pen);
          await click(lasso);
          controls.lasso = await measure(theme, active(lasso));
          await click(lasso);

          await waitFor('Boolean(document.querySelector(\'[data-page="1"] .ms-text-layer span\')?.textContent)');
          if (!(await visible(highlight))) {
            await evaluate(`(() => {
              const range = document.createRange();
              range.selectNodeContents(document.querySelector('[data-page="1"] .ms-text-layer span'));
              window.getSelection().removeAllRanges();
              window.getSelection().addRange(range);
              return true;
            })()`);
            await waitFor('!!document.querySelector(\'[data-action-id="highlight"]\')');
            await click('[data-action-id="highlight"]');
          }
          await click(highlight);
          const hasNote = await visible(".ms-ann-note-indicator");
          await button(hasNote ? "编辑批注" : "加批注");
          controls.primary = await measure(theme, primary);
          await button("取消");

          for (const [control, samples] of Object.entries(controls)) {
            for (const { palette, ratio, inkRatios } of samples) {
              const label = `${width}×${height} ${theme} ${palette} ${control}`;
              assert.ok(ratio >= 4.8, `${label}: ${ratio} < 4.8`);
              for (const [index, value] of inkRatios.entries()) {
                assert.ok(value >= 4.5, `${label} ${panels[index]}: ${value} < 4.5`);
              }
            }
          }
          cases.push({ width, height, theme, controls });
        }
      }
      return cases;
    } finally {
      await evaluate("document.body.className = 'theme-light'");
      if (await visible(primary)) await button("取消");
      await evaluate("fixture.close().then(() => true)");
    }
  });

  await check("独立 PDF 目录按钮双主题全配色逐帧与持续悬停对比度", async () => {
    const cases = [];
    const capture = async () => {
      await evaluate(`(${captureTocContrast})(${JSON.stringify(tocButton)})`);
      await click(tocButton);
      await waitFor("window.tocContrast !== null");
      return evaluate("window.tocContrast");
    };
    try {
      await browser("set", "viewport", "1440", "900");
      for (const theme of ["light", "dark"]) {
        await open();
        for (const palette of ["root", "indigo", "blue", "green", "purple", "amber", "rose"]) {
          const classes = `theme-${theme} ms-theme-${theme}` + (palette === "root" ? "" : " ms-accent-" + palette);
          await evaluate(`document.body.className = ${JSON.stringify(classes)}`);
          await browser("hover", tocButton);
          const expanded = await capture();
          const closed = await capture();
          for (const [state, trace, steady] of [[true, expanded, 4.8], [false, closed, theme === "light" ? 12 : 4.5]]) {
            const label = `${theme} ${palette} ${state ? "展开" : "关闭悬停"}`;
            assert.equal(trace.trusted, true, label);
            assert.ok(trace.frames.length > 2 && trace.frames[0].elapsed < 16 && trace.frames.at(-1).elapsed >= 340, `${label} 采样不足`);
            for (const frame of trace.frames) {
              assert.ok(frame.expanded === state && frame.hovered, `${label} 状态或悬停丢失：${JSON.stringify(frame)}`);
              assert.ok(frame.ratio >= 4.5, `${label} 逐帧对比度不足：${JSON.stringify(frame)}`);
            }
            assert.ok(trace.frames.at(-1).ratio >= steady, `${label} 稳态对比度低于 ${steady}`);
            assert.doesNotMatch(trace.transition, /(?:^|,\s*)(?:all|color|background|background-color)(?=,|$)/, label);
          }
          assert.equal(closed.accentBorder, true, `${theme} ${palette} 悬停描边色`);
          cases.push({ theme, palette, expanded, closed });
        }
      }
      return cases;
    } finally {
      await evaluate("document.body.className = 'theme-light'");
    }
  });

  await check("独立 Word 与文档阅读器（HTML/EPUB/MD）双主题工具栏按钮与提示零重叠", async () => {
    const cases = [];
    const openReader = (kind, workspaceChrome = false) => evaluate(`fixture.openReader("${kind}", ${workspaceChrome})`);
    try {
      for (const width of [1280, 800]) {
        await browser("set", "viewport", String(width), "800");
        for (const theme of ["theme-light", "theme-dark ms-theme-dark"]) {
          await evaluate(`document.body.className = "${theme}"`);
          for (const kind of ["word", "html"]) {
            await openReader(kind);
            const geometry = await evaluate(`(${measureDocumentToolbar})()`);
            const { assistive, hint, lasso, overlaps, hintOverlap, lassoOverlap } = geometry;
            const label = `${kind} ${theme} ${width}×800`;
            assert.deepEqual([geometry.width, geometry.height], [width, 800], label);
            assert.ok(assistive?.caption && hint?.caption && lasso, `${label} 测量控件缺失`);
            const { box, caption, scrollWidth, clientWidth, scrollHeight, clientHeight } = assistive;
            assert.ok(box.width > 30 && scrollWidth <= clientWidth + 1 && scrollHeight <= clientHeight + 1,
              `${label} 辅助识别摘录未按内容定宽：${JSON.stringify(assistive)}`);
            assert.ok(caption.width > 0 && caption.height > 0 &&
              caption.left >= box.left - 0.5 && caption.right <= box.right + 0.5 &&
              caption.top >= box.top - 0.5 && caption.bottom <= box.bottom + 0.5, `${label} 文案越界`);
            assert.ok(assistive.hit && hint.hit && lasso.hit, `${label} 控件中心未命中`);
            assert.equal(hintOverlap, 0, `${label} 提示侵入按钮`);
            assert.equal(lassoOverlap, 0, `${label} 文案侵入套索按钮`);
            assert.deepEqual(overlaps, [], `${label} 工具栏控件重叠`);
            assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, `${label} 工具栏水平溢出`);
            cases.push({ kind, theme, ...geometry });
          }
        }
      }
      for (const kind of ["word", "html"]) {
        await openReader(kind, true);
        assert.equal(await evaluate(`document.querySelector(".ms-reader-root.ms-reader-native-chrome > .ms-toolbar").checkVisibility()`),
          false, `${kind} 工作区内的独立工具栏仍可见`);
      }
      return { cases, workspaceToolbarHidden: ["word", "html"] };
    } finally {
      await evaluate("document.body.className = 'theme-light'");
    }
  });

  console.log(JSON.stringify({ passed: results.filter(result => result.passed).length, total: results.length, results }, null, 2));
  if (results.some(result => !result.passed)) process.exitCode = 1;
} finally {
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
  await rm(temp, { recursive: true, force: true });
}
