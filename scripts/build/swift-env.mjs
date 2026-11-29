/**
 * [INPUT]: 依赖 node:child_process、node:fs、node:path 与宿主环境变量。
 * [OUTPUT]: 导出 hasNonAscii、prepareSwiftBuildEnv、runSwiftc 与 runCodesign，仅在 TMPDIR 不可用或含非 ASCII 时提供受管纯 ASCII 临时目录并确保必删。
 * [POS]: scripts/build/ 下三个 build-native-*.mjs 与 scripts/verify/build-determinism-acceptance.mjs 的公共 Swift 编译环境守卫。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const activeManagedRoots = new Set();
let hooksRegistered = false;

function cleanupAllManagedRoots() {
  for (const dir of [...activeManagedRoots]) {
    activeManagedRoots.delete(dir);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors during process exit
    }
  }
}

function registerCleanupHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  process.on("exit", cleanupAllManagedRoots);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(sig, () => {
      cleanupAllManagedRoots();
      process.kill(process.pid, sig);
    });
  }
}

export function hasNonAscii(value) {
  return typeof value === "string" && /[^\x00-\x7F]/.test(value);
}

function isUsableDirectory(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || hasNonAscii(trimmed)) return false;
  try {
    return statSync(trimmed).isDirectory();
  } catch {
    return false;
  }
}

function resolveAsciiTmpBase() {
  for (const candidate of ["/tmp", "/private/tmp"]) {
    if (!hasNonAscii(candidate) && existsSync(candidate)) return candidate;
  }
  throw new Error("No pure-ASCII temporary root available for Swift compilation");
}

function formatSpawnFailure(label, res, context = {}) {
  const parts = [
    res.signal ? `signal=${res.signal}` : null,
    res.status !== null ? `status=${res.status}` : null,
    res.error ? `error=${res.error.message}` : null,
    context.tmpDir ? `TMPDIR=${context.tmpDir}` : null,
    res.stderr ? `stderr=${res.stderr.trim().slice(0, 400)}` : null,
    res.stdout ? `stdout=${res.stdout.trim().slice(0, 200)}` : null,
  ].filter(Boolean);
  return `${label} failed (${parts.join(", ") || "unknown"})`;
}

/**
 * 为 macOS `xcrun swiftc` 准备安全的纯 ASCII `TMPDIR`。
 * - 仅在 `TMPDIR` 缺失、含非 ASCII 字符或不是可用目录时，在 `/tmp` 下创建受管临时目录并覆写 `env.TMPDIR`；其余情况原样返回 `env`。
 * - 任何受管临时目录均注册进程 exit/信号清理兜底，同时提供幂等 `cleanup()` 供 `finally` 立即释放。
 */
export function prepareSwiftBuildEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  const rawTmp = typeof env.TMPDIR === "string" ? env.TMPDIR.trim() : "";
  const needsManagedTmp = !rawTmp || hasNonAscii(rawTmp) || !isUsableDirectory(rawTmp);

  let managedRoot = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned || !managedRoot) return;
    cleaned = true;
    activeManagedRoots.delete(managedRoot);
    try {
      rmSync(managedRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  };

  try {
    let tmpDir = rawTmp;
    if (needsManagedTmp) {
      registerCleanupHooks();
      const asciiBase = resolveAsciiTmpBase();
      managedRoot = mkdtempSync(join(asciiBase, "marginstudy-swift-"));
      activeManagedRoots.add(managedRoot);
      tmpDir = join(managedRoot, "tmp");
      mkdirSync(tmpDir, { recursive: true });
      env.TMPDIR = tmpDir;
    }

    return {
      env,
      swiftcArgs: [],
      tmpDir,
      managedRoot,
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export function runSwiftc(args, options = {}) {
  const label = options.label || "xcrun swiftc";
  const ctx = prepareSwiftBuildEnv(options.env ?? process.env);
  try {
    const res = spawnSync("/usr/bin/xcrun", ["swiftc", ...ctx.swiftcArgs, ...args], {
      cwd: options.cwd,
      env: ctx.env,
      encoding: "utf8",
    });
    if (res.status !== 0 || res.signal || res.error) {
      throw new Error(formatSpawnFailure(label, res, ctx));
    }
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    return res;
  } finally {
    ctx.cleanup();
  }
}

export function runCodesign(args, options = {}) {
  const label = options.label || "codesign";
  const res = spawnSync("/usr/bin/codesign", args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
  });
  if (res.status !== 0 || res.signal || res.error) {
    throw new Error(formatSpawnFailure(label, res));
  }
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return res;
}
