/**
 * [INPUT]: 依赖 MarginStudyPlugin、src/pdf/pdfjs.ts（真实 PDF.js Worker）、Store 与默认浏览器验收后端，零私有夹具依赖。
 * [OUTPUT]: 执行 OPT-PERF-01 8 项冷启动、惰性加载与标签页恢复断言（A1–A8），支持 --out 输出 JSON 证据并按结果返回退出码。
 * [POS]: 常驻公开验收套件 startup-lazy-worker，验证冷启动零解压、并发单飞解压、失败重试、卸载清理与延迟标签页恢复。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-startup-lazy-worker-")));

const outArgIndex = process.argv.indexOf("--out");
const outPath = outArgIndex >= 0 && process.argv[outArgIndex + 1]
  ? resolve(process.argv[outArgIndex + 1])
  : null;

const fixtureSource = `
import { TFile, notices } from "obsidian";
import MarginStudyPlugin from "${project}/src/main";
import { StudyWorkspaceView, VIEW_TYPE_STUDY_WORKSPACE } from "${project}/src/workspace/studyWorkspace";
import { loadPdf, getPdfWorkerMemoryState } from "${project}/src/pdf/pdfjs";
import { sha256Hex } from "${project}/src/utils/sha256";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };

const wait = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
const runtimeErrors: string[] = [];
window.addEventListener("error", (e) => runtimeErrors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", (e) => runtimeErrors.push(String(e.reason)));

function watchWorkerInflation(failFirst = false) {
  const NativeDecompressionStream = window.DecompressionStream;
  let attempts = 0;
  window.DecompressionStream = class extends NativeDecompressionStream {
    constructor(format: CompressionFormat) {
      super(format);
      if (format === "gzip" && ++attempts === 1 && failFirst) {
        throw new Error("Simulated transient Worker gzip failure");
      }
    }
  };
  return {
    attempts: () => attempts,
    restore: () => { window.DecompressionStream = NativeDecompressionStream; },
  };
}

function makeSimplePdf(label: string): ArrayBuffer {
  const stream = \`BT /F1 14 Tf 100 680 Td (\${label}) Tj ET\\n\`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    \`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\`,
    \`<< /Length \${stream.length} >>\\nstream\\n\${stream}endstream\`,
  ];
  let source = "%PDF-1.4\\n";
  const offsets = [0];
  objects.forEach((obj, idx) => {
    offsets.push(source.length);
    source += \`\${idx + 1} 0 obj\\n\${obj}\\nendobj\\n\`;
  });
  const xref = source.length;
  source += \`xref\\n0 \${objects.length + 1}\\n0000000000 65535 f \\n\`;
  source += offsets.slice(1).map((o) => \`\${String(o).padStart(10, "0")} 00000 n \\n\`).join("");
  source += \`trailer\\n<< /Size \${objects.length + 1} /Root 1 0 R >>\\nstartxref\\n\${xref}\\n%%EOF\\n\`;
  return new TextEncoder().encode(source).buffer as ArrayBuffer;
}

function createHarness(options: {
  files?: Record<string, Uint8Array>;
  documents?: Array<{ id: string; path: string; kind: string; sha256?: string; byteSize?: number; missing?: boolean }>;
  onReadBinary?: (path: string, count: number, plugin: MarginStudyPlugin) => Promise<void> | void;
  onGetFiles?: () => void;
} = {}) {
  const sources = new Map<string, { file: TFile; bytes: Uint8Array }>();
  for (const [path, bytes] of Object.entries(options.files ?? {})) {
    sources.set(path, { file: new TFile(path, bytes.byteLength), bytes });
  }
  const adapterFiles = new Map<string, string>();
  const folders = new Set<string>();
  const layoutReadyCallbacks: (() => void)[] = [];
  const commands: Record<string, any> = {};
  let workerReadCount = 0;
  const readBinaryPaths: string[] = [];
  const pluginRef: { current: MarginStudyPlugin | null } = { current: null };

  const app: any = {
    scope: {},
    vault: {
      configDir: ".obsidian",
      getFiles: () => {
        options.onGetFiles?.();
        return [...sources.values()].map((v) => v.file);
      },
      getAbstractFileByPath: (p: string) => sources.get(p)?.file ?? null,
      async read(file: TFile) {
        return new TextDecoder().decode(sources.get(file.path)!.bytes);
      },
      async readBinary(file: TFile) {
        const b = sources.get(file.path)!.bytes;
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
      on() { return { off() {} }; },
      adapter: {
        async exists(p: string) {
          return adapterFiles.has(p) || sources.has(p) || folders.has(p);
        },
        async read(p: string) {
          if (p.endsWith("/pdf.worker.js")) {
            workerReadCount++;
          }
          if (adapterFiles.has(p)) return adapterFiles.get(p)!;
          if (sources.has(p)) return new TextDecoder().decode(sources.get(p)!.bytes);
          throw new Error("Missing " + p);
        },
        async readBinary(p: string) {
          readBinaryPaths.push(p);
          if (options.onReadBinary && pluginRef.current) {
            await options.onReadBinary(p, readBinaryPaths.length, pluginRef.current);
          }
          const src = sources.get(p);
          if (!src) throw new Error("Missing binary " + p);
          return src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength);
        },
        async write(p: string, v: string) { adapterFiles.set(p, v); },
        async writeBinary(p: string, v: ArrayBuffer) { adapterFiles.set(p, new TextDecoder().decode(v)); },
        async mkdir(p: string) { folders.add(p); },
        async remove(p: string) { adapterFiles.delete(p); },
        async rename(from: string, to: string) { adapterFiles.set(to, adapterFiles.get(from)!); adapterFiles.delete(from); },
        async list() { return { files: [], folders: [] }; },
      },
    },
    metadataCache: { getFirstLinkpathDest: () => null },
    commands: {
      commands,
      executeCommandById: (id: string) => {
        const c = commands[id] ?? commands[id.replace(/^margin-study:/, "")];
        if (!c) return false;
        c.callback?.();
        return true;
      },
    },
    workspace: {
      leftSplit: { collapsed: false, collapse() {}, expand() {} },
      rightSplit: { collapsed: false, collapse() {}, expand() {} },
      rootSplit: {},
      activeLeaf: null,
      on() { return { off() {} }; },
      offref() {},
      onLayoutReady(cb: () => void) { layoutReadyCallbacks.push(cb); },
      getLeavesOfType: () => [],
      iterateAllLeaves() {},
      getMostRecentLeaf: () => null,
      getActiveFile: () => null,
      requestSaveLayout() {},
      getLeaf: () => null,
      getRightLeaf: () => null,
      openLinkText: async () => {},
      revealLeaf: async () => {},
      setActiveLeaf() {},
    },
  };

  const plugin = new MarginStudyPlugin(app, { id: "margin-study", name: "MarginStudy", version: "1.5.6" } as any);
  pluginRef.current = plugin;
  (plugin as any).disk = {
    settings: { backupEnabled: false, lastBackup: "", replaceNativeReader: false },
    cards: [],
    nodes: [],
    edges: [],
    srs: {},
    documents: options.documents ?? [],
    studySets: [{ id: "set-1", name: "Perf Study", docPaths: [], createdAt: "2026-11-29T00:00:00Z" }],
    canvases: [{ id: "canvas-1", studySetId: "set-1", name: "Main", createdAt: "2026-11-29T00:00:00Z" }],
    activeStudySetId: "set-1",
    activeCanvasId: "canvas-1",
  };
  (plugin as any).addRibbonIcon = () => document.createElement("div");
  const origAddCommand = (plugin as any).addCommand.bind(plugin);
  (plugin as any).addCommand = (cmd: any) => {
    commands[cmd.id] = cmd;
    commands["margin-study:" + cmd.id] = cmd;
    return origAddCommand(cmd);
  };

  return {
    app,
    plugin,
    commands,
    getWorkerReadCount: () => workerReadCount,
    getReadBinaryPaths: () => [...readBinaryPaths],
    fireLayoutReady: () => {
      for (const cb of layoutReadyCallbacks.splice(0)) cb();
    },
  };
}

async function runA1() {
  const h = createHarness();
  const inflation = watchWorkerInflation();
  const t0 = performance.now();
  await h.plugin.onload();
  const onloadMs = Math.round((performance.now() - t0) * 10) / 10;
  const workerReads = h.getWorkerReadCount();
  const workerInflations = inflation.attempts();
  const state = getPdfWorkerMemoryState();
  inflation.restore();
  h.plugin.onunload();
  const passed = workerReads === 0 && workerInflations === 0 && !state.hasWorkerCode && !state.hasLoadPromise && onloadMs < 150;
  return {
    id: "A1",
    name: "cold-start-zero-worker-decompression",
    passed,
    workerReads,
    workerInflations,
    state,
    onloadMs,
    thresholdMs: 150,
  };
}

async function runA2() {
  const h = createHarness();
  const inflation = watchWorkerInflation();
  await h.plugin.onload();
  const inflationsAfterOnload = inflation.attempts();
  const bytes1 = makeSimplePdf("SingleFlightDocOne");
  const bytes2 = makeSimplePdf("SingleFlightDocTwo");
  const [doc1, doc2] = await Promise.all([loadPdf(bytes1), loadPdf(bytes2)]);
  try {
    const t1 = (await (await doc1.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
    const t2 = (await (await doc2.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
    const inflationsAfterLoad = inflation.attempts();
    const workerReads = h.getWorkerReadCount();
    const passed = inflationsAfterOnload === 0
      && inflationsAfterLoad === 1
      && workerReads === 0
      && doc1.numPages === 1
      && doc2.numPages === 1
      && t1.includes("SingleFlightDocOne")
      && t2.includes("SingleFlightDocTwo");
    return {
      id: "A2",
      name: "first-pdf-concurrent-single-flight",
      passed,
      inflationsAfterOnload,
      inflationsAfterLoad,
      workerReads,
      numPages: [doc1.numPages, doc2.numPages],
      texts: [t1, t2],
    };
  } finally {
    await doc1.destroy().catch(() => {});
    await doc2.destroy().catch(() => {});
    inflation.restore();
    h.plugin.onunload();
  }
}

async function runA3() {
  const h = createHarness();
  const inflation = watchWorkerInflation(true);
  await h.plugin.onload();
  const bytes = makeSimplePdf("RetryRecoveryDoc");
  const firstLoads = await Promise.allSettled([loadPdf(bytes.slice(0)), loadPdf(bytes.slice(0))]);
  const firstErrors = [];
  for (const result of firstLoads) {
    if (result.status === "rejected") firstErrors.push(String(result.reason));
    else await result.value.destroy();
  }
  const inflationsAfterFailure = inflation.attempts();
  const stateAfterFailure = getPdfWorkerMemoryState();
  let retryNumPages = 0;
  let retryText = "";
  let retryError = "";
  try {
    const doc = await loadPdf(bytes.slice(0));
    try {
      retryNumPages = doc.numPages;
      retryText = (await (await doc.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
    } finally {
      await doc.destroy().catch(() => {});
    }
  } catch (error) {
    retryError = String(error);
  }
  const inflationsAfterRetry = inflation.attempts();
  const workerReads = h.getWorkerReadCount();
  inflation.restore();
  h.plugin.onunload();
  const passed = firstErrors.length === 2 && firstErrors.every(error => error.includes("Simulated transient"))
    && inflationsAfterFailure === 1
    && !stateAfterFailure.hasWorkerCode
    && !stateAfterFailure.hasLoadPromise
    && stateAfterFailure.activePdfCount === 0
    && inflationsAfterRetry === 2
    && workerReads === 0
    && !retryError
    && retryNumPages === 1
    && retryText.includes("RetryRecoveryDoc");
  return {
    id: "A3",
    name: "first-decompression-failure-recoverable",
    passed,
    firstErrors,
    inflationsAfterFailure,
    stateAfterFailure,
    inflationsAfterRetry,
    workerReads,
    retryNumPages,
    retryText,
    retryError,
  };
}

async function runA4() {
  const files: Record<string, Uint8Array> = {};
  const documents: Array<{ id: string; path: string; kind: string }> = [];
  for (let i = 1; i <= 5; i++) {
    const path = \`Docs/MissingFp-\${i}.pdf\`;
    files[path] = new TextEncoder().encode(\`payload-for-doc-\${i}-\` + "x".repeat(4096));
    documents.push({ id: \`doc-\${i}\`, path, kind: "pdf" });
  }
  let unloadedAtReadCount = 0;
  const h = createHarness({
    files,
    documents,
    onReadBinary: async (_path, count, plugin) => {
      await wait(25);
      if (count === 2) {
        unloadedAtReadCount = count;
        plugin.onunload();
      }
    },
  });
  await h.plugin.onload();
  const readsBeforeLayoutReady = h.getReadBinaryPaths().length;
  h.fireLayoutReady();
  const readsImmediatelyAfterLayoutReady = h.getReadBinaryPaths().length;
  // Wait for deferred idle/timeout backfill to start, hit doc #2, trigger onunload, and settle.
  const deadline = Date.now() + 3000;
  while (unloadedAtReadCount === 0 && Date.now() < deadline) await wait(20);
  await wait(160);
  const finalReads = h.getReadBinaryPaths();
  const passed = readsBeforeLayoutReady === 0
    && readsImmediatelyAfterLayoutReady === 0
    && unloadedAtReadCount === 2
    && finalReads.length === 2
    && runtimeErrors.length === 0;
  return {
    id: "A4",
    name: "unload-aborts-fingerprint-backfill",
    passed,
    readsBeforeLayoutReady,
    readsImmediatelyAfterLayoutReady,
    unloadedAtReadCount,
    finalReadCount: finalReads.length,
    finalReads,
    runtimeErrors: [...runtimeErrors],
  };
}

async function runA5() {
  const missingPayload = new TextEncoder().encode("relocated-source-exact-bytes");
  const missingSha = sha256Hex(missingPayload);
  const slowDocPayload = new TextEncoder().encode("slow-backfill-doc-payload");
  let backfillStartedAt = 0;
  let candidateQueries = 0;
  let firstCandidateQueryAt = 0;
  let manualScanTriggeredAt = 0;

  const h = createHarness({
    files: {
      "Docs/SlowBackfill.pdf": slowDocPayload,
      "Moved/RecoveredTarget.pdf": missingPayload,
    },
    documents: [
      { id: "doc-slow", path: "Docs/SlowBackfill.pdf", kind: "pdf" },
      { id: "doc-missing", path: "Original/MissingSource.pdf", kind: "pdf", sha256: missingSha, byteSize: missingPayload.byteLength },
    ],
    onReadBinary: async (path) => {
      if (path === "Docs/SlowBackfill.pdf") {
        backfillStartedAt = performance.now();
        await wait(300);
      }
    },
    onGetFiles: () => {
      if (manualScanTriggeredAt > 0) {
        candidateQueries++;
        if (firstCandidateQueryAt === 0) firstCandidateQueryAt = performance.now();
      }
    },
  });

  await h.plugin.onload();
  h.fireLayoutReady();
  const waitStart = Date.now() + 2000;
  while (backfillStartedAt === 0 && Date.now() < waitStart) await wait(5);

  manualScanTriggeredAt = performance.now();
  const manualScanPromise = (h.plugin as any).reconcileMissingSources(false);
  await manualScanPromise;
  const candidateQueryDelayMs = firstCandidateQueryAt > 0
    ? Math.round((firstCandidateQueryAt - manualScanTriggeredAt) * 10) / 10
    : -1;
  const recoveredDoc = h.plugin.store.documents.find((d) => d.id === "doc-missing");
  h.plugin.onunload();

  const passed = backfillStartedAt > 0
    && candidateQueries > 0
    && candidateQueryDelayMs >= 0
    && candidateQueryDelayMs < 50
    && recoveredDoc?.path === "Moved/RecoveredTarget.pdf"
    && !recoveredDoc?.missing;

  return {
    id: "A5",
    name: "manual-scan-not-blocked-by-backfill",
    passed,
    candidateQueries,
    candidateQueryDelayMs,
    recoveredPath: recoveredDoc?.path ?? null,
    recoveredMissing: recoveredDoc?.missing ?? null,
  };
}

async function runA6() {
  document.querySelectorAll(".ms-modal-bg").forEach((node) => node.remove());
  notices.length = 0;
  const dupBytes = new TextEncoder().encode("ambiguous-source-payload");
  const dupSha = sha256Hex(dupBytes);
  const h = createHarness({
    files: {
      "CopyA/Target.pdf": dupBytes,
      "CopyB/Target.pdf": dupBytes,
    },
    documents: [
      { id: "doc-ambig", path: "Origin/Target.pdf", kind: "pdf", sha256: dupSha, byteSize: dupBytes.byteLength },
    ],
  });

  await h.plugin.onload();
  // Invoke recover-document-sources BEFORE onLayoutReady fires!
  const noticesBefore = notices.length;
  h.app.commands.executeCommandById("margin-study:recover-document-sources");
  const deadline = Date.now() + 2000;
  let modalTitle = "";
  let modalHasOrigin = false;
  while (Date.now() < deadline) {
    const modal = document.querySelector(".ms-modal-bg .ms-modal");
    if (modal) {
      modalTitle = modal.querySelector("h3")?.textContent?.trim() ?? "";
      modalHasOrigin = (modal.textContent ?? "").includes("Origin/Target.pdf");
      break;
    }
    await wait(15);
  }
  const emittedNotices = notices.slice(noticesBefore);
  const falseEmptyNotice = emittedNotices.some((n) => n.includes("没有需要手动选择的原文档来源"));
  h.plugin.onunload();
  document.querySelectorAll(".ms-modal-bg").forEach((node) => node.remove());

  const passed = !falseEmptyNotice
    && modalTitle === "待恢复的原文档"
    && modalHasOrigin;

  return {
    id: "A6",
    name: "recover-command-before-layout-ready",
    passed,
    falseEmptyNotice,
    emittedNotices,
    modalTitle,
    modalHasOrigin,
  };
}

async function runA7() {
  const h = createHarness();
  const inflation = watchWorkerInflation();
  await h.plugin.onload();
  const [doc1, doc2] = await Promise.all([
    loadPdf(makeSimplePdf("MultiDocOne")),
    loadPdf(makeSimplePdf("MultiDocTwo")),
  ]);
  const inflationsAfterOpenTwo = inflation.attempts();
  const stateBothOpen = getPdfWorkerMemoryState();

  // Close first PDF while second stays open -> must NOT clear workerCode
  await doc1.destroy();
  const stateAfterFirstClose = getPdfWorkerMemoryState();
  const doc2TextAfterFirstClose = (await (await doc2.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");

  // Close last PDF -> MUST clear workerCode and workerLoadPromise
  await doc2.destroy();
  const stateAfterLastClose = getPdfWorkerMemoryState();

  // 重开 PDF 时重新解压一次内置 Worker。
  const doc3 = await loadPdf(makeSimplePdf("ReopenedDocThree"));
  const inflationsAfterReopen = inflation.attempts();
  const doc3Text = (await (await doc3.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
  await doc3.destroy();
  const stateAfterThirdClose = getPdfWorkerMemoryState();
  const workerReads = h.getWorkerReadCount();
  inflation.restore();
  h.plugin.onunload();

  const passed = workerReads === 0
    && inflationsAfterOpenTwo === 1
    && stateBothOpen.hasWorkerCode === true
    && stateBothOpen.activePdfCount === 2
    && stateAfterFirstClose.hasWorkerCode === true
    && stateAfterFirstClose.hasLoadPromise === true
    && stateAfterFirstClose.activePdfCount === 1
    && doc2TextAfterFirstClose.includes("MultiDocTwo")
    && stateAfterLastClose.hasWorkerCode === false
    && stateAfterLastClose.hasLoadPromise === false
    && stateAfterLastClose.activePdfCount === 0
    && inflationsAfterReopen === 2
    && doc3Text.includes("ReopenedDocThree")
    && stateAfterThirdClose.hasWorkerCode === false
    && stateAfterThirdClose.hasLoadPromise === false
    && stateAfterThirdClose.activePdfCount === 0;

  return {
    id: "A7",
    name: "release-worker-code-on-last-pdf-close",
    passed,
    workerReads,
    inflationsAfterOpenTwo,
    stateBothOpen,
    stateAfterFirstClose,
    doc2TextAfterFirstClose,
    stateAfterLastClose,
    inflationsAfterReopen,
    doc3Text,
    stateAfterThirdClose,
  };
}

async function runA8() {
  const h = createHarness();
  await h.plugin.onload();
  try {
    const scenarios = [];
    for (const materializesOnWake of [true, false]) {
      const events: string[] = [];
      const leaf = {
        app: h.app,
        isDeferred: true,
        view: { getViewType: () => VIEW_TYPE_STUDY_WORKSPACE },
        async loadIfDeferred() {
          events.push("wake");
          await wait();
          if (materializesOnWake) materialize();
        },
        async setViewState(state: { type: string; active: boolean }) {
          if (state.type !== VIEW_TYPE_STUDY_WORKSPACE || !state.active) throw new Error("错误的视图状态");
          events.push("reset");
          window.setTimeout(materialize, 10);
        },
      };
      const materialize = () => {
        const view = new StudyWorkspaceView(leaf as any, h.plugin);
        view.showStudyHome = () => { events.push("home"); };
        leaf.view = view;
        leaf.isDeferred = false;
      };
      h.app.workspace.getLeavesOfType = (type: string) => type === VIEW_TYPE_STUDY_WORKSPACE ? [leaf] : [];
      h.app.workspace.revealLeaf = async (revealed: unknown) => { if (revealed === leaf) events.push("reveal"); };
      h.app.workspace.setActiveLeaf = (active: unknown) => { if (active === leaf) events.push("activate"); };

      const view = await h.plugin.openStudyWorkspace();
      const expected = materializesOnWake ? "wake,home,reveal,activate" : "wake,reset,home,reveal,activate";
      const passed = view instanceof StudyWorkspaceView && view === leaf.view && !leaf.isDeferred && events.join(",") === expected;
      scenarios.push({ materializesOnWake, passed, events });
      view.containerEl.remove();
    }
    return { id: "A8", name: "restore-deferred-study-workspace", passed: scenarios.every(s => s.passed), scenarios };
  } finally {
    h.plugin.onunload();
  }
}

(window as any).runAll = async () => {
  const results = [
    await runA1(),
    await runA2(),
    await runA3(),
    await runA4(),
    await runA5(),
    await runA6(),
    await runA7(),
    await runA8(),
  ];
  return {
    passed: results.every((r) => r.passed) && runtimeErrors.length === 0,
    passedCount: results.filter((r) => r.passed).length,
    totalCount: results.length,
    runtimeErrors,
    results,
  };
};
(window as any).ready = true;
`;

try {
  await writeFile(join(temporary, "obsidian-fixture.ts"), (await readFile(join(workspaceDir, "obsidian-fixture.txt"), "utf8")).replaceAll("__PROJECT__", project));
  await writeFile(join(temporary, "lazy-worker-fixture.ts"), fixtureSource);
  await writeFile(join(temporary, "fakeMammoth.ts"), await readFile(join(project, "src/documents/acceptance-fixtures/fakeMammoth.txt"), "utf8"));
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('network unused');}export function createServer(){throw new Error('server unused');}");
  await writeFile(
    join(temporary, "crypto.ts"),
    `import { sha256Hex } from "${project}/src/utils/sha256";\nexport function createHash(){let buf=new Uint8Array(0);return{update(v:any){const chunk=typeof v==="string"?new TextEncoder().encode(v):new Uint8Array(v);const next=new Uint8Array(buf.length+chunk.length);next.set(buf,0);next.set(chunk,buf.length);buf=next;return this;},digest(){return sha256Hex(buf);}};}\nexport function randomBytes(n:number){return{toString(){return "0".repeat(n*2);}};}\n`,
  );
  await writeFile(
    join(temporary, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>MarginStudy OPT-PERF-01 acceptance</title><main id="fixtures"></main><script type="module" src="/fixture.js"></script>',
  );

  await build({
    entryPoints: [join(temporary, "lazy-worker-fixture.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    external: ["canvas"],
    plugins: [{
      name: "lazy-worker-host-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
      },
    }],
  });

  const allowed = new Set(["index.html", "fixture.js"]);
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
    if (!allowed.has(name)) { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8");
    res.end(await readFile(join(temporary, name)));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const session = `marginstudy-lazy-worker-${process.pid}`;
  const browser = (...args) => runBrowser(session, ...args);

  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1200", "800");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    await browser("wait", "--fn", "window.ready === true");
    const report = JSON.parse((await browser("eval", "window.runAll()")).stdout);

    if (outPath) {
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, JSON.stringify(report, null, 2) + "\n");
    }

    console.log(`${report.passedCount}/${report.totalCount} OPT-PERF-01 startup lazy worker assertions passed (runtimeErrors=${report.runtimeErrors.length})`);
    for (const r of report.results) {
      console.log(`${r.passed ? "PASS" : "FAIL"} ${r.id} ${r.name}: ${JSON.stringify(r)}`);
    }
    if (!report.passed) {
      process.exitCode = 1;
    }
  } finally {
    await browser("close").catch(() => {});
    await new Promise((done) => server.close(done));
  }
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
