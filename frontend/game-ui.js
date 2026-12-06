/* One live world. Skins render this view model and send commands back here. */
(() => {
  'use strict';
  const listeners = new Set();
  const emptyModel = {ready:false,busy:false,paused:false,speed:1,day:0,dateLabel:'—',regions:[],agents:[],metrics:[],pendingCount:0,lastEvent:'',statusText:'正在连接'};
  const metricKeys = ['treasury_available','industrial_output','employment_rate','treasury_balance','treasury_locked','gdp','agricultural_output','tax_rate','price_index','food_shortage','avg_satisfaction'];
  const moneyKeys = ['available_money','available_production_goods','available_survival_goods'];
  const stateNames = {decree:'拟定政令',reports:'财政月报',docket:'政令案卷',events:'政务动态',org:'机构通讯录',region:'地方态势',agent:'机构档案',help:'操作手册'};
  const history = [];
  const numberFormat = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const number = n => typeof n === 'number' && Number.isFinite(n) ? numberFormat.format(n) : '—';
  const valueOf = (key,n) => (key === 'tax_rate' || key === 'employment_rate') && Number.isFinite(n) ? number(n*100)+'%' : number(n);
  const esc = x => String(x ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const list = x => Array.isArray(x) ? x : [];
  const zh = (x, fallback) => window.GameText.label(x,fallback);
  const narrative = x => window.GameText.narrative(x);
  const dayLabel = n => '第 '+number(n)+' 日';
  const dateLabel = date => (date || '').replace(/^(\d+)-(\d+)-(\d+)$/,(_,y,m,d)=>y+'年'+Number(m)+'月'+Number(d)+'日');
  const digestTools = {label: key => key === 'food_shortage' ? '生活物资短缺' : zh(key,'政务记录'), narrative,
    reportLink: month => action('reports',month,'查看本期月报')};
  const subscribers = () => { for (const fn of listeners) fn(model); };
  const retiredSessions = new Set(), retiredHosts = new Set();
  let raw, stateSignature='', model=emptyModel, pollRevision=0, latestRead=0, busy=false, queue=Promise.resolve(), route=null, origin=null;
  let agentView=null, agentKey='', agentRequest=0, pendingScreen=null, modulesReady=false;
  let dialog, body, heading, dock, back, msg, lastHTML='';
  function acceptState(previous, next, retired, retiredHosts) {
    if (typeof next?.session_id !== "string" || !next.session_id || !Number.isInteger(next?.snapshot?.tick)) return false;
    if (retired?.has(next.session_id) || (next.host_id && retiredHosts?.has(next.host_id))) return false;
    if (previous?.host_id && !next.host_id) return false;
    const sameSession = previous?.session_id === next.session_id;
    const sameHost = Boolean(previous?.host_id && next.host_id && previous.host_id === next.host_id);
    if ((sameHost || sameSession) && previous?.state_sequence != null && next.state_sequence != null && next.state_sequence < previous.state_sequence) return false;
    if (sameSession) {
      const prevRev = previous.snapshot?.revision, nextRev = next.snapshot.revision;
      if (next.snapshot.tick < previous.snapshot.tick || (prevRev != null && nextRev != null && nextRev < prevRev)) return false;
    }
    if (!sameSession && previous?.session_id) retired?.add(previous.session_id);
    if (!sameHost && previous?.host_id && next.host_id) retiredHosts?.add(previous.host_id);
    return true;
  }
  function publish(payload) {
    if (!Array.isArray(payload?.snapshot?.regions) || !acceptState(raw,payload,retiredSessions,retiredHosts)) return false;
    const snapshot = payload.snapshot;
    const nextSignature=JSON.stringify(payload);
    if(nextSignature===stateSignature && model.statusText!=='连接中断，正在重试')return true;
    stateSignature=nextSignature;
    if (raw && raw.session_id !== payload.session_id) {
      if (document.querySelector('dialog.rep-dlg[open]')) window.GameReports?.close();
      if (route) close();
      clearAgent(); history.length=0;
    }
    raw = payload;
    window.GameText.register(snapshot);
    const events=list(raw.events);
    model={ready:true,busy,sessionId:raw.session_id,paused:snapshot.paused,speed:raw.speed,day:snapshot.tick,dateLabel:dateLabel(snapshot.date),
      agencyReports:Array.isArray(raw.agency_reports)?raw.agency_reports:null,
      nationalBriefing:{available:!!raw.national_briefing,news:list(raw.national_briefing?.news),
        action_items:raw.national_briefing?.decision_runtime_available?list(raw.national_briefing.action_items):[],
        queued_cases:list(raw.event_orders).filter(o=>o.status==='queued').map(o=>o.case_id),
        receipts:list(raw.event_orders).filter(o=>o.status!=='queued')}, regionalOffices:raw.regional_offices ?? {},
      regions:snapshot.regions,agents:snapshot.agents_status.map(a=>({id:a.id,name:a.name,group:zh(a.system_group),active:a.active,stateLabel:a.active?zh(a.state):'未启用'})),
      metrics:metricKeys.map(key=>({key,label:zh(key),value:valueOf(key,snapshot.macro?.[key])})),
      pendingCount:list(raw.decrees).filter(d=>d.status==='draft').length,
      lastEvent:window.CivicDigest.highlight(events,digestTools),statusText:snapshot.paused?'已暂停':'运行中'};
    window.dispatchEvent(new CustomEvent('game-state',{detail:raw}));
    subscribers();
    if (dialog.open && route) render();
    return true;
  }
  async function api(path,body,issuedIn) {
    const options=body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      ...body,session_id:issuedIn,command_id:globalThis.crypto?.randomUUID?.() || 'ui-'+Date.now()+'-'+Math.random().toString(36).slice(2)
    })}:{};
    const response=await fetch(path,{...options,cache:'no-store'});
    if (!response.ok) {
      const detail=await response.json().catch(()=>null);
      throw Error(detail?.error || '暂时无法读取或执行此项操作');
    }
    return response.json();
  }
  async function refresh() {
    if (busy) return;
    const id=++pollRevision, hostAtStart=raw?.host_id;
    try {
      const result=await api('/api/state');
      if (raw?.host_id && raw.host_id!==hostAtStart && result?.host_id!==raw.host_id) return;
      if (id>=latestRead) {latestRead=id; publish(result);}
    }
    catch { if (id>=latestRead) {model={...model,statusText:'连接中断，正在重试'};subscribers();} }
  }
  function command(run) {
    const issuedIn = raw?.session_id;
    queue = queue.then(async () => {
      if (!issuedIn || raw?.session_id !== issuedIn) {
        return;
      }
      busy = true;
      latestRead = ++pollRevision;
      model = { ...model, busy };
      subscribers();
      try {
        const state = await run(issuedIn);
        if (state) publish(state);
      } catch {
        tell('操作未完成，请重试。');
      } finally {
        busy = false;
        model = { ...model, busy };
        subscribers();
        refresh();
      }
    });
    return queue;
  }
  function togglePause() { return command(issuedIn=>api('/api/pause',{paused:!raw.snapshot.paused},issuedIn)); }
  async function decideEvent(caseId, choiceId, sessionId) {
    if (!sessionId || sessionId!==raw?.session_id) throw Error('对局已更换，请重新选择事件');
    const receipt=await api('/api/national-events/decide',{case_id:caseId,choice_id:choiceId},sessionId);
    if (receipt.session_id!==raw?.session_id) throw Error('对局已更换');
    await refresh();
    return receipt;
  }
  async function resolveEvent(eventId, sessionId) {
    if (!sessionId || sessionId!==raw?.session_id) throw Error('对局已更换，请重新选择事件');
    const receipt=await api('/api/national-events/resolve',{event_id:eventId},sessionId);
    if (receipt.session_id!==raw?.session_id) throw Error('对局已更换');
    await refresh();
    return receipt;
  }
  function setSpeed(n) { if(Number.isInteger(n)&&n>=1&&n<=5) return command(issuedIn=>n===raw.speed?null:api('/api/speed',{speed:n},issuedIn)); }
  let messageTimer;
  function tell(text){
    msg.textContent=text;
    clearTimeout(messageTimer);
    messageTimer=setTimeout(()=>{msg.textContent='';},4500);
  }
  const action = (kind,id,text) => '<button type="button" data-gd-to="'+esc(kind)+'" data-gd-id="'+esc(id)+'">'+esc(text)+'</button>';
  const note = text => '<p class="gd-note">'+esc(text)+'</p>';
  function kpis(pairs){return '<dl class="gd-kpis">'+pairs.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';}
  function officeButtons(id){
    const offices=list(raw.regional_offices?.[id]).filter(a=>model.agents.some(x=>x.id===a));
    return offices.length?'<div class="gd-buttons">'+offices.map(k=>action('agent',k,zh(k))).join('')+'</div>':note('尚无登记机构。');
  }
  function regionScreen(id) {
    const r=model.regions.find(x=>x.id===id);
    if (!r) return '<div class="gd-buttons">'+model.regions.map(x=>action('region',x.id,x.name)).join('')+'</div>';
    if (location.pathname.startsWith('/atlas/')) {
      heading.textContent=r.name+' · 属地机构';
      return officeButtons(id);
    }
    if (location.pathname.startsWith('/studio/')) {
      heading.textContent=r.name+' · 民生供应';
      const query=new URLSearchParams({topic:'satisfaction',region:r.id,from:'regions'});
      return kpis([['生活物资库存',number(r.inventory?.survival_goods)],['生活物资缺口',number(r.food_shortage)]])
        +'<p><a class="gd-atlas-link" href="/atlas/?'+esc(query.toString())+'">地图</a></p>';
    }
    heading.textContent=r.name;
    return kpis([['人口',number(r.population)],['满意度',number(r.satisfaction)],['生产物资',number(r.inventory?.production_goods)],['生活物资',number(r.inventory?.survival_goods)],['生活物资缺口',number(r.food_shortage)]])
      +'<h3>属地机构</h3>'+officeButtons(id);
  }
  function linksFor(actor) {
    return list(raw.snapshot.message_links).filter(x=>!actor || x.from===actor||x.to===actor);
  }
  function relations(links){
    if (!links.length) return note('尚未发生机构间往来。');
    return window.InstitutionLinks.renderGroups(links,{escape:esc,label:id=>zh(id,'相关方'),narrative,action});
  }
  function clearAgent(){agentKey='';agentView=null;agentRequest++;}
  async function getAgent(id) {
    const sid=raw.session_id, tick=raw.snapshot.tick, revision=raw.snapshot.revision ?? tick;
    const key=sid+'/'+id+'/'+tick+'/'+revision;
    if (agentKey===key)return;
    agentKey=key;const request=++agentRequest;
    try {
      const value=await api('/api/agents/'+encodeURIComponent(id));
      if(request!==agentRequest || route?.kind!=='agent' || route.id!==id || raw.session_id!==sid || value.session_id!==sid)return;
      agentView=value;
      agentKey=sid+'/'+id+'/'+(value.tick ?? tick)+'/'+(value.revision ?? revision);
      render(false);
    }catch{
      if(request===agentRequest){agentView={unavailable:true};agentKey='';render(false);}
    }
  }
  const sub=(key,title,html,open=false)=>'<details data-gd-key="'+esc(key)+'"'+(open?' open':'')+'><summary>'+esc(title)+'</summary>'+html+'</details>';
  const fieldsForLedger=['ledger_id','approval_ledger_id','proposal_id','plan_id','reservation_id','decree_id'];
  function ledgerRow(r,all){
    const refs=fieldsForLedger.filter(k=>typeof r[k]==='string'&&r[k]);
    const related=all.filter(x=>x!==r && refs.some(k=>r[k] && (x[k]===r[k] || (k==='ledger_id'&&x.approval_ledger_id===r[k]) || (k==='approval_ledger_id'&&x.ledger_id===r[k])))).reverse().slice(0,8);
    const changes=Object.entries(r.resource_delta||{}).flatMap(([a,resources])=>Object.entries(resources).filter(([,v])=>Number.isFinite(v)).map(([k,v])=>[zh(a)+' · '+zh(k),(v>0?'+':'')+number(v)]));
    return sub(r.ledger_id||String(r.tick),dayLabel(r.tick)+'　'+(narrative(r.summary)||zh(r.type)), kpis([['经办方',zh(r.actor)],...refs.map(k=>[zh(k),zh(r[k])]),...changes])+(related.length?'<h4>关联账目</h4><ul>'+related.map(x=>'<li>'+esc(zh(x.ledger_id)+' · '+narrative(x.summary))+'</li>').join('')+'</ul>':''));
  }
  function agentScreen(id,refreshView){
    const a=model.agents.find(x=>x.id===id);
    if (!a) {
      heading.textContent=zh(id,'往来记录');
      let intro;
      if(id==='national_treasury'){
        intro=kpis(['treasury_balance','treasury_available','treasury_locked'].map(k=>[zh(k),number(raw.snapshot.macro[k])]))+action('agent','ministry_finance','查看财政部账目');
      }else if(id==='admin_commercial_pool'){
        intro=note('这个账户归集行政商业区的资金与物资。')+action('region','admin_commercial','查看行政商业区');
      }else{
        intro=note(id==='player_leader'?'你以最高领导人的身份发布政令。':'当前仅可查阅该方的往来记录。');
      }
      return intro+'<h3>最近机构往来</h3>'+relations(linksFor(id));
    }
    heading.textContent=a.name;
    if(refreshView) getAgent(id);
    const start=note(a.group+' · '+a.stateLabel)+'<button type="button" data-gd-wake="'+esc(a.id)+'">'+(a.active?'重新评估当前任务':'激活并评估任务')+'</button>';
    if(!agentView)return start+note('正在调取机构档案…');
    if(agentView.unavailable)return start+note('暂时无法读取机构档案。');
    const visible=agentView.visible_state,ledger=list(agentView.confirmed_deltas),logs=list(agentView.execution_results);
    const accounts=Object.entries(visible.accounts||{}).map(([k,v])=>'<h4>'+esc(zh(k))+'</h4>'+kpis(moneyKeys.map(x=>[zh(x),number(v[x])]))).join('');
    const plans=list(visible.active_plans).map(p=>sub(p.plan_id,zh(p.plan_id)+' · '+zh(p.target_facility),
      kpis([['状态',zh(p.status)],['预算总额',number(p.budget_total)],['预算余额',number(p.budget_remaining)],
        ['完成进度',number(p.progress_pct)+'%'],['项目工期',number(p.total_ticks)+' 日'],['剩余工期',number(p.remaining_ticks)+' 日'],
        ...fieldsForLedger.filter(k=>k!=='plan_id'&&p[k]).map(k=>[zh(k),zh(p[k])])]))).join('');
    const decrees=list(visible.active_decrees).map(d=>sub(d.id,zh(d.id)+'　'+d.raw_text,decreeTerms(d))).join('');
    return start+note('可见范围 · '+zh(agentView.clearance)+'　｜　'+dateLabel(agentView.date))+
      sub('decisions','主体决策与回执',historyHtml(agentView.decision_history))+
      sub('accounts','账户与余额',accounts||note('无可见账户。'),true)+
      sub('macro','可见国家指标',kpis(Object.entries(visible.macro||{}).map(([k,v])=>[zh(k),valueOf(k,v)])))+
      sub('regions','可见地区','<div class="gd-buttons">'+Object.keys(visible.regions||{}).map(r=>action('region',r,zh(r))).join('')+'</div>')+
      sub('plans','生效政令与项目',decrees+plans||note('暂无生效政令或项目。'))+
      sub('ledger','已记账变动（'+ledger.length+'）',ledger.length?window.CivicDigest.ledger(ledger.slice().reverse(),r=>ledgerRow(r,ledger)):note('尚无可见账目。'))+
      sub('results','最近执行反馈',logs.length?'<ul>'+logs.slice(-12).reverse().map(r=>'<li>'+esc(dayLabel(r.tick)+' · '+zh(r.status)+'　'+narrative(r.summary||r.reason))+'</li>').join('')+'</ul>':note('暂无执行反馈。'))+
      sub('links','最近机构往来',relations(linksFor(id)));
  }
  function historyHtml(decisions) {
    const srcMap = { jev: 'Jev 研判', local_rules: '本地策略', lua_rules: '制度校验' };
    const stMap = { committed: '已提交', queued: '已排队', blocked: '已阻止', rejected: '已拒绝', failed: '已失败', timeout: '已超时' };
    const rows = list(decisions).slice(-12).reverse();
    if (!rows.length) return note('暂无决策记录');
    return rows.map((d) => {
      const reqId = d && d.request_id != null ? String(d.request_id) : '';
      const src = srcMap[d && d.decision_source] || '来源未记录';
      const st = stMap[d && d.status] || '—';
      const day = d && d.tick != null ? esc(String(d.tick)) : '—';
      const proof = d.execution_reason ? '<p>办理回执：' + esc(narrative(d.execution_reason)) + '</p>' : '';
      const problem = d.error ? '<p>未能办理：' + esc(narrative(d.error)) + '</p>' : '';
      const namedModel = d.decision_source === 'jev' && d.model ? ' · ' + esc(d.model) : '';
      const body = `<p>所选事项：${esc(d.label ? narrative(d.label) : zh(d.candidate_id, '尚未选定'))}</p>
        ${d.reason ? '<p>' + esc(narrative(d.reason)) + '</p>' : ''}${proof}${problem}
        <p data-request-id="${esc(reqId)}">${esc(window.GameText.reference(reqId))}${namedModel}</p>`;
      return sub('decision-' + reqId, `${zh(d.agent_id,'未登记主体')} · ${src} · ${st} · 第${day}日`, body);
    }).join('');
  }
  function runtimeHtml(runtime) {
    const r = runtime || {};
    const wMap = { ready: '就绪', starting: '启动中', error: '错误', closed: '已关闭', not_started: '未启动' };
    const mode = ({local:'本地策略',jev:'Jev'})[r.mode] || '—';
    const worker = wMap[r.worker_status] || '—';
    const inf = r.in_flight != null ? esc(String(r.in_flight)) : '—';
    const pen = r.pending != null ? esc(String(r.pending)) : '—';
    const que = r.queued != null ? esc(String(r.queued)) : '—';
    const err = r.last_error != null && r.last_error !== '' ? esc(narrative(r.last_error)) : '—';
    const summary = `<p>模式：${mode}｜工作进程：${worker}｜进行中：${inf}｜待处理：${pen}｜排队中：${que}</p><p>最近错误：${err}</p>`;
    return summary + historyHtml(r.recent_decisions);
  }
  function eventsScreen(){
    return sub('decision-runtime','主体决策与运行记录',runtimeHtml(raw.decision_runtime))+window.CivicDigest.events(raw.events,digestTools);
  }
  function decreeTerms(d){
    const terms=d.interpretation||d;
    const goals=list(terms.goals).map(x=>zh(x)).join('、');
    const constraints=list(terms.hard_constraints).map(c=>c.type==='forbid_action'?zh(c.type)+' · '+zh(c.action_type):zh(c.type)+' '+(c.type==='max_tax_rate'?valueOf('tax_rate',c.limit):number(c.limit))).join('；');
    const priority=Object.entries(terms.soft_priorities||{}).map(([k,v])=>zh(k)+' '+number(v)).join('、');
    const scope=[...list(d.scope?.regions),...list(d.scope?.agents)].map(x=>zh(x)).join('、');
    return kpis([['版本',number(d.version)],...(d.effective_tick!=null?[['生效',dayLabel(d.effective_tick)]]:[]),
      ...(d.expiry_tick!=null?[['期满',dayLabel(d.expiry_tick)]]:[]),...(goals?[['目标',goals]]:[]),...(constraints?[['硬约束',constraints]]:[]),
      ...(priority?[['优先事项',priority]]:[]),...(scope?[['适用范围',scope]]:[])]);
  }
  function docketScreen(){
    const ds=list(raw.decrees).slice().reverse(),waiting=list(raw.snapshot.agents_status).filter(a=>a.active&&a.state==='WAITING_APPROVAL');
    return (ds.length?ds.map(d=>sub(d.id,zh(d.id)+' · '+zh(d.status),'<p>'+esc(d.raw_text)+'</p>'+decreeTerms(d)+(d.status==='draft'?action('decree',d.id,'核对这份草案'):''))).join(''):note('案卷中尚无政令。'))+
      (waiting.length?'<h3>正在等候审批</h3><div class="gd-buttons">'+waiting.map(a=>action('agent',a.id,a.name)).join('')+'</div>':'')+
      '<div class="gd-buttons">'+action('decree','','拟定新政令')+'</div>';
  }
  function helpScreen(){
    const keys=kpis([['空格','暂停或继续'],['＋ / －','提高或降低速度'],['退出键','返回上一层']]);
    const intro=note('下拉中央屏旁的挂绳切换远近。点地区可读当前专题，选「地图」可比较两区或查属地机构。拟令后核对目标和限制再签发。暂停时签发的政令在恢复运行后生效，每 30 个游戏日结算一次。');
    const reset=route.confirmReset
      ? note('重新开局会清除当前对局的政令、账目和日期，所有已打开的视图会一起返回开局。')+'<div class="gd-buttons"><button type="button" data-gd-reset="cancel">保留当前对局</button><button type="button" data-gd-reset="confirm">确认重新开局</button></div>'
      : '<button type="button" data-gd-reset="ask">重新开局</button>';
    return keys+intro+'<h3>对局设置</h3>'+reset;
  }
  function render(refreshView=true) {
    if(!route)return;
    heading.textContent=stateNames[route.kind];
    back.hidden=!history.length;dock.hidden=route.kind!=='decree';body.hidden=!dock.hidden;
    if(route.kind==='decree')return;
    let html;
    if(!raw)html=note('正在连接游戏…');
    else switch(route.kind){
      case 'region':html=regionScreen(route.id);break;
      case 'agent':html=agentScreen(route.id,refreshView);break;
      case 'events':html=eventsScreen();break;
      case 'docket':html=docketScreen();break;
      case 'help':html=helpScreen();break;
    }
    if(html===lastHTML)return;
    const sameBody=lastHTML!=='', opened=new Map([...body.querySelectorAll('details[data-gd-key]')].map(el=>[el.dataset.gdKey,el.open]));
    const focused=document.activeElement;
    const buttons=sameBody && body.contains(focused) ? [focused.dataset.gdTo,focused.dataset.gdId,focused.closest('details')?.dataset.gdKey,focused.tagName] : null;
    body.innerHTML=html;lastHTML=html;
    if(sameBody)for(const el of body.querySelectorAll('details[data-gd-key]'))if(opened.has(el.dataset.gdKey))el.open=opened.get(el.dataset.gdKey);
    if(buttons){const el=buttons[0]?[...body.querySelectorAll('[data-gd-to]')].find(k=>k.dataset.gdTo===buttons[0]&&k.dataset.gdId===buttons[1]):buttons[3]==='SUMMARY'?[...body.querySelectorAll('details')].find(k=>k.dataset.gdKey===buttons[2])?.querySelector('summary'):null;el?.focus({preventScroll:true});}
  }
  function show(kind,id,fromBack=false) {
    if(!stateNames[kind])return;
    if(kind==='org') {
      const source=location.pathname.split('/')[1];
      const from=['studio','atlas','room'].includes(source)?source:'studio';
      const current=new URLSearchParams(location.search), dest=new URLSearchParams({from});
      for (const k of ['region','topic']) if(current.has(k))dest.set(k,current.get(k));
      if(from==='atlas' && current.get('from')==='regions')dest.set('origin','regions');
      if(from==='studio' && document.getElementById('duty-room')?.dataset.channel==='regions')dest.set('channel','regions');
      location.assign('/institutions/?'+dest);
      return;
    }
    if(!modulesReady){pendingScreen={kind,id};return;}
    if(kind==='decree' && window.StudioDecree) {
      if(dialog.open) close();
      window.StudioDecree.open(document.activeElement,id);
      return;
    }
    if(kind==='reports') {
      window.GameReports.open(id,document.activeElement);return;
    }
    if(!dialog.open){origin=document.activeElement;history.length=0;dialog.showModal();}
    else if(!fromBack&&route&&(route.kind!==kind||route.id!==id))history.push(route);
    clearAgent();route={kind,id,page:0};lastHTML='';render();
    if(kind==='decree') window.GameDecrees?.select(id);
    dialog.querySelector('.gd-scroll').scrollTop=0;
    heading.focus({preventScroll:true});
  }
  function goBack(){
    if(history.length){const to=history.pop();show(to.kind,to.id,true);}else close();
  }
  function close(){
    if(document.querySelector('dialog.rep-dlg[open]')) {window.GameReports?.close();return;}
    if(!dialog?.open)return;
    dialog.close();route=null;clearAgent();history.length=0;
    if(origin?.isConnected)origin.focus({preventScroll:true});origin=null;
  }
  function loadScript(path){return new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=path;script.onload=resolve;script.onerror=reject;document.head.append(script);});}
  function mount(){
    document.documentElement.dataset.gameSkin=location.pathname.split('/')[1];
    const style=document.createElement('link');style.rel='stylesheet';style.href='/game-details.css';
    const visuals=document.createElement('link');visuals.rel='stylesheet';visuals.href='/civic-visuals.css';
    const terminal=document.createElement('link');terminal.rel='stylesheet';terminal.href='/crt-panels.css';
    document.head.append(style,visuals,terminal);
    dialog=document.createElement('dialog');dialog.className='game-details';dialog.setAttribute('aria-labelledby','gd-title');
    dialog.innerHTML='<header class="gd-head"><button type="button" class="gd-back" aria-label="返回上一层">返回</button><h2 id="gd-title" tabindex="-1"></h2><button type="button" class="gd-close">关闭</button></header><div class="gd-scroll"><div class="gd-content"></div><div id="decreeDock" hidden></div></div>';
    document.body.append(dialog);body=dialog.querySelector('.gd-content');dock=dialog.querySelector('#decreeDock');heading=dialog.querySelector('h2');back=dialog.querySelector('.gd-back');
    msg=document.createElement('div');msg.className='gd-feedback';msg.setAttribute('role','status');document.body.append(msg);
    dialog.addEventListener('click',e=>{
      const el=e.target.closest('button');
      if(!el)return;
      if(el===back)goBack();
      else if(el.classList.contains('gd-close'))close();
      else if(el.dataset.gdWake && route?.kind==='agent' && route.id===el.dataset.gdWake){
        if(busy)return;
        el.disabled=true;const id=el.dataset.gdWake;
        command(issuedIn=>api('/api/agents/'+encodeURIComponent(id)+'/wake',{},issuedIn)).finally(()=>{
          if(el.isConnected)el.disabled=false;
          if(route?.kind==='agent'&&route.id===id){agentKey='';render();}
        });
      }
      else if(el.dataset.gdTo)show(el.dataset.gdTo,el.dataset.gdId);
      else if(el.dataset.gdPage){
        route.page+=Number(el.dataset.gdPage);render();dialog.querySelector('.gd-scroll').scrollTop=0;heading.focus();
      }else if(el.dataset.gdReset && route?.kind==='help'){
        if(el.dataset.gdReset==='confirm' && route.confirmReset){
          el.disabled=true;
          command(issuedIn=>api('/api/reset',{},issuedIn)).finally(()=>{if(el.isConnected)el.disabled=false;});
        }else{
          route.confirmReset=el.dataset.gdReset==='ask';render();
          body.querySelector(route.confirmReset?'[data-gd-reset="cancel"]':'[data-gd-reset="ask"]')?.focus();
        }
      }
    });
    dialog.addEventListener('cancel',e=>{e.preventDefault();goBack();});
    window.addEventListener('game-refresh',()=>{if(modulesReady)refresh();});
    document.addEventListener('keydown',e=>{
      if(e.defaultPrevented||e.repeat||e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey&&e.key!=='+'||document.querySelector('dialog[open]'))return;
      if(e.target.closest('input,textarea,select,[contenteditable],button,a[href],summary,[role="button"]'))return;
      if(e.code==='Space'){e.preventDefault();togglePause();}
      else if(['+','=','-'].includes(e.key)){e.preventDefault();setSpeed(Math.min(5,Math.max(1,model.speed+(e.key==='-'?-1:1))));}
    });
    Promise.all([loadScript('/game-text.js'),loadScript('/decree.js'),loadScript('/report-charts.js'),loadScript('/report-figures.js'),loadScript('/fiscal-review.js'),loadScript('/event-digest.js'),loadScript('/reports.js'),loadScript('/institutions/links.js')]).then(()=>{
      // Place the theme after the legacy modules' base rules.
      document.head.append(style,visuals,terminal);
      modulesReady=true;refresh();setInterval(()=>{if(!document.hidden)refresh();},900);
      window.acceptGameState=publish;
      window.addEventListener('game-state-input',event=>publish(event.detail));
      if(typeof EventSource==='function'){
        const stream=new EventSource('/api/stream');
        stream.addEventListener('state',event=>{try{publish(JSON.parse(event.data));}catch{refresh();}});
        window.addEventListener('beforeunload',()=>stream.close(),{once:true});
      }
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
      if(pendingScreen){const r=pendingScreen;pendingScreen=null;show(r.kind,r.id);}
    }).catch(()=>{model={...model,statusText:'界面组件加载失败，请刷新'};subscribers();});
  }
  window.GameUI={subscribe(fn){listeners.add(fn);fn(model);return()=>listeners.delete(fn);},open:show,close,setSpeed,togglePause,decideEvent,resolveEvent};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
