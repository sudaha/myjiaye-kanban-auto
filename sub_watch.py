# -*- coding: utf-8 -*-
"""公告订阅 + 截止倒计时哨兵（只读）。

用法：python sub_watch.py
读规则：../_transfer/sub_rules.json   （业务配置，不进公开仓库）
写状态：../_transfer/sub_state.json   （已推送过的 id 与提醒档位，防重复轰炸）

输出协议与欣奕华哨兵一致，定时任务按第一行分支：
  VERDICT=QUIET  无新命中、无新到档提醒
  VERDICT=ALERT  有内容，随后每行一条，竖线分列
  VERDICT=ERROR  数据文件缺失/损坏等，需人工看

覆盖四个已接入的采集源，字段名按本地实际结构取：
  央采  data/board.db:announcements  end_time / purchase_company / enquiry_name
  保利  data/poly_items.json         bid_end_time / tenderer / title
  国铁  data/rail_items.json         bid_end_time / buyer / title
  中煤  data/zhongmei_items.json     end_time / org_name / title
  中化  data/zh_items.json           bid_end / tenderer / project_name
  欣奕华 data/sy_items.json          end_time / company / title
"""
import datetime
import json
import os
import re
import sqlite3

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
OUT = os.path.join(HERE, "..", "_transfer")
RULES = os.path.join(OUT, "sub_rules.json")
STATE = os.path.join(OUT, "sub_state.json")

# 到档提醒：剩余多少小时以内算一档，每档只提醒一次
TIERS = [48, 24, 4]
PLAT_NAME = {"zycg": "央采", "poly": "保利", "rail": "国铁", "zm": "中煤", "zh": "中化", "sy": "欣奕华"}


def load_json(name):
    p = os.path.join(DATA, name)
    obj = json.loads(open(p, encoding="utf-8").read())
    return obj if isinstance(obj, list) else (obj.get("items") or [])


def parse_end(v):
    """把各源五花八门的截止时间转成 naive 北京时间 datetime，失败返回 None。"""
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        sec = v / 1000.0 if v > 1e11 else float(v)
        return datetime.datetime.utcfromtimestamp(sec) + datetime.timedelta(hours=8)
    s = str(v).strip().replace("T", " ")
    if not s or s.startswith("0000"):
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y/%m/%d %H:%M", "%Y/%m/%d"):
        try:
            return datetime.datetime.strptime(s[:19] if "%S" in fmt else s[:16], fmt)
        except ValueError:
            continue
    return None


def rows_zycg():
    con = sqlite3.connect(os.path.join(DATA, "board.db"))
    con.row_factory = sqlite3.Row
    out = []
    for r in con.execute("SELECT id,enquiry_no,enquiry_name,title,purchase_company,category,"
                         "end_time,publish_date,is_end,budget_amount FROM announcements"):
        out.append({
            "plat": "zycg",
            "id": "zycg:" + str(r["id"]),
            "title": (r["enquiry_name"] or r["title"] or "").strip(),
            "org": (r["purchase_company"] or "").strip(),
            "cat": (r["category"] or "").strip(),
            "end": parse_end(r["end_time"]),
            "closed": bool(r["is_end"]),
            "extra": (r["enquiry_no"] or "").strip(),
        })
    con.close()
    return out


def rows_from_json(fname, plat, f_title, f_org, f_end, f_cat=""):
    out = []
    for it in load_json(fname):
        title = str(it.get(f_title) or it.get("title") or "").strip()
        end = parse_end(it.get(f_end))
        out.append({
            "plat": plat,
            "id": plat + ":" + str(it.get("id")),
            "title": title,
            "org": str(it.get(f_org) or "").strip(),
            "cat": str(it.get(f_cat) or it.get("category") or "").strip(),
            "end": end,
            "closed": False,
            "extra": str(it.get("sourcing_no") or it.get("project_code") or it.get("code") or "").strip(),
        })
    return out


def collect():
    rows = rows_zycg()
    rows += rows_from_json("poly_items.json", "poly", "title", "tenderer", "bid_end_time")
    rows += rows_from_json("rail_items.json", "rail", "title", "buyer", "bid_end_time", "category")
    rows += rows_from_json("zhongmei_items.json", "zm", "title", "org_name", "end_time", "category")
    rows += rows_from_json("zh_items.json", "zh", "project_name", "tenderer", "bid_end", "project_type")
    rows += rows_from_json("sy_items.json", "sy", "title", "company", "end_time")
    return rows


def squash(s):
    """匹配用：去掉全部空白。国铁源里 "服 务 器" 这种插空格的写法会让
    直接包含匹配漏掉整批服务器公告——这是实测出来的漏推，不是洁癖。"""
    return re.sub(r"\s+", "", str(s or "")).lower()


def tidy(s):
    # 展示用：只把连续空白压成一个空格，不改变原文用字
    return re.sub(r"\s+", " ", str(s or "")).strip()


def hits(row, rule):
    hay = squash(row["title"]) + squash(row["org"]) + squash(row["cat"])
    kw_ok = any(squash(k) in hay for k in rule.get("kw", []))
    if not kw_ok:
        return False
    return not any(squash(k) in hay for k in (rule.get("exclude") or []))


def fmt_left(dt, now):
    if dt is None:
        return "截止未公示"
    mins = int((dt - now).total_seconds() // 60)
    if mins < 0:
        return "已截止"
    if mins < 60:
        return "仅剩 %d 分钟" % mins
    if mins < 24 * 60:
        return "仅剩 %d 小时" % (mins // 60)
    return "剩 %d 天" % (mins // (24 * 60))


def dl_key(row, tier):
    """提醒去重键。中化同一项目的采购公告与变更公告是不同 id、同标题同截止，
    用 id 做键会在同一档重复提醒（实测重复过 2 组），故按 平台+标题+截止 归一。"""
    return "%s@%d" % (squash(PLAT_NAME.get(row["plat"], row["plat"]) + "|" + row["title"] +
                             "|" + str(row["end"])[:16]), tier)


def tier_of(dt, now):
    """挑出当前应提醒的最紧一档；返回 None 表示还没到提醒窗口。"""
    if dt is None:
        return None
    hours = (dt - now).total_seconds() / 3600.0
    if hours < 0:
        return None
    for t in TIERS:
        if hours <= t:
            return t
    return None


def main():
    now = datetime.datetime.now()
    if not os.path.isfile(RULES):
        print("VERDICT=ERROR")
        print("订阅规则文件不存在：%s" % RULES)
        return 0
    cfg = json.loads(open(RULES, encoding="utf-8").read())
    rules = [r for r in cfg.get("rules", []) if r.get("on", True)]
    state = {"seen": {}, "dl": {}}
    if os.path.isfile(STATE):
        try:
            state = json.loads(open(STATE, encoding="utf-8").read())
        except ValueError:
            pass
    state.setdefault("seen", {})
    state.setdefault("dl", {})
    first_run = not state["seen"] and not state["dl"]

    try:
        rows = collect()
    except Exception as e:
        print("VERDICT=ERROR")
        print("数据读取失败：%s: %s" % (type(e).__name__, e))
        return 0

    lines = []
    seen = state["seen"]
    for rule in rules:
        rid = rule["id"]
        bank = set(seen.get(rid, []))
        newly = []
        for r in rows:
            if r["closed"] or (r["end"] and r["end"] < now):
                continue
            if rule.get("plats") and r["plat"] not in rule["plats"]:
                continue
            if not hits(r, rule):
                continue
            if r["id"] in bank:
                continue
            newly.append(r)
        if newly and not first_run:
            for r in sorted(newly, key=lambda x: x["end"] or now):
                lines.append("新命中|%s|%s|%s|%s|%s|%s" % (
                    rule.get("name", rid), PLAT_NAME.get(r["plat"], r["plat"]),
                    tidy(r["title"])[:52], tidy(r["org"])[:26] or "未公示",
                    (str(r["end"])[:16] if r["end"] else "未公示"), fmt_left(r["end"], now)))
        seen[rid] = list(bank | set(r["id"] for r in newly))[:4000]

    dl_lines = []
    dl = state["dl"]
    for r in rows:
        if r["closed"]:
            continue
        t = tier_of(r["end"], now)
        if t is None:
            continue
        key = dl_key(r, t)
        if dl.get(key):
            continue
        match_rule = ""
        for rule in rules:
            if rule.get("plats") and r["plat"] not in rule["plats"]:
                continue
            if hits(r, rule):
                match_rule = rule.get("name", rule["id"])
                break
        if not match_rule:
            continue
        dl_lines.append("截止提醒|%s|≤%d小时|%s|%s|%s|%s" % (
            PLAT_NAME.get(r["plat"], r["plat"]), t, tidy(r["title"])[:52],
            tidy(r["org"])[:26] or "未公示", str(r["end"])[:16], fmt_left(r["end"], now)))
        dl[key] = now.strftime("%Y-%m-%d %H:%M")
        if len(dl) > 6000:
            for k in sorted(dl)[:1500]:
                del dl[k]
    # 新命中排在截止提醒之前：一次性到档的截止提醒可能有几十条，
    # 若排在前面会把真正的新机会挤出 40 行上限
    lines = lines + sorted(dl_lines)

    os.makedirs(OUT, exist_ok=True)
    with open(STATE, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)

    active = [r for r in rows if not r["closed"] and (not r["end"] or r["end"] >= now)]
    if first_run:
        print("VERDICT=QUIET")
        print("已建立订阅基线：在册 %d 条 / 在投 %d 条 / 规则 %d 条（本次不重复推送历史命中）"
              % (len(rows), len(active), len(rules)))
        return 0
    if not lines:
        print("VERDICT=QUIET")
        print("订阅无新命中、无新到档截止提醒（在投 %d 条）" % len(active))
        return 0
    print("VERDICT=ALERT")
    print("在投 %d 条 · 本次 %d 条提醒" % (len(active), len(lines)))
    for ln in lines[:40]:
        print(ln)
    if len(lines) > 40:
        print("…另有 %d 条未列出" % (len(lines) - 40))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
