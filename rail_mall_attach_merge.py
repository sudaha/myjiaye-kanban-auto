# -*- coding: utf-8 -*-
"""把浏览器下载好的批采附件清单合并进 data/rail_mall_attachments.json。

输入：_diag/rail_mall_1223/att_done.json（浏览器落盘二进制后写的清单，字段见下）
索引结构沿用既有写法：{"items": {uuid: {"bulletinUuid","projId","title","attachments":[{"fileId","associationId","attachmentType","name","local","size"}]}}}
export_static 只认 local 指向的真实文件，落盘缺失的条目不会上站。

用法：python rail_mall_attach_merge.py [清单路径]
"""
import datetime
import io
import json
import os
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
SRC_DEFAULT = os.path.join(BASE, os.pardir, "_diag", "rail_mall_1223", "att_done.json")
ATT = os.path.join(BASE, "data", "rail_mall_attachments.json")
ITEMS = os.path.join(BASE, "data", "rail_mall_items.json")


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else SRC_DEFAULT
    rows = json.load(io.open(src, encoding="utf-8"))
    doc = {"updated_at": "", "items": {}}
    if os.path.isfile(ATT):
        doc = json.load(io.open(ATT, encoding="utf-8"))
    items = doc.setdefault("items", {})

    titles = {}
    if os.path.isfile(ITEMS):
        for it in (json.load(io.open(ITEMS, encoding="utf-8")).get("items") or []):
            titles[str(it.get("uuid"))] = it.get("title") or ""

    added, missing = 0, []
    for r in rows:
        uuid = str(r.get("uuid") or "")
        local = r.get("local") or ""
        fp = os.path.join(BASE, local.replace("/", os.sep))
        if not uuid or not local or not os.path.isfile(fp):
            missing.append((uuid[:8], local))
            continue
        if os.path.getsize(fp) != int(r.get("size") or -1):
            missing.append((uuid[:8], local + " 大小不符"))
            continue
        atts = items.setdefault(uuid, {"bulletinUuid": uuid, "projId": str(r.get("projId") or ""),
                                       "title": titles.get(uuid, ""), "attachments": []})
        atts["projId"] = str(r.get("projId") or atts.get("projId") or "")
        if not atts.get("title"):
            atts["title"] = titles.get(uuid, "")
        if any(a.get("fileId") == str(r.get("fileId")) for a in atts["attachments"]):
            continue
        atts["attachments"].append({"fileId": str(r.get("fileId") or ""),
                                    "associationId": str(r.get("associationId") or ""),
                                    "attachmentType": str(r.get("attachmentType") or ""),
                                    "name": r.get("name") or "", "local": local,
                                    "size": int(r.get("size") or 0)})
        added += 1

    doc["updated_at"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    json.dump(doc, io.open(ATT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("合并附件 %d 个；库内项目数 %d；跳过/异常 %d" % (added, len(items), len(missing)))
    for m in missing:
        print("   !", m)


if __name__ == "__main__":
    main()
