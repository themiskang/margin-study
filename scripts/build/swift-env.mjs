/**
 * [INPUT]: 依赖 node:child_process、node:fs、node:path 与宿主环境变量。
 * [OUTPUT]: 导出 hasNonAscii、prepareSwiftBuildEnv、runSwiftc 与 runCodesign，隔离非 ASCII TMPDIR 与 Swift/Clang 模块缓存。
 * [POS]: scripts/build/ 下三个 build-native-*.mjs 与 scripts/verify/build-determinism-acceptance.mjs 的公共 Swift 编译环境守卫。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

export function hasNonAscii(value) {
  return typeof value === "string" && /[^\x00-\x7F]/.test(value);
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
 * 为 macOS `xcrun swiftc` 准备安全的纯 ASCII `TMPDIR` 与可选模块缓存路径。
 * 当调用方 `TMPDIR` 缺失或含非 ASCII（如中文路径）时，在受管临时根下创建独立目录，
 * 调用方必须在 `finally` 中调用 `cleanup()` 彻底删除。
 */
export function prepareSwiftBuildEnv(baseEnv = process.env, options = {}) {
  const env = { ...baseEnv };
  const rawTmp = typeof env.TMPDIR === "string" ? env.TMPDIR.trim() : "";
  const needsManagedTmp = !rawTmp || hasNonAscii(rawTmp) || !existsSync(rawTmp);

  let managedRoot = null;
  let tmpDir = rawTmp;
  let moduleCachePath =
    options.moduleCachePath ||
    env.SWIFT_MODULECACHE_PATH ||
    env.CLANG_MODULE_CACHE_PATH ||
    "";

  if (needsManagedTmp) {
    const asciiBase = resolveAsciiTmpBase();
    managedRoot = mkdtempSync(join(asciiBase, "marginstudy-swift-"));
    tmpDir = join(managedRoot, "tmp");
    mkdirSync(tmpDir, { recursive: true });
    env.TMPDIR = tmpDir;
    if (!moduleCachePath || hasNonAscii(moduleCachePath)) {
      moduleCachePath = join(managedRoot, "module-cache");
    }
  }

  const swiftcArgs = [];
  if (moduleCachePath) {
    mkdirSync(moduleCachePath, { recursive: true });
    env.CLANG_MODULE_CACHE_PATH = moduleCachePath;
    env.SWIFT_MODULECACHE_PATH = moduleCachePath;
    swiftcArgs.push("-module-cache-path", moduleCachePath);
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned || !managedRoot) return;
    cleaned = true;
    rmSync(managedRoot, { recursive: true, force: true });
  };

  return {
    env,
    swiftcArgs,
    tmpDir,
    moduleCachePath: moduleCachePath || null,
    managedRoot,
    cleanup,
  };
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
