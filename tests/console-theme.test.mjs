import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { renderConsoleHtml } from "../apps/console/src/main.mjs";

const styles = ["liquid-glass", "flutter-m3", "fresh-breeze", "cream-pastel"];
const names = ["毛玻璃", "经典 M3", "清新森系", "奶油手账"];

// 只运行页面实际输出的首屏脚本，不触发登录或工作台请求。
function openPage(html, saved, blocked = false) {
  const attributes = {};
  const handlers = {};
  const labels = [...html.matchAll(/<span data-ui-style-label>/g)].map(() => ({}));
  const buttons = [...html.matchAll(/<button [^>]*\bdata-ui-style-toggle\b/g)];
  assert.equal(labels.length, buttons.length);
  const document = {
    documentElement: { setAttribute(key, value) { attributes[key] = value; } },
    querySelectorAll: selector => selector === "[data-ui-style-label]" ? labels : [],
    addEventListener(event, handler) { handlers[event] = handler; }
  };
  const localStorage = {
    getItem(key) {
      if (blocked) throw new Error("本地存储不可用");
      return saved.get(key) ?? null;
    },
    setItem(key, value) {
      if (blocked) throw new Error("本地存储不可用");
      saved.set(key, value);
    }
  };
  const script = html.split("</head>")[0].match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, { document, localStorage, window: { matchMedia: () => ({ matches: blocked }) } });
  handlers.DOMContentLoaded();
  return {
    attributes, labels,
    click(index) {
      handlers.click({ target: { closest: selector => selector === "[data-ui-style-toggle]" && buttons[index] } });
    },
    navigate() {
      labels.splice(0, labels.length, {});
      handlers["console:stage-updated"]();
    }
  };
}

test("登录页、控制台和移动栏共用四种风格，切换与局部刷新保留明暗偏好", () => {
  const saved = new Map([["xp_theme", "dark"], ["xpeach-ui-style", "unknown"]]);
  const login = openPage(renderConsoleHtml(), saved);
  assert.equal(login.labels.length, 1);
  assert.equal(login.attributes["data-ui-style"], styles[0]);
  login.click(0);
  login.click(0);
  assert.equal(saved.get("xpeach-ui-style"), "fresh-breeze");
  const consoleHtml = renderConsoleHtml({ user: { username: "示例", role: "admin" }, activeNav: "console" });
  const page = openPage(consoleHtml, saved);
  assert.equal(page.labels.length, 2);
  for (let i = 2; i < 10; i++) {
    assert.equal(page.attributes["data-theme"], "dark");
    assert.equal(page.attributes["data-ui-style"], styles[i % 4]);
    assert.deepEqual(page.labels.map(label => label.textContent), [names[i % 4], names[i % 4]]);
    page.click(i % 2);
  }
  page.navigate();
  assert.equal(page.labels[0].textContent, "清新森系");
  page.click(0);
  assert.equal(page.labels[0].textContent, "奶油手账");
  assert.equal(openPage(renderConsoleHtml(), saved).attributes["data-ui-style"], "cream-pastel");
  assert.equal(saved.get("xp_theme"), "dark");
});

test("存储不可用时仍跟随系统明暗并允许临时切换", () => {
  const page = openPage(renderConsoleHtml(), new Map(), true);
  page.click(0);
  assert.equal(page.attributes["data-theme"], "dark");
  assert.equal(page.labels[0].textContent, "经典 M3");
});

test("清新森系和奶油手账的浅色卡片不会覆盖深色背景与正文", () => {
  const css = readFileSync(new URL("../apps/console/public/static/xpeach-sdk.css", import.meta.url), "utf8");
  for (const style of styles.slice(2)) {
    const selector = '[data-ui-style="' + style + '"]';
    assert.ok(css.includes(selector + ':not([data-theme="dark"]) {'));
    const dark = css.split('[data-theme="dark"]' + selector + " {")[1].split("}")[0];
    assert.match(dark, /--xp-primary:/);
    assert.doesNotMatch(dark, /--xp-(?:bg|surface|text)[\w-]*:/);
  }
});
