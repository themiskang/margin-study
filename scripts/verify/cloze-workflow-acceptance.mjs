/**
 * [INPUT]: 依赖填空流程夹具、生产样式和隔离浏览器后端。
 * [OUTPUT]: 验证编号语法、草稿直编、闪卡出题和阅读器直达。
 * [POS]: cloze-workflow 公开浏览器验收入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const [fixture, obsidian, css] = await Promise.all([
  readFile(new URL("./cloze-workflow-fixture.txt", import.meta.url), "utf8"),
  readFile(new URL("../../src/documents/acceptance-fixtures/obsidian.txt", import.meta.url), "utf8"),
  readFile(new URL("../../styles.css", import.meta.url), "utf8"),
]);
const bundle = await build({
  stdin: { contents: fixture.replaceAll("__PROJECT__/", project), resolveDir: project, loader: "ts" },
  bundle: true, platform: "browser", format: "esm", target: "chrome120", write: false,
  plugins: [{ name: "synthetic-host", setup(builder) {
    builder.onResolve({ filter: /^(?:obsidian|crypto|https?|node:https?)$/ },
      ({ path }) => ({ path, namespace: "synthetic" }));
    builder.onLoad({ filter: /.*/, namespace: "synthetic" }, ({ path }) => ({
      contents: path === "obsidian" ? obsidian : "export function createHash() { throw new Error('offline'); } export function request() { throw new Error('offline'); } export function get() { throw new Error('offline'); }",
      loader: "ts",
    }));
  } }],
});
const assets = {
  "/": ["text/html", '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><main id="fixtures"></main><section id="cards"></section><script type="module" src="/fixture.js"></script>'],
  "/styles.css": ["text/css", css],
  "/fixture.js": ["text/javascript", bundle.outputFiles[0].contents],
};
const server = createServer((request, response) => {
  const asset = Object.hasOwn(assets, request.url) && assets[request.url];
  if (!asset) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = (...args) => runBrowser("bili03-" + process.pid, ...args);
const evaluate = async expression => JSON.parse((await browser("eval", expression)).stdout);
const wait = expression => browser("wait", "--fn", expression);
const findButton = name => browser("find", "role", "button", "click", "--name", name, "--exact");
const click = selector => browser("click", selector);
const press = key => browser("press", key);
const front = ".ms-native-card-excerpt";
const back = ".ms-native-card-note";
const format = ".ms-native-card-formatbar";
const plain = format + ' [aria-label="挖空"]';
const numbered = format + ' [aria-label="独立空"]';
const save = ".ms-native-card-save";
const select = (selector, start, end) => evaluate(
  '((input) => { input.focus(); input.setSelectionRange(' + start + ',' + end + '); return true; })(document.querySelector(' + JSON.stringify(selector) + '))',
);
const value = selector => evaluate("document.querySelector(" + JSON.stringify(selector) + ").value");
const selection = selector => evaluate(
  "((input) => input.value.slice(input.selectionStart, input.selectionEnd))(document.querySelector(" + JSON.stringify(selector) + "))",
);
const snapshot = () => evaluate("window.clozeFixture.snapshot()");
const drag = async (start, end) => {
  await browser("mouse", "move", ...start.map(Math.round));
  await browser("mouse", "down");
  await browser("mouse", "move", ...end.map(Math.round));
  await browser("mouse", "up");
};
const dragReaderText = async text => {
  const points = await evaluate("((text) => {" +
    "const walker = document.createTreeWalker(document.getElementById('fixtures'), NodeFilter.SHOW_TEXT);" +
    "let node; while ((node = walker.nextNode()) && node.data !== text) {}" +
    "const range = document.createRange(); range.selectNodeContents(node);" +
    "const rect = range.getBoundingClientRect(), y = rect.top + rect.height / 2;" +
    "return [[rect.left + 1, y], [rect.right - 1, y]];" +
    "})(" + JSON.stringify(text) + ")");
  await drag(...points);
  await wait("document.querySelector('.ms-context-primary [data-action-id=cloze-card]')?.checkVisibility()");
};
const assertFocusedEditor = async expected => {
  await wait("document.activeElement?.matches('.ms-native-card-excerpt')");
  assert.equal(await value(front), expected);
  assert.equal(await evaluate("document.querySelector('.ms-native-card-formatbar').checkVisibility()"), true);
};

try {
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("set", "viewport", "1200", "900");
  await wait("Boolean(window.clozeFixture || window.fixtureError)");
  assert.equal(await evaluate("window.fixtureError || null"), null);
  const syntax = await evaluate(`(() => {
    const { nextClozeIndex: next, toggleNumberedCloze: toggle } = window.clozeFixture;
    const one = toggle("甲 乙", 0, 1, next("甲 乙"));
    const two = toggle(one, one.indexOf("乙"), one.length, next(one));
    const inner = toggle(two, two.indexOf("甲"), two.indexOf("甲") + 1, next(two));
    const full = toggle(inner, 2, inner.length, next(inner));
    const hinted = "{{c3::{x}::提示}}";
    const invalid = [[" ", 0, 1], ["{{甲}}", 2, 3], ["{{c1::甲乙}}", 6, 7],
      ["{{c1::甲", 6, 7], ["{{c1::{{甲}}}}", 0, 13], ["😀", 0, 1], ["甲::乙", 0, 4], ["甲}}", 0, 2]];
    return { one, two, inner, full, next: next("{{c7::正面}}", "{{c3::答案}}", "{{普通}}"),
      hinted: toggle(hinted, 6, 9, 4),
      errors: invalid.map(([value, start, end]) => {
        try { toggle(value, start, end, 4); return ""; } catch (error) { return error.message; }
      }) };
  })()`);
  assert.deepEqual([syntax.one, syntax.two, syntax.inner, syntax.full, syntax.next, syntax.hinted],
    ["{{c1::甲}} 乙", "{{c1::甲}} {{c2::乙}}", "甲 {{c2::乙}}", "甲 乙", 8, "{x}"]);
  assert.ok(syntax.errors.every(message => /[一-龥]/.test(message)), JSON.stringify(syntax.errors));
  console.log("PASS D1 连续编号、按内文与完整标记撤销、拒绝非法选区");

  await findButton("新建闪卡");
  await browser("fill", front, "Alpha beta");
  const points = await evaluate(`(() => {
    const input = document.querySelector(".ms-native-card-excerpt");
    const rect = input.getBoundingClientRect(), style = getComputedStyle(input);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    const x = rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const y = rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.fontSize) / 2;
    return [[x + 1, y], [x + ctx.measureText("Alpha").width, y]];
  })()`);
  await drag(...points);
  assert.equal(await selection(front), "Alpha");
  assert.equal(await evaluate("document.querySelector('.ms-native-card-formatbar button').textContent"), "Markdown");
  await click(plain);
  assert.equal(await value(front), "{{Alpha}} beta");
  await click(plain);
  assert.equal(await value(front), "Alpha beta");
  await select(front, 0, 5);
  await click(numbered);
  assert.equal(await value(front), "{{c1::Alpha}} beta");
  await select(front, 14, 18);
  await click(numbered);
  assert.equal(await value(front), "{{c1::Alpha}} {{c2::beta}}");
  await click(numbered);
  assert.equal(await value(front), "{{c1::Alpha}} beta");
  await browser("fill", back, "Answer");
  await select(back, 0, 6);
  await press("Control+Shift+c");
  assert.equal(await value(back), "{{Answer}}");
  await press("Meta+Shift+c");
  assert.equal(await value(back), "Answer");
  await select(back, 0, 6);
  await press("Meta+Shift+Alt+c");
  assert.equal(await value(back), "{{c2::Answer}}");
  await press("Control+Shift+Alt+c");
  assert.equal(await value(back), "Answer");
  await select(back, 6, 6);
  await press("c");
  assert.equal(await value(back), "Answerc");
  await click(numbered);
  assert.equal(await value(back), "Answerc{{c2::答案}}");
  assert.equal(await selection(back), "答案");
  assert.equal((await snapshot()).cards.length, 0);
  await click(format + " button:first-child");
  await wait("document.querySelector('.ms-native-card-rich-preview')?.textContent.includes('Answerc{{c2::答案}}')");
  await click(format + " button:first-child");
  await click(save);
  const draftSaved = (await snapshot()).cards[0];
  assert.equal(draftSaved.front, "{{c1::Alpha}} beta");
  assert.equal(draftSaved.back, "Answerc{{c2::答案}}");
  assert.match((await evaluate("window.clozeFixture.renderFirstQuestion(" + JSON.stringify(draftSaved.id) + ")")).text, /•••.*beta/);
  await evaluate("window.clozeFixture.openExcerptDraft(); true");
  await findButton("更多卡片操作");
  await select(front, 0, 4);
  await findButton("独立填空");
  assert.equal(await value(front), "{{c1::保留选区}} 其余原文");
  await press("Escape");
  console.log("PASS D2 草稿真实指针、按钮、四组快捷键、占位选中、预览与保存");

  await findButton("新建闪卡");
  await findButton("更多卡片操作");
  await browser("fill", '[data-card-part="title"]', "刑法原则");
  const principles = "核心原则是 {{c1::罪刑法定}} 与 {{c2::罪责刑相适应}}";
  await browser("fill", front, principles);
  await evaluate("window.clozeFixture.uploadImage(); true");
  await wait("Boolean(document.querySelector('[aria-label=\"卡片附加图片\"]'))");
  await click(save);
  const flashcard = (await snapshot()).cards.find(card => card.title === "刑法原则");
  assert.equal(flashcard.front, principles);
  assert.equal(flashcard.reviewQuestion, undefined);
  assert.deepEqual(flashcard.questions, [["cloze", "cloze:1"], ["cloze", "cloze:2"]]);
  await click('[data-card-id="' + flashcard.id + '"]');
  await findButton("更多卡片操作");
  await findButton("创建 / 编辑图片遮挡");
  await wait("document.querySelector('[data-occlusion-overlay]')?.clientWidth > 10");
  const mask = await evaluate(`(() => {
    const { left, top, width, height } = document.querySelector("[data-occlusion-overlay]").getBoundingClientRect();
    return [[left + width * .2, top + height * .2], [left + width * .6, top + height * .6]];
  })()`);
  await drag(...mask);
  await findButton("保存遮挡题");
  const masked = (await snapshot()).cards.find(card => card.id === flashcard.id);
  assert.equal(masked.questions.length, 3);
  assert.equal(masked.questions[2][0], "occlusion");
  await press("Escape");
  console.log("PASS D3 标题闪卡生成两道独立填空题与一道图片遮挡题");

  await evaluate("window.clozeFixture.enableAutoReview(); true");
  const readerText = await evaluate("window.clozeFixture.text");
  for (const kind of ["pdf", "word"]) {
    await evaluate("window.clozeFixture.openReader(" + JSON.stringify(kind) + ").then(() => true)");
    const before = await snapshot();
    await dragReaderText(readerText[kind]);
    assert.equal(await evaluate("document.querySelector('.ms-context-primary [data-action-id=excerpt-card]').nextElementSibling.dataset.actionId"), "cloze-card");
    assert.equal(await evaluate("Boolean(document.querySelector('.ms-context-primary [data-action-id=speech]'))"), false);
    await click('.ms-context-primary [data-action-id="cloze-card"]');
    await assertFocusedEditor(readerText[kind]);
    const initial = await snapshot();
    assert.equal(initial.cards.length, before.cards.length + 1);
    assert.equal(initial.annotations.length, before.annotations.length + 1);
    assert.equal(initial.libraryRevision, before.libraryRevision, "选区建卡由阅读器的单次撤销接管");
    const annotation = initial.annotations.at(-1);
    const card = initial.cards.find(item => item.id === annotation.cardId);
    assert.equal(card.anchorAnnId, annotation.id);
    if (kind === "pdf") {
      await press("Escape");
      await evaluate("Promise.resolve(window.clozeFixture.undo()).then(() => true)");
      const undone = await snapshot();
      assert.equal(undone.cards.length, before.cards.length);
      assert.equal(undone.annotations.length, before.annotations.length);
      await dragReaderText(readerText[kind]);
      await click('.ms-context-primary [data-action-id="cloze-card"]');
      await assertFocusedEditor(readerText[kind]);
    }
    const word = readerText[kind].split(" ")[0];
    await select(front, 0, word.length);
    await click(plain);
    assert.equal(await value(front), "{{" + word + "}}" + readerText[kind].slice(word.length));
    await click(save);
    const saved = await snapshot();
    assert.deepEqual(saved.cards.at(-1).questions, [["cloze", "cloze:0"]]);
    assert.deepEqual(saved.due.filter(question => question.cardId === saved.cards.at(-1).id).map(question => question.kind), ["cloze"]);
    console.log("PASS D4 " + kind.toUpperCase() + " 选区直达、单次建立来源与复习题");
  }

  // 先生成没有卡片的普通高亮，再验证浮窗建卡和复用。
  await dragReaderText(readerText.annotation);
  await click('.ms-context-primary [data-action-id="highlight"]');
  const beforeMenu = await snapshot();
  const ann = beforeMenu.annotations.find(item => item.text === readerText.annotation);
  assert.ok(ann && !ann.cardId);
  const anchor = '[data-ann-id="' + ann.id + '"]';
  await click(anchor);
  assert.equal(await evaluate("[...document.querySelectorAll('.ms-ann-pop button')].find(button => button.textContent === '闪卡').nextElementSibling.textContent"), "填空卡");
  await findButton("填空卡");
  await assertFocusedEditor(readerText.annotation);
  const afterMenu = await snapshot();
  assert.equal(afterMenu.cards.length, beforeMenu.cards.length + 1);
  assert.equal(afterMenu.annotations.length, beforeMenu.annotations.length);
  assert.equal(afterMenu.libraryRevision, beforeMenu.libraryRevision + 1);
  assert.equal(afterMenu.annotations.find(item => item.id === ann.id).cardId, afterMenu.cards.at(-1).id);
  await press("Escape");
  await click(anchor);
  await findButton("填空卡");
  await assertFocusedEditor(readerText.annotation);
  assert.deepEqual(await snapshot(), afterMenu);
  console.log("PASS D4 标注浮窗建卡与无额外写入复用");
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
