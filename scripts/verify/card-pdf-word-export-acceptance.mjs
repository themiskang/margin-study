/**
 * [INPUT]: 生产文档导出接口、docxToHtml、内存 Vault 和浏览器原生图片解码。
 * [OUTPUT]: 校验两种模式下的 Word 往返、PDF 多页像素、文件写入与弹窗交互。
 * [POS]: FB18-04 无私有夹具的公开浏览器验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

async function verify() {
  const check = (value, message) => { if (!value) throw Error(message); };
  const png = document.createElement("canvas");
  png.width = 800; png.height = 100;
  const brush = png.getContext("2d");
  brush.fillStyle = "#ff00ff";
  brush.fillRect(0, 0, 800, 100);
  const bytes = data => Uint8Array.from(atob(data.split(",")[1]), c => c.charCodeAt(0)).buffer;
  const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAkQBADs=";
  const file = new TFile("附件/动画.gif");
  const writes = new Map();
  let binaryReads = 0;
  const vault = {
    getAbstractFileByPath: path => path === file.path ? file : null,
    readBinary: async item => { binaryReads++; return item === file ? bytes(gif) : null; },
    adapter: {
      exists: async path => writes.has(path) || path === "_marginstudy-media/photo.jpg",
      readBinary: async path => { binaryReads++; return path === "_marginstudy-media/photo.jpg" ? bytes(png.toDataURL("image/jpeg")) : null; },
    },
    createBinary: async (path, buffer) => {
      check(!writes.has(path) && buffer instanceof ArrayBuffer, "覆盖文件或写入类型错误");
      writes.set(path, buffer);
    },
  };
  const plugin = { app: { vault }, store: { getNodesByCard: id => id === "a" ? [{ comments: ["节点甲", "节点乙"] }] : [] } };
  const card = {
    id: "a", type: "excerpt", title: '中文<>&"\'\x01标题', front: "正文{{核心}}\n其次{{c1::重点::提示}}。",
    back: "笔记{{背空}}", extendText: [{ text: "批注甲" }, { text: "批注乙" }], color: "#c13952",
    tags: ["复习"], sources: [{ docPath: "教材.pdf", page: 9 }, { docPath: "第二本.pdf", page: 10 }],
    image: png.toDataURL(), images: [file.path, "_marginstudy-media/photo.jpg", png.toDataURL("image/webp"), "不存在.png"],
  };
  const flash = { id: "b", type: "flashcard", title: "第二题", front: "什么是学习？", back: "独立答案{{回忆}}" };
  const selection = [null, {}, { ...flash, hidden: true, id: "c", title: "隐藏卡" }, card, { ...card, title: "重复卡" }, flash];
  const html = buffer => new DOMParser().parseFromString(docxToHtml(buffer), "text/html").body;
  const modes = ["answers", "blank"];
  const title = "复习/测试:*?";
  const summary = {};
  for (const clozeMode of modes) {
    const result = await buildCardsDocx(plugin, selection, { format: "docx", title, clozeMode });
    const zip = unzipSync(result.bytes);
    check(result.cardCount === 2 && result.imageCount === 4, "规整或图片数错误");
    for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels",
      "word/media/image1.png", "word/media/image2.gif", "word/media/image3.jpeg", "word/media/image4.webp"]) check(zip[name], "缺少 " + name);
    const xml = {};
    for (const [name, data] of Object.entries(zip)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      xml[name] = new DOMParser().parseFromString(strFromU8(data), "application/xml");
      check(!xml[name].querySelector("parsererror"), "XML 损坏 " + name);
    }
    const doc = xml["word/document.xml"];
    const extents = [...doc.getElementsByTagNameNS("*", "extent")];
    check(doc.getElementsByTagNameNS("*", "pgSz")[0].getAttribute("w:w") === "11906" && extents.length === 4, "A4 或图片尺寸缺失");
    for (const index of [0, 2, 3]) {
      const e = extents[index];
      check(+e.getAttribute("cx") === 5400000 && +e.getAttribute("cy") === 675000, "图片未按 8:1 缩放");
    }
    const body = html(result.bytes.buffer);
    const text = body.textContent;
    for (const part of [title, '中文<>&"\'标题', "第二题", "正文", "其次", "什么是学习？", "笔记", "批注甲", "批注乙", "节点甲", "节点乙",
      "#复习", "教材.pdf", "p9", "第二本.pdf", "p10", "[图片不可用]"]) check(text.includes(part), "往返缺少 " + part);
    check(!/隐藏卡|重复卡|\{\{/.test(text) && text.indexOf("正文") < text.indexOf("第二题"), "去重、顺序或填空语法错误");
    const images = [...body.querySelectorAll("img")];
    check(images.length === 4 && images[1].src === gif, "图片内容未保留");
    check(images.every(img => img.complete), "图片未完成加载");
    const [questions, key] = text.split("参考答案");
    for (const answer of ["核心", "重点", "背空", "独立答案", "回忆"]) {
      check(clozeMode === "blank" ? !questions.includes(answer) && key?.includes(answer) : !key && questions.includes(answer), "答案分区错误 " + answer);
    }
    if (clozeMode === "blank") check(questions.includes("________") && questions.includes("____(提示)____"), "练习卷空位错误");
    else check([...body.querySelectorAll("strong,b")].some(item => item.textContent === "核心"), "未加粗挖空");
    summary["docx-" + clozeMode] = { images: images.length, cards: result.cardCount };
  }
  const pdfCards = Array.from({ length: 18 }, (_, i) => ({ ...flash, id: "pdf-" + i, title: "第" + i + "题", front: ("多页中文内容 ".repeat(18)) + "{{答案}}" }));
  let textPixels = 0;
  const pdfTexts = [];
  const pdfBounds = [];
  const pdfRects = [];
  const pdfImages = [];
  let nonWhitePages = 0;
  const originalFillText = CanvasRenderingContext2D.prototype.fillText;
  const originalFillRect = CanvasRenderingContext2D.prototype.fillRect;
  const originalDrawImage = CanvasRenderingContext2D.prototype.drawImage;
  const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
    textPixels++; pdfTexts.push(String(text));
    const measured = this.measureText(String(text)).width;
    pdfBounds.push({ text: String(text), x, y, width: measured, font: this.font });
    return originalFillText.call(this, text, x, y, ...rest);
  };
  CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
    pdfRects.push({ color: this.fillStyle, x, y, w, h });
    return originalFillRect.call(this, x, y, w, h);
  };
  CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
    pdfImages.push({ src: image?.src ?? "", args });
    return originalDrawImage.call(this, image, ...args);
  };
  CanvasRenderingContext2D.prototype.getImageData = function (...args) {
    const data = originalGetImageData.apply(this, args);
    for (let i = 0; i < data.data.length; i += 4) {
      if (data.data[i] < 250 || data.data[i + 1] < 250 || data.data[i + 2] < 250 || data.data[i + 3] < 250) { nonWhitePages++; break; }
    }
    return data;
  };
  const readsBeforePdf = binaryReads;
  const pdfResult = await buildCardsPdf(plugin, pdfCards, { format: "pdf", title: "多页学习单", clozeMode: "blank" });
  const loaded = await PDFDocument.load(pdfResult.bytes);
  check(loaded.getPageCount() >= 2 && textPixels > 10, "PDF 未生成多页非空内容");
  check(nonWhitePages === loaded.getPageCount(), "PDF 页面存在空白像素快照");
  check(pdfTexts.filter(text => text === "多页学习单").length === 1, "PDF 首页标题重复绘制");
  check(pdfTexts.filter(text => /^第 \d+ \/ \d+ 页$/.test(text)).length === loaded.getPageCount(), "PDF 页码缺失");
  check(pdfBounds.filter(item => item.font === "600 17px sans-serif").every(item => item.text === "多页学习单" || item.text === "参考答案"), "跨页字体状态污染");
  for (const item of pdfBounds) {
    if (item.x === 595.28 / 2) continue;
    check(item.x >= 36 - 0.01 && item.x + item.width <= 595.28 - 36 + 0.01, `PDF 文本越出版心 ${item.text} @ ${item.x}+${item.width}`);
  }
  const bodyStarts = pdfBounds.filter(item => item.x === 36 && item.font === "400 10px sans-serif").map(item => `${item.x},${item.y}`);
  check(bodyStarts.length - new Set(bodyStarts).size <= loaded.getPageCount(), "PDF 正文行发生重叠");
  for (const item of loaded.getPages()) check(Math.abs(item.getWidth() - 595.28) < 1 && Math.abs(item.getHeight() - 841.89) < 1, "PDF 页面不是 A4");
  const imageDrawsBeforeAnswer = pdfImages.length;
  const readsBeforeAnswerPdf = binaryReads;
  const pdfAnswers = await buildCardsPdf(plugin, [card, flash], { format: "pdf", title: "答案高亮", clozeMode: "answers" });
  check(pdfAnswers.pageCount >= 1, "answers PDF 未生成");
  const answerImages = pdfImages.slice(imageDrawsBeforeAnswer);
  check(answerImages.length === 4, "PDF 图片首帧绘制数量错误");
  check(new Set(answerImages.map(item => (item.src.match(/^data:image\/([^;]+)/)?.[1] ?? "").replace("jpg", "jpeg"))).size === 4, "PDF 未覆盖 PNG/JPG/GIF/WebP 图片");
  check(pdfRects.some(item => item.color === "#fff2a8"), "answers PDF 缺少挖空浅黄高亮");
  check(pdfRects.some(item => item.color === card.color && item.w === 4), "PDF 缺少卡片彩色竖条");
  check(binaryReads - readsBeforeAnswerPdf === 2, `PDF 导出重复读取媒体 ${binaryReads - readsBeforeAnswerPdf}`);
  const blankTextStart = pdfTexts.length;
  const blankPdf = await buildCardsPdf(plugin, [card], { format: "pdf", title: "练习卷笔记", clozeMode: "blank" });
  check(blankPdf.pageCount >= 1, "blank PDF 未生成");
  const blankTexts = pdfTexts.slice(blankTextStart);
  check(blankTexts.includes("笔记：") && blankTexts.some(text => text.includes("背空")) && !blankTexts.includes("笔记背空"), "blank PDF 错误隐藏非闪卡笔记");
  CanvasRenderingContext2D.prototype.fillText = originalFillText;
  CanvasRenderingContext2D.prototype.fillRect = originalFillRect;
  CanvasRenderingContext2D.prototype.drawImage = originalDrawImage;
  CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
  summary.pdf = { pages: loaded.getPageCount(), textPixels, images: pdfImages.length, reads: binaryReads - readsBeforePdf };
  const first = await exportCardsToDocument(plugin, [card], { format: "docx", title: "同名测试" });
  const second = await exportCardsToDocument(plugin, [card], { format: "docx", title: "同名测试" });
  check(first.outPath !== second.outPath && /-2\.docx$/.test(second.outPath ?? ""), "同名文件未自动后缀");
  const writesBeforeEmpty = writes.size;
  let emptyRejected = false; try { await exportCardsToDocument(plugin, [], { format: "docx", title: "空集合" }); } catch (error) { emptyRejected = /请先选择/.test(String(error)); }
  check(emptyRejected, "空集合未拦截");
  check(writes.size === writesBeforeEmpty, "空集合发生写盘");
  openCardExportModal(plugin, [card], { format: "pdf", title: "弹窗测试" });
  const modalButton = [...document.querySelectorAll("button")].find(item => item.textContent === "导出");
  check(modalButton, "弹窗缺少导出按钮");
  modalButton.click();
  await new Promise(resolve => setTimeout(resolve, 250));
  check(!document.querySelector(".ms-modal-bg"), "导出完成后弹窗未关闭");
  check([...writes.keys()].some(path => /\.pdf$/.test(path)), "弹窗 PDF 导出未落盘");
  summary.write = { writes: writes.size, suffix: second.outPath };
  return summary;
}

const root = new URL("../../", import.meta.url);
const bundle = await build({
  stdin: {
    contents: `
      import { TFile, notices } from "obsidian";
      import { unzipSync, strFromU8 } from "fflate";
      import { PDFDocument } from "pdf-lib";
      import { docxToHtml } from "./src/word/docxToHtml";
      import { buildCardsDocx, buildCardsPdf, exportCardsToDocument, openCardExportModal } from "./src/export/cardDocumentExport";
      (${verify.toString()})().then(result => window.report = { result }, error => window.report = { error: error.stack || String(error) });
    `, resolveDir: fileURLToPath(root),
  },
  bundle: true, platform: "browser", format: "esm", write: false,
  alias: { obsidian: fileURLToPath(new URL("src/workspace/obsidian-fixture.txt", root)) },
  loader: { ".txt": "ts" },
});
const css = await readFile(new URL("styles.css", root));
const server = createServer((req, res) => {
  if (req.url === "/test.js") res.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.outputFiles[0].contents);
  else if (req.url === "/styles.css") res.writeHead(200, { "Content-Type": "text/css" }).end(css);
  else res.writeHead(200, { "Content-Type": "text/html", "Content-Security-Policy": "default-src 'self'; img-src data: blob:; style-src 'self' 'unsafe-inline'" })
    .end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><script type="module" src="/test.js"></script>');
});
const browser = (...args) => runBrowser("marginstudy-card-export-" + process.pid, ...args);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await browser("open", "http://127.0.0.1:" + server.address().port);
  await browser("wait", "--fn", "Boolean(window.report)");
  const { result, error } = JSON.parse((await browser("eval", "window.report")).stdout);
  assert.equal(error, undefined, error);
  assert.equal(result["docx-blank"].cards, 2);
  console.log("PASS FB18-04 " + JSON.stringify(result));
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
