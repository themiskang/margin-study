/**
 * [INPUT]: 依赖正文 HTML、调用期图片信任表及库路径映射、已保存批注和公共批注控制器。
 * [OUTPUT]: HtmlReader 接口与 HtmlAnnotationController。发布标注右键菜单。字符锚点定位行内挖空和双击手柄。提供正文缩放后的叠层重排。
 * [POS]: Word 与通用文档共用的批注定位层。矩形、套索、辅助块及文字选区按原图摘录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type MarginStudyPlugin from "../main";
import { Annotation, AnnotationType, DomRange, HandwritingPresetId, Stroke } from "../types";
import { uid } from "../utils/id";
import { el } from "../utils/dom";
import { todayStr } from "../srs";
import { Notice, TFile } from "obsidian";
import { isRasterImageData, sanitizeReaderHtml } from "../documents/content";
import { saveVoiceBlob } from "../audio/voice";
import { PenController } from "../annot/pen";
import { cloneStrokes } from "../annot/penGeometry";
import { handwritingPresetWidth } from "../annot/handwritingPresets";
import { alignClozeText, BaseAnnotationController, SelTarget, TEXT_MARK_DRAG_PX, VoiceTarget } from "../annot/baseController";
import type { CommitAnnotationOptions, NestedTextCloze } from "../annot/baseController";
import { isValidRegionSize, LASSO_MIN_SIZE_PX, REGION_MIN_SIZE_PX } from "../annot/selectionGuard";
import { NavigationHistory } from "../anchors/navigationHistory";
import { unionCssRects } from "../anchors/pdfGeometry";
import { boundedOverlayBox, positionOverlay } from "../annot/overlay";
import type { OverlayBox, OverlaySurface } from "../annot/overlay";

/** Word/HTML 阅读器需向标注控制器暴露的接口 */
export interface HtmlReader {
  getScrollContainer(): HTMLElement;
  getBodyEl(): HTMLElement;
  getFilePath(): string | null;
}

interface HtmlReadingLocation { section?: string; sectionOffset: number; ratio: number; left: number; }
interface HtmlRegionRect { left: number; top: number; right: number; bottom: number; }

/** Word/HTML 标注控制器：选区→字符偏移、wrapRange 增量渲染（继承公共基类） */
export class HtmlAnnotationController extends BaseAnnotationController {
  reader: HtmlReader;

  private vaultImagePaths = new Map<string, string>();
  private originalHtml: string | null = null;

  // 桌面鼠标 / 触控笔手写：单实例
  private pen: PenController | null = null;

  // 套索/区域摘录
  private lassoOverlay: HTMLElement | null = null;
  private lassoStart = { x: 0, y: 0 };
  private lassoActive = false;
  private cleanupLasso: (() => void) | null = null;
  private unresolved = new Set<string>();
  private unresolvedNotice = "";
  private noticeQueued = false;
  private referenceRanges = new Map<string, { annotation: Annotation; element: HTMLElement }>();
  private referenceResize: ResizeObserver | null = null;
  private referenceFrame: number | null = null;
  private navigationHistory = new NavigationHistory<HtmlReadingLocation>((first, second) =>
    first.section === second.section && Math.abs(first.sectionOffset - second.sectionOffset) < 0.002 &&
    Math.abs(first.ratio - second.ratio) < 0.002 && Math.abs(first.left - second.left) < 2);

  constructor(plugin: MarginStudyPlugin, reader: HtmlReader) {
    super(plugin);
    this.reader = reader;
    this.attach();
    this.bindLasso();
    this.referenceResize = new ResizeObserver(this.queueReferenceLayout);
    this.referenceResize.observe(this.getBodyEl());
    this.getBodyEl().addEventListener("load", this.queueReferenceLayout, true);
    window.addEventListener("resize", this.queueReferenceLayout);
    document.fonts?.addEventListener("loadingdone", this.queueReferenceLayout);
  }

  protected getScrollContainer(): HTMLElement {
    return this.reader.getScrollContainer();
  }

  protected getBodyEl(): HTMLElement {
    return this.reader.getBodyEl();
  }

  protected onColorChanged(): void {
    if (this.pen) this.pen.color = this.color;
  }
  protected onTitleLinksChanged(): void { this.renderAll(); this.renderTitleLinks(); }

  protected onAnnotationsChanged(): void { this.renderAll(); }
  protected resolveOverlaySurface(event: MouseEvent, width: number, height: number): OverlaySurface | null {
    const body = this.getBodyEl(); if (!body.contains(event.target as Node)) return null;
    const bounds = body.getBoundingClientRect();
    return this.overlaySurface(boundedOverlayBox({ left:event.clientX-bounds.left-body.clientLeft,top:event.clientY-bounds.top-body.clientTop,width,height },body.clientWidth,body.clientHeight));
  }
  protected getOverlaySurface(ann: Annotation): OverlaySurface | null {
    const box = ann.overlay?.box, body = this.getBodyEl(); if (!box) return null;
    return this.overlaySurface({left:box.x*body.clientWidth,top:box.y*body.clientHeight,width:box.w*body.clientWidth,height:box.h*body.clientHeight});
  }
  protected getOverlayBoxMetrics(ann: Annotation): { left: number; top: number; width: number; height: number; containerWidth: number; containerHeight: number } | null {
    const box = ann.overlay?.box;
    if (!box) return null;
    const body = this.getBodyEl(), containerWidth = body.clientWidth || 1, containerHeight = body.clientHeight || 1;
    return { left: box.x * containerWidth, top: box.y * containerHeight, width: box.w * containerWidth, height: box.h * containerHeight, containerWidth, containerHeight };
  }
  private overlaySurface(box: OverlayBox): OverlaySurface | null {
    const body = this.getBodyEl(); if (body.clientWidth <= 0 || body.clientHeight <= 0) return null;
    return {parent:body,box,geometry:value=>({page:0,docKind:"html",rects:[],box:{x:value.left/body.clientWidth,y:value.top/body.clientHeight,w:value.width/body.clientWidth,h:value.height/body.clientHeight}})};
  }

  protected cancelRegionGesture(): void {
    this.cleanupLasso?.();
    this.cleanupLasso = null;
    this.lassoActive = false;
    this.lassoOverlay?.remove();
    this.lassoOverlay = null;
    super.cancelRegionGesture();
  }
  protected onReleaseDocument(): void {
    this.cancelRegionGesture();
    this.originalHtml = null;
    this.vaultImagePaths.clear();
    this.referenceRanges.clear();
    if (this.referenceFrame !== null) cancelAnimationFrame(this.referenceFrame);
    this.referenceFrame = null;
    this.unresolved.clear();
    this.unresolvedNotice = "";
    this.navigationHistory.clear();
  }

  async destroy(): Promise<void> {
    this.getBodyEl().removeEventListener("pointerdown", this.onLassoPointerDown);
    this.referenceResize?.disconnect(); this.referenceResize = null;
    this.getBodyEl().removeEventListener("load", this.queueReferenceLayout, true);
    window.removeEventListener("resize", this.queueReferenceLayout);
    document.fonts?.removeEventListener("loadingdone", this.queueReferenceLayout);
    await super.destroy();
  }

  private documentImages(): HTMLImageElement[] {
    return [...this.getBodyEl().querySelectorAll<HTMLImageElement>("img")]
      .filter(img => !img.closest(".ms-ann,.ms-pen-overlay"));
  }

  private resolveExcerptImageSync(img: HTMLImageElement): string | undefined {
    const src = img.getAttribute("src") ?? "";
    if (!src) return undefined;
    if (isRasterImageData(src)) return src;
    const path = this.vaultImagePaths.get(src);
    if (path) return path;
    // Only legacy images without a vault entry need a canvas.
    try {
      const canvas = document.createElement("canvas");
      const factor = Math.min(1, Math.sqrt(4_000_000 / (img.naturalWidth * img.naturalHeight)));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * factor));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * factor));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } catch {
      new Notice("图片无法读取，未创建图片摘录");
      return undefined;
    }
  }

  private async resolveExcerptImageAsync(img: HTMLImageElement): Promise<string | undefined> {
    const src = img.getAttribute("src") ?? "";
    const path = this.vaultImagePaths.get(src);
    const limit = 16 * 1024 * 1024;
    if (path) {
      const vault = this.plugin.app.vault;
      if (!/\.gif$/i.test(path) || !vault.readBinary) return path;
      try {
        const file = vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile) || file.stat.size > limit) return path;
        const bytes = await vault.readBinary(file);
        if (!bytes.byteLength || bytes.byteLength > limit) return path;
        return await readImageData(new Blob([bytes], { type: "image/gif" }));
      } catch { return path; }
    }
    if (/^blob:/i.test(src)) {
      try {
        const blob = await (await fetch(src)).blob();
        if (/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i.test(blob.type)) return await readImageData(blob);
      } catch { /* A revoked object URL may still have decoded pixels. */ }
    }
    // Preserve the existing HTML rectangle format for embedded PNGs only (FB17-04).
    if (/\.html?$/i.test(this.docPath ?? "") && /^data:image\/png;/i.test(src) && isRasterImageData(src)) {
      return imageToDataUrl(img) ?? src;
    }
    return this.resolveExcerptImageSync(img);
  }

  protected assistiveCandidates(): import("../annot/baseController").AssistiveCandidate[] {
    const images = this.documentImages().slice(0, 36).flatMap((img, imageIndex) => {
      const box = img.getBoundingClientRect();
      if (!img.complete || !img.naturalWidth || box.width < 3 || box.height < 3) return [];
      const range = { start: 0, end: 0, imageIndex, imageSource: img.getAttribute("src") ?? "" };
      return [{ box, text: "", target: { kind: "html" as const, range }, image: () => this.resolveExcerptImageSync(img) }];
    });
    return [...images, ...super.assistiveCandidates()].slice(0, 200);
  }

  private regionSourceImage(ann: Annotation): HTMLImageElement | undefined {
    if (ann.range?.imageIndex === undefined) return undefined;
    const img = this.documentImages()[ann.range.imageIndex];
    return img && img.getAttribute("src") === ann.range.imageSource ? img : undefined;
  }
  private layoutImageRegion(ann:Annotation,element:HTMLElement):void {
    const image=this.regionSourceImage(ann);element.hidden=!image;if(!image){this.unresolved.add(ann.id);return;}
    const box=image.getBoundingClientRect(),body=this.getBodyEl().getBoundingClientRect();element.style.cssText=`left:${box.left-body.left}px;top:${box.top-body.top}px;width:${box.width}px;height:${box.height}px;border-color:${ann.color}`;
  }
  // ===== 选区 → 字符偏移 =====
  protected resolveSelection(range: Range): SelTarget | null {
    const body = this.reader.getBodyEl();
    if (!body.contains(range.commonAncestorContainer)) return null;
    const start = this.offsetOf(body, range.startContainer, range.startOffset);
    const end = this.offsetOf(body, range.endContainer, range.endOffset);
    if (start < 0 || end <= start) return null;
    const sectionOf = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
      ?.closest<HTMLElement>("[data-ms-section]");
    const firstSection = sectionOf(range.startContainer);
    const lastSection = sectionOf(range.endContainer);
    const section = firstSection && firstSection === lastSection && body.contains(firstSection)
      ? firstSection.dataset.msSection : undefined;
    const scope = section ? firstSection! : body;
    const text = this.textNodes(scope).map((node) => node.data).join("");
    const localStart = this.offsetOf(scope, range.startContainer, range.startOffset);
    const localEnd = this.offsetOf(scope, range.endContainer, range.endOffset);
    const firstRect = Array.from(range.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0);
    const sectionBounds = section ? firstSection!.getBoundingClientRect() : null;
    // This is MarginStudy's own 0..1 chapter ratio. It is a coarse fallback, never a text match.
    const sectionRatio = sectionBounds && firstRect ? Math.min(1, Math.max(0, (firstRect.top - sectionBounds.top) / Math.max(1, sectionBounds.height))) : undefined;
    return { kind: "html", range: { start, end, section, exact: text.slice(localStart, localEnd),
      prefix: text.slice(Math.max(0, localStart - 64), localStart), suffix: text.slice(localEnd, localEnd + 64), sectionRatio } };
  }

  /** 计算节点内偏移在 body 全文中的全局字符位置 */
  private offsetOf(body: HTMLElement, node: Node, offset: number): number {
    let total = 0;
    for (const n of this.textNodes(body)) {
      if (n === node) return total + offset;
      total += (n.textContent || "").length;
    }
    if (node.nodeType !== Node.TEXT_NODE && body.contains(node)) {
      const before = document.createRange();
      before.selectNodeContents(body);
      before.setEnd(node, offset);
      const fragment = before.cloneContents();
      fragment.querySelectorAll(".ms-ann,.ms-pen-overlay,script,style").forEach((element) => element.remove());
      return (fragment.textContent ?? "").length;
    }
    return -1;
  }

  private textNodes(scope: HTMLElement): Text[] {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const result: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.parentElement?.closest(".ms-ann,.ms-pen-overlay,script,style")) result.push(node as Text);
    }
    return result;
  }

  /** 文字引用只接受唯一最佳匹配；章节内找不到时不跳到另一个章节的同名句子。 */
  private locateRange(ann: Annotation): { start: number; end: number } | null {
    if (!ann.range) return null;
    const body = this.getBodyEl();
    const range = ann.range;
    let scope = body;
    if (range.section) {
      const section = Array.from(body.querySelectorAll<HTMLElement>("[data-ms-section]"))
        .find((element) => element.dataset.msSection === range.section);
      if (!section) return null;
      scope = section;
    }
    const nodes = this.textNodes(scope);
    const text = nodes.map((node) => node.data).join("");
    const base = scope === body ? 0 : (nodes[0] ? this.offsetOf(body, nodes[0], 0) : -1);
    if (base < 0) return null;
    if (!range.exact) {
      // 老版 sidecar 没有文字引用，保留有效的全局字符偏移。
      const length = this.textNodes(body).reduce((sum, node) => sum + node.length, 0);
      return range.start >= 0 && range.end > range.start && range.end <= length
        ? { start: range.start, end: range.end } : null;
    }
    const candidates: { start: number; score: number }[] = [];
    let from = 0;
    let index: number;
    while ((index = text.indexOf(range.exact, from)) >= 0) {
      const prefix = range.prefix ?? "";
      const suffix = range.suffix ?? "";
      let score = 0;
      for (let n = 1; n <= Math.min(prefix.length, index); n++) {
        if (prefix[prefix.length - n] !== text[index - n]) break;
        score++;
      }
      const after = index + range.exact.length;
      for (let n = 0; n < Math.min(suffix.length, text.length - after); n++) {
        if (suffix[n] !== text[after + n]) break;
        score++;
      }
      candidates.push({ start: index, score });
      from = index + 1;
    }
    candidates.sort((a, b) => b.score - a.score);
    if (!candidates.length || (candidates.length > 1 &&
      (candidates[0].score === 0 || candidates[0].score === candidates[1].score))) return null;
    return { start: base + candidates[0].start, end: base + candidates[0].start + range.exact.length };
  }

  private reportUnresolved(): void {
    if (this.noticeQueued) return;
    this.noticeQueued = true;
    queueMicrotask(() => {
      this.noticeQueued = false;
      const ids = [...this.unresolved].sort().join(",");
      this.getBodyEl().dataset.msUnresolvedAnnotations = String(this.unresolved.size);
      if (ids && ids !== this.unresolvedNotice) new Notice(`${this.unresolved.size} 条批注未定位：原文已变化或有多处相同文字，已保留原数据。`);
      this.unresolvedNotice = ids;
    });
  }

  protected findNestedTextCloze(target: SelTarget, text: string): NestedTextCloze | undefined {
    if (target.kind !== "html" || target.range.imageIndex !== undefined || !text.trim()) return;
    let best: NestedTextCloze | undefined;
    let bestLength = Infinity;
    for (const parent of this.cache) {
      if ((parent.type !== "highlight" && parent.type !== "underline" && !this.isEditingCloze(parent)) || parent.overlay ||
          this.isNotebookReference(parent) || !this.isAnnotationVisible(parent)) continue;
      const bounds = this.locateRange(parent);
      if (!bounds) continue;
      const { start, end } = target.range;
      const length = bounds.end - bounds.start;
      if (start < bounds.start || end > bounds.end || end - start >= length || length >= bestLength) continue;
      const raw = target.range.exact ?? text;
      const rawStart = start - bounds.start + raw.length - raw.trimStart().length;
      const rawEnd = end - bounds.start - raw.length + raw.trimEnd().length;
      const offsets = this.clozeTextOffsets(parent, bounds.start, bounds.end);
      if (offsets === null) continue;
      const first = offsets ? offsets.toParent[rawStart] : rawStart;
      const last = offsets ? offsets.toParent[rawEnd - 1] : rawEnd - 1;
      if (first === undefined || last === undefined || first > last) continue;
      const exact = parent.text.slice(first, last + 1);
      if (exact.replace(/\s/g, "") !== raw.replace(/\s/g, "")) continue;
      best = { parent, span: { start: first, end: last + 1, text: exact } };
      bestLength = length;
    }
    return best;
  }

  private clozeTextOffsets(ann: Annotation, start: number, end: number) {
    const exact = ann.range?.exact ?? this.domRange(start, end)?.toString() ?? "";
    return exact === ann.text ? undefined : alignClozeText(exact, ann.text);
  }

  private clozeDomRange(bounds: { start: number; end: number }, start: number, end: number,
    offsets: ReturnType<HtmlAnnotationController["clozeTextOffsets"]>): Range | null {
    if (offsets === null) return null;
    if (!offsets) return this.domRange(bounds.start + start, bounds.start + end);
    while (start < end && offsets.toDom[start] === undefined) start++;
    while (end > start && offsets.toDom[end - 1] === undefined) end--;
    return start < end ? this.domRange(bounds.start + offsets.toDom[start], bounds.start + offsets.toDom[end - 1] + 1) : null;
  }

  protected beginClozeRangeEdit(ann: Annotation, selectId?: string): void {
    const stored = this.editableSelectionAnnotation(ann.id);
    const bounds = stored && stored.range?.imageIndex === undefined ? this.locateRange(stored) : null;
    if (!stored || !bounds || !stored.text.trim()) { new Notice("原文未能精确定位，无法调整挖空。"); return; }
    const offsets = this.clozeTextOffsets(stored, bounds.start, bounds.end);
    const project = (start: number, end: number) => {
      const range = this.clozeDomRange(bounds, start, end, offsets);
      return range ? [range] : [];
    };
    this.mountClozeRangeEdit(stored, project, id => [...this.getBodyEl()
      .querySelectorAll<HTMLElement>(".ms-hl-cloze")].filter(mark => mark.dataset.clozeId === id), selectId);
  }

  protected projectNestedClozeRange(ann: Annotation, start: number, end: number): {} | null {
    const bounds = this.locateRange(ann);
    return bounds && this.clozeDomRange(bounds, start, end, this.clozeTextOffsets(ann, bounds.start, bounds.end)) ? {} : null;
  }

  protected commitAnnotation(target: SelTarget, type: AnnotationType, color: string, text: string, options?: CommitAnnotationOptions): void {
    if (!this.docPath || target.kind !== "html" || this.tryNestedTextCloze(target, type, text, options)) return;
    const ann: Annotation = {
      id: uid("ann"),
      docPath: this.docPath,
      docKind: "html",
      page: 0,
      type,
      rects: [],
      range: target.range,
      text,
      color,
      createdAt: todayStr(),
    };
    const selection = this.getBodyEl().ownerDocument.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      const current = this.resolveSelection(range);
      if (current?.kind === "html" && current.range.start === target.range.start && current.range.end === target.range.end) {
        const images = this.documentImages().filter(img => range.intersectsNode(img))
          .map(img => this.resolveExcerptImageSync(img)).filter((src): src is string => !!src);
        if (images.length) ann.image = images[0];
        if (images.length > 1) ann.images = images.slice(1);
      }
    }
    if (type === "note") ann.noteText = "";
    this.pushAnnotation(ann, options);
    if (options?.showPopup !== false) this.showExcerptMenu(ann);
  }

  protected resolveVoiceTarget(e: MouseEvent): VoiceTarget | null {
    const body = this.reader.getBodyEl();
    const r = body.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    return { x, y };
  }

  protected async commitVoice(blob: Blob, target: VoiceTarget): Promise<void> {
    if (!this.docPath) return;
    const docPath = this.docPath, documentNotebookId = this.getDocumentNotebookId();
    const path = await saveVoiceBlob(this.plugin.app, docPath, blob);
    if (docPath !== this.docPath) return;
    const ann: Annotation = {
      id: uid("ann"),
      docPath,
      documentNotebookId,
      docKind: "html",
      page: 0,
      type: "voice",
      rects: [],
      text: "",
      color: this.color,
      audioPath: path,
      mediaKind: "audio",
      mediaName: path.split("/").pop(),
      pos: { x: target.x, y: target.y },
      createdAt: todayStr(),
    };
    this.pushAnnotation(ann);
    this.recordMediaEdit(ann, true);
  }

  // ===== 手写（仅平板） =====
  protected setupPen(): void {
    if (this.pen) return;
    const body = this.reader.getBodyEl();
    const layerId = this.getInkLayers().active, notebookId = this.getDocumentNotebookId();
    const pc = new PenController(body, {
      getColor: () => this.getHandwritingPreset().color,
      getWidth: () => handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      getOpacity: () => this.getHandwritingPreset().opacity,
      isVanishPen: () => this.isVanishPen(),
      onActionBegin: () => this.ensurePenRevision(),
      onCommit: (strokes, brush, width, opacity) => this.createPenAnnotation(strokes, layerId, notebookId, brush, width, opacity),
      onPaste: (entries) => this.pastePenAnnotations(entries, layerId, notebookId),
      onExcerpt: (selection, bounds, image) => {
        const rect = this.getBodyEl().getBoundingClientRect();
        let next = bounds;
        if (selection.length && rect.width > 0 && rect.height > 0) {
          const w = bounds.width * rect.width, h = bounds.height * rect.height;
          if (h === 0 && w >= REGION_MIN_SIZE_PX) {
            const pad = Math.min(1, 16 / rect.height);
            next = { ...bounds, y: Math.max(0, bounds.y - pad / 2), height: pad };
          } else if (w === 0 && h >= REGION_MIN_SIZE_PX) {
            const pad = Math.min(1, 16 / rect.width);
            next = { ...bounds, x: Math.max(0, bounds.x - pad / 2), width: pad };
          }
        }
        this.excerptLassoSelection(next, image);
      },
      onEmptyLassoExcerpt: bounds => this.excerptLassoSelection(bounds),
      onUnbind: (ids) => this.unbindInkAnnotations(ids),
      getInk: () => this.getPenRecords(undefined, layerId),
      onChange: (changes) => this.commitPenChanges(changes),
      onUndo: () => this.penTool === "select" ? this.undoLastEdit() : this.undoPenChange(),
      onRedo: () => this.penTool === "select" ? this.redoLastEdit() : this.redoPenChange(),
    });
    this.watchPenGestures(body.querySelector<SVGSVGElement>(":scope > .ms-pen-overlay")!);
    pc.color = this.color;
    pc.setTool(this.penTool);
    pc.setActive(true);
    this.pen = pc;
  }
  protected flushPen(commitDrawing = true): void { this.pen?.flush(commitDrawing); }
  protected onPenToolChanged(): void { this.pen?.setTool(this.penTool); }

  protected clearPenSelections(): void {
    this.pen?.clearSelection();
  }
  protected teardownPen(): void {
    if (this.pen) {
      this.pen.setActive(false);
      this.pen.destroy();
      this.pen = null;
    }
  }

  private createPenAnnotation(strokes: Stroke[][], layerId = this.getInkLayers().active, documentNotebookId = this.getDocumentNotebookId(), inkBrush: "pen" | "highlight" = "pen", inkWidth?: number, inkOpacity?: number, inkPreset?: HandwritingPresetId, hostAnnotationId?: string): void {
    if (!this.docPath) return;
    const resolvedHostId = hostAnnotationId ?? this.findHostOverlayForStrokes(0, strokes, layerId, documentNotebookId)?.id;
    const ann: Annotation = {
      id: uid("ann"),
      docPath: this.docPath,
      docKind: "html",
      page: 0,
      type: "pen",
      rects: [],
      text: "",
      color: this.getHandwritingPreset().color,
      strokes,
      inkBrush,
      inkRecallPurpose: inkBrush==="highlight" ? this.getHandwritingPreset().recallPurpose??"mask" : undefined,
      inkWidth: inkWidth ?? handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      inkOpacity: inkOpacity ?? this.getHandwritingPreset().opacity,
      inkPreset: inkPreset ?? this.getActiveHandwritingPreset(),
      inkLayerId: layerId,
      ...(resolvedHostId ? { hostAnnotationId: resolvedHostId } : {}),
      documentNotebookId,
      createdAt: todayStr(),
    };
    this.pushAnnotation(ann);
  }
  private pastePenAnnotations(entries: { strokes: Stroke[][]; brush: "pen" | "highlight"; color?: string; width?: number; opacity?: number }[], layerId: string, documentNotebookId: string): void {
    if (!this.docPath || !entries.length) return;
    const annotations: Annotation[] = entries.map(entry => ({
      id: uid("ann"),
      docPath: this.docPath!,
      docKind: "html",
      page: 0,
      type: "pen",
      rects: [],
      text: "",
      color: entry.color ?? this.getHandwritingPreset().color,
      strokes: cloneStrokes(entry.strokes),
      inkBrush: entry.brush,
      inkRecallPurpose: entry.brush === "highlight" ? this.getHandwritingPreset().recallPurpose ?? "mask" : undefined,
      inkWidth: entry.width ?? handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      inkOpacity: entry.opacity ?? (entry.brush === "highlight" ? 0.32 : 1),
      inkLayerId: layerId,
      documentNotebookId,
      createdAt: todayStr(),
    }));
    this.pushPastedPenAnnotations(annotations);
  }
  private excerptLassoSelection(bounds: { x: number; y: number; width: number; height: number }, image?: string): void {
    if (!this.docPath) return;
    const body = this.getBodyEl(), rect = body.getBoundingClientRect();
    const rawWidth = bounds.width * rect.width;
    const rawHeight = bounds.height * rect.height;
    if (!isValidRegionSize(rawWidth, rawHeight, REGION_MIN_SIZE_PX)) return;
    void this.commitLassoRegion({
      left: bounds.x * rect.width,
      top: bounds.y * rect.height,
      right: (bounds.x + bounds.width) * rect.width,
      bottom: (bounds.y + bounds.height) * rect.height,
    }, image);
  }

  // ===== 套索/区域摘录 =====
  private bindLasso(): void {
    const body = this.getBodyEl();
    body.addEventListener("pointerdown", this.onLassoPointerDown);
  }

  private onLassoPointerDown = (e: PointerEvent): void => {
    if (!this.isLassoMode() || this.cleanupLasso || e.button !== 0 || e.isPrimary === false) return;
    const body = this.getBodyEl();
    const rect = body.getBoundingClientRect();
    const overRegion = e.target instanceof Element && !!e.target.closest(".ms-ann-region");
    if (!overRegion) e.preventDefault();
    e.stopPropagation();
    this.lassoStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const startDrag = () => {
      this.lassoActive = true;
      const overlay = el("div", { class: "ms-lasso" });
      overlay.style.left = `${this.lassoStart.x}px`;
      overlay.style.top = `${this.lassoStart.y}px`;
      overlay.style.width = "0px";
      overlay.style.height = "0px";
      body.append(overlay);
      this.lassoOverlay = overlay;
    };
    if (!overRegion) startDrag();

    const pointerId = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!this.lassoActive) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < TEXT_MARK_DRAG_PX) return;
        startDrag();
      }
      this.onLassoPointerMove(ev);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      this.cleanupLasso?.();
      this.cleanupLasso = null;
      void this.onLassoPointerUp(ev);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      this.cleanupLasso?.();
      this.cleanupLasso = null;
      this.lassoActive = false;
      this.lassoOverlay?.remove();
      this.lassoOverlay = null;
    };
    const blur = () => this.cancelRegionGesture();
    this.cleanupLasso = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
  };

  private onLassoPointerMove(e: PointerEvent): void {
    if (!this.lassoActive || !this.lassoOverlay) return;
    const body = this.getBodyEl();
    const rect = body.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const left = Math.min(this.lassoStart.x, x);
    const top = Math.min(this.lassoStart.y, y);
    const width = Math.abs(x - this.lassoStart.x);
    const height = Math.abs(y - this.lassoStart.y);
    this.lassoOverlay.style.left = `${left}px`;
    this.lassoOverlay.style.top = `${top}px`;
    this.lassoOverlay.style.width = `${width}px`;
    this.lassoOverlay.style.height = `${height}px`;
  }

  private async onLassoPointerUp(e: PointerEvent): Promise<void> {
    if (!this.lassoActive) return;
    this.lassoActive = false;
    const overlay = this.lassoOverlay;
    this.lassoOverlay = null;
    if (overlay) overlay.remove();

    const body = this.getBodyEl();
    const rect = body.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const left = Math.min(this.lassoStart.x, x);
    const top = Math.min(this.lassoStart.y, y);
    const width = Math.abs(x - this.lassoStart.x);
    const height = Math.abs(y - this.lassoStart.y);
    if (!isValidRegionSize(width, height, LASSO_MIN_SIZE_PX)) return;

    await this.commitLassoRegion({ left, top, right: left + width, bottom: top + height });
  }

  private async commitLassoRegion(selRect: HtmlRegionRect, inkImage?: string): Promise<void> {
    const revision = this.documentRevision, regionSession = this.regionSession, docPath = this.docPath;
    if (!docPath) return;
    const body = this.getBodyEl();
    const clipped = this.extractSelectionInRect(body, selRect, this.plugin.store.settings.excerptAutoExpandRect === true);
    let range: DomRange = { start: 0, end: 0 };
    if (clipped) {
      const selection = document.createRange();
      selection.setStart(clipped.startNode, clipped.startOffset);
      selection.setEnd(clipped.endNode, clipped.endOffset);
      const resolved = this.resolveSelection(selection);
      if (resolved?.kind === "html") range = resolved.range;
    }
    const captured = inkImage ? undefined : await this.captureImageInRect(selRect);
    if (!clipped && captured) {
      range = { start: 0, end: 0, imageIndex: captured.imageIndex, imageSource: captured.imageSource };
    }
    if (revision !== this.documentRevision || regionSession !== this.regionSession || docPath !== this.docPath || !body.isConnected) return;

    this.commitRegion({ kind: "html", range }, inkImage ?? captured?.image, clipped?.text ?? "");
  }

  private extractSelectionInRect(body: HTMLElement, selRect: HtmlRegionRect, autoExpandLine: boolean): {
    startNode: Text; startOffset: number; endNode: Text; endOffset: number; text: string;
  } | null {
    type Character = { node: Text; start: number; end: number; box: DOMRect };
    const origin = body.getBoundingClientRect();
    const minimumOverlapPercent = 35;
    // 将选框换到视口坐标，再集中读取字符几何。
    const left = origin.left + selRect.left, right = origin.left + selRect.right;
    const top = origin.top + selRect.top, bottom = origin.top + selRect.bottom;
    const nodes = this.textNodes(body).flatMap(node => {
      const box = node.length ? rectOfNode(node) : null;
      return box?.width && box.height ? [{ node, box }] : [];
    });
    const range = document.createRange();
    const scan = (
      intersects: (box: DOMRect) => boolean,
      matches: (box: DOMRect, cx: number, cy: number) => boolean,
    ): Character[] => {
      const characters: Character[] = [];
      for (const { node, box } of nodes) {
        if (!intersects(box)) continue;
        for (let start = 0; start < node.length;) {
          const end = start + (node.data.codePointAt(start)! > 0xffff ? 2 : 1);
          range.setStart(node, start);
          range.setEnd(node, end);
          const glyph = range.getBoundingClientRect();
          if (glyph.width && glyph.height && matches(glyph, glyph.left + glyph.width / 2, glyph.top + glyph.height / 2)) {
            characters.push({ node, start, end, box: glyph });
          }
          start = end;
        }
      }
      return characters;
    };
    const hits = scan(
      box => box.bottom > top && box.top < bottom && box.right > left && box.left < right,
      (box, cx, cy) => {
        if (cx >= left && cx <= right && cy >= top && cy <= bottom) return true;
        const width = Math.min(box.right, right) - Math.max(box.left, left);
        const height = Math.min(box.bottom, bottom) - Math.max(box.top, top);
        return width > 0 && height > 0 && 100 * width * height >= minimumOverlapPercent * box.width * box.height;
      },
    );
    if (!hits.length) return null;
    let selected = hits;
    if (autoExpandLine) {
      const lines = new Map<number, number>();
      for (const { box } of hits) lines.set(box.top, Math.max(lines.get(box.top) ?? box.bottom, box.bottom));
      const bands = [...lines];
      selected = scan(
        box => bands.some(([lineTop, lineBottom]) => box.bottom > lineTop && box.top < lineBottom),
        (_box, _cx, cy) => bands.some(([lineTop, lineBottom]) => cy >= lineTop && cy <= lineBottom),
      );
    }
    const first = selected[0], last = selected[selected.length - 1];
    const parts: string[] = [];
    for (const [index, { node, start, end, box }] of selected.entries()) {
      const previous = selected[index - 1];
      const center = box.top + box.height / 2;
      if (previous && (center < previous.box.top || center > previous.box.bottom ||
          previous.node === node && previous.end !== start)) parts.push(" ");
      parts.push(node.data.slice(start, end));
    }
    return { startNode: first.node, startOffset: first.start, endNode: last.node, endOffset: last.end,
      text: parts.join("").trim() };
  }

  private async captureImageInRect(rect: HtmlRegionRect): Promise<{ image: string; imageIndex: number; imageSource: string } | undefined> {
    const body = this.getBodyEl();
    const bodyR = body.getBoundingClientRect();
    for (const [imageIndex, img] of this.documentImages().entries()) {
      const r = img.getBoundingClientRect();
      const relLeft = r.left - bodyR.left;
      const relTop = r.top - bodyR.top;
      const relRight = relLeft + r.width;
      const relBottom = relTop + r.height;
      if (
        relRight > rect.left &&
        relLeft < rect.right &&
        relBottom > rect.top &&
        relTop < rect.bottom
      ) {
        const imageSource = img.getAttribute("src") ?? "";
        const image = await this.resolveExcerptImageAsync(img);
        if (image) return { image, imageIndex, imageSource };
      }
    }
    return undefined;
  }

  // ===== 渲染（增量） =====
  /** 增量渲染单条标注（新增时调用，避免整文档重解析——性能优化 E） */
  protected renderOne(ann: Annotation): void {
    if (!this.isAnnotationVisible(ann) || (ann.overlay && !this.isInkVisible(ann))) return;
    if (ann.overlay && !ann.overlay.deleted) { const surface = this.getOverlaySurface(ann); if (surface) this.renderFreeOverlay(ann,surface); }
    else if (ann.range && (ann.type === "highlight" || ann.type === "underline" || ann.type === "strike" || ann.type === "note")) {
      this.wrapRange(ann);
    } else if (ann.type === "voice" && ann.audioPath) {
      this.appendVoiceMarker(ann);
    } else if (ann.type === "pen" && ann.strokes) {
      this.appendPen(ann);
    } else if (ann.type === "region") {
      this.appendRegion(ann);
    }
    this.layoutReferenceRanges();
    this.syncOcclusionElements();
  }

  /** 增量移除单条标注的 DOM（删除时调用，避免整文档重解析——性能优化 E） */
  protected removeAnnotationEl(ann: Annotation): void {
    // Rebuild from the preserved source so deleting an overlapping highlight reveals its neighbours.
    this.renderAll();
  }

  renderAll(): void {
    const body = this.reader.getBodyEl();
    if (this.originalHtml === null) return;
    this.unresolved.clear();
    this.referenceRanges.clear();
    this.disposeOverlayElements();
    // 保留正在使用的画笔 overlay，使另一分屏刷新批注时不打断指针捕获。
    const penOverlay = body.querySelector(".ms-pen-overlay");
    for (const child of Array.from(body.childNodes)) if (child !== penOverlay) child.remove();
    const template = document.createElement("template");
    template.innerHTML = this.originalHtml;
    body.insertBefore(template.content, penOverlay);
    for (const a of this.getAnnotationsForDisplay()) {
      if (a.overlay && !a.overlay.deleted) { const surface = this.getOverlaySurface(a); if (surface) this.renderFreeOverlay(a,surface); }
      else if (a.range && (a.type === "highlight" || a.type === "underline" || a.type === "strike" || a.type === "note")) {
        this.wrapRange(a);
      } else if (a.type === "voice" && a.audioPath) {
        this.appendVoiceMarker(a);
      } else if (a.type === "pen" && a.strokes) {
        this.appendPen(a);
      } else if (a.type === "region") {
        this.appendRegion(a);
      }
    }
    this.reportUnresolved();
    this.syncOcclusionElements();this.refreshAssistiveExcerpt();
  }

  private wrapRange(ann: Annotation): void {
    const body = this.reader.getBodyEl();
    const located = this.locateRange(ann);
    if (!located) {
      this.unresolved.add(ann.id);
      this.reportUnresolved();
      return;
    }
    this.unresolved.delete(ann.id);
    const { start, end } = located;
    // A reference notebook must never wrap the active notebook's text. Nested
    // wrappers would dim that text and remove it when references hide in recall.
    if (this.isNotebookReference(ann)) {
      const holder = el("div", { class: "ms-ann ms-html-reference-range ms-document-notebook-reference", "aria-hidden": "true" });
      holder.dataset.annId = ann.id;
      this.markReferenceElement(holder, true, "html-range");
      body.append(holder);
      this.referenceRanges.set(ann.id, { annotation: ann, element: holder });
      this.layoutReferenceRange(ann, holder, located);
      return;
    }
    const nodes = this.textNodes(body);
    const offsets = ann.clozeSpans?.length ? this.clozeTextOffsets(ann, start, end) : undefined;
    const clozeSpans = offsets === null ? [] : (ann.clozeSpans ?? []).flatMap(cloze => {
      const first = offsets ? offsets.toDom[cloze.start] : cloze.start;
      const last = offsets ? offsets.toDom[cloze.end - 1] : cloze.end - 1;
      return cloze.id && first !== undefined && last !== undefined
        ? [{ id: cloze.id, start: first, end: last + 1 }] : [];
    }).sort((a, b) => a.start - b.start);
    let total = 0;
    for (const node of nodes) {
      // 先累加偏移（无论是否已被其它标注包裹），保证重叠高亮的字符偏移对齐原文
      const len = (node.textContent || "").length;
      const ns = total;
      const ne = total + len;
      total = ne;
      // 跳过已处于其它标注 span 内的文本节点，避免重叠嵌套（健壮 J）
      if ((node.parentNode as HTMLElement | null)?.closest?.(".ms-hl")) continue;
      const s2 = Math.max(ns, start);
      const e2 = Math.min(ne, end);
      if (s2 >= e2) continue;
      const localS = s2 - ns;
      const localE = e2 - ns;
      const text = node.textContent || "";
      const before = text.slice(0, localS);
      const after = text.slice(localE);
      const parent = node.parentNode;
      if (!parent) continue;
      const frag = document.createDocumentFragment();
      if (before) frag.append(document.createTextNode(before));
      const span = document.createElement("span");
      span.className = `ms-hl ms-hl-${ann.type}`;
      span.dataset.annId = ann.id;
      if (ann.type === "highlight") span.style.setProperty("--ms-hl-color", ann.color);
      else if (ann.type === "underline") span.style.borderBottom = `2px solid ${ann.color}`;
      else if (ann.type === "strike") {
        span.style.textDecoration = "line-through";
        span.style.textDecorationColor = ann.color;
      } else {
        span.style.borderBottom = `1px dashed ${ann.color}`;
      }
      let cursor = localS;
      for (const cloze of clozeSpans) {
        const from = Math.max(cursor, start + cloze.start - ns);
        const to = Math.min(localE, start + cloze.end - ns);
        if (from >= to) continue;
        if (cursor < from) span.append(text.slice(cursor, from));
        const marker = el("span", { class: "ms-hl-cloze", "data-cloze-id": cloze.id, text: text.slice(from, to) });
        Object.assign(marker.style, {
          textDecoration: "underline dashed #d97706", textUnderlineOffset: "2px",
          background: "rgba(217,119,6,0.16)", borderRadius: "2px",
        });
        span.append(marker);
        cursor = to;
      }
      span.append(text.slice(cursor, localE));
      span.title = ann.noteText || (ann.type === "note" ? "批注" : ann.text.slice(0, 80));
      span.addEventListener("click", (ev) => {
        if (!this.isRecallActive()) {
          const selection = window.getSelection();
          if (this.wasRecentSelectionDrag(ev) || (selection?.rangeCount && !selection.isCollapsed &&
              body.contains(selection.getRangeAt(0).commonAncestorContainer) && selection.toString().trim())) return;
        }
        if (!this.reselectingTextAnnId) this.onAnnClick(ann, ev);
      });
      span.addEventListener("dblclick", event => this.onAnnDoubleClick(ann, event));
      span.addEventListener("contextmenu", event => this.onAnnContextMenu(ann, event));
      frag.append(span);
      if (after) frag.append(document.createTextNode(after));
      parent.replaceChild(frag, node);
    }
  }

  refreshAnnotationLayout(): void { this.queueReferenceLayout(); }

  private queueReferenceLayout = (): void => {
    if (this.referenceFrame !== null) return;
    this.referenceFrame = requestAnimationFrame(() => {
      this.referenceFrame = null;
      this.layoutReferenceRanges();this.refreshAssistiveExcerpt();
    });
  };
  private layoutReferenceRanges(): void {
    for (const { annotation, element } of this.referenceRanges.values()) this.layoutReferenceRange(annotation, element);
    for (const ann of this.getAnnotationsForDisplay()) {
      if(ann.range?.imageIndex!==undefined){const element=[...this.getBodyEl().querySelectorAll<HTMLElement>('.ms-ann-region')].find(node=>node.dataset.annId===ann.id);if(element)this.layoutImageRegion(ann,element);}
      if (!ann.overlay) continue; const surface = this.getOverlaySurface(ann); if (!surface) continue;
      const element = [...this.getBodyEl().querySelectorAll<HTMLElement>(".ms-free-overlay")].find(node => node.dataset.annId === ann.id);
      if (element) positionOverlay(element,surface.box);
    }
  }
  private layoutReferenceRange(ann: Annotation, holder: HTMLElement, located = this.locateRange(ann)): void {
    holder.replaceChildren();
    const range = located && this.domRange(located.start, located.end);
    if (!range) { this.unresolved.add(ann.id); this.reportUnresolved(); return; }
    const body = this.getBodyEl(), bounds = body.getBoundingClientRect();
    const scaleX = body.offsetWidth ? bounds.width / body.offsetWidth : 1;
    const scaleY = body.offsetHeight ? bounds.height / body.offsetHeight : 1;
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      const segment = el("span", { class: "ms-html-reference-segment" });
      const x = (rect.left - bounds.left) / scaleX - body.clientLeft;
      const y = (rect.top - bounds.top) / scaleY - body.clientTop;
      segment.style.left = `${x}px`; segment.style.top = `${y}px`;
      segment.style.width = `${rect.width / scaleX}px`; segment.style.height = `${rect.height / scaleY}px`;
      if (ann.type === "highlight") segment.style.background = ann.color;
      else if (ann.type === "strike") { segment.style.top = `${y + rect.height / scaleY / 2}px`; segment.style.height = "0px"; segment.style.borderTop = `2px solid ${ann.color}`; }
      else segment.style.borderBottom = `${ann.type === "note" ? "1px dashed" : "2px solid"} ${ann.color}`;
      holder.append(segment);
    }
  }

  private appendVoiceMarker(ann: Annotation): void {
    const body = this.reader.getBodyEl();
    const marker = el("span", { class: "ms-ann ms-ann-voice" });
    marker.textContent = ann.mediaKind==="video"?"▶":"🎙";
    marker.dataset.annId = ann.id;
    marker.style.left = `${((ann.pos?.x ?? 0.5) * 100).toFixed(2)}%`;
    marker.style.top = `${((ann.pos?.y ?? 0.5) * 100).toFixed(2)}%`;
    marker.title = "点击播放语音批注";
    marker.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.onAnnClick(ann, ev);
    });
    body.append(marker);
  }

  private appendPen(ann: Annotation): void {
    if (!ann.strokes?.length || !this.isInkVisible(ann)) return;
    const body = this.reader.getBodyEl();
    const holder = el("div", { class: "ms-ann ms-ann-pen" });
    holder.dataset.annId = ann.id;
    if(ann.inkBrush==="highlight")holder.dataset.recallInk="";
    holder.dataset.inkLayerId = ann.inkLayerId ?? "default";
    const inkRef = this.isInkReference(ann);
    holder.classList.toggle("ms-ink-reference", inkRef);
    this.markReferenceElement(holder, inkRef || this.isNotebookReference(ann), "ink");
    const w = body.clientWidth;
    const h = body.clientHeight;
    if (ann.strokes && w && h) PenController.render(holder, ann.strokes, w, h, ann.color, ann.inkBrush, ann.inkWidth, ann.inkOpacity);
    holder.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.onAnnClick(ann, ev);
    });
    body.append(holder);
    this.appendRecallInkMasks(body,ann,ann.strokes,w,h);
  }

  private bindRegionActions(div: HTMLElement, ann: Annotation): void {
    if (this.isLassoMode()) div.style.cursor = "crosshair";
    div.addEventListener("click", event => this.onAnnClick(ann, event));
    div.addEventListener("dblclick", event => this.onAnnDoubleClick(ann, event));
    div.addEventListener("contextmenu", event => this.onAnnContextMenu(ann, event));
    div.addEventListener("dragstart", event => {
      if (this.cleanupLasso) { event.preventDefault(); return; }
      event.dataTransfer?.setData("text/plain", ann.cardId ?? "");
      event.dataTransfer?.setData("application/margin-study-ann-id", ann.id);
    });
  }

  private appendRegion(ann: Annotation): void {
    const body = this.reader.getBodyEl();
    if (ann.range?.imageIndex !== undefined) {
      const div = el("div", { class: "ms-ann ms-ann-region", draggable: "true" });
      div.dataset.annId = ann.id;
      div.title = "图片摘录";
      this.layoutImageRegion(ann, div);
      this.bindRegionActions(div, ann);
      body.append(div);
      return;
    }
    const located = this.locateRange(ann);
    if (!located) {
      this.unresolved.add(ann.id); this.reportUnresolved(); return;
    }
    this.unresolved.delete(ann.id);
    const div = el("div", { class: "ms-ann ms-ann-region", draggable: "true" });
    div.dataset.annId = ann.id;
    div.style.borderColor = ann.color;
    div.title = ann.text ? ann.text.slice(0, 120) : "区域摘录";
    // region 在 Word 中没有精确矩形，以 range 首字符位置作为锚点
    let total = 0;
    let anchor: Text | null = null;
    const start = located.start;
    for (const n of this.textNodes(body)) {
      const len = (n.textContent || "").length;
      if (total <= start && start < total + len) {
        anchor = n as Text;
        break;
      }
      total += len;
    }
    if (anchor) {
      const r = rectOfNode(anchor);
      const bodyR = body.getBoundingClientRect();
      div.style.left = `${(r?.left ?? 0) - bodyR.left}px`;
      div.style.top = `${(r?.top ?? 0) - bodyR.top}px`;
      div.style.width = `${r?.width || 120}px`;
      div.style.height = `${r?.height || 24}px`;
    } else {
      div.style.left = "0px";
      div.style.top = "0px";
      div.style.width = "120px";
      div.style.height = "24px";
    }
    this.bindRegionActions(div, ann);
    body.append(div);
    const offsets = ann.clozeSpans?.length ? this.clozeTextOffsets(ann, located.start, located.end) : undefined;
    for (const cloze of ann.clozeSpans ?? []) {
      const range = this.clozeDomRange(located, cloze.start, cloze.end, offsets);
      const origin = body.getBoundingClientRect();
      for (const rect of range?.getClientRects() ?? []) {
        if (!rect.width || !rect.height) continue;
        const marker = el("div", { class: "ms-ann ms-hl-cloze", "data-cloze-id": cloze.id, "aria-hidden": "true" });
        Object.assign(marker.style, { pointerEvents: "none", left: `${rect.left - origin.left}px`, top: `${rect.top - origin.top}px`,
          width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: "border-box",
          background: "rgba(217,119,6,0.16)", borderBottom: "2px dashed #d97706" });
        body.append(marker);
      }
    }
  }

  protected afterNoteEdited(ann: Annotation): void {
    // 仅更新关联 span 的提示文本即可，无需整文档重建
    const body = this.reader.getBodyEl();
    body.querySelectorAll<HTMLElement>(`.ms-hl[data-ann-id="${ann.id}"]`).forEach((s) => {
      s.title = ann.noteText || "批注";
    });
    this.syncOcclusionElements();
  }

  /** 净化正文，恢复本次文档加载验证过的图片，再渲染批注。 */
  setHtml(html: string, trustedImages?: ReadonlyMap<string, string>, vaultImagePaths?: ReadonlyMap<string, string>): void {
    this.vaultImagePaths = new Map(vaultImagePaths);
    const container = document.createElement("template");
    const fragment = sanitizeReaderHtml(html, trustedImages);
    if (trustedImages) {
      for (const img of Array.from(fragment.querySelectorAll<HTMLImageElement>("img[src]"))) {
        img.style.maxWidth = "100%";
        img.style.height = "auto";
        const width = img.getAttribute("width"), height = img.getAttribute("height");
        if (width && height) {
          img.style.aspectRatio = `${width} / ${height}`;
          img.style.objectFit = "contain";
        }
      }
    }
    container.content.append(fragment);
    this.originalHtml = container.innerHTML;
    this.renderAll();
  }

  async flashAnnotation(annId: string, block?: import("../types").ExcerptBlock): Promise<boolean> {
    const scroll = this.reader.getScrollContainer();
    if (!scroll.clientHeight) {
      const revision = this.documentRevision;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!scroll.clientHeight || revision !== this.documentRevision) return false;
    }
    const body = this.reader.getBodyEl();
    const stored = this.cache.find((entry) => entry.id === annId);
    const ann = stored && block?.target?.kind === "html" ? { ...stored, range: block.target.range, text: block.sourceText ?? block.text ?? "" } : stored;
    if (!ann) return false;
    if (ann.overlay?.deleted) { new Notice("此自由批注已删除；已有卡片与来源身份仍保留"); return false; }
    this.revealAnnotationNotebook(ann);
    // Avoid selector interpolation: imported annotation ids need not be CSS identifiers.
    const els = Array.from(body.querySelectorAll<HTMLElement>("[data-ann-id]")).filter((node) => node.dataset.annId === annId);
    const located = ann.range ? this.locateRange(ann) : null;
    const quote = located ? this.domRange(located.start, located.end) : null;
    const image=ann.range?.imageIndex!==undefined?this.regionSourceImage(ann):undefined;
    const bounds = image?image.getBoundingClientRect():quote ? unionCssRects(Array.from(quote.getClientRects())) : ann.range ? null : unionCssRects(els.map((node) => node.getBoundingClientRect()));
    if (bounds) {
      this.rememberLocation();
      body.dataset.msAnchorNavigation = "exact";
      scroll.scrollTo({ top: scroll.scrollTop + bounds.top + bounds.height / 2 - scroll.getBoundingClientRect().top - scroll.clientHeight / 2, behavior: "smooth" });
      els.forEach((node) => node.classList.add("ms-ann-flash"));
      setTimeout(() => els.forEach((node) => node.classList.remove("ms-ann-flash")), 1600);
      return true;
    }
    const section = ann.range?.section ? this.sections().find((node) => node.dataset.msSection === ann.range!.section) : null;
    const ratio = ann.range?.sectionRatio;
    if (section && typeof ratio === "number" && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) {
      this.rememberLocation();
      body.dataset.msAnchorNavigation = "approximate";
      const sectionBounds = section.getBoundingClientRect();
      scroll.scrollTo({ top: scroll.scrollTop + sectionBounds.top - scroll.getBoundingClientRect().top + ratio * sectionBounds.height - scroll.clientHeight / 2, behavior: "smooth" });
      new Notice("已跳到章节内近似位置；原文未能精确定位，批注数据仍保留。");
      return true;
    } else { body.dataset.msAnchorNavigation = "unresolved"; new Notice("批注未能定位：原文章节或文字已变化，批注数据仍保留。"); }
    return false;
  }

  private domRange(start: number, end: number): Range | null {
    const range = document.createRange();
    let total = 0; let started = false;
    for (const node of this.textNodes(this.getBodyEl())) {
      if (!started && start < total + node.length) { range.setStart(node, start - total); started = true; }
      if (started && end <= total + node.length) { range.setEnd(node, end - total); return range; }
      total += node.length;
    }
    return null;
  }
  private sections(): HTMLElement[] { return Array.from(this.getBodyEl().querySelectorAll<HTMLElement>("[data-ms-section]")); }
  private captureLocation(): HtmlReadingLocation {
    const scroll = this.getScrollContainer();
    const top = scroll.getBoundingClientRect().top;
    const sections = this.sections();
    const section = [...sections].reverse().find((node) => node.getBoundingClientRect().top <= top + 1) ?? sections[0];
    const bounds = section?.getBoundingClientRect();
    return { section: section?.dataset.msSection, sectionOffset: bounds ? (top - bounds.top) / Math.max(1, bounds.height) : 0,
      ratio: scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight), left: scroll.scrollLeft };
  }
  rememberLocation(): void { this.navigationHistory.record(this.captureLocation()); }
  goBack(): void { const location = this.navigationHistory.back(this.captureLocation()); if (location) this.restoreLocation(location); }
  goForward(): void { const location = this.navigationHistory.forward(this.captureLocation()); if (location) this.restoreLocation(location); }
  private restoreLocation(location: HtmlReadingLocation): void {
    const scroll = this.getScrollContainer();
    const section = this.sections().find((node) => node.dataset.msSection === location.section);
    const bounds = section?.getBoundingClientRect();
    scroll.scrollTo({ top: bounds ? scroll.scrollTop + bounds.top - scroll.getBoundingClientRect().top + location.sectionOffset * bounds.height
      : location.ratio * Math.max(0, scroll.scrollHeight - scroll.clientHeight), left: location.left, behavior: "smooth" });
  }
}

function rectOfNode(node: Node): DOMRect | null {
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  } catch {
    return null;
  }
}

function readImageData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function imageToDataUrl(img: HTMLImageElement): string | undefined {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(img.naturalWidth || img.clientWidth));
    canvas.height = Math.max(1, Math.floor(img.naturalHeight || img.clientHeight));
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return undefined;
  }
}
