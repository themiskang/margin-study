/**
 * [INPUT]: 验收套件入口、运行模式、并发配置与公开套件下限。
 * [OUTPUT]: 套件日志、按注册表顺序汇总的三态验收结果、慢套件 Top-10 与 CI 摘要。
 * [POS]: 构建门禁与验收套件的统一分级并发调度入口（Stage 1 串行构建 + Stage 2 纯 Node 并发池 + Stage 3 浏览器受控并发 + 按次独占 esbuild 临时缓存）。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {spawn} from "node:child_process";
import {rmSync} from "node:fs";
import {appendFile,mkdir,mkdtemp,readFile,writeFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {join,resolve,relative,sep} from "node:path";
import {availableParallelism,tmpdir} from "node:os";
import {missingPrivateFixture,missingPrivateFixtureExitCode,privateFixture,requirePrivateFixture} from "./verify/fixtures.mjs";
import {isEgoBrowserBackend,resolveBrowserBinaryName} from "./verify/browser-backend.mjs";
const root=fileURLToPath(new URL("../",import.meta.url));
// 证据护栏：默认写到临时目录，禁止默认覆盖 evidence/（2026-11-06 事故：14 个套件日志被覆盖）。
const defaultDir=`${tmpdir()}${sep}marginstudy-verify-${Date.now()}`;
const outDir=resolve(root,process.env.MARGINSTUDY_VERIFY_DIR||defaultDir);
if(outDir.startsWith(resolve(root,"evidence")+sep)&&process.env.MARGINSTUDY_ALLOW_EVIDENCE!=="1")throw new Error(`拒绝写入 evidence/：${relative(root,outDir)}；如确有需要设 MARGINSTUDY_ALLOW_EVIDENCE=1`);
const output=pathToFileURL(outDir+sep);
await mkdir(output,{recursive:true});
console.log(`verify output: ${relative(root,outDir)}`);
const automatedSuites=[
  ["typecheck","node_modules/typescript/bin/tsc","--noEmit"],
  ["build","esbuild.config.mjs","production"],
  ["build-determinism","scripts/verify/build-determinism-acceptance.mjs"],
  ["ego-harness-parity","scripts/verify/ego-harness-parity-acceptance.mjs"],
  ["pdf-save","scripts/verify/pdf-save-acceptance.mjs"],
  ["pdf-pinch-zoom","scripts/verify/pdf-pinch-zoom-acceptance.mjs"],
  ["pdf-wheel-zoom-and-initial-fit","scripts/verify/pdf-wheel-zoom-and-initial-fit-acceptance.mjs"],
  ["pdf-zoom-scroll-perf","scripts/verify/pdf-zoom-scroll-perf-acceptance.mjs"],
  ["pdf-zoom-flicker","scripts/verify/pdf-zoom-flicker-acceptance.mjs"],
  ["standalone-pdf-annot-toc","scripts/verify/standalone-pdf-annot-toc-acceptance.mjs"],
  ["pdf-excerpt-to-mindmap-review","scripts/verify/pdf-excerpt-to-mindmap-review-acceptance.mjs"],
  ["mindmap-link-focus-and-visible-cloze","scripts/verify/mindmap-link-focus-and-visible-cloze-acceptance.mjs"],
  ["page-menu-categorization","scripts/verify/page-menu-categorization-acceptance.mjs"],
  ["markdown-entry-and-excerpt-toggle","scripts/verify/markdown-entry-and-excerpt-toggle-acceptance.mjs"],
  ["markdown-gif-mindmap-excerpt","scripts/verify/markdown-gif-mindmap-excerpt-acceptance.mjs"],
  ["markdown-reader-images","scripts/verify/markdown-reader-images-acceptance.mjs"],
  ["workspace-icon","scripts/verify/workspace-icon-acceptance.mjs"],
  ["pdf-render-cache","scripts/verify/pdf-render-cache-acceptance.mjs"],
  ["pdf-selection-boundary","scripts/verify/pdf-selection-boundary-acceptance.mjs"],
  ["pdf-hw-eraser","src/pdf/hw-eraser-acceptance.mjs"],
  ["word-hw-eraser","src/word/hw-eraser-acceptance.mjs"],
  ["review","src/review/acceptance.mjs","--audit"],
  ["pending","src/review/pending-acceptance.mjs"],
  ["decks","src/review/deck-acceptance.mjs"],
  ["review-a20","src/review/a20-acceptance.mjs"],
  ["review-a21","src/review/a21-acceptance.mjs"],
  ["model-l3","src/model/l3-acceptance.mjs"],
  ["drag-save","src/model/drag-save-acceptance.mjs"],
  ["media-migration","src/model/media-migration-acceptance.mjs"],
  ["runtime-storage-bloat","scripts/verify/runtime-storage-bloat-acceptance.mjs"],
  ["model-additive","src/model/additive-acceptance.mjs"],
  ["model-duplicate-ids","src/model/duplicate-ids-acceptance.mjs"],
  ["model-a28","src/model/a28-acceptance.mjs"],
  ["model-schema-migration","src/model/schema-migration-acceptance.mjs"],
  ["merge-d4-02-concurrent-writes","scripts/verify/annotation-merge-d4/02-concurrent-writes.mjs"],
  ["merge-d4-02b-same-pen-concurrent-edit","scripts/verify/annotation-merge-d4/02b-same-pen-concurrent-edit.mjs"],
  ["merge-d4-03-recovery-same-store","scripts/verify/annotation-merge-d4/03-recovery-same-store.mjs"],
  ["merge-d4-04-shared-host-replay","scripts/verify/annotation-merge-d4/04-shared-host-replay.mjs"],
  ["merge-d4-05-shared-pen-single-unbind","scripts/verify/annotation-merge-d4/05-shared-pen-single-unbind.mjs"],
  ["merge-d4-07-forked-host-keeps-remote-pen","scripts/verify/annotation-merge-d4/07-forked-host-keeps-remote-pen.mjs"],
  ["merge-d4-key-order-invariance","scripts/verify/annotation-merge-d4/key-order-invariance.mjs"],
  ["refs-b4-01-load","scripts/verify/annotation-refs/b4-01-load.mjs"],
  ["refs-b4-02-retain-and-render","scripts/verify/annotation-refs/b4-02-retain-and-render.mjs"],
  ["refs-b4-03-switch-layer","scripts/verify/annotation-refs/b4-03-switch-layer.mjs"],
  ["refs-b4-04-export","scripts/verify/annotation-refs/b4-04-export.mjs"],
  ["refs-b4-05-shared-missing-layer","scripts/verify/annotation-refs/b4-05-shared-missing-layer.mjs"],
  ["refs-b4-06-rebind-and-delete","scripts/verify/annotation-refs/b4-06-rebind-and-delete.mjs"],
  ["refs-b5-01-counts","scripts/verify/annotation-refs/b5-01-counts.mjs"],
  ["refs-b5-02-old-key","scripts/verify/annotation-refs/b5-02-old-key.mjs"],
  ["refs-b5-03-binding","scripts/verify/annotation-refs/b5-03-binding.mjs"],
  ["refs-b5-04-target-conflict","scripts/verify/annotation-refs/b5-04-target-conflict.mjs"],
  ["refs-b5-05-rollback","scripts/verify/annotation-refs/b5-05-rollback.mjs"],
  ["refs-b5-06-two-moves","scripts/verify/annotation-refs/b5-06-two-moves.mjs"],
  ["refs-b5-07-draft-survives-rename","scripts/verify/annotation-refs/b5-07-draft-survives-rename.mjs"],
  ["refs-b5-08-merge-tx-survives-rename","scripts/verify/annotation-refs/b5-08-merge-tx-survives-rename.mjs"],
  ["refs-b5-09-prefix-collision","scripts/verify/annotation-refs/b5-09-prefix-collision.mjs"],
  ["refs-b5-10-same-count-corrupted-content","scripts/verify/annotation-refs/invariant-r/b5-10-same-count-corrupted-content.mjs"],
  ["refs-b5-11-quota-prune-other-doc","scripts/verify/annotation-refs/invariant-r/b5-11-quota-prune-other-doc.mjs"],
  ["refs-b5-12-startup-read-error-keeps-log","scripts/verify/annotation-refs/invariant-r/b5-12-startup-read-error-keeps-log.mjs"],
  ["refs-b5-13-folder-move-external-sidecar","scripts/verify/annotation-refs/invariant-r/b5-13-folder-move-external-sidecar.mjs"],
  ["refs-b5-14-rename-rollback-durable","scripts/verify/annotation-refs/invariant-r/b5-14-rename-rollback-durable.mjs"],
  ["refs-b5-15-cold-start-two-branches","scripts/verify/annotation-refs/invariant-r/b5-15-cold-start-two-branches.mjs"],
  ["refs-b5-16-proof-from-disk-not-memory","scripts/verify/annotation-refs/invariant-r/b5-16-proof-from-disk-not-memory.mjs"],
  ["refs-b5-17-merge-short-key-collision","scripts/verify/annotation-refs/invariant-r/b5-17-merge-short-key-collision.mjs"],
  ["refs-b5-18-merge-silent-write-loss","scripts/verify/annotation-refs/invariant-r/b5-18-merge-silent-write-loss.mjs"],
  ["refs-b5-19-tombstone-gc-requires-proof","scripts/verify/annotation-refs/invariant-r/b5-19-tombstone-gc-requires-proof.mjs"],
  ["refs-b5-20-disk-proof-checks-local-events","scripts/verify/annotation-refs/invariant-r/b5-20-disk-proof-checks-local-events.mjs"],
  ["refs-b5-21-sidecar-rollback-silent-write-loss","scripts/verify/annotation-refs/invariant-r/b5-21-sidecar-rollback-silent-write-loss.mjs"],
  ["refs-b5-22-tombstone-cross-tx-proof","scripts/verify/annotation-refs/invariant-r/b5-22-tombstone-cross-tx-proof.mjs"],
  ["refs-b5-23-guard-bypass-forms","scripts/verify/annotation-refs/invariant-r/b5-23-guard-bypass-forms.mjs"],
  ["refs-b5-24-rollback-cross-writer","scripts/verify/annotation-refs/invariant-r/b5-24-rollback-cross-writer.mjs"],
  ["refs-b5-25-guard-controls","scripts/verify/annotation-refs/invariant-r/b5-25-guard-controls.mjs"],
  ["refs-b5-26-sidecar-scope","scripts/verify/annotation-refs/invariant-r/b5-26-sidecar-scope.mjs"],
  ["refs-b6-01-deleted-host-not-exported","scripts/verify/annotation-refs/export-roundtrip/b6-01-deleted-host-not-exported.mjs"],
  ["refs-b6-02-opacity-contract","scripts/verify/annotation-refs/export-roundtrip/b6-02-opacity-contract.mjs"],
  ["refs-b6-03-transform-after-move-scale","scripts/verify/annotation-refs/export-roundtrip/b6-03-transform-after-move-scale.mjs"],
  ["refs-b6-04-same-pipeline","scripts/verify/annotation-refs/export-roundtrip/b6-04-same-pipeline.mjs"],
  ["refs-b7-01-roundtrip-diff-zero","scripts/verify/annotation-refs/export-roundtrip/b7-01-roundtrip-diff-zero.mjs"],
  ["refs-b7-02-explicit-false-preserved","scripts/verify/annotation-refs/export-roundtrip/b7-02-explicit-false-preserved.mjs"],
  ["refs-b7-03-cross-vault-missing-refs","scripts/verify/annotation-refs/export-roundtrip/b7-03-cross-vault-missing-refs.mjs"],
  ["recovery-delete-guard","scripts/verify/recovery-delete-guard.mjs"],
  ["reference-opacity-guard","scripts/verify/reference-opacity-guard.mjs"],
  ["status-a28-ui","src/documents/a28-ui-acceptance.mjs"],
  ["mobile-sha256","src/model/sha256-acceptance.mjs"],
  ["study","src/study/acceptance.mjs"],
  ["study-ui","src/study/l3-ui-acceptance.mjs"],
  ["study-observed-ui","src/study/l4-ui-acceptance.mjs"],
  ["card-ink-ui","src/study/a16-ui-acceptance.mjs"],
  ["organize-ui","src/study/organize-ui-acceptance.mjs"],
  ["review-ui","src/review/ui-acceptance.mjs"],
  ["review-window-and-card-inline-note","scripts/verify/review-window-and-card-inline-note-acceptance.mjs"],
  ["review-all-modals-draggable","scripts/verify/review-all-modals-draggable-acceptance.mjs"],
  ["review-long","src/review/long-card-acceptance.mjs"],
  ["reader","src/documents/acceptance.mjs"],
  ["web-import","src/import/acceptance.mjs"],
  ["import-a29","src/import/a29-acceptance.mjs"],
  ["baidu-netdisk","src/import/baiduNetdisk-acceptance.mjs"],
  ["workspace","src/workspace/acceptance.mjs"],
  ["workspace-pane-recovery-and-jump","scripts/verify/workspace-pane-recovery-and-jump-acceptance.mjs"],
  ["workspace-mindmap-perf","scripts/verify/workspace-mindmap-perf-acceptance.mjs"],
  ["workspace-scenes","src/workspace/scene-acceptance.mjs"],
  ["workspace-occlusion-default","src/workspace/occlusion-default-acceptance.mjs"],
  ["workspace-a26","src/workspace/a26-acceptance.mjs"],
  ["workspace-clean-view-template","scripts/verify/clean-view-template-acceptance.mjs"],
  ["workspace-clean-view","scripts/verify/clean-view-acceptance.mjs"],
  ["pad-toolbar-layout","scripts/verify/pad-toolbar-layout-acceptance.mjs"],
  ["yan-r2-r10-surfaces","scripts/verify/yan-r2-r10-surfaces-acceptance.mjs"],
  ["anchor-lifecycle-navigation","scripts/verify/anchor-lifecycle-navigation-acceptance.mjs"],
  ["mindmap-layout","src/mindmap/layout-acceptance.mjs"],
  ["mindmap-a18","src/mindmap/a18-acceptance.mjs"],
  ["mindmap-a19","src/mindmap/a19-acceptance.mjs"],
  ["mindmap-ink-export","src/mindmap/handwriting-acceptance.mjs"],
  ["mindmap-edit-interaction","scripts/verify/mindmap-edit-interaction-acceptance.mjs"],
  ["mindmap-mouse-mode","scripts/verify/mindmap-mouse-mode-acceptance.mjs"],
  ["mindmap-edge-interaction","scripts/verify/mindmap-edge-interaction-acceptance.mjs"],
  ["mindmap-edge-style","scripts/verify/mindmap-edge-style-acceptance.mjs"],
  ["mindmap-edge-ports","scripts/verify/mindmap-edge-ports-acceptance.mjs"],
  ["mindmap-branch-layout","scripts/verify/mindmap-branch-layout-acceptance.mjs"],
  ["mindmap-branch-style-panel","scripts/verify/mindmap-branch-style-panel-acceptance.mjs"],
  ["mindmap-orderly-branch","scripts/verify/mindmap-orderly-branch-acceptance.mjs"],
  ["mindmap-excerpt-stability","scripts/verify/mindmap-excerpt-stability-acceptance.mjs"],
  ["mindmap-parent-target","scripts/verify/mindmap-parent-target-acceptance.mjs"],
  ["excerpt-follow-last","scripts/verify/excerpt-follow-last-acceptance.mjs"],
  ["mindmap-follow-flag-and-tidy","scripts/verify/mindmap-follow-flag-and-tidy-acceptance.mjs"],
  ["card-flow","src/export/cardFlow-acceptance.mjs"],
  ["card-pdf-word-export","scripts/verify/card-pdf-word-export-acceptance.mjs"],
  ["cards-review-selection-export-ui","scripts/verify/cards-review-selection-export-ui-acceptance.mjs"],
  ["ai","src/ai/acceptance.mjs"],
  ["ai-http429-resilience","scripts/verify/ai-http429-resilience-acceptance.mjs"],
  ["ai-a23","src/ai/a23-acceptance.mjs"],
  ["ai-a24","src/ai/a24-acceptance.mjs"],
  ["ai-a27","src/ai/a27-acceptance.mjs"],
  ["ai-condense","src/ai/condense-acceptance.mjs"],
  ["claudian","src/ai/claudian-acceptance.mjs"],
  ["ai-ui","src/ai/ui-acceptance.mjs"],
  ["research","src/research/acceptance.mjs"],
  ["search-features","src/search/feature-acceptance.mjs"],
  ["search-global","src/search/global-acceptance.mjs"],
  ["apkg","src/export/apkg-acceptance.mjs"],
  ["study-set-export","src/export/studySet-acceptance.mjs"],
  ["study-set-export-ui","src/export/studySet-ui-acceptance.mjs"],
  ["study-set-import","src/export/studySetImport-acceptance.mjs"],
  ["free-excerpt-and-edge-model","scripts/verify/free-excerpt-and-edge-model-acceptance.mjs"],
  ["scanned-pdf-region-edge","scripts/verify/scanned-pdf-region-edge-acceptance.mjs"],
  ["lasso-model-binding","scripts/verify/lasso-model-binding-acceptance.mjs"],
  ["lasso-ui-workflow","scripts/verify/lasso-ui-workflow-acceptance.mjs"],
  ["reader-tool-sync-and-lasso-excerpt","scripts/verify/reader-tool-sync-and-lasso-excerpt-acceptance.mjs"],
  ["pdf-nested-region-occlusion","scripts/verify/pdf-nested-region-occlusion-acceptance.mjs"],
  ["edit-highlight-selection","scripts/verify/edit-highlight-selection-acceptance.mjs"],
  ["nested-text-cloze","scripts/verify/nested-text-cloze-acceptance.mjs"],
  ["second-pass-selection-cloze","scripts/verify/second-pass-selection-cloze-acceptance.mjs"],
  ["precision-occlusion-cloze-dblclick","scripts/verify/precision-occlusion-cloze-dblclick-acceptance.mjs"],
  ["lasso-dblclick-nested-cloze-mask-and-click-mode","scripts/verify/lasso-dblclick-nested-cloze-mask-and-click-mode-acceptance.mjs"],
  ["reader-shortcuts-and-wheel-zoom","scripts/verify/reader-shortcuts-and-wheel-zoom-acceptance.mjs"],
  ["quiet-menus-side-note-and-custom-pop","scripts/verify/quiet-menus-side-note-and-custom-pop-acceptance.mjs"],
  ["merge-annotation-parity","scripts/verify/merge-annotation-parity-acceptance.mjs"],
  ["merge-document-undo","scripts/verify/merge-document-undo-acceptance.mjs"],
  ["annot-threshold","scripts/verify/annot-threshold-acceptance.mjs"],
  ["annot-undo-atomicity","scripts/verify/annot-undo-atomicity-acceptance.mjs"],
  ["html-rect-precision-and-note-sync","scripts/verify/html-rect-precision-and-note-sync-acceptance.mjs"],
  ["workspace-annot-undo-e2e","scripts/verify/workspace-annot-undo-e2e-acceptance.mjs"],
  ["select-vs-highlight","scripts/verify/select-vs-highlight-acceptance.mjs"],
  ["excerpt-popup-contrast","scripts/verify/excerpt-popup-contrast-acceptance.mjs"],
  ["excerpt-popup-and-toast-hygiene","scripts/verify/excerpt-popup-and-toast-hygiene-acceptance.mjs"],
  ["cloze-workflow","scripts/verify/cloze-workflow-acceptance.mjs"],
  ["reader-swipe-guard","scripts/verify/reader-swipe-guard-acceptance.mjs"],
  ["startup-behavior","scripts/verify/startup-behavior-acceptance.mjs"],
  ["reader-goto-race","scripts/verify/reader-goto-race-acceptance.mjs"],
  ["study-home-visual","scripts/verify/study-home-visual-acceptance.mjs"],
  ["canvas-and-deck-delete","scripts/verify/canvas-and-deck-delete-acceptance.mjs"],
  ["library-folder-tree","scripts/verify/library-folder-tree-acceptance.mjs"],
  ["startup-lazy-worker","scripts/verify/startup-lazy-worker-acceptance.mjs"],
  ["pdf-worker-lazy-assets","scripts/verify/pdf-worker-lazy-assets-acceptance.mjs"],
  ["plugin-install-resilience","scripts/verify/plugin-install-resilience-acceptance.mjs"],
  ["toc-mindmap-dedup","scripts/verify/toc-mindmap-dedup-acceptance.mjs"],
  ["toc-tooltip","scripts/verify/toc-tooltip-acceptance.mjs"],
  ["card-title-fallback","scripts/verify/card-title-fallback-acceptance.mjs"],
  ["card-editor-proportion-and-dblclick","scripts/verify/card-editor-proportion-and-dblclick-acceptance.mjs"],
  ["card-delete-and-node-menu","scripts/verify/card-delete-and-node-menu-acceptance.mjs"],
  ["workspace-chrome-visual","scripts/verify/workspace-chrome-visual-acceptance.mjs"],
  ["html-highlight-contrast","scripts/verify/html-highlight-contrast-acceptance.mjs"],
  ["docx-native-parser","scripts/verify/docx-native-parser-acceptance.mjs"],
  ["mobile-vertical-split","scripts/verify/mobile-vertical-split-acceptance.mjs"],
  ["css-containment","scripts/verify/css-containment-acceptance.mjs"],
  ["perf-benchmark","scripts/verify/perf-benchmark-acceptance.mjs"],
  ["full-workflow-e2e","scripts/verify/full-workflow-e2e-acceptance.mjs"],
  ["plugin-compat","scripts/verify/plugin-compat-acceptance.mjs"],
];
const replaySuites=[
  ["document-more","scripts/verify/compare-document-more-evidence.py"],
  ["navigation","scripts/verify/compare-navigation-evidence.py"],
  ["pdf-crop","scripts/verify/compare-pdf-crop-evidence.py"],
  ["pen-undo","scripts/verify/compare-pen-undo-evidence.py"],
  ["read-settings","scripts/verify/compare-read-settings-evidence.py"],
];
const STAGE1_SERIAL_SUITES=new Set([
  "typecheck",
  "build",
  "build-determinism",
]);
const BROWSER_SUITES=new Set([
  "pdf-selection-boundary",
  "ego-harness-parity",
  "pdf-pinch-zoom",
  "pdf-wheel-zoom-and-initial-fit",
  "pdf-zoom-scroll-perf",
  "pdf-zoom-flicker",
  "standalone-pdf-annot-toc",
  "pdf-excerpt-to-mindmap-review",
  "mindmap-link-focus-and-visible-cloze",
  "page-menu-categorization",
  "markdown-entry-and-excerpt-toggle",
  "markdown-gif-mindmap-excerpt",
  "markdown-reader-images",
  "workspace-icon",
  "pdf-render-cache",
  "pdf-hw-eraser",
  "word-hw-eraser",
  "review-a20",
  "review-a21",
  "reference-opacity-guard",
  "status-a28-ui",
  "study-ui",
  "study-observed-ui",
  "card-ink-ui",
  "organize-ui",
  "review-ui",
  "review-window-and-card-inline-note",
  "review-all-modals-draggable",
  "review-long",
  "reader",
  "web-import",
  "workspace",
  "workspace-pane-recovery-and-jump",
  "workspace-mindmap-perf",
  "workspace-clean-view",
  "pad-toolbar-layout",
  "yan-r2-r10-surfaces",
  "anchor-lifecycle-navigation",
  "mindmap-a18",
  "mindmap-a19",
  "mindmap-ink-export",
  "mindmap-edit-interaction",
  "mindmap-mouse-mode",
  "mindmap-edge-interaction",
  "mindmap-edge-style",
  "mindmap-edge-ports",
  "mindmap-branch-layout",
  "mindmap-branch-style-panel",
  "mindmap-orderly-branch",
  "mindmap-excerpt-stability",
  "mindmap-parent-target",
  "excerpt-follow-last",
  "mindmap-follow-flag-and-tidy",
  "card-flow",
  "card-pdf-word-export",
  "cards-review-selection-export-ui",
  "ai-ui",
  "research",
  "search-features",
  "search-global",
  "study-set-export-ui",
  "free-excerpt-and-edge-model",
  "scanned-pdf-region-edge",
  "lasso-ui-workflow",
  "reader-tool-sync-and-lasso-excerpt",
  "pdf-nested-region-occlusion",
  "edit-highlight-selection",
  "nested-text-cloze",
  "second-pass-selection-cloze",
  "precision-occlusion-cloze-dblclick",
  "lasso-dblclick-nested-cloze-mask-and-click-mode",
  "reader-shortcuts-and-wheel-zoom",
  "quiet-menus-side-note-and-custom-pop",
  "merge-document-undo",
  "annot-threshold",
  "annot-undo-atomicity",
  "html-rect-precision-and-note-sync",
  "workspace-annot-undo-e2e",
  "select-vs-highlight",
  "excerpt-popup-contrast",
  "excerpt-popup-and-toast-hygiene",
  "cloze-workflow",
  "reader-swipe-guard",
  "startup-behavior",
  "reader-goto-race",
  "study-home-visual",
  "canvas-and-deck-delete",
  "library-folder-tree",
  "startup-lazy-worker",
  "pdf-worker-lazy-assets",
  "plugin-install-resilience",
  "toc-mindmap-dedup",
  "toc-tooltip",
  "card-title-fallback",
  "card-editor-proportion-and-dblclick",
  "card-delete-and-node-menu",
  "workspace-chrome-visual",
  "html-highlight-contrast",
  "docx-native-parser",
  "mobile-vertical-split",
  "css-containment",
  "perf-benchmark",
  "full-workflow-e2e",
  "plugin-compat",
]);
// Longest-processing-time-first priority for browser pool scheduling (output order stays strictly registry-ordered).
const BROWSER_LPT_ORDER=[
  "pad-toolbar-layout",
  "reader",
  "workspace",
  "pdf-pinch-zoom",
  "select-vs-highlight",
  "reader-goto-race",
  "review-ui",
  "study-home-visual",
  "workspace-chrome-visual",
  "ai-ui",
  "mindmap-ink-export",
  "yan-r2-r10-surfaces",
  "anchor-lifecycle-navigation",
  "workspace-annot-undo-e2e",
  "workspace-clean-view",
  "reader-swipe-guard",
  "review-a21",
  "annot-threshold",
  "lasso-ui-workflow",
  "ego-harness-parity",
  "review-long",
  "review-a20",
  "card-ink-ui",
  "merge-document-undo",
  "startup-behavior",
];
const BROWSER_LPT_RANK=new Map(BROWSER_LPT_ORDER.map((name,index)=>[name,index]));
const NODE_LPT_ORDER=[
  "refs-b5-23-guard-bypass-forms",
  "refs-b5-25-guard-controls",
  "drag-save",
  "media-migration",
  "model-schema-migration",
  "merge-annotation-parity",
  "recovery-delete-guard",
];
const NODE_LPT_RANK=new Map(NODE_LPT_ORDER.map((name,index)=>[name,index]));

function parseConcurrency(raw,fallback){
  if(raw===undefined||raw==="")return fallback;
  const parsed=Number.parseInt(raw,10);
  return Number.isFinite(parsed)&&parsed>=1?parsed:fallback;
}

const options=process.argv.slice(2);
const strict=options.includes("--strict")||process.env.VERIFY_STRICT==="1";
const replay=options.includes("--replay");
const publicRun=options.includes("--public")&&!replay;
const serial=options.includes("--serial");
const allowPartial=options.includes("--allow-partial");
// Word 阅读器的定向验收名称复用现有 DOCX 门禁。
const selected=options.filter(option=>!["--strict","--public","--replay","--serial","--allow-partial"].includes(option))
  .map(name=>!replay&&name==="word-docx-reader"?"docx-native-parser":name);
const allSuites=replay?replaySuites:automatedSuites;
if(selected.some(name=>!allSuites.some(suite=>suite[0]===name)))throw new Error("Unknown suite: "+selected.filter(name=>!allSuites.some(suite=>suite[0]===name)).join(", "));
const suites=selected.length?allSuites.filter(suite=>selected.includes(suite[0])):allSuites;
const mode=replay?(strict?"replay-strict":"replay"):strict?"strict":publicRun?"public":"default";

let publicBaselineMinimum=null;
if(publicRun&&!selected.length){
  const baseline=JSON.parse(await readFile(new URL("./verify/public-baseline.json",import.meta.url),"utf8"));
  publicBaselineMinimum=baseline.minimumPassed;
  if(!allowPartial&&automatedSuites.length<publicBaselineMinimum){
    console.error(`FAIL public suite floor: registered automatedSuites (${automatedSuites.length}) is below public-baseline.json minimumPassed (${publicBaselineMinimum})`);
    process.exit(1);
  }
  if(allowPartial&&automatedSuites.length<publicBaselineMinimum){
    console.warn(`WARN --allow-partial enabled: bypassing public-baseline.json minimum (minimumPassed=${publicBaselineMinimum}, registered=${automatedSuites.length})`);
  }
}

const defaultNodeConcurrency=Math.max(1,availableParallelism()-1);
const nodeConcurrency=serial||replay?1:parseConcurrency(
  process.env.MARGINSTUDY_VERIFY_CONCURRENCY??process.env.MARGINSTUDY_VERIFY_JOBS,
  defaultNodeConcurrency,
);
const hasBrowserSuites=!replay&&suites.some(([name])=>BROWSER_SUITES.has(name));
let browserBackend=null;
let defaultBrowserConcurrency=1;
if(hasBrowserSuites){
  try {
    browserBackend=resolveBrowserBinaryName();
    defaultBrowserConcurrency=isEgoBrowserBackend()?1:3;
  } catch {
    // 浏览器不可用时不在调度启动期提前中止，交由具体浏览器套件执行时按契约报错
    browserBackend="unavailable";
    defaultBrowserConcurrency=1;
  }
}
const browserConcurrency=serial||replay||!hasBrowserSuites?1:parseConcurrency(
  process.env.MARGINSTUDY_VERIFY_BROWSER_CONCURRENCY,
  defaultBrowserConcurrency,
);
if(hasBrowserSuites)console.log(`browser backend: ${browserBackend} (concurrency=${browserConcurrency})`);
const result={
  startedAt:new Date().toISOString(),
  scope:replay?"saved native evidence":"automated acceptance",
  mode,
  completeRun:!selected.length,
  scheduling:{serial,nodeConcurrency,browserConcurrency,...(hasBrowserSuites?{browserBackend}:{})},
  suites:[],
};
const executable=replay?"python3":process.execPath;
if(process.env.MARGINSTUDY_VERIFY_BUILD_CACHE){
  console.warn("WARN: 忽略外部 MARGINSTUDY_VERIFY_BUILD_CACHE，改用本次运行独占的临时缓存目录");
}
const buildCacheDir=replay?null:await mkdtemp(join(outDir,".esbuild-cache-"));
const env={...process.env};
delete env.MARGINSTUDY_VERIFY_BUILD_CACHE;
if(replay){
  env.MARGINSTUDY_EVIDENCE_DIR=privateFixture("");
  env.MARGINSTUDY_REPLAY_REPORT_DIR=outDir;
} else {
  env.MARGINSTUDY_VERIFY_BUILD_CACHE=buildCacheDir;
}

const activeChildren=new Set();
let terminating=false;

function cleanupBuildCacheSync(){
  if(!buildCacheDir)return;
  try { rmSync(buildCacheDir,{recursive:true,force:true}); } catch {}
}

process.on("exit",cleanupBuildCacheSync);

async function handleTerminationSignal(signal,exitCode){
  if(terminating)return;
  terminating=true;
  for(const child of activeChildren){
    try { child.kill("SIGTERM"); } catch {}
  }
  if(activeChildren.size){
    await Promise.race([
      Promise.all([...activeChildren].map(child=>new Promise(done=>{
        if(child.exitCode!==null||child.signalCode!==null)return done();
        child.once("close",done);
        child.once("error",done);
      }))),
      new Promise(done=>setTimeout(done,1500)),
    ]);
    for(const child of activeChildren){
      try { child.kill("SIGKILL"); } catch {}
    }
    await Promise.race([
      Promise.all([...activeChildren].map(child=>new Promise(done=>{
        if(child.exitCode!==null||child.signalCode!==null)return done();
        child.once("close",done);
        child.once("error",done);
      }))),
      new Promise(done=>setTimeout(done,500)),
    ]);
  }
  cleanupBuildCacheSync();
  process.exit(exitCode);
}

for(const [signal,exitCode] of [["SIGINT",130],["SIGTERM",143],["SIGHUP",129]]){
  process.on(signal,()=>{void handleTerminationSignal(signal,exitCode);});
}

const completedByName=new Map();
let nextPrintIndex=0;

function printSuiteRecord(record){
  if(record.status!=="skipped")console.log(`${record.status==="passed"?"PASS":"FAIL"} ${record.name} (${(record.elapsedMs/1000).toFixed(1)}s)`);
  const counts=record.stdout.match(/^.*\d+\s*\/\s*\d+.*$/gm);
  if(counts)console.log(counts.join("\n"));
  if(record.status==="failed"&&record.stderr)console.error(record.stderr.trimEnd());
}

function flushOrderedOutput(){
  while(nextPrintIndex<suites.length){
    const name=suites[nextPrintIndex][0];
    const record=completedByName.get(name);
    if(!record)break;
    printSuiteRecord(record);
    nextPrintIndex++;
  }
}

async function runSuite([name,...suiteArgs]){
  if(terminating)return null;
  const args=replay?["-B","scripts/verify/replay_support.py",...suiteArgs]:suiteArgs;
  const start=Date.now();let stdout="",stderr="";
  const code=await new Promise(done=>{
    const child=spawn(executable,args,{cwd:root,env});
    activeChildren.add(child);
    const finish=exitCode=>{
      activeChildren.delete(child);
      done(exitCode);
    };
    child.stdout.on("data",chunk=>stdout+=chunk);
    child.stderr.on("data",chunk=>stderr+=chunk);
    child.once("error",error=>{stderr+=String(error);finish(1);});
    child.once("close",finish);
  });
  if(terminating)return null;
  let status=code===0?"passed":"failed";
  let missingPath;
  if(replay&&code===missingPrivateFixtureExitCode){
    try {
      const {missingPrivateFixture: path}=JSON.parse(stdout);
      if(typeof path!=="string"||!path)throw new Error("Replay did not report a missing fixture path");
      missingPath=path;
      if(requirePrivateFixture(path,name,strict)===missingPrivateFixture)status="skipped";
      else stderr+=`${name}: fixture became available during replay (${path})`;
    } catch(error) {
      stderr+=error.message;
    }
  }
  const elapsedMs=Date.now()-start;
  const logFile=new URL(name+".log",output);
  await writeFile(logFile,stdout+(stderr?"\nSTDERR\n"+stderr+"\n":""));
  const record={
    name,
    args,
    status,
    exitCode:status==="failed"&&missingPath?1:code,
    elapsedMs,
    log:relative(root,fileURLToPath(logFile)),
    ...(missingPath?{missingPrivateFixture:missingPath}:{}),
    stdout,
    stderr,
  };
  completedByName.set(name,record);
  flushOrderedOutput();
  return record;
}

async function runPool(items,concurrency){
  if(!items.length||terminating)return;
  const limit=Math.max(1,Math.min(concurrency,items.length));
  let cursor=0;
  const workers=Array.from({length:limit},async()=>{
    while(!terminating&&cursor<items.length){
      const current=items[cursor++];
      await runSuite(current);
    }
  });
  await Promise.all(workers);
}

try {
  if(serial||replay){
    await runPool(suites,1);
  } else {
    const stage1=suites.filter(([name])=>STAGE1_SERIAL_SUITES.has(name));
    const stage2=suites
      .filter(([name])=>!STAGE1_SERIAL_SUITES.has(name)&&!BROWSER_SUITES.has(name))
      .sort((a,b)=>(NODE_LPT_RANK.get(a[0])??9999)-(NODE_LPT_RANK.get(b[0])??9999));
    const stage3=suites
      .filter(([name])=>BROWSER_SUITES.has(name))
      .sort((a,b)=>(BROWSER_LPT_RANK.get(a[0])??9999)-(BROWSER_LPT_RANK.get(b[0])??9999));
    await runPool(stage1,1);
    await runPool(stage2,nodeConcurrency);
    await runPool(stage3,browserConcurrency);
  }
  flushOrderedOutput();
} finally {
  cleanupBuildCacheSync();
}

for(const [name] of suites){
  const record=completedByName.get(name);
  if(!record)throw new Error(`Suite did not produce a result: ${name}`);
  const {stdout:_stdout,stderr:_stderr,...entry}=record;
  result.suites.push(entry);
}
const counts={passed:0,skipped:0,failed:0,total:result.suites.length};
for(const suite of result.suites)counts[suite.status]++;
let publicFloorMet=true;
if(publicRun&&!selected.length){
  const expectedCount=automatedSuites.length;
  if(allowPartial){
    console.warn(`WARN --allow-partial enabled: bypassing strict public suite floor (passed=${counts.passed}, registered=${expectedCount}, baseline=${publicBaselineMinimum})`);
  } else {
    publicFloorMet=expectedCount>=publicBaselineMinimum&&counts.passed===expectedCount&&counts.skipped===0;
    if(!publicFloorMet)console.error(`FAIL public suite floor: passed=${counts.passed}, skipped=${counts.skipped}, registered=${expectedCount}, baseline=${publicBaselineMinimum}`);
  }
}
result.counts=counts;
result.completedAt=new Date().toISOString();
result.passed=counts.failed===0&&publicFloorMet;
const slowest=[...result.suites].sort((a,b)=>b.elapsedMs-a.elapsedMs).slice(0,10);
if(slowest.length>1){
  console.log("slowest suites: "+slowest.map(s=>`${s.name}=${(s.elapsedMs/1000).toFixed(1)}s`).join(", "));
}
console.log(`passed: ${counts.passed} / skipped (missing private fixtures): ${counts.skipped} / failed: ${counts.failed} / total: ${counts.total}`);
if(!result.passed)process.exitCode=1;
await writeFile(new URL("results.json",output),JSON.stringify(result,null,2)+"\n");
if(publicRun&&process.env.GITHUB_STEP_SUMMARY){
  await appendFile(process.env.GITHUB_STEP_SUMMARY,[
    "| Passed | Skipped (private) | Failed | Total |",
    "| ---: | ---: | ---: | ---: |",
    `| ${counts.passed} | ${counts.skipped} | ${counts.failed} | ${counts.total} |`,
    "",
  ].join("\n"));
}
