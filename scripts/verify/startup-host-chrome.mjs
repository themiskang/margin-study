/**
 * [INPUT]: 依赖启动套件的真实浏览器会话与桌面宿主夹具。
 * [OUTPUT]: 返回 A4 的宿主栏、窗口控件、拖曳区与两种专注退出证据。
 * [POS]: startup-behavior 的 A4 驱动，复用公开门禁浏览器后端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";

export async function runHostChromeAcceptance(browser, obsidianCss) {
  const result = { id: "A4", name: "嵌入态宿主栏与专注态窗口控件", details: { obsidianCss } };
  const details = result.details;
  const read = async (code) => JSON.parse((await browser("eval", code)).stdout);
  const mount = (windows, hide) => read(`window.mountHostChrome(${windows}, ${hide}).then(() => true)`);
  const chrome = () => read("window.hostChrome.chrome()");
  const focus = () => read("window.hostChrome.focus()");
  const visible = ({ display, width, height }) => display !== "none" && width > 0 && height > 0;
  const assertVisibleChrome = (state) => {
    assert.ok(visible(state.tabBar), `宿主标签栏不可见 ${JSON.stringify(state)}`);
    assert.ok(visible(state.ribbon), `宿主 Ribbon 不可见 ${JSON.stringify(state)}`);
    assert.notEqual(state.ribbonWidth, "0px");
  };
  const assertWindowControls = (state) => {
    assert.equal(state.controls.length, 3);
    for (const control of state.controls) assert.equal(control.hits, control.total, JSON.stringify(control));
  };
  const assertRestored = (state) => {
    assert.equal(state.focused, false);
    assert.equal(state.reparented, false);
    assert.equal(state.restored, true);
    assert.equal(state.exit, null);
  };

  try {
    if (!obsidianCss.appCssReal) {
      console.log("SKIP 本机真实 Obsidian app.css 注入，使用公开宿主夹具执行 A4");
      await browser("eval", "document.body.classList.add('fixture-host-css-fallback')");
    }
    await mount(true);
    details.defaultActive = await chrome();
    assert.equal(details.defaultActive.setting, "false");
    assertVisibleChrome(details.defaultActive);
    assert.deepEqual(details.defaultActive.docks, [false, false]);
    for (const side of ["left", "right"]) await browser("click", `#host-${side}`);
    details.docksClosed = (await chrome()).docks;
    assert.deepEqual(details.docksClosed, [true, true]);
    for (const side of ["left", "right"]) await browser("click", `#host-${side}`);
    details.docksReopened = (await chrome()).docks;
    assert.deepEqual(details.docksReopened, [false, false]);
    await browser("click", "#host-note");
    details.defaultBackground = await chrome();
    assertVisibleChrome(details.defaultBackground);
    assert.equal(details.defaultBackground.activeFile, "Daily Note.md");
    assert.equal(details.defaultBackground.trustedNoteClicks, 1);
    await browser("click", "#host-study");
    details.defaultWindow = await focus();
    assertWindowControls(details.defaultWindow);

    await mount(true, true);
    details.optInActive = await chrome();
    assert.equal(details.optInActive.setting, "true");
    assert.equal(details.optInActive.tabBar.display, "none");
    assert.equal(details.optInActive.ribbon.display, "none");
    assert.equal(details.optInActive.ribbonWidth, "0px");
    details.optInWindow = await focus();
    assertWindowControls(details.optInWindow);
    assert.equal(details.optInWindow.hiddenDragRegion, "drag");
    assert.equal(details.optInWindow.hiddenDragPointHitsHost, true);
    details.optInBackground = await read("window.hostChrome.switchToNote(); window.hostChrome.chrome()");
    assertVisibleChrome(details.optInBackground);
    assert.equal(details.optInBackground.activeFile, "Daily Note.md");

    for (const [platform, windows] of [["windows", true], ["macos", false]]) {
      await mount(windows);
      const enterFocus = async () => {
        await browser("click", '[aria-label="专注工作区"]');
        if (!windows) await read("window.hostChrome.setInterface('scenes'); true");
      };
      await enterFocus();
      const state = details[platform] = { focused: await focus() };
      const focused = state.focused;
      assert.equal(focused.focused, true);
      assert.equal(focused.sceneHeader, !windows);
      assert.equal(focused.reparented, true);
      assert.ok(focused.stageTop > 0);
      assert.equal(focused.dragRegion, "drag");
      assert.equal(focused.dragPointHitsHost, true);
      assertWindowControls(focused);
      assert.ok(focused.exit && visible(focused.exit));
      assert.equal(focused.exit.text, "退出专注（Esc）");
      for (const label of ["Minimize", "Maximize", "Close"]) {
        await browser("click", `.titlebar-button[aria-label="${label}"]`);
      }
      state.windowClicks = (await focus()).windowClicks;
      assert.deepEqual(state.windowClicks, ["Minimize", "Maximize", "Close"]);
      if (!windows) {
        await read("window.hostChrome.toggleCleanView(); true");
        state.cleanFocus = await focus();
        assert.ok(state.cleanFocus.exit && visible(state.cleanFocus.exit));
      }
      await browser("click", ".ms-exit-focus");
      state.clickRestored = await focus();
      assertRestored(state.clickRestored);
      if (!windows) await read("window.hostChrome.toggleCleanView(); window.hostChrome.setInterface('traditional'); true");
      await enterFocus();
      await browser("press", "Escape");
      state.escapeRestored = await focus();
      assertRestored(state.escapeRestored);
    }
    return { ...result, passed: true };
  } catch (error) {
    return { ...result, passed: false, error: error.message };
  } finally {
    await browser("eval", "window.hostChrome?.dispose()").catch(() => {});
  }
}
