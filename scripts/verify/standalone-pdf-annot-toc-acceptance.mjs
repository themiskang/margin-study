/**
 * [INPUT]: ReaderView、生产样式和 PDF Worker、合成 PDF 与公开浏览器后端。
 * [OUTPUT]: 输出独立 PDF 批注、目录导航和工具栏几何断言。
 * [POS]: 通过阅读器公开交互验证 FB-07。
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
import { registerPdfWorkerApp } from "../../src/pdf/pdfjs";
import { Store } from "../../src/model/store";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const files = new Map(["chapters.pdf", "plain.pdf"].map(path => [path, new TFile(path)]));
const sidecars = new Map<string, string>();
let disk = {};
let reader: ReaderView | undefined;
let store: Store;
const app: any = {
  vault: {
    configDir: ".obsidian",
    getFiles: () => [...files.values()],
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    readBinary: async (file: TFile) => (await fetch("/" + file.path)).arrayBuffer(),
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
  if (!reader) return;
  await reader.onClose();
  reader.unload();
  reader.containerEl.remove();
  await store.flush();
  reader = undefined;
}
async function open(path: string, workspaceChrome = false) {
  await close();
  store = new Store({ app, loadData: async () => structuredClone(disk), saveData: async (value: object) => { disk = structuredClone(value); } } as any);
  await store.load();
  store.setEffectiveSceneSettings({ excerptPopup: false, autoCardOnHighlight: false });
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
  reader = new ReaderView({ app, updateHeader() {} } as any, plugin);
  reader.setWorkspaceChrome(workspaceChrome);
  reader.load();
  await reader.onOpen();
  await reader.onLoadFile(files.get(path)!);
  if (!reader.getDoc()) throw new Error("Fixture PDF did not load");
  return true;
}
Object.assign(window, { fixture: {
  open,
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

try {
  await Promise.all([
    writeFile(join(temp, "chapters.pdf"), await createPdf(true)),
    writeFile(join(temp, "plain.pdf"), await createPdf(false)),
    writeFile(join(temp, "obsidian.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt"))),
    writeFile(join(temp, "fixture.ts"), source),
    writeFile(join(temp, "index.html"), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
      <style>body{margin:0}.test-item-view{height:100dvh;display:flex;flex-direction:column}.test-item-view > .view-content{flex:1;min-height:0}</style>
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

  console.log(JSON.stringify({ passed: results.filter(result => result.passed).length, total: results.length, results }, null, 2));
  if (results.some(result => !result.passed)) process.exitCode = 1;
} finally {
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
  await rm(temp, { recursive: true, force: true });
}
