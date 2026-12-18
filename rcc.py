"""Opt-in EWU RCC delivery. Never send candidate contact details to Sheets."""
import hashlib
import hmac
import json
import logging
import re
import threading
import time
import requests
from privacy.onboarding import revision

SOURCES = 'facebook telegram linkedin threads olx referral other'.split()
VACANCY_ID = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.:+-]{0,127}')


def civilian_ids(raw):
    if not isinstance(raw, str) or not raw:
        return frozenset()
    try:
        values = json.loads(raw)
    except (ValueError, RecursionError):
        return frozenset()
    if not isinstance(values, list) or not all(
        isinstance(value, str) and VACANCY_ID.fullmatch(value) for value in values
    ):
        return frozenset()
    return frozenset(values)


def approved_for_rcc(env, vacancy_id):
    return (
        env.get('RCC_REVIEWED') == '1'
        and isinstance(vacancy_id, str)
        and vacancy_id in civilian_ids(env.get('RCC_CIVIL_VACANCY_IDS'))
    )


def capture(session, raw):
    parts = raw.split()
    code = parts[1] if len(parts) == 2 else ''
    session.setdefault('source', code if code in SOURCES else 'other')


def prepare(store, user, session, form):
    prior = store.db.execute(
        "SELECT data FROM applications WHERE user_id=? AND kind='maxhr' ORDER BY rowid", (user,))
    first = next((json.loads(row[0])['rcc_source'] for row in prior if '"rcc_source"' in row[0]), None)
    form.data['rcc_source'] = first or session.get('source', 'other')


def pending(store, key):
    db = store.db
    db.execute('CREATE TABLE IF NOT EXISTS rcc_sent (aid TEXT PRIMARY KEY)')
    with db:
        db.execute('DELETE FROM rcc_sent WHERE aid NOT IN (SELECT id FROM applications)')
    for aid, uid, raw, created, lang, rev in db.execute("""
        SELECT a.id,a.user_id,a.data,a.at,j.locale,j.policy_revision
        FROM applications a JOIN candidate_journey j ON j.application_id=a.id
        LEFT JOIN rcc_sent s ON s.aid=a.id WHERE a.kind='maxhr' AND s.aid IS NULL"""):
        data = json.loads(raw)
        if 'rcc_source' not in data or rev != revision(store.policy) or not store.allowed(uid):
            continue
        cid = hmac.new(key.encode(), ('rcc:'+str(uid)).encode(), hashlib.sha256).hexdigest()[:32]
        yield [aid, cid, created, data['vacancy_id'], data['rcc_source'], lang]


def deliver(ui):
    env = ui.env
    approved = civilian_ids(env.get('RCC_CIVIL_VACANCY_IDS'))
    if not approved:
        return
    url = env['RCC_SCRIPT_URL']
    key = env['CRM_SHARED_SECRET']
    if not url.startswith('https://script.google.com/macros/s/') or len(key)<32:
        raise ValueError('RCC configuration')
    store = ui.reviewed_store()
    try:
        for row in pending(store, key):
            if row[3] not in approved:
                continue
            body = json.dumps([int(time.time()), row])
            sig = hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()
            response = requests.post(url,json=dict(body=body,sig=sig),timeout=15)
            if response.json().get('ack') != row[0]:
                raise ValueError('missing acknowledgement')
            with store.db:
                store.db.execute('INSERT OR IGNORE INTO rcc_sent VALUES (?)',(row[0],))
    finally:
        store.close()


def start(ui, enabled):
    def worker():
        delay = 30
        while True:
            try:
                if enabled(ui.env):
                    deliver(ui)
                delay = 30
            except Exception:
                logging.warning('RCC delivery unavailable')
                delay = min(900, delay*2)
            time.sleep(delay)
    if ui.env.get('RCC_REVIEWED') == '1':
        threading.Thread(target=worker,daemon=True).start()

