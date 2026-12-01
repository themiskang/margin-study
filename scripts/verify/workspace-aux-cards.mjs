/**
 * [INPUT]: 工作区验收夹具、浏览器操作和色彩合成助手。
 * [OUTPUT]: 采样传统布局右侧卡片栏，验证配色、交互和染色隔离。
 * [POS]: 为 workspace-chrome-visual 提供 R2-UI-06 专项。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { join } from "node:path";
import { isEgoBrowserBackend } from "./browser-backend.mjs";

export const AUX_CARDS_SCOPE = /\.ms-(?:workspace-auxiliary|native-list-card|native-deck-[\w-]+|native-quiet|native-add-deck)\b/;

export const AUX_CARDS_PROBE = `
const auxPanel = () => activeCtx.root.querySelector(".ms-workspace-auxiliary")!;
const auxSearch = ".ms-native-deck-search";

function auxColors(el: Element) {
  const styles = getComputedStyle(el);
  return {
    bg: styles.backgroundColor, fg: styles.color, border: styles.borderTopColor,
    borderWidth: parseFloat(styles.borderTopWidth), outline: styles.outlineColor,
    outlineWidth: parseFloat(styles.outlineWidth), outlineStyle: styles.outlineStyle,
    outlineOffset: parseFloat(styles.outlineOffset), hover: el.matches(":hover"),
    active: el.matches(":active"), focus: el.matches(":focus-visible"),
    transition: styles.transitionDuration, opacity: Number(styles.opacity),
  };
}

function auxTargets() {
  return [...auxPanel().querySelectorAll("button:not(:disabled), input, .ms-native-list-card")];
}

const auxSwatch = document.createElement("canvas");
auxSwatch.width = auxSwatch.height = 1;
const auxContext = auxSwatch.getContext("2d", { willReadFrequently: true })!;

function auxColor(raw: string): ParsedColor {
  const parsed = parseColor(raw);
  if (parsed) return parsed;
  if (!CSS.supports("color", raw)) throw new Error("Invalid computed color: " + raw);
  auxContext.clearRect(0, 0, 1, 1);
  auxContext.fillStyle = raw;
  auxContext.fillRect(0, 0, 1, 1);
  const [r, g, b, alpha] = auxContext.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: alpha / 255, raw };
}

function auxRead(el: Element, placeholder = false) {
  const base = auxColors(el);
  const hint = placeholder ? getComputedStyle(el, "::placeholder") : null;
  const foreground = auxColor(hint?.color ?? base.fg);
  if (hint) foreground.a *= Number(hint.opacity);
  const fill = auxColor(base.bg);
  const border = auxColor(base.border);
  const ring = auxColor(base.outline);
  const panel = auxPanel();
  const layers = [];
  for (let ancestor = el.parentElement; ancestor && ancestor !== panel; ancestor = ancestor.parentElement) {
    layers.unshift(auxColor(getComputedStyle(ancestor).backgroundColor));
  }
  function resolveReading(prop: string) {
    const swatch = document.createElement("span");
    swatch.style.color = "var(" + prop + ")";
    panel.appendChild(swatch);
    const color = getComputedStyle(swatch).color;
    swatch.remove();
    return color;
  }
  const paper = resolveReading("--ms-reading-paper");
  const canvas = resolveReading("--ms-reading-canvas");
  const panelColor = auxColor(getComputedStyle(panel).backgroundColor);
  const backgroundClip = getComputedStyle(el).backgroundClip;
  const underlays: [string, ParsedColor][] = [
    ["real", effectiveBackground(panel)],
    ["paper", composite(panelColor, auxColor(paper))],
    ["canvas", composite(panelColor, auxColor(canvas))],
  ];
  if (activeCtx.root.dataset.readingTheme === "white" && document.body.classList.contains("theme-light")) {
    for (const [label, color] of [["white", "rgb(255, 255, 255)"], ["gray", "rgb(229, 229, 229)"], ["ink", "rgb(200, 204, 210)"]]) {
      underlays.push([label, composite(panelColor, auxColor(color))]);
    }
  }
  const samples = underlays.map(([label, underlay]) => {
    const outer = layers.reduce((below, layer) => composite(layer, below), underlay);
    const inner = composite(fill, outer);
    const edge = composite(border, backgroundClip === "border-box" ? inner : outer);
    return { label, underlay, outer, inner, edge, text: contrastRatio(foreground, inner),
      edgeOutside: contrastRatio(edge, outer), edgeInside: contrastRatio(edge, inner),
      ring: contrastRatio(ring, base.outlineOffset < 0 ? inner : outer) };
  });
  return { ...base, foreground: hint?.color ?? base.fg, samples };
}

(window as any).__auxCards = {
  prepare: async () => {
    const { view, store, set, delta, root } = activeCtx;
    const selection = { templateId: "standard", sceneId: "excerpt", interfaceMode: "traditional" };
    set.scene = selection;
    store.addCard({ id: "card-aux-principle", docPath: delta.path, type: "excerpt", title: "罪刑法定原则",
      front: "法无明文规定不为罪，法无明文规定不处罚。", back: "刑法总则", tags: ["刑法"],
      links: [], color: "#f6c987", createdAt: "2026-11-30T00:00:00Z" });
    store.addCard({ id: "card-aux-elements", docPath: delta.path, type: "excerpt", title: "构成要件",
      front: "先判断客观构成要件，再判断主观构成要件。", back: "犯罪构成", tags: ["刑法"],
      links: [], color: "#9bd4b4", createdAt: "2026-11-30T00:00:00Z" });
    const deck = store.createReviewDeck("刑法总则复习", set.id);
    store.enqueueReviewInDeck(["card-aux-principle", "card-aux-elements"], deck.id, undefined, new Date("2026-01-01T00:00:00Z"));
    view.state.documentNavigation = true;
    view.selectAuxiliary("review");
    await until(() => !!auxPanel().querySelector(".ms-native-list-card strong"), "Review cards not rendered");
    await frame();
    return { traditional: !root.classList.contains("has-scene-header"), kind: root.dataset.auxiliary,
      filter: auxPanel().querySelector('[aria-label^="筛选到期复习卡片"]')?.getAttribute("aria-label") };
  },
  snapshot: () => {
    const panel = auxPanel();
    const rows = [...panel.querySelectorAll(".ms-native-list-card")];
    const search = panel.querySelector(auxSearch)!;
    return {
      panel: toBox(panel.getBoundingClientRect()),
      paper: effectiveBackground(panel), hostOverrides: document.body.style.length,
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      placeholder: auxRead(search, true), input: auxRead(search),
      head: auxRead(panel.querySelector(".ms-native-deck-head")!),
      rows: rows.map(row => ({ id: (row as HTMLElement).dataset.reviewCard,
        style: auxRead(row), title: auxRead(row.querySelector("strong")!), text: auxRead(row.querySelector("div")!),
        strip: getComputedStyle(row).borderBottomColor, stripWidth: parseFloat(getComputedStyle(row).borderBottomWidth) })),
      targets: auxTargets().map(el => {
        const name = el.getAttribute("aria-label") ?? el.querySelector("strong")!.textContent!;
        const rect = el.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        const style = auxRead(el);
        return { name, x, y, hit: el.contains(document.elementFromPoint(x, y)),
          style, kind: el.tagName,
          text: el.tagName === "INPUT" || !!el.textContent?.trim(),
          icon: !!el.querySelector("svg") };
      }),
    };
  },
  state: (index: number) => auxRead(auxTargets()[index]),
  ids: () => [...auxPanel().querySelectorAll("[data-review-card]")].map(row => (row as HTMLElement).dataset.reviewCard),
  dye: async () => {
    const { view, root } = activeCtx;
    const prefix = "--ms-aux-card-";
    const dye = "rgb(255, 0, 128)";
    const changes: { style: CSSStyleDeclaration; name: string; original: string }[] = [];
    function visit(rules: CSSRuleList) {
      for (const rule of [...rules]) {
        if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
        if (!(rule instanceof CSSStyleRule)) continue;
        for (const name of [...rule.style].filter(name => name.startsWith(prefix))) {
          changes.push({ style: rule.style, name, original: rule.style.getPropertyValue(name) });
        }
      }
    }
    for (const sheet of [...document.styleSheets]) visit(sheet.cssRules);
    const names = [...new Set(changes.map(({ name }) => name))];
    function sample(selectors: string[]) {
      return selectors.map(selector => {
        const el = root.querySelector(selector);
        if (!el) return { selector, missing: true };
        const cs = getComputedStyle(el);
        return { selector, color: cs.color, bg: cs.backgroundColor, edge: cs.borderTopColor,
          tokens: names.map(name => cs.getPropertyValue(name)).filter(Boolean) };
      });
    }
    function tint(active: boolean) {
      for (const { style, name, original } of changes) style.setProperty(name, active ? dye : original);
    }
    const samples = [];
    function compare(selectors: string[], target = false) {
      const before = sample(selectors);
      tint(true);
      const dyed = sample(selectors);
      tint(false);
      const restored = sample(selectors);
      samples.push({ target, before, dyed, restored });
    }
    compare([".ms-workspace-auxiliary", ".ms-native-list-card", auxSearch], true);
    compare([".ms-document-navigation", ".ms-document-outline-entry", ".ms-mindmap-root",
      ".ms-workspace-library", ".ms-workspace-toolbar", ".ms-workspace-context"]);
    view.selectAuxiliary("cards");
    await until(() => !!root.querySelector(".ms-board-card"), "Board card not mounted");
    compare([".ms-workspace-auxiliary", ".ms-card-board", ".ms-board-card"]);
    view.showStudyHome();
    await until(() => !!root.querySelector(".ms-study-home-screen"), "Home not mounted");
    compare([".ms-study-home-screen", ".ms-study-home-card"]);
    root.querySelector<HTMLButtonElement>('.ms-study-home-screen [aria-label="关闭工具面板"]')?.click();
    await frame();
    return { samples, names };
  },
};
`;

const hosts = ["light-normal", "dark-low-contrast", "high-contrast"];
const readings = ["white", "sepia", "green", "gray", "dark"];
const off = [8, 8];
const match = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function verifyAuxCards({ browser, evalJson, screenshotDir, screenshotPrefix, staticAudit, realCss }) {
  const api = (fn) => evalJson("window.__auxCards." + fn);
  const move = (x, y) => browser("mouse", "move", String(x), String(y));
  const setTheme = (name) => evalJson(`window.__chromeApi.setTheme(${JSON.stringify(name)})`);
  const media = (reduce) => isEgoBrowserBackend()
    ? browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features: [
      { name: "prefers-color-scheme", value: "light" },
      { name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" },
    ] }))
    : browser("set", "media", "light", ...(reduce ? ["reduced-motion"] : []));
  const failures = [];
  const matrix = {};
  await browser("set", "viewport", "1440", "900");
  const setup = await api("prepare()");
  if (!setup.traditional || setup.kind !== "review" || !setup.filter) failures.push("传统布局右侧卡片栏未初始化");
  const filterSelector = `[aria-label="${setup.filter}"]`;
  await browser("click", filterSelector);
  const search = ".ms-native-deck-search";
  await browser("fill", search, "构成要件");
  const filtered = await api("ids()");
  await browser("fill", search, "");
  const restored = await api("ids()");
  if (!match(filtered, ["card-aux-elements"]) || restored.length !== 2) failures.push("真实筛选或清空失败");

  for (const [w, h] of [[1440, 900], [1280, 800]]) {
    await browser("set", "viewport", String(w), String(h));
    await media(true);
    for (const host of hosts) {
      await setTheme(host);
      for (const reading of readings) {
        const key = `${w}x${h}/${host}/${reading}`;
        await move(...off);
        await evalJson("document.activeElement?.blur() ?? null");
        await evalJson(`window.__chromeApi.setReadingTheme("${reading}")`);
        const snapshot = await api("snapshot()");
        const { panel, input, placeholder, rows, targets } = snapshot;
        if (!snapshot.reduced || rows.length !== 2 || panel.right > w || panel.width <= 0 ||
          (host === "light-normal" && snapshot.hostOverrides !== 0)) failures.push(key + ": 夹具状态");
        if (w === 1440 && (reading === "white" || host === "dark-low-contrast" && reading === "sepia") && screenshotDir) {
          await browser("screenshot", join(screenshotDir, `${screenshotPrefix}-1440x900-${host}-${reading}.png`));
        }
        const min = (state, prop) => Math.min(...state.samples.map(sample => sample[prop]));
        if (min(placeholder, "text") < 4.5) failures.push(key + ": 占位符对比度 " + min(placeholder, "text").toFixed(2));
        if (min(input, "text") < 4.5 || input.borderWidth < 1 ||
          min(input, "edgeOutside") < 3 || min(input, "edgeInside") < 3) failures.push(key + ": 搜索正文或输入边界");
        for (const [index, row] of rows.entries()) {
          if (min(row.title, "text") < 4.5 || min(row.text, "text") < 4.5) failures.push(key + ": 卡片标题或正文");
          if (row.stripWidth !== 9 || row.strip !== ["rgb(246, 201, 135)", "rgb(155, 212, 180)"][index]) failures.push(key + ": 卡片语义色条");
          if (row.style.borderWidth !== 1 || row.style.samples.some(s => s.edgeOutside < 1.10 || s.edgeOutside > 2.6 ||
            ((host === "dark-low-contrast" || ["gray", "dark"].includes(reading)) && Math.max(s.edge.r, s.edge.g, s.edge.b) >= 125))) {
            failures.push(key + ": 卡片描边 " + row.style.border);
          }
        }

        const states = [];
        for (let index = 0; index < targets.length; index++) {
          const target = targets[index];
          const controlIsSearch = target.kind === "INPUT";
          if (!target.hit || min(target.style, "text") < (target.text ? 4.5 : 3)) failures.push(key + "/" + target.name + ": 常态或点击命中");
          await move(target.x, target.y);
          const hover = await api(`state(${index})`);
          await browser("mouse", "down", "left");
          const active = await api(`state(${index})`);
          await move(...off);
          await browser("mouse", "up", "left");
          if ((!hover.hover || !active.active) && !controlIsSearch) failures.push(key + "/" + target.name + ": Chromium 指针状态");
          if (!controlIsSearch && (target.style.bg === hover.bg || active.bg === hover.bg)) failures.push(key + "/" + target.name + ": 悬停或按下反馈");
          if (Math.min(min(hover, "text"), min(active, "text")) < (target.text ? 4.5 : 3) ||
            target.style.transition.split(",").some(duration => parseFloat(duration))) failures.push(key + "/" + target.name + ": 指针对比度或减少动态效果");
          states.push({ index, hover, active });
        }
        await evalJson('window.__chromeApi.focusTopTargetPredecessor(".ms-native-deck-head .ms-tb-btn")');
        const keyboardStates = [];
        for (let index = 0; index < targets.length; index++) {
          await browser("press", "Tab");
          const item = await api(`state(${index})`);
          keyboardStates.push(item);
          const target = targets[index];
          if (!item.focus || item.outlineStyle !== "solid" || item.outlineWidth < 2 || min(item, "ring") < 3 ||
            min(item, "text") < (target.text ? 4.5 : 3) || item.opacity < 0.99) {
            failures.push(key + "/" + target.name + ": 键盘焦点或对比度");
          }
        }
        matrix[key] = { ...snapshot, states, keyboardStates };
      }
    }
  }
  await setTheme("dark-low-contrast");
  await evalJson('window.__chromeApi.setReadingTheme("sepia")');
  const isolation = await api("dye()");
  await media(false);
  const staticFailures = [];
  if (staticAudit.colors.length || staticAudit.broad !== 5 || staticAudit.outside.length) staticFailures.push("直接颜色或变量选择器越界");
  if (!isolation.names.length || isolation.samples.some(({ target, before, dyed, restored }) =>
    before.some(item => item.missing) || !match(before, restored) ||
    (target ? match(before, dyed) || dyed.some(item => !item.tokens.includes("rgb(255, 0, 128)")) :
      !match(before, dyed) || dyed.some(item => item.tokens.length)))) staticFailures.push("染色隔离");
  if (realCss === false) failures.push("真实 Obsidian app.css 字节数不符");

  return [
    { name: "R2-UI-06 C11-1: Scoped card sidebar colors and dye isolation",
      passed: !staticFailures.length, details: { failures: staticFailures, staticAudit, isolation } },
    { name: "R2-UI-06 C11-2: Card text, search hint, controls and focus across 30 layouts",
      passed: !failures.length, details: { failures, matrix, setup, filtered, restored } },
  ];
}
