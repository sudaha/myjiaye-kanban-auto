# -*- coding: utf-8 -*-
"""中国兵工物资集团电子商务平台（阳光七采）公告归一化入库。

与央采/保利不同，本平台接口需要登录态：
  POST https://msapi.norincogroup-ebuy.com/bidtdweb/index/announce/goods?ssid=M81190&sid=M81190&subsystem=S00000&_t=<ms>
  body {page,size,stage,order:"DESC",orderName:"datePublish",subsystem,ssid,sid,extend?}
  鉴权为 Authorization 头（站点 axios 拦截器自动附加），匿名请求返回 code:401。
因此 GitHub CI 无法自动采集，原始数据只能由本机已登录 Chrome 里的 nr_collect.js 产出，
本脚本只负责「读原始件 → 归一化 → 合并进 data/nr_items.json」，不联网、不碰凭据。

原始件契约（nr_collect.js 的输出，一次采集一个文件）：
  data/nr_raw/run_<UTC时间戳>.json
  {
    "collected_at": "2026-12-16 15:00:00",
    "lists":   [ { "stage": "PRICE", "data": [<列表项原始对象>] } ],
    "details": { "<id>": {详情 data 原始对象} },
    "sources": { "<id>": {采购明细 data 原始对象} }
  }

字段口径与央采对齐说明（缺失的一律留空，不编造）：
  央采 specification（技术要求正文）在本平台 JSON 里不存在——详情只有短备注 remark，
  技术要求多在附件（常见 .rar）里。故 has_tech 仅在 remark 或自定义列真的带内容时为真。
"""
import argparse
import datetime
import io
import json
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
RAW_DIR = os.path.join(BASE, "data", "nr_raw")
OUT_JSON = os.path.join(BASE, "data", "nr_items.json")

PLATFORM = "nr"
PLATFORM_NAME = "兵工阳光七采"

STAGES = {
    "WAIT_START": "即将开始",
    "PRICE": "正在报价",
    "END": "报价结束",
    "TRADED": "成交公告",
    "SUSPEN": "场次暂停",
    "STOP": "场次中止",
}
INQUIRY_SOURCE = {10: "询比价", 20: "竞价", 30: "单一来源"}
PURCHASE_TYPE = {0: "服务类集团级集采", 1: "货物类集团级集采", 2: "子集团级集采", 3: "外协外购"}

# 我方产品线（台式机/笔记本/一体机 + 网络设备）与可参与的 IT 硬件线索
IT_WORDS = (
    "台式机", "台式电脑", "计算机", "笔记本", "便携式计算机", "一体机", "工作站", "服务器",
    "显示器", "键盘", "鼠标", "打印机", "复印", "扫描仪", "交换机", "路由器", "防火墙",
    "无线", "AP", "机柜", "UPS", "存储", "磁盘阵列", "网络设备", "办公", "电脑",
    "投影仪", "会议系统", "监控", "摄像", "安防", "操作系统", "数据库", "软件", "硒鼓", "耗材",
)
# 命中这些词的项目基本不是我们能投的（军工加工件、化工原料、工程物资）
SERVICE_WORDS = (
    "审计", "评估", "咨询", "法律服务", "律师", "检验", "检测", "认证", "翻译", "设计",
    "监理", "造价", "招标代理", "人力资源", "培训", "保险", "回购", "清产核资",
)
NON_IT_WORDS = (
    "化工原料", "有机化学", "试剂", "消泡剂", "钢材", "钢板", "管材", "轴承", "密封件",
    "加工件", "铭牌", "机加工", "铸造", "锻造", "电镀", "火工", "发射药",
    "气动", "液压", "传感器", "备件", "配件", "润滑油", "刀具", "量具",
    # 本平台大量军工配套件，名称与我们产品线无关，归到工业物资而不是「其他」
    "电连接器", "连接器", "印制板", "电缆组件", "电缆", "插头", "插座", "线束", "组件",
    "零部件", "零件", "结构件", "钣金", "弹簧", "法兰", "阀门", "泵", "电机", "减速机",
    "输送带", "光缆", "光纤", "端子", "继电器", "开关", "接触器", "焊接", "热处理",
)
# 自定义列里算「技术要求」的列名（成交公告动态列同款字段）
TECH_COLS = ("规格要求", "技术要求", "规格型号", "规格/型号", "规格", "型号", "品牌要求", "品牌",
             "技术参数", "参数要求", "参数", "材质", "标准")


def _txt(v):
    if v is None:
        return ""
    if isinstance(v, dict):
        return _txt(v.get("name") or v.get("code") or "")
    return str(v).strip()


def _enum_code(v):
    """列表里的 stage/origin 都是 {code,name,value} 对象；判定必须取 code，
    取 name 会拿到中文，后续所有按 code 的分支全部失效。"""
    if isinstance(v, dict):
        return _txt(v.get("code"))
    return _txt(v)


def _stage_name(stage_obj, stage_code):
    if stage_code in STAGES:
        return STAGES[stage_code]
    return _txt(stage_obj) or stage_code or ""


def _date(v):
    s = _txt(v)
    return s[:10] if len(s) >= 10 else s


def _as_int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def _num(v):
    try:
        if v in (None, ""):
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def goods_from_list_row(row):
    """列表行的 querySourceList 只有品目名与大纲字段，够用来做品类与 IT 判定。"""
    out = []
    for g in (row.get("querySourceList") or []):
        if not isinstance(g, dict):
            continue
        name = _txt(g.get("goodsName"))
        if not name:
            continue
        item = {"name": name, "category_total": "", "num": _num(g.get("purchaseNum")),
                "measure": _txt(g.get("measure")), "attrs": {}}
        for k in ("outlineTitle", "outlineValue"):
            v = _txt(g.get(k))
            if v:
                item["attrs"][k] = v
        out.append(item)
    return out


def goods_from_source(detail_data):
    """采购明细：customPropertyList 给动态列名，goodsPage.list 里 strN 是列值。"""
    props = {}
    for p in ((detail_data or {}).get("customPropertyList") or []):
        if isinstance(p, dict) and _txt(p.get("field")):
            props[_txt(p.get("field"))] = _txt(p.get("name"))
    out = []
    for r in (((detail_data or {}).get("goodsPage") or {}).get("list") or []):
        if not isinstance(r, dict):
            continue
        attrs = {}
        for field, label in props.items():
            v = _txt(r.get(field))
            if v and label:
                attrs[label] = v
        out.append({
            "name": _txt(r.get("goodsName")),
            "category_total": _txt(r.get("categoryTotal")),
            "num": _num(r.get("purchaseNum")),
            "measure": _txt(r.get("measure")),
            "attrs": attrs,
        })
    return [g for g in out if g["name"]] or out


def traded_result(detail_data):
    """成交公告的结果表：只保留列名与行值，不猜哪一列是中标品牌。"""
    props = {}
    for p in ((detail_data or {}).get("customPropertyList") or []):
        if isinstance(p, dict) and _txt(p.get("field")):
            props[_txt(p.get("field"))] = _txt(p.get("name"))
    rows = []
    for r in (((detail_data or {}).get("pricePage") or {}).get("list") or []):
        if not isinstance(r, dict):
            continue
        row = {}
        for field, label in props.items():
            v = _txt(r.get(field))
            if v:
                row[label or field] = v
        if row:
            rows.append(row)
    return rows


def tech_text_of(remark, goods, cols_text=""):
    """技术要求正文：平台没有 specification 字段，只能拼短备注 + 自定义技术列。"""
    parts = []
    remark = _txt(remark)
    if remark:
        parts.append(remark)
    if _txt(cols_text):
        parts.append(_txt(cols_text))
    for g in (goods or []):
        for label in TECH_COLS:
            v = _txt((g.get("attrs") or {}).get(label))
            if v:
                parts.append(("%s：%s" % (_txt(g.get("name")), v)) if _txt(g.get("name")) else v)
    seen, out = set(), []
    for p in parts:
        p = p.strip()
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return "\n".join(out)


def goods_brief(goods):
    """品目速览：同名品目在一条询价里会重复出现，去重后再截断，否则卡片上是一串重复字。"""
    names = []
    for g in (goods or []):
        n = _txt(g.get("name"))
        if n and n not in names:
            names.append(n)
    if not names:
        return ""
    shown = "、".join(names[:4])
    return shown + ("…共%d种" % len(names) if len(names) > 4 else "")


def classify(goods, title, code):
    """品类：优先平台自有类目首段（真实、可核），无类目再按关键词兜底。"""
    for g in (goods or []):
        ct = _txt(g.get("category_total"))
        if ct:
            return ct.split(">")[0].strip() or "其他"
    text = " ".join([_txt(title), _txt(code)] + [_txt(g.get("name")) for g in (goods or [])])
    if any(w in text for w in IT_WORDS):
        return "信息技术"
    if any(w in text for w in SERVICE_WORDS):
        return "专业服务"
    if any(w in text for w in NON_IT_WORDS):
        return "工业物资"
    return "其他"


def it_hint(goods, title):
    text = " ".join([_txt(title)] + [_txt(g.get("name")) + " " + _txt(g.get("category_total"))
                                     for g in (goods or [])])
    if any(w in text for w in IT_WORDS):
        return True
    return False


def normalize(row, detail=None, source=None, traded=None):
    """列表行 + 可选详情/明细 → 站内条目。列表级字段为准，详情仅补空。"""
    rid = _txt(row.get("id"))
    stage = row.get("stage") if isinstance(row.get("stage"), dict) else (detail or {}).get("stage")
    stage_code = _enum_code(row.get("stage")) or _enum_code((detail or {}).get("stage"))
    if stage_code == "END" and _enum_code((detail or {}).get("stage")) == "TRADED":
        # 成交公告在列表里仍回 END，只有详情才是 TRADED；以详情为准
        stage_code = "TRADED"

    goods = goods_from_source(source) or goods_from_list_row(row)
    remark = _txt((detail or {}).get("remark"))
    cols_text = "\n".join(["%s：%s" % (k, v) for k, v in ((row.get("outlineTitle"), row.get("outlineValue")))]
                          if _txt(row.get("outlineValue")) else [])
    tech = tech_text_of(remark, goods, cols_text)
    budget = _num((detail or {}).get("purchaseBudget"))
    if budget is None:
        budget = _num(((detail or {}).get("inquiryDetailDTO") or {}).get("purchaseBudget"))
    trade_rows = traded_result(traded)
    date_end = _txt(row.get("dateEnd")) or _txt((detail or {}).get("dateEnd"))
    title = _txt(row.get("title")) or _txt((detail or {}).get("title"))
    code = _txt(row.get("code")) or _txt((detail or {}).get("code"))
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    stage_name = _stage_name(stage, stage_code)
    is_end = 0 if stage_code in ("WAIT_START", "PRICE") else 1
    if stage_code not in ("WAIT_START", "PRICE", "END", "TRADED", "SUSPEN", "STOP"):
        is_end = 0 if (date_end and date_end >= now) else 1

    return {
        "id": rid,
        "platform": PLATFORM,
        "code": code,
        "title": title,
        "publish_date": _txt(row.get("datePublish")) or _txt((detail or {}).get("datePublish")),
        "pub_date": _date(row.get("datePublish")) or _date((detail or {}).get("datePublish")),
        "date_start": _txt(row.get("dateStart")) or _txt((detail or {}).get("dateStart")),
        "date_end": date_end,
        "stage_code": stage_code,
        "stage_name": stage_name,
        "notice_type_name": "询价·" + stage_name if stage_name else "",
        "origin_name": _txt((detail or {}).get("origin")),
        "inquiry_source_name": INQUIRY_SOURCE.get(row.get("inquirySource"), "")
                                or _txt((detail or {}).get("inquirySource")),
        # 列表的 outsourcing 是 0/1 外协标志，详情的 purchaseType 才是集采层级枚举，
        # 两者不能混用（混用会把风机标成「服务类集团级集采」）。集采层级只认详情。
        "purchase_type_name": _txt((detail or {}).get("purchaseType"))
                              or PURCHASE_TYPE.get(_as_int((detail or {}).get("outsourcing")), ""),
        "outsourcing_name": "外协外购" if row.get("outsourcing") == 1 else "",
        "oriented_name": _txt((detail or {}).get("isOriented")),
        "price_method_name": _txt((detail or {}).get("priceMethod")),
        "payment_method": _txt((detail or {}).get("paymentMethod")),
        "buyer": _txt(row.get("buyMbName")) or _txt((detail or {}).get("buyMbName")),
        "final_mb_name": _txt(row.get("finalMbName")) or _txt((detail or {}).get("finalMbName")),
        "prov": _txt(row.get("finalProvName")),
        "city": _txt(row.get("finalDqName")),
        "budget": budget,
        "remark": remark,
        "tech_text": tech,
        "has_tech": bool(tech),
        "goods": goods,
        "goods_brief": goods_brief(goods),
        "attachments": [{"name": _txt(a.get("fileName")), "file_id": _txt(a.get("id"))}
                        for a in ((detail or {}).get("fileList") or [])
                        if isinstance(a, dict) and _txt(a.get("fileName"))],
        "trade_date": _txt(((detail or {}).get("inquiryDetailDTO") or {}).get("tradeDate")),
        "trade_rows": trade_rows,
        "num_view": _num(((detail or {}).get("inquiryStatistic") or {}).get("numView")),
        "is_end": is_end,
        "category": classify(goods, title, code),
        "it_hint": it_hint(goods, title),
        "detail_ready": bool(detail),
    }


def load_runs(files):
    """把多个采集件按 id 合成 {id: (row, detail, source, traded)}。"""
    merged = {}
    for path in files:
        try:
            with io.open(path, "r", encoding="utf-8") as fh:
                run = json.load(fh)
        except Exception as exc:
            print("[nr] 跳过无法解析的采集件 %s: %s" % (os.path.basename(path), str(exc)[:70]))
            continue
        for blk in (run.get("lists") or []):
            for row in (blk.get("data") or []):
                rid = _txt(row.get("id"))
                if not rid:
                    continue
                merged.setdefault(rid, {})["row"] = row
        for rid, det in ((run.get("details") or {}).items()):
            merged.setdefault(str(rid), {})["detail"] = det
        for rid, src in ((run.get("sources") or {}).items()):
            merged.setdefault(str(rid), {})["source"] = src
        for rid, trd in ((run.get("traded") or {}).items()):
            merged.setdefault(str(rid), {})["traded"] = trd
    return merged


def from_samples(sample_dir):
    """引导期专用：把侦察阶段的样本件转成采集件契约，便于先把模块跑起来。"""
    def rd(name):
        p = os.path.join(sample_dir, name)
        if not os.path.isfile(p):
            return None
        with io.open(p, "r", encoding="utf-8") as fh:
            return json.load(fh)

    def payload(doc):
        if isinstance(doc, dict) and "data" in doc:
            return doc["data"]
        return doc

    lists = []
    for name, stage in (("list.json", "ALL"), ("traded_list_sample.json", "TRADED")):
        doc = payload(rd(name) or {})
        for row in ((doc or {}).get("list") or []):
            lists.append({"stage": stage, "data": [row]})
    details, sources, traded = {}, {}, {}
    pairs = [
        ("detail_sample.json", "detail_sample_purchase.json", None),
        ("traded_detail_basic_sample.json", "traded_detail_purchase_sample.json",
         "traded_detail_success_sample.json"),
    ]
    for dfile, sfile, tfile in pairs:
        det = payload(rd(dfile) or {})
        if not det or not _txt(det.get("id")):
            continue
        rid = _txt(det.get("id"))
        details[rid] = det
        src = payload(rd(sfile) or {})
        if src:
            sources[rid] = src
        if tfile:
            trd = payload(rd(tfile) or {})
            if trd:
                traded[rid] = trd
    return {"collected_at": "samples", "lists": lists, "details": details,
            "sources": sources, "traded": traded}


def main():
    ap = argparse.ArgumentParser(description="兵工阳光七采公告归一化入库（离线，不联网）")
    ap.add_argument("--from-samples", metavar="DIR", help="用侦察样本引导入库")
    ap.add_argument("--run", action="append", default=[], help="指定采集件路径，可重复")
    ap.add_argument("--out", default=OUT_JSON)
    args = ap.parse_args()

    runs = list(args.run)
    if args.from_samples:
        tmp = os.path.join(args.from_samples, "_as_run.json")
        with io.open(tmp, "w", encoding="utf-8") as fh:
            json.dump(from_samples(args.from_samples), fh, ensure_ascii=False)
        runs.append(tmp)
    if not runs and os.path.isdir(RAW_DIR):
        runs = [os.path.join(RAW_DIR, f) for f in sorted(os.listdir(RAW_DIR)) if f.endswith(".json")]
    if not runs:
        raise SystemExit("[nr] 没有可用采集件：先在本机已登录 Chrome 跑 nr_collect.js")

    merged = load_runs(runs)
    items = [normalize(v.get("row") or {}, v.get("detail"), v.get("source"), v.get("traded"))
             for v in merged.values() if v.get("row")]
    items = [x for x in items if x["id"]]
    items.sort(key=lambda x: x.get("publish_date") or "", reverse=True)

    old = {}
    if os.path.isfile(args.out):
        try:
            with io.open(args.out, "r", encoding="utf-8") as fh:
                for x in (json.load(fh).get("items") or []):
                    old[x["id"]] = x
        except Exception:
            old = {}
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    for x in items:
        prev = old.get(x["id"]) or {}
        # 详情没补采到时保留上一次的详情字段，避免一次只抓列表就退回
        if not x["detail_ready"] and prev.get("detail_ready"):
            for k in ("remark", "tech_text", "has_tech", "attachments", "goods", "goods_brief",
                      "budget", "trade_date", "trade_rows", "category", "it_hint",
                      "origin_name", "price_method_name", "payment_method", "detail_ready"):
                x[k] = prev.get(k, x.get(k))
    doc = {"updated_at": now, "platform": PLATFORM, "platform_name": PLATFORM_NAME,
           "total": len(items), "items": items}
    if not os.path.isdir(os.path.dirname(args.out)):
        os.makedirs(os.path.dirname(args.out))
    with io.open(args.out, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1)
    active = len([x for x in items if x["is_end"] == 0])
    withtech = len([x for x in items if x["has_tech"]])
    print("[nr] 入库 %d 条（进行中 %d，带技术要求文本 %d）→ %s"
          % (len(items), active, withtech, args.out))


if __name__ == "__main__":
    main()
