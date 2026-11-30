/**
 * [INPUT]: 环境变量 MARGINSTUDY_BROWSER（可选，支持 ego / ego-browser / agent / agent-browser）与 PATH / ~/.pi/agent/bin 可执行文件探测。
 * [OUTPUT]: resolveBrowserExecutable、resolveBrowserBackend、isEgoBrowserBackend、resolveBrowserBinaryName，统一解析验收浏览器后端（默认 ego，缺失自动回退 agent-browser；显式指定缺失或两者均缺失时明确报错）。
 * [POS]: scripts/verify/ 的唯一浏览器后端与可执行文件解析单源；供 ego-harness、check-browser-backend、verify、px-gap、ego-harness-parity 与 documents/acceptance 共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

let warnedAutoFallback = false;

function isExecutableFile(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveBrowserExecutable(backend = resolveBrowserBinaryName()) {
  const pathEntries = (process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const candidate = join(dir, backend);
    if (isExecutableFile(candidate)) {
      return { path: candidate, resolved: realpathSync(candidate) };
    }
  }
  if (backend === "ego-browser") {
    const fallback = resolve(homedir(), ".pi/agent/bin/ego-browser");
    if (isExecutableFile(fallback)) {
      return { path: fallback, resolved: realpathSync(fallback) };
    }
  }
  return null;
}

export function resolveBrowserBackend(raw = process.env.MARGINSTUDY_BROWSER) {
  const normalized = String(raw ?? "").trim().toLowerCase();

  if (normalized === "agent" || normalized === "agent-browser") {
    if (!resolveBrowserExecutable("agent-browser")) {
      throw new Error(
        `[browser-backend] 已显式指定 MARGINSTUDY_BROWSER=${raw}，但未找到 agent-browser 可执行文件（已检索 PATH）。请安装 agent-browser（npm ci / 全局安装到 PATH）或移除该环境变量。`,
      );
    }
    return "agent";
  }

  if (normalized === "ego" || normalized === "ego-browser") {
    if (!resolveBrowserExecutable("ego-browser")) {
      throw new Error(
        `[browser-backend] 已显式指定 MARGINSTUDY_BROWSER=${raw}，但未找到 ego-browser 可执行文件（已检索 PATH 与 ~/.pi/agent/bin/ego-browser）；拒绝静默降级。请安装 ego-browser，或显式设置 MARGINSTUDY_BROWSER=agent-browser。`,
      );
    }
    return "ego";
  }

  if (normalized === "") {
    if (resolveBrowserExecutable("ego-browser")) return "ego";
    if (resolveBrowserExecutable("agent-browser")) {
      if (!warnedAutoFallback) {
        warnedAutoFallback = true;
        console.warn(
          "[browser-backend] WARN: ego-browser 不可用，已自动回退到 agent-browser（如需使用默认 ego 通道，请安装 ego-browser 到 PATH 或 ~/.pi/agent/bin）。",
        );
      }
      return "agent";
    }
    throw new Error(
      "[browser-backend] 未找到可用浏览器后端：ego-browser 与 agent-browser 均不可用。请安装 ego-browser（置于 PATH 或 ~/.pi/agent/bin）或 agent-browser（执行 npm ci 或安装到 PATH）。",
    );
  }

  throw new Error(
    `Unsupported MARGINSTUDY_BROWSER=${JSON.stringify(raw)}; expected "ego", "ego-browser", "agent", or "agent-browser"`,
  );
}

export function isEgoBrowserBackend(raw = process.env.MARGINSTUDY_BROWSER) {
  return resolveBrowserBackend(raw) === "ego";
}

export function resolveBrowserBinaryName(raw = process.env.MARGINSTUDY_BROWSER) {
  return resolveBrowserBackend(raw) === "ego" ? "ego-browser" : "agent-browser";
}
