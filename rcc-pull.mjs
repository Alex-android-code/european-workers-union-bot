import {createHash,timingSafeEqual} from 'node:crypto';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QA='RCC-QA-SYNTH';
const digest=(s)=>createHash('sha256').update(s,'utf8').digest();
export function pullQaConfig(env){
  if(env.RCC_PULL_QA_ENABLED!=='1'||!/^[a-f0-9]{64}$/.test(env.RCC_PULL_QA_TOKEN_HASH||'')||
    !UUID.test(env.RCC_PULL_QA_ID||''))return null;
  const expiry=Date.parse(env.RCC_PULL_QA_EXPIRES||'');
  if(!Number.isFinite(expiry))return null;
  return {tokenHash:Buffer.from(env.RCC_PULL_QA_TOKEN_HASH,'hex'),id:env.RCC_PULL_QA_ID,expiry};
}
export function readPullQa(config, req, now=Date.now()){
  const auth=req.headers?.authorization;
  if(!config||req.method!=='GET'||req.url!=='/api/rcc/qa-pull'||
    !Number.isFinite(now)||config.expiry<=now||config.expiry-now>900000||
    typeof auth!=='string'||!/^Bearer [a-f0-9]{64}$/.test(auth)||
    !timingSafeEqual(config.tokenHash,digest(auth.slice(7))))return null;
  return {id:config.id,vacancy:QA,source:'Telegram',language:'uk',created:new Date(config.expiry-900000).toISOString()};
}
