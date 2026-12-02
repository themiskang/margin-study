/**
 * [INPUT]: 使用 fflate 解包 OOXML。使用 DOMParser 读取正文、样式、编号、关系和脚注。
 * [OUTPUT]: 导出 docxToHtml，返回可交给 WordReaderView 的 HTML。
 * [POS]: 在浏览器内离线转换 DOCX。仅生成固定标签、文本和受限的链接及图片属性。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { unzipSync } from "fflate";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_WORD = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_REL = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const STRICT_DRAWING = "http://purl.oclc.org/ooxml/drawingml/main";
const WORD_DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const STRICT_WORD_DRAWING = "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing";
const VML = "urn:schemas-microsoft-com:vml";
const COMPAT = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const DOCUMENT = "word/document.xml";
const MAX_ARCHIVE = 128 * 1024 * 1024;
const MAX_EXPANDED = 256 * 1024 * 1024;
const MAX_XML = 24 * 1024 * 1024;
const IMAGE_TYPES = new Map(Object.entries({
  png: "png", jpeg: "jpeg", jpg: "jpeg", gif: "gif", webp: "webp", avif: "avif",
  bmp: "bmp", tif: "tiff", tiff: "tiff", ico: "x-icon",
}));

const CRC32 = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
  return byte;
});

function checksum(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC32[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

function unpack(docx: ArrayBuffer): Record<string, Uint8Array> {
  const damaged = () => new Error("DOCX ZIP 已损坏或截断");
  const encrypted = () => new Error("暂不支持加密 DOCX，请在 Word 中解除密码后另存为 .docx");
  const view = new DataView(docx);
  const length = view.byteLength;
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  if (length >= 8 && u32(0) === 0xe011cfd0 && u32(4) === 0xe11ab1a1) {
    throw new Error("暂不支持加密 DOCX 或旧版 Word 文件，请另存为未加密的 .docx");
  }
  if (length > MAX_ARCHIVE) throw new Error("DOCX 压缩文件超过 128 MB");
  let end = length - 22;
  const first = Math.max(0, end - 65535);
  while (end >= first && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== length)) end--;
  if (end < first) throw damaged();

  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || directory + u32(end + 12) !== end) {
    throw damaged();
  }
  const bytes = new Uint8Array(docx);
  const expected = new Map<string, { size: number; crc: number }>();
  const decoder = new TextDecoder();
  const parts = new Set([DOCUMENT, "word/styles.xml", "word/numbering.xml", "word/footnotes.xml",
    "word/_rels/document.xml.rels", "word/_rels/footnotes.xml.rels"]);
  let cursor = directory;
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw damaged();
    const compressed = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameEnd = cursor + 46 + u16(cursor + 28);
    const next = nameEnd + u16(cursor + 30) + u16(cursor + 32);
    const local = u32(cursor + 42);
    if (next > end || local + 30 > directory || u32(local) !== 0x04034b50) throw damaged();
    if ((u16(cursor + 8) | u16(local + 6)) & 0x41) throw encrypted();
    const data = local + 30 + u16(local + 26) + u16(local + 28);
    if (data + compressed > directory || (u16(cursor + 10) === 0 && compressed !== size)) throw damaged();
    const name = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
    if (parts.has(name) || (name.startsWith("word/media/") && IMAGE_TYPES.has(extension(name)))) {
      if (expected.has(name)) throw damaged();
      expanded += size;
      if (expanded > MAX_EXPANDED || (parts.has(name) && size > MAX_XML)) {
        throw new Error("DOCX 展开体积超过限制（XML 24 MB，合计 256 MB）");
      }
      expected.set(name, { size, crc: u32(cursor + 16) });
    }
    cursor = next;
  }
  if (cursor !== end) throw damaged();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes.subarray(0, end + 22), { filter: entry => expected.has(entry.name) });
  } catch {
    throw damaged();
  }
  for (const [name, { size, crc }] of expected) {
    const content = entries[name];
    if (!content || content.length !== size || checksum(content) !== crc) throw damaged();
  }
  return entries;
}

function xml(bytes: Uint8Array | undefined, path: string): Element | undefined {
  if (!bytes) return;
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0);
  const utf16be = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c);
  const text = new TextDecoder(utf16 ? "utf-16le" : utf16be ? "utf-16be" : "utf-8").decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error(`${path} 包含不支持的 XML 声明`);
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error(`${path} XML 无法解析`);
  }
  return doc.documentElement;
}

function isWord(node: Element): boolean {
  return node.namespaceURI === WORD || node.namespaceURI === STRICT_WORD;
}
function wordChildren(node: Element | undefined, name?: string): Element[] {
  return Array.from(node?.children ?? []).filter(child => isWord(child) && (!name || child.localName === name));
}
function child(node: Element | undefined, name: string): Element | undefined {
  for (let entry = node?.firstElementChild; entry; entry = entry.nextElementSibling) {
    if (entry.localName === name && isWord(entry)) return entry;
  }
}
function attr(node: Element | undefined, name: string): string | undefined {
  return node?.getAttributeNS(node.namespaceURI, name) ?? undefined;
}
function prop(node: Element | undefined, name: string): string | undefined {
  return attr(child(node, name), "val");
}
function integer(value: string | undefined): number | undefined {
  if (value === undefined || !/^-?\d+$/.test(value)) return;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}
function index(elements: Element[], attribute: string): Map<string, Element> {
  const result = new Map<string, Element>();
  for (const element of elements) {
    const id = attr(element, attribute);
    if (id !== undefined) result.set(id, element);
  }
  return result;
}

function relationId(node: Element, name: string): string {
  return node.getAttributeNS(REL, name) ?? node.getAttributeNS(STRICT_REL, name) ?? "";
}

interface Relationship { type: string; target: string; external: boolean; }
function relationships(root: Element | undefined): Map<string, Relationship> {
  const out = new Map<string, Relationship>();
  for (const node of Array.from(root?.children ?? [])) {
    if (node.namespaceURI !== PACKAGE_REL || node.localName !== "Relationship") continue;
    const id = node.getAttribute("Id"), target = node.getAttribute("Target"), type = node.getAttribute("Type");
    if (!id || !target || !type) continue;
    const prefix = type.startsWith(`${REL}/`) ? REL : STRICT_REL;
    if (type.startsWith(`${prefix}/`)) {
      const mode = node.getAttribute("TargetMode");
      out.set(id, { target, type: type.slice(prefix.length + 1), external: mode !== null && mode !== "Internal" });
    }
  }
  return out;
}

function extension(path: string): string { return path.slice(path.lastIndexOf(".") + 1).toLowerCase(); }

function mediaPath(target: string): string | undefined {
  let path: string;
  try { path = decodeURIComponent(target); }
  catch { return; }
  if (/[\\:\x00-\x1f?#]/.test(path)) return;
  path = path.startsWith("/") ? path.slice(1) : "word/" + path.replace(/^\.\//, "");
  if (path.startsWith("word/media/") && path.split("/").every(segment => segment && segment !== "." && segment !== "..")) {
    return path;
  }
}

function imageData(content: Uint8Array, mime: string): string {
  let data = `data:image/${mime};base64,`;
  for (let offset = 0; offset < content.length; offset += 24576) {
    data += btoa(String.fromCharCode(...content.subarray(offset, offset + 24576)));
  }
  return data;
}

const LIST_TYPES = new Map([["lowerLetter", "a"], ["upperLetter", "A"], ["lowerRoman", "i"], ["upperRoman", "I"]]);
const LIST_STYLES = new Map([
  ["decimalZero", "decimal-leading-zero"], ["chineseCounting", "simp-chinese-informal"],
  ["chineseLegalSimplified", "simp-chinese-formal"], ["taiwaneseCounting", "trad-chinese-informal"],
  ["taiwaneseLegal", "trad-chinese-formal"],
]);
interface ListItem { id: string; level: number; format: string; start: number; restart: number; }
interface ListFrame extends ListItem { list: HTMLOListElement | HTMLUListElement; last: HTMLLIElement; }
interface ListCounter { next: number; restart: number; }
const RUN_FORMATS = [
  ["b", "strong"], ["i", "em"], ["u", "u"], ["strike", "s"], ["dstrike", "s"],
] as const;
const WRAPPERS = new Set(["sdtContent", "customXml", "smartTag", "ins", "moveTo"]);

class WordHtml {
  private styles: Map<string, Element>;
  private defaultStyle: string | undefined;
  private docDefaults: Element | undefined;
  private styleChains = new Map<string, Element[]>();
  private lists = new Map<string, { levels: Map<string, Element>; overrides: Map<string, Element> }>();
  private notes: Map<string, Element>;
  private referenced = new Map<string, { ordinal: number; count: number }>();
  private imageSources = new Map<string, string>();
  private links: Map<string, Relationship>;
  private noteLinks: Map<string, Relationship>;
  private currentLinks: Map<string, Relationship>;

  constructor(private entries: Record<string, Uint8Array>) {
    const styles = this.part("word/styles.xml");
    const numbering = this.part("word/numbering.xml");
    this.styles = index(wordChildren(styles, "style"), "styleId");
    this.defaultStyle = attr([...this.styles.values()].find(style =>
      attr(style, "type") === "paragraph" && /^(?:1|true|on)$/.test(attr(style, "default") ?? "")), "styleId");
    this.docDefaults = child(styles, "docDefaults");
    this.loadNumbering(numbering);
    this.notes = index(wordChildren(this.part("word/footnotes.xml"), "footnote")
      .filter(note => !attr(note, "type") || attr(note, "type") === "normal"), "id");
    this.links = relationships(this.part("word/_rels/document.xml.rels"));
    this.noteLinks = relationships(this.part("word/_rels/footnotes.xml.rels"));
    this.currentLinks = this.links;
  }

  private part(path: string): Element | undefined { return xml(this.entries[path], path); }

  private loadNumbering(root: Element | undefined): void {
    const definitions = index(wordChildren(root, "abstractNum"), "abstractNumId");
    const instances = index(wordChildren(root, "num"), "numId");
    const resolve = (id: string) => {
      const seen = new Set<string>();
      const chain: Element[] = [];
      while (id && !seen.has(id)) {
        seen.add(id);
        const number = instances.get(id);
        if (!number) break;
        chain.push(number);
        const definition = definitions.get(prop(number, "abstractNumId") ?? "");
        const style = this.styles.get(prop(definition, "numStyleLink") ?? "");
        id = prop(child(child(style, "pPr"), "numPr"), "numId") ?? "";
      }
      return chain.reverse();
    };
    for (const id of instances.keys()) {
      const levels = new Map<string, Element>(), overrides = new Map<string, Element>();
      for (const num of resolve(id)) {
        const definition = definitions.get(prop(num, "abstractNumId") ?? "");
        for (const [level, node] of index(wordChildren(definition, "lvl"), "ilvl")) levels.set(level, node);
        for (const [level, node] of index(wordChildren(num, "lvlOverride"), "ilvl")) overrides.set(level, node);
      }
      this.lists.set(id, { levels, overrides });
    }
  }

  private styleChain(id: string): Element[] {
    const cached = this.styleChains.get(id);
    if (cached) return cached;
    const seen = new Set<string>();
    const chain: Element[] = [];
    let next: string | undefined = id;
    while (next && !seen.has(next)) {
      seen.add(next);
      const style = this.styles.get(next);
      if (!style) break;
      chain.push(style);
      next = prop(style, "basedOn");
    }
    this.styleChains.set(id, chain);
    return chain;
  }

  private *content(node: Element): Iterable<Element> {
    for (const entry of Array.from(node.children)) {
      if (isWord(entry)) {
        if (entry.localName === "sdt") {
          const content = child(entry, "sdtContent");
          if (content) yield* this.content(content);
        } else if (WRAPPERS.has(entry.localName)) yield* this.content(entry);
        else yield entry;
      } else if (entry.namespaceURI === COMPAT && entry.localName === "AlternateContent") {
        const branches = Array.from(entry.children).filter(branch => branch.namespaceURI === COMPAT);
        const fallback = branches.find(branch => branch.localName === "Fallback");
        const choice = branches.find(branch => branch.localName === "Choice");
        if (fallback ?? choice) yield* this.content((fallback ?? choice)!);
      }
    }
  }

  private heading(styleId: string, chain: Element[], properties: (Element | undefined)[]): number {
    const direct = properties.map(node => integer(prop(node, "outlineLvl"))).find(level => level !== undefined);
    if (direct !== undefined) return direct >= 0 && direct < 6 ? direct + 1 : 0;
    for (const name of [styleId, ...chain.flatMap(style => [attr(style, "styleId"), prop(style, "name")])]) {
      const match = name?.match(/^heading\s*([1-6])$/i);
      if (match) return Number(match[1]);
    }
    return 0;
  }

  private listItem(properties: (Element | undefined)[], styleId: string): ListItem | undefined {
    const numbering = properties.map(node => child(node, "numPr"));
    const id = numbering.map(node => prop(node, "numId")).find(value => value !== undefined);
    if (!id || id === "0") return;
    const number = this.lists.get(id);
    if (!number) return;
    const { levels, overrides } = number;
    const styleLevel = [...levels].find(([, node]) => prop(node, "pStyle") === styleId)?.[0];
    const rawLevel = prop(numbering[0], "ilvl") ?? styleLevel ??
      numbering.slice(1).map(node => prop(node, "ilvl")).find(value => value !== undefined);
    const level = integer(rawLevel) ?? 0;
    if (level < 0 || level > 8) return;
    const override = overrides.get(String(level));
    const definition = levels.get(String(level));
    const overridden = child(override, "lvl");
    if (!overridden && !definition) return;
    const format = prop(overridden, "numFmt") ?? prop(definition, "numFmt") ?? "decimal";
    if (format === "none") return;
    const start = integer(prop(override, "startOverride") ?? prop(overridden, "start") ?? prop(definition, "start")) ?? 1;
    const restart = integer(prop(overridden, "lvlRestart") ?? prop(definition, "lvlRestart")) ?? level;
    return { id, level, format, start, restart };
  }

  private appendListItem(host: ParentNode, stack: ListFrame[], numbering: Map<string, ListCounter[]>,
    item: ListItem, body: HTMLElement): void {
    while (stack.length && stack[stack.length - 1].level > item.level) stack.pop();
    let frame = stack[stack.length - 1];
    const counters = numbering.get(item.id) ?? [];
    const ordinal = counters[item.level]?.next ?? item.start;
    const last = document.createElement("li");
    if (!frame || frame.level !== item.level || frame.id !== item.id || frame.format !== item.format) {
      if (frame?.level === item.level) stack.pop();
      const list = item.format === "bullet" ? document.createElement("ul") : document.createElement("ol");
      if (list instanceof HTMLOListElement) {
        if (ordinal !== 1) list.start = ordinal;
        const type = LIST_TYPES.get(item.format);
        if (type) list.type = type;
        const style = LIST_STYLES.get(item.format);
        if (style) list.style.listStyleType = style;
      }
      (stack[stack.length - 1]?.last ?? host).append(list);
      frame = { ...item, list, last };
      stack.push(frame);
    }
    if (body.localName === "p") last.append(...body.childNodes);
    else last.append(body);
    frame.list.append(last);
    frame.last = last;
    for (let level = item.level + 1; level < counters.length; level++) {
      if (counters[level]?.restart > item.level) delete counters[level];
    }
    counters[item.level] = { next: ordinal + 1, restart: item.restart };
    numbering.set(item.id, counters);
  }

  private blocks(node: Element, host: ParentNode): void {
    const stack: ListFrame[] = [];
    const numbering = new Map<string, ListCounter[]>();
    for (const entry of this.content(node)) {
      if (entry.localName === "tbl") {
        stack.length = 0;
        host.append(this.table(entry));
      } else if (entry.localName === "p") {
        const direct = child(entry, "pPr");
        const styleId = prop(direct, "pStyle") ?? this.defaultStyle ?? "";
        const chain = this.styleChain(styleId);
        const properties = [direct, ...chain.map(style => child(style, "pPr")), child(child(this.docDefaults, "pPrDefault"), "pPr")];
        const level = this.heading(styleId, chain, properties);
        const paragraph = document.createElement(level ? `h${level}` : "p");
        const runStyles = [child(child(this.docDefaults, "rPrDefault"), "rPr"),
          ...chain.slice().reverse().map(style => child(style, "rPr"))];
        this.inline(entry, paragraph, runStyles);
        const list = this.listItem(properties, styleId);
        if (list) this.appendListItem(host, stack, numbering, list, paragraph);
        else if (paragraph.hasChildNodes()) {
          stack.length = 0;
          host.append(paragraph);
        }
      }
    }
  }

  private run(node: Element, host: ParentNode, styles: (Element | undefined)[]): void {
    const properties = child(node, "rPr");
    const character = this.styleChain(prop(properties, "rStyle") ?? "");
    const chain = [...styles, ...character.slice().reverse().map(style => child(style, "rPr")), properties];
    const fragment = document.createDocumentFragment();
    for (const entry of this.content(node)) {
      switch (entry.localName) {
        case "t": fragment.append(entry.textContent ?? ""); break;
        case "tab": case "ptab": {
          const tab = document.createElement("span");
          tab.style.whiteSpace = "pre";
          tab.textContent = "\t";
          fragment.append(tab);
          break;
        }
        case "br": case "cr": fragment.append(document.createElement("br")); break;
        case "noBreakHyphen": fragment.append("\u2011"); break;
        case "softHyphen": fragment.append("\u00ad"); break;
        case "drawing": case "pict": this.images(entry, fragment); break;
        case "footnoteReference": this.noteReference(entry, fragment); break;
      }
    }
    if (!fragment.hasChildNodes()) return;
    const tags = new Set<string>();
    for (const [name, tag] of RUN_FORMATS) {
      let enabled = false;
      for (const [i, style] of chain.entries()) {
        const mark = child(style, name);
        if (!mark) continue;
        const on = !/^(?:0|false|off|none)$/.test(attr(mark, "val") ?? "");
        if (style === properties || i === 0 || name === "u") enabled = on;
        else if (on) enabled = !enabled;
      }
      if (enabled) tags.add(tag);
    }
    const vertical = chain.map(style => prop(style, "vertAlign")).reverse().find(value => value !== undefined);
    if (vertical === "superscript") tags.add("sup");
    if (vertical === "subscript") tags.add("sub");
    for (const tag of tags) {
      const wrapper = document.createElement(tag);
      wrapper.append(fragment);
      fragment.append(wrapper);
    }
    host.append(fragment);
  }

  private inline(node: Element, host: ParentNode, styles: (Element | undefined)[]): void {
    for (const entry of this.content(node)) {
      if (entry.localName === "r") this.run(entry, host, styles);
      else if (entry.localName === "hyperlink") {
        const relationship = this.currentLinks.get(relationId(entry, "id"));
        const target = relationship?.type === "hyperlink" ? relationship.target.trim() : "";
        if (!/^(?:https?:\/\/|mailto:)/i.test(target) || /[\x00-\x1f\x7f]/.test(target)) {
          this.inline(entry, host, styles);
          continue;
        }
        const link = document.createElement("a");
        link.href = target;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        this.inline(entry, link, styles);
        host.append(link);
      } else if (entry.localName === "fldSimple") this.inline(entry, host, styles);
    }
  }

  private table(node: Element): HTMLTableElement {
    const table = document.createElement("table"), body = table.createTBody();
    let merges = new Map<number, HTMLTableCellElement>();
    for (const row of this.content(node)) {
      if (row.localName !== "tr") continue;
      const tr = body.insertRow();
      const next = new Map<number, HTMLTableCellElement>();
      let column = integer(prop(child(row, "trPr"), "gridBefore")) ?? 0;
      for (const entry of this.content(row)) {
        if (entry.localName !== "tc") continue;
        const properties = child(entry, "tcPr");
        const merge = child(properties, "vMerge");
        const start = attr(merge, "val") === "restart";
        const previous = merges.get(column);
        const span = Math.min(1000, Math.max(1, integer(prop(properties, "gridSpan")) ??
          (merge && !start ? previous?.colSpan : undefined) ?? 1));
        if (merge && !start && previous?.colSpan === span) {
          previous.rowSpan++;
          next.set(column, previous);
        } else {
          const cell = tr.insertCell();
          if (span > 1) cell.colSpan = span;
          if (start) next.set(column, cell);
          this.blocks(entry, cell);
        }
        column += span;
      }
      merges = next;
    }
    return table;
  }

  private images(node: Element, host: ParentNode): void {
    const picture = Array.from(node.getElementsByTagName("*"));
    const drawing = picture.find(entry => entry.localName === "docPr" &&
      (entry.namespaceURI === WORD_DRAWING || entry.namespaceURI === STRICT_WORD_DRAWING));
    const extent = picture.find(entry => entry.localName === "extent" &&
      (entry.namespaceURI === WORD_DRAWING || entry.namespaceURI === STRICT_WORD_DRAWING));
    for (const entry of picture) {
      const vml = entry.namespaceURI === VML && entry.localName === "imagedata";
      if (!vml && !(entry.localName === "blip" && (entry.namespaceURI === DRAWING || entry.namespaceURI === STRICT_DRAWING))) continue;
      const relationship = this.currentLinks.get(relationId(entry, vml ? "id" : "embed"));
      if (relationship?.type !== "image" || relationship.external) continue;
      const path = mediaPath(relationship.target);
      const mime = path && IMAGE_TYPES.get(extension(path));
      if (!path || !mime || !this.entries[path]?.length) continue;
      let source = this.imageSources.get(path);
      if (!source) {
        source = imageData(this.entries[path], mime);
        this.imageSources.set(path, source);
      }
      const img = document.createElement("img");
      img.src = source;
      img.alt = drawing?.getAttribute("descr") ?? drawing?.getAttribute("title") ?? "";
      const width = Number(extent?.getAttribute("cx")) / 9525;
      const height = Number(extent?.getAttribute("cy")) / 9525;
      if (width > 0 && height > 0 && width <= 10000 && height <= 10000) {
        img.width = Math.max(1, Math.round(width));
        img.height = Math.max(1, Math.round(height));
      }
      host.append(img);
    }
  }

  private noteReference(node: Element, host: ParentNode): void {
    const id = attr(node, "id") ?? "";
    if (!/^\d+$/.test(id) || !this.notes.has(id)) return;
    let ref = this.referenced.get(id);
    if (!ref) {
      ref = { ordinal: this.referenced.size + 1, count: 0 };
      this.referenced.set(id, ref);
    }
    const sup = document.createElement("sup"), link = document.createElement("a");
    link.href = `#footnote-${id}`;
    link.id = `footnote-ref-${id}${ref.count ? "-" + (ref.count + 1) : ""}`;
    ref.count++;
    link.textContent = `[${ref.ordinal}]`;
    sup.append(link);
    host.append(sup);
  }

  render(body: Element): string {
    const html = document.createElement("template");
    this.blocks(body, html.content);
    if (this.referenced.size) {
      const notes = document.createElement("ol");
      this.currentLinks = this.noteLinks;
      for (const [id, ref] of [...this.referenced]) {
        const item = document.createElement("li");
        item.id = `footnote-${id}`;
        this.blocks(this.notes.get(id)!, item);
        const link = document.createElement("a");
        link.href = `#footnote-ref-${id}`;
        link.textContent = "↑";
        item.append(" ", link);
        notes.append(item);
      }
      html.content.append(notes);
    }
    return html.innerHTML;
  }
}

export function docxToHtml(docx: ArrayBuffer): string {
  const entries = unpack(docx);
  const document = xml(entries[DOCUMENT], DOCUMENT);
  if (!document) throw new Error(`DOCX 缺少正文文件 ${DOCUMENT}`);
  const body = isWord(document) && document.localName === "document" ? child(document, "body") : undefined;
  if (!body) throw new Error(`${DOCUMENT} XML 缺少 Word 正文`);
  return new WordHtml(entries).render(body);
}
