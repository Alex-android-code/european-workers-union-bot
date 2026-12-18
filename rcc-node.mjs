import {createHmac,timingSafeEqual} from 'node:crypto';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63}$/;
const eventId = /^[a-f0-9-]{36}$/;
const TEST_SHEET='1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8';
const QA = 'RCC-QA-SYNTH';

function endpoint(raw) {
  try {
    const url = new URL(raw);
    return url.origin === 'https://script.google.com' && !url.search && !url.hash &&
      !url.username && !url.password && /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname)
      ? url.href : null;
  } catch { return null; }
}

export function rccConfig(env) {
  const url = endpoint(env.RCC_WEBAPP_URL);
  const secret = env.RCC_SIGNING_KEY;
  const sheetId = env.RCC_SHEET_ID;
  if (!url || typeof secret !== 'string' || secret.length < 32 || !/^[A-Za-z0-9_-]{20,}$/.test(sheetId||'')) return null;
  if (env.RCC_MODE === 'qa' && sheetId===TEST_SHEET && /^[1-9][0-9]{0,19}$/.test(env.RCC_QA_OWNER_ID || '')) {
    return {mode:'qa',url,secret,sheetId,ids:new Set([QA]),owner:env.RCC_QA_OWNER_ID};
  }
  if (env.RCC_MODE !== 'live' || sheetId===TEST_SHEET) return null;
  try {
    const ids = JSON.parse(env.RCC_CIVIL_VACANCY_IDS);
    const policy = new URL(env.RCC_PRIVACY_URL);
    if (!Array.isArray(ids) || !ids.length || !ids.every(x=>typeof x==='string' && ID.test(x) && x!==QA) ||
        policy.protocol!=='https:' || policy.username || policy.password || /[<>&]/.test(policy.href)) return null;
    return {mode:'live',url,secret,sheetId,ids:new Set(ids),policy:policy.href};
  } catch { return null; }
}

export function civilVacancy(config, value) {
  return typeof value==='string' && config?.mode==='live' && config.ids.has(value) ? value : null;
}

export function syntheticMessage(config,msg,text) {
  return config?.mode==='qa' && msg?.chat?.type==='private' &&
    String(msg?.from?.id)===config.owner && String(msg?.chat?.id)===config.owner &&
    /^\/rcc_qa [a-f0-9-]{36}$/.test(text) ? text.split(' ')[1] : null;
}

export async function publish(config,event,{fetchImpl=fetch,now=Date.now}={}) {
  if (!config || !config.ids.has(event.vacancy) || !eventId.test(event.id) ||
      (event.vacancy===QA)!==(config.mode==='qa')) return false;
  const time = new Date(event.created);
  if (!Number.isFinite(time.getTime())) return false;
  const body=JSON.stringify([Math.floor(now()/1000),[
    event.id,'EWU-'+event.id.slice(0,8),time.toISOString(),event.vacancy,
    'Telegram',/^(uk|pl|ru|en|de|es|pt)$/.test(event.language)?event.language:'en'
  ]]);
  const sig=createHmac('sha256',config.secret).update(body,'utf8').digest('hex');
  try {
    const signal=AbortSignal.timeout(9000);
    let response=await fetchImpl(config.url,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({body,sig}),signal,redirect:'manual'});
    // Apps Script ContentService redirects to a one-time Google-hosted GET.
    if ([301,302,303].includes(response.status)) {
      const next=new URL(response.headers.get('location')||'');
      if (next.origin!=='https://script.googleusercontent.com' ||
          next.username || next.password || next.pathname!=='/macros/echo') return false;
      response=await fetchImpl(next.href,{method:'GET',redirect:'error',signal});
    }
    if (!response.ok || !(response.headers.get('content-type')||'').includes('application/json')) return false;
    const receipt=await response.json();
    if(receipt?.ack!==event.id || receipt.sheetId!==config.sheetId ||
       typeof receipt.sig!=='string' || !/^[0-9a-f]{64}$/.test(receipt.sig))return false;
    return timingSafeEqual(Buffer.from(receipt.sig,'hex'),createHmac('sha256',config.secret).update(JSON.stringify([event.id,config.sheetId])).digest());
  } catch { return false; }
}

export const QA_VACANCY=QA;
