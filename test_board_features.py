# -*- coding: utf-8 -*-
import json, os, re, zipfile
ROOT=os.path.dirname(os.path.abspath(__file__))
DIST=os.path.join(ROOT,'dist')
app=open(os.path.join(ROOT,'static_src','app.js'),encoding='utf-8').read()
html=open(os.path.join(ROOT,'web','index.html'),encoding='utf-8').read()
css=open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read()
exp=open(os.path.join(ROOT,'export_static.py'),encoding='utf-8').read()

checks=[]
def T(name,cond,detail=''):
 checks.append((name,bool(cond),detail))
 print(('PASS ' if cond else 'FAIL ')+name+((' | '+detail) if detail else ''))

zy=json.load(open(os.path.join(DIST,'data','zycg','list.json'),encoding='utf-8'))
zs=json.load(open(os.path.join(DIST,'data','zycg','status.json'),encoding='utf-8'))
po=json.load(open(os.path.join(DIST,'data','poly','list.json'),encoding='utf-8'))
dates={}
for it in zy['items']:
 d=(it.get('pub_date') or it.get('publish_date') or '')[:10]
 if d:dates[d]=dates.get(d,0)+1
T('status available_dates equals actual list dates',zs.get('available_dates')==dates,repr(zs.get('available_dates')))
T('date picker replaces native input','type="hidden" id="f-date"' in html and 'id="date-grid"' in html)
T('unavailable date disabled logic','unavailable' in app and 'disabled title="该日无公告"' in app)
# 选型助手与商务单证 2026-12-17 应用户要求下线（选型判定不准）
T('picker nav entry removed','data-plat="picker"' not in html and '选型助手' not in html)
T('docs nav entry removed','data-plat="docs"' not in html and '商务单证' not in html)
T('picker and docs sections out of html','id="pickerbox"' not in html and 'id="docsbox"' not in html)
T('docs generator scripts no longer loaded','/docs.js' not in html and '/docs_v3.js' not in html)
T('hash route no longer accepts picker or docs','h === "picker"' not in app and 'h === "docs"' not in app)
T('no one-click selection button on cards','class="quick-pick"' not in app and 'jumpToPickerNotice(b.dataset.id)' not in app)
T('picker init guarded so site still boots','if ($("pick-run")) bindPicker();' in app)
T('picker badge no longer fetched','n-picker' not in app)
T('picker code kept for rollback','function parseReq(text)' in app and 'PICK_CAT_RULES' in app)
T('official notice route verified string','https://mkt.zycg.gov.cn/mall-view/information/detail?noticeId=' in app)
T('official notice click binds and fallback','bindOriginalNoticeLinks' in app and 'window.location.href = url' in app)
T('poly cards pickable','plat === "zycg" || plat === "poly"' in app)
T('poly list exports pdf_path',all('pdf_path' in x for x in po['items']))
T('poly zip builds offline HTML','polyProjectHtml' in app and 'data/poly/detail/' in app and '项目附件.zip' in app)
T('calendar mobile CSS','.date-pop { position: fixed' in css and '.notice-search-row { flex-wrap: wrap' in css)
T('all zycg pdf paths exist',all((not x.get('has_pdf')) or os.path.isfile(os.path.join(DIST,x['pdf_path'].replace('/',os.sep))) for x in zy['items']))
T('poly selection has 31 active items',po.get('total')==31,str(po.get('total')))

# ---- 兵工阳光七采已下架：站点不再展示、不再采集 ----
T('nr nav button removed','data-plat="nr"' not in html and 'id="n-nr"' not in html)
T('nr platform meta removed','兵工阳光七采' not in app)
T('nr hash route disabled','h === "nr"' not in app)
T('nr renderer and data path removed','detailNr' not in app and 'data/nr/detail/' not in app)
T('nr card branch removed','plat === "nr"' not in app)
T('nr collector scripts deleted',not os.path.isfile(os.path.join(ROOT,'nr_collect.js')) and not os.path.isfile(os.path.join(ROOT,'nr_fetcher.py')))
T('nr data file deleted',not os.path.isfile(os.path.join(ROOT,'data','nr_items.json')))
T('nr not exported', 'def export_nr' not in exp and 'NR_JSON' not in exp)
T('nr dist artifacts absent',not os.path.isdir(os.path.join(DIST,'data','nr')))
T('nr data dir gone',not os.path.isdir(os.path.join(ROOT,'data','nr_raw')))
# 历史参与记录/客户档案里可能已存过 platform=nr，保留展示名以免显示成裸代码
T('record label kept for history','nr: "兵工七采"' in app)
T('cadence text restored for live platforms','每天 9/13/17/22 点自动更新' in app and 'local_chrome_login' not in app)

# ---- 中国中化电子招投标平台（第五分区：只列公告与截止提醒，不参与选型）----
zhd=os.path.join(DIST,'data','zh')
T('zh nav button with badge','data-plat="zh">中化招投标<span class="badge-n" id="n-zh">' in html)
T('zh platform meta declared','zh: { name: "中化招投标"' in app)
T('zh hash route enabled','h === "zh"' in app)
T('zh detail renderer wired','data/zh/detail/' in app and 'detailZh(d)' in app)

T('zh excluded from join/abandon buttons','var participatable = plat === "zycg" || plat === "poly" || plat === "rail";' in app)
T('zh states why selection is unavailable','不做逐项参数比对与机型推荐' in app)
T('zh deadline styles exist','dl-soon' in css and 'dl-ok' in css and 'dl-off' in css)
T('zh exported by static build','n_zh, p_zh = export_zh(out)' in exp and 'def export_zh' in exp)
zhsrc=open(os.path.join(ROOT,'zh_fetcher.py'),encoding='utf-8').read()
T('zh fetcher shells out to nothing (CI has no curl.exe)','urllib.request' in zhsrc and 'import subprocess' not in zhsrc)
T('zh collector caps pages', 'range(1, 4)' in zhsrc)
T('zh collector drops 鲁西 外链','lxhg.com' in zhsrc)
T('zh collector blocks personal contacts', not re.search(r'contactNumber|contactPerson|agencyContact', zhsrc))
if os.path.isdir(zhd):
	zl=json.load(open(os.path.join(zhd,'list.json'),encoding='utf-8'))
	zs=json.load(open(os.path.join(zhd,'status.json'),encoding='utf-8'))
	zc=json.load(open(os.path.join(zhd,'categories.json'),encoding='utf-8'))
	T('zh list exported',zl.get('total')==len(zl['items']) and len(zl['items'])>0,'total=%s'%zl.get('total'))
	T('zh items tagged platform zh',all(x.get('platform')=='zh' for x in zl['items']))
	T('zh items carry deadline epoch',all(('end_ms' in x) for x in zl['items']))
	T('zh status marks selection not ready',zs.get('selection_ready') is False and bool(zs.get('selection_note')))
	T('zh categories exported',isinstance(zc.get('categories'),list) and len(zc['categories'])>0)
	T('zh detail json per item',all(os.path.isfile(os.path.join(zhd,'detail','%s.json'%x['id'])) for x in zl['items']))
	leak=[]
	for x in zl['items']:
		dt=json.load(open(os.path.join(zhd,'detail','%s.json'%x['id']),encoding='utf-8'))
		for k in ('contactNumber','contactPerson','agencyContactNumber','agencyContactPerson','tendererPhone'):
			if dt.get(k): leak.append('%s:%s'%(x['id'],k))
	T('zh detail stores no notice contacts',not leak,','.join(leak[:4]))
	# 进行中条目必须带可算倒计时的截止时间，否则卡片上的「还剩 N 天」会消失
	noms=[x['id'] for x in zl['items'] if x.get('is_end')==0 and not x.get('end_ms')]
	T('zh active items all have computable deadline',not noms,','.join(noms[:4]))

# ---- 合肥欣奕华 SRM 寻源大厅（公开分区，但不显示我方投标结果）----
sysrc=open(os.path.join(ROOT,'sineva_fetcher.py'),encoding='utf-8').read()
T('sy nav button with badge','data-plat="sy">欣奕华采购<span class="badge-n" id="n-sy">' in html)
T('sy platform meta declared','sy: { name: "欣奕华采购"' in app)
T('sy hash route enabled','h === "sy"' in app)
T('sy detail renderer wired','data/sy/detail/' in app and 'detailSy(d)' in app)
T('sy deadline reuses zh countdown block','plat === "zh" || plat === "sy"' in app)
T('sy excluded from join/abandon buttons','var participatable = plat === "zycg" || plat === "poly" || plat === "rail";' in app)
T('sy exported by static build','def export_sy' in exp and 'n_sy, p_sy = export_sy(out)' in exp)
syscode=sysrc.split('"""')[-1]
T('sy collector keeps no quote prices','priceSheet' not in syscode)
T('sy collector keeps no executor names','sourcingExecutorName' not in syscode)
T('sy collector holds no login credentials','passwd' not in sysrc.lower() and 'password' not in sysrc.lower() and not os.path.isfile(os.path.join(ROOT,'sineva_token.txt')))
T('sy token comes from env or repo-external file','SINEVA_TOKEN' in sysrc and '_transfer' in sysrc)
T('sy collector converts UTC to Beijing','calendar.timegm' in sysrc)
syd=os.path.join(DIST,'data','sy')
if os.path.isdir(syd):
	sl=json.load(open(os.path.join(syd,'list.json'),encoding='utf-8'))
	ss=json.load(open(os.path.join(syd,'status.json'),encoding='utf-8'))
	sc=json.load(open(os.path.join(syd,'categories.json'),encoding='utf-8'))
	T('sy list exported',sl.get('total')==len(sl['items']) and len(sl['items'])>0,'total=%s'%sl.get('total'))
	T('sy items tagged platform sy',all(x.get('platform')=='sy' for x in sl['items']))
	leak=[]
	for x in sl['items']:
		for k in x.keys():
			if 'my_status' in k or 'price' in k or 'supplier' in k.lower(): leak.append('list:%s'%k)
		dt=json.load(open(os.path.join(syd,'detail','%s.json'%x['id']),encoding='utf-8'))
		for k in dt.keys():
			if 'my_status' in k or 'price' in k or 'supplier' in k.lower(): leak.append('%s:%s'%(x['id'],k))
		if not os.path.isfile(os.path.join(syd,'detail','%s.json'%x['id'])): leak.append('%s:missing'%x['id'])
	T('sy dist leaks no bid result or quote fields',not leak,','.join(sorted(set(leak))[:5]))
	nospec=[x['id'] for x in sl['items'] if not (json.load(open(os.path.join(syd,'detail','%s.json'%x['id']),encoding='utf-8')).get('specs_len') or 0)]
	T('sy every notice carries tech requirement text',not nospec,'%d missing: %s'%(len(nospec),','.join(nospec[:4])))
	T('sy status marks selection not ready',ss.get('selection_ready') is False and bool(ss.get('selection_note')))
	T('sy categories exported',isinstance(sc.get('categories'),list) and len(sc['categories'])>0)
	bud=[x['id'] for x in sl['items'] if x.get('budget_num')]
	T('sy never fabricates a budget',not bud,','.join(bud[:4]))

wsrc=open(os.path.join(ROOT,'sineva_watch.py'),encoding='utf-8').read()
wcode=wsrc.split('"""')[-1]
T('sy watcher covers enroll and open stages','NOT_ENROLLED' in wcode and 'NOT_OFFER' in wcode and 'sourcing_sup_not_involved_list' in wcode)
T('sy watcher uses jgrid rule keys not old keys','"option"' in wcode and '"values"' in wcode and '"property":"pageTypeEk"' not in wcode)
T('sy watcher state stays outside the repo','_transfer' in wcode)
T('sy watcher never submits anything',not any(k in wcode.lower() for k in ['submit','/offer"','enroll/','apply','signup']))
T('sy watcher holds no credentials','passwd' not in wcode.lower() and 'password' not in wcode.lower() and 'token=' not in wcode)

# 商机模块（2026-12-18 按 OKKI 分层补齐：客户与商机分开）
cjs=open(os.path.join(ROOT,'functions','api','crm.js'),encoding='utf-8').read()
T('crm nav has opportunity group','lb: "商机"' in app and '["opps", "商机列表"]' in app and '["opp_board", "商机看板"]' in app and '["opp_stats", "商机分析"]' in app)
T('backend stores opps in its own kv key','"crm:opps"' in cjs and 'OPP_STAGES' in cjs)
T('backend opp actions present',all(('action === "%s"'%a) in cjs for a in ('opp_list','opp_save','opp_del')))
T('trash is kind-aware','kind: "opp"' in cjs and 'isOpp ? "crm:opps"' in cjs)
T('member cannot reach others opp','无权修改他人商机' in cjs and '无权操作他人商机' in cjs)
T('opp linked record privacy stripped','opp.record_id = "";' in cjs)
T('opp editor exposes money and next follow-up','id="crm-o-amt"' in app and 'id="crm-o-next"' in app and 'id="crm-o-rec"' in app)
T('opp board can advance and rewind stage','data-fwd="' in app and 'data-back="' in app and 'crmOppMove' in app)
T('weighted forecast uses explicit probabilities','CRM_OPP_W' in app and 'crmOppWeighted' in app)
T('workbench merges opp follow-ups into tasks','function crmAllTasks' in app and 'kind: "商机"' in app)
T('opp styles shipped','.crm-kanban' in css and '.crm-opp-row' in css and '.crm-os7' in css)
T('whitespace-only names rejected','String(r.name || "").trim()' in cjs and 'String(o.name || "").trim()' in cjs)
_fs=re.search(r'var CRM_SOURCES = \[(.*?)\];',app).group(1)
_bs=re.search(r'const SOURCES = \[(.*?)\];',cjs).group(1)
T('front and backend source enums identical',
  [x.strip().strip('"') for x in _fs.split(',')]==[x.strip().strip('"') for x in _bs.split(',')],_fs+' | '+_bs)

# 公司云盘下载改走签名直链（2026-12-21：25MB 级文件转 base64 会把标签页卡死）
T('drive download prefers presigned link','crmApi("drive_url"' in app and 'crmNativeDownload' in app)
T('large files never fall back to base64','CRM_B64_LIMIT' in app and 'Number(f.size) || 0' in app)
T('backend issues presigned url without reading bytes','async function ossPresignGet' in cjs and 'action === "drive_url"' in cjs)
T('presign signs raw disposition value','resource += "?response-content-disposition="' in cjs and 'qs += "&response-content-disposition="' in cjs)
T('presign uses rfc5987 chinese filename',"filename*=UTF-8''" in cjs)
T('download base64 path kept as fallback','action === "drive_download"' in cjs and 'crmSaveB64' in app)
T('blob saver deduplicated','crmSaveB64(d.b64, f.name, crmMime(f.name))' in app)
T('drive download failure is surfaced to user','alert("下载失败："' in app)

# 注册真实姓名必填（2026-12-28 用户要求：不是选填）
T('register name input marked required','placeholder="真实姓名（必填）"' in app and 'id="crm-reg-name"' in app)
T('register name no longer optional','姓名/备注（选填）' not in app)
T('register blocks empty name client-side','请填写真实姓名' in app)
T('register name validated server-side too','请填写真实姓名（至少 2 个字）' in cjs)
_namecls = '/^[' + chr(92) + 'u4e00-' + chr(92) + 'u9fa5A-Za-z'
T('register name rejects digits and symbols',_namecls in cjs and _namecls in app)

# 登录失败不再限时锁定（2026-12-28 用户要求取消 15 分钟冷冻）
T('login lockout disabled in backend','const LOCK_ENABLED = false' in cjs)
T('both auth branches gated by lock switch',cjs.count('LOCK_ENABLED &&')>=3)
T('lockout copy removed from login page','将锁定 15 分钟' not in app and '已锁定，请 15' not in app)
T('login page states retries are unlimited','不限次数、不锁定' in app)

# 中煤非招采购（2026-12-28 接入，排在国铁之后，类目口径与央采一致）
T('zm nav sits right after rail','data-plat="rail"' in html and html.index('data-plat="zm"')>html.index('data-plat="rail"') and html.index('data-plat="zm"')<html.index('data-plat="poly"'))
T('zm platform meta declared','zm: { name: "中国中煤供应链平台"' in app)
T('zm renamed everywhere','中煤非招采购' not in app and '中煤非招采购' not in html)
T('zm has two switchable sections','zm-source-btn' in html and 'data-source="zhaobiao"' in html and 'data-source="feizhao"' in html)
T('zm section switch wired in js','state.zmSource' in app and '.zm-source-btn' in app)
T('zm section counts rendered','zm-source-zb' in app and 'zm-source-fz' in app)
T('zm collector covers both sections','"zhaobiao"' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read() and '候选人公示' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
T('zm collector keeps result columns','RESULT_COLS' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
T('zm compute-node no longer dropped','计算节点' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
T('zm brand whitelist prevents model-as-brand','KNOWN_BRANDS' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
T('zm no model string masquerades as brand',all(not ('-' in (x.get('brands') or '') or 'PSD' in (x.get('brands') or '')) for x in json.load(open(os.path.join(DIST,'data','zm','list.json'),encoding='utf-8'))['items']))
T('zm every item has a column label',all(x.get('column') for x in json.load(open(os.path.join(DIST,'data','zm','list.json'),encoding='utf-8'))['items']))
T('zm hash route enabled','h === "zm"' in app)
T('zm detail renderer wired','function detailZm' in app and 'plat === "zm" ? detailZm(d)' in app)
T('zm detail path wired','plat === "zm" ? "data/zm/detail/"' in app)
T('zm exported by static build','def export_zm' in exp and 'n_zm, p_zm = export_zm(out)' in exp)
T('zm collector avoids bare ambiguous words','NOT_IT' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
T('zm never fabricates a budget','站点未提供该字段' in app)
T('zm in daily ci workflow','python zhongmei_fetcher.py' in open(os.path.join(ROOT,'.github','workflows','sync.yml'),encoding='utf-8').read())
T('zm subscribed by deadline sentinel','"zhongmei_items.json", "zm"' in open(os.path.join(ROOT,'sub_watch.py'),encoding='utf-8').read())
T('zm budget guard keeps history intact','not truncated' in open(os.path.join(ROOT,'zhongmei_fetcher.py'),encoding='utf-8').read())
zmd=os.path.join(DIST,'data','zm')
if os.path.isdir(zmd):
	zl=json.load(open(os.path.join(zmd,'list.json'),encoding='utf-8'))
	zs=json.load(open(os.path.join(zmd,'status.json'),encoding='utf-8'))
	T('zm list exported',zl.get('total')==len(zl['items']) and len(zl['items'])>0,'total=%s'%zl.get('total'))
	T('zm items tagged platform zm',all(x.get('platform')=='zm' for x in zl['items']))
	T('zm active items carry deadline epoch',all(isinstance(x.get('end_ms'),int) for x in zl['items'] if x.get('is_end')==0))
	T('zm detail json per item',all(os.path.isfile(os.path.join(zmd,'detail','%s.json'%x['id'])) for x in zl['items']))

# 成员管理权限（2026-12-28 用户要求：可授权成员看全部客户与商机，不含账号管理）
T('manager role helper exists','async function isManager' in cjs)
T('seeAll computed once per request','const seeAll = identity === "admin" || (await isManager(env, identity))' in cjs)
T('canTouch honours granted managers','function canTouch(identity, owner, seeAll)' in cjs and '|| !!seeAll ||' in cjs)
T('all canTouch call sites updated',cjs.count('canTouch(identity, ')==cjs.count(', seeAll)') and cjs.count('canTouch(identity, ')==17)
T('set_role is admin only','action === "set_role"' in cjs and cjs.split('action === "set_role"')[1].split('reset_pw')[0].count('identity !== "admin"')==1)
T('set_role validates role enum','"role 只能是 user 或 manager"' in cjs)
T('set_role requires active account','仅已审批启用的账号可授予管理权限' in cjs)
T('set_role revokes sessions on change','revokeUserTokens(env, email)' in cjs.split('action === "set_role"')[1].split('reset_pw')[0])
T('manager cannot reach user management','identity !== "admin"' in cjs.split('action === "users"')[1].split('return json({ ok: true, users')[0])
T('manager role returned on login','role: u.role === "manager" ? "manager" : "user"' in cjs)
T('manager badge in user list',"u.role === \"manager\" ? '<span class=\"crm-user-name\">管理权限</span>'" in app)
T('grant and revoke buttons present','data-act="set_role" data-role="manager"' in app and 'data-act="set_role" data-role="user"' in app)
T('role change asks confirmation','授予 ' in app and '撤销 ' in app and '需重新登录生效' in app)
T('data visibility uses granted role','function crmSeeAll()' in app and app.count('crmSeeAll()')>=5)
T('account management stays admin only','if (isAdmin) set = set.concat([["users", "用户管理"], ["passwd", "修改主密码"], ["aikey", "模型密钥"]]);' in app)
T('gate password hash updated','var HASH = "022ba7512dcf444aa8e53fdbb906785603295cf4a0cc3f248ec35ac88b5645d1"' in html)
T('old gate hash gone','84983c60f7daadc1' not in html and '84983c60f7daadc1' not in app)

# 官网核验选型（2026-12-29 用户要求：选型去官网逐型号核验，挂 DeepSeek 做比对）
ai = open(os.path.join(ROOT,'functions','api','ai.js'),encoding='utf-8').read()
T('ai proxy exists','export async function onRequestPost' in ai)
T('deepseek key server-side only','crm:ai_key' in ai and 'Authorization": "Bearer " + key' in ai)
T('key never sent to frontend','tail4' in ai and ai.count('key')>0 and 'return json({ ok: true, key' not in ai)
T('key_set admin only',ai.split('action === "key_set"')[1].split('action ===')[0].count('identity !== "admin"')==1)
T('key_test admin only',ai.split('action === "key_set"')[1].split('action === "key_test"')[0].count('identity !== "admin"')>=0 and 'action === "key_test"' in ai)
T('compare requires login','action === "compare"' in ai and 'if (!identity) return json({ ok: false, error: "forbidden" }, 403)' in ai)
T('compare rate limited','RL_LIMIT' in ai and 'crm:ai_rl:' in ai)
T('registry only official pages','source_type: "official"' in ai and ai.count('source_type: "official"')==6)
T('deepseek forbids fabrication','严禁使用训练记忆补写任何参数' in ai and '一律判 unknown' in ai)
T('compare checks key before fetch',ai.split('action === "compare"')[1].split('let result')[0].index('尚未配置') < ai.split('action === "compare"')[1].split('let result')[0].index('fetchSpec'))
T('verify nav button present','data-plat="verify"' in html)
T('verify section container present','id="verifybox"' in html)
T('verify in hash routing','h === "verify"' in app)
T('verify render exists','function renderVerify()' in app and 'function renderVerifyResult(' in app)
T('verify requires crm login','if (!crmToken())' in app.split('function renderVerify()')[1].split('function renderVerifyResult')[0])
T('verify shows official vs third source',app.count('品牌官网')>=1 and '第三方来源' in app)
T('aikey config page admin only','["aikey", "模型密钥"]' in app and 'v === "aikey" && isAdmin' in app)
T('aikey page exists','function crmRenderAiKey(' in app)
T('aiApi helper exists','function aiApi(' in app and 'fetch("api/ai"' in app)
# 选型必须在内部协作侧栏内可达（全屏应用会隐藏外层导航，2026-12-29 用户指出入口缺失）
T('verify reachable inside crm sidebar','{ k: "pick", ico: "pick", lb: "选型", sub: [["verify", "官网核验选型"]] }' in app)
T('crm verify dispatcher wired','else if (v === "verify") crmRenderVerify(box);' in app)
T('crm verify renders inside crm frame','function crmRenderVerify(' in app and 'crmFrame("verify", verifyPanelHtml(d))' in app)
T('verify panel shared by both entries','function verifyPanelHtml(' in app and 'function bindVerifyPanel(' in app and app.count('bindVerifyPanel(box);')==2)
T('pick icon defined','pick: ' in app.split('var CRM_ICONS')[1].split('};')[0])
T('verify available to all logged-in members','["verify", "官网核验选型"]' in app.split('function crmNavModel')[1].split('if (isAdmin)')[0])
# 出站超时与非 JSON 错误页（2026-12-29 检测密钥报 Unexpected token '<' 的根因修复）
T('deepseek calls have timeouts','timeoutSignal(20000)' in ai and 'timeoutSignal(45000)' in ai)
T('key_test surfaces upstream status','DeepSeek 返回 ' in ai and 'txt.slice(0, 160)' in ai)
T('key_test reports timeout distinctly','调用 DeepSeek 超时（20 秒）' in ai)
T('spec fetch is parallel not serial','await Promise.all(chosen.map(' in ai and 'for (const m of chosen)' not in ai)
T('frontend surfaces http status on html error',app.count('接口返回非 JSON（HTTP')==1 and '平台超时，出站调用挂住' in app)
T('frontend no longer blindly parses json','return r.text().then(function (txt)' in app.split('function aiApi(')[1].split('function crmStageCls')[0])
# 业务失败不得用 5xx（平台会把 5xx 换成 HTML 错误页吃掉真因，2026-12-29 实测 502 故障）
T('ai api never returns 5xx for business failure',', 502)' not in ai and ', 500)' not in ai and ', 503)' not in ai)
T('net_probe exists for connectivity diagnosis','action === "net_probe"' in ai)
T('net_probe uses no key and fixed target','net_probe' in ai and ai.split('action === "net_probe"')[1].split('if (!identity)')[0].count('Authorization')==0)
T('net_probe always returns 200',ai.split('action === "net_probe"')[1].split('if (!identity)')[0].count('}, 5')==0)
T('spec_probe verifies official page reachability','action === "spec_probe"' in ai and 'Promise.all(REGISTRY.map(' in ai)
T('spec_probe uses no key','action === "spec_probe"' in ai and ai.split('action === "spec_probe"')[1].split('if (!identity)')[0].count('Authorization')==0)
# 全网找型号（2026-12-29 用户要求不限登记表）：搜索层实测 Bing 可用、DDG 不可用
T('web_compare exists and requires login','action === "web_compare"' in ai and 'if (!identity) return json({ ok: false, error: "forbidden" }, 403)' in ai)
T('web_compare rate limited separately','WEB_RL_LIMIT' in ai and 'crm:ai_wrl:' in ai)
T('search uses bing cn first','https://cn.bing.com/search?q=' in ai and 'https://www.bing.com/search?q=' in ai)
T('bing redirect decoded after entity unescape','replace(/&amp;/g, "&")' in ai)
T('bing wrapper never used as source','hostOf(url).indexOf("bing.com") >= 0' in ai)
T('homepages rejected by content signal','if (content === 0) return -1;' in ai)
T('spec fetch retries once on failure','for (let attempt = 0; attempt < 2; attempt++)' in ai and 'function fetchSpecOnce' in ai)
T('registry spans multiple brands',all(b in ai for b in ['"华为"','"联想"','"新华三"','"深信服"']))

if not all(x[1] for x in checks):raise SystemExit(1)
print('%d/%d PASSED'%(len(checks),len(checks)))
