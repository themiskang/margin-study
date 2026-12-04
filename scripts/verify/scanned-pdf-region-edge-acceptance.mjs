/**
 * [INPUT]: 生产样式、合成 Obsidian 宿主和内置 PDF.js Worker。
 * [OUTPUT]: 四组区域摘录断言、连线对比度和端点测量。
 * [POS]: 在隔离浏览器绘制无文字层的 PDF，驱动真实阅读器和脑图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../..", import.meta.url));
const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "scanned-pdf-region-edge-"));

// PDF 页面仅绘制一张灰度位图。深色横条模拟扫描件上印刷的内容。
function scannedPdf() {
  const width = 60, height = 80;
  const pixels = Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) =>
      x >= 6 && x <= 50 && y >= 6 && y <= 72 && y % 5 < 2 ? "30" : "ff").join("")
  ).join("") + ">";
  const draw = "q 360 0 0 480 0 0 cm /Scan Do Q\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 480] /Resources << /XObject << /Scan 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + draw.length + " >>\nstream\n" + draw + "endstream",
    "<< /Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 8 /Width " + width +
      " /Height " + height + " /Filter /ASCIIHexDecode /Length " + pixels.length + " >>\nstream\n" + pixels + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, "0") + " 00000 n \n");
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  return pdf + "xref\n0 " + offsets.length + "\n" + offsets.join("") +
    "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}

const fixture = String.raw`
import { TFile, notices } from "obsidian";
import { Store } from "__PROJECT__/src/model/store";
import { StudyWorkspaceView } from "__PROJECT__/src/workspace/studyWorkspace";
import { portPoint } from "__PROJECT__/src/mindmap/edgeGeometry";
import type { Card, MindNode } from "__PROJECT__/src/types";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };

const results: { name: string; passed: boolean; detail: unknown }[] = [];
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const scanPath = "Scan.pdf";
const timestamp = "2026-12-04T00:00:00Z";

function requireValue<T>(value: T, message: string): NonNullable<T> {
  if (!value) throw new Error(message);
  return value as NonNullable<T>;
}
async function waitFor<T>(read: () => T, message: string): Promise<NonNullable<T>> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = read();
    if (value) return value as NonNullable<T>;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(message);
}
async function check(name: string, run: () => Promise<unknown>) {
  try { results.push({ name, passed: true, detail: await run() }); }
  catch (error) { results.push({ name, passed: false, detail: (error as Error).stack }); }
}

async function boot() {
  const bytes = await fetch("/scan.pdf").then(response => response.arrayBuffer());
  const file = new TFile(scanPath, bytes.byteLength);
  const disk = new Map<string, string | ArrayBuffer>();
  let saved: unknown = { settings: { backupEnabled: false } };
  const app: any = {
    vault: {
      configDir: ".obsidian", getFiles: () => [file],
      getAbstractFileByPath: (path: string) => path === scanPath ? file : null,
      readBinary: async () => bytes.slice(0),
      on: () => ({ off() {} }),
      adapter: {
        exists: async (path: string) => disk.has(path), read: async (path: string) => disk.get(path),
        write: async (path: string, value: string) => disk.set(path, value),
        writeBinary: async (path: string, value: ArrayBuffer) => disk.set(path, value.slice(0)),
        rename: async (from: string, to: string) => { disk.set(to, disk.get(from)!); disk.delete(from); },
        remove: async (path: string) => disk.delete(path), mkdir: async () => {},
        getResourcePath: (path: string) => URL.createObjectURL(new Blob([disk.get(path) ?? ""])),
      },
    },
    workspace: {
      activeLeaf: null,
      getMostRecentLeaf: () => app.workspace.activeLeaf,
      on: () => ({ off() {} }), onLayoutReady: (callback: () => void) => callback(),
      requestSaveLayout() {},
    },
  };
  const store = new Store({
    app, loadData: async () => structuredClone(saved), saveData: async (value: unknown) => { saved = structuredClone(value); },
  } as any);
  await store.load();
  const set = store.createStudySet("扫描 PDF", [scanPath]);
  const leaf: any = { app, updateHeader() {}, getRoot: () => ({}) };
  app.workspace.activeLeaf = leaf;
  const plugin: any = {
    app, store, viewEvents: {}, manifest: { id: "margin-study" }, activeReader: null,
    refreshMindmap() { view.refresh(); }, refreshSidebar() { view.refresh(); },
    ensureSplitLayout: async () => {}, openDocument: (doc: TFile) => view.openFile(doc),
  };
  const view = new StudyWorkspaceView(leaf, plugin);
  leaf.view = view;
  plugin.studyWorkspace = view;
  view.load();
  await view.onOpen();
  await view.openFile(file);
  const reader: any = requireValue(view.getReader(), "PDF 阅读器未挂载");
  await reader.renderPage(1);
  await frame();
  requireValue(reader.getPageRecord(1)?.canvas, "扫描 PDF 未渲染");
  return { store, view, reader, set, plugin };
}

function contrast(path: SVGPathElement, background: string) {
  const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
  const luminance = (channels: number[]) => channels.reduce((sum, value, index) => {
    const srgb = value / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
  const style = getComputedStyle(path);
  const opacity = Number(style.strokeOpacity) * Number(style.opacity);
  const paper = rgb(background);
  const stroke = rgb(style.stroke).map((value, index) => value * opacity + paper[index] * (1 - opacity));
  const values = [luminance(stroke), luminance(paper)];
  return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
}

async function run() {
  const { store, view, reader, set, plugin } = await boot();
  const host = view.containerEl;
  const workspace = requireValue(host.querySelector<HTMLElement>(".ms-study-workspace"), "学习集未挂载");
  const map = requireValue(host.querySelector<HTMLElement>(".ms-mindmap"), "脑图未挂载");
  const canvasId = store.activeCanvasId;
  const nodeElement = (id: string) => host.querySelector<HTMLElement>('.ms-node[data-id="' + id + '"]');
  const edge = (id: string) => host.querySelector<SVGPathElement>('[data-branch-node="' + id + '"]');
  const findNode = (card: Card) => store.nodes.find(node => node.cardId === card.id && node.canvasId === canvasId);
  const titleButton = () => requireValue(host.querySelector<HTMLButtonElement>(".ms-workspace-follow-selection"), "缺少落点按钮");

  async function setDestination(label: string, expected: string) {
    titleButton().click();
    const button = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("#test-menu button")]
      .find(item => item.textContent?.startsWith(label) && !item.disabled), "缺少摘录去向：" + label);
    const before = notices.length;
    button.click();
    await frame();
    const follow = titleButton();
    requireValue(follow.textContent === "跟着选中" && follow.getAttribute("aria-label") === "跟着选中", "落点按钮文字改变");
    requireValue(follow.title.includes(expected) && notices.length === before + 1 && notices.at(-1) === follow.title, "悬停说明与单条提示不一致");
  }

  async function selectRegion(row: number) {
    const before = new Set(store.cards.map(card => card.id));
    const page = reader.getPageRecord(1);
    const box = page.canvas.getBoundingClientRect();
    const left = box.left + box.width * 0.18, top = box.top + box.height * row;
    const x = left + box.width * 0.42, y = top + Math.max(24, box.height * 0.08);
    reader.setRegionMode(true);
    const event = (type: string, clientX: number, clientY: number, buttons: number) =>
      new PointerEvent(type, { clientX, clientY, buttons, pointerId: 1, pointerType: "mouse",
        isPrimary: true, button: 0, bubbles: true, cancelable: true });
    page.canvas.dispatchEvent(event("pointerdown", left, top, 1));
    window.dispatchEvent(event("pointermove", x, y, 1));
    window.dispatchEvent(event("pointerup", x, y, 0));
    const card = await waitFor(() => store.cards.find(card => !before.has(card.id)), "框选未生成卡片");
    await frame();
    requireValue(card.image && card.front === "[区域摘录]", "框选卡片缺少扫描截图");
    return card;
  }

  function addSeed(id: string, patch: Partial<MindNode> = {}) {
    store.addCard({ id: id + "-card", docPath: scanPath, front: id, type: "excerpt", tags: [], links: [], createdAt: timestamp, image: patch.image });
    store.addNode({ id, canvasId, docPath: scanPath, title: id, cardId: id + "-card",
      parentId: null, collapsed: false, x: 40, y: 450, ...patch });
    view.refresh(true);
    return requireValue(store.getNode(id), "无法创建测试卡片");
  }

  function requireConnection(card: Card, parentId: string) {
    const node = requireValue(findNode(card), "缺少区域卡片节点");
    requireValue(node.parentId === parentId, "实际父节点 " + node.parentId + "，预期 " + parentId);
    requireValue(edge(node.id), "缺少 SVG 结构连线");
    return node;
  }

  function drop(card: Card) {
    const region = requireValue(host.querySelector<HTMLElement>('.ms-ann-region[data-ann-id="' + card.anchorAnnId + '"]'), "缺少可拖放区域标注");
    const transfer = new DataTransfer();
    region.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    requireValue(transfer.getData("application/margin-study-ann-id") === card.anchorAnnId, "区域标注未提供拖放数据");
    const bounds = map.getBoundingClientRect();
    map.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer,
      clientX: bounds.left + 290, clientY: bounds.top + 150 }));
    return requireValue(findNode(card), "拖放未生成脑图节点");
  }

  await check("DoD-1", async () => {
    const follow = titleButton();
    store.settings.excerptAutoConnect = false;
    follow.dispatchEvent(new PointerEvent("pointerenter"));
    const freeTitle = follow.title;
    delete store.settings.excerptAutoConnect;
    follow.dispatchEvent(new PointerEvent("pointerenter"));
    requireValue(freeTitle.includes("不自动连线") && follow.title.includes("自动连到文档根节点"), "悬停提示未同步默认连线设置");
    const page = reader.getPageRecord(1);
    requireValue(page.textLayer.textContent.trim() === "" && page.textLayer.querySelectorAll("span").length === 0, "测试页含文字层");
    const rendered = page.canvas.getContext("2d").getImageData(0, 0, page.canvas.width, page.canvas.height).data;
    requireValue(rendered.some((value: number, index: number) => index % 4 === 0 && value > 10 && value < 100 && rendered[index + 3] === 255), "PDF 未绘制扫描位图");
    const cards = [await selectRegion(0.18), await selectRegion(0.32)];
    const root = requireValue(store.nodes.find(node => node.docPath === scanPath && node.parentId === null && !node.cardId), "缺少扫描文档根节点");
    const nodes = cards.map(card => requireConnection(card, root.id));
    const paths = nodes.map(node => edge(node.id)!);
    requireValue(host.querySelectorAll("[data-branch-node]").length === 2, "结构连线数量不是两条");
    const measure = (expectedBackground: string) => {
      const background = getComputedStyle(map).backgroundColor;
      requireValue(background === expectedBackground, "实际画布颜色 " + background + "，预期 " + expectedBackground);
      return paths.map(path => {
        requireValue(path.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
          parseFloat(getComputedStyle(path).strokeWidth) > 0 && path.getTotalLength() > 0, "结构线不可见");
        return contrast(path, background);
      });
    };
    const light = measure("rgb(242, 242, 242)");
    document.body.classList.add("ms-theme-dark");
    const dark = measure("rgb(28, 31, 37)");
    document.body.classList.remove("ms-theme-dark");
    workspace.dataset.readingTheme = "dark";
    const darkPaper = measure("rgb(33, 33, 33)");
    workspace.dataset.readingTheme = "white";
    requireValue([...light, ...dark, ...darkPaper].every(ratio => ratio >= 3), "结构线对比度不足 " + JSON.stringify({ light, dark, darkPaper }));
    return { rootId: root.id, connected: nodes.length, light, dark, darkPaper };
  });

  await check("DoD-2", async () => {
    const root = addSeed("image-source", { x: 900, y: 80 });
    const child = addSeed("delayed-image", { x: 1300, y: 1000, parentId: root.id, image: location.origin + "/delayed.svg",
      parentEdge: { fromPort: "right", toPort: "left" } });
    const element = requireValue(nodeElement(child.id), "缺少延迟图片节点");
    const image = requireValue(element.querySelector("img"), "卡片缺少图片元素");
    const path = requireValue(edge(child.id), "缺少图片节点连线");
    const world = requireValue(element.closest<HTMLElement>(".ms-mindmap-world"), "缺少脑图画布");
    const delta = () => {
      const endpoint = path.getPointAtLength(path.getTotalLength());
      const port = portPoint({ x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight }, "left");
      return { ty: endpoint.y, height: element.offsetHeight, error: Math.hypot(endpoint.x - port.x, endpoint.y - port.y), worldHeight: world.offsetHeight };
    };
    const before = delta();
    requireValue(!image.complete && before.error <= 1, "图片未延迟或加载前端点错位");
    const loaded = new Promise<void>((resolve, reject) => {
      image.addEventListener("load", () => resolve(), { once: true });
      image.addEventListener("error", () => reject(new Error("延迟图片加载失败")), { once: true });
    });
    await fetch("/release-image");
    await loaded;
    await frame();
    const after = delta();
    const bounds = path.getBBox();
    requireValue(element === nodeElement(child.id) && path === edge(child.id), "图片加载替换了节点或连线");
    requireValue(after.height > before.height && after.ty > before.ty && after.error <= 1, "加载后端点未对齐 " + JSON.stringify({ before, after }));
    requireValue(after.worldHeight > before.worldHeight && element.offsetTop + element.offsetHeight + 80 <= world.offsetHeight &&
      element.offsetLeft + element.offsetWidth <= world.offsetWidth && bounds.y + bounds.height <= world.offsetHeight &&
      bounds.x + bounds.width <= world.offsetWidth, "延迟图片或结构连线超出画布");
    return { before, after };
  });

  await check("DoD-3", async () => {
    const pinned = addSeed("固定根卡");
    nodeElement(pinned.id)!.click();
    await setDestination("固定到「固定根卡」", "自动连线");
    const card = await selectRegion(0.44);
    requireValue(pinned.parentId === null, "固定目标不是根节点");
    const child = requireConnection(card, pinned.id);
    return { pinned: pinned.id, child: child.id };
  });

  await check("DoD-4", async () => {
    store.settings.excerptPopup = true;
    const parent = addSeed("A", { x: 120, y: 640 });
    nodeElement(parent.id)!.click();
    requireValue(nodeElement(parent.id)?.classList.contains("is-selected"), "A 未被选中");
    await setDestination("跟着选中，", "自动连线");
    requireValue(nodeElement(parent.id)?.classList.contains("is-selected"), "切换落点后丢失 A 选区");
    const documentSelections: string[] = [];
    const onDocumentCardSelect = plugin.viewEvents.onDocumentCardSelect;
    plugin.viewEvents.onDocumentCardSelect = (id: string) => {
      documentSelections.push(id);
      onDocumentCardSelect(id);
    };
    const first = await selectRegion(0.50);
    requireValue(document.querySelector(".ms-ann-pop"), "自动摘录菜单未弹出");
    requireConnection(first, parent.id);
    requireValue(nodeElement(parent.id)?.classList.contains("is-selected"), "第一次框选后丢失 A 选区");
    const second = await selectRegion(0.59);
    for (const card of [first, second]) requireConnection(card, parent.id);
    requireValue(nodeElement(parent.id)?.classList.contains("is-selected") && documentSelections.length === 0, "自动弹菜单改选脑图节点");
    host.querySelector<HTMLElement>('.ms-ann-region[data-ann-id="' + first.anchorAnnId + '"]')!.click();
    requireValue(documentSelections.length === 1 && documentSelections[0] === first.id, "主动点击区域标注没有联动");
    nodeElement(parent.id)!.click();

    store.settings.autoNodeOnCard = false;
    const selectedCard = await selectRegion(0.68);
    requireValue(!findNode(selectedCard), "拖放前已自动加入脑图");
    drop(selectedCard);
    requireConnection(selectedCard, parent.id);

    const freeCard = await selectRegion(0.75);
    requireValue(!findNode(freeCard), "自由拖放前已存在脑图节点");
    await setDestination("自由摘录", "不自动连线");
    const freeNode = drop(freeCard);
    requireValue(freeNode.parentId === null && !edge(freeNode.id), "自由拖放生成结构连线");
    return { selectedParent: parent.id, selectedCards: [first.id, second.id, selectedCard.id], freeNode: freeNode.id, studySet: set.id };
  });

  await view.onClose();
  view.unload();
}

(window as any).result = { done: false, results };
run().catch(error => { (window as any).result.fatal = error.stack; })
  .finally(() => { (window as any).result.done = true; });
`;

try {
  const obsidian = await readFile(join(project, "src/workspace/obsidian-fixture.txt"), "utf8");
  await writeFile(join(temporary, "obsidian.ts"), obsidian.replaceAll("__PROJECT__", project));
  await writeFile(join(temporary, "fixture.ts"), fixture.replaceAll("__PROJECT__", project));
  await build({
    entryPoints: [join(temporary, "fixture.ts")],
    outfile: join(temporary, "fixture.js"),
    bundle: true, platform: "browser", target: "chrome120", format: "esm", external: ["canvas"],
    plugins: [{ name: "scanned-pdf-synthetic-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian.ts") }));
      builder.onResolve({ filter: /^(?:crypto|https?|node:https?)$/ }, args => ({ path: args.path, namespace: "offline" }));
      builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({
        contents: "export function request(){throw new Error('fixture is offline');} export function createHash(){throw new Error('hash unavailable');}",
      }));
    } }],
  });

  const assets = new Map([
    ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}#fixtures,.test-item-view{height:100%}.test-item-view>.view-content{height:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
    ["/fixture.js", ["text/javascript", await readFile(join(temporary, "fixture.js"))]],
    ["/styles.css", ["text/css", await readFile(join(project, "styles.css"))]],
    ["/scan.pdf", ["application/pdf", scannedPdf()]],
  ]);
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="330"><path fill="#495971" d="M0 0h90v330H0z"/></svg>';
  const pendingImages = new Set();
  let imageReleased = false;
  const sendImage = response => {
    response.setHeader("Content-Type", "image/svg+xml");
    response.end(image);
  };
  const server = createServer((request, response) => {
    if (request.url === "/delayed.svg") {
      if (imageReleased) sendImage(response);
      else {
        pendingImages.add(response);
        response.on("close", () => pendingImages.delete(response));
      }
      return;
    }
    if (request.url === "/release-image") {
      imageReleased = true;
      for (const pending of pendingImages) sendImage(pending);
      pendingImages.clear();
      response.end();
      return;
    }
    const asset = assets.get(request.url);
    if (!asset) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", asset[0]);
    response.end(asset[1]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = (...args) => runBrowser("scanned-pdf-region-edge-" + process.pid, ...args);
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1360", "960");
    await browser("open", "http://127.0.0.1:" + server.address().port);
    await browser("wait", "--fn", "window.result?.done === true");
    const result = JSON.parse((await browser("eval", "window.result")).stdout);
    for (const row of result.results) console.log(row.passed ? "PASS" : "FAIL", row.name, JSON.stringify(row.detail));
    assert.ok(!result.fatal, result.fatal);
    assert.equal(result.results.filter(row => row.passed).length, 4, "四组扫描 PDF 区域摘录断言须全部通过");
  } finally {
    for (const pending of pendingImages) pending.destroy();
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
