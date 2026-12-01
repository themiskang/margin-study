/**
 * [INPUT]: 依赖 pdfjs-dist、Obsidian 安装目录和 vault.adapter。
 * [OUTPUT]: 导出 registerPdfWorkerApp、initPdfWorker、loadPdf、getPdfWorkerMemoryState 与 pdfjsLib。
 * [POS]: 合并 Worker 首次读取并诊断安装错误。CSP 拦截 Worker 时在私有容器执行。最后一份 PDF 关闭时释放 Worker 源码和 Promise。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as pdfjsLib from "pdfjs-dist";
import type { App } from "obsidian";

let registeredApp: App | null = null;
let registeredWorkerPath = "";
let workerCode: string | null = null;
let workerLoadPromise: Promise<string> | null = null;
let activePdfCount = 0;
let workerSupported: boolean | null = null;
let isolatedHandler: unknown = null;
let isolatedFallbackPrepared = false;

/** 登记宿主和安装路径。首次 loadPdf 时再读取 pdf.worker.js。 */
export function registerPdfWorkerApp(app: App, manifestDir?: string): void {
  const path = `${manifestDir || `${app.vault.configDir}/plugins/margin-study`}/pdf.worker.js`;
  if (registeredApp === app && registeredWorkerPath === path) return;
  registeredApp = app;
  registeredWorkerPath = path;
  workerCode = null;
  workerLoadPromise = null;
  activePdfCount = 0;
}

/** 只读诊断快照：确认无活跃 PDF 时已释放 workerCode 与 workerLoadPromise。 */
export function getPdfWorkerMemoryState(): { hasWorkerCode: boolean; hasLoadPromise: boolean; activePdfCount: number } {
  return {
    hasWorkerCode: workerCode !== null,
    hasLoadPromise: workerLoadPromise !== null,
    activePdfCount,
  };
}

function workerInstallError(path: string, reason: "缺少 PDF Worker" | "PDF Worker 文件无效"): Error {
  return new Error(`${reason}（${path}）。请从 GitHub Release 下载完整 4 个文件（main.js、manifest.json、styles.css、pdf.worker.js），并勿仅用 BRAT 同步。`);
}

/** 并发安全的单飞惰性读取：首次调用读盘一次，失败自动清空 Promise 允许后续重试。 */
async function ensureWorkerCode(app?: App): Promise<string> {
  if (app && registeredApp !== app) registerPdfWorkerApp(app);
  if (workerCode) return workerCode;
  if (!registeredApp) throw new Error("PDF worker 尚未加载，请检查插件安装文件");
  if (!workerLoadPromise) {
    const owner = registeredApp;
    const workerPath = registeredWorkerPath;
    const pending = Promise.resolve().then(async () => {
      const adapter = owner.vault.adapter;
      let code: string;
      try {
        code = await adapter.read(workerPath);
      } catch (error) {
        // 移动端适配器可能只报告文件不存在，不附带 ENOENT。
        if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
          || await adapter.exists(workerPath).catch(() => true) === false) {
          throw workerInstallError(workerPath, "缺少 PDF Worker");
        }
        throw error;
      }
      if (/^\s*</.test(code) || !code.includes("WorkerMessageHandler")) {
        throw workerInstallError(workerPath, "PDF Worker 文件无效");
      }
      if (workerLoadPromise === pending) {
        workerCode = code;
        isolatedFallbackPrepared = false;
      }
      return code;
    }).catch(error => {
      if (workerLoadPromise === pending) workerLoadPromise = null;
      throw error;
    });
    workerLoadPromise = pending;
  }
  return workerLoadPromise;
}

/** 仅读取插件自己的 worker，不在 Obsidian 主窗口注册 pdfjsWorker 或改写 fetch。 */
export async function initPdfWorker(app: App): Promise<void> {
  await ensureWorkerCode(app);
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
function prepareIsolatedFallback(workerPath: string): void {
  if (isolatedFallbackPrepared) return;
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
    throw workerInstallError(workerPath, "PDF Worker 文件无效");
  }
  // 固定 PDF.js 3.11 的私有降级 Seam，只作用于本插件打包的 PDFWorker 类。
  if (!isolatedHandler) {
    isolatedHandler = handler;
    Object.defineProperty(pdfjsLib.PDFWorker, "_mainThreadWorkerMessageHandler", {
      get: () => isolatedHandler, configurable: true,
    });
    pdfjsLib.GlobalWorkerOptions.workerSrc = "ms-isolated://margin-study-worker";
  }
  isolatedFallbackPrepared = true;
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
    const workerPath = registeredWorkerPath;
    await ensureWorkerCode();
    if (signal?.aborted) throw abortError();
    nativeWorker = await tryWorker(signal);
    if (signal?.aborted) throw abortError();
    if (!nativeWorker) prepareIsolatedFallback(workerPath);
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
