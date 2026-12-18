const RCC_TEST_SHEET_ = '1vsYvr-Bv6twhcnJPBfjkPBWWnIdbFf00nY8JXgmMJn8';
const RCC_TEST_ID_ = 'RCC-QA-SYNTH';
const RCC_FIELD_ = /^[a-zA-Z0-9][a-zA-Z0-9_.:+-]{0,127}$/;

function acceptsCivilVacancy_(raw, vacancyId) {
  if (!raw || typeof vacancyId !== 'string') return false;
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids) && ids.every(x => typeof x === 'string' && RCC_FIELD_.test(x))
      && ids.includes(vacancyId);
  } catch (_) {
    return false;
  }
}

function doPost(e) {
  const deny = () => ContentService.createTextOutput('{}').setMimeType(ContentService.MimeType.JSON);
  const post = e && e.postData;
  if (!post || typeof post.contents !== 'string' || post.contents.length > 4096 ||
      !Number.isInteger(post.length) || post.length > 4096 || post.length < 1) return deny();

  let envelope;
  try { envelope = JSON.parse(post.contents); } catch (_) { return deny(); }
  if (!envelope || typeof envelope.body !== 'string' ||
      typeof envelope.sig !== 'string' || !/^[0-9a-f]{64}$/.test(envelope.sig)) return deny();
  const {body,sig} = envelope;
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('CRM_SHARED_SECRET');
  if (!key || key.length < 32) return deny();
  const mac = Utilities.computeHmacSha256Signature(body,key)
    .map(x => ('0'+(x&255).toString(16)).slice(-2)).join('');
  let diff=0;
  for(let i=0;i<mac.length;i++) diff |= mac.charCodeAt(i)^sig.charCodeAt(i);
  if(diff!==0) return deny();

  let message;
  try { message = JSON.parse(body); } catch (_) { return deny(); }
  if (!Array.isArray(message) || message.length !== 2) return deny();
  const [stamp,row] = message;
  if (!Number.isInteger(stamp) || Math.abs(Date.now()/1000-stamp)>300 ||
      !Array.isArray(row) || row.length!==6 ||
      !row.every(x=>typeof x==='string' && RCC_FIELD_.test(x))) return deny();
  // Fail closed: only independently verified civilian vacancies may be ingested.
  if (!acceptsCivilVacancy_(props.getProperty('RCC_CIVIL_VACANCY_IDS'), row[3])) return deny();
  const mode=props.getProperty('RCC_MODE');
  const sheetId=props.getProperty('RCC_ID');
  if (mode==='qa' ? sheetId!==RCC_TEST_SHEET_ || row[3]!==RCC_TEST_ID_ :
      mode!=='live' || !sheetId || sheetId===RCC_TEST_SHEET_ || row[3]===RCC_TEST_ID_) return deny();
  const id=row[0];
  row[2]=new Date(row[2]);
  if (!Number.isFinite(row[2].getTime())) return deny();
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss=SpreadsheetApp.openById(sheetId);
    const candidates=ss.getSheetByName('Candidates');
    const events=ss.getSheetByName('Pipeline');
    const ids=candidates.getRange('A2:A').getValues().flat();
    if (!ids.includes(id)) {
      const index=ids.indexOf('');
      if (index<0 || !candidates.getRange(index+2,7).getFormula()) return deny();
      candidates.getRange(index+2,1,1,6).setValues([row]);
    }
    if (!events.getRange('A2:A').getValues().flat().includes(id))
      events.appendRow([id,'Нова заявка',row[2],'EWU Bot','Telegram']);
    SpreadsheetApp.flush();
    const ackSig=Utilities.computeHmacSha256Signature(JSON.stringify([id,sheetId]),key)
      .map(x => ('0'+(x&255).toString(16)).slice(-2)).join('');
    return ContentService.createTextOutput(JSON.stringify({ack:id,sheetId,sig:ackSig})).setMimeType(ContentService.MimeType.JSON);
  } finally {lock.releaseLock();}
}
