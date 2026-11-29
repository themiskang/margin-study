/**
 * [INPUT]: 依赖 MarginStudyPlugin、src/pdf/pdfjs.ts（真实 PDF.js Worker）、Store 与默认浏览器验收后端，零私有夹具依赖。
 * [OUTPUT]: 执行 OPT-PERF-01 4 项冷启动与惰性加载二值断言（A1–A4），支持 --out 输出 JSON 证据并按结果返回退出码。
 * [POS]: 常驻公开验收套件 startup-lazy-worker，验证冷启动 0 读取 pdf.worker.js、并发单飞加载、首次失败可恢复与卸载中止指纹扫描。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, copyFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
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
import { loadPdf, getPdfWorkerMemoryState } from "${project}/src/pdf/pdfjs";
import { sha256Hex } from "${project}/src/utils/sha256";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };

const wait = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
const runtimeErrors: string[] = [];
window.addEventListener("error", (e) => runtimeErrors.push(String(e.error ?? e.message)));
window.addEventListener("unhandledrejection", (e) => runtimeErrors.push(String(e.reason)));

let cachedWorkerText: string | null = null;
async function fetchWorkerText(): Promise<string> {
  if (cachedWorkerText === null) {
    const resp = await fetch("/pdf.worker.js");
    if (!resp.ok) throw new Error("Failed to fetch /pdf.worker.js: " + resp.status);
    cachedWorkerText = await resp.text();
  }
  return cachedWorkerText;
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
  workerReadHandler?: (attempt: number) => Promise<string>;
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
          return adapterFiles.has(p) || sources.has(p) || folders.has(p) || p.endsWith("/pdf.worker.js");
        },
        async read(p: string) {
          if (p.endsWith("/pdf.worker.js")) {
            workerReadCount++;
            if (options.workerReadHandler) return await options.workerReadHandler(workerReadCount);
            return await fetchWorkerText();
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
  await fetchWorkerText(); // warm HTTP cache so network fetch does not skew disk-read simulation
  const h = createHarness({
    workerReadHandler: async () => {
      await wait(300);
      return await fetchWorkerText();
    },
  });
  const t0 = performance.now();
  await h.plugin.onload();
  const onloadMs = Math.round((performance.now() - t0) * 10) / 10;
  const workerReads = h.getWorkerReadCount();
  h.plugin.onunload();
  const passed = workerReads === 0 && onloadMs < 150;
  return {
    id: "A1",
    name: "cold-start-zero-worker-read",
    passed,
    workerReads,
    onloadMs,
    thresholdMs: 150,
  };
}

async function runA2() {
  const h = createHarness({
    workerReadHandler: async () => {
      await wait(40);
      return await fetchWorkerText();
    },
  });
  await h.plugin.onload();
  const workerReadsAfterOnload = h.getWorkerReadCount();
  const bytes1 = makeSimplePdf("SingleFlightDocOne");
  const bytes2 = makeSimplePdf("SingleFlightDocTwo");
  const [doc1, doc2] = await Promise.all([loadPdf(bytes1), loadPdf(bytes2)]);
  try {
    const t1 = (await (await doc1.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
    const t2 = (await (await doc2.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
    const workerReadsAfterLoad = h.getWorkerReadCount();
    const passed = workerReadsAfterOnload === 0
      && workerReadsAfterLoad === 1
      && doc1.numPages === 1
      && doc2.numPages === 1
      && t1.includes("SingleFlightDocOne")
      && t2.includes("SingleFlightDocTwo");
    return {
      id: "A2",
      name: "first-pdf-concurrent-single-flight",
      passed,
      workerReadsAfterOnload,
      workerReadsAfterLoad,
      numPages: [doc1.numPages, doc2.numPages],
      texts: [t1, t2],
    };
  } finally {
    await doc1.destroy().catch(() => {});
    await doc2.destroy().catch(() => {});
    h.plugin.onunload();
  }
}

async function runA3() {
  const h = createHarness({
    workerReadHandler: async (attempt) => {
      if (attempt === 1) throw new Error("Simulated transient pdf.worker.js read failure");
      return await fetchWorkerText();
    },
  });
  await h.plugin.onload();
  const bytes = makeSimplePdf("RetryRecoveryDoc");
  let firstError = "";
  try {
    await loadPdf(bytes.slice(0));
  } catch (error) {
    firstError = String(error);
  }
  const readsAfterFirst = h.getWorkerReadCount();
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
  const readsAfterRetry = h.getWorkerReadCount();
  h.plugin.onunload();
  const passed = firstError.includes("Simulated transient")
    && readsAfterFirst === 1
    && readsAfterRetry === 2
    && !retryError
    && retryNumPages === 1
    && retryText.includes("RetryRecoveryDoc");
  return {
    id: "A3",
    name: "first-read-failure-recoverable",
    passed,
    firstError,
    readsAfterFirst,
    readsAfterRetry,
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
  const h = createHarness({
    workerReadHandler: async () => await fetchWorkerText(),
  });
  await h.plugin.onload();
  const [doc1, doc2] = await Promise.all([
    loadPdf(makeSimplePdf("MultiDocOne")),
    loadPdf(makeSimplePdf("MultiDocTwo")),
  ]);
  const readsAfterOpenTwo = h.getWorkerReadCount();
  const stateBothOpen = getPdfWorkerMemoryState();

  // Close first PDF while second stays open -> must NOT clear workerCode
  await doc1.destroy();
  const stateAfterFirstClose = getPdfWorkerMemoryState();
  const doc2TextAfterFirstClose = (await (await doc2.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");

  // Close last PDF -> MUST clear workerCode and workerLoadPromise
  await doc2.destroy();
  const stateAfterLastClose = getPdfWorkerMemoryState();

  // Reopen another PDF -> MUST re-read pdf.worker.js exactly once and work normally
  const doc3 = await loadPdf(makeSimplePdf("ReopenedDocThree"));
  const readsAfterReopen = h.getWorkerReadCount();
  const doc3Text = (await (await doc3.getPage(1)).getTextContent()).items.map((i: any) => i.str).join("");
  await doc3.destroy();
  const stateAfterThirdClose = getPdfWorkerMemoryState();
  h.plugin.onunload();

  const passed = readsAfterOpenTwo === 1
    && stateBothOpen.hasWorkerCode === true
    && stateBothOpen.activePdfCount === 2
    && stateAfterFirstClose.hasWorkerCode === true
    && stateAfterFirstClose.hasLoadPromise === true
    && stateAfterFirstClose.activePdfCount === 1
    && doc2TextAfterFirstClose.includes("MultiDocTwo")
    && stateAfterLastClose.hasWorkerCode === false
    && stateAfterLastClose.hasLoadPromise === false
    && stateAfterLastClose.activePdfCount === 0
    && readsAfterReopen === 2
    && doc3Text.includes("ReopenedDocThree")
    && stateAfterThirdClose.hasWorkerCode === false
    && stateAfterThirdClose.hasLoadPromise === false
    && stateAfterThirdClose.activePdfCount === 0;

  return {
    id: "A7",
    name: "release-worker-code-on-last-pdf-close",
    passed,
    readsAfterOpenTwo,
    stateBothOpen,
    stateAfterFirstClose,
    doc2TextAfterFirstClose,
    stateAfterLastClose,
    readsAfterReopen,
    doc3Text,
    stateAfterThirdClose,
  };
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
  await copyFile(join(project, "pdf.worker.js"), join(temporary, "pdf.worker.js"));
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

  const allowed = new Set(["index.html", "fixture.js", "pdf.worker.js"]);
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
