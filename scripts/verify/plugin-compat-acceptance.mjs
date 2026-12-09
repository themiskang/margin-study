/**
 * [INPUT]: 合成 Obsidian 宿主、Chromium、真实插件与公开 PDF、DOCX、HTML、EPUB 夹具。
 * [OUTPUT]: C1–C9 的阅读器状态、第三方标签匹配和快捷键礼让判定。
 * [POS]: COMPAT-01 公开门禁。复用性能验收的 esbuild、浏览器隔离和内存库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { syntheticHost, withChromium } from "./perf-benchmark-acceptance.mjs";

const source = syntheticHost + String.raw`
import { ItemView } from "obsidian";
import { strToU8, zipSync } from "fflate";
import { fixtureDocx } from "./scripts/verify/docx-fixture.mjs";
import { ReaderView, VIEW_TYPE_READER } from "./src/pdf/readerView";
import { WordReaderView, VIEW_TYPE_WORD } from "./src/word/wordReader";
import { DocumentReaderView, VIEW_TYPE_DOCUMENT } from "./src/documents/documentReader";
import { StudyWorkspaceView } from "./src/workspace/studyWorkspace";
import { installFeatureSearchHotkey, shouldYieldFeatureSearchHotkey } from "./src/search/featureSearch";

const { app, plugin, store, add } = library();
const workspace = app.workspace;
const leaves = [];
const readers = new Map([
  [VIEW_TYPE_READER, ReaderView], [VIEW_TYPE_WORD, WordReaderView], [VIEW_TYPE_DOCUMENT, DocumentReaderView],
]);
let viewStateWrites = 0;
let leafCreations = 0;

function makeLeaf(type = "empty", state = {}, view = { getViewType: () => type }) {
  const leaf = {
    app, view, pendingState: null, lastWrite: null,
    updateHeader() {},
    getViewState() {
      return this.pendingState ?? { type: this.view.getViewType(), state: this.view.getState?.() ?? state };
    },
    async setViewState(next) {
      viewStateWrites++;
      this.pendingState = structuredClone(next);
      this.lastWrite = this.getViewState();
      try {
        const Reader = readers.get(next.type);
        ensure(Reader, "未登记的阅读器 " + next.type);
        if (!(this.view instanceof Reader)) {
          const old = this.view;
          const reader = new Reader(this, plugin);
          await reader.setState(next.state);
          reader.load();
          await reader.onOpen();
          old.containerEl?.remove();
          this.view = reader;
        } else {
          await this.view.setState(next.state);
        }
      } finally { this.pendingState = null; }
    },
  };
  leafCreations++;
  leaves.push(leaf);
  return leaf;
}

Object.assign(workspace, {
  getLeaf: () => makeLeaf(),
  getLeavesOfType: type => leaves.filter(leaf => leaf.getViewState().type === type),
  iterateAllLeaves: visit => leaves.forEach(visit),
  setActiveLeaf: leaf => { workspace.activeLeaf = leaf; },
});
// 隔离宿主仅渲染阅读器，侧栏布局由启动和工作区套件覆盖。
plugin.ensureSplitLayout = async () => {};

const paragraph = "<p>COMPAT 可读正文</p>";
const epubBytes = zipSync({
  mimetype: strToU8("application/epub+zip"),
  "META-INF/container.xml": strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
  "book.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>'),
  "chapter.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body>' + paragraph + '</body></html>'),
});

function checkFileState(state, path, source) {
  ensure(state?.file === path && state.filePath === path, source + " 文件状态不一致 " + JSON.stringify(state));
}

function checkLoaded(view, path) {
  ensure(view.getFilePath() === path, "阅读器未加载 " + path);
  ensure(view instanceof ReaderView ? view.getDoc()?.numPages === 1
    : view.getScrollContainer().textContent.includes("COMPAT 可读正文"), "阅读器未加载正文 " + path);
}

const opened = new Map();
const modifier = {
  cmd: { metaKey: true },
  ctrl: { ctrlKey: true },
};
const modalCount = () => document.querySelectorAll(".ms-feature-search").length;
const key = (target, flags, options = {}) => {
  const event = new KeyboardEvent("keydown", { key: "P", shiftKey: true, bubbles: true, cancelable: true, ...flags, ...options });
  target.dispatchEvent(event);
  return event;
};
const closeSearch = () => key(document, {}, { key: "Escape", shiftKey: false });
function mount(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const element = template.content.firstElementChild;
  document.body.append(element);
  return element;
}

async function verify() {
  await store.load();
  store.settings.replaceNativeReader = true;
  const pdfBytes = await fetch("/study.pdf").then(response => response.arrayBuffer());
  const fixtures = [
    [add("Docs/Study.pdf", pdfBytes), ReaderView],
    [add("Docs/Study.docx", fixtureDocx(paragraph)), WordReaderView],
    [add("Docs/Study.html", strToU8(paragraph)), DocumentReaderView],
    [add("Docs/Study.epub", epubBytes), DocumentReaderView],
  ];
  const checks = {
    async C1() {
      for (const [file, Reader] of fixtures) {
        const scratch = new Reader({ app }, plugin);
        ensure(scratch.getState().filePath === null && !("file" in scratch.getState()), "空视图暴露了 file " + file.path);
        await scratch.setState({ filePath: "", file: "" });
        ensure(scratch.getState().filePath === null && !("file" in scratch.getState()), "空路径写入了视图状态 " + file.path);
        scratch.containerEl.remove();

        const view = await plugin.openDocument(file);
        const leaf = workspace.activeLeaf;
        ensure(view instanceof Reader && leaf.view === view, "插件打开了错误视图 " + file.path);
        checkFileState(leaf.lastWrite?.state, file.path, "水合前");
        checkFileState(leaf.getViewState().state, file.path, "水合后");
        checkLoaded(view, file.path);
        opened.set(file, leaf);
      }
    },
    async C2() {
      for (const [file, Reader] of fixtures) {
        const states = [
          { file: file.path },
          { filePath: "", file: file.path },
          { filePath: null, file: file.path },
          { filePath: file.path, file: "Wrong/" + file.name },
        ];
        for (const state of states) {
          const view = new Reader({ app, updateHeader() {} }, plugin);
          try {
            view.load();
            await view.onOpen();
            await view.setState(state);
            checkLoaded(view, file.path);
            checkFileState(view.getState(), file.path, "恢复 " + JSON.stringify(state));
          } finally {
            await view.onClose();
            view.unload();
            view.containerEl.remove();
          }
        }
      }
    },
    async C3() {
      const fileExplorer = document.createElement("div");
      document.body.append(fileExplorer);
      let explorerFallbacks = 0;
      // 文件列表和链接入口分别使用第三方插件的两个匹配条件。
      function openLinkText(path, newLeaf) {
        const fileName = path.split("/").pop();
        workspace.iterateAllLeaves(leaf => {
          const viewState = leaf.getViewState();
          if (viewState.type !== "markdown" && viewState.state?.file?.endsWith(fileName)) {
            workspace.setActiveLeaf(leaf);
            newLeaf = false;
          }
        });
        if (newLeaf) workspace.getLeaf(true);
      }
      const explorerClick = event => {
        const title = event.target.closest(".nav-file-title");
        if (!title || event.button !== 0) return;
        const path = title.dataset.path;
        let matched = false;
        workspace.iterateAllLeaves(leaf => {
          if (leaf.getViewState().state?.file === path) {
            workspace.setActiveLeaf(leaf);
            matched = true;
          }
        });
        if (!matched) {
          explorerFallbacks++;
          openLinkText(path, true);
        }
      };
      document.addEventListener("click", explorerClick, true);
      try {
        for (const [file] of fixtures) {
          const leaf = opened.get(file);
          ensure(leaf, "缺少已打开标签 " + file.path);
          const title = document.createElement("button");
          title.className = "nav-file-title";
          title.dataset.path = file.path;
          fileExplorer.append(title);
          const before = leafCreations;
          workspace.setActiveLeaf(null);
          title.click();
          ensure(workspace.activeLeaf === leaf && leafCreations === before && explorerFallbacks === 0,
            "文件列表未直接聚焦 " + file.path);
          workspace.setActiveLeaf(null);
          openLinkText(file.path, true);
          ensure(workspace.activeLeaf === leaf && leafCreations === before, "链接未复用标签 " + file.path);
        }
      } finally {
        document.removeEventListener("click", explorerClick, true);
        fileExplorer.remove();
      }
      const extra = add("Docs/Native.pdf", pdfBytes);
      const native = makeLeaf("pdf", { file: extra.path });
      const initialLeaves = leaves.length;
      const writes = viewStateWrites;
      await plugin.takeOverAllNative();
      checkLoaded(native.view, extra.path);
      checkFileState(native.getViewState().state, extra.path, "原生接管");
      ensure(viewStateWrites === writes + 1, "原生接管次数错误");
      const mounted = native.view;
      await plugin.takeOverAllNative();
      ensure(leaves.length === initialLeaves && viewStateWrites === writes + 1 && native.view === mounted, "重复接管或增加标签");
    },
    async C4() {
      const [file] = fixtures[2];
      const [other] = fixtures[1];
      const oldPath = file.path;
      const newPath = "Docs/Renamed.html";
      const leaf = makeLeaf();
      const study = leaf.view = new StudyWorkspaceView(leaf, plugin);
      try {
        study.load();
        await study.setState({ tabs: [], reader: true, mindmap: false, auxiliary: "none" });
        await study.onOpen();
        const reader = await study.openFile(file);
        checkLoaded(reader, oldPath);
        await study.openFile(other);
        const before = study.getState();
        ensure(!("file" in before), "学习集顶层暴露了 file");
        checkFileState(before.tabs.find(tab => tab.path === oldPath)?.state, oldPath, "非活动标签");
        await app.vault.rename(file, newPath);
        await store.renameDocument(oldPath, newPath);
        await study.remapDocuments([{ oldPath, newPath }], new Set());
        // 直接读取内存标签，避免状态归一化掩盖 remapDocuments 的遗漏。
        checkFileState(study.state.tabs.find(tab => tab.path === newPath)?.state, newPath, "内存标签重命名");
        const after = leaf.getViewState().state;
        ensure(!("file" in after), "重命名后学习集顶层暴露了 file");
        checkFileState(after.tabs.find(tab => tab.path === newPath)?.state, newPath, "学习集标签重命名");
        checkLoaded(await study.openFile(file), newPath);
      } finally {
        await study.onClose();
        study.unload();
        study.containerEl.remove();
        leaves.splice(leaves.indexOf(leaf), 1);
      }
    },
    C5() {
      class FileView extends ItemView {}
      const note = new FileView({ app });
      note.getViewType = () => "markdown";
      const noteLeaf = makeLeaf("markdown", { file: "Docs/Note.md" }, note);
      const markdown = leaves.filter(leaf => leaf.getViewState().type === "markdown");
      const fileViews = leaves.filter(leaf => leaf.view instanceof FileView);
      const homeTypes = ["markdown", "canvas", "kanban", "bases"];
      const homepage = homeTypes.flatMap(type => workspace.getLeavesOfType(type));
      ensure([markdown, fileViews, homepage].every(group => group.length === 1 && group[0] === noteLeaf),
        "Markdown 或主页识别误包含独立阅读器");
      for (const [file, leaf] of opened) {
        const guardKey = leaves.indexOf(leaf) + ":" + leaf.getViewState().state?.file;
        ensure(guardKey === leaves.indexOf(leaf) + ":" + file.path, "guardKey 缺少有效路径 " + guardKey);
      }
      note.containerEl.remove();
    },
    C6() {
      const modal = mount('<div class="modal-container"><div class="prompt"><input class="prompt-input"></div></div>');
      const input = modal.querySelector("input");
      let calls = 0;
      const scope = event => {
        if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "p" && !event.defaultPrevented) calls++;
      };
      window.addEventListener("keydown", scope);
      try {
        input.focus();
        for (const target of [input, window]) {
          for (const flags of Object.values(modifier)) {
            const before = calls;
            ensure(!key(target, flags).defaultPrevented && calls === before + 1 && modalCount() === 0, "Quick Switcher 未收到快捷键");
          }
        }
      } finally {
        window.removeEventListener("keydown", scope);
        modal.remove();
      }
    },
    C7() {
      const hosts = [
        '<div class="modal-container mod-settings">设置</div>',
        '<div class="prompt">独立提示框</div>',
        '<dialog open>原生对话框</dialog>',
        '<div role="dialog" aria-modal="true">第三方模态窗</div>',
      ];
      for (const html of hosts) {
        const modal = mount(html);
        // 从普通目标派发，验证可见模态窗扫描。
        const event = key(document.body, modifier.cmd);
        modal.remove();
        ensure(!event.defaultPrevented && modalCount() === 0, "宿主模态窗未获礼让 " + html);
      }
      const suggestion = mount('<div class="suggestion-container"><input>提示文本</div>');
      const input = suggestion.querySelector("input");
      const text = suggestion.lastChild;
      ensure(!key(text, modifier.cmd).defaultPrevented && modalCount() === 0, "文本节点目标未获礼让");
      input.focus();
      ensure(!key(window, modifier.ctrl).defaultPrevented && modalCount() === 0, "提示框焦点未获礼让");
      suggestion.remove();
      for (const options of [{ altKey: true }, { isComposing: true }]) {
        ensure(!key(document.body, modifier.cmd, options).defaultPrevented && modalCount() === 0,
          "Alt 或输入法按键被消费");
      }
      const event = new KeyboardEvent("keydown", { key: "P", shiftKey: true, metaKey: true, bubbles: true, cancelable: true });
      event.preventDefault();
      let bubbled = false;
      document.body.addEventListener("keydown", () => { bubbled = true; }, { once: true });
      document.body.dispatchEvent(event);
      ensure(bubbled && modalCount() === 0, "已消费事件被二次截停");

      const iframe = mount("<iframe></iframe>");
      try {
        const otherDoc = iframe.contentDocument;
        otherDoc.body.innerHTML = '<div role="dialog" aria-modal="true">独立窗口模态窗</div>';
        ensure(shouldYieldFeatureSearchHotkey(new KeyboardEvent("keydown"), otherDoc),
          "判定未使用指定窗口的模态窗");
      } finally { iframe.remove(); }
    },
    C8() {
      const hidden = mount('<div><div class="modal-container" style="display:none"><div class="prompt">隐藏</div></div>'
        + '<div class="prompt" hidden>隐藏</div><div class="modal-container" style="visibility:hidden">隐藏</div></div>');
      const editor = mount('<div class="cm-content" contenteditable="true">普通编辑器</div>');
      try {
        for (const [target, flags] of [[window, modifier.cmd], [editor, modifier.ctrl]]) {
          if (target === editor) editor.focus();
          ensure(key(target, flags).defaultPrevented && modalCount() === 1, "隐藏模态窗或普通编辑器误锁快捷键");
          closeSearch();
          ensure(modalCount() === 0 && document.querySelectorAll(".ms-modal-bg").length === 0, "Escape 未清理搜索");
        }
      } finally {
        editor.remove();
        hidden.remove();
      }
    },
    async C9() {
      ensure(key(window, modifier.cmd).defaultPrevented && modalCount() === 1, "搜索未打开");
      await sleep(0);
      const input = document.querySelector(".ms-feature-search input.ms-search");
      ensure(input, "搜索输入框不存在");
      const button = mount("<button>可聚焦控件</button>");
      try {
        input.value = "保留查询";
        button.focus();
        ensure(document.activeElement === button, "测试未移开搜索焦点");
        ensure(key(button, modifier.cmd).defaultPrevented, "重复快捷键未消费");
        ensure(document.querySelectorAll(".ms-modal-bg").length === 1 && document.activeElement === input
          && input.value === "保留查询", "搜索重复叠开或未保留原面板");
      } finally {
        button.remove();
        closeSearch();
      }
    },
  };
  installFeatureSearchHotkey(plugin);
  const results = [];
  for (const [id, check] of Object.entries(checks)) {
    try {
      await check();
      results.push({ id, status: "PASS" });
    } catch (error) {
      results.push({ id, status: "FAIL", error: error.stack });
      while (modalCount() && closeSearch().defaultPrevented) {}
    }
  }
  await store.flush();
  return { results, runtimeErrors };
}

window.fixture = { verify };
`;

await withChromium("plugin-compat", source, 1, async ({ evaluate, wait }) => {
  await evaluate(`void fixture.verify().then(
    result => { window.compatResult = result; },
    error => { window.compatResult = { error: error.stack }; }
  ) ?? null`);
  await wait("Boolean(window.compatResult)");
  const { results, runtimeErrors, error } = await evaluate("window.compatResult");
  assert.equal(error, undefined, error);
  assert.deepEqual(results.map(({ id }) => id), Array.from({ length: 9 }, (_, i) => "C" + (i + 1)));
  for (const { id, status, error } of results) console.log(status + " " + id + (error ? "\n" + error : ""));
  const passed = results.filter(({ status }) => status === "PASS").length;
  console.log("COMPAT-01", passed + "/9");
  assert.equal(passed, 9);
  assert.deepEqual(runtimeErrors, []);
});
