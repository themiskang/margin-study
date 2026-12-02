/**
 * [INPUT]: 使用 fflate、WordReaderView、Store、合成 Obsidian 宿主与浏览器验收后端。
 * [OUTPUT]: 报告 DOCX 结构、安全输出、批注重开和坏包诊断结果。
 * [POS]: 从合成库打开真实 DOCX ZIP。解析器和批注控制器均走生产路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zipSync, strToU8 } from "fflate";
import { runBrowser } from "./ego-harness.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
const part = (name, content) => `<w:${name} xmlns:w="${w}" xmlns:r="${r}">${content}</w:${name}>`;
const run = text => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content, props = "") => `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${content}</w:p>`;
const heading = (style, text) => p(run(text), `<w:pStyle w:val="${style}"/>`);
const item = (id, level, text) => p(run(text), `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`);
const tc = (text, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${p(text ? run(text) : "")}</w:tc>`;
const rel = (id, type, target, external = false) =>
  `<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`;
const rels = content => `<Relationships xmlns="${relNs}">${content}</Relationships>`;
const styled = (property, text) => `<w:r><w:rPr>${property}</w:rPr><w:t>${text}</w:t></w:r>`;
const image = id => `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="95250" cy="95250"/><wp:docPr id="1" name="PNG" descr="图片 &quot;说明&quot;"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aN0AAAAASUVORK5CYII=", "base64");
const fixtureParts = {
  "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/>' +
    ["document", "styles", "numbering", "footnotes"].map(name => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name === "document" ? "document.main" : name}+xml"/>`).join("") + "</Types>",
  "_rels/.rels": rels(rel("doc", "officeDocument", "word/document.xml")),
  "word/document.xml": part("document", "<w:body>" +
    heading("Heading1", "第一章") + p(run("中文段落。 English &amp; literal &lt;img onerror=blocked&gt;.")) +
    heading("LightOutline", "Second heading") + heading("Heading3", "第三节") +
    p(styled("<w:b/>", "Bold") + styled("<w:i/>", "Italic") + styled('<w:u w:val="single"/>', "Underline") +
      styled("<w:strike/>", "Strike") + styled('<w:vertAlign w:val="superscript"/>', "Super") +
      styled('<w:vertAlign w:val="subscript"/>', "Sub") + "<w:r><w:br/><w:tab/><w:t>Tabbed</w:t></w:r>") +
    item(10, 0, "Parent") + item(10, 1, "Nested bullet") + item(10, 0, "Next item") + item(20, 0, "Top bullet") +
    "<w:tbl><w:tr>" + tc("Merged", '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>') + tc("Right one") +
    "</w:tr><w:tr>" + tc("", '<w:gridSpan w:val="2"/><w:vMerge/>') + tc("Right two") + "</w:tr></w:tbl>" +
    p('<w:hyperlink r:id="good">' + run("Safe link") + '</w:hyperlink>' +
      '<w:hyperlink r:id="bad">' + run("Blocked link") + '</w:hyperlink>' +
      '<w:hyperlink r:id="mail">' + run("Mail link") + '</w:hyperlink>') +
    p(image("png") + image("externalImage")) +
    p(run("Footnote reference") + '<w:r><w:footnoteReference w:id="9"/></w:r>') +
    Array.from({ length: 55 }, (_, i) => p(run(i === 35 ? "前文 Target phrase to annotate 后文" : `Filler paragraph ${i}`))).join("") +
    p(run("Fourth heading"), '<w:outlineLvl w:val="3"/>') + heading("Heading5", "第五节") + heading("Heading6", "第六节") +
    "</w:body>"),
  "word/styles.xml": part("styles", '<w:style w:type="paragraph" w:styleId="OutlineBase"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="LightOutline"><w:basedOn w:val="OutlineBase"/></w:style>'),
  "word/numbering.xml": part("numbering", '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="10"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride></w:num><w:num w:numId="20"><w:abstractNumId w:val="1"/></w:num>'),
  "word/_rels/document.xml.rels": rels([
    rel("sty", "styles", "styles.xml"), rel("num", "numbering", "numbering.xml"), rel("notes", "footnotes", "footnotes.xml"),
    rel("good", "hyperlink", "https://example.invalid/a?x=1&amp;y=&quot;2&quot;", true),
    rel("bad", "hyperlink", "java&#x9;script:invalid", true),
    rel("mail", "hyperlink", "mailto:read@example.invalid", true),
    rel("png", "image", "media/synthetic.png"), rel("externalImage", "image", "https://example.invalid/image.png", true),
  ].join("")),
  "word/footnotes.xml": part("footnotes", '<w:footnote w:id="9">' + p('<w:r><w:footnoteRef/></w:r>' + run("脚注内容。 Footnote text.")) + "</w:footnote>"),
  "word/media/synthetic.png": png,
};
function zip(parts) {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([path, data]) => [
    path, typeof data === "string" ? strToU8(data) : data,
  ]))));
}
const docx = zip(fixtureParts);
const encrypted = Buffer.from(docx);
const centralDir = encrypted.readUInt32LE(encrypted.length - 6);
encrypted.writeUInt16LE(encrypted.readUInt16LE(centralDir + 8) | 1, centralDir + 8);
const badCrc = Buffer.from(docx);
const imageHeader = badCrc.lastIndexOf(Buffer.from("word/media/synthetic.png"));
badCrc[imageHeader - 30] ^= 1;
const badXml = zip({ ...fixtureParts, "word/document.xml": `<w:document xmlns:w="${w}"><w:body>` });
const missing = zip({ "[Content_Types].xml": fixtureParts["[Content_Types].xml"] });
const files = {
  "学案.docx": docx, "截断.docx": docx.subarray(0, -16), "校验失败.docx": badCrc,
  "缺正文.docx": missing, "坏正文.docx": badXml, "加密.docx": encrypted,
  "加密容器.docx": Buffer.from("d0cf11e0a1b11ae1", "hex"),
};

async function verify({ WordReaderView, Store, TFile, notices, files }) {
  const checks = [];
  const test = async (name, fn) => {
    try { await fn(); checks.push({ name, pass: true }); }
    catch (error) { checks.push({ name, error: String(error) }); }
  };
  const expect = (condition, message) => { if (!condition) throw new Error(message); };
  const waitFor = async (predicate, message) => {
    const end = performance.now() + 3000;
    while (!predicate()) {
      if (performance.now() > end) throw new Error(message);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const sources = new Map(Object.entries(files).map(([path, encoded]) => [
    path, { file: new TFile(path), bytes: Uint8Array.from(atob(encoded), char => char.charCodeAt(0)) },
  ]));
  const sidecars = new Map();
  let disk = {};
  const app = {
    vault: {
      getAbstractFileByPath: path => sources.get(path)?.file,
      readBinary: async file => sources.get(file.path).bytes.slice().buffer,
      adapter: {
        exists: async path => sidecars.has(path), read: async path => sidecars.get(path),
        write: async (path, content) => { sidecars.set(path, content); },
        remove: async path => { sidecars.delete(path); },
        mkdir: async () => {},
      },
    },
    workspace: { requestSaveLayout() {} },
  };
  let store, reader;
  const reopen = async state => {
    if (reader) {
      await reader.onClose();
      reader.unload();
      reader.containerEl.remove();
      await store.flush();
    }
    store = new Store({
      app, loadData: async () => structuredClone(disk), saveData: async data => { disk = structuredClone(data); },
    });
    await store.load();
    reader = new WordReaderView({ app }, { app, store, refreshSidebar() {}, refreshMindmap() {}, async ensureSplitLayout() {} });
    reader.load();
    await reader.setState(state);
    await reader.onOpen();
    return reader.getBodyEl();
  };
  const path = "学案.docx";
  let body = await reopen({ filePath: path });
  await test("标题与目录保留 H1–H6 和层级", () => {
    const outline = reader.getNavigationOutline();
    expect(JSON.stringify(outline.map(({ title, level }) => [title, level])) ===
      JSON.stringify([["第一章", 0], ["Second heading", 1], ["第三节", 2], ["Fourth heading", 3], ["第五节", 4], ["第六节", 5]]),
    JSON.stringify(outline) + " / " + notices.at(-1));
    expect(body.querySelector("h1 + p + h2 + h3"), "标题层级未生成");
    expect(body.querySelector("h1 + p").textContent === "中文段落。 English & literal <img onerror=blocked>.", "中英文或转义文本错误");
  });
  await test("行内格式、换行和制表符", () => {
    for (const [selector, text] of Object.entries({ strong: "Bold", em: "Italic", u: "Underline", s: "Strike", sup: "Super", sub: "Sub" })) {
      expect([...body.querySelectorAll(selector)].some(node => node.textContent === text), selector + " 缺失");
    }
    expect(body.querySelector("br")?.parentElement.textContent.includes("\tTabbed"), "换行或制表符缺失");
  });
  await test("有序、无序和混合多级列表", () => {
    const list = body.querySelector("ol");
    expect(list?.start === 3 && list.children.length === 2 && list.children[1].textContent === "Next item", "有序项或起始值错误");
    expect(list.querySelector("li > ul > li")?.textContent === "Nested bullet", "嵌套无序项缺失");
    expect(list.nextElementSibling?.matches("ul") && list.nextElementSibling.textContent === "Top bullet", "顶层无序项缺失");
  });
  await test("表格横向和纵向合并", () => {
    const rows = body.querySelector("table")?.rows;
    expect(rows?.length === 2 && rows[0].cells.length === 2 && rows[1].cells.length === 1, "表行或表格单元格数量错误");
    const merged = rows[0].cells[0];
    expect(merged.colSpan === 2 && merged.rowSpan === 2 && merged.textContent === "Merged" && rows[1].cells[0].textContent === "Right two", "表格合并错误");
  });
  await test("过滤不安全链接和远程图片", () => {
    const links = [...body.querySelectorAll("a")];
    const safe = links.find(link => link.textContent === "Safe link");
    expect(new URL(safe.href).searchParams.get("y") === '"2"', "合法 HTTPS 链接或 HTML 属性转义错误");
    expect(links.some(link => link.textContent === "Mail link" && link.protocol === "mailto:"), "邮件链接丢失");
    expect(body.textContent.includes("Blocked link") && !links.some(link => link.textContent === "Blocked link" && link.hasAttribute("href")), "不安全链接可点击");
    expect(!body.querySelector("[onerror],script,iframe") && body.querySelectorAll("img").length === 1, "异常元素、事件属性或远程图片进入 DOM");
  });
  await test("嵌入 PNG 解码并显示", async () => {
    const img = body.querySelector("img");
    expect(img?.getAttribute("src")?.startsWith("data:image/png;base64,"), "PNG 未从 ZIP 读取");
    await img.decode();
    expect(img.naturalWidth === 1 && img.getBoundingClientRect().width > 0 && img.alt === '图片 "说明"', "PNG 未解码、显示或保留替代文字");
  });
  await test("脚注文本和引用对应", () => {
    const ref = body.querySelector("sup a[href^='#']");
    const note = ref && [...body.querySelectorAll("li[id]")].find(node => "#" + node.id === ref.getAttribute("href"));
    expect(note?.textContent.includes("脚注内容。 Footnote text.") && ref.textContent === "[1]", "脚注关联或文本丢失");
  });
  await test("高亮写入侧车，重开恢复位置和批注", async () => {
    const paragraph = [...body.querySelectorAll("p")].find(node => node.textContent.includes("Target phrase to annotate"));
    expect(paragraph, "缺少批注目标段落");
    const scroll = reader.getScrollContainer();
    scroll.scrollTop = paragraph.offsetTop - 30;
    const phrase = "Target phrase to annotate";
    const range = document.createRange();
    const start = paragraph.firstChild.textContent.indexOf(phrase);
    range.setStart(paragraph.firstChild, start);
    range.setEnd(paragraph.firstChild, start + phrase.length);
    reader.setAutomaticTextExcerpt(true);
    window.getSelection().addRange(range);
    await waitFor(() => body.querySelector(".ms-hl"), "选择文字后未生成高亮");
    const id = body.querySelector(".ms-hl").dataset.annId;
    expect(body.querySelector(".ms-hl").textContent === phrase, "新高亮范围错误");
    const state = reader.getState(), top = scroll.scrollTop;
    expect(top > 300 && state.position.ratio > 0, "未记录有效阅读位置");
    body = await reopen(state);
    const saved = JSON.parse(sidecars.get(path + ".mstudy.json"));
    expect(JSON.stringify(saved).includes(id), "批注未写入侧车");
    expect(body.querySelector(`[data-ann-id="${id}"]`)?.textContent === phrase, "重开后高亮锚点错误");
    expect(Math.abs(reader.getScrollContainer().scrollTop - top) < 5, "重开阅读位置偏差");
    reader.flashAnnotation(id);
    expect(body.dataset.msAnchorNavigation === "exact", "批注定位不精确");
  });
  await test("损坏、缺件、无效 XML 和加密包提示后可重试", async () => {
    for (const [path, message] of [
      ["截断.docx", /ZIP.*损坏/], ["校验失败.docx", /ZIP.*损坏/], ["缺正文.docx", /缺少.*word\/document\.xml/],
      ["坏正文.docx", /word\/document\.xml.*XML/], ["加密.docx", /加密/], ["加密容器.docx", /加密/],
    ]) {
      await reader.loadFileByPath(path);
      expect(notices.at(-1).startsWith("Word 转换失败：") && message.test(notices.at(-1)), notices.at(-1));
      expect(reader.getNavigationOutline().length === 0, "无效包保留了旧目录");
    }
    await reader.loadFileByPath(path);
    expect(reader.getNavigationOutline()[0]?.title === "第一章", "坏包后无法重试打开");
  });
  await reader.onClose();
  reader.unload();
  reader.containerEl.remove();
  return checks;
}

const hostSource = await readFile(new URL("../../src/workspace/obsidian-fixture.txt", import.meta.url), "utf8");
const bytes = Object.fromEntries(Object.entries(files).map(([path, data]) => [path, data.toString("base64")]));
const { outputFiles: [bundle] } = await build({
  stdin: {
    resolveDir: root,
    contents: `import { WordReaderView } from "./src/word/wordReader";
import { Store } from "./src/model/store";
import { TFile, notices } from "obsidian";
(${verify})({ WordReaderView, Store, TFile, notices, files: ${JSON.stringify(bytes)} })
  .then(checks => { window.docxReport = { checks }; }, error => { window.docxReport = { fatal: error.stack }; });`,
  },
  bundle: true,
  write: false,
  plugins: [{ name: "synthetic-obsidian", setup(builder) {
    builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "host" }));
    builder.onLoad({ filter: /.*/, namespace: "host" }, () => ({ contents: hostSource, loader: "ts" }));
  } }],
});
const server = createServer((request, response) => {
  if (request.url === "/fixture.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.contents);
    return;
  }
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:",
  }).end(`<!doctype html><meta charset="utf-8"><title>DOCX 验收</title>
<style>.ms-word-scroll{height:300px;width:620px;overflow:auto;position:relative}</style>
<main id="fixtures"></main><script src="/fixture.js" defer></script>`);
});
const browser = (...args) => runBrowser(`marginstudy-docx-native-${process.pid}`, ...args);
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  await browser("wait", "--fn", "Boolean(window.docxReport)");
  const report = JSON.parse((await browser("eval", "window.docxReport")).stdout);
  assert.ok(!report.fatal, report.fatal);
  for (const check of report.checks) console.log(`${check.pass ? "PASS" : "FAIL"} ${check.name}${check.error ? " " + check.error : ""}`);
  const passed = report.checks.filter(check => check.pass).length;
  console.log(`${passed}/${report.checks.length} DOCX native parser assertions passed`);
  assert.ok(passed > 0 && passed === report.checks.length);
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
