/** Synthetic-only private Apps Script runner. No web deployment is required. */
const PULL_QA_SHEET_='1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8';
const PULL_QA_BASE_='https://greenwork-live-production.up.railway.app';
function verifyRccRailwayHealth(){
 const r=UrlFetchApp.fetch(PULL_QA_BASE_+'/api/health',{followRedirects:false,muteHttpExceptions:true});
 if(r.getResponseCode()!==200||JSON.parse(r.getContentText())?.ok!==true)throw Error('Railway health not verified: '+r.getResponseCode());
 console.log('PASS Apps Script outbound HTTPS to current Railway bot');
}
function readSignedRccPullQa_(){
 const props=PropertiesService.getScriptProperties(), token=props.getProperty('RCC_PULL_QA_TOKEN'), id=props.getProperty('RCC_PULL_QA_ID');
 if(!/^[a-f0-9]{64}$/.test(token||'')||!/^[a-f0-9-]{36}$/.test(id||''))throw Error('Test fixture not configured');
 const r=UrlFetchApp.fetch(PULL_QA_BASE_+'/api/rcc/qa-pull',{headers:{authorization:'Bearer '+token},followRedirects:false,muteHttpExceptions:true});
 if(r.getResponseCode()!==200)throw Error('Railway QA returned '+r.getResponseCode());
 const q=JSON.parse(r.getContentText());
 if(q.id!==id||q.vacancy!=='RCC-QA-SYNTH'||q.source!=='Telegram'||q.language!=='uk'||
    !Number.isFinite(Date.parse(q.created))||Object.keys(q).length!==5)throw Error('Invalid synthetic fixture');
 return q;
}
function verifyRccPrivatePullQa(){
 const s=SpreadsheetApp.openById(PULL_QA_SHEET_), c=s.getSheetByName('Candidates'), p=s.getSheetByName('Pipeline');
 const dash=s.getSheetByName('Dashboard').getRange('B2'), before=Number(dash.getValue());
 const q=readSignedRccPullQa_();
 const find=sheet=>sheet.getRange('A2:A').getValues().flat().map((v,i)=>v===q.id?i+2:0).filter(Boolean);
 if(find(c).length||find(p).length)throw Error('Fixture already present before test');
 const write=()=>{
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try{
   if(!find(c).length){
    const row=c.getRange('A2:A').getValues().flat().indexOf('')+2;
    if(row<2||!c.getRange(row,7).getFormula())throw Error('No safe formula-backed test row');
    c.getRange(row,1,1,6).setValues([[q.id,'EWU-QA',new Date(q.created),q.vacancy,q.source,q.language]]);
   }
   if(!find(p).length)p.appendRow([q.id,'Нова заявка',new Date(q.created),'EWU Bot','Telegram']);
   SpreadsheetApp.flush();
  }finally{lock.releaseLock();}
 };
 try{
  write();if(readSignedRccPullQa_().id!==q.id)throw Error('Changed fixture');write();
  if(find(c).length!==1||find(p).length!==1||Number(dash.getValue())!==before+1)throw Error('Expected one row, one event and dashboard increment');
  console.log('PASS private pull, duplicate protection and dashboard');
 }finally{
  for(const n of find(c))c.getRange(n,1,1,6).clearContent();
  for(const n of find(p))p.getRange(n,1,1,6).clearContent();
  SpreadsheetApp.flush();
  if(find(c).length||find(p).length||Number(dash.getValue())!==before)throw Error('QA cleanup failed');
  console.log('PASS exact test cleanup');
 }
}
function issuePrivatePullQa(){
 const p=PropertiesService.getScriptProperties(), token=(Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,''), id=Utilities.getUuid();
 const expiry=new Date(Date.now()+14*60000).toISOString();
 p.setProperties({RCC_PULL_QA_TOKEN:token,RCC_PULL_QA_ID:id});
 const tokenHash=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,token).map(b=>('0'+(b&255).toString(16)).slice(-2)).join('');
 console.log('QA_TOKEN_HASH '+tokenHash+' QA_ID '+id+' QA_EXPIRY '+expiry);
}
