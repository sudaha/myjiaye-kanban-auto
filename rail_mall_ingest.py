# -*- coding: utf-8 -*-
"""国铁商城批采：把浏览器抓回的原始响应解析入库 data/rail_mall_items.json。

输入（浏览器在已登录 Chrome 内抓取后落盘，接口原样响应）：
  _diag/rail_mall_1223/list_pages.json   列表条目数组
  _diag/rail_mall_1223/contents.json     [{"uuid":..., "resp": queryContent 原始响应}]

口径与 rail_fetcher/export_static 保持一致：
  - 正文取 queryContent.data.bytes（HTML），按锚点保留「物资名称/计划采购数量/计量单位/品牌/商品描述」，
    单行长文本，不清洗换行（见记忆：单行长文本字段锚点解析）。
  - 只保留报价未截止且属于允许品类的项目；已截止项留在原始文件里供后续参数/成交情报复用。
  - 合并而非覆盖：同 uuid 以本次为准，历史条目保留。

用法：python rail_mall_ingest.py [--dry]
"""
import datetime
import html as htmllib
import io
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(BASE, os.pardir, "_diag", "rail_mall_1223")
OUT_JSON = os.path.join(BASE, "data", "rail_mall_items.json")
ATT_JSON = os.path.join(BASE, "data", "rail_mall_attachments.json")
DETAIL_URL = "https://mall.95306.cn/mall-view/negotiationArea/details-project-ann?uuid=%s"
SOURCE = "mall.95306.cn批量采购专区"
ACCESS = "登录采集·无需API Key·需要UKey/SSO登录态"

EXCLUDE = ("打印机", "多功能一体机", "复印机", "扫描仪", "会议平板", "智慧黑板", "商显",
           "广告机", "拼接屏", "电视", "平板电脑", "显示器", "对讲", "人脸校验终端",
           "维修", "维保", "租赁", "外包", "终止", "流标", "废标", "中标", "成交", "结果",
           # 实测在办清单里的假命中：标题带“电脑/机”但不是整机
           "电脑桌", "电脑椅", "录音笔", "录音电台", "记录仪", "手持机", "手持终端", "多模终端",
           "智能办公本", "手机", "摄像机", "球机", "显示屏", "复印纸", "蓄电池", "UPS",
           "平板床", "耳机", "键盘", "鼠标")

# 标题优先定类：正文里出现“存储/硬盘”会把“信创台式电脑”误判成存储，故标题能定类就不看正文
RULES = (
    ("笔记本", ("笔记本", "便携式计算机")),
    ("服务器", ("服务器",)),
    ("存储", ("磁盘阵列", "企业级硬盘", "硬盘", "存储")),
    ("网络设备", ("交换机", "路由器", "防火墙", "网络安全", "网络设备")),
    ("台式机", ("台式机", "台式计算机", "台式电脑", "微型计算机", "信创终端", "计算机终端",
               "一体式计算机", "工作站", "信创电脑", "信创电脑", "办公电脑", "计算机", "电脑", "主机")),
)


def classify(title, body=""):
    t = title or ""
    if any(x in t for x in EXCLUDE):
        return None
    for cat, keys in RULES:
        if any(k in t for k in keys):
            return cat
    # 不做“标题定不了再看正文”的兜底：公告正文模板里普遍出现“电脑/主机/服务器”等字样，
    # 实测会把“工作背包/车载智能终端/75寸一体机”误判进来。定不了类即视为不相关。
    return None


def to_text(raw_html):
    """HTML 正文转纯文本：只剥标签，保留 --> 占位（下游按锚点清洗，不能在这里删）。"""
    t = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw_html or "", flags=re.S | re.I)
    t = re.sub(r"<[^>]{0,400}?>", " ", t)
    t = htmllib.unescape(t).replace("\xa0", " ")
    return re.sub(r"[ \t]+", " ", t).strip()


def span(raw_html, sid):
    m = re.search(r'id="%s"[^>]*>(.*?)</' % re.escape(sid), raw_html or "", flags=re.S | re.I)
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "", m.group(1)))).strip() if m else ""


def att_name(a):
    """接口附件名在 attachmentName（fileName/name 都不存在，取错会得到空名）。"""
    return str(a.get("attachmentName") or a.get("attViewName") or a.get("name") or "").strip()


def parse_buyer(raw_html, text):
    """正文模板里的 purchaserUnitName span 写在 HTML 注释内且为空，真实值只在纯文本标签后。"""
    for m in (re.search(r"采购人单位[:：]\s*([^\s（）()]+)", text),
              re.search(r"采购单位[:：]\s*([^\s（）()]+)", text)):
        if m and m.group(1) and "--" not in m.group(1):
            return m.group(1).strip()
    return span(raw_html, "purchaserUnitName")


def brand_scope(text):
    if "品牌" not in text:
        return ""
    m = re.search(r"品牌[:：]\s*([^\s：:]+(?:[,，、/]\s*[^\s：:]+)*)", text)
    b = (m.group(1) if m else "").strip()
    return "" if (not b or re.search(r"数量|单位|金额|描述|名称|采购", b)) else b


def norm_dt(s):
    s = (s or "").strip().replace("T", " ")[:19]
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s + " 23:59:59"
    if re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$", s):
        return s + ":00"
    return s


def main():
    dry = "--dry" in sys.argv
    lst = json.load(io.open(os.path.join(RAW, "list_pages.json"), encoding="utf-8"))
    cnts = []
    for fn in ("contents.json", "contents_extra.json"):     # 两轮详情：标题筛的一轮 + 在办全量一轮
        fp = os.path.join(RAW, fn)
        if os.path.isfile(fp):
            cnts += json.load(io.open(fp, encoding="utf-8"))
    seen_u, uniq = set(), []
    for c in cnts:
        u = str(c.get("uuid") or "")
        if u and u not in seen_u:
            seen_u.add(u)
            uniq.append(c)
    cnts = uniq
    now = datetime.datetime.now()
    now_s = now.strftime("%Y-%m-%d %H:%M:%S")

    old = {"items": []}
    if os.path.isfile(OUT_JSON):
        old = json.load(io.open(OUT_JSON, encoding="utf-8"))
    by_uuid = {str(i.get("uuid")): i for i in (old.get("items") or [])}

    kept, skipped, expired = [], [], []
    for c in cnts:
        uuid = str(c.get("uuid") or "")
        d = ((c.get("resp") or {}).get("data")) or {}
        raw_html = d.get("bytes") or ""
        text = to_text(raw_html)
        title = (d.get("title") or d.get("projectBulletinTitle") or "").strip()
        cat = classify(title, text)
        end = norm_dt(d.get("applyEndTime") or "")
        if not cat:
            skipped.append(uuid)
            continue
        if not end or end < now_s:
            expired.append((uuid, end, title[:40]))
            continue
        rec = {
            "id": "", "uuid": uuid, "platform": "rail", "source": SOURCE, "title": title,
            "category": cat, "publish_date": (norm_dt(d.get("approvalTime")) or "")[:10],
            "bid_end_time": end, "buyer": parse_buyer(raw_html, text) or "国铁采购单位（正文待识别）",
            "detail_text": text, "detail_url": DETAIL_URL % uuid,
            "brand_scope": brand_scope(text), "projId": str(d.get("projId") or ""),
            "project_code": span(raw_html, "projectNumber"), "source_access": ACCESS,
        }
        by_uuid[uuid] = rec
        kept.append(rec)

    items = sorted(by_uuid.values(), key=lambda x: (x.get("bid_end_time") or ""), reverse=True)
    open_now = [i for i in items if (i.get("bid_end_time") or "") >= now_s]

    # 需要补附件的：本次新入库、接口有附件、且本机尚未落盘
    have = {}
    if os.path.isfile(ATT_JSON):
        a = json.load(io.open(ATT_JSON, encoding="utf-8"))
        for k, v in (a.get("items") or {}).items():
            have[k] = [x.get("name") for x in (v.get("attachments") or [])]
    need = []
    for c in cnts:
        uuid = str(c.get("uuid") or "")
        if uuid not in {i["uuid"] for i in kept}:
            continue
        d = ((c.get("resp") or {}).get("data")) or {}
        atts = d.get("attachmentList") or []
        if not atts:
            continue
        got = set(have.get(uuid) or [])
        miss = [{"id": str(a.get("id") or ""), "associationId": str(a.get("associationId") or ""),
                 "attachmentType": str(a.get("attachmentType") or ""), "name": att_name(a)}
                for a in atts if att_name(a) and att_name(a) not in got]
        if miss:
            need.append({"uuid": uuid, "projId": str(d.get("projId") or ""), "title": (d.get("title") or "")[:60],
                         "attachments": miss})

    stat = {
        "platform": "rail", "source": SOURCE,
        "login": "有效（供应商账号已登录，UKey证书登录）",
        "auth": "SSO登录态 Authorization token（未落盘）", "api_key_required": False,
        "page_size": "12（服务端上限）",
        "scan": ("queryProjectPageList(purchase-service) 翻页至 oldest<2026-11-20（183页/%d条）"
                 "+ queryContent %d条；标题优先定类；仅保留未截止允许品类" % (len(lst), len(cnts))),
        "pages_scanned": 183, "checked": len(lst), "detail_success": len(cnts),
        "kept_this_run": len(kept),
    }
    doc = {"updated_at": now.astimezone().isoformat(timespec="seconds"),
           "source_status": stat, "count": len(items), "items": items}

    print("列表条目 %d | 详情 %d | 本次入库新增/更新 %d | 品类不符跳过 %d | 已截止不展示 %d"
          % (len(lst), len(cnts), len(kept), len(skipped), len(expired)))
    print("合并后库内条目 %d（含历史），其中当前未截止 %d 条 —— 只有这些会上看板" % (len(items), len(open_now)))
    import collections
    print("未截止品类：", collections.Counter(i["category"] for i in open_now).most_common())
    print("未截止报价截止跨度：", min(i["bid_end_time"] for i in open_now), "→", max(i["bid_end_time"] for i in open_now))
    print("品牌范围非空 %d / %d；采购单位待识别 %d；有项目编号 %d"
          % (sum(1 for i in open_now if i.get("brand_scope")), len(open_now),
             sum(1 for i in open_now if "待识别" in (i.get("buyer") or "")),
             sum(1 for i in open_now if i.get("project_code"))))
    print("待补附件项目 %d 个，共 %d 个文件" % (len(need), sum(len(n["attachments"]) for n in need)))
    for n in need[:6]:
        print("   ", n["projId"][:12], n["title"], len(n["attachments"]), "个")
    if kept:
        s = kept[0]
        print("样例：", s["title"][:40], "|", s["category"], "| 发布", s["publish_date"], "| 截止", s["bid_end_time"],
              "| 采购单位", s["buyer"][:26], "| 品牌", (s["brand_scope"] or "不限")[:24],
              "| 正文", len(s["detail_text"]), "字 | --> 保留", s["detail_text"].count("-->"))

    json.dump(need, io.open(os.path.join(RAW, "need_attach.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    if dry:
        print("[dry] 未写入", OUT_JSON)
        return
    json.dump(doc, io.open(OUT_JSON, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("已写入", OUT_JSON)


if __name__ == "__main__":
    main()
