/**
 * [INPUT]: 合成 Obsidian 宿主与真实 Store、卡片列表、文档导航和脑图。
 * [OUTPUT]: 卡片删除、来源保留、界面刷新与单步撤销断言。
 * [POS]: FB-04 公开浏览器验收入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "fb-04-"));
process.env.TMPDIR = temporaryRoot;
if (process.platform === "win32") process.env.TEMP = temporaryRoot;
try {
  const result = await runUIAcceptance({
    fixtureName: "card-delete-and-node-menu-fixture.txt",
    prefix: "marginstudy-card-delete",
    label: "FB-04",
  });
  if (!result.results?.length) throw new Error("FB-04 未执行任何断言");
  for (const { name, passed } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name}`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
