/*
 * 兵工物资阳光七采公告采集器（在已登录的 Chrome 页面脚本环境里运行）。
 *
 * 为什么必须在浏览器里跑：本平台接口用 Authorization 头鉴权，token 由站点前端从
 * cookie 取出后附加，匿名请求返回 code:401。GitHub CI 没有登录态，采不到。
 * 本脚本只借用站点已有登录态发只读查询，绝不输出 token / cookie / 联系人手机号。
 *
 * 页面内用法：await __nrCollect({ terms: ["台式机","交换机"], maxCalls: 8 })
 * 返回值即 nr_fetcher.py 的采集件契约（另带 calls_used / stopped_reason / checks）。
 * 落盘：写成 data/nr_raw/run_<时间戳>.json，然后 python nr_fetcher.py。
 *
 * 限流：实测连续 20~25 次调用后站点整体报 Network Error，所以默认每次间隔 4 秒、
 * 总调用上限 8 次、首次失败立即停止并带回原因。不要改成并发或快速重试。
 */
(function () {
  "use strict";

  var API = "//msapi.norincogroup-ebuy.com/bidtdweb";
  var COMMON = { ssid: "M81190", sid: "M81190", subsystem: "S00000" };
  var LIST_KEYS = [
    "id", "code", "title", "datePublish", "dateStart", "dateEnd", "buyMbName",
    "finalMbName", "finalProvName", "finalDqName", "stage", "inquirySource",
    "outsourcing", "isSell", "numPrice", "querySourceList", "categoryCode1List",
    "categoryCode2List", "dlcodeList",
  ];
  var DETAIL_KEYS = [
    "id", "code", "title", "datePublish", "dateStart", "dateEnd", "remark",
    "purchaseBudget", "paymentMethod", "fileList", "stage", "origin", "type",
    "purchaseType", "isOriented", "priceMethod", "buyMbName", "finalMbName",
    "inquiryStatistic", "inquiryDetailDTO", "outlineTitle", "outlineValue",
  ];
  var REDACT = { contact: 1, contactMobile: 1 };
  var IT_WORDS = [
    "台式机", "台式电脑", "计算机", "笔记本", "一体机", "工作站", "服务器", "显示器",
    "打印机", "复印", "扫描仪", "交换机", "路由器", "防火墙", "无线", "机柜", "UPS",
    "存储", "磁盘阵列", "网络", "办公", "电脑", "投影", "监控", "摄像", "安防",
    "操作系统", "软件", "硒鼓", "耗材", "键盘", "机房",
  ];

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function token() {
    var m = document.cookie.match(/(?:^|;\s*)Market\.norincogroup-ebuy\.com\.access_token=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }

  function pick(obj, keys) {
    var o = {};
    if (!obj) return o;
    keys.forEach(function (k) {
      if (obj[k] === undefined || obj[k] === null) return;
      o[k] = REDACT[k] ? "[REDACTED]" : obj[k];
    });
    return o;
  }

  function trimDetail(d) {
    var out = pick(d, DETAIL_KEYS);
    var dto = (d && d.inquiryDetailDTO) || {};
    var keep = ["purchaseBudget", "objectMaxPrice", "categoryTotal", "tradeDate", "sjreq", "serviceRemark"];
    var slim = {};
    keep.forEach(function (k) { if (dto[k] !== undefined && dto[k] !== null) slim[k] = dto[k]; });
    out.inquiryDetailDTO = slim;
    return out;
  }

  function trimGoods(data) {
    var props = {};
    ((data && data.customPropertyList) || []).forEach(function (p) {
      if (p && p.field) props[p.field] = p.name || p.field;
    });
    function rowsOf(page) {
      return (((data && data[page]) || {}).list || []).map(function (r) {
        var g = pick(r, ["goodsName", "categoryTotal", "purchaseNum", "measure", "seq", "minReplyNum"]);
        Object.keys(props).forEach(function (f) {
          if (r[f] !== undefined && r[f] !== null && r[f] !== "") g[props[f]] = r[f];
        });
        return g;
      });
    }
    return {
      cols: props,
      goods: rowsOf("goodsPage"),
      price: rowsOf("pricePage"),
      totalCount: ((data && data.goodsPage) || {}).totalCount || 0,
    };
  }

  function isIT(row) {
    var text = [row.title, (row.querySourceList || []).map(function (g) { return g.goodsName || ""; }).join(" ")].join(" ");
    for (var i = 0; i < IT_WORDS.length; i++) {
      if (text.indexOf(IT_WORDS[i]) >= 0) return true;
    }
    return false;
  }

  function nowText() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " +
      p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  window.__nrCollect = async function (opts) {
    opts = opts || {};
    var gap = opts.gapMs || 4000;
    var maxCalls = opts.maxCalls || 8;
    var pageSize = opts.size || 20;
    var terms = opts.terms || ["台式机", "笔记本", "一体机", "交换机", "服务器", "计算机"];
    var stages = opts.stages || ["WAIT_START", "PRICE"];
    var wantDetails = opts.details !== false;

    var out = {
      collected_at: nowText(), lists: [], details: {}, sources: {}, traded: {},
      calls_used: 0, stopped_reason: "", checks: {}, stats: {},
    };
    var auth = token();
    out.checks.has_token_cookie = !!auth;
    if (!auth) {
      out.stopped_reason = "站点 access_token cookie 不存在：请先在本 Chrome 登录平台";
      return out;
    }

    var failed = false;
    async function req(method, path, body, query) {
      if (failed) return null;
      if (out.calls_used >= maxCalls) {
        out.stopped_reason = "达到 maxCalls=" + maxCalls + " 上限，主动停止（可分多次运行）";
        failed = true;
        return null;
      }
      var qs = [];
      Object.keys(COMMON).forEach(function (k) { qs.push(k + "=" + COMMON[k]); });
      if (query) Object.keys(query).forEach(function (k) { qs.push(k + "=" + query[k]); });
      qs.push("_t=" + Date.now());
      var url = API + path + (path.indexOf("?") >= 0 ? "&" : "?") + qs.join("&");
      out.calls_used++;
      try {
        var r = await fetch(url, {
          method: method,
          headers: { "Content-Type": "application/json;charset=UTF-8", Authorization: auth },
          body: body ? JSON.stringify(Object.assign({}, COMMON, body)) : undefined,
        });
        var j = await r.json();
        if (!j || j.code !== 200) {
          out.stopped_reason = "业务 code=" + (j && j.code) + " msg=" + String((j && j.msg) || "").slice(0, 60);
          failed = true;
          return null;
        }
        await sleep(gap);
        return j.data;
      } catch (e) {
        out.stopped_reason = "请求异常 " + path + ": " + String((e && e.message) || e).slice(0, 80);
        failed = true;
        return null;
      }
    }

    function listBody(stage, page, extra) {
      var b = { page: page || 1, size: pageSize, stage: stage, order: "DESC", orderName: "datePublish" };
      if (extra) Object.keys(extra).forEach(function (k) { b[k] = extra[k]; });
      return b;
    }

    function absorb(data, stage, term) {
      var rows = ((data && data.list) || []).map(function (r) { return pick(r, LIST_KEYS); });
      if (rows.length) out.lists.push({ stage: stage, term: term || "", data: rows });
      out.stats[stage + "|" + (term || "")] = {
        total: (data && data.totalCount) || 0, got: rows.length,
      };
      return rows;
    }

    // 1) 关键词字段：前端搜索框绑的是 filter.extend，但从未验证过是否真在服务端过滤。
    //    先用「带词 vs 不带词」的返回标题是否收敛来判定，判定不了就退回客户端过滤，不猜。
    var probe = await req("POST", "/index/announce/goods", listBody("ALL", 1));
    if (probe) {
      var baseTotal = probe.totalCount || 0;
      var withTerm = await req("POST", "/index/announce/goods", listBody("ALL", 1, { extend: terms[0] }));
      if (withTerm) {
        var hit = (withTerm.list || []).every(function (r) {
          return String(r.title || "").indexOf(terms[0]) >= 0 ||
            (r.querySourceList || []).some(function (g) { return String(g.goodsName || "").indexOf(terms[0]) >= 0; });
        });
        out.checks.extend_field = {
          term: terms[0], base_total: baseTotal, term_total: withTerm.totalCount || 0,
          all_titles_match: hit,
          usable: hit && (withTerm.totalCount || 0) < baseTotal,
        };
      }
    }

    // 2) 列表：extend 可用就按词取（省调用），否则抓各 stage 首页由客户端过滤
    var candidates = {};
    async function collect(stage) {
      var data = null;
      if (out.checks.extend_field && out.checks.extend_field.usable) {
        for (var i = 0; i < terms.length; i++) {
          var d = await req("POST", "/index/announce/goods", listBody(stage, 1, { extend: terms[i] }));
          if (!d) return;
          absorb(d, stage, terms[i]).forEach(function (r) { candidates[r.id] = r; });
        }
      } else {
        data = await req("POST", "/index/announce/goods", listBody(stage, 1));
        if (!data) return;
        absorb(data, stage, "").forEach(function (r) { if (isIT(r)) candidates[r.id] = r; });
      }
    }
    for (var s = 0; s < stages.length; s++) {
      if (failed) break;
      await collect(stages[s]);
    }

    // 3) 详情与采购明细：技术要求正文平台不给，但备注、附件名、自定义技术列在详情里
    if (wantDetails) {
      // 每条要发 2 次（详情 + 明细），所以取剩余预算的一半
      var budget = Math.floor(Math.max(0, maxCalls - out.calls_used) / 2);
      var ids = Object.keys(candidates).slice(0, budget);
      for (var n = 0; n < ids.length; n++) {
        var id = ids[n];
        var det = await req("GET", "/index/file/goods/" + id);
        if (!det) break;
        out.details[id] = trimDetail(det);
        var src = await req("GET", "/index/source/" + id, null, { page: 1, size: 20 });
        if (src) {
          var t = trimGoods(src);
          out.sources[id] = t;
          if (t.price && t.price.length) out.traded[id] = { pricePage: { list: t.price } };
        }
      }
    }

    out.stats.candidates = Object.keys(candidates).length;
    out.stats.detail_filled = Object.keys(out.details).length;
    if (!out.stopped_reason) out.stopped_reason = failed ? "" : "本轮计划内调用已完成";
    return out;
  };
})();
