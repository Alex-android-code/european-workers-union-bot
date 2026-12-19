const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/PrivateRccPull.gs','utf8');
const bookId='1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8';
const liveId='1MWA0_BXIAVxJHiuMEupzTDb8CWrO6g_C0coBGjYbzQE';
const ID='abababcd-1111-2222-3333-aabbccddeeff';
const ID2='bbbaabcd-1111-2222-3333-aabbccddeeff';
const job='RCC-QA-SYNTH';
const token='9'.repeat(64), receipt='batch.35-H';
const ev=(op='upsert',seq='9007199254740993',extra={})=>({seq,op,id:ID,vacancy:job,created:'2026-12-19T00:00:00.000Z',language:'uk',source:'Telegram',...extra});
const line=()=>Array.from({length:10},()=> '');
function harness(over={}){
  const args={mode:'qa',sheetId:bookId,activeId:bookId,deletion:'1',events:[],ack:true,...over};
  const calls=[], mutations=[];
  let locked=false,flushed=false;
  const create=(name,{prepared=false,current}={})=>{
    const vals=current||[line(),line(),line(),line()], forms=vals.map(()=>line());
    if(prepared)for(let i=1;i<forms.length;i++)forms[i][6]='=IF(A2="","",...)';
    return {vals,forms,getName:()=>name,getMaxRows:()=>vals.length,getLastColumn:()=>10,
      getLastRow:()=>vals.length,
      getRange(row,col,rspan,cspan){
        const W=V=>Array.from({length:rspan},(_,i)=>Array.from({length:cspan},(_,j)=>V[row-1+i]?.[col-1+j]??''));
        const put=(matrix,type)=>{
          assert(locked,'writes must be locked');
          for(let i=0;i<rspan;i++)for(let j=0;j<cspan;j++)vals[row-1+i][col-1+j]=matrix[i][j];
          flushed=false;
          mutations.push([name,type,row,col,cspan]);
        };
        return {getValues:()=>W(vals),getFormulas:()=>W(forms),setValues:m=>put(m,'set'),clearContent:()=>put(Array.from({length:rspan},()=>Array(cspan).fill('')),'clear')};
      },
      appendRow(a){
        assert(locked,'appends must be locked');
        vals.push(a.concat(line()));forms.push(line());flushed=false;mutations.push([name,'append']);
      },
      createTextFinder(term){return {matchFormulaText(){return this},findNext(){return vals.some(x=>x.some(v=>typeof v==='string'&&v.includes(term)))?{}:null;}};}
    };
  };
  const cand=create('Candidates',{prepared:true}), pipe=create('Pipeline'), hr=create('HR Control');
  const tabs=[cand,pipe,hr];
  const props={RCC_PULL_MODE:args.mode,RCC_PULL_SHEET_ID:args.sheetId,RCC_PULL_TOKEN:token,RCC_PULL_DELETION_ENABLED:args.deletion,RCC_CIVIL_VACANCY_IDS:args.approved,RCC_CIVIL_DELETE_ONLY_IDS:args.retired};
  const ctx=vm.createContext({
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]})},
    SpreadsheetApp:{getActiveSpreadsheet:()=>({getId:()=>args.activeId,getSheets:()=>tabs,getSheetByName:n=>tabs.find(x=>x.getName()===n)}),flush:()=>{assert(locked);flushed=true;}},
    LockService:{getScriptLock:()=>({tryLock(){if(args.busy)return false;locked=true;return true;},releaseLock(){locked=false;}})},
    UrlFetchApp:{fetch(url,opt){
      assert(locked,'network reads/ack are serialized');
      assert.equal(opt.headers.Authorization,'Bearer '+token);assert.equal(opt.followRedirects,false);
      calls.push({url,opt});
      let response=status=>({getResponseCode:()=>status,getContentText:()=>JSON.stringify(status===200?(opt.method==='get'?{events:args.events,receipt}:{ack:JSON.parse(opt.payload).through}):{})});
      if(opt.method==='get'){assert(url.endsWith('/api/rcc/events'));return response(200);}
      assert(url.endsWith('/api/rcc/ack'));assert(flushed);assert.equal(opt.headers['x-rcc-receipt'],receipt);
      return response(args.ack?200:409);
    }}
  });
  vm.runInContext(source,ctx);
  const run=()=>JSON.parse(JSON.stringify(ctx.syncPrivateRccQueue()));
  const count=(s,id=ID)=>s.vals.filter(row=>row[0]===id).length;
  return {args,calls,mutations,cand,pipe,hr,run,count,isLocked:()=>locked};
}

test('disabled and busy workers neither call Railway nor edit Sheets',()=>{
  let h=harness({mode:''});assert.deepEqual(h.run(),{status:'disabled',count:0});assert(!h.calls.length);
  h=harness({busy:true});assert.deepEqual(h.run(),{status:'busy',count:0});assert(!h.calls.length);
});
test('wrong bound workbook and live QA scope are refused',()=>{
  let h=harness({activeId:liveId,events:[ev()]});assert.throws(h.run,/wrong bound/);assert(!h.calls.length);
  h=harness({mode:'live',sheetId:liveId,activeId:liveId,approved:JSON.stringify([job]),events:[ev()]});assert.throws(h.run,/correctly scoped/);assert(!h.calls.length);
});
test('upsert is idempotent and acknowledges an exact sequence string after flush',()=>{
  const h=harness({events:[ev()]});assert.deepEqual(h.run(),{status:'acknowledged',count:1});
  assert.equal(h.count(h.cand),1);assert.equal(h.count(h.pipe),1);
  assert.equal(JSON.parse(h.calls[1].opt.payload).through,'9007199254740993');
  assert.equal(h.cand.vals[1][1],'EWU-abababcd');assert.equal(h.cand.vals[1][4],'Telegram');
  assert.equal(h.cand.forms[1][6],'=IF(A2="","",...)');
  h.run();assert.equal(h.count(h.cand),1);assert.equal(h.count(h.pipe),1);
});
test('all fields, allowlist and sequence ordering are preflighted before mutation',()=>{
  for(const [events,re] of [
    [[ev(),ev('upsert','9007199254740994',{id:ID2,vacancy:'NOT-APPROVED'})],/outside/],
    [[ev('upsert', '2',{phone:'synthetic forbidden addition'})],/unexpected/],
    [[ev('upsert','5'),ev('upsert','4',{id:ID2})],/unexpected/],
    [[ev('upsert','001')],/unexpected/]
  ]){
    const h=harness({events});assert.throws(h.run,re);assert(!h.mutations.length);assert.equal(h.calls.length,1);assert(!h.isLocked());
  }
});
test('delete requires explicit gate and clears only own candidate and matching pipeline inputs, preserving formula and neighboring ID',()=>{
  const h=harness({events:[ev(),ev('upsert','9007199254740994',{id:ID2})]});h.run();
  h.args.events=[ev('delete','9007199254740995')];h.run();h.run();
  assert.equal(h.count(h.cand),0);assert.equal(h.count(h.pipe),0);
  assert.equal(h.count(h.cand,ID2),1);assert.equal(h.count(h.pipe,ID2),1);
  assert.equal(h.cand.forms[1][6],'=IF(A2="","",...)');
  assert(h.mutations.filter(m=>m[1]==='clear').every(m=>m[3]===1&&m[4]===6));
  const no=harness({deletion:'0',events:[ev('delete')]});assert.throws(no.run,/deletion gate/);assert.equal(no.calls.length,1);
});
test('deletion blocks rather than claiming completion when HR tab or right-hand notes contain related data',()=>{
  const h=harness({events:[ev()]});h.run();
  h.args.events=[ev('delete','9007199254740994')];
  h.hr.vals[2][4]='review pending for '+ID;
  assert.throws(h.run,/linked data/);assert.equal(h.count(h.cand),1);assert.equal(h.count(h.pipe),1);
  h.hr.vals[2][4]='';h.cand.vals[1][7]='test note';
  assert.throws(h.run,/extended candidate/);assert.equal(h.count(h.cand),1);
  assert.equal(h.calls.length,4,'blocked runs make GET only and no ACK');
});
test('failed ack can replay safely; upsert/delete in same batch never creates intermediate row',()=>{
  const h=harness({events:[ev()],ack:false});
  assert.throws(h.run,/409/);assert.equal(h.count(h.cand),1);assert(!h.isLocked());
  h.args.ack=true;h.run();assert.equal(h.count(h.cand),1);assert.equal(h.count(h.pipe),1);
  const both=harness({events:[ev(),ev('delete','9007199254740994')]});
  both.run();assert.equal(both.count(both.cand),0);assert.equal(both.mutations.length,0);
});
test('replays after a partially written upsert repair the missing pipeline event; a full sheet does not overwrite',()=>{
  const h=harness({events:[ev()]});
  h.cand.vals[1].splice(0,6,ID,'EWU-abababcd',new Date(),job,'Telegram','uk');
  h.run();assert.equal(h.count(h.cand),1);assert.equal(h.count(h.pipe),1);
  const full=harness({events:[ev()]});for(let i=1;i<full.cand.vals.length;i++)full.cand.vals[i][1]='reserved';
  assert.throws(full.run,/no safe formula-backed/);assert(!full.mutations.length);
});
test('historic out-of-scope vacancy can be removed but never added back',()=>{
  const h=harness({mode:'live',sheetId:liveId,activeId:liveId,approved:JSON.stringify(['CIV-APPROVED-1']),retired:JSON.stringify(['CIV-CLOSED-2']),
    events:[ev('delete','8',{vacancy:'CIV-CLOSED-2'})]});
  assert.equal(h.run().status,'acknowledged');
  h.args.events=[ev('upsert','9',{vacancy:'CIV-CLOSED-2'})];
  assert.throws(h.run,/outside/);
});
