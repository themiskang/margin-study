/**
 * [INPUT]: 环境变量 MARGINSTUDY_BROWSER（可选，支持 ego / ego-browser / agent / agent-browser）。
 * [OUTPUT]: resolveBrowserBackend、isEgoBrowserBackend、resolveBrowserBinaryName，统一解析验收浏览器后端（默认 ego，显式回退 agent）。
 * [POS]: scripts/verify/ 的唯一浏览器后端解析单源；供 ego-harness、check-browser-backend、verify、px-gap、ego-harness-parity 与 documents/acceptance 共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export function resolveBrowserBackend(raw = process.env.MARGINSTUDY_BROWSER) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  if (normalized === "agent" || normalized === "agent-browser") return "agent";
  if (normalized === "" || normalized === "ego" || normalized === "ego-browser") return "ego";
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
