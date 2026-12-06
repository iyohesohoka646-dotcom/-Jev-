import {randomUUID} from 'node:crypto';
import {RequestError} from './errors.mjs';

const list = value => Array.isArray(value) ? value : [];
const requireValue = (condition, message, status=400) => { if (!condition) throw new RequestError(status, message); };
const proposals = new Map([['application','提交预算申请'],['counter','收到预算协商进展'],['request_arbitration','提请裁决预算案'],['proposal_expired','收到预算申请过期通知']]);
const draftGoals = {
  ministry_industry:['提高工业产出','boost_industrial_output'],
  ministry_agriculture:['保障粮食供应','ensure_food_supply'],
  ministry_finance:['稳定财政','stabilize_finance']
};

export class AgencyReports {
  constructor(game, worker, enqueue, maxCalls=0) {
    this.game=game; this.worker=worker; this.enqueue=enqueue;
    this.maxCalls=maxCalls; this.calls=0;
    this.reset();
  }
  reset() { this.rows=new Map(); this.seen=new Set(); this.last=new Map(); this.busy=0; }
  view() {
    return [...this.rows.values()].map(row=>{
      const receipt=row.receipt;
      if (receipt?.draft_id) return {...row,receipt:{...receipt,draft_status:this.game.decrees.get(receipt.draft_id)?.status || receipt.draft_status}};
      const native=receipt?.case_id && this.game.eventOrders.get(receipt.case_id);
      if (native && native.request_id===receipt.command_id) return {...row,receipt:{...receipt,native_status:native.status}};
      return row;
    });
  }
  name(id) { return this.game.snapshot.agents_status.find(x=>x.id===id)?.name; }
  eligible(actor, topic, key) {
    if (this.seen.has(key) || !this.name(actor)) return false;
    const lane=actor+':'+topic;
    if (this.game.snapshot.tick-(this.last.get(lane) ?? -Infinity)<15) return false;
    if ([...this.rows.values()].some(row=>row.agency_id===actor && row.topic===topic && row.status==='pending')) return false;
    return true;
  }
  async proposal(event) {
    if (!proposals.has(event.type) || !event.proposal_id || !event.id) return;
    const actor=event.type==='proposal_expired' ? event.receiver : event.sender;
    const key=event.proposal_id+':'+event.type, topic=event.type==='proposal_expired'?'预算到期':'预算办理';
    if (!this.eligible(actor,topic,key)) return;
    // The proposal projection is from the reporting institution's A trace, not a leader's ledger.
    const trace=await this.game.kernel.call('get_trace',{proposal_id:event.proposal_id,limit:1},actor);
    const record=list(trace.proposals).find(p=>p.id===event.proposal_id && [p.sender,p.receiver,p.arbiter_id].includes(actor));
    if (!record) return;
    const sender=this.name(record.sender), receiver=this.name(record.receiver);
    if (!sender || !receiver) return;
    const fact=event.type==='proposal_expired'
      ? `${sender}向${receiver}提交的预算申请已过期。`
      : event.type==='application' ? `${sender}已向${receiver}提交预算申请${Number.isFinite(record.payload?.amount)?'，申请金额 '+record.payload.amount:''}。`
      : `${sender}与${receiver}的预算案已有新记录：${proposals.get(event.type)}。`;
    const evidence=[{id:record.id,label:fact,tick:event.tick}];
    const goal=draftGoals[actor], variants=[];
    if (goal && list(this.game.dictionary?.goal_types).includes(goal[1])) {
      variants.push({id:'policy',title:topic+'请示',summary:fact,action:{kind:'draft',label:'转为政令草案',text:goal[0],description:'建议另拟政策目标；原预算案仍按既有审批程序办理。'}});
    }
    variants.push({id:'notice',title:topic+'通报',summary:fact,action:{kind:'notice',label:'收阅',text:''}});
    this.add(actor,topic,key,evidence,variants);
  }
  async regional(news) {
    for (const event of list(news)) {
      const item=this.game.nationalBriefing?.action_items.find(x=>x.case_id===event.incident_id);
      const options=list(item?.choices).filter(c=>c.choice_id && c.label);
      if (!options.length || !event.id || !event.title || !event.incident_id) continue;
      const actor=list(event.affected_regions).flatMap(region=>list(this.game.regionalOffices[region]))[0];
      const key='case:'+event.incident_id, topic='地区请示';
      if (!this.eligible(actor,topic,key) || this.game.eventOrders.has(event.incident_id)) continue;
      const trace=await this.game.kernel.call('get_trace',{event_id:event.id,limit:1},actor);
      const local=list(trace.events).find(row=>row.id===event.id && row.incident_id===event.incident_id);
      if (!local || !local.summary) continue;
      const choices=options.map(c=>({choice_id:c.choice_id,label:c.label}));
      const evidence=[{id:local.id,label:local.summary,tick:local.tick}];
      const variants=choices.map((choice,i)=>({id:'option_'+i,title:local.title || '地区事件请示',summary:local.summary,
        action:{kind:'case',label:choice.label,text:choice.label,case_id:event.incident_id,choice_id:choice.choice_id,choices}}));
      this.add(actor,topic,key,evidence,variants);
    }
  }
  add(actor,topic,key,evidence,variants) {
    this.seen.add(key);
    if (this.rows.size>=48) {
      const completed=[...this.rows.values()].find(row=>row.status!=='pending');
      if (!completed) return;
      this.rows.delete(completed.id);
    }
    const game=this.game, run=game.reports.session_id, id=randomUUID(), name=this.name(actor), v=variants[0];
    const row={id,agency_id:actor,agency_name:name,topic,tick:game.snapshot.tick,title:v.title,summary:v.summary,source:'local_rules',
      evidence,action:v.action,status:'pending',revision:1};
    this.rows.set(id,row); this.last.set(actor+':'+topic,row.tick);
    if (this.calls>=this.maxCalls || this.busy>=2 || this.worker.status!=='ready') return;
    this.calls++; this.busy++;
    const packet={agency_name:name,evidence,action_label:v.action.label,
      variants:variants.map(v=>({id:v.id,title:v.title,summary:v.summary,action_kind:v.action.kind,action_label:v.action.label}))};
    this.worker.report({type:'agency_report',run_id:run,request_id:randomUUID(),timeout_ms:24000,packet})
      .then(response=>this.enqueue(()=>{
        if (game.reports.session_id!==run || this.rows.get(id)!==row || row.status!=='pending') return;
        const variant=variants.find(v=>v.id===response.variant_id);
        if (!variant || response.source!=='openai-next/gemini-4-carbon' || response.run_id!==run ||
            !list(response.evidence_ids).length || !response.evidence_ids.every(ref=>evidence.some(e=>e.id===ref))) return;
        Object.assign(row,{title:variant.title,summary:variant.summary,source:response.source,
          question:typeof response.question==='string'?response.question:'',action:variant.action,revision:row.revision+1});
      })).catch(()=>{}).finally(()=>{if(game.reports.session_id===run) this.busy--;});
  }

  async resolveBasis(ref) {
    if (!ref) return null;
    requireValue(typeof ref==='object' && !Array.isArray(ref), '拟办材料格式无效');
    const allowed={event:['type','event_id'],institution_event:['type','actor_id','event_id'],agency_report:['type','report_id']}[ref.type];
    requireValue(Array.isArray(allowed) && Object.keys(ref).length===allowed.length && allowed.every(k=>typeof ref[k]==='string' && ref[k].length>0 && ref[k].length<=180),'拟办材料只能引用本局的已登记记录');
    if (ref.type==='agency_report') {
      const row=this.rows.get(ref.report_id);
      requireValue(row,'本局未找到该呈报',404);
      return {...ref,title:row.title,summary:row.summary,agency_id:row.agency_id,evidence:structuredClone(row.evidence)};
    }
    const viewer=ref.type==='event'?'player_leader':ref.actor_id;
    if (ref.type==='institution_event') requireValue(this.name(viewer),'机构未登记',404);
    // Team A's viewer-filtered trace includes both the event feed and eligible settlement entries.
    const trace=await this.game.kernel.call('get_trace',{event_id:ref.event_id,limit:1},viewer);
    const row=list(trace.events).find(e=>e.id===ref.event_id);
    requireValue(row,'材料不存在或该主体无权查阅',404);
    if (ref.type==='event') requireValue(this.game.nationalBriefing?.news.some(e=>e.id===row.id),'该事件不在可见地区简报内',404);
    return {...ref,title:row.title || '机构事件记录',summary:row.summary || '已记录机构往来',evidence:[{id:row.id,label:row.title||row.summary||'机构事件记录',tick:row.tick}]};
  }
  async decide(id, data, commandId) {
    const row=this.rows.get(id);
    requireValue(row,'本局未找到该呈报',404);
    requireValue(typeof data.session_id==='string' && typeof data.command_id==='string' &&
      Object.keys(data).every(k=>['session_id','command_id','revision','decision','text','choice_id'].includes(k)),'办理命令格式无效');
    requireValue(row.status==='pending' && row.revision===data.revision,'该呈报已更新或已办理，请核对最新状态',409);
    const choice=data.decision, action=row.action;
    const allowed=action.kind==='notice'?['acknowledge']:['approve','modify','reject'];
    requireValue(allowed.includes(choice),'该呈报不支持此项办理');
    requireValue(data.text===undefined || (choice==='modify'&&action.kind==='draft'),'该操作不接受改拟文字');
    requireValue(data.choice_id===undefined || (choice==='modify'&&action.kind==='case'),'该操作不接受案件选项');
    const receipt={decision:choice,tick:this.game.snapshot.tick,command_id:commandId};
    if (action.kind==='draft' && ['approve','modify'].includes(choice)) {
      const text=choice==='modify'?data.text:action.text;
      requireValue(typeof text==='string' && text.trim() && text.length<=8000,'请填写拟提交的草案文字');
      const preview=await this.game.submit(text);
      const draft=preview.draft, basis=await this.resolveBasis({type:'agency_report',report_id:id});
      this.game.drafts.entry(draft.draft_id).basis=basis;
      const request={type:'interpret_decree',run_id:draft.run_id,request_id:randomUUID(),timeout_ms:4000,
        draft_revision:draft.draft_revision,native:{decree:preview.decree},dictionary:preview.registered_dictionary,basis,office:false};
      let reply;
      try { reply=await this.worker.interpret(request); } catch { reply={status:'error'}; }
      await this.game.drafts.attach(draft.draft_id,draft.run_id,draft.draft_revision,reply);
      Object.assign(receipt,{draft_id:draft.draft_id,draft_status:'draft',text});
    } else if (action.kind==='case' && ['approve','modify'].includes(choice)) {
      const option=choice==='approve'?action.choice_id:data.choice_id;
      requireValue(action.choices.some(c=>c.choice_id===option),'请选择这份请示所列的在办选项');
      const result=await this.game.decideEvent({session_id:data.session_id,command_id:commandId,case_id:action.case_id,choice_id:option},commandId);
      Object.assign(receipt,{case_id:action.case_id,choice_id:option,native_status:result.queued?'queued':'applied'});
    }
    Object.assign(row,{status:{approve:'approved',modify:'modified',reject:'rejected',acknowledge:'acknowledged'}[choice],revision:row.revision+1,receipt});
    return {report:structuredClone(row),receipt};
  }
}
