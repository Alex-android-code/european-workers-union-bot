import hashlib
import hmac
import json
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch
from privacy.onboarding import UI, FIELDS
from public_bot import PublicUI
import rcc

def test_flow():
    policy=dict(version='test',core_legal_basis='art6_1_b',audit_retention_days=1,application_retention_days=1,
                notices={l:dict(dict.fromkeys(FIELDS,'test'),policy_url='https://example.org') for l in UI})
    env=dict(MAXHR_INTAKE_ENABLED='1', MAXHR_PRIVACY_REVIEWED='1', RCC_REVIEWED='1', RCC_CV_REVIEWED='1',
             PRIVACY_CONFIG_JSON=json.dumps(policy),CRM_SHARED_SECRET='x'*32,
             RCC_CIVIL_VACANCY_IDS='["TEST"]',
             RCC_SCRIPT_URL='https://script.google.com/macros/s/test/exec')
    with TemporaryDirectory() as root:
        ui=PublicUI(Mock(),root+'/catalog',root+'/privacy',env,[555])
        ui.catalog.job=Mock(side_effect=lambda jid: {'id':jid})
        def msg(text):
            ui.message(SimpleNamespace(text=text,content_type='text',chat=SimpleNamespace(type='private',id=123),
                from_user=SimpleNamespace(id=123,is_bot=False,language_code='uk')))
        msg('/start facebook')
        msg('/start olx')
        st=ui.reviewed_store()
        st.record(123,'acknowledged','uk')
        for job in ['TEST-NOT-APPROVED','TEST','TEST']:
            ui.apply(123,job)
            ui.message(SimpleNamespace(text=None,document=SimpleNamespace(mime_type='application/pdf',file_size=10,file_id='test-file'),
                chat=SimpleNamespace(type='private',id=123),from_user=SimpleNamespace(id=123,is_bot=False,language_code='uk')))
            assert ui.session(123)['form'].data['cv_file_id']=='test-file'
            for v in ['Test','Synthetic','+48000000000']:msg(v)
        rows=list(rcc.pending(st,'x'*32))
        assert len(rows)==2 and all(row[4]=='facebook' for row in rows),rows
        approved, = [row for row in rows if row[3]=='TEST']
        unapproved, = [row for row in rows if row[3]=='TEST-NOT-APPROVED']
        assert any(str(c.args[0])=='555' for c in ui.bot.send_message.call_args_list)
        with patch('rcc.requests.post') as post, patch('rcc.pending', return_value=iter([unapproved,approved])):
            post.side_effect=TimeoutError
            try:
                rcc.deliver(ui)
            except TimeoutError:
                pass
            else:
                raise AssertionError('Expected retryable delivery failure')
            assert post.call_count == 1
        assert list(rcc.pending(st,'x'*32))==rows
        with patch('rcc.requests.post') as post, patch('rcc.pending', return_value=iter([unapproved,approved])):
            post.return_value.json.return_value={'ack':approved[0]}
            rcc.deliver(ui)
            post.assert_called_once()
            envelope=post.call_args.kwargs['json']
            assert json.loads(envelope['body'])[1]==approved
            assert hmac.compare_digest(envelope['sig'],
                                       hmac.new(('x'*32).encode(), envelope['body'].encode(), hashlib.sha256).hexdigest())
            assert 'test-file' not in envelope['body'] and '+48000000000' not in envelope['body']
        assert list(rcc.pending(st,'x'*32))==[unapproved]
        with patch('rcc.requests.post') as post:
            rcc.deliver(ui)
            post.assert_not_called()
        print('PASS: source, CV metadata, duplicate intake, retry, approved-only HTTP, signed payload, repeat delivery')
        st.close()
        ui.catalog.close()

def test_invalid_allowlist_denies_before_any_access():
    for raw in [None,'','not-json','[]','"TEST"','{"TEST":true}','["TEST",123]',
                '["TEST",""]','["TEST"," TEST"]','["TEST","=BAD"]','["TEST","X\\n"]']:
        env={} if raw is None else {'RCC_CIVIL_VACANCY_IDS':raw}
        ui=SimpleNamespace(env=env,reviewed_store=Mock())
        with patch('rcc.requests.post') as post:
            rcc.deliver(ui)
            post.assert_not_called()
            ui.reviewed_store.assert_not_called()
    print('PASS: missing, empty, mixed and malformed allowlists fail closed before DB or HTTP')


if __name__=='__main__':
    test_invalid_allowlist_denies_before_any_access()
    test_flow()
