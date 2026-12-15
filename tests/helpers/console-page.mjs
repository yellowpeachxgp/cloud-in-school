import { buildDebitEventKey } from "../../packages/finance/src/index.mjs";
import assert from "node:assert/strict";
import { createCampusCloudApp } from "../../apps/api/src/app.mjs";

// 独立于声明清单。这里只描述后台主导航，职责允许共页。
export const consolePages = {
  overview: ["/console", "运维总览", "运维总览"],
  jobs: ["/console/jobs", "预约任务", "预约任务管理"],
  orders: ["/console/orders", "账单退还", "账单与退还"],
  audit: ["/console/audit", "审计日志", "审计日志"],
  schools: ["/console/schools", "学校服务", "学校服务管理"],
  content: ["/console/content", "内容云控", "校园内容云控"]
};

// 只处理本站服务端模板。排除隐藏祖先及非正文，外部样式、布局与命中区域仍须浏览器验收。
function excluded(tag, attrs) {
  return ["head", "template", "noscript", "svg"].includes(tag) ||
    "hidden" in attrs || "inert" in attrs || "disabled" in attrs ||
    attrs.type === "hidden" || attrs["aria-hidden"] === "true" || attrs["aria-disabled"] === "true" ||
    /(?:^|\s)(?:hidden|d-none|sr-only)(?:\s|$)/.test(attrs.class || "") ||
    /(?:display\s*:\s*none|visibility\s*:\s*hidden|pointer-events\s*:\s*none|opacity\s*:\s*0\b(?!\.))/i.test(attrs.style || "");
}

export function visiblePage(html) {
  const root = { nodes: [], text: "" };
  const stack = [root];
  const source = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  for (const [token, name, attributes, text] of source.matchAll(/<\/?([a-z][\w-]*)\b([^>]*)>|([^<]+)/gi)) {
    if (text) {
      if (!stack.at(-1).excluded) for (const node of stack) node.text += " " + text;
      continue;
    }
    const tag = name.toLowerCase();
    if (token.startsWith("</")) {
      assert.equal(stack.pop()?.tag, tag, "控制台模板结束标签不匹配");
      continue;
    }
    const attrs = Object.create(null);
    for (const [, key, double, single, bare] of attributes.matchAll(/([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[key.toLowerCase()] = double ?? single ?? bare ?? "";
    }
    const node = { tag, attrs, nodes: [], text: "", excluded: stack.at(-1).excluded || excluded(tag, attrs) };
    if (!node.excluded) {
      for (const ancestor of stack) ancestor.nodes.push(node);
    } else if (!stack.at(-1).excluded) {
      // 保留初始隐藏的直接子节点供脚本更新反馈栏，不能作为导航、操作或业务数据。
      (stack.at(-1).hiddenChildren ??= []).push(node);
    }
    if (!token.endsWith("/>") && !/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) {
      stack.push(node);
    }
  }
  assert.equal(stack.length, 1, "控制台模板有未闭合元素");
  for (const node of [root, ...root.nodes]) node.text = node.text.replace(/\s+/g, " ").trim();
  return root;
}

export function all(root, tag, attribute, value) {
  return root.nodes.filter((node) => node.tag === tag && (!attribute ||
    (attribute in node.attrs && (value === undefined || node.attrs[attribute] === value))));
}

export function one(root, tag, attribute, value) {
  const matches = all(root, tag, attribute, value);
  assert.equal(matches.length, 1, ["应有唯一可用元素", tag, attribute, value].join(" "));
  return matches[0];
}

export function navLink(page, id) {
  const [path, label] = consolePages[id];
  const sidebar = one(page, "nav", "class", "sidebar-nav");
  const link = one(sidebar, "a", "href", path);
  assert.equal(link.text, label, path + " 缺少可读导航名称");
  return link;
}

export function consoleFixture({ snapshotPath = null } = {}) {
  const app = createCampusCloudApp({
    requireAdminAccess: true, storeOptions: { adminSsoSubjects: [], snapshotPath }, redisEnabled: false,
    financeBridge: { getSiteFinanceMatrix: async () => null }
  });
  let nowMs = Date.now();

  function login(subject, role = "admin", extraRoles = []) {
    const user = app.store.findOrCreateCloudUser({ issuer: app.identity.expectedIssuer, subject, username: subject, role });
    if (extraRoles.length) app.store.setUserRoles(user.id, extraRoles);
    const flow = role === "member" ? "WEB_PORTAL" : "WEB_CONSOLE";
    const session = app.identity.issueDeviceSession(user, "后台隔离验收", null, 1, nowMs, flow);
    const signed = app.identity.signWebSessionCookie({
      cloudUserId: user.id, accessToken: session.access_token, refreshToken: session.refresh_token
    });
    async function read(url, elapsedMs = 2000) {
      nowMs += elapsedMs;
      const res = await app.inject({ url, headers: { cookie: "dis_web_session=" + encodeURIComponent(signed) }, nowMs });
      assert.equal(res.status, 200, url);
      assert.match(res.headers["content-type"], /^text\/html/);
      return res.rawBody;
    }
    async function open(id, home = null) {
      const link = navLink(home ?? visiblePage(await read("/console")), id);
      const html = await read(link.attrs.href);
      const page = visiblePage(html);
      assert.match(navLink(page, id).attrs.class, /\bactive\b/, id + " 未选中");
      const main = one(page, "main");
      assert.equal(one(main, "h1").text, consolePages[id][2], id + " 正文分派错误");
      return { html, main };
    }
    return { user, read, open };
  }

  return { app, login, admin: login("h05-admin") };
}

// 账单页面的已收正例同时需要订单和对应的成功流水。
export function recordPaidOrder(store, order) {
  assert.equal(order.payment_state, "PAID");
  store.reservationOrders.set(order.id, order);
  const key = buildDebitEventKey(order.id);
  store.financeOperations.set(key, {
    kind: "DEBIT", order_id: order.id, event_key: key,
    amount_micropeach: order.price_micropeach, status: "SUCCEEDED"
  });
}
