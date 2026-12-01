/**
 * [INPUT]: 复用工作区视觉夹具的颜色函数、主题切换和浏览器会话。
 * [OUTPUT]: 顶栏玻璃、横向滚动和跨主题交互的 T10 断言与采样。
 * [POS]: 扩展 workspace-chrome-visual，同一夹具支持基线与候选对照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { join } from "node:path";
import { isEgoBrowserBackend } from "./browser-backend.mjs";

// 这些函数在合成宿主内运行，使用宿主已有的颜色合成函数。
function installTopGlassProbe() {
  const context = () => document.querySelector(".ms-workspace-context");
  const toolbar = () => document.querySelector(".ms-workspace-toolbar");
  const buttons = () => [...context().querySelectorAll("button"),
    toolbar().querySelector(".ms-workspace-follow-selection"),
    toolbar().querySelector(".ms-excerpt-destination")];
  const readName = (button) => button.getAttribute("aria-label");
  const snapshot = (el) => {
    const cs = getComputedStyle(el);
    return {
      color: parseColor(cs.color), fill: parseColor(cs.backgroundColor), border: parseColor(cs.borderTopColor),
      borderWidth: parseFloat(cs.borderTopWidth), radius: parseFloat(cs.borderTopLeftRadius),
      blur: cs.backdropFilter, shadow: cs.boxShadow, mask: cs.maskImage,
      outline: parseColor(cs.outlineColor), outlineStyle: cs.outlineStyle,
      outlineWidth: parseFloat(cs.outlineWidth), outlineOffset: parseFloat(cs.outlineOffset),
      transition: cs.transitionDuration, hover: el.matches(":hover"), active: el.matches(":active"),
      focus: el.matches(":focus-visible"),
    };
  };
  const overflow = () => {
    const el = context();
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      scroll: el.scrollLeft, max: el.scrollWidth - el.clientWidth,
      left: el.hasAttribute("data-overflow-left"), right: el.hasAttribute("data-overflow-right"),
      mask: getComputedStyle(el).maskImage, width: r.width, height: r.height,
    };
  };
  const point = (index) => {
    const button = buttons()[index];
    const r = button.getBoundingClientRect();
    const c = context().getBoundingClientRect();
    const left = index < 7 ? Math.max(c.left, r.left) : r.left;
    const right = index < 7 ? Math.min(c.right, r.right) : r.right;
    const x = Math.round((left + right) / 2);
    const y = Math.round((r.top + r.bottom) / 2);
    return { x, y, name: readName(button), width: right - left, hit: button.contains(document.elementFromPoint(x, y)) };
  };
  const focus = () => {
    const el = document.activeElement;
    const r = el.getBoundingClientRect();
    const c = context().getBoundingClientRect();
    const style = snapshot(el);
    const reach = Math.max(0, style.outlineOffset + style.outlineWidth);
    return {
      name: el.getAttribute("aria-label"), index: buttons().indexOf(el), visible: style.focus,
      outline: style.outlineWidth,
      fullyVisible: r.left - reach >= c.left - 0.5 && r.right + reach <= c.right + 0.5 &&
        r.top - reach >= c.top - 0.5 && r.bottom + reach <= c.bottom + 0.5,
      mask: getComputedStyle(context()).maskImage,
      scroll: context().scrollLeft,
    };
  };
  const read = async (index) => {
    await frame();
    const el = buttons()[index];
    // 真实交互后读取最终样式，避免颜色过渡的中间色。
    await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})));
    const style = snapshot(el);
    const divider = getComputedStyle(el, "::after");
    const cs = getComputedStyle(el);
    const separator = divider.content !== "none" && parseFloat(divider.height) > 0
      ? parseColor(divider.backgroundColor) : parseColor(cs.borderRightColor);
    const bar = toolbar();
    const shell = index < 7 ? context() : el;
    const shellStyle = snapshot(shell);
    const root = bar.closest(".ms-study-workspace");
    const reading = root.dataset.readingTheme;
    const darkHost = document.body.classList.contains("theme-dark");
    const palette = Object.fromEntries(["paper", "canvas"].map(name => {
      const probe = document.createElement("span");
      probe.style.color = "var(--ms-reading-" + name + ")";
      root.append(probe);
      const color = parseColor(getComputedStyle(probe).color);
      probe.remove();
      return [name, color];
    }));
    const backdrops = [["toolbar", effectiveBackground(bar)]];
    const r = shell.getBoundingClientRect();
    // 顶栏胶囊跨过 44px 工具栏底边。分别读取上下两半实际命中的底层。
    for (const [name, y] of [["upper", r.top + 4], ["lower", r.bottom - 4]]) {
      const behind = document.elementsFromPoint(r.left + r.width / 2, y)
        .find(node => !shell.contains(node));
      if (behind) backdrops.push([name, effectiveBackground(behind)]);
    }
    backdrops.push(...Object.entries(palette));
    if (reading === "white" && !darkHost) {
      backdrops.push(...["rgb(255,255,255)", "rgb(229,229,229)", "rgb(200,204,210)"]
        .map(raw => [raw, parseColor(raw)]));
    }
    const content = [...el.querySelectorAll(
      ".ms-workspace-context-label, .ms-workspace-context-value, .ms-workspace-follow-selection-label, svg",
    )].map(node => {
      const cs = getComputedStyle(node);
      const icon = node.matches("svg");
      return { kind: icon ? "icon" : "text", color: parseColor(icon && cs.stroke !== "currentcolor" && cs.stroke !== "none" ? cs.stroke : cs.color) };
    });
    if (!content.length) content.push({ kind: "icon", color: style.color });
    const samples = backdrops.map(([source, backdrop]) => {
      const background = composite(shellStyle.fill, backdrop);
      const fill = index < 7 ? composite(style.fill, background) : background;
      const edge = composite(style.border, index < 7 ? fill : background);
      return {
        source, backdrop, fill: { r: fill.r, g: fill.g, b: fill.b, a: fill.a }, content: content.map(({ kind, color }) => ({
          kind, ratio: color ? contrastRatio(color, fill) : 0,
        })),
        // 右侧按钮描边叠在填充之上。文本入口使用其文字和箭头识别。
        edgeOutside: contrastRatio(edge, backdrop), edgeInside: contrastRatio(edge, fill),
        separator: index === 1 || index === 2 ? (separator ? contrastRatio(separator, fill) : 0) : null,
        ring: contrastRatio(style.outline, style.outlineOffset < 0 ? fill : backdrop),
      };
    });
    return { ...style, reading, name: readName(el), samples };
  };
  window.__topGlass = {
    material: () => ({
      toolbar: snapshot(toolbar()), context: snapshot(context()), bottom: snapshot(document.querySelector(".ms-bottom-primary")),
      buttons: buttons().map(snapshot), inlineOverrides: document.body.style.length,
      hostClasses: [...document.body.classList],
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    }),
    overflow, point, focus, read,
    scrollTo: async (left) => {
      context().scrollLeft = left;
      await frame();
      await frame();
      return overflow();
    },
    waitForEdge: async (right) => {
      await until(() => Math.abs(context().scrollLeft -
        (right ? context().scrollWidth - context().clientWidth : 0)) <= 1, "顶栏水平滚动未抵达端点", 1200);
      await frame();
      return overflow();
    },
    watchClick: () => {
      window.__topGlassClick = null;
      context().addEventListener("click", event => {
        const button = event.target.closest("button");
        window.__topGlassClick = button && { name: readName(button), trusted: event.isTrusted };
      }, { capture: true, once: true });
    },
    clickResult: (index) => ({
      ...window.__topGlassClick,
      opened: index < 2
        ? !!document.querySelector(index === 0 ? ".ms-study-home-screen" : ".ms-study-home")
        : [...document.querySelectorAll("#test-menu")].some(menu => menu.textContent.includes(
          index === 2 ? "系统场景模板" : "关闭文档视图",
        )),
    }),
  };
}

export const TOP_GLASS_PROBE = `(${installTopGlassProbe.toString()})();`;

const hosts = ["light-normal", "dark-low-contrast", "high-contrast", "obsidian-dark-only"];
const readings = ["white", "sepia", "green", "gray", "dark"];
const wideShots = new Set(["light-normal/white", "dark-low-contrast/white",
  "dark-low-contrast/sepia", "high-contrast/white"]);
const off = { x: 8, y: 8 };
const isDark = ({ fill }) => fill.a >= 0.92 && Math.max(fill.r, fill.g, fill.b) < 100;
const glass = ({ fill, blur }) => fill.a >= 0.72 && fill.a <= 0.84 &&
  Number(blur.match(/blur\(([\d.]+)px\)/)?.[1]) >= 18;

export async function verifyTopGlass({ browser, evalJson, screenshotDir, screenshotPrefix, cssAudit, realCss }) {
  const evalTop = (expr) => evalJson("window.__topGlass." + expr);
  const move = ({ x, y }) => browser("mouse", "move", String(x), String(y));
  const view = (w, h) => browser("set", "viewport", String(w), String(h));
  const capture = (name) => screenshotDir &&
    browser("screenshot", join(screenshotDir, `${screenshotPrefix}-top-glass-${name}.png`));
  const media = (reduce) => isEgoBrowserBackend()
    ? browser("cdp", "Emulation.setEmulatedMedia", JSON.stringify({ features: reduce ?
      [{ name: "prefers-reduced-motion", value: "reduce" }] : [] }))
    : browser("set", "media", "light", ...(reduce ? ["reduced-motion"] : []));
  const wheel = (right) => isEgoBrowserBackend()
    ? browser("mouse", "wheel", right ? "1000" : "-1000", "0")
    : browser("scroll", right ? "right" : "left", "1000", "--selector", ".ms-workspace-context");
  const materials = {};
  const interactions = {};
  const materialFailures = [];
  const accessibilityFailures = [];

  await view(1440, 900);
  await evalJson("window.__chromeApi.enterTopChromeMode()");
  await evalJson('window.__chromeApi.selectBottomScene("excerpt", false)');
  await media(true);
  for (const host of hosts) {
    await evalJson(`window.__chromeApi.setTheme(${JSON.stringify(host)})`);
    for (const reading of readings) {
      const key = `${host}/${reading}`;
      await evalJson(`window.__chromeApi.setReadingTheme(${JSON.stringify(reading)})`);
      await move(off);
      await browser("eval", "document.activeElement?.blur()");
      const material = materials[key] = await evalTop("material()");
      if (wideShots.has(key)) await capture(`1440x900-${host}-${reading}`);
      const [doc, map, , , follow, dest] = material.buttons.slice(3);
      const darkHost = host === "dark-low-contrast" || host === "obsidian-dark-only";
      const dark = darkHost || reading === "gray" || reading === "dark";
      if (dark ? ![material.context, material.toolbar, follow, dest].every(isDark) :
        ![material.context, follow, dest].every(glass)) {
        materialFailures.push(key + ": 胶囊或右键玻璃参数");
      }
      if ([doc, map].some(item => item.fill.a > 0.35) ||
          [follow, dest].some(item => item.radius < 14) ||
          key === "light-normal/white" && [follow, dest].some(item => item.border.a > 0.75)) {
        materialFailures.push(key + ": 文档和脑图微片或右键圆角与描边");
      }
      if (!material.reducedMotion || host === "light-normal" && material.inlineOverrides !== 0) {
        accessibilityFailures.push(key + ": 主题夹具或减少动态效果");
      }
      const entries = interactions[key] = [];
      for (let index = 0; index < material.buttons.length; index++) {
        const point = await evalTop(`point(${index})`);
        if (!point.hit) {
          accessibilityFailures.push(key + "/" + point.name + ": 中心无法命中");
          continue;
        }
        const read = () => evalTop(`read(${index})`);
        await move(off);
        await browser("eval", "document.activeElement?.blur()");
        const normal = await read();
        await move(point);
        const hover = await read();
        await browser("mouse", "down", "left");
        const active = await read();
        await move(off);
        await browser("mouse", "up", "left");

        const selector = index < 7 ? `.ms-workspace-context > button:nth-of-type(${index + 1})` :
          index === 7 ? ".ms-workspace-follow-selection" : ".ms-excerpt-destination";
        const prev = await evalJson(`window.__chromeApi.focusTopTargetPredecessor(${JSON.stringify(selector)})`);
        if (prev.hasPrev) await browser("press", "Tab");
        else {
          await browser("press", "Tab");
          await browser("press", "Shift+Tab");
        }
        const focus = await read();
        const states = { normal, hover, active, focus };
        entries.push({ index, name: point.name, states });
        if (normal.hover || normal.active || normal.focus || !hover.hover || !active.active || !focus.focus ||
            (normal.fill.raw === hover.fill.raw && normal.color.raw === hover.color.raw) ||
            active.fill.raw === hover.fill.raw || focus.outlineWidth < 2 ||
            focus.outlineStyle !== "solid" || normal.transition.split(",").some(duration => parseFloat(duration) !== 0)) {
          accessibilityFailures.push(key + "/" + point.name + ": Chromium 交互态或反馈");
        }
        for (const [state, value] of Object.entries(states)) {
          for (const sample of value.samples) {
            const failures = [
              ...sample.content.filter(item => item.ratio < (item.kind === "text" ? 4.5 : 3)).map(item => item.kind),
              ...(index >= 7 && Math.max(sample.edgeInside, sample.edgeOutside) < 3 ? ["border"] : []),
              ...(sample.separator != null && sample.separator < 3 ? ["separator"] : []),
              ...(state === "focus" && sample.ring < 3 ? ["focus"] : []),
            ];
            if (failures.length) accessibilityFailures.push(`${key}/${point.name}/${state}/${sample.source}: ${failures.join(", ")}`);
          }
        }
      }
    }
  }

  await evalJson('window.__chromeApi.setTheme("light-normal")');
  await evalJson('window.__chromeApi.setReadingTheme("white")');
  await browser("eval", "document.activeElement?.blur()");
  await move(off);
  await view(380, 700);
  const start = await evalTop("scrollTo(0)");
  await capture("380x700-start");
  const middle = await evalTop("scrollTo(Math.round(window.__topGlass.overflow().max / 2))");
  await capture("380x700-middle");
  await move(start);
  await wheel(true);
  const end = await evalTop("waitForEdge(true)");
  await capture("380x700-end");
  await wheel(false);
  const restored = await evalTop("waitForEdge(false)");
  const scrollFailures = [];
  if (!(start.max > 0 && start.right && !start.left && start.mask !== "none" &&
        middle.left && middle.right && middle.mask !== start.mask &&
        end.left && !end.right && end.scroll === end.max && end.mask !== middle.mask &&
        restored.right && !restored.left && restored.mask === start.mask)) {
    scrollFailures.push("窄窗开始、中段、末端和反向返回的两侧指示");
  }
  await evalJson("window.__chromeApi.focusTopTargetPredecessor('.ms-workspace-context > button:nth-of-type(2)')");
  await browser("press", "Tab");
  await browser("press", "Shift+Tab");
  const focused = [await evalTop("focus()")];
  for (let i = 1; i < 7; i++) {
    await browser("press", "Tab");
    focused.push(await evalTop("focus()"));
    if (i === 3) await capture("380x700-focus-document");
  }
  await browser("press", "Shift+Tab");
  focused.push(await evalTop("focus()"));
  if (focused.some((state, i) => state.index !== (i === 7 ? 5 : i) || !state.visible ||
      !state.fullyVisible || state.outline < 2 || state.mask !== "none")) {
    scrollFailures.push("窄窗 Tab/Shift+Tab 后焦点环完整可见");
  }
  await browser("eval", "document.activeElement?.blur()");
  await view(1440, 900);
  const wide = await evalTop("scrollTo(0)");
  if (wide.max > 0 || wide.left || wide.right || wide.mask !== "none") {
    scrollFailures.push("同一顶栏恢复宽窗后边缘指示消退");
  }
  await view(380, 700);
  const narrowAgain = await evalTop("scrollTo(0)");
  if (!narrowAgain.right || narrowAgain.left || narrowAgain.mask === "none") {
    scrollFailures.push("同一顶栏缩回窄窗后恢复右缘指示");
  }
  const clicks = [];
  for (const index of [3, 2, 1, 0]) {
    await browser("eval", "document.activeElement?.blur()");
    await evalTop("scrollTo(0)");
    const point = await evalTop(`point(${index})`);
    await evalTop("watchClick()");
    if (point.hit) {
      await move(point);
      await browser("mouse", "down", "left");
      await browser("mouse", "up", "left");
    }
    const result = await evalTop(`clickResult(${index})`);
    clicks.push({ point, result });
    if (!point.hit || !result.trusted || result.name !== point.name || !result.opened) {
      scrollFailures.push(point.name + ": 窄窗实际点击");
    }
    await browser("press", "Escape");
    await browser("eval", "document.querySelector('#test-menu')?.remove()");
  }
  await evalJson("window.__chromeApi.enterTopChromeMode()");
  await view(1440, 900);
  await media(false);
  const isolation = await evalJson("window.__chromeApi.checkTopTokenDyeIsolation()");
  if (!isolation.passed || cssAudit.hardcoded !== 0 || cssAudit.broad !== 5 || cssAudit.outside !== 0) {
    accessibilityFailures.push("硬编码、宿主变量作用域或高饱和染色隔离");
  }
  if (realCss === false) accessibilityFailures.push("验收使用真实的 600178 B Obsidian app.css");

  return [
    { name: "R2-UI-05 T10-1: Top glass surfaces, pill outlines and dark shell",
      passed: materialFailures.length === 0, details: { failures: materialFailures, materials } },
    { name: "R2-UI-05 T10-2: Scroll edges, real clicks and fully visible keyboard focus",
      passed: scrollFailures.length === 0,
      details: { failures: scrollFailures, start, middle, end, restored, wide, narrowAgain, focused, clicks } },
    { name: "R2-UI-05 T10-3: Real states, worst-backdrop WCAG and token isolation",
      passed: accessibilityFailures.length === 0,
      details: { failures: accessibilityFailures, interactions, isolation, cssAudit } },
  ];
}
