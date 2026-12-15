import test from "node:test";
import assert from "node:assert/strict";
import { consoleFixture, visiblePage } from "./helpers/console-page.mjs";

test("同一后台缓存下财务授权与收回立即生效", async () => {
  const { app, admin, login } = consoleFixture();
  await admin.open("orders");
  const limited = login("limited-console", "member", ["ADMIN"]);
  async function verifyLimited() {
    const home = await limited.read("/console", 1);
    assert.match(visiblePage(home).text, /运维总览/);
    assert.doesNotMatch(home, /href="\/console\/orders"/);
    const denied = visiblePage(await limited.read("/console/orders", 1));
    assert.match(denied.text, /当前账号没有账单查看权限/);
    assert.doesNotMatch(denied.text, /账单与退还/);
  }
  await verifyLimited();
  app.store.setUserRoles(limited.user.id, ["ADMIN", "FINANCE_OPERATOR"]);
  await limited.open("orders");
  app.store.setUserRoles(limited.user.id, ["ADMIN"]);
  await verifyLimited();
});
