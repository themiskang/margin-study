/**
 * [INPUT]: 依赖 pdfjs-dist、cmaps.json 的内置离线载荷与 fflate gzip 回退。
 * [OUTPUT]: 导出 registerPdfWorkerApp、initPdfWorker、loadPdf、pdfjsLib 与 Worker 验收探针。
 * [POS]: 首次打开 PDF 时共享 Worker 解压。CSP 拦截 Worker 时在私有容器执行。最后一份 PDF 关闭时释放 Worker 源码和 Promise。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { gunzipSync } from "fflate";
import workerAssets from "./cmaps.json";
import * as pdfjsLib from "pdfjs-dist";
import type { App } from "obsidian";

let workerCode: string | null = null;
let workerLoadPromise: Promise<string> | null = null;
let activePdfCount = 0;
let workerSupported: boolean | null = null;
let isolatedHandler: unknown = null;
let transformWorkerSourceForTest: ((source: string, version: string) => string) | undefined;

/** 保留登记入口。内置 Worker 与宿主、安装目录无关。 */
export function registerPdfWorkerApp(_app: App, _manifestDir?: string): void {}

/** 验收专用。仅显式传入探针时，在新建 Worker 源码中插入观测逻辑。 */
export function setPdfWorkerSourceTransformForTest(transform?: typeof transformWorkerSourceForTest): void {
  transformWorkerSourceForTest = transform;
}

/** 只读诊断快照：确认无活跃 PDF 时已释放 workerCode 与 workerLoadPromise。 */
export function getPdfWorkerMemoryState(): { hasWorkerCode: boolean; hasLoadPromise: boolean; activePdfCount: number } {
  return {
    hasWorkerCode: workerCode !== null,
    hasLoadPromise: workerLoadPromise !== null,
    activePdfCount,
  };
}

// 内联三个 gzip 载荷，供原生 Worker 和隔离执行共用。
function buildWorkerInject({ cmapZhPattern, cmapZh, cmapOther, fonts, gzipFallback }: typeof workerAssets): string {
  return `
(function () {
  const chineseCMap = new RegExp(${JSON.stringify(cmapZhPattern)});
  const chineseSlot = { base64: ${JSON.stringify(cmapZh)}, promise: null };
  const otherSlot = { base64: ${JSON.stringify(cmapOther)}, promise: null };
  const fontSlot = { base64: ${JSON.stringify(fonts)}, promise: null };

  function gunzipFallback(bytes) {
    ${gzipFallback}
    return gzip.gunzipSync(bytes);
  }

  async function unpack(base64) {
    const binary = atob(base64);
    const compressed = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) compressed[i] = binary.charCodeAt(i);
    let bytes;
    if (typeof DecompressionStream === "function") {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      bytes = gunzipFallback(compressed);
    }

    const index = new Map();
    const lengths = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder();
    for (let offset = 0; offset < bytes.length;) {
      const nameLength = lengths.getUint8(offset);
      const dataLength = lengths.getUint32(offset + 1, true);
      const nameStart = offset + 5;
      const dataStart = nameStart + nameLength;
      offset = dataStart + dataLength;
      const name = decoder.decode(bytes.subarray(nameStart, dataStart));
      index.set(name, bytes.subarray(dataStart, offset));
    }
    return index;
  }

  function loadSlot(slot) {
    if (!slot.promise) {
      slot.promise = unpack(slot.base64).then(index => {
        slot.base64 = null;
        return index;
      }).catch(error => {
        slot.promise = null;
        throw error;
      });
    }
    return slot.promise;
  }

  const originalFetch = self.fetch.bind(self);
  self.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input?.url ?? input?.href ?? "";
    const name = url.slice(url.lastIndexOf("/") + 1);
    const slot = /\\.bcmap$/i.test(name) ? (chineseCMap.test(name) ? chineseSlot : otherSlot)
      : /\\.(?:ttf|otf|pfb|woff2?)$/i.test(name) ? fontSlot : null;
    if (slot) {
      const bytes = (await loadSlot(slot)).get(name);
      if (bytes) return new Response(bytes);
    }
    return originalFetch(input, init);
  };
})();
`;
}

async function buildEmbeddedWorkerSource(): Promise<string> {
  const binary = atob(workerAssets.workerCodeGz);
  const compressed = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) compressed[i] = binary.charCodeAt(i);
  let bytes: Uint8Array;
  if (typeof DecompressionStream === "function") {
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  } else {
    bytes = gunzipSync(compressed);
  }
  const source = buildWorkerInject(workerAssets) + "\n" + new TextDecoder().decode(bytes);
  return transformWorkerSourceForTest?.(source, workerAssets.workerVersion) ?? source;
}

/** 并发打开共用一次解压。失败后清空 Promise，允许下次打开时重试。 */
function ensureWorkerCode(): Promise<string> {
  if (!workerLoadPromise) {
    const pending = buildEmbeddedWorkerSource().then(code => {
      if (workerLoadPromise === pending) workerCode = code;
      return code;
    }).catch(error => {
      if (workerLoadPromise === pending) workerLoadPromise = null;
      throw error;
    });
    workerLoadPromise = pending;
  }
  return workerLoadPromise;
}

/** 兼容显式预加载入口。插件启用时只调用同步登记。 */
export async function initPdfWorker(_app: App): Promise<void> {
  await ensureWorkerCode();
}

function abortError(): Error { return new DOMException("文档加载已取消", "AbortError"); }

/** CSP 允许时使用真正的后台 Worker；ready 探测失败后及时释放并降级。 */
async function tryWorker(signal?: AbortSignal): Promise<Worker | null> {
  if (!workerCode || workerSupported === false || typeof Worker === "undefined") return null;
  if (signal?.aborted) throw abortError();
  let worker: Worker;
  let url: string;
  try {
    url = URL.createObjectURL(new Blob([workerCode], { type: "application/javascript" }));
    try { worker = new Worker(url); }
    catch (error) { URL.revokeObjectURL(url); throw error; }
  } catch {
    workerSupported = false;
    return null;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (ready: boolean, aborted = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener("message", message);
      worker.removeEventListener("error", error);
      signal?.removeEventListener("abort", abort);
      URL.revokeObjectURL(url);
      if (!ready) worker.terminate();
      if (aborted) { reject(abortError()); return; }
      workerSupported = ready;
      resolve(ready ? worker : null);
    };
    const message = (event: MessageEvent) => { if (event.data?.action === "ready") finish(true); };
    const error = (event: ErrorEvent) => { event.preventDefault(); finish(false); };
    const abort = () => finish(false, true);
    const timer = setTimeout(() => finish(false), 3000);
    worker.addEventListener("message", message);
    worker.addEventListener("error", error);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/**
 * 旧版 Obsidian 的 CSP 可能禁止 Worker。兼容降级在私有容器内解释固定版本的
 * PDF.js worker：self/window/globalThis/fetch/module 全部局部化，字体 fetch 钩子也不泄漏。
 */
function prepareIsolatedFallback(): void {
  if (isolatedHandler) return;
  if (!workerCode) throw new Error("PDF worker 尚未加载，请检查插件安装文件");
  const sandbox = Object.create(globalThis) as Record<string, any>;
  // 定义自有属性，避免赋值触发 Window 原型上的访问器。
  Object.defineProperties(sandbox, {
    fetch: { value: globalThis.fetch.bind(globalThis), writable: true, configurable: true },
    self: { value: sandbox, writable: true, configurable: true },
    window: { value: sandbox, writable: true, configurable: true },
    globalThis: { value: sandbox, writable: true, configurable: true },
  });
  const localModule = { exports: {} as Record<string, unknown> };
  let handler: { setup?: unknown };
  try {
    const evaluate = new Function("self", "globalThis", "module", "exports", "require", "fetch", "window", "process",
      workerCode + "\nreturn module.exports;");
    const exports = evaluate.call(sandbox, sandbox, sandbox, localModule, localModule.exports, undefined,
      (...args: Parameters<typeof fetch>) => sandbox.fetch(...args), sandbox.window, undefined);
    handler = exports.WorkerMessageHandler;
    if (typeof handler?.setup !== "function") throw new Error("PDF Worker 缺少 WorkerMessageHandler.setup");
  } catch (error) {
    if (error instanceof EvalError) throw error; // 宿主 CSP 可能禁用动态求值。
    workerSupported = null;
    throw new Error(`内置 PDF Worker（${workerAssets.workerVersion}）无法运行。请重新安装 MarginStudy 并重启 Obsidian。`);
  }
  // 固定 PDF.js 3.11 的私有降级接口，只作用于本插件打包的 PDFWorker 类。
  isolatedHandler = handler;
  Object.defineProperty(pdfjsLib.PDFWorker, "_mainThreadWorkerMessageHandler", {
    get: () => isolatedHandler, configurable: true,
  });
  pdfjsLib.GlobalWorkerOptions.workerSrc = "ms-isolated://margin-study-worker";
}

export async function loadPdf(data: ArrayBuffer, signal?: AbortSignal): Promise<pdfjsLib.PDFDocumentProxy> {
  if (signal?.aborted) throw abortError();
  activePdfCount++;
  let released = false;
  const releasePdfRef = () => {
    if (released) return;
    released = true;
    if (activePdfCount > 0) activePdfCount--;
    if (activePdfCount === 0) {
      workerCode = null;
      workerLoadPromise = null;
    }
  };
  let nativeWorker: Worker | null = null;
  let worker: pdfjsLib.PDFWorker | null = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try { await worker?.destroy(); }
    finally {
      nativeWorker?.terminate();
      releasePdfRef();
    }
  };
  try {
    await ensureWorkerCode();
    if (signal?.aborted) throw abortError();
    nativeWorker = await tryWorker(signal);
    if (signal?.aborted) throw abortError();
    if (!nativeWorker) prepareIsolatedFallback();
    // 3.11 随包声明把 port 错误地推断为 null，运行时支持标准 Worker。
    const WorkerConstructor = pdfjsLib.PDFWorker as unknown as new (options: { port?: Worker }) => pdfjsLib.PDFWorker;
    worker = nativeWorker ? new WorkerConstructor({ port: nativeWorker }) : new WorkerConstructor({});
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(data), worker,
      cMapUrl: "ms-local://cmaps/", cMapPacked: true,
      standardFontDataUrl: "ms-local://fonts/", useWorkerFetch: true,
    });
    const abort = () => { void loadingTask.destroy().catch(() => {}).finally(cleanup); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
      const doc = await loadingTask.promise;
      if (signal?.aborted) { await doc.destroy(); throw abortError(); }
      const destroy = doc.destroy.bind(doc);
      doc.destroy = async () => { try { await destroy(); } finally { await cleanup(); } };
      return doc;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export { pdfjsLib };
