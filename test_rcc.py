import hashlib
import hmac
import json
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch
from privacy.onboarding import UI, FIELDS
from public_bot import PublicUI
from public_text import CV_NOT_ACCEPTED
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
        def pdf():
            ui.message(SimpleNamespace(text=None,document=SimpleNamespace(mime_type='application/pdf',file_size=10,file_id='test-file'),
                chat=SimpleNamespace(type='private',id=123),from_user=SimpleNamespace(id=123,is_bot=False,language_code='uk')))

        for job, expect_notification in [('TEST-NOT-APPROVED',False),('TEST',True),('TEST',False)]:
            ui.bot.send_message.reset_mock()
            ui.apply(123,job)
            is_approved=job=='TEST'
            assert ('CV (PDF' in ui.bot.send_message.call_args.args[1]) == is_approved
            pdf()
            data=ui.session(123)['form'].data
            if is_approved:
                assert data['cv_file_id']=='test-file'
            else:
                assert 'cv_file_id' not in data
                assert ui.bot.send_message.call_args.args[1] == CV_NOT_ACCEPTED['uk']
            for v in ['Test','Synthetic','+48000000000']:msg(v)
            assert any(str(c.args[0])=='555' for c in ui.bot.send_message.call_args_list) == expect_notification

        # Legacy intake preserves the ordinary application but gets no RCC/CV metadata.
        persisted = {d['vacancy_id']:d for (raw,) in st.db.execute("SELECT data FROM applications WHERE kind='maxhr'")
                     for d in [json.loads(raw)]}
        assert set(persisted)=={'TEST','TEST-NOT-APPROVED'}
        assert 'rcc_source' not in persisted['TEST-NOT-APPROVED']
        assert 'cv_file_id' not in persisted['TEST-NOT-APPROVED']
        assert persisted['TEST']['cv_file_id']=='test-file'
        rows=list(rcc.pending(st,'x'*32))
        assert len(rows)==1 and rows[0][4]=='facebook',rows
        approved, = rows
        # Simulate previously tagged data that is no longer in scope.
        unapproved=['legacy-qa','test-cid',approved[2],'TEST-NOT-APPROVED','facebook','uk']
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
        assert not list(rcc.pending(st,'x'*32))
        with patch('rcc.requests.post') as post:
            rcc.deliver(ui)
            post.assert_not_called()
        print('PASS: CV availability and metadata gate, legacy application compatibility, source, duplicates, retries and approved-only signed HTTP')
        for disabled in ['RCC_REVIEWED','RCC_CV_REVIEWED','MAXHR_PRIVACY_REVIEWED']:
            ui.apply(123,'TEST')
            ui.env[disabled]='0'
            pdf()
            assert 'cv_file_id' not in ui.session(123)['form'].data
            assert ui.bot.send_message.call_args.args[1]==CV_NOT_ACCEPTED['uk']
            ui.env[disabled]='1'
        # Drop a previously staged file reference if approval changes before the application is saved.
        ui.catalog.job.side_effect=lambda jid:{'id':jid}
        ui.env['RCC_CIVIL_VACANCY_IDS']='["TEST","TEST-WITHDRAWN"]'
        ui.apply(123,'TEST-WITHDRAWN')
        pdf()
        assert 'cv_file_id' in ui.session(123)['form'].data
        ui.env['RCC_CIVIL_VACANCY_IDS']='["TEST"]'
        for v in ['Test','Synthetic','+48000000000']:msg(v)
        stored_withdrawn, = [d for (raw,) in st.db.execute("SELECT data FROM applications WHERE kind='maxhr'")
                             for d in [json.loads(raw)] if d['vacancy_id']=='TEST-WITHDRAWN']
        assert 'cv_file_id' not in stored_withdrawn and 'rcc_source' not in stored_withdrawn
        assert not list(rcc.pending(st,'x'*32))
        print('PASS: disabled delivery, CV or privacy flag refuses file; removed approval strips staged metadata at save')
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
