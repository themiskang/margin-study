/**
 * [INPUT]: PDF.js 文本层与页面视口。
 * [OUTPUT]: 识别双栏并返回可复用的原始 span 索引顺序。
 * [POS]: 调整未标记文本的选取顺序。保留字形、换行与末尾选区屏障。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
type TextColumnOrder = readonly number[] | null;
type TextBox = { index: number; box: DOMRect };
const MAX_GUTTER_CANDIDATES = 40;

/** Reorder only a clear two-column body. Absolute glyph positions never change.
 * A crossing body span or fewer than three rows leaves the producer order intact. */
export function orderTextColumns(
  layer: HTMLElement,
  viewport: { width: number; rotation?: number },
  cachedOrder?: TextColumnOrder,
): TextColumnOrder {
  const boundary = layer.querySelector(":scope > .ms-text-end-of-content");
  if (boundary && boundary !== layer.lastElementChild) layer.appendChild(boundary);
  if ((viewport.rotation ?? 0) % 180 || cachedOrder === null) return null;
  const children = [...layer.children];
  // Tagged PDF 的标记容器保留来源顺序。
  if (children.some(node => node.classList.contains("markedContent"))) return null;
  const spans = children.filter((node): node is HTMLElement =>
    node instanceof HTMLElement && node.tagName === "SPAN" && !!node.textContent?.trim());
  if (spans.length < 6) return null;

  const order = cachedOrder?.length === spans.length ? cachedOrder : findColumnOrder(spans, layer, viewport.width);
  if (order?.some((index, position) => index !== position)) {
    // PDF.js emits line endings as sibling elements. Keep each one with its
    // glyph span so native Range selection follows the reordered lines.
    const endings = spans.map(node => node.nextElementSibling?.tagName === "BR" ? node.nextElementSibling : null);
    if (children.length === spans.length + endings.filter(Boolean).length + Number(!!boundary)) {
      // 已在正确位置的标题、尾注与另一列保留在原处。
      let next = layer.firstElementChild;
      for (const index of order) {
        const span = spans[index], ending = endings[index];
        if (span === next) {
          next = (ending ?? span).nextElementSibling;
        } else {
          layer.insertBefore(span, next);
          if (ending) layer.insertBefore(ending, next);
        }
      }
    } else {
      const fragment = layer.ownerDocument.createDocumentFragment();
      for (const index of order) {
        fragment.appendChild(spans[index]);
        const ending = endings[index];
        if (ending) fragment.appendChild(ending);
      }
      layer.insertBefore(fragment, boundary);
    }
  }
  if (boundary && boundary !== layer.lastElementChild) layer.appendChild(boundary);
  return order;
}

function findColumnOrder(spans: HTMLElement[], layer: HTMLElement, width: number): TextColumnOrder {
  const { left: layerLeft } = layer.getBoundingClientRect();
  const items = spans.map((node, index) => ({ index, box: node.getBoundingClientRect() }));
  const height = items.reduce((sum, item) => sum + item.box.height, 0) / items.length;
  if (height <= 0 || width <= 0) return null;
  const gap = width * .025;
  const fixed = [.5, .4, .6].map(ratio => layerLeft + width * ratio);
  const candidates = [...fixed, ...findGutters(items, height * .4, gap, layerLeft, fixed)];

  let best: { first: number; last: number; mid: number } | null = null;
  for (const mid of candidates) {
    let leftCount = 0, leftTop = Infinity, leftBottom = -Infinity;
    let rightCount = 0, rightTop = Infinity, rightBottom = -Infinity;
    for (const { box } of items) {
      if (box.right <= mid - gap) {
        leftCount++;
        leftTop = Math.min(leftTop, box.top);
        leftBottom = Math.max(leftBottom, box.bottom);
      }
      if (box.left >= mid + gap) {
        rightCount++;
        rightTop = Math.min(rightTop, box.top);
        rightBottom = Math.max(rightBottom, box.bottom);
      }
    }
    const top = Math.max(leftTop, rightTop), bottom = Math.min(leftBottom, rightBottom);
    if (leftCount < 3 || rightCount < 3 || bottom - top < height * 2) continue;
    let first = -1, last = -1, count = 0;
    for (const { index, box } of items) {
      if (box.top < top - 1 || box.bottom > bottom + 1) continue;
      if (box.right > mid - gap && box.left < mid + gap) {
        count = 0;
        break;
      }
      if (first === -1) first = index;
      last = index;
      count++;
    }
    if (!count || last - first + 1 !== count || (best && count <= best.last - best.first + 1)) continue;
    best = { first, last, mid };
  }
  if (!best) return null;
  const { first, last, mid } = best;
  const body = items.slice(first, last + 1);
  const byLine = (a: TextBox, b: TextBox) => Math.abs(a.box.top - b.box.top) > height * .4
    ? a.box.top - b.box.top : a.box.left - b.box.left;
  const left = body.filter(({ box }) => box.right <= mid - gap).sort(byLine);
  const right = body.filter(({ box }) => box.left >= mid + gap).sort(byLine);
  return [...items.slice(0, first), ...left, ...right, ...items.slice(last + 1)].map(item => item.index);
}

function findGutters(items: TextBox[], lineTolerance: number, gap: number, origin: number, fixed: number[]): number[] {
  const sorted = [...items].sort((a, b) => a.box.top - b.box.top);
  const bucketWidth = gap / 4;
  const bucketOf = (mid: number) => Math.round((mid - origin) / bucketWidth);
  const gutters = new Map<number, { mid: number; rows: number }>();
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length && sorted[end].box.top - sorted[start].box.top < lineTolerance) end++;
    const row = sorted.slice(start, end).sort((a, b) => a.box.left - b.box.left);
    const seen = new Set<number>();
    let right = row[0].box.right;
    for (let i = 1; i < row.length; i++) {
      const box = row[i].box;
      if (box.left - right >= 2 * gap) {
        const mid = (right + box.left) / 2;
        const bucket = bucketOf(mid);
        if (!fixed.includes(mid) && !seen.has(bucket)) {
          seen.add(bucket);
          const gutter = gutters.get(bucket);
          if (gutter) gutter.rows++;
          else gutters.set(bucket, { mid, rows: 1 });
        }
      }
      right = Math.max(right, box.right);
    }
    start = end;
  }
  return [...gutters.values()].sort((a, b) => b.rows - a.rows)
    .slice(0, MAX_GUTTER_CANDIDATES - fixed.length).map(gutter => gutter.mid);
}
