/**
 * [INPUT]: 依赖正文、阅读滚动容器、滚轮偏好与调用方的保存和叠层回调。
 * [OUTPUT]: 提供字体缩放边界、滚动锚定和可释放的滚轮监听。
 * [POS]: Word 与通用文档每帧合并一次缩放。阅读器保留文档状态和保存生命周期。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { DocumentWheelZoom } from "../types";
import { readerWheelIntent, readerWheelPixels, scrollReaderVertically } from "../annot/readerInput";

export const clampReaderFontScale = (scale: number): number => Math.max(0.6, Math.min(2.4, scale));

export function applyReaderFontScale(scroll: HTMLElement, body: HTMLElement, fontSize: string): void {
  const ratio = scroll.scrollTop / Math.max(1, scroll.scrollHeight);
  body.style.fontSize = fontSize;
  scroll.scrollTop = ratio * scroll.scrollHeight;
}

export function attachReaderTextWheel(
  scroll: HTMLElement,
  getMode: () => DocumentWheelZoom | undefined,
  getScale: () => number,
  applyScale: (scale: number) => void,
): { flush: () => void; dispose: () => void } {
  let frame: number | null = null;
  let pendingScale = 1;
  const flush = () => {
    if (frame === null) return;
    cancelAnimationFrame(frame);
    frame = null;
    applyScale(pendingScale);
  };
  const onWheel = (event: WheelEvent) => {
    const intent = readerWheelIntent(event, scroll, getMode());
    if (intent === "scroll") {
      flush();
      scrollReaderVertically(event, scroll);
    } else if (intent === "zoom") {
      const pixels = readerWheelPixels(event, scroll);
      if (!pixels) return;
      event.preventDefault();
      const current = frame === null ? getScale() : pendingScale;
      pendingScale = clampReaderFontScale(current * Math.exp(-pixels * 0.0015));
      if (pendingScale !== current && frame === null) frame = requestAnimationFrame(flush);
    }
  };
  scroll.addEventListener("wheel", onWheel, { passive: false });
  return {
    flush,
    dispose: () => {
      scroll.removeEventListener("wheel", onWheel);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    },
  };
}
