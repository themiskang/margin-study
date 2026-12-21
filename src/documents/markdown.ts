/**
 * [INPUT]: 依赖 Obsidian MarkdownRenderer、静态 HTML 净化器和图片解析回调。
 * [OUTPUT]: 导出 markdownSnapshot，生成静态正文和调用期图片引用。
 * [POS]: 在宿主渲染前提取 Markdown、Wiki 和已验证的本地 HTML 图片。渲染后将图片交给静态净化器验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { App, Component, MarkdownRenderer } from "obsidian";
import { sanitizeStaticHtml } from "./content";

interface SnapshotImage { token: string; source: string; alt: string; original: string; width?: string; height?: string; }

/** Render a static snapshot; executable fenced extensions and transclusions are disabled. */
export async function markdownSnapshot(app: App, source: string, path: string,
  image: (reference: string) => string | undefined, forwardImages?: Map<string, string>): Promise<string> {
  const images: SnapshotImage[] = [];
  const tokenFor = (original: string, source: string, alt: string, width?: string, height?: string) => {
    const token = `MSIMAGE${Math.random().toString(36).slice(2)}N${images.length}END`;
    images.push({ token, source, alt, original, width, height }); return token;
  };
  let safe = source.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  let fence: { marker: string; size: number } | null = null;
  safe = safe.split("\n").map((line) => {
    const match = line.match(/^(\s{0,3})(`{3,}|~{3,})(.*)$/);
    if (!match) {
      if (fence) return line;
      // Never parse untrusted tags in a live DOM. Consume quoted values whole, including unknown attributes.
      line = line.replace(/<img\b([^>\r\n]*)\/?>/gi, (original, attributes: string) => {
        const attrs = new Map<string, string>();
        for (const attr of attributes.matchAll(/\s+([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
          const key = attr[1].toLowerCase();
          if (!attrs.has(key)) attrs.set(key, attr[2] ?? attr[3] ?? attr[4] ?? "");
        }
        const src = attrs.get("src")?.trim();
        return src && image(src) ? tokenFor(original, src, attrs.get("alt") ?? "", attrs.get("width"), attrs.get("height")) : original;
      });
      line = line.replace(/!\[([^\]\r\n]*)\]\((?:[ \t]*<([^<>\r\n]+)>|([^<>)\r\n]*?[^<>\t )\r\n])?)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?[ \t]*\)/g,
        (original, alt: string, bracketed?: string, url?: string) => tokenFor(original, (bracketed ?? url ?? "").trim(), alt));
      line = line.replace(/!\[\[([^\]\n]+)\]\]/g, (original, target: string) => {
        const [file, label, dimensions] = target.replace(/\\\|/g, "|").split("|").map((part) => part.trim());
        const size = (dimensions ?? label)?.match(/^(\d+)(?:x(\d+))?$/i);
        const alt = dimensions === undefined && size ? file : label || file;
        return tokenFor(original, file, alt, size?.[1], size?.[2]);
      });
      return line;
    }
    if (!fence) { fence = { marker: match[2][0], size: match[2].length }; return `${match[1]}${match[2]}text`; }
    if (match[2][0] === fence.marker && match[2].length >= fence.size && !match[3].trim()) fence = null;
    return line;
  }).join("\n");
  // Any remaining HTML or embed syntax must stay inert in the host.
  safe = safe.replace(/!\[/g, "\\![").replace(/</g, "&lt;");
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
            if (item.width) img.setAttribute("width", item.width);
            if (item.height) img.setAttribute("height", item.height);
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
