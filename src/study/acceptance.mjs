/**
 * [INPUT]: Store、摘录控制器、看板和 AI 入图操作。使用合成学习库。
 * [OUTPUT]: 验证学习集操作、撤销、数据持久化与自动建卡落位。
 * [POS]: 由公开验收入口运行。无需宿主窗口或私有材料。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), "marginstudy-study-"));
const stores = [];
const results = [];
const test = async (name, run) => {
  try {
    await run();
    results.push({ name, passed: true });
    process.stdout.write(`✓ ${name}\n`);
  } catch (error) {
    results.push({ name, passed: false });
    process.stdout.write(`✗ ${name}\n  ${String(error.message).replace(/\n/g, "\n  ")}\n`);
    process.exitCode = 1;
  }
};

try {
  const result = await build({
    stdin: {
      contents: [
        "./model/store.ts", "./study/nodeContent.ts", "./annot/baseController.ts", "./study/excerptNotice.ts",
        "./board/boardModel.ts", "./ai/drafts.ts", "./ai/a23.ts",
      ].map(module => `export * from "${module}";`).join("\n"),
      resolveDir: root,
    },
    platform: "node", format: "cjs", bundle: true, write: false,
    plugins: [{ name: "synthetic-obsidian", setup(builder) {
      builder.onResolve({ filter: /^canvas$/ }, () => ({ path: "canvas", namespace: "synthetic" }));
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "synthetic" }));
      builder.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
        contents: "export class Component {} export class App {} export class TFile {} export class Notice { constructor(text) { this.message=text; this.noticeEl=globalThis.document?.createElement('div'); } setMessage(text) { this.message=text; } hide() {} } export class Menu {} export class ItemView {} export class WorkspaceLeaf {} export const Platform = {}; export function setIcon() {} export function sanitizeHTMLToDom() {} export const MarkdownRenderer = { render: async () => {} };",
        loader: "js",
      }));
    } }],
  });
  const bundle = path.join(temporary, "study.cjs");
  await writeFile(bundle, result.outputFiles[0].contents);
  const { Store, nodeContent, BaseAnnotationController, showExcerptNotice, copyBoardCards, saveLibraryDraft, saveAnswerBranch } = createRequire(import.meta.url)(bundle);
  const fresh = async () => {
    let disk = { cards: [], nodes: [], edges: [], srs: {} };
    const files = new Map();
    const host = {
      loadData: async () => structuredClone(disk),
      saveData: async (data) => { disk = structuredClone(data); },
      app: { vault: {
        getAbstractFileByPath: () => null,
        getFiles: () => [],
        adapter: {
          exists: async (name) => files.has(name),
          mkdir: async (name) => files.set(name, ""),
          write: async (name, data) => files.set(name, data),
          read: async (name) => files.get(name),
        },
      } },
    };
    const store = new Store(host);
    await store.load();
    stores.push(store);
    return { store, host };
  };
  const card = (id, docPath, front, image) => ({
    id, docPath, type: "excerpt", front, image, tags: [id], links: [], createdAt: "2026-10-15T00:00:00.000Z",
  });
  const node = (id, parentId, cardId, order = 0) => ({
    id, parentId, cardId, order, title: `snapshot-${id}`, docPath: cardId === "b" ? "b.pdf" : "a.pdf", collapsed: false, x: 1, y: 2,
  });

  const tallExcerpt = Array(20).fill("高卡片正文").join("\n");
  const occupiedBoxes = (store, width = 230) => store.getScopedNodes().map(item => {
    const content = nodeContent(store, item);
    const tall = content.excerpt === tallExcerpt || content.note === tallExcerpt;
    return { ...item, width, height: tall ? 330 : 48 };
  });
  function assertDisjoint(boxes, existing = []) {
    for (const [index, a] of boxes.entries()) {
      for (const b of [...existing, ...boxes.slice(index + 1)]) {
        assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
          `${a.title} (${a.x}, ${a.y}) overlaps ${b.title} (${b.x}, ${b.y})`);
      }
    }
  }

  await test("automatic excerpts avoid document roots and tall neighbors in every destination mode", async () => {
    const { store } = await fresh();
    const set = store.createStudySet("Placement", ["a.pdf", "b.pdf", "c.pdf"]);
    const canvasId = store.activeCanvasId;
    let selection = {};
    const controller = Object.create(BaseAnnotationController.prototype);
    controller.plugin = { store, refreshMindmap() {}, studyWorkspace: { excerptPlacement: () => selection } };
    const add = (id, path) => {
      const entry = { ...card(id, path, tallExcerpt), page: 1 };
      store.addCard(entry);
      controller.addCardToMindmap(entry);
      return store.nodes.find(item => item.cardId === id);
    };
    const first = add("a-default", "a.pdf"), second = add("b-default", "b.pdf");
    const roots = store.getScopedNodes().filter(item => item.parentId === null);
    assert.equal(roots.length, 2);
    assert.equal(store.getNode(first.parentId).docPath, "a.pdf");
    assert.equal(store.getNode(second.parentId).docPath, "b.pdf");
    const before = roots.map(({ id, x, y }) => ({ id, x, y }));

    store.updateStudySet(set.id, { excerptDestination: { mode: "fixed", canvasId, nodeId: first.id } });
    const fixed = [add("fixed-1", "a.pdf"), add("fixed-2", "a.pdf")];
    assert.ok(fixed.every(item => item.parentId === first.parentId && item.x === first.x));
    for (const item of fixed) assert.ok(item.order > store.getNode(first.id).order);
    assert.equal(store.getNode(fixed[1].id).order, store.getNode(first.id).order + 1);

    selection = { parentId: second.id, x: second.x, y: second.y + 150 };
    store.updateStudySet(set.id, { excerptDestination: { mode: "selection", canvasId } });
    const selected = [add("selection-1", "b.pdf"), add("selection-2", "b.pdf")];
    const secondBox = occupiedBoxes(store).find(item => item.id === second.id);
    assert.ok(selected.every(item => item.parentId === second.id && item.x >= secondBox.x + secondBox.width));
    assert.equal(selected[0].x, selected[1].x);

    store.updateDocMeta("c.pdf", { documentOutline: [{ id: "chapter", title: "所属章节", page: 1, level: 0 }] });
    store.updateStudySet(set.id, { excerptDestination: { mode: "contents", canvasId } });
    const chapterCards = [add("chapter-1", "c.pdf"), add("chapter-2", "c.pdf")];
    assert.equal(chapterCards[0].parentId, chapterCards[1].parentId);
    const chapter = store.getNode(chapterCards[0].parentId);
    assert.equal(chapter.title, "所属章节");
    assert.equal(store.getNode(chapter.parentId).docPath, "c.pdf");

    store.updateStudySet(set.id, { excerptDestination: { mode: "document", canvasId } });
    assert.equal(add("document-only", "a.pdf"), undefined);
    assertDisjoint(occupiedBoxes(store));
    assert.deepEqual(roots.map(({ id, x, y }) => ({ id, x, y })), before);
  });

  await test("board copies and AI branches avoid a nonempty wide canvas and preserve explicit drops", async () => {
    const { store, host } = await fresh();
    store.createStudySet("Batch placement");
    const canvasId = store.activeCanvasId;
    store.updateCanvas(canvasId, { display: { cardWidth: 480 } });
    for (const id of ["obstacle", "source-a", "source-b"]) store.addCard(card(id, "a.pdf", tallExcerpt));
    store.addNode({ ...node("obstacle", null, "obstacle"), canvasId, x: 40, y: 40 });
    const copies = copyBoardCards(store, ["source-a", "source-b"], { canvasId });
    const ai = { app: host.app, store };
    const outline = saveLibraryDraft(ai, { kind: "outline", title: "目录", items: [
      { title: "高章节", level: 1, note: tallExcerpt },
      { title: "下一章", level: 1, note: "" },
    ] });
    const answer = saveAnswerBranch(ai, `# 回答\n## 长解释\n${tallExcerpt}\n## 下一节`);
    assert.equal(copies.length, 2);
    assert.equal(store.getNode(outline[1]).parentId, outline[0]);
    assert.equal(store.getNode(answer[1]).parentId, answer[0]);
    assertDisjoint(occupiedBoxes(store, 480));
    assert.deepEqual([store.getNode("obstacle").x, store.getNode("obstacle").y], [40, 40]);

    const dropped = copyBoardCards(store, ["source-a", "source-b"], { canvasId, x: 40, y: 40 });
    const first = store.getNode(dropped[0]);
    assert.deepEqual([first.x, first.y], [40, 40]);
    assertDisjoint(occupiedBoxes(store, 480).filter(box => dropped.includes(box.id)));
  });

  await test("continuous PDF excerpts share one annotation and preserve page geometry", async () => {
    const { store } = await fresh();
    const controller = Object.create(BaseAnnotationController.prototype);
    Object.assign(controller, {
      docPath:"a.pdf", cache:[], activeNotebookId:"default", continuousExcerpts:new Map(), continuousExcerptKey:"text",
      plugin:{store,refreshSidebar(){}}, prepareAnnotation(){}, isAnnotationVisible(){return false;},
      syncOcclusionElements(){}, onAnnotationsChanged(){}, makeCard(annotation) {
        store.addCard(card("continuous", "a.pdf", annotation.text)); annotation.cardId="continuous";
      },
    });
    const make = (id, page, text) => ({id,docPath:"a.pdf",docKind:"pdf",page,type:"highlight",rects:[{x:page,y:1,width:2,height:3}],pdfCoordinateSpace:"pdf",text,color:"#ffff00",createdAt:"2026-10-15"});
    controller.setContinuousExcerpt(true);
    controller.pushAnnotation(make("first",1,"first"));
    controller.pushAnnotation(make("second",1,"second"));
    assert.equal(controller.cache.length,1);
    assert.equal(controller.getContinuousExcerpt().count,2);
    assert.equal(controller.cache[0].pdfGeometry.flatMap(part=>part.rects).length,2);
    assert.equal(controller.cache[0].rects.length,2);
    assert.equal(controller.cache[0].text,"first\n\nsecond");
    assert.equal(store.getCard("continuous").sources[1].anchorAnnId,"first");
    controller.pushAnnotation(make("third",2,"third"));
    assert.deepEqual(controller.cache[0].pdfGeometry.map(part=>part.page),[1,2]);
    controller.setContinuousExcerpt(false);
    store.settings.autoCardOnHighlight = false;
    controller.pushAnnotation(make("ordinary",1,"ordinary"));
    assert.equal(controller.cache.length,2);
    assert.equal(controller.cache[1].text,"ordinary");
  });

  await test("withdrawing a mindmap excerpt retains its annotation and undo restores the node", async () => {
    const { store } = await fresh();
    const annotations = await store.loadAnnotations("a.pdf");
    annotations.push({id:"ann",docPath:"a.pdf",docKind:"pdf",page:1,type:"highlight",rects:[],text:"excerpt",color:"#ffff00",cardId:"a",createdAt:"2026-10-15"});
    store.saveAnnotationsDebounced("a.pdf", annotations);
    store.addCard(card("a","a.pdf","excerpt")); store.addNode({...node("root",null,"a"),canvasId:store.activeCanvasId});
    const originalDocument = globalThis.document;
    globalThis.document = {createElement:()=>({children:[],append(child){this.children.push(child);},setAttribute(){},addEventListener(_type,callback){this.click=()=>callback({stopPropagation(){}});}})};
    let notice;
    try {
      notice = showExcerptNotice({store,refreshMindmap(){}},"a");
      notice.noticeEl.children.find(button=>button.textContent==="撤回").click();
    } finally { globalThis.document = originalDocument; }
    assert.equal(notice.message,"已撤回入图，原文摘录保留");
    assert.equal(store.getNode("root"),undefined);
    assert.ok((await store.loadAnnotations("a.pdf")).some(item=>item.id==="ann"));
    assert.equal(store.undoLibraryChange(),true);
    assert.ok(store.getNode("root"));
    assert.ok((await store.loadAnnotations("a.pdf")).some(item=>item.id==="ann"));
  });

  await test("subtree copy keeps descendant links and handles children stored before parents", async () => {
    const { store: s } = await fresh();
    s.addCard(card("a", "a.pdf", "A", "image-a")); s.addCard(card("b", "b.pdf", "B", "image-b"));
    s.addNodes([node("grandchild", "child", "b"), node("child", "root", "a"), node("root", null)]);
    s.addEdge("grandchild", "root", "cross");
    const fragment = s.copySubtree(["root"]);
    assert.equal(fragment.nodes.length, 3); assert.equal(fragment.edges.length, 1);
    const set = s.createStudySet("Set", ["a.pdf", "b.pdf"]);
    const canvas = s.createCanvas(set.id, "Independent"); s.setActiveCanvas(canvas.id);
    const ids = s.pasteSubtree(fragment, { canvasId: canvas.id, mode: "clone" });
    const copies = ids.map((id) => s.getNode(id));
    const root = copies.find((n) => n.title === "snapshot-root");
    const child = copies.find((n) => n.title === "snapshot-child");
    const grandchild = copies.find((n) => n.title === "snapshot-grandchild");
    assert.equal(child.parentId, root.id); assert.equal(grandchild.parentId, child.id);
    assert.ok(s.edges.some((edge) => edge.from === grandchild.id && edge.to === root.id));
    assert.notEqual(child.cardId, "a");
    s.updateCard(child.cardId, { front: "clone-only" });
    assert.equal(s.getCard("a").front, "A"); assert.equal(nodeContent(s, child).title, "clone-only");
  });

  await test("reference content is shared and paste undo/redo restores one complete operation", async () => {
    const { store: s } = await fresh(); s.addCard(card("a", "a.pdf", "A")); s.addNode(node("root", null, "a"));
    const fragment = s.copySubtree(["root"]);
    const set = s.createStudySet("Set", ["a.pdf"]); const canvas = s.createCanvas(set.id, "References"); s.setActiveCanvas(canvas.id);
    const before = s.nodes.length;
    const ids = s.pasteSubtree(fragment, { canvasId: canvas.id, mode: "reference" });
    assert.equal(s.getNode(ids[0]).cardId, "a");
    assert.equal(s.undoLibraryChange(), true); assert.equal(s.nodes.length, before); assert.ok(!s.getNode(ids[0]));
    assert.equal(s.redoLibraryChange(), true);
    s.updateCard("a", { front: "shared change" });
    assert.equal(nodeContent(s, s.getNode(ids[0])).title, "shared change");
  });

  await test("multi-document study sets exclude unrelated cards", async () => {
    const { store: s } = await fresh();
    for (const id of ["a", "b", "c"]) s.addCard(card(id, `${id}.pdf`, id));
    s.createStudySet("A+B", ["a.pdf", "b.pdf"]);
    assert.deepEqual(s.getScopedCards().map((c) => c.id).sort(), ["a", "b"]);
  });

  await test("a pasted reference belongs to the destination card and review scope", async () => {
    const { store: s } = await fresh(); s.addCard(card("a", "a.pdf", "A")); s.addNode(node("root", null, "a"));
    const fragment = s.copySubtree(["root"]); s.createStudySet("Empty", []);
    const ids = s.pasteSubtree(fragment, { canvasId: s.activeCanvasId, mode: "reference" });
    assert.ok(s.getScopedNodes().some((n) => n.id === ids[0])); assert.ok(s.getScopedCards().some((c) => c.id === "a"));
  });

  await test("merge keeps images, original sources and backlinks; undo restores originals", async () => {
    const { store: s } = await fresh();
    s.addCard(card("a", "a.pdf", "Original A", "image-a")); s.addCard(card("b", "b.pdf", "Original B", "image-b"));
    s.addCard({ ...card("c", "c.pdf", "C"), links: ["b"] });
    s.mergeCards("a", ["b"]); const merged = s.getCard("a");
    assert.equal(merged.image, "image-a");
    assert.deepEqual(merged.images, ["image-b"]);
    assert.ok(merged.front.includes("Original A") && merged.front.includes("Original B"));
    assert.deepEqual(s.getCard("c").links, ["a"]);
    assert.ok(merged.sources.some((source) => source.docPath === "a.pdf" && source.text === "Original A"));
    assert.equal(s.undoLibraryChange(), true);
    assert.equal(s.getCard("a").front, "Original A"); assert.ok(s.getCard("b")); assert.deepEqual(s.getCard("c").links, ["b"]);
  });

  await test("mixed card/plain-node merge preserves plain text and its image", async () => {
    const { store: s } = await fresh(); s.addCard(card("a", "a.pdf", "A", "image-a"));
    s.addNodes([node("root", null, "a"), { ...node("plain", null, undefined, 1), title: "Unique plain text", image: "image-plain" }]);
    const id = s.mergeNodes(["root", "plain"]); const content = nodeContent(s, s.getNode(id));
    assert.ok(content.title.includes("Unique plain text")); assert.ok(content.images.includes("image-plain"));
  });

  await test("unmerging a clone never overwrites the original merged-card schedule", async () => {
    const { store: s } = await fresh(); s.addCard(card("a", "a.pdf", "A")); s.addCard(card("b", "b.pdf", "B"));
    s.mergeCards("a", ["b"]); s.srs.a = { ...s.srs.a, reps: 42 };
    const independent = s.cloneCard("a"); s.unmergeCard(independent.id);
    assert.equal(s.srs.a.reps, 42);
  });

  await test("reference paste after source deletion recovers the full clipboard snapshot", async () => {
    const { store: s } = await fresh();
    s.addCard({ ...card("a", "a.pdf", "Complete canonical front"), back: "Complete answer", images: ["one", "two"] });
    s.addNode(node("n", null, "a")); const fragment = s.copySubtree(["n"]); s.removeCard("a");
    const ids = s.pasteSubtree(fragment, { mode: "reference" }); const restored = s.getCard(s.getNode(ids[0]).cardId);
    assert.equal(restored.front, "Complete canonical front"); assert.equal(restored.back, "Complete answer"); assert.deepEqual(restored.images, ["one", "two"]);
  });

  await test("merged connections retain every label when endpoints coincide", async () => {
    const { store: s } = await fresh(); s.addNodes([node("a", null), node("b", null), node("c", null)]);
    s.addEdge("a", "c", "label-one"); s.addEdge("b", "c", "label-two"); s.mergeNodes(["a", "b"]);
    const labels = s.edges.filter((edge) => edge.from === "a" && edge.to === "c").map((edge) => edge.label).join(" / ");
    assert.ok(labels.includes("label-one") && labels.includes("label-two"), labels);
  });

  await test("a cut plain-node fragment produces stable shared references across repeated pastes", async () => {
    const { store: s } = await fresh(); s.addNode(node("a", null)); const fragment = s.copySubtree(["a"]); s.removeNode("a");
    const one = s.pasteSubtree(fragment, { mode: "reference" })[0]; const two = s.pasteSubtree(fragment, { mode: "reference" })[0];
    assert.equal(s.getNode(one).cardId, s.getNode(two).cardId);
  });

  await test("cross-canvas parents are rejected before paste changes any data", async () => {
    const { store: s } = await fresh(); const set = s.createStudySet("Set"); const first = s.activeCanvasId;
    s.addNode({ ...node("parent", null), canvasId: first }); const second = s.createCanvas(set.id, "Other").id;
    const count = s.nodes.length;
    assert.throws(() => s.pasteSubtree({ nodes: [node("copy", null)], edges: [], cards: [] }, { canvasId: second, parentId: "parent", mode: "clone" }));
    assert.equal(s.nodes.length, count);
  });

  await test("reparent preserves requested sibling order and refuses subtree cycles atomically", async () => {
    const { store: s } = await fresh();
    s.addNodes([node("root", null), node("a", "root", undefined, 0), node("b", "root", undefined, 1), node("c", "root", undefined, 2)]);
    s.reparentNode("c", "root", 0);
    assert.deepEqual(s.nodes.filter((n) => n.parentId === "root").sort((a, b) => a.order - b.order).map((n) => n.id), ["c", "a", "b"]);
    const before = JSON.stringify(s.nodes);
    assert.throws(() => s.reparentNode("root", "a"));
    assert.equal(JSON.stringify(s.nodes), before);
  });

  await test("a persisted active study set without a selected canvas never leaks unfiled nodes", async () => {
    const { store: s, host } = await fresh(); s.addNode(node("unfiled", null));
    const set = s.createStudySet("Empty", []); const first = s.activeCanvasId;
    await s.flush();
    const load = host.loadData;
    host.loadData = async () => { const data = await load(); delete data.activeCanvasId; return data; };
    const reloaded = new Store(host); stores.push(reloaded); await reloaded.load();
    assert.equal(reloaded.activeStudySetId, set.id); assert.equal(reloaded.activeCanvasId, first);
    assert.deepEqual(reloaded.getScopedNodes(), []);
  });

  await test("study sets, canvas isolation and shared content survive save/reload", async () => {
    const { store: s, host } = await fresh(); s.addCard(card("a", "a.pdf", "A")); s.addNode(node("root", null, "a"));
    const set = s.createStudySet("Set", ["a.pdf"]); const first = s.activeCanvasId;
    const second = s.createCanvas(set.id, "Other"); s.setActiveCanvas(second.id);
    s.pasteSubtree(s.copySubtree(["root"]), { canvasId: second.id, mode: "reference" });
    s.updateCard("a", { front: "persisted shared content" }); await s.flush();
    const reloaded = new Store(host); stores.push(reloaded); await reloaded.load();
    assert.equal(reloaded.activeStudySetId, set.id); assert.equal(reloaded.activeCanvasId, second.id);
    assert.ok(reloaded.getScopedNodes().every((n) => n.canvasId === second.id));
    assert.equal(nodeContent(reloaded, reloaded.getScopedNodes()[0]).title, "persisted shared content");
    reloaded.setActiveCanvas(first); assert.ok(reloaded.getScopedNodes().every((n) => n.canvasId === first));
  });

  await test("nested reverse-order merge survives reload, unmerge and deletion recovery without losing hierarchy or links", async () => {
    const { store: s, host } = await fresh();const set=s.createStudySet("Complex");const canvasId=s.activeCanvasId;
    for (const id of ["a","b","c","d"]) s.addCard(card(id,"",id.toUpperCase()));
    s.addNodes([node("root",null,"a"),node("middle","root","b"),node("leaf","middle","c"),node("child","leaf","d")]);
    s.addEdge("root","child","outer");s.addEdge("middle","child","inner");
    const graph=(store=s)=>({nodes:store.nodes.map(n=>({id:n.id,parent:n.parentId,card:n.cardId})).sort((a,b)=>a.id.localeCompare(b.id)),edges:store.edges.map(e=>({...e})).sort((a,b)=>a.from.localeCompare(b.from))});const before=graph();
    s.mergeNodes(["leaf","root"]);assert.ok(s.getNode("child"));await s.flush();
    let reopenedDisk=await host.loadData();const reopenedHost={...host,loadData:async()=>structuredClone(reopenedDisk),saveData:async value=>{reopenedDisk=structuredClone(value);}};
    const reload=new Store(reopenedHost);stores.push(reload);await reload.load();assert.ok(reload.getCard(reload.getNode("leaf").cardId).mergedCards);
    reload.unmergeCard(reload.getNode("leaf").cardId);assert.deepEqual(graph(reload),before);await reload.flush();
    s.unmergeCard(s.getNode("leaf").cardId);assert.deepEqual(graph(),before);
    assert.equal(s.undoLibraryChange(),true);assert.ok(s.getCard(s.getNode("leaf").cardId).mergedCards);assert.equal(s.redoLibraryChange(),true);assert.deepEqual(graph(),before);
    s.removeNodes(["middle"]);assert.deepEqual(s.nodes.map(n=>n.id),["root"]);assert.equal(s.undoLibraryChange(),true);assert.deepEqual(graph(),before);
  });
  process.stdout.write(`\n${results.filter((result) => result.passed).length}/${results.length} study acceptance checks passed.\n`);
} finally {
  await Promise.all(stores.map((store) => store.flush()));
  await rm(temporary, { recursive: true, force: true });
}
