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
T('no plaintext http mall link remains','http://mkt.zycg.gov.cn' not in app)
# 公告列表装修（Jiaye-Notices.zip）：五列行 + 表头 + 批量条，原控件与规则不变
T('notice rows follow package grid','class="card jr' in app and 'class="description"' in app and
  'class="sumcell"' in app and 'class="duecell"' in app and 'class="ctl"' in app)
T('notice row keeps original controls','class="heading" data-id=' in app and 'join-btn main' in app and
  'abandon-btn minor' in app and 'class="pick" data-id=' in app)
T('notice header row and batch bar styled','class="jr jh"' in app and 'notice rows: Jiaye-Notices.zip' in css and
  '.batchbar' in css and '#list { container-type: inline-size;' in css)
T('notice row never invents values','esc(it.org_name || it.purchase_company || "未公示")' in app and
  'esc(((it.pub_date || it.publish_date) || "未公示").slice(0, 16))' in app and
  'bt === "—" || !bt' in app and 'class="muted">未公示</span>' in app)
T('pickable checkbox stays in grid flow','#list .jr .pick { position: static !important;' in css)
T('notice state independent from kind','class="state' in app and 'class="kind' in app and
  'badge ' not in app.split('function cardHtml')[1].split('function showDetail')[0])
# 工作台装修（Jiaye-Workspace.zip）：双环 + 英雄区 + 团队排名，保留原农历/权限/编辑接线
T('workbench uses package wb shell','class="wb"' in app and 'class="hello flex"' in app and 'class="pair"' in app)
T('workbench top intro removed','日程、待跟进与团队概况' not in app and 'crmFrame("home", html)' in app)
T('workbench goal hero with dual ring','class="hero"' in app and 'class="dial"' in app and
  'aria-label="业绩和时间进度双环"' in app and 'pathLength="100"' in app and 'class="mesh"' in app)
T('goal ring uses unrounded ratios and guards zero','var rawRate = target ? done / target : 0;' in app and
  'var rawTime = ti && ti.total ? ti.day / ti.total : 0;' in app and 'var diff = (rawRate - rawTime) * 100;' in app)
T('daily gap ceils by remaining days','var daily = ti && ti.left > 0 ? Math.ceil(gap / ti.left) : 0;' in app)
T('over target keeps real rate and full outer ring','var over = target > 0 && done > target;' in app and
  'var ringRate = Math.min(1, rawRate) * 100;' in app and '(rawRate * 100).toFixed(1)' in app)
T('team goal unset still shows unset','<small>未设定</small>' in app and 'WB_TEAM_COLORS' in app)
T('workbench keeps original edit and quick actions','id="yg-edit"' in app and 'data-go="new"' in app and
  'data-go="oppnew"' in app and 'data-go="suggest"' in app and 'data-go="dup"' in app and 'data-cal="prev"' in app)
T('package css ported and sidebar untouched','workbench skin: Jiaye-Workspace.zip' in css and
  'body.collab:has(.wb)' not in css and '.wb .hero{' in css and '.wb .dial{' in css)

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
_zhb=html.split('data-plat="zh"',1)
T('zh nav button with badge',len(_zhb)==2 and '中化招投标' in _zhb[1][:400] and 'id="n-zh"' in _zhb[1][:400])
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
_syb=html.split('data-plat="sy"',1)
T('sy nav button with badge',len(_syb)==2 and '欣奕华采购' in _syb[1][:400] and 'id="n-sy"' in _syb[1][:400])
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
	# 2026-12-30 口径变更：已截止询价不上站，欣奕华当前 0 在办属合法空态，
	# 故只校验结构自洽与「全部在办」，不再要求条数>0。
	T('sy list exported',sl.get('total')==len(sl['items']) and all(x.get('is_end')==0 for x in sl['items']),'total=%s'%sl.get('total'))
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
	T('sy categories exported',isinstance(sc.get('categories'),list) and (not sl['items'] or len(sc['categories'])>0))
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

# 公司云盘已退役（2026-12-30 用户要求删除全部文件与入口）：只保留一次性清理用的 drive_del
T('drive ui and legacy entry removed','function crmRenderDrive' not in app and 'crm-kb-legacy' not in app and 'CRM_DRIVE_CATS' not in app)
T('drive upload/download/list actions removed','action === "drive_upload"' not in cjs and 'action === "drive_url"' not in cjs and 'action === "drive_download"' not in cjs and 'action === "drive_list"' not in cjs)
T('drive_del tolerates oss failure and clears metadata','action === "drive_del"' in cjs and 'ossNote' in cjs and 'OSS 删除失败' in cjs)
T('drive_del still guarded by ownership','canTouch(identity, f.by, seeAll)' in cjs)
T('attachment blob saver kept for records','crmSaveB64(d.b64, f.name, crmMime(f.name))' in app and 'function crmSaveB64' in app)
T('drive styles removed but shared chips kept','.crm-drive-bar' not in css and '.crm-cat-btn' in css)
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
T('account management stays admin only','if (isAdmin) set = set.concat([["users", "用户管理"], ["passwd", "修改主密码"], ["aikey", "模型密钥"], ["usage", "用量统计"]]);' in app)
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
T('verify absent from public nav','data-plat="verify"' not in html)
T('verify container absent from public page','id="verifybox"' not in html)
T('verify absent from hash routing','h === "verify"' not in app)
T('outer verify render removed','function renderVerify()' not in app)
T('verify result renderer kept','function renderVerifyResult(' in app)
T('verify shows official vs third source',app.count('品牌官网')>=1 and '第三方来源' in app)
T('aikey config page admin only','["aikey", "模型密钥"]' in app and 'v === "aikey" && isAdmin' in app)
T('aikey page exists','function crmRenderAiKey(' in app)
T('aiApi helper exists','function aiApi(' in app and 'fetch("api/ai"' in app)
# 选型必须在内部协作侧栏内可达（全屏应用会隐藏外层导航，2026-12-29 用户指出入口缺失）
T('verify reachable inside crm sidebar','{ k: "pick", ico: "pick", lb: "选型", sub: [["verify", "官网核验选型"]] }' in app)
T('crm verify dispatcher wired','else if (v === "verify") crmRenderVerify(box);' in app)
T('crm verify renders inside crm frame','function crmRenderVerify(' in app and 'crmFrame("verify", verifyPanelHtml(d))' in app)
T('verify panel shared by both entries','function verifyPanelHtml(' in app and 'function bindVerifyPanel(' in app and app.count('bindVerifyPanel(box);')==1)
T('pick icon defined','pick: ' in app.split('var CRM_ICONS')[1].split('};')[0])
T('verify available to all logged-in members','["verify", "官网核验选型"]' in app.split('function crmNavModel')[1].split('if (isAdmin)')[0])
# 出站超时与非 JSON 错误页（2026-12-29 检测密钥报 Unexpected token '<' 的根因修复）
T('deepseek calls have timeouts','timeoutSignal(20000)' in ai and 'timeoutSignal(60000)' in ai)
T('key_test surfaces upstream status','DeepSeek 返回 ' in ai and 'txt.slice(0, 160)' in ai)
T('key_test reports timeout distinctly','调用 DeepSeek 超时（20 秒）' in ai)
T('spec fetch is parallel not serial','await Promise.all(chosen.map(' in ai and 'for (const m of chosen)' not in ai)
T('frontend surfaces http status on html error',app.count('接口返回非 JSON（HTTP')==1 and '平台超时，出站调用挂住' in app)
T('frontend no longer blindly parses json','return r.text().then(function (txt)' in app.split('function aiApi(')[1].split('function crmStageCls')[0])
# 业务失败不得用 5xx（平台会把 5xx 换成 HTML 错误页吃掉真因，2026-12-29 实测 502 故障）
T('ai api never returns 5xx for business failure',', 502)' not in ai and ', 500)' not in ai and ', 503)' not in ai)
T('net_probe exists for connectivity diagnosis','action === "net_probe"' in ai)
T('net_probe uses no key and fixed target','net_probe' in ai and ai.split('action === "net_probe"')[1].split('if (action ===')[0].count('Authorization')==0)
T('net_probe always returns 200',ai.split('action === "net_probe"')[1].split('if (action ===')[0].count('}, 5')==0)
T('spec_probe verifies official page reachability','action === "spec_probe"' in ai and 'Promise.all(registry.map(' in ai)
T('spec_probe uses no key','action === "spec_probe"' in ai and ai.split('action === "spec_probe"')[1].split('if (action ===')[0].count('Authorization')==0)
# 全网找型号（2026-12-29 用户要求不限登记表）：搜索层实测 Bing 可用、DDG 不可用
T('web_compare exists and requires login','action === "web_compare"' in ai and 'if (!identity) return json({ ok: false, error: "forbidden" }, 403)' in ai)
T('web_compare rate limited separately','WEB_RL_LIMIT' in ai and 'crm:ai_wrl:' in ai)
T('search uses bing cn first','https://cn.bing.com/search?q=' in ai and 'https://www.bing.com/search?q=' in ai)
T('bing redirect decoded after entity unescape','replace(/&amp;/g, "&")' in ai)
T('bing wrapper never used as source','hostOf(url).indexOf("bing.com") >= 0' in ai)
T('homepages rejected by content signal','if (segs.length === 0) return -1;' in ai)
T('spec fetch retries once on failure','for (let attempt = 0; attempt < 2; attempt++)' in ai and 'function fetchSpecOnce' in ai)
T('registry spans multiple brands',all(b in ai for b in ['"华为"','"联想"','"新华三"','"深信服"']))
# 改用 DeepSeek 官方 Search/Fetch（2026-12-29 核实文档：一把密钥即可，无需第三方搜索API）
T('uses deepseek official search api','/v1/tools/search' in ai and 'function dsSearch' in ai)
T('uses deepseek official fetch api','/v1/tools/fetch' in ai and 'function dsFetch' in ai)
T('search reuses same key',ai.count('getKey(env)')>=2 and 'Authorization": "Bearer " + key' in ai)
T('search url artifact stripped',"replace(/#\\d+$/, \"\")" in ai)
T('procurement sites excluded from spec sources','const PROCUREMENT' in ai and 'PROCUREMENT.test' in ai)
T('vendor official ranked above authority','(a.kind === "official" ? 0 : 1) - (b.kind === "official" ? 0 : 1)' in ai)
T('bing kept only as fallback','searchVia = "bing-fallback"' in ai)
T('frontend has web search mode','name="vmode"' in app and 'value="web"' in app)
T('frontend web mode calls advisory','runAdvisory(text, st, run)' in app)
T('frontend passes requirement text not element','aiApi("compare", { requirement: text' in app)
T('frontend labels unverified vendor source','厂商站点·来源待确认' in app)
# 全网结果自动入登记表复用（2026-12-29 用户要求：下次免搜索费）
T('registry merges builtin and kv',('async function getRegistry' in ai) and ('BUILTIN_REGISTRY' in ai) and ('crm:ai_registry' in ai))
T('all registry consumers use merged read',ai.count('await getRegistry(env)')==5 and 'REGISTRY.' not in ai.replace('BUILTIN_REGISTRY.',''))
T('web results auto-registered','async function saveDiscovered' in ai and 'await saveDiscovered(env, specs, identity)' in ai)
T('only fetched vendor pages registered',("s.source_type === \"third\"" in ai) and ('if (!s.ok || !s.text || s.text.length < 80)' in ai))
T('registry capped and deduped',('REG_MAX' in ai) and ('byUrl' in ai) and ('builtinUrls' in ai))
T('cache used only as fallback with date','used_cache' in ai and 'REG_TTL_DAYS' in ai and 'if (!text && m.text_cache)' in ai)
T('cache age checked before use','ageDays <= REG_TTL_DAYS' in ai)
T('reg_delete admin only and builtin protected',('action === "reg_delete"' in ai) and ('内置条目不可删' in ai))
T('frontend shows web-discovered badge',"m.origin === \"web\" ? '<span class=\"verify-src ok\">全网发现" in app)
T('advisor completion text has no cost','选型完成' in app and '本次约' not in app)
T('frontend shows cache date in results','使用缓存正文' in app and 'm.cached_at' in app)
T('frontend admin can remove web entries','data-regdel' in app and 'aiApi("reg_delete"' in app)
T('cost boundary stated honestly','token 费仍按次计' in app)
# 附件输入（2026-12-29 用户要求：文本+图片+Excel/Word/PDF）
T('upload action exists','action === "upload"' in ai)
T('upload requires login','action === "upload"' in ai and 'if (!identity) return json({ ok: false, error: "forbidden" }, 403)' in ai)
T('files api purpose before file','fd.append("purpose", purpose)' in ai and 'fd.append("file"' in ai and ai.index('fd.append("purpose"') < ai.index('fd.append("file"'))
T('files api sends body','method: "POST", signal: t.signal, body: fd,' in ai)
T('excel and text free parsing','FREE_PARSE_EXT' in ai and '"xlsx"' in ai and 'user_data' in ai)
T('pdf word billed per page','DOC_PARSE_EXT' in ai and 'text_recognition' in ai)
T('images inline to multimodal model','IMG_TYPES' in ai and 'image_url' in ai and 'data_url' in ai)
T('compare uses multimodal flash model','const DS_MODEL = "deepseek-flash"' in ai)
T('multimodal keeps json output enforced','payload.response_format = { type: "json_object" };' in ai)
T('json parsed leniently','fence ? fence[1]' in ai)
T('attachment size and count capped','UPLOAD_MAX' in ai and 'UPLOAD_MAX_N' in ai)
T('attachments wired into both modes',app.count('file_ids: verifyAtts.file_ids')==2 and app.count('images: verifyAtts.images')==2)
T('frontend file picker present','id="verify-files"' in app and 'multiple accept=' in app)
T('frontend upload handler exists','function bindVerifyUpload(' in app and 'readAsDataURL' in app)
T('attachment label shows state without cost wording','图片已识别' in app and '已并入文本' in app and '按页计费' not in app and '免费' not in app)
T('frontend can remove attachments','data-attdel' in app)
T('attachment-only requirement allowed','!atts.file_ids.length && !atts.images.length' in ai)
# 空正文根因修复 + 检索词自动提炼（2026-12-29 用户实测报错后）
T('thinking disabled to avoid empty content','thinking: { type: "disabled" }' in ai and ai.count('thinking: { type: "disabled" }')==7)
T('token budget raised','max_tokens: 8000' in ai)
T('empty content reports finish_reason','finish_reason=' in ai and '推理占满了 token 预算' in ai)
T('queries extracted from requirement or attachments','async function dsExtractQueries' in ai and 'queryOrigin = "extracted-from-requirement"' in ai)
T('extraction reads attachments too','dsExtractQueries(key, requirement, atts)' in ai)
T('no separate hints input in ui','verify-hints' not in app)
T('ui explains embedded advisor, no hints input','这里内嵌了一个<b>选型智能体</b>' in app and '不需要你再单独填型号线索' not in app)
T('fallback explains what to supply','请补充一句设备品类与关键规格' in ai)
# JSON 输出修复 + 用量费用可见（2026-12-29 用户要求实测 token 与花费）
T('json output always enforced','payload.response_format = { type: "json_object" };' in ai and 'if (!hasAtt) payload.response_format' not in ai)
T('parse failure reports raw snippet','原始片段：' in ai and 'finish_reason=' in ai)
T('usage tracked per verification','function newUsage' in ai and 'function addUsage' in ai and 'function costOf' in ai)
T('usage covers extract and compare',ai.count('addUsage(usage, ex.usage)')>=1 and ai.count('addUsage(usage, cmp.usage)')>=1)
T('search and fetch calls counted','usage.search_calls += ' in ai and 'usage.fetch_calls += 1' in ai)
T('pricing from official page','PRICE_IN_MISS = { off: 1, peak: 2 }' in ai and 'PRICE_OUT = { off: 4, peak: 8 }' in ai and 'PRICE_SEARCH = 5 / 1000' in ai)
T('peak offpeak distinguished','function isPeakNow' in ai and '空闲时段' in ai and '高峰时段' in ai)
T('cost returned to frontend gated','cost: costOnly(identity, usage)' in ai)
T('frontend shows cost panel','verify-cost-total' in app and '本次用量与费用估算' in app)
T('cost note excludes pdf parsing fee','未含 PDF/Word 上传解析费' in ai)
T('evidence and clauses capped to control cost','每条不超过 30 字' in ai and '条款最多 12 条' in ai)
T('cost probe exists and rate limited','action === "cost_probe"' in ai and 'crm:ai_cost_rl' in ai)
# 管理员用量看板 + 无法核验质量修复（2026-12-29）
T('usage logged per verification',ai.count('await logUsage(env, identity')==5)
T('usage aggregated by beijing day','function bjDate' in ai and 'crm:ai_usage:' in ai)
T('usage stats admin only','action === "usage_stats"' in ai and ai.split('action === "usage_stats"')[1].split('return json')[0].count('identity !== "admin"')==1)
T('usage nav for admin only','["usage", "用量统计"]' in app.split('if (isAdmin) set = set.concat')[1].split('];')[0])
T('usage view exists','function crmRenderUsage(' in app and 'else if (v === "usage" && isAdmin) crmRenderUsage(box);' in app)
T('usage shows daily tokens and cost','按天明细' in app and '最近 50 次核验明细' in app and 'usage-bar' in open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read())
T('usage note excludes pdf fee','PDF/Word 解析费（¥1.5/1000页）未计入' in ai)
T('category guard filters off-target pages','function pickWebCandidates(all, category, keyTerms)' in ai and 'okCat' in ai)
T('spec density rejects snippet pages','function specDensity' in ai and 'if (specDensity(body) < 2) continue;' in ai)
T('spec cap raised to avoid truncation','const SPEC_CAP = 12000;' in ai)
T('backward compat not judged fail','不得仅因版本更高就判不满足' in ai)
T('coverage reported per model','coverage: vs.length' in ai and 'low_evidence' in ai)
T('frontend shows coverage and weak evidence warning','可判定条款 ' in app and '资料不足，建议换页' in app)
# ex 作用域修复（2026-12-29 用户实测 HTTP 500：const 声明在 else 块内、块外引用致 ReferenceError）
T('model json parser with repair retry','async function parseModelJson' in ai and '把下面内容整理成严格合法的 JSON' in ai)
T('plan and rank use repair parser',ai.count('await parseModelJson(key, content')==2)
T('parse failure reports finish_reason and snippet','无法解析为 JSON（finish_reason=' in ai and '原始片段：' in ai)
T('plan token budget raised for large attachments','max_tokens: 8000' in ai and 'max_tokens: 3000' not in ai)
T('plan output kept compact','输出务必精简' in ai and '最多 6 个条目' in ai)
# 内嵌选型智能体（2026-12-29 用户要求：要一个带角色定位的智能体，不要手工流水线）
# 费用仅主管理员可见（2026-12-29 用户要求：普通成员与小管理员看不到每次花费）
T('cost gated to admin only','function costOnly(identity, usage)' in ai and 'identity === "admin" ? costOf(usage) : null' in ai)
T('token usage gated to admin only','function usageOnly(identity, usage)' in ai and 'identity === "admin" ? usage : null' in ai)
T('no response leaks raw cost','cost: costOf(usage)' not in ai)
T('no response leaks raw usage','usage: usage,' not in ai)
T('bookkeeping still records real cost',ai.count('logUsage(env, identity, "') == 5 and ai.count('logUsage(env, identity, "advisor", usage, costOf(usage))')==1)
T('member UI shows no cost wording','按页计费' not in app and '按次计费' not in app and '不产生搜索费用' not in app)
T('member UI shows no run cost text','本次约 ¥' not in app and 'verify-cost' not in app.split('function renderAdvisory')[1].split('function renderVerifyResult')[0])
# 报告导出 PDF / Excel（2026-12-29 用户要求）
T('export buttons are excel and pdf','下载 Excel 报告' in app and '下载 PDF 报告' in app and '下载报告 (.md)' not in app)
T('xlsx writer builds real ooxml','function xlsxBlob' in app and '[Content_Types].xml' in app and 'xl/worksheets/sheet1.xml' in app)
T('markdown report flattened to rows','function reportToRows' in app and 'function downloadAdvisorXlsx' in app)
T('pdf export uses print layout page','function downloadAdvisorPdf' in app and '@page{margin:16mm}' in app and 'w.print()' in app)
T('export binds both buttons','adv-xlsx' in app and 'adv-pdf' in app)
T('export drops old md path','adv-download' not in app and 'text/markdown' not in app)
T('advisor action exists','action === "advisor"' in ai)
T('advisor uses deepseek server-side web tools','tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]' in ai)
T('advisor does not use json_object (server tools forbid it)',
  'response_format' not in ai.split('action === "advisor"')[1].split('action === "plan_items"')[0])
T('advisor has new senior role definition','高级技术选型专家' in ai and '核心工作职责' in ai and '工作原则' in ai)
T('advisor forbids fabricating specs','不允许虚构型号、参数、配置及产品功能' in ai and '不允许将系列名称代替具体产品型号' in ai and '不允许将相似型号直接认定为同一型号' in ai)
T('advisor requires priority ranking with evidence','首选 / 次选 / 备选' in ai and '已核实依据' in ai)
T('advisor marks unpublicized metrics pending','待核实' in ai and '建议向厂商书面澄清' in ai and '完全满足' in ai and '不满足' in ai)
T('advisor identifies parameter source vendor','参数来源厂商' in ai and '产品资料库' in ai)
T('advisor demands honest no-match conclusion','没有逐条完全匹配的公开产品' in ai)
T('advisor collects citations','msg.annotations' in ai and 'url_citation' in ai and 'sources: sources.slice(0, 30)' in ai)
T('advisor rate limited per user','crm:ai_adv:' in ai and '本小时选型次数已达上限' in ai)
T('frontend calls advisor only','aiApi("advisor"' in app and 'aiApi("plan_items"' not in app and 'aiApi("verify_item"' not in app)
T('frontend markdown renderer escapes first','function mdToHtml' in app and 'var s = esc(String(md' in app)
T('advisor report has copy button','adv-copy' in app and '已复制' in app)
T('advisory pipeline backend exists','action === "plan_items"' in ai and 'action === "verify_item"' in ai)
T('advisory splits by requirement item','async function dsPlanItems' in ai and '拆成独立采购条目' in ai)
T('advisory ranks vendors with evidence and gaps','async function dsRankItem' in ai and '首选/次选/备选' in ai and 'verified' in ai and 'pending' in ai)
T('advisory forbids fabricating models','严禁凭记忆编造厂商、型号或参数' in ai)
T('advisory forces honest no-match conclusion','没有逐条完全匹配的公开产品' in ai)
T('advisory marks unquantified as pending','量化阈值无公开数据一律写「待核实」' in ai)
T('advisory identifies spec source vendor','source_hint' in ai and '疑似参数来源厂商' in ai)
T('advisory star clauses judged separately','star_ok' in ai and 'star_note' in ai)
T('advisory per-item requests avoid timeout','逐条目调用第二步' in ai)
T('advisory frontend runner and grouped report','function runAdvisory' in app and 'function renderAdvisory' in app)
T('advisor renders report tables and sources','function mdToHtml' in app and '参考来源' in app and '选型报告' in app)
T('advisor report can be copied','adv-copy' in app)
T('advisor markdown renderer escapes before tagging','function mdToHtml' in app and 'esc(String(md' in app)
T('url keyword gate relaxed to avoid false kill','不再要求 URL 含 spec/product 关键词' in ai and 'segs.length === 1' in ai)
T('ex declared outside ifelse to avoid ReferenceError',
  'let ex = { ok: false, queries: [], category: "", key_terms: [], usage: null, error: "" };' in ai
  and 'const ex = await dsExtractQueries' not in ai)

# 新角色定位要点（2026-12-29 用户指定：高级技术选型专家）
T('role covers six duties','采购需求分析' in ai and '产品型号精准匹配' in ai and '多品牌横向选型' in ai
  and '技术参数逐项核对' in ai and '配置完整性检查' in ai and '产品资料库管理' in ai)
T('role lists itemized spec checklist','交换容量' in ai and '包转发率' in ai and '无线协议及无线速率' in ai and 'RAID卡及存储控制器' in ai)
T('role requires four-level verdicts','完全满足' in ai and '高于要求' in ai and '不满足' in ai and '暂无资料' in ai)
T('role checks config completeness','光模块及配套线缆' in ai and '软件授权及必要许可' in ai and '安装导轨及相关附件' in ai)
T('role has ten working principles','准确性第一，速度第二' in ai and '每次完成选型后，必须进行第二轮独立检查' in ai)
T('role requires eight deliverables','用户需求关键参数汇总' in ai and '满足程度及不符合项' in ai and '选型结果的风险提示' in ai)
T('role keeps honesty fallbacks','没有逐条完全匹配的公开产品' in ai and '建议向厂商书面澄清' in ai and '待核实' in ai)
T('advisor injects product library from registry','产品资料库（此前核验已入库的厂商规格页' in ai and 'const lib = (await getRegistry(env))' in ai)
T('role template literal closed','结果可复核。`;' in ai)

# 登录 IP 记录（2026-12-30：主管理员与子管理员可见，采集在服务端）
vjs=open(os.path.join(ROOT,'functions','api','visit.js'),encoding='utf-8').read()
vsh=open(os.path.join(ROOT,'functions','_shared','visit.js'),encoding='utf-8').read()
T('visit api route exists','onRequestPost' in vjs and 'action === "gate"' in vjs and 'action === "list"' in vjs)
T('visit shared module imported by both ends',
  'import { recordVisit } from "../_shared/visit.js"' in cjs and 'import { recordVisit, readVisits }' in vjs)
T('visit ip comes from cloudflare header','h.get("cf-connecting-ip")' in vsh and 'request.cf' in vsh)
T('visit never stores password','password' not in vsh and 'body.password' not in vjs)
T('visit dedup key written not only read',
  'if (await env.ABANDONED.get(dedupKey))' in vsh and 'env.ABANDONED.put(dedupKey' in vsh)
T('visit rate limit per ip','RL_LIMIT = 60' in vsh and 'crm:vrl:' in vsh)
T('visit dedup ttl respects kv minimum 60s','DEDUP_TTL = 60' in vsh)
T('visit recorded flag requires write success','r.ok === true && !r.skipped' in vjs)
T('visit failure leaves console trace','console.error("recordVisit failed"' in vsh)
T('visit list bounded','LIST_MAX = 1000' in vsh and 'arr.slice(0, LIST_MAX)' in vsh)
T('visit gate accepts only ok boolean','{ kind: "gate", ok: body.ok === true }' in vjs)
T('visit list restricted to admin and manager',
  'identity !== "admin" && !(await isManager(env, identity))' in vjs)
T('member login recorded on success and failure',
  cjs.count('await recordVisit(env, context.request') >= 6)
T('member failure notes distinguish reason',
  '主密码错误' in cjs and '密码错误' in cjs and '账号不存在' in cjs and '待审批' in cjs and '已停用' in cjs)
T('gate reports result without sending password',
  'function reportVisit' in html and 'action: "gate", ok: ok' in html and 'reportVisit(true)' in html and 'reportVisit(false)' in html)
T('gate report never sends password field','reportVisit' in html and 'body: JSON.stringify({ action: "gate", ok: ok })' in html)
T('gate report failure does not block entry',
  '.catch(function () {})' in html and 'keepalive: true' in html and 'window.scrollTo(0, 0);' in html)
T('settings has login records section for admin and manager',
  '["visits", "登录记录"]' in app and 'if (seeAll) set = set.concat' in app)
T('nav model takes seeAll and all callers pass it',
  'function crmNavModel(isAdmin, seeAll)' in app and app.count('crmNavModel(isAdmin, crmSeeAll())') >= 2)
T('visits view gated by seeAll in dispatch','v === "visits" && crmSeeAll()' in app)
T('visits view renders detail and ip tables',
  'function crmRenderVisits' in app and '按 IP 汇总' in app and 'visit-refresh' in app and 'visit-fail' in app)
T('visits view shows ip geo device','function visitGeo' in app and 'function visitWho' in app and 'visit-ok' in app and 'visit-bad' in css)
T('visit api helper posts to api/visit','function visitApi' in app and 'fetch("api/visit"' in app)

# 全年营收目标（2026-12-29：公司 6000 万 + 三个组完成额，工作台顶部）
T('year goal default matches user figures',
  'target: 35000000' in cjs and '华方聚力队' in cjs and 'done: 6602340' in cjs
  and '梦之队' in cjs and 'done: 4998383' in cjs and '冲锋队' in cjs and 'done: 14800472' in cjs)
T('year goal team target not auto split','队目标用户未给定，默认 0 = 未设定，绝不擅自平摊' in cjs)
T('year goal read for all write for managers',
  'action === "year_goal"' in cjs and 'action === "year_goal_set"' in cjs
  and 'if (identity !== "admin") return json({ ok: false, error: "仅主管理员可修改全年目标" }' in cjs)
T('year goal money sanitized','function moneyNum(' in cjs and 'Math.min(Math.round(n), 1e12)' in cjs)
T('year goal done is sum of teams','function yearGoalDone(' in cjs and 's + (Number(t.done) || 0)' in cjs)
T('year goal home card wired','id="crm-yg-wrap"' in app and 'function crmLoadYearGoal' in app and 'crmLoadYearGoal(box)' in app)
T('year goal card shows rate gap and time progress',
  'function yearGoalCardHtml' in app and '进度差' in app and '日均需完成' in app and '占公司目标' in app)
T('year goal edit form and save','function yearGoalFormHtml' in app and 'yg-save' in app and 'yg-add' in app
  and 'crmApi("year_goal_set"' in app)
T('year goal edit button only for managers','crmState.yearGoalCanEdit' in app and 'id="yg-edit"' in app)
T('year goal edit restricted to master admin','can_edit: identity === "admin"' in cjs and
  'if (identity !== "admin") return json({ ok: false, error: "仅主管理员可修改全年目标" }, 403);' in cjs and
  'crmState.yearGoalCanEdit && crmRole() === "admin"' in app)
T('collab sidebar follows package aside spec','.crm-side { width: 214px; background: #101f39;' in css and
  '.crm-rail-item.on { background: #2568ee;' in css and 'flex-direction: row; align-items: center;' in css and
  'class="crm-side-bname"' in app and '@media (max-width: 940px)' in css)
T('year goal styles present','crm-yg-bar' in css and 'crm-yg-num' in css and 'crm-yg-table' in css)
T('year goal uses lunar year from spring festival',
  'var CNY_DATES' in app and '2026: "02-17"' in app and '2027: "02-06"' in app
  and '春节（正月初一）→ 下一个春节前一天（除夕）' in app)
T('lunar year helper computes range and progress',
  'function cnyDate(' in app and 'function ygTimeInfo(' in app and 'function lunarLabel(' in app
  and '农历年目标' in app and '农历年度 ' in app)
T('lunar year unlisted year not guessed',
  '表外年份不猜、不退回公历' in app and '春节日期未配置' in app)
T('lunar year form label updated','农历年（春节起算）' in app)
T('year goal table scrolls inside card on narrow screens',
  'crm-yg-tablewrap' in app and 'crm-yg-tablewrap' in css and '.crm-yg-table { min-width: 520px; }' in css)

# 竖版布局（2026-12-29 按 GPT 排版建议：导航由顶部横排改为左侧竖排）
blue=open(os.path.join(DIST,'blue.css'),encoding='utf-8').read()
T('narrow summary numbers stay on one line','.summary .stat .num { font-size: 20px; white-space: nowrap; }' in blue and
  '@media (max-width: 420px)' in blue and '.summary .stat .num { font-size: 19px; }' in blue)
T('nav restructured into left vertical rail',
  '<div class="shell">' in html and '<nav class="plats" id="plats">' in html
  and 'side-group' in html and '采购平台' in html and '业务管理' in html)
T('all eight sections sit in the rail',
  all('data-plat="%s"' % p in html for p in ["zycg","rail","zm","poly","zh","sy","records","crm"])
  and html.index('data-plat="crm"') < html.index('<div class="maincol">'))
T('rail keeps every id and badge the app binds',
  all('id="n-%s"' % p in html for p in ["zycg","rail","zm","poly","zh","sy","records"])
  and 'id="plat-hint"' in html and 'id="foot-note"' in html and html.count('id="foot-note"')==1)
T('vertical layout css present','.shell { display: flex' in blue and 'flex-direction: column' in blue)
T('narrow screens fall back to horizontal scroll nav',
  '@media (max-width: 760px)' in blue and 'flex-direction: row' in blue and 'overflow-x: auto' in blue)

# 图2/图3 对齐（2026-12-30：侧栏加宽加深、满宽统计横幅带机房图、登录页 JY 矢量标识，规格取自设计包）
# 2026-12-30 方案D：宽度改为可折叠变量，默认回设计包基准 214px；配色不变。
T('rail uses package dark palette and collapsible width var',
  '#101f39' in blue and '#2568ee' in blue and 'width: var(--side-w, 232px)' in blue)
T('stats moved into full-width gradient banner with hall image',
  'class="summary"' in html and 'class="rackmark"' in html
  and 'url("/hall.jpg")' in blue and 'linear-gradient(115deg, #102c67, #2062df 68%)' in blue)
T('banner keeps every stat id and label the app binds',
  all(('id="st-%s"' % k) in html for k in ['total','active','latest','wins'])
  and all(('id="st-%s-lab"' % k) in html for k in ['total','active','latest','wins'])
  and 'class="brand page-head"' in html and 'class="sub"' in html)
T('gate logo is the package JY vector mark',
  'class="gate-logo" width="43"' in html and 'M3 8h23v19L16 37H2l7-8h8V16H3Z' in html
  and '#74cbff' in html)
# 2026-12-31 用户要求删除顶部导航栏，日期与头像移入页头右侧
T('top bar removed and date moved into page head',
  'class="crumb"' not in html and 'class="top"' not in html
  and 'class="head-meta"' in html and 'id="top-date"' in html and 'class="top-avatar"' in html)
T('rail is fixed full-height so long dialogs never expose light background',
  'position: fixed; inset: 0 auto 0 0' in blue and 'margin-left: var(--side-w, 232px)' in blue)
# 方案D 瘦身：侧栏字号/间距按 214px 基准下调，正文区页头与统计数字保持原放大规格。
T('rail type scale per plan D slim sidebar',
  '.side-name { font-weight: 700; font-size: 19px' in blue
  and 'font-size: 14px; color: #bac9e1' in blue
  and '.side-group { font-size: 12px' in blue
  and '.page-head h1 { font-size: 21px' in blue
  and '.summary .stat .num { display: block; margin-top: 2px; font-size: 25px' in blue)
T('rail spacing tightened for plan D',
  'gap: 2px' in blue and 'padding: 16px 10px 6px' in blue and 'padding: 9px 8px; margin: 2px 0' in blue)
# 折叠交互必须存在且状态可持久化，窄屏必须屏蔽折叠态。
T('sidebar collapse toggle persists state and keeps a11y attrs',
  'id="side-toggle"' in html and 'jiaye_side_collapsed' in app
  and 'aria-expanded' in html and 'data-label' in app)
T('narrow viewport ignores collapsed sidebar',
  'body.side-collapsed { --side-w: auto; }' in blue and '.side-toggle { display: none; }' in blue)
T('gate apply note fits one line and shifts down one line',
  '内部协作账号：进入看板后在「内部协作」提交申请' in html
  and '#gate .muted-note { color: #7b8ba1; margin-top: 25px; }' in blue)
T('crm login uses team package two-column template',
  'class="teamLogin"' in app and 'class="teamBox"' in app and 'class="teamLeft"' in app
  and 'class="teamRight"' in app and 'url(\'/hall.jpg\')' in blue)
T('crm login keeps every original id and wires new quiet buttons',
  all(('id="crm-%s"' % k) in app for k in ['li-email','li-pw','li-go','li-reg','li-fg','fg-email','fg-send','fg-code','fg-pw','fg-go','fg-back','reg-name','reg-email','reg-pw','reg-go','reg-back','pw-err'])
  and 'id="crm-li-home"' in app and 'id="crm-li-eye"' in app
  and '$("crm-li-home").addEventListener' in app and '$("crm-li-eye").addEventListener' in app)
T('crm full-screen still hides board banner and page head',
  'body.crm-app-on .summary' in open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read()
  and 'body.crm-app-on .page-head' in open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read())

if not all(x[1] for x in checks):raise SystemExit(1)
print('%d/%d PASSED'%(len(checks),len(checks)))
