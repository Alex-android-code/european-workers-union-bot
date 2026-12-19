import {createHash,timingSafeEqual,randomUUID} from 'node:crypto';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const VAC=/^[A-Z0-9][A-Z0-9_-]{1,39}$/;
const SEQ=/^[1-9][0-9]{0,18}$/;
const LANG=/^(uk|pl|ru|en|de|es|pt)$/;
const CHAT=/^[1-9][0-9]{0,17}$/;
const QA='RCC-QA-SYNTH';
const hash=s=>createHash('sha256').update(s).digest();
export function queueConfig(env){
  const mode=env.RCC_QUEUE_MODE;
  if(!['qa','live'].includes(mode)||!HEX.test(env.RCC_QUEUE_TOKEN_HASH||''))return null;
  let ids,policy;
  if(mode==='qa'){
    const expiry=Date.parse(env.RCC_QUEUE_QA_EXPIRES||'');
    if(!UUID.test(env.RCC_QUEUE_QA_ID||'')||!Number.isFinite(expiry))return null;
    return {mode,ids:new Set([QA]),tokenHash:Buffer.from(env.RCC_QUEUE_TOKEN_HASH,'hex'),fixture:env.RCC_QUEUE_QA_ID,expiry};
  }
  try{
    ids=JSON.parse(env.RCC_QUEUE_APPROVED_CIVIL_IDS);
    policy=new URL(env.RCC_QUEUE_POLICY_URL);
    if(!Array.isArray(ids)||!ids.length||!ids.every(x=>typeof x==='string'&&VAC.test(x)&&x!==QA)||
        policy.protocol!=='https:'||policy.username||policy.password||/[<>&]/.test(policy.href)||
        env.RCC_QUEUE_RELEASE_REVIEWED!=='1'||!CHAT.test(env.RCC_QUEUE_ADMIN_ID||''))return null;
  }catch{return null}
  return {mode,ids:new Set(ids),tokenHash:Buffer.from(env.RCC_QUEUE_TOKEN_HASH,'hex'),policy:policy.href,admin:env.RCC_QUEUE_ADMIN_ID};
}

export const DDL=[
 `CREATE TABLE IF NOT EXISTS ewu_rccq_profiles (
  id uuid PRIMARY KEY, actor bigint NOT NULL, vacancy text NOT NULL, language text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor,vacancy))`,
 `CREATE TABLE IF NOT EXISTS ewu_rccq_events (
  seq bigserial PRIMARY KEY, scope text NOT NULL CHECK(scope IN ('qa','live')), op text NOT NULL CHECK(op IN ('upsert','delete')),
  id uuid NOT NULL, vacancy text NOT NULL, created timestamptz NOT NULL DEFAULT now(), language text NOT NULL,
  UNIQUE(scope,id,op))`,
 `CREATE TABLE IF NOT EXISTS ewu_rccq_receipts (
  scope text PRIMARY KEY, receipt uuid NOT NULL, through bigint NOT NULL, acknowledged boolean NOT NULL DEFAULT false)`
];
export async function setupQueue(pool){for(const sql of DDL)await pool.query(sql)}
const lockByScope={qa:135420981,live:135420982};
async function transaction(pool, scope, work){
 const tx=await pool.connect();try{
  await tx.query('BEGIN');
  await tx.query('SELECT pg_advisory_xact_lock($1)',[lockByScope[scope]]);
  const out=await work(tx);
  await tx.query('COMMIT');
  return out;
 }catch(e){try{await tx.query('ROLLBACK')}catch{};throw e}finally{tx.release()}
}
async function enqueue(tx,scope,op,id,vacancy,language){
 await tx.query('INSERT INTO ewu_rccq_events(scope,op,id,vacancy,language) VALUES($1,$2,$3,$4,$5) ON CONFLICT(scope,id,op) DO NOTHING',[scope,op,id,vacancy,language]);
}
export const liveVacancy=(cfg,v)=>cfg?.mode==='live'&&typeof v==='string'&&cfg.ids.has(v);
export async function joinQueue(pool,cfg,{actor,vacancy,language}){
 if(!liveVacancy(cfg,vacancy)||!CHAT.test(actor)||!LANG.test(language))return null;
 return transaction(pool,'live',async tx=>{
  const got=await tx.query('INSERT INTO ewu_rccq_profiles(id,actor,vacancy,language) VALUES($1,$2,$3,$4) ON CONFLICT(actor,vacancy) DO NOTHING RETURNING id',[randomUUID(),actor,vacancy,language]);
  if(!got.rows.length){
    const same=await tx.query('SELECT id FROM ewu_rccq_profiles WHERE actor=$1 AND vacancy=$2',[actor,vacancy]);return same.rows[0]?.id||null;
  }
  const id=got.rows[0].id;await enqueue(tx,'live','upsert',id,vacancy,language);return id;
 });
}
export async function removeQueue(pool, cfg, {actor,id}){
 if(cfg?.mode!=='live'||!CHAT.test(actor)||!UUID.test(id))return false;
 return transaction(pool,'live',async tx=>{
  const got=await tx.query('DELETE FROM ewu_rccq_profiles WHERE id=$1 AND actor=$2 RETURNING vacancy,language',[id,actor]);
  if(!got.rows.length)return false;
  const {vacancy,language}=got.rows[0];
  // Never drop or mutate an already-issued batch: a client might have written that row but not yet acked it.
  await enqueue(tx,'live','delete',id,vacancy,language);return true;
 });
}
export async function adminLookup(pool,cfg,{actor,id}){
 if(cfg?.mode!=='live'||actor!==cfg.admin||!UUID.test(id))return null;
 const r=await pool.query('SELECT actor::text AS actor,vacancy FROM ewu_rccq_profiles WHERE id=$1',[id]);return r.rows[0]||null;
}
function hasAuth(cfg,r){
 if(cfg?.mode==='qa'&&(cfg.expiry<=Date.now()||cfg.expiry-Date.now()>1800000))return false;
 const v=r.headers?.authorization;
 return !!cfg&&typeof v==='string'&&/^Bearer [a-f0-9]{64}$/.test(v)&&timingSafeEqual(cfg.tokenHash,hash(v.slice(7)));
}
function isSeq(x){return typeof x==='string'&&SEQ.test(x)&&BigInt(x)<=9223372036854775807n}
export async function pullBatch(pool,cfg){
 return transaction(pool,cfg.mode,async tx=>{
  const receipt=(await tx.query('SELECT receipt,through::text AS through,acknowledged FROM ewu_rccq_receipts WHERE scope=$1',[cfg.mode])).rows[0];
  let rows;
  if(receipt&&!receipt.acknowledged){
   rows=(await tx.query('SELECT seq::text AS seq,op,id,vacancy,created,language FROM ewu_rccq_events WHERE scope=$1 AND seq<=$2 ORDER BY seq LIMIT 30',[cfg.mode,receipt.through])).rows;
  }else{
   rows=(await tx.query('SELECT seq::text AS seq,op,id,vacancy,created,language FROM ewu_rccq_events WHERE scope=$1 ORDER BY seq LIMIT 30',[cfg.mode])).rows;
  }
  if(!rows.length)return {events:[],receipt:null};
  // Removal is allowed even when the vacancy was removed from the current list. Unissued revoked upserts are discarded.
  if((!receipt||receipt.acknowledged)&&cfg.mode==='live'){
   await tx.query("DELETE FROM ewu_rccq_events WHERE scope='live' AND op='upsert' AND NOT(vacancy=ANY($1::text[]))",[[...cfg.ids]]);
   rows=(await tx.query('SELECT seq::text AS seq,op,id,vacancy,created,language FROM ewu_rccq_events WHERE scope=$1 ORDER BY seq LIMIT 30',[cfg.mode])).rows;
   if(!rows.length)return {events:[],receipt:null};
  }
  // Existing issued batches cannot be silently retargeted after a scope change. Stop for reconciliation.
  if(rows.some(r=>r.op==='upsert'&&!cfg.ids.has(r.vacancy)))throw Error('RCC issued batch requires scope reconciliation');
  const current=receipt&&!receipt.acknowledged?receipt.receipt:randomUUID();
  if(!receipt||receipt.acknowledged){
   await tx.query('INSERT INTO ewu_rccq_receipts(scope,receipt,through,acknowledged) VALUES($1,$2,$3,false) ON CONFLICT(scope) DO UPDATE SET receipt=excluded.receipt,through=excluded.through,acknowledged=false',[cfg.mode,current,rows.at(-1).seq]);
  }
  return {receipt:current,events:rows.map(r=>({...r,created:new Date(r.created).toISOString(),source:'Telegram'}))};
 });
}
export async function ackBatch(pool,cfg,through,provided){
 if(!isSeq(through)||typeof provided!=='string'||!UUID.test(provided))return null;
 return transaction(pool,cfg.mode,async tx=>{
  const r=(await tx.query('SELECT receipt,through::text AS through,acknowledged FROM ewu_rccq_receipts WHERE scope=$1',[cfg.mode])).rows[0];
  if(!r||r.receipt!==provided||r.through!==through)return null;
  if(!r.acknowledged){
   await tx.query('DELETE FROM ewu_rccq_events WHERE scope=$1 AND seq<=$2',[cfg.mode,through]);
   await tx.query('UPDATE ewu_rccq_receipts SET acknowledged=true WHERE scope=$1',[cfg.mode]);
  }
  return {ack:through};
 });
}
export async function qaFixture(pool,cfg,op,id){
 if(cfg?.mode!=='qa'||cfg.expiry<=Date.now()||cfg.expiry-Date.now()>1800000||id!==cfg.fixture||!['upsert','delete'].includes(op))return null;
 return transaction(pool,'qa',async tx=>{await enqueue(tx,'qa',op,id,QA,'uk');return {ok:true}});
}
function response(res,status,json) {
 res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
 res.end(JSON.stringify(json));
}
async function body(req){
 if(!(req.headers['content-type']||'').startsWith('application/json'))return null;
 const chunks=[];let bytes=0;
 for await(const x of req){bytes+=Buffer.byteLength(x);if(bytes>512)return null;chunks.push(x)}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return null}
}
export async function queueHttp(pool,cfg,req,res){
 if(!hasAuth(cfg,req))return response(res,404,{error:'Not found'});
 try{
  if(req.method==='GET'&&req.url==='/api/rcc/events')return response(res,200,await pullBatch(pool,cfg));
  if(req.method==='POST'&&req.url==='/api/rcc/ack'){
   const b=await body(req);
   const v=b&&Object.keys(b).length===1?await ackBatch(pool,cfg,b.through,req.headers['x-rcc-receipt']):null;
   return response(res,v?200:409,v||{error:'Receipt mismatch'});
  }
  if(req.method==='POST'&&req.url==='/api/rcc/qa-fixture'&&cfg.mode==='qa'){
   const b=await body(req);
   const v=b&&Object.keys(b).length===2?await qaFixture(pool,cfg,b.op,b.id):null;
   return response(res,v?200:400,v||{error:'Invalid test fixture'});
  }
  return response(res,404,{error:'Not found'});
 }catch{console.error('RCC queue temporarily unavailable');return response(res,503,{error:'Queue unavailable'});}
}
