/**
 * [INPUT]: 依赖 Obsidian MarkdownRenderer、静态 HTML 净化器和图片解析回调。
 * [OUTPUT]: 导出 markdownSnapshot，生成静态正文和调用期图片引用。
 * [POS]: 在宿主渲染前提取图片语法。渲染后将图片交给静态净化器验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { App, Component, MarkdownRenderer } from "obsidian";
import { sanitizeStaticHtml } from "./content";

interface SnapshotImage { token: string; source: string; alt: string; original: string; size?: RegExpMatchArray | null; }

/** Render a static snapshot; executable fenced extensions and transclusions are disabled. */
export async function markdownSnapshot(app: App, source: string, path: string,
  image: (reference: string) => string | undefined, forwardImages?: Map<string, string>): Promise<string> {
  const images: SnapshotImage[] = [];
  const tokenFor = (original: string, source: string, alt: string, size?: RegExpMatchArray | null) => {
    const token = `MSIMAGE${Math.random().toString(36).slice(2)}N${images.length}END`;
    images.push({ token, source, alt, original, size }); return token;
  };
  let safe = source.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  // Reserve ordinary image syntax before escaping all remaining embed markers.
  safe = safe.replace(/!\[([^\]\r\n]*)\]\((?:[ \t]*<([^<>\r\n]+)>|([^<>)\r\n]*?[^<>\t )\r\n])?)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?[ \t]*\)/g,
    (original, alt: string, bracketed?: string, url?: string) => tokenFor(original, (bracketed ?? url ?? "").trim(), alt));
  safe = safe.replace(/!\[\[([^\]\n]+)\]\]/g, (original, target: string) => {
    const [file, label, dimensions] = target.split("|").map((part) => part.trim());
    const size = (dimensions ?? label)?.match(/^(\d+)(?:x(\d+))?$/i);
    const alt = dimensions === undefined && size ? file : label || file;
    return tokenFor(original, file, alt, size);
  });
  safe = safe.replace(/!\[/g, "\\![");
  // Raw HTML stays visible text, so it cannot initiate a fetch before sanitization.
  safe = safe.replace(/</g, "&lt;");
  let fence: { marker: string; size: number } | null = null;
  safe = safe.split("\n").map((line) => {
    const match = line.match(/^(\s{0,3})(`{3,}|~{3,})(.*)$/);
    if (!match) return line;
    if (!fence) { fence = { marker: match[2][0], size: match[2].length }; return `${match[1]}${match[2]}text`; }
    if (match[2][0] === fence.marker && match[2].length >= fence.size && !match[3].trim()) fence = null;
    return line;
  }).join("\n");
  const component = new Component();
  component.load();
  const host = document.createElement("div");
  try {
    await MarkdownRenderer.render(app, safe, host, path, component);
    const template = document.createElement("template");
    template.innerHTML = host.innerHTML;
    // Obsidian wiki links expose their original target through data-href.
    for (const anchor of Array.from(template.content.querySelectorAll<HTMLAnchorElement>("a.internal-link"))) {
      const target = anchor.getAttribute("data-href");
      if (target) anchor.setAttribute("href", target);
    }
    for (const item of images) {
      const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let node: Node | null;
      while ((node = walker.nextNode())) if (node.textContent?.includes(item.token)) nodes.push(node as Text);
      for (const text of nodes) {
        if (text.parentElement?.closest("code,pre")) {
          text.data = text.data.split(item.token).join(item.original);
          continue;
        }
        const parts = text.data.split(item.token);
        const inertDocument = template.content.ownerDocument;
        const fragment = inertDocument.createDocumentFragment();
        parts.forEach((part, index) => {
          if (index) {
            const img = inertDocument.createElement("img");
            // 原始引用只进入惰性 DOM。净化器验证后才能传给阅读器。
            if (item.source) img.setAttribute("src", item.source);
            img.alt = item.alt;
            if (item.size) img.setAttribute("width", item.size[1]);
            if (item.size?.[2]) img.setAttribute("height", item.size[2]);
            fragment.append(img);
          }
          fragment.append(inertDocument.createTextNode(part));
        });
        text.replaceWith(fragment);
      }
    }
    return sanitizeStaticHtml(template.innerHTML, path, image, forwardImages);
  } finally { component.unload(); }
}
