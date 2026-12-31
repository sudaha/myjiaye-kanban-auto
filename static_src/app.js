(function () {
  "use strict";
  // 双平台静态看板：数据来自 data/<platform>/*.json，筛选与分页在浏览器完成。
  var PLAT_META = {
    zycg: { name: "央采询价招投标", sub: "中央政府采购网 · 电子询价「需求公告」", hint: "可勾选多份公告，一键打包下载询价通知书 PDF" },
    poly: { name: "保利集团招标", sub: "中国保利集团招标采购供应链平台 · 全量项目", hint: "保利以工程/服务类为主，勾选「只看 IT 相关」筛硬件项目" },
    rail: { name: "国铁商城批采招投标", sub: "国铁商城批量采购专区 + 国铁采购平台相关招投标", hint: "可切换查看两个来源的项目公告" },
    zm: { name: "中国中煤供应链平台", sub: "中国中煤供应链平台 · 招标采购 + 非招采购 · 类目口径与央采一致", hint: "可切换招标采购 / 非招采购两个板块；公告类型含招标/采购、变更、中标/中选、候选人公示、终止；站点无预算字段，截止取自公告正文，未公示的显示「截止未公示」，本分区不做选型判定" },
    zh: { name: "中化招投标", sub: "中国中化电子招投标平台（中化商务）· 已筛信创整机与网络设备", hint: "只列公告与投标截止提醒：免登接口不返回技术参数，招标文件需注册缴费下载，本分区不做选型判定" },
    sy: { name: "欣奕华采购", sub: "合肥欣奕华 SRM 寻源大厅 · 邀请本公司参与的询价（已筛 IT 硬件）", hint: "技术要求正文在接口内，可直接查看逐条参数；站点无预算字段；我方报价与投标结果不在本站展示" },
    tower: { name: "中国铁塔采购", sub: "中国铁塔电子采购平台 · 已筛 IT 硬件（口径同央采/国铁）", hint: "只列公告与响应截止提醒：免登接口无技术参数，采购文件需注册缴费下载，本分区不做选型判定；限价与截止取自公告正文，未公示的显示「未公示」" },
    bid: { name: "招标公告·新源", sub: "央采主站（招标/征求/更正）+ 中国政府采购网（中央/地方）· 已筛 IT 硬件", hint: "点开卡片跳转原公告页查看采购人与预算；关键词/日期筛选可用" },
    docs: { name: "商务单证", sub: "报价单 / 货物签收单 · 整块粘贴信息，一键生成下载", hint: "选择报价单或货物签收单，整块粘贴信息后生成正式文件；支持 PDF / Word / Excel 三种版本（数据不上传）" },
    picker: { name: "选型助手", sub: "基于央采卖场真实成交记录建库 · 需求一键选型 + 成交价参考", hint: "粘贴需求文本或挑一条公告，按品类/CPU/品牌匹配机型库（含真实成交价带）" },
    records: { name: "参与投标记录", sub: "参与项目档案留存 · 中标率分析 · 竞品型号价格查漏补缺", hint: "点央采/保利卡片上的「参与」自动归档；此处按发布标书时间与品类分类，长期积累不删除" },
    crm: { name: "内部协作", sub: "客户/项目档案 · 销售进程跟进 · 资料附件 · 云端同步（二级密码区）", hint: "内部资料区：进入需二级密码；档案、跟进记录、附件全设备云端同步" }
  };
  function platFromHash() {
    var h = (location.hash || "").replace("#", "");
    // bid（招标公告·新源）2026-11-17 应用户要求暂时下线，#bid 回退到央采
    // 选型助手（picker）与商务单证（docs）2026-12-17 应用户要求下线：选型判定不准，
    // 单证页不再使用。代码与数据保留在库里，旧链接 #picker / #docs 一律回退到央采。
    return h === "poly" || h === "rail" || h === "zm" || h === "zh" || h === "sy" || h === "tower" || h === "records" || h === "crm" ? h : "zycg";
  }
  var plat = platFromHash();
  var state = { page: 1, pageSize: 20, total: 0, filters: {}, items: [], loaded: false, picked: {}, availableDates: {}, dateBreakdown: {}, dateMonth: null, railSource: "", zycgSource: "", zmSource: "", zmCol: "", abandoned: {} };
  // 我方重点品牌（国铁商城已上传/有授权的品牌口径，2026-11-20）：卡片品牌行据此提示能否参与
  var FOCUS_BRANDS = ["华为", "联想", "清华同方", "软通华方", "紫光"];
  var ABANDON_TOKEN = "jiaye-abandon-95306"; // 与 functions/api/abandon.js 保持一致的轻量写口令

  var picker = {
    products: null,          // data/products.json 的 products 数组
    meta: null,              // 库元信息（updated_at / product_count）
    zycgList: null,          // 央采公告列表（供「选一条公告」用）
    notices: null,           // data/mall_notices.json 的 notices 映射（成交公告原文缓存）
    noticeFiltered: [],      // 当前搜索/品类筛选后的央采公告（左侧常显列表）
    noticeInitPromise: null, // 公告选择器初始化中的 Promise，防止一键跳转与平台加载竞态
    currentNotice: null,     // 当前正在对比的公告详情
    modelSpecs: null,        // 官网/公开平台核验过的具体型号规格与来源
    browsePage: 1, browseTotal: 0, browseSize: 50
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function money(v) {
    if (v == null || v === "") return null;
    var n = Number(v);
    if (isNaN(n)) return null;
    return n.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }
  function budgetText(it) {
    var m = money(it.budget_num);
    return m ? m + " 元" : "—";
  }
  var DATA_V = (document.currentScript && (document.currentScript.src.match(/[?&]v=([^&]+)/) || [])[1]) || Date.now();
  function getJSON(url) {
    // no-store + 构建版本参数：避免 CDN/浏览器沿用部署前旧 JSON（例如国铁62条旧快照）。
    var sep = url.indexOf("?") >= 0 ? "&" : "?";
    return fetch(url + sep + "v=" + encodeURIComponent(DATA_V), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function pdata(name) { return "data/" + plat + "/" + name; }

  // ---------- 平台切换 ----------
  function setPlatform(p, push) {
    plat = p;
    if (p !== "crm") crmAppOn(false); // 离开内部协作时退出全屏应用模式
    if (push) { location.hash = p; }
    document.querySelectorAll(".plat").forEach(function (b) {
      b.classList.toggle("on", b.dataset.plat === p);
    });
    var m = PLAT_META[p];
    $("plat-hint").textContent = m.hint;
    var isPicker = p === "picker";
    var isDocs = p === "docs";
    var isRecords = p === "records";
    var isCrm = p === "crm";
    var noList = isPicker || isDocs || isRecords || isCrm;
    $("filterbar").classList.toggle("hide", noList);
    if ($("rail-source-status")) $("rail-source-status").classList.toggle("hide", p !== "rail");
    if ($("zycg-source-status")) $("zycg-source-status").classList.toggle("hide", p !== "zycg");
    if ($("zm-source-status")) $("zm-source-status").classList.toggle("hide", p !== "zm");
    $("f-it-wrap").classList.toggle("hide", p !== "poly");
    $("batchbar").classList.toggle("hide", p !== "zycg" && p !== "poly");
    if ($("btn-zip")) $("btn-zip").textContent = p === "poly" ? "⬇ 打包下载选中项目资料" : "⬇ 打包下载选中 PDF";
    if ($("notice-date-picker")) $("notice-date-picker").classList.toggle("hide", p !== "zycg" && p !== "poly" && p !== "rail" && p !== "zh" && p !== "sy");
    if ($("pickerbox")) $("pickerbox").classList.toggle("hide", !isPicker);
    if ($("docsbox")) $("docsbox").classList.toggle("hide", !isDocs);
    if ($("recordsbox")) $("recordsbox").classList.toggle("hide", !isRecords);
    if ($("crmbox")) $("crmbox").classList.toggle("hide", !isCrm);

    $("list").classList.toggle("hide", noList);
    $("pager").classList.toggle("hide", noList);
    document.querySelector(".brand h1").textContent = isPicker
      ? "选型助手 · 成交机型库" : m.name + " · 佳业采购雷达";
    document.querySelector(".brand .sub").textContent = m.sub;
    document.title = isPicker ? "选型助手 · 成交机型库" : m.name + " · 佳业采购雷达";
    var winsStat = document.querySelector("#st-wins").parentNode;
    if (isPicker) {
      $("st-total-lab").textContent = "机型总数";
      $("st-active-lab").textContent = "有成交价";
      $("st-latest-lab").textContent = "最后更新";
      winsStat.style.display = "";
      $("st-wins-lab").textContent = "累计中标";
    } else if (isDocs) {
      $("st-total-lab").textContent = "单证类型";
      $("st-active-lab").textContent = "模板";
      $("st-latest-lab").textContent = "生成方式";
      winsStat.style.display = "none"; // 单证视图与中标无关
    } else if (isRecords) {
      $("st-total-lab").textContent = "参与项目";
      $("st-active-lab").textContent = "我方中标";
      $("st-latest-lab").textContent = "中标率";
      winsStat.style.display = "none"; // 该视图 st-active 已是「我方中标」，避免双口径混淆
    } else if (isCrm) {
      $("st-total-lab").textContent = "档案总数";
      $("st-active-lab").textContent = "跟进中";
      $("st-latest-lab").textContent = "已投标";
      winsStat.style.display = "none";
    } else if (p === "bid") {
      $("st-total-lab").textContent = "IT 公告";
      $("st-active-lab").textContent = "覆盖天数";
      $("st-latest-lab").textContent = "最新日期";
      winsStat.style.display = "";
      $("st-wins-lab").textContent = "累计中标";
    } else {
      $("st-total-lab").textContent = "公告总数";
      $("st-active-lab").textContent = "进行中";
      $("st-latest-lab").textContent = "最新日期";
      winsStat.style.display = "";
      $("st-wins-lab").textContent = "累计中标";
    }
    state.loaded = false; state.items = []; state.page = 1; state.picked = {}; state.filters = {};
    state.availableDates = {}; state.dateMonth = null;
    ["f-keyword", "f-date"].forEach(function (i) { if ($(i)) $(i).value = ""; });
    if ($("f-date-btn")) $("f-date-btn").textContent = "选择公告日期";
    if ($("date-pop")) $("date-pop").classList.add("hide");
    $("f-category").value = ""; $("f-status").value = ""; $("f-it").checked = false;
    updateSel();
    if (isDocs) {
      $("result-count").textContent = "";
      $("upd-time").textContent = "";
      $("st-total").textContent = "2";
      $("st-active").textContent = "佳业同创";
      $("st-latest").textContent = "本地生成";
      return;
    }
    if (isPicker) {
      $("result-count").textContent = "";
      $("upd-time").textContent = "";
      loadPickerStatus();
      initPickerNoticeSelect();
      return;
    }
    if (isRecords) {
      $("result-count").textContent = "";
      $("upd-time").textContent = "";
      renderRecords();
      return;
    }
    if (isCrm) {
      $("result-count").textContent = "";
      $("upd-time").textContent = "";
      renderCrm();
      return;
    }
    loadStatus(); loadCategories(); loadList();
  }

  // ---------- 状态 / 品类 ----------
  function loadStatus() {
    return getJSON(pdata("status.json")).then(function (s) {
      $("st-total").textContent = s.total;
      $("st-active").textContent = s.active != null ? s.active : "-";
      $("st-latest").textContent = (s.latest_date || "-").slice(5);
      var snap = s.last_fetch || s.updated_at || "-";
      var nt = "";
      if ((plat === "zycg" || plat === "poly" || plat === "zh" || plat === "sy" || plat === "zm" || plat === "tower") && s.new_count > 0) {
        nt = " · 新增 " + s.new_count + " 条（" + (s.new_days || []).join("、") + "）";
      }
      $("upd-time").textContent = snap !== "-" ? "数据快照 " + snap + nt : "";
      // 各平台更新节奏不同（中化免登可挂 CI，欣奕华要本机登录态），口径由 status.json 自带
      $("foot-note").textContent = "数据来源：" + PLAT_META[plat].sub + " · 快照 " + snap + " · " +
        (s.refresh_note || "每天 9/13/17/22 点自动更新");
    }).catch(function () { });
  }
  function loadCategoryBadges() {
      ["zycg", "poly", "rail", "zm", "zh", "sy", "tower"].forEach(function (p) {
      getJSON("data/" + p + "/status.json").then(function (s) {
        $("n-" + p).textContent = s.total;
      }).catch(function () { });
    });
    // 选型助手已下线，导航不再有机型库角标，成交机型库数量不再请求
  }
  function loadCategories() {
    // 捕获发起请求时的平台；切换平台后旧请求即使较晚返回，也不能覆盖新平台品类。
    var requestPlat = plat;
    return getJSON("data/" + requestPlat + "/categories.json").then(function (d) {
      if (plat !== requestPlat) return;
      var sel = $("f-category");
      sel.innerHTML = '<option value="">全部品类</option>' +
        (d.categories || []).map(function (c) {
          return '<option value="' + esc(c) + '">' + esc(c) + "</option>";
        }).join("");
    }).catch(function () { });
  }

  // ---------- 公告日期选择器：仅实际有公告的日期可点 ----------
  // 口径统一为公告自身发布日期（export_static.py 已进 pub_date）：央采询价=发布日期、
  // 单独委托=公告发布日期（seen_date 采集日期仅在详情弹层展示）、国铁/保利=公告发布日期
  function itemDay(it) { return String(it.pub_date || it.publish_date || "").slice(0, 10); }
  // 日期弹窗里每个日期按分类标注条数：央采=电询/单托，国铁=批采/公招，保利单一来源显示总数
  var DATE_SRC_SHORT = {
    zycg: { "询价": ["电询", "电询"], "委托": ["单托", "单托"] },
    rail: { "mall.95306.cn批量采购专区": ["批采", "批采"], "cg.95306.cn公开采购公告": ["公招", "公招"] }
  };
  function dateSegParts(iso) {
    var SHORT = DATE_SRC_SHORT[plat];
    var bd = (state.dateBreakdown || {})[iso] || {};
    var parts = [];
    if (SHORT) Object.keys(SHORT).forEach(function (s) { if (bd[s]) parts.push({ short: SHORT[s][0] + bd[s], full: SHORT[s][1] + bd[s] + "条" }); });
    return parts;
  }
  function initAvailableDates() {
    state.availableDates = {};
    state.dateBreakdown = {};
    state.items.forEach(function (it) {
      var d = itemDay(it);
      if (d) {
        state.availableDates[d] = (state.availableDates[d] || 0) + 1;
        var s = it.source || "其他";
        (state.dateBreakdown[d] = state.dateBreakdown[d] || {})[s] = (state.dateBreakdown[d][s] || 0) + 1;
      }
    });
    var days = Object.keys(state.availableDates).sort();
    var anchor = ($("f-date") && $("f-date").value) || days[days.length - 1] || new Date().toISOString().slice(0, 10);
    var a = anchor.split("-");
    state.dateMonth = new Date(+a[0], +a[1] - 1, 1);
    renderDateCalendar();
  }
  function dateISO(y, m, d) {
    return y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }
  function renderDateCalendar() {
    if (!state.dateMonth || !$("date-grid")) return;
    var y = state.dateMonth.getFullYear(), m = state.dateMonth.getMonth();
    $("date-month").textContent = y + "年" + (m + 1) + "月";
    var first = new Date(y, m, 1).getDay(), total = new Date(y, m + 1, 0).getDate();
    var prevTotal = new Date(y, m, 0).getDate();
    var cells = [];
    for (var i = 0; i < 42; i++) {
      var day = i - first + 1, cy = y, cm = m, outside = false;
      if (day < 1) { day = prevTotal + day; cm = m - 1; outside = true; if (cm < 0) { cm = 11; cy--; } }
      else if (day > total) { day -= total; cm = m + 1; outside = true; if (cm > 11) { cm = 0; cy++; } }
      var iso = dateISO(cy, cm, day), count = state.availableDates[iso] || 0;
      var selected = $("f-date") && $("f-date").value === iso;
      var segs = count ? dateSegParts(iso) : [];
      var segHtml = count ? '<small class="cat">' + (segs.length ? segs.map(function (p) { return p.short; }).join("<i>·</i>") : count) + "</small>" : "";
      var segTitle = count ? (segs.length ? segs.map(function (p) { return p.full; }).join(" / ") : count + "条公告") : "";
      cells.push('<button type="button" class="date-day' + (outside ? " outside" : "") +
        (count ? " available" : " unavailable") + (selected ? " selected" : "") + '" data-date="' + iso + '"' +
        (count ? ' title="' + iso + ' · ' + segTitle + '"' : ' disabled title="该日无公告"') + '>' +
        day + segHtml + "</button>");
    }
    $("date-grid").innerHTML = cells.join("");
    $("date-grid").querySelectorAll(".date-day.available").forEach(function (b) {
      b.addEventListener("click", function () {
        $("f-date").value = b.dataset.date;
        var btnSegs = dateSegParts(b.dataset.date);
        $("f-date-btn").textContent = b.dataset.date + "（" + (btnSegs.length ? btnSegs.map(function (p) { return p.short; }).join("·") : state.availableDates[b.dataset.date] + "条") + "）";
        $("date-pop").classList.add("hide");
        state.filters = currentFilters(); state.page = 1; loadList();
      });
    });
  }
  function shiftDateMonth(delta) {
    if (!state.dateMonth) return;
    state.dateMonth = new Date(state.dateMonth.getFullYear(), state.dateMonth.getMonth() + delta, 1);
    renderDateCalendar();
  }

  // ---------- 筛选 ----------
  function currentFilters() {
    return {
      keyword: $("f-keyword").value.trim(),
      category: $("f-category").value,
      brand: "",
      status: $("f-status").value,
      it: $("f-it").checked,
      date: $("f-date") ? $("f-date").value : ""
    };
  }
  function match(it, f) {
    if (f.keyword) {
      var kw = f.keyword.toLowerCase();
      var hay = [it.title, it.enquiry_name, it.org_name, it.purchase_company, it.brands, it.enquiry_no]
        .join(" ").toLowerCase();
      if (hay.indexOf(kw) < 0) return false;
    }
    if (f.category && it.category !== f.category) return false;
    if (plat === "rail" && state.railSource && String(it.id || "").indexOf(state.railSource) !== 0) return false;
    if (plat === "zycg" && state.zycgSource && it.source !== state.zycgSource) return false;
    if (plat === "zm" && state.zmSource && it.section !== state.zmSource) return false;
    if (plat === "zm" && state.zmCol && it.column !== state.zmCol) return false;
    if (f.brand && String(it.brands || "").toLowerCase().indexOf(f.brand.toLowerCase()) < 0) return false;
    // 按公告发布日期精确选某一天（含询价/委托/国铁/保利，口径统一为公告自身发布日）；无 pub_date 的旧数据退回 publish_date
    if (f.date && String(it.pub_date || it.publish_date || "").slice(0, 10) !== f.date) return false;
    if (f.status === "进行中" && it.is_end !== 0) return false;
    if (f.status === "已截止" && it.is_end !== 1) return false;
    if (f.it && !it.it_hint) return false;
    return true;
  }

  function ensureData() {
    if (state.loaded) return Promise.resolve();
    return getJSON(pdata("list.json")).then(function (d) {
      state.items = d.items || [];
      state.loaded = true;
      if (plat === "rail") {
        var mallN = state.items.filter(function (it) { return String(it.id || "").indexOf("mall_") === 0; }).length;
        var cgN = state.items.filter(function (it) { return String(it.id || "").indexOf("cg_") === 0; }).length;
        if ($("rail-source-all")) $("rail-source-all").textContent = state.items.length;
        if ($("rail-source-cg")) $("rail-source-cg").textContent = cgN;
        if ($("rail-source-mall")) $("rail-source-mall").textContent = mallN;
      }
      if (plat === "zm") {
        var zbN = state.items.filter(function (it) { return it.section === "zhaobiao"; }).length;
        var fzN = state.items.filter(function (it) { return it.section === "feizhao"; }).length;
        if ($("zm-source-all")) $("zm-source-all").textContent = state.items.length;
        if ($("zm-source-zb")) $("zm-source-zb").textContent = zbN;
        if ($("zm-source-fz")) $("zm-source-fz").textContent = fzN;
      }
      if (plat === "zycg") {
        var xjN = state.items.filter(function (it) { return it.source !== "委托"; }).length;
        var wtN = state.items.filter(function (it) { return it.source === "委托"; }).length;
        if ($("zycg-source-all")) $("zycg-source-all").textContent = state.items.length;
        if ($("zycg-source-xj")) $("zycg-source-xj").textContent = xjN;
        if ($("zycg-source-wt")) $("zycg-source-wt").textContent = wtN;
      }
      if (plat === "zycg" || plat === "poly" || plat === "rail" || plat === "zh" || plat === "sy" || plat === "zm" || plat === "tower") initAvailableDates();
      // 渲染前等云端放弃名单就绪，保证卡片「已放弃」标记与其他成员一致
      return ensureAbandoned();
    });
  }

  // ---------- 放弃项目：Cloudflare KV 云端同步（全员可见） ----------
  var abandonedLoaded = false;
  function ensureAbandoned() {
    if (abandonedLoaded) return Promise.resolve();
    abandonedLoaded = true;
    return fetch("api/abandon?v=" + encodeURIComponent(DATA_V), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (d) { state.abandoned = d.items || {}; })
      .catch(function () { state.abandoned = state.abandoned || {}; }); // API 不可用时降级为纯本地标记
  }
  function toast(msg) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove("show"); }, 2200);
  }
  function openConfirmBox(q, sub, onOk) {
    var mask = $("confirm-mask");
    if (!mask) { onOk(); return; }
    $("confirm-q").textContent = q;
    $("confirm-sub").textContent = sub || "";
    mask.classList.add("show");
    var okB = $("confirm-ok"), cB = $("confirm-cancel");
    function close() {
      mask.classList.remove("show");
      okB.onclick = null; cB.onclick = null;
      mask.removeEventListener("click", onMask);
    }
    function onMask(e) { if (e.target === mask) close(); }
    okB.onclick = function () { close(); onOk(); };
    cB.onclick = close;
    mask.addEventListener("click", onMask);
  }
  function abandonCommit(it, restore) {
    var prev = state.abandoned[it.id];
    if (!restore) state.abandoned[it.id] = { title: it.title, at: new Date().toISOString().slice(0, 16).replace("T", " ") };
    else delete state.abandoned[it.id];
    fetch("api/abandon", {
      method: "POST",
      headers: { "content-type": "application/json", "x-abandon-token": ABANDON_TOKEN },
      body: JSON.stringify({ id: it.id, platform: plat, title: it.title, action: restore ? "restore" : "abandon" })
    }).then(function (r) { return r.json().then(function (d) { if (!r.ok || !d.ok) throw new Error("HTTP " + r.status); }); })
      .then(function () {
        toast(restore ? "已恢复参与列表（已同步云端）" : "已放弃该项目（已同步云端，其他成员刷新可见）");
        loadList();
      })
      .catch(function () {
        if (restore) { if (prev) state.abandoned[it.id] = prev; } else delete state.abandoned[it.id];
        toast("云端同步失败，本次未生效，请重试");
        loadList();
      });
  }

  function loadList() {
    var list = $("list");
    list.innerHTML = '<div class="loading">加载中…</div>';
    ensureData().then(function () {
      var f = state.filters;
      var all = state.items.filter(function (it) { return match(it, f); });
      // 默认按发布日期（平台上架日）倒序：最新的永远在最前面
      all.sort(function (a, b) {
        var da = String(a.pub_date || a.publish_date || ""), db = String(b.pub_date || b.publish_date || "");
        if (da !== db) return da < db ? 1 : -1;
        var ea = String(a.end_time || ""), eb = String(b.end_time || "");
        if (ea !== eb) return ea < eb ? 1 : -1;
        return (b.id || 0) - (a.id || 0);
      });
      var pages = Math.max(1, Math.ceil(all.length / state.pageSize));
      if (state.page > pages) state.page = pages;
      var slice = all.slice((state.page - 1) * state.pageSize, state.page * state.pageSize);
      // 表头行按 Jiaye-Notices 规范：窄屏自动隐藏，宽屏与五列对齐
      var headRow = '<div class="jr jh"><span></span><span>项目公告</span>' +
        "<span>项目预算</span><span>投标截止</span><span>操作</span></div>";
      // 无筛选条件却一条不剩：说明该平台当前确实没有在办公告（已截止项按口径不上站），
      // 与「筛选后无匹配」区分开，避免用户误以为数据没抓到。
      var noFilter = !f.keyword && !f.category && !f.status && !f.date && !f.it;
      var emptyMsg = noFilter
        ? (plat === "sy" ? "当前没有进行中的询价。已截止询价不再展示，有新询价会自动出现。"
           : "当前没有进行中的公告。已截止公告不再展示，有新公告会自动出现。")
        : "没有符合条件的项目";
      list.innerHTML = slice.length
        ? headRow + slice.map(cardHtml).join("")
        : '<div class="empty">' + emptyMsg + "</div>";
      $("result-count").textContent = "共 " + all.length + " 条";
      $("pg-info").textContent = state.page + " / " + pages;
      $("pg-prev").disabled = state.page <= 1;
      $("pg-next").disabled = state.page >= pages;
       Array.prototype.forEach.call(list.querySelectorAll(".card"), function (el) {
        el.addEventListener("click", function (e) {
          if (e.target && (e.target.classList.contains("pick") || e.target.closest(".quick-pick") || e.target.closest(".join-btn") || e.target.closest(".abandon-btn"))) return;
          showDetail(el.dataset.id);
        });
      });
      Array.prototype.forEach.call(list.querySelectorAll(".pick"), function (cb) {
        cb.addEventListener("change", function () {
          var id = cb.dataset.id;
          if (cb.checked) state.picked[id] = true; else delete state.picked[id];
          cb.closest(".card").classList.toggle("picked", cb.checked);
          updateSel();
        });
      });
      // 卡片上的「一键技术选型」随选型助手一起下线（2026-12-17 用户要求）
      Array.prototype.forEach.call(list.querySelectorAll(".join-btn"), function (b) {
        b.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          var it = null;
          for (var i = 0; i < state.items.length; i++) if (String(state.items[i].id) === String(b.dataset.id)) { it = state.items[i]; break; }
          if (it) recToggle(it);
        });
      });
      // 放弃项目：首次点击弹二次确认；已放弃的点击直接恢复（云端同步）
      Array.prototype.forEach.call(list.querySelectorAll(".abandon-btn"), function (b) {
        b.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          var it = null;
          for (var i = 0; i < state.items.length; i++) if (String(state.items[i].id) === String(b.dataset.id)) { it = state.items[i]; break; }
          if (!it) return;
          if (state.abandoned[it.id]) { abandonCommit(it, true); return; }
          openConfirmBox("是否确认放弃此项目？", it.title, function () { abandonCommit(it, false); });
        });
      });
      syncPickUI();
    }).catch(function (e) {
      list.innerHTML = '<div class="empty">数据加载失败：' + esc(e.message) + "</div>";
    });
  }

  function cardHtml(it) {
    var on = it.is_end === 0;
    var pickable = (plat === "zycg" || plat === "poly") && it.source !== "委托";
    var participatable = plat === "zycg" || plat === "poly" || plat === "rail";
    var checked = pickable && state.picked[it.id];
    var isBid = plat === "bid";
    var joined = participatable && recJoined(it.platform, it.id);
    var abandoned = !!(state.abandoned && state.abandoned[it.id]);
    // 国铁卡片：标题下规格速览（品目×数量 / 品牌限定 / 商品描述摘要），快速判断能否参与
    var specLine = "";
    if (plat === "rail") {
      var sp = [];
      if (it.item_brief) sp.push('<span><b>品目</b>' + esc(it.item_brief) + "</span>");
      if (it.brand_list) {
        var freeBrand = /未限定|不限品牌|无品牌/.test(it.brand_list);
        var hitFocus = FOCUS_BRANDS.filter(function (f) { return it.brand_list.indexOf(f) >= 0; });
        var focusTag = freeBrand ? "" : (hitFocus.length
          ? '<i class="focus-hit">含我方重点品牌：' + esc(hitFocus.join("、")) + "</i>"
          : '<i class="focus-miss">无我方重点品牌</i>');
        sp.push('<span class="' + (freeBrand ? "free" : "limit") + '"><b>品牌</b>' + esc(it.brand_list) + " " + focusTag + "</span>");
      }
      if (it.spec_brief) sp.push('<span class="spec-brief" title="' + esc(it.spec_brief) + '">' + esc(it.spec_brief) + "</span>");
      if (sp.length) specLine = '<div class="spec-line">' + sp.join("") + "</div>";
    }
    // 央采单独委托卡片：同规格速览（品目 / 品牌 / 型号 / 参数要求），数据来自公告正文解析缓存。
    // 招标公告正文一般只含品目与预算截止；中标公告含中标标的的品牌/型号/参数。
    if (plat === "zycg" && it.source === "委托" && it.wt_detail) {
      var wd = it.wt_detail, sp2 = [];
      if (wd.procurement) sp2.push('<span><b>品目</b>' + esc(wd.procurement) + "</span>");
      if (wd.brands && wd.brands.length) {
        var hit2 = FOCUS_BRANDS.filter(function (f) { return wd.brands.indexOf(f) >= 0; });
        var tag2 = hit2.length ? '<i class="focus-hit">含我方重点品牌：' + esc(hit2.join("、")) + "</i>" : "";
        sp2.push('<span class="limit"><b>品牌</b>' + esc(wd.brands.join("、")) + " " + tag2 + "</span>");
      }
      if (wd.models && wd.models.length) sp2.push('<span><b>型号</b>' + esc(wd.models.join("、")) + "</span>");
      if (wd.params_brief) sp2.push('<span class="spec-brief" title="' + esc(wd.params_brief) + '">' + esc(wd.params_brief) + "</span>");
      if (sp2.length) specLine = '<div class="spec-line">' + sp2.join("") + "</div>";
    }
    // 中化/欣奕华的卡片以「还能不能赶得上」为第一信息：给剩余时间，临期 3 天内高亮
    var zhDeadline = "";
    var zhSoon = false;
    if (plat === "zh" || plat === "sy" || plat === "zm" || plat === "tower") {
      var ms = it.end_ms;
      if (typeof ms !== "number") { zhDeadline = '<span class="tag">截止未公示</span>'; }
      else {
        var left = ms - Date.now();
        if (left <= 0) zhDeadline = '<span class="tag dl-off">' + (plat === "sy" ? "报价已截止" : "投标已截止") + "</span>";
        else {
          var d = Math.floor(left / 86400000), h = Math.floor(left % 86400000 / 3600000);
          var txt = d >= 1 ? ("还剩 " + d + " 天" + (h ? " " + h + " 小时" : ""))
                           : ("仅剩 " + Math.max(1, Math.floor(left / 3600000)) + " 小时");
          zhSoon = left <= 3 * 86400000;
          zhDeadline = '<span class="tag ' + (zhSoon ? "dl-soon" : "dl-ok") + '">' + txt + "</span>";
        }
      }
    }
    var zmSourceTag = plat === "zm"
      ? '<span class="tag">' + esc(it.section_name || (it.section === "zhaobiao" ? "招标采购" : "非招采购")) + "</span>" +
        (it.is_result ? '<span class="tag">结果类公告</span>' : "")
      : "";
    var railSource = plat === "rail"
      ? (String(it.id || "").indexOf("mall_") === 0
          ? '<span class="tag rail-mall-tag">国铁商城批量采购专区</span>'
          : '<span class="tag">国铁采购平台公开招投标</span>')
      : "";
    var zycgSourceTag = plat === "zycg" && it.source === "委托"
      ? '<span class="tag rail-mall-tag">单独委托项目</span>' : "";
    // 公告行按 Jiaye-Notices.zip 规范渲染：选择框 / 公告 / 预算 / 截止 / 操作 五列，
    // 标题全文换行且可点开原公告；字段一律取原值，无值显示未公示，状态与类型互不推断。
    var kindTag = isBid
      ? (it.source ? '<span class="kind">' + esc(it.source) + "</span>" : "")
      : ((plat === "poly" || plat === "rail" || plat === "zh" || plat === "zm" || plat === "tower") && it.notice_type_name
          ? '<span class="kind' + (it.is_result ? " result" : "") + '">' + esc(it.notice_type_name) + "</span>" : "");
    var infoTags = (isBid ? (it.region ? '<span class="tag">' + esc(it.region) + "</span>" : "") : "") +
      (it.category ? '<span class="classify">' + esc(it.category) + "</span>" : "") +
      railSource + zmSourceTag + zycgSourceTag +
      (plat === "zh" && it.column ? '<span class="tag">' + esc(it.column) + "</span>" : "") +
      (plat === "sy" && it.qty ? '<span class="tag">共 ' + esc(String(it.qty)) + " 项/台</span>" : "") +
      ((plat === "rail" && it.attachments && it.attachments.length)
        ? '<span class="tag att-tag" title="站内已缓存附件，点开可在线浏览/下载">附件×' + it.attachments.length + "</span>" : "") +
      (joined ? '<span class="join-tag">已参与投标</span>' : "");
    var stateHtml = '<span class="state' + (on ? "" : " ended") + '">' + (on ? "进行中" : "已截止") + "</span>";
    // 无预算一律「未公示」，不用破折号也不推测金额（Jiaye-Notices 规范）
    var bt = budgetText(it);
    var budgetVal = (isBid || bt === "—" || !bt) ? '<span class="muted">未公示</span>' : bt;
    var dueRaw = (it.end_time && it.end_time !== "null") ? String(it.end_time).slice(0, 16) : "";
    var dueCell = dueRaw
      ? '<div class="deadline' + (zhSoon ? " soon" : "") + '">' + esc(dueRaw.slice(0, 10)) +
        "<small>" + esc(dueRaw.slice(11)) + "</small></div>"
      : '<span class="muted">未公示</span>';
    var ctlHtml = participatable
      ? '<button type="button" class="join-btn main' + (joined ? " joined" : "") + '" data-id="' + esc(it.id) +
        '" title="' + (joined ? "点击取消参与" : "点击参与投标") + '">' + (joined ? "取消参与" : "＋ 参与投标") + "</button>" +
        // 放弃项目：央采（询价+委托）、国铁（批采+公招）、保利全覆盖，可用性与撤销流程沿用原规则
        '<button type="button" class="abandon-btn minor' + (abandoned ? " off" : "") + '" data-id="' + esc(it.id) +
        '" title="' + (abandoned ? "点击恢复（云端同步）" : "核查后不适合参与，标记放弃并同步云端，其他成员刷新后同样可见") +
        '">' + (abandoned ? "已放弃·点击恢复" : "放弃项目") + "</button>"
      : "";
    return '<div class="card jr' + (pickable ? " pickable" : "") + (checked ? " picked" : "") +
      (abandoned ? " abandoned" : "") + '" data-id="' + it.id + '">' +
      (pickable ? '<input type="checkbox" class="pick" data-id="' + it.id + '"' + (checked ? " checked" : "") + ">"
                : '<span class="pick-slot"></span>') +
      '<div class="description">' +
        '<div class="info">' + infoTags + kindTag + stateHtml + "</div>" +
        '<button type="button" class="heading" data-id="' + esc(it.id) + '">' +
          esc(it.title || it.enquiry_name) +
          ((plat === "zycg" || plat === "poly" || plat === "zh" || plat === "sy" || plat === "zm" || plat === "tower") && it.is_new
            ? '<span class="newtag">新</span>' : "") + "</button>" +
        '<div class="by">' +
          '<span><small>' + (isBid ? "采购人" : "采购方") + "</small>" + esc(it.org_name || it.purchase_company || "未公示") + "</span>" +
          '<span><small>发布</small>' + esc(((it.pub_date || it.publish_date) || "未公示").slice(0, 16)) + "</span>" +
        "</div>" + specLine +
      "</div>" +
      '<div class="sumcell"><span class="mobilelabel">项目预算</span>' + budgetVal + "</div>" +
      '<div class="duecell"><span class="mobilelabel">' + (plat === "zycg" ? "投标截止" : "截止") + "</span>" +
        dueCell + zhDeadline + "</div>" +
      '<div class="ctl">' + ctlHtml + "</div>" +
    "</div>";
  }

  // ---------- 详情 ----------
  function showDetail(id) {
    $("overlay").classList.add("show");
    document.body.style.overflow = "hidden";
    var hit = null;
    for (var _i = 0; _i < state.items.length; _i++) {
      if (String(state.items[_i].id) === String(id)) { hit = state.items[_i]; break; }
    }
    if (hit && hit.source === "委托") {
      $("d-body").innerHTML = detailBid(hit);
      bindZycgDetailLinks($("d-body"));
      return;
    }
    if (plat === "bid") {
      var it = null;
      for (var i = 0; i < state.items.length; i++) {
        if (state.items[i].id === id) { it = state.items[i]; break; }
      }
      $("d-body").innerHTML = it ? detailBid(it) : '<div class="empty">项目未找到</div>';
      bindZycgDetailLinks($("d-body"));
      return;
    }
    $("d-body").innerHTML = '<div class="loading">加载中…</div>';
    // 平台取真实目标；选型助手内跳转时 plat=picker，但详情仍是央采公告。
    var detailBase = plat === "poly" ? "data/poly/detail/"
      : (plat === "rail" ? "data/rail/detail/"
      : (plat === "zh" ? "data/zh/detail/"
      : (plat === "zm" ? "data/zm/detail/"
      : (plat === "sy" ? "data/sy/detail/"
      : (plat === "tower" ? "data/tower/detail/" : "data/zycg/detail/")))));
    getJSON(detailBase + id + ".json").then(function (d) {
      $("d-body").innerHTML = plat === "poly" ? detailPoly(d)
        : (plat === "rail" ? detailRail(d)
        : (plat === "zh" ? detailZh(d)
        : (plat === "zm" ? detailZm(d)
        : (plat === "sy" ? detailSy(d)
        : (plat === "tower" ? detailTower(d) : detailZycg(d))))));
    }).catch(function (e) {
      $("d-body").innerHTML = '<div class="empty">详情加载失败：' + esc(e.message) + "</div>";
    });
  }
  function openZycgDetail(id) {
    $("overlay").classList.add("show");
    document.body.style.overflow = "hidden";
    $("d-body").innerHTML = '<div class="loading">加载公告详情与技术要求…</div>';
    getJSON("data/zycg/detail/" + id + ".json").then(function (d) {
      $("d-body").innerHTML = detailZycg(d);
    }).catch(function (e) {
      $("d-body").innerHTML = '<div class="empty">详情加载失败：' + esc(e.message) + "</div>";
    });
  }
  function bindZycgDetailLinks(root) {
    (root || document).querySelectorAll(".notice-detail-link").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation(); openZycgDetail(b.dataset.noticeId);
      });
    });
    // 单独委托原公告：去掉 Referer 再打开（央采 WAF 拦截带外部 Referer 的跨站访问会 403）
    (root || document).querySelectorAll(".wt-open-orig").forEach(function (b) {
      b.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      b.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation();
        if (b.dataset.wtUrl) openOfficialNoReferrer(b.dataset.wtUrl);
      });
    });
    // 复制公告链接兜底：官网风控拦掉跨站/冷启动访问时，用户可粘贴到地址栏直接打开
    (root || document).querySelectorAll(".wt-copy-link").forEach(function (b) {
      b.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      b.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation();
        if (b.dataset.wtUrl) copyText(b.dataset.wtUrl, b);
      });
    });
  }
  function copyText(t, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = "已复制 ✓";
      setTimeout(function () { btn.textContent = old; }, 1500);
    }
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = t;
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.remove();
      if (!ok) window.prompt("手动复制下方链接：", t);
      done();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done, fallback);
    } else fallback();
  }
  function metaIt(k, v) { return '<div class="it"><div class="k">' + k + '</div><div class="v">' + v + "</div></div>"; }

  function detailBid(d) {
    // 单独委托详情：站内缓存的公告要点（来自官网正文快照），官网打不开时也能看预算/品目/联系方式
    var wt = d.wt_detail;
    var wtRows = wt ? [
      ["项目编号", wt.code], ["预算金额", wt.budget], ["最高限价", wt.max_price],
      ["采购需求", wt.procurement], ["投标截止", wt.deadline],
      ["联系方式", wt.contacts], ["投标要点", wt.notes]
    ].filter(function (r) { return r[1]; })
      .map(function (r) { return metaIt(r[0], esc(r[1])); }).join("") : "";
    // 品目明细（正文解析的完整品目列表）与中标标的表（品牌/型号/数量/单价/参数）
    var wtItems = "";
    if (wt && wt.item_names && wt.item_names.length) {
      wtItems = '<div class="d-sec">品目明细（' + wt.item_names.length + ' 项）</div><div>' +
        wt.item_names.map(function (n) { return '<span class="tag" style="margin:0 6px 6px 0">' + esc(n) + "</span>"; }).join("") + "</div>";
    }
    var wtWins = "";
    if (wt && wt.win_items && wt.win_items.length) {
      var wrows = wt.win_items.map(function (w, i) {
        return "<tr><td>" + (i + 1) + "</td><td>" + esc(w.name) + "</td><td>" + esc(w.brand || "—") +
          "</td><td>" + esc(w.model || "—") + "</td><td>" + esc(w.qty || "") + " " +
          (w.price ? "¥" + esc(w.price) : "") + "</td><td class=\"spec\"><div>" + esc(w.desc || "—") + "</div></td></tr>";
      }).join("");
      wtWins = '<div class="d-sec">中标标的信息（品牌 / 型号 / 参数）</div><div style="overflow-x:auto"><table class="items">' +
        "<thead><tr><th>#</th><th>标的名称</th><th>品牌</th><th>规格型号</th><th>数量/单价</th><th>参数/服务要求</th></tr></thead>" +
        "<tbody>" + wrows + "</tbody></table></div>";
    }
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("采购人", esc(d.org_name || "—")) +
        metaIt("代理机构", esc(d.agent || "—")) +
        metaIt("公告类型", esc(d.notice_type || "—")) +
        metaIt("地区", esc(d.region || "—")) +
        metaIt("发布时间", esc(d.publish_date || "—")) +
        (d.source === "委托" ? metaIt("采集日期", esc(d.seen_date || d.pub_date || "—")) : "") +
        metaIt("数据来源", esc(d.source === "委托" ? "央采主站·单独委托项目" : (d.source || "—"))) +
      "</div>" +
      (wt ? '<div class="d-sec">公告要点（站内缓存自官网正文' + (wt.cached_at ? " · " + wt.cached_at : "") + "）</div>" +
        '<div class="d-meta">' + wtRows + "</div>" + wtItems + wtWins : "") +
      '<div class="d-actions">' +
        '<button type="button" class="btn primary wt-open-orig" data-wt-url="' + esc(d.url) + '">打开原公告（查看预算 / 品目 / 联系方式）</button>' +
        '<button type="button" class="btn ghost wt-copy-link" data-wt-url="' + esc(d.url) + '">复制公告链接</button>' +
      "</div>" +
      '<div class="wt-tip">若新标签页仍提示「文件被删除 / 访问错误」：这是央采官网对该次访问的风控拦截（公告本身在线），点「复制公告链接」→ 浏览器空白新标签页 → 粘贴到地址栏回车打开。</div>';
  }

  function detailZycg(d) {
    var on = d.is_end === 0;
    var m = money(d.budget_num);
    var rows = (d.products || []).map(function (p, i) {
      var fullReq = p.technical_requirements_full || p.specification || "—";
      return "<tr><td>" + (i + 1) + "</td><td>" + esc(p.productName || "—") +
        '</td><td class="spec"><div class="source-badge">' + (p.requirements_source === "pdf" ? "PDF完整原文" : "接口字段") +
        "</div>" + esc(fullReq) +
        "</td><td>" + esc(p.brands || "不限") + "</td><td>" + esc(p.models || "") +
        "</td><td>" + esc(p.enquiryNum != null ? p.enquiryNum : "") + " " + esc(p.unit || "") + "</td></tr>";
    }).join("");
    var pdfBtn = d.pdf_path
      ? '<a class="btn primary" href="' + esc(d.pdf_path) + '" target="_blank">⬇ 下载询价通知书 PDF</a>'
      : (d.pdf_url ? '<a class="btn primary" href="' + esc(d.pdf_url) + '" target="_blank">⬇ 下载 PDF（源站）</a>' : "");
    return '<div class="d-title">' + esc(d.title || d.enquiry_name) + "</div>" +
      '<div class="d-meta">' +
        metaIt("采购项目", esc(d.enquiry_name)) +
        metaIt("采购公司", esc(d.purchase_company || d.org_name)) +
        metaIt("预算金额", m ? m + " 元" : esc(d.budget_amount || "—")) +
        metaIt("询价编号", esc(d.enquiry_no || "—")) +
        metaIt("发布日期", esc(d.pub_date || "—")) +
        metaIt("发标日期", esc(d.publish_date || "—")) +
        metaIt("投标截止", esc(d.end_time || "—")) +
        metaIt("品类", esc(d.category || "—")) +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "进行中" : "已截止") + "</span>") +
      "</div>" +
      ((d.products && d.products.length)
      ? '<div class="d-sec">品目需求明细</div><div style="overflow-x:auto"><table class="items">' +
          "<thead><tr><th>#</th><th>品名</th><th>规格/需求</th><th>品牌</th><th>型号</th><th>数量</th></tr></thead>" +
          "<tbody>" + rows + "</tbody></table></div>"
      : "") +
      // 服务要求框架：询价通知书 PDF 第四部分原文（服务要求 + 售后服务要求），2026-11-27 上线。
      // scope-box 已是 white-space:pre-wrap，保留 PDF 原文换行即可，无需 <br> 转换。
      ((d.service_req || d.after_sales_req)
        ? '<div class="d-sec">服务要求</div><div class="scope-box">' +
          (d.service_req ? '<div class="sr-title">服务要求</div><div class="sr-text">' + esc(d.service_req) + "</div>" : "") +
          (d.after_sales_req ? '<div class="sr-title" style="margin-top:10px">售后服务要求</div><div class="sr-text">' + esc(d.after_sales_req) + "</div>" : "") +
          "</div>"
        : "") +
      (d.brands ? '<div class="d-sec">涉及品牌</div><div>' +
        d.brands.split(",").map(function (b) {
          return '<span class="tag" style="margin:0 6px 6px 0">' + esc(b) + "</span>";
        }).join("") + "</div>" : "") +
      '<div class="d-actions">' + pdfBtn +
        '<a class="btn ghost" href="https://mkt.zycg.gov.cn/mall-view/information/detail?noticeId=' + d.id + '" target="_blank" rel="noopener noreferrer">打开央采原页</a>' +
      "</div>";
  }

  function detailPoly(d) {
    var on = d.is_end === 0;
    var m = money(d.budget_num);
    var atts = (d.attachments || []).map(function (a) {
      if (a.local) {
        return '<li><a href="pdf/poly/' + esc(a.local) + '" target="_blank">' + esc(a.name) + "</a>" +
          (a.size ? ' <span class="muted">(' + Math.round(a.size / 1024) + " KB)</span>" : "") + "</li>";
      }
      return "<li>" + esc(a.name || "附件") + ' <span class="muted">（源站签名链接已过期，请到原页下载）</span></li>';
    }).join("");
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("招标人", esc(d.org_name || "—")) +
        metaIt("项目编号", esc(d.enquiry_no || "—")) +
        metaIt("预算/概算", m ? m + " 元" : "未公示") +
        metaIt("公告类型", esc(d.notice_type_name || "—")) +
        metaIt("采购类型", esc(d.project_type || "—")) +
        metaIt("采购方式", esc((d.pattern || "") + (d.organize_form ? " / " + d.organize_form : ""))) +
        metaIt("发布日期", esc(d.publish_date || "—")) +
        metaIt("投标截止", esc((d.end_time || "—").slice(0, 16))) +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "进行中" : "已截止") + "</span>") +
      "</div>" +
      (d.scope ? '<div class="d-sec">采购范围 / 技术参数</div><div class="scope-box">' + esc(d.scope) + "</div>" : "") +
      ((d.contact_person || d.contact_phone)
        ? '<div class="d-sec">联系人</div><div class="scope-box">' + esc(d.contact_person || "") +
          (d.contact_phone ? "　" + esc(d.contact_phone) : "") + "</div>" : "") +
      (atts ? '<div class="d-sec">公告附件</div><ul class="att-list">' + atts + "</ul>" : "") +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) + '" target="_blank">打开保利原页</a></div>';
  }

  // 中化招投标：只列公告与截止提醒。免登接口拿不到技术参数（招标文件要注册缴费下载），
  // 因此这里不渲染任何选型入口，并把原因写明白，避免被当成「漏做」。
  // 欣奕华 SRM 寻源大厅：邀请本公司的询价。技术要求正文接口直接给（与中化不同），
  // 但我方报价金额、报价附件、投标结果按用户口径根本不进 dist，这里也无从显示。
  function detailSy(d) {
    var on = d.is_end === 0;
    var ddl = "";
    if (typeof d.end_ms === "number") {
      var rest = d.end_ms - Date.now();
      ddl = rest <= 0 ? "报价已截止"
        : ("还剩 " + Math.floor(rest / 86400000) + " 天 " + Math.floor(rest % 86400000 / 3600000) + " 小时");
    }
    var rows = (d.materials || []).map(function (m) {
      var tech = m.specs || m.description || "";
      return "<tr><td>" + esc(m.name || "—") + "</td><td>" +
        esc(m.qty == null ? "—" : String(m.qty)) + " " + esc(m.unit || "") + "</td><td>" +
        esc(m.brand || "未指定") + "</td><td>" + esc(m.cat || "—") + "</td><td>" +
        esc(tech || "公告未给技术要求") + "</td></tr>";
    }).join("");
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("询价编号", esc(d.enquiry_no || "—")) +
        metaIt("询价方式", esc(d.notice_type_name || "—")) +
        metaIt("采购组织", esc(d.org_name || "—")) +
        metaIt("需求单位", esc(d.purchase_company || "—")) +
        metaIt("参与方式", esc(d.join_type === "INVITATION" ? "邀请参与" : (d.join_type || "—"))) +
        metaIt("轮次", esc(d.cur_round == null ? "—" : String(d.cur_round))) +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("发布时间", esc(d.publish_date || "—")) +
        metaIt("报价截止", esc((d.end_time || "未公示").slice(0, 16)) +
          (ddl ? ' <span class="tag' + (on && d.end_ms - Date.now() <= 3 * 86400000 ? " dl-soon" : "") + '">' + ddl + "</span>" : "")) +
        metaIt("预算/限价", "接口未提供") +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "报价进行中" : "已截止") + "</span>") +
      "</div>" +
      (rows ? '<div class="d-sec">询价物料与技术要求</div><div style="overflow-x:auto"><table class="items"><thead><tr>' +
        "<th>物料</th><th>数量</th><th>品牌要求</th><th>分类</th><th>技术要求（原文）</th></tr></thead>" +
        "<tbody>" + rows + "</tbody></table>" : "") +
      '<div class="d-sec">技术条款</div><div class="scope-box muted">技术要求正文由接口直接给出（自由文本，共 ' +
        esc(String(d.specs_len || 0)) + ' 字）；报价请以询价函为准。' +
        '我方报价金额、报价附件与投标结果不在公开展示范围内。<a href="' + esc(d.source_url) +
        '" target="_blank" rel="noopener noreferrer">打开原询价</a></div>' +
      (d.detail_ready ? "" : '<div class="pick-warn">本条只取到列表要素，详情字段未补齐。</div>') +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) +
      '" target="_blank" rel="noopener noreferrer">打开欣奕华原页</a>' +
      '<span class="muted">原页需登录，链接可直接分享</span></div>';
  }

  function detailTower(d) {
    var on = d.is_end === 0;
    var ddl = "";
    if (typeof d.end_ms === "number") {
      var rest = d.end_ms - Date.now();
      ddl = rest <= 0 ? "响应已截止"
        : ("还剩 " + Math.floor(rest / 86400000) + " 天 " + Math.floor(rest % 86400000 / 3600000) + " 小时");
    }
    var atts = (d.attachments || []).map(function (a) {
      var nm = typeof a === "string" ? a : (a.name || "公告附件");
      return "<li>" + esc(nm) + ' <span class="muted">（站内未缓存，点开原页下载）</span></li>';
    }).join("");
    var limitTxt = d.budget_amount != null
      ? money(d.budget_amount) + " 元（最高限价）"
      : '<span class="muted">未公示</span>';
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("公告类型", esc(d.column || "—")) +
        metaIt("采购人", esc(d.org_name || "—")) +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("发布日期", esc(d.publish_date || "—")) +
        metaIt("响应截止", esc((d.end_time || "未公示").slice(0, 16)) +
          (ddl ? ' <span class="tag' + (on && d.end_ms - Date.now() <= 3 * 86400000 ? " dl-soon" : "") + '">' + ddl + "</span>" : "")) +
        metaIt("预算/限价", limitTxt) +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' +
          (d.is_result ? "结果类公示" : (on ? "响应进行中" : "已截止")) + "</span>") +
      "</div>" +
      '<div class="d-sec">口径说明</div><div class="scope-box muted">中国铁塔免登接口无技术参数，采购文件需注册缴费下载，本分区不做选型判定；' +
        '最高限价与响应截止时间取自公告正文锚点解析，未公示的记为「未公示」，不编造。' +
        '结果类公示（候选人/采购结果）无可参与窗口，作为情报保留。' +
        '<a href="' + esc(d.source_url) + '" target="_blank" rel="noopener noreferrer">打开铁塔原公告</a></div>' +
      (atts ? '<div class="d-sec">公告附件</div><ul class="att-list">' + atts + "</ul>" : "") +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) +
      '" target="_blank" rel="noopener noreferrer">打开铁塔原公告</a>' +
      '<span class="muted">采购文件需登录平台购买下载</span></div>';
  }

  function detailZm(d) {
    var on = d.is_end === 0;
    var ddl = "";
    if (typeof d.end_ms === "number") {
      var rest = d.end_ms - Date.now();
      ddl = rest <= 0 ? "报价已截止"
        : ("还剩 " + Math.floor(rest / 86400000) + " 天 " + Math.floor(rest % 86400000 / 3600000) + " 小时");
    }
    var rows = (d.products || []).map(function (p) {
      return "<tr><td>" + esc(p.name || "—") + "</td><td>" + esc(p.count == null ? "—" : String(p.count)) +
        "</td><td>" + esc(p.unit || "—") + "</td><td>" + esc(p.brand || "未披露") +
        "</td><td>" + esc(p.model || "未披露") + "</td></tr>";
    }).join("");
    var atts = (d.attachments || []).map(function (a) {
      return "<li>" + esc(a.name || "公告附件") + ' <span class="muted">（站内未缓存，点开原页下载）</span></li>';
    }).join("");
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("所属板块", esc(d.section_name || "—")) +
        metaIt("公告类型", esc(d.column || "—")) +
        metaIt("采购单位", esc(d.org_name || "—")) +
        metaIt("业务编号", esc(d.enquiry_no || "—")) +
        metaIt("采购方式", esc(d.buy_type || "—")) +
        metaIt("标的类型", esc(d.item_type || "—")) +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("发布日期", esc(d.publish_date || "—")) +
        metaIt("报价截止", esc((d.end_time || "未公示").slice(0, 16)) +
          (ddl ? ' <span class="tag' + (on && d.end_ms - Date.now() <= 3 * 86400000 ? " dl-soon" : "") + '">' + ddl + "</span>" : "")) +
        metaIt("预算/限价", "站点未提供该字段") +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "报价进行中" : "已截止") + "</span>") +
      "</div>" +
      (rows ? '<div class="d-sec">采购物资清单</div><div style="overflow-x:auto"><table class="items"><thead><tr>' +
        "<th>物资名称</th><th>数量</th><th>单位</th><th>品牌</th><th>型号</th></tr></thead><tbody>" + rows + "</tbody></table></div>" : "") +
      '<div class="d-sec">口径说明</div><div class="scope-box muted">中国中煤供应链平台免登接口不返回技术参数与预算；' +
        '结果类公告（中标/中选/候选人公示/终止）无可参与窗口，其截止字段为公告自身记载，非报价窗口。' +
        '截止时间从公告正文解析，未公示的记为「截止未公示」，不计入在办。' +
        '物资品牌/型号取自 materialName，未给出的记为未披露。' +
        '<a href="' + esc(d.source_url) + '" target="_blank" rel="noopener noreferrer">打开中煤原公告</a></div>' +
      (atts ? '<div class="d-sec">公告附件</div><ul class="att-list">' + atts + "</ul>" : "") +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) +
      '" target="_blank" rel="noopener noreferrer">打开中煤原公告</a>' +
      '<span class="muted">报名/报价请到中煤平台办理</span></div>';
  }

  function detailZh(d) {
    var on = d.is_end === 0;
    var m = money(d.budget_num);
    var ddl = "";
    if (typeof d.end_ms === "number") {
      var rest = d.end_ms - Date.now();
      ddl = rest <= 0 ? "投标已截止"
        : ("还剩 " + Math.floor(rest / 86400000) + " 天 " + Math.floor(rest % 86400000 / 3600000) + " 小时");
    }
    var secs = (d.sections || []).filter(Boolean);
    var atts = (d.attachments || []).map(function (a) {
      return "<li>" + esc(a.name || "公告附件") + ' <span class="muted">（站内未缓存，点开原页下载）</span></li>';
    }).join("");
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("公告类型", esc(d.notice_type_name || "—")) +
        metaIt("所属栏目", esc(d.column || "—")) +
        metaIt("招标人", esc(d.org_name || "—")) +
        metaIt("招标代理机构", esc(d.agency || "—")) +
        metaIt("项目编号", esc(d.enquiry_no || "—")) +
        metaIt("项目名称", esc(d.project_name || "—")) +
        (d.section_name ? metaIt("分包", esc(d.section_name)) : "") +
        metaIt("采购方式", esc((d.purchase_mode || "") + (d.purchase_pattern ? " / " + d.purchase_pattern : ""))) +
        metaIt("组织形式", esc(d.organize_form || "—")) +
        metaIt("采购类型", esc(d.project_type || "—")) +
        metaIt("发布日期", esc(d.publish_date || "—")) +
        metaIt("获取文件", esc(((d.doc_get_start || "—").slice(0, 10)) + " ~ " + (d.doc_get_end ? d.doc_get_end.slice(0, 10) : "未公示"))) +
        metaIt("报名截止", esc((d.registration_end || "未公示").slice(0, 16))) +
        metaIt("澄清截止", esc((d.clarify_end || "未公示").slice(0, 16))) +
        metaIt("投标截止", esc((d.end_time || "未公示").slice(0, 16)) + (ddl ? ' <span class="tag' + (on && d.end_ms - Date.now() <= 3 * 86400000 ? " dl-soon" : "") + '">' + ddl + "</span>" : "")) +
        metaIt("预算/最高限价", m ? m + " 元" : "免登接口未公开") +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "进行中" : "已截止") + "</span>") +
      "</div>" +
      (secs.length ? '<div class="d-sec">标段划分</div><div class="scope-box">' + esc(secs.join("；")) + "</div>" : "") +
      (atts ? '<div class="d-sec">公告附件</div><ul class="att-list">' + atts + "</ul>" : "") +
      '<div class="d-sec">技术条款</div><div class="scope-box muted">本平台免登接口只返回公告要素，' +
        "技术参数在招标文件第五章，需注册并缴纳平台使用费后才能下载。因此本分区不做逐项参数比对与机型推荐，" +
        '请以原公告与招标文件为准。<a href="' + esc(d.source_url) + '" target="_blank" rel="noopener noreferrer">打开原公告</a></div>' +
      (d.detail_ready ? "" : '<div class="pick-warn">本条只抓到列表要素，详情字段未补齐。</div>') +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) +
      '" target="_blank" rel="noopener noreferrer">打开中化原页</a>' +
      '<span class="muted">原页为 SPA 哈希路由，可直接分享该链接</span></div>';
  }

  function fmtSize(n) {
    if (n == null) return "";
    if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return n + " B";
  }
  function railAttachHtml(d) {
    var atts = d.attachments || [];
    if (!atts.length) {
      return '<div class="d-sec">附件</div><div class="scope-box muted">' + esc(d.attachment_status || "该公告无附件") + "</div>";
    }
    var rows = atts.map(function (a) {
      var isPdf = /\.pdf$/i.test(a.name || "");
      var isOffice = /\.(docx?|xlsx?|pptx?)$/i.test(a.name || "");
      var viewHref = isPdf ? esc(a.path)
        : (isOffice ? "https://view.officeapps.live.com/op/view.aspx?src=" + encodeURIComponent(location.protocol + "//" + location.host + "/" + a.path) : "");
      var viewBtn = viewHref
        ? '<a class="btn ghost att-view" href="' + viewHref + '" target="_blank" rel="noopener">在线浏览</a>'
        : "";
      return '<li class="att-item"><span class="att-name" title="' + esc(a.name) + '">' + esc(a.name) + "</span>" +
        '<span class="att-size">' + fmtSize(a.size) + "</span>" +
        '<span class="att-ops">' + viewBtn +
        '<a class="btn ghost att-dl" href="' + esc(a.path) + '" download="' + esc(a.name) + '">下载</a></span></li>';
    }).join("");
    return '<div class="d-sec">附件（站内缓存 · ' + atts.length + ' 个）</div><ul class="att-list">' + rows + "</ul>";
  }
  function detailRail(d) {
    var on = d.is_end === 0;
    var brand = d.brand_scope || d.brands || "附件需登录核验品牌要求";
    return '<div class="d-title">' + esc(d.title) + "</div>" +
      '<div class="d-meta">' +
        metaIt("采购单位", esc(d.purchase_company || d.org_name || "未从正文识别")) +
        metaIt("项目编号", esc(d.enquiry_no || "—")) +
        metaIt("公告类型", esc(d.notice_type_name || "—")) +
        metaIt("采购方式", esc(d.bid_type_name || "—")) +
        metaIt("发布日期", esc(d.publish_date || "—")) +
        metaIt("投标截止", esc((d.end_time && d.end_time !== "null" ? d.end_time : "未公示").slice(0, 16))) +
        metaIt("品类", esc(d.category || "未分类")) +
        metaIt("状态", '<span class="badge ' + (on ? "on" : "off") + '">' + (on ? "进行中" : "已截止") + "</span>") +
      "</div>" +
      '<div class="d-sec">项目来源</div><div class="scope-box">' +
        (String(d.id || "").indexOf("mall_") === 0 ? "国铁商城批量采购专区" : "国铁采购平台公开招投标") + "</div>" +
      '<div class="d-sec">品牌适配判断</div><div class="scope-box">' + esc(brand) + "</div>" +
       '<div class="d-sec">公告正文</div><div class="scope-box rail-detail">' + esc(d.detail_text || d.digest || "正文待补采") + "</div>" +
       railAttachHtml(d) +
      '<div class="d-actions"><a class="btn primary" href="' + esc(d.source_url) + '" target="_blank" rel="noopener noreferrer">打开国铁原公告</a>' +
      '<a class="btn ghost" href="https://mall.95306.cn/mall-view/negotiationArea/home" target="_blank" rel="noopener noreferrer">登录国铁商城批量采购专区</a></div>';
  }

  function closeDetail() {
    $("overlay").classList.remove("show");
    document.body.style.overflow = "";
  }

  // ---------- 批量选择 / 打包下载 ----------
  function syncPickUI() {
    document.querySelectorAll(".card").forEach(function (el) {
      var on = !!state.picked[el.dataset.id];
      el.classList.toggle("picked", on);
      var cb = el.querySelector(".pick");
      if (cb) cb.checked = on;
    });
    updateSel();
  }
  function updateSel() {
    var n = Object.keys(state.picked).length;
    $("sel-info").textContent = "已选 " + n + " 项";
    $("btn-zip").disabled = n === 0;
  }
  function crc32(u8) {
    if (!crc32.t) {
      var t = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
      }
      crc32.t = t;
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) crc = (crc >>> 8) ^ crc32.t[(crc ^ u8[i]) & 0xFF];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function dosTime() {
    var d = new Date();
    return (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  }
  function dosDate() {
    var d = new Date();
    return ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  }
  function buildZip(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0;
    files.forEach(function (f) {
      var nb = enc.encode(f.name), crc = crc32(f.data), len = f.data.length;
      var lh = new Uint8Array(30 + nb.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, dosTime(), true); dv.setUint16(12, dosDate(), true);
      dv.setUint32(14, crc, true); dv.setUint32(18, len, true); dv.setUint32(22, len, true);
      dv.setUint16(26, nb.length, true); dv.setUint16(28, 0, true);
      lh.set(nb, 30);
      parts.push(lh, f.data);
      var cd = new Uint8Array(46 + nb.length), cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime(), true); cv.setUint16(14, dosDate(), true);
      cv.setUint32(16, crc, true); cv.setUint32(20, len, true); cv.setUint32(24, len, true);
      cv.setUint16(28, nb.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(nb, 46);
      central.push(cd);
      offset += lh.length + len;
    });
    var cdSize = central.reduce(function (a, b) { return a + b.length; }, 0);
    var eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true); ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [eocd]), { type: "application/zip" });
  }
  function safeName(s) { return String(s || "").replace(/[\\/:*?"<>|\r\n]/g, "_").trim().slice(0, 90); }

  // 与归档目录一致：按品类分文件夹，文件名=采购项目_采购公司
  function catFolder(it) { return safeName(it.category) || "其他"; }
  function pdfFileName(it) {
    var proj = it.enquiry_name || it.title || "未命名项目";
    var org = it.purchase_company || it.org_name || "未知采购人";
    var ext = ".pdf";
    if (it.pdf_path) {
      var m = String(it.pdf_path).match(/(\.[A-Za-z0-9]{1,8})$/);
      if (m) ext = m[1].toLowerCase();
    }
    return safeName(proj) + "_" + safeName(org) + ext;
  }
  // Windows 资源管理器内置「压缩(zipped)文件夹」组件对条目名的两条硬限制，任一违反都判定整个压缩包「无效」直接拒开：
  //   ① 不允许重复条目名；② 单条条目名（含文件夹前缀）不得超过 255 字节（UTF-8）。
  // .NET/Expand-Archive、Python 都容忍这两者，故「内容看似完好却打不开」。此处按字节上限收紧最终 zip 路径。
  var MAX_ZIP_NAME_BYTES = 250; // 留 5 字节安全余量（<255）
  function utf8Bytes(s) { return new TextEncoder().encode(s).length; }
  function capBytes(s, maxBytes) {
    if (utf8Bytes(s) <= maxBytes) return s;
    var out = "", bytes = 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.codePointAt(i);
      var bl = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (bytes + bl > maxBytes) break;
      out += String.fromCodePoint(code);
      bytes += bl;
      if (code > 0xFFFF) i++;
    }
    return out;
  }
  // 只对文件名（proj_org）截断，保留文件夹与扩展名；截断后可能产生新同名，交由 makeZipNamer 去重
  function capZipPath(path, maxBytes) {
    if (utf8Bytes(path) <= maxBytes) return path;
    var slash = path.lastIndexOf("/");
    var folder = path.slice(0, slash + 1);
    var file = path.slice(slash + 1);
    var dot = file.lastIndexOf(".");
    var stem = dot > 0 ? file.slice(0, dot) : file;
    var ext = dot > 0 ? file.slice(dot) : "";
    var budget = maxBytes - utf8Bytes(folder) - utf8Bytes(ext);
    return folder + capBytes(stem, budget) + ext;
  }
  function buildManifestTxt(list) {
    var today = new Date().toISOString().slice(0, 10);
    var byCat = {};
    list.forEach(function (it) {
      var c = catFolder(it);
      (byCat[c] = byCat[c] || []).push(it);
    });
    var cats = Object.keys(byCat).sort();
    var lines = [];
    lines.push((plat === "poly" ? "中国保利集团招标采购平台 · 项目附件" : "中央政府采购网 · 电子询价 · 需求公告 · 询价通知书PDF") + "（" + today + "）分类归档");
    lines.push("");
     lines.push("共 " + list.length + " 个项目，按项目类型分文件夹；文件名=采购项目_采购公司（同名自动加序号 _2/_3… 区分；超长名称已截断并附「原名」，压缩包内条目名与下方清单一致）。");
    lines.push("导出时间：" + new Date().toLocaleString("zh-CN"));
    lines.push("");
    cats.forEach(function (c) {
      var arr = byCat[c].slice().sort(function (a, b) {
        return String(b.publish_date || "").localeCompare(String(a.publish_date || ""));
      });
      lines.push("=== " + c + "（" + arr.length + " 个）===");
      arr.forEach(function (it) {
        var budget = money(it.budget_num);
        var tags = [];
        if (budget) tags.push("预算" + budget + "元");
        if (it.end_time) tags.push("截止" + it.end_time);
          var fullBase = (plat === "poly" ? safeName(it.title || "保利项目") : pdfFileName(it));
          var actualBase = (it.__zipName ? it.__zipName : fullBase).split("/").pop();
          var dispBase = actualBase.replace(/\.(pdf|html)$/i, "");
          var origBase = fullBase.replace(/\.(pdf|html)$/i, "");
          var origNote = (dispBase !== origBase) ? "　（原名：" + origBase + "）" : "";
          lines.push("  " + dispBase + origNote +
            "   [" + (tags.join(" ") || "—") + "]");
      });
      lines.push("");
    });
    return lines.join("\r\n");
  }

  function polyProjectHtml(d) {
    var rows = [
      ["项目名称", d.title || d.enquiry_name || ""], ["招标人", d.org_name || ""],
      ["项目编号", d.enquiry_no || ""], ["预算/概算", money(d.budget_num) || d.budget_amount || "未公示"],
      ["公告类型", d.notice_type_name || ""], ["采购类型", d.project_type || ""],
      ["采购方式", [d.pattern, d.organize_form].filter(Boolean).join(" / ")],
      ["发布日期", d.publish_date || ""], ["投标截止", d.end_time || ""],
      ["品类", d.category || ""], ["联系人", [d.contact_person, d.contact_phone].filter(Boolean).join("　")]
    ];
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + esc(d.title || "保利项目资料") + '</title>' +
      '<style>body{font-family:宋体,serif;max-width:980px;margin:36px auto;padding:0 24px;color:#222}h1{font-size:24px;text-align:center}table{width:100%;border-collapse:collapse;margin:22px 0}th,td{border:1px solid #777;padding:10px;vertical-align:top}th{width:130px;background:#f3f5f4}pre{white-space:pre-wrap;line-height:1.7;border:1px solid #aaa;padding:15px}a{color:#126db3}@media print{body{margin:0}}</style></head><body>' +
      '<h1>' + esc(d.title || "保利项目资料") + '</h1><table>' + rows.map(function (r) { return '<tr><th>' + esc(r[0]) + '</th><td>' + esc(r[1]) + '</td></tr>'; }).join("") + '</table>' +
      (d.scope ? '<h2>采购范围 / 技术参数</h2><pre>' + esc(d.scope) + '</pre>' : "") +
      '<p><b>原始公告：</b><a href="' + esc(d.source_url || "") + '">' + esc(d.source_url || "") + '</a></p>' +
      '<p>导出时间：' + esc(new Date().toLocaleString("zh-CN")) + '</p></body></html>';
  }

  function fetchPdfFetch(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
      fetch(url, { cache: "no-store", signal: ctrl.signal }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        clearTimeout(timer); resolve(buf);
      }).catch(function (e) {
        clearTimeout(timer); reject(e);
      });
    });
  }
  // XHR 通道：部分浏览器扩展（如 Smart Nexus/生意助手）会 patch window.fetch 挂起响应正文，
  // XMLHttpRequest 是独立 API 通道，可绕开该类干扰
  function fetchPdfXhr(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = "arraybuffer";
      xhr.timeout = timeoutMs;
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
        else reject(new Error("HTTP " + xhr.status));
      };
      xhr.onerror = function () { reject(new Error("xhr network error")); };
      xhr.ontimeout = function () { reject(new Error("xhr timeout")); };
      xhr.send();
    });
  }
  function fetchPdf(url, timeoutMs) {
    return fetchPdfFetch(url, timeoutMs).catch(function () { return fetchPdfXhr(url, timeoutMs); });
  }
  function fetchWithRetry(url, tries) {
    return fetchPdf(url, 25000).catch(function (e) {
      if (tries > 1) return fetchWithRetry(url, tries - 1);
      throw e;
    });
  }

   // 打包时同一采购人常有多个「计算机网络设备(询价）采购项目」等重名项目，
   // 文件名=采购项目_采购公司 会碰撞；且个别长采购人名会使条目名超过 255 字节。
   // Windows 资源管理器内置 zip 组件对「重复条目名」和「条目名>255字节」都会判定整个压缩包「无效」直接拒开
   // （Python/Expand-Archive 都容忍，故内容看似完好却打不开）。
   // 这里：先按 UTF-8 字节上限收紧路径（capZipPath），再为每个条目生成唯一路径（makeZipNamer），
   // 清单.txt 同步展示最终名（必要时附「原名」）。
   function makeZipNamer() {
     var used = {};
     return function (base) {
       if (!used[base]) { used[base] = true; return base; }
       var dot = base.lastIndexOf(".");
       var stem = dot > 0 ? base.slice(0, dot) : base;
       var ext = dot > 0 ? base.slice(dot) : "";
       var n = 2, cand;
       do { cand = stem + "_" + n + ext; n++; } while (used[cand]);
       used[cand] = true;
       return cand;
     };
   }
   function zipBaseName(it) {
     var base = plat === "poly"
       ? catFolder(it) + "/" + safeName(it.title || "保利项目") + ".html"
       : catFolder(it) + "/" + pdfFileName(it);
     return capZipPath(base, MAX_ZIP_NAME_BYTES);
   }
   function downloadZip() {
     var ids = Object.keys(state.picked);
     if (!ids.length) return;
     var picked = state.items.filter(function (it) { return state.picked[it.id] && (plat === "poly" || it.has_pdf); });
     var noPdf = plat === "poly" ? 0 : ids.length - picked.length;
     // 先按列表顺序为每个入选项分配唯一 zip 路径，保证 out.push / 直下兜底 / 清单三者同名一致
     var zipNamer = makeZipNamer();
     picked.forEach(function (it) { it.__zipName = zipNamer(zipBaseName(it)); });
    if (!picked.length) {
      $("zip-progress").textContent = plat === "poly" ? "没有可打包的项目" : "选中项都没有 PDF 附件";
      return;
    }
    var btn = $("btn-zip");
    btn.disabled = true;
    var out = [], okItems = [], failedItems = [], i = 0, direct = 0, done = 0, active = 0;
    var CONCURRENT = 4; // 并发取回：单项慢/卡不阻塞整批（同事端弱网或插件干扰时整批耗时约降为 1/4）
    picked.forEach(function (it, idx) { it.__order = idx; });
    function failedText() {
      if (!failedItems.length) return "";
      return "（失败 " + failedItems.length + " 份：" + failedItems.slice(0, 3).join("、") +
        (failedItems.length > 3 ? " 等" : "") + "）";
    }
    function finish() {
      okItems.sort(function (a, b) { return a.__order - b.__order; });
      if (!out.length) {
        $("zip-progress").textContent = "打包失败：0 份成功" +
          (direct ? "（已为 " + direct + " 份触发浏览器直接下载，请查看下载面板）" : (failedText() || "请检查网络后重试"));
        btn.disabled = false;
        return;
      }
      $("zip-progress").textContent = "正在生成压缩包…";
      out.push({ name: "清单.txt", data: new TextEncoder().encode(buildManifestTxt(okItems)) });
      var blob = buildZip(out);
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = (plat === "poly" ? "保利集团招标_" : "中央政采网_电子询价_") + new Date().toISOString().slice(0, 10) +
        (plat === "poly" ? "_项目附件.zip" : "_询价通知书PDF.zip");
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      $("zip-progress").textContent = "完成：" + okItems.length + " 个项目已打包" +
        (direct ? "；另有 " + direct + " 份经浏览器直接下载（见下载面板，不在压缩包里）" : "") +
        (failedItems.length ? "；" + failedText() + "，保持勾选点一次打包即可单独重试" : "") +
        (noPdf ? "（另有 " + noPdf + " 项无 PDF）" : "");
      btn.disabled = false;
    }
    function prog() {
      $("zip-progress").textContent = "取回中 " + done + "/" + picked.length +
        "（并发 " + active + "）" + failedText();
    }
    function runOne(it, cb) {
      if (plat === "poly") {
        getJSON("data/poly/detail/" + it.id + ".json").then(function (d) {
          out.push({ name: it.__zipName, data: new TextEncoder().encode(polyProjectHtml(d)) });
          okItems.push(it); cb();
        }).catch(function () { failedItems.push((it.title || "").slice(0, 16)); cb(); });
        return;
      }
      var pdfUrl = it.pdf_path || "pdf/zycg/" + it.id + ".pdf";
      // 三通道兜底 fetch→XHR→fetch重试（兼容 patch 了 fetch 的扩展/安全软件）；
      // 全失败则触发浏览器原生直接下载（独立于页面 JS 的下载通道），该份计入 direct 不进压缩包
      fetchPdfFetch(pdfUrl, 15000)
        .catch(function () { return fetchPdfXhr(pdfUrl, 15000); })
        .catch(function () { return fetchPdfFetch(pdfUrl, 20000); })
        .then(function (buf) {
          out.push({ name: it.__zipName, data: new Uint8Array(buf) });
          okItems.push(it); cb();
        })
        .catch(function () {
          try {
            var a2 = document.createElement("a");
            a2.href = pdfUrl; a2.download = it.__zipName.split("/").pop();
            document.body.appendChild(a2); a2.click(); a2.remove();
            direct++;
          } catch (e2) {
            failedItems.push((it.title || "").slice(0, 16));
          }
          cb();
        });
    }
    function pump() {
      if (active === 0 && done >= picked.length) { finish(); return; }
      while (active < CONCURRENT && i < picked.length) {
        (function (it) {
          active++;
          runOne(it, function () { active--; done++; prog(); pump(); });
        })(picked[i++]);
      }
    }
    pump();
  }

  // ---------- 选型助手 ----------
  var PICK_IT_CATS = ["台式机", "笔记本", "服务器", "存储", "网络", "网络安全", "打印机", "视频会议"];
  var PICK_CPU = [
    { fam: "海光", re: /海光|Hygon|C86/i },
    { fam: "兆芯", re: /兆芯|KX-?U?-?\d{3,5}|ZX-E/i },
    { fam: "飞腾", re: /飞腾|Phytium|S2500|D3000|D2000|3A6000|E2000/i },
    { fam: "鲲鹏", re: /鲲鹏|Kunpeng|KP9[23]0/i },
    { fam: "龙芯", re: /龙芯|Loongson|3A5000|3C5000|3B5000/i }
  ];
  var PICK_CPU_MODELS = [/C86-?\d{1,2}[A-Z]?/i, /KX-?U?-?\d{3,5}A?/i, /\bD[23]000\b/, /\b3A\d{4}\b/, /\bS2500\b/, /\bE2000\b/, /KP9[23]0/];
  // 顺序敏感：先具体后宽泛（视频会议终端→视频会议，不能被 终端→台式机 抢走）
  var PICK_CAT_RULES = [
    ["商显", /触控一体机|会议平板|商显|广告机|数字标牌|会议一体机|教学一体机|会议电视/],
    ["视频会议", /视频会议|会控|MCU|视频终端|视频矩阵/],
    ["笔记本", /笔记本|便携式计算机|便携机|移动工作站|笔电/],
    ["打印机", /打印|复印|扫描|传真|墨盒|硒鼓/],
    ["存储", /存储|磁盘阵列|硬盘阵列|NAS|备份/],
    ["服务器", /服务器|小型机|GPU|超融合/],
    ["网络安全", /防火墙|网闸|入侵|态势感知|漏洞|审计|堡垒机|等保|WAF|安全运营|安全管理/],
    ["网络", /交换机|路由器|网关|无线|光模块/],
    ["台式机", /台式|微型计算机|一体机|工作站|终端|开天|擎云|桌面/]
  ];
  var PICK_BRANDS = ["华为", "联想", "清华同方", "同方", "软通华方", "紫光", "UNIS", "新华三", "H3C",
    "浪潮", "inspur", "戴尔", "DELL", "惠普", "HP", "中兴", "ZTE", "长城", "曙光", "天融信",
    "奇安信", "网神", "山石", "绿盟", "深信服", "锐捷", "迈普", "华鲲振宇", "神舟", "宏碁", "启明星辰"];
  var PICK_KEYWORDS = ["交换机", "防火墙", "路由器", "磁盘阵列", "分布式", "机架式", "塔式", "瘦客户机",
    "无线", "光模块", "备份", "NAS", "云桌面", "桌面云", "等保", "堡垒机", "态势感知", "负载均衡",
    "入侵", "审计", "网关", "视频会议", "终端", "独显", "集显", "固态", "机械硬盘"];

  function ensureProducts() {
    if (picker.products) return Promise.resolve();
    return getJSON("data/products.json").then(function (d) {
      picker.products = d.products || [];
      picker.meta = d;
    });
  }
  function ensureModelSpecs() {
    if (picker.modelSpecs) return Promise.resolve();
    return getJSON("data/model_specs.json").then(function (d) {
      picker.modelSpecs = d.models || {};
      picker.specMeta = d || {};
    }).catch(function () { picker.modelSpecs = {}; picker.specMeta = {}; });
  }

  function parseReq(text) {
    var t = String(text || "");
    var tl = t.toLowerCase();
    var req = { cats: [], brands: [], cpuFams: [], cpuModels: [], mem: "", disks: [],
                qty: null, budget: null, xinchuang: false, keywords: [], raw: t,
                anchors: [], fpModels: [] };
    for (var i = 0; i < PICK_CAT_RULES.length && req.cats.length < 3; i++) {
      if (PICK_CAT_RULES[i][1].test(t)) req.cats.push(PICK_CAT_RULES[i][0]);
    }
    PICK_BRANDS.forEach(function (b) {
      if (tl.indexOf(b.toLowerCase()) >= 0) req.brands.push(b);
    });
    PICK_CPU.forEach(function (c) {
      if (c.re.test(t)) req.cpuFams.push(c.fam);
    });
    PICK_CPU_MODELS.forEach(function (re) {
      var m = t.match(re);
      if (m && req.cpuModels.indexOf(m[0]) < 0) req.cpuModels.push(m[0]);
    });
    var mem = t.match(/(\d{1,3})\s*G(?:B)?\s*内存/) || t.match(/内存\s*[:：]?\s*(\d{1,3})\s*G/);
    if (mem) req.mem = mem[1];
    var dm;
    var reTok = /(\d{1,4})\s*(TB|GB|G|T)\b/g;
    while ((dm = reTok.exec(t)) !== null) {
      var tok = dm[1] + dm[2];
      if (req.mem && tok === req.mem + "G") continue;
      // 4G/8G 之类通常是独显/无线带宽，不是磁盘
      if (dm[2] !== "T" && dm[2] !== "TB" && parseInt(dm[1], 10) < 16) continue;
      if (req.disks.indexOf(tok) < 0) req.disks.push(tok);
    }
    // “16个千兆电口”是端口规格，不是采购数量；“个”后接端口类词时不得当数量。
    var q = t.match(/数量\s*[:：]?\s*(\d{1,5})/) || t.match(/(\d{1,5})\s*(?:台|套|条|块)/) ||
            t.match(/(\d{1,5})\s*个(?!\s*(?:千兆|百兆|GE|电口|光口|端口|Combo|万兆|SFP))/i);
    if (q) req.qty = parseInt(q[1], 10);
    var bs = t.split(/预算|限价|控制价|最高限价/);
    if (bs.length > 1) {
      var seg = bs.slice(1).join(" ");
      var wm = seg.match(/([\d.]+)\s*万/);
      var ym = seg.match(/([\d][\d,]*)\s*元/);
      if (wm) req.budget = Math.round(parseFloat(wm[1]) * 10000);
      else if (ym) req.budget = parseInt(ym[1].replace(/,/g, ""), 10);
    }
    if (/信创|国产化|自主可控|国产处理器|国产CPU|国产芯片/.test(t)) req.xinchuang = true;
    PICK_KEYWORDS.forEach(function (k) {
      if (tl.indexOf(k.toLowerCase()) >= 0 && req.keywords.indexOf(k) < 0) req.keywords.push(k);
    });
    // 参数溯源（交接包方法论核心）：私有术语锁定源头厂商、端口组合指纹锁定型号。
    // 只作线索提示，不直接判满足。
    var meta = picker.specMeta || {};
    (meta.sourcing_anchors || []).forEach(function (a) {
      var hit = (a.terms || []).filter(function (w) { return t.indexOf(w) >= 0 || tl.indexOf(String(w).toLowerCase()) >= 0; });
      if (hit.length) {
        req.anchors.push({ brand: a.brand, terms: hit, note: a.note || "" });
        if (a.brand && req.brands.indexOf(a.brand) < 0) req.brands.push(a.brand);
      }
    });
    // 端口清单归一为指纹串：招标写法五花八门（16个千兆电口 / 16GE电 / 10/100/1000M×16），
    // 不先归一，指纹永远命中不了。
    var sig = " " + t + " ";
    var gm = t.match(/(\d{1,3})\s*个?\s*(?:10\/100\/1000M?|千兆|GE)[^，。；、]{0,6}电口/i) ||
             t.match(/(\d{1,3})\s*个?\s*(?:GE|千兆)\s*(?:以太网)?电口/i);
    if (gm) sig += gm[1] + "GE ";
    var um = t.match(/(\d{1,2})\s*个?\s*(?:1G\/10G|10G|万兆)[^，。；、]{0,8}(?:SFP\+?|光口)/i) ||
             t.match(/(?:1G\/10G|10G|万兆)[^，。；、]{0,8}(?:SFP\+?|光口)\s*(?:≥|不少于|不低于)?\s*(\d{1,2})\s*个?/i);
    if (um) sig += um[1] + "万兆 ";
    var bm = t.match(/(\d{1,2})\s*(?:个|对|组)?\s*(?:千兆|百兆|GE)?\s*Combo/i);
    if (bm) sig += bm[1] + "Combo ";
    // 吞吐两种语序都要归一：“8G吞吐” 与 “吞吐量≥8Gbps”
    var tm = t.match(/(\d{1,3}(?:\.\d+)?)\s*G(?:bps)?\s*(?:防火墙)?吞吐/i) ||
             t.match(/吞吐[^\d]{0,8}(\d{1,3}(?:\.\d+)?)\s*G(?:bps)?/i);
    if (tm) sig += tm[1] + "G ";
    (req.cats || []).forEach(function (c) { sig += c + " "; });
    (meta.port_fingerprints || []).forEach(function (f) {
      var miss = (f.all || []).filter(function (w) {
        return sig.indexOf(w) < 0 && t.indexOf(w) < 0 && tl.indexOf(String(w).toLowerCase()) < 0;
      });
      if (!miss.length && f.model && req.fpModels.indexOf(f.model) < 0) req.fpModels.push(f.model);
    });
    // 知识库直接召回：网卡、控制器这类品类没有端口指纹，也常不在成交机型库里，
    // 只能按需求里的硬特征（型号级 ASCII 关键词）与已核实规格做重合召回。
    var hardToks = [];
    (t.match(/[A-Za-z][A-Za-z0-9+\-\.]{2,}/g) || []).forEach(function (x) {
      if (hardToks.indexOf(x.toLowerCase()) < 0) hardToks.push(x.toLowerCase());
    });
    if (hardToks.length >= 3) {
      var specs = picker.modelSpecs || {};
      Object.keys(specs).forEach(function (key) {
        if (req.fpModels.indexOf(key) >= 0) return;
        var v = specs[key] || {};
        // 带官方否定依据的型号属“明确排除项”，其排除描述里也含需求关键词，
        // 按词重合会把排除项当候选推出去，必须排除在召回之外。
        if ((v.negative_facts || []).length) return;
        var blob = String([v.brand, v.model, (v.facts || []).join(" "),
          v.source_note || ""].join(" ")).toLowerCase();
        var hits = hardToks.filter(function (x) { return blob.indexOf(x) >= 0; });
        if (hits.length >= 3) {
          req.fpModels.push(key);
          req.kbHits = req.kbHits || [];
          req.kbHits.push({ model: key, terms: hits });
        }
      });
    }
    return req;
  }

  function normModel(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function canonicalBrand(s) {
    s = String(s || "").toLowerCase();
    if (/h3c|华三|新华三/.test(s)) return "H3C";
    if (/华为|huawei/.test(s)) return "华为";
    if (/锐捷|ruijie/.test(s)) return "锐捷";
    if (/中兴|zte/.test(s)) return "中兴";
    if (/迈普|maipu/.test(s)) return "迈普";
    return String(s || "").trim();
  }
  function brandOfModel(model, fallback) {
    var m = String(model || "").toUpperCase();
    if (/^S57|^CE|^AR\d|^USG/.test(m)) return "华为";
    if (/^S51|^S55|^MSR|^LS-/.test(m)) return "H3C";
    if (/^RG-/.test(m)) return "锐捷";
    return canonicalBrand(fallback || "");
  }
  function splitModels(s) {
    var out = [];
    String(s || "").split(/[,，;；、\n]+/).forEach(function (x) {
      x = x.trim().replace(/^型号[:：]?\s*/, "");
      if (x && out.indexOf(x) < 0) out.push(x);
    });
    return out;
  }
  function techProfile(text) {
    var t = String(text || ""), out = [];
    function add(key, label, hard, extra) {
      if (out.some(function (x) { return x.key === key; })) return;
      var item = { key: key, label: label, hard: !!hard };
      if (extra) Object.keys(extra).forEach(function (k) { item[k] = extra[k]; });
      out.push(item);
    }
    var m;
    m = t.match(/(?:背板带宽|交换容量)[^\d]{0,8}(?:≥|不低于)?\s*([\d.]+)\s*(Tbps|Gbps)/i); if (m) add("backplane", "背板带宽≥" + m[1] + m[2], true);
    m = t.match(/包转发率[^\d]{0,8}(?:≥|不低于)?\s*(?:最高)?\s*([\d.]+)\s*Mpps/i); if (m) add("forward", "包转发率≥" + m[1] + "Mpps", true);
    m = t.match(/MAC地址表[^\d]{0,8}(?:≥|不低于)?\s*([\d.]+)\s*K/i); if (m) add("mac", "MAC表≥" + m[1] + "K", true);
    m = t.match(/(?:≥|不少于|至少)?\s*(\d{1,3})\s*个?\s*(?:10\/100\/1000M|千兆|GE)[^，。；]{0,12}(?:电口|以太网)/i);
    if (!m) m = t.match(/(?:≥|不少于|至少)?\s*(\d{1,3})\s*个?[^，。；]{0,8}(?:千兆电口|GE电口)/i);
    if (m) add("ge", "千兆电口≥" + m[1], true);
    m = t.match(/(?:≥|不少于|至少)?\s*(\d{1,2})\s*个?\s*(?:1G\/10G|10G|万兆)[^，。；]{0,15}(?:SFP\+?|光口)/i);
    if (!m) m = t.match(/(?:1G\/10G|10G|万兆)[^，。；]{0,12}(?:SFP\+?|光口)\s*(?:≥|不少于|不低于|至少)\s*(\d{1,2})\s*个?/i);
    if (m) add("uplink", "万兆光口≥" + m[1], true);
    // Combo 口招标里“个”和“对”都这么写（4对Combo＝4个Combo口），只认“个”会整条漏判
    // 数字与指标名之间不允许跨行：否则“…电口 : >16个\n\nCombo接口 : >4个”会把 16 抓给 Combo。
    // 两种语序都要支持：“4个Combo”（值在前）与“Combo接口：4个”（名在前，表格式招标最常见）
    m = t.match(/(\d{1,2})[^\S\n]{0,2}(?:个|对|组)?[^\S\n]{0,2}(?:千兆|百兆|GE)?[^\S\n]{0,2}(?:Combo|复口|光电复用)/i) ||
        t.match(/(?:Combo|复口|光电复用)[^\S\n]{0,4}(?:接口|端口|数)?[^\S\n]{0,3}[：:为是]?[^\S\n]{0,3}(?:≥|≧|>=|>|不低于|不少于|至少)?[^\S\n]{0,2}(\d{1,2})/i);
    if (m) add("combo", "Combo接口≥" + m[1], true, { num: parseInt(m[1], 10) });
    m = t.match(/实配\s*(\d{1,2})\s*个?\s*10G[^，。；]{0,16}(?:光模块|光接口模块)/i);
    if (m) add("optics", "实配10G光模块×" + m[1], true);
    // 中文招标写法两种语序都存在：“吞吐量≥8G” 与 “8G吞吐”，只匹配前者会漏。
    m = t.match(/(?:防火墙吞吐量|整机吞吐量|吞吐量|吞吐)[^\d]{0,8}(?:≥|不低于|不小于)?\s*(\d+(?:\.\d+)?)\s*(Tbps|Gbps|G|万兆)/i) ||
        t.match(/(\d+(?:\.\d+)?)\s*(Tbps|Gbps|G)\s*(?:防火墙)?吞吐/i);
    if (m) add("throughput", "吞吐量≥" + m[1] + m[2], true, { num: parseFloat(m[1]) * (/T/i.test(m[2]) ? 1000 : 1) });
    m = t.match(/(?:机架高度|设备高度|高度|机架规格|机箱尺寸)[^\d]{0,6}(\d{1,2})\s*U(?![A-Za-z])/i) ||
        t.match(/(\d{1,2})\s*U(?=\s*(?:机架|式|型|独立盒式|高度|[，。；,;]|$))(?![A-Za-z])/i);
    if (m) add("rack_units", "机架高度" + m[1] + "U", true, { num: parseInt(m[1], 10) });
    if (/冗余供电|双电源/.test(t)) add("power_redundancy", "冗余供电", true);
    if (/实配\s*(?:≥|不少于|至少)?\s*2\s*个[^，。；]*电源|(?:配置)?\s*2\s*个(?:模块化)?电源(?:模块)?|双电源/.test(t)) add("power_modules", "模块化电源≥2个", true);
    if (/冗余风扇/.test(t)) add("fan", "冗余风扇", true);
    if (/堆叠/.test(t)) { m = t.match(/堆叠[^\d]{0,8}(?:≥|不低于)?\s*(\d+)\s*台/); add("stack", "堆叠" + (m ? "≥" + m[1] + "台" : "支持"), true); }
    if (/IPv6/i.test(t)) add("ipv6", "IPv6", false);
    if (/4K\s*(?:个)?\s*VLAN|4096\s*(?:个)?\s*VLAN/i.test(t)) add("vlan", "4K VLAN", false);
    if (/9216\s*(?:B|字节)/i.test(t)) add("jumbo", "9216B巨帧", false);
    if (/STP|RSTP|MSTP/i.test(t)) add("stp", "STP/RSTP/MSTP", false);
    if (/LACP/i.test(t)) add("lacp", "LACP", false);
    if (/802\.1X/i.test(t)) add("dot1x", "802.1X", false);
    if (/SNMP\s*v?2c|SNMP\s*v?3/i.test(t)) add("snmp", "SNMP v2c/v3", false);
    if (/SSH/i.test(t)) add("ssh", "SSH管理", false);
    return out;
  }

  // 商品属性统一字典：公告原文中的同义表达归一为固定属性编码/名称。
  // 规则无法识别的原文也必须进入 raw.* 待核验项，禁止静默跳过。
  var ATOMIC_ATTRIBUTE_RULES = [
    ["dual_controller", "双主控", /双主控|≥\s*2\s*个主控|不少于\s*2\s*个主控/i],
    ["hot_swap", "热插拔能力", /热插拔/i],
    ["managed_device", "网管功能", /(?:^|[^带外])网管(?:交换机|路由器|功能)?(?:$|[^理口])/i],
    ["ethernet_ports", "以太网电口数量", /电口\s*(?:≥|不少于|不低于|至少)\s*\d+\s*个?|(?:≥|不少于|不低于|至少)\s*\d+\s*个?[^，。；]*电口/i],
    ["optical_module_required", "万兆光模块实配", /(?:配|配置|实配|标配)[^，。；]*万兆(?:多模|单模)?(?:光)?模块|并配万兆模块/i],
    ["controller_count", "主控模块数量", /(?:配置|实配)?\s*\d+\s*个?主控(?:板|模块)?/i],
    ["fan_count", "风扇模块数量", /(?:配置|实配)?\s*\d+\s*个?(?:独立模块化)?风扇(?:框|模块)?/i],
    ["optical_modules", "光模块数量与规格", /(?:配置|实配|提供)[^，。；]*光模块/i],
    ["stack_cable", "堆叠线缆配置", /\d+\s*(?:条|根)[^，。；]*堆叠线缆/i],
    ["high_speed_ports", "高速光接口数量", /(?:10GE|25G|40\/100GE|40GE|100GE)[^，。；]*(?:端口|接口)\s*(?:≥|不少于|不低于|至少)\s*\d+/i],
    ["expansion_slots", "扩展插槽数量", /扩展插槽\s*(?:≥|不少于|不低于|至少)?\s*\d+/i],
    ["airflow", "设备散热风道", /端口侧进风|电源侧出风|散热流向/i],
    ["power_watt", "电源模块功率", /电源模块功率\s*(?:≤|不高于)\s*\d+W/i],
    ["arp_capacity", "ARP表容量", /ARP地址容量/i],
    ["ipv4_route_capacity", "IPv4路由表容量", /IPv4路由表容量/i],
    ["ipv6_route_capacity", "IPv6路由表容量", /IPv6路由表容量/i],
    ["wireless_ac", "融合AC功能", /融合AC/i],
    ["ap_capacity", "AP管理数量", /管理\s*(?:≥|不少于|不低于|至少)?\s*\d+\s*个?AP/i],
    ["firewall_card", "防火墙业务插卡", /防火墙(?:业务)?插卡/i],
    ["m_lag", "M-LAG二层转发", /M-?LAG/i],
    ["gui_management", "图形化统一管理", /图形化界面管理|图形化操作/i],
    ["config_delivery", "一键配置下发", /一键配置下发/i],
    ["version_upgrade", "版本升级", /版本升级/i],
    ["vxlan", "VXLAN隧道", /VXLAN\s*隧道/i],
    ["hardware_warranty", "硬件维保年限", /\d+\s*年硬件维保/i],
    ["fixed_interface", "固定接口形态", /固定接口交换机|固定端口交换机/i],
    ["ac220", "220V交流供电", /220V\s*交流/i],
    ["hot_swap", "接口模块热插拔", /接口模块热插拔|模块热插拔/i],
    ["mac_learning", "MAC地址自动学习", /MAC地址自动学习/i],
    ["mac_aging", "MAC地址老化", /MAC地址[^；。]*老化/i],
    ["source_mac_filter", "源MAC地址过滤", /源MAC地址过滤/i],
    ["acl", "访问控制列表ACL", /(?:支持|具备)?\s*ACL\b/i],
    ["port_mirror", "端口流量镜像", /端口(?:流量)?镜像/i],
    ["bpdu_protect", "BPDU保护", /BPDU保护/i],
    ["root_protect", "根保护", /根保护/i],
    ["loop_protect", "环路保护", /环路保护/i],
    ["tc_bpdu_protect", "TC-BPDU保护", /TC-?BPDU保护/i],
    ["multi_virtual_one", "多虚一虚拟化", /多虚一/i],
    ["hot_patch", "在线热补丁", /热补丁|在线进行补丁升级/i],
    ["user_levels", "用户分级管理", /用户分级管理/i],
    ["encrypted_password", "密文口令保护", /密文口令保护/i],
    ["arp_attack", "ARP攻击保护", /ARP协议?攻击保护/i],
    ["arp_isolation", "ARP攻击端口隔离处理", /未受ARP攻击的端口[^；。]*不受影响/i],
    ["port_security", "端口安全", /端口安全/i],
    ["sticky_mac", "Sticky MAC", /Sticky\s*MAC/i],
    ["mac_limit", "MAC地址学习数量限制", /MAC地址学习数(?:目|量)限制/i],
    ["snmp_source_acl", "SNMP源地址访问限制", /SNMP源地址访问限制/i],
    ["console", "Console管理", /Console口/i],
    ["telnet", "Telnet管理", /Telnet/i],
    ["oob_mgmt", "带外管理口", /带外管理口/i],
    ["mgmt_acl", "管理地址访问控制", /管理地址[^；。]*访问控制/i],
    ["ntp", "NTP时间同步", /NTP协议|\bNTP\b/i],
    ["system_log", "系统日志", /系统日志/i],
    ["operation_log", "用户操作日志", /用户操作日志/i],
    ["syslog", "Syslog日志输出", /syslog/i],
    ["hardware_alarm", "硬件异常告警", /硬件[^；。]*异常[^；。]*告警/i],
    ["temperature_alarm", "温度异常告警", /温度[^；。]*异常[^；。]*告警/i],
    ["power_alarm", "电源异常告警", /电源[^；。]*异常[^；。]*告警/i],
    ["miit_test", "工信部入网检测", /工业和信息化部入网检测|工信部入网检测/i],
    ["telecom_license", "电信设备进网许可", /电信设备进网许可/i],
    ["cybersecurity_law", "符合网络安全法", /网络安全法/i]
  ];
  var PRODUCT_ATTR_ALIASES = {
    "传输速率": "transmission_rate", "背板容量": "backplane", "交换容量": "backplane",
    "包转发速率": "forward", "转发性能": "forward", "功能类别": "function_category",
    "成像原理": "imaging_principle", "最大原稿尺寸": "max_original_size",
    "支持功能": "supported_functions", "单面或自动双面打印": "duplex_print",
    "打印速度": "print_speed", "打印分辨率": "print_resolution", "内存容量": "memory_capacity",
    "端口数量": "port_count", "接口数量": "port_count", "电源数量": "power_modules",
    "主控数量": "controller_count", "风扇数量": "fan_count", "扩展槽数量": "expansion_slots"
  };
  function parseProductAttributes(text) {
    var out = [];
    String(text || "").split(/[,，;；\n]+/).forEach(function (field, i) {
      field = field.trim(); if (!field) return;
      var m = field.match(/^([^:：]+)[:：](.*)$/);
      var name = m ? m[1].trim() : "商品属性";
      var value = m ? m[2].trim() : field;
      var key = PRODUCT_ATTR_ALIASES[name] || ("product_attr." + (i + 1));
      out.push({ key: key, label: name + "：" + value, hard: true, sectionNo: 0,
        section: "商品属性要求", source: field, productAttribute: true });
    });
    return out;
  }
  function fullRequirements(text) {
    var src = String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "");
    var productAttrText = "", otherText = src;
    var pa = src.indexOf("商品属性要求："), ot = src.indexOf("其他技术指标要求：");
    if (pa >= 0) {
      productAttrText = src.slice(pa + "商品属性要求：".length, ot > pa ? ot : src.length).trim();
      otherText = ot > pa ? src.slice(ot + "其他技术指标要求：".length).trim() : "";
    }
    var sections = [], current = null;
    otherText.split(/\n+/).forEach(function (line) {
      line = line.trim(); if (!line) return;
      var m = line.match(/^(\d+)[.、．]\s*([^：:]+?)要求[:：]\s*(.*)$/);
      if (m) {
        current = { no: Number(m[1]), name: m[2].trim() + "要求", body: m[3].trim() };
        sections.push(current);
      } else if (current) current.body += " " + line;
      else { current = { no: sections.length + 1, name: "其他要求", body: line }; sections.push(current); }
    });
    var out = parseProductAttributes(productAttrText);
    var rawSeq = 0, capSeq = 0, quantSeq = 0, understoodFragments = 0;
    var sourceFragments = out.length, coveredFragments = out.length;
    // 无编号、短文本通常是商品属性摘要，逗号/顿号即属性边界；
    // 编号式长公告中的逗号/顿号常用于协议或对象枚举，不能盲拆（如 SNMP V2C、V3；硬件、温度、电源告警）。
    var compactSummary = sections.length === 1 && otherText.length <= 180 && !/^\s*\d+[.、．]/m.test(otherText);
    // 一条长句里常常塞着六七个指标（“吞吐量≥10Gb，支持用户数≥6000，并发连接数≥600000，冗余电源，硬盘≥960G”），
    // 整条送进去只能认出第一个，剩下的既不算命中也不算未归类，覆盖率就是这么丢的。
    // 拆分只认「自己就是一条要求」的片段：带谓语动词，或带数值+单位；
    // 这样 “SNMP V2C、V3”“STP、RSTP、MSTP” 这类枚举值会并回前一条，不会被误拆成独立条款。
    var PRED_RE = /^(?:支持|具备|须|应|需|提供|兼容|具有|要求|采用|内置|实配|可选|通过|接口|端口|内存|硬盘|CPU|处理器|电源|显示|分辨率|亮度|吞吐|并发|新建连接|转发|时延|重量|尺寸|机架|授权|许可|质保|升级|工作温度|存储温度|镜头|投射|光源|色彩)/;
    var QUANT_RE2 = /\d+(?:\.\d+)?\s*(?:GB?|TB?|MB?|Gbps|Mbps|万|亿|个|条|路|口|寸|英寸|U|兆|核|线程|GHz|MHz|W|VA|流明|小时|年|个月|天|%)/i;
    var CAP_RE = /支持|具备|须|应当|应|需|提供|兼容|具有|要求|采用|内置|可选|通过.{0,12}认证|厂商|应答|盖章|检测报告|证书|服务|培训|质保|升级|安装|调试|验收/;
    function splitAtomic(s) {
      var merged = [];
      s.split(/[，,]/).forEach(function (piece) {
        piece = piece.trim();
        if (!piece) return;
        var standalone = PRED_RE.test(piece) || QUANT_RE2.test(piece) || /[≥<=]|不低于|不少于|至少/.test(piece);
        if (merged.length && !standalone) merged[merged.length - 1] += "，" + piece;
        else merged.push(piece);
      });
      return merged;
    }
    // 词典只收录了网络设备的十来个指标，实测「切得更细」并不会多认出任何指标
    // （873 品目上 metric 数一字未变）。真正缺的是通用抽取：任意「属性名 + 数值 + 单位」
    // 都应当成一条量化要求，用规范化属性名做键，日后与卖场商品参数直接对上。
    var GEN_COLON = /^([^：:，,。;；]{2,24})[：:]\s*(≥|≤|>=|<=|不低于|不少于|至少|不大于|不超过|大于|小于|>|<)?\s*(\d[\d.,]*)\s*([^\s\d，,。;；]{0,6})/;
    var GEN_CMP = /^(.{2,20}?)(≥|≤|>=|<=|不低于|不少于|至少|不大于|不超过|大于|小于)\s*(\d[\d.,]*)\s*([^\s\d，,。;；]{0,6})$/;
    // 裸值式：属性名 + 数值 + 单位，无冒号无比较符。单位组必须命中，否则「数量 5000」这类会误抽。
    var GEN_BARE = /^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9]{1,13})\s*()\s*(\d+(?:\.\d+)?)\s*(GB|TB|MB|GHz|MHz|英寸|寸|核|线程|个|路|口|年|个月|W|VA|流明|G|T|片|块|台|元)/;
    function genericAttr(clause) {
      var s = String(clause || "").replace(/^\s*(?:\d+[.、．)]+|[（(]\d+[)）]|第[一二三四五六七八九十]+、)\s*/, "").trim();
      if (!s || s.length > 40) return null;
      // 三种写法都要认：「内存：16GB」「内存≥16GB」「内存 16GB DDR4」。
      // 最后这种裸值式在台式机/笔记本需求里最常见，缺了它整张符合性表会是空的。
      var m = s.match(GEN_COLON) || s.match(GEN_CMP) ||
        (s.length <= 24 ? s.match(GEN_BARE) : null);
      if (!m) return null;
      var name = String(m[1] || "").trim().replace(/\s+/g, "");
      var rawNum = String(m[3] || "").replace(/,/g, "").replace(/\.$/, "");
      var num = parseFloat(rawNum);
      if (name.length < 2 || name.length > 20) return null;
      // 属性名里出现逗号/顿号说明这条压根没切干净；以谓语动词开头的是功能性陈述，
      // 两者都不该被当成「属性名=数值」的量化项，否则会把一句话抽成一条假指标。
      if (/[，,、；;]/.test(name)) return null;
      // “支持用户数≥6000”里属性名其实是“用户数”，剥掉谓语前缀才能和厂商参数对上；
      // 但不能整条拒绝，否则安全设备的“支持XXX数”类指标会全部丢失。
      name = name.replace(/^(支持|具备|提供|采用|通过|具有|须有|要求)+/, "");
      if (name.length < 2) return null;
      if (!isFinite(num) || num <= 0) return null;
      if (/^[A-Za-z]*$/.test(name)) return null;
      var cmp = m[2] || "≥";
      if (cmp === ">" || cmp === ">=") cmp = "≥";
      if (cmp === "<" || cmp === "<=") cmp = "≤";
      return { key: "attr:" + name, label: name + cmp + rawNum + (m[4] || ""),
        num: num, unit: m[4] || "" };
    }
    sections.forEach(function (sec) {
      var parts = sec.body.split(compactSummary ? /[；;。，、]+/ : /[；;。]+/)
        .map(function (x) { return x.trim().replace(/^[,，、]+|[,，、]+$/g, ""); }).filter(Boolean);
      var atomic = [];
      parts.forEach(function (part) {
        // 仅在出现新的独立谓语时再拆，枚举值（STP、RSTP、MSTP）保持同一条。
        splitAtomic(part).forEach(function (x) {
          x = x.trim(); if (x) atomic.push(x);
        });
      });
      atomic.forEach(function (clause) {
        sourceFragments++;
        var star = /★|☆|▲|实质性/.test(clause);
        var matched = {}, hadMatch = false;
        techProfile(clause).forEach(function (x) {
          matched[x.key] = true; hadMatch = true;
          out.push({ key: x.key, label: x.label, hard: true, star: star, num: x.num,
            sectionNo: sec.no, section: sec.name, source: clause });
        });
        ATOMIC_ATTRIBUTE_RULES.forEach(function (r) {
          // 已识别千兆GE端口时，不再重复记录通用“以太网电口数量”；无速率信息时才用通用属性。
          if (r[0] === "ethernet_ports" && matched.ge) return;
          if (!matched[r[0]] && r[2].test(clause)) {
            matched[r[0]] = true; hadMatch = true;
            out.push({ key: r[0], label: r[1], hard: true, star: star,
              sectionNo: sec.no, section: sec.name, source: clause });
          }
        });
        // 三分类：对上指标词典的是 metric；对不上但本身读得懂（功能性/服务/资质要求）
        // 是 capability，应进「需厂商应答」而不是当解析失败；两者都不是才留 raw。
        var gen = Object.keys(matched).length ? null : genericAttr(clause);
        var kind = Object.keys(matched).length ? "metric"
          : (gen ? "quantified"
          : (CAP_RE.test(clause) || QUANT_RE2.test(clause) ? "capability" : "unknown"));
        if (kind === "quantified") {
          quantSeq++;
          out.push({ key: gen.key, label: gen.label, hard: true, star: star, num: gen.num,
            kind: kind, sectionNo: sec.no, section: sec.name, source: clause });
        } else if (kind === "capability") {
          capSeq++;
          out.push({ key: "cap." + capSeq, label: "需厂商应答条款", hard: false, star: star,
            kind: kind, sectionNo: sec.no, section: sec.name, source: clause });
        } else if (kind === "unknown") {
          rawSeq++;
          out.push({ key: "raw." + rawSeq, label: "未能判定条款", hard: false, star: star,
            kind: kind, sectionNo: sec.no, section: sec.name, source: clause });
        }
        if (kind !== "unknown") understoodFragments++;
        if (hadMatch) coveredFragments++;
      });
    });
    // 同一统一属性在多处出现时合并原文证据，不重复计入符合性表。
    var unique = [], byKey = {};
    out.forEach(function (x) {
      if (!x.kind) x.kind = "metric";
      if (!byKey[x.key]) { byKey[x.key] = x; unique.push(x); }
      else if (byKey[x.key].source.indexOf(x.source) < 0) byKey[x.key].source += "；" + x.source;
    });
    function kindCount(k) {
      return unique.filter(function (x) { return x.kind === k; }).length;
    }
    // 覆盖率口径改成「条款有没有被读懂」，不是「有没有硬凑出指标」：
    // 功能性条款正确识别为需厂商应答同样算已理解，只有真读不懂的才计入未归类。
    unique.audit = { fragments: sourceFragments, covered: coveredFragments,
      metrics: kindCount("metric"), quantified: kindCount("quantified"),
      capabilities: kindCount("capability"),
      raw: kindCount("unknown"),
      coverage: sourceFragments ? Math.round(understoodFragments * 10000 / sourceFragments) / 100 : 0 };
    return unique;
  }
  function modelTech(model) {
    var m = String(model || "").toUpperCase(), f = [];
    var p = m.match(/(?:^|[-])(?:S?)(\d{2})(?:GT|T|S).*?(\d{1,2})X/);
    if (!p) p = m.match(/(48)(?:GT|T).*?(4)(?:XS|X)/);
    if (p) { f.push({ key: "ge", label: p[1] + "GE电口（型号推断）" }); f.push({ key: "uplink", label: p[2] + "×10GE（型号推断）" }); }
    else if (/52S/.test(m)) { f.push({ key: "ge", label: "48GE电口（52S系列）" }); f.push({ key: "uplink", label: "4×10GE（52S系列）" }); }
    if (/PWR|POE/.test(m)) f.push({ key: "poe", label: "PoE型号" });
    return f;
  }
  function findProductByModel(model) {
    var n = normModel(model), exact = null;
    (picker.products || []).some(function (p) {
      var pn = normModel(p.model || p.name);
      if (pn === n) { exact = p; return true; }
      return false;
    });
    return exact;
  }
  function enrichReq(req, product) {
    req.explicitModels = splitModels(product && product.models);
    // 结构化解析使用 PDF 原文的版面换行归一副本；“规格/需求”展示始终使用 raw 原文。
    var requirementText = (product && (product.technical_requirements_normalized || product.technical_requirements_full || product.specification)) || "";
    req.tech = fullRequirements(requirementText);
    req.audit = req.tech.audit || { fragments: 0, covered: 0, raw: 0, coverage: 0 };
    if (!req.tech.length) {
      req.tech = techProfile([product && product.specification, product && product.productName].join(" "));
      req.audit = { fragments: req.tech.length, covered: req.tech.length, raw: 0, coverage: req.tech.length ? 100 : 0 };
    }
    req.explicitModels.forEach(function (m, i) {
      var b = brandOfModel(m, req.brands[i] || "");
      if (b && req.brands.indexOf(b) < 0) req.brands.push(b);
    });
    return req;
  }

  function scoreProduct(p, req) {
    var hay = ((p.brand || "") + " " + (p.model || "") + " " + (p.name || "")).toLowerCase();
    var hits = [];
    var score = 0;
    var pn = normModel(p.model || p.name);
    (req.explicitModels || []).forEach(function (m) {
      var rn = normModel(m);
      if (pn === rn) { score += 140; hits.push("采购附件指定型号"); }
      else if (rn && (pn.indexOf(rn) >= 0 || rn.indexOf(pn) >= 0)) { score += 90; hits.push("指定型号同系列"); }
    });
    req.brands.forEach(function (b) {
      if (canonicalBrand(hay) === canonicalBrand(b) || hay.indexOf(String(b).toLowerCase()) >= 0) {
        score += 30; hits.push("品牌倾向·" + canonicalBrand(b));
      }
    });
    PICK_CPU.forEach(function (c) {
      if (req.cpuFams.indexOf(c.fam) >= 0 && c.re.test(hay)) { score += 40; hits.push("CPU·" + c.fam); }
    });
    req.cpuModels.forEach(function (m) {
      if (hay.indexOf(m.toLowerCase()) >= 0) { score += 25; hits.push(m); }
    });
    if (req.mem && hay.indexOf(req.mem + "g") >= 0) { score += 10; hits.push(req.mem + "G内存"); }
    var hitD = req.disks.filter(function (d) { return hay.indexOf(d.toLowerCase()) >= 0; });
    if (hitD.length) { score += 5; hits.push(hitD.join("/")); }
    if (req.xinchuang && /海光|兆芯|飞腾|鲲鹏|龙芯|麒麟|统信|C86|KX-|D3000|3A6000|S2500/i.test(hay)) {
      score += 10; hits.push("信创国产");
    }
    var kwHit = 0;
    req.keywords.forEach(function (k) {
      if (kwHit < 3 && hay.indexOf(k.toLowerCase()) >= 0) { kwHit++; score += 6; hits.push(k); }
    });
    var mt = modelTech(p.model || p.name);
    (req.tech || []).forEach(function (need) {
      var got = mt.filter(function (x) { return x.key === need.key; })[0];
      if (got) { score += need.hard ? 18 : 8; hits.push(got.label); }
    });
    score += Math.min(p.deals || 0, 5) * 2;
    return { score: score, hits: hits };
  }

  function pickPool(req) {
    var pool = picker.products.filter(function (p) { return p.price_med != null; });
    if (req.cats.length) {
      pool = pool.filter(function (p) { return req.cats.indexOf(p.category) >= 0; });
    } else {
      pool = pool.filter(function (p) { return PICK_IT_CATS.indexOf(p.category) >= 0; });
    }
    return pool;
  }

  function reqChipsHtml(req) {
    var chips = [];
    req.cats.forEach(function (c) { chips.push('<span class="chip">' + esc(c) + "</span>"); });
    req.brands.forEach(function (b) { chips.push('<span class="chip">' + esc(b) + "</span>"); });
    req.cpuFams.forEach(function (c) { chips.push('<span class="chip">CPU·' + esc(c) + "</span>"); });
    req.cpuModels.forEach(function (m) { chips.push('<span class="chip soft">' + esc(m) + "</span>"); });
    if (req.mem) chips.push('<span class="chip soft">' + esc(req.mem) + "G内存</span>");
    req.disks.forEach(function (d) { chips.push('<span class="chip soft">' + esc(d) + "</span>"); });
    if (req.qty) chips.push('<span class="chip soft">数量 ' + req.qty + "</span>");
    if (req.budget) chips.push('<span class="chip soft">预算 ' + money(req.budget) + " 元</span>");
    if (req.xinchuang) chips.push('<span class="chip">信创</span>');
    req.keywords.forEach(function (k) { chips.push('<span class="chip soft">' + esc(k) + "</span>"); });
    if (!chips.length) chips.push('<span class="muted">未识别到结构化需求，仅按品类匹配</span>');
    return chips.join("");
  }

  function mallNoticeUrl(id) {
    return "https://mkt.zycg.gov.cn/mall-view/information/detail?noticeId=" + encodeURIComponent(id);
  }
  function originalNoticeLink(id, label) {
    return '<button type="button" class="original-notice-link" data-notice-id="' + esc(id) + '">' + esc(label) + "</button>";
  }
  // 央采 WAF 拦截带外部 Referer 的跨站访问（直接跳转官网会 403），
  // 所以成交公告正文在服务端缓存进 data/mall_notices.json，站内弹层展示；
  // 官网链接只作兜底，且用 rel=noreferrer 去掉 Referer 再打开。
  function ensureMallNotices() {
    if (picker.notices) return Promise.resolve();
    return getJSON("data/mall_notices.json").then(function (d) {
      picker.notices = d.notices || {};
    }).catch(function () {
      picker.notices = {};
    });
  }
  function openMallNotice(id) {
    ensureMallNotices().then(function () {
      var d = (picker.notices || {})[String(id)];
      if (!d) {
        openOfficialNoReferrer(mallNoticeUrl(id));
        return;
      }
      $("d-body").innerHTML = detailMallNotice(d);
      $("overlay").classList.add("show");
      document.body.style.overflow = "hidden";
    });
  }
  function openOfficialNoReferrer(url) {
    var a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.referrerPolicy = "no-referrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function detailMallNotice(d) {
    var body = (d.content || "").replace(/<script[\s\S]*?<\/script>/gi, "");
    // 原公告正文里带相对链接（如 /mall-view/...），统一补全到央采官网域名并加 noreferrer，
    // 避免在本站 404 或被 WAF 按外部 Referer 拦 403
    body = body.replace(/<a\s+([^>]*)>/gi, function (m, attrs) {
      var hm = attrs.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (!hm) return m;
      var href = hm[1] != null ? hm[1] : hm[2];
      if (/^(?:#|mailto:|javascript:)/i.test(href)) return m;
      var abs;
      if (/^https?:\/\//i.test(href)) abs = href;
      else if (/^\/\//.test(href)) abs = "https:" + href;
      else if (/^\//.test(href)) abs = "https://mkt.zycg.gov.cn" + href;
      else abs = "https://mkt.zycg.gov.cn/" + href;
      var newAttrs = attrs
        .replace(/href\s*=\s*(?:"[^"]*"|'[^']*')/i, 'href="' + abs + '"')
        .replace(/\s*target\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
        .replace(/\s*rel\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
      return '<a ' + newAttrs + ' target="_blank" rel="noopener noreferrer">';
    });
    if (!body) body = '<div class="empty">该公告正文暂缺（缓存里没有这条 id），请用下方按钮到官网查看</div>';
    return '<div class="d-title">' + esc(d.title || "成交公告") + "</div>" +
      '<div class="d-meta">' +
        metaIt("公告编号", esc(d.code || "—")) +
        metaIt("发布时间", esc(d.date || "—")) +
        metaIt("数据来源", "央采电子卖场 · 成交公告（站内缓存正文）") +
      "</div>" +
      '<div class="d-sec">公告正文</div>' +
      '<div class="notice-body">' + body + "</div>" +
      (d.official ? '<div class="d-actions">' +
        '<a class="btn ghost" href="' + esc(d.official) + '" target="_blank" rel="noopener noreferrer">在央采官网打开（若被网站拦截属对方风控）</a>' +
      "</div>" : "");
  }
  function bindOriginalNoticeLinks(root) {
    (root || document).querySelectorAll(".original-notice-link").forEach(function (b) {
      b.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      b.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation();
        openMallNotice(b.dataset.noticeId);
      });
    });
  }

  function pickCardHtml(x, unitBudget, extraHtml) {
    var p = x.p;
    var cls = x.s.score >= 60 ? "hit-good" : (x.s.score >= 30 ? "hit-mid" : "hit-low");
    var price = p.price_med == null ? '<span class="muted">暂无历史成交价</span>' : ((p.price_min === p.price_max)
      ? '<b>' + money(p.price_min) + "</b> 元"
      : money(p.price_min) + " ~ " + money(p.price_max) + ' 元（中位 <b>' + money(p.price_med) + "</b>）");
    var budgetTag = "";
    if (unitBudget && p.price_med != null) {
      if (p.price_max <= unitBudget) budgetTag = ' <span class="budget-ok">✓ 预算内</span>';
      else if (p.price_min <= unitBudget) budgetTag = ' <span class="budget-warn">~ 部分档位在预算内</span>';
      else budgetTag = ' <span class="budget-bad">! 超预算（最低 ' + money(p.price_min) + " 元）</span>";
    }
    var src = (p.notice_ids && p.notice_ids.length)
      ? " · " + originalNoticeLink(p.notice_ids[0], "查看原始成交公告") : "";
    return '<div class="pick-card ' + cls + '">' +
      '<div class="pc-head"><span class="pc-name">' + esc(p.model || p.name) + "</span>" +
      (p.model && p.name && p.name !== p.model ? '<span class="model-origin">' + esc(p.name) + "</span>" : "") +
      '<span class="tag cat">' + esc(p.category) + "</span>" +
      (p.brand ? '<span class="tag">' + esc(p.brand) + "</span>" : "") +
      (p.deals ? '<span class="badge on">成交 ' + p.deals + " 次</span>" : '<span class="badge off">待核价</span>') + "</div>" +
      '<div class="pc-price">成交单价：' + price + budgetTag + "</div>" +
      (x.s.hits.length ? '<div class="pc-hits">' +
        x.s.hits.map(function (h) { return '<span class="chip">' + esc(h) + "</span>"; }).join("") + "</div>" : "") +
      '<div class="pc-meta">最近成交 ' + (p.last_date || "-") +
       (p.suppliers && p.suppliers.length
        ? " · 供应商：" + esc(p.suppliers[0]) + (p.suppliers.length > 1 ? " 等 " + p.suppliers.length + " 家" : "") : "") +
      src + "</div>" + (extraHtml || "") + "</div>";
  }

  // topN：降级推荐（覆盖率<100%）时限制在 5-10 款；withCompliance：每款附逐项符合性表（未归类条款标注待核验）
  function zeroMatchHtml(req, pool) {
    var tech = req.tech || [];
    var aud = req.audit || {};
    function pick(kindName, prefix) {
      return tech.filter(function (x) {
        return x.kind ? x.kind === kindName : String(x.key || "").indexOf(prefix) === 0;
      });
    }
    var clauses = tech.filter(function (x) {
      return x.kind ? (x.kind === "metric" || x.kind === "quantified")
        : String(x.key || "").indexOf("raw.") !== 0 && String(x.key || "").indexOf("cap.") !== 0;
    });
    var caps = pick("capability", "cap.");
    var rawN = typeof aud.raw === "number" ? aud.raw : pick("unknown", "raw.").length;
    var out = ['<div>候选池 ' + pool.length +
      " 个机型中没有一个通过技术参数匹配。本工具不再退回「成交最多」清单——" +
      "成交热度与条款符合性无关，列出来只会被误当成报价依据。</div>"];
    if (clauses.length) {
      var shown = clauses.slice(0, 12).map(function (x) { return esc(x.label || x.key); }).join("、");
      out.push("<div>本次解析出 <b>" + clauses.length + "</b> 条可比对指标" +
        (caps.length ? "、<b>" + caps.length + "</b> 条需厂商应答的功能性条款" : "") +
        (rawN ? "、<b>" + rawN + "</b> 条未能判定" : "") +
        (typeof aud.coverage === "number" ? "，条款理解率 " + aud.coverage + "%" : "") +
        "。指标清单：" + shown + (clauses.length > 12 ? " 等" : "") + "</div>");
      out.push("<div>若上述指标确实与在售机型不符，说明该品类要走定制或换品牌；" +
        "若机型库里根本没有这个品类，那是库内无货，不是解析失误。</div>");
    } else if (caps.length) {
      out.push("<div>本公告 " + caps.length + " 条要求全部是功能性、服务性或资质描述，" +
        "没有任何可比对的量化指标。这类参数通常用来锁定品牌，正确做法是要求厂商逐条书面应答并盖章，" +
        "而不是按参数凑一台机型出来。</div>");
    } else if (rawN) {
      out.push("<div>" + rawN + " 条原文全部未能归类，没有可量化比对的条款。" +
        "这类需求以功能性描述为主，本站指标库无法可靠判定，请交人工或 AI 逐条核对。</div>");
    } else {
      out.push("<div>这段文本里没有解析出可比对的技术参数（端口、性能、尺寸等量化项）。" +
        "请确认粘贴的是技术要求正文，或改用「央采项目」直接读公告附件。</div>");
    }
    return '<div class="star-risk"><b>零命中 · 不输出机型建议</b>' + out.join("") + "</div>";
  }
  function pickResultsHtml(req, pool, unitBudget, topN, withCompliance) {
    // 溯源提示与指纹命中型号先算：成交机型库为空时也要出验收卡，否则“参数指纹→源头型号”在页面上会断掉
    var trace = "";
    if (req.anchors && req.anchors.length) {
      trace += '<div class="spec-caveat"><b>参数溯源线索（仅用于定位源头厂商，不作为满足依据）</b>' +
        req.anchors.map(function (a) {
          return "<div>· " + esc(a.terms.join("、")) + " → " + esc(a.brand) +
            (a.note ? "：" + esc(a.note) : "") + "</div>";
        }).join("") + "</div>";
    }
    var fpCards = "";
    if (req.fpModels && req.fpModels.length) {
      var kbBy = {};
      (req.kbHits || []).forEach(function (h) { kbBy[h.model] = h.terms; });
      trace += '<div class="spec-caveat"><b>参数指纹命中型号</b>' + req.fpModels.map(function (x) {
        return "<div>· " + esc(x) + (kbBy[x] ? "（知识库硬特征命中：" + esc(kbBy[x].join("、")) + "）" : "（端口组合指纹）") + "</div>";
      }).join("") + "</div>";
      fpCards = req.fpModels.map(function (x) { return explicitModelCard(x, req, unitBudget); }).join("");
    }
    if (!pool.length) {
      return trace + fpCards + (fpCards ? '<div class="pick-group">机型库成交记录参考</div>' : "") +
        '<div class="pick-empty">机型库中没有对应品类的成交记录，试试放宽品类或关键词</div>';
    }
    var scored = pool.map(function (p) { return { p: p, s: scoreProduct(p, req) }; })
      .filter(function (x) { return x.s.score >= 20; })
      .sort(function (a, b) { return b.s.score - a.s.score || b.p.deals - a.p.deals; })
      .slice(0, topN || 20);
    // 零命中不再回落成「品类成交最多的 10 台」：成交热度与技术条款无关，
    // 一旦列出来就会被当成报价依据抄走，所以直接不出机型，只交代本次解析到了什么。
    if (!scored.length) return trace + fpCards + zeroMatchHtml(req, pool);
    return trace + fpCards +
      '<div class="pick-group">命中 ' + scored.length + " 个机型（候选池 " + pool.length + " 个，按匹配度排序）</div>" +
      scored.map(function (x) {
        var mdl = x.p.model || x.p.name;
        var extra = withCompliance
          ? complianceHtml(complianceOf(req, mdl, lookupSpec(x.p.model || mdl)))
          : "";
        return pickCardHtml(x, unitBudget, extra);
      }).join("");
  }

  function loadPickerStatus() {
    ensureProducts().then(function () {
      var m = picker.meta || {};
      var priced = picker.products.filter(function (p) { return p.price_med != null; }).length;
      $("st-total").textContent = picker.products.length;
      $("st-active").textContent = priced;
      $("st-latest").textContent = String(m.updated_at || "-").slice(5, 10);
      $("upd-time").textContent = "数据快照：" + (m.updated_at || "-");
      $("foot-note").textContent = "数据来源：中央政府采购网电子卖场 · 成交公告机型库（" +
        (m.deal_rows || 0) + " 条成交明细聚合）· 快照 " + (m.updated_at || "-");
      initBrowseFilters();
    }).catch(function () {
      $("foot-note").textContent = "机型库加载失败：data/products.json 不存在";
    });
  }

  // ---------- 需求文件解析：Word / Excel / PDF / 图片，全部在本机完成，文件不上传 ----------
  // 站点是纯静态无后端，所以只能靠浏览器解析：docx/xlsx 用已加载的 JSZip 直接解 OOXML，
  // PDF 与 OCR 体积大（320KB / 5MB），必须等用户真的上传时才懒加载，避免拖慢首屏。
  var PICK_MAX_MB = 25;
  function pickSay(msg, cls) {
    var el = $("pick-file-status");
    if (!el) return;
    el.className = "pick-file-status" + (cls ? " " + cls : "");
    el.textContent = msg;
  }
  function loadScriptOnce(src) {
    return new Promise(function (res, rej) {
      var hit = document.querySelector('script[data-src="' + src + '"]');
      if (hit && hit.getAttribute("data-ok") === "1") { res(); return; }
      var s = document.createElement("script");
      s.src = src; s.async = true; s.setAttribute("data-src", src);
      s.onload = function () { s.setAttribute("data-ok", "1"); res(); };
      s.onerror = function () { rej(new Error("组件加载失败：" + src)); };
      document.head.appendChild(s);
    });
  }
  function safeChr(c) {
    if (!isFinite(c) || c < 0 || c > 0x10ffff) return "";
    try {
      return String.fromCodePoint ? String.fromCodePoint(c) : String.fromCharCode(c);
    } catch (e) { return ""; }
  }
  function xmlUnesc(s) {
    return String(s).replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { return safeChr(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (m, d) { return safeChr(parseInt(d, 10)); })
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
      .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  function parseDocx(buf) {
    if (typeof JSZip === "undefined") return Promise.reject(new Error("解析组件未加载"));
    return JSZip.loadAsync(buf).then(function (zip) {
      var f = zip.file("word/document.xml");
      if (!f) throw new Error("不是有效的 Word 文档（缺 word/document.xml）；旧版 .doc 请另存为 .docx");
      return f.async("string");
    }).then(function (xml) {
      var s = xml
        .replace(/<w:delText\b[\s\S]*?<\/w:delText>/g, "")
        .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/g, "")
        .replace(/<w:tab\b[^>]*\/?>/g, "\t")
        .replace(/<w:br\b[^>]*\/?>/g, "\n")
        .replace(/<\/w:tc>/g, "")     // 单元格边界
        .replace(/<\/w:tr>/g, "")     // 行边界（单元格内也有段落，必须与单元格边界区分）
        .replace(/<\/w:t(bl|able)>/g, "")
        .replace(/<\/w:p>/g, "")        // 段落边界
        .replace(/<[^>]+>/g, "");
      // 单元格内自带段落结束，先让单元格边界吃掉它，否则参数表会串成 A\n|B\n|
      s = xmlUnesc(s).replace(//g, " | ").replace(//g, "\n").replace(//g, "\n");
      // 没有段落的单元格会把边界标记留成裸控制字符，兜底归一，避免污染文本框与后续正则解析
      s = s.replace(/[\u0001]/g, " | ").replace(/[\u0002\u0003]/g, "\n");
      s = s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (!s) throw new Error("Word 正文里没提取到文字");
      return s;
    });
  }
  function sheetXmlToText(xml, shared) {
    var rows = xml.match(/<row\b[\s\S]*?<\/row>/g) || [];
    var out = [];
    rows.forEach(function (r) {
      var cells = r.match(/<c\b[\s\S]*?(?:\/>|<\/c>)/g) || [];
      var vals = [];
      cells.forEach(function (c) {
        var tm = c.match(/\st="([^"]+)"/);
        var t = tm ? tm[1] : "";
        var v = "";
        if (t === "inlineStr") {
          var im = c.match(/<is\b[\s\S]*?<\/is>/);
          if (im) v = (im[0].match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || []).map(function (x) {
            return x.replace(/<[^>]+>/g, "");
          }).join("");
        } else {
          var vm = c.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vm) v = vm[1];
          if (t === "s") v = shared[parseInt(v, 10)] || "";
        }
        v = xmlUnesc(v).replace(/\s+/g, " ").trim();
        if (v) vals.push(v);
      });
      if (vals.length) out.push(vals.join(" | "));
    });
    return out;
  }
  function parseXlsx(buf) {
    if (typeof JSZip === "undefined") return Promise.reject(new Error("解析组件未加载"));
    return JSZip.loadAsync(buf).then(function (zip) {
      var names = Object.keys(zip.files).filter(function (n) {
        return /^xl\/worksheets\/sheet\d+\.xml$/.test(n);
      }).sort();
      if (!names.length) throw new Error("Excel 里没有找到工作表；旧版 .xls 请另存为 .xlsx");
      var shared = [];
      var sf = zip.file("xl/sharedStrings.xml");
      return (sf ? sf.async("string").then(function (x) {
        shared = (x.match(/<si\b[\s\S]*?<\/si>/g) || []).map(function (si) {
          return (si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || []).map(function (m) {
            return m.replace(/<[^>]+>/g, "");
          }).join("");
        });
      }) : Promise.resolve()).then(function () {
        return Promise.all(names.map(function (n) { return zip.file(n).async("string"); }));
      }).then(function (list) {
        var blocks = list.map(function (x, i) {
          var body = sheetXmlToText(x, shared).join("\n");
          return names.length > 1 ? "【表 " + (i + 1) + "】\n" + body : body;
        }).filter(function (b) { return b.trim(); });
        var s = blocks.join("\n\n").trim();
        if (!s) throw new Error("Excel 里没提取到文字内容");
        return s;
      });
    });
  }
  function parsePdf(buf, say) {
    return loadScriptOnce("/pdfjs/pdf.min.js").then(function () {
      if (!window.pdfjsLib) throw new Error("PDF 组件未就绪");
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";
      say("解析 PDF…");
      return window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    }).then(function (doc) {
      var max = Math.min(doc.numPages, 60);
      var parts = [];
      var seq = Promise.resolve();
      for (var i = 1; i <= max; i++) {
        (function (pn) {
          seq = seq.then(function () {
            return doc.getPage(pn).then(function (pg) { return pg.getTextContent(); })
              .then(function (tc) {
                parts.push((tc.items || []).map(function (it) {
                  return (it.str || "") + (it.hasEOL ? "\n" : " ");
                }).join(""));
              });
          });
        })(i);
      }
      return seq.then(function () {
        var s = parts.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
        if (!s) throw new Error("这份 PDF 没有文字层（扫描件或图片型）。请截图走图片识别，或先转成文字版 PDF。");
        if (doc.numPages > max) s += "\n（注：共 " + doc.numPages + " 页，仅提取前 " + max + " 页）";
        return s;
      });
    });
  }
  // OCR worker 加载失败时不会 reject，只会停在 loading 状态，所以必须自己兜一层超时，
  // 否则用户只能看着“识别中”干等。
  function withTimeout(p, ms, label) {
    return Promise.race([
      p,
      new Promise(function (res, rej) {
        setTimeout(function () { rej(new Error(label + "超过 " + Math.round(ms / 1000) + " 秒未完成")); }, ms);
      })
    ]);
  }
  function parseImage(file, say) {
    return withTimeout(parseImageInner(file, say), 180000, "图片识别").catch(function (e) {
      if (picker.ocrWorker) { try { picker.ocrWorker.terminate(); } catch (x) {} picker.ocrWorker = null; }
      throw e;
    });
  }
  function parseImageInner(file, say) {
    return loadScriptOnce("/ocr/tesseract.min.js").then(function () {
      if (!window.Tesseract) throw new Error("OCR 组件未就绪");
      if (picker.ocrWorker) return picker.ocrWorker;
      say("首次识别需加载中文模型（约 5MB，之后秒开）…");
      return window.Tesseract.createWorker("chi_sim+eng", 1, {
        workerPath: "/ocr/worker.min.js",
        corePath: "/ocr",
        langPath: "/ocr",
        logger: function (m) {
          if (m && m.status === "recognizing text") say("识别中 " + Math.round((m.progress || 0) * 100) + "%");
        }
      }).then(function (w) { picker.ocrWorker = w; return w; });
    }).then(function (w) {
      say("识别中…");
      return w.recognize(file);
    }).then(function (r) {
      var s = String((r && r.data && r.data.text) || "").replace(/[ \t]{2,}/g, " ").trim();
      if (!s) throw new Error("图片里没识别出文字，请换更清晰的截图");
      // Tesseract 会在中文字之间塞空格（“机 架 高 度”），参数正则靠连续汉字匹配，
      // 不去掉这些空格整条条款都会落到未归类
      s = s.replace(/([\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, "$1");
      s = s.replace(/([A-Za-z0-9])[ \t]+(?=[\u4e00-\u9fa5])/g, "$1");
      s = s.replace(/([\u4e00-\u9fa5])[ \t]+(?=[A-Za-z0-9])/g, "$1");
      return s;
    });
  }
  function pickFileToText(file, say) {
    var n = String(file.name || "").toLowerCase();
    if (file.size > PICK_MAX_MB * 1024 * 1024) {
      return Promise.reject(new Error("文件超过 " + PICK_MAX_MB + "MB，请拆分后再传"));
    }
    if (/\.doc$/.test(n)) return Promise.reject(new Error("旧版 .doc 无法在浏览器可靠解析，请在 Word 里另存为 .docx"));
    if (/\.xls$/.test(n)) return Promise.reject(new Error("旧版 .xls 无法在浏览器可靠解析，请另存为 .xlsx"));
    if (/\.docx$/.test(n)) return file.arrayBuffer().then(parseDocx);
    if (/\.(xlsx|xlsm)$/.test(n)) return file.arrayBuffer().then(parseXlsx);
    if (/\.pdf$/.test(n)) return file.arrayBuffer().then(function (b) { return parsePdf(b, say); });
    if (/\.(png|jpe?g|bmp|webp|gif|tiff?)$/.test(n)) return parseImage(file, say);
    return Promise.reject(new Error("不支持的文件类型：" + (n.indexOf(".") >= 0 ? n.split(".").pop() : "未知")));
  }
  function onPickFiles(ev) {
    var files = Array.prototype.slice.call((ev && ev.target && ev.target.files) || []);
    if (!files.length) return;
    if (ev && ev.target) ev.target.value = "";
    var ta = $("pick-text"), errs = [], done = 0, ok = 0, chars = 0;
    pickSay("准备解析 " + files.length + " 个文件…");
    var seq = Promise.resolve();
    files.forEach(function (f) {
      seq = seq.then(function () {
        pickSay("正在解析 " + f.name + "（" + (done + 1) + "/" + files.length + "）…");
        return pickFileToText(f, pickSay).then(function (text) {
          text = String(text || "").trim();
          if (text) {
            if (ta && ta.value.trim()) ta.value += "\n\n";
            if (ta) ta.value += "【" + f.name + "】\n" + text;
            ok++; chars += text.length;
          }
        }).catch(function (e) {
          errs.push(f.name + "：" + ((e && e.message) || "解析失败"));
        }).then(function () { done++; });
      });
    });
    seq.then(function () {
      var msg = "已解析 " + ok + "/" + files.length + " 个文件，共 " + chars + " 字";
      if (errs.length) msg += "｜失败 " + errs.length + " 个：" + errs.join("；");
      pickSay(msg, errs.length ? "warn" : "ok");
      if (ok) runPickText();
    });
  }

  // --- 模式 A：粘贴需求文本 ---
  function runPickText() {
    var text = $("pick-text").value.trim();
    var box = $("pick-results");
    if (!text) { box.innerHTML = '<div class="pick-empty">请先粘贴需求文本</div>'; return; }
    box.innerHTML = '<div class="loading">正在匹配机型库…</div>';
    // 必须同时加载知识库：parseReq 的术语锚定与端口指纹依赖 picker.specMeta，
    // 只加载机型库会让整条溯源链空转。
    Promise.all([ensureProducts(), ensureModelSpecs()]).then(function () {
      var req = parseReq(text);
      // 粘贴文本同样要逐条抄录为技术条款（母版交互规范：先抄录标★、再匹配、最后逐项对比），
      // 否则粘贴模式永远出不了符合性表。
      req.tech = fullRequirements(text);
      req.audit = req.tech.audit || { fragments: 0, covered: 0, raw: 0, coverage: 0 };
      var pool = pickPool(req);
      var unitBudget = req.budget ? (req.qty ? Math.round(req.budget / req.qty) : req.budget) : null;
      var html = '<div class="req-line">解析出的需求：' + reqChipsHtml(req) +
        (unitBudget ? " · 折合单价预算 ≈ <b>" + money(unitBudget) + "</b> 元" : "") + "</div>";
      html += pickResultsHtml(req, pool, unitBudget, null, true);
      $("pick-summary").textContent = "匹配完成 " + new Date().toLocaleTimeString("zh-CN");
      box.innerHTML = html;
      bindOriginalNoticeLinks(box);
    });
  }

  // --- 模式 B：选一条央采公告 ---
  function ensureZycgList() {
    if (picker.zycgList) return Promise.resolve();
    return getJSON("data/zycg/list.json").then(function (d) {
      // 选型助手「央采项目选择」只保留电子询价公告（2026-11-20 用户要求）：
      // 单独委托项目无电子询价品目与技术附件，不参与一键选型
      picker.zycgList = (d.items || []).filter(function (it) { return it.source !== "委托"; });
    });
  }
  // 央采公告品类 → 界面叫法（按数据里的 category 值映射）
  var NOTICE_CAT_LABELS = {
    "服务器": "服务器", "网络": "网络设备", "视频会议": "会议设备",
    "存储": "存储设备", "打印机": "打印机", "计算机": "台式计算机", "网络安全": "安全设备"
  };
  var NOTICE_CAT_ORDER = ["服务器", "网络", "视频会议", "存储", "打印机", "计算机", "网络安全"];

  function jumpToPickerNotice(id) {
    // 一次点击：切到选型助手→央采项目选择→定位公告→立即按技术参数出结果
    setPlatform("picker", true);
    document.querySelectorAll(".ptab").forEach(function (b) {
      var on = b.dataset.pane === "notice";
      b.classList.toggle("on", on);
    });
    ["text", "notice", "browse"].forEach(function (n) {
      $("ppane-" + n).classList.toggle("hide", n !== "notice");
    });
    $("pick-results").innerHTML = "";
    initPickerNoticeSelect().then(function () {
      var found = (picker.zycgList || []).filter(function (x) { return String(x.id) === String(id); })[0];
      if (found) {
        $("pick-notice-key").value = "";
        $("pick-notice-cat").value = found.category || "";
        fillNoticeSelect();
        $("pick-notice").value = String(id);
        renderNoticeList(picker.noticeFiltered || []);
        runPickNotice(String(id));
        setTimeout(function () { $("ppane-notice").scrollIntoView({ behavior: "smooth", block: "start" }); }, 0);
      } else {
        $("pick-notice-analysis").innerHTML = '<div class="pick-empty">未找到该公告，请刷新数据后重试</div>';
      }
    });
  }

  function renderNoticeList(items) {
    var list = $("pick-notice-list");
    if (!list) return;
    var selected = $("pick-notice").value;
    list.innerHTML = items.length ? items.map(function (it) {
      return '<button type="button" class="pnl-item' + (String(it.id) === String(selected) ? " on" : "") +
        '" data-notice-id="' + esc(it.id) + '">' +
        '<span class="pnl-title">' + esc(it.title || it.enquiry_name) + "</span>" +
        '<span class="pnl-meta">' + esc(it.org_name || it.purchase_company || "-") +
        (it.budget_num ? " · " + money(it.budget_num) + "元" : "") +
        " · " + (it.is_end === 0 ? "进行中" : "已截止") + "</span>" +
        '<span class="pnl-tags">' + esc(NOTICE_CAT_LABELS[it.category] || it.category || "") +
        (it.brands ? " · " + esc(it.brands) : "") +
        (it.source === "委托" ? " · 委托·无附件" : "") + "</span></button>";
    }).join("") : '<div class="pick-empty">没有匹配公告</div>';
    list.querySelectorAll(".pnl-item").forEach(function (b) {
      b.addEventListener("click", function () {
        $("pick-notice").value = b.dataset.noticeId;
        runPickNotice(b.dataset.noticeId);
      });
    });
  }

  function fillNoticeSelect() {
    var cat = $("pick-notice-cat").value;
    var kw = $("pick-notice-key") ? $("pick-notice-key").value.trim().toLowerCase() : "";
    var items = picker.zycgList.slice().filter(function (it) {
      // 2026-12-30 用户要求：选型助手也只选在办公告，已截止的历史询价不再进选型列表
      if (it.is_end !== 0) return false;
      if (cat && (it.category || "") !== cat) return false;
      if (kw) {
        var hay = [it.title, it.enquiry_name, it.org_name, it.purchase_company, it.brands, it.category, it.enquiry_no].join(" ").toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      if (a.is_end !== b.is_end) return a.is_end - b.is_end;
      return String(b.publish_date || "").localeCompare(String(a.publish_date || ""));
    });
    if ($("pick-notice-count")) $("pick-notice-count").textContent = "找到 " + items.length + " 条公告";
    var oldValue = $("pick-notice").value;
    $("pick-notice").innerHTML = items.length
      ? items.map(function (it) {
           return '<option value="' + it.id + '">' + (it.is_end === 0 ? "【进行中】" : "【已截止】") +
             esc(it.title || it.enquiry_name) + " · " + esc(it.org_name || it.purchase_company || "") +
             (it.source === "委托" ? "（委托·无附件）" : "") + "</option>";
        }).join("")
      : '<option value="">该类型下暂无公告</option>';
    if (oldValue && items.some(function (it) { return String(it.id) === String(oldValue); })) $("pick-notice").value = oldValue;
    picker.noticeFiltered = items;
    renderNoticeList(items);
  }

  function initPickerNoticeSelect() {
    if ($("pick-notice").dataset.ready) return Promise.resolve();
    if (picker.noticeInitPromise) return picker.noticeInitPromise;
    picker.noticeInitPromise = ensureZycgList().then(function () {
      var counts = {};
      picker.zycgList.forEach(function (it) {
        var c = it.category || "";
        counts[c] = (counts[c] || 0) + 1;
      });
      var cats = NOTICE_CAT_ORDER.filter(function (c) { return counts[c]; });
      Object.keys(counts).forEach(function (c) { if (cats.indexOf(c) < 0) cats.push(c); });
      $("pick-notice-cat").innerHTML =
        '<option value="">全部类型（' + picker.zycgList.length + "）</option>" +
        cats.map(function (c) {
          return '<option value="' + esc(c) + '">' + esc(NOTICE_CAT_LABELS[c] || c) + "（" + counts[c] + "）</option>";
        }).join("");
      $("pick-notice-cat").addEventListener("change", fillNoticeSelect);
      $("pick-notice").addEventListener("change", function () {
        renderNoticeList(picker.noticeFiltered || []);
      });
      if ($("pick-notice-key")) {
        $("pick-notice-key").addEventListener("input", fillNoticeSelect);
        $("pick-notice-key").addEventListener("keydown", function (e) {
          if (e.key === "Enter") { e.preventDefault(); fillNoticeSelect(); if ($("pick-notice").value) runPickNotice(); }
        });
      }
      fillNoticeSelect();
      $("pick-notice").dataset.ready = "1";
    }).finally(function () { picker.noticeInitPromise = null; });
    return picker.noticeInitPromise;
  }
  // 证据门槛（交接包 v1.0 §四）：判「满足」必须有带链接的 A/B 级官方证据；
  // 型号结构推断与 C/D 级渠道来源一律降为「待核实」，不得静默写成满足。
  function bestEvidence(info) {
    var list = (info && info.evidence) || [];
    var rank = { A: 4, B: 3, C: 2, D: 1 };
    var best = null;
    list.forEach(function (e) {
      var r = rank[e.level] || 0;
      var usable = (e.level === "A" || e.level === "B") && e.url;
      var cur = { r: r, usable: usable, e: e };
      if (!best || cur.r > best.r || (cur.r === best.r && cur.usable && !best.usable)) best = cur;
    });
    if (!best && info && info.source_url) {
      best = { r: 3, usable: true, e: { level: "B", label: info.source_label || "公开来源", url: info.source_url, at: "", by: "legacy" } };
    }
    return best;
  }
  var QUANT_RE = /并发连接|吞吐量|时延|延迟|纳管|租户|每秒|pps|Mpps|QPS|新建连接|转发率|吞吐/i;
  // 成交机型库里的型号名写法与知识库 key 常不一致（带品牌前缀、括号后缀），
  // 查不到知识库就等于绕过证据门槛，已核实的排除项会安静地混进候选。
  function lookupSpec(model) {
    var specs = picker.modelSpecs || {};
    var nm = normModel(model);
    if (!nm) return {};
    if (specs[model]) return specs[model];
    var hit = null;
    Object.keys(specs).forEach(function (k) {
      if (hit) return;
      var nk = normModel(k);
      if (nk.length >= 5 && nm.indexOf(nk) >= 0) hit = k;
    });
    return hit ? specs[hit] : {};
  }
  function complianceOf(req, model, info) {
    info = info || {};
    var official = {}, inferredOnly = {}, facts = info.facts || [];
    techProfile(facts.join(" ")).forEach(function (x) { official[x.key] = x; });
    modelTech(model).forEach(function (x) { if (!official[x.key]) inferredOnly[x.key] = x; });
    var negatives = (info.negative_facts || []).join(" ");
    var negProfile = {};
    techProfile(negatives).forEach(function (x) { negProfile[x.key] = x; });
    var ev = bestEvidence(info);
    var gateOk = !!(ev && ev.usable);
    // 需厂商应答的功能性条款不进符合性表：它们没有可比对的数值，硬判只会把
    // 「待核实」灌满整张表，反而盖掉真正需要看的指标行。
    var rows = (req.tech || []).filter(function (n) {
      var k = String(n.key || "");
      // 只排除功能性条款：它们没有可比对数值。attr: 通用量化参数必须留在表里，
      // 实测排除后台式机类需求的符合性表只剩 2 行「未能判定」，等于没有核对。
      return k.indexOf("cap.") !== 0;
    }).map(function (need) {
      var label = need.label || "", row = { need: need };
      var neg = negProfile[need.key];
      // 机架U数：数值比对，官方小于要求即硬性不满足（母版：端口全中≠整机符合）
      if (need.key === "rack_units" && official[need.key] && need.num != null && official[need.key].num != null) {
        var su = official[need.key].num;
        row.status = su < need.num ? "fail" : (su > need.num ? "above" : "pass");
        row.note = (row.status === "fail" ? "官方规格为" + su + "U，低于招标要求" + need.num + "U" :
          "官方规格为" + su + "U，依据：" + official[need.key].label) +
          (ev && ev.e.label ? "｜来源：" + ev.e.label + (ev.e.url ? "（" + ev.e.url + "）" : "") : "");
      } else if (neg) {
        row.status = "fail";
        row.note = "官方否定依据：" + neg.label + "；依据：" + (ev && ev.e.label ? ev.e.label : "官方型号规格表");
      } else if (official[need.key] && gateOk) {
        var num = String(label).match(/(\d+(?:\.\d+)?)/);
        var spec = String(official[need.key].label).match(/(\d+(?:\.\d+)?)/);
        row.status = (num && spec && parseFloat(spec[1]) > parseFloat(num[1]) * 1.05) ? "above" : "pass";
        row.note = "规格证据：" + official[need.key].label + "｜来源：" + (ev.e.label || "") +
          (ev.e.url ? "（" + ev.e.url + "）" : "") + (ev.e.at ? "｜核实于 " + ev.e.at : "");
      } else if (official[need.key]) {
        row.status = "verify";
        row.note = "官方出处未取得链接，按证据门槛不判满足：需补官方文档核对（现有线索：" + official[need.key].label + "）";
      } else if (inferredOnly[need.key]) {
        row.status = "verify";
        row.note = "型号结构推断（" + inferredOnly[need.key].label + "），需官方核实，不作满足依据";
      } else if (need.key.indexOf("attr:") === 0) {
        row.status = "verify";
        row.note = "公告里的量化参数，但规格库尚未收录该属性：需按厂商公开规格逐项应答（属性名 " +
          need.key.slice(5) + "）";
      } else if (need.key.indexOf("raw.") === 0) {
        row.status = "verify";
        row.note = "未能判定条款、未参与打分，属没把握项，必须人工对照采购附件核验";
      } else {
        row.status = "verify";
        row.note = QUANT_RE.test(label)
          ? "量化指标未见官方公开数据，须取得厂商书面确认"
          : "官方资料未见，需向厂商确认";
      }
      // 机架高度属实质性条款：母版将「★2U vs 1U」列为实质性负偏离，招标未标星号也按废标风险提示
      if (row.status === "fail" && (need.star || need.key === "rack_units")) row.starFail = true;
      return row;
    });
    var starFails = rows.filter(function (x) { return x.starFail; });
    return {
      rows: rows,
      pass: rows.filter(function (x) { return x.status === "pass"; }).length,
      above: rows.filter(function (x) { return x.status === "above"; }).length,
      fail: rows.filter(function (x) { return x.status === "fail"; }).length,
      verify: rows.filter(function (x) { return x.status === "verify"; }).length,
      starFails: starFails,
      conflicts: info.conflicts || [],
      caveats: info.caveats || [],
      strict: rows.length > 0 && rows.every(function (x) { return x.status === "pass" || x.status === "above"; })
    };
  }
  var COMP_LABELS = { pass: "满足", above: "高于要求", fail: "不满足", verify: "待核实" };
  function complianceHtml(c) {
    var summary = c.strict
      ? '<span class=\"strict-ok\">严格满足全部技术要求</span>'
      : '<span class="strict-bad">未确认严格满足：满足 ' + c.pass + " 项，高于要求 " + c.above +
        " 项，不满足 " + c.fail + " 项，待核实 " + c.verify + " 项</span>";
    var starBlock = c.starFails.length
      ? '<div class="star-risk"><b>★实质性负偏离 · 废标风险</b>' + c.starFails.map(function (x) {
          return "<div>· " + esc((x.need.sectionNo ? x.need.sectionNo + "." : "") + x.need.label) + "：" + esc(x.note) + "</div>";
        }).join("") + "<div class=\"star-hint\">星号条款负偏离在投标评审中通常直接导致废标，须在投标前取得厂商书面确认或改选型号。</div></div>"
      : "";
    var conflictBlock = (c.conflicts && c.conflicts.length)
      ? '<div class="spec-conflict"><b>存在分歧 · 需人工确认</b>' + c.conflicts.map(function (x) {
          return "<div>· " + esc(x.field) + "：" + esc(x.detail) + "（" + esc(x.status) + " " + esc(x.at || "") + "）</div>";
        }).join("") + "</div>"
      : "";
    var caveatBlock = (c.caveats && c.caveats.length)
      ? '<div class="spec-caveat"><b>引用前须核对</b>' + c.caveats.map(function (x) { return "<div>· " + esc(x) + "</div>"; }).join("") + "</div>"
      : "";
    var rows = c.rows.map(function (x) {
      var label = COMP_LABELS[x.status] || "待核实";
      return '<tr><td>' + (x.need.star ? '<span class="star-mark">★</span>' : "") + '<b>' + esc((x.need.sectionNo ? x.need.sectionNo + ". " : "") + (x.need.section || "技术要求")) +
        '</b><br>' + esc(x.need.label) + '<br><span class="attr-code">' + esc(x.need.key) + '</span><br><span class="muted">原文：' +
        esc(x.need.source || x.need.label) + '</span></td><td><span class="comp-' + x.status + '">' + label +
        '</span></td><td>' + esc(x.note) + "</td></tr>";
    }).join("");
    var issues = c.rows.filter(function (x) { return x.status === "fail" || x.status === "verify"; });
    return '<div class="compliance">' + starBlock + conflictBlock + caveatBlock +
      '<div class="compliance-summary">' + summary + "</div>" +
      '<div class="compliance-table"><table><thead><tr><th>采购技术条款</th><th>结论</th><th>依据/备注</th></tr></thead><tbody>' +
      rows + "</tbody></table></div>" +
      (issues.length ? '<div class="nonmatch-note"><b>不满足/待核实备注：</b>' + issues.map(function (x) {
        return esc((x.need.sectionNo ? x.need.sectionNo + "." : "") + x.need.label + "（原文：" + (x.need.source || x.need.label) + "）：" + x.note);
      }).join("；") + "</div>" : "") + "</div>";
  }
  function explicitModelCard(model, req, unitBudget) {
    var history = findProductByModel(model);
    var info = (picker.modelSpecs || {})[model] || {};
    var brand = info.brand || brandOfModel(model, history && history.brand);
    var facts = info.facts || [];
    var compliance = complianceOf(req, model, info);
    var hit = compliance.rows.filter(function (x) { return x.status === "pass"; }).map(function (x) { return x.note.replace(/^规格证据：/, ""); });
    var gaps = compliance.rows.filter(function (x) { return x.status !== "pass"; }).map(function (x) { return x.need.label; });
    var price = history && history.price_med != null
      ? "历史成交中位价 <b>" + money(history.price_med) + "</b> 元" : "机型库暂无成交价，需询价";
    var budget = "";
    if (unitBudget && history && history.price_med != null) {
      budget = history.price_med <= unitBudget ? ' <span class="budget-ok">✓ 预算内</span>' : ' <span class="budget-bad">! 超预算</span>';
    }
    var source = info.source_url ? '<a href="' + esc(info.source_url) + '" target="_blank" rel="noopener noreferrer">' +
      esc(info.source_label || "查看公开规格来源") + "</a>" : '<span class="muted">暂无公开来源链接</span>';
    var historyLink = history && history.notice_ids && history.notice_ids.length
      ? " · " + originalNoticeLink(history.notice_ids[0], "查看历史成交公告") : "";
    return '<div class="pick-card hit-good model-rec"><div class="pc-head">' +
      '<span class="pc-name">' + esc(model) + '</span><span class="tag">' + esc(brand || "品牌待核") +
      '</span><span class="model-origin">采购附件指定型号</span>' +
      (history ? '<span class="badge on">成交 ' + history.deals + " 次</span>" : '<span class="badge off">待核价</span>') + "</div>" +
      '<div class="pc-price">' + price + budget + "</div>" +
      '<div class="pc-hits"><span class="chip">附件型号直接命中</span>' +
      hit.map(function (h) { return '<span class="chip">' + esc(h) + "</span>"; }).join("") + "</div>" +
      (facts.length ? '<div class="pc-meta">公开资料：' + esc(facts.join("；")) + "</div>" : "") +
      (gaps.length ? '<div class="model-gap">当前未确认满足：' + esc(gaps.join("、")) + "</div>" : "") +
      complianceHtml(compliance) +
      (info.source_note ? '<div class="model-gap">核验提示：' + esc(info.source_note) + "</div>" : "") +
      '<div class="pc-meta">规格来源：' + source + historyLink + "</div></div>";
  }
  function tendencyHtml(req) {
    var brands = {};
    (req.explicitModels || []).forEach(function (m, i) {
      var b = brandOfModel(m, req.brands[i] || "未知"); brands[b] = (brands[b] || 0) + 1;
    });
    var names = Object.keys(brands);
    if (!names.length) names = (req.brands || []).map(canonicalBrand);
    var text = names.length ? names.join("、") : "未发现明确品牌";
    return '<div class="brand-tendency"><b>客户参数倾向：</b>' + esc(text) +
      '。判断依据：采购附件中的品牌范围、指定型号及型号对应端口结构；附件明确型号的权重最高，历史成交仅作价格和落地证据。</div>';
  }
  function techHtml(req) {
    var tech = req.tech || [], sections = {};
    tech.forEach(function (x) { var k = x.sectionNo || 0; (sections[k] || (sections[k] = [])).push(x); });
    var body = Object.keys(sections).sort(function (a, b) { return +a - +b; }).map(function (k) {
      var xs = sections[k], title = (xs[0].sectionNo ? xs[0].sectionNo + ". " : "") + (xs[0].section || "技术要求");
      return '<div class="req-section"><div class="req-section-title">' + esc(title) + "（" + xs.length + "项）</div>" +
        xs.map(function (x) {
          return '<div class="req-atomic"><span class="attr-name">' + esc(x.label) + '</span><span class="attr-code">' + esc(x.key) +
            '</span><div class="attr-source">原文：' + esc(x.source || x.label) + "</div></div>";
        }).join("") + "</div>";
    }).join("");
    var audit = req.audit || { fragments: tech.length, covered: tech.length,
      metrics: tech.length, capabilities: 0, raw: 0, coverage: tech.length ? 100 : 0 };
    // 门禁只看「有没有读不懂的条款」：功能性条款识别为需应答是正确结果，不该长期卡在降级态
    var gate = audit.raw === 0
      ? '<span class="coverage-ok">条款理解率 ' + audit.coverage + "% · 允许生成推荐（功能性条款仍需厂商应答）</span>"
      : '<span class="coverage-bad">条款理解率 ' + audit.coverage +
        "% · 已降级推荐：未能判定条款未参与打分，逐款标注「待核验」，投标前须人工对照附件核验</span>";
    return '<div class="tech-box"><div class="tech-title">采购附件全量技术要求（' + tech.length +
      " 个统一属性；原文逐条保留，绝不删除）</div>" +
      '<div class="coverage-audit">原文分片 ' + audit.fragments + " 条（全部保留）· 指标词典命中 " + audit.metrics +
      " 条 · 通用量化参数 " + (audit.quantified || 0) +
      " 条 · 需厂商应答 " + audit.capabilities + " 条 · 未能判定 " + audit.raw + " 条 · " + gate + "</div>" +
      (body || '<span class="muted">未提取到技术条款，请打开公告详情人工核对附件</span>') + "</div>";
  }
  function runPickNotice(idArg) {
    var id = (typeof idArg === "string" || typeof idArg === "number") ? String(idArg) : $("pick-notice").value;
    var box = $("pick-notice-analysis");
    if (!id) { box.innerHTML = '<div class="pick-empty">请先选择一条公告</div>'; return; }
    $("pick-notice").value = id;
    renderNoticeList(picker.noticeFiltered || []);
    // 单独委托公告没有电子询价品目与附件（导出时不生成详情 JSON），不做一键选型，避免 404 误报
    var entr = (picker.zycgList || []).filter(function (x) {
      return String(x.id) === String(id) && x.source === "委托";
    })[0];
    if (entr) {
      box.innerHTML = '<div class="analysis-head"><div class="title">' + esc(entr.title || "") + "</div>" +
        '<div class="pnl-meta">采购公司：' + esc(entr.buyer || "-") + " · 品类：" + esc(entr.category || "-") + "</div>" +
        '<div class="analysis-actions">' + (entr.url
          ? '<a class="btn ghost" href="' + esc(entr.url) + '" target="_blank" rel="noopener noreferrer">打开原招标公告</a>' +
            '<button type="button" class="btn ghost wt-copy-link" data-wt-url="' + esc(entr.url) + '">复制链接</button>'
          : "") + "</div></div>" +
        '<div class="pick-empty">该公告为「单独委托招标」公告，无电子询价品目明细与技术附件，不支持一键选型。' +
        "如已获取参数文本，可切到「粘贴需求文本」模式录入后获取选型推荐。</div>";
      bindZycgDetailLinks(box);
      return;
    }
    box.innerHTML = '<div class="loading">正在读取采购附件并分析技术参数…</div>';
    Promise.all([ensureProducts(), ensureModelSpecs(), getJSON("data/zycg/detail/" + id + ".json")]).then(function (all) {
      var d = all[2], prods = d.products || [];
      picker.currentNotice = d;
      var qtyTotal = prods.reduce(function (s, p) { return s + (Number(p.enquiryNum) || 0); }, 0);
      var unitBudget = (d.budget_num && qtyTotal > 0) ? Math.round(d.budget_num / qtyTotal) : null;
      var pdfUrl = d.pdf_path || d.pdf_url || "";
      var html = '<div class="analysis-head"><div class="title">' + esc(d.title || d.enquiry_name) + "</div>" +
        '<div class="pnl-meta">采购公司：' + esc(d.purchase_company || d.org_name || "-") +
        " · 品类：" + esc(d.category || "-") + (d.budget_num ? " · 总预算 " + money(d.budget_num) + " 元" : "") +
        (unitBudget ? " · 折合约 " + money(unitBudget) + " 元/台" : "") + "</div>" +
        '<div class="analysis-actions"><button type="button" class="notice-detail-link" data-notice-id="' + esc(id) +
        '">查看公告详情 / 技术要求</button>' + (pdfUrl ? '<a class="btn ghost" href="' + esc(pdfUrl) +
        '" target="_blank" rel="noopener noreferrer">打开采购需求附件 PDF</a>' : "") + "</div></div>";
      if (!prods.length) {
        box.innerHTML = html + '<div class="pick-empty">该公告没有结构化品目明细，请打开公告附件或切到「粘贴需求文本」</div>';
        bindZycgDetailLinks(box); return;
      }
      prods.forEach(function (p, idx) {
        var itemText = [p.productName, p.specification, p.brands, p.models].join(" ");
        var req = enrichReq(parseReq(itemText), p);
        if (!req.cats.length && d.category && PICK_IT_CATS.indexOf(d.category) >= 0) req.cats = [d.category];
        if (d.brands) d.brands.split(",").forEach(function (b) {
          b = canonicalBrand(b.trim()); if (b && b !== "不限" && req.brands.indexOf(b) < 0) req.brands.push(b);
        });
        var unitB = (Number(p.enquiryNum) && d.budget_num && prods.length === 1)
          ? Math.round(d.budget_num / Number(p.enquiryNum)) : unitBudget;
        html += '<div class="pick-group">品目 ' + (idx + 1) + "：" + esc(p.productName || "未命名") +
          (p.enquiryNum ? " × " + esc(p.enquiryNum) + " " + esc(p.unit || "") : "") + "</div>" +
          tendencyHtml(req) + techHtml(req);
         if (req.explicitModels.length) {
           html += '<div class="pick-group">优先推荐：采购附件明确型号（按参数吻合度与历史成交证据排序）</div>' +
             req.explicitModels.map(function (m) { return explicitModelCard(m, req, unitB); }).join("");
         }
         var pool = pickPool(req).filter(function (x) {
           return req.explicitModels.indexOf(x.model) < 0;
         });
         var audit = req.audit || {};
          if (audit.raw === 0) {
            html += '<div class="pick-group">同品牌 / 同品类备选（需逐项核验技术条款；功能性条款 ' +
              (audit.capabilities || 0) + ' 条须厂商书面应答）</div>' + pickResultsHtml(req, pool, unitB);
          } else {
            // 仍有读不懂的条款：不中止推荐，但按已识别指标降级打分，
            // 未能判定条款不参与打分并逐款列入符合性表标注「待核验」
            html += '<div class="pick-warn">条款理解率 ' + audit.coverage + "%（指标词典 " + (audit.metrics || 0) +
              " 条 · 通用量化 " + (audit.quantified || 0) + " 条 · 需厂商应答 " + (audit.capabilities || 0) + " 条 · 未能判定 " + audit.raw +
              ' 条）：以下降级推荐仅按已识别指标打分，未能判定条款未参与打分，已逐款标注「待核验」。投标前须人工对照采购附件逐条核验，避免漏项造成错误选型。</div>' +
              '<div class="pick-group">同品牌 / 同品类降级备选（理解率 ' + audit.coverage + "% · 最多 10 款 · 未能判定项已标注）</div>" +
              pickResultsHtml(req, pool, unitB, 10, true);
          }
      });
      box.innerHTML = html;
      bindZycgDetailLinks(box);
      bindOriginalNoticeLinks(box);
    }).catch(function (e) {
      box.innerHTML = '<div class="pick-empty">公告详情加载失败：' + esc(e.message) + "</div>";
    });
  }

  // --- 模式 C：浏览机型库 ---
  function initBrowseFilters() {
    if (!picker.products || $("br-cat").dataset.ready) return;
    var cats = {}, brands = {};
    picker.products.forEach(function (p) {
      if (PICK_IT_CATS.indexOf(p.category) >= 0 || p.category === "商显") cats[p.category] = 1;
      if (p.brand) brands[p.brand] = 1;
    });
    var catOrder = PICK_IT_CATS.concat(["商显"]);
    $("br-cat").innerHTML = '<option value="">全部品类</option>' +
      catOrder.filter(function (c) { return cats[c]; })
        .map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + "</option>"; }).join("");
    $("br-brand").innerHTML = '<option value="">全部品牌</option>' +
      Object.keys(brands).sort().map(function (b) {
        return '<option value="' + esc(b) + '">' + esc(b) + "</option>";
      }).join("");
    $("br-cat").dataset.ready = "1";
    $("br-brand").dataset.ready = "1";
    picker.browsePage = 1;
    runBrowse();
  }
  function runBrowse() {
    if (!picker.products) return;
    var cat = $("br-cat").value, brand = $("br-brand").value, kw = $("br-key").value.trim().toLowerCase();
    var pool = picker.products.filter(function (p) {
      if (cat && p.category !== cat) return false;
      if (brand && p.brand !== brand) return false;
      if (kw) {
        var hay = (p.name + " " + (p.brand || "") + " " + (p.model || "") + " " + (p.suppliers || []).join(" ")).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      return (b.deals - a.deals) || ((b.price_med || 0) - (a.price_med || 0));
    });
    var pages = Math.max(1, Math.ceil(pool.length / picker.browseSize));
    if (picker.browsePage > pages) picker.browsePage = pages;
    var slice = pool.slice((picker.browsePage - 1) * picker.browseSize, picker.browsePage * picker.browseSize);
    $("br-info").textContent = "共 " + pool.length + " 个机型 · " + picker.browsePage + "/" + pages + " 页";
    var rows = slice.map(function (p) {
      var src = (p.notice_ids && p.notice_ids.length)
        ? " " + originalNoticeLink(p.notice_ids[0], "原公告") : "";
      var price = p.price_min == null ? "-" :
        (p.price_min === p.price_max ? money(p.price_min) : money(p.price_min) + " ~ " + money(p.price_max));
      return "<tr><td>" + esc(p.name) + src + "</td><td>" + esc(p.brand || "-") + "</td><td>" +
        esc(p.category) + "</td><td class=\"num\">" + price + "</td><td class=\"num\">" +
        (p.price_med != null ? money(p.price_med) : "-") + "</td><td class=\"num\">" +
        p.deals + "</td><td>" + (p.last_date || "-") + "</td></tr>";
    }).join("");
    var pager = '<div class="br-pager"><button class="btn ghost" id="br-prev"' +
      (picker.browsePage <= 1 ? " disabled" : "") + ">上一页</button>" +
      '<span class="muted">' + picker.browsePage + " / " + pages + '</span>' +
      '<button class="btn ghost" id="br-next"' + (picker.browsePage >= pages ? " disabled" : "") + ">下一页</button></div>";
    $("br-table").innerHTML =
      '<div style="overflow-x:auto"><table class="br-table"><thead><tr>' +
      "<th>机型 / 规格</th><th>品牌</th><th>品类</th><th>成交单价(元)</th><th>中位价(元)</th><th>成交次数</th><th>最近成交</th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>" + pager;
    $("br-prev").addEventListener("click", function () { picker.browsePage--; runBrowse(); });
    $("br-next").addEventListener("click", function () { picker.browsePage++; runBrowse(); });
    bindOriginalNoticeLinks($("br-table"));
  }

  function bindPicker() {
    document.querySelectorAll(".ptab").forEach(function (b) {
      b.addEventListener("click", function () {
        document.querySelectorAll(".ptab").forEach(function (x) { x.classList.toggle("on", x === b); });
        ["text", "notice", "browse"].forEach(function (n) {
          $("ppane-" + n).classList.toggle("hide", n !== b.dataset.pane);
        });
        $("pick-results").innerHTML = "";
        if (b.dataset.pane === "browse") initBrowseFilters();
        if (b.dataset.pane === "notice") renderNoticeList(picker.noticeFiltered || []);
      });
    });
    $("pick-run").addEventListener("click", runPickText);
    $("pick-file").addEventListener("change", onPickFiles);
    $("pick-text").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) runPickText();
    });
    $("pick-notice-run").addEventListener("click", function () { runPickNotice(); });
    $("br-run").addEventListener("click", function () { picker.browsePage = 1; runBrowse(); });
    $("br-key").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { picker.browsePage = 1; runBrowse(); }
    });
  }
  // 选型助手页面已下线（2026-12-17），pickerbox 不在 DOM 里；不加这层判空，
  // bindPicker 里的 $("pick-run") 会在脚本加载时直接抛错，整站白屏。
  if ($("pick-run")) bindPicker();

  // ---------- 全站中标喜讯（官方成交结果 + 当前浏览器手动中标） ----------
  var publicWins = [];
  function winText(w) {
    var amount = Number(w.amount) > 0 ? "，中标金额 " + money(Number(w.amount)) + " 元" : "";
    var products = (w.products || []).slice(0, 2).join("、");
    return "热烈祝贺 " + (w.company || "我司") + " 成功中标「" + (w.title || "采购项目") + "」" + amount + (products ? "，品牌型号：" + products : "");
  }
  // 正式逻辑：顶部滚动条只展示"中标日期 = 今天"的喜讯，当天滚动一天、次日自动隐藏；
  // 测试预览参数已关闭，任何 URL 都不能绕过当天日期过滤
  var HISTORICAL_WIN_IDS = [
    "北京佳业同创科技有限公司_818208",
    "北京佳业同创科技有限公司_813484",
    "北京智鑫盛通科技有限公司_808592",
    "北京智鑫盛通科技有限公司_806171",
    "北京佳业同创科技有限公司_804054",
    "北京智鑫盛通科技有限公司_800747",
    "北京佳业同创科技有限公司_800644"
  ];
  // 喜报的「曝光日」：以实际查询到（首次入库）的时间为准，缺省回退到中标日期；
  // 公告日期可能早于发现日期，按发现日滚动一天，次日自动隐藏
  function winDay(w) {
    return String((w && (w.found_at || w.date)) || "").slice(0, 10);
  }
  function renderWinTicker(over) {
    var box = $("win-ticker"), track = $("win-ticker-track");
    if (!box || !track) return;
    var pub = (over && over.length) ? over.slice() : publicWins;
    // 只滚动"中标日期 = 今天"的喜讯；当天无中标则整条隐藏
    function ymd(d) { return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
    var todayStr = ymd(new Date());
    var merged = pub.filter(function (w) {
      return HISTORICAL_WIN_IDS.indexOf(w.id) < 0 && winDay(w) === todayStr;
    });
    recState.items.forEach(function (r) {
      if (r.manualResult !== "win") return;
      var wStr = r.winMarkedAt ? ymd(new Date(r.winMarkedAt)) : "";
       if (wStr !== todayStr) return;
      merged.push({
        id: "manual_" + r.id, company: recState.ourCompany || "我司", title: r.title,
        amount: r.budget || 0, products: []
      });
    });
    var seen = {}, rows = [];
    merged.forEach(function (w) { var k = w.id || winText(w); if (!seen[k]) { seen[k] = true; rows.push(w); } });
    box.classList.toggle("hide", rows.length === 0);
    track.innerHTML = rows.map(function (w) { return '<span class="win-ticker-item">' + esc(winText(w)) + "</span>"; }).join("");
    track.style.setProperty("--win-count", Math.max(1, rows.length));
  }
  // ---------- 喜报标书雨：当天有中标则每次进站播放一次；当天无中标或只有历史喜报则不播放 ----------
  function gateStillOn() {
    try { return !sessionStorage.getItem("jiaye_auth_guest_v1"); } catch (e) { return false; }
  }
  // 登录门未通过时先等进入页面再放雨，避免被门（z-index 更高）遮住
  function playRainAfterGate(list) {
    if (gateStillOn()) {
      var t = setInterval(function () { if (!gateStillOn()) { clearInterval(t); playWinRain(list); } }, 400);
      setTimeout(function () { clearInterval(t); }, 60000);
    } else {
      playWinRain(list);
    }
  }
  // ---------- 喜报 FX v6：参考实拍烟花——长尾丝状大牡丹、慢速展开、多朵同开、闪裂星光 + 空压彩虹炮 ----------
  function startWinFx(host, endMs) {
    var cv = document.createElement("canvas");
    cv.className = "win-fx";
    var W = window.innerWidth, H = window.innerHeight;
    cv.width = W; cv.height = H;
    cv.style.width = W + "px"; cv.style.height = H + "px";
    host.insertBefore(cv, host.firstChild);
    var ctx = cv.getContext("2d");
    if (!ctx) return;
    var small = W < 640;
    var P = [], frame = 0, running = true, startT = 0, lastT = 0;
    var frameMs = 1000 / 60;
    // 排程仍以 60fps 虚拟帧表达，但播放进度由真实时间戳驱动，不受 60/120/144Hz 刷新率影响
    var endFrame = Math.round((endMs || 7000) / frameMs);
    var FW_COLORS = ["#ff5d8f", "#ff3df5", "#c46bff", "#ffd60a", "#ff2d55", "#ff7a00"];
    var RAINBOW = ["#ff2d2d", "#ff8a00", "#ffd60a", "#2ecc40", "#00b4ff", "#9b5bff", "#ff5d8f"];
    function rnd(a, b) { return a + Math.random() * (b - a); }
    function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }

    // 牡丹烟花：长尾丝状粒子，慢速展开；仅 3 朵主角大花留存至结束帧
    function peony(x, y, at, col, big, hero, lifeOv) {
      // hero 主角花：粒子尺寸×2；大烟花统一红色；小烟花整体放大 2 倍（数量/展开速度/粒径）
      var cnt = Math.floor((hero ? rnd(280, 420) : big ? rnd(230, 360) : rnd(120, 220)) * (small ? 0.5 : 1));
      var vMax = hero ? (small ? 2.3 : 2.8) : big ? (small ? 2.3 : 2.8) : (small ? 2.8 : 3.4);
      var base = (big || hero) ? "#ff2d55" : col;
      var maxLife = Math.max(50, endFrame - at);
      for (var i = 0; i < cnt; i++) {
        var a = Math.random() * 6.283, sp = vMax * (0.25 + Math.random() * 0.75) * (0.8 + Math.random() * 0.4);
        // 大花（3 朵主角）留存至结束帧、与"恭喜中标"字样同帧消失；小烟花短留存
        var life = lifeOv || (big ? maxLife : Math.min(maxLife, Math.floor(rnd(50, 85))));
        P.push({ t: "fw", x: x, y: y, px: x, py: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          born: at, life: life, large: !!(big || hero), dirx: Math.cos(a), diry: Math.sin(a),
          drift: (big || hero) ? rnd(-0.22, 0.22) : 0, ph: rnd(0, 6.28),
          col: Math.random() < (hero ? 0.35 : 0.25) ? "#fff6d8" : base,
          r: hero ? rnd(4.8, 8.8) : big ? rnd(2.4, 4.4) : rnd(4.8, 6.8) });
      }
    }
    // 闪裂星光：细碎闪烁小点，慢速飘散
    function crackle(x, y, at) {
      var cnt = Math.floor(rnd(50, 84) * (small ? 0.5 : 1));
      for (var i = 0; i < cnt; i++) {
        var a = Math.random() * 6.283, sp = rnd(0.3, small ? 1.8 : 2.4);
        P.push({ t: "cr", x: x, y: y, px: x, py: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          born: at, life: Math.min(Math.floor(rnd(60, 110)), Math.max(40, endFrame - at)), ph: rnd(0, 6.28), r: rnd(1.4, 2.4) });
      }
    }

    // 排程：前 3 秒（p2start=180 帧）小烟花开场；3 秒后仅 3 朵主角大红花登场（全部大烟花），
    // 大花熄灭帧 = 结束帧，与"恭喜中标"字样同刻消失
    var p2start = 180;
    // 大烟花整段提前约 1 秒：2 秒后依次发射；升空约 1.1-1.4 秒，再缓慢绽放
    var heroLaunch = [p2start - 60, p2start - 24, p2start + 12];
    var heroRise = [
      Math.floor(rnd(66, 82)),
      Math.floor(rnd(66, 82)),
      Math.floor(rnd(66, 82))
    ];
    var heroTimes = [
      heroLaunch[0] + heroRise[0],
      heroLaunch[1] + heroRise[1],
      heroLaunch[2] + heroRise[2]
    ];
    function nearHero(t, gap) {
      for (var h = 0; h < heroTimes.length; h++) if (Math.abs(t - heroTimes[h]) < gap) return true;
      return false;
    }
    // 主角花留存到特效结束帧，与标书/蒙版/字样同刻消失
    var heroLife = [
      Math.max(50, endFrame - heroTimes[0]),
      Math.max(50, endFrame - heroTimes[1]),
      Math.max(50, endFrame - heroTimes[2])
    ];
    for (var hh = 0; hh < 3; hh++) {
      var hx = rnd(0.15, 0.85) * W, hy = rnd(0.08, 0.42) * H;
      var hrise = heroRise[hh];
      var hsx = hx + rnd(-50, 50);
      P.push({ t: "rock", x: hsx, y: H + 12, px: hsx, py: H + 12, x0: hsx, y0: H + 12, tx: hx, ty: hy,
        born: heroLaunch[hh], life: hrise, col: "#ffd60a" });
      peony(hx, hy, heroTimes[hh], "#ff2d55", true, true, heroLife[hh]);
      crackle(hx + rnd(-60, 60), hy + rnd(-40, 40), heroTimes[hh] + 20);
    }
    var smalls = small ? 12 : 24;
    for (var b = 0; b < smalls; b++) {
      var bx = rnd(0.05, 0.95) * W, by = rnd(0.06, 0.5) * H;
      var at = Math.floor(rnd(0, p2start));
      var rise = Math.floor(rnd(24, 40));
      var sx = bx + rnd(-40, 40);
      var col = pick(FW_COLORS);
      P.push({ t: "rock", x: sx, y: H + 12, px: sx, py: H + 12, x0: sx, y0: H + 12, tx: bx, ty: by,
        born: Math.max(0, at - rise), life: rise, col: "#ffe9a8" });
      peony(bx, by, at, col, false, false);
    }
    var crs = small ? 14 : 30;
    var ctMax = Math.floor(endFrame * 0.85);
    for (var c3 = 0; c3 < crs; c3++) {
      var ct = Math.floor(rnd(40, ctMax)), ctries = 0;
      while (nearHero(ct, 35) && ctries < 30) { ct = Math.floor(rnd(40, ctMax)); ctries++; }
      crackle(rnd(0.05, 0.95) * W, rnd(0.08, 0.6) * H, ct);
    }

    // 彩带：底部空压彩虹炮——左右 2 门炮各 4 轮齐射，碎纸片锥形喷出后缓慢翻转飘落
    var CANNONS = [0.12, 0.88], VOLLEYS = [0, Math.floor(endFrame * 0.14), Math.floor(endFrame * 0.32), Math.floor(endFrame * 0.52)];
    for (var vi = 0; vi < VOLLEYS.length; vi++) {
      for (var ci = 0; ci < CANNONS.length; ci++) {
        var cx2 = CANNONS[ci] * W + rnd(-30, 30), v0 = VOLLEYS[vi] + vi * 10;
        var per = small ? 30 : 60;
        for (var k2 = 0; k2 < per; k2++) {
          var ca = -1.5708 + rnd(-0.62, 0.62), cs = rnd(small ? 8 : 10, small ? 14 : 17);
          P.push({ t: "cf", x: cx2, y: H + 12, px: cx2, py: H + 12,
            vx: Math.cos(ca) * cs * (0.55 + Math.random() * 0.5), vy: Math.sin(ca) * cs,
            born: v0 + Math.floor(rnd(0, 26)), life: Math.floor(rnd(240, 320)),
            rot: rnd(0, 360), vr: rnd(-14, 14), wob: rnd(0.6, 2), ph: rnd(0, 6.28),
            col: pick(RAINBOW), s: rnd(4.5, 8.5), ratio: rnd(0.5, 0.85), al: 0 });
        }
      }
    }

    function drawCf(p) {
      // 碎纸片：宽度随翻转收缩，模拟纸片在空气中翻转飘落
      var w = p.s * Math.max(0.25, Math.abs(Math.cos(frame * 0.12 * p.wob + p.ph)));
      var h = p.s * p.ratio;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot * 0.01745);
      ctx.globalAlpha = p.al;
      ctx.fillStyle = p.col;
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.restore();
    }

    function tick(ts) {
      if (!running) return;
      if (!startT) { startT = ts; lastT = ts; }
      var elapsed = ts - startT;
      var dt = Math.min(3, Math.max(0.1, (ts - lastT) / frameMs));
      lastT = ts;
      frame = elapsed / frameMs;
      if (elapsed >= (endMs || 7000)) {
        running = false;
        ctx.clearRect(0, 0, W, H);
        return;
      }
      ctx.clearRect(0, 0, W, H);
      var i, p, age;
      for (i = 0; i < P.length; i++) {
        p = P[i];
        if (p.t !== "cf" || frame < p.born) continue;
        age = frame - p.born;
        if (age > p.life || p.y > H + 60) { P.splice(i--, 1); continue; }
        p.vy += 0.12 * dt; p.vx *= Math.pow(0.995, dt); p.vy *= Math.pow(0.98, dt);
        p.x += (p.vx + Math.sin(frame * 0.06 * p.wob + p.ph) * 2.2) * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        p.al = age < 8 ? age / 8 : (age > p.life - 60 ? Math.max(0, (p.life - age) / 60) : 1);
        drawCf(p);
      }
      ctx.globalCompositeOperation = "lighter";
      for (i = 0; i < P.length; i++) {
        var q = P[i];
        if (q.t === "cf" || frame < q.born) continue;
        var a3 = frame - q.born;
        if (q.t === "rock") {
          if (a3 > q.life) { P.splice(i--, 1); continue; }
          var rt = a3 / q.life, rp = 1 - Math.pow(1 - rt, 1.9);
          q.px = q.x; q.py = q.y;
          q.x = q.x0 + (q.tx - q.x0) * rp;
          q.y = q.y0 + (q.ty - q.y0) * rp;
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = q.col; ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.moveTo(q.px, q.py); ctx.lineTo(q.x, q.y); ctx.stroke();
          var emitFrame = Math.floor(frame / 2);
          if (q.emitFrame !== emitFrame) {
            q.emitFrame = emitFrame;
            P.push({ t: "em", x: q.x + rnd(-2, 2), y: q.y + rnd(0, 6), px: 0, py: 0,
              vx: rnd(-0.4, 0.4), vy: rnd(0, 0.6), born: frame, life: 16, r: rnd(1, 1.8) });
          }
        } else if (q.t === "fw") {
          if (a3 > q.life) { P.splice(i--, 1); continue; }
          q.px = q.x; q.py = q.y;
          var moveX, moveY;
          if (q.large) {
            // 大烟花：慢速绽放且不定格。基础速度渐减，径向外扩 + 缓降组成实际位移。
            var lp = Math.min(1, a3 / q.life);
            var spread = 0.55 - lp * 0.25;
            var fall = 0.18 + lp * 1.05;
            q.vx *= Math.pow(0.982, dt);
            q.vy *= Math.pow(0.982, dt);
            moveX = (q.vx + q.dirx * spread + q.drift + Math.sin(frame * 0.025 + q.ph) * 0.12) * dt;
            moveY = (q.vy + q.diry * spread + fall) * dt;
            // 任意方向的分量可能互相抵消；对实际位移设可见下限，从算法上消除尾段静止点。
            var moveSpd = Math.sqrt(moveX * moveX + moveY * moveY);
            var minMove = 0.9 * dt;
            if (moveSpd < minMove) {
              if (moveSpd < 0.01) { moveX = q.dirx * 0.3 * dt; moveY = 0.85 * dt; moveSpd = Math.sqrt(moveX * moveX + moveY * moveY); }
              moveX = moveX / moveSpd * minMove;
              moveY = moveY / moveSpd * minMove;
            }
          } else {
            // 小烟花：保留扩散感但整体降速，避免高速粒子铺满画面
            q.vx *= Math.pow(0.99, dt);
            q.vy = q.vy * Math.pow(0.99, dt) + 0.012 * dt;
            moveX = q.vx * dt; moveY = q.vy * dt;
          }
          q.x += moveX; q.y += moveY;
          var spd = Math.sqrt(moveX * moveX + moveY * moveY);
          var ln = Math.min(46, Math.max(8, spd * 6));
          var ux = spd > 0.01 ? moveX / spd : 0, uy = spd > 0.01 ? moveY / spd : 0;
          // 整体无渐隐：全亮度保持到寿命结束帧，同刻熄灭
          ctx.globalAlpha = 1;
          ctx.strokeStyle = q.col; ctx.lineWidth = q.r; ctx.lineCap = "round";
          ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(q.x - ux * ln, q.y - uy * ln); ctx.stroke();
        } else if (q.t === "cr") {
          if (a3 > q.life) { P.splice(i--, 1); continue; }
          q.vx *= Math.pow(0.98, dt); q.vy += 0.012 * dt;
          q.x += q.vx * dt; q.y += q.vy * dt;
          ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(frame * 0.45 + q.ph));
          ctx.fillStyle = "#fff6d8";
          ctx.beginPath(); ctx.arc(q.x, q.y, q.r, 0, 6.29); ctx.fill();
        } else if (q.t === "em") {
          if (a3 > q.life) { P.splice(i--, 1); continue; }
          q.vy += 0.05 * dt;
          q.x += q.vx * dt; q.y += q.vy * dt;
          ctx.globalAlpha = 0.8;
          ctx.fillStyle = "#ffd60a";
          ctx.beginPath(); ctx.arc(q.x, q.y, q.r, 0, 6.29); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function playWinRain(list) {
    if (!list || !list.length) return;
    var host = document.createElement("div");
    host.className = "win-rain";
    var small = window.innerWidth < 640;
    // 标书卡片保底 7 张：新中标不足 7 条时复制同款补齐，避免孤零零一张
    var n = Math.min(list.length, 8);
    var want = Math.max(n, 7), cards = [];
    for (var c2 = 0; c2 < want; c2++) cards.push(list[c2 % n]);
    var lastEnd = 0;
    for (var i = 0; i < cards.length; i++) {
      var w = cards[i];
      var card = document.createElement("div");
      card.className = "win-rain-card";
      card.style.left = (8 + Math.random() * 60).toFixed(1) + "%";
      card.style.animationDelay = (i * 0.28 + Math.random() * 0.2).toFixed(2) + "s";
      lastEnd = Math.max(lastEnd, parseFloat(card.style.animationDelay) + 5.2);
      var amount = Number(w.amount) > 0 ? "，中标金额 " + money(Number(w.amount)) + " 元" : "";
      var products = (w.products || []).slice(0, 2).join("、");
      card.innerHTML = '<span class="r-tag">喜　报</span>' +
        '<div class="r-title">热烈祝贺 ' + esc(w.company || "我司") + ' 中标「' + esc(w.title || "采购项目") + "」</div>" +
        '<div class="r-meta">' + esc(amount + (products ? "　品牌型号：" + products : "")) + "</div>";
      host.appendChild(card);
    }
    // canvas 特效层：大烟花 + 彩带喷泉（卡片已先生成，压在特效之上）
    startWinFx(host, Math.ceil(lastEnd * 1000));
    // "恭喜中标"红色大字：文字直接渲染，自动弹出 → 定格 → 淡出
    var cg = document.createElement("div");
    cg.className = "win-congrats";
    cg.textContent = "恭喜中标";
    host.appendChild(cg);
    document.body.appendChild(host);
    // 标书最后一张落出屏幕的瞬间：红色蒙版与"恭喜中标"同步撤除，烟花继续
    setTimeout(function () {
      host.classList.add("bg-off");
      if (cg.parentNode) cg.parentNode.removeChild(cg);
    }, Math.ceil(lastEnd * 1000) + 40);
    setTimeout(function () { if (host.parentNode) host.parentNode.removeChild(host); }, Math.ceil(lastEnd * 1000) + 250);
  }
  function checkWinRain(d) {
    var wins = (d && d.wins) || [];
    if (!wins.length) return;
    function ymd(d2) { return d2.getFullYear() + "-" + ("0" + (d2.getMonth() + 1)).slice(-2) + "-" + ("0" + d2.getDate()).slice(-2); }
    var todayStr = ymd(new Date());
    var todayWins = wins.filter(function (w) {
      return HISTORICAL_WIN_IDS.indexOf(w.id) < 0 && winDay(w) === todayStr;
    });
    recState.items.forEach(function (r) {
      if (r.manualResult !== "win" || !r.winMarkedAt || ymd(new Date(r.winMarkedAt)) !== todayStr) return;
      todayWins.push({ id: "manual_" + r.id, company: recState.ourCompany || "我司", title: r.title, amount: r.budget || 0, products: [] });
    });
    if (!todayWins.length) return;
    // 每次重新进站/刷新页面播放一次；SPA 内部切换不会重复调用 loadWinTicker
    playRainAfterGate(todayWins.slice(0, 8));
  }
  function loadWinTicker() {
    getJSON("data/wins.json").then(function (d) {
      publicWins = (d && d.wins) || [];
      checkWinRain(d);
      renderWinTicker();
      updateWinsStat();
    }).catch(function () { publicWins = []; renderWinTicker(); updateWinsStat(); });
  }
  // 导航栏「累计中标」：以 wins.json 全量为准（含官方成交公告自动匹配 + wins_manual 外部录入）
  function updateWinsStat() {
    var el = $("st-wins");
    if (el) el.textContent = publicWins.length;
  }

  // ---------- 参与投标记录 ----------
  var REC_KEY = "jiaye_bid_records_v1";
  var OUR_COMPANY_NAMES = ["北京佳业同创科技有限公司", "北京智鑫盛通科技有限公司"];
  var recState = { ourCompany: OUR_COMPANY_NAMES.join("、"), items: [], deals: null, dealsMap: null };
  var recKwTimer = null;

  function recLoad() {
    try {
      var raw = JSON.parse(localStorage.getItem(REC_KEY) || "{}");
      recState.ourCompany = raw.ourCompany || OUR_COMPANY_NAMES.join("、");
      recState.items = Array.isArray(raw.items) ? raw.items : [];
    } catch (e) { recState.ourCompany = OUR_COMPANY_NAMES.join("、"); recState.items = []; }
  }
  function recSave() {
    try { localStorage.setItem(REC_KEY, JSON.stringify({ ourCompany: recState.ourCompany, items: recState.items })); } catch (e) {}
    renderWinTicker();
  }
  function recKey(platform, id) { return platform + "_" + id; }
  function recFind(platform, id) {
    var k = recKey(platform, id);
    for (var i = 0; i < recState.items.length; i++) if (recState.items[i].id === k) return recState.items[i];
    return null;
  }
  function recJoined(platform, id) { return !!recFind(platform, id); }

  function normTitle(t) {
    t = String(t || "").replace(/[（(][^）)]*[）)]/g, "");
    ["采购项目需求公告", "采购需求公告", "需求公告", "采购项目成交公告", "成交公告",
     "反拍采购成交公告", "询价采购成交公告", "框采采购成交公告", "反拍成交公告",
     "反拍", "询价", "框采", "竞价", "采购项目", "采购", "公告", "成交"].forEach(function (m) {
      t = t.split(m).join("");
    });
    return t.replace(/[\s·：:，。、\-—\/（）()"“”]/g, "");
  }

  function recEnsureDeals() {
    if (recState.deals) return Promise.resolve(recState.deals);
    return getJSON("data/deals.json").then(function (d) {
      recState.deals = (d && d.deals) ? d.deals : [];
      recState.dealsMap = {};
      recState.deals.forEach(function (x) {
        var k = x.norm_key || normTitle(x.title);
        (recState.dealsMap[k] = recState.dealsMap[k] || []).push(x);
      });
      return recState.deals;
    }).catch(function () { recState.deals = []; recState.dealsMap = {}; return recState.deals; });
  }

  function recToggle(it) {
    var k = recKey(it.platform, it.id);
    if (recJoined(it.platform, it.id)) {
      recState.items = recState.items.filter(function (r) { return r.id !== k; });
    } else {
      recState.items.unshift({
        id: k,
        platform: it.platform,
        noticeId: String(it.id),
        title: it.title || it.enquiry_name || "",
        buyer: it.purchase_company || it.org_name || "",
        category: it.category || "",
        publish_date: String(it.pub_date || it.publish_date || "").slice(0, 10),
        end_time: it.end_time || "",
        budget_num: it.budget_num != null ? it.budget_num : null,
        joinedAt: Date.now(),
        manualResult: null
      });
    }
    recSave();
    loadList();
    recUpdateBadge();
  }
  function recCancel(id) {
    recState.items = recState.items.filter(function (r) { return r.id !== id; });
    recSave();
    recUpdateBadge();
    renderRecords();
  }

  function recMatches(rec) {
    if (rec.platform !== "zycg") return [];
    if (!recState.dealsMap) return [];
    return recState.dealsMap[normTitle(rec.title)] || [];
  }
  function recCompanyWon(supplier) {
    var s = String(supplier || "").trim();
    return OUR_COMPANY_NAMES.indexOf(s) >= 0;
  }
  function recResultOf(rec) {
    if (rec.manualResult === "win") return "win";
    if (rec.manualResult === "lose") return "lose";
    if (rec.manualResult === "pending") return "pending";
    var ds = recMatches(rec);
    if (!ds.length) return "pending";
    return ds.some(function (x) { return recCompanyWon(x.supplier); }) ? "win" : "lose";
  }

  function recUpdateBadge() {
    var n = recState.items.length;
    if ($("n-records")) $("n-records").textContent = n > 0 ? n : "-";
  }

  function renderRecords() {
    recUpdateBadge();
    var box = $("recordsbox");
    if (!box) return;
    recEnsureDeals().then(function () {
      // 喜报同步：wins.json 中标记录（含 wins_manual 外部录入）合并进参与投标记录，
      // 中标信息全设备可见；localStorage 参与记录优先，按规范化标题去重（2026-11-27）。
      var merged = recState.items.slice();
      var seenT = {};
      merged.forEach(function (r) { seenT[normTitle(r.title)] = 1; });
      (publicWins || []).forEach(function (w) {
        if (!w || !w.id) return;
        if (seenT[normTitle(w.title)]) return;
        seenT[normTitle(w.title)] = 1;
        merged.push({
          id: "win_" + w.id, winSync: true, platform: "win",
          title: w.title, buyer: w.buyer || "", category: "",
          publish_date: w.date || "", manualResult: "win",
          products: w.products || [], joinedAt: 0
        });
      });
      var total = merged.length;
      var withResult = 0, wins = 0;
      merged.forEach(function (r) {
        var res = recResultOf(r);
        if (res === "win" || res === "lose") { withResult++; if (res === "win") wins++; }
      });
      var rate = withResult ? Math.round(wins / withResult * 100) : 0;
      if ($("st-total")) $("st-total").textContent = total;
      if ($("st-active")) $("st-active").textContent = wins;
      if ($("st-latest")) $("st-latest").textContent = rate + "%";

      // 筛选值
      var fCat = ($("rec-cat") && $("rec-cat").value) || "";
      var fMon = ($("rec-mon") && $("rec-mon").value) || "";
      var fKw = (($("rec-kw") && $("rec-kw").value) || "").trim();

      var cats = {}, months = {};
      recState.items.forEach(function (r) {
        if (r.category) cats[r.category] = 1;
        var m = String(r.publish_date || "").slice(0, 7);
        if (m) months[m] = 1;
      });
      var catOpts = '<option value="">全部品类</option>' + Object.keys(cats).sort().map(function (c) {
        return '<option value="' + esc(c) + '"' + (fCat === c ? " selected" : "") + ">" + esc(c) + "</option>";
      }).join("");
      var monOpts = '<option value="">全部月份</option>' + Object.keys(months).sort().reverse().map(function (m) {
        return '<option value="' + esc(m) + '"' + (fMon === m ? " selected" : "") + ">" + esc(m) + "</option>";
      }).join("");

      var list = merged.filter(function (r) {
        if (fCat && r.category !== fCat) return false;
        if (fMon && String(r.publish_date || "").slice(0, 7) !== fMon) return false;
        if (fKw && (r.title + " " + r.buyer + " " + r.category).toLowerCase().indexOf(fKw.toLowerCase()) < 0) return false;
        return true;
      });

      var html = "";
      html += '<div class="rec-head">' +
        '<div class="rec-note"><b>我方中标识别主体：</b>' + esc(OUR_COMPANY_NAMES.join("、")) + '。系统按工商全称精确匹配官方成交结果；匹配成功自动标记「我方中标」并发布全站滚动喜报。</div>' +
        "</div>";

      html += '<div class="rec-stats">' +
        '<div class="rec-stat"><b>' + total + '</b><span>参与项目</span></div>' +
        '<div class="rec-stat"><b>' + withResult + '</b><span>已出结果</span></div>' +
        '<div class="rec-stat"><b>' + wins + '</b><span>我方中标</span></div>' +
        '<div class="rec-stat"><b>' + rate + '%</b><span>中标率</span></div>' +
        "</div>";

      html += '<div class="rec-filters">' +
        '<select id="rec-cat">' + catOpts + "</select>" +
        '<select id="rec-mon">' + monOpts + "</select>" +
        '<input id="rec-kw" type="text" placeholder="搜索项目 / 采购方 / 品类" value="' + esc(fKw) + '">' +
        "</div>";

      if (!list.length) {
        html += '<div class="rec-empty">暂无参与记录。回到「央采询价招投标」或「保利集团招标」，点卡片上的「＋ 参与投标」即可归档到此处。</div>';
      } else {
        list.forEach(function (r) {
          var res = recResultOf(r);
          var ds = recMatches(r);
          var resBadge = res === "win" ? '<span class="rec-badge win">我方中标</span>'
            : res === "lose" ? '<span class="rec-badge lose">未中标</span>'
            : '<span class="rec-badge pending">待出结果</span>';
          var REC_PLAT_NAME = { zycg: "央采", rail: "国铁", poly: "保利", nr: "兵工七采", win: "喜报同步" };
    var platName = REC_PLAT_NAME[r.platform] || (r.platform || "其他");
          var moneyTxt = r.budget_num != null ? "预算 " + money(r.budget_num) + " 元" : "";

          html += '<div class="rec-card" data-id="' + esc(r.id) + '">' +
            '<div class="rec-card-top">' +
              '<span class="tag plat">' + platName + "</span>" +
              (r.category ? '<span class="tag cat">' + esc(r.category) + "</span>" : "") +
              '<span class="rec-date">发布 ' + esc(r.publish_date || "—") + "</span>" +
              (r.budget_num != null ? '<span class="rec-budget">' + moneyTxt + "</span>" : "") +
              resBadge +
            "</div>" +
            '<div class="rec-title">' + esc(r.title) + "</div>" +
            '<div class="rec-meta">采购方 ' + esc(r.buyer || "—") + " · " +
              (r.winSync ? "喜报同步 " + esc(r.publish_date || "") : "参与于 " + esc(new Date(r.joinedAt).toLocaleString("zh-CN"))) + "</div>";

          // 中标详情（查漏补缺）
          if (ds.length) {
            var uniq = {};
            ds.forEach(function (x) {
              var sk = (x.supplier || "未知") + "|" + (x.brand || "") + "|" + (x.model || "");
              (uniq[sk] = uniq[sk] || []).push(x);
            });
            html += '<div class="rec-deals">';
            Object.keys(uniq).forEach(function (sk) {
              var arr = uniq[sk];
              var first = arr[0];
              var totalAmt = arr.reduce(function (s, x) {
                var amt = Number(x.amount);
                if (!(amt > 0)) amt = (Number(x.unit_price) || 0) * (Number(x.qty) || 0);
                return s + amt;
              }, 0);
              var items = arr.map(function (x) {
                return esc(x.product || "") + " " + esc((x.brand || "") + " " + (x.model || "")).trim() +
                  " ×" + (x.qty != null ? x.qty : "—") + " @ " + (x.unit_price != null ? money(x.unit_price) : "—") + " 元";
              }).join("；");
              html += '<div class="rec-deal">' +
                '<div class="rec-deal-line"><b>中标公司：</b>' + esc(first.supplier || "—") +
                (recCompanyWon(first.supplier) ? '<span class="rec-badge win">我方</span>' : "") + "</div>" +
                '<div class="rec-deal-line"><b>成交明细：</b>' + items + "</div>" +
                '<div class="rec-deal-line"><b>成交合计：</b>' + money(totalAmt) + " 元" +
                (first.date ? "（" + esc(first.date) + "）" : "") + "</div>" +
                (first.notice_id ? '<button type="button" class="rec-view" data-notice="' + esc(first.notice_id) + '">查看成交公告原文</button>' : "") +
                "</div>";
            });
            html += "</div>";
          }

          if (r.winSync) {
            // 喜报同步记录只读：不允许手动标注/取消（数据源是 wins.json，改动应走 wins_manual.json）
            html += '<div class="rec-meta">该记录来自中标喜报同步（wins.json），只读展示；如需修改请更新 data/wins_manual.json。</div>';
          } else {
            html += '<div class="rec-actions">' +
              '<label class="rec-manual">手动标注结果：<select class="rec-result-sel" data-id="' + esc(r.id) + '">' +
                '<option value="auto"' + (r.manualResult == null ? " selected" : "") + ">自动判定</option>" +
                '<option value="win"' + (r.manualResult === "win" ? " selected" : "") + ">我方中标</option>" +
                '<option value="lose"' + (r.manualResult === "lose" ? " selected" : "") + ">未中标</option>" +
                '<option value="pending"' + (r.manualResult === "pending" ? " selected" : "") + ">待出结果</option>" +
                "</select></label>" +
              '<button type="button" class="rec-cancel" data-id="' + esc(r.id) + '">取消参与</button>' +
              "</div>";
          }
          html += "</div>";
        });
      }

      box.innerHTML = html;
      // 绑定
      if ($("rec-cat")) $("rec-cat").addEventListener("change", renderRecords);
      if ($("rec-mon")) $("rec-mon").addEventListener("change", renderRecords);
      if ($("rec-kw")) $("rec-kw").addEventListener("input", function (e) {
        var el = e.target;
        clearTimeout(recKwTimer);
        recKwTimer = setTimeout(function () {
          renderRecords();
          var ni = $("rec-kw");
          if (ni && el.value) { ni.focus(); try { ni.setSelectionRange(el.value.length, el.value.length); } catch (err) {} }
        }, 350);
      });
      Array.prototype.forEach.call(box.querySelectorAll(".rec-result-sel"), function (s) {
        s.addEventListener("change", function () {
          var rec = null;
          for (var i = 0; i < recState.items.length; i++) if (recState.items[i].id === s.dataset.id) { rec = recState.items[i]; break; }
          if (!rec) return;
          rec.manualResult = s.value === "auto" ? null : s.value;
          if (rec.manualResult === "win") rec.winMarkedAt = rec.winMarkedAt || Date.now();
          else delete rec.winMarkedAt;
          recSave();
          renderRecords();
          renderWinTicker();
        });
      });
      Array.prototype.forEach.call(box.querySelectorAll(".rec-view"), function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          openMallNotice(b.dataset.notice);
        });
      });
      Array.prototype.forEach.call(box.querySelectorAll(".rec-cancel"), function (b) {
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          recCancel(b.dataset.id);
        });
      });
    });
  }

  // ---------- 事件 ----------
  document.querySelectorAll(".plat").forEach(function (b) {
    b.addEventListener("click", function () { setPlatform(b.dataset.plat, true); });
  });

  // 侧栏折叠（方案D）：默认瘦身 214px，可收成 64px 图标条；记忆在 localStorage。
  // 折叠态靠 CSS :hover::after 读 data-label 出浮层，这里只负责补标签与状态。
  var SIDE_KEY = "jiaye_side_collapsed";
  function sideApply(on) {
    document.body.classList.toggle("side-collapsed", on);
    if (typeof sideSyncTitles === "function") sideSyncTitles();
    if (on) { var st = document.querySelector(".side-tip"); if (st) st.classList.remove("on"); }
    var t = $("side-toggle");
    if (t) {
      t.setAttribute("aria-expanded", on ? "false" : "true");
      t.setAttribute("aria-label", on ? "展开侧栏" : "收起侧栏");
      t.title = on ? "展开侧栏" : "收起侧栏";
    }
  }
  // 浮层单例挂 body：侧栏 overflow-x:hidden 会裁掉子元素伪元素，必须脱离滚动容器
  var sideTip = document.createElement("div");
  sideTip.className = "side-tip";
  document.body.appendChild(sideTip);
  function sideTipHide() { sideTip.classList.remove("on"); }
  document.querySelectorAll(".plat").forEach(function (b) {
    var lab = b.querySelector(".plat-label");
    if (lab) {
      var txt = (lab.textContent || "").trim();
      b.setAttribute("data-label", txt);
      b.addEventListener("mouseenter", function () {
        if (!document.body.classList.contains("side-collapsed")) return;
        var r = b.getBoundingClientRect();
        sideTip.textContent = txt;
        sideTip.style.left = (r.right + 8) + "px";
        sideTip.style.top = (r.top + r.height / 2) + "px";
        sideTip.style.transform = "translateY(-50%)";
        sideTip.classList.add("on");
      });
      b.addEventListener("mouseleave", sideTipHide);
    }
  });
  // 折叠态不再需要原生 title（避免与浮层重复），展开态保留原生提示
  function sideSyncTitles() {
    var on = document.body.classList.contains("side-collapsed");
    document.querySelectorAll(".plat").forEach(function (b) {
      if (on) b.removeAttribute("title");
      else if (b.dataset.label) b.title = b.dataset.label;
    });
  }
  try { sideApply(localStorage.getItem(SIDE_KEY) === "1"); } catch (e) { sideApply(false); }
  var sideToggle = $("side-toggle");
  if (sideToggle) {
    sideToggle.addEventListener("click", function () {
      var on = !document.body.classList.contains("side-collapsed");
      sideApply(on);
      try { localStorage.setItem(SIDE_KEY, on ? "1" : "0"); } catch (e) {}
    });
  }
  window.addEventListener("hashchange", function () {
    var p = platFromHash();
    if (p !== plat) setPlatform(p, false);
  });
  Array.prototype.forEach.call(document.querySelectorAll(".rail-source-btn"), function (b) {
    b.addEventListener("click", function () {
      if (b.classList.contains("zycg-source-btn")) return;  // 央采子来源单独处理
      if (b.classList.contains("zm-source-btn")) return;    // 中煤子板块单独处理
      state.railSource = b.dataset.source || "";
      state.page = 1;
      document.querySelectorAll(".rail-source-btn").forEach(function (x) {
        if (!x.classList.contains("zycg-source-btn") && !x.classList.contains("zm-source-btn")) x.classList.toggle("on", x === b);
      });
      loadList();
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll(".zm-source-btn"), function (b) {
    b.addEventListener("click", function () {
      state.zmSource = b.dataset.source || "";
      state.zmCol = "";
      state.page = 1;
      document.querySelectorAll(".zm-source-btn").forEach(function (x) { x.classList.toggle("on", x === b); });
      loadList();
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll(".zycg-source-btn"), function (b) {
    b.addEventListener("click", function () {
      state.zycgSource = b.dataset.source || "";
      state.page = 1;
      document.querySelectorAll(".zycg-source-btn").forEach(function (x) { x.classList.toggle("on", x === b); });
      loadList();
    });
  });
  $("f-search").addEventListener("click", function () {
    state.filters = currentFilters(); state.page = 1; loadList();
  });
  ["f-keyword"].forEach(function (id) {
    if ($(id)) $(id).addEventListener("keydown", function (e) {
      if (e.key === "Enter") { state.filters = currentFilters(); state.page = 1; loadList(); }
    });
  });
  // 央采 / 保利 / 国铁：切换品类后立即筛选并跳到结果第 1 页，无需再点「查询」
  $("f-category").addEventListener("change", function () {
    if (plat !== "zycg" && plat !== "poly" && plat !== "rail") return;
    state.filters = currentFilters(); state.page = 1; loadList();
  });
  $("f-it").addEventListener("change", function () {
    state.filters = currentFilters(); state.page = 1; loadList();
  });
  // 自定义公告日期日历：只允许点击有公告的日期
  $("f-date-btn").addEventListener("click", function (e) {
    e.stopPropagation();
    $("date-pop").classList.toggle("hide");
    renderDateCalendar();
  });
  $("date-pop").addEventListener("click", function (e) { e.stopPropagation(); });
  $("date-prev").addEventListener("click", function () { shiftDateMonth(-1); });
  $("date-next").addEventListener("click", function () { shiftDateMonth(1); });
  $("date-clear").addEventListener("click", function () {
    $("f-date").value = ""; $("f-date-btn").textContent = "选择公告日期";
    $("date-pop").classList.add("hide"); state.filters = currentFilters(); state.page = 1; loadList();
  });
  document.addEventListener("click", function () { $("date-pop").classList.add("hide"); });
  $("f-reset").addEventListener("click", function () {
    ["f-keyword", "f-date"].forEach(function (i) { if ($(i)) $(i).value = ""; });
    if ($("f-date-btn")) $("f-date-btn").textContent = "选择公告日期";
    if ($("date-pop")) $("date-pop").classList.add("hide");
    $("f-category").value = ""; $("f-status").value = ""; $("f-it").checked = false;
    state.filters = {}; state.page = 1; state.picked = {}; loadList();
  });
  $("pg-prev").addEventListener("click", function () {
    if (state.page > 1) { state.page--; loadList(); window.scrollTo(0, 0); }
  });
  $("pg-next").addEventListener("click", function () {
    state.page++; loadList(); window.scrollTo(0, 0);
  });
  $("sel-all").addEventListener("change", function () {
    var on = $("sel-all").checked;
    document.querySelectorAll(".card").forEach(function (el) {
      if (on) state.picked[el.dataset.id] = true; else delete state.picked[el.dataset.id];
    });
    syncPickUI();
  });
  $("btn-zip").addEventListener("click", downloadZip);
  $("d-close").addEventListener("click", closeDetail);
  $("overlay").addEventListener("click", function (e) { if (e.target === $("overlay")) closeDetail(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeDetail(); });

  // ---------- 内部协作 CRM（二级密码 API 级防护，KV 云端同步） ----------
  var CRM_STAGES = ["线索", "跟进中", "已投标", "中标", "丢单"];
  // 必须与后端 SOURCES 完全一致：兵工七采已下架，留着会让后端静默改写成"其他"
  var CRM_SOURCES = ["央采", "国铁", "保利", "欣奕华", "中化", "其他"];
  var CRM_OPP_STAGES = ["初步接触", "需求确认", "方案报价", "投标中", "赢单", "输单", "暂停"];
  // 加权预测用的默认成交概率：只是把阶段折算成期望值，不代表承诺
  var CRM_OPP_W = { 初步接触: 0.1, 需求确认: 0.25, 方案报价: 0.4, 投标中: 0.6, 赢单: 1, 输单: 0, 暂停: 0 };
  var CRM_KB_CATS = ["制度流程", "产品知识", "投标经验", "常用资料", "客户洞察", "其他"];

  var crmState = { records: [], opps: [], view: "home", editing: null, editingOpp: null,
    calYm: "", calDay: "", sugCache: null, oppFilter: "", oppPre: null, visitFail: false,
    yearGoal: null, yearGoalCanEdit: false, yearGoalEdit: false };

  function crmToken() {
    try { return sessionStorage.getItem("jiaye_crm_token"); } catch (e) { return null; }
  }
  function crmSetToken(t) {
    try {
      if (t) sessionStorage.setItem("jiaye_crm_token", t);
      else {
        sessionStorage.removeItem("jiaye_crm_token");
        sessionStorage.removeItem("jiaye_crm_role");
        sessionStorage.removeItem("jiaye_crm_name");
      }
    } catch (e) {}
  }
  function crmRole() { try { return sessionStorage.getItem("jiaye_crm_role"); } catch (e) { return null; } }
  // 数据可见范围：主管理员 + 被授予管理权限的成员。账号管理（审批/停用/改主密码）仍只认 admin。
  function crmSeeAll() { var r = crmRole(); return r === "admin" || r === "manager"; }
  function crmName() { try { return sessionStorage.getItem("jiaye_crm_name"); } catch (e) { return null; } }
  // 登录身份（admin 或成员邮箱），与后端 owner 字段同口径，用于权限比对
  function crmEmail() { try { return sessionStorage.getItem("jiaye_crm_email") || ""; } catch (e) { return ""; } }
  function crmApi(action, body) {
    var b = { action: action };
    if (body) Object.keys(body).forEach(function (k) { b[k] = body[k]; });
    var headers = { "Content-Type": "application/json" };
    var t = crmToken();
    if (t && action !== "auth") headers["x-crm-token"] = t;
    return fetch("api/crm", { method: "POST", headers: headers, body: JSON.stringify(b) }).then(function (r) {
      if (r.status === 403 && action !== "auth") {
        crmSetToken(null);
        throw new Error("auth expired");
      }
      return r.json().then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || "HTTP " + r.status);
        return d;
      });
    });
  }
  // 官网核验选型 API（api/ai）：与 crmApi 同鉴权（x-crm-token），密钥只存服务端
  function aiApi(action, body) {
    var b = { action: action };
    if (body) Object.keys(body).forEach(function (k) { b[k] = body[k]; });
    var headers = { "Content-Type": "application/json" };
    var t = crmToken();
    if (t) headers["x-crm-token"] = t;
    return fetch("api/ai", { method: "POST", headers: headers, body: JSON.stringify(b) }).then(function (r) {
      if (r.status === 403) { crmSetToken(null); throw new Error("auth expired"); }
      // 先取文本再解析：平台超时/错误页是 HTML，直接 r.json() 只会报
      // 「Unexpected token '<'」把真实原因（HTTP 524/500）盖掉
      return r.text().then(function (txt) {
        var d = null;
        try { d = JSON.parse(txt); } catch (e) { }
        if (!d) {
          var hint = r.status === 524 ? "（平台超时，出站调用挂住）" :
            (r.status >= 500 ? "（服务端错误页）" : "");
          throw new Error("接口返回非 JSON（HTTP " + r.status + "）" + hint +
            "，请稍后重试；若持续出现请截图报错文案");
        }
        if (!d.ok) throw new Error(d.error || "HTTP " + r.status);
        return d;
      });
    });
  }
  function crmStageCls(s) {
    return { "线索": "lead", "跟进中": "doing", "已投标": "bid", "中标": "won", "丢单": "lost" }[s] || "lead";
  }
  function crmSizeTxt(n) {
    if (!n) return "";
    if (n > 1048576) return (n / 1048576).toFixed(1) + " MB";
    if (n > 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  }
  function crmMime(name) {
    var ext = String(name || "").split(".").pop().toLowerCase();
    return ({ pdf: "application/pdf", doc: "application/msword",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", txt: "text/plain" }[ext]) || "application/octet-stream";
  }

  // ===== 内部协作 CRM：全屏独立应用（body.crm-app-on 时隐藏主站 chrome） =====
  function crmAppOn(on) {
    try {
      document.body.classList.toggle("crm-app-on", !!on);
      if (on) window.scrollTo(0, 0);
    } catch (e) {}
  }

  function crmDispatch(box) {
    var v = crmState.view || "home";
    var isAdmin = crmRole() === "admin";
    if (v === "home") crmRenderHome(box);
    else if (v === "opps") crmRenderOpps(box);
    else if (v === "opp_board") crmRenderOppBoard(box);
    else if (v === "opp_stats") crmRenderOppStats(box);
    else if (v === "opp_edit") crmRenderOppEditor(box, crmState.editingOpp);
    else if (v === "suggest") crmRenderSuggest(box);
    else if (v === "dup") crmRenderDup(box);
    else if (v === "goals" && isAdmin) crmRenderGoals(box);
    else if (v === "feed" && isAdmin) crmRenderFeed(box);
    else if (v === "members" && isAdmin) crmRenderMembers(box);
    else if (v === "passwd" && isAdmin) crmRenderPasswd(box);
    else if (v === "aikey" && isAdmin) crmRenderAiKey(box);
    else if (v === "usage" && isAdmin) crmRenderUsage(box);
    else if (v === "visits" && crmSeeAll()) crmRenderVisits(box);
    else if (v === "verify") crmRenderVerify(box);
    else if (v === "editor") {
      var rec = null;
      for (var i = 0; i < crmState.records.length; i++) {
        if (crmState.records[i].id === crmState.editing) { rec = crmState.records[i]; break; }
      }
      crmRenderEditor(box, rec);
    } else if (v === "kb_dingtalk") crmRenderKnowledge(box);
    else if (v === "kb_all") crmRenderKnowledge(box);
    else if (v === "kb_private") crmRenderKB(box, "private");
    else if (v === "kb_edit") crmRenderKBEditor(box, crmState.editingKB);

    else if (v === "users") crmRenderUsers(box);
    else if (v === "trash") crmRenderTrash(box);
    else crmRenderList(box);
  }

  // ---------- 官网核验选型：只在内部协作侧栏内提供 ----------
  // 2026-12-29 用户要求：外层公开看板不得出现选型入口，避免任何能过访问门的人都能用、产生费用。
  // 外层导航按钮、#verify 路由、verifybox 容器与外层渲染函数已全部移除，仅保留侧栏入口。

  // 核验面板 HTML：内部协作侧栏专用
  function verifyPanelHtml(d) {
    var checks = (d.registry || []).map(function (m) {
      return '<label class="verify-model"><input type="checkbox" data-mid="' + esc(m.id) + '"' +
        (m.source_type === "official" ? " checked" : "") + '>' +
        '<span class="verify-model-name">' + esc(m.brand + " " + m.model) + "</span>" +
        '<span class="verify-model-cpu">' + esc(m.cpu) + "</span>" +
        (m.origin === "web" ? '<span class="verify-src ok">全网发现 ' + esc(m.added_at || "") + "</span>" : "") +
        '<a class="verify-model-link" href="' + esc(m.url) + '" target="_blank">官网</a></label>';
    }).join("");
    var keyNote = d.configured ? "" :
      '<div class="verify-warn">管理员尚未配置 DeepSeek 密钥，暂无法核验。请到「设置 → 模型密钥」配置。</div>';
    return '<div class="verify-wrap">' +
      '<div class="verify-head"><div class="verify-title">官网核验选型</div>' +
      '<div class="verify-sub">粘贴采购需求 → 勾选型号 → 真打开品牌官网规格页 → 大模型逐条比对。' +
      '参数只来自官网原文，模型不编造；抓不到原文的标「未核验」。技术匹配 ≠ 能供货。</div></div>' +
      keyNote +
      '<div class="verify-form">' +
      '<label class="verify-lab">采购需求文本<textarea id="verify-req" rows="7" placeholder="粘贴采购公告里的技术参数要求，例如：CPU 不低于八核、内存≥16GB、固态硬盘≥512GB、须支持银河麒麟桌面操作系统……"></textarea></label>' +
      '<div class="verify-lab">或上传需求附件（最多 4 个，单个 ≤10MB）</div>' +
      '<div class="verify-upload">' +
      '<input type="file" id="verify-files" multiple accept=".txt,.md,.csv,.json,.xls,.xlsx,.pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.gif,.webp">' +
      '<div class="verify-note">支持 jpg/png/gif/webp 图片、txt/md/csv/json 文本、xls/xlsx 表格、pdf/doc/docx/ppt/pptx 文档。' +
      '图片、文本、表格、文档均可直接上传，解析后并入需求一起核验。</div>' +
      '<div id="verify-att-list"></div></div>' +
      '<div class="verify-lab">核验方式</div>' +
      '<div class="verify-modes">' +
      '<label class="verify-mode"><input type="radio" name="vmode" value="reg" checked><span>登记表型号</span>' +
      '<em>已验证官网页，快速核验</em></label>' +
      '<label class="verify-mode"><input type="radio" name="vmode" value="web"><span>全网找型号</span>' +
      '<em>任意品牌任意型号，现场搜索官网比对</em></label>' +
      "</div>" +
      '<div id="verify-web-box" class="hide">' +
      '<div class="verify-note">这里内嵌了一个<b>选型智能体</b>（带角色定位）。你把文字、文档或截图传上来，' +
      '它自己判断要不要联网、自己去查厂商官网、自己写结论——按采购条目给【首选/次选/备选+具体厂商型号】、' +
      '已核实依据、待核实差距、★刚性条款判定，以及建议向厂商澄清的清单。</div></div>' +
      '<div id="verify-reg-box">' +
      '<div class="verify-lab">选择要核验的型号（最多 4 个）</div>' +
      '<div class="verify-models">' + checks + "</div></div>" +
      '<div class="verify-actions"><button type="button" class="crm-btn primary" id="verify-run">开始核验</button>' +
      '<span id="verify-st" class="crm-save-status"></span></div>' +
      '<div class="verify-note">说明：每次核验会真实打开所选型号的官网规格页并调用大模型，耗时约 10~30 秒；' +
      '按身份限速每小时 20 次。结论附官网原文出处，投标前仍须人工对照采购附件逐条复核。</div>' +
      "</div>" +
      '<div id="verify-result"></div>' +
      "</div>";
  }

  // 附件状态：每次渲染面板重置，避免上一次的文件串到下一次核验
  var verifyAtts = { file_ids: [], images: [], items: [] };
  function renderVerifyAtts() {
    var el = $("verify-att-list");
    if (!el) return;
    el.innerHTML = verifyAtts.items.map(function (a, i) {
      return '<div class="verify-att"><span>' + esc(a.name) + "</span>" +
        '<span class="verify-src ok">' + (a.kind === "image" ? "图片已识别" : (a.kind === "text" ? "已并入文本" : "已解析")) + "</span>" +
        '<button type="button" class="crm-u-act no" data-attdel="' + i + '">移除</button></div>';
    }).join("");
    el.querySelectorAll("button[data-attdel]").forEach(function (b) {
      b.addEventListener("click", function () {
        var i = Number(b.dataset.attdel);
        var a = verifyAtts.items[i];
        if (a.kind === "file_id") verifyAtts.file_ids = verifyAtts.file_ids.filter(function (x) { return x !== a.ref; });
        if (a.kind === "image") verifyAtts.images = verifyAtts.images.filter(function (x) { return x !== a.ref; });
        verifyAtts.items.splice(i, 1);
        renderVerifyAtts();
      });
    });
  }
  function bindVerifyUpload(box) {
    var inp = $("verify-files");
    if (!inp) return;
    verifyAtts = { file_ids: [], images: [], items: [] };
    renderVerifyAtts();
    inp.addEventListener("change", function () {
      var files = [].slice.call(inp.files || []);
      var st = $("verify-st");
      files.forEach(function (f) {
        if (verifyAtts.items.length >= 4) { if (st) { st.textContent = "最多 4 个附件"; st.style.color = "#c0392b"; } return; }
        if (f.size > 10 * 1024 * 1024) { if (st) { st.textContent = f.name + " 超过 10MB，已跳过"; st.style.color = "#c0392b"; } return; }
        var rd = new FileReader();
        rd.onload = function () {
          var b64 = String(rd.result).split(",")[1] || "";
          aiApi("upload", { filename: f.name, mime: f.type, data_b64: b64 })
            .then(function (r) {
              if (r.kind === "text") {
                var ta = $("verify-req");
                if (ta) { ta.value = (ta.value ? ta.value + "\n\n" : "") + r.text; }
                verifyAtts.items.push({ name: f.name, kind: "text", paid: false });
              } else if (r.kind === "image") {
                verifyAtts.images.push(r.data_url);
                verifyAtts.items.push({ name: f.name, kind: "image", paid: false, ref: r.data_url });
              } else {
                verifyAtts.file_ids.push(r.file_id);
                verifyAtts.items.push({ name: f.name, kind: "file_id", paid: r.paid, ref: r.file_id });
              }
              renderVerifyAtts();
              if (st) { st.textContent = "已解析 " + verifyAtts.items.length + " 个附件"; st.style.color = "#27ae60"; }
            }).catch(function (e) {
              if (st) { st.textContent = f.name + " 解析失败：" + e.message; st.style.color = "#c0392b"; }
            });
        };
        rd.readAsDataURL(f);
      });
      inp.value = "";
    });
  }

  function bindVerifyPanel(box) {
    var run = $("verify-run");
    if (!run) return;
    bindVerifyUpload(box);
    box.querySelectorAll("input[name=vmode]").forEach(function (rd) {
      rd.addEventListener("change", function () {
        var web = box.querySelector("input[name=vmode]:checked").value === "web";
        $("verify-web-box").classList.toggle("hide", !web);
        $("verify-reg-box").classList.toggle("hide", web);
      });
    });
    run.addEventListener("click", function () {
      var req = $("verify-req");
      if (!req) return;
      var text = req.value.trim();
      var modeEl = box.querySelector("input[name=vmode]:checked");
      var isWeb = modeEl && modeEl.value === "web";
      var st = $("verify-st");
      var hasAtt = verifyAtts.file_ids.length > 0 || verifyAtts.images.length > 0;
      if (text.length < 10 && !hasAtt) { st.textContent = "请粘贴需求或上传需求文档/截图"; st.style.color = "#c0392b"; return; }
      if (isWeb) {
        // 顾问式选型：拆条目 → 逐条目搜官网 → 优先级排序推荐（用户要求，替代旧条款矩阵）
        runAdvisory(text, st, run);
        return;
      }
      var ids = [].slice.call(box.querySelectorAll("input[data-mid]:checked")).map(function (c) { return c.dataset.mid; });
      if (!ids.length) { st.textContent = "请勾至少一个型号"; st.style.color = "#c0392b"; return; }
      if (ids.length > 4) { st.textContent = "最多选 4 个型号"; st.style.color = "#c0392b"; return; }
      st.textContent = "正在抓官网页并比对…"; st.style.color = "";
      run.disabled = true;
      aiApi("compare", { requirement: text, models: ids, file_ids: verifyAtts.file_ids, images: verifyAtts.images }).then(function (r) {
        run.disabled = false;
        st.textContent = "核验完成"; st.style.color = "#27ae60";
        renderVerifyResult(r);
      }).catch(function (e) {
        run.disabled = false;
        st.textContent = "核验失败：" + e.message; st.style.color = "#c0392b";
      });
    });
  }

  // 内部协作侧栏「选型」：与外部入口共用面板，登录态已在全屏应用内建立
  function crmRenderVerify(box) {
    crmState.view = "verify";
    aiApi("key_status").then(function (d) {
      if (plat !== "crm") return;
      box.innerHTML = crmFrame("verify", verifyPanelHtml(d));
      crmBindFrame(box);
      bindVerifyPanel(box);
    }).catch(function (e) {
      box.innerHTML = crmFrame("verify", '<div class="verify-warn">加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  // 核验结果：逐型号逐条款，附官网原文证据与出处链接；未抓取/无法核验明确标注
  // ===== 内嵌选型智能体：一次调用产出 Markdown 报告（不经手工流水线）=====
  // 渲染前先整体转义，再按 Markdown 规则还原有限标签，避免模型输出注入。
  function mdToHtml(md) {
    var s = esc(String(md || ""));
    var lines = s.split(/\r?\n/);
    var out = [], inUl = false, inTable = false;
    function closeBlocks() {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inTable) { out.push("</tbody></table>"); inTable = false; }
    }
    function fmt(t) {
      return t.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
    }
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      if (!ln) { closeBlocks(); continue; }
      var hm = ln.match(/^(#{1,6})\s+(.*)$/);
      if (hm) { closeBlocks(); out.push("<h" + (hm[1].length + 2) + ">" + fmt(hm[2]) + "</h" + (hm[1].length + 2) + ">"); continue; }
      if (/^\|/.test(ln) && /\|/.test(ln.slice(1))) {
        var cells = ln.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return c.trim(); });
        if (/^[\s|:-]+$/.test(ln)) continue;                  // 分隔行
        if (!inTable) { closeBlocks(); inTable = true; out.push('<table class="verify-table"><tbody>'); }
        out.push("<tr>" + cells.map(function (c) { return "<td>" + fmt(c) + "</td>"; }).join("") + "</tr>");
        continue;
      }
      if (/^[-*•]\s+/.test(ln)) {
        if (!inUl) { closeBlocks(); inUl = true; out.push("<ul>"); }
        out.push("<li>" + fmt(ln.replace(/^[-*•]\s+/, "")) + "</li>"); continue;
      }
      closeBlocks();
      out.push("<p>" + fmt(ln) + "</p>");
    }
    closeBlocks();
    return out.join("");
  }

  var advisorState = { report: "", sources: [], cost: null };
  function runAdvisory(text, st, run) {
    run.disabled = true; st.style.color = "";
    st.textContent = "选型智能体正在联网核实与分析…约 30~100 秒";
    advisorState = { report: "", sources: [], cost: null };
    aiApi("advisor", { requirement: text, file_ids: verifyAtts.file_ids, images: verifyAtts.images })
      .then(function (r) {
        run.disabled = false;
        advisorState.report = r.report || "";
        advisorState.sources = r.sources || [];
        advisorState.cost = r.cost || null;
        st.textContent = "选型完成";
        st.style.color = "#27ae60";
        renderAdvisory();
      }).catch(function (e) {
        run.disabled = false;
        st.textContent = "选型失败：" + e.message; st.style.color = "#c0392b";
      });
  }

  // ---- 报告导出：Excel（JSZip 写 OOXML）与 PDF（浏览器打印为 PDF）----
  function xmlEsc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  // 把二维数组写成标准 xlsx 字节（inlineStr 无需 sharedStrings）
  function xlsxBlob(rows, sheetName) {
    var colName = function (n) {
      var s = "";
      n = n + 1;
      while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
      return s;
    };
    var sheetRows = rows.map(function (row, ri) {
      return '<row r="' + (ri + 1) + '">' + row.map(function (v, ci) {
        return '<c r="' + colName(ci) + (ri + 1) + '" t="inlineStr"><is><t xml:space="preserve">' +
          xmlEsc(v) + "</t></is></c>";
      }).join("") + "</row>";
    }).join("");
    var sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      sheetRows + "</sheetData></worksheet>";
    var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="' + xmlEsc(sheetName || "Sheet1") + '" sheetId="1" r:id="rId1"/></sheets></workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>';
    var zip = new JSZip();
    zip.file("[Content_Types].xml", ct);
    zip.file("_rels/.rels", rootRels);
    zip.file("xl/workbook.xml", wb);
    zip.file("xl/_rels/workbook.xml.rels", wbRels);
    zip.file("xl/worksheets/sheet1.xml", sheet);
    return zip.generateAsync({ type: "blob",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  // 报告正文 → 二维表（Markdown 表格行拆成单元格，标题与列表按一列输出）
  function reportToRows(md) {
    var rows = [["选型报告", new Date().toLocaleString()]];
    String(md || "").split(/\r?\n/).forEach(function (ln) {
      var t = ln.trim();
      if (!t) return;
      if (/^\|/.test(t)) {
        if (/^[\s|:-]+$/.test(t)) return;
        rows.push(t.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) {
          return c.trim().replace(/\*\*/g, "");
        }));
        return;
      }
      var hm = t.match(/^#{1,6}\s+(.*)$/);
      if (hm) { rows.push([hm[1].replace(/\*\*/g, "")]); return; }
      if (/^[-*•]\s+/.test(t)) { rows.push([t.replace(/^[-*•]\s+/, "").replace(/\*\*/g, "")]); return; }
      rows.push([t.replace(/\*\*/g, "")]);
    });
    return rows;
  }
  function downloadAdvisorXlsx() {
    if (typeof JSZip === "undefined") { alert("导出组件未加载，请强刷页面后重试"); return; }
    var rows = reportToRows(advisorState.report);
    if (advisorState.sources && advisorState.sources.length) {
      rows.push(["参考来源"]);
      advisorState.sources.forEach(function (s, i) { rows.push([String(i + 1) + ". " + (s.title || ""), s.url || ""]); });
    }
    xlsxBlob(rows, "选型报告").then(function (blob) {
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "选型报告_" + new Date().toISOString().slice(0, 10) + ".xlsx";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    }).catch(function (e) { alert("导出失败：" + e.message); });
  }
  // PDF：打开排版好的打印页，用浏览器「另存为 PDF」
  function downloadAdvisorPdf() {
    var body = mdToHtml(advisorState.report);
    var srcs = "";
    if (advisorState.sources && advisorState.sources.length) {
      srcs = '<div class="srcs"><div class="srcs-h">参考来源（' + advisorState.sources.length + '）</div><ol>' +
        advisorState.sources.map(function (s) {
          return '<li><a href="' + esc(s.url) + '">' + esc(s.title || s.url) + "</a></li>";
        }).join("") + "</ol></div>";
    }
    var w = window.open("", "_blank");
    if (!w) { alert("浏览器拦截了新窗口，请允许弹出窗口后重试"); return; }
    w.document.write('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      "<title>选型报告</title><style>" +
      "@page{margin:16mm}body{font-family:\"Microsoft YaHei\",\"PingFang SC\",sans-serif;color:#22384f;line-height:1.8;font-size:13px}" +
      "h2,h3{color:#16324f;border-bottom:2px solid #2f6fed;padding-bottom:6px;margin:18px 0 10px}" +
      "h4,h5,h6{color:#2f6fed;margin:14px 0 6px}" +
      "table{border-collapse:collapse;width:100%;margin:10px 0;font-size:12px}" +
      "td,th{border:1px solid #cfd9e4;padding:6px 8px;vertical-align:top}" +
      "ul,ol{margin:8px 0 8px 20px}li{margin:4px 0}" +
      ".meta{color:#7a8a9c;font-size:11.5px;margin-bottom:14px}" +
      ".srcs{margin-top:18px;font-size:11.5px;color:#43566b}.srcs li{word-break:break-all}" +
      "a{color:#2f6fed;text-decoration:none}" +
      "</style></head><body>" +
      '<div class="meta">选型报告 · 生成于 ' + new Date().toLocaleString() +
      " · 结论仅供参考，投标前须人工复核</div>" +
      body + srcs + "</body></html>");
    w.document.close();
    setTimeout(function () { try { w.focus(); w.print(); } catch (e) {} }, 500);
  }

  function renderAdvisory() {
    var out = $("verify-result");
    if (!out) return;
    if (!advisorState.report) { out.innerHTML = ""; return; }
    var html = '<div class="verify-res-head">选型报告 · 内嵌智能体联网核实产出（结论仅供参考，投标前须人工复核）</div>';
    html += '<div class="adv-report">' + mdToHtml(advisorState.report) + "</div>";
    if (advisorState.sources && advisorState.sources.length) {
      html += '<div class="adv-sources"><div class="adv-sources-h">参考来源（' + advisorState.sources.length + '）</div><ul>' +
        advisorState.sources.map(function (s) {
          return '<li><a href="' + esc(s.url) + '" target="_blank">' + esc(s.title || s.url) + "</a></li>";
        }).join("") + "</ul></div>";
    }
    html += '<div class="verify-actions">' +
      '<button type="button" class="crm-btn" id="adv-copy">复制报告正文</button> ' +
      '<button type="button" class="crm-btn ghost" id="adv-xlsx">下载 Excel 报告</button> ' +
      '<button type="button" class="crm-btn ghost" id="adv-pdf">下载 PDF 报告</button></div>';
    out.innerHTML = html;
    var cp = $("adv-copy");
    if (cp) cp.addEventListener("click", function () {
      try {
        navigator.clipboard.writeText(advisorState.report);
        cp.textContent = "已复制 ✓";
        setTimeout(function () { cp.textContent = "复制报告正文"; }, 2000);
      } catch (e) { alert("复制失败，请手动选择正文"); }
    });
    var xb = $("adv-xlsx");
    if (xb) xb.addEventListener("click", downloadAdvisorXlsx);
    var pb = $("adv-pdf");
    if (pb) pb.addEventListener("click", downloadAdvisorPdf);
  }

  function renderVerifyResult(r) {
    var out = $("verify-result");
    if (!out) return;
    var vColor = { pass: "#27ae60", fail: "#c0392b", unknown: "#b9770e" };
    var vText = { pass: "满足", fail: "不满足", unknown: "无法核验" };
    var html = '<div class="verify-res-head">核验结果 · ' + esc(r.fetched_at || "").slice(0, 16).replace("T", " ") +
      " · 用量与费用见下（结论仅供参，投标前须人工复核）</div>";
    if (r.cost) {
      var c = r.cost;
      html += '<div class="verify-cost">' +
        '<div class="verify-cost-h">本次用量与费用估算 · ' + esc(c.period || "") + '</div>' +
        '<div class="verify-cost-row"><span>输入 token</span><b>' + (c.token_in || 0) + '</b>' +
        '<span>（缓存命中 ' + (c.cached || 0) + '）</span></div>' +
        '<div class="verify-cost-row"><span>输出 token</span><b>' + (c.token_out || 0) + '</b></div>' +
        '<div class="verify-cost-row"><span>模型调用 / 搜索 / 抓取</span><b>' + (c.model_calls || 0) + ' / ' +
        (c.search_calls || 0) + ' / ' + (c.fetch_calls || 0) + ' 次</b></div>' +
        '<div class="verify-cost-row"><span>token 费</span><b>¥' + (c.token_cost_yuan || 0) + '</b></div>' +
        '<div class="verify-cost-row"><span>搜索/抓取费</span><b>¥' + (c.api_cost_yuan || 0) + '</b></div>' +
        '<div class="verify-cost-total">合计约 <b>¥' + (c.total_yuan || 0) + '</b>' +
        '<em>' + esc(c.note || "") + '</em></div>' +
        "</div>";
    }
    if (r.note) html += '<div class="verify-note">' + esc(r.note) + "</div>";
    (r.models || []).forEach(function (m) {
      var head = '<div class="verify-card-h"><span class="verify-card-name">' + esc(m.brand + " " + m.model) + "</span>" +
        '<span class="verify-src ' + (m.source_type === "official" ? "official" : "third") + '">' +
        (m.source_type === "official" ? "品牌官网" : (m.source_type === "third" ? "第三方来源" : "厂商站点·来源待确认")) + "</span>" +
        (m.fetched ? '<span class="verify-src ok">' + (m.used_cache ? "使用缓存正文（" + esc(m.cached_at || "") + "）" : "已抓取官网原文") +
          (m.text_chars ? "（" + m.text_chars + " 字）" : "") + "</span>" : '<span class="verify-src bad">未抓取：' + esc(m.fetch_error || "") + "</span>") +
        (typeof m.coverage === "number" ? '<span class="verify-src ' + (m.low_evidence ? "bad" : "ok") + '">可判定条款 ' +
          m.coverage + "%" + (m.low_evidence ? " · 资料不足，建议换页" : "") + "</span>" : "") +
        '<a class="verify-model-link" href="' + esc(m.url) + '" target="_blank">打开官网规格页</a></div>';
      if (!m.fetched) {
        html += '<div class="verify-card">' + head +
          '<div class="verify-note">该型号官网原文未抓取成功，全部条款判「无法核验」，不交给模型猜测。</div></div>';
        return;
      }
      var rows = (m.verdicts || []).map(function (v) {
        var cls = vColor[v.result] || vColor.unknown;
        return '<tr><td class="verify-clause">' + esc(v.clause || "") + "</td>" +
          '<td style="color:' + cls + ';font-weight:600">' + (vText[v.result] || "无法核验") + "</td>" +
          '<td class="verify-evidence">' + esc(v.evidence || "官网原文未提及") + "</td></tr>";
      }).join("");
      html += '<div class="verify-card">' + head +
        '<table class="verify-table"><thead><tr><th>技术条款</th><th>判定</th><th>官网原文证据</th></tr></thead>' +
        "<tbody>" + rows + "</tbody></table></div>";
    });
    out.innerHTML = html;
    out.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderCrm() {
    var box = $("crmbox");
    if (!box) return;
    if (!crmToken()) { renderCrmLogin(box); return; }
    crmAppOn(true); // 全屏应用模式（登录卡、列表、编辑器等所有 CRM 视图都生效）
    // 档案与商机互不依赖，原先串行要两次往返（实测各约 0.5-1 秒），改并行省一次等待
    Promise.all([
      crmApi("list"),
      crmApi("opp_list").catch(function () { return { opps: [] }; })
    ]).then(function (res) {
      if (plat !== "crm") return;
      crmState.records = res[0].records || [];
      // 商机取不到就留空，不能因为它把整个 CRM 拖成"加载失败"
      crmState.opps = res[1].opps || [];
      if (plat === "crm") crmDispatch(box);
    }).catch(function (e) {
      if (String(e.message) === "auth expired") { crmSetToken(null); renderCrmLogin(box, "验证已失效，请重新输入二级密码"); return; }
      crmAppOn(true);
      box.innerHTML = '<div class="crm-boot-err"><div>加载失败：' + esc(e.message) +
        '<br><button class="crm-btn ghost" id="crm-boot-retry" type="button">重新登录</button></div></div>';
      var b = $("crm-boot-retry");
      if (b) b.addEventListener("click", function () { crmSetToken(null); crmState.view = "list"; renderCrm(); });
    });
  }

  // 应用框架：左侧图标栏（悬浮二级菜单）+ 浅色主内容区，结构参照 OKKI CRM
  var CRM_ICONS = {
    home: '<path d="M3.5 11.2 12 4l8.5 7.2"/><path d="M6 10v10h12V10"/>',
    cust: '<circle cx="9.2" cy="8" r="3.1"/><path d="M3.6 19.6c0-3.2 2.5-5 5.6-5s5.6 1.8 5.6 5"/><path d="M16.2 5.7a2.9 2.9 0 0 1 0 5.2"/><path d="M17.5 14.9c2 .7 3 2.3 3 4.7"/>',
    docs: '<path d="M4.6 5.3A1.3 1.3 0 0 1 5.9 4H19v16H5.9a1.3 1.3 0 0 1-1.3-1.3z"/><path d="M8.6 4v16"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/>',
    team: '<path d="M4 20V9.5"/><path d="M9.6 20V4"/><path d="M15.2 20v-6.8"/><path d="M21 20H3"/>',
    gear: '<circle cx="12" cy="12" r="3.1"/><path d="M12 3.4v2.2M12 18.4v2.2M3.4 12h2.2M18.4 12h2.2M5.9 5.9l1.6 1.6M16.5 16.5l1.6 1.6M18.1 5.9l-1.6 1.6M7.5 16.5l-1.6 1.6"/>',
    pick: '<circle cx="10.6" cy="10.6" r="6.4"/><path d="M15.4 15.4 20.5 20.5"/><path d="M8 10.7l1.9 1.9 3.4-3.6"/>'
  };
  // seeAll = 主管理员或被授予管理权限的子管理员：登录记录对这两类角色开放
  function crmNavModel(isAdmin, seeAll) {
    var g = [
      { k: "home", ico: "home", lb: "工作台", sub: [["home", "工作台"]] },
      { k: "cust", ico: "cust", lb: "客户", sub: [["list", "客户列表"], ["suggest", "建档建议"], ["dup", "客户查重"]] },
      { k: "opp", ico: "target", lb: "商机", sub: [["opps", "商机列表"], ["opp_board", "商机看板"], ["opp_stats", "商机分析"]] },
      { k: "pick", ico: "pick", lb: "选型", sub: [["verify", "官网核验选型"]] },
      { k: "docs", ico: "docs", lb: "资料", sub: [["kb_dingtalk", "知识库"], ["kb_private", "我的私有资料"]] }
    ];
    if (isAdmin) {
      g.push({ k: "team", ico: "team", lb: "团队数据", sub: [["goals", "目标完成情况"], ["feed", "跟进动态"], ["members", "下属单页"]] });
    }
    var set = [["trash", "回收站"]];
    if (isAdmin) set = set.concat([["users", "用户管理"], ["passwd", "修改主密码"], ["aikey", "模型密钥"], ["usage", "用量统计"]]);
    if (seeAll) set = set.concat([["visits", "登录记录"]]);
    g.push({ k: "set", ico: "gear", lb: "设置", sub: set });
    return g;
  }
  function crmGroupOf(view) {
    if (view === "editor" || view === "new") return "cust";
    if (view === "opp_edit") return "opp";
    if (view === "kb_edit") return "docs";
    var hit = "home";
    crmNavModel(true).forEach(function (g) {
      g.sub.forEach(function (s) { if (s[0] === view) hit = g.k; });
    });
    return hit;
  }
  function crmFrame(active, contentHtml) {
    var isAdmin = crmRole() === "admin";
    var who = isAdmin ? "管理员" : (crmRole() === "manager" ? (crmName() || "成员") + " · 管理权限" : (crmName() || "成员"));
    var on = crmGroupOf(active);
    var rail = crmNavModel(isAdmin, crmSeeAll()).map(function (g) {
      return '<div class="crm-rail-item' + (g.k === on ? " on" : "") + '" data-grp="' + g.k + '">' +
        '<span class="crm-rail-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
        CRM_ICONS[g.ico] + "</svg></span>" +
        '<span class="crm-rail-lb">' + g.lb + "</span>" +
        '<span class="crm-pop">' + g.sub.map(function (s) {
          return '<button type="button" class="crm-pop-item' + (s[0] === active ? " on" : "") + '" data-nav="' + s[0] + '">' + s[1] + "</button>";
        }).join("") + "</span></div>";
    }).join("");
    return '<div class="crm-app">' +
      '<aside class="crm-side">' +
      '<div class="crm-side-brand"><img src="/jiaye_logo.jpg" alt=""><span class="crm-side-bname">佳业科技</span></div>' +
      '<nav class="crm-nav">' + rail + "</nav>" +
      '<div class="crm-side-foot">' +
      '<div class="crm-side-user"><span class="crm-side-avatar">' + esc(String(who).charAt(0)) + "</span>" +
      '<span class="crm-side-uname">' + esc(who) + "</span></div>" +
      '<div class="crm-side-btns"><button type="button" id="crm-out">退出登录</button>' +
      '<button type="button" id="crm-home">回到看板</button></div>' +
      "</div></aside>" +
      '<div class="crm-mainwrap"><main class="crm-main" id="crm-main">' + contentHtml + "</main></div></div>";
  }

  function crmBindFrame(box) {
    var isAdmin = crmRole() === "admin";
    box.querySelectorAll(".crm-rail-item").forEach(function (el) {
      var grp = el.dataset.grp;
      var model = crmNavModel(isAdmin, crmSeeAll()).filter(function (g) { return g.k === grp; })[0];
      el.addEventListener("click", function (e) {
        if (e.target && e.target.classList && e.target.classList.contains("crm-pop-item")) return;
        // 桌面端 hover 已展开二级菜单，点图标直接进该组首项，不必先点开再点一次
        var canHover = window.matchMedia && window.matchMedia("(hover: hover)").matches;
        if (canHover) {
          el.classList.remove("open");
          crmState.view = model.sub[0][0];
          crmDispatch(box);
          return;
        }
        // 触屏没有 hover：点一下先展开，已展开则进该组首项
        if (!el.classList.contains("open")) {
          box.querySelectorAll(".crm-rail-item").forEach(function (x) { if (x !== el) x.classList.remove("open"); });
          el.classList.add("open");
          return;
        }
        el.classList.remove("open");
        crmState.view = model.sub[0][0];
        crmDispatch(box);
      });
      el.querySelectorAll(".crm-pop-item").forEach(function (b) {
        b.addEventListener("click", function (ev) {
          ev.stopPropagation();
          el.classList.remove("open");
          crmState.view = b.dataset.nav;
          crmDispatch(box);
        });
      });
    });
    $("crm-out").addEventListener("click", function () {
      crmSetToken(null); crmState.view = "home"; crmState.editing = null; renderCrm();
    });
    $("crm-home").addEventListener("click", function () { setPlatform("zycg", true); });
  }

  function renderCrmLogin(box, msg) {
    crmAppOn(true);
    // 登录页视觉按 Jiaye-Team-Login.zip/team.css 移植：宽屏居中双栏、窄屏上下排列；
    // 全部 id 与原有校验/审批/申请/找回/会话逻辑保持不变，仅换外壳与图标。
    function tg(d) {
      return '<svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' + d + '"/></svg>';
    }
    var GLYPH_USER = "M16 8a4 4 0 1 1-8 0a4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0";
    var GLYPH_LOCK = "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3";
    var GLYPH_EYE = "M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0";
    box.innerHTML =
      '<div class="teamLogin">' +
      '<div class="topTeam"><div class="wordmark">' +
      '<svg width="40" height="40" viewBox="0 0 44 44" role="img" aria-label="佳业科技"><path fill="#ffffff" d="M3 8h23v19L16 37H2l7-8h8V16H3Z"/><path fill="#74cbff" d="M30 8h11L29 23V8ZM29 26l12-14v12L29 38z"/></svg>' +
      '<div>佳业科技<small>JIAYE TECHNOLOGY</small></div></div>' +
      '<button class="quiet" id="crm-li-home" type="button">← 返回采购看板</button></div>' +
      '<div class="teamBox"><div class="teamLeft">' +
      '<div><small>JIAYE　/　WORKSPACE</small><h1>佳业 · 内部协作区</h1>' +
      '<p>管理客户档案，跟进销售进程，<br>与团队共享项目资料和附件。</p></div>' +
      '<div class="values">团结<span>协作</span><span>共赢</span><span>创新</span><span>坚韧</span></div>' +
      '</div><div class="teamRight">' +
      '<div id="crm-login-pane">' +
      '<h2>员工登录</h2><p>请使用管理员审批通过的账号登录。</p>' +
      '<label for="crm-li-email">账号</label>' +
      '<div class="teamField">' + tg(GLYPH_USER) +
      '<input type="email" id="crm-li-email" placeholder="邮箱" autocomplete="username"></div>' +
      '<label for="crm-li-pw">密码</label>' +
      '<div class="teamField">' + tg(GLYPH_LOCK) +
      '<input type="password" id="crm-li-pw" placeholder="密码" autocomplete="current-password">' +
      '<button type="button" class="quiet" id="crm-li-eye" aria-label="显示密码">' + tg(GLYPH_EYE) + '</button></div>' +
      '<button id="crm-li-go" class="submitTeam" type="button">登录内部协作区</button>' +
      '<div class="rowTeam"><button class="quiet" id="crm-li-reg" type="button">没有账号？申请使用账号</button>' +
      '<button class="quiet" id="crm-li-fg" type="button">忘记密码？</button></div>' +
      '<div class="teamNote">本区存放内部客户档案、销售进程与资料附件。<br>使用前请点击蓝色字体提交账号申请。请使用管理员审批的账号登录。<br>密码输错可直接重试，不限次数、不锁定。</div>' +
      "</div>" +
      '<div id="crm-forgot-pane" class="hide">' +
      '<h2>忘记密码</h2><p>佳业内部协作区</p>' +
      '<label for="crm-fg-email">注册邮箱</label>' +
      '<div class="teamField">' + tg(GLYPH_USER) +
      '<input type="email" id="crm-fg-email" placeholder="注册时使用的邮箱" maxlength="80"></div>' +
      '<button id="crm-fg-send" class="submitTeam" type="button">发送验证码</button>' +
      '<label for="crm-fg-code">验证码</label>' +
      '<div class="teamField">' + tg(GLYPH_LOCK) +
      '<input type="text" id="crm-fg-code" placeholder="6 位验证码" maxlength="6"></div>' +
      '<label for="crm-fg-pw">新密码</label>' +
      '<div class="teamField">' + tg(GLYPH_LOCK) +
      '<input type="password" id="crm-fg-pw" placeholder="新密码（至少 8 位）" maxlength="64"></div>' +
      '<button id="crm-fg-go" class="submitTeam" type="button">确认重置</button>' +
      '<div id="crm-fg-status" class="crm-file-status"></div>' +
      '<div class="rowTeam"><button class="quiet" id="crm-fg-back" type="button">返回登录</button></div>' +
      "</div>" +
      '<div id="crm-reg-pane" class="hide">' +
      '<h2>申请使用账号</h2><p>管理员审批通过后即可登录。</p>' +
      '<label for="crm-reg-name">真实姓名</label>' +
      '<div class="teamField">' + tg(GLYPH_USER) +
      '<input type="text" id="crm-reg-name" placeholder="真实姓名（必填）" maxlength="20" required></div>' +
      '<label for="crm-reg-email">邮箱</label>' +
      '<div class="teamField">' + tg(GLYPH_USER) +
      '<input type="email" id="crm-reg-email" placeholder="邮箱（作为登录账号）" maxlength="80"></div>' +
      '<label for="crm-reg-pw">设置密码</label>' +
      '<div class="teamField">' + tg(GLYPH_LOCK) +
      '<input type="password" id="crm-reg-pw" placeholder="设置密码（至少 8 位）" maxlength="64"></div>' +
      '<button id="crm-reg-go" class="submitTeam" type="button">提交申请</button>' +
      '<div class="rowTeam"><button class="quiet" id="crm-reg-back" type="button">已有账号，返回登录</button></div>' +
      "</div>" +
      '<div id="crm-pw-err" class="crm-pw-err hide"></div>' +
      "</div></div>" +
      '<div class="bottomTeam"><span>佳业采购雷达　/　内部协作</span><span>内部系统</span></div>' +
      "</div>";

    function showErr(m) {
      var el = $("crm-pw-err");
      el.textContent = m;
      el.classList.remove("hide");
    }
    function clearErr() {
      var el = $("crm-pw-err");
      el.textContent = "";
      el.classList.add("hide");
    }
    function saveSession(d) {
      crmSetToken(d.token); // 必须先落地 token，renderCrm 才会进入列表
      try {
        sessionStorage.setItem("jiaye_crm_role", d.role || "user");
        sessionStorage.setItem("jiaye_crm_name", d.name || (d.role === "admin" ? "管理员" : ""));
        sessionStorage.setItem("jiaye_crm_email", d.identity || ""); // 权限比对用身份
      } catch (e) {}
    }
    function errText(code) {
      return ({ pending: "账号待管理员审批，请等待", banned: "已进入停用名单，请联系管理员",
        locked: "密码错误，请直接重试" }[code]) || "邮箱或密码错误";
    }
    function doLogin() {
      clearErr();
      var email = $("crm-li-email").value.trim();
      var btn = $("crm-li-go");
      if (btn && btn.dataset.busy) return; // 防连点重复提交
      // 校验约 0.6 秒 + 连接建立约 0.5 秒，期间按钮若无变化会被当成卡死；
      // 立刻置灰并显示「登录中…」，登录成功后接着显示数据加载态
      if (btn) { btn.disabled = true; btn.dataset.busy = "1"; btn.textContent = "登录中…"; }
      crmApi("auth", { email: email, password: $("crm-li-pw").value }).then(function (d) {
        saveSession(d);
        crmState.view = "home";
        if (btn) { btn.textContent = "加载数据…"; }
        renderCrm();
      }).catch(function (e) {
        showErr(errText(e.message));
        if (btn) { btn.disabled = false; delete btn.dataset.busy; btn.textContent = "登录内部协作区"; }
      });
    }
    $("crm-li-go").addEventListener("click", doLogin);
    // 包内模板的「返回采购看板」与「显示密码」：接回原有退出全屏 / 切换明文能力
    $("crm-li-home").addEventListener("click", function () { setPlatform("zycg", true); });
    $("crm-li-eye").addEventListener("click", function () {
      var f = $("crm-li-pw");
      f.type = f.type === "password" ? "text" : "password";
      this.setAttribute("aria-label", f.type === "password" ? "显示密码" : "隐藏密码");
    });
    $("crm-li-pw").addEventListener("keydown", function (e) { if (e.key === "Enter") doLogin(); });
    $("crm-li-email").addEventListener("keydown", function (e) { if (e.key === "Enter") doLogin(); });
    $("crm-li-reg").addEventListener("click", function () {
      $("crm-login-pane").classList.add("hide");
      $("crm-reg-pane").classList.remove("hide");
      clearErr();
    });
    $("crm-reg-back").addEventListener("click", function () {
      $("crm-reg-pane").classList.add("hide");
      $("crm-login-pane").classList.remove("hide");
      clearErr();
    });
    $("crm-reg-go").addEventListener("click", function () {
      clearErr();
      // 真实姓名必填：管理员要靠它识别申请人，空着或填昵称一律不放行
      var regName = $("crm-reg-name").value.trim();
      if (!regName) { showErr("请填写真实姓名"); $("crm-reg-name").focus(); return; }
      if (regName.length < 2) { showErr("真实姓名至少 2 个字"); $("crm-reg-name").focus(); return; }
      if (!/^[\u4e00-\u9fa5A-Za-z·\s]+$/.test(regName)) {
        showErr("真实姓名只能是中文或英文，不含数字与符号");
        $("crm-reg-name").focus();
        return;
      }
      crmApi("register", {
        name: regName,
        email: $("crm-reg-email").value.trim(),
        password: $("crm-reg-pw").value
      }).then(function () {
        var pane = $("crm-reg-pane");
        pane.innerHTML = '<div class="crm-reg-done">申请已提交，请等待管理员审批。<br><a id="crm-reg-back2" href="javascript:void 0">返回登录</a></div>';
        $("crm-reg-back2").addEventListener("click", function () { renderCrmLogin(box); });
      }).catch(function (e) { showErr(e.message); });
    });
    // 忘记密码：邮箱验证码自助重置
    function showForgotPane() {
      $("crm-login-pane").classList.add("hide");
      $("crm-reg-pane").classList.add("hide");
      $("crm-forgot-pane").classList.remove("hide");
      clearErr();
    }
    $("crm-li-fg").addEventListener("click", showForgotPane);
    $("crm-fg-back").addEventListener("click", function () {
      $("crm-forgot-pane").classList.add("hide");
      $("crm-login-pane").classList.remove("hide");
      clearErr();
    });
    $("crm-fg-send").addEventListener("click", function () {
      var st = $("crm-fg-status");
      st.textContent = "发送中…";
      crmApi("forgot_pw", { email: $("crm-fg-email").value.trim() }).then(function () {
        st.textContent = "验证码已发送至邮箱，10 分钟内有效";
        var btn = $("crm-fg-send"), n = 60;
        btn.disabled = true;
        var iv = setInterval(function () {
          btn.textContent = n-- + " 秒后重发";
          if (n <= 0) { clearInterval(iv); btn.disabled = false; btn.textContent = "发送验证码"; }
        }, 1000);
      }).catch(function (e) { st.textContent = e.message; });
    });
    $("crm-fg-go").addEventListener("click", function () {
      var st = $("crm-fg-status");
      crmApi("reset_by_code", {
        email: $("crm-fg-email").value.trim(),
        code: $("crm-fg-code").value.trim(),
        password: $("crm-fg-pw").value
      }).then(function () {
        st.textContent = "重置成功，请返回登录";
        setTimeout(function () {
          $("crm-forgot-pane").classList.add("hide");
          $("crm-login-pane").classList.remove("hide");
          $("crm-li-pw").focus();
        }, 1200);
      }).catch(function (e) { st.textContent = e.message; });
    });
    if (msg) showErr(msg);
    $("crm-li-email").focus();
  }

  function crmRenderList(box) {
    crmState.view = "list";
    var recs = crmState.records;
    var doing = recs.filter(function (r) { return r.stage === "跟进中"; }).length;
    var bid = recs.filter(function (r) { return r.stage === "已投标"; }).length;
    var isAdmin = crmSeeAll();
    var head = '<div class="crm-view-head">' +
      '<div><div class="crm-view-title">客户列表</div>' +
      '<div class="crm-view-sub">仅自己可见的客户/项目档案（管理员及获授权成员可见全部并标注归属） · 跟进记录 · 附件</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">全部 <b>' + recs.length + "</b></span>" +
      '<span class="crm-chip">跟进中 <b>' + doing + "</b></span>" +
      '<span class="crm-chip">已投标 <b>' + bid + "</b></span>" +
      '<span class="crm-chip">逾期 <b>' + crmTaskRecs().filter(function (r) { return String(r.next_at) < crmNowMin(); }).length + "</b></span></div>" +
      '<button id="crm-new" class="crm-btn primary" type="button">＋ 新建档案</button>' +
      "</div>";
    var body;
    if (!recs.length) {
      body = '<div class="crm-empty">还没有客户档案。点右上「＋ 新建档案」录入第一个客户/项目。<br>你的档案只有你自己能看见，不会泄露给其他成员。</div>';
    } else {
      body = '<div class="crm-grid">';
      recs.forEach(function (r) {
        var owner = r.owner || "admin";
        body += '<div class="crm-card" data-id="' + esc(r.id) + '">' +
          '<div class="crm-card-top"><span class="tag cat">' + esc(r.source) + "</span>" +
          '<span class="crm-stage ' + crmStageCls(r.stage) + '">' + esc(r.stage) + "</span></div>" +
          '<div class="crm-card-name">' + esc(r.name) + "</div>" +
          '<div class="crm-card-meta">' +
          (isAdmin ? '<span class="crm-owner">归属 ' + esc(owner === "admin" ? "管理员" : owner) + " · </span>" : "") +
          (r.contact ? "联系人 " + esc(r.contact) + " · " : "") +
          (r.budget ? "预算 " + esc(r.budget) + " · " : "") +
          (r.next_at ? '<span class="' + (String(r.next_at) < crmNowMin() ? "crm-nx-late" : "crm-nx") + '">下次 ' +
            esc(String(r.next_at).slice(5)) + "</span> · " : "") +
          "更新 " + esc(r.updated || "") + "</div>" +
          '<div class="crm-card-foot">' +
          (r.follows && r.follows.length ? r.follows.length + " 条跟进 · " : "") +
          (crmOppsOf(r.id).length ? '<span class="crm-nx">' + crmOppsOf(r.id).length + " 个商机</span> · " : "") +
          (r.files && r.files.length ? r.files.length + " 个附件" : "") +
          "</div></div>";
      });
      body += "</div>";
    }
    box.innerHTML = crmFrame("list", head + body);
    crmBindFrame(box);
    $("crm-new").addEventListener("click", function () { crmState.editing = null; crmState.view = "editor"; crmRenderEditor(box, null); });
    box.querySelectorAll(".crm-card").forEach(function (el) {
      el.addEventListener("click", function () {
        var r = crmState.records.filter(function (x) { return x.id === el.dataset.id; })[0];
        if (r) { crmState.editing = r.id; crmState.view = "editor"; crmRenderEditor(box, r); }
      });
    });
  }

  // ---- 工作台：日程月历 + 待跟进任务 + 阶段漏斗（数据源全部来自档案的 next_at/follows） ----
  function crmDateKey(d) {
    return d.getFullYear() + "-" + (d.getMonth() + 1 < 10 ? "0" : "") + (d.getMonth() + 1) +
      "-" + (d.getDate() < 10 ? "0" : "") + d.getDate();
  }
  // 必须用本地时间：datetime-local 存的是北京时间，若拿 toISOString(UTC) 比对会差 8 小时
  function crmNowMin() {
    var d = new Date();
    return crmDateKey(d) + " " + (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" +
      (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
  }
  function crmTaskRecs() {
    return crmState.records.filter(function (r) { return !!r.next_at && CRM_STAGES.indexOf(r.stage) < 3; })
      .sort(function (a, b) { return String(a.next_at).localeCompare(String(b.next_at)); });
  }
  // ===== 全年营收目标（2026-12-29）：公司总目标 + 三个组的完成额 =====
  // 数据存服务端 KV，全员可看；改数限主管理员与子管理员。队目标未设定就显示「未设定」，
  // 不替用户平摊，也不用商机金额倒推——这里的数字只认管理员填的成交口径。
  // 团队配色沿用 Jiaye-Workspace 包 work.js 的三色（冲锋队/华方聚力队/梦之队）
  var WB_TEAM_COLORS = ["#2266ef", "#14b5ab", "#8263e7"];
  function ygMoney(n) {
    return "¥" + (Number(n) || 0).toLocaleString("zh-CN");
  }
  function ygPct(a, b) {
    if (!b) return "—";
    return (Math.round((a / b) * 1000) / 10).toFixed(1) + "%";
  }
  // 年度口径按农历：一个考核年 = 春节（正月初一）→ 下一个春节前一天（除夕），
  // 不是 1/1~12/31。春节公历日期查表（来源：维基百科 Chinese New Year 日期表，
  // 2025 年取自该条信息框，2026-2037 取自该条目的对照表），表外年份不猜、不退回公历。
  var CNY_DATES = {
    2025: "01-29", 2026: "02-17", 2027: "02-06", 2028: "01-26", 2029: "02-13",
    2030: "02-03", 2031: "01-23", 2032: "02-11", 2033: "01-31", 2034: "02-19",
    2035: "02-08", 2036: "01-28", 2037: "02-15",
  };
  var YG_GAN = "甲乙丙丁戊己庚辛壬癸";
  var YG_ZHI = "子丑寅卯辰巳午未申酉戌亥";
  var YG_SX = "鼠牛虎兔龙蛇马羊猴鸡狗猪";
  function cnyDate(y) {
    var s = CNY_DATES[Number(y)];
    if (!s) return null;
    var p = s.split("-");
    return new Date(Number(y), Number(p[0]) - 1, Number(p[1]));
  }
  function lunarLabel(y) {
    var n = Number(y) - 4;
    return YG_GAN.charAt(((n % 10) + 10) % 10) + YG_ZHI.charAt(((n % 12) + 12) % 12) + " · " +
      YG_SX.charAt(((n % 12) + 12) % 12) + "年";
  }
  function ygDateStr(d) {
    return d.getFullYear() + "-" + (d.getMonth() + 1 < 10 ? "0" : "") + (d.getMonth() + 1) +
      "-" + (d.getDate() < 10 ? "0" : "") + d.getDate();
  }
  // 农历年区间与时间进度：day 从春节当天算第 1 天，left 为到除夕的剩余天数
  function ygTimeInfo(year) {
    var start = cnyDate(year), next = cnyDate(Number(year) + 1);
    if (!start || !next) return null;
    var total = Math.round((next - start) / 86400000);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var end = new Date(next.getTime() - 86400000);
    var info = { start: ygDateStr(start), end: ygDateStr(end), total: total };
    if (today < start) { info.pct = 0; info.day = 0; info.left = total; info.future = true; return info; }
    if (today >= next) { info.pct = 100; info.day = total; info.left = 0; info.past = true; return info; }
    var elapsed = Math.floor((today - start) / 86400000) + 1;
    info.pct = Math.round((elapsed / total) * 1000) / 10;
    info.day = elapsed;
    info.left = total - elapsed;
    return info;
  }
  function yearGoalCardHtml() {
    var g = crmState.yearGoal;
    if (!g) return '<section class="crm-panel crm-yg"><h4>农历年目标</h4><div class="crm-none">加载中…</div></section>';
    var teams = g.teams || [];
    var done = teams.reduce(function (s, t) { return s + (Number(t.done) || 0); }, 0);
    var target = Number(g.target) || 0;
    var rate = target ? (done / target) * 100 : 0;
    var ti = ygTimeInfo(g.year);
    var gap = Math.max(0, target - done);
    var barW = Math.min(100, rate);
    // 双环与进度差一律用未舍入比例：外圈=完成/目标，内圈=已过天数/全年天数
    var rawRate = target ? done / target : 0;
    var rawTime = ti && ti.total ? ti.day / ti.total : 0;
    var diff = (rawRate - rawTime) * 100;
    var daily = ti && ti.left > 0 ? Math.ceil(gap / ti.left) : 0;
    var over = target > 0 && done > target;
    var ranked = teams.slice().sort(function (a, b) { return (Number(b.done) || 0) - (Number(a.done) || 0); });
    var rows = ranked.map(function (t, i) {
      var tt = Number(t.target) || 0;
      var v = Number(t.done) || 0;
      var share = done ? v / done : 0;
      return '<tr><td><span class="rank">' + (i + 1) + "</span>" + esc(t.name) + "</td>" +
        "<td><b>" + ygMoney(v) + "</b></td>" +
        "<td>" + (target ? ygPct(v, target) : "—") + "</td>" +
        '<td><span class="track"><i style="width:' + (Math.min(1, share) * 100).toFixed(1) +
        "%;--c:" + WB_TEAM_COLORS[i % WB_TEAM_COLORS.length] + '"></i></span>' +
        (done ? ygPct(v, done) : "—") + "</td>" +
        "<td>" + (tt ? ygMoney(tt) + " / " + ygPct(v, tt) : "<small>未设定</small>") + "</td></tr>";
    }).join("");
    var stack = ranked.map(function (t, i) {
      return '<i style="flex:' + (Number(t.done) || 0) + ";background:" +
        WB_TEAM_COLORS[i % WB_TEAM_COLORS.length] + '"></i>';
    }).join("");
    // 编辑目标只给主管理员：后端 can_edit 已按 identity==="admin" 下发，前端再兜一层
    var canEdit = !!crmState.yearGoalCanEdit && crmRole() === "admin";
    var upd = g.updated ? '<span class="crm-yg-upd">更新 ' + esc(g.updated) +
      (g.by ? " · " + esc(g.by === "admin" ? "管理员" : g.by) : "") + "</span>" : "";
    var paceText = !ti ? "春节日期未配置，时间进度不可算"
      : Math.abs(diff) < 0.05 ? "与时间进度持平"
      : (diff < 0 ? "落后" : "领先") + "时间进度 " + Math.abs(diff).toFixed(1) + " 个百分点";
    var dailyText = !ti ? "暂不可算"
      : ti.left > 0 ? "剩余 " + ti.left + " 天 · 日均需完成" : "已到除夕 · 日均需完成";
    var ringRate = Math.min(1, rawRate) * 100;
    var ringTime = Math.min(1, rawTime) * 100;
    var mesh = "";
    for (var mi = 0; mi < 25; mi++) {
      mesh += '<path d="M0 ' + (230 + mi * 5) + " Q220 " + (50 + mi * 10) + " 400 " + (197 + mi * 2) +
        " T650 " + (mi * 7) + '"/>';
    }
    var rings = [ringRate, ringTime].map(function (v, i) {
      return '<g stroke-width="' + (i ? 6 : 12) + '"><circle cx="100" cy="100" r="' + (i ? 72 : 88) +
        '" stroke="#ffffff26"/><circle cx="100" cy="100" r="' + (i ? 72 : 88) +
        '" pathLength="100" stroke="' + (i ? "#ffdd98" : "#67f2d8") +
        '" stroke-linecap="round" stroke-dasharray="' + v.toFixed(2) + ' 100"/></g>';
    }).join("");
    var dialHtml = '<div class="dial"><svg viewBox="0 0 200 200" fill="none" transform="rotate(-90)" ' +
      'aria-label="业绩和时间进度双环">' + rings + "</svg>" +
      '<div class="inside"><b>' + (target ? (rawRate * 100).toFixed(1) + "%" : "—") + "</b>" +
      "<small>目标完成率</small></div></div>";
    var numsHtml = '<div class="numbers"><div><small>' + (over ? "超额完成" : "目标缺口") + "</small><b>" +
      ygMoney(Math.abs(target - done)) + "</b></div>" +
      "<div><small>" + dailyText + "</small><b>" + (ti && ti.left > 0 ? ygMoney(daily) : "—") + "</b></div>" +
      '<div class="legend"><i></i>业绩 ' + (target ? (rawRate * 100).toFixed(1) + "%" : "—") +
      "<i></i>时间 " + (ti ? (rawTime * 100).toFixed(1) + "%" : "—") + "</div></div>";
    var paceHtml = '<div class="pace"><span>' + esc(lunarLabel(g.year)) + "　农历年度 " +
      (ti ? ti.start + " 春节 → " + ti.end + " 除夕" : "口径（春节 → 除夕），春节日期未配置") + "</span>" +
      (ti ? "<span>共 " + ti.total + " 天</span><span>第 " + ti.day + " / " + ti.total + " 天</span>" : "") +
      "<b>" + paceText + "</b></div>";
    return '<section class="crm-panel crm-yg wb-yg"><div class="hero">' +
      '<svg class="mesh" viewBox="0 0 600 240" fill="none" stroke="#bce7ff">' + mesh + "</svg>" +
      '<div class="flex"><h3>' + esc(String(g.year)) + " 农历年目标" + upd + "</h3>" +
      (canEdit ? '<button type="button" class="crm-btn edit" id="yg-edit">编辑目标</button>' : "") + "</div>" +
      '<div class="heroGrid"><div><small>累计已完成（元）</small><b class="total">' + ygMoney(done) + "</b>" +
      "年度目标　" + (target ? ygMoney(target) : "未设定") + "</div>" +
      dialHtml + numsHtml + "</div>" + paceHtml + "</div>" +
      '<div class="block"><div class="flex"><h3>团队业绩排名</h3><small>按已完成金额排序 · 共 ' +
      teams.length + " 组</small></div>" +
      (teams.length ? '<div class="stack">' + stack + "</div>" : "") +
      // 窄屏下 5 列表格会撑破卡片，故保留横向滚动容器
      '<div class="crm-yg-tablewrap"><table class="verify-table crm-yg-table"><thead><tr><th>组</th><th>已完成</th>' +
      "<th>占公司目标</th><th>占已完成</th><th>队目标 / 完成率</th></tr></thead><tbody>" +
      (rows || '<tr><td colspan="5">还没有配置组</td></tr>') + "</tbody></table></div></div></section>";
  }
  function yearGoalFormHtml() {
    var g = crmState.yearGoal || { year: new Date().getFullYear(), target: 0, teams: [] };
    var rows = (g.teams || []).map(function (t, i) {
      return '<div class="crm-yg-frow" data-ygrow="' + i + '">' +
        '<input class="crm-yg-in" data-ygname="' + i + '" value="' + esc(t.name) + '" placeholder="组名" maxlength="20">' +
        '<input class="crm-yg-in" data-ygdone="' + i + '" value="' + (Number(t.done) || 0) + '" placeholder="已完成(元)" inputmode="numeric">' +
        '<input class="crm-yg-in" data-ygteamtarget="' + i + '" value="' + (Number(t.target) || 0) + '" placeholder="队目标(元)，0=未设定" inputmode="numeric">' +
        '<button type="button" class="crm-btn ghost" data-ygdel="' + i + '">删除</button></div>';
    }).join("");
    return '<section class="crm-panel crm-yg"><h4>编辑农历年目标</h4>' +
      '<div class="crm-yg-frow"><span class="crm-yg-flb">农历年（春节起算）</span>' +
      '<input class="crm-yg-in" id="yg-year" value="' + (Number(g.year) || new Date().getFullYear()) + '" inputmode="numeric">' +
      '<span class="crm-yg-flb">公司目标(元)</span>' +
      '<input class="crm-yg-in" id="yg-target" value="' + (Number(g.target) || 0) + '" inputmode="numeric"></div>' +
      '<div class="crm-yg-frow"><span class="crm-yg-flb">组</span><span class="crm-yg-flb">已完成(元)</span>' +
      '<span class="crm-yg-flb">队目标(元)</span><span class="crm-yg-flb"></span></div>' +
      rows +
      '<div class="crm-yg-frow"><button type="button" class="crm-btn ghost" id="yg-add">＋ 添加组</button>' +
      '<button type="button" class="crm-btn primary" id="yg-save">保存</button>' +
      '<button type="button" class="crm-btn ghost" id="yg-cancel">取消</button>' +
      '<span class="crm-yg-note">金额单位：人民币元；队目标填 0 表示未设定，系统不会自动平摊。</span></div></section>';
  }
  function bindYearGoal(box) {
    var eb = $("yg-edit");
    if (eb) eb.addEventListener("click", function () {
      crmState.yearGoalEdit = true;
      var w = $("crm-yg-wrap");
      if (w) { w.innerHTML = yearGoalFormHtml(); bindYearGoal(box); }
    });
    var ab = $("yg-add");
    if (ab) ab.addEventListener("click", function () {
      var cur = readYearGoalForm();
      cur.teams.push({ name: "新组", done: 0, target: 0 });
      crmState.yearGoal = cur;
      var w = $("crm-yg-wrap");
      if (w) { w.innerHTML = yearGoalFormHtml(); bindYearGoal(box); }
    });
    box.querySelectorAll("[data-ygdel]").forEach(function (b) {
      b.addEventListener("click", function () {
        var cur = readYearGoalForm();
        cur.teams.splice(Number(b.dataset.ygdel), 1);
        crmState.yearGoal = cur;
        var w = $("crm-yg-wrap");
        if (w) { w.innerHTML = yearGoalFormHtml(); bindYearGoal(box); }
      });
    });
    var cb = $("yg-cancel");
    if (cb) cb.addEventListener("click", function () {
      crmState.yearGoalEdit = false;
      var w = $("crm-yg-wrap");
      if (w) { w.innerHTML = yearGoalCardHtml(); bindYearGoal(box); }
    });
    var sb = $("yg-save");
    if (sb) sb.addEventListener("click", function () {
      var goal = readYearGoalForm();
      if (!goal.teams.length) { alert("至少保留一个组"); return; }
      crmApi("year_goal_set", { goal: goal }).then(function (d) {
        crmState.yearGoal = d.goal;
        crmState.yearGoalCanEdit = d.can_edit;
        crmState.yearGoalEdit = false;
        var w = $("crm-yg-wrap");
        if (w) { w.innerHTML = yearGoalCardHtml(); bindYearGoal(box); }
      }).catch(function (e) { alert("保存失败：" + e.message); });
    });
  }
  function readYearGoalForm() {
    var teams = [];
    document.querySelectorAll("[data-ygname]").forEach(function (el) {
      var i = el.dataset.ygname;
      var nm = String(el.value || "").trim();
      if (!nm) return;
      var doneEl = document.querySelector("[data-ygdone='" + i + "']");
      var tgEl = document.querySelector("[data-ygteamtarget='" + i + "']");
      var dn = Number(String(doneEl ? doneEl.value : "").replace(/[^0-9.]/g, "")) || 0;
      var tg = Number(String(tgEl ? tgEl.value : "").replace(/[^0-9.]/g, "")) || 0;
      teams.push({ name: nm, done: Math.max(0, Math.round(dn)), target: Math.max(0, Math.round(tg)) });
    });
    var yv = $("yg-year"), tv = $("yg-target");
    return {
      year: Number(yv ? yv.value : 0) || new Date().getFullYear(),
      target: Math.max(0, Math.round(Number(String(tv ? tv.value : "").replace(/[^0-9.]/g, "")) || 0)),
      teams: teams,
    };
  }
  // 工作台先渲染骨架，目标数据异步填充：目标接口失败不能拖垮整个工作台
  function crmLoadYearGoal(box) {
    crmApi("year_goal").then(function (d) {
      crmState.yearGoal = d.goal;
      crmState.yearGoalCanEdit = !!d.can_edit;
      var w = $("crm-yg-wrap");
      if (!w) return;
      w.innerHTML = crmState.yearGoalEdit ? yearGoalFormHtml() : yearGoalCardHtml();
      bindYearGoal(box);
    }).catch(function (e) {
      var w = $("crm-yg-wrap");
      if (w) w.innerHTML = '<section class="crm-panel crm-yg"><h4>农历年目标</h4>' +
        '<div class="crm-none">目标数据加载失败：' + esc(e.message) + "</div></section>";
    });
  }
  function crmRenderHome(box) {
    crmState.view = "home";
    var isAdmin = crmRole() === "admin";
    var who = isAdmin ? "管理员" : (crmRole() === "manager" ? (crmName() || "成员") + " · 管理权限" : (crmName() || "成员"));
    var recs = crmState.records;
    var today = crmDateKey(new Date());
    var ym = crmState.calYm || today.slice(0, 7);
    var tasks = crmAllTasks();
    var recTasks = crmTaskRecs();
    var oppTasks = tasks.filter(function (t) { return t.kind === "商机"; });
    var byDay = {};
    tasks.forEach(function (r) {
      var k = String(r.next_at).slice(0, 10);
      (byDay[k] = byDay[k] || []).push(r);
    });
    var overdue = tasks.filter(function (r) { return String(r.next_at) < crmNowMin(); });
    var upcoming = tasks.filter(function (r) { return String(r.next_at) >= crmNowMin(); }).slice(0, 8);

    var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
    var lead = new Date(y, m - 1, 1).getDay();
    var days = new Date(y, m, 0).getDate();
    var cells = "";
    for (var i0 = 0; i0 < lead; i0++) cells += '<div class="crm-cal-cell off"></div>';
    for (var dnum = 1; dnum <= days; dnum++) {
      var key = y + "-" + (m < 10 ? "0" : "") + m + "-" + (dnum < 10 ? "0" : "") + dnum;
      var n = (byDay[key] || []).length;
      cells += '<div class="crm-cal-cell' + (key === today ? " today" : "") + (key === crmState.calDay ? " sel" : "") +
        '" data-day="' + key + '"><span class="crm-cal-n">' + dnum + "</span>" +
        (n ? '<span class="crm-cal-dot">' + n + "</span>" : "") + "</div>";
    }
    var cal = '<div class="crm-cal">' +
      '<div class="crm-cal-head"><button type="button" class="crm-u-act" data-cal="prev">‹</button>' +
      '<b>' + y + " 年 " + m + " 月</b>" +
      '<button type="button" class="crm-u-act" data-cal="next">›</button>' +
      '<button type="button" class="crm-u-act" data-cal="today">今天</button></div>' +
      '<div class="crm-cal-week">' + "日一二三四五六".split("").map(function (w) { return "<span>" + w + "</span>"; }).join("") + "</div>" +
      '<div class="crm-cal-grid">' + cells + "</div></div>";

    var picked = crmState.calDay ? (byDay[crmState.calDay] || []) : [];
    var pickedHtml = crmState.calDay
      ? '<div class="crm-sec"><h4>' + crmState.calDay + " 待跟进（" + picked.length + "）</h4>" +
        (picked.length ? picked.map(function (r) { return crmTaskRow(r, "本期待跟进 " + r.next_at); }).join("") : '<div class="crm-none">这一天没有安排跟进</div>') +
        "</div>"
      : "";

    function rowList(arr, note) {
      return arr.length ? arr.map(function (r) { return crmTaskRow(r, note(r)); }).join("") : '<div class="crm-none">暂无</div>';
    }
    var stageBar = CRM_STAGES.map(function (s) {
      var n = recs.filter(function (r) { return r.stage === s; }).length;
      var pct = recs.length ? Math.round((n / recs.length) * 100) : 0;
      return '<div class="crm-funnel-row"><span class="crm-funnel-lb">' + s + "</span>" +
        '<span class="crm-funnel-bar"><i style="width:' + pct + '%"></i></span>' +
        '<span class="crm-funnel-n">' + n + "</span></div>";
    }).join("");
    var win = recs.filter(function (r) { return r.stage === "中标"; }).length;
    var lost = recs.filter(function (r) { return r.stage === "丢单"; }).length;
    var winRate = (win + lost) ? Math.round((win / (win + lost)) * 100) + "%" : "暂无结果数据";

    var feedAll = [];
    recs.forEach(function (r) {
      (r.follows || []).forEach(function (f) { feedAll.push({ at: f.at, text: f.text, r: r }); });
    });
    feedAll.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });

    var html = '<div class="wb"><div class="hello flex"><b>你好，' + esc(who) + "</b>" +
      "<small>" + today + "　·　进行中档案 " + recs.length + " 个</small></div>" +
      '<div id="crm-yg-wrap">' + (crmState.yearGoalEdit ? yearGoalFormHtml() : yearGoalCardHtml()) + "</div>" +
      '<div class="pair">' +
      '<section class="crm-panel block"><h3>日程</h3>' + cal + pickedHtml + "</section>" +
      '<section class="crm-panel block"><h3>跟进任务</h3>' +
      '<div class="crm-task-grp">逾期 ' + overdue.length + " 条 · 待跟进 " + upcoming.length + " 条</div>" +
      rowList(overdue.slice(0, 6), function (r) { return '<span class="tag dl-soon">逾期</span> 原定 ' + r.next_at; }) +
      '<div class="crm-task-grp">接下来</div>' +
      rowList(upcoming, function (r) { return '<span class="tag dl-ok">' + String(r.next_at).slice(5) + "</span>"; }) +
      "</section></div>" +
      '<div class="pair">' +
      '<section class="crm-panel block"><h3>销售漏斗</h3>' + stageBar +
      '<div class="crm-kv"><span>中标率（中标 / 已出结果）</span><b>' + winRate + "</b></div>" +
      '<div class="crm-kv"><span>已设下次跟进</span><b>档案 ' + recTasks.length + " / " + recs.length +
      " 单 · 商机 " + oppTasks.length + " / " + crmState.opps.length + " 单</b></div>" +
      '<div class="crm-kv"><span>推进中商机</span><b>' + crmOppOpen(crmState.opps).length + " 单 · 加权 " +
      crmMoney(crmOppWeighted(crmOppOpen(crmState.opps))) + "</b></div>" +
      '<div class="crm-quick"><button type="button" class="crm-btn primary" data-go="new">＋ 新建档案</button>' +
      '<button type="button" class="crm-btn primary" data-go="oppnew">＋ 新建商机</button>' +
      '<button type="button" class="crm-btn ghost" data-go="suggest">建档建议</button>' +
      '<button type="button" class="crm-btn ghost" data-go="dup">客户查重</button></div></section>' +
      '<section class="crm-panel block"><h3>最近跟进</h3>' +
      (feedAll.length ? feedAll.slice(0, 6).map(function (f) {
        return '<div class="crm-feed-row"><span class="crm-follow-at">' + esc(f.at) + "</span>" +
          '<span class="crm-feed-who">' + esc(f.r.name) + "</span>" +
          '<span class="crm-feed-txt">' + esc(f.text) + "</span></div>";
      }).join("") : '<div class="crm-none">还没有跟进记录</div>') +
      "</section></div></div>";
    // 工作台顶端标题与说明按用户要求移除（2026-12-30），直接从问候行开始
    box.innerHTML = crmFrame("home", html);
    crmBindFrame(box);
    crmLoadYearGoal(box);
    box.querySelectorAll("[data-cal]").forEach(function (b) {
      b.addEventListener("click", function () {
        var a = crmState.calYm || today.slice(0, 7);
        var yy = Number(a.slice(0, 4)), mm = Number(a.slice(5, 7));
        if (b.dataset.cal === "prev") { mm--; if (mm < 1) { mm = 12; yy--; } }
        else if (b.dataset.cal === "next") { mm++; if (mm > 12) { mm = 1; yy++; } }
        else { yy = Number(today.slice(0, 4)); mm = Number(today.slice(5, 7)); }
        crmState.calYm = yy + "-" + (mm < 10 ? "0" : "") + mm;
        crmState.calDay = "";
        crmRenderHome(box);
      });
    });
    box.querySelectorAll(".crm-cal-cell[data-day]").forEach(function (el) {
      el.addEventListener("click", function () {
        crmState.calDay = crmState.calDay === el.dataset.day ? "" : el.dataset.day;
        crmRenderHome(box);
      });
    });
    box.querySelectorAll("[data-go]").forEach(function (b) {
      b.addEventListener("click", function () {
        var g = b.dataset.go;
        if (g === "new") { crmState.editing = null; crmState.view = "editor"; crmRenderEditor(box, null); }
        else if (g === "oppnew") { crmState.editingOpp = null; crmState.view = "opp_edit"; crmRenderOppEditor(box, null); }
        else { crmState.view = g; crmDispatch(box); }
      });
    });
    crmBindTaskRows(box);
  }
  function crmTaskRow(t, noteHtml) {
    return '<div class="crm-task" data-id="' + esc(t.id) + '" data-kind="' + esc(t.kind) + '">' + noteHtml +
      '<span class="crm-task-kind">' + esc(t.kind) + "</span>" +
      '<span class="crm-task-name">' + esc(t.name) + "</span>" +
      '<span class="crm-stage ' + t.cls + '">' + esc(t.stage) + "</span></div>";
  }
  function crmBindTaskRows(box) {
    box.querySelectorAll(".crm-task[data-id]").forEach(function (el) {
      el.addEventListener("click", function () {
        if (el.dataset.kind === "商机") { crmOpenOpp(box, el.dataset.id); return; }
        var r = crmState.records.filter(function (x) { return x.id === el.dataset.id; })[0];
        if (r) { crmState.editing = r.id; crmState.view = "editor"; crmRenderEditor(box, r); }
      });
    });
  }
  // 待跟进口径：档案按 stage 未到结果态 + 商机按未关闭，两类都算"要动的事"
  function crmAllTasks() {
    var out = crmTaskRecs().map(function (r) {
      return { kind: "档案", id: r.id, name: r.name, stage: r.stage, next_at: r.next_at, cls: crmStageCls(r.stage) };
    });
    crmState.opps.forEach(function (o) {
      if (!o.next_at || CRM_OPP_CLOSED.indexOf(o.stage) >= 0) return;
      out.push({ kind: "商机", id: o.id, name: o.name, stage: o.stage, next_at: o.next_at, cls: "crm-opp-stage " + crmOppStageCls(o.stage) });
    });
    return out.sort(function (a, b) { return String(a.next_at).localeCompare(String(b.next_at)); });
  }

  // ---- 建档建议：从已抓到的公告里挑出还没建档的采购单位，一键生成档案 ----
  function crmNormName(s) {
    return String(s || "").replace(/[\s（）()【】、,，]/g, "").toLowerCase();
  }
  function crmBudgetTxt(n) {
    n = Number(n) || 0;
    if (!n) return "";
    return n >= 10000 ? (n / 10000).toFixed(n >= 1000000 ? 0 : 1) + "万" : Math.round(n) + "元";
  }
  function crmSuggestCandidates(items) {
    var owned = {};
    crmState.records.forEach(function (r) { owned[crmNormName(r.name)] = 1; });
    var seen = {}, out = [];
    items.forEach(function (it) {
      var c = String(it.purchase_company || it.org_name || "").trim();
      if (!c || it.is_end) return;
      var k = crmNormName(c);
      if (!k || owned[k] || seen[k]) return;
      seen[k] = 1;
      out.push(it);
    });
    out.sort(function (a, b) { return (Number(b.budget_num) || 0) - (Number(a.budget_num) || 0); });
    return out.slice(0, 30);
  }
  function crmRenderSuggest(box) {
    crmState.view = "suggest";
    if (crmState.sugCache) { crmSuggestView(box, crmState.sugCache); return; }
    box.innerHTML = crmFrame("suggest", '<div class="crm-view-head"><div><div class="crm-view-title">建档建议</div>' +
      '<div class="crm-view-sub">从看板已抓到的进行中公告里挑采购单位，一键建档案</div></div></div>' +
      '<div class="crm-none">正在读取公告数据…</div>');
    crmBindFrame(box);
    getJSON("data/zycg/list.json").then(function (d) {
      crmState.sugCache = (d && d.items) || [];
      crmSuggestView(box, crmState.sugCache);
    }).catch(function (e) {
      box.innerHTML = crmFrame("suggest", '<div class="crm-err">公告数据读取失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }
  function crmSuggestView(box, items) {
    var list = crmSuggestCandidates(items);
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">建档建议</div>' +
      '<div class="crm-view-sub">进行中的央采电子询价里，这些采购单位还没有档案（按预算从高到低，最多 30 条）</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">建议 <b>' + list.length + "</b></span>" +
      '<span class="crm-chip">已建档 <b>' + crmState.records.length + "</b></span></div></div>";
    if (!list.length) {
      html += '<div class="crm-empty">没有新的建档建议：进行中的公告采购单位都已经建档了。</div>';
    } else {
      html += '<div class="crm-sug-list">';
      list.forEach(function (it, idx) {
        html += '<div class="crm-sug-row">' +
          '<span class="crm-sug-n">' + (idx + 1) + "</span>" +
          '<span class="crm-sug-name" title="' + esc(it.enquiry_name || it.title || "") + '">' + esc(it.purchase_company || it.org_name || "") + "</span>" +
          '<span class="crm-sug-meta">' + esc(it.category || "") + " · 预算 " + (crmBudgetTxt(it.budget_num) || "未公示") +
          " · 截止 " + esc(String(it.end_time || "").slice(0, 10) || "未公示") + "</span>" +
          '<button type="button" class="crm-u-act ok" data-sug="' + idx + '">＋ 建档</button></div>';
      });
      html += "</div>";
    }
    box.innerHTML = crmFrame("suggest", html);
    crmBindFrame(box);
    box.querySelectorAll("[data-sug]").forEach(function (b) {
      b.addEventListener("click", function () {
        var it = list[Number(b.dataset.sug)];
        if (!it) return;
        b.disabled = true;
        b.textContent = "建档中…";
        var rec = {
          id: "r" + Date.now() + Math.floor(Math.random() * 900 + 100),
          name: String(it.purchase_company || it.org_name || "").slice(0, 120),
          source: "央采", stage: "线索", contact: "",
          budget: crmBudgetTxt(it.budget_num), next_at: "",
          notes: "项目：" + String(it.enquiry_name || it.title || "").slice(0, 200) +
            "\n询价编号：" + String(it.enquiry_no || "").slice(0, 60) +
            "\n品类：" + String(it.category || "").slice(0, 40) +
            "\n预算：" + String(it.budget_amount || "").slice(0, 20) +
            "\n投标截止：" + String(it.end_time || "").slice(0, 16) +
            "\n品牌要求：" + String(it.brands || "无").slice(0, 80),
          follows: [], files: []
        };
        crmApi("save", { record: rec }).then(function () {
          return crmApi("list").then(function (d) { crmState.records = d.records || []; });
        }).then(function () { crmSuggestView(box, items); })
          .catch(function (e) { b.disabled = false; b.textContent = "＋ 建档"; alert("建档失败：" + e.message); });
      });
    });
  }

  // ---- 客户查重：同名（去后缀）或同联系电话的档案归组，避免多人重复跟进 ----
  function crmCorpKey(s) {
    return crmNormName(s).replace(/(股份有限公司|有限责任公司|有限公司|集团|分公司|办事处)+$/g, "");
  }
  function crmRenderDup(box) {
    crmState.view = "dup";
    var recs = crmState.records;
    var byName = {}, byTel = {};
    recs.forEach(function (r) {
      var k = crmCorpKey(r.name);
      if (k) (byName[k] = byName[k] || []).push(r);
      var tels = String(r.contact || "").match(/\d{7,}/g) || [];
      tels.forEach(function (t) {
        var tail = t.slice(-8);
        (byTel[tail] = byTel[tail] || []).push(r);
      });
    });
    var nameGroups = Object.keys(byName).filter(function (k) { return byName[k].length > 1; });
    var telGroups = Object.keys(byTel).filter(function (k) {
      return byTel[k].length > 1 && byTel[k].some(function (r, i) { return byTel[k].indexOf(r) !== i; });
    });
    function block(title, sub, groups, pick) {
      var body = "";
      groups.forEach(function (k) {
        var arr = pick(k);
        var uniq = [];
        arr.forEach(function (r) { if (uniq.indexOf(r) < 0) uniq.push(r); });
        body += '<div class="crm-dup-grp"><div class="crm-dup-key">' + esc(title === "同名" ? k : "尾号 " + k) + "</div>" +
          uniq.map(function (r) {
            return '<div class="crm-dup-row" data-id="' + esc(r.id) + '">' +
              '<span class="crm-stage ' + crmStageCls(r.stage) + '">' + esc(r.stage) + "</span>" +
              '<span class="crm-dup-name">' + esc(r.name) + "</span>" +
              '<span class="crm-dup-meta">' + esc((r.owner === "admin" ? "管理员" : (r.owner || ""))) + " · 更新 " + esc(r.updated || "") + "</span></div>";
          }).join("") + "</div>";
      });
      return '<div class="crm-sec"><h4>' + sub + "</h4>" + (body || '<div class="crm-none">' + esc(title) + "检查没有发现重复</div>") + "</div>";
    }
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">客户查重</div>' +
      '<div class="crm-view-sub">按单位名称（去掉「有限公司」等后缀）与联系电话尾号比对全部档案</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">同名组 <b>' + nameGroups.length + "</b></span>" +
      '<span class="crm-chip">同电话组 <b>' + telGroups.length + "</b></span></div></div>" +
      block("同名", "疑似同一单位（" + nameGroups.length + " 组）", nameGroups, function (k) { return byName[k]; }) +
      block("同电话", "共用联系电话（" + telGroups.length + " 组）", telGroups, function (k) { return byTel[k]; });
    box.innerHTML = crmFrame("dup", html);
    crmBindFrame(box);
    box.querySelectorAll(".crm-dup-row").forEach(function (el) {
      el.addEventListener("click", function () {
        var r = recs.filter(function (x) { return x.id === el.dataset.id; })[0];
        if (r) { crmState.editing = r.id; crmState.view = "editor"; crmRenderEditor(box, r); }
      });
    });
  }

  // ---- 团队数据（仅管理员）：目标完成 / 跟进动态 / 下属单页 ----
  function crmRenderGoals(box) {
    crmState.view = "goals";
    var recs = crmState.records;
    var ymNow = crmDateKey(new Date()).slice(0, 7);
    var monthFollows = 0, activeFollowers = {};
    recs.forEach(function (r) {
      (r.follows || []).forEach(function (f) {
        if (String(f.at).slice(0, 7) === ymNow) {
          monthFollows++;
          activeFollowers[r.owner === "admin" ? "管理员" : (r.owner || "")] = 1;
        }
      });
    });
    var withNext = recs.filter(function (r) { return !!r.next_at; }).length;
    var overdue = crmTaskRecs().filter(function (r) { return String(r.next_at) < crmNowMin(); }).length;
    var win = recs.filter(function (r) { return r.stage === "中标"; }).length;
    var lost = recs.filter(function (r) { return r.stage === "丢单"; }).length;
    var rows = CRM_STAGES.map(function (s) {
      var n = recs.filter(function (r) { return r.stage === s; }).length;
      return { lb: s, n: n };
    });
    var max = Math.max.apply(null, rows.map(function (x) { return x.n; }).concat([1]));
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">目标完成情况</div>' +
      '<div class="crm-view-sub">全团队阶段分布与本月跟进强度</div></div></div>' +
      '<div class="crm-home-grid"><section class="crm-panel"><h4>阶段分布（' + recs.length + " 个档案）</h4>" +
      rows.map(function (x) {
        return '<div class="crm-funnel-row"><span class="crm-funnel-lb">' + x.lb + "</span>" +
          '<span class="crm-funnel-bar"><i style="width:' + Math.round((x.n / max) * 100) + '%"></i></span>' +
          '<span class="crm-funnel-n">' + x.n + "</span></div>";
      }).join("") + "</section>" +
      '<section class="crm-panel"><h4>关键指标</h4>' +
      '<div class="crm-kv"><span>中标率</span><b>' + ((win + lost) ? Math.round((win / (win + lost)) * 100) + "%" : "暂无结果") + "</b></div>" +
      '<div class="crm-kv"><span>已投标待结果</span><b>' + recs.filter(function (r) { return r.stage === "已投标"; }).length + "</b></div>" +
      '<div class="crm-kv"><span>本月跟进条数</span><b>' + monthFollows + "</b></div>" +
      '<div class="crm-kv"><span>本月有跟进的人</span><b>' + Object.keys(activeFollowers).length + "</b></div>" +
      '<div class="crm-kv"><span>逾期未跟进</span><b>' + overdue + "</b></div>" +
      '<div class="crm-kv"><span>设定了下次跟进</span><b>' + withNext + " / " + recs.length + "</b></div>" +
      "</section></div>";
    box.innerHTML = crmFrame("goals", html);
    crmBindFrame(box);
  }
  function crmRenderFeed(box) {
    crmState.view = "feed";
    var arr = [];
    crmState.records.forEach(function (r) {
      (r.follows || []).forEach(function (f) { arr.push({ at: f.at, text: f.text, r: r }); });
    });
    arr.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">跟进动态</div>' +
      '<div class="crm-view-sub">全团队最新跟进记录（最多 60 条）</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">跟进总数 <b>' + arr.length + "</b></span></div></div>" +
      (arr.length ? '<div class="crm-feed">' + arr.slice(0, 60).map(function (f) {
        return '<div class="crm-feed-row"><span class="crm-follow-at">' + esc(f.at) + "</span>" +
          '<span class="crm-feed-who">' + esc(f.r.owner === "admin" ? "管理员" : (f.r.owner || "")) + " · " + esc(f.r.name) + "</span>" +
          '<span class="crm-feed-txt">' + esc(f.text) + "</span></div>";
      }).join("") + "</div>" : '<div class="crm-none">还没有跟进记录</div>');
    box.innerHTML = crmFrame("feed", html);
    crmBindFrame(box);
  }
  function crmRenderMembers(box) {
    crmState.view = "members";
    var map = {};
    crmState.records.forEach(function (r) {
      var k = r.owner === "admin" ? "管理员" : (r.owner || "未标注");
      var o = map[k] || (map[k] = { n: 0, bid: 0, win: 0, lost: 0, late: 0, last: "", recs: [] });
      o.n++;
      if (r.stage === "已投标") o.bid++;
      if (r.stage === "中标") o.win++;
      if (r.stage === "丢单") o.lost++;
      if (r.next_at && String(r.next_at) < crmNowMin() && CRM_STAGES.indexOf(r.stage) < 3) o.late++;
      (r.follows || []).forEach(function (f) { if (String(f.at) > o.last) o.last = f.at; });
      o.recs.push(r);
    });
    var keys = Object.keys(map).sort(function (a, b) { return map[b].n - map[a].n; });
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">下属单页</div>' +
      '<div class="crm-view-sub">按人查看档案与跟进状态 · 点档案名进入编辑</div></div></div>';
    if (!keys.length) html += '<div class="crm-empty">还没有成员建立档案。</div>';
    keys.forEach(function (k) {
      var o = map[k];
      html += '<div class="crm-sec"><h4>' + esc(k) + "</h4>" +
        '<div class="crm-m-kv">档案 <b>' + o.n + "</b> 已投标 <b>" + o.bid + "</b> 中标 <b>" + o.win +
        "</b> 丢单 <b>" + o.lost + "</b> 逾期 <b>" + o.late + "</b> 最近跟进 <b>" + (o.last || "无") + "</b></div>" +
        '<div class="crm-m-list">' + o.recs.slice(0, 12).map(function (r) {
          return '<span class="crm-m-chip" data-id="' + esc(r.id) + '">' + esc(r.name) +
            '<i class="crm-stage ' + crmStageCls(r.stage) + '">' + esc(r.stage) + "</i></span>";
        }).join("") + "</div></div>";
    });
    box.innerHTML = crmFrame("members", html);
    crmBindFrame(box);
    box.querySelectorAll(".crm-m-chip").forEach(function (el) {
      el.addEventListener("click", function () {
        var r = crmState.records.filter(function (x) { return x.id === el.dataset.id; })[0];
        if (r) { crmState.editing = r.id; crmState.view = "editor"; crmRenderEditor(box, r); }
      });
    });
  }

  // ---- 修改主密码：新主密码只走接口，前端不留存 ----
  function crmRenderPasswd(box) {
    crmState.view = "passwd";
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">修改主密码</div>' +
      '<div class="crm-view-sub">改密后所有旧登录状态立即失效，需用新密码重新登录</div></div></div>' +
      '<div class="crm-ed-card"><div class="crm-form">' +
      '<label>新主密码（至少 8 位，建议 14 位以上含数字与符号）<input id="crm-apw1" type="password" maxlength="64" autocomplete="new-password"></label>' +
      '<label>再输一遍<input id="crm-apw2" type="password" maxlength="64" autocomplete="new-password"></label>' +
      '<div><button type="button" id="crm-apw-go" class="crm-btn primary">确认修改</button>' +
      '<span id="crm-apw-st" class="crm-save-status"></span></div>' +
      '<div class="crm-kb-readonly">提示：主密码是管理员总控口，成员各自的密码在「用户管理」里重置。' +
      '本站只对密码做加盐哈希存储，任何人（包括我）都无法反查明文，忘了只能重设。</div>' +
      "</div></div>";
    box.innerHTML = crmFrame("passwd", html);
    crmBindFrame(box);
    $("crm-apw-go").addEventListener("click", function () {
      var p1 = $("crm-apw1").value, p2 = $("crm-apw2").value, st = $("crm-apw-st");
      if (p1.length < 8) { st.textContent = "至少 8 位"; st.style.color = "#c0392b"; return; }
      if (p1 !== p2) { st.textContent = "两次输入不一致"; st.style.color = "#c0392b"; return; }
      st.textContent = "提交中…"; st.style.color = "";
      $("crm-apw-go").disabled = true;
      crmApi("set_admin_pw", { password: p1 }).then(function () {
        st.textContent = "已修改，请用新密码重新登录";
        $("crm-apw1").value = ""; $("crm-apw2").value = "";
        setTimeout(function () {
          crmSetToken(null); crmState.view = "home";
          renderCrmLogin($("crmbox"), "主密码已更新，请用新密码登录");
        }, 1200);
      }).catch(function (e) {
        st.textContent = "修改失败：" + e.message; st.style.color = "#c0392b";
        $("crm-apw-go").disabled = false;
      });
    });
  }

  // ---- 模型密钥：DeepSeek key 只存服务端 KV，界面只显末四位，设置/检测仅主管理员 ----
  function crmRenderAiKey(box) {
    crmState.view = "aikey";
    aiApi("key_status").then(function (d) {
      if (plat !== "crm") return;
      var meta = d.configured
        ? '<div class="crm-kb-readonly">已配置：密钥末四位 <b>····' + esc(d.tail4) + "</b> · 模型 " + esc(d.model) +
          " · 设置于 " + esc(d.set_at || "—") + "。密钥加密存于服务端，任何人（包括我）都无法在界面反查完整密钥。</div>"
        : '<div class="crm-kb-readonly">尚未配置密钥。配置后「官网核验选型」才能调用大模型比对。</div>';
      var reg = (d.registry || []).map(function (m) {
        return '<div class="crm-user"><span class="crm-user-mail">' + esc(m.brand + " " + m.model) + "</span>" +
          '<span class="crm-user-name">' + esc(m.cpu) + "</span>" +
          '<span class="crm-user-name">' + (m.source_type === "official" ? "品牌官网" : (m.source_type === "third" ? "第三方" : "厂商站点·待确认")) + "</span>" +
          '<span class="crm-user-name">' + (m.origin === "web" ? "全网发现 " + (m.added_at || "") : "内置") + "</span>" +
          (m.origin === "web" ? '<button type="button" class="crm-u-act no" data-regdel="' + esc(m.url) + '">移除</button>' : "") +
          '<a class="crm-u-act ok" href="' + esc(m.url) + '" target="_blank">官网规格页</a></div>';
      }).join("");
      var html = '<div class="crm-view-head"><div><div class="crm-view-title">模型密钥</div>' +
        '<div class="crm-view-sub">配置 DeepSeek 密钥 · 官网核验选型用 · 密钥只存服务端，界面只显末四位</div></div></div>' +
        '<div class="crm-ed-card"><div class="crm-form">' + meta +
        '<label>DeepSeek 密钥<input id="crm-aikey" type="password" maxlength="120" autocomplete="off" placeholder="粘贴密钥（不会回显）"></label>' +
        '<div><button type="button" class="crm-btn ghost" id="crm-ai-adv-toggle">高级设置（换平台时才需要）</button></div>' +
        '<div id="crm-ai-adv" class="hide">' +
        '<label>接口地址（默认官方，兼容 OpenAI 格式可改）<input id="crm-aibase" type="text" maxlength="120" value="' + esc(d.base_url || "https://api.deepseek.com") + '"></label>' +
        '<label>模型名（默认 deepseek-chat）<input id="crm-aimodel" type="text" maxlength="60" value="' + esc(d.model || "deepseek-chat") + '"></label>' +
        '</div>' +
        '<div><button type="button" id="crm-aikey-save" class="crm-btn primary">保存密钥</button>' +
        '<button type="button" id="crm-aikey-test" class="crm-btn">检测可用性</button>' +
        '<span id="crm-aikey-st" class="crm-save-status"></span></div>' +
        '<div class="crm-kb-readonly">安全说明：密钥提交后只存服务端 KV，前端与浏览器缓存均不留存；检测会真调一次大模型验证。' +
        '官网核验需登录内部协作才能用，并按身份限速，避免密钥被滥用刷量。</div></div></div>' +
        '<div class="crm-sec"><h4>已登记的官网规格页（' + (d.registry || []).length + '）</h4>' + reg +
        '<div class="crm-kb-readonly">内置条目为已验证官网页；标「全网发现」的由全网核验成功后自动入库（只收已成功抓到正文的厂商页，第三方经销商页不收）。' +
        '走登记表模式复用时不产生搜索/抓取费，但模型比对的 token 费仍按次计。全网发现的条目可移除，内置条目不可删。</div></div>';
      box.innerHTML = crmFrame("aikey", html);
      crmBindFrame(box);
      box.querySelectorAll("button[data-regdel]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("移除该登记条目？\n\n只从登记表移除，不影响官网页面本身。移除后全网模式仍可能再次发现它。")) return;
          aiApi("reg_delete", { url: b.dataset.regdel }).then(function () { crmRenderAiKey(box); })
            .catch(function (e) { alert("移除失败：" + e.message); });
        });
      });
      var advBtn = $("crm-ai-adv-toggle");
      if (advBtn) advBtn.addEventListener("click", function () {
        var p = $("crm-ai-adv");
        if (p) p.classList.toggle("hide");
      });
      $("crm-aikey-save").addEventListener("click", function () {
        var key = $("crm-aikey").value.trim(), st = $("crm-aikey-st");
        if (key.length < 20) { st.textContent = "密钥长度不足"; st.style.color = "#c0392b"; return; }
        st.textContent = "保存中…"; st.style.color = "";
        aiApi("key_set", { key: key, base_url: $("crm-aibase").value.trim(), model: $("crm-aimodel").value.trim() })
          .then(function (r) {
            $("crm-aikey").value = "";
            st.textContent = "已保存，末四位 ····" + r.tail4; st.style.color = "#27ae60";
            crmRenderAiKey(box);
          }).catch(function (e) { st.textContent = "保存失败：" + e.message; st.style.color = "#c0392b"; });
      });
      $("crm-aikey-test").addEventListener("click", function () {
        var st = $("crm-aikey-st");
        st.textContent = "检测中…"; st.style.color = "";
        aiApi("key_test").then(function () {
          st.textContent = "密钥可用 ✓"; st.style.color = "#27ae60";
        }).catch(function (e) { st.textContent = "检测失败：" + e.message; st.style.color = "#c0392b"; });
      });
    }).catch(function (e) {
      box.innerHTML = crmFrame("aikey", '<div class="crm-view-head"><div><div class="crm-view-title">模型密钥</div></div></div>' +
        '<div class="crm-kb-readonly">加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  // ---- 用量统计：管理员看每天 token 与费用（仅主管理员）----
  function crmRenderUsage(box) {
    crmState.view = "usage";
    aiApi("usage_stats", { days: 14 }).then(function (d) {
      if (plat !== "crm") return;
      var days = d.days || [], t = d.total || {};
      var maxCost = Math.max.apply(null, days.map(function (x) { return x.cost_yuan || 0; }).concat([0.000001]));
      var rows = days.map(function (x) {
        var pct = Math.round((x.cost_yuan || 0) / maxCost * 100);
        return '<tr><td>' + esc(x.date) + '</td><td>' + x.calls + '</td><td>' + x.token_in + '</td><td>' +
          x.token_out + '</td><td>' + x.cached + '</td><td>' + (x.search_calls || 0) + ' / ' + (x.fetch_calls || 0) +
          '</td><td>¥' + (x.cost_yuan || 0) + '</td>' +
          '<td><div class="usage-bar"><i style="width:' + pct + '%"></i></div></td></tr>';
      }).join("");
      var recent = (d.recent || []).map(function (r) {
        return '<tr><td>' + esc((r.at || "").slice(0, 16).replace("T", " ")) + '</td><td>' + esc(r.identity) +
          '</td><td>' + (r.mode === "web" ? "全网" : "登记表") + '</td><td>' + r.token_in + ' / ' + r.token_out +
          '</td><td>' + (r.search_calls || 0) + ' / ' + (r.fetch_calls || 0) + '</td><td>' + esc(r.period || "") +
          '</td><td>¥' + (r.cost_yuan || 0) + '</td></tr>';
      }).join("");
      var html = '<div class="crm-view-head"><div><div class="crm-view-title">用量统计</div>' +
        '<div class="crm-view-sub">选型核验的 token 与费用 · 按北京时间自然日聚合 · 仅管理员可见</div></div></div>' +
        '<div class="crm-card"><div class="crm-kb-readonly">统计区间合计：核验 <b>' + t.calls + '</b> 次 · 输入 <b>' +
        t.token_in + '</b> token · 输出 <b>' + t.token_out + '</b> token · 缓存命中 <b>' + t.cached +
        '</b> · 搜索/抓取 <b>' + (t.search_calls || 0) + ' / ' + (t.fetch_calls || 0) + '</b> 次 · 花费约 <b>¥' +
        (t.cost_yuan || 0) + '</b><br>' + esc(d.price_note || "") + '</div>' +
        '<div class="crm-view-sub" style="margin:10px 0 6px">按天明细（最近 ' + days.length + ' 天）</div>' +
        '<table class="verify-table"><thead><tr><th>日期</th><th>次数</th><th>输入token</th><th>输出token</th>' +
        '<th>缓存命中</th><th>搜索/抓取</th><th>费用</th><th>占比</th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="8">区间内暂无核验记录</td></tr>') + '</tbody></table>' +
        '<div class="crm-view-sub" style="margin:14px 0 6px">最近 50 次核验明细</div>' +
        '<table class="verify-table"><thead><tr><th>时间</th><th>成员</th><th>模式</th><th>输入/输出token</th>' +
        '<th>搜索/抓取</th><th>时段</th><th>费用</th></tr></thead><tbody>' +
        (recent || '<tr><td colspan="7">暂无明细</td></tr>') + '</tbody></table></div>';
      box.innerHTML = crmFrame("usage", html);
      crmBindFrame(box);
    }).catch(function (e) {
      box.innerHTML = crmFrame("usage", '<div class="crm-kb-readonly">加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  // ---- 登录记录：谁登录了看板与内部协作（含失败尝试），主管理员与子管理员可见 ----
  // IP、归属地、设备一律由服务端从请求头采集，前端只展示，不接受客户端自报。
  function visitApi(action, body) {
    var b = { action: action };
    if (body) Object.keys(body).forEach(function (k) { b[k] = body[k]; });
    var headers = { "Content-Type": "application/json" };
    var t = crmToken();
    if (t) headers["x-crm-token"] = t;
    return fetch("api/visit", { method: "POST", headers: headers, body: JSON.stringify(b) })
      .then(function (r) {
        if (r.status === 403) { crmSetToken(null); throw new Error("auth expired"); }
        return r.json().then(function (d) {
          if (!d || !d.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
          return d;
        });
      });
  }
  function visitWho(v) {
    if (v.kind !== "member") return "访客（仅过访问密码门）";
    if (v.who === "admin") return "主管理员";
    return (v.name ? v.name + " · " : "") + (v.who || "未知账号");
  }
  function visitGeo(x) {
    var parts = [];
    if (x.country) parts.push(x.country);
    if (x.region && x.region !== x.city) parts.push(x.region);
    if (x.city) parts.push(x.city);
    return parts.length ? parts.join(" · ") : "未提供";
  }
  function crmRenderVisits(box) {
    crmState.view = "visits";
    visitApi("list").then(function (d) {
      if (plat !== "crm") return;
      var s = d.summary || {};
      var onlyFail = !!crmState.visitFail;
      var all = d.visits || [];
      var list = onlyFail ? all.filter(function (v) { return !v.ok; }) : all;
      var rows = list.map(function (v) {
        return "<tr><td>" + esc(v.at || "") + "</td>" +
          "<td>" + (v.kind === "member" ? "内部协作登录" : "看板密码门") + "</td>" +
          "<td>" + esc(visitWho(v)) + "</td>" +
          "<td>" + (v.ok ? '<span class="visit-ok">成功</span>'
            : '<span class="visit-bad">失败</span>' + (v.note ? " · " + esc(v.note) : "")) + "</td>" +
          "<td><code>" + esc(v.ip || "") + "</code></td>" +
          "<td>" + esc(visitGeo(v)) + "</td>" +
          "<td>" + esc(v.device || "") + "</td></tr>";
      }).join("");
      var ipRows = (d.ips || []).map(function (x) {
        var ids = (x.names || []).join("、") + ((x.names || []).length && (x.who || []).length ? " / " : "");
        var ids2 = ids + (x.who || []).map(function (w) { return w === "admin" ? "主管理员" : w; }).join("、");
        return "<tr><td><code>" + esc(x.ip || "") + "</code></td>" +
          "<td>" + esc(visitGeo(x)) + "</td>" +
          "<td>" + esc(x.first || "") + "</td><td>" + esc(x.last || "") + "</td>" +
          "<td>" + (Number(x.hits) || 0) + "</td>" +
          "<td>" + (Number(x.ok) || 0) + " / " + (Number(x.fail) || 0) + "</td>" +
          "<td>" + esc(ids2 || "—") + "</td>" +
          "<td>" + esc(x.device || "") + "</td></tr>";
      }).join("");
      var html = '<div class="crm-view-head"><div><div class="crm-view-title">登录记录</div>' +
        '<div class="crm-view-sub">看板访问密码门与内部协作登录的真实 IP、归属地与设备 · 含失败尝试 · 主管理员与子管理员可见</div></div></div>' +
        '<div class="crm-card">' +
        '<div class="crm-kb-readonly">最近记录 <b>' + (s.total || 0) + '</b> 条（成功 <b>' + (s.total_ok || 0) +
        '</b> / 失败 <b>' + (s.total_fail || 0) + '</b>）· 独立 IP <b>' + (s.ip_count || 0) +
        '</b> 个 · 今日登录 <b>' + (s.today || 0) + '</b> 个 IP / <b>' + (s.today_ok || 0) +
        '</b> 次成功 / <b>' + (s.today_fail || 0) + '</b> 次失败<br>' +
        '明细保留最近 1000 次登录，按北京时间记录；同一 IP 同一结果 60 秒内只记一条，单 IP 每小时最多 60 条。</div>' +
        '<div class="crm-view-sub" style="margin:10px 0 6px">' +
        '<button type="button" class="crm-btn ghost" id="visit-refresh">刷新</button> ' +
        '<button type="button" class="crm-btn ghost" id="visit-fail">' + (onlyFail ? "看全部" : "只看失败") + '</button>' +
        ' 当前显示 ' + list.length + ' 条</div>' +
        '<table class="verify-table"><thead><tr><th>时间</th><th>入口</th><th>身份</th><th>结果</th>' +
        '<th>IP</th><th>归属地</th><th>设备</th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="7">暂无登录记录</td></tr>') + '</tbody></table>' +
        '<div class="crm-view-sub" style="margin:14px 0 6px">按 IP 汇总（最近登录在前）</div>' +
        '<table class="verify-table"><thead><tr><th>IP</th><th>归属地</th><th>首次</th><th>最近</th>' +
        '<th>次数</th><th>成功/失败</th><th>关联身份</th><th>设备</th></tr></thead><tbody>' +
        (ipRows || '<tr><td colspan="8">暂无 IP 记录</td></tr>') + '</tbody></table></div>';
      box.innerHTML = crmFrame("visits", html);
      crmBindFrame(box);
      var rf = $("visit-refresh");
      if (rf) rf.addEventListener("click", function () { crmRenderVisits(box); });
      var fb = $("visit-fail");
      if (fb) fb.addEventListener("click", function () {
        crmState.visitFail = !crmState.visitFail;
        crmRenderVisits(box);
      });
    }).catch(function (e) {
      box.innerHTML = crmFrame("visits", '<div class="crm-kb-readonly">加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  // ---- 商机：一单一对象的推进过程，挂在客户档案下但独立跟进 ----
  var CRM_OPP_CLOSED = ["赢单", "输单", "暂停"];
  function crmOppStageCls(s) {
    return "crm-os" + Math.max(1, CRM_OPP_STAGES.indexOf(s) + 1);
  }
  function crmMoney(n) {
    n = Number(n) || 0;
    if (!n) return "—";
    if (n >= 100000000) return (n / 100000000).toFixed(2) + "亿";
    if (n >= 10000) return (n / 10000).toFixed(n >= 1000000 ? 0 : 1) + "万";
    return n + "元";
  }
  function crmOppOpen(list) {
    return list.filter(function (o) { return CRM_OPP_CLOSED.indexOf(o.stage) < 0; });
  }
  function crmOppWeighted(list) {
    var s = 0;
    list.forEach(function (o) { s += (Number(o.amount_num) || 0) * (CRM_OPP_W[o.stage] || 0); });
    return s;
  }
  function crmOppLate(list) {
    var now = crmNowMin();
    return list.filter(function (o) { return !!o.next_at && String(o.next_at) < now && CRM_OPP_CLOSED.indexOf(o.stage) < 0; });
  }
  function crmOppsOf(recordId) {
    return crmState.opps.filter(function (o) { return o.record_id === recordId; });
  }
  function crmReloadOpps() {
    return crmApi("opp_list").then(function (o) { crmState.opps = o.opps || []; });
  }
  function crmOppRow(o, isAdmin, extra) {
    var late = !!o.next_at && String(o.next_at) < crmNowMin() && CRM_OPP_CLOSED.indexOf(o.stage) < 0;
    return '<div class="crm-opp-row" data-id="' + esc(o.id) + '">' +
      '<span class="crm-opp-stage ' + crmOppStageCls(o.stage) + '">' + esc(o.stage) + "</span>" +
      '<span class="crm-opp-name">' + esc(o.name) + "</span>" +
      '<span class="crm-opp-cust">' + esc(o.customer || "未关联客户") + "</span>" +
      '<span class="crm-opp-amt">' + crmMoney(o.amount_num) + "</span>" +
      '<span class="crm-opp-meta">' + esc(o.source || "") +
      (o.expect_at ? " · 预计 " + esc(o.expect_at) : "") +
      (o.next_at ? ' · <span class="' + (late ? "crm-nx-late" : "crm-nx") + '">' +
        (late ? "逾期 " : "下次 ") + esc(String(o.next_at).slice(5)) + "</span>" : "") +
      (isAdmin ? " · " + esc(o.owner === "admin" ? "管理员" : (o.owner || "")) : "") +
      "</span>" + (extra || "") + "</div>";
  }
  function crmRenderOpps(box) {
    crmState.view = "opps";
    var isAdmin = crmSeeAll();
    var all = crmState.opps;
    var open = crmOppOpen(all);
    var list = crmState.oppFilter ? all.filter(function (o) { return o.stage === crmState.oppFilter; }) : all;
    var html = '<div class="crm-view-head"><div><div class="crm-view-title">商机列表</div>' +
      '<div class="crm-view-sub">一单一对象的推进过程 · 关联客户档案，金额与阶段独立于档案</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">商机 <b>' + all.length + "</b></span>" +
      '<span class="crm-chip">推进中 <b>' + open.length + "</b></span>" +
      '<span class="crm-chip">加权金额 <b>' + crmMoney(crmOppWeighted(open)) + "</b></span>" +
      '<span class="crm-chip">逾期 <b>' + crmOppLate(all).length + "</b></span></div>" +
      '<button id="crm-opp-new" class="crm-btn primary" type="button">＋ 新建商机</button></div>' +
      '<div class="crm-cat-btns">' + ["全部"].concat(CRM_OPP_STAGES).map(function (s) {
        var key = s === "全部" ? "" : s;
        return '<button type="button" class="crm-cat-btn' + (key === crmState.oppFilter ? " on" : "") +
          '" data-of="' + esc(key) + '">' + s + "</button>";
      }).join("") + "</div>";
    html += list.length ? '<div class="crm-opp-list">' + list.map(function (o) { return crmOppRow(o, isAdmin); }).join("") + "</div>"
      : '<div class="crm-empty">' + (crmState.oppFilter ? "该阶段还没有商机。" : "还没有商机。点右上「＋ 新建商机」录第一单——从看到询价、报出价格到开标结果，每一单都能单独跟。") + "</div>";
    box.innerHTML = crmFrame("opps", html);
    crmBindFrame(box);
    $("crm-opp-new").addEventListener("click", function () {
      crmState.editingOpp = null; crmState.view = "opp_edit"; crmRenderOppEditor(box, null);
    });
    box.querySelectorAll("[data-of]").forEach(function (b) {
      b.addEventListener("click", function () { crmState.oppFilter = b.dataset.of; crmRenderOpps(box); });
    });
    box.querySelectorAll(".crm-opp-row").forEach(function (el) {
      el.addEventListener("click", function () { crmOpenOpp(box, el.dataset.id); });
    });
  }
  function crmOpenOpp(box, id) {
    var o = crmState.opps.filter(function (x) { return x.id === id; })[0];
    if (!o) return;
    crmState.editingOpp = o;
    crmState.view = "opp_edit";
    crmRenderOppEditor(box, o);
  }
  function crmOppMove(box, id, dir) {
    var o = crmState.opps.filter(function (x) { return x.id === id; })[0];
    if (!o) return;
    var i = CRM_OPP_STAGES.indexOf(o.stage);
    var j = i + dir;
    if (i < 0 || j < 0 || j >= CRM_OPP_STAGES.length) return;
    o.stage = CRM_OPP_STAGES[j];
    crmApi("opp_save", { opp: o }).then(crmReloadOpps).then(function () { crmRenderOppBoard(box); })
      .catch(function (e) { alert("阶段更新失败：" + e.message); crmReloadOpps().then(function () { crmRenderOppBoard(box); }); });
  }
  function crmRenderOppBoard(box) {
    crmState.view = "opp_board";
    var all = crmState.opps;
    var cols = CRM_OPP_STAGES.map(function (s) {
      var items = all.filter(function (o) { return o.stage === s; });
      var amt = items.reduce(function (a, o) { return a + (Number(o.amount_num) || 0); }, 0);
      return '<div class="crm-kan-col"><div class="crm-kan-head"><span class="crm-opp-stage ' + crmOppStageCls(s) +
        '">' + s + "</span><b>" + items.length + "</b><i>" + crmMoney(amt) + "</i></div>" +
        (items.length ? items.map(function (o) {
          var i = CRM_OPP_STAGES.indexOf(s);
          return '<div class="crm-kan-card" data-id="' + esc(o.id) + '">' +
            '<div class="crm-kan-name">' + esc(o.name) + "</div>" +
            '<div class="crm-kan-meta">' + esc(o.customer || "未关联客户") + " · " + crmMoney(o.amount_num) + "</div>" +
            (o.next_at ? '<div class="crm-kan-due">' + esc(String(o.next_at).slice(5)) + "</div>" : "") +
            '<div class="crm-kan-acts">' +
            (i > 0 ? '<button type="button" data-back="' + esc(o.id) + '">◂ 回退</button>' : "") +
            (i < CRM_OPP_STAGES.length - 1 ? '<button type="button" data-fwd="' + esc(o.id) + '">推进 ▸</button>' : "") +
            "</div></div>";
        }).join("") : '<div class="crm-none">暂无</div>') + "</div>";
    }).join("");
    box.innerHTML = crmFrame("opp_board",
      '<div class="crm-view-head"><div><div class="crm-view-title">商机看板</div>' +
      '<div class="crm-view-sub">按阶段推进 · 点卡片进详情，「推进/回退」直接改阶段</div></div>' +
      '<div class="crm-chips"><span class="crm-chip">合计 <b>' + all.length + "</b></span>" +
      '<span class="crm-chip">推进中金额 <b>' + crmMoney(crmOppOpen(all).reduce(function (a, o) { return a + (Number(o.amount_num) || 0); }, 0)) + "</b></span></div></div>" +
      '<div class="crm-kanban">' + cols + "</div>");
    crmBindFrame(box);
    box.querySelectorAll(".crm-kan-card").forEach(function (el) {
      el.addEventListener("click", function (e) {
        if (e.target && e.target.dataset && (e.target.dataset.fwd || e.target.dataset.back)) return;
        crmOpenOpp(box, el.dataset.id);
      });
    });
    box.querySelectorAll("[data-fwd]").forEach(function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); crmOppMove(box, b.dataset.fwd, 1); });
    });
    box.querySelectorAll("[data-back]").forEach(function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); crmOppMove(box, b.dataset.back, -1); });
    });
  }
  function crmRenderOppStats(box) {
    crmState.view = "opp_stats";
    var all = crmState.opps;
    var open = crmOppOpen(all);
    var win = all.filter(function (o) { return o.stage === "赢单"; });
    var lost = all.filter(function (o) { return o.stage === "输单"; });
    var maxN = Math.max.apply(null, CRM_OPP_STAGES.map(function (s) {
      return all.filter(function (o) { return o.stage === s; }).length;
    }).concat([1]));
    var funnel = CRM_OPP_STAGES.map(function (s) {
      var items = all.filter(function (o) { return o.stage === s; });
      var amt = items.reduce(function (a, o) { return a + (Number(o.amount_num) || 0); }, 0);
      return '<div class="crm-funnel-row"><span class="crm-funnel-lb">' + s + "</span>" +
        '<span class="crm-funnel-bar"><i style="width:' + Math.round((items.length / maxN) * 100) + '%"></i></span>' +
        '<span class="crm-funnel-n">' + items.length + "</span>" +
        '<span class="crm-funnel-amt">' + crmMoney(amt) + "</span></div>";
    }).join("");
    function distBy(key) {
      var m = {};
      all.forEach(function (o) {
        var k = o[key] || "未填写";
        var x = m[k] || (m[k] = { n: 0, amt: 0 });
        x.n++; x.amt += Number(o.amount_num) || 0;
      });
      var ks = Object.keys(m).sort(function (a, b) { return m[b].amt - m[a].amt; });
      return ks.length ? ks.map(function (k) {
        return '<div class="crm-kv"><span>' + esc(k) + " · " + m[k].n + " 单</span><b>" + crmMoney(m[k].amt) + "</b></div>";
      }).join("") : '<div class="crm-none">暂无数据</div>';
    }
    var noFollow = all.filter(function (o) { return !(o.follows && o.follows.length); });
    var soon = open.filter(function (o) {
      var e = String(o.expect_at || "");
      if (e.length < 7) return false;
      var d = new Date(Number(e.slice(0, 4)), Number(e.slice(5, 7)), 0);
      return d.getTime() - Date.now() < 30 * 86400000;
    });
    var avg = open.length ? open.reduce(function (a, o) { return a + (Number(o.amount_num) || 0); }, 0) / open.length : 0;
    box.innerHTML = crmFrame("opp_stats",
      '<div class="crm-view-head"><div><div class="crm-view-title">商机分析</div>' +
      '<div class="crm-view-sub">阶段分布、金额加权与跟进缺口 · 概率为默认口径（初步接触 10% 至投标中 60%）</div></div></div>' +
      '<div class="crm-home-grid"><section class="crm-panel"><h4>商机漏斗（' + all.length + " 单）</h4>" + funnel + "</section>" +
      '<section class="crm-panel"><h4>关键指标</h4>' +
      '<div class="crm-kv"><span>推进中商机金额合计</span><b>' + crmMoney(open.reduce(function (a, o) { return a + (Number(o.amount_num) || 0); }, 0)) + "</b></div>" +
      '<div class="crm-kv"><span>加权预测（期望成交额）</span><b>' + crmMoney(crmOppWeighted(open)) + "</b></div>" +
      '<div class="crm-kv"><span>平均单笔（推进中）</span><b>' + crmMoney(Math.round(avg)) + "</b></div>" +
      '<div class="crm-kv"><span>赢单 / 输单</span><b>' + win.length + " / " + lost.length + "</b></div>" +
      '<div class="crm-kv"><span>有结果商机的赢单率</span><b>' + ((win.length + lost.length) ? Math.round((win.length / (win.length + lost.length)) * 100) + "%" : "暂无结果") + "</b></div>" +
      '<div class="crm-kv"><span>30 天内预计成交</span><b>' + soon.length + "</b></div>" +
      '<div class="crm-kv"><span>逾期未跟进</span><b>' + crmOppLate(all).length + "</b></div>" +
      '<div class="crm-kv"><span>一次跟进都没记</span><b>' + noFollow.length + "</b></div>" +
      "</section></div>" +
      '<div class="crm-home-grid"><section class="crm-panel"><h4>按来源</h4>' + distBy("source") + "</section>" +
      '<section class="crm-panel"><h4>按客户（金额前 8）</h4>' + distBy("customer") + "</section></div>" +
      (noFollow.length ? '<section class="crm-panel"><h4>待补跟进</h4>' +
        noFollow.slice(0, 10).map(function (o) { return crmOppRow(o, crmSeeAll()); }).join("") + "</section>" : ""));
    crmBindFrame(box);
    box.querySelectorAll(".crm-opp-row").forEach(function (el) {
      el.addEventListener("click", function () { crmOpenOpp(box, el.dataset.id); });
    });
  }
  function crmRenderOppEditor(box, o) {
    crmState.view = "opp_edit";
    var isNew = !o;
    if (isNew) {
      var pre = crmState.oppPre || {};
      o = { id: "o" + Date.now() + Math.floor(Math.random() * 900 + 100), name: pre.name || "",
        record_id: pre.record_id || "", customer: pre.customer || "", source: pre.source || "央采",
        stage: "初步接触", amount: "", amount_num: 0, expect_at: "",
        next_at: "", competitor: "", notes: "", follows: [] };
    }
    crmState.editingOpp = o;
    var opt = function (arr, cur) {
      return arr.map(function (x) {
        return '<option value="' + esc(x) + '"' + (x === cur ? " selected" : "") + ">" + esc(x) + "</option>";
      }).join("");
    };
    var recOpts = '<option value="">（不关联客户档案）</option>' + crmState.records.map(function (r) {
      return '<option value="' + esc(r.id) + '"' + (r.id === o.record_id ? " selected" : "") + ">" + esc(r.name) + "</option>";
    }).join("");
    var body = '<div class="crm-ed-bar">' +
      '<button id="crm-oback" class="crm-btn ghost" type="button">← 返回</button>' +
      '<h3 class="crm-ed-title">' + (isNew ? "新建商机" : "编辑商机") + "</h3>" +
      '<span id="crm-ost" class="crm-save-status"></span>' +
      '<button id="crm-osave" class="crm-btn primary" type="button">保存商机</button>' +
      (isNew ? "" : '<button id="crm-odel" class="crm-btn danger" type="button">移入回收站</button>') +
      "</div>" +
      '<div class="crm-ed-card"><div class="crm-form">' +
      '<label>商机名称 <input id="crm-o-name" maxlength="120" value="' + esc(o.name) + '" placeholder="如：某局服务器询价 / XX 单位笔记本批采"></label>' +
      '<div class="crm-row"><label>关联客户档案 <select id="crm-o-rec">' + recOpts + "</select></label>" +
      '<label>来源 <select id="crm-o-src">' + opt(CRM_SOURCES, o.source) + "</select></label></div>" +
      '<div class="crm-row"><label>阶段 <select id="crm-o-stage">' + opt(CRM_OPP_STAGES, o.stage) + "</select></label>" +
      '<label>金额（元）<input id="crm-o-amt" type="number" min="0" step="1000" value="' + esc(String(o.amount_num || "")) + '" placeholder="如 180000"></label></div>' +
      '<div class="crm-row"><label>预计成交（月）<input id="crm-o-exp" type="month" value="' + esc(o.expect_at || "") + '"></label>' +
      '<label>下次跟进 <input id="crm-o-next" type="datetime-local" value="' + esc(String(o.next_at || "").replace(" ", "T")) + '"></label></div>' +
      '<label>竞争对手 <input id="crm-o-comp" maxlength="120" value="' + esc(o.competitor || "") + '" placeholder="联想 / 软通华方 / 攀升…"></label>' +
      '<label>备注 <textarea id="crm-o-notes" rows="3" maxlength="4000" placeholder="需求要点、参数门槛、内部判断、报价策略">' + esc(o.notes || "") + "</textarea></label>" +
      '<div class="crm-cell-hint">金额只填数字，加权预测按阶段概率折算；赢单/输单/暂停不再计入推进中。</div>' +
      "</div>" +
      '<div class="crm-sec"><h4>推进记录</h4>' +
      '<div class="crm-follows">' + ((o.follows || []).slice().reverse().map(function (f) {
        return '<div class="crm-follow"><span class="crm-follow-at">' + esc(f.at) + "</span> " + esc(f.text) + "</div>";
      }).join("") || '<div class="crm-none">暂无推进记录</div>') + "</div>" +
      '<div class="crm-follow-add"><input id="crm-ofollow-in" maxlength="2000" placeholder="今天推进到哪一步了？">' +
      '<button id="crm-ofollow-go" class="crm-btn primary" type="button">添加推进</button></div></div></div>';
    box.innerHTML = crmFrame("opp_edit", body);
    crmBindFrame(box);
    function collect() {
      o.name = $("crm-o-name").value.trim();
      o.record_id = $("crm-o-rec").value;
      var r = crmState.records.filter(function (x) { return x.id === o.record_id; })[0];
      o.customer = r ? r.name : "";
      o.source = $("crm-o-src").value;
      o.stage = $("crm-o-stage").value;
      o.amount_num = Number($("crm-o-amt").value) || 0;
      o.amount = o.amount_num ? String(o.amount_num) : "";
      o.expect_at = $("crm-o-exp").value;
      o.next_at = $("crm-o-next").value.replace("T", " ").slice(0, 16);
      o.competitor = $("crm-o-comp").value.trim();
      o.notes = $("crm-o-notes").value;
    }
    function st(msg, bad) {
      var el = $("crm-ost");
      if (el) { el.textContent = msg; el.style.color = bad ? "#c0392b" : "#1e7e44"; }
    }
    function reloadBack() {
      return crmReloadOpps().then(function () { crmState.view = "opps"; crmRenderOpps(box); });
    }
    $("crm-oback").addEventListener("click", function () {
      crmState.editingOpp = null;
      var p = crmState.oppPre;
      crmState.oppPre = null;
      // 从客户档案里点进来的，退回原档案，不要把人流扔到商机列表
      if (p && p.record_id) {
        var rec = crmState.records.filter(function (x) { return x.id === p.record_id; })[0];
        if (rec) { crmState.editing = rec.id; crmState.view = "editor"; crmRenderEditor(box, rec); return; }
      }
      crmState.view = "opps";
      crmRenderOpps(box);
    });
    $("crm-osave").addEventListener("click", function () {
      collect();
      if (!o.name) { st("商机名称必填", true); $("crm-o-name").focus(); return; }
      $("crm-osave").disabled = true;
      st("保存中…");
      crmApi("opp_save", { opp: o }).then(function () {
        st("已保存 ✓");
        return new Promise(function (rs) { setTimeout(rs, 450); });
      }).then(reloadBack).catch(function (e) { st("保存失败：" + e.message, true); $("crm-osave").disabled = false; });
    });
    $("crm-ofollow-go").addEventListener("click", function () {
      var t = $("crm-ofollow-in").value.trim();
      if (!t) return;
      collect();
      o.follows = o.follows || [];
      var d = new Date();
      o.follows.push({ at: crmDateKey(d) + " " + (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes(), text: t });
      crmApi("opp_save", { opp: o }).then(crmReloadOpps).then(function () {
        crmState.editingOpp = crmState.opps.filter(function (x) { return x.id === o.id; })[0] || o;
        crmRenderOppEditor(box, crmState.editingOpp);
      }).catch(function (e) { st("记录失败：" + e.message, true); });
    });
    if (!isNew) {
      $("crm-odel").addEventListener("click", function () {
        if (!confirm("确认将商机「" + o.name + "」移入回收站？\n7 天内可恢复，超期自动彻底清除。")) return;
        crmApi("opp_del", { id: o.id }).then(function () {
          crmState.editingOpp = null;
          return crmReloadOpps();
        }).then(function () { crmState.view = "opps"; crmRenderOpps(box); })
          .catch(function (e) { st("删除失败：" + e.message, true); });
      });
    }
  }

  // 知识库改由钉钉文档承载：实测已登录钉钉的浏览器里跨源 iframe 能正常渲染，
  // 未登录时会显示扫码页，所以顶部常驻说明与「在新标签打开」兜底。
  var CRM_KB_URL = "https://alidocs.dingtalk.com/i/spaces/6gYG96pQZdvJgzo9/overview";
  var CRM_KB_NAME = "佳业同创&智鑫盛通内部知识库";
  var CRM_KB_CSS = '<style>' +
    '.crm-kb-tip{margin:0 0 12px;padding:10px 12px;background:#f2f6f3;border:1px solid #dde6df;border-radius:6px;font-size:13px;color:#4a5a50;line-height:1.6;}' +
    '.crm-kb-embed{border:1px solid #d8dee0;border-radius:8px;overflow:hidden;background:#fff;}' +
    '.crm-kb-embed iframe{display:block;width:100%;height:calc(100vh - 268px);min-height:520px;border:0;}' +
    '.crm-kb-narrow{padding:24px 18px;border:1px dashed #ccd4cd;border-radius:8px;background:#fff;text-align:center;}' +
    '.crm-kb-narrow p{margin:0 0 14px;font-size:13px;color:#5a6a60;line-height:1.7;}' +

    '.crm-kb-open{display:inline-block;padding:7px 14px;border-radius:6px;background:#1f7a4d;color:#fff;text-decoration:none;font-size:13px;}' +
    '.crm-kb-open:hover{background:#18603c;}' +
    '</style>';

  function crmRenderKnowledge(box) {
    crmState.view = "kb_dingtalk";
    var narrow = window.matchMedia && window.matchMedia("(max-width: 760px)").matches;
    var openBtn = '<a class="crm-kb-open" href="' + CRM_KB_URL + '" target="_blank" rel="noopener">在新标签打开 ↗</a>';
    var head = '<div class="crm-view-head">' +
      '<div><div class="crm-view-title">知识库</div>' +
      '<div class="crm-view-sub">' + esc(CRM_KB_NAME) + ' · 企业内公开 · 全员可见的企业资料库</div></div>' +
      '<div class="crm-chips">' + openBtn + '</div>' +
      '</div>';
    var tip = '<div class="crm-kb-tip">下方直接嵌入钉钉知识库。若这里显示的是扫码登录页，说明当前浏览器还没登录钉钉文档——登录后刷新本页即可，也可以点右上角在新标签打开。</div>';
    var body = narrow
      ? '<div class="crm-kb-narrow"><p>窄屏下钉钉页面会被挤压截断，这里改为直接打开钉钉知识库。</p>' + openBtn + '</div>'
      : '<div class="crm-kb-embed"><iframe src="' + CRM_KB_URL + '" title="钉钉知识库" referrerpolicy="no-referrer-when-downgrade"></iframe></div>';
    box.innerHTML = crmFrame("kb_dingtalk", head + tip + body + CRM_KB_CSS);
    crmBindFrame(box);
  }

  // 档案附件下载沿用：base64 → Blob → 原生下载
  function crmSaveB64(b64, name, mime) {
    var bin = atob(b64);
    var arr = new Uint8Array(bin.length);
    for (var j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j);
    var url = URL.createObjectURL(new Blob([arr], { type: mime || "application/octet-stream" }));
    var a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 3000);
  }

  function crmRenderKB(box, scope) {
    // 公司知识库已迁至钉钉，站内只保留私有资料；任何 all 分支统一落到钉钉知识库视图
    if (scope !== "private") { crmRenderKnowledge(box); return; }
    crmState.view = "kb_private";
    crmApi("kb_list").then(function (d) {
      if (plat !== "crm") return;
      var me = d.identity;
      var items = (d.items || []).filter(function (k) { return k.scope === scope; });
      var title = scope === "all" ? "公司知识库" : "我的私有资料";
      var sub = scope === "all"
        ? "全员可见的公司知识 · 任何人都能查阅，维护权归创建者/管理员"
        : (me === "admin"
          ? "仅自己可见的工作笔记与资料 · 管理员身份可查看全部成员的私有资料"
          : "仅自己可见的工作笔记与资料 · 不会出现在公司知识库");
      var head = '<div class="crm-view-head">' +
        '<div><div class="crm-view-title">' + title + "</div>" +
        '<div class="crm-view-sub">' + sub + "</div></div>" +
        '<div class="crm-chips"><span class="crm-chip">条目 <b>' + items.length + "</b></span></div>" +
        '<button id="crm-kb-new" class="crm-btn primary" type="button">＋ 新增知识</button>' +
        "</div>";
      var body;
      if (!items.length) {
        body = '<div class="crm-empty">' + (scope === "all" ? "知识库还没有条目。" : "还没有私有资料。") +
          '点右上「＋ 新增知识」创建第一条。</div>';
      } else {
        body = '<div class="crm-kb-list">';
        items.forEach(function (k) {
          var canEdit = me === "admin" || k.owner === me;
          var preview = (k.content || "").replace(/\s+/g, " ").slice(0, 90);
          body += '<div class="crm-kb-card' + (canEdit ? "" : " locked") + '" data-id="' + esc(k.id) + '">' +
            '<div class="crm-kb-top"><span class="crm-kb-cat">' + esc(k.category) + "</span>" +
            '<span class="crm-kb-owner">' + esc(k.owner === "admin" ? "管理员" : (k.owner || "")) + "</span></div>" +
            '<div class="crm-kb-title">' + esc(k.title) + "</div>" +
            '<div class="crm-kb-prev">' + esc(preview) + "</div>" +
            '<div class="crm-kb-foot">更新 ' + esc(k.updated || "") +
            (canEdit ? ' <span class="crm-kb-edit" data-edit="' + esc(k.id) + '">编辑</span>' : "") +
            "</div></div>";
        });
        body += "</div>";
      }
      box.innerHTML = crmFrame(scope === "private" ? "kb_private" : "kb_all", head + body);
      crmBindFrame(box);
      $("crm-kb-new").addEventListener("click", function () {
        crmState.editingKB = { id: "kb" + Date.now(), title: "", category: "其他", content: "", scope: scope };
        crmState.view = "kb_edit";
        crmRenderKBEditor(box, crmState.editingKB);
      });
      box.querySelectorAll(".crm-kb-card").forEach(function (el) {
        el.addEventListener("click", function () {
          var item = items.filter(function (x) { return x.id === el.dataset.id; })[0];
          if (!item) return;
          item._exists = true; // 已有条目：编辑器显示「编辑知识」+删除按钮
          crmState.editingKB = item;
          crmState.view = "kb_edit";
          crmRenderKBEditor(box, item);
        });
      });
    }).catch(function (e) {
      box.innerHTML = crmFrame(scope === "private" ? "kb_private" : "kb_all",
        '<div class="crm-err">知识库加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  function crmRenderKBEditor(box, k) {
    crmState.view = "kb_edit";
    k = k || { id: "kb" + Date.now(), title: "", category: "其他", content: "", scope: "all" };
    var isNew = !k._exists;
    var me = crmEmail() || (crmRole() === "admin" ? "admin" : ""); // 与后端 owner 同口径（admin 或邮箱）
    var canEdit = isNew || me === "admin" || k.owner === me; // 只读模式：非创建者且非管理员
    var opt = function (arr, cur) {
      return arr.map(function (o) {
        return '<option value="' + esc(o) + '"' + (o === cur ? " selected" : "") + ">" + esc(o) + "</option>";
      }).join("");
    };
    var body = '<div class="crm-ed-bar">' +
      '<button id="crm-kb-back" class="crm-btn ghost" type="button">← 返回</button>' +
      '<h3 class="crm-ed-title">' + (isNew ? "新增知识" : (canEdit ? "编辑知识" : "阅读知识")) + "</h3>" +
      '<span id="crm-kb-status" class="crm-save-status"></span>' +
      (canEdit ? '<button id="crm-kb-save" class="crm-btn primary" type="button">保存</button>' : "") +
      (isNew || !canEdit ? "" : '<button id="crm-kb-del" class="crm-btn danger" type="button">删除</button>') +
      "</div>" +
      '<div class="crm-ed-card"><div class="crm-form">' +
      '<label>标题 <input id="crm-kb-f-title" maxlength="120" value="' + esc(k.title) + '" placeholder="如：国铁批采投标报价注意事项"' + (canEdit ? "" : " readonly") + '></label>' +
      '<div class="crm-row">' +
      '<label>分类 <select id="crm-kb-f-cat"' + (canEdit ? "" : " disabled") + '>' + opt(CRM_KB_CATS, k.category) + "</select></label>" +
      '<label>可见范围 <select id="crm-kb-f-scope"' + (canEdit ? "" : " disabled") + '>' +
      '<option value="all" disabled' + (k.scope === "all" ? " selected" : "") + '>全员可见（已迁至钉钉知识库）</option>' +
      '<option value="private"' + (k.scope === "private" ? " selected" : "") + ">仅自己可见（我的私有资料）</option>" +
      "</select></label>" +
      "</div>" +
      '<label>正文 <textarea id="crm-kb-f-content" rows="12" maxlength="20000" ' + (canEdit ? "" : "readonly ") +
      'placeholder="知识内容，支持多行文本…">' + esc(k.content) + "</textarea></label>" +
      (!canEdit && !isNew ? '<div class="crm-kb-readonly">只读：该条目由 ' + esc(k.owner === "admin" ? "管理员" : (k.owner || "他人")) + " 创建，你无修改权限。</div>" : "") +
      "</div></div>";
    box.innerHTML = crmFrame(k.scope === "private" ? "kb_private" : "kb_all", body);
    crmBindFrame(box);
    function status(msg, ok) {
      var el = $("crm-kb-status");
      if (el) { el.textContent = msg; el.style.color = ok === false ? "#c0392b" : "#1e7e44"; }
    }
    $("crm-kb-back").addEventListener("click", function () {
      var backTo = k.scope === "private" ? "kb_private" : "kb_all";
      crmState.view = backTo;
      crmRenderKB(box, k.scope);
    });
    if (!canEdit) return;
    $("crm-kb-save").addEventListener("click", function () {
      if (!$("crm-kb-f-title").value.trim()) { status("标题必填", false); $("crm-kb-f-title").focus(); return; }
      var btn = $("crm-kb-save");
      btn.disabled = true;
      status("保存中…");
      crmApi("kb_save", {
        item: {
          id: k.id,
          title: $("crm-kb-f-title").value.trim(),
          category: $("crm-kb-f-cat").value,
          content: $("crm-kb-f-content").value,
          scope: $("crm-kb-f-scope").value,
        }
      }).then(function () {
        status("已保存 ✓");
        setTimeout(function () {
          var sc = $("crm-kb-f-scope").value;
          crmState.view = sc === "private" ? "kb_private" : "kb_all";
          crmRenderKB(box, sc);
        }, 400);
      }).catch(function (e) {
        status("保存失败：" + e.message, false);
        btn.disabled = false;
      });
    });
    if (!isNew) {
      $("crm-kb-del").addEventListener("click", function () {
        if (!confirm("确认删除知识「" + k.title + "」？删除后不可恢复。")) return;
        crmApi("kb_del", { id: k.id }).then(function () {
          crmState.view = k.scope === "private" ? "kb_private" : "kb_all";
          crmRenderKB(box, k.scope);
        }).catch(function (e) { alert("删除失败：" + e.message); });
      });
    }
  }

  function crmRenderUsers(box) {
    crmState.view = "users";
    crmApi("users").then(function (d) {
      if (plat !== "crm") return;
      var users = d.users || [];
      var pending = users.filter(function (u) { return u.status === "pending"; });
      var active = users.filter(function (u) { return u.status === "active"; });
      var banned = users.filter(function (u) { return u.status === "banned"; });
      function row(u, actions) {
        return '<div class="crm-user"><span class="crm-user-mail">' + esc(u.email) + "</span>" +
          (u.name ? '<span class="crm-user-name">' + esc(u.name) + "</span>" : "") +
          (u.role === "manager" ? '<span class="crm-user-name">管理权限</span>' : "") +
          '<span class="crm-user-meta">申请 ' + esc(u.created) +
          (u.last_login ? " · 最近登录 " + esc(u.last_login) : "") + "</span>" +
          '<span class="crm-user-acts">' + actions + "</span></div>";
      }
      var body = '<div class="crm-view-head"><div><div class="crm-view-title">用户管理</div>' +
        '<div class="crm-view-sub">审批账号申请 · 停用/恢复成员 · 重置密码 · 授予管理权限（可看全部客户与商机）</div></div></div>';
      body += '<div class="crm-sec"><h4>待审批（' + pending.length + "）</h4>" +
        (pending.length ? pending.map(function (u) {
          return row(u, '<button type="button" class="crm-u-act ok" data-act="approve" data-email="' + esc(u.email) + '">通过</button>' +
            '<button type="button" class="crm-u-act no" data-act="user_del" data-email="' + esc(u.email) + '">拒绝</button>');
        }).join("") : '<div class="crm-none">暂无待审批申请</div>') +
        "</div>";
      body += '<div class="crm-sec"><h4>成员（' + active.length + "）</h4>" +
        (active.length ? active.map(function (u) {
          return row(u, (u.role === "manager"
            ? '<button type="button" class="crm-u-act no" data-act="set_role" data-role="user" data-email="' + esc(u.email) + '">取消管理权限</button>'
            : '<button type="button" class="crm-u-act ok" data-act="set_role" data-role="manager" data-email="' + esc(u.email) + '">设为管理员</button>') +
            '<button type="button" class="crm-u-act warn" data-act="reset_pw" data-email="' + esc(u.email) + '">重置密码</button>' +
            '<button type="button" class="crm-u-act warn" data-act="ban" data-email="' + esc(u.email) + '">停用（踢出）</button>' +
            '<button type="button" class="crm-u-act no" data-act="user_del" data-email="' + esc(u.email) + '">删除</button>');
        }).join("") : '<div class="crm-none">暂无成员</div>') +
        "</div>";
      body += '<div class="crm-sec"><h4>已停用（' + banned.length + "）</h4>" +
        (banned.length ? banned.map(function (u) {
          return row(u, '<button type="button" class="crm-u-act ok" data-act="unban" data-email="' + esc(u.email) + '">恢复</button>' +
            '<button type="button" class="crm-u-act warn" data-act="reset_pw" data-email="' + esc(u.email) + '">重置密码</button>' +
            '<button type="button" class="crm-u-act no" data-act="user_del" data-email="' + esc(u.email) + '">删除</button>');
        }).join("") : '<div class="crm-none">暂无已停用账号</div>') +
        "</div>";
      body += '<div class="crm-sec"><h4>操作日志（最近 200 条）</h4><div id="crm-log" class="crm-log"><div class="crm-none">加载中…</div></div></div>';
      box.innerHTML = crmFrame("users", body);
      crmBindFrame(box);
      crmApi("log").then(function (d) {
        var el = $("crm-log");
        if (!el) return;
        var logs = d.logs || [];
        el.innerHTML = logs.length ? logs.map(function (l) {
          return '<div class="crm-log-row"><span class="crm-log-at">' + esc(l.at) + "</span>" +
            '<span class="crm-log-who">' + esc(l.who === "admin" ? "管理员" : l.who) + "</span>" +
            '<span class="crm-log-act">' + esc(l.action) + "</span>" +
            (l.target ? '<span class="crm-log-target">' + esc(l.target) + "</span>" : "") +
            "</div>";
        }).join("") : '<div class="crm-none">暂无操作记录</div>';
      }).catch(function () {
        var el = $("crm-log");
        if (el) el.innerHTML = '<div class="crm-none">日志加载失败</div>';
      });
      box.querySelectorAll(".crm-u-act").forEach(function (b) {
        b.addEventListener("click", function () {
          var email = b.dataset.email, act = b.dataset.act;
          if (act === "user_del" && !confirm("删除账号 " + email + "？其登录资格立即取消，不可恢复。")) return;
          if (act === "ban" && !confirm("停用 " + email + "？其登录资格立即取消，已登录设备也会被踢出。")) return;
          if (act === "reset_pw") {
            if (!confirm("重置 " + email + " 的密码？\n将自动生成新密码，该成员原密码立即失效、已登录设备被踢出。")) return;
            crmApi("reset_pw", { email: email }).then(function (d) {
              alert("新密码：" + d.new_password + "\n\n请复制发给本人。\n此密码只显示这一次，关闭后无法再查看。");
              crmRenderUsers(box);
            }).catch(function (e) { alert("重置失败：" + e.message); });
            return;
          }
          if (act === "set_role") {
            var toRole = b.dataset.role;
            var tip = toRole === "manager"
              ? "授予 " + email + " 管理权限？\n\n该成员将能查看并编辑全部成员的客户档案与商机（带归属标注）。\n不含审批账号、停用他人、重置他人密码、改主密码。\n\n授权后其已登录设备会被踢出，需重新登录生效。"
              : "撤销 " + email + " 的管理权限？\n\n撤销后只能看自己的客户与商机，已登录设备被踢出，需重新登录。";
            if (!confirm(tip)) return;
            crmApi("set_role", { email: email, role: toRole }).then(function () {
              crmRenderUsers(box);
            }).catch(function (e) { alert("设置权限失败：" + e.message); });
            return;
          }
          crmApi(act, { email: email }).then(function () { crmRenderUsers(box); })
            .catch(function (e) { alert("操作失败：" + e.message); });
        });
      });
    }).catch(function (e) {
      box.innerHTML = crmFrame("users", '<div class="crm-err">用户列表加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  function crmRenderTrash(box) {
    crmState.view = "trash";
    crmApi("trash").then(function (d) {
      if (plat !== "crm") return;
      var items = d.items || [];
      var body = '<div class="crm-view-head"><div><div class="crm-view-title">回收站</div>' +
        '<div class="crm-view-sub">删除的档案在此保留 7 天，可恢复；超期自动彻底清除（含附件）</div></div></div>';
      if (!items.length) {
        body += '<div class="crm-none">回收站是空的</div>';
      } else {
        body += '<div class="crm-trash-list">';
        items.forEach(function (it) {
          body += '<div class="crm-trash-row">' +
            '<span class="crm-trash-name">' + esc(it.name) + "</span>" +
            '<span class="crm-trash-meta">' + (it.kind === "opp" ? "商机 · " : "档案 · ") +
            esc(it.source) + " · " + esc(it.stage) +
            " · 删除于 " + esc(it.deleted_at) + " · 操作人 " + esc(it.deleted_by === "admin" ? "管理员" : it.deleted_by) + "</span>" +
            '<span class="crm-trash-acts">' +
            '<button type="button" class="crm-u-act ok" data-act="restore" data-id="' + esc(it.id) + '">恢复</button>' +
            '<button type="button" class="crm-u-act no" data-act="trash_del" data-id="' + esc(it.id) + '">彻底删除</button>' +
            "</span></div>";
        });
        body += "</div>";
      }
      box.innerHTML = crmFrame("trash", body);
      crmBindFrame(box);
      box.querySelectorAll(".crm-u-act").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = b.dataset.id, act = b.dataset.act;
          if (act === "trash_del" && !confirm("彻底删除？附件一并清除，不可恢复。")) return;
          crmApi(act, { id: id }).then(function () { crmRenderTrash(box); })
            .catch(function (e) { alert("操作失败：" + e.message); });
        });
      });
    }).catch(function (e) {
      box.innerHTML = crmFrame("trash", '<div class="crm-err">回收站加载失败：' + esc(e.message) + "</div>");
      crmBindFrame(box);
    });
  }

  function crmRenderEditor(box, r) {
    crmState.view = "editor";
    var isNew = !r;
    r = r || { id: "r" + Date.now(), name: "", source: "央采", contact: "", budget: "", stage: "线索", next_at: "", notes: "", follows: [], files: [] };
    crmState.editing = r.id;
    var opt = function (arr, cur) {
      return arr.map(function (o) {
        return '<option value="' + esc(o) + '"' + (o === cur ? " selected" : "") + ">" + esc(o) + "</option>";
      }).join("");
    };
    // 顶部 sticky 操作条：保存按钮永远可见（修复保存按钮埋在表单底部找不到的问题）
    var body = '<div class="crm-ed-bar">' +
      '<button id="crm-back" class="crm-btn ghost" type="button">← 返回</button>' +
      '<h3 class="crm-ed-title">' + (isNew ? "新建档案" : "编辑档案") + "</h3>" +
      '<span id="crm-save-status" class="crm-save-status"></span>' +
      '<button id="crm-save" class="crm-btn primary" type="button">保存档案</button>' +
      (isNew ? "" : '<button id="crm-del" class="crm-btn danger" type="button">移入回收站</button>') +
      "</div>" +
      '<div class="crm-ed-card">' +
      '<div class="crm-form">' +
      '<label>名称 <input id="crm-f-name" maxlength="120" value="' + esc(r.name) + '" placeholder="客户/项目名称"></label>' +
      '<div class="crm-row">' +
      '<label>来源 <select id="crm-f-source">' + opt(CRM_SOURCES, r.source) + "</select></label>" +
      '<label>阶段 <select id="crm-f-stage">' + opt(CRM_STAGES, r.stage) + "</select></label>" +
      "</div>" +
      '<div class="crm-row">' +
      '<label>联系人 <input id="crm-f-contact" maxlength="120" value="' + esc(r.contact) + '" placeholder="姓名/单位/电话"></label>' +
      '<label>预算 <input id="crm-f-budget" maxlength="40" value="' + esc(r.budget) + '" placeholder="如 500万 或 5000000"></label>' +
      "</div>" +
      '<div class="crm-row">' +
      '<label>下次跟进（工作台日历与待跟进取自这里）<input id="crm-f-next" type="datetime-local" value="' +
      esc(String(r.next_at || "").replace(" ", "T")) + '"></label>' +
      '<label class="crm-cell-hint">留空表示暂不安排；到点前后会出现在「逾期 / 接下来」列表里。</label>' +
      "</div>" +
      '<label>备注 <textarea id="crm-f-notes" rows="3" maxlength="4000" placeholder="需求要点、竞争对手、内部判断等">' + esc(r.notes) + "</textarea></label>" +
      "</div>" +
      '<div class="crm-sec"><h4>销售进程 / 跟进记录</h4>' +
      '<div class="crm-follows" id="crm-follows">' +
      ((r.follows || []).slice().reverse().map(function (f) {
        return '<div class="crm-follow"><span class="crm-follow-at">' + esc(f.at) + "</span> " + esc(f.text) + "</div>";
      }).join("") || '<div class="crm-none">暂无跟进记录</div>') +
      "</div>" +
      '<div class="crm-follow-add">' +
      '<input id="crm-follow-in" maxlength="2000" placeholder="今天谈到哪一步了？记录一下">' +
      '<button id="crm-follow-go" class="crm-btn primary" type="button">添加跟进</button>' +
      "</div></div>" +
      (isNew ? "" :
        '<div class="crm-sec"><h4>该客户的商机（' + crmOppsOf(r.id).length + "）</h4>" +
        (crmOppsOf(r.id).length ? '<div class="crm-opp-list">' + crmOppsOf(r.id).map(function (o) {
          return crmOppRow(o, crmSeeAll());
        }).join("") + "</div>" : '<div class="crm-none">这个客户还没有商机</div>') +
        '<div class="crm-follow-add"><button id="crm-o-newfor" class="crm-btn ghost" type="button">＋ 为该客户新建商机</button></div></div>') +
      '<div class="crm-sec"><h4>资料附件（单文件 ≤ 25MB）</h4>' +
      '<div class="crm-files" id="crm-files">' +
      ((r.files || []).map(function (f) {
        return '<div class="crm-file"><span class="crm-file-name">' + esc(f.name) + "</span>" +
          '<span class="crm-file-meta">' + crmSizeTxt(f.size) + " · " + esc(f.at) + "</span>" +
          '<button type="button" class="crm-file-dl" data-fid="' + esc(f.id) + '">下载</button>' +
          '<button type="button" class="crm-file-del" data-fid="' + esc(f.id) + '">删除</button></div>';
      }).join("") || '<div class="crm-none">暂无附件</div>') +
      "</div>" +
      '<div class="crm-file-add">' +
      '<button id="crm-file-go" class="crm-btn primary" type="button">＋ 上传附件</button>' +
      '<input id="crm-file-in" type="file" multiple class="hide">' +
      '<span id="crm-file-status" class="crm-file-status"></span>' +
      "</div></div></div>";
    box.innerHTML = crmFrame(isNew ? "new" : "list", body);
    crmBindFrame(box);

    function collect() {
      r.name = $("crm-f-name").value.trim();
      r.source = $("crm-f-source").value;
      r.stage = $("crm-f-stage").value;
      r.contact = $("crm-f-contact").value.trim();
      r.budget = $("crm-f-budget").value.trim();
      var nx = $("crm-f-next");
      r.next_at = nx ? nx.value.replace("T", " ").slice(0, 16) : (r.next_at || "");
      r.notes = $("crm-f-notes").value;
    }
    function status(msg, ok) {
      var el = $("crm-save-status");
      if (el) { el.textContent = msg; el.style.color = ok === false ? "#c0392b" : "#1e7e44"; }
    }
    $("crm-back").addEventListener("click", function () { crmState.editing = null; crmState.view = "list"; crmRenderList(box); });
    var newFor = $("crm-o-newfor");
    if (newFor) newFor.addEventListener("click", function () {
      crmState.editingOpp = null;
      crmState.oppPre = { record_id: r.id, customer: r.name, source: r.source, name: r.name + " 商机" };
      crmState.view = "opp_edit";
      crmRenderOppEditor(box, null);
    });
    box.querySelectorAll(".crm-opp-row").forEach(function (el) {
      el.addEventListener("click", function () { crmOpenOpp(box, el.dataset.id); });
    });
    $("crm-save").addEventListener("click", function () {
      collect();
      if (!r.name) { status("名称必填", false); $("crm-f-name").focus(); return; }
      var btn = $("crm-save");
      btn.disabled = true;
      status("保存中…");
      crmApi("save", { record: r }).then(function () {
        status("已保存 ✓");
        return crmApi("list").then(function (d) { crmState.records = d.records || []; }).then(function () {
          // 保存成功后自动返回列表，新档案立刻可见
          setTimeout(function () {
            crmState.view = "list";
            crmState.editing = null;
            crmRenderList(box);
          }, 500);
        });
      }).catch(function (e) {
        status("保存失败：" + e.message, false);
        btn.disabled = false;
      });
    });
    if (!isNew) {
      $("crm-del").addEventListener("click", function () {
        if (!confirm("确认将档案「" + r.name + "」移入回收站？\n7 天内可在回收站恢复，超期自动彻底清除。")) return;
        crmApi("del", { id: r.id }).then(function () {
          crmState.records = crmState.records.filter(function (x) { return x.id !== r.id; });
          crmState.editing = null;
          crmState.view = "list";
          crmRenderList(box);
        }).catch(function (e) { status("删除失败：" + e.message, false); });
      });
    }
    $("crm-follow-go").addEventListener("click", function () {
      collect();
      var t = $("crm-follow-in").value.trim();
      if (!t) return;
      r.follows = r.follows || [];
      r.follows.push({ at: new Date().toISOString().slice(0, 16).replace("T", " "), text: t });
      crmApi("save", { record: r }).then(function () {
        status("跟进已记录 ✓");
        var boxEl = box;
        crmState.editing = r.id;
        crmRenderEditor(boxEl, r);
      }).catch(function (e) { status("记录失败：" + e.message, false); });
    });
    $("crm-file-go").addEventListener("click", function () { $("crm-file-in").click(); });
    $("crm-file-in").addEventListener("change", function () {
      var files = Array.prototype.slice.call($("crm-file-in").files || []);
      if (!files.length) return;
      collect();
      var i = 0;
      function next() {
        if (i >= files.length) {
          $("crm-file-status").textContent = "上传完成，已保存 ✓";
          crmState.editing = r.id;
          crmRenderEditor(box, r);
          return;
        }
        var f = files[i++];
        if (f.size > 25 * 1024 * 1024) {
          $("crm-file-status").textContent = "「" + f.name + "」超过 25MB，已跳过";
          next();
          return;
        }
        $("crm-file-status").textContent = "上传中：" + f.name;
        var reader = new FileReader();
        reader.onload = function () {
          var b64 = String(reader.result || "").split(",")[1] || "";
          crmApi("file_put", { record_id: r.id, name: f.name, b64: b64 }).then(function () {
            next();
          }).catch(function (e) {
            $("crm-file-status").textContent = "「" + f.name + "」上传失败：" + e.message;
            next();
          });
        };
        reader.readAsDataURL(f);
      }
      next();
    });
    box.querySelectorAll(".crm-file-dl").forEach(function (b) {
      b.addEventListener("click", function () {
        var f = (r.files || []).filter(function (x) { return x.id === b.dataset.fid; })[0];
        if (!f) return;
        b.disabled = true;
        crmApi("file_get", { file_id: f.id }).then(function (d) {
          crmSaveB64(d.b64, f.name, crmMime(f.name));
        }).catch(function (e) {
          alert("下载失败：" + e.message);
          b.disabled = false;
        });
      });
    });
    box.querySelectorAll(".crm-file-del").forEach(function (b) {
      b.addEventListener("click", function () {
        crmApi("file_del", { record_id: r.id, file_id: b.dataset.fid }).then(function () {
          crmState.editing = r.id;
          crmRenderEditor(box, r);
        }).catch(function (e) { alert("删除失败：" + e.message); });
      });
    });
  }

  recLoad();
  recUpdateBadge();
  loadWinTicker();
  setPlatform(plat, false);
  loadCategoryBadges();

  // 精准度回归探针：只有 URL 带 ?picktest=1 才挂载，正常访问不受影响，
  // 用于把真实公告文本灌进同一套解析/判定函数做批量实测。
  if (/[?&]picktest=1/.test(location.search)) {
    window.__pickProbe = {
      parseReq: parseReq,
      fullRequirements: fullRequirements,
      complianceOf: complianceOf,
      lookupSpec: lookupSpec,
      modelTech: modelTech,
      techProfile: techProfile,
      pickPool: pickPool,
      ensureProducts: ensureProducts,
      ensureModelSpecs: ensureModelSpecs,
      picker: picker
    };
  }
})();
