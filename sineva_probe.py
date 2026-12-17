# -*- coding: utf-8 -*-
"""离线验证：不依赖 Chrome，用 Python 复现欣奕华 SRM 的 Content-Sign 签名并取数。

token 从仓库外的 _transfer/sineva_token.txt 读取，任何输出都不打印 token 明文。
站点签名算法取自其线上前端包：md5(md5(md5(body) + salt))。
"""
import hashlib
import json
import os
import ssl
import urllib.request

BASE = "https://srm.imsineva.cn:7774"
SALT = "OoZi3kZ3B0MF91Kx"
HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(HERE, "..", "_transfer", "sineva_token.txt")

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                     urllib.request.HTTPSHandler(context=CTX))


def md5hex(s):
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def sign_of(body):
    return md5hex(md5hex(md5hex(body) + SALT))


def read_token():
    if not os.path.isfile(TOKEN_FILE):
        raise SystemExit("找不到 token 文件：" + TOKEN_FILE)
    return open(TOKEN_FILE, encoding="utf-8").read().strip()


def post(path, body, token):
    req = urllib.request.Request(BASE + path, data=body.encode("utf-8"), method="POST", headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token,
        "Content-Sign": sign_of(body),
        "Origin": BASE,
        "Referer": BASE + "/",
        "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                       "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
    })
    with OPENER.open(req, timeout=60) as r:
        return r.status, r.read().decode("utf-8", "replace")


def get(path, token):
    req = urllib.request.Request(BASE + path, headers={
        "Authorization": "Bearer " + token,
        "User-Agent": "Mozilla/5.0",
    })
    with OPENER.open(req, timeout=60) as r:
        return r.status, r.read().decode("utf-8", "replace")


BODY = ('{"fromClientType":"pc","number":0,"size":200,"direction":"DESC",'
        '"property":"createdDate","sorts":[],"rules":[],"debugFlag":false}')


def main():
    token = read_token()
    print("token 字符数", len(token), "| 前 6 位", token[:6], "| 已签名", sign_of(BODY)[:8])
    st, raw = post("/jbl/api/sup/source/sourcing_hall/page", BODY, token)
    print("列表 HTTP", st, "响应字节", len(raw.encode("utf-8")))
    d = json.loads(raw)
    rows = d.get("content") or []
    print("totalElements", d.get("totalElements"), "totalPages", d.get("totalPages"),
          "本次返回", len(rows), "size", d.get("size"))

    def bj(iso):
        return (iso or "")[:19].replace("T", " ")

    for r in rows[:3]:
        print("  ", r.get("sourcingNo"), "|", (r.get("sourcingName") or "")[:30], "|",
              r.get("sourcingModeName"), "|", r.get("sourcingRoundSupplierStageStatusDesc"), "|",
              r.get("sourcingPurorgName"))

    sid = rows[0].get("sourcingId") if rows else None
    if sid:
        st2, raw2 = get("/jbl/api/sup/source/sourcing_hall/offer_detail/" + str(sid), token)
        print("详情 HTTP", st2, "字节", len(raw2.encode("utf-8")))
        dd = json.loads(raw2)
        mats = dd.get("sourcingMaterials") or []
        print("  物料数", len(mats), "| 采购组织", dd.get("purorgName"),
              "| 阶段", dd.get("sourcingStageEk"), dd.get("sourcingStageStatusEk"),
              "| 截止", bj(dd.get("sourcingRoundValidEndTime")))
        print("  预算字段", dd.get("sourcingRoundBidMinAmount"), dd.get("sourcingRoundBidMaxAmount"))
        for m in mats[:4]:
            sp = m.get("specs") or ""
            de = m.get("description") or ""
            print("   -", (m.get("matName") or m.get("name") or "")[:22], "| qty", m.get("qty"),
                  "| brand", m.get("brand"), "| specs", len(sp), "| desc", len(de), "|", sp[:46])
    print("OK")


if __name__ == "__main__":
    main()
