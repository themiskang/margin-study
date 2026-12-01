/**
 * [INPUT]: 真实 PDF.js、合成 A4 PDF、工作区宿主适配器和公开浏览器后端。
 * [OUTPUT]: 输出滚轮缩放、双缓冲、适配宽度与偏好隔离断言。
 * [POS]: 经阅读器和工作区公开入口验证 FB-06。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PDFDocument, rgb } from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const temporaryRoot = join(project, ".tmp");
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, "pdf-wheel-"));
const session = `marginstudy-pdf-wheel-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
const evaluate = async (script) => JSON.parse((await browser("eval", script)).stdout);

const source = `
import { TFile } from "obsidian";
import { Store } from "${project}src/model/store";
import { ReaderView } from "${project}src/pdf/readerView";
import { registerPdfWorkerApp } from "${project}src/pdf/pdfjs";
import { StudyWorkspaceView } from "${project}src/workspace/studyWorkspace";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function open(width: number, workspace = false, hidden = false) {
  const file = new TFile("A4.pdf");
  const bytes = await (await fetch("/a4.pdf")).arrayBuffer();
  const writes = new Map<string, string>();
  const rootSplit = {};
  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [file],
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      readBinary: async () => bytes.slice(0),
      on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => writes.has(path),
        read: async (path: string) => path.endsWith("/pdf.worker.js") ? (await fetch("/pdf.worker.js")).text() : writes.get(path),
        write: async (path: string, value: string) => { writes.set(path, value); },
        mkdir: async () => {},
        remove: async (path: string) => { writes.delete(path); },
        rename: async (from: string, to: string) => { writes.set(to, writes.get(from)!); writes.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      rootSplit, leftSplit: {}, rightSplit: {},
      on: () => ({ off() {} }), offref(ref: any) { ref.off(); },
      onLayoutReady(callback: () => void) { callback(); },
      requestSaveLayout() {},
    },
  };
  let disk = {};
  const store = new Store({ app, loadData: async () => structuredClone(disk), saveData: async (value: object) => { disk = structuredClone(value); } } as any);
  await store.load();
  store.settings.scale = 2.49;
  const set = store.createStudySet("PDF zoom", [file.path]);
  set.scene = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };
  const plugin: any = { app, store, manifest: { id: "margin-study" }, viewEvents: {}, refreshSidebar() {}, refreshMindmap() {}, ensureSplitLayout: async () => {} };
  const leaf: any = { app, getRoot: () => rootSplit, updateHeader() {} };
  app.workspace.activeLeaf = leaf;
  app.workspace.getMostRecentLeaf = () => leaf;
  registerPdfWorkerApp(app);

  const shell = workspace ? new StudyWorkspaceView(leaf, plugin) : new ReaderView(leaf, plugin);
  leaf.view = shell;
  shell.containerEl.style.cssText = "position:relative;display:flex;flex-direction:column;height:780px;width:" + width + "px";
  if (hidden) shell.containerEl.style.display = "none";
  shell.load();
  if (shell instanceof StudyWorkspaceView) await shell.setState({ library: false, reader: true, mindmap: false, auxiliary: "none" });
  const openFromState = width === 2560 || hidden;
  if (shell instanceof ReaderView && openFromState) await shell.setState({ filePath: file.path });
  await shell.onOpen();
  if (shell instanceof ReaderView && !openFromState) await shell.onLoadFile(file);
  const view = shell instanceof StudyWorkspaceView ? await shell.openFile(file) as ReaderView : shell;
  const scroll = view.getScrollContainer();
  const page = view.getPageRecord(1)!;
  (window as any).reader = {
    stats: () => ({ scale: view.getScale(), width: scroll.clientWidth, height: scroll.clientHeight, scrollWidth: scroll.scrollWidth,
      top: scroll.scrollTop, paper: page.wrapper.getBoundingClientRect().width, preference: store.settings.scale,
      fitted: view.isFittedToWidth(), rendered: page.renderedScale, pending: !!page.renderPromise }),
    fit: () => view.fitWidth(),
    show: () => { shell.containerEl.style.display = "flex"; },
    clickFit: () => view.getReaderToolbar().querySelector<HTMLButtonElement>('[aria-label="适应宽度"], [title="适应宽度"]')!.click(),
    resize: (width: number) => { shell.containerEl.style.width = width + "px"; },
    navigation: () => shell.containerEl.querySelector<HTMLButtonElement>('[aria-label="文档目录与书签"]')!.click(),
    point: () => {
      const rect = scroll.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + 300 };
    },
    anchor: ({ x, y }: { x: number; y: number }) => {
      const box = page.wrapper.getBoundingClientRect();
      return [(x - box.left) / box.width, (y - box.top) / box.height];
    },
    wheel: (deltaY: number, deltaMode: number, modifiers: WheelEventInit = { ctrlKey: true }, targetKind = "page") => {
      let target: HTMLElement = page.wrapper;
      if (targetKind === "input") { target = document.createElement("input"); scroll.append(target); }
      if (targetKind === "modal") { target = document.createElement("div"); target.className = "ms-modal-bg"; scroll.append(target); }
      const { x, y } = (window as any).reader.point();
      const event = new WheelEvent("wheel", { clientX: x, clientY: y, deltaY, deltaMode, bubbles: true, cancelable: true, ...modifiers });
      target.dispatchEvent(event);
      if (target !== page.wrapper) target.remove();
      return event.defaultPrevented;
    },
    sampleZoom: async () => {
      const samples = [];
      for (let step = 0; step < 8; step++) {
        (window as any).reader.wheel(step < 4 ? -20 : 20, 0);
        await frame();
        const canvas = page.canvas;
        const box = canvas.getBoundingClientRect();
        const pixel = canvas.width && canvas.height && canvas.getContext("2d")!
          .getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
        samples.push({ scale: view.getScale(), width: box.width, dark: !!pixel && pixel[0] < 64 && pixel[3] === 255 });
      }
      return samples;
    },
    close: async () => { await shell.onClose(); shell.unload(); shell.containerEl.remove(); await store.flush(); },
  };
  await frame();
}
(window as any).openReader = open;
`;

const results = [];
async function check(name, run) {
  try {
    results.push({ name, passed: true, measurements: await run() });
  } catch (error) {
    results.push({ name, passed: false, error: String(error) });
  } finally {
    await evaluate("(async () => { await window.reader?.close(); window.reader = null; return true; })()");
  }
}

const stats = () => evaluate("reader.stats()");
async function until(predicate) {
  const deadline = Date.now() + 5000;
  let state;
  do {
    state = await stats();
    if (predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  assert.fail(`Expected reader state did not settle: ${JSON.stringify(state)}`);
}

const open = (...args) => evaluate(`window.openReader(...${JSON.stringify(args)}).then(() => true)`);
const wheel = (...args) => evaluate(`reader.wheel(...${JSON.stringify(args)})`);
const near = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected} (±${tolerance})`);
const server = createServer(async (request, response) => {
  const name = request.url === "/" ? "/index.html" : request.url;
  const mime = { "/index.html": "text/html", "/fixture.js": "text/javascript", "/styles.css": "text/css", "/a4.pdf": "application/pdf", "/pdf.worker.js": "text/javascript" };
  if (!Object.hasOwn(mime, name)) { response.writeHead(404).end(); return; }
  try {
    const content = await readFile(join(name === "/pdf.worker.js" ? project : temporary, name));
    response.writeHead(200, { "content-type": mime[name] }).end(content);
  } catch {
    response.writeHead(500).end();
  }
});

try {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) {
    const page = pdf.addPage([595.28, 841.89]);
    page.drawRectangle({ x: 55, y: 50, width: 485, height: 742, color: rgb(0.04, 0.04, 0.04) });
  }
  await writeFile(join(temporary, "a4.pdf"), await pdf.save());
  await writeFile(join(temporary, "obsidian.ts"), await readFile(join(project, "src/workspace/obsidian-fixture.txt")));
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('offline fixture');}");
  await writeFile(join(temporary, "fixture.ts"), source);
  await writeFile(join(temporary, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>.test-item-view > .view-content{flex:1;min-height:0}</style><main id="fixtures"></main><script src="/fixture.js"></script>');
  const styleNames = ["base", "reader", "mindmap", "review", "import", "organize", "workspace", "ai", "research"];
  const css = await Promise.all(styleNames.map(name => readFile(join(project, "src/styles", `styles-${name}.css`), "utf8")));
  await writeFile(join(temporary, "styles.css"), css.join("\n"));
  await build({
    entryPoints: [join(temporary, "fixture.ts")],
    bundle: true,
    platform: "browser",
    target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    plugins: [{
      name: "synthetic-host",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian.ts") }));
        builder.onResolve({ filter: /^(http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
      },
    }],
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  await browser("open", "about:blank");
  await browser("set", "viewport", "2560", "900");
  await browser("open", `http://127.0.0.1:${server.address().port}/`);
  await browser("wait", "--fn", "typeof window.openReader === 'function'");

  await check("Ctrl/Cmd wheel changes scale around the cursor and ignores controls", async () => {
    await open(640);
    const point = await evaluate("reader.point()");
    const anchor = () => evaluate(`reader.anchor(${JSON.stringify(point)})`);
    const before = await stats();
    const origin = await anchor();
    assert.equal(await wheel(-160, 0), true);
    const larger = await stats();
    assert.ok(larger.scale > before.scale);
    const afterZoom = await anchor();
    near(afterZoom[0], origin[0], 2 / larger.paper);
    near((afterZoom[1] - origin[1]) * larger.paper * 841.89 / 595.28, 0, 2);
    assert.equal(await wheel(10, 1, { metaKey: true }), true);
    const smaller = await stats();
    near(smaller.scale, before.scale, .002);
    const afterReverse = await anchor();
    near((afterReverse[1] - origin[1]) * smaller.paper * 841.89 / 595.28, 0, 2);
    for (const target of ["input", "modal"]) assert.equal(await wheel(-160, 0, { ctrlKey: true }, target), false);
    assert.equal((await stats()).scale, smaller.scale);
    assert.equal(await wheel(-100, 2), true);
    assert.equal((await stats()).scale, 4);
    assert.equal(await wheel(100, 2), true);
    assert.equal((await stats()).scale, .3);
    return { before, larger, smaller, origin, afterZoom, afterReverse };
  });

  await check("An ordinary trusted wheel scrolls the page without changing scale", async () => {
    await open(640);
    const before = await stats();
    const { x, y } = await evaluate("reader.point()");
    await browser("cdp", "Input.dispatchMouseEvent", JSON.stringify({ type: "mouseWheel", x, y, deltaX: 0, deltaY: 320 }));
    const after = await until(state => state.top > before.top);
    assert.equal(after.scale, before.scale);
    return { before, after };
  });

  for (const workspace of [false, true]) {
    for (const width of [2560, 640]) {
      await check(`${workspace ? "Workspace" : "Standalone"} A4 first opens within ${width}px`, async () => {
        await open(width, workspace);
        const initial = await stats();
        assert.ok(initial.width > 32 && initial.scale > .3 && initial.scale <= 1.5, JSON.stringify(initial));
        assert.ok(initial.scrollWidth <= initial.width + 2, JSON.stringify(initial));
        assert.equal(initial.preference, 2.49);
        if (workspace || width !== 2560) return initial;
        await evaluate("reader.clickFit() ?? true");
        const manual = await until(state => state.scale > 1.5 && !state.pending);
        near(manual.paper + 48, manual.width, 2);
        assert.equal(manual.preference, 2.49);
        assert.equal(manual.fitted, true);
        return { initial, manual };
      });
    }
  }

  await check("Zero-width fitting defers until the reader becomes visible", async () => {
    await open(640, false, true);
    const before = await stats();
    assert.equal(before.width, 0);
    await evaluate("reader.fit().then(() => true)");
    const hidden = await stats();
    assert.equal(hidden.scale, before.scale);
    assert.equal(hidden.preference, 2.49);
    await evaluate("reader.show() ?? true");
    const visible = await until(state => state.width > 32 && state.scale <= 1.5 && state.scrollWidth <= state.width + 2);
    return { before, hidden, visible };
  });

  await check("A fitted workspace follows the split and keeps manual zoom", async () => {
    await open(2560, true);
    const wide = await stats();
    await evaluate("reader.resize(640) ?? true");
    const split = await until(state => state.width < wide.width && state.scale < wide.scale && state.scrollWidth <= state.width + 2);
    await evaluate("reader.navigation() ?? true");
    const nav = await until(state => state.width < split.width && state.scale < split.scale && state.scrollWidth <= state.width + 2);
    assert.equal(await wheel(-50, 0), true);
    const manual = await stats();
    await evaluate("reader.navigation() ?? true");
    const after = await until(state => state.width > nav.width);
    assert.equal(after.scale, manual.scale);
    return { wide, split, nav, manual, after };
  });

  await check("PDF canvas stays painted through a burst of wheel zoom", async () => {
    await open(640);
    const before = await until(state => state.rendered === state.scale && !state.pending);
    const samples = await evaluate("reader.sampleZoom()");
    const after = await until(state => state.rendered === state.scale && !state.pending);
    assert.ok(samples.every(sample => sample.dark && sample.width > 0), JSON.stringify(samples));
    assert.ok(samples[3].scale > before.scale && samples[7].scale < samples[3].scale, JSON.stringify(samples));
    return { samples, after };
  });

  console.log(JSON.stringify({ results, passed: results.filter(result => result.passed).length, total: results.length }, null, 2));
  if (results.some(result => !result.passed)) process.exitCode = 1;
} finally {
  if (server.listening) {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
  await rm(temporary, { recursive: true, force: true });
}
