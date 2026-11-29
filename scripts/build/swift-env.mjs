/**
 * [INPUT]: 依赖 node:child_process、node:fs、node:path 与宿主环境变量。
 * [OUTPUT]: 导出 hasNonAscii、prepareSwiftBuildEnv、runSwiftc 与 runCodesign，隔离非 ASCII TMPDIR 与合法 Swift/Clang 模块缓存并确保受管临时目录必删。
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
    context.moduleCachePath ? `moduleCache=${context.moduleCachePath}` : null,
    res.stderr ? `stderr=${res.stderr.trim().slice(0, 400)}` : null,
    res.stdout ? `stdout=${res.stdout.trim().slice(0, 200)}` : null,
  ].filter(Boolean);
  return `${label} failed (${parts.join(", ") || "unknown"})`;
}

/**
 * 为 macOS `xcrun swiftc` 准备安全的纯 ASCII `TMPDIR` 与合法模块缓存路径。
 * - 仅当调用方提供的模块缓存路径为已存在且纯 ASCII 的目录时才透传 `-module-cache-path`；
 *   `/dev/null`、普通文件、不存在或含非 ASCII 的值一律忽略（与基线默认行为一致，或在受管临时根内新建合法缓存目录）。
 * - 任何受管临时目录均注册进程 exit/信号清理兜底，同时提供幂等 `cleanup()` 供 `finally` 立即释放。
 */
export function prepareSwiftBuildEnv(baseEnv = process.env, options = {}) {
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
    const candidateCache =
      [options.moduleCachePath, env.SWIFT_MODULECACHE_PATH, env.CLANG_MODULE_CACHE_PATH]
        .find(isUsableDirectory) || null;
    let moduleCachePath = candidateCache;

    if (needsManagedTmp) {
      registerCleanupHooks();
      const asciiBase = resolveAsciiTmpBase();
      managedRoot = mkdtempSync(join(asciiBase, "marginstudy-swift-"));
      activeManagedRoots.add(managedRoot);
      tmpDir = join(managedRoot, "tmp");
      mkdirSync(tmpDir, { recursive: true });
      env.TMPDIR = tmpDir;
      if (!moduleCachePath) {
        moduleCachePath = join(managedRoot, "module-cache");
        mkdirSync(moduleCachePath, { recursive: true });
      }
    }

    const swiftcArgs = [];
    if (moduleCachePath) {
      env.CLANG_MODULE_CACHE_PATH = moduleCachePath;
      env.SWIFT_MODULECACHE_PATH = moduleCachePath;
      swiftcArgs.push("-module-cache-path", moduleCachePath);
    }

    return {
      env,
      swiftcArgs,
      tmpDir,
      moduleCachePath,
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
  const ctx = prepareSwiftBuildEnv(options.env ?? process.env, {
    moduleCachePath: options.moduleCachePath,
  });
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
