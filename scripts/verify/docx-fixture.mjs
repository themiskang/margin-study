/**
 * [INPUT]: 使用简单 HTML 段落夹具与 fflate。
 * [OUTPUT]: 生成带标题和段落的真实 DOCX ZIP。
 * [POS]: 为阅读器和工作区的浏览器验收提供二进制文档。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { strToU8, zipSync } from "fflate";

export function fixtureDocx(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const paragraphs = Array.from(template.content.children, block => {
    const heading = /^h([1-6])$/.exec(block.localName)?.[1];
    if (!heading && block.localName !== "p") throw new Error("Unsupported DOCX fixture block: " + block.localName);
    const properties = heading ? `<w:pPr><w:pStyle w:val="Heading${heading}"/></w:pPr>` : "";
    return `<w:p>${properties}<w:r><w:t xml:space="preserve">${escape(block.textContent)}</w:t></w:r></w:p>`;
  }).join("");
  return zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`),
  });
}
