/**
 * [INPUT]: 依赖 PDF 阅读器、标注基类、手写套索点集、Store 和复习遮盖样式。
 * [OUTPUT]: 提供选区重选、文本层菜单穿透和挖空投影。归一化套索遮盖。区域双击同时挂载内外框手柄。选中遮盖后可按键删除。
 * [POS]: 同帧合并批注通知，按页投影标注和手写。整篇回忆遮罩、辅助摘录与标题链接各同步一次。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type MarginStudyPlugin from "../main";
import { ReaderView } from "./readerView";
import { Annotation, AnnotationType, Card, HandwritingPresetId, PdfPageGeometry, PdfRect, Stroke } from "../types";
import { uid } from "../utils/id";
import { el } from "../utils/dom";
import { todayStr } from "../srs";
import { Notice, Platform, TFile } from "obsidian";
import { saveVoiceBlob } from "../audio/voice";
import { PenController, inkHitTest, measurePenCommit, paintInkStrokes } from "../annot/pen";
import { inkLayerOpacity } from "../annot/inkLayers";
import { handwritingPresetWidth } from "../annot/handwritingPresets";
import { alignClozeText, BaseAnnotationController, isWholeCharacterBoundary, SelTarget, TEXT_MARK_DRAG_PX, VoiceTarget } from "../annot/baseController";
import type { AnnotationMenuOptions, CommitAnnotationOptions, NestedTextCloze } from "../annot/baseController";
import { isValidRegionSize, LASSO_MIN_SIZE_PX, REGION_MIN_SIZE_PX, type PointerPoint } from "../annot/selectionGuard";
import { recognizeImage, mergeOcrWords } from "../ocr/ocr";
import { annotationGeometry, clientRectToPdfRect, uniquePdfRects } from "../anchors/pdfGeometry";
import type { ClientBox, CssRect } from "../anchors/pdfGeometry";
import type { ImageOcclusion } from "../review/contracts";
import { OCCLUSION_EDIT_BORDER, OCCLUSION_EDIT_FILL } from "../review/occlusionEditor";
import { validOcclusions } from "../review/questions";
import { PageCollectionDocument, mapCollectionAnnotation } from "../documents/pageCollection";
import type { LinkedPageAnnotation } from "../documents/pageCollection";
import { boundedOverlayBox } from "../annot/overlay";
import type { OverlayBox, OverlaySurface } from "../annot/overlay";
import { projectPagePoint, sourcePagePoint, projectPageInk, sourcePageInk } from "./pageCrop";
import { EditedPdfDocument, mapEditedPdfAnnotation } from "./editedDocument";
import { handwritingSource } from "../documents/readingPosition";
import type { HandwritingSource } from "../documents/readingPosition";
import { readerInputBlocked } from "../annot/readerInput";

type PenCommit = (strokes: Stroke[][]) => void;
type RegionMaskState = { cardId: string; signature: string };
type RegionMaskEditor = { annId: string; page: number; refresh: () => void; select: (id: string) => void; preview: (mask: ImageOcclusion) => void };
type PageAnnotation = { els: HTMLElement[]; scale: number; fingerprint: string; strokes?: Stroke[][]; regionMasks?: RegionMaskState };
type MarginAnnotation = { ann: Annotation; number: number; rect: PdfRect };
type MarginNotes = { layer: HTMLElement; signature: string };
type PageInkEntry = { ann: Annotation; strokes: Stroke[][]; projected: Stroke[][]; fingerprint: string; reference: boolean; masks: HTMLElement[] };
type PageInkRaster = { canvas: HTMLCanvasElement; maskLayer: HTMLElement; layer: HTMLElement; wrapper: HTMLElement; width: number; height: number; ratio: number; scale: number; projection: string; recall: boolean; entries: PageInkEntry[]; observer: ResizeObserver | null; click: (event: MouseEvent) => void };
type TextBox = CssRect & { page: number };
type TextCaret = { node: Node; offset: number };
type TextMarkDrag = { pointerId: number; x: number; y: number; anchor: TextCaret; dragged: boolean };

const textReselectMarks = ":is(.ms-ann-highlight,.ms-ann-underline,.ms-ann-strike,.ms-ann-note):not(.ms-recall-mask)";

function textBoxIntersection(first: TextBox, second: TextBox): TextBox[] {
  if (first.page !== second.page) return [];
  const left = Math.max(first.left, second.left), top = Math.max(first.top, second.top);
  const width = Math.min(first.left + first.width, second.left + second.width) - left;
  const height = Math.min(first.top + first.height, second.top + second.height) - top;
  return width > 0 && height > 0 ? [{ page: first.page, left, top, width, height }] : [];
}

function textBoxArea(boxes: TextBox[]): number {
  let area = 0;
  for (const page of new Set(boxes.map(box => box.page))) {
    const parts = boxes.filter(box => box.page === page);
    const xs = [...new Set(parts.flatMap(box => [box.left, box.left + box.width]))].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) {
      const left = xs[i - 1], width = xs[i] - left;
      const strip = parts.filter(box => box.left <= left && box.left + box.width >= xs[i]).sort((a, b) => a.top - b.top);
      let bottom = -Infinity;
      for (const box of strip) {
        const next = box.top + box.height;
        area += width * Math.max(0, next - Math.max(bottom, box.top));
        bottom = Math.max(bottom, next);
      }
    }
  }
  return area;
}

function textBoxProgress(parent: TextBox[], target: TextBox): number {
  const ordered = [...parent].sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left);
  const x = target.left + target.width / 2, y = target.top + target.height / 2;
  let offset = 0, closest = Infinity, position = 0;
  for (const box of ordered) {
    if (box.page === target.page) {
      const within = Math.max(0, Math.min(box.width, x - box.left));
      const vertical = Math.max(0, box.top - y, y - box.top - box.height);
      const distance = Math.hypot(x - box.left - within, vertical);
      if (distance < closest) {
        closest = distance;
        position = offset + within;
      }
    }
    offset += box.width;
  }
  return position / offset;
}
const regionHandles = [
  ["nw", 0, 0, "左上角"], ["n", 50, 0, "上边"], ["ne", 100, 0, "右上角"], ["e", 100, 50, "右边"],
  ["se", 100, 100, "右下角"], ["s", 50, 100, "下边"], ["sw", 0, 100, "左下角"], ["w", 0, 50, "左边"],
] as const;

function resizeRegionBox(start: CssRect, direction: string, dx: number, dy: number, width: number, height: number): CssRect {
  let { left, top } = start;
  let right = left + start.width, bottom = top + start.height;
  if (direction.includes("w") && dx) left = Math.max(0, Math.min(right - REGION_MIN_SIZE_PX, left + dx));
  if (direction.includes("e") && dx) right = Math.min(width, Math.max(left + REGION_MIN_SIZE_PX, right + dx));
  if (direction.includes("n") && dy) top = Math.max(0, Math.min(bottom - REGION_MIN_SIZE_PX, top + dy));
  if (direction.includes("s") && dy) bottom = Math.min(height, Math.max(top + REGION_MIN_SIZE_PX, bottom + dy));
  return { left, top, width: right - left, height: bottom - top };
}

function remapRegionMasks(masks: ImageOcclusion[], oldBox: CssRect, newBox: CssRect) {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  let changedBounds = false;
  const project = (x: number, y: number) => {
    const nx = (oldBox.left + x * oldBox.width - newBox.left) / newBox.width;
    const ny = (oldBox.top + y * oldBox.height - newBox.top) / newBox.height;
    const point = { x: clamp(nx), y: clamp(ny) };
    if (Math.abs(nx - point.x) > 1e-8 || Math.abs(ny - point.y) > 1e-8) changedBounds = true;
    return point;
  };
  const occlusions = masks.flatMap(mask => {
    const points = mask.points?.length ? mask.points.map(point => project(point.x, point.y)) : undefined;
    const bounds = points ?? [project(mask.x, mask.y), project(mask.x + mask.width, mask.y + mask.height)];
    const x = Math.min(...bounds.map(point => point.x)), y = Math.min(...bounds.map(point => point.y));
    const width = Math.max(...bounds.map(point => point.x)) - x, height = Math.max(...bounds.map(point => point.y)) - y;
    if (width < 0.01 || height < 0.01) { changedBounds = true; return []; }
    return [{ ...mask, x, y, width, height, ...(points ? { points } : {}) }];
  });
  return { occlusions, changedBounds };
}

function regionMaskFields(mask: ImageOcclusion) {
  return [mask.id, mask.x, mask.y, mask.width, mask.height, mask.label, mask.points?.map(point => [point.x, point.y])];
}

function positionRegionMask(shape: HTMLElement, mask: ImageOcclusion): void {
  Object.assign(shape.style, { left: `${mask.x * 100}%`, top: `${mask.y * 100}%`,
    width: `${mask.width * 100}%`, height: `${mask.height * 100}%` });
}

function moveRegionMask(mask: ImageOcclusion, dx: number, dy: number, direction = ""): ImageOcclusion {
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  let { x, y, width, height } = mask;
  if (!direction) {
    x = clamp(x + dx, 0, Math.max(0, 1 - width));
    y = clamp(y + dy, 0, Math.max(0, 1 - height));
  } else {
    let right = x + width, bottom = y + height;
    if (direction.includes("w") && dx) x = clamp(x + dx, 0, Math.max(0, right - 0.01));
    if (direction.includes("e") && dx) right = clamp(right + dx, Math.min(1, x + 0.01), 1);
    if (direction.includes("n") && dy) y = clamp(y + dy, 0, Math.max(0, bottom - 0.01));
    if (direction.includes("s") && dy) bottom = clamp(bottom + dy, Math.min(1, y + 0.01), 1);
    width = right - x;
    height = bottom - y;
  }
  if (x === mask.x && y === mask.y && width === mask.width && height === mask.height) return mask;
  const points = mask.points?.map(point => ({
    x: clamp(x + (point.x - mask.x) * width / mask.width, 0, 1),
    y: clamp(y + (point.y - mask.y) * height / mask.height, 0, 1),
  }));
  return { ...mask, x, y, width, height, ...(points ? { points } : {}) };
}

function textCaretAtCharacterMidline(caret: TextCaret, x: number, y: number): TextCaret {
  if (!(caret.node instanceof Text)) return caret;
  const { node, offset } = caret;
  const range = document.createRange();
  const boundary = (index: number, step: number) =>
    isWholeCharacterBoundary(node.data, index) ? index : index + step;
  const first = boundary(Math.max(0, offset - 1), -1);
  const last = boundary(Math.min(node.length, offset + 1), 1);
  for (let start = first; start < last;) {
    const end = boundary(start + 1, 1);
    range.setStart(node, start);
    range.setEnd(node, end);
    const box = range.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
      range.collapse(true);
      const leading = range.getBoundingClientRect();
      range.setStart(node, end);
      const trailing = range.getBoundingClientRect();
      const ax = leading.left + leading.width / 2, ay = leading.top + leading.height / 2;
      const bx = trailing.left + trailing.width / 2, by = trailing.top + trailing.height / 2;
      if (ax !== bx || ay !== by) {
        const secondHalf = (x - (ax + bx) / 2) * (bx - ax) + (y - (ay + by) / 2) * (by - ay) >= 0;
        return { node, offset: secondHalf ? end : start };
      }
    }
    start = end;
  }
  return { node, offset: boundary(offset, 1) };
}

/** PDF 标注控制器：坐标换算、rects 增量渲染、per-page 手写（继承公共基类） */
export class AnnotationController extends BaseAnnotationController {
  reader: ReaderView;
  getInkColor(): string { return this.color; }
  /** Public delete path used by the workspace/learning-set sync-delete contract. */
  deleteAnnotation(id: string): boolean {
    const annotation = this.cache.find(item => item.id === id);
    if (!annotation) return false;
    this.deleteAnn(annotation);
    return true;
  }

  // 标注 id → 渲染元素映射（性能优化 D：增量增删，避免整页重建）
  private elMap = new Map<number, Map<string, PageAnnotation>>();
  private marginNotes = new Map<number, MarginNotes>();
  private annotationFrame: number | null = null;
  private annotationUpdatesSuspended = false;
  private unsubscribeRegionMasks: (() => void) | undefined;
  private regionMaskCardsRevision = -1;
  private textMarkDrag: TextMarkDrag | null = null;
  private regionMaskEditor?: RegionMaskEditor;
  private clearRegionMaskSelection?: () => void;
  private suppressRegionMaskClick = false;

  // 手写批注（仅平板）：每页一个 PenController
  private penControllers = new Map<number, PenController>();
  private selectedPenPage: number | undefined;
  private inkRasters = new Map<number, PageInkRaster>();
  private inkRecall = false;

  // 套索/区域摘录
  private lassoOverlay: HTMLElement | null = null;
  private lassoStart = { x: 0, y: 0, page: 0 };
  private lassoActive = false;
  private cleanupLasso: (() => void) | null = null;
  private resizingRegion: { annId: string; page: number; cleanup: () => void } | null = null;
  private reselectingRegion: { annId: string; restoreLasso: boolean } | null = null;

  constructor(plugin: MarginStudyPlugin, reader: ReaderView) {
    super(plugin);
    this.reader = reader;
    this.attach();
    this.bindLasso();
    this.getScrollContainer().addEventListener("click", this.onHighlightLayerClick);
    this.getScrollContainer().addEventListener("dblclick", this.onHighlightLayerClick);
    this.getScrollContainer().addEventListener("contextmenu", this.onHighlightLayerClick);
    this.getScrollContainer().addEventListener("pointerdown", this.resetRegionMaskClick, true);
    this.getScrollContainer().addEventListener("click", this.onRegionMaskClickCapture, true);
    this.unsubscribeRegionMasks = plugin.store.subscribe?.(() => this.refreshRegionMasks());
    window.addEventListener("resize", this.onInkViewportResize);
  }

  private onInkViewportResize = (): void => { for (const page of this.inkRasters.keys()) this.syncInkRaster(page); };

  protected getScrollContainer(): HTMLElement {
    return this.reader.getScrollContainer();
  }

  protected getBodyEl(): HTMLElement {
    // PDF 无单一 body，返回滚动容器作占位（渲染走 renderOne，不依赖此值）
    return this.reader.getScrollContainer();
  }

  protected onLoadDoc(): void {
    this.cancelAnnotationFrame();
    this.annotationUpdatesSuspended = false;
    // 已挂载的同一 PDF 也能重新载入 sidecar。保留页索引供下一帧移除旧标注。
    if (this.reader.getDoc() && this.reader.getFilePath() === this.docPath) {
      this.onAnnotationsChanged();
      return;
    }
    this.elMap.clear();
    this.marginNotes.clear();
    for (const page of this.inkRasters.keys()) this.releaseInkRaster(page);
  }

  private cancelAnnotationFrame(): void {
    if (this.annotationFrame !== null) cancelAnimationFrame(this.annotationFrame);
    this.annotationFrame = null;
  }

  protected onAnnotationsChanged(): void {
    if (this.annotationFrame !== null || this.annotationUpdatesSuspended) return;
    this.annotationFrame = requestAnimationFrame(() => {
      this.annotationFrame = null;
      this.refreshAll();
    });
  }
  protected renderSelectionEdit(before: Annotation, after: Annotation): void {
    const pages = new Set([before, after].flatMap(ann => annotationGeometry(this.mapAnnotationForDisplay(ann)).map(part => part.page)));
    for (const page of pages) this.renderPage(page);
    this.onReadingPreferencesChanged();
  }
  protected onTextReselectModeChange(active: boolean): void {
    for (const page of this.elMap.values()) for (const entry of page.values()) {
      for (const mark of entry.els) {
        if (mark.matches(textReselectMarks)) mark.style.pointerEvents = active ? "none" : "";
      }
    }
  }
  protected onTitleLinksChanged(): void {
    if (this.docPath) this.refreshAll();
    else this.renderTitleLinks();
  }
  protected onDocumentNotebookChanged(): void { this.reader.applyDocumentNotebookView(); }
  protected prepareAnnotation(ann: Annotation, geometryChanged = true): void {
    if (!geometryChanged && ann.pdfReferencePages?.length) return;
    if (this.reader.getPdfPageEdits()) {
      ann.pdfReferencePages = annotationGeometry(ann).flatMap(part => { const id = geometryChanged ? this.reader.getPdfPageId(part.page) : `source:${part.page}`; return id ? [{ id, page: part.page }] : []; });
      return;
    }
    if (!(this.reader.getDoc() instanceof PageCollectionDocument)) return;
    ann.pdfReferencePages = annotationGeometry(ann).flatMap((part) => { const entry=this.reader.getPageReference(part.page); return entry ? [{id:entry.id,page:part.page}] : []; });
  }
  protected mapAnnotationForDisplay(ann: Annotation): Annotation {
    const doc=this.reader.getDoc();return doc instanceof PageCollectionDocument ? mapCollectionAnnotation(ann,doc.pageCollection) : doc instanceof EditedPdfDocument ? mapEditedPdfAnnotation(ann,doc.edits) : ann;
  }
  protected getAnnotationsForDisplay(): Annotation[] {
    const local=super.getAnnotationsForDisplay(),doc=this.reader.getDoc();
    return doc instanceof PageCollectionDocument ? [...local,...doc.getLinkedAnnotations().map((ann)=>({...ann,documentNotebookId:this.getDocumentNotebookId()}))] : local;
  }
  getPdfExportAnnotations(): import("./exportAnnotations").PdfExportAnnotation[] {
    return this.getAnnotationsForDisplay().filter(ann => ann.type !== "pen" || this.isInkVisible(ann)).map(annotation => ({
      annotation: structuredClone(annotation), opacity: inkLayerOpacity(this.isNotebookReference(annotation) || (annotation.type === "pen" || !!annotation.overlay) && this.isInkReference(annotation)),
    }));
  }
  protected onAnnContextMenu(ann: Annotation, event: MouseEvent): void {
    if ((ann as LinkedPageAnnotation).referenceSource || this.resizingRegion || this.regionMaskEditor || this.reselectingRegion) return;
    super.onAnnContextMenu(ann, event);
  }

  protected onAnnClick(ann: Annotation, ev: MouseEvent, options?: AnnotationMenuOptions): void {
    const source=(ann as LinkedPageAnnotation).referenceSource;
    if(source){ev.stopPropagation();if(this.handleRecallClick(ann,ev))return;void(async()=>{const file=this.plugin.app.vault.getAbstractFileByPath(source.docPath);if(!(file instanceof TFile))throw new Error("源文档已不存在");const reader=await this.plugin.openDocument(file);await (reader as any).selectDocumentNotebook?.(source.notebookId);reader.flashAnnotation(source.anchorAnnId);})().catch(error=>new Notice(String(error)));return;}
    const stored = this.cache.find(item => item.id === ann.id) ?? ann;
    if (this.resizingRegion?.annId === stored.id || this.regionMaskEditor?.annId === stored.id || this.reselectingRegion) { ev.stopPropagation(); return; }
    const previous = this.popEl;
    super.onAnnClick(stored,ev,options);
    if (this.popEl && this.popEl !== previous && this.hasExtendSource(stored.id)) {
      const action = el("button", {text:"留白"});
      action.addEventListener("click", () => { this.removePop(); void this.extendAnnotation(stored.id).catch(error => new Notice(String(error))); });
      this.popEl.append(action);
    }
  }

  protected cancelRegionGesture(): void {
    this.clearLassoGesture();
    super.cancelRegionGesture();
  }
  private clearLassoGesture(): void {
    this.cleanupLasso?.();
    this.cleanupLasso = null;
    this.lassoActive = false;
    this.lassoOverlay?.remove();
    this.lassoOverlay = null;
  }
  abortActiveGestures(): void {
    this.cancelTextMarkDrag();
    this.cancelRegionGesture();
    this.resetPenGestureWatch();
    for (const pen of this.penControllers.values()) pen.abortActiveGesture();
  }
  protected onReleaseDocument(): void {
    this.annotationUpdatesSuspended = true;
    this.cancelAnnotationFrame();
    this.cancelTextMarkDrag(); this.cancelRegionGesture();
    for (const page of this.inkRasters.keys()) this.releaseInkRaster(page);
  }

  async destroy(): Promise<void> {
    this.annotationUpdatesSuspended = true;
    this.cancelAnnotationFrame();
    this.unsubscribeRegionMasks?.();
    this.getScrollContainer().removeEventListener("pointerdown", this.onLassoPointerDown);
    this.getScrollContainer().removeEventListener("click", this.onHighlightLayerClick);
    this.getScrollContainer().removeEventListener("dblclick", this.onHighlightLayerClick);
    this.getScrollContainer().removeEventListener("contextmenu", this.onHighlightLayerClick);
    this.getScrollContainer().removeEventListener("pointerdown", this.resetRegionMaskClick, true);
    this.getScrollContainer().removeEventListener("click", this.onRegionMaskClickCapture, true);
    window.removeEventListener("resize", this.onInkViewportResize);
    await super.destroy();
    for (const page of this.inkRasters.keys()) this.releaseInkRaster(page);
    this.elMap.clear();
    this.marginNotes.clear();
  }

  /** 页面回收时同时清掉覆盖层引用，保留 sidecar 中的批注。 */
  releasePage(pageNum: number): void {
    if (this.resizingRegion?.page === pageNum || this.regionMaskEditor?.page === pageNum ||
        (this.cleanupLasso && this.lassoStart.page === pageNum)) this.cancelRegionGesture();
    const pen = this.penControllers.get(pageNum);
    pen?.destroy();
    this.penControllers.delete(pageNum);
    this.releaseInkRaster(pageNum);
    this.marginNotes.get(pageNum)?.layer.remove();
    this.marginNotes.delete(pageNum);
    for (const entry of this.elMap.get(pageNum)?.values() ?? []) {
      entry.els.forEach((element) => this.detachAnnotationElement(element));
    }
    this.elMap.delete(pageNum);
  }

  protected onColorChanged(): void {
    for (const pc of this.penControllers.values()) pc.color = this.color;
  }
  protected flushPen(commitDrawing = true): void { for (const pen of this.penControllers.values()) pen.flush(commitDrawing); }
  protected onPenToolChanged(): void { for (const pen of this.penControllers.values()) pen.setTool(this.penTool); }
  protected placeTextInExtend(event: MouseEvent): boolean { return this.reader.placeExtendText(event); }
  protected resolveOverlaySurface(event: MouseEvent, width: number, height: number): OverlaySurface | null {
    const page = (event.target as HTMLElement).closest<HTMLElement>(".ms-page"); if (!page) return null;
    const pageNum = Number(page.dataset.page), rec = this.reader.getPageRecord(pageNum);
    if (!rec?.viewport || rec.renderedScale !== this.reader.getScale()) return null;
    const bounds = rec.annLayer.getBoundingClientRect(), scale = this.reader.getScale();
    return this.overlaySurface(pageNum, boundedOverlayBox({ left: event.clientX - bounds.left, top: event.clientY - bounds.top, width: width * scale, height: height * scale }, rec.annLayer.clientWidth,rec.annLayer.clientHeight));
  }
  protected getOverlaySurface(ann: Annotation): OverlaySurface | null {
    ann = this.mapAnnotationForDisplay(this.cache.find(stored => stored.id === ann.id) ?? ann);
    const geometry = annotationGeometry(ann).find(part => part.page === ann.page), rect = geometry?.rects[0];
    const box = rect && this.reader.projectRect(ann.page,rect,ann.pdfCoordinateSpace); return box ? this.overlaySurface(ann.page,box) : null;
  }
  protected getOverlayBoxMetrics(ann: Annotation): { left: number; top: number; width: number; height: number; containerWidth: number; containerHeight: number } | null {
    const mapped = this.mapAnnotationForDisplay(ann);
    const geometry = annotationGeometry(mapped).find(part => part.page === mapped.page), rect = geometry?.rects[0];
    if (!rect) return null;
    const box = this.reader.projectRect(mapped.page, rect, mapped.pdfCoordinateSpace);
    const rec = this.reader.getPageRecord(mapped.page);
    if (!box || !rec) return null;
    const containerWidth = rec.annLayer.clientWidth || rec.viewport?.width || 0;
    const containerHeight = rec.annLayer.clientHeight || rec.viewport?.height || 0;
    return containerWidth > 0 && containerHeight > 0 ? { ...box, containerWidth, containerHeight } : null;
  }
  protected projectInkForHost(ann: Annotation, strokes: Stroke[][]): Stroke[][] {
    return this.reader.projectAnnotationInk(ann.page, strokes, false);
  }
  protected unprojectInkForHost(ann: Annotation, strokes: Stroke[][]): Stroke[][] {
    return this.reader.projectAnnotationInk(ann.page, strokes, true);
  }
  private overlaySurface(page: number, box: OverlayBox): OverlaySurface | null {
    const rec = this.reader.getPageRecord(page); if (!rec?.viewport || rec.renderedScale !== this.reader.getScale()) return null;
    return { parent: rec.annLayer, handlesParent: rec.handlesLayer, box, fontScale: this.reader.getScale(), geometry: value => {
      if (!rec.viewport || rec.renderedScale !== this.reader.getScale()) return null;
      const canvas = rec.canvas.getBoundingClientRect(), bounds = rec.annLayer.getBoundingClientRect();
      const rect = clientRectToPdfRect({ left: bounds.left+value.left, top: bounds.top+value.top, width: value.width, height: value.height, right: bounds.left+value.left+value.width, bottom: bounds.top+value.top+value.height },canvas,rec.viewport);
      return rect ? { page,docKind:"pdf",rects:[rect],pdfGeometry:[{page,rects:[rect]}],pdfCoordinateSpace:"pdf" } : null;
    } };
  }

  // ===== 选区 → PDF 坐标矩形 =====
  protected refineSelectionRange(range: Range, drag?: { start: { x: number; y: number }; end: { x: number; y: number } }): Range {
    const selection = window.getSelection();
    const forward = selection?.anchorNode === range.startContainer && selection.anchorOffset === range.startOffset;
    const start = drag && (forward ? drag.start : drag.end), end = drag && (forward ? drag.end : drag.start);
    const refine = (node: Node, offset: number, step: number, point?: { x: number; y: number }) => {
      if (!(node instanceof Text)) return offset;
      if (point) return textCaretAtCharacterMidline({ node, offset }, point.x, point.y).offset;
      return isWholeCharacterBoundary(node.data, offset) ? offset : offset + step;
    };
    const first = refine(range.startContainer, range.startOffset, -1, start);
    const last = refine(range.endContainer, range.endOffset, 1, end);
    if (first === range.startOffset && last === range.endOffset) return range;
    const refined = range.cloneRange();
    refined.setStart(range.startContainer, first);
    refined.setEnd(range.endContainer, last);
    return refined;
  }

  protected resolveSelection(range: Range): SelTarget | null {
    range = this.refineSelectionRange(range);
    const scroll = this.getScrollContainer();
    if (range.collapsed || !scroll.contains(range.startContainer) || !scroll.contains(range.endContainer)) return null;
    const pdfGeometry: PdfPageGeometry[] = [];
    for (const page of this.reader.getPageNumbers()) {
      const rec = this.reader.getPageRecord(page);
      if (!rec?.viewport || rec.renderedScale !== this.reader.getScale() || !range.intersectsNode(rec.textLayer)) continue;
      // Clip the DOM range to each page's text layer; wrapper/bar rectangles must never become highlights.
      const local = document.createRange();
      local.selectNodeContents(rec.textLayer);
      if (rec.textLayer.contains(range.startContainer)) local.setStart(range.startContainer, range.startOffset);
      if (rec.textLayer.contains(range.endContainer)) local.setEnd(range.endContainer, range.endOffset);
      const canvas = rec.canvas.getBoundingClientRect();
      const clients: DOMRect[] = [];
      const walker = document.createTreeWalker(rec.textLayer, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (!local.intersectsNode(node)) continue;
        const text = document.createRange(); text.selectNodeContents(node);
        if (local.startContainer === node) text.setStart(node, local.startOffset);
        if (local.endContainer === node) text.setEnd(node, local.endOffset);
        for (const client of Array.from(text.getClientRects())) clients.push(client);
      }
      const rects = uniquePdfRects(clients.map((rect) => clientRectToPdfRect(rect, canvas, rec.viewport!))
        .filter((rect): rect is PdfRect => rect !== null));
      if (rects.length) pdfGeometry.push({ page, rects });
    }
    const first = pdfGeometry[0];
    return first ? { kind: "pdf", pageNum: first.page, rects: first.rects, pdfGeometry, pdfCoordinateSpace: "pdf" } : null;
  }

  protected selectionActions(target: SelTarget, text: string): {id?:string;icon?:string;label:string;run:()=>Promise<void>}[] {
    if (target.kind !== "pdf" || !this.reader.getPdfPageEdits()) return [];
    const revision = this.documentRevision;
    const extend = async (mode: "text" | "pen" = "text") => {
      await this.reader.finishExtendEditing();
      if (revision !== this.documentRevision || !this.docPath) return;
      const existing = this.cache.find(ann => (ann.documentNotebookId ?? "default") === this.getDocumentNotebookId() && ann.text === text && ann.type === "highlight" && JSON.stringify(ann.pdfGeometry) === JSON.stringify(target.pdfGeometry));
      const ann: Annotation = existing ?? {id:uid("ann"),docPath:this.docPath,docKind:"pdf",page:target.pageNum,type:"highlight",rects:target.rects,pdfGeometry:target.pdfGeometry,pdfCoordinateSpace:target.pdfCoordinateSpace,text,color:this.color,createdAt:todayStr()};
      if (!existing) this.pushAnnotation(ann);
      await this.extendAnnotation(ann.id);

      if (mode === "pen" && revision === this.documentRevision && this.docPath) {
        await this.reader.finishExtendEditing();
        if (revision === this.documentRevision && this.docPath) this.reader.setHandwritingMode("pen");
      }
    };
    return [{ id: "fold", icon: "fold-vertical", label: "折叠", run: async () => {
      if (revision === this.documentRevision && this.docPath) await this.reader.foldSelection(target.pdfGeometry ?? [{page:target.pageNum,rects:target.rects}]);
    }}, { id: "insert-toc", label: "插入目录", run: async () => {
      const items = await this.reader.getEditableOutline();
      if (revision !== this.documentRevision || !this.docPath) return;
      const item = {id:uid("toc"),title:text.trim(),page:target.pageNum,level:0,rects:target.rects};
      const index = items.findIndex(entry => entry.level === 0 && entry.page > item.page);
      items.splice(index < 0 ? items.length : index, 0, item);
      await this.reader.setEditableOutline(items);new Notice("已添加文档目录条目");
    }}, { id: "extend", label: "留白", run: () => extend() },
      { id: "extend-text", icon: "type", label: "文本", run: () => extend("text") },
      { id: "extend-ink", icon: "between-horizontal-start", label: "留白", run: () => extend("pen") }];
  }
  hasExtendSource(id: string): boolean {
    const ann = this.cache.find(item => item.id === id);
    return !!ann && (ann.documentNotebookId ?? "default") === this.getDocumentNotebookId() && !ann.overlay && ["highlight","underline","region","strike","note"].includes(ann.type) && !!annotationGeometry(this.mapAnnotationForDisplay(ann)).some(part => part.page > 0 && part.rects.length);
  }
  async extendAnnotation(id: string): Promise<void> {
    const revision = this.documentRevision;
    if (!this.hasExtendSource(id)) return;
    const ann = this.mapAnnotationForDisplay(this.cache.find(item => item.id === id)!);
    const parts = annotationGeometry(ann).filter(part => part.page > 0 && part.rects.length), part = parts[parts.length-1];
    await this.reader.renderPage(part.page);
    if (revision !== this.documentRevision || !this.hasExtendSource(id)) return;
    const rec = this.reader.getPageRecord(part.page); if (!rec?.viewport) return;
    const boxes = part.rects.map(rect => this.reader.projectRect(part.page,rect,ann.pdfCoordinateSpace)).filter(Boolean) as {left:number;top:number;width:number;height:number}[];
    if (!boxes.length) return;
    const bottom = Math.max(...boxes.map(box => box.top+box.height));
    const anchor = this.reader.projectAnnotationPoint(part.page,{x:boxes[0].left/rec.viewport.width,y:Math.min(1,(bottom+1)/rec.viewport.height)},true);
    await this.reader.createLinkedExtend(part.page,anchor,id);
  }
  addExtendSourceToMindmap(id: string): void {
    if (!this.hasExtendSource(id)) return;
    this.addRegionToMindmap(this.cache.find(item => item.id === id)!);
  }
  ensureExtendSourceCard(id: string): Card | undefined {
    if(!this.hasExtendSource(id))return;
    const ann=this.cache.find(item=>item.id===id)!;
    if(!ann.cardId||!this.plugin.store.getCard(ann.cardId))this.makeCard(ann,"excerpt",true);
    return ann.cardId?this.plugin.store.getCard(ann.cardId):undefined;
  }
  async createRegionExtend(page: number, client: DOMRect): Promise<void> {
    if (!isValidRegionSize(client.width, client.height, REGION_MIN_SIZE_PX)) return;
    const rec = this.reader.getPageRecord(page);
    if (!this.docPath || !rec?.viewport) return;
    const rect = clientRectToPdfRect(client, rec.canvas.getBoundingClientRect(), rec.viewport);
    if (!rect) return;
    const bounds = rec.canvas.getBoundingClientRect();
    const image = this.captureRegion(page, client.left - bounds.left, client.top - bounds.top, client.width, client.height);
    const ann: Annotation = { id: uid("ann"), docPath: this.docPath, docKind: "pdf", page, type: "region", rects: [rect], pdfGeometry: [{page,rects:[rect]}], pdfCoordinateSpace: "pdf", text: "", image, color: this.color, createdAt: todayStr() };
    const wasContinuous = this.getContinuousExcerpt().active;
    this.pushAnnotation(ann);
    if (!wasContinuous) {
      const linkedCard = this.plugin.store.settings.autoCardOnRegion ? this.makeCard(ann, "excerpt", true, true) : undefined;
      this.recordRegionExcerptCreate(ann, linkedCard);
    }
    await this.extendAnnotation(ann.id);
  }

  private projectTextBoxes(parts: PdfPageGeometry[], space: Annotation["pdfCoordinateSpace"]): TextBox[] {
    return parts.flatMap(({ page, rects }) => rects.flatMap(rect => {
      const box = this.reader.projectRect(page, rect, space);
      return box && box.width > 0 && box.height > 0 ? [{ ...box, page }] : [];
    }));
  }

  private selectionContext(page: number, text: string): { prefix: string; suffix: string } {
    const layer = this.reader.getPageRecord(page)?.textLayer;
    const selection = window.getSelection();
    if (!layer || !selection?.rangeCount || selection.toString() !== text) return { prefix: "", suffix: "" };
    const range = selection.getRangeAt(0);
    const context = document.createRange();
    context.selectNodeContents(layer);
    let prefix = "", suffix = "";
    if (layer.contains(range.startContainer)) {
      context.setEnd(range.startContainer, range.startOffset);
      prefix = (context.toString() + text.slice(0, text.length - text.trimStart().length)).slice(-24);
    }
    const endLayer = range.endContainer.parentElement?.closest(".ms-text-layer");
    if (endLayer && this.getScrollContainer().contains(endLayer)) {
      context.selectNodeContents(endLayer);
      context.setStart(range.endContainer, range.endOffset);
      suffix = (text.slice(text.trimEnd().length) + context.toString()).slice(0, 24);
    }
    return { prefix, suffix };
  }

  protected findNestedTextCloze(target: SelTarget, text: string): NestedTextCloze | undefined {
    const needle = text.trim();
    if (target.kind !== "pdf" || !needle) return;
    const pdfGeometry = target.pdfGeometry ?? [{ page: target.pageNum, rects: target.rects }];
    const selected = this.projectTextBoxes(pdfGeometry, target.pdfCoordinateSpace);
    const area = textBoxArea(selected);
    if (!area) return;
    let best: NestedTextCloze | undefined;
    let bestArea = Infinity;
    const context = this.selectionContext(target.pageNum, text);
    for (const parent of this.cache) {
      if ((parent.type !== "highlight" && parent.type !== "underline" && !this.isEditingCloze(parent)) || parent.overlay ||
          this.isNotebookReference(parent) || !this.isAnnotationVisible(parent)) continue;
      const displayed = this.mapAnnotationForDisplay(parent);
      const parts = annotationGeometry(displayed);
      if (!pdfGeometry.every(part => parts.some(outer => outer.page === part.page))) continue;
      const boxes = this.projectTextBoxes(parts, displayed.pdfCoordinateSpace);
      const parentArea = textBoxArea(boxes);
      if (parentArea >= bestArea || (needle.length >= parent.text.trim().length && area >= parentArea * 0.95)) continue;
      const covered = textBoxArea(selected.flatMap(box => boxes.flatMap(outer => textBoxIntersection(box, outer))));
      if (covered / area < 0.85) continue;
      const indices: number[] = [];
      for (let index = parent.text.indexOf(needle); index >= 0; index = parent.text.indexOf(needle, index + 1)) {
        if (isWholeCharacterBoundary(parent.text, index) && isWholeCharacterBoundary(parent.text, index + needle.length)) indices.push(index);
      }
      if (!indices.length) continue;
      const offset = indices.length === 1 ? indices[0] : this.matchRepeatedCloze(parent.text, needle, indices, boxes, selected, context);
      const anchor = { ...parent, page: target.pageNum, rects: target.rects, pdfGeometry, pdfCoordinateSpace: target.pdfCoordinateSpace };
      this.prepareAnnotation(anchor);
      bestArea = parentArea;
      best = { parent, span: { text: needle, start: offset, end: offset + needle.length, page: anchor.page,
        rects: anchor.rects, pdfGeometry: anchor.pdfGeometry, pdfReferencePages: anchor.pdfReferencePages } };
    }
    return best;
  }

  private clozeTextProjection(ann: Annotation): ((start: number, end: number) => Range[]) | undefined {
    const displayed = this.mapAnnotationForDisplay(ann);
    const parts = annotationGeometry(displayed);
    const segments: { node: Text; from: number; start: number; end: number }[] = [];
    let text = "";
    for (const { page, rects } of parts) {
      const rec = this.reader.getPageRecord(page);
      if (!rec?.viewport || rec.renderedScale !== this.reader.getScale()) return;
      const canvas = rec.canvas.getBoundingClientRect();
      const scaleX = canvas.width / rec.canvas.clientWidth, scaleY = canvas.height / rec.canvas.clientHeight;
      const boxes = this.projectTextBoxes([{ page, rects }], displayed.pdfCoordinateSpace).map(box => ({
        left: canvas.left + box.left * scaleX, top: canvas.top + box.top * scaleY,
        right: canvas.left + (box.left + box.width) * scaleX, bottom: canvas.top + (box.top + box.height) * scaleY,
      }));
      const walker = document.createTreeWalker(rec.textLayer, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        range.selectNodeContents(node);
        const bounds = range.getBoundingClientRect();
        const near = boxes.filter(box => box.left < bounds.right && bounds.left < box.right &&
          box.top < bounds.bottom && bounds.top < box.bottom);
        if (!near.length) continue;
        let from = -1, to = 0;
        for (let index = 0; index < node.length;) {
          const end = index + (node.data.codePointAt(index)! > 0xffff ? 2 : 1);
          range.setStart(node, index);
          range.setEnd(node, end);
          const box = range.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          if (box.width > 0 && box.height > 0 && near.some(parent =>
            x >= parent.left && x <= parent.right && y >= parent.top && y <= parent.bottom)) {
            if (from < 0) from = index;
            to = end;
          }
          index = end;
        }
        if (from < 0) continue;
        const start = text.length;
        text += node.data.slice(from, to);
        segments.push({ node, from, start, end: text.length });
      }
    }
    const aligned = alignClozeText(text, ann.text);
    if (!aligned) return;
    return (start, end) => {
      let first = start, last = end - 1;
      while (first <= last && aligned.toDom[first] === undefined) first++;
      while (last >= first && aligned.toDom[last] === undefined) last--;
      if (first > last) return [];
      const left = aligned.toDom[first], right = aligned.toDom[last] + 1;
      return segments.flatMap(segment => {
        const from = Math.max(left, segment.start), to = Math.min(right, segment.end);
        if (from >= to || !segment.node.isConnected) return [];
        const range = document.createRange();
        range.setStart(segment.node, segment.from + from - segment.start);
        range.setEnd(segment.node, segment.from + to - segment.start);
        return [range];
      });
    };
  }

  protected beginClozeRangeEdit(ann: Annotation, selectId?: string): void {
    const stored = this.editableSelectionAnnotation(ann.id);
    if (!stored || !["highlight", "underline", "strike", "note"].includes(stored.type)) return;
    const project = this.clozeTextProjection(stored);
    if (!project) { new Notice("原文未能精确定位，无法调整挖空。"); return; }
    this.mountClozeRangeEdit(stored, project, id => [...this.getScrollContainer()
      .querySelectorAll<HTMLElement>(".ms-ann-cloze-sub")].filter(mark => mark.dataset.clozeId === id), selectId);
  }

  protected projectNestedClozeRange(ann: Annotation, start: number, end: number): Partial<NonNullable<Annotation["clozeSpans"]>[number]> | null {
    const ranges = this.clozeTextProjection(ann)?.(start, end) ?? [];
    const parts = new Map<number, PdfRect[]>();
    for (const range of ranges) {
      const target = this.resolveSelection(range);
      if (target?.kind !== "pdf") continue;
      for (const part of target.pdfGeometry ?? []) parts.set(part.page, [...(parts.get(part.page) ?? []), ...part.rects]);
    }
    const pdfGeometry = [...parts].map(([page, rects]) => ({ page, rects: uniquePdfRects(rects) }));
    if (!pdfGeometry.length) return null;
    const [{ page, rects }] = pdfGeometry;
    const anchor = { ...ann, page, rects, pdfGeometry, pdfCoordinateSpace: "pdf" as const };
    this.prepareAnnotation(anchor);
    return { page, rects, pdfGeometry, pdfReferencePages: anchor.pdfReferencePages };
  }

  private matchRepeatedCloze(text: string, needle: string, indices: number[], parent: TextBox[], selected: TextBox[],
    { prefix, suffix }: { prefix: string; suffix: string }): number {
    const target = [...selected].sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left);
    const halfway = target.reduce((total, box) => total + box.width, 0) / 2;
    let cursor = 0;
    const middle = target.find(box => (cursor += box.width) >= halfway)!;
    const centerX = middle.left + halfway - (cursor - middle.width);
    const ratio = textBoxProgress(parent, { ...middle, left: centerX, width: 0 });
    const candidates = indices.map(start => {
      const end = start + needle.length;
      let score = 0;
      for (let n = 1; n <= prefix.length && prefix[prefix.length - n] === text[start - n]; n++) score++;
      for (let n = 0; n < suffix.length && suffix[n] === text[end + n]; n++) score++;
      return { start, score, distance: Math.abs((start + needle.length / 2) / text.length - ratio) };
    });
    candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
    return candidates[0].start;
  }

  protected commitAnnotation(target: SelTarget, type: AnnotationType, color: string, text: string, options?: CommitAnnotationOptions): void {
    if (!this.docPath || target.kind !== "pdf" || this.tryNestedTextCloze(target, type, text, options)) return;
    const ann: Annotation = {
      id: uid("ann"),
      docPath: this.docPath,
      docKind: "pdf",
      page: target.pageNum,
      type,
      rects: target.rects,
      pdfGeometry: target.pdfGeometry,
      pdfCoordinateSpace: target.pdfCoordinateSpace,
      text,
      color,
      createdAt: todayStr(),
    };
    if (type === "note") ann.noteText = "";
    this.pushAnnotation(ann, options);
    if (options?.showPopup !== false) this.showExcerptMenu(ann);
  }

  protected resolveVoiceTarget(e: MouseEvent): VoiceTarget | null {
    let node: Node | null = e.target as Node;
    let pageEl: HTMLElement | null = null;
    while (node && node !== document.body) {
      if (node instanceof HTMLElement && node.classList.contains("ms-page")) {
        pageEl = node;
        break;
      }
      node = node.parentElement;
    }
    if (!pageEl) return null;
    const pageNum = Number(pageEl.dataset.page);
    const r = pageEl.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    return { ...this.reader.projectAnnotationPoint(pageNum, { x, y }, true), page: pageNum };
  }

  protected async commitVoice(blob: Blob, target: VoiceTarget): Promise<void> {
    if (!this.docPath) return;
    const docPath = this.docPath, documentNotebookId = this.getDocumentNotebookId();
    const path = await saveVoiceBlob(this.plugin.app, docPath, blob);
    if (this.docPath !== docPath) return;
    const ann: Annotation = {
      id: uid("ann"),
      docPath,
      documentNotebookId,
      docKind: "pdf",
      page: target.page ?? 1,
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

  // ===== 手写批注（仅平板） =====
  protected setupPen(): void {
    for (const num of this.reader.getPageNumbers()) this.setupPenForPage(num);
  }

  private setupPenForPage(num: number): void {
    if (this.penControllers.has(num)) return;
    const rec = this.reader.getPageRecord(num);
    if (!rec?.viewport || !rec.canvas.width) return;
    const layerId = this.getInkLayers().active, notebookId = this.getDocumentNotebookId(), crop = this.reader.getPageCrop(), rotation = this.reader.getPdfPageRotation(num);
    let source: HandwritingSource | undefined;
    const pc = new PenController(rec.wrapper, {
      getColor: () => this.getHandwritingPreset().color,
      getWidth: () => handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      getOpacity: () => this.getHandwritingPreset().opacity,
      isVanishPen: () => this.isVanishPen(),
      onBegin: () => { source = handwritingSource(this.plugin.store.documents ?? [], this.docPath, num); },
      onActionBegin: () => this.ensurePenRevision(),
      onInputActivity: change => this.plugin.store.noteInputActivity?.(change),
      onCommit: (strokes, brush, width, opacity) => this.createPenAnnotation(num, strokes, layerId, notebookId, brush, width, opacity, undefined, source),
      onPaste: (entries) => this.pastePenAnnotations(num, entries, layerId, notebookId, source),
      onExcerpt: (selection, bounds, image) => {
        const rec = this.reader.getPageRecord(num);
        const wr = rec?.wrapper.getBoundingClientRect();
        let next = bounds;
        if (selection.length && wr && wr.width > 0 && wr.height > 0) {
          const w = bounds.width * wr.width, h = bounds.height * wr.height;
          if (h === 0 && w >= REGION_MIN_SIZE_PX) {
            const pad = Math.min(1, 16 / wr.height);
            next = { ...bounds, y: Math.max(0, bounds.y - pad / 2), height: pad };
          } else if (w === 0 && h >= REGION_MIN_SIZE_PX) {
            const pad = Math.min(1, 16 / wr.width);
            next = { ...bounds, x: Math.max(0, bounds.x - pad / 2), width: pad };
          }
        }
        this.excerptLassoSelection(num, next, image);
      },
      onEmptyLassoExcerpt: (bounds, polygon) => this.excerptLassoSelection(num, bounds, undefined, polygon),
      onUnbind: (ids) => this.unbindInkAnnotations(ids),
      onSelectionChange: (hasSelection) => {
        if (hasSelection) {
          this.selectedPenPage = num;
          for (const [page, other] of this.penControllers) {
            if (page !== num) other.clearSelection();
          }
        } else if (this.selectedPenPage === num) {
          this.selectedPenPage = undefined;
        }
      },
      getInk: () => this.getPenRecords(num, layerId).map(record => ({ ...record, strokes: this.reader.projectAnnotationInk(num, record.strokes) })),
      onChange: (changes) => this.commitPenChanges(changes, { project: strokes => this.reader.projectAnnotationInk(num, strokes), unproject: strokes => this.reader.projectAnnotationInk(num, strokes, true) }),
      onUndo: () => this.penTool === "select" ? this.undoLastEdit() : this.undoPenChange(),
      onRedo: () => this.penTool === "select" ? this.redoLastEdit() : this.redoPenChange(),
    });
    this.watchPenGestures(rec.wrapper.querySelector<SVGSVGElement>(":scope > .ms-pen-overlay")!);
    pc.color = this.color;
    pc.setTool(this.penTool);
    pc.setActive(true);
    this.penControllers.set(num, pc);
  }

  refreshPenSelection(pageNum: number): void {
    if (this.selectedPenPage !== pageNum) return;
    const pen = this.penControllers.get(pageNum);
    if (pen?.isActive) pen.refreshSelection();
  }

  protected clearPenSelections(): void {
    for (const pc of this.penControllers.values()) pc.clearSelection();
  }
  protected teardownPen(): void {
    for (const pc of this.penControllers.values()) {
      pc.setActive(false);
      pc.destroy();
    }
    this.penControllers.clear();
  }

  private createPenAnnotation(pageNum: number, strokes: Stroke[][], layerId = this.getInkLayers().active, documentNotebookId = this.getDocumentNotebookId(), inkBrush: "pen" | "highlight" = "pen", inkWidth?: number, inkOpacity?: number, inkPreset?: HandwritingPresetId, source = handwritingSource(this.plugin.store.documents ?? [], this.docPath, pageNum), hostAnnotationId?: string): void {
    if (!this.docPath) return;
    const resolvedHostId = hostAnnotationId ?? this.findHostOverlayForStrokes(pageNum, strokes, layerId, documentNotebookId)?.id;
    const ann: Annotation = {
      id: uid("ann"),
      docPath: this.docPath,
      docKind: "pdf",
      page: pageNum,
      type: "pen",
      rects: [],
      text: "",
      color: this.getHandwritingPreset().color,
      strokes: measurePenCommit("projectMs", () => this.reader.projectAnnotationInk(pageNum, strokes, true)),
      inkBrush,
      inkRecallPurpose: inkBrush==="highlight" ? this.getHandwritingPreset().recallPurpose??"mask" : undefined,
      inkWidth: inkWidth ?? handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      inkOpacity: inkOpacity ?? this.getHandwritingPreset().opacity,
      inkPreset: inkPreset ?? this.getActiveHandwritingPreset(),
      inkLayerId: layerId,
      ...(resolvedHostId ? { hostAnnotationId: resolvedHostId } : {}),
      documentNotebookId,
      ...source,
      createdAt: todayStr(),
    };
    this.pushAnnotation(ann);
  }
  private pastePenAnnotations(pageNum: number, entries: { strokes: Stroke[][]; brush: "pen" | "highlight"; color?: string; width?: number; opacity?: number }[], layerId: string, documentNotebookId: string, source?: HandwritingSource): void {
    if (!this.docPath || !entries.length) return;
    const resolvedSource = source ?? handwritingSource(this.plugin.store.documents ?? [], this.docPath, pageNum);
    const annotations: Annotation[] = entries.map(entry => ({
      id: uid("ann"),
      docPath: this.docPath!,
      docKind: "pdf",
      page: pageNum,
      type: "pen",
      rects: [],
      text: "",
      color: entry.color ?? this.getHandwritingPreset().color,
      strokes: this.reader.projectAnnotationInk(pageNum, entry.strokes, true),
      inkBrush: entry.brush,
      inkRecallPurpose: entry.brush === "highlight" ? this.getHandwritingPreset().recallPurpose ?? "mask" : undefined,
      inkWidth: entry.width ?? handwritingPresetWidth(this.getHandwritingPreset(), "document"),
      inkOpacity: entry.opacity ?? (entry.brush === "highlight" ? 0.32 : 1),
      inkLayerId: layerId,
      documentNotebookId,
      ...resolvedSource,
      createdAt: todayStr(),
    }));
    this.pushPastedPenAnnotations(annotations);
  }
  private excerptLassoSelection(pageNum: number, bounds: { x: number; y: number; width: number; height: number },
    fallbackImage?: string, polygon?: PointerPoint[]): void {
    if (!this.docPath) return;
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec?.viewport) return;
    if (!fallbackImage && rec.renderedScale !== this.reader.getScale()) {
      new Notice("页面正在缩放，请缩放完成后重新圈选");
      return;
    }
    const wrapperRect = rec.wrapper.getBoundingClientRect();
    const canvasRect = rec.canvas.getBoundingClientRect();
    const rawWidth = bounds.width * wrapperRect.width;
    const rawHeight = bounds.height * wrapperRect.height;
    if (!isValidRegionSize(rawWidth, rawHeight, REGION_MIN_SIZE_PX)) return;
    const client = {
      left: wrapperRect.left + bounds.x * wrapperRect.width,
      top: wrapperRect.top + bounds.y * wrapperRect.height,
      right: wrapperRect.left + (bounds.x + bounds.width) * wrapperRect.width,
      bottom: wrapperRect.top + (bounds.y + bounds.height) * wrapperRect.height,
      width: rawWidth,
      height: rawHeight,
    };
    if (polygon && this.plugin.store.settings.nestedRegionOcclusion !== false && !this.getContinuousExcerpt().active &&
        this.addNestedRegionMask(pageNum, canvasRect, client, polygon.map(point => ({
          x: wrapperRect.left + point.x * wrapperRect.width, y: wrapperRect.top + point.y * wrapperRect.height,
        })))) return;
    const pdfRect = clientRectToPdfRect(client, canvasRect, rec.viewport) ?? { x: bounds.x, y: bounds.y, w: Math.max(0.01, bounds.width), h: Math.max(0.01, bounds.height) };
    const ix1 = Math.max(client.left, canvasRect.left), iy1 = Math.max(client.top, canvasRect.top);
    const ix2 = Math.min(client.right, canvasRect.right), iy2 = Math.min(client.bottom, canvasRect.bottom);
    const captured = ix2 - ix1 > 0 && iy2 - iy1 > 0
      ? this.captureRegion(pageNum, ix1 - canvasRect.left, iy1 - canvasRect.top, ix2 - ix1, iy2 - iy1)
      : undefined;
    const image = captured || fallbackImage;
    if (!image) return;
    const target: SelTarget = { kind: "pdf", pageNum, rects: [pdfRect], pdfGeometry: [{ page: pageNum, rects: [pdfRect] }], pdfCoordinateSpace: "pdf" };
    this.commitRegion(target, image, "");
  }

  // ===== 套索/区域摘录 =====
  private bindLasso(): void {
    const sc = this.getScrollContainer();
    sc.addEventListener("pointerdown", this.onLassoPointerDown);
  }

  protected canEditRegionSelection(ann: Annotation): boolean {
    return ann.docKind === "pdf" && this.editableSelectionAnnotation(ann.id) === ann;
  }

  protected beginRegionResize(ann: Annotation): void {
    if (!this.canEditRegionSelection(ann)) return;
    const shown = this.mapAnnotationForDisplay(ann);
    const parts = annotationGeometry(shown);
    if (annotationGeometry(ann).reduce((count, part) => count + part.rects.length, 0) !== 1) {
      new Notice("连续合并的多块区域请使用「重新框选」替换");
      return;
    }
    const part = parts.find(item => item.rects.length);
    if (!part) return;
    const page = part.page, rec = this.reader.getPageRecord(page), viewport = rec?.viewport;
    const projected = this.reader.projectRect(page, part.rects[0], shown.pdfCoordinateSpace);
    if (!rec || !viewport || !projected || rec.renderedScale !== this.reader.getScale()) return;
    const canvas = rec.canvas.getBoundingClientRect(), layer = rec.handlesLayer.getBoundingClientRect();
    const left = Math.max(0, projected.left), top = Math.max(0, projected.top);
    const width = Math.min(canvas.width, projected.left + projected.width) - left;
    const height = Math.min(canvas.height, projected.top + projected.height) - top;
    if (!isValidRegionSize(width, height)) { new Notice("当前区域太小，请使用「重新框选」"); return; }
    this.prepareSelectionEdit();
    let box: CssRect = { left, top, width, height };
    const frame = el("div", { "data-region-resize": ann.id, role: "group", "aria-label": "调整区域选区" });
    Object.assign(frame.style, {
      position: "absolute", border: "2px solid var(--interactive-accent, #5b6cff)", boxSizing: "border-box", pointerEvents: "none",
    });
    const controls = el("div");
    Object.assign(controls.style, {
      position: "absolute", right: "0", display: "flex", gap: "4px", padding: "3px", whiteSpace: "nowrap",
      borderRadius: "4px", background: "var(--background-primary, #fff)", pointerEvents: "auto",
    });
    const close = () => this.cancelSelectionEdit();
    for (const text of ["完成", "取消"]) {
      const button = el("button", { type: "button", class: "ms-btn", text });
      button.addEventListener("click", close);
      controls.append(button);
    }
    const paint = (draft: CssRect) => {
      Object.assign(frame.style, {
        left: `${canvas.left - layer.left + draft.left}px`, top: `${canvas.top - layer.top + draft.top}px`,
        width: `${draft.width}px`, height: `${draft.height}px`,
      });
      const below = canvas.height - draft.top - draft.height > 42 || draft.top < 42;
      controls.style.top = below ? "calc(100% + 8px)" : "";
      controls.style.bottom = below ? "" : "calc(100% + 8px)";
    };
    const isCurrent = () => frame.isConnected && viewport === rec.viewport && rec.renderedScale === this.reader.getScale() &&
      Math.abs(rec.canvas.getBoundingClientRect().width - canvas.width) < 1;
    const submit = (draft: CssRect) => {
      if (!isCurrent() || !this.editableSelectionAnnotation(ann.id)) { close(); return; }
      const change = Math.max(Math.abs(draft.left - box.left), Math.abs(draft.top - box.top),
        Math.abs(draft.left + draft.width - box.left - box.width), Math.abs(draft.top + draft.height - box.top - box.height));
      if (change >= 1 && this.applyRegionGeometryUpdate(ann.id, page, draft, "调整区域选区")) box = draft;
      paint(box);
    };
    let drag: { id: number; x: number; y: number } | null = null;
    for (const [direction, x, y, label] of regionHandles) {
      const handle = el("button", {
        type: "button", "data-resize-handle": direction, "aria-label": `调整${label}，使用方向键`,
      });
      Object.assign(handle.style, {
        position: "absolute", left: `${x}%`, top: `${y}%`, width: "12px", height: "12px",
        border: "2px solid #fff", borderRadius: "50%", boxSizing: "border-box", padding: "0", margin: "0",
        minWidth: "0", minHeight: "0", background: "var(--interactive-accent, #5b6cff)", boxShadow: "none",
        transform: "translate(-50%, -50%)", pointerEvents: "auto", touchAction: "none", userSelect: "none",
        cursor: `${direction}-resize`,
      });
      handle.style.setProperty("-webkit-user-select", "none");
      const adjust = (dx: number, dy: number) => resizeRegionBox(box, direction, dx, dy, canvas.width, canvas.height);
      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !event.isPrimary || drag) return;
        event.preventDefault();
        if (!isCurrent()) { close(); return; }
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      });
      handle.addEventListener("pointermove", event => {
        if (drag?.id !== event.pointerId) return;
        if (!isCurrent()) { close(); return; }
        paint(adjust(event.clientX - drag.x, event.clientY - drag.y));
      });
      handle.addEventListener("pointerup", event => {
        if (drag?.id !== event.pointerId) return;
        const draft = adjust(event.clientX - drag.x, event.clientY - drag.y);
        drag = null;
        submit(draft);
      });
      const cancelDrag = (event: PointerEvent) => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        paint(box);
      };
      handle.addEventListener("pointercancel", cancelDrag);
      handle.addEventListener("lostpointercapture", cancelDrag);
      handle.addEventListener("keydown", event => {
        if (drag || !event.key.startsWith("Arrow")) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        submit(adjust(dx, dy));
      });
      frame.append(handle);
    }
    this.resizingRegion = { annId: ann.id, page, cleanup: () => frame.remove() };
    frame.append(controls);
    rec.handlesLayer.append(frame);
    paint(box);
    const card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    if (card && validOcclusions(card).length) this.mountRegionOcclusionEdit(ann, frame);
    if (!this.regionMaskEditor) this.watchPrecisionEdit((target, event) => {
      if (frame.contains(target)) return true;
      const bounds = frame.getBoundingClientRect();
      return event.clientX >= bounds.left && event.clientX <= bounds.right &&
        event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    }, () => frame.remove());
    frame.querySelector("button")?.focus({ preventScroll: true });
  }

  protected beginRegionReselect(ann: Annotation): void {
    if (!this.canEditRegionSelection(ann)) return;
    this.prepareSelectionEdit(true);
    this.reselectingRegion = { annId: ann.id, restoreLasso: this.isLassoMode() };
    this.setLassoCapture(true);
    document.addEventListener("keydown", this.onSelectionEditEscape, true);
    window.addEventListener("blur", this.cancelRegionReselect);
    new Notice("请重新框选区域以替换原摘录；按 Esc 取消");
  }

  private cancelRegionReselect = (): void => {
    const reselect = this.reselectingRegion;
    if (!reselect) return;
    this.reselectingRegion = null;
    this.clearLassoGesture();
    if (!reselect.restoreLasso) this.setLassoCapture(false);
    document.removeEventListener("keydown", this.onSelectionEditEscape, true);
    window.removeEventListener("blur", this.cancelRegionReselect);
  };

  protected cancelSelectionEdit(): void {
    this.clearRegionMaskSelection?.();
    super.cancelSelectionEdit();
    this.cancelRegionReselect();
    this.resizingRegion?.cleanup();
    this.resizingRegion = null;
  }

  private applyRegionGeometryUpdate(annId: string, page: number, box: CssRect, label: string): boolean {
    const ann = this.editableSelectionAnnotation(annId), rec = this.reader.getPageRecord(page);
    if (!ann || !this.canEditRegionSelection(ann) || !rec?.viewport || rec.renderedScale !== this.reader.getScale()) return false;
    const canvas = rec.canvas.getBoundingClientRect();
    const left = canvas.left + box.left, top = canvas.top + box.top;
    const rect = clientRectToPdfRect({ ...box, left, top, right: left + box.width, bottom: top + box.height }, canvas, rec.viewport);
    if (!rect) return false;
    const image = this.captureRegion(page, box.left, box.top, box.width, box.height);
    if (!image) { new Notice("无法截取新区域，请重试"); return false; }
    const card = ann.cardId ? this.plugin.store.getCard(ann.cardId) : undefined;
    let cardPatch = {};
    let changedBounds = false;
    if (card) {
      const shown = this.mapAnnotationForDisplay(ann);
      const first = annotationGeometry(shown).find(part => part.rects.length);
      const oldBox = first?.page === page ? this.reader.projectRect(page, first.rects[0], shown.pdfCoordinateSpace) : null;
      const masks = card.occlusions;
      const remap = masks?.length && oldBox ? remapRegionMasks(masks, oldBox, box) : undefined;
      changedBounds = remap?.changedBounds ?? !!masks?.length;
      const replacesImage = (value?: string) => this.isSameSelectionImage(value, ann.image);
      cardPatch = {
        page,
        image: !card.image || replacesImage(card.image) ? image : card.image,
        images: card.images?.map(value => replacesImage(value) ? image : value),
        sources: card.sources?.map(source => source.anchorAnnId === ann.id && source.docPath === ann.docPath
          ? { ...source, page, image } : source),
        occlusions: masks?.length ? (remap?.occlusions ?? []) : masks,
      };
    }
    const applied = this.commitSelectionEdit(ann, {
      page, rects: [rect], pdfGeometry: [{ page, rects: [rect] }], pdfCoordinateSpace: "pdf", image,
    }, label, cardPatch);
    if (applied) new Notice(changedBounds ? "区域选区已更新；已裁剪/移除超界图片遮盖，可撤销" : "区域选区已更新，可撤销");
    return applied;
  }

  private onLassoPointerDown = (e: PointerEvent): void => {
    if (!this.isLassoMode() || this.cleanupLasso || e.button !== 0 || e.isPrimary === false) return;
    const pageEl = this.findPageEl(e.clientX, e.clientY);
    if (!pageEl) return;
    const overRegion = e.target instanceof Element && !!e.target.closest(".ms-ann-region");
    if (!overRegion) e.preventDefault();
    e.stopPropagation();
    const rect = pageEl.getBoundingClientRect();
    this.lassoStart = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      page: Number(pageEl.dataset.page),
    };
    const startDrag = () => {
      this.lassoActive = true;
      const overlay = el("div", { class: "ms-lasso" });
      overlay.style.left = `${this.lassoStart.x}px`;
      overlay.style.top = `${this.lassoStart.y}px`;
      overlay.style.width = "0px";
      overlay.style.height = "0px";
      pageEl.append(overlay);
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
      this.onLassoPointerMove(ev, pageEl);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      this.cleanupLasso?.();
      this.cleanupLasso = null;
      void this.onLassoPointerUp(ev, pageEl);
    };
    const blur = () => this.cancelRegionGesture();
    this.cleanupLasso = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
    };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) this.cancelRegionGesture(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
  };

  private lassoClientRect(e: PointerEvent, page: DOMRect, canvas: DOMRect) {
    const minX = Math.max(page.left, canvas.left), maxX = Math.min(page.right, canvas.right);
    const minY = Math.max(page.top, canvas.top), maxY = Math.min(page.bottom, canvas.bottom);
    if (minX >= maxX || minY >= maxY) return null;
    const startX = Math.max(minX, Math.min(maxX, page.left + this.lassoStart.x));
    const startY = Math.max(minY, Math.min(maxY, page.top + this.lassoStart.y));
    const x = Math.max(minX, Math.min(maxX, e.clientX));
    const y = Math.max(minY, Math.min(maxY, e.clientY));
    return {
      left: Math.min(startX, x), top: Math.min(startY, y),
      right: Math.max(startX, x), bottom: Math.max(startY, y),
      width: Math.abs(x - startX), height: Math.abs(y - startY),
    };
  }

  private onLassoPointerMove(e: PointerEvent, pageEl: HTMLElement): void {
    if (!this.lassoActive || !this.lassoOverlay) return;
    const rec = this.reader.getPageRecord(this.lassoStart.page);
    if (!rec) return;
    const page = pageEl.getBoundingClientRect();
    const client = this.lassoClientRect(e, page, rec.canvas.getBoundingClientRect());
    if (!client) return;
    this.lassoOverlay.style.left = `${client.left - page.left}px`;
    this.lassoOverlay.style.top = `${client.top - page.top}px`;
    this.lassoOverlay.style.width = `${client.width}px`;
    this.lassoOverlay.style.height = `${client.height}px`;
  }

  private async onLassoPointerUp(e: PointerEvent, pageEl: HTMLElement): Promise<void> {
    if (!this.lassoActive) return;
    const revision = this.documentRevision, regionSession = this.regionSession;
    const docPath = this.docPath;
    this.lassoActive = false;
    const overlay = this.lassoOverlay;
    this.lassoOverlay = null;
    if (overlay) overlay.remove();

    const pageNum = this.lassoStart.page;
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec?.viewport) return;
    const canvas = rec.canvas.getBoundingClientRect();
    const client = this.lassoClientRect(e, pageEl.getBoundingClientRect(), canvas);
    if (!client || !isValidRegionSize(client.width, client.height, LASSO_MIN_SIZE_PX)) return;
    if (rec.renderedScale !== this.reader.getScale()) {
      new Notice("页面正在缩放，请缩放完成后重新框选");
      return;
    }
    if (this.reselectingRegion) {
      const { annId } = this.reselectingRegion;
      this.cancelRegionReselect();
      this.applyRegionGeometryUpdate(annId, pageNum, {
        left: client.left - canvas.left, top: client.top - canvas.top, width: client.width, height: client.height,
      }, "重新框选区域");
      return;
    }
    if (this.plugin.store.settings.nestedRegionOcclusion !== false && !e.shiftKey &&
        !this.getContinuousExcerpt().active && this.addNestedRegionMask(pageNum, canvas, client)) return;
    if(this.plugin.store.settings.excerptAutoExpandRect){
      const spans=[...rec.textLayer.querySelectorAll<HTMLElement>("span:not(.markedContent)")].map(span=>span.getBoundingClientRect()).filter(box=>box.bottom>client.top&&box.top<client.bottom&&box.right>client.left&&box.left<client.right);
      if(spans.length){client.left=Math.max(canvas.left,Math.min(client.left,...spans.map(box=>box.left)));client.right=Math.min(canvas.right,Math.max(client.right,...spans.map(box=>box.right)));client.width=client.right-client.left;}
    }
    const pdfRect = clientRectToPdfRect(client, canvas, rec.viewport);
    if (!pdfRect) return;

    // 截图
    const image = this.captureRegion(pageNum, client.left - canvas.left, client.top - canvas.top, client.width, client.height);

    const target: SelTarget = { kind: "pdf", pageNum, rects: [pdfRect], pdfGeometry: [{ page: pageNum, rects: [pdfRect] }], pdfCoordinateSpace: "pdf" };
    if (revision !== this.documentRevision || regionSession !== this.regionSession || docPath !== this.docPath) return;
    this.commitRegion(target, image, "");
  }

  private addNestedRegionMask(page: number, canvas: DOMRect, client: ClientBox, polygon?: PointerPoint[]): boolean {
    let best: { annId: string; area: number; bounds: Omit<ImageOcclusion, "id"> } | undefined;
    for (const ann of this.getAnnotationsForDisplay()) {
      if (ann.type !== "region" || ann.overlay || this.isNotebookReference(ann) ||
          (ann as LinkedPageAnnotation).referenceSource || !this.isAnnotationVisible(ann)) continue;
      const first = annotationGeometry(ann).find(part => part.rects.length);
      if (first?.page !== page) continue;
      const outer = this.reader.projectRect(page, first.rects[0], ann.pdfCoordinateSpace);
      if (!outer || outer.width <= 0 || outer.height <= 0) continue;
      const area = outer.width * outer.height;
      if (best && area >= best.area) continue;
      const left = canvas.left + outer.left, top = canvas.top + outer.top;
      const x = Math.max(client.left, left), y = Math.max(client.top, top);
      const width = Math.min(client.right, left + outer.width) - x;
      const height = Math.min(client.bottom, top + outer.height) - y;
      if (width <= 0 || height <= 0 || width * height < 0.8 * client.width * client.height) continue;
      const w = width / outer.width, h = height / outer.height;
      // 重画整个区域时保留原有摘录行为，容忍视口投影的像素取整。
      if (w < 0.01 || h < 0.01 || (outer.width - width <= 1 && outer.height - height <= 1)) continue;
      const points = polygon?.map(point => ({
        x: (Math.min(x + width, Math.max(x, point.x)) - left) / outer.width,
        y: (Math.min(y + height, Math.max(y, point.y)) - top) / outer.height,
      }));
      const twiceArea = points?.reduce((sum, point, index) => {
        const next = points[(index + 1) % points.length];
        return sum + point.x * next.y - next.x * point.y;
      }, 0) ?? 0;
      best = { annId: ann.id, area, bounds: { x: (x - left) / outer.width, y: (y - top) / outer.height,
        width: w, height: h, ...(points && points.length >= 3 && Math.abs(twiceArea) > 1e-8 ? { points } : {}) } };
    }
    if (!best) return false;
    const parent = this.cache.find(ann => ann.id === best.annId);
    if (!parent) return false;
    this.addRegionMask(parent, page, best.bounds);
    return true;
  }

  private addRegionMask(parent: Annotation, page: number, bounds: Omit<ImageOcclusion, "id">): string | undefined {
    const store = this.plugin.store;
    try {
      const card = (parent.cardId ? store.getCard(parent.cardId) : undefined) ??
        this.makeCard(parent, "excerpt", true, true, undefined, true)?.card;
      const id = uid("mask");
      if (card) {
        this.editRegionMask(page, card.id, { id, ...bounds }, card.occlusions?.length ?? 0, true);
        return id;
      }
    } catch (error) {
      new Notice(String(error));
    }
  }

  private editRegionMask(page: number, cardId: string, mask: ImageOcclusion, index: number, add: boolean,
    replacement?: ImageOcclusion, owner?: Annotation, label?: string): void {
    const before = add ? undefined : structuredClone(mask);
    const after = replacement ? structuredClone(replacement) : add ? structuredClone(mask) : undefined;
    const signature = (value: ImageOcclusion | undefined) => value && JSON.stringify(regionMaskFields(value));
    if (signature(before) === signature(after)) return;
    const apply = (redo: boolean) => {
      const store = this.plugin.store;
      const card = store.getCard(cardId);
      if (!card || (owner && this.editableSelectionAnnotation(owner.id)?.cardId !== cardId)) return false;
      const masks = [...(card.occlusions ?? [])];
      const currentIndex = masks.findIndex(item => item.id === mask.id);
      const expected = redo ? before : after, next = redo ? after : before;
      // 只替换当前遮盖，保留外部编辑器对其他遮盖的修改。
      if (signature(masks[currentIndex]) !== signature(expected)) return false;
      masks.splice(currentIndex < 0 ? index : currentIndex, currentIndex < 0 ? 0 : 1, ...(next ? [structuredClone(next)] : []));
      store.applyLinkedSilentMutation(() => store.updateCard(cardId, { occlusions: masks }));
      this.renderPage(page);
      this.plugin.refreshSidebar();
      this.plugin.refreshMindmap();
      return true;
    };
    if (!apply(true)) return;
    this.recordDocumentEdit(label ?? (add ? "添加图片遮盖" : "删除图片遮盖"), async redo => {
      if (replacement) this.cancelSelectionEdit();
      if (!apply(redo)) throw new Error("遮盖已在其他位置修改，无法重放编辑。");
    });
    if (!replacement) new Notice(add ? "已为区域摘录添加图片遮盖" : "已删除图片遮盖，可撤销");
  }

  private resetRegionMaskClick = (): void => { this.suppressRegionMaskClick = false; };

  private onRegionMaskClickCapture = (event: MouseEvent): void => {
    if (!this.suppressRegionMaskClick || event.detail === 0) return;
    this.resetRegionMaskClick();
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private bindRegionMaskDrag(handle: HTMLElement, region: () => HTMLElement | undefined, read: () => ImageOcclusion | undefined,
    paint: (draft: ImageOcclusion) => void, submit: (start: ImageOcclusion, draft: ImageOcclusion) => void,
    direction = "", select?: () => void): void {
    let drag: { id: number; x: number; y: number; width: number; height: number; start: ImageOcclusion; moved: boolean } | undefined;
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.isPrimary === false || drag || !this.canPassTextMarks()) return;
      const start = read(), bounds = region()?.getBoundingClientRect();
      if (!start || !bounds?.width || !bounds.height) return;
      event.preventDefault();
      event.stopPropagation();
      select?.();
      if (direction) handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
        width: bounds.width, height: bounds.height, start: structuredClone(start), moved: false };
    });
    const move = (event: PointerEvent): ImageOcclusion | undefined => {
      if (drag?.id !== event.pointerId || !this.canPassTextMarks()) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < (direction ? 1 : TEXT_MARK_DRAG_PX)) return;
      drag.moved = true;
      const draft = moveRegionMask(drag.start, dx / drag.width, dy / drag.height, direction);
      paint(draft);
      return draft;
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", event => {
      if (drag?.id !== event.pointerId) return;
      const { start } = drag;
      const draft = move(event);
      const moved = drag.moved;
      drag = undefined;
      if (!moved) return;
      this.suppressRegionMaskClick = true;
      paint(start);
      if (draft && handle.isConnected) submit(start, draft);
    });
    const cancel = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      paint(drag.start);
      drag = undefined;
    };
    handle.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
  }

  private appendRegionMasks(region: HTMLElement, ann: Annotation, page: number, card: Card): void {
    const editable = !this.isNotebookReference(ann) && !(ann as LinkedPageAnnotation).referenceSource;
    for (const mask of validOcclusions(card)) {
      const label = "选中图片遮盖后按 Delete 删除" + (mask.label ? `：${mask.label}` : "");
      const shape = el(editable ? "button" : "span", { class: "ms-region-occlusion", "data-mask-id": mask.id });
      Object.assign(shape.style, {
        position: "absolute", background: OCCLUSION_EDIT_FILL, border: OCCLUSION_EDIT_BORDER, borderRadius: "2px",
        boxSizing: "border-box", minWidth: "0", minHeight: "0", padding: "0", margin: "0",
        boxShadow: "none", pointerEvents: editable ? "auto" : "none", cursor: editable ? "crosshair" : "",
        touchAction: editable ? "none" : "", userSelect: "none", WebkitUserSelect: "none",
      });
      positionRegionMask(shape, mask);
      if (mask.points) {
        const points = mask.points.map(point => `${(point.x - mask.x) / mask.width * 100}% ${(point.y - mask.y) / mask.height * 100}%`);
        shape.style.clipPath = `polygon(${points.join(",")})`;
      }
      if (shape instanceof HTMLButtonElement) {
        shape.type = "button";
        shape.title = label;
        shape.setAttribute("aria-label", label);
        const current = () => {
          const owner = this.editableSelectionAnnotation(ann.id);
          return owner?.cardId === card.id && this.isAnnotationVisible(owner) ? owner : undefined;
        };
        const read = () => current() && this.plugin.store.getCard(card.id)?.occlusions?.find(item => item.id === mask.id);
        this.bindRegionMaskDrag(shape, () => region, read, draft => {
          positionRegionMask(shape, draft);
          if (this.regionMaskEditor?.annId === ann.id) this.regionMaskEditor.preview(draft);
        }, (start, draft) => {
          const owner = current();
          if (owner) this.editRegionMask(page, card.id, start, 0, false, draft, owner, "调整图片遮盖位置");
        },
        "", () => { if (this.regionMaskEditor?.annId === ann.id) this.regionMaskEditor.select(mask.id); });
        shape.addEventListener("dragstart", event => { event.preventDefault(); event.stopPropagation(); });
        shape.setAttribute("aria-pressed", "false");
        shape.addEventListener("click", event => {
          if (this.isRecallActive()) return;
          event.stopPropagation();
          if (!this.canPassTextMarks() || !current()) return;
          this.selectRegionMask(shape);
          if (this.regionMaskEditor?.annId === ann.id) this.regionMaskEditor.select(mask.id);
        });
        shape.addEventListener("keydown", event => {
          if (event.key === "Escape" && shape.dataset.maskSelected) {
            event.preventDefault();
            event.stopPropagation();
            this.clearRegionMaskSelection?.();
          } else if (shape.dataset.maskSelected && current()) this.deleteRegionMaskOnKey(event, page, card.id, mask.id);
        });
      }
      region.append(shape);
    }
  }

  private selectRegionMask(shape: HTMLButtonElement): void {
    this.removePop();
    this.clearRegionMaskSelection?.();
    const scope = new AbortController();
    const options = { signal: scope.signal };
    this.clearRegionMaskSelection = () => {
      scope.abort();
      delete shape.dataset.maskSelected;
      shape.setAttribute("aria-pressed", "false");
      shape.style.outline = "";
      this.clearRegionMaskSelection = undefined;
    };
    const clear = this.clearRegionMaskSelection;
    shape.dataset.maskSelected = "true";
    shape.setAttribute("aria-pressed", "true");
    shape.style.outline = "2px solid #d97706";
    shape.focus({ preventScroll: true });
    shape.addEventListener("blur", clear, options);
    window.addEventListener("blur", clear, options);
    document.addEventListener("pointerdown", event => {
      if (event.target !== shape) clear();
    }, { ...options, capture: true });
  }

  private deleteRegionMaskOnKey(event: KeyboardEvent, page: number, cardId: string, maskId: string): void {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
        (event.key !== "Delete" && event.key !== "Backspace") || !this.canPassTextMarks() ||
        readerInputBlocked(this.getScrollContainer().ownerDocument, event.target)) return;
    const masks = this.plugin.store.getCard(cardId)?.occlusions ?? [];
    const index = masks.findIndex(mask => mask.id === maskId);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.clearRegionMaskSelection?.();
    this.getScrollContainer().focus({ preventScroll: true });
    try { this.editRegionMask(page, cardId, masks[index], index, false); }
    catch (error) { new Notice(String(error)); }
  }

  protected beginRegionOcclusionEdit(ann: Annotation): void {
    this.mountRegionOcclusionEdit(ann);
  }

  private mountRegionOcclusionEdit(ann: Annotation, resizeFrame?: HTMLElement): void {
    const owner = this.editableSelectionAnnotation(ann.id);
    const shown = owner && this.mapAnnotationForDisplay(owner);
    const first = shown && annotationGeometry(shown).find(part => part.rects.length);
    const rec = first && this.reader.getPageRecord(first.page);
    if (!owner || !first || !rec || this.isRecallActive()) return;
    const page = first.page;
    const region = () => this.elMap.get(page)?.get(owner.id)?.els
      .find(node => node.matches(".ms-ann-region") && node.isConnected);
    if (!region()) return;
    if (!resizeFrame) this.prepareSelectionEdit();
    const frameAttr = resizeFrame ? "data-region-occlusion-companion" : "data-region-occlusion-edit";
    const frame = el("div", { [frameAttr]: owner.id, role: "group", "aria-label": "调整区域内图片遮盖" });
    const controls = el("div");
    const selectionFrames = el("div");
    Object.assign(frame.style, { position: "absolute", pointerEvents: "none" });
    Object.assign(controls.style, {
      position: "absolute", right: "0", display: "flex", gap: "4px", padding: "3px",
      whiteSpace: "nowrap", pointerEvents: "auto", zIndex: "3", borderRadius: "6px",
      background: "var(--background-primary, #fff)", boxShadow: "0 1px 6px #0003",
    });
    frame.append(selectionFrames);
    if (!resizeFrame) frame.append(controls);
    rec.handlesLayer.append(frame);
    const button = (text: string, action: () => void) => {
      const control = el("button", { type: "button", text, class: "ms-btn" }) as HTMLButtonElement;
      control.addEventListener("click", action);
      controls.append(control);
      return control;
    };
    const close = () => this.cancelSelectionEdit();
    let selected: string | undefined;
    let draw: HTMLElement | undefined;
    const frames = new Map<string, HTMLElement>();
    const select = (id: string) => {
      selected = id;
      for (const [maskId, box] of frames) box.style.borderStyle = maskId === id ? "solid" : "dashed";
      remove.disabled = !frames.has(id);
    };
    const card = () => owner.cardId ? this.plugin.store.getCard(owner.cardId) : undefined;
    const remove = button("删除选中遮盖", () => {
      const live = card(), index = live?.occlusions?.findIndex(item => item.id === selected) ?? -1;
      if (live && index >= 0) this.editRegionMask(page, live.id, live.occlusions![index], index, false);
    });
    const startDraw = button("框内新增遮盖", () => {
      if (draw) { draw.remove(); draw = undefined; startDraw.setAttribute("aria-pressed", "false"); return; }
      const surface = el("div", { "data-region-mask-create": "" });
      Object.assign(surface.style, { position: "absolute", inset: "0", pointerEvents: "auto", cursor: "crosshair",
        touchAction: "none", background: "rgba(255, 213, 79, 0.08)", zIndex: "2" });
      const preview = el("div");
      Object.assign(preview.style, { position: "absolute", pointerEvents: "none", background: OCCLUSION_EDIT_FILL,
        border: OCCLUSION_EDIT_BORDER, boxSizing: "border-box" });
      let origin: { id: number; x: number; y: number } | undefined;
      const point = (event: PointerEvent) => {
        const rect = surface.getBoundingClientRect();
        return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
          y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) };
      };
      const bounds = (event: PointerEvent) => {
        const start = origin!, end = point(event);
        return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
          width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
      };
      surface.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.isPrimary === false || origin) return;
        event.preventDefault();
        origin = { id: event.pointerId, ...point(event) };
        surface.setPointerCapture(event.pointerId);
        positionRegionMask(preview, { id: "", ...bounds(event) });
        surface.append(preview);
      });
      surface.addEventListener("pointermove", event => {
        if (origin?.id === event.pointerId) positionRegionMask(preview, { id: "", ...bounds(event) });
      });
      surface.addEventListener("pointerup", event => {
        if (origin?.id !== event.pointerId) return;
        const box = bounds(event);
        origin = undefined;
        preview.remove();
        if (box.width < 0.01 || box.height < 0.01) return;
        this.suppressRegionMaskClick = true;
        surface.remove();
        draw = undefined;
        startDraw.setAttribute("aria-pressed", "false");
        const id = this.addRegionMask(owner, page, box);
        if (id) select(id);
      });
      const cancel = (event: PointerEvent) => {
        if (origin?.id === event.pointerId) { origin = undefined; preview.remove(); }
      };
      surface.addEventListener("pointercancel", cancel);
      surface.addEventListener("lostpointercapture", cancel);
      draw = surface;
      startDraw.setAttribute("aria-pressed", "true");
      frame.append(surface);
    });
    startDraw.setAttribute("aria-pressed", "false");
    button("完成", close);
    let fingerprint = "";
    const refresh = () => {
      const parent = region();
      if (!parent || !frame.isConnected || this.editableSelectionAnnotation(owner.id) !== owner) { close(); return; }
      const live = card();
      const masks = live ? validOcclusions(live) : [];
      const next = JSON.stringify([parent.style.left, parent.style.top, parent.style.width, parent.style.height, masks.map(regionMaskFields)]);
      if (fingerprint === next) return;
      fingerprint = next;
      Object.assign(frame.style, { left: parent.style.left, top: parent.style.top, width: parent.style.width, height: parent.style.height });
      const below = rec.handlesLayer.clientHeight - parent.offsetTop - parent.offsetHeight > 42 || parent.offsetTop < 42;
      controls.style.top = below ? "calc(100% + 8px)" : "";
      controls.style.bottom = below ? "" : "calc(100% + 8px)";
      const focus = document.activeElement instanceof HTMLElement && selectionFrames.contains(document.activeElement)
        ? document.activeElement.dataset : undefined;
      selectionFrames.replaceChildren();
      frames.clear();
      for (const mask of masks) {
        const box = el("div", { "data-occlusion-mask-frame": mask.id });
        Object.assign(box.style, { position: "absolute", boxSizing: "border-box", border: "1.5px dashed #d97706" });
        positionRegionMask(box, mask);
        frames.set(mask.id, box);
        selectionFrames.append(box);
        const read = () => card()?.occlusions?.find(item => item.id === mask.id);
        const submit = (start: ImageOcclusion, draft: ImageOcclusion) => {
          if (live) this.editRegionMask(page, live.id, start, 0, false, draft, owner, "调整图片遮盖大小");
        };
        const paint = (draft: ImageOcclusion) => {
          positionRegionMask(box, draft);
          const shape = [...(region()?.querySelectorAll<HTMLElement>(".ms-region-occlusion") ?? [])]
            .find(node => node.dataset.maskId === mask.id);
          if (shape) positionRegionMask(shape, draft);
        };
        for (const [direction, x, y, label] of regionHandles) {
          const handle = el("button", { type: "button", "data-occlusion-resize-handle": direction,
            "data-occlusion-mask-id": mask.id, "aria-label": `调整遮盖${label}，可用方向键` });
          Object.assign(handle.style, {
            position: "absolute", left: `${x}%`, top: `${y}%`, width: "11px", height: "11px",
            minWidth: "0", minHeight: "0", margin: "0", padding: "0", border: "2px solid #fff",
            background: "#d97706", borderRadius: "50%", transform: "translate(-50%,-50%)",
            pointerEvents: "auto", touchAction: "none", userSelect: "none", WebkitUserSelect: "none", cursor: `${direction}-resize`,
          });
          handle.addEventListener("focus", () => select(mask.id));
          this.bindRegionMaskDrag(handle, region, read, paint, submit, direction, () => select(mask.id));
          handle.addEventListener("keydown", event => {
            if (live) this.deleteRegionMaskOnKey(event, page, live.id, mask.id);
            const step = event.shiftKey ? 10 : 1;
            const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
            const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
            const start = read(), bounds = region()?.getBoundingClientRect();
            if ((!dx && !dy) || !start || !bounds?.width || !bounds.height) return;
            event.preventDefault();
            event.stopPropagation();
            submit(start, moveRegionMask(start, dx / bounds.width, dy / bounds.height, direction));
          });
          box.append(handle);
          if (focus?.occlusionMaskId === mask.id && focus.occlusionResizeHandle === direction) handle.focus({ preventScroll: true });
        }
      }
      select(selected && frames.has(selected) ? selected : frames.keys().next().value ?? "");
    };
    this.regionMaskEditor = { annId: owner.id, page, refresh, select,
      preview: mask => { const box = frames.get(mask.id); if (box) positionRegionMask(box, mask); } };
    this.watchPrecisionEdit(target => frame.contains(target) || !!resizeFrame?.contains(target) || !!region()?.contains(target), () => {
      this.regionMaskEditor = undefined;
      frame.remove();
    });
    refresh();
  }

  private regionMaskSignature(cardId: string): string {
    return JSON.stringify(this.plugin.store.getCard(cardId)?.occlusions?.map(regionMaskFields) ?? []);
  }

  private refreshRegionMasks(): void {
    const revision = this.plugin.store.cardsRevision;
    if (!this.docPath || revision === this.regionMaskCardsRevision) return;
    this.regionMaskCardsRevision = revision;
    const changedPages = new Set<number>();
    for (const [page, entries] of this.elMap) for (const entry of entries.values()) {
      if (entry.regionMasks && this.regionMaskSignature(entry.regionMasks.cardId) !== entry.regionMasks.signature) {
        changedPages.add(page);
      }
    }
    for (const page of changedPages) this.renderPage(page);
  }

  protected async correctSelectionText(target:SelTarget,text:string):Promise<string> {
    if(target.kind!=="pdf"||this.plugin.store.settings.appleOcrEngine===false)return text;
    const revision=this.documentRevision,path=this.docPath;const current=()=>revision===this.documentRevision&&path===this.docPath;
    const parts=target.pdfGeometry??[{page:target.pageNum,rects:target.rects}],corrected:string[]=[];
    for(const part of parts)for(const rect of part.rects){
      const box=this.reader.projectRect(part.page,rect,"pdf");if(!box)return text;
      const image=this.captureRegion(part.page,box.left,box.top,box.width,box.height);if(!image)return text;
      const line=mergeOcrWords(await recognizeImage(this.plugin.app,image,true,current));if(!current()||!line.trim())return text;corrected.push(line);
    }
    return corrected.join("\n")||text;
  }
  private findPageEl(clientX: number, clientY: number): HTMLElement | null {
    const sc = this.getScrollContainer();
    const pages = sc.querySelectorAll<HTMLElement>(".ms-page");
    for (const p of Array.from(pages)) {
      const r = p.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return p;
    }
    return null;
  }

  private captureRegion(pageNum: number, left: number, top: number, width: number, height: number): string | undefined {
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec) return undefined;
    const source = rec.canvas;
    // rec.canvas 是设备像素（viewport.width * dpr），而 left/top/width/height 是 CSS 像素，
    // 必须按 dpr 换算采样坐标，否则只会截到左上角 1/dpr 大小的错误区域（看着像“看不到全景”）。
    const dprX = source.width / Math.max(1, rec.canvas.clientWidth);
    const dprY = source.height / Math.max(1, rec.canvas.clientHeight);
    const tmp = document.createElement("canvas");
    tmp.width = Math.max(1, Math.floor(width * dprX));
    tmp.height = Math.max(1, Math.floor(height * dprY));
    const ctx = tmp.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(
      source,
      left * dprX,
      top * dprY,
      width * dprX,
      height * dprY,
      0,
      0,
      tmp.width,
      tmp.height
    );
    const raster = this.inkRasters.get(pageNum)?.canvas;
    if (raster?.width && raster.height && rec.annLayer.clientWidth && rec.annLayer.clientHeight) {
      const layerBounds = rec.annLayer.getBoundingClientRect(), sourceBounds = source.getBoundingClientRect();
      const rasterX = raster.width / rec.annLayer.clientWidth, rasterY = raster.height / rec.annLayer.clientHeight;
      ctx.drawImage(raster, (sourceBounds.left + left - layerBounds.left) * rasterX, (sourceBounds.top + top - layerBounds.top) * rasterY,
        width * rasterX, height * rasterY, 0, 0, tmp.width, tmp.height);
    }
    try {
      return tmp.toDataURL("image/jpeg", 0.85);
    } catch {
      return undefined;
    }
  }

  // ===== 渲染（增量，带 elMap） =====
  private groupDisplayAnnotations(onlyPage?: number): { pages: Map<number, Annotation[]>; margins: Map<number, MarginAnnotation[]> } {
    const pages = new Map<number, Annotation[]>(), margins = new Map<number, MarginAnnotation[]>();
    let number = 0;
    for (const ann of this.getAnnotationsForDisplay()) {
      const margin = ann.type !== "pen" && ann.type !== "voice" && !ann.overlay;
      if (margin) number++;
      if (ann.type === "pen" && !this.isInkVisible(ann)) continue;
      for (const { page, rects } of annotationGeometry(ann)) {
        if (onlyPage !== undefined && onlyPage !== page) continue;
        const annotations = pages.get(page);
        if (annotations) annotations.push(ann);
        else pages.set(page, [ann]);
        if (margin && rects[0]) {
          const entry = { ann, number, rect: rects[0] };
          const notes = margins.get(page);
          if (notes) notes.push(entry);
          else margins.set(page, [entry]);
        }
      }
    }
    return { pages, margins };
  }

  protected onReadingPreferencesChanged(): void {
    const { margins } = this.groupDisplayAnnotations();
    for (const page of new Set([...margins.keys(), ...this.marginNotes.keys()])) this.renderMarginNotes(page, margins.get(page) ?? []);
  }

  private renderMarginNotes(pageNum: number, pageAnns: MarginAnnotation[]): void {
    const rec = this.reader.getPageRecord(pageNum);
    // 保存阅读状态会同步通知此处。旧位图仍在屏时保留已对齐的页边批注。
    if (!rec || rec.renderedScale !== this.reader.getScale()) return;
    const store = this.plugin.store, settings = store.settings;
    const numbers = !settings.hideMarginNumbers;
    const footnotes = settings.showFootnotesLinksOnMargin && this.reader.getMarginCommentArea();
    const entries = (numbers || footnotes ? pageAnns : []).flatMap(({ ann, number, rect }) => {
      const box = this.reader.projectRect(pageNum, rect, ann.pdfCoordinateSpace);
      if (!box) return [];
      const card = footnotes && ann.cardId ? store.getCard(ann.cardId) : undefined;
      const note = footnotes ? [ann.noteText, card?.back].filter(Boolean).join("\n") : "";
      const linkIds = card?.links ?? [];
      const links = linkIds.flatMap(id => {
        const target = store.getCard(id);
        return target ? [{ id, label: target.title || target.front.slice(0, 60) }] : [];
      });
      return [{ id: ann.id, number, top: box.top, note, linkCount: linkIds.length, links }];
    });
    const signature = JSON.stringify([numbers, footnotes, entries]);
    const previous = this.marginNotes.get(pageNum);
    if (previous?.signature === signature && previous.layer.parentElement === rec.wrapper) return;
    const layer = el("div", { class: "ms-margin-notes" });
    let bottom = 0;
    for (const { id, number, top, note, links, linkCount } of entries) {
      if (numbers) {
        const button = el("button", { class: "ms-margin-number", "aria-label": `页边编号 ${number}`, text: String(number) });
        button.style.top = `${top}px`;
        button.addEventListener("click", event => {
          const ann = this.getAnnotationsForDisplay().find(candidate => candidate.id === id);
          if (ann) this.onAnnClick(ann, event);
        });
        layer.append(button);
      }
      if (!note && !linkCount) continue;
      const foot = el("div", { class: "ms-margin-footnote", "aria-label": `页边脚注 ${number}` });
      const position = Math.max(top, bottom);
      foot.style.top = `${position}px`;
      foot.append(el("span", { text: `${number}. ${note}` }));
      for (const { id: linkId, label } of links) {
        const link = el("button", { text: label, "aria-label": `页边链接 ${linkId}` });
        link.addEventListener("click", () => {
          const linked = store.getCard(linkId);
          if (!linked) return;
          this.plugin.viewEvents?.onDocumentCardSelect?.(linkId);
          void (async () => {
            const file = this.plugin.app.vault.getAbstractFileByPath(linked.docPath);
            if (file instanceof TFile) {
              const reader = await this.plugin.openDocument(file);
              if ("selectDocumentNotebook" in reader && typeof reader.selectDocumentNotebook === "function") {
                await reader.selectDocumentNotebook(linked.documentNotebookId ?? "default");
              }
              if (linked.anchorAnnId) reader.flashAnnotation(linked.anchorAnnId);
            }
          })().catch(error => new Notice(String(error)));
        });
        foot.append(link);
      }
      layer.append(foot);
      bottom = position + Math.max(36, Math.ceil(note.length / 24) * 18 + linkCount * 24) + 8;
    }
    previous?.layer.remove();
    rec.wrapper.append(layer);
    this.marginNotes.set(pageNum, { layer, signature });
  }
  protected assistiveCandidates(): import('../annot/baseController').AssistiveCandidate[] {
    const result:import('../annot/baseController').AssistiveCandidate[]=[];
    for(const page of this.reader.getPageNumbers()){
      const rec=this.reader.getPageRecord(page);if(!rec||rec.renderedScale!==this.reader.getScale())continue;
      for(const rect of rec.imageRects??[]){
        const box=this.reader.projectRect(page,rect,'pdf');if(!box||box.width<3||box.height<3)continue;const canvas=rec.canvas.getBoundingClientRect();
        result.push({box:new DOMRect(canvas.left+box.left,canvas.top+box.top,box.width,box.height),text:'',target:{kind:'pdf',pageNum:page,rects:[rect],pdfGeometry:[{page,rects:[rect]}],pdfCoordinateSpace:'pdf'},image:()=>this.captureRegion(page,box.left,box.top,box.width,box.height)});
      }
      for(const span of rec.textLayer.querySelectorAll<HTMLElement>('span:not(.markedContent)')){
        const range=document.createRange();range.selectNodeContents(span);const target=this.resolveSelection(range),box=range.getBoundingClientRect();
        if(target&&range.toString().trim()&&box.width>0&&box.height>0)result.push({box,text:range.toString().trim(),target,range});if(result.length>=200)return result;
      }
    }return result;
  }
  private releaseInkRaster(pageNum: number): void {
    const state = this.inkRasters.get(pageNum); if (!state) return;
    state.observer?.disconnect(); state.wrapper.removeEventListener("click", state.click);
    state.entries.forEach(entry => entry.masks.forEach(mask => this.detachAnnotationElement(mask)));
    state.maskLayer.remove(); state.canvas.remove(); state.canvas.width = state.canvas.height = 0; this.inkRasters.delete(pageNum);
  }

  private inkProjection(pageNum: number): string {
    const crop = this.reader.getPageCrop(), rec = this.reader.getPageRecord(pageNum), viewport: any = rec?.viewport;
    const height = rec?.baseViewport?.height ?? viewport?.height ?? 0;
    return JSON.stringify([crop.left, crop.top, crop.right, crop.bottom, this.reader.getPdfPageRotation(pageNum),
      ...[0, .125, .25, .375, .5, .625, .75, .875, 1].map(value => viewport?.extendDown?.(value * height) ?? value * height)]);
  }

  private rasterRatio(): number {
    const mobile = Platform.isMobile || document.body.classList.contains("is-mobile") || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return mobile ? Math.min(window.devicePixelRatio || 1, 1.25) : window.devicePixelRatio || 1;
  }

  private ensureInkRaster(pageNum: number): { state: PageInkRaster; reset: boolean } | null {
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec?.viewport || !rec.canvas.width || rec.renderedScale !== this.reader.getScale()) return null;
    const width = rec.annLayer.clientWidth, height = rec.annLayer.clientHeight; if (!width || !height) return null;
    let state = this.inkRasters.get(pageNum);
    if (state && (state.layer !== rec.annLayer || state.canvas.parentElement !== rec.wrapper)) { this.releaseInkRaster(pageNum); state = undefined; }
    let reset = false;
    if (!state) {
      const canvas = document.createElement("canvas"); canvas.className = "ms-ink-raster"; canvas.setAttribute("aria-hidden", "true");
      canvas.getContext("2d", { willReadFrequently: true });
      const maskLayer = el("div", { class: "ms-ink-masks" });
      const click = (event: MouseEvent) => this.onInkClick(pageNum, event);
      state = { canvas, maskLayer, layer: rec.annLayer, wrapper: rec.wrapper, width: 0, height: 0, ratio: 0, scale: -1, projection: "", recall: this.inkRecall, entries: [], observer: null, click };
      this.inkRasters.set(pageNum, state); rec.annLayer.after(canvas, maskLayer); rec.wrapper.addEventListener("click", click);
      if (typeof ResizeObserver !== "undefined") { state.observer = new ResizeObserver(() => this.syncInkRaster(pageNum)); state.observer.observe(rec.annLayer); }
      reset = true;
    }
    const ratio = this.rasterRatio(), scale = this.reader.getScale(), projection = this.inkProjection(pageNum);
    if (state.width !== width || state.height !== height || state.ratio !== ratio || state.scale !== scale || state.projection !== projection) {
      state.width = width; state.height = height; state.ratio = ratio; state.scale = scale; state.projection = projection;
      state.canvas.width = Math.max(1, Math.ceil(width * ratio)); state.canvas.height = Math.max(1, Math.ceil(height * ratio)); reset = true;
    }
    return { state, reset };
  }

  private paintRasterEntry(state: PageInkRaster, entry: PageInkEntry, dirty = false): void {
    if (state.recall && entry.reference) return;
    const context = state.canvas.getContext("2d"); if (!context) return;
    context.setTransform(state.canvas.width / state.width, 0, 0, state.canvas.height / state.height, 0, 0);
    if (dirty) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const stroke of entry.projected) for (const point of stroke) {
        left = Math.min(left, point.x * state.width); top = Math.min(top, point.y * state.height);
        right = Math.max(right, point.x * state.width); bottom = Math.max(bottom, point.y * state.height);
      }
      if (!Number.isFinite(left)) return;
      const thickness = entry.ann.inkWidth ?? (entry.ann.inkBrush === "highlight" ? 16 : 3);
      const padding = (entry.ann.inkBrush === "highlight" ? thickness : thickness * 5.8 / 3) / 2 + 2 / state.ratio;
      context.save(); context.beginPath(); context.rect(left - padding, top - padding, right - left + padding * 2, bottom - top + padding * 2); context.clip();
    }
    paintInkStrokes(context, entry.projected, state.width, state.height, entry.ann.color, entry.ann.inkBrush, entry.ann.inkWidth, entry.ann.inkOpacity, entry.reference);
    if (dirty) context.restore();
  }

  private appendInkAnnotation(pageNum: number, ann: Annotation): void {
    const ensured = this.ensureInkRaster(pageNum); if (!ensured) return;
    const { state } = ensured;
    if (ensured.reset) { this.syncInkRaster(pageNum, undefined, true); return; }
    const annotations = this.getAnnotationsForDisplay().filter(candidate => candidate.type === "pen" && !candidate.overlay && !!candidate.strokes?.length && this.isInkVisible(candidate) && annotationGeometry(candidate).some(geometry => geometry.page === pageNum));
    if (!ensured.reset && state.recall === this.inkRecall && annotations.length === state.entries.length && state.entries.every((entry, index) => entry.ann.id === annotations[index].id && entry.strokes === annotations[index].strokes && entry.fingerprint === this.annotationFingerprint(annotations[index]) && entry.reference === this.isInkReference(annotations[index]))) return;
    if (ensured.reset || state.recall !== this.inkRecall || annotations.length !== state.entries.length + 1 || annotations[annotations.length - 1]?.id !== ann.id ||
      !state.entries.every((entry, index) => entry.ann.id === annotations[index].id && entry.strokes === annotations[index].strokes && entry.fingerprint === this.annotationFingerprint(annotations[index]) && entry.reference === this.isInkReference(annotations[index]))) {
      this.syncInkRaster(pageNum, annotations); return;
    }
    const projected = this.reader.projectAnnotationInk(pageNum, ann.strokes!);
    const entry: PageInkEntry = { ann, strokes: ann.strokes!, projected, fingerprint: this.annotationFingerprint(ann), reference: this.isInkReference(ann), masks: this.appendRecallInkMasks(state.maskLayer, ann, projected, state.width, state.height) };
    entry.masks.forEach(mask => {
      const nbRef = this.isNotebookReference(ann);
      mask.classList.toggle("ms-ink-reference", entry.reference);
      mask.classList.toggle("ms-document-notebook-reference", nbRef);
      this.markReferenceElement(mask, entry.reference || nbRef, "recall-mask");
    });
    state.entries.push(entry); this.paintRasterEntry(state, entry, true);
  }

  private syncInkRaster(pageNum: number, annotations?: Annotation[], force = false): void {
    const ensured = this.ensureInkRaster(pageNum); if (!ensured) return;
    const { state } = ensured;
    const visible = (annotations ?? this.getAnnotationsForDisplay().filter(ann => annotationGeometry(ann).some(geometry => geometry.page === pageNum)))
      .filter(ann => ann.type === "pen" && !ann.overlay && !!ann.strokes?.length && this.isInkVisible(ann));
    const match = (entry: PageInkEntry, ann: Annotation) => entry.ann.id === ann.id && entry.strokes === ann.strokes &&
      entry.fingerprint === this.annotationFingerprint(ann) && entry.reference === this.isInkReference(ann);
    const incremental = !force && !ensured.reset && state.recall === this.inkRecall && visible.length === state.entries.length && state.entries.every((entry, index) => match(entry, visible[index]));
    state.recall = this.inkRecall;
    if (!incremental) {
      state.entries.forEach(entry => entry.masks.forEach(mask => this.detachAnnotationElement(mask)));
      state.entries = []; const context = state.canvas.getContext("2d");
      context?.setTransform(1, 0, 0, 1, 0, 0); context?.clearRect(0, 0, state.canvas.width, state.canvas.height);
    }
    for (const ann of incremental ? [] : visible) {
      const projected = this.reader.projectAnnotationInk(pageNum, ann.strokes!);
      const entry: PageInkEntry = { ann, strokes: ann.strokes!, projected, fingerprint: this.annotationFingerprint(ann), reference: this.isInkReference(ann), masks: this.appendRecallInkMasks(state.maskLayer, ann, projected, state.width, state.height) };
      entry.masks.forEach(mask => {
      const nbRef = this.isNotebookReference(ann);
      mask.classList.toggle("ms-ink-reference", entry.reference);
      mask.classList.toggle("ms-document-notebook-reference", nbRef);
      this.markReferenceElement(mask, entry.reference || nbRef, "recall-mask");
    });
      state.entries.push(entry); this.paintRasterEntry(state, entry);
    }
  }

  private onInkClick(pageNum: number, event: MouseEvent): void {
    const state = this.inkRasters.get(pageNum); if (!state || event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (target?.closest(".ms-ann, .ms-pen-overlay, .ms-overlay-handles-layer, .ms-extend-layer, button, a, input, textarea, select")) return;
    const bounds = state.layer.getBoundingClientRect(); if (!bounds.width || !bounds.height) return;
    const point = { x: (event.clientX - bounds.left) * state.width / bounds.width, y: (event.clientY - bounds.top) * state.height / bounds.height };
    const context = state.canvas.getContext("2d"); if (!context) return;
    for (const entry of [...state.entries].reverse()) {
      if (entry.reference || !inkHitTest(context, entry.projected, state.width, state.height, point, entry.ann.inkBrush, entry.ann.inkWidth)) continue;
      event.stopPropagation(); this.onAnnClick(entry.ann, event); return;
    }
  }

  protected syncOcclusionElements(pages?: Map<number, Annotation[]>): void {
    const recall = !!this.getScrollContainer().closest(".ms-reader-root")?.classList.contains("ms-recall");
    if (recall !== this.inkRecall) {
      this.inkRecall = recall;
      for (const page of this.inkRasters.keys()) this.syncInkRaster(page, pages && (pages.get(page) ?? []));
    }
    super.syncOcclusionElements();
    for (const shape of this.getScrollContainer().querySelectorAll<HTMLElement>(".ms-region-occlusion")) {
      const covered = recall && !!shape.closest(".ms-ann-region.is-occluded:not(.is-revealed)");
      shape.style.background = covered ? "#172033" : OCCLUSION_EDIT_FILL;
      shape.style.pointerEvents = recall || !(shape instanceof HTMLButtonElement) ? "none" : "auto";
    }
  }

  renderPage(pageNum: number): void {
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec || rec.renderedScale !== this.reader.getScale()) return;
    const { pages, margins } = this.groupDisplayAnnotations(pageNum);
    this.renderPageCore(pageNum, pages.get(pageNum) ?? []);
    this.renderMarginNotes(pageNum, margins.get(pageNum) ?? []);
    this.syncOcclusionElements();
    this.refreshAssistiveExcerpt();
    this.renderTitleLinks();
    if (this.regionMaskEditor?.page === pageNum) this.regionMaskEditor.refresh();
  }

  private renderPageCore(pageNum: number, inCache: Annotation[]): void {
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec || rec.renderedScale !== this.reader.getScale()) return;
    if (this.penMode) this.setupPenForPage(pageNum);
    const scale = this.reader.getScale();
    this.syncInkRaster(pageNum, inCache);
    this.refreshPenSelection(pageNum);
    const inCacheIds = new Set(inCache.map((a) => a.id));
    // 1. 移除本页已不存在的标注元素（增量删除，不再整页 clear——性能优化 D）
    const entries = this.elMap.get(pageNum);
    for (const [id, entry] of entries ?? []) {
      if (!inCacheIds.has(id)) {
        entry.els.forEach((e) => this.detachAnnotationElement(e));
        entries?.delete(id);
      }
    }
    if (entries?.size === 0) this.elMap.delete(pageNum);
    // 2. 新增 / scale 变化需重建的标注：仅处理缺失或过期项，已是最新的跳过
    for (const a of inCache) {
      if (a.type === "pen" && !a.overlay) continue;
      const entry = this.elMap.get(pageNum)?.get(a.id);
      const live =
        entry &&
        entry.scale === scale &&
        entry.fingerprint === this.annotationFingerprint(a) &&
        (a.type !== "pen" || entry.strokes === a.strokes) &&
        entry.els.length > 0 &&
        entry.els.every((e) => e.parentElement === rec.annLayer);
      if (live) continue;
      this.renderOnPage(a, pageNum, annotationGeometry(a).find((geometry) => geometry.page === pageNum)?.rects ?? []);
    }
  }

  protected renderOne(ann: Annotation): void {
    ann=this.mapAnnotationForDisplay(ann);
    if (!this.isAnnotationVisible(ann) || (ann.overlay && !this.isInkVisible(ann))) return;
    if (ann.type === "pen" && !ann.overlay) {
      for (const geometry of annotationGeometry(ann)) this.appendInkAnnotation(geometry.page, ann);
      this.syncOcclusionElements(); return;
    }
    for (const geometry of annotationGeometry(ann)) this.renderOnPage(ann, geometry.page, geometry.rects);
    if (ann.type !== "pen") this.onReadingPreferencesChanged();
    this.syncOcclusionElements();
  }

  private caretThroughTextMarks(page: number, x: number, y: number): TextCaret | undefined {
    const record = this.reader.getPageRecord(page);
    if (!record) return;
    const marks = [...record.annLayer.querySelectorAll<HTMLElement>(textReselectMarks)].map(mark => ({
      mark, pointerEvents: mark.style.pointerEvents,
    }));
    for (const { mark } of marks) mark.style.pointerEvents = "none";
    try {
      const point = document.caretPositionFromPoint?.(x, y);
      const range = point ? undefined : document.caretRangeFromPoint?.(x, y);
      const node = point?.offsetNode ?? range?.startContainer;
      const offset = point?.offset ?? range?.startOffset;
      if (node && offset !== undefined && record.textLayer.contains(node)) return textCaretAtCharacterMidline({ node, offset }, x, y);
    } finally {
      for (const { mark, pointerEvents } of marks) mark.style.pointerEvents = pointerEvents;
    }
  }

  private beginTextMarkDrag(event: PointerEvent, page: number): void {
    if (event.button !== 0 || event.isPrimary === false || event.defaultPrevented || !this.canPassTextMarks()) return;
    const { clientX: x, clientY: y, pointerId } = event;
    const anchor = this.caretThroughTextMarks(page, x, y);
    if (!anchor) return;
    this.cancelTextMarkDrag();
    this.textMarkDrag = { pointerId, x, y, anchor, dragged: false };
    window.getSelection()?.removeAllRanges();
    event.preventDefault();
    window.addEventListener("pointermove", this.moveTextMarkDrag, true);
  }

  private moveTextMarkDrag = (event: PointerEvent): void => {
    const drag = this.textMarkDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!this.canPassTextMarks() || !drag.anchor.node.isConnected) {
      this.cancelTextMarkDrag();
      return;
    }
    const { clientX: x, clientY: y } = event;
    if (!drag.dragged && Math.hypot(x - drag.x, y - drag.y) < TEXT_MARK_DRAG_PX) return;
    drag.dragged = true;
    const page = document.elementFromPoint(x, y)?.closest<HTMLElement>(".ms-page");
    if (!page || !this.getScrollContainer().contains(page)) return;
    const focus = this.caretThroughTextMarks(Number(page.dataset.page), x, y);
    if (focus) window.getSelection()?.setBaseAndExtent(drag.anchor.node, drag.anchor.offset, focus.node, focus.offset);
  };

  protected finishTextMarkDrag(event: PointerEvent): boolean {
    this.moveTextMarkDrag(event);
    return this.detachTextMarkDrag()?.dragged ?? false;
  }

  protected cancelTextMarkDrag(): void {
    if (this.detachTextMarkDrag()?.dragged) window.getSelection()?.removeAllRanges();
  }

  private detachTextMarkDrag(): TextMarkDrag | null {
    const drag = this.textMarkDrag;
    if (!drag) return null;
    this.textMarkDrag = null;
    window.removeEventListener("pointermove", this.moveTextMarkDrag, true);
    return drag;
  }

  private onHighlightLayerClick = (event: MouseEvent): void => {
    const doubleClick = event.type === "dblclick", contextMenu = event.type === "contextmenu";
    if (event.defaultPrevented || !this.canPassTextMarks() ||
        !this.getScrollContainer().closest('.ms-study-workspace[data-reader-tool="text"]') ||
        (!contextMenu && (this.wasRecentSelectionDrag(event) || (!doubleClick && window.getSelection()?.toString().trim())))) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(".ms-ann,.ms-ann-pop,.ms-extend-layer,.ms-overlay-handles-layer,a,button,input,select,textarea,[contenteditable]")) return;
    const page = Number(target.closest<HTMLElement>(".ms-page")?.dataset.page);
    const rec = this.reader.getPageRecord(page);
    if (!rec || rec.renderedScale !== this.reader.getScale()) return;
    const bounds = rec.canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = (event.clientX - bounds.left) * rec.canvas.clientWidth / bounds.width;
    const y = (event.clientY - bounds.top) * rec.canvas.clientHeight / bounds.height;
    for (const ann of this.getAnnotationsForDisplay().reverse()) {
      if (ann.overlay || this.isNotebookReference(ann) || (ann as LinkedPageAnnotation).referenceSource ||
          !["highlight", "underline", "strike", "note"].includes(ann.type)) continue;
      const rects = annotationGeometry(ann).find(part => part.page === page)?.rects ?? [];
      const hit = rects.some(rect => {
        const box = this.reader.projectRect(page, rect, ann.pdfCoordinateSpace);
        return !!box && x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
      });
      if (hit) {
        if (doubleClick) this.onAnnDoubleClick(ann, event, page);
        else if (contextMenu) this.onAnnContextMenu(ann, event);
        else this.onAnnClick(ann, event);
        return;
      }
    }
  };

  private renderOnPage(ann: Annotation, pageNum: number, rects: PdfRect[]): void {
    const rec = this.reader.getPageRecord(pageNum);
    if (!rec || rec.renderedScale !== this.reader.getScale()) return;
    const scale = this.reader.getScale();
    // 幂等：先清理该标注可能残留的旧元素（便于缩放重建/重复渲染）
    const old = this.elMap.get(pageNum)?.get(ann.id);
    if (old) old.els.forEach((e) => this.detachAnnotationElement(e));

    const regionMasks = ann.type === "region" && !ann.overlay && ann.cardId
      ? { cardId: ann.cardId, signature: this.regionMaskSignature(ann.cardId) } : undefined;
    const made: HTMLElement[] = [];
    const markNote = ({ left, top, width }: CssRect) => {
      if (!ann.noteText || ann.type === "note" || made.length) return;
      const indicator = el("span", { class: "ms-ann-note-indicator", "aria-hidden": "true" });
      indicator.style.left = `${Math.max(0, left + width - 8)}px`;
      indicator.style.top = `${Math.max(0, top - 4)}px`;
      rec.annLayer.append(indicator);
      made.push(indicator);
    };
    const finish = () => {
      const nbRef = this.isNotebookReference(ann);
      made.forEach((element) => {
        element.classList.toggle("ms-document-notebook-reference", nbRef);
        const isRef = nbRef || (!!ann.overlay && this.isInkReference(ann));
        this.markReferenceElement(element, isRef, this.referenceKindFor(ann, element));
      });
      made.forEach((element) => element.classList.toggle("ms-reference-source", !!(ann as LinkedPageAnnotation).referenceSource));
      let entries = this.elMap.get(pageNum);
      if (!entries) this.elMap.set(pageNum, entries = new Map());
      entries.set(ann.id, { els: made, scale, fingerprint: this.annotationFingerprint(ann, regionMasks?.signature), strokes: ann.strokes, regionMasks });
    };

    if (ann.overlay && !ann.overlay.deleted) {
      const surface = this.getOverlaySurface(ann);
      if (surface) made.push(this.renderFreeOverlay(ann,surface));
      finish(); return;
    }

    if (ann.type === "voice" && ann.audioPath) {
      const w = rec.annLayer.clientWidth;
      const h = rec.annLayer.clientHeight;
      const holder = el("div", { class: "ms-ann ms-ann-voice" });
      holder.textContent = ann.mediaKind==="video"?"▶":"🎙";
      holder.dataset.annId = ann.id;
      const point = this.reader.projectAnnotationPoint(pageNum, ann.pos ?? { x: .5, y: .5 });
      holder.style.left = `${(point.x * w).toFixed(1)}px`;
      holder.style.top = `${(point.y * h).toFixed(1)}px`;
      holder.title = "点击播放语音批注";
      holder.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.onAnnClick(ann, ev);
      });
      rec.annLayer.append(holder);
      made.push(holder);
      finish();
      return;
    }

    if (ann.type === "region") {
      const first = annotationGeometry(ann).find(part => part.rects.length);
      const card = first?.page === pageNum && regionMasks ? this.plugin.store.getCard(regionMasks.cardId) : undefined;
      for (const [index, r] of rects.entries()) {
        const projected = this.reader.projectRect(pageNum, r, ann.pdfCoordinateSpace);
        if (!projected) continue;
        const { left, top, width, height } = projected;
        const div = el("div", { class: "ms-ann ms-ann-region", draggable: "true" });
        div.style.left = `${left}px`;
        div.style.top = `${top}px`;
        div.style.width = `${width}px`;
        div.style.height = `${height}px`;
        div.style.borderColor = ann.color;
        div.dataset.annId = ann.id;
        div.title = ann.noteText || ann.text.slice(0, 120) || "区域摘录";
        if (this.isLassoMode()) div.style.cursor = "crosshair";
        div.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.onAnnClick(ann, ev);
        });
        div.addEventListener("contextmenu", event => this.onAnnContextMenu(ann, event));
        div.addEventListener("dblclick", event => this.onAnnDoubleClick(ann, event, pageNum));
        div.addEventListener("dragstart", (ev) => {
          if (this.cleanupLasso) { ev.preventDefault(); return; }
          ev.dataTransfer?.setData("text/plain", ann.cardId ?? "");
          ev.dataTransfer?.setData("application/margin-study-ann-id", ann.id);
        });
        if (index === 0 && card) this.appendRegionMasks(div, ann, pageNum, card);
        markNote(projected);
        rec.annLayer.append(div);
        made.push(div);
      }
      finish();
      return;
    }

    for (const r of rects) {
      const projected = this.reader.projectRect(pageNum, r, ann.pdfCoordinateSpace);
      if (!projected) continue;
      const { left, top, width, height } = projected;
      const div = el("div", { class: `ms-ann ms-ann-${ann.type}` });
      if (this.reselectingTextAnnId && div.matches(textReselectMarks)) div.style.pointerEvents = "none";
      div.style.left = `${left}px`;
      div.style.top = `${top}px`;
      div.style.width = `${width}px`;
      div.style.height = `${height}px`;
      if (ann.type === "highlight") {
        div.style.setProperty("--ms-hl-color", ann.color);
      } else if (ann.type === "underline") {
        div.style.borderBottomColor = ann.color;
      } else if (ann.type === "strike") {
        div.style.background = ann.color;
        div.style.border = "0";
        div.style.height = "2px";
        div.style.top = `${top + height / 2 - 1}px`;
      } else {
        div.style.borderColor = ann.color;
        const dot = el("div", { class: "ms-ann-dot" });
        dot.style.background = ann.color;
        div.append(dot);
      }
      div.dataset.annId = ann.id;
      div.title = ann.noteText || (ann.type === "note" ? "批注" : ann.text.slice(0, 80));
      if (div.matches(textReselectMarks) && !this.isNotebookReference(ann) && !(ann as LinkedPageAnnotation).referenceSource) {
        div.addEventListener("pointerdown", event => this.beginTextMarkDrag(event, pageNum));
      }
      div.addEventListener("click", (ev) => {
        if (!this.isRecallActive() && this.wasRecentSelectionDrag(ev)) return;
        ev.stopPropagation();
        this.onAnnClick(ann, ev);
      });
      div.addEventListener("dblclick", event => this.onAnnDoubleClick(ann, event, pageNum));
      div.addEventListener("contextmenu", event => this.onAnnContextMenu(ann, event));
      markNote(projected);
      rec.annLayer.append(div);
      made.push(div);
      if (ann.type === "highlight" || ann.type === "underline" || ann.type === "strike") {
        // 完整文字矩形上的不透明遮罩，不能只模糊 PDF 下方的独立色块。
        const mask = el("div", { class: "ms-ann ms-recall-mask", role: "button", tabindex: "0", "aria-label": "揭示摘录" });
        mask.dataset.annId = ann.id;
        mask.style.left = `${left}px`;
        mask.style.top = `${top}px`;
        mask.style.width = `${width}px`;
        mask.style.height = `${height}px`;
        mask.addEventListener("click", (event) => this.onAnnClick(ann, event));
        mask.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          mask.click();
        });
        rec.annLayer.append(mask);
        made.push(mask);
      }
    }
    if (ann.clozeSpans?.length && !(ann as LinkedPageAnnotation).referenceSource) {
      for (const span of ann.clozeSpans ?? []) {
        if (!span.id || span.page === undefined) continue;
        const anchor = this.mapAnnotationForDisplay({ ...ann, page: span.page, rects: span.rects ?? [],
          pdfGeometry: span.pdfGeometry, pdfReferencePages: span.pdfReferencePages, pdfCoordinateSpace: "pdf" });
        const parts = annotationGeometry(anchor).filter(part => part.page === pageNum);
        for (const box of this.projectTextBoxes(parts, anchor.pdfCoordinateSpace)) {
          const mark = el("div", { class: "ms-ann ms-ann-cloze-sub", "data-cloze-id": span.id,
            "data-parent-ann-id": ann.id, "aria-hidden": "true" });
          Object.assign(mark.style, {
            left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
            borderBottom: "2px dashed #d97706", background: "rgba(217,119,6,0.18)", pointerEvents: "none",
            borderRadius: "2px", boxSizing: "border-box",
          });
          rec.annLayer.append(mark);
          made.push(mark);
        }
      }
    }
    finish();
  }

  protected removeAnnotationEl(ann: Annotation): void {
    for (const [page, entries] of this.elMap) {
      const entry = entries.get(ann.id);
      if (!entry) continue;
      entry.els.forEach((e) => this.detachAnnotationElement(e));
      entries.delete(ann.id);
      if (!entries.size) this.elMap.delete(page);
    }
    if (ann.type === "pen" && !ann.overlay) for (const page of this.inkRasters.keys()) this.syncInkRaster(page);
    this.onReadingPreferencesChanged();
  }

  protected afterNoteEdited(ann: Annotation): void { this.renderOne(ann); }

  private annotationFingerprint(ann: Annotation, regionMasks = ann.type === "region" && !ann.overlay && ann.cardId ? this.regionMaskSignature(ann.cardId) : undefined): string {
    return JSON.stringify([ann.type, ann.rects, ann.pdfGeometry, ann.pdfCoordinateSpace, ann.color, ann.text, ann.clozeSpans, ann.noteText, ann.audioPath, ann.pos, ann.cardId, ann.inkLayerId, ann.bindToInkLayer, ann.hostAnnotationId, ann.inkBrush, ann.inkWidth, ann.inkOpacity, ann.inkRecallPurpose, ann.overlay, (ann.type === "pen" || !!ann.overlay) && this.isInkReference(ann), regionMasks]);
  }

  refreshAll(): void {
    this.cancelAnnotationFrame();
    if (!this.docPath) return;
    const { pages, margins } = this.groupDisplayAnnotations();
    const affected = new Set([...pages.keys(), ...this.elMap.keys(), ...this.inkRasters.keys(), ...this.marginNotes.keys()]);
    for (const page of affected) {
      this.renderPageCore(page, pages.get(page) ?? []);
      this.renderMarginNotes(page, margins.get(page) ?? []);
    }
    this.syncOcclusionElements(pages);
    this.refreshAssistiveExcerpt();
    this.renderTitleLinks();
    if (this.regionMaskEditor && affected.has(this.regionMaskEditor.page)) this.regionMaskEditor.refresh();
  }

  /** 跳转到某标注并高亮闪烁 */
  async flashAnnotation(annId: string, block?: import("../types").ExcerptBlock): Promise<boolean> {
    const revision = this.documentRevision;
    const scroll = this.reader.getScrollContainer();
    if (!scroll.clientHeight) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!scroll.clientHeight || revision !== this.documentRevision) return false;
    }
    const stored = this.cache.find((a) => a.id === annId);
    if (stored?.overlay?.deleted) { new Notice("此自由批注已删除；已有卡片与来源身份仍保留"); return false; }
    if (!stored) return false;
    this.revealAnnotationNotebook(stored);
    const target = block?.target;
    const ann = this.mapAnnotationForDisplay(target?.kind === "pdf" ? { ...stored, page: target.pageNum, rects: target.rects, pdfGeometry: target.pdfGeometry, pdfCoordinateSpace: target.pdfCoordinateSpace } : stored);
    const geometry = annotationGeometry(ann).filter((entry)=>entry.page>0);
    const first = geometry.find((entry) => entry.rects.length) ?? geometry[0];
    if (!first) { new Notice("该标注的页面已从重组文档移除；原标注数据仍保留"); return false; }
    const navigationRevision = this.documentRevision;
    void this.reader.navigateToReference(first.page, first.rects, ann.pdfCoordinateSpace).then((navigated) => {
      if (!navigated || navigationRevision !== this.documentRevision) return;
      this.renderPage(first.page);
      for (const entries of this.elMap.values()) {
        const entry = entries.get(annId);
        if (!entry) continue;
        entry.els.forEach((element) => element.classList.add("ms-ann-flash"));
        setTimeout(() => entry.els.forEach((element) => element.classList.remove("ms-ann-flash")), 1600);
      }
    });
    return true;
  }
}
