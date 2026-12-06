/**
 * [INPUT]: 依赖插件入口、启动与桌面宿主夹具、Obsidian app.css 和默认浏览器后端。
 * [OUTPUT]: 执行 OPT-STARTUP-01 收敛版 5 项二值断言（A1–A5），支持输出 JSON 证据并按全部通过与否返回退出码。
 * [POS]: 公开门禁验证启动、工作区入口、宿主栏与窗口控件、每日自动备份。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile, mkdtemp, realpath, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";
import { loadRealObsidianAppCss } from "./obsidian-app-css.mjs";
import { runHostChromeAcceptance } from "./startup-host-chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const project = await realpath(resolve(here, "../.."));
const workspaceDir = join(project, "src/workspace");
const temporary = await realpath(await mkdtemp(join(tmpdir(), "marginstudy-startup-behavior-")));

const outArgIndex = process.argv.indexOf("--out");
const outPath = outArgIndex >= 0 && process.argv[outArgIndex + 1]
  ? resolve(process.argv[outArgIndex + 1])
  : null;

const fixtureSource = `
import { Menu, TFile } from "obsidian";
import MarginStudyPlugin from "${project}/src/main";
import { StudyWorkspaceView, VIEW_TYPE_STUDY_WORKSPACE } from "${project}/src/workspace/studyWorkspace";
import { mountHostChrome } from "./startup-host-chrome";
import { todayStr } from "${project}/src/srs";

(HTMLElement.prototype as any).empty = function () { this.replaceChildren(); };
Element.prototype.setPointerCapture = function () {};
Element.prototype.releasePointerCapture = function () {};

const frame = () => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const fixturesHost = document.getElementById("fixtures")!;
const stamp = "2026-11-28T00:00:00Z";

interface SyntheticLeaf {
  id: string;
  app: any;
  type: string;
  view: any;
  state: Record<string, unknown>;
  containerEl: HTMLElement;
  setViewState(viewState: { type: string; active?: boolean; state?: Record<string, unknown>; stateBeforeOpen?: boolean }): Promise<void>;
  getViewState(): { type: string; state: Record<string, unknown> };
  updateHeader(): void;
  getRoot(): any;
}

async function createStartupHarness(options: {
  hideHostTabBar?: boolean;
  backupEnabled?: boolean;
  lastBackup?: string;
  replaceNativeReader?: boolean;
  activeFile?: string | null;
  workspaceState?: Record<string, unknown>;
} = {}) {
  fixturesHost.replaceChildren();
  const sources = new Map<string, { file: TFile; content: string }>();
  const addFile = (path: string, content: string) => {
    const file = new TFile(path, content.length);
    sources.set(path, { file, content });
    return file;
  };
  const alpha = addFile(
    "Alpha.html",
    "<html><body><h1>Alpha</h1><p>MarginStudy startup restore readable document.</p></body></html>",
  );
  const beta = addFile(
    "Beta.html",
    "<html><body><h1>Beta</h1><p>MarginStudy second document for workspace reuse.</p></body></html>",
  );
  const note = addFile("DailyNote.md", "# Daily Note\\n\\nUser note stays active on startup.");

  const adapterFiles = new Map<string, string>();
  const folders = new Set<string>();
  const vaultEvents = new Map<string, Set<(...args: any[]) => void>>();
  const wsEvents = new Map<string, Set<(...args: any[]) => void>>();
  const layoutReadyCallbacks: (() => void)[] = [];
  const dock = () => ({ collapsed: false, collapse() { this.collapsed = true; }, expand() { this.collapsed = false; } });
  const commands: Record<string, any> = {};
  const ribbonHandlers: { icon: string; title: string; callback: () => void }[] = [];
  const leaves: SyntheticLeaf[] = [];
  let leafSeq = 0;

  const pluginRef: { current: MarginStudyPlugin | null } = { current: null };

  const makeLeaf = (type = "empty"): SyntheticLeaf => {
    const id = "leaf-" + (++leafSeq);
    const containerEl = document.createElement("div");
    containerEl.className = "workspace-leaf";
    containerEl.dataset.leafId = id;
    fixturesHost.append(containerEl);
    const leaf: SyntheticLeaf = {
      id,
      app,
      type,
      view: { getViewType: () => type, file: type === "markdown" ? note : undefined },
      state: {},
      containerEl,
      async setViewState(viewState) {
        this.type = viewState.type;
        this.state = viewState.state ? structuredClone(viewState.state) : {};
        const factory = (pluginRef.current as any)?.views?.get(viewState.type);
        if (factory) {
          const view = factory(this);
          this.view = view;
          if (view.containerEl) {
            this.containerEl.replaceChildren(view.containerEl);
          }
          if (viewState.stateBeforeOpen && viewState.state && typeof view.setState === "function") {
            await view.setState(structuredClone(viewState.state));
          }
          if (typeof view.onOpen === "function") await view.onOpen();
          if (!viewState.stateBeforeOpen && viewState.state && typeof view.setState === "function") {
            await view.setState(structuredClone(viewState.state));
          }
        }
        if (viewState.active) app.workspace.setActiveLeaf(this, { focus: true });
      },
      getViewState() {
        return {
          type: this.type,
          state: typeof this.view?.getState === "function" ? this.view.getState() : this.state,
        };
      },
      updateHeader() {},
      getRoot() { return app.workspace.rootSplit; },
    };
    leaves.push(leaf);
    return leaf;
  };

  const app: any = {
    scope: {},
    vault: {
      configDir: ".obsidian",
      getFiles: () => [...sources.values()].map(v => v.file),
      getAbstractFileByPath: (p: string) => sources.get(p)?.file ?? null,
      async read(file: TFile) { return sources.get(file.path)!.content; },
      async readBinary(file: TFile) { return new TextEncoder().encode(sources.get(file.path)!.content).buffer; },
      getResourcePath: (file: TFile) => "/synthetic-resource/" + encodeURIComponent(file.path),
      on(name: string, cb: any) {
        const s = vaultEvents.get(name) ?? new Set();
        s.add(cb);
        vaultEvents.set(name, s);
        return { off: () => s.delete(cb) };
      },
      adapter: {
        async exists(p: string) { return adapterFiles.has(p) || sources.has(p) || folders.has(p); },
        async read(p: string) {
          if (adapterFiles.has(p)) return adapterFiles.get(p)!;
          if (sources.has(p)) return sources.get(p)!.content;
          throw new Error("Missing " + p);
        },
        async readBinary(p: string) {
          const text = adapterFiles.has(p) ? adapterFiles.get(p)! : sources.get(p)?.content;
          if (text === undefined) throw new Error("Missing " + p);
          return new TextEncoder().encode(text).buffer;
        },
        async write(p: string, v: string) { adapterFiles.set(p, v); },
        async writeBinary(p: string, v: ArrayBuffer) { adapterFiles.set(p, new TextDecoder().decode(v)); },
        async mkdir(p: string) { folders.add(p); },
        async remove(p: string) { adapterFiles.delete(p); },
        async rename(from: string, to: string) { adapterFiles.set(to, adapterFiles.get(from)!); adapterFiles.delete(from); },
        async list(dir: string) {
          const prefix = dir.endsWith("/") ? dir : dir + "/";
          const files = [...adapterFiles.keys()].filter(k => k.startsWith(prefix));
          return { files, folders: [] };
        },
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
      leftSplit: dock(),
      rightSplit: dock(),
      rootSplit: {},
      activeLeaf: null as SyntheticLeaf | null,
      on(name: string, cb: any) {
        const s = wsEvents.get(name) ?? new Set();
        s.add(cb);
        wsEvents.set(name, s);
        return { off: () => s.delete(cb) };
      },
      offref(ref: any) { ref.off(); },
      onLayoutReady(cb: () => void) { layoutReadyCallbacks.push(cb); },
      getLeavesOfType(type: string) { return leaves.filter(l => l.type === type); },
      iterateAllLeaves(cb: (leaf: SyntheticLeaf) => void) { for (const leaf of [...leaves]) cb(leaf); },
      getMostRecentLeaf() { return this.activeLeaf ?? leaves[0] ?? null; },
      getActiveFile() {
        if (options.activeFile === null) return null;
        if (typeof options.activeFile === "string") return sources.get(options.activeFile)?.file ?? null;
        return this.activeLeaf?.view?.file ?? null;
      },
      requestSaveLayout() {},
      getLeaf(_newLeaf?: boolean | string) { return makeLeaf("empty"); },
      getRightLeaf() { return makeLeaf("empty"); },
      openLinkText: async () => {},
      revealLeaf: async () => {},
      setActiveLeaf(next: SyntheticLeaf) {
        this.activeLeaf = next;
        for (const leaf of leaves) leaf.containerEl.classList.toggle("mod-active", leaf === next);
        triggerWorkspaceEvent("active-leaf-change", next);
      },
    },
  };

  const plugin = new MarginStudyPlugin(app, { id: "margin-study", name: "MarginStudy", version: "1.5.6" } as any);
  pluginRef.current = plugin;
  (plugin as any).disk = {
    settings: {
      ...(options.hideHostTabBar === undefined ? {} : { hideHostTabBar: options.hideHostTabBar }),
      backupEnabled: options.backupEnabled ?? false,
      lastBackup: options.lastBackup ?? "",
      replaceNativeReader: options.replaceNativeReader ?? false,
    },
    cards: [],
    nodes: [],
    edges: [],
    srs: {},
    studySets: [
      { id: "set-1", name: "Startup Study", docPaths: [alpha.path, beta.path], createdAt: stamp },
      { id: "set-2", name: "Alpha Study", docPaths: [], createdAt: "2026-11-27T00:00:00Z" },
    ],
    canvases: [{ id: "canvas-1", studySetId: "set-1", name: "Main Map", createdAt: stamp }],
    activeStudySetId: "set-1",
    activeCanvasId: "canvas-1",
    ...(options.workspaceState ? { workspaceState: structuredClone(options.workspaceState) } : {}),
  };
  (plugin as any).addRibbonIcon = (icon: string, title: string, callback: () => void) => {
    ribbonHandlers.push({ icon, title, callback });
    return document.createElement("div");
  };
  const origAddCommand = (plugin as any).addCommand.bind(plugin);
  (plugin as any).addCommand = (cmd: any) => {
    commands[cmd.id] = cmd;
    commands["margin-study:" + cmd.id] = cmd;
    return origAddCommand(cmd);
  };

  const triggerLayoutReady = async () => {
    for (const cb of layoutReadyCallbacks.splice(0)) cb();
    await wait(60);
    await frame();
  };

  const dispose = async () => {
    for (const leaf of [...leaves]) {
      if (typeof leaf.view?.onClose === "function") await leaf.view.onClose().catch(() => {});
    }
    plugin.onunload();
    fixturesHost.replaceChildren();
  };

  const triggerWorkspaceEvent = (name: string, ...args: any[]) => {
    for (const cb of [...(wsEvents.get(name) ?? [])]) cb(...args);
  };

  return { app, plugin, alpha, beta, note, makeLeaf, leaves, ribbonHandlers, commands, adapterFiles, triggerLayoutReady, triggerWorkspaceEvent, dispose };
}

async function runCheck(id: string, name: string, fn: () => Promise<Record<string, unknown>>) {
  try {
    const details = await fn();
    return { id, name, passed: true, details };
  } catch (error) {
    return { id, name, passed: false, error: error instanceof Error ? error.message : String(error) };
  }
}

(window as any).runAll = async () => {
  const results = [];

  // A1: 冷启不抢焦点（含 replaceNativeReader=false 与 true 两种配置）
  results.push(await runCheck("A1", "冷启不抢焦点", async () => {
    const verifyColdStart = async (replaceNativeReader: boolean) => {
      const h = await createStartupHarness({ backupEnabled: false, replaceNativeReader });
      try {
        const mdLeaf = h.makeLeaf("markdown");
        h.app.workspace.setActiveLeaf(mdLeaf);
        await h.plugin.onload();
        let openStudyWorkspaceCalls = 0;
        const origOpen = h.plugin.openStudyWorkspace.bind(h.plugin);
        h.plugin.openStudyWorkspace = (async (...args: any[]) => {
          openStudyWorkspaceCalls++;
          return origOpen(...args);
        }) as any;

        await h.triggerLayoutReady();
        if (replaceNativeReader) await wait(280);
        const wsLeaves = h.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
        const activeIsMd = h.app.workspace.activeLeaf === mdLeaf;
        const details = {
          replaceNativeReader,
          studyWorkspaceLeafCount: wsLeaves.length,
          openStudyWorkspaceCalls,
          activeIsMd,
        };
        if (wsLeaves.length !== 0 || openStudyWorkspaceCalls !== 0 || !activeIsMd) {
          throw new Error("A1 failed: " + JSON.stringify(details));
        }
        return details;
      } finally {
        await h.dispose();
      }
    };

    const defaultMode = await verifyColdStart(false);
    const nativeTakeoverMode = await verifyColdStart(true);
    return { defaultMode, nativeTakeoverMode };
  }));

  // A2: 已有工作区自然恢复不盖主页（onOpen→setState、setState→onOpen、旧 data.json 缺字段）
  results.push(await runCheck("A2", "已有工作区自然恢复不盖主页", async () => {
    const verifyRestore = async (mode: "open-then-state" | "state-then-open" | "legacy-disk") => {
      const legacyWorkspaceState = { activePath: "Alpha.html", tabs: [{ path: "Alpha.html" }] };
      const h = await createStartupHarness({
        backupEnabled: false,
        workspaceState: mode === "legacy-disk" ? legacyWorkspaceState : undefined,
      });
      try {
        await h.plugin.onload();
        const wsLeaf = h.makeLeaf("empty");
        await wsLeaf.setViewState({
          type: VIEW_TYPE_STUDY_WORKSPACE,
          active: true,
          state: mode === "legacy-disk" ? undefined : legacyWorkspaceState,
          stateBeforeOpen: mode === "state-then-open",
        });
        await h.triggerLayoutReady();
        const wsLeaves = h.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
        const view = wsLeaf.view as StudyWorkspaceView;
        const root = wsLeaf.containerEl.querySelector(".ms-study-workspace") as HTMLElement | null;
        const homeScreen = root?.querySelector(".ms-study-home-screen") ?? null;
        const readerPath = view.getReader()?.getFilePath() ?? null;
        const docTextPresent = !!root?.textContent?.includes("MarginStudy startup restore readable document.");
        const state = view.getState() as { tabs?: Array<{ path?: string }> };
        const tabPaths = Array.isArray(state.tabs) ? state.tabs.map(t => t?.path ?? "") : [];
        const details = {
          mode,
          studyWorkspaceLeafCount: wsLeaves.length,
          homeScreenPresent: homeScreen !== null,
          readerPath,
          docTextPresent,
          tabPaths,
        };
        if (
          wsLeaves.length !== 1 ||
          homeScreen !== null ||
          readerPath !== "Alpha.html" ||
          !docTextPresent ||
          tabPaths[0] !== "Alpha.html"
        ) {
          throw new Error("A2 failed: " + JSON.stringify(details));
        }
        return details;
      } finally {
        await h.dispose();
      }
    };

    const openThenState = await verifyRestore("open-then-state");
    const stateThenOpen = await verifyRestore("state-then-open");
    const legacyDisk = await verifyRestore("legacy-disk");
    return { openThenState, stateThenOpen, legacyDisk };
  }));

  // A3: 主动入口完整（无活动文件点 Ribbon/命令开主页；活动 HTML 点 Ribbon 或右键进工作区直开文档，已有则复用）
  results.push(await runCheck("A3", "主动入口完整", async () => {
    // 3a: 无活动文件点 Ribbon
    const hRibbonHome = await createStartupHarness({ backupEnabled: false, activeFile: null });
    let ribbonHome: Record<string, unknown>;
    try {
      const mdLeaf = hRibbonHome.makeLeaf("markdown");
      hRibbonHome.app.workspace.setActiveLeaf(mdLeaf);
      await hRibbonHome.plugin.onload();
      await hRibbonHome.triggerLayoutReady();
      const ribbon = hRibbonHome.ribbonHandlers.find(r => r.icon === "marginstudy-workspace");
      if (!ribbon) throw new Error("Missing marginstudy-workspace ribbon handler");
      ribbon.callback();
      await wait(80);
      await frame();
      const wsLeaves = hRibbonHome.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
      const root = wsLeaves[0]?.containerEl.querySelector(".ms-study-workspace") as HTMLElement | null;
      const homeScreen = root?.querySelector(".ms-study-home-screen") ?? null;
      ribbonHome = {
        leafCount: wsLeaves.length,
        homeScreenPresent: homeScreen !== null,
        activeIsWorkspace: hRibbonHome.app.workspace.activeLeaf === wsLeaves[0],
      };
      if (wsLeaves.length !== 1 || homeScreen === null || hRibbonHome.app.workspace.activeLeaf !== wsLeaves[0]) {
        throw new Error("A3 ribbonHome failed: " + JSON.stringify(ribbonHome));
      }
    } finally {
      await hRibbonHome.dispose();
    }

    // 3b: 执行 open-study-workspace 命令
    const hCmd = await createStartupHarness({ backupEnabled: false, activeFile: null });
    let commandHome: Record<string, unknown>;
    try {
      const mdLeaf = hCmd.makeLeaf("markdown");
      hCmd.app.workspace.setActiveLeaf(mdLeaf);
      await hCmd.plugin.onload();
      await hCmd.triggerLayoutReady();
      const executed = hCmd.app.commands.executeCommandById("open-study-workspace");
      await wait(80);
      await frame();
      const wsLeaves = hCmd.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
      const root = wsLeaves[0]?.containerEl.querySelector(".ms-study-workspace") as HTMLElement | null;
      const homeScreen = root?.querySelector(".ms-study-home-screen") ?? null;
      commandHome = {
        executed,
        leafCount: wsLeaves.length,
        homeScreenPresent: homeScreen !== null,
        activeIsWorkspace: hCmd.app.workspace.activeLeaf === wsLeaves[0],
      };
      if (!executed || wsLeaves.length !== 1 || homeScreen === null || hCmd.app.workspace.activeLeaf !== wsLeaves[0]) {
        throw new Error("A3 commandHome failed: " + JSON.stringify(commandHome));
      }
    } finally {
      await hCmd.dispose();
    }

    // 3c: 活动 HTML 点 Ribbon → 建 1 个工作区 leaf 直接打开该文档，0 散落视图
    const hRibbonDoc = await createStartupHarness({ backupEnabled: false, activeFile: "Alpha.html" });
    let ribbonDoc: Record<string, unknown>;
    try {
      const mdLeaf = hRibbonDoc.makeLeaf("markdown");
      hRibbonDoc.app.workspace.setActiveLeaf(mdLeaf);
      await hRibbonDoc.plugin.onload();
      await hRibbonDoc.triggerLayoutReady();
      const ribbon = hRibbonDoc.ribbonHandlers.find(r => r.icon === "marginstudy-workspace");
      if (!ribbon) throw new Error("Missing marginstudy-workspace ribbon handler");
      ribbon.callback();
      await wait(80);
      await frame();
      const wsLeaves = hRibbonDoc.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
      const standalone =
        hRibbonDoc.app.workspace.getLeavesOfType("margin-study-document").length +
        hRibbonDoc.app.workspace.getLeavesOfType("margin-study-reader").length +
        hRibbonDoc.app.workspace.getLeavesOfType("margin-study-sidebar").length;
      const view = wsLeaves[0]?.view as StudyWorkspaceView | undefined;
      const root = wsLeaves[0]?.containerEl.querySelector(".ms-study-workspace") as HTMLElement | null;
      const homeScreen = root?.querySelector(".ms-study-home-screen") ?? null;
      const readerPath = view?.getReader()?.getFilePath() ?? null;
      ribbonDoc = {
        studyWorkspaceLeaves: wsLeaves.length,
        standaloneLeaves: standalone,
        readerPath,
        homeScreenPresent: homeScreen !== null,
        activeIsWorkspace: hRibbonDoc.app.workspace.activeLeaf === wsLeaves[0],
      };
      if (
        wsLeaves.length !== 1 ||
        standalone !== 0 ||
        readerPath !== "Alpha.html" ||
        homeScreen !== null ||
        hRibbonDoc.app.workspace.activeLeaf !== wsLeaves[0]
      ) {
        throw new Error("A3 ribbonDoc failed: " + JSON.stringify(ribbonDoc));
      }
    } finally {
      await hRibbonDoc.dispose();
    }

    // 3d: 无工作区状态下文件菜单右键「在 MarginStudy 中打开」→ 建 1 个工作区 leaf 直接打开，再次右键复用已有工作区
    const hMenu = await createStartupHarness({ backupEnabled: false });
    let contextMenu: Record<string, unknown>;
    try {
      const mdLeaf = hMenu.makeLeaf("markdown");
      hMenu.app.workspace.setActiveLeaf(mdLeaf);
      await hMenu.plugin.onload();

      const openViaMenu = async (file: TFile) => {
        const menu = new Menu();
        hMenu.triggerWorkspaceEvent("file-menu", menu, file);
        const items: any[] = (menu as any).items ?? [];
        const openItem = items.find((item: any) => item.title === "在 MarginStudy 中打开");
        if (!openItem) throw new Error("Missing context menu item: 在 MarginStudy 中打开");
        openItem.action();
        await wait(80);
        await frame();
      };

      await openViaMenu(hMenu.alpha);
      const wsLeavesFirst = hMenu.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
      const standaloneFirst =
        hMenu.app.workspace.getLeavesOfType("margin-study-document").length +
        hMenu.app.workspace.getLeavesOfType("margin-study-reader").length +
        hMenu.app.workspace.getLeavesOfType("margin-study-sidebar").length;
      const firstView = wsLeavesFirst[0]?.view as StudyWorkspaceView | undefined;
      const firstRoot = wsLeavesFirst[0]?.containerEl.querySelector(".ms-study-workspace") as HTMLElement | null;
      const firstHome = firstRoot?.querySelector(".ms-study-home-screen") ?? null;
      const firstReaderPath = firstView?.getReader()?.getFilePath() ?? null;

      await openViaMenu(hMenu.beta);
      const wsLeavesSecond = hMenu.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY_WORKSPACE);
      const standaloneSecond =
        hMenu.app.workspace.getLeavesOfType("margin-study-document").length +
        hMenu.app.workspace.getLeavesOfType("margin-study-reader").length +
        hMenu.app.workspace.getLeavesOfType("margin-study-sidebar").length;
      const secondReaderPath = (wsLeavesSecond[0]?.view as StudyWorkspaceView | undefined)?.getReader()?.getFilePath() ?? null;

      contextMenu = {
        first: {
          studyWorkspaceLeaves: wsLeavesFirst.length,
          standaloneLeaves: standaloneFirst,
          readerPath: firstReaderPath,
          homeScreenPresent: firstHome !== null,
        },
        reuse: {
          studyWorkspaceLeaves: wsLeavesSecond.length,
          standaloneLeaves: standaloneSecond,
          readerPath: secondReaderPath,
        },
      };
      if (
        wsLeavesFirst.length !== 1 ||
        standaloneFirst !== 0 ||
        firstReaderPath !== "Alpha.html" ||
        firstHome !== null ||
        wsLeavesSecond.length !== 1 ||
        standaloneSecond !== 0 ||
        secondReaderPath !== "Beta.html"
      ) {
        throw new Error("A3 contextMenu failed: " + JSON.stringify(contextMenu));
      }
    } finally {
      await hMenu.dispose();
    }

    return { ribbonHome, commandHome, ribbonDoc, contextMenu };
  }));

  // A5: 每日备份不回归
  results.push(await runCheck("A5", "每日备份不回归", async () => {
    const today = todayStr();
    const runCase = async (backupEnabled: boolean, lastBackup: string) => {
      const h = await createStartupHarness({ backupEnabled, lastBackup });
      try {
        await h.plugin.onload();
        let backupCalls = 0;
        const origBackup = h.plugin.store.backupData.bind(h.plugin.store);
        h.plugin.store.backupData = (async (...args: any[]) => {
          backupCalls++;
          return origBackup(...args);
        }) as any;

        await h.triggerLayoutReady();
        await wait(40);
        const backupFiles = [...h.adapterFiles.keys()].filter(k => k.startsWith("MarginStudyBackups/"));
        return {
          backupEnabled,
          initialLastBackup: lastBackup,
          backupCalls,
          finalLastBackup: h.plugin.store.settings.lastBackup,
          backupFileCount: backupFiles.length,
        };
      } finally {
        await h.dispose();
      }
    };

    const firstToday = await runCase(true, "2000-01-01");
    const sameDayAgain = await runCase(true, today);
    const disabled = await runCase(false, "2000-01-01");
    const details = { today, firstToday, sameDayAgain, disabled };
    if (
      firstToday.backupCalls !== 1 ||
      firstToday.finalLastBackup !== today ||
      firstToday.backupFileCount < 1 ||
      sameDayAgain.backupCalls !== 0 ||
      disabled.backupCalls !== 0
    ) {
      throw new Error("A5 failed: " + JSON.stringify(details));
    }
    return details;
  }));

  return results;
};
(window as any).mountHostChrome = async (windows: boolean, hideHostTabBar?: boolean) => {
  await (window as any).hostChrome?.dispose();
  const h = await createStartupHarness({ hideHostTabBar });
  const note = h.makeLeaf("markdown");
  h.app.workspace.setActiveLeaf(note);
  await h.plugin.onload();
  h.plugin.store.setStudyInterface("set-1", "traditional");
  await h.plugin.openStudyWorkspace(h.alpha);
  const study = h.app.workspace.activeLeaf;
  const chrome = mountHostChrome(fixturesHost, h.app.workspace, study, note, windows);
  (window as any).hostChrome = {
    ...chrome,
    setInterface: (mode: "scenes" | "traditional") => {
      h.plugin.store.setStudyInterface("set-1", mode);
      study.view.refresh(true);
    },
    toggleCleanView: () => study.view.toggleCleanView(),
    dispose: async () => { chrome.dispose(); await h.dispose(); },
  };
  await frame();
};
(window as any).ready = true;
`;

try {
  await writeFile(join(temporary, "obsidian-fixture.ts"), (await readFile(join(workspaceDir, "obsidian-fixture.txt"), "utf8")).replaceAll("__PROJECT__", project));
  await writeFile(join(temporary, "startup-fixture.ts"), fixtureSource);
  await writeFile(join(temporary, "startup-host-chrome.ts"), await readFile(join(here, "startup-host-chrome.txt")));
  const { css: appCss, ...obsidianCss } = await loadRealObsidianAppCss();
  await writeFile(join(temporary, "obsidian-app.css"), appCss);
  for (const name of ["fakePdf", "fakeMammoth"]) {
    await writeFile(join(temporary, name + ".ts"), await readFile(join(project, "src/documents/acceptance-fixtures", name + ".txt"), "utf8"));
  }
  await writeFile(join(temporary, "fakePdf.ts"), (await readFile(join(temporary, "fakePdf.ts"), "utf8")) + "\nexport async function initPdfWorker() {}\n");
  const hashes = Object.fromEntries(["Alpha.html", "Beta.html", "DailyNote.md"].map((p) => [p, createHash("sha256").update(p).digest("hex")]));
  await writeFile(join(temporary, "crypto.ts"), `const hashes=${JSON.stringify(hashes)};export function createHash(){let input;return{update(v){input=v;return this;},digest(){return hashes[input]??"0".repeat(64);}}}export function randomBytes(n){return{toString(){return "0".repeat(n*2);}};}`);
  await writeFile(join(temporary, "unused-network.ts"), "export function request(){throw new Error('network unused');}export function createServer(){throw new Error('server unused');}");

  const styles = await Promise.all([
    "src/styles/styles-reader.css",
    "src/styles/styles-mindmap.css",
    "src/styles/styles-organize.css",
    "src/styles/styles-workspace.css",
  ].map((name) => readFile(join(project, name), "utf8")));
  await writeFile(join(temporary, "styles.css"), styles.join("\n"));
  await writeFile(
    join(temporary, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>MarginStudy OPT-STARTUP-01 acceptance</title><link id="obsidian-host-css" rel="stylesheet" href="/obsidian-app.css" media="not all"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:100%}#fixtures{height:100vh;width:100vw}.workspace-leaf{height:100%;width:100%}.test-item-view{height:100%;width:100%;display:flex;flex-direction:column}.test-item-view>.view-content{height:100%;width:100%;overflow:hidden}</style><link rel="stylesheet" href="/host-chrome.css"><main id="fixtures"></main><script type="module" src="/fixture.js"></script>',
  );

  await build({
    entryPoints: [join(temporary, "startup-fixture.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome120",
    outfile: join(temporary, "fixture.js"),
    plugins: [{
      name: "public-synthetic-host-adapters",
      setup(builder) {
        builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian-fixture.ts") }));
        builder.onResolve({ filter: /^crypto$/ }, () => ({ path: join(temporary, "crypto.ts") }));
        builder.onResolve({ filter: /^(?:http|https)$/ }, () => ({ path: join(temporary, "unused-network.ts") }));
        builder.onResolve({ filter: /^mammoth$/ }, () => ({ path: join(temporary, "fakeMammoth.ts") }));
        builder.onResolve({ filter: /\/pdfjs$/ }, () => ({ path: join(temporary, "fakePdf.ts") }));
      },
    }],
  });

  await writeFile(join(temporary, "host-chrome.css"), await readFile(join(here, "startup-host-chrome.css")));
  const allowed = new Set(["index.html", "fixture.js", "styles.css", "obsidian-app.css", "host-chrome.css"]);
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1) || "index.html";
    if (!allowed.has(name)) { res.statusCode = 404; res.end(); return; }
    res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8");
    res.end(await readFile(join(temporary, name)));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const session = `marginstudy-startup-${process.pid}`;
  const browser = (...args) => runBrowser(session, ...args);

  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1280", "800");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    await browser("wait", "--fn", "window.ready === true");
    const results = JSON.parse((await browser("eval", "window.runAll()")).stdout);
    results.splice(3, 0, await runHostChromeAcceptance(browser, obsidianCss));
    const report = {
      passed: results.every((item) => item.passed),
      passedCount: results.filter((item) => item.passed).length,
      totalCount: results.length,
      results,
    };

    if (outPath) {
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, JSON.stringify(report, null, 2) + "\n");
    } else if (process.env.MARGINSTUDY_EVIDENCE_DIR) {
      const evidenceDir = resolve(process.env.MARGINSTUDY_EVIDENCE_DIR, "opt-startup-01-converged");
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(join(evidenceDir, "startup-behavior-result.json"), JSON.stringify(report, null, 2) + "\n");
    }

    for (const item of report.results) {
      console.log(`${item.passed ? "PASS" : "FAIL"} ${item.id} ${item.name}: ${item.passed ? JSON.stringify(item.details) : item.error}`);
    }
    if (!report.passed) {
      console.error(`FAIL startup-behavior: ${report.passedCount}/${report.totalCount} passed`);
      process.exitCode = 1;
    } else {
      console.log(`PASS startup-behavior: ${report.passedCount}/${report.totalCount} passed`);
    }
  } finally {
    await browser("close").catch(() => {});
    await new Promise((done) => server.close(done));
  }
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
