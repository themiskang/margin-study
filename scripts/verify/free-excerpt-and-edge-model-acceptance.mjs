/**
 * [INPUT]: 合成 Obsidian 宿主、公开 PDF 夹具、Store 和发布门禁报告。
 * [OUTPUT]: 自由摘录、连线模型、构建保真与发布回归的 FX-01 至 FX-12 断言。
 * [POS]: 公开套件验证功能。发布阶段核对已完成的构建和串行回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const evidence = process.env.MARGINSTUDY_FX_EVIDENCE;
const results = new Map();
const read = path => readFile(join(project, path), "utf8");
const json = async path => JSON.parse(await readFile(path, "utf8"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function check(id, run) {
  try {
    const detail = await run();
    results.set(id, true);
    console.log("PASS " + id + " " + JSON.stringify(detail));
    if (evidence) {
      const log = id + ".log";
      await writeFile(join(evidence, log), JSON.stringify({ id, passed: true, detail }, null, 2) + "\n");
      if (evidenceProgress !== undefined) {
        evidenceProgress = evidenceProgress.replace(new RegExp("^- \\[ \\] " + id + "$", "m"), "- [x] " + id + " · [" + log + "](" + log + ")");
        await writeFile(join(evidence, "PROGRESS.md"), evidenceProgress);
      }
    }
  } catch (error) {
    results.set(id, false);
    console.error("FAIL " + id, error);
    if (evidence) await writeFile(join(evidence, id + ".failure.log"), String(error.stack ?? error) + "\n");
    process.exitCode = 1;
  }
}

let evidenceProgress;
if (evidence) {
  await mkdir(evidence, { recursive: true });
  evidenceProgress = await readFile(join(evidence, "PROGRESS.md"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function checkArtifacts(baseline) {
  const reference = baseline && Object.fromEntries((await readFile(baseline, "utf8")).trim().split("\n").map(line => {
    const [digest, path] = line.split(/\s+/);
    return [path, digest];
  }));
  const actual = Object.fromEntries(await Promise.all(["main.js", "styles.css", "pdf.worker.js", "manifest.json"].map(async path => {
    const bytes = await readFile(join(project, path));
    return [path, { bytes: bytes.length, sha256: hash(bytes) }];
  })));
  assert.equal(actual["styles.css"].bytes, 334711);
  assert.equal(actual["styles.css"].sha256, "ac743661848f8fc1d6ff453ab3c8f00af31615b0012077ae6313e011ed748d97");
  if (reference) for (const path of ["styles.css", "pdf.worker.js", "manifest.json"]) assert.equal(actual[path].sha256, reference[path], path);
  assert.ok(actual["main.js"].bytes > 0 && actual["pdf.worker.js"].bytes > 0);
  return actual;
}

async function checkPublicReport(publicReport, gapReport) {
  const report = await json(publicReport), gap = await json(gapReport);
  assert.equal(report.mode, "public");
  assert.equal(report.completeRun, true);
  assert.equal(report.passed, true);
  assert.deepEqual(report.scheduling, { serial: true, nodeConcurrency: 1, browserConcurrency: 1, browserBackend: "ego-browser" });
  assert.deepEqual(report.counts, { passed: 142, skipped: 0, failed: 0, total: 142 });
  const required = ["free-excerpt-and-edge-model", "mindmap-a18", "mindmap-a19", "study", "workspace", "mindmap-edit-interaction", "css-containment", "workspace-chrome-visual"];
  const suites = Object.fromEntries(required.map(name => {
    const suite = report.suites.find(result => result.name === name);
    assert.equal(suite?.status, "passed", name);
    assert.equal(suite.exitCode, 0, name);
    return [name, suite.log];
  }));
  assert.deepEqual(gap.counts, { total: 298, passed: 295, exceeded: 0, missing: 0, skipped: 3 });
  return { publicReport, gapReport, counts: report.counts, geometry: gap.counts, suites };
}

const release = process.argv[2];
if (release === "--build-evidence") {
  const [baseline, buildLog] = process.argv.slice(3);
  assert.ok(baseline && buildLog);
  await check("FX-11", async () => {
    const log = await readFile(buildLog, "utf8");
    assert.match(log, /^npx tsc --noEmit exit=0$/m);
    assert.match(log, /^npm run build exit=0$/m);
    return { baseline, buildLog, artifacts: await checkArtifacts(baseline) };
  });
} else if (release === "--regression-evidence") {
  assert.equal(process.argv.length, 5);
  await check("FX-12", () => checkPublicReport(...process.argv.slice(3)));
} else {
  assert.equal(release, undefined, "未知验收参数");
  const temporaryRoot = join(project, ".agent-artifacts");
  await mkdir(temporaryRoot, { recursive: true });
  const temporary = await mkdtemp(join(temporaryRoot, "fx-acceptance-"));
  try {
    const model = await modelTests(temporary);
    const ui = await browserTests(temporary);
    await check("FX-03", async () => ({ coldStart: await model.legacy(), ui: await ui.globalSetting() }));
    for (const [id, run] of Object.entries(model.cases)) await check(id, run);
    assert.equal(results.size, 10);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function installBrowserTests({ fresh, closeAll, frame, assert, until, button, Store, MarginStudySettingTab, errors }) {
  const title = "自由摘录（不自动连线）";
  let scene, textIndex;
  const data = () => scene.store;
  const setMode = mode => data().updateStudySet(scene.set.id, { excerptDestination: mode ? { mode } : undefined });
  const destination = () => scene.root.querySelector(".ms-excerpt-destination");
  const nodesFor = card => data().nodes.filter(node => node.cardId === card.id);
  const noErrors = () => assert(!errors.length, JSON.stringify(errors));

  async function start(mode) {
    await closeAll();
    errors.length = 0;
    scene = await fresh();
    textIndex = 0;
    data().removeNodes(data().nodes.map(node => node.id));
    data().settings.autoExcerptMinChars = 0;
    scene.plugin.sidebar.setTab = () => {};
    setMode(mode);
    await scene.view.openFile(scene.delta);
    const reader = scene.view.getReader();
    await reader.renderPage(1);
    await frame();
    return reader;
  }

  async function highlight() {
    const reader = scene.view.getReader();
    const page = reader.getPageRecord(1);
    const span = page.textLayer.querySelectorAll("span")[textIndex++];
    assert(span?.textContent, "PDF 文本层缺失");
    const before = new Set(data().cards.map(card => card.id));
    const range = document.createRange();
    range.selectNodeContents(span);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    const action = '.ms-ann-pop button[aria-label="摘录颜色 ' + data().settings.colors[0] + '"]';
    await until(() => document.querySelector(action), "未显示高亮摘录菜单");
    document.querySelector(action).click();
    window.getSelection().removeAllRanges();
    await until(() => data().cards.some(card => !before.has(card.id)), "未生成高亮摘录卡");
    const added = data().cards.filter(card => !before.has(card.id));
    assert(added.length === 1, "高亮生成多张卡");
    await frame();
    return added[0];
  }

  async function region() {
    const reader = scene.view.getReader(), page = reader.getPageRecord(1).wrapper;
    const rect = page.getBoundingClientRect(), before = data().cards.length;
    button(scene.root, "区域摘录").click();
    const pointer = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, pointerId: 7, button: 0, isPrimary: true, clientX: x, clientY: y }));
    pointer(page, "pointerdown", rect.left + 30, rect.top + 30);
    pointer(window, "pointermove", rect.left + 130, rect.top + 90);
    pointer(window, "pointerup", rect.left + 130, rect.top + 90);
    await until(() => data().cards.length > before, "区域摘录未生成卡片");
    assert(data().cards.length === before + 1, "区域摘录生成多张卡");
    return data().cards.at(-1);
  }

  const matchingNode = card => {
    const nodes = nodesFor(card);
    assert(nodes.length === 1, "摘录应当只有一个节点 " + card.id);
    return nodes[0];
  };

  window.fx = {
    async menuStart() {
      await start();
      data().setStudyInterface(scene.set.id, "scenes");
      scene.view.refresh(true);
      await until(destination, "工作区没有摘录落点按钮");
      return true;
    },
    async menuPersisted() {
      const follow = scene.root.querySelector(".ms-workspace-follow-selection");
      const expected = "摘录落点：" + title;
      assert(destination().getAttribute("aria-label") === expected && !destination().textContent, "摘录落点标签不符合契约");
      assert(follow.textContent === "跟着选中" && follow.getAttribute("aria-label") === "跟着选中", "跟着选中标签变动");
      await data().flush();
      const restored = await scene.reloadStore();
      assert(restored.studySets.find(item => item.id === scene.set.id).excerptDestination.mode === "free", "重载丢失自由模式");
      noErrors();
      return { mode: "free", ariaLabel: expected, follow: follow.textContent };
    },
    async excerptTypes() {
      await start("free");
      data().settings.autoNodeOnCard = false;
      const text = await highlight(), area = await region();
      const annotations = await data().loadAnnotations(scene.delta.path);
      assert(annotations.find(ann => ann.id === text.anchorAnnId)?.type === "highlight", "缺少真实高亮标注");
      assert(annotations.find(ann => ann.id === area.anchorAnnId)?.type === "region", "缺少真实区域标注");
      for (const card of [text, area]) assert(matchingNode(card).parentId === null, "摘录被挂到中心");
      await until(() => scene.root.querySelectorAll(".ms-mindmap-world .ms-node").length === 2, "自由节点未渲染");
      assert(data().nodes.length === 2 && data().edges.length === 0, "中心节点或自由连线残留");
      assert(scene.root.querySelectorAll(".ms-mindmap-svg path").length === 0, "渲染了摘录连线");
      noErrors();
      return { nodes: 2, edges: 0, svgPaths: 0, autoNodeOnCard: false, annotations: ["highlight", "region"] };
    },
    async settingsStart() {
      await start();
      const node = matchingNode(await highlight());
      const root = data().getNode(node.parentId);
      assert(root && !root.cardId && root.parentId === null, "旧设置下普通摘录没有文档中心");
      const tab = new MarginStudySettingTab(scene.app, scene.plugin);
      tab.containerEl.id = "fx-settings";
      tab.containerEl.style.cssText = "position:fixed;inset:32px 50%;margin-left:-280px;width:560px;max-height:80vh;overflow:auto;background:#fff;z-index:20000;padding:12px";
      document.body.append(tab.containerEl);
      tab.display();
      const toggle = document.querySelector('input[aria-label="摘录自动连到中心节点"]');
      assert(toggle?.checked, "缺省开关应开启");
      toggle.scrollIntoView({ block: "center" });
      return true;
    },
    async settingsResults() {
      document.querySelector("#fx-settings").remove();
      assert(data().settings.excerptAutoConnect === false, "设置页开关没有保存");
      setMode("default");
      const defaultNode = matchingNode(await highlight());
      assert(defaultNode.parentId === null, "默认模式没有使用全局设置");
      const { activeStudySetId, activeCanvasId } = data();
      data().activeStudySetId = undefined;
      data().activeCanvasId = undefined;
      const standalone = matchingNode(await highlight());
      assert(standalone.parentId === null && standalone.canvasId === undefined, "独立文档仍强制连接");
      data().activeStudySetId = activeStudySetId;
      data().activeCanvasId = activeCanvasId;

      const root = data().nodes.find(node => !node.cardId && node.docPath === scene.delta.path);
      setMode("mindmap");
      assert(matchingNode(await highlight()).parentId === root.id, "自动加入模式未覆盖全局设置");
      setMode("contents");
      const chapterChild = matchingNode(await highlight());
      assert(chapterChild.parentId, "目录模式没有父节点");
      data().updateStudySet(scene.set.id, { excerptDestination: { mode: "fixed", nodeId: chapterChild.id, canvasId: scene.canvasId } });
      assert(matchingNode(await highlight()).parentId === chapterChild.parentId, "固定落点未覆盖全局设置");
      await data().flush();
      assert((await scene.reloadStore()).settings.excerptAutoConnect === false, "重开后开关状态丢失");
      noErrors();
      return { default: "free", standalone: "free", overrides: ["mindmap", "contents", "fixed"] };
    },
    async geometry() {
      await start("free");
      data().updateCanvas(scene.canvasId, { display: { cardWidth: 360 } });
      data().addCard({ id: "obstacle-card", docPath: scene.delta.path, type: "comment", front: "长正文换行并占据多行。".repeat(35), tags: [], links: [], createdAt: "2026-12-03" });
      data().addNode({ id: "obstacle", cardId: "obstacle-card", parentId: null, canvasId: scene.canvasId, title: "长正文障碍", x: 40, y: 40, collapsed: false });
      await until(() => scene.root.querySelector('.ms-node[data-id="obstacle"]'), "障碍节点未渲染");
      for (let index = 0; index < 3; index++) await highlight();
      const map = scene.root.querySelector(".ms-mindmap"), world = map.querySelector(".ms-mindmap-world");
      const renderer = scene.view.renderer, view = renderer.captureViewport();
      renderer.restoreViewport({ scale: 1.25, x: 560, y: 300 });
      const current = renderer.captureViewport(), anchor = scene.view.freeExcerptAnchor();
      assert(current.x > view.x && current.y > view.y && anchor?.x > 40 && anchor?.y > 40,
        "滚动或锚点失效 " + JSON.stringify({ view, current, anchor, width: map.clientWidth, height: map.clientHeight }));
      const viewport = map.getBoundingClientRect(), worldBounds = world.getBoundingClientRect();
      const last = matchingNode(await highlight());
      await frame();
      const expected = { x: (viewport.left + 40 - worldBounds.left) / current.scale, y: (viewport.top + 40 - worldBounds.top) / current.scale };
      assert(Math.abs(last.x - expected.x) <= 1 && Math.abs(last.y - expected.y) <= 1,
        "当前视口内缩点与新节点不一致 " + JSON.stringify({ anchor, expected, last, before: current, after: renderer.captureViewport() }));
      const rects = [...world.querySelectorAll(".ms-node")].map(element => {
        const r = element.getBoundingClientRect();
        return { id: element.dataset.id, x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
      });
      assert(rects.length === 5, "并非 4 个摘录节点和 1 个障碍节点");
      const areas = rects.flatMap((a, index) => rects.slice(index + 1).map(b =>
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y))));
      assert(areas.every(area => area === 0), "包围盒有重叠 " + JSON.stringify({ rects, areas }));
      noErrors();
      return { count: rects.length, cardWidth: 360, anchor, expected, last: { x: last.x, y: last.y }, rects, areas };
    },
    async undoRedo() {
      const reader = await start("free");
      const cardsBefore = data().cards.length;
      const card = await highlight(), node = matchingNode(card);
      const annotationId = card.anchorAnnId;
      const state = () => data().loadAnnotations(scene.delta.path);
      assert((await state()).length === 1 && data().cards.length === cardsBefore + 1, "初始摘录不完整");
      await reader.undoLastEdit();
      assert(!(await state()).length && data().cards.length === cardsBefore && !data().nodes.length && !data().edges.length, "撤销留下数据");
      await reader.redoLastEdit();
      const restored = matchingNode(data().getCard(card.id));
      assert((await state()).some(ann => ann.id === annotationId && ann.cardId === card.id), "重做没有恢复标注");
      assert(restored.id === node.id && restored.parentId === null && restored.x === node.x && restored.y === node.y, "重做改变节点或坐标");
      noErrors();
      return { undo: { annotations: 0, newCards: 0, nodes: 0 }, redo: { parentId: restored.parentId, x: restored.x, y: restored.y } };
    },
    async mixedModes() {
      const reader = await start("free");
      const free = matchingNode(await highlight());
      const appendNote = async () => {
        const id = await reader.createExtend(1, { x: .7, y: .4 });
        const editor = scene.root.querySelector('[aria-label="留白文字"]');
        assert(editor, "留白编辑器缺失");
        editor.value = "留白摘录正文";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await reader.finishExtendEditing();
        await reader.addExtendToMindmap(id);
        return data().nodes.at(-1);
      };
      const drop = id => {
        data().addCard({ id, front: id, type: "excerpt", docPath: scene.delta.path, tags: [], links: [], createdAt: "2026-12-03" });
        const transfer = new DataTransfer(), world = scene.root.querySelector(".ms-mindmap-world");
        transfer.setData("text/plain", id);
        const bounds = world.getBoundingClientRect();
        world.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer, clientX: bounds.left + 160, clientY: bounds.top + 140 }));
        return matchingNode(data().getCard(id));
      };
      const freeNote = await appendNote(), freeDrop = drop("拖入自由摘录");
      assert(freeNote.cardId && freeNote.parentId === null && freeDrop.parentId === null, "旁路入口创建了父节点");
      assert(data().nodes.every(node => node.cardId), "自由摘录生成文档中心");
      setMode("default");
      const linked = matchingNode(await highlight());
      const root = data().getNode(linked.parentId);
      assert(root?.parentId === null && !root.cardId && root.docPath === scene.delta.path, "游离摘录误当文档中心");
      assert(data().getNode(free.id)?.parentId === null && linked.parentId !== free.id, "旧游离节点被改动");
      const linkedNote = await appendNote(), linkedDrop = drop("拖入默认摘录");
      assert(linkedNote.parentId === root.id && linkedDrop.parentId === root.id, "旁路入口未找到真实文档中心");
      noErrors();
      return { free: free.id, root: root.id, linked: linked.id, freeNote: freeNote.id, freeDrop: freeDrop.id, linkedNote: linkedNote.id, linkedDrop: linkedDrop.id };
    },
    closeAll,
  };
}

async function browserTests(temporary) {
  const workspaceFixture = await read("src/workspace/acceptance-fixture.txt");
  const prefixEnd = workspaceFixture.indexOf("\nfunction mindmapScale(");
  assert.ok(prefixEnd > 0, "工作区公开夹具的初始化边界缺失");
  const pdfConfig = "{name:'Delta',pages:3}";
  const textItems = Array.from({ length: 8 }, (_, index) => ({ str: "Excerpt source line " + (index + 1), x: 80, y: 710 - 40 * index, w: 220, h: 18 }));
  const workspaceSetup = workspaceFixture.slice(0, prefixEnd);
  assert.ok(workspaceSetup.includes(pdfConfig), "工作区公开 PDF 夹具边界缺失");
  const prefix = workspaceSetup.replaceAll("__PROJECT__", project.replace(/\/$/, ""))
    .replace(pdfConfig, JSON.stringify({ name: "Delta", pages: 3, textItems }));
  const browserSource = [
    'import { MarginStudySettingTab } from "./src/settings";',
    prefix,
    "(" + installBrowserTests.toString() + ")({ fresh, closeAll, frame, assert, until, button, Store, MarginStudySettingTab, errors });",
  ].join("\n");
  const originalStub = await read("src/workspace/obsidian-fixture.txt");
  const settingStub = [
    "export class Setting {",
    "  constructor(container) { this.row = document.createElement('label'); this.row.style.display = 'block'; container.append(this.row); }",
    "  setName(name) { this.name = name; this.row.append(name); return this; }",
    "  setDesc() { return this; }",
    "  addToggle(build) {",
    "    const box = document.createElement('input'); box.type = 'checkbox'; box.setAttribute('aria-label', this.name); this.row.append(box);",
    "    const control = { setValue(value) { box.checked = value; return control; }, setDisabled(value) { box.disabled = value; return control; }, onChange(run) { box.addEventListener('change', () => run(box.checked)); return control; } };",
    "    build(control); return this;",
    "  }",
    "  addText() { return this; } addTextArea() { return this; } addSlider() { return this; } addDropdown() { return this; }",
    "}",
  ].join("\n");
  const marker = "export class Setting { constructor(_container:any){} }";
  assert.ok(originalStub.includes(marker), "合成设置宿主边界缺失");
  const fakePdf = await read("src/documents/acceptance-fixtures/fakePdf.txt") + "\nexport async function initPdfWorker() {}\n";
  const fakeMammoth = await read("src/documents/acceptance-fixtures/fakeMammoth.txt");
  const hashes = Object.fromEntries(["Alpha.html", "Beta.md", "Gamma.docx", "Delta.pdf", "Slow.html"].map(path => [path, hash(path)]));
  const replacements = {
    obsidian: originalStub.replace(marker, settingStub),
    crypto: "const hashes=" + JSON.stringify(hashes) + ";export function createHash(){let input;return{update(value){input=value;return this;},digest(){return hashes[input];}}}",
    network: "export function request(){throw new Error('合成宿主未配置 AI 网络');}",
    mammoth: fakeMammoth,
    pdfjs: fakePdf,
  };
  const bundle = await build({
    stdin: { contents: browserSource, loader: "ts", resolveDir: project },
    bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
    plugins: [{ name: "synthetic-host", setup(builder) {
      const replace = (filter, path) => builder.onResolve({ filter }, () => ({ path, namespace: "fx-fixture" }));
      replace(/^obsidian$/, "obsidian");
      replace(/^crypto$/, "crypto");
      replace(/^(?:http|https)$/, "network");
      replace(/^mammoth$/, "mammoth");
      replace(/\/pdfjs$/, "pdfjs");
      builder.onLoad({ filter: /.*/, namespace: "fx-fixture" }, args => ({ contents: replacements[args.path], loader: "ts", resolveDir: project }));
    } }],
  });
  const css = await read("styles.css");
  const html = [
    '<!doctype html><meta charset="utf-8"><title>MarginStudy FX-1</title><link rel="stylesheet" href="/styles.css">',
    '<style>html,body{margin:0;height:100%}#fixtures{height:100vh;width:100vw}.test-item-view{height:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;overflow:hidden}#test-menu{position:fixed;top:65px;right:8px;z-index:9999;background:white;display:flex;flex-direction:column}#test-menu button{padding:8px}</style>',
    '<main id="fixtures"></main><script type="module" src="/fixture.js"></script>',
  ].join("");
  const responses = new Map([
    ["/", ["text/html; charset=utf-8", html]],
    ["/fixture.js", ["text/javascript", Buffer.from(bundle.outputFiles[0].contents)]],
    ["/styles.css", ["text/css", css]],
  ]);
  const server = createServer((request, response) => {
    const file = responses.get(request.url);
    if (!file) { response.statusCode = 404; response.end(); return; }
    response.setHeader("Content-Type", file[0]);
    response.end(file[1]);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const session = "marginstudy-fx-" + process.pid;
  const browser = (...args) => runBrowser(session, ...args);
  const screenshot = id => browser("screenshot", join(temporary, id + ".png")).then(async () => {
    if (evidence) await writeFile(join(evidence, id + ".png"), await readFile(join(temporary, id + ".png")));
  });
  const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
  let settingResult;
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1512", "949");
    await browser("open", "http://127.0.0.1:" + server.address().port);
    await browser("wait", "--fn", "!!window.fx");
    await check("FX-01", async () => {
      await evaluate("fx.menuStart()");
      await browser("click", ".ms-excerpt-destination");
      await browser("find", "role", "menuitemradio", "click", "--name", "自由摘录（不自动连线）", "--exact");
      if (evidence) await screenshot("FX-01");
      return evaluate("fx.menuPersisted()");
    });
    for (const [id, method] of [["FX-02", "excerptTypes"], ["FX-04", "geometry"], ["FX-05", "undoRedo"], ["FX-06", "mixedModes"]]) {
      await check(id, async () => {
        const result = await evaluate("fx." + method + "()");
        if (evidence) await screenshot(id);
        return result;
      });
    }
    try {
      await evaluate("fx.settingsStart()");
      await browser("click", 'input[aria-label="摘录自动连到中心节点"]');
      if (evidence) await screenshot("FX-03");
      settingResult = await evaluate("fx.settingsResults()");
    } catch (error) {
      settingResult = error;
    }
  } finally {
    await evaluate("fx.closeAll()").catch(() => {});
    await browser("close").catch(() => {});
    await new Promise(done => server.close(done));
  }
  return { globalSetting: () => { if (settingResult instanceof Error) throw settingResult; return settingResult; } };
}

async function modelTests(temporary) {
  const bundle = await build({
    stdin: {
      contents: [
        'export { Store, EDGE_LINE_STYLES, EDGE_ARROWS, EDGE_PORTS } from "./src/model/store";',
        'export { mergePreservingVersions } from "./src/model/conflicts";',
        'export { importStudySetPackage } from "./src/export/studySetImport";',
        'export { exportStudySet } from "./src/export/studySetExport";',
      ].join("\n"),
      resolveDir: project,
    },
    platform: "node", format: "cjs", bundle: true, write: false,
    plugins: [{ name: "synthetic-obsidian", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fx-model" }));
      builder.onLoad({ filter: /.*/, namespace: "fx-model" }, () => ({
        contents: "export class Notice {} export class TFile {} export class App {} export class Component {} export const MarkdownRenderer = {};",
      }));
    } }],
  });
  const modulePath = join(temporary, "model.cjs"), require = createRequire(import.meta.url);
  await writeFile(modulePath, bundle.outputFiles[0].contents);
  const { Store, mergePreservingVersions, importStudySetPackage, exportStudySet, EDGE_LINE_STYLES, EDGE_ARROWS, EDGE_PORTS } = require(modulePath);
  const docPath = "Source.pdf", date = "2026-12-03T00:00:00.000Z";
  const baseSet = { id: "set", name: "学习集", docPaths: [docPath], createdAt: date };
  const baseCanvas = { id: "canvas", studySetId: "set", name: "脑图" };
  const card = (id, patch = {}) => ({ id, docPath, front: id, type: "excerpt", tags: [], links: [], createdAt: date, ...patch });
  const node = (id, patch = {}) => ({ id, canvasId: "canvas", parentId: null, title: id, x: 60, y: 80, collapsed: false, ...patch });
  const spec = { color: "#a173fc", lineStyle: "dashed", width: 3.5, arrow: "both", fromPort: "bottom", toPort: "top", label: "因果" };
  const seed = {
    schemaVersion: 3, revision: 7, activeStudySetId: "set", activeCanvasId: "canvas",
    studySets: [baseSet], canvases: [baseCanvas],
    nodes: [node("a", { cardId: "ca" }), node("b", { cardId: "cb" }), node("c", { cardId: "cc" })],
    cards: [card("ca", { links: ["cb"] }), card("cb"), card("cc")],
    edges: [{ from: "a", to: "b" }],
  };
  const metadata = ({ from, to, ...fields }) => fields;
  const snapshot = store => structuredClone({ nodes: store.nodes, edges: store.edges, cards: store.cards });
  const roundTrip = (store, before, after) => {
    store.undoLibraryChange();
    assert.deepEqual(snapshot(store), before);
    store.redoLibraryChange();
    assert.deepEqual(snapshot(store), after);
  };

  async function library(data = seed, load = true) {
    let disk = structuredClone(data), writes = 0;
    const files = new Map(), folders = new Set();
    const adapter = {
      exists: async path => files.has(path) || folders.has(path),
      mkdir: async path => folders.add(path),
      list: async path => ({
        files: [...files.keys()].filter(file => file.startsWith(path + "/")),
        folders: [...folders].filter(folder => folder.startsWith(path + "/")),
      }),
      read: async path => files.get(path),
      write: async (path, content) => files.set(path, content),
      writeBinary: async (path, content) => files.set(path, new Uint8Array(content)),
      readBinary: async path => {
        assert.ok(files.has(path), path);
        return new Uint8Array(files.get(path)).buffer;
      },
      rename: async (from, to) => {
        assert.ok(files.has(from), from);
        files.set(to, files.get(from));
        files.delete(from);
      },
      remove: async path => files.delete(path),
    };
    const host = {
      app: { vault: { adapter, getFiles: () => [], getAbstractFileByPath: () => null } },
      loadData: async () => structuredClone(disk),
      saveData: async value => {
        writes++;
        disk = JSON.parse(JSON.stringify(value));
      },
    };
    const store = new Store(host);
    if (load) await store.load();
    return {
      store, host,
      disk: () => structuredClone(disk), writes: () => writes,
      async reopen() {
        const reopened = new Store(host);
        await reopened.load();
        return reopened;
      },
    };
  }

  const legacy = async () => {
    const input = {
      ...seed, settings: { scale: .7 },
      studySets: [baseSet, { ...baseSet, id: "fixed", excerptDestination: { canvasId: "canvas", nodeId: "a" } }],
    };
    const fixture = await library(input, false);
    await fixture.store.load();
    await fixture.store.flush();
    assert.equal(fixture.writes(), 0);
    assert.deepEqual(fixture.disk(), input);
    assert.equal(Object.hasOwn(fixture.store.settings, "excerptAutoConnect"), false);
    assert.equal(fixture.store.isFreeExcerptMode(), false);
    fixture.store.settings.excerptAutoConnect = false;
    assert.equal(fixture.store.isFreeExcerptMode(), true);
    assert.equal(fixture.store.isFreeExcerptMode("fixed"), false);
    return { mainWrites: 0, identicalData: true, newSettingsKey: false, legacyFixedMode: "fixed" };
  };

  const validAndInvalid = async () => {
    const colors = ["#123", "#1234", "#123456", "#12345678", "rgba(0, 0, 0, .5)", "hsl(10 20% 30%)", "var(--text-muted)", "rgb(10 20 30 / 50%)"];
    const styles = colors.map((color, index) => ({
      color, lineStyle: EDGE_LINE_STYLES[index % EDGE_LINE_STYLES.length],
      width: index + 1, arrow: EDGE_ARROWS[index % EDGE_ARROWS.length],
      fromPort: EDGE_PORTS[index % EDGE_PORTS.length], toPort: EDGE_PORTS[(index + 2) % EDGE_PORTS.length], label: "线" + index,
    }));
    const children = styles.map((style, index) => node("child-" + index, { parentId: "a", parentEdge: style }));
    const edges = styles.map((style, index) => ({ from: "b", to: "child-" + index, ...style }));
    const fixture = await library({ ...seed, nodes: [...seed.nodes, ...children], edges });
    assert.deepEqual(fixture.store.edges, edges);
    fixture.store.save();
    await fixture.store.flush();
    const reopened = await fixture.reopen();
    assert.deepEqual(reopened.edges, edges);
    assert.deepEqual(children.map(child => reopened.getNode(child.id).parentEdge), styles);

    const badStyles = [
      { color: "red;background:url(x)" }, { color: "" }, { color: "var(--" + "a".repeat(32) + ")" },
      { lineStyle: "zigzag" }, { width: 99 }, { width: .5 }, { width: Infinity }, { width: "3" },
      { arrow: "diagonal" }, { fromPort: "diagonal" }, { toPort: "diagonal" }, { label: false }, { color: null },
    ];
    for (const style of badStyles) {
      for (const input of [
        { ...seed, edges: [{ from: "a", to: "b", ...style }] },
        { ...seed, nodes: [...seed.nodes, node("child", { parentId: "a", parentEdge: style })] },
      ]) {
        const invalid = await library(input, false);
        await assert.rejects(invalid.store.load(), /连线格式无效/);
        assert.equal(invalid.writes(), 0);
      }
    }
    for (const destination of [{ mode: "bad" }, { nodeId: 2 }, []]) {
      const invalid = await library({ ...seed, studySets: [{ ...baseSet, excerptDestination: destination }] }, false);
      await assert.rejects(invalid.store.load(), /摘录落点格式无效/);
    }
    const repair = await library({ ...seed, nodes: [...seed.nodes, node("orphan", { parentId: "missing", parentEdge: spec }),
      node("bad-root", { parentEdge: spec })], edges: [{ from: "a", to: "b", color: "#123", label: "首行" },
      { from: "a", to: "b", ...spec, label: "首行\n下一行" }] });
    assert.deepEqual(repair.store.edges, [{ from: "a", to: "b", ...spec, color: "#123", label: "首行\n下一行" }]);
    for (const id of ["orphan", "bad-root"]) {
      assert.equal(repair.store.getNode(id).parentId, null);
      assert.equal(Object.hasOwn(repair.store.getNode(id), "parentEdge"), false);
    }
    assert.equal(repair.writes(), 0);
    return { validSpecs: styles.length, rejectedStyles: badStyles.length * 2, rejectedDestinations: 3, duplicateEdges: "merged" };
  };

  const updateEdges = async () => {
    const fixture = await library({
      ...seed,
      canvases: [baseCanvas, { ...baseCanvas, id: "other" }],
      nodes: [...seed.nodes, node("foreign", { canvasId: "other" }), node("child", { parentId: "c" }),
        node("a-ref", { cardId: "ca" }), node("b-ref", { cardId: "cb" })],
    });
    const { store } = fixture;
    const revision = () => store.getLibraryHistoryState().revision;
    const before = snapshot(store), initial = revision();
    assert.equal(store.updateEdge("a", "b", spec), true);
    assert.deepEqual(metadata(store.edges[0]), spec);
    assert.equal(revision(), initial + 1);
    const styled = snapshot(store);
    roundTrip(store, before, styled);

    await store.flush();
    assert.deepEqual(metadata((await fixture.reopen()).edges[0]), spec);
    const beforeMove = revision();
    assert.equal(store.updateEdge("a", "b", { nextTo: "c" }), true);
    assert.equal(revision(), beforeMove + 1);
    const moved = snapshot(store);
    assert.deepEqual(store.edges, [{ from: "a", to: "c", ...spec }]);
    assert.deepEqual(store.getCard("ca").links, ["cc"]);
    roundTrip(store, styled, moved);

    store.addEdge("a", "b");
    store.addEdge("a-ref", "b-ref");
    store.linkCards("ca", "cb");
    assert.equal(store.updateEdge("a", "b", { nextFrom: "b", nextTo: "a" }), true);
    assert.deepEqual(store.getCard("ca").links, ["cc", "cb"], "另一条显式边存在时保留旧卡片关联");
    assert.deepEqual(store.getCard("cb").links, ["ca"]);
    assert.equal(store.updateEdge("a", "c", { color: undefined, arrow: undefined }), true);
    assert.equal(Object.hasOwn(store.edges[0], "color"), false);
    assert.equal(Object.hasOwn(store.edges[0], "arrow"), false);

    const rejected = snapshot(store), dirty = revision();
    for (const patch of [{ nextTo: "a" }, { nextTo: "foreign" }, { nextTo: "missing" }, { nextFrom: "a-ref", nextTo: "b-ref" },
      { nextFrom: "c", nextTo: "child", label: undefined }, { width: 10 }, { nextTo: null }]) {
      assert.throws(() => store.updateEdge("a", "c", patch), /连线/);
    }
    assert.throws(() => store.addEdge("a", "b", undefined, { color: "red" }), /连线格式无效/);
    assert.equal(store.updateEdge("missing", "a", spec), false);
    assert.equal(revision(), dirty);
    assert.deepEqual(snapshot(store), rejected);
    await store.flush();
    return { styled: spec, retargeted: ["a", "c"], links: moved.cards[0].links, preservedParallelCardPair: true, rejected: 8 };
  };

  const parentEdges = async () => {
    const fixture = await library({ ...seed, edges: [], cards: seed.cards.map(row => ({ ...row, links: [] })),
      nodes: [...seed.nodes.map(row => row.id === "b" ? { ...row, parentId: "a" } : row), node("grandchild", { parentId: "b" })] });
    const { store } = fixture;
    const revision = () => store.getLibraryHistoryState().revision;
    const before = snapshot(store), initial = revision();
    assert.equal(store.updateParentEdge("a", spec), false);
    assert.throws(() => store.updateParentEdge("b", { width: Infinity }), /父子连线格式无效/);
    assert.equal(revision(), initial);
    assert.equal(store.updateParentEdge("b", spec), true);
    assert.equal(revision(), initial + 1);
    const styled = snapshot(store);
    roundTrip(store, before, styled);
    await store.flush();
    assert.deepEqual((await fixture.reopen()).getNode("b").parentEdge, spec);
    assert.equal(store.updateParentEdge("b", { width: undefined }), true);
    assert.equal(Object.hasOwn(store.getNode("b").parentEdge, "width"), false);
    store.undoLibraryChange();
    assert.equal(store.updateParentEdge("b", null), true);
    assert.equal(Object.hasOwn(store.getNode("b"), "parentEdge"), false);
    store.undoLibraryChange();

    const beforeDetach = revision();
    assert.equal(store.detachParentEdge("b"), true);
    assert.equal(revision(), beforeDetach + 1);
    const detached = snapshot(store);
    assert.deepEqual(detached.nodes.find(node => node.id === "b"), { ...node("b"), cardId: "cb", order: 2 });
    assert.equal(store.getNode("grandchild").parentId, "b");
    roundTrip(store, styled, detached);
    store.undoLibraryChange();

    const beforeConversion = revision();
    assert.equal(store.convertParentEdgeToFreeEdge("b"), true);
    assert.equal(revision(), beforeConversion + 1);
    const converted = snapshot(store);
    assert.deepEqual(converted.edges, [{ from: "a", to: "b", ...spec }]);
    assert.deepEqual(store.getCard("ca").links, ["cb"]);
    assert.equal(store.getNode("b").parentId, null);
    assert.equal(Object.hasOwn(store.getNode("b"), "parentEdge"), false);
    roundTrip(store, styled, converted);
    store.undoLibraryChange();

    store.addEdge("a", "b", "已有标签", { color: "#123", width: 6 });
    store.updateParentEdge("b", { width: undefined });
    assert.equal(store.convertParentEdgeToFreeEdge("b"), true);
    assert.deepEqual(store.edges, [{ from: "a", to: "b", ...spec, width: 6 }]);
    store.undoLibraryChange();
    store.reparentNode("b", "c");
    assert.equal(store.getNode("b").parentId, "c");
    assert.equal(Object.hasOwn(store.getNode("b"), "parentEdge"), false);
    await store.flush();
    return { parentStyle: spec, detached: true, converted: true, mergedExisting: true, historyEntriesPerAction: 1 };
  };

  async function preservesFields() {
    const original = {
      ...seed,
      studySets: [{ ...baseSet, excerptDestination: { mode: "free" } }],
      nodes: [seed.nodes[0], node("b", { parentId: "a", cardId: "cb", parentEdge: spec }),
        node("c", { parentId: "b", cardId: "cc", parentEdge: { ...spec, arrow: "start" } })],
      edges: [{ from: "a", to: "c", ...spec }, { from: "a", to: "b", arrow: "end", toPort: "left" }],
    };
    const { store } = await library(original);
    const fragment = store.copySubtree(["a"]);
    for (const mode of ["clone", "reference"]) {
      const [root, child, grandchild] = store.pasteSubtree(fragment, { mode });
      assert.equal(store.getNode(child).parentId, root);
      assert.deepEqual(store.getNode(child).parentEdge, spec);
      assert.deepEqual(store.getNode(grandchild).parentEdge, original.nodes[2].parentEdge);
      assert.deepEqual(store.edges.find(edge => edge.from === root), { from: root, to: grandchild, ...spec });
      assert.deepEqual(store.edges.find(edge => edge.from === root && edge.to === child), { from: root, to: child, arrow: "end", toPort: "left" });
    }
    const partial = store.copySubtree(["b"]);
    const [partialRoot, partialChild] = store.pasteSubtree(partial, { mode: "reference", parentId: "c" });
    assert.equal(store.getNode(partialRoot).parentId, "c");
    assert.equal(Object.hasOwn(store.getNode(partialRoot), "parentEdge"), false);
    assert.deepEqual(store.getNode(partialChild).parentEdge, original.nodes[2].parentEdge);
    await store.flush();

    const merge = await library({ ...original, edges: [...original.edges, { from: "b", to: "c", ...spec, label: "组员连线" }] });
    merge.store.mergeCards("ca", ["cb"]);
    assert.equal(merge.store.getNode("c").parentId, "a");
    assert.equal(Object.hasOwn(merge.store.getNode("c"), "parentEdge"), false);
    assert.deepEqual(merge.store.getCard("ca").mergeArchive.nodes.find(node => node.id === "c").parentEdge, original.nodes[2].parentEdge);
    await merge.store.flush();
    const unmerged = await merge.reopen();
    unmerged.unmergeCard("ca");
    assert.deepEqual(unmerged.getNode("b").parentEdge, spec);
    assert.deepEqual(unmerged.getNode("c").parentEdge, original.nodes[2].parentEdge);
    assert.deepEqual(unmerged.edges, [...original.edges, { from: "b", to: "c", ...spec, label: "组员连线" }]);
    await unmerged.flush();

    const remote = structuredClone(original);
    const remoteSpec = { color: "#010203", lineStyle: "dotted", width: 8, arrow: "start", fromPort: "left", toPort: "right", label: "外部" };
    remote.studySets[0].name = "外部";
    remote.cards[0].front = "外部卡片";
    remote.nodes[1].parentEdge = remoteSpec;
    remote.edges = [{ from: "a", to: "c", ...remoteSpec }];
    const conflict = await library(mergePreservingVersions(original, remote));
    const remoteRoot = conflict.store.nodes.find(node => node.id !== "a" && node.title === "a");
    const remoteChild = conflict.store.nodes.find(node => node.parentId === remoteRoot.id);
    assert.deepEqual(remoteChild.parentEdge, remoteSpec);
    assert.deepEqual(conflict.store.getNode("b").parentEdge, spec);
    assert.deepEqual(metadata(conflict.store.edges.find(edge => edge.from === remoteRoot.id)), remoteSpec);
    assert.deepEqual(metadata(conflict.store.edges.find(edge => edge.from === "a")), spec);
    assert.ok(conflict.store.studySets.every(set => set.excerptDestination.mode === "free"));

    const target = await library({ schemaVersion: 3 }), source = await library(original);
    const destination = join(temporary, "cross-library.zip");
    const originalWindow = globalThis.window;
    globalThis.window = {
      require: name => name === "@electron/remote"
        ? { dialog: { showSaveDialog: async () => ({ canceled: false, filePath: destination }) } }
        : require(name),
    };
    try {
      const path = await exportStudySet({ app: source.host.app, store: source.store }, { includePdf: false, history: "none" });
      const bytes = await readFile(path);
      const summary = await importStudySetPackage({ app: target.host.app, store: target.store }, Uint8Array.from(bytes).buffer);
      await target.store.flush();
      const imported = await target.reopen();
      const root = imported.nodes.find(node => node.title === "a");
      const child = imported.nodes.find(node => node.title === "b"), grandchild = imported.nodes.find(node => node.title === "c");
      assert.equal(child.parentId, root.id);
      assert.equal(grandchild.parentId, child.id);
      assert.deepEqual(child.parentEdge, spec);
      assert.deepEqual(grandchild.parentEdge, original.nodes[2].parentEdge);
      assert.deepEqual(imported.edges, [{ from: root.id, to: grandchild.id, ...spec }, { from: root.id, to: child.id, arrow: "end", toPort: "left" }]);
      assert.equal(imported.studySets.find(set => set.id === summary.studySetId).excerptDestination.mode, "free");
    } finally {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    }
    return { copy: ["clone", "reference"], merge: "reopened and unmerged", conflict: "both versions", transfer: "ZIP export, import and reload" };
  }

  return { legacy, cases: { "FX-07": validAndInvalid, "FX-08": updateEdges, "FX-09": parentEdges, "FX-10": preservesFields } };
}
