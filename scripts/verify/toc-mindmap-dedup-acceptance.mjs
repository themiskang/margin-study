/**
 * [INPUT]: StudyWorkspaceView、Store、DocumentNavigation、MindmapRenderer、CardBoardRenderer 与默认浏览器验收后端，零私有夹具依赖。
 * [OUTPUT]: 验证目录卡内容、原文锚点、单次撤销与重复导入的卡片几何。可选输出截图与 JSON 报告。
 * [POS]: 常驻公开验收套件 toc-mindmap-dedup，防止目录转脑图与看板重复渲染标题回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-toc-dedup-")));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const screenshotPath = argValue("--screenshot") ? resolve(argValue("--screenshot")) : null;
const reportPath = argValue("--report") ? resolve(argValue("--report")) : null;

const fixtureSource = `
import { Store } from "${project}/src/model/store";
import { StudyWorkspaceView } from "${project}/src/workspace/studyWorkspace";
import { ReaderView } from "${project}/src/pdf/readerView";
import { CardBoardRenderer } from "${project}/src/board/cardBoardRenderer";
import { TFile } from "obsidian";

const target = document.querySelector("#fixtures") as HTMLElement;
(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const wait = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function until(check: () => any, message: string, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(message);
    await wait(15);
  }
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!found) throw new Error("Missing button: " + label);
  return found;
}

function inspectMindmapNode(nodeEl: HTMLElement) {
  const fields = [...nodeEl.querySelectorAll<HTMLElement>("[data-field]")].filter(
    (el) => getComputedStyle(el).display !== "none" && (el.textContent ?? "").trim().length > 0,
  );
  const fieldNames = fields.map((el) => el.dataset.field ?? "");
  const fieldTexts = fields.map((el) => (el.textContent ?? "").trim());
  const clone = nodeEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".ms-node-header, button").forEach((el) => el.remove());
  const lines = (clone.innerText || clone.textContent || "")
    .split(/\\r?\\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // Also count visible leaf text blocks across [data-field] elements
  const fieldLines = fieldTexts.flatMap((t) =>
    t.split(/\\r?\\n/).map((line) => line.trim()).filter(Boolean),
  );
  return {
    id: nodeEl.dataset.id ?? "",
    fieldCount: fields.length,
    fieldNames,
    fieldTexts,
    lineCount: fieldLines.length,
    renderedText: fieldLines.join("\\n"),
    cloneLineCount: lines.length,
    cloneText: lines.join("\\n"),
  };
}

function inspectBoardCard(boardRoot: HTMLElement, cardId: string) {
  const cardEl = boardRoot.querySelector<HTMLElement>(\`.ms-board-card[data-card-id="\${cardId}"]\`);
  if (!cardEl) return null;
  const titles = [...cardEl.querySelectorAll<HTMLElement>(".ms-board-card-title")].map((el) => (el.textContent ?? "").trim());
  const excerpts = [...cardEl.querySelectorAll<HTMLElement>(".ms-board-card-excerpt")].map((el) => (el.textContent ?? "").trim());
  return {
    cardId,
    titleCount: titles.length,
    titles,
    excerptCount: excerpts.length,
    excerpts,
  };
}

const TOC_ITEMS = [
  { id: "toc-1", title: "第一章 总则", page: 1, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
  { id: "toc-1-1", title: "1.1 适用范围", page: 1, level: 1, rects: [{ x: 96, y: 460, w: 110, h: 18 }] },
  { id: "toc-1-2", title: "1.2 基本原则", page: 2, level: 1, rects: [{ x: 96, y: 500, w: 110, h: 18 }] },
  { id: "toc-2", title: "第二章 实施", page: 3, level: 0, rects: [{ x: 80, y: 500, w: 120, h: 18 }] },
];

async function runSuite() {
  let disk: any = {};
  const sources = new Map<string, { file: TFile; content: string; binary?: ArrayBuffer }>();
  const writes = new Map<string, string>();
  const folders = new Set<string>();
  const delta = new TFile("Delta.pdf", 128);
  sources.set(delta.path, {
    file: delta,
    content: "",
    binary: new TextEncoder().encode(JSON.stringify({ name: "Delta", pages: 3 })).buffer,
  });

  const events = new Map<string, Set<(...args: any[]) => void>>();
  const workspaceEvents = new Map<string, Set<(...args: any[]) => void>>();
  const dock = () => ({ collapsed: false, collapse() { this.collapsed = true; }, expand() { this.collapsed = false; } });

  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...sources.values()].map((v) => v.file),
      getAbstractFileByPath: (path: string) => sources.get(path)?.file ?? null,
      async read(file: TFile) { return sources.get(file.path)?.content ?? ""; },
      async readBinary(file: TFile) { return sources.get(file.path)!.binary!.slice(0); },
      getResourcePath: (file: TFile) => "/synthetic-resource/" + encodeURIComponent(file.path),
      on(name: string, cb: any) { const s = events.get(name) ?? new Set(); s.add(cb); events.set(name, s); return { off: () => s.delete(cb) }; },
      adapter: {
        async exists(path: string) { return writes.has(path) || sources.has(path) || folders.has(path); },
        async read(path: string) { if (!writes.has(path)) throw new Error("Missing " + path); return writes.get(path); },
        async write(path: string, value: string) { writes.set(path, value); },
        async mkdir(path: string) { folders.add(path); },
        async remove(path: string) { writes.delete(path); },
        async rename(from: string, to: string) { writes.set(to, writes.get(from)!); writes.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      leftSplit: dock(), rightSplit: dock(), rootSplit: {}, activeLeaf: null, centerLeaf: null,
      on(name: string, cb: any) { const s = workspaceEvents.get(name) ?? new Set(); s.add(cb); workspaceEvents.set(name, s); return { off: () => s.delete(cb) }; },
      offref(ref: any) { ref.off(); },
      onLayoutReady(cb: any) { cb(); },
      getMostRecentLeaf() { return this.centerLeaf; },
      requestSaveLayout() {},
      getLeaf() { return { setViewState: async () => {} }; },
      openLinkText: async () => {},
      revealLeaf: async () => {},
      setActiveLeaf(next: any) { this.activeLeaf = next; },
    },
  };

  const store = new Store({
    app,
    loadData: async () => structuredClone(disk),
    saveData: async (value: any) => { disk = structuredClone(value); },
  } as any);
  await store.load();
  store.settings.scale = 0.8;
  const set = store.createStudySet("TOC Dedup Audit", [delta.path]);
  const canvasId = store.activeCanvasId!;
  set.scene = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };

  let view: StudyWorkspaceView;
  const plugin: any = {
    app, store, viewEvents: {}, activeReader: null, studyWorkspace: null,
    openDocument: async (file: TFile) => view.openFile(file),
    refreshMindmap() { view?.refresh(); },
    refreshSidebar() { view?.refresh(); },
    ensureSplitLayout: async () => {},
  };
  const leaf: any = {
    app, getRoot: () => app.workspace.rootSplit,
    setViewState: async () => {},
    getViewState: () => ({ type: "margin-study-workspace" }),
    updateHeader() {},
  };
  view = new StudyWorkspaceView(leaf, plugin);
  view.load();
  view.containerEl.firstElementChild!.classList.add("view-header-title");
  leaf.view = view;
  app.workspace.activeLeaf = app.workspace.centerLeaf = leaf;
  await view.setState({ tabs: [{ path: delta.path }], activePath: delta.path });
  await view.onOpen();
  await frame();

  const root = view.contentEl;
  const reader = view.getReader() as ReaderView;
  await reader.setEditableOutline(TOC_ITEMS);

  button(root, "文档目录与书签").click();
  const nav = root.querySelector<HTMLElement>('[aria-label="书页查找"]')!;
  await until(() => nav.querySelector('[aria-label="第一章 总则"]'), "TOC entries did not render");

  const oldCards = store.cards.length;
  const oldNodes = store.nodes.length;
  button(nav, "目录转脑图").click();
  await until(() => store.nodes.length === oldNodes + TOC_ITEMS.length, "outlineToMindmap did not create expected nodes");

  const createdNodes = store.nodes.slice(oldNodes);
  const createdCards = store.cards.slice(oldCards);
  await until(
    () => createdNodes.every((n) => {
      const el = root.querySelector<HTMLElement>(\`.ms-node[data-id="\${n.id}"]\`);
      return el && el.querySelectorAll("[data-field]").length > 0 && (el.querySelector("[data-field]")?.textContent ?? "").trim().length > 0;
    }),
    "Mindmap TOC nodes did not render in DOM",
  );
  await frame();
  await frame();

  // Assertion A: Inspect every newly created kind:"toc" node in MindmapRenderer
  const tocNodeInspections = createdNodes.map((n) => {
    const el = root.querySelector<HTMLElement>(\`.ms-node[data-id="\${n.id}"]\`)!;
    const card = store.getCard(n.cardId!);
    return {
      expectedTitle: n.title,
      kind: n.kind,
      cardTitle: card?.title,
      cardFront: card?.front,
      ...inspectMindmapNode(el),
    };
  });

  const assertionA = {
    name: "A: 新建目录转脑图每个 kind:toc 节点仅渲染 1 个 title 块、1 行文本且与 item.title 逐字相等",
    passed: tocNodeInspections.every(
      (item) =>
        item.kind === "toc" &&
        item.fieldCount === 1 &&
        item.fieldNames[0] === "title" &&
        item.lineCount === 1 &&
        item.renderedText === item.expectedTitle &&
        item.cloneLineCount === 1 &&
        item.cloneText === item.expectedTitle,
    ),
    details: tocNodeInspections,
  };

  // Also check DocumentNavigation "卡片" tab does not show blank cards for empty front
  button(root.querySelector('[aria-label="书页查找方式"]')!, "卡片").click();
  await until(
    () => createdCards.every((c) => {
      const row = nav.querySelector<HTMLElement>(\`.ms-document-source-card[data-card-id="\${c.id}"]\`);
      return row && (row.textContent ?? "").trim().length > 0;
    }),
    "DocumentNavigation cards tab did not render TOC cards",
  );
  const docNavCardTexts = createdCards.map((c) => {
    const row = nav.querySelector<HTMLElement>(\`.ms-document-source-card[data-card-id="\${c.id}"]\`)!;
    return { id: c.id, ariaLabel: row.getAttribute("aria-label"), text: (row.textContent ?? "").trim() };
  });

  // Assertion B: Count, uniqueness, hierarchy, page anchors, and single-tx undo
  const nodeByTitle = new Map(createdNodes.map((n) => [n.title, n]));
  const renderedSet = new Set(tocNodeInspections.map((item) => item.renderedText));
  const annotations = await store.loadAnnotations(delta.path);
  const hierarchyOk =
    nodeByTitle.get("第一章 总则")?.parentId === null &&
    nodeByTitle.get("1.1 适用范围")?.parentId === nodeByTitle.get("第一章 总则")?.id &&
    nodeByTitle.get("1.2 基本原则")?.parentId === nodeByTitle.get("第一章 总则")?.id &&
    nodeByTitle.get("第二章 实施")?.parentId === null;
  const anchorsOk = TOC_ITEMS.every((item) => {
    const node = nodeByTitle.get(item.title);
    const card = node?.cardId ? store.getCard(node.cardId) : undefined;
    const ann = card?.anchorAnnId ? annotations.find((a) => a.id === card.anchorAnnId) : undefined;
    return !!card && card.page === item.page && !!ann && ann.page === item.page && ann.rects?.[0]?.x === item.rects[0].x;
  });
  const docNavOk = docNavCardTexts.every((item, idx) => item.ariaLabel === TOC_ITEMS[idx].title && item.text === TOC_ITEMS[idx].title);

  // Save screenshot state before undo! Expose a helper so outer script can take screenshot of the mindmap with TOC + legacy nodes.
  // First add Assertion C (legacy 1.5.7 dual-written TOC card) and Assertion D (non-TOC normal cards) BEFORE undo,
  // or test undo first then re-add for screenshot? Better: test undo in Assertion B after taking screenshot!
  // Let's mount a board container alongside or below for Assertion C & D, and expose screenshot trigger!

  // First let's construct Assertion C & D cards in store (without mutating createdNodes yet)
  // Wait: if we call undoLibraryChange(), it undoes the LAST libraryTransaction ("目录转脑图"), so we MUST call undoLibraryChange() BEFORE adding C/D cards,
  // OR add C/D via direct store.addCard/addNode AFTER testing undo!
  // Let's keep screenshot of the 4 newly converted TOC nodes RIGHT NOW while they are on screen!
  (window as any).__readyForScreenshot = true;
  await new Promise<void>((resolve) => {
    (window as any).__continueAfterScreenshot = resolve;
  });

  // Now test single-transaction undo for Assertion B
  const undoResult = store.undoLibraryChange();
  const undoOk = undoResult === true && store.nodes.length === oldNodes && store.cards.length === oldCards;

  const assertionB = {
    name: "B: 数量相等、节点文本唯一、父子层级/页码锚点/单事务撤销与文档导航卡片页签均 intact",
    passed:
      createdNodes.length === TOC_ITEMS.length &&
      createdCards.length === TOC_ITEMS.length &&
      renderedSet.size === TOC_ITEMS.length &&
      hierarchyOk &&
      anchorsOk &&
      docNavOk &&
      undoOk,
    details: {
      createdNodeCount: createdNodes.length,
      createdCardCount: createdCards.length,
      uniqueRenderedCount: renderedSet.size,
      hierarchyOk,
      anchorsOk,
      docNavOk,
      undoOk,
    },
  };

  // 历史目录从第 1 级起算，画布已经有一张带原文按钮的高卡。
  store.addCard({ id: "existing-card", docPath: delta.path, type: "excerpt", title: "既有卡片",
    front: "长摘录内容。".repeat(40), tags: [], links: [], createdAt: new Date().toISOString() });
  store.addNode({ id: "existing-node", cardId: "existing-card", canvasId, parentId: null,
    title: "既有卡片", collapsed: false, x: 340, y: 80 });
  const legacyOutline = TOC_ITEMS.map(item => ({ ...item, level: item.level + 1 }));
  store.updateDocMeta(delta.path, { documentOutline: legacyOutline });
  button(root.querySelector('[aria-label="书页查找方式"]')!, "目录").click();
  await frame();
  const loadedOutline = await reader.getEditableOutline();
  const selectNode = (id: string) => root.querySelector<HTMLElement>('.ms-node[data-id="' + id + '"]')!;
  await until(() => selectNode("existing-node") && nav.querySelector('[aria-label="目录转脑图"]'), "Placement fixture did not render");
  const beforeBatch = JSON.stringify(store.nodes);
  const beforeCardIds = store.cards.map(card => card.id);
  const beforeAnnotations = await store.loadAnnotations(delta.path);
  const batches: typeof createdNodes[] = [];
  for (let index = 0; index < 2; index++) {
    const before = store.nodes.length;
    button(nav, "目录转脑图").click();
    await until(() => store.nodes.length === before + legacyOutline.length, "TOC batch did not create expected nodes");
    batches.push(store.nodes.slice(before));
    await until(() => batches[index].every(node => selectNode(node.id)?.querySelector(".ms-node-source")), "TOC source buttons did not render");
  }
  const placed = ["existing-node", ...batches.flat().map(node => node.id)].map(selectNode);
  const sourcesPlaced = placed.map(node => node.querySelector<HTMLButtonElement>(".ms-node-source")!);
  const overlaps = (elements: HTMLElement[]) => {
    const boxes = elements.map(element => element.getBoundingClientRect());
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top));
  };
  const nodeOverlaps = overlaps(placed).length, sourceOverlaps = overlaps(sourcesPlaced).length;
  // 逐张滚到可视区，再验证原文按钮中心的实际命中对象。
  button(root, "文档目录与书签").click();
  let hits = 0;
  for (const source of sourcesPlaced) {
    source.scrollIntoView({ block: "center", inline: "center" });
    await frame();
    const rect = source.getBoundingClientRect();
    if (source.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) hits++;
  }
  const undoSecond = store.undoLibraryChange()
    && batches[0].every(node => store.getNode(node.id))
    && batches[1].every(node => !store.getNode(node.id) && !store.getCard(node.cardId!));
  const undoFirst = store.undoLibraryChange()
    && JSON.stringify(store.nodes) === beforeBatch
    && JSON.stringify(store.cards.map(card => card.id)) === JSON.stringify(beforeCardIds)
    && JSON.stringify(await store.loadAnnotations(delta.path)) === JSON.stringify(beforeAnnotations);
  const oneBased = loadedOutline?.[0]?.level === 1;
  const assertionE = {
    name: "E: 非空画布连续导入两批 1-based 目录，卡片与原文按钮零重叠且逐批撤销",
    passed: oneBased && nodeOverlaps === 0 && sourceOverlaps === 0 && hits === sourcesPlaced.length && undoSecond && undoFirst,
    details: { oneBased, nodeOverlaps, sourceOverlaps, hits, buttons: sourcesPlaced.length, undoSecond, undoFirst },
  };
  store.removeNodes(["existing-node"]);

  // Assertion C: Legacy 1.5.7 dual-written TOC card (title === front === "旧库章节")
  store.addCard({
    id: "legacy-toc-card",
    docPath: delta.path,
    type: "excerpt",
    title: "旧库章节",
    front: "旧库章节",
    tags: [],
    links: [],
    createdAt: "2026-10-15T00:00:00Z",
  });
  store.addNode({
    id: "legacy-toc-node",
    cardId: "legacy-toc-card",
    canvasId,
    parentId: null,
    title: "旧库章节",
    kind: "toc",
    collapsed: false,
    x: 80,
    y: 80,
  });

  // Assertion D: Non-TOC normal cards + TOC card with distinct merged excerpt
  store.addCard({
    id: "normal-ab-card",
    docPath: delta.path,
    type: "excerpt",
    title: "标题A",
    front: "正文B",
    tags: [],
    links: [],
    createdAt: "2026-10-15T00:00:01Z",
  });
  store.addNode({
    id: "normal-ab-node",
    cardId: "normal-ab-card",
    canvasId,
    parentId: null,
    title: "标题A",
    collapsed: false,
    x: 360,
    y: 80,
  });

  store.addCard({
    id: "normal-same-card",
    docPath: delta.path,
    type: "excerpt",
    title: "普通同文",
    front: "普通同文",
    tags: [],
    links: [],
    createdAt: "2026-10-15T00:00:02Z",
  });
  store.addNode({
    id: "normal-same-node",
    cardId: "normal-same-card",
    canvasId,
    parentId: null,
    title: "普通同文",
    collapsed: false,
    x: 360,
    y: 220,
  });

  store.addCard({
    id: "toc-merged-card",
    docPath: delta.path,
    type: "excerpt",
    title: "合并章节",
    front: "后续合并摘录",
    tags: [],
    links: [],
    createdAt: "2026-10-15T00:00:03Z",
  });
  store.addNode({
    id: "toc-merged-node",
    cardId: "toc-merged-card",
    canvasId,
    parentId: null,
    title: "合并章节",
    kind: "toc",
    collapsed: false,
    x: 80,
    y: 220,
  });

  plugin.refreshMindmap();
  await until(
    () =>
      ["legacy-toc-node", "normal-ab-node", "normal-same-node", "toc-merged-node"].every((id) => {
        const el = root.querySelector<HTMLElement>(\`.ms-node[data-id="\${id}"]\`);
        return el && el.querySelectorAll("[data-field]").length > 0 && (el.querySelector("[data-field]")?.textContent ?? "").trim().length > 0;
      }),
    "Legacy and normal nodes did not render in MindmapRenderer",
  );
  await frame();
  await frame();

  // Mount CardBoardRenderer in real DOM
  const boardHost = document.createElement("div");
  boardHost.id = "board-audit-host";
  document.body.append(boardHost);
  const board = new CardBoardRenderer(plugin, { nativeChrome: true });
  board.mount(boardHost);
  await until(
    () =>
      ["legacy-toc-card", "normal-ab-card", "normal-same-card", "toc-merged-card"].every((id) => {
        const el = boardHost.querySelector<HTMLElement>(\`.ms-board-card[data-card-id="\${id}"]\`);
        return el && (el.querySelector(".ms-board-card-title")?.textContent ?? "").trim().length > 0;
      }),
    "CardBoardRenderer did not render cards",
  );
  await frame();
  await frame();

  const legacyMindmap = inspectMindmapNode(root.querySelector<HTMLElement>('.ms-node[data-id="legacy-toc-node"]')!);
  const legacyBoard = inspectBoardCard(boardHost, "legacy-toc-card");
  const legacyDiskIntact = store.getCard("legacy-toc-card")?.front === "旧库章节" && store.getCard("legacy-toc-card")?.title === "旧库章节";

  const assertionC = {
    name: "C: 旧库 1.5.7 双写 toc 卡片在脑图仅渲染 1 个 title 块、在看板仅渲染 1 个 title 且不改写磁盘数据",
    passed:
      legacyDiskIntact &&
      legacyMindmap.fieldCount === 1 &&
      legacyMindmap.fieldNames[0] === "title" &&
      legacyMindmap.lineCount === 1 &&
      legacyMindmap.renderedText === "旧库章节" &&
      !!legacyBoard &&
      legacyBoard.titleCount === 1 &&
      legacyBoard.titles[0] === "旧库章节" &&
      legacyBoard.excerptCount === 0,
    details: { legacyDiskIntact, legacyMindmap, legacyBoard },
  };

  const normalAbMindmap = inspectMindmapNode(root.querySelector<HTMLElement>('.ms-node[data-id="normal-ab-node"]')!);
  const normalAbBoard = inspectBoardCard(boardHost, "normal-ab-card");
  const normalSameMindmap = inspectMindmapNode(root.querySelector<HTMLElement>('.ms-node[data-id="normal-same-node"]')!);
  const normalSameBoard = inspectBoardCard(boardHost, "normal-same-card");
  const tocMergedMindmap = inspectMindmapNode(root.querySelector<HTMLElement>('.ms-node[data-id="toc-merged-node"]')!);
  const tocMergedBoard = inspectBoardCard(boardHost, "toc-merged-card");

  const assertionD = {
    name: "D: 非目录普通卡片（含 title===front）与含不同正文的 toc 卡片零回归",
    passed:
      normalAbMindmap.fieldCount === 2 &&
      normalAbMindmap.fieldNames.join(",") === "title,excerpt" &&
      normalAbMindmap.fieldTexts.join("|") === "标题A|正文B" &&
      !!normalAbBoard &&
      normalAbBoard.titleCount === 1 &&
      normalAbBoard.excerptCount === 1 &&
      normalSameMindmap.fieldCount === 2 &&
      normalSameMindmap.fieldNames.join(",") === "title,excerpt" &&
      normalSameMindmap.fieldTexts.join("|") === "普通同文|普通同文" &&
      !!normalSameBoard &&
      normalSameBoard.titleCount === 1 &&
      normalSameBoard.excerptCount === 1 &&
      tocMergedMindmap.fieldCount === 2 &&
      tocMergedMindmap.fieldTexts.join("|") === "合并章节|后续合并摘录" &&
      !!tocMergedBoard &&
      tocMergedBoard.titleCount === 1 &&
      tocMergedBoard.excerptCount === 1,
    details: {
      normalAbMindmap,
      normalAbBoard,
      normalSameMindmap,
      normalSameBoard,
      tocMergedMindmap,
      tocMergedBoard,
    },
  };

  board.dispose();
  boardHost.remove();
  await view.onClose();
  view.unload();
  await store.flush();

  (window as any).__suiteReport = {
    assertions: [assertionA, assertionB, assertionC, assertionD, assertionE],
    passed: [assertionA, assertionB, assertionC, assertionD, assertionE].every((a) => a.passed),
  };
  (window as any).__done = true;
}

runSuite().catch((error) => {
  (window as any).__fatal = String(error?.stack || error);
  (window as any).__done = true;
});
`;

await writeFile(join(temporary, "fixture.ts"), fixtureSource);
await writeFile(join(temporary, "obsidian-fixture.ts"), await readFile(join(workspaceDir, "obsidian-fixture.txt"), "utf8"));
await writeFile(
  join(temporary, "fakePdf.ts"),
  (await readFile(join(project, "src/documents/acceptance-fixtures/fakePdf.txt"), "utf8")) +
    "\nexport async function initPdfWorker() {}\n",
);
await writeFile(
  join(temporary, "fakeMammoth.ts"),
  await readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8"),
);
const deltaHash = createHash("sha256").update("Delta.pdf").digest("hex");
await writeFile(
  join(temporary, "crypto.ts"),
  `export function createHash(){let input;return{update(v){input=v;return this;},digest(){return input==="Delta.pdf"?${JSON.stringify(deltaHash)}:"0".repeat(64);}}}`,
);
await writeFile(
  join(temporary, "unused-network.ts"),
  "export function request(){throw new Error('Network disabled in synthetic fixture');}",
);

const styles = await Promise.all(
  [
    "src/styles/styles-base.css",
    "src/styles/styles-reader.css",
    "src/styles/styles-mindmap.css",
    "src/styles/styles-organize.css",
    "src/styles/styles-workspace.css",
  ].map((name) => readFile(join(project, name), "utf8")),
);
await writeFile(join(temporary, "styles.css"), styles.join("\n"));
await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>MarginStudy TOC Mindmap Dedup Acceptance</title><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%;background:#f6f6f6;color:#222}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>`,
);

await build({
  entryPoints: [join(temporary, "fixture.ts")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "chrome120",
  outfile: join(temporary, "fixture.js"),
  plugins: [
    {
      name: "toc-dedup-synthetic-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
        builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: join(temporary, "fakePdf.ts") }));
      },
    },
  ],
});

const allowed = new Set(["index.html", "fixture.js", "styles.css"]);
const server = createServer(async (req, res) => {
  const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
  if (!allowed.has(name)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8",
  );
  res.end(await readFile(join(temporary, name)));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const session = `marginstudy-toc-dedup-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);

try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1440", "900");
  await browser("open", `http://127.0.0.1:${server.address().port}`);

  const deadline = Date.now() + 60000;
  let tookScreenshot = false;
  for (;;) {
    const snap = JSON.parse(
      (await browser("eval", "({ready:!!window.__readyForScreenshot,done:!!window.__done,fatal:window.__fatal||null})")).stdout,
    );
    if (snap.ready && !tookScreenshot) {
      tookScreenshot = true;
      if (screenshotPath) {
        await mkdir(dirname(screenshotPath), { recursive: true });
        await browser("screenshot", screenshotPath);
      }
      await browser("eval", "window.__continueAfterScreenshot && window.__continueAfterScreenshot()");
    }
    if (snap.done || snap.fatal || Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }

  const finalState = JSON.parse(
    (await browser("eval", "({done:!!window.__done,fatal:window.__fatal||null,report:window.__suiteReport||null})")).stdout,
  );
  if (finalState.fatal) {
    throw new Error(`TOC dedup fixture fatal error: ${finalState.fatal}`);
  }
  if (!finalState.report) {
    throw new Error("TOC dedup fixture timed out without report");
  }

  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, JSON.stringify(finalState.report, null, 2));
  }

  for (const item of finalState.report.assertions) {
    console.log(`${item.passed ? "PASS" : "FAIL"} ${item.name}`);
    if (!item.passed) {
      console.error(JSON.stringify(item.details, null, 2));
    }
  }

  const passedCount = finalState.report.assertions.filter((a) => a.passed).length;
  const totalCount = finalState.report.assertions.length;
  console.log(`TOC mindmap dedup acceptance: ${passedCount}/${totalCount} passed`);
  if (!finalState.report.passed) {
    process.exitCode = 1;
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
