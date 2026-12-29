// 登录 IP 记录 API：
//   gate = 看板访问密码门上报（此时还没有 CRM 会话，故无鉴权，但只认服务端可取到的字段）
//   list = 登录记录读取，仅主管理员与被授予管理权限的子管理员
// 成员登录由 api/crm 的 auth 在服务端直接落库，不经此端点，避免前端伪造身份。
import { recordVisit, readVisits } from "../_shared/visit.js";

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

// 与 crm.js / ai.js identityOf 同契约（含 admin_epoch 换密作废逻辑）
async function identityOf(env, t) {
  if (!t || typeof t !== "string" || t.length !== 36) return null;
  const v = await env.ABANDONED.get("crm:tok:" + t);
  if (!v) return null;
  const epoch = await env.ABANDONED.get("crm:admin_epoch");
  if (epoch) {
    if (v === "admin@" + epoch) return "admin";
    if (v === "admin" || v === "1" || v.indexOf("admin@") === 0) return null;
    return v;
  }
  return v === "1" ? "admin" : v;
}

async function isManager(env, identity) {
  if (!identity || identity === "admin") return false;
  const users = (await env.ABANDONED.get("crm:users", "json")) || {};
  return !!(users[identity] && users[identity].role === "manager");
}

export async function onRequestPost(context) {
  const env = context.env;
  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const action = body.action;

  if (action === "gate") {
    // 客户端只允许传 ok 布尔；IP/UA/归属地全部服务端取，无法伪造
    const r = await recordVisit(env, context.request, { kind: "gate", ok: body.ok === true });
    // recorded 必须同时满足「没被去重/限流」与「写入成功」，否则会把失败当成功报
    return json({ ok: true, recorded: r.ok === true && !r.skipped });
  }
  const identity = await identityOf(env, context.request.headers.get("x-crm-token"));
  if (!identity) return json({ ok: false, error: "forbidden" }, 403);
  if (action === "list") {
    if (identity !== "admin" && !(await isManager(env, identity))) {
      return json({ ok: false, error: "forbidden" }, 403);
    }
    const d = await readVisits(env);
    return json({ ok: true, ...d });
  }
  return json({ ok: false, error: "unknown action" }, 400);
}