function acceptsCivilVacancy_(raw, vacancyId) {
  if (!raw || typeof vacancyId !== 'string') return false;
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids) && ids.every(x => typeof x === 'string') && ids.includes(vacancyId);
  } catch (_) {
    return false;
  }
}

function doPost(e) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('CRM_SHARED_SECRET');
  const deny = () => ContentService.createTextOutput('{}');
  if (!key || key.length < 32 || e.postData.length > 4096) return deny();
  const {body,sig} = JSON.parse(e.postData.contents);
  const mac = Utilities.computeHmacSha256Signature(body,key)
    .map(x => ('0'+(x&255).toString(16)).slice(-2)).join('');
  if (sig !== mac) return deny();
  const [stamp,row] = JSON.parse(body);
  if (!Number.isInteger(stamp) || Math.abs(Date.now()/1000-stamp)>300 ||
      row.length!==6 || !row.every(x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:+-]{0,127}$/.test(x))) return deny();
  // Fail closed: only independently verified civilian vacancies may be ingested.
  if (!acceptsCivilVacancy_(props.getProperty('RCC_CIVIL_VACANCY_IDS'), row[3])) return deny();
  const id=row[0];
  row[2]=new Date(row[2]);
  if (!Number.isFinite(row[2].getTime())) return deny();
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss=SpreadsheetApp.openById(props.getProperty('RCC_ID'));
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
    return ContentService.createTextOutput(JSON.stringify({ack:id})).setMimeType(ContentService.MimeType.JSON);
  } finally {lock.releaseLock();}
}
