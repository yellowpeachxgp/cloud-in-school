import { okEnvelope } from "../../../../packages/contracts/src/index.mjs";
import { route } from "./route-table.mjs";

export const MOMENTS_CLAIM_PATH = "/claim/{tagCode}";

function escapeClaimHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createMomentsClaimRoute({ store }) {
  return route("GET", MOMENTS_CLAIM_PATH, "getAntiLostClaimPage", "public", ({ params, requestId }) => {
    const rawCode = params.tagCode.trim().toUpperCase();
    const foundTag = (store.momentsState?.anti_lost_tags || []).find((t) => t.tag_code.toUpperCase() === rawCode);
    const isDisabledOrMissing = !foundTag || String(foundTag.status || "").toUpperCase() === "DISABLED";
    const activeTag = isDisabledOrMissing ? null : foundTag;
    // Public projection: ONLY expose owner_contact when BOTH owner explicitly set status=LOST (owner_declared_lost === true)
    // AND owner explicitly opted into contact_visibility === 'PUBLIC_WHEN_LOST'!
    // Restricted/private/NORMAL/legacy tags NEVER expose owner_contact, even after anonymous report-found!
    const canPubliclyShowContact = Boolean(
      activeTag &&
        activeTag.contact_visibility === "PUBLIC_WHEN_LOST" &&
        activeTag.owner_declared_lost === true &&
        (activeTag.status === "LOST" || activeTag.status === "FOUND_REPORTED") &&
        activeTag.owner_contact
    );
    const itemTitle = activeTag ? escapeClaimHtml(activeTag.item_name) : "未登记或已停用的防丢标签";
    const ownerName = !activeTag
      ? "未知失主"
      : canPubliclyShowContact
        ? escapeClaimHtml(activeTag.owner_name)
        : "已登记失主";
    const ownerContact = !activeTag
      ? "未找到有效的防丢码登记记录"
      : canPubliclyShowContact
        ? escapeClaimHtml(activeTag.owner_contact)
        : "失主联系方式受隐私保护，请通过下方表单留言通知失主";
    const returnNote = activeTag
      ? escapeClaimHtml(activeTag.return_note)
      : "该防丢码尚未在云端登记或已被失主停用，无法投递拾得通知。";
    const formHtml = activeTag
      ? [
          '<form id="f">',
          '<label>拾得/放置地点 *</label>',
          '<input id="loc" required placeholder="例如：图书馆一楼服务台 / 一餐厅服务台"/>',
          '<label>您的称呼或联系方式</label>',
          '<input id="contact" placeholder="例如：QQ / 微信 / 电话（选填）"/>',
          '<label>补充留言</label>',
          '<textarea id="memo" rows="2" placeholder="描述物品当前放置位置"></textarea>',
          '<button type="submit">通知失主已拾得</button>',
          '<div id="ok" class="msg">已提交拾得线索，失主打开「日在校园」即可收到提醒，感谢您的热心相助！</div>',
          '<div id="err" class="err"></div>',
          '</form>',
          '<script>',
          'document.getElementById("f").addEventListener("submit", function(e){',
          '  e.preventDefault();',
          '  var okEl = document.getElementById("ok"); var errEl = document.getElementById("err");',
          '  okEl.style.display = "none"; errEl.style.display = "none";',
          '  fetch("/api/v1/moments/anti-lost-tags/" + encodeURIComponent(' + JSON.stringify(rawCode) + ') + "/report-found", {',
          '    method: "POST", headers: {"Content-Type": "application/json"},',
          '    body: JSON.stringify({found_location: document.getElementById("loc").value, finder_contact: document.getElementById("contact").value, message: document.getElementById("memo").value})',
          '  }).then(function(r){ return r.json().then(function(j){ if(!r.ok || !j.ok) throw new Error((j.error && j.error.message) || "提交失败，请检查防丢码是否有效"); okEl.style.display = "block"; }); })',
          '  .catch(function(ex){ errEl.textContent = ex.message || "网络异常，未能提交拾得通知"; errEl.style.display = "block"; });',
          '});',
          '</script>'
        ].join("\n")
      : "";
    const html = [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>',
      '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>',
      '<title>防丢码认领 · ' + escapeClaimHtml(rawCode) + '</title>',
      '<style>',
      'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f4f7fb;color:#111827;margin:0;padding:20px;}',
      '.card{max-width:440px;margin:16px auto;background:#fff;border-radius:18px;padding:22px;box-shadow:0 8px 24px rgba(15,23,42,0.06);}',
      '.badge{display:inline-block;background:#e0f2fe;color:#0369a1;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;}',
      'h1{font-size:20px;margin:10px 0 4px;}',
      '.meta{font-size:13px;color:#4b5563;margin-bottom:14px;}',
      '.note{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px;font-size:14px;line-height:1.5;margin-bottom:16px;}',
      'label{display:block;font-size:13px;font-weight:600;margin:10px 0 4px;}',
      'input,textarea{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:10px;padding:10px;font-size:14px;}',
      'button{width:100%;margin-top:14px;background:#053968;color:#fff;border:none;border-radius:12px;padding:12px;font-size:15px;font-weight:600;cursor:pointer;}',
      '.msg{margin-top:12px;font-size:13px;color:#059669;font-weight:600;display:none;}',
      '.err{margin-top:12px;font-size:13px;color:#dc2626;font-weight:600;display:none;}',
      '</style></head><body><div class="card">',
      '<span class="badge">日在校园 · 防丢码 ' + escapeClaimHtml(rawCode) + '</span>',
      '<h1>' + itemTitle + '</h1>',
      '<div class="meta">失主：' + ownerName + ' · 联系：' + ownerContact + '</div>',
      '<div class="note">' + returnNote + '</div>',
      formHtml,
      '</div></body></html>'
    ].join("\n");
    return {
      status: activeTag ? 200 : 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "x-request-id": requestId
      },
      rawBody: html,
      body: okEnvelope(activeTag ? "CLAIM_PAGE_OK" : "CLAIM_TAG_NOT_FOUND", { tag_code: rawCode }, requestId)
    };
  });
}
