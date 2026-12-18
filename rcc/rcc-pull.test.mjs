import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pullQaConfig,readPullQa} from '../rcc-pull.mjs';
const now=Date.UTC(2026,11,19);
const token='a'.repeat(64), id='bca4aaf7-408c-461f-a64a-536b3d001cdf';
const env={RCC_PULL_QA_ENABLED:'1',RCC_PULL_QA_TOKEN_HASH:createHash('sha256').update(token).digest('hex'),RCC_PULL_QA_ID:id,RCC_PULL_QA_EXPIRES:new Date(now+300000).toISOString()};
const req={url:'/api/rcc/qa-pull',method:'GET',headers:{authorization:'Bearer '+token}};
test('missing configuration stays off',()=>assert.equal(pullQaConfig({}),null));
test('single fixed synthetic record available with exact credential',()=>{
 const body=readPullQa(pullQaConfig(env),req,now);
 assert.deepEqual(Object.keys(body),['id','vacancy','source','language','created']);
 assert.equal(body.id,id);assert.equal(body.vacancy,'RCC-QA-SYNTH');
 assert.deepEqual(readPullQa(pullQaConfig(env),req,now+1),body);
});
test('wrong credential, method and path deny without accessing any database',()=>{
 for(const bad of [{...req,method:'POST'},{...req,url:req.url+'?x=1'},{...req,headers:{}},{...req,headers:{authorization:'Bearer '+'b'.repeat(64)}}])
  assert.equal(readPullQa(pullQaConfig(env),bad,now),null);
});
test('expired or non-temporary grant rejected',()=>{
 assert.equal(readPullQa(pullQaConfig(env),req,now+300000),null);
 assert.equal(readPullQa(pullQaConfig({...env,RCC_PULL_QA_EXPIRES:new Date(now+900001).toISOString()}),req,now),null);
});
