/**
 * [INPUT]: 卡片、关联节点评论、库内图片、parseCloze、fflate、pdf-lib 和宿主 Canvas。
 * [OUTPUT]: CardDocumentExportOptions、CardDocumentExportResult、buildCardsDocx、buildCardsPdf、
 * exportCardsToDocument 和 openCardExportModal。
 * [POS]: 多卡学习单和练习卷共用内容顺序与答案分区，分别排版为 Word 和 PDF。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { strToU8, zipSync } from "fflate";
import { Notice, TFile } from "obsidian";
import { PDFDocument } from "pdf-lib";
import { cardImages } from "../cards/cardImages";
import type MarginStudyPlugin from "../main";
import type { Card } from "../types";
import { el } from "../utils/dom";
import { parseCloze } from "../utils/markdown";
import { createModal } from "../utils/modal";

export interface CardDocumentExportOptions {
  format: "pdf" | "docx";
  title?: string;
  clozeMode?: "answers" | "blank";
  includeNotes?: boolean;
  includeImages?: boolean;
  includeSources?: boolean;
}

export interface CardDocumentExportResult {
  bytes: Uint8Array;
  filename: string;
  outPath?: string;
  cardCount: number;
  pageCount?: number;
  imageCount: number;
}

type Run = { text: string; emphasis?: boolean };
type Paragraph = { style: "title" | "card" | "meta" | "body"; runs: Run[]; color?: string };
type Block = Paragraph | { source: string };
const labels = { excerpt: "摘录卡", comment: "评论卡", flashcard: "闪卡" };
const missingImage = "[图片不可用]";
const emptyMessage = "请先选择要导出的卡片";

function selectedCards(cards: readonly Card[]): Card[] {
  const seen = new Set<string>();
  return cards.filter(card => {
    if (card?.hidden || typeof card?.id !== "string" || !card.id.trim() || seen.has(card.id)
      || typeof card.front !== "string" || !Object.hasOwnProperty.call(labels, card.type)) return false;
    seen.add(card.id);
    return true;
  });
}

function documentContent(plugin: MarginStudyPlugin, cards: readonly Card[], options: CardDocumentExportOptions) {
  const selected = selectedCards(cards);
  if (!selected.length) throw new Error(emptyMessage);
  const blank = options.clozeMode === "blank";
  const title = options.title?.trim() || "学习卡片";
  const blocks: Block[] = [];
  const key: Paragraph[] = [];
  const paragraph = (style: Paragraph["style"], text: string) => blocks.push({ style, runs: [{ text }] });
  paragraph("title", title);
  paragraph("meta", `共 ${selected.length} 张卡片 · ${blank ? "练习卷" : "含答案"}`);

  selected.forEach((card, i) => {
    const answers: string[] = [];
    const runs = (text: string): Run[] => parseCloze(text).map(token => {
      if (token.type === "text") return { text: token.text };
      if (!blank) return { text: token.text, emphasis: true };
      answers.push(token.text);
      return { text: token.hint ? `____(${token.hint})____` : "________" };
    });
    const heading = `${i + 1}. ${labels[card.type]}`;
    blocks.push({ style: "card", color: card.color, runs: [{ text: heading }, ...runs(card.title ? " · " + card.title : "")] });
    if (options.includeSources !== false) {
      const sources = card.sources?.length ? card.sources : [card];
      const meta = new Set([
        ...(card.tags ?? []).map(tag => "#" + tag.replace(/^#/, "")),
        ...sources.filter(s => s.docPath).map(s => s.docPath + (s.page ? ` · p${s.page}` : "")),
      ]);
      if (meta.size) paragraph("meta", [...meta].join("   "));
    }
    if (card.front) blocks.push({ style: "body", runs: runs(card.front) });
    if (options.includeNotes !== false) {
      const flash = card.type === "flashcard";
      if (card.back) {
        if (blank && flash) answers.push(parseCloze(card.back).map(token => token.text).join(""));
        else blocks.push({ style: "body", runs: [{ text: flash ? "答案：" : "笔记：" }, ...runs(card.back)] });
      }
      const comments = [
        ...(card.extendText ?? []).map(item => item.text),
        ...((card as Card & { comments?: string[] }).comments ?? []),
        ...(plugin.store?.getNodesByCard?.(card.id) ?? []).flatMap(node => node.comments ?? []),
      ];
      for (const comment of comments) {
        if (comment) blocks.push({ style: "body", runs: [{ text: "批注：" }, ...runs(comment)] });
      }
    }
    if (options.includeImages !== false) {
      for (const source of cardImages(card)) blocks.push({ source });
    }
    if (answers.length) key.push({ style: "body", runs: [{ text: `${i + 1}. ${answers.join("；")}` }] });
  });
  if (key.length) {
    paragraph("title", "参考答案");
    blocks.push(...key);
  }
  return { title, blocks, cardCount: selected.length };
}

function filename(title: string, format: CardDocumentExportOptions["format"]): string {
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "-").replace(/\.{2,}/g, "-").trim();
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `MarginStudy-${Array.from(clean).slice(0, 50).join("") || "学习卡片"}-${stamp}.${format}`;
}

type Media = { bytes: Uint8Array; ext: "png" | "gif" | "jpeg" | "webp"; width: number; height: number };

// 按文件头判型，Word 打包无需 DOM，也不必将动画重新编码。
function inspectImage(bytes: Uint8Array): Media | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  const sized = (ext: Media["ext"], width: number, height: number) =>
    width && height ? { bytes, ext, width, height } : undefined;
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n" && ascii(12, 4) === "IHDR") {
    return sized("png", view.getUint32(16), view.getUint32(20));
  }
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return sized("gif", view.getUint16(6, true), view.getUint16(8, true));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (bytes[offset] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 8) {
        return sized("jpeg", view.getUint16(offset + 5), view.getUint16(offset + 3));
      }
      offset += length;
    }
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    switch (ascii(12, 4)) {
      case "VP8 ": return sized("webp", view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
      case "VP8L": {
        const bits = view.getUint32(21, true);
        return sized("webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
      case "VP8X": {
        const u24 = (i: number) => view.getUint16(i, true) + (view.getUint8(i + 2) << 16);
        return sized("webp", u24(24) + 1, u24(27) + 1);
      }
    }
  }
}

async function readImage(plugin: MarginStudyPlugin, source: string): Promise<Media | undefined> {
  try {
    const data = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.exec(source);
    if (data) return inspectImage(Uint8Array.from(atob(source.slice(data[0].length)), c => c.charCodeAt(0)));
    if (/^\/|[:\\\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)/.test(source)) return;
    const vault = plugin.app.vault;
    const file = vault.getAbstractFileByPath(source);
    if (file instanceof TFile) return inspectImage(new Uint8Array(await vault.readBinary(file)));
    if (source.startsWith("_marginstudy-media/") && await vault.adapter.exists(source)) {
      return inspectImage(new Uint8Array(await vault.adapter.readBinary(source)));
    }
  } catch {
    // 文件已移走、读取失败或头部截断时，由两种排版器在原位置输出占位。
    return;
  }
}

function xml(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&apos;", '"': "&quot;" }[char]!));
}
function wordRun(run: Run): string {
  const parts = run.text.split("\n");
  return `<w:r><w:rPr>${run.emphasis ? "<w:b/><w:highlight w:val=\"yellow\"/>" : ""}</w:rPr>${parts.map((part, i) => `<w:t xml:space="preserve">${xml(part)}</w:t>${i < parts.length - 1 ? "<w:br/>" : ""}`).join("")}</w:r>`;
}
function wordParagraph(paragraph: Paragraph): string {
  const props = paragraph.style === "title" ? "<w:pStyle w:val=\"Title\"/>" : paragraph.style === "card" ? "<w:pStyle w:val=\"Heading1\"/>" : paragraph.style === "meta" ? "<w:pStyle w:val=\"Meta\"/>" : "";
  return `<w:p><w:pPr>${props}</w:pPr>${paragraph.runs.map(wordRun).join("")}</w:p>`;
}
const imageContentTypes: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
function mediaDataUrl(media: Media): string {
  let binary = ""; for (const byte of media.bytes) binary += String.fromCharCode(byte);
  return `data:${imageContentTypes[media.ext]};base64,${btoa(binary)}`;
}
function drawing(id: number, media: Media): string {
  const max = 5400000, ratio = Math.min(1, max / (media.width * 9525));
  const cx = Math.round(media.width * 9525 * ratio), cy = Math.round(media.height * 9525 * ratio);
  const ext = media.ext === "jpeg" ? "jpeg" : media.ext;
  return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${id + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}
function ooxmlStyles(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica Neue" w:hAnsi="Helvetica Neue" w:eastAsia="PingFang SC" w:cs="Microsoft YaHei"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="18"/><w:color w:val="666666"/></w:rPr></w:style></w:styles>`;
}
function rels(media: readonly Media[]): string {
  const entries = [`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`];
  media.forEach((item, i) => entries.push(`<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.${item.ext}"/>`));
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.join("")}</Relationships>`;
}

export async function buildCardsDocx(plugin: MarginStudyPlugin, cards: readonly Card[], options: CardDocumentExportOptions): Promise<CardDocumentExportResult> {
  const content = documentContent(plugin, cards, options);
  const media: Media[] = [];
  const mediaSlots: Array<Media | undefined> = [];
  const mediaForSource = new Map<string, Media | undefined>();
  for (const card of selectedCards(cards)) for (const source of options.includeImages === false ? [] : cardImages(card)) {
    if (!mediaForSource.has(source)) mediaForSource.set(source, await readImage(plugin, source));
    const found = mediaForSource.get(source);
    mediaSlots.push(found);
    if (found) media.push(found);
  }
  let next = 1; let imageCursor = 0;
  const body = content.blocks.map(block => "source" in block
    ? (() => { const found = mediaSlots[imageCursor++]; return found ? drawing(next++, found) : wordParagraph({ style: "body", runs: [{ text: missingImage }] }); })()
    : wordParagraph(block)).join("");
  const imageTypes = [...new Set(media.map(item => item.ext))].map(ext => `<Default Extension="${ext}" ContentType="${imageContentTypes[ext]}"/>`).join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:body></w:document>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${imageTypes}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(document), "word/styles.xml": strToU8(ooxmlStyles()), "word/_rels/document.xml.rels": strToU8(rels(media)),
  };
  media.forEach((item, i) => { files[`word/media/image${i + 1}.${item.ext}`] = item.bytes; });
  const bytes = zipSync(files, { level: 6 });
  return { bytes, filename: filename(content.title, "docx"), cardCount: content.cardCount, imageCount: media.length };
}
async function loadBrowserImage(media: Media): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(Error("图片解码失败")); img.src = mediaDataUrl(media); });
}
function lines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const result: string[] = []; for (const para of text.replace(/\r\n?/g, "\n").split("\n")) { let line = ""; for (const char of Array.from(para)) { if (line && ctx.measureText(line + char).width > width) { result.push(line); line = ""; } line += char; } result.push(line); } return result;
}
type PdfLineRun = Run;
function pdfFont(size: number, bold: boolean): string { return `${bold ? "600" : "400"} ${size}px sans-serif`; }
function measurePdfRuns(ctx: CanvasRenderingContext2D, runs: readonly PdfLineRun[], size: number, baseBold: boolean): number {
  return runs.reduce((total, run) => {
    ctx.font = pdfFont(size, baseBold || !!run.emphasis);
    return total + ctx.measureText(run.text).width;
  }, 0);
}
function wrapPdfRuns(ctx: CanvasRenderingContext2D, runs: readonly PdfLineRun[], width: number, size: number, baseBold: boolean): PdfLineRun[][] {
  const result: PdfLineRun[][] = [];
  let current: PdfLineRun[] = [];
  const pushCurrent = () => { if (current.length || !result.length) result.push(current); current = []; };
  for (const run of runs) {
    let part = "";
    for (const char of Array.from(run.text.replace(/\r\n?/g, "\n"))) {
      if (char === "\n") { if (part) current.push({ text: part, emphasis: run.emphasis }); part = ""; pushCurrent(); continue; }
      const candidate = [...current, { text: part + char, emphasis: run.emphasis }];
      if (measurePdfRuns(ctx, candidate, size, baseBold) > width) {
        if (part) current.push({ text: part, emphasis: run.emphasis });
        if (current.length) pushCurrent();
        part = char;
      } else part += char;
    }
    if (part) current.push({ text: part, emphasis: run.emphasis });
  }
  if (current.length || !result.length) result.push(current);
  return result;
}
export async function buildCardsPdf(plugin: MarginStudyPlugin, cards: readonly Card[], options: CardDocumentExportOptions): Promise<CardDocumentExportResult> {
  const content = documentContent(plugin, cards, options); const pdf = await PDFDocument.create(); const media = new Map<string, Media | undefined>();
  const mediaSlots: Array<Media | undefined> = [];
  for (const card of selectedCards(cards)) for (const source of options.includeImages === false ? [] : cardImages(card)) {
    if (!media.has(source)) media.set(source, await readImage(plugin, source));
    mediaSlots.push(media.get(source));
  }
  const canvas = document.createElement("canvas"), scale = 2, width = 595.28, height = 841.89;
  canvas.width = Math.ceil(width * scale); canvas.height = Math.ceil(height * scale); const ctx = canvas.getContext("2d")!; ctx.scale(scale, scale);
  let y = 42; const pageHeight = height - 40; let imageCursor = 0; const pageSnapshots: ImageData[] = [];
  const clearPage = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height); y = 42; };
  const addPage = () => { pageSnapshots.push(ctx.getImageData(0, 0, canvas.width, canvas.height)); clearPage(); };
  clearPage();
  const writeParagraph = (paragraph: Paragraph) => {
    const size = paragraph.style === "title" ? 17 : paragraph.style === "card" ? 12 : paragraph.style === "meta" ? 9 : 10;
    const lineHeight = paragraph.style === "title" ? 25 : paragraph.style === "card" ? 20 : 16;
    const baseBold = paragraph.style === "title" || paragraph.style === "card";
    for (const line of wrapPdfRuns(ctx, paragraph.runs, width - 72, size, baseBold)) {
      if (y + lineHeight > pageHeight) addPage();
      let x = 36;
      for (const run of line) {
        const bold = baseBold || !!run.emphasis;
        ctx.font = pdfFont(size, bold);
        const measured = ctx.measureText(run.text).width;
        if (paragraph.style === "body" && run.emphasis && run.text) { ctx.fillStyle = "#fff2a8"; ctx.fillRect(x, y - size + 2, measured, lineHeight - 4); }
        ctx.fillStyle = paragraph.style === "title" || paragraph.style === "card" ? "#20242a" : "#39434d";
        ctx.fillText(run.text, x, y);
        x += measured;
      }
      if (paragraph.style === "card" && paragraph.color) {
        ctx.fillStyle = /^#[0-9a-f]{3,8}$/i.test(paragraph.color) ? paragraph.color : "#7b8794";
        ctx.fillRect(28, y - lineHeight + 4, 4, lineHeight - 2);
      }
      y += lineHeight;
    }
  };
  const loadedImages = new Map<Media, HTMLImageElement | undefined>();
  for (const block of content.blocks) {
    if ("source" in block) {
      const found = mediaSlots[imageCursor++];
      if (!found) { writeParagraph({ style: "body", runs: [{ text: missingImage }] }); continue; }
      try {
        if (!loadedImages.has(found)) loadedImages.set(found, await loadBrowserImage(found));
        const img = loadedImages.get(found);
        if (!img) throw Error("图片解码失败");
        const factor = Math.min(1, (width - 72) / img.naturalWidth, 220 / img.naturalHeight); const w = img.naturalWidth * factor, h = img.naturalHeight * factor;
        if (y + h + 12 > pageHeight) addPage();
        ctx.drawImage(img, 36, y, w, h); y += h + 12;
      } catch { writeParagraph({ style: "body", runs: [{ text: missingImage }] }); }
    } else writeParagraph(block);
  }
  if (y > 42 || !pageSnapshots.length) addPage();
  const total = pageSnapshots.length;
  for (const [index, snapshot] of pageSnapshots.entries()) {
    ctx.putImageData(snapshot, 0, 0); ctx.font = pdfFont(9, false); ctx.fillStyle = "#68737d"; ctx.textAlign = "center"; ctx.fillText(`第 ${index + 1} / ${total} 页`, width / 2, height - 16); ctx.textAlign = "left";
    const image = await pdf.embedPng(await (await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"))).arrayBuffer());
    pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  const bytes = await pdf.save(); return { bytes, filename: filename(content.title, "pdf"), cardCount: content.cardCount, pageCount: total, imageCount: [...media.values()].filter(Boolean).length };
}
async function uniquePath(plugin: MarginStudyPlugin, requested: string): Promise<string> {
  const exists = async (path: string) => plugin.app.vault.adapter?.exists ? await plugin.app.vault.adapter.exists(path) : !!plugin.app.vault.getAbstractFileByPath(path);
  if (!(await exists(requested))) return requested; const dot = requested.lastIndexOf("."), base = requested.slice(0, dot), ext = requested.slice(dot); for (let index = 2; ; index++) { const candidate = `${base}-${index}${ext}`; if (!(await exists(candidate))) return candidate; }
}
export async function exportCardsToDocument(plugin: MarginStudyPlugin, cards: readonly Card[], options: CardDocumentExportOptions): Promise<CardDocumentExportResult> {
  const result = options.format === "pdf" ? await buildCardsPdf(plugin, cards, options) : await buildCardsDocx(plugin, cards, options);
  const path = await uniquePath(plugin, result.filename); const bytes = result.bytes; const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  if (!plugin.app.vault.createBinary) throw Error("Vault 不支持二进制写入");
  await plugin.app.vault.createBinary(path, buffer); const output = { ...result, outPath: path }; new Notice(`已导出 ${result.cardCount} 张卡片：${path}`); return output;
}
export function openCardExportModal(plugin: MarginStudyPlugin, cards: readonly Card[], defaults: Partial<CardDocumentExportOptions> = {}): void {
  const { modal, close } = createModal("导出卡片"); const format = el("select", { class: "ms-select" }) as HTMLSelectElement; [["pdf", "PDF (.pdf)"], ["docx", "Word (.docx)"]].forEach(([value, text]) => format.append(el("option", { value, text }))); format.value = defaults.format ?? "pdf";
  const mode = el("select", { class: "ms-select" }) as HTMLSelectElement; [["answers", "含答案（标粗挖空）"], ["blank", "练习卷（文末附答案）"]].forEach(([value, text]) => mode.append(el("option", { value, text }))); mode.value = defaults.clozeMode ?? "answers";
  const checks: [keyof CardDocumentExportOptions, string, boolean][] = [["includeNotes", "包含批注/答案", defaults.includeNotes !== false], ["includeImages", "包含图片", defaults.includeImages !== false], ["includeSources", "包含来源与标签", defaults.includeSources !== false]];
  const wrap = el("div", { style: "display:grid;gap:8px;margin-top:10px" }); wrap.append(format, mode);
  for (const [key, text, checked] of checks) { const label = el("label"); const input = el("input", { type: "checkbox" }) as HTMLInputElement; input.checked = checked; label.append(input, document.createTextNode(text)); wrap.append(label); (label as any).__key = key; }
  modal.append(wrap); const actions = el("div", { class: "ms-modal-actions" }); const button = el("button", { class: "ms-btn", text: "导出" }); const cancel = el("button", { class: "ms-btn", text: "取消" }); actions.append(button, cancel); modal.append(actions); cancel.addEventListener("click", close);
  let busy = false; button.addEventListener("click", () => { if (busy) return; busy = true; button.setAttribute("disabled", "true"); const options: CardDocumentExportOptions = { format: format.value as "pdf" | "docx", title: defaults.title, clozeMode: mode.value as "answers" | "blank" }; for (const label of [...wrap.querySelectorAll("label")]) (options as unknown as Record<string, unknown>)[(label as any).__key] = (label.querySelector("input") as HTMLInputElement).checked; void exportCardsToDocument(plugin, cards, options).then(close).catch(error => { busy = false; button.removeAttribute("disabled"); new Notice(String(error?.message ?? error)); }); });
}
