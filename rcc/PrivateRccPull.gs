/** Container-bound, private pull worker. No public Apps Script endpoint or candidate contact data. */
const RCCQ_RAILWAY_='https://greenwork-live-production.up.railway.app';
const RCCQ_BOOKS_={qa:'1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8',live:'1MWA0_BXIAVxJHiuMEupzTDb8CWrO6g_C0coBGjYbzQE'};
const RCCQ_QA_ID_='RCC-QA-SYNTH';
const RCCQ_UUID_=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const RCCQ_VAC_=/^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63}$/;
const RCCQ_SEQ_=/^[1-9][0-9]{0,18}$/;
const RCCQ_EMPTY_=v=>v===''||v===null;
const RCCQ_KEYS_='created,id,language,op,seq,source,vacancy';

function rccqConfig_(p) {
  const mode=p.getProperty('RCC_PULL_MODE');
  if (mode!=='qa'&&mode!=='live') return null;
  const token=p.getProperty('RCC_PULL_TOKEN');
  if (!/^[a-f0-9]{64}$/.test(token||'')) throw Error('RCC: pull credential is not configured');
  const id=p.getProperty('RCC_PULL_SHEET_ID');
  if (id!==RCCQ_BOOKS_[mode]) throw Error('RCC: unexpected workbook configuration');
  const approved=(key,required)=>{
    const raw=p.getProperty(key);
    if (!raw&&!required) return new Set();
    let ids;
    try{ids=JSON.parse(raw||'[]')}catch(_){throw Error('RCC: invalid vacancy configuration')}
    if(!Array.isArray(ids)||ids.length>250||!ids.length||
      !ids.every(x=>typeof x==='string'&&RCCQ_VAC_.test(x)&&(x===RCCQ_QA_ID_)===(mode==='qa')))
      throw Error('RCC: no correctly scoped civil vacancies configured');
    return new Set(ids);
  };
  return {mode,id,token,allowed:mode==='qa'?new Set([RCCQ_QA_ID_]):approved('RCC_CIVIL_VACANCY_IDS',true),
    retired:mode==='qa'?new Set():approved('RCC_CIVIL_DELETE_ONLY_IDS',false),
    deletion:p.getProperty('RCC_PULL_DELETION_ENABLED')==='1'};
}

function rccqSeqGt_(a,b) { return a.length!==b.length?a.length>b.length:a>b; }
function rccqRequest_(cfg,path,body,receipt) {
  const headers={Authorization:'Bearer '+cfg.token};
  if(receipt) headers['x-rcc-receipt']=receipt;
  const options={method:body?'post':'get',headers,followRedirects:false,muteHttpExceptions:true};
  if(body){options.contentType='application/json';options.payload=JSON.stringify(body);}
  let r;
  try { r=UrlFetchApp.fetch(RCCQ_RAILWAY_+path,options); }
  catch (_) { throw Error('RCC: Railway connection failed'); }
  if(r.getResponseCode()!==200) throw Error('RCC: Railway request status '+r.getResponseCode());
  const raw=r.getContentText();
  if(raw.length>32768) throw Error('RCC: oversized Railway response');
  try{return JSON.parse(raw);}catch(_){throw Error('RCC: invalid Railway response');}
}

function rccqReadBatch_(cfg,r){
  if(!r||!Array.isArray(r.events)||r.events.length>50)throw Error('RCC: invalid event batch');
  if(!r.events.length)return {events:[],receipt:null};
  if(typeof r.receipt!=='string'||!/^[A-Za-z0-9._~+\/=-]{1,2048}$/.test(r.receipt))
    throw Error('RCC: missing or invalid event receipt');
  let prior='0';
  const events=r.events.map(e=>{
    if(!e||Object.keys(e).sort().join(',')!==RCCQ_KEYS_||
       typeof e.seq!=='string'||!RCCQ_SEQ_.test(e.seq)||!rccqSeqGt_(e.seq,prior)||
       typeof e.id!=='string'||!RCCQ_UUID_.test(e.id)||
       typeof e.vacancy!=='string'||!RCCQ_VAC_.test(e.vacancy)||
       !['upsert','delete'].includes(e.op)||e.source!=='Telegram'||
       !['uk','pl','ru','en','de','es','pt'].includes(e.language)||
       typeof e.created!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(e.created)||
       !Number.isFinite(Date.parse(e.created)))
      throw Error('RCC: invalid or unexpected event fields');
    if(e.op==='upsert'&&!cfg.allowed.has(e.vacancy))throw Error('RCC: vacancy outside the approved civilian scope');
    if(e.op==='delete'&&(!cfg.deletion||(!cfg.allowed.has(e.vacancy)&&!cfg.retired.has(e.vacancy))))
      throw Error('RCC: deletion gate or historic vacancy scope not satisfied');
    prior=e.seq;
    return e;
  });
  return {events,receipt:r.receipt};
}

function rccqFindInTab_(sheet,id,width){
  const n=sheet.getLastRow()-1;
  if(n<=0)return [];
  const vals=sheet.getRange(2,1,n,1).getValues();
  return vals.flatMap((r,i)=>r[0]===id?[{row:i+2,range:sheet.getRange(i+2,1,1,width)}]:[]);
}
function rccqCheckOwned_(c,event){
  const found=rccqFindInTab_(c,event.id,6);
  if(found.length>1)throw Error('RCC: existing duplicate Candidates ID requires review');
  if(!found.length)return null;
  const x=found[0], row=x.range.getValues()[0];
  if(row[1]!=='EWU-'+event.id.slice(0,8)||row[3]!==event.vacancy||row[4]!=='Telegram')
    throw Error('RCC: existing candidate ID is not a matching RCC row');
  return x;
}

function rccqProtectClear_(sheet,x){
  if(x.range.getFormulas()[0].some(Boolean))throw Error('RCC: refusing to clear formulas');
  const extra=sheet.getLastColumn()-6;
  if(extra<=0)return;
  const right=sheet.getRange(x.row,7,1,extra), cells=right.getValues()[0], formulas=right.getFormulas()[0];
  if(cells.some((v,i)=>!formulas[i]&&!RCCQ_EMPTY_(v)))
    throw Error('RCC: an extended candidate or pipeline row requires manual privacy review');
}
function rccqMayDelete_(book,c,p,event){
  const owned=rccqCheckOwned_(c,event), events=rccqFindInTab_(p,event.id,6);
  if(!owned&&events.length)throw Error('RCC: orphan pipeline data requires manual privacy review');
  const linked=book.getSheets().filter(x=>x.getName()!=='Candidates'&&x.getName()!=='Pipeline');
  for(const sheet of linked)for(const term of [event.id,'EWU-'+event.id.slice(0,8)]){
    if(sheet.createTextFinder(term).matchFormulaText(false).findNext())
      throw Error('RCC: linked data in another tab requires manual privacy review');
  }
  if(owned)rccqProtectClear_(c,owned);
  for(const x of events)rccqProtectClear_(p,x);
  return {owned,events};
}
function rccqInsert_(c,p,event) {
  const owned=rccqCheckOwned_(c,event), ps=rccqFindInTab_(p,event.id,6);
  if(!owned&&ps.length)throw Error('RCC: orphan pipeline data requires manual review');
  if(!owned){
    const limit=Math.min(c.getMaxRows(),1000);
    if(limit<2)throw Error('RCC: Candidates has no prepared rows');
    const values=c.getRange(2,1,limit-1,6).getValues(), statuses=c.getRange(2,7,limit-1,1).getFormulas();
    const i=values.findIndex((a,k)=>a.every(RCCQ_EMPTY_)&&statuses[k][0]);
    if(i<0)throw Error('RCC: no safe formula-backed Candidates row');
    const range=c.getRange(i+2,1,1,6);
    if(range.getFormulas()[0].some(Boolean)||!range.getValues()[0].every(RCCQ_EMPTY_))
      throw Error('RCC: reserved row changed before insert');
    range.setValues([[event.id,'EWU-'+event.id.slice(0,8),new Date(event.created),event.vacancy,event.source,event.language]]);
  }
  if(!ps.length)p.appendRow([event.id,'Нова заявка',new Date(event.created),'EWU Bot','Telegram']);
}

/** Install only on the correct owner-bound workbook, after staged QA. Reports aggregate counts. */
function syncPrivateRccQueue(){
  const cfg=rccqConfig_(PropertiesService.getScriptProperties());
  if(!cfg)return {status:'disabled',count:0};
  const book=SpreadsheetApp.getActiveSpreadsheet();
  if(!book||book.getId()!==cfg.id)throw Error('RCC: wrong bound workbook context');
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))return {status:'busy',count:0};
  try{
    const batch=rccqReadBatch_(cfg,rccqRequest_(cfg,'/api/rcc/events'));
    if(!batch.events.length)return {status:'idle',count:0};
    const c=book.getSheetByName('Candidates'), p=book.getSheetByName('Pipeline');
    if(!c||!p)throw Error('RCC: required workbook tabs missing');
    const finalById=new Map();
    for(const ev of batch.events){
      const previous=finalById.get(ev.id);
      if(previous&&(previous.vacancy!==ev.vacancy||(previous.op==='delete'&&ev.op==='upsert')))
        throw Error('RCC: inconsistent repeated application in ordered batch');
      finalById.set(ev.id,ev);
    }
    const plan=[...finalById.values()];
    // Check linked deletion targets before mutating any row in this batch.
    for(const e of plan){if(e.op==='delete')rccqMayDelete_(book,c,p,e);else rccqCheckOwned_(c,e);}
    for(const event of plan){
      if(event.op==='upsert')rccqInsert_(c,p,event);
      else {
        const d=rccqMayDelete_(book,c,p,event);
        // Keep ownership evidence until all matching Pipeline cells were cleared.
        for(const x of d.events)x.range.clearContent();
        if(d.owned)d.owned.range.clearContent();
      }
    }
    SpreadsheetApp.flush();
    for(const ev of plan){
      const cp=rccqCheckOwned_(c,ev), pp=rccqFindInTab_(p,ev.id,6);
      if((ev.op==='upsert'&&(!cp||!pp.length))||(ev.op==='delete'&&(cp||pp.length)))
        throw Error('RCC: workbook readback failed before acknowledgement');
    }
    const through=batch.events[batch.events.length-1].seq;
    const ack=rccqRequest_(cfg,'/api/rcc/ack',{through},batch.receipt);
    if(!ack||ack.ack!==through)throw Error('RCC: Railway acknowledgement not confirmed');
    return {status:'acknowledged',count:batch.events.length};
  }finally{lock.releaseLock();}
}
