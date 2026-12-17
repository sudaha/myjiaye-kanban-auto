# -*- coding: utf-8 -*-
"""欣奕华 SRM 待响应哨兵：只读查询，回答"现在有没有要我们公司马上处理的事"。

三档真实入口都用同一套 Bearer + Content-Sign 通路验通过，计数与界面卡片一致：
  被邀请待报名  module sourcing_sup_involved_list
                rules enrollStartStatus EQ START + stage_status_ek EQ NOT_ENROLLED
  待报价        同模块 rules stageStatus EQ GOING + stage_status_ek EQ NOT_OFFER
  公开项目待报名 module sourcing_sup_not_involved_list（无 rules）
再加消息中心未读提醒（标题「供应商报名/报价参与提醒」= 有人发询价了）。

基线只写仓库外的本机文件：里面是我方参与状态与消息内容，属公司内部信息。
绝不做：不调用报名/报价/提交类接口，不下载标书或报价附件，不回显 token 与账号。
"""
import json
import pathlib
import time

import sineva_fetcher as F

ROOT = pathlib.Path(__file__).resolve().parent
STATE = ROOT.parent / "_transfer" / "sy_watch_state.json"
MOD = "/jbl/api/module-data/"
MSG = ("/jbl/api/info-status?page=0&size=20&sort=createdDate,DESC"
       "&propertyNames=readStatus&propertyValues=0")
UNREAD = "/jbl/api/info-status/get-unread-count"
INVOLVED = "sourcing_sup_involved_list"
NOT_INVOLVED = "sourcing_sup_not_involved_list"
RULE_ENROLL = [{"field": "enrollStartStatus", "option": "EQ", "values": ["START"]},
               {"field": "stage_status_ek", "option": "EQ", "values": ["NOT_ENROLLED"]}]
RULE_OFFER = [{"field": "stageStatus", "option": "EQ", "values": ["GOING"]},
              {"field": "stage_status_ek", "option": "EQ", "values": ["NOT_OFFER"]}]
EMPTY = {"seen_msg_ids": [], "seen_keys": [], "token_alerted": False}


def read_token():
    return F.read_token()[0]


def page(tok, module, rules):
    body = ('{"direction":"DESC","property":"id","fromClientType":"pc","number":0,'
            '"sorts":[],"rules":' + json.dumps(rules) +
            ',"size":50,"specialConditions":[],"dynamicFormCode":"sourcing",'
            '"developmentSystemId":null,"debugFlag":false,"ignoreCountFlag":true,'
            '"ignoreSumFlag":true}')
    d = F.call(MOD + module + "/page?ignoreCountFlag=true&ignoreSumFlag=true", body, tok)
    return d.get("content") or [], d.get("totalElements") or 0


def describe(tok, row):
    src = row.get("src_sourcing_b") or row
    sid = str(src.get("id") or "")
    out = {"key": "%s|%s|%s" % (src.get("no"), row.get("stage_status_ek"), sid),
           "no": src.get("no") or "", "name": src.get("name") or "",
           "join": src.get("join_type_ek") or "", "end": "", "left": "截止未公示"}
    if not sid:
        return out
    try:
        dd = F.call_get(F.DETAIL_PATH + sid, tok)
        iso = dd.get("sourcingRoundValidEndTime") or ""
        out["end"] = F.bj(iso)
        ms = F.to_ms(iso)
        if ms:
            rest = ms - int(time.time()) * 1000
            if rest <= 0:
                out["left"] = "已截止"
            elif rest < 3600000:
                out["left"] = "仅剩 %d 分钟" % (rest // 60000)
            elif rest < 86400000:
                out["left"] = "仅剩 %.1f 小时" % (rest / 3600000.0)
            else:
                out["left"] = "还剩 %d 天" % (rest // 86400000)
    except Exception:
        out["left"] = "截止未公示"
    return out


def load_state():
    if not STATE.is_file():
        return dict(EMPTY)
    try:
        s = json.loads(STATE.read_text(encoding="utf-8") or "{}")
    except Exception:
        return dict(EMPTY)
    if not isinstance(s, dict):
        return dict(EMPTY)
    for k in EMPTY:
        s.setdefault(k, list(EMPTY[k]) if isinstance(EMPTY[k], list) else EMPTY[k])
    return s


def save_state(s):
    s["last_run"] = time.strftime("%Y-%m-%d %H:%M", time.localtime())
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")


def bj_msg(iso):
    return F.bj(iso or "")


def main():
    import urllib.error

    first_run = not STATE.is_file()
    st = load_state()
    tok = read_token()
    if not tok:
        print("VERDICT=NO_TOKEN")
        print("欣奕华 token 文件缺失，无法判断是否有待响应事项；需要在 Chrome 登录后重新取 token。")
        return 0

    try:
        enroll, enroll_n = page(tok, INVOLVED, RULE_ENROLL)
        offer, offer_n = page(tok, INVOLVED, RULE_OFFER)
        pubs, pub_n = page(tok, NOT_INVOLVED, [])
        unread = F.call_get(UNREAD, tok)
        msgs = F.call_get(MSG, tok)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            print("VERDICT=TOKEN_EXPIRED")
            print("欣奕华接口返回 %d，登录 token 已失效或过期，需要重新登录取 token 后才能继续盯。" % e.code)
            return 0
        print("VERDICT=ERROR")
        print("欣奕华查询失败 HTTP %d：%s" % (e.code, str(e)[:80]))
        return 0
    except Exception as e:
        print("VERDICT=ERROR")
        print("欣奕华查询失败：%s %s" % (type(e).__name__, str(e)[:80]))
        return 0

    todos = []
    for row in enroll:
        todos.append(("报名", describe(tok, row)))
    for row in offer:
        todos.append(("报价", describe(tok, row)))
    for row in pubs:
        todos.append(("公开报名", describe(tok, row)))

    seen = set(str(x) for x in st.get("seen_msg_ids") or [])
    rows = msgs if isinstance(msgs, list) else []
    hits = []
    for m in rows:
        info = m.get("information") or {}
        title = info.get("title") or ""
        if ("报价" not in title) and ("报名" not in title):
            continue
        hits.append({"mid": str(m.get("id")), "at": bj_msg(info.get("createdDate")),
                     "title": title, "body": (info.get("content") or "")[:80]})
    fresh = hits if first_run else [h for h in hits if h["mid"] not in seen]

    urgent = [t for t in todos if t[1]["left"].startswith("仅剩")]
    # 已过期的待办项只汇总不逐条催，否则每半小时重复同一条噪音
    live = [t for t in todos if t[1]["left"] != "已截止"]
    stale = len(todos) - len(live)
    need = bool(live) or (bool(fresh) and not first_run)
    if first_run and not todos:
        need = False

    print("VERDICT=%s" % ("ALERT" if need else "QUIET"))
    print("档位：被邀请待报名=%d 待报价=%d 公开待报名=%d｜未读提醒=%s｜本次新提醒=%d"
          % (enroll_n, offer_n, pub_n, unread if not isinstance(unread, dict) else unread.get("data"), len(fresh)))
    if first_run:
        print("说明：首次运行建立基线，未读提醒不逐条播报（共 %d 条与本业务相关的未读）。" % len(hits))
    for kind, t in live:
        print("待响应|%s|%s|%s|%s|%s" % (kind, t["no"], t["name"][:40], t["end"] or "截止未公示", t["left"]))
    if stale:
        print("已过期未处理=%d（不再逐条催办）" % stale)
    for h in (fresh if not first_run else []):
        print("新提醒|%s|%s|%s" % (h["at"], h["title"], h["body"]))
    if urgent:
        print("紧急：%d 项在 24 小时内截止" % len(urgent))
    if not need:
        print("没有需要立刻处理的报名或报价。")

    st["seen_msg_ids"] = [h["mid"] for h in hits][-200:] if not first_run else \
        list({str(x.get("id")) for x in rows})[-200:]
    save_state(st)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
