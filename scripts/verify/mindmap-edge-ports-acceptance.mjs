/**
 * [INPUT]: 连线端口夹具、合成 Obsidian 宿主和隔离 Chromium。
 * [OUTPUT]: FX-01 至 FX-07 结果与场景截图。
 * [POS]: 通过共用 UI 验收入口运行公开 FX-4 套件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "fx-4-"));
process.env.TMPDIR = temporaryRoot;
if (process.platform === "win32") process.env.TEMP = temporaryRoot;

try {
  const result = await runUIAcceptance({
    fixtureName: "../../scripts/verify/mindmap-edge-ports-fixture.txt",
    prefix: "marginstudy-mindmap-edge-ports",
    label: "FX-4",
  });
  const expected = Array.from({ length: 7 }, (_, index) => `FX-0${index + 1}`);
  if (JSON.stringify(result.results?.map(check => check.name)) !== JSON.stringify(expected)) {
    throw new Error("FX-4 未执行 FX-01 至 FX-07 全部断言");
  }
  for (const { name, passed, detail } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail ?? ""}`);
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporaryRoot, { recursive: true, force: true });
}
