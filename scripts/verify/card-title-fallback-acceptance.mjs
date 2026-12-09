/**
 * [INPUT]: Store、openGlobalSearch、renderCardList、SidebarView、exportMarkdown、exportHtml 与默认浏览器验收后端，零私有夹具依赖。
 * [OUTPUT]: 执行 R2-BUG-03 断言 1–4（全局搜索「卡片与批注」与「脑图」命中空 front 标题卡、卡片列表非空渲染与标题过滤、侧栏待复习与 Markdown/HTML 导出非空无裸空项、普通摘录卡/闪卡/图片卡零回归），可选输出 JSON 报告。
 * [POS]: 常驻公开验收套件 card-title-fallback，防止空 front 标题型卡片（如目录转脑图卡片）在搜索/卡片列表/侧栏/导出出现空白或不可搜回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-card-title-fallback-")));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const reportPath = argValue("--report") ? resolve(argValue("--report")) : null;

const fixtureSource = `
import { Store } from "${project}/src/model/store";
import { openGlobalSearch } from "${project}/src/search/globalSearch";
import { renderCardList, isDueCard } from "${project}/src/cards/cardView";
import { SidebarView } from "${project}/src/sidebar/sidebarView";
import { exportMarkdown, exportHtml } from "${project}/src/export/exporter";
import { TFile } from "obsidian";

const root = document.querySelector("#fixtures") as HTMLElement;
(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

async function until(check: () => any, message: string, timeoutMs = 4000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(message);
    await tick();
  }
}

async function runSuite() {
  let disk: any = {};
  const files = new Map<string, { file: TFile; content: string }>();
  const writes = new Map<string, string>();
  const folders = new Set<string>();

  const delta = new TFile("Delta.pdf", 128);
  files.set(delta.path, { file: delta, content: "" });

  const app: any = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...files.values()].map((v) => v.file),
      getAbstractFileByPath: (path: string) => files.get(path)?.file ?? null,
      async read(file: TFile) { return files.get(file.path)?.content ?? ""; },
      async create(path: string, content: string) {
        const f = new TFile(path, content.length);
        files.set(path, { file: f, content });
        return f;
      },
      async modify(file: TFile, content: string) {
        files.set(file.path, { file, content });
      },
      getResourcePath: (file: TFile) => "/synthetic-resource/" + encodeURIComponent(file.path),
      on() { return { off() {} }; },
      adapter: {
        async exists(path: string) { return writes.has(path) || files.has(path) || folders.has(path); },
        async read(path: string) { if (!writes.has(path)) throw new Error("Missing " + path); return writes.get(path); },
        async write(path: string, value: string) { writes.set(path, value); },
        async mkdir(path: string) { folders.add(path); },
        async remove(path: string) { writes.delete(path); },
        async rename(from: string, to: string) { writes.set(to, writes.get(from)!); writes.delete(from); },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    commands: { commands: {} },
    workspace: {
      on() { return { off() {} }; },
      offref() {},
      onLayoutReady(cb: any) { cb(); },
      getLeavesOfType: () => [],
      getMostRecentLeaf: () => null,
      openLinkText: async () => {},
      revealLeaf: async () => {},
    },
  };

  const store = new Store({
    app,
    loadData: async () => structuredClone(disk),
    saveData: async (value: any) => { disk = structuredClone(value); },
  } as any);
  await store.load();
  const studySet = store.createStudySet("Card Title Fallback Audit", [delta.path]);
  const canvasId = store.activeCanvasId!;

  const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  const tocCard: any = {
    id: "card-toc-1",
    docPath: delta.path,
    type: "excerpt",
    title: "第一章 总则",
    front: "",
    back: "",
    inReview: true,
    reviewQuestion: { mode: "title" },
    links: [],
    tags: [],
    createdAt: "2026-11-30T10:00:00.000Z",
  };
  store.addCard(tocCard);
  store.addNode({
    id: "node-toc-1",
    canvasId,
    cardId: tocCard.id,
    title: "第一章 总则",
    kind: "toc",
    parentId: null,
    x: 40,
    y: 40,
    docPath: delta.path,
  } as any);

  const normalCard: any = {
    id: "card-normal-1",
    docPath: delta.path,
    type: "excerpt",
    title: "自定义标题",
    front: "正文内容",
    back: "",
    links: [],
    tags: ["普通"],
    createdAt: "2026-11-30T10:01:00.000Z",
  };
  store.addCard(normalCard);

  const flashCard: any = {
    id: "card-flash-1",
    docPath: delta.path,
    type: "flashcard",
    title: "闪卡标题",
    front: "什么是法考？",
    back: "国家统一法律职业资格考试",
    inReview: true,
    links: [],
    tags: ["闪卡"],
    createdAt: "2026-11-30T10:02:00.000Z",
  };
  store.addCard(flashCard);

  const imageCard: any = {
    id: "card-img-1",
    docPath: delta.path,
    type: "excerpt",
    title: "图片卡标题",
    front: "",
    back: "",
    image: TINY_PNG,
    excerptBlocks: [{ id: "blk-img-1", image: TINY_PNG, createdAt: "2026-11-30T10:03:00.000Z" }],
    links: [],
    tags: [],
    createdAt: "2026-11-30T10:03:00.000Z",
  };
  store.addCard(imageCard);
  store.enqueueReview([tocCard.id, flashCard.id], canvasId);

  await store.flush();

  const plugin: any = {
    app,
    store,
    manifest: { id: "margin-study" },
    activeReader: { getFilePath: () => delta.path },
    sidebar: null,
    refreshMindmap() {},
    refreshSidebar() {},
  };

  // =========================================================================
  // Assertion 1: Global search "卡片与批注" & "脑图"
  // =========================================================================
  openGlobalSearch(plugin, () => null, false);
  const modal = document.querySelector<HTMLElement>(".ms-modal")!;
  const searchInput = modal.querySelector<HTMLInputElement>('[aria-label="搜索关键词"]')!;
  const getTab = (label: string) =>
    [...modal.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === label)!;
  const resultList = modal.querySelector<HTMLElement>(".ms-search-categories")!.nextElementSibling as HTMLElement;

  const setSearchQuery = async (value: string) => {
    searchInput.value = value;
    searchInput.dispatchEvent(new Event("input"));
    // Trigger immediate draw via clicking active tab or waiting for debounce result
    const activeTab = modal.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    activeTab.click();
    await until(
      () => resultList.querySelector(".ms-card, .ms-search-result, p"),
      "Global search did not render results for query: " + value,
    );
    await frame();
  };

  // 1a. Mindmap tab still matches TOC node
  getTab("脑图").click();
  await setSearchQuery("第一章");
  const mindmapHits = [...resultList.querySelectorAll<HTMLElement>(".ms-search-result")].map((el) =>
    (el.querySelector(".ms-card-front")?.textContent ?? "").trim(),
  );

  // 1b. "卡片与批注" tab matches empty-front TOC card by title
  getTab("卡片与批注").click();
  await until(
    () => resultList.querySelector(".ms-card, p"),
    "Legacy card search did not render",
  );
  await frame();
  const legacyTocHits = [...resultList.querySelectorAll<HTMLElement>(".ms-card")].map((el) => ({
    type: (el.querySelector(".ms-card-type")?.textContent ?? "").trim(),
    title: (el.querySelector(".ms-card-front")?.textContent ?? "").trim(),
    sub: (el.querySelector(".ms-muted")?.textContent ?? "").trim(),
  }));

  // 1c. "卡片与批注" tab for normal card still displays front
  await setSearchQuery("正文内容");
  const legacyNormalHits = [...resultList.querySelectorAll<HTMLElement>(".ms-card")].map((el) => ({
    title: (el.querySelector(".ms-card-front")?.textContent ?? "").trim(),
  }));

  document.querySelectorAll(".ms-modal-bg").forEach((el) => el.remove());

  const assertion1 = {
    name: "1: 全局搜索「卡片与批注」命中空 front 目录卡且标题 === 第一章 总则，脑图页签正常",
    passed:
      legacyTocHits.length === 1 &&
      legacyTocHits[0].title === "第一章 总则" &&
      mindmapHits.length === 1 &&
      mindmapHits[0] === "第一章 总则",
    details: { mindmapHits, legacyTocHits, legacyNormalHits },
  };

  // =========================================================================
  // Assertion 2: Card list (renderCardList) non-blank & searchable by title
  // =========================================================================
  const listHost = document.createElement("div");
  listHost.id = "card-list-host";
  root.append(listHost);
  renderCardList(listHost, plugin);

  // Wait until renderMarkdown has painted the normal card's front
  await until(
    () => {
      const el = listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${normalCard.id}"] .ms-card-front\`);
      return el && (el.textContent ?? "").trim().length > 0;
    },
    "Card list did not finish rendering normal card",
  );
  await frame();

  const tocCardFrontText = (
    listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${tocCard.id}"] .ms-card-front\`)?.textContent ?? ""
  ).trim();
  const normalCardFrontText = (
    listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${normalCard.id}"] .ms-card-front\`)?.textContent ?? ""
  ).trim();
  const flashCardFrontText = (
    listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${flashCard.id}"] .ms-card-front\`)?.textContent ?? ""
  ).trim();
  const flashCardBackText = (
    listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${flashCard.id}"] .ms-card-back\`)?.textContent ?? ""
  ).trim();
  const imageCardEl = listHost.querySelector<HTMLElement>(\`.ms-card[data-card-id="\${imageCard.id}"]\`)!;
  const imageCardImgCount = imageCardEl.querySelectorAll(".ms-card-img img").length;
  const imageCardFrontCount = imageCardEl.querySelectorAll(".ms-card-front").length;

  const listSearch = listHost.querySelector<HTMLInputElement>("input.ms-search")!;
  const waitForListSearch = () => new Promise<void>(resolve => setTimeout(resolve, 120));
  listSearch.value = "第一章";
  listSearch.dispatchEvent(new Event("input"));
  await waitForListSearch();
  const matchedCardIds = [...listHost.querySelectorAll<HTMLElement>(".ms-card[data-card-id]")].map(
    (el) => el.dataset.cardId ?? "",
  );

  listSearch.value = "不存在的词XYZ999";
  listSearch.dispatchEvent(new Event("input"));
  await waitForListSearch();
  const unmatchedCount = listHost.querySelectorAll(".ms-card[data-card-id]").length;

  listSearch.value = "";
  listSearch.dispatchEvent(new Event("input"));
  await waitForListSearch();

  const assertion2 = {
    name: "2: 卡片列表 .ms-card-front 含「第一章 总则」且搜索「第一章」命中 1、不匹配词命中 0",
    passed:
      tocCardFrontText.includes("第一章 总则") &&
      matchedCardIds.length === 1 &&
      matchedCardIds[0] === tocCard.id &&
      unmatchedCount === 0,
    details: {
      tocCardFrontText,
      matchedCardIds,
      unmatchedCount,
    },
  };

  // =========================================================================
  // Assertion 3: Sidebar review list & Markdown/HTML export non-empty
  // =========================================================================
  const tocDueCheck = isDueCard(plugin, tocCard);
  const sidebarLeaf: any = {
    app,
    getViewState: () => ({ type: "margin-study-sidebar" }),
    setViewState: async () => {},
  };
  const sidebarView = new SidebarView(sidebarLeaf, plugin);
  root.append(sidebarView.containerEl);
  await sidebarView.onOpen();
  sidebarView.setTab("review");
  await frame();

  const sidebarReviewFronts = [
    ...sidebarView.containerEl.querySelectorAll<HTMLElement>(".ms-sidebar-body .ms-card .ms-card-front"),
  ].map((el) => (el.textContent ?? "").trim());

  await exportMarkdown(plugin, delta.path);
  await exportHtml(plugin, delta.path);

  const exportedMd = files.get("Delta.mstudy.md")?.content ?? "";
  const exportedHtml = files.get("Delta.mstudy.html")?.content ?? "";

  const excerptsStart = exportedMd.indexOf("### 摘录卡");
  const commentsStart = exportedMd.indexOf("### 评论卡");
  const mdExcerptsSection =
    excerptsStart >= 0 && commentsStart > excerptsStart ? exportedMd.slice(excerptsStart, commentsStart) : "";
  const mdHasTocTitle = mdExcerptsSection.includes("- 第一章 总则");
  const mdHasBareEmptyItem = /(?:^|\\n)- \\n/.test(exportedMd) || /^-[ \\t]*$/m.test(exportedMd);
  const htmlHasTocTitle = exportedHtml.includes('<div class="card">第一章 总则</div>');
  const htmlHasEmptyCard = exportedHtml.includes('<div class="card"></div>');

  await sidebarView.onClose();

  const assertion3 = {
    name: "3: 侧栏待复习与 Markdown/HTML 导出含「第一章 总则」且无裸空项",
    passed:
      tocDueCheck &&
      sidebarReviewFronts.some((t) => t.includes("第一章 总则")) &&
      sidebarReviewFronts.every((t) => t.length > 0) &&
      mdHasTocTitle &&
      !mdHasBareEmptyItem &&
      htmlHasTocTitle &&
      !htmlHasEmptyCard,
    details: {
      tocDueCheck,
      sidebarReviewFronts,
      mdHasTocTitle,
      mdHasBareEmptyItem,
      htmlHasTocTitle,
      htmlHasEmptyCard,
      exportedMdSnippet: exportedMd.slice(exportedMd.indexOf("## 卡片")),
    },
  };

  // =========================================================================
  // Assertion 4: Non-empty front cards (normal excerpt, flashcard, image card) zero regression
  // =========================================================================
  const assertion4 = {
    name: "4: 普通摘录卡、闪卡、图片卡渲染/搜索/导出与基线一致（零回归）",
    passed:
      legacyNormalHits.length === 1 &&
      legacyNormalHits[0].title === "正文内容" &&
      normalCardFrontText === "正文内容" &&
      flashCardFrontText === "什么是法考？" &&
      flashCardBackText.includes("国家统一法律职业资格考试") &&
      imageCardImgCount === 1 &&
      imageCardFrontCount === 0 &&
      exportedMd.includes("- 正文内容") &&
      exportedMd.includes("- 什么是法考？ :: 国家统一法律职业资格考试") &&
      exportedHtml.includes('<div class="card">正文内容</div>') &&
      exportedHtml.includes('<div class="card">什么是法考？ :: 国家统一法律职业资格考试</div>'),
    details: {
      legacyNormalHits,
      normalCardFrontText,
      flashCardFrontText,
      flashCardBackText,
      imageCardImgCount,
      imageCardFrontCount,
      mdHasNormal: exportedMd.includes("- 正文内容"),
      mdHasFlash: exportedMd.includes("- 什么是法考？ :: 国家统一法律职业资格考试"),
      htmlHasNormal: exportedHtml.includes('<div class="card">正文内容</div>'),
      htmlHasFlash: exportedHtml.includes('<div class="card">什么是法考？ :: 国家统一法律职业资格考试</div>'),
    },
  };

  await store.flush();

  (window as any).__suiteReport = {
    assertions: [assertion1, assertion2, assertion3, assertion4],
    passed: [assertion1, assertion2, assertion3, assertion4].every((a) => a.passed),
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
await writeFile(
  join(temporary, "crypto.ts"),
  `export function createHash(){return{update(){return this;},digest(){return "0".repeat(64);}}}`,
);
await writeFile(
  join(temporary, "unused-network.ts"),
  "export function request(){throw new Error('Network disabled in synthetic fixture');}",
);

await writeFile(
  join(temporary, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>MarginStudy Card Title Fallback Acceptance</title><main id="fixtures"></main><script type="module" src="/fixture.js"></script>`,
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
      name: "card-title-fallback-synthetic-adapters",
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

const allowed = new Set(["index.html", "fixture.js"]);
const server = createServer(async (req, res) => {
  const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
  if (!allowed.has(name)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8");
  res.end(await readFile(join(temporary, name)));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const session = `marginstudy-card-title-fallback-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);

try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "800");
  await browser("open", `http://127.0.0.1:${server.address().port}`);

  const deadline = Date.now() + 60000;
  for (;;) {
    const snap = JSON.parse(
      (await browser("eval", "({done:!!window.__done,fatal:window.__fatal||null})")).stdout,
    );
    if (snap.done || snap.fatal || Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }

  const finalState = JSON.parse(
    (await browser("eval", "({done:!!window.__done,fatal:window.__fatal||null,report:window.__suiteReport||null})")).stdout,
  );
  if (finalState.fatal) {
    throw new Error(`Card title fallback fixture fatal error: ${finalState.fatal}`);
  }
  if (!finalState.report) {
    throw new Error("Card title fallback fixture timed out without report");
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
  console.log(`Card title fallback acceptance: ${passedCount}/${totalCount} passed`);
  if (!finalState.report.passed) {
    process.exitCode = 1;
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
