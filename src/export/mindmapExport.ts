/**
 * [INPUT]: 依赖工作区节点、连线几何与样式、手写投影和卡片流布局。
 * [OUTPUT]: 提供全图和分支图像导出，以及卡片流 PDF 入口。选区和分支按关联卡片去重导出 PDF 或 Word。
 * [POS]: 复用画布端口、默认路由与兄弟主干重建 SVG。PNG 由该图生成。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Notice } from "obsidian";
import type MarginStudyPlugin from "../main";
import type { Edge, MindNode } from "../types";
import { createModal } from "../utils/modal";
import { createMindmapInkStroke, visibleMindmapInkLayers } from "../mindmap/handwritingSvg";
import {
  applyEdgeArrowMarkers, effectiveBranchCardColor, effectiveBranchStyle, MAP_EDGE_COLOR,
  resolveEdgeAppearance, resolveExportStroke, UNIFORM_EDGE_COLOR,
} from "../mindmap/edgeStyle";
import { computeEdgeGeometry, computeRoutedEdgeGeometries, edgeGeometryBounds, type RectBox } from "../mindmap/edgeGeometry";
import { projectBoundInk } from "../annot/penGeometry";
import { buildCardFlowPdf } from "./cardFlow";
import { exportCardsToDocument } from "./cardDocumentExport";

const SVG_NS = "http://www.w3.org/2000/svg";
const NODE_W = 240;
const NODE_H = 84;
let nextExportMarkerInstance = 0;

function svgToPng(svg: SVGSVGElement, width: number, height: number, filename: string, done: () => void): void {
  const data = new XMLSerializer().serializeToString(svg);
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(data);
  const img = new Image();
  img.onload = () => {
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) { new Notice("PNG 导出失败"); return; }
      downloadBlob(blob, filename);
      new Notice("已导出 PNG");
      done();
    }, "image/png");
  };
  img.onerror = () => new Notice("PNG 渲染失败");
  img.src = url;
}

function svgToString(svg: SVGSVGElement): string { return new XMLSerializer().serializeToString(svg); }

function imageActions(svg: SVGSVGElement, width: number, height: number, kind: string, close: () => void) {
  const row = document.createElement("div");
  row.className = "ms-modal-actions";
  const filename = () => `marginstudy-${kind}-${Date.now()}`;
  const png = document.createElement("button");
  png.className = "ms-btn primary";
  png.textContent = "PNG 图片";
  png.addEventListener("click", () => svgToPng(svg, width, height, filename() + ".png", close));
  const vector = document.createElement("button");
  vector.className = "ms-btn";
  vector.textContent = "SVG 矢量";
  vector.addEventListener("click", () => {
    downloadBlob(new Blob([svgToString(svg)], { type: "image/svg+xml" }), filename() + ".svg");
    new Notice("已导出 SVG");
    close();
  });
  row.append(png, vector);
  return row;
}

/** 导出当前思维导图（含连线 + 节点）为自包含 SVG（节点是 HTML div，不在 svg 内，故需按数据重建） */
export async function exportMindmapPng(plugin: MarginStudyPlugin): Promise<void> {
  await plugin.store.flush();
  const built = buildExportSvg(plugin);
  if (!built) {
    new Notice("脑图为空，没有可导出的内容");
    return;
  }
  const { svg, width, height } = built;

  const { modal, close } = createModal("导出脑图");
  modal.append(el_text("选择导出格式："));
  const row = imageActions(svg, width, height, "mindmap", close);
  const pdfBtn = document.createElement("button");
  pdfBtn.className = "ms-btn"; pdfBtn.textContent = "PDF 卡片流";
  const inkLabel = document.createElement("label");
  const ink = document.createElement("input"); ink.type="checkbox"; ink.checked=true;
  inkLabel.append(ink, document.createTextNode(" 包含卡片手写"));
  pdfBtn.addEventListener("click",()=>{pdfBtn.disabled=true;void buildCardFlowPdf(plugin,{columns:2,includeInk:ink.checked}).then(result=>{downloadBlob(new Blob([result.bytes as BlobPart],{type:"application/pdf"}),`marginstudy-card-flow-${Date.now()}.pdf`);new Notice(`已导出 ${result.pageCount} 页卡片流 PDF`);close();}).catch(error=>new Notice(`卡片流导出失败：${String(error)}`)).finally(()=>{pdfBtn.disabled=false;});});
  row.append(pdfBtn);
  modal.append(row);
  modal.append(inkLabel);
}

/** 导出选中分支或单张卡片：复用同一 SVG 重建，只保留选中节点及其之间的连线与绑定手写。 */
export async function exportMindmapNodes(plugin: MarginStudyPlugin, nodeIds: string[], kind: "branch" | "card"): Promise<void> {
  const ids = new Set(nodeIds);
  if (!ids.size) { new Notice("请先选中卡片"); return; }
  await plugin.store.flush();
  const built = buildExportSvg(plugin, ids);
  if (!built) { new Notice("没有可导出的内容"); return; }
  const { svg, width, height } = built;
  const label = kind === "branch" ? "分支" : "卡片";
  const { modal, close } = createModal("导出" + label);
  modal.append(el_text(`导出 ${ids.size} 个节点的${label}，仅包含所选节点及其连线。`));
  const row = imageActions(svg, width, height, kind, close);
  const cardIds = new Set(plugin.store.getScopedNodes().filter(node => ids.has(node.id)).map(node => node.cardId));
  const cards = [...cardIds].map(id => id ? plugin.store.getCard(id) : undefined)
    .filter((card): card is NonNullable<typeof card> => !!card && !card.hidden && !card.groupId);
  row.style.flexWrap = "wrap";
  for (const [format, text] of [["pdf", "PDF 文档"], ["docx", "Word (.docx)"]] as const) {
    const button = document.createElement("button");
    button.className = "ms-btn";
    button.textContent = text;
    button.disabled = !cards.length;
    button.title = cards.length ? `导出 ${cards.length} 张关联卡片` : "选区没有关联卡片";
    button.addEventListener("click", async () => {
      const buttons = row.querySelectorAll("button");
      buttons.forEach(item => item.disabled = true);
      try {
        await exportCardsToDocument(plugin, cards, { format, title: `脑图${label}` });
        close();
      } catch (error) {
        buttons.forEach(item => item.disabled = false);
        new Notice("导出失败：" + String(error));
      }
    });
    row.append(button);
  }
  modal.append(row);
}

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

/** 按 store 的 nodes/edges 重建一张自包含 SVG（含白底、连线、节点） */
function buildExportSvg(plugin: MarginStudyPlugin, includeIds?: Set<string>): { svg: SVGSVGElement; width: number; height: number } | null {
  const store = plugin.store, scope = store.getScopedNodes();
  const all = scope.filter(node => !includeIds || includeIds.has(node.id));
  const activeCanvas = store.canvases.find((canvas) => canvas.id === store.activeCanvasId);
  const display = activeCanvas?.display;
  const handwriting = activeCanvas?.handwriting;
  const visibleInk = visibleMindmapInkLayers(handwriting).map(layer => ({ ...layer, strokes: layer.strokes.filter(stroke => !includeIds
    || (!!stroke.focusNodeId && includeIds.has(stroke.focusNodeId))
    || (!!stroke.targetCardId && all.some(node => node.cardId === stroke.targetCardId))) }));
  if (!all.length && !visibleInk.some((layer) => layer.strokes.some((stroke) => stroke.points.length))) return null;

  // 尽量读取界面内实际渲染的节点尺寸（脑图节点为内容自适应宽高），让导出与屏幕一致；
  // 若当前脑图未打开（DOM 中无 .ms-node），回退到固定尺寸。
  const domRects = new Map<string, RectBox>();
  const domColors = new Map<string, string>();
  const scopeIds = new Set(scope.map(node => node.id));
  let mapRoot: HTMLElement | null = null;
  document.querySelectorAll<HTMLElement>(".ms-node").forEach((el) => {
    const id = el.getAttribute("data-id");
    if (id && scopeIds.has(id)) {
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = el;
      if (!width || !height) return;
      domRects.set(id, { x, y, width, height });
      mapRoot ??= el.closest(".ms-mindmap-root");
      if (el.style.backgroundColor) domColors.set(id, el.style.backgroundColor);
    }
  });
  const rectOf = (node: MindNode): RectBox => domRects.get(node.id)
    ?? { x: node.x, y: node.y, width: NODE_W, height: NODE_H };
  const sizeOf = (node: MindNode): { w: number; h: number } => {
    const { width, height } = rectOf(node);
    return { w: width, h: height };
  };
  const inkLayers = visibleInk.map(layer => ({ ...layer, strokes: layer.strokes.map(stroke => {
    const node = stroke.focusNodeId ? all.find(item => item.id === stroke.focusNodeId) : stroke.targetCardId ? all.find(item => item.cardId === stroke.targetCardId) : undefined;
    const size = node && sizeOf(node), frame = node && size && (!stroke.targetCardId || stroke.targetCardId === node.cardId) ? { x: node.x, y: node.y, width: size.w, height: size.h } : undefined;
    return { ...stroke, points: projectBoundInk(stroke.points, stroke.targetFrame, frame) };
  }) }));

  // 计算整体包围盒
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of all) {
    const { w, h } = sizeOf(n);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + h);
  }
  for (const stroke of inkLayers.flatMap((layer) => layer.strokes)) for (const point of stroke.points) {
    minX = Math.min(minX, point.x - stroke.width); minY = Math.min(minY, point.y - stroke.width);
    maxX = Math.max(maxX, point.x + stroke.width); maxY = Math.max(maxY, point.y + stroke.width);
  }
  const nodeMap = new Map(scope.map(node => [node.id, node]));
  const exportedIds = new Set(all.map(node => node.id));
  const freeEdges = display?.hideLinks ? [] : store.edges.filter(({ from, to }) => nodeMap.has(from) && nodeMap.has(to));
  const freeTargets = new Map<string, Set<string>>();
  for (const { from, to } of freeEdges) {
    if (!freeTargets.has(from)) freeTargets.set(from, new Set());
    freeTargets.get(from)!.add(to);
  }
  const edges: { edge: Edge; free: boolean }[] = freeEdges.map(edge => ({ edge, free: true }));
  for (const node of scope) {
    const from = node.parentId;
    if (!from || !nodeMap.has(from) || freeTargets.get(from)?.has(node.id)) continue;
    edges.push({ edge: { from, to: node.id, ...node.parentEdge }, free: false });
  }
  const routed = edges.map(({ edge, free }, index) => {
    const from = nodeMap.get(edge.from)!, to = nodeMap.get(edge.to)!;
    const structural = to.parentId === from.id;
    const branchStyle = structural ? effectiveBranchStyle(store, from, to) : undefined;
    const routingStyle = branchStyle ?? (structural ? store.settings.layout : undefined);
    const input = {
      from: rectOf(from), to: rectOf(to), fromPort: edge.fromPort, toPort: edge.toPort,
      reverseStructural: from.parentId === to.id, branchStyle: routingStyle,
      connector: structural ? display?.branchConnector ?? store.settings.defaultBranchConnector : undefined,
      timelineRow: routingStyle === "timeline" ? scope
        .filter(node => node.parentId === from.id && (domRects.has(node.id) || !node.hidden) && (!mapRoot || domRects.has(node.id)))
        .map(rectOf) : undefined,
    };
    return { id: String(index), fromId: from.id, edge, free, from, to, structural, branchStyle, input };
  });
  const geometries = computeRoutedEdgeGeometries(routed.filter(({ from, to }) =>
    !mapRoot || domRects.has(from.id) && domRects.has(to.id)));
  const edgeGeometries = routed.filter(({ from, to }) => exportedIds.has(from.id) && exportedIds.has(to.id)).map(route => {
    const geometry = geometries.get(route.id) ?? computeEdgeGeometry(route.input);
    const bounds = edgeGeometryBounds(geometry);
    minX = Math.min(minX, bounds.minX); minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX); maxY = Math.max(maxY, bounds.maxY);
    return { ...route, geometry };
  });
  const pad = 40;
  const x0 = minX - pad;
  const y0 = minY - pad;
  const width = Math.ceil(maxX - minX + pad * 2);
  const height = Math.ceil(maxY - minY + pad * 2);

  const svg = svgElement("svg", { xmlns: SVG_NS, width, height, viewBox: `${x0} ${y0} ${width} ${height}` });
  const defs = svgElement("defs");
  const markerPrefix = `ms-exp-arr-${++nextExportMarkerInstance}`;
  svg.append(defs);

  // 白底（暗色模式下也清晰）
  const bg = svgElement("rect", { x: x0, y: y0, width, height, fill: "#ffffff" });
  svg.append(bg);

  for (const { edge: e, free, from: a, to: b, structural, branchStyle, geometry } of edgeGeometries) {
    const branchColorMode = display?.branchColorMode;
    const appearance = resolveEdgeAppearance({
      spec: e, structural, layout: branchStyle, branchColorMode,
      cardColor: structural && branchColorMode === "card" ? effectiveBranchCardColor(store, a, b) : undefined,
      fallbackColor: structural ? MAP_EDGE_COLOR : domColors.get(b.id) || "var(--divider-color)",
    });
    const sharedMapStroke = appearance.stroke === MAP_EDGE_COLOR || appearance.stroke === UNIFORM_EDGE_COLOR;
    if (sharedMapStroke && !svg.style.getPropertyValue("--ms-map-edge")) {
      const mapStroke = mapRoot && getComputedStyle(mapRoot).getPropertyValue("--ms-map-edge").trim();
      svg.style.setProperty("--ms-map-edge", mapStroke || "#7b8494");
    }
    const stroke = sharedMapStroke ? appearance.stroke : resolveExportStroke(appearance.stroke, "#c4c4c4", document);
    const path = svgElement("path", { d: geometry.d, fill: "none", stroke, "stroke-width": appearance.width, "stroke-opacity": appearance.opacity });
    if (appearance.dasharray) path.setAttribute("stroke-dasharray", appearance.dasharray);
    if (appearance.linecap) path.setAttribute("stroke-linecap", appearance.linecap);
    if (structural) {
      path.setAttribute("data-branch-node", e.to);
      path.setAttribute("data-branch-style", branchStyle ?? "default");
    }
    if (free) {
      path.setAttribute("data-link-from", e.from);
      path.setAttribute("data-link-to", e.to);
    }
    applyEdgeArrowMarkers(path, appearance.arrow, defs, markerPrefix, stroke);
    svg.append(path);
    if (e.label) {
      const t = svgElement("text", { x: geometry.labelX, y: geometry.labelY, "text-anchor": "middle", "font-size": "11", fill: "#888" });
      t.textContent = e.label;
      svg.append(t);
    }
  }

  // 节点（圆角矩形 + 多行标题 + 标签）
  for (const n of all) {
    const { w, h } = sizeOf(n);
    const g = svgElement("g");
    const rect = svgElement("rect", { x: n.x, y: n.y, width: w, height: h, rx: "10", ry: "10", fill: resolveExportStroke(n.color || "#eef1f6", "#eef1f6", document), stroke: "#d0d4dc", "stroke-width": "1" });
    g.append(rect);

    const title = svgElement("text", { x: n.x + 12, y: n.y + 26, "font-family": "system-ui, -apple-system, 'Segoe UI', sans-serif", "font-size": "14", fill: "#1a1a1a" });
    const lines = wrapText(n.title || "(空)", 30, 3);
    lines.forEach((ln, i) => {
      const ts = svgElement("tspan", { x: n.x + 12, y: n.y + 26 + i * 19 });
      ts.textContent = ln;
      title.append(ts);
    });
    g.append(title);

    if (n.tags?.length) {
      let tagX = n.x + 12;
      const tagY = n.y + h - 22;
      for (const t of n.tags) {
        const col = plugin.store.settings.tagColors[t] || "#8a8f98";
        const tw = Math.max(20, t.length * 8 + 14);
        const tg = svgElement("rect", { x: tagX, y: tagY, width: tw, height: "17", rx: "8.5", fill: resolveExportStroke(col, "#8a8f98", document) });
        g.append(tg);
        const tt = svgElement("text", { x: tagX + tw / 2, y: tagY + 12, "text-anchor": "middle", "font-size": "10", fill: "#ffffff" });
        tt.textContent = t;
        g.append(tt);
        tagX += tw + 6;
      }
    }
    svg.append(g);
  }

  for (const layer of inkLayers) {
    const group = document.createElementNS(SVG_NS, "g"); group.setAttribute("data-map-ink-layer", layer.id);
    if (layer.id !== handwriting?.activeLayerId) group.setAttribute("opacity", ".55");
    for (const stroke of layer.strokes) group.append(createMindmapInkStroke(stroke)); svg.append(group);
  }

  return { svg, width, height };
}

/** 按字符宽度（CJK=2）折行，最多 maxLines 行，超出在末行加省略号 */
function wrapText(text: string, maxHalf: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  let width = 0;
  for (const ch of text) {
    const cw = ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
    if (width + cw > maxHalf && line) {
      if (lines.length >= maxLines - 1) {
        lines.push(line + "…");
        return lines;
      }
      lines.push(line);
      line = "";
      width = 0;
    }
    line += ch;
    width += cw;
  }
  if (line) lines.push(line);
  return lines;
}

function el_text(s: string): HTMLElement {
  const p = document.createElement("p");
  p.textContent = s;
  p.style.margin = "0 0 10px";
  p.style.color = "var(--text-muted)";
  return p;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
