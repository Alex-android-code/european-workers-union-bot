import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {createHmac} from 'node:crypto';
import {rccConfig,civilVacancy,QA_VACANCY,syntheticMessage,publish} from '../rcc-node.mjs';
const sheet='1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8';
const env={RCC_MODE:'qa',RCC_QA_OWNER_ID:'123',RCC_SIGNING_KEY:'test-only-not-credential'.repeat(2),RCC_SHEET_ID:sheet,RCC_WEBAPP_URL:'https://script.google.com/macros/s/qa123/exec'};
const id='c14cc51a-2de4-4f41-9d4c-9abf6e54deb0';
const evt={id,vacancy:QA_VACANCY,created:'2026-12-19T00:00:00Z',language:'uk',full_name:'SECRET_NAME',phone:'SECRET_PHONE'};
const cfg=rccConfig(env);
function harness(overrides={}){
 const candidates=[],events=[];
 let opened=0;
 const props={RCC_MODE:'qa',RCC_ID:sheet,CRM_SHARED_SECRET:env.RCC_SIGNING_KEY,RCC_CIVIL_VACANCY_IDS:JSON.stringify([QA_VACANCY]),...overrides};
 const C={getRange:a=>typeof a==='string'?{getValues:()=>candidates.map(x=>[x[0]]).concat([['']])}:{getFormula:()=> '=TRUE',setValues:([[...r]])=>{candidates[a-2]=r}}};
 const E={getRange:()=>({getValues:()=>events.map(x=>[x[0]])}),appendRow:x=>events.push(x)};
 const c=vm.createContext({PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]})},
  Utilities:{computeHmacSha256Signature:(a,b)=>[...createHmac('sha256',b).update(a).digest()]},
  ContentService:{MimeType:{JSON:'json'},createTextOutput(text){return {text,setMimeType(){return this}}}},
  LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
  SpreadsheetApp:{openById(value){assert.equal(value,sheet);opened++;return {getSheetByName:n=>n==='Candidates'?C:E}},flush(){}}});
 vm.runInContext(fs.readFileSync(new URL('./Receiver.gs',import.meta.url),'utf8'),c);
 const response=(contents)=>new Response(c.doPost({postData:{contents,length:Buffer.byteLength(contents)}}).text,{headers:{'content-type':'application/json'}});
 return {candidates,events,response,opened:()=>opened};
}
test('configuration fails closed and tests cannot select live vacancies',()=>{
 assert.equal(rccConfig({}),null);
 assert.equal(rccConfig({...env,RCC_SHEET_ID:'random_live_sheet_123456'}),null);
 assert.equal(rccConfig({...env,RCC_WEBAPP_URL:'https://evil.invalid/macros/s/x/exec'}),null);
 assert.equal(civilVacancy(cfg,QA_VACANCY),null);
});
test('synthetic route owner-only, private, exact command',()=>{
 const text='/rcc_qa '+id;
 assert.equal(syntheticMessage(cfg,{chat:{type:'private',id:123},from:{id:123}},text),id);
 assert.equal(syntheticMessage(cfg,{chat:{type:'private',id:124},from:{id:124}},text),null);
 assert.equal(syntheticMessage(cfg,{chat:{type:'group',id:123},from:{id:123}},text),null);
});
test('sender and actual Apps Script source interoperate, replay deduplicates, payload excludes PII',async()=>{
 const h=harness();
 const fetchImpl=async(_,r)=>{
  assert.doesNotMatch(r.body,/SECRET_|full_name|phone/);
  return h.response(r.body);
 };
 assert.equal(await publish(cfg,evt,{fetchImpl}),true);
 assert.equal(await publish(cfg,evt,{fetchImpl}),true);
 assert.equal(h.candidates.length,1);
 assert.equal(h.events.length,1);
 assert.equal(h.candidates[0][4],'Telegram');
});
test('bad key, non-test vacancy, and misconfigured QA destination cannot write',async()=>{
 const h=harness();
 assert.equal(await publish({...cfg,secret:'wrong-key'.repeat(5)},evt,{fetchImpl:async(_,r)=>h.response(r.body)}),false);
 assert.equal(await publish(cfg,{...evt,vacancy:'NOT-APPROVED'},{fetchImpl:async()=>assert.fail('unexpected network call')}),false);
 const wrong=harness({RCC_ID:'another_sheet_live_1234'});
 assert.equal(await publish(cfg,evt,{fetchImpl:async(_,r)=>wrong.response(r.body)}),false);
 assert.equal(h.opened(),0);assert.equal(wrong.opened(),0);
});
test('receipt must be signed; redirects are limited to Google ContentService GET',async()=>{
 let h=harness();let body;
 assert.equal(await publish(cfg,evt,{fetchImpl:async(url,r)=>{
  if(r.method==='POST'){body=r.body;return new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com/macros/echo?a=b'}});}
  assert.equal(r.method,'GET');assert.equal(r.body,undefined);return h.response(body);
 }}),true);
 assert.equal(await publish(cfg,evt,{fetchImpl:async()=>new Response(JSON.stringify({ack:id,sheetId:sheet}),{headers:{'content-type':'application/json'}})}),false);
 let attempts=0;
 assert.equal(await publish(cfg,evt,{fetchImpl:async()=>{attempts++;return new Response(null,{status:302,headers:{location:'https://evil.invalid/macros/echo'}});}}),false);
 assert.equal(attempts,1);
});
