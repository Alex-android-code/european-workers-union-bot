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
             RCC_SCRIPT_URL='https://script.google.com/macros/s/test/exec')
    with TemporaryDirectory() as root:
        ui=PublicUI(Mock(),root+'/catalog',root+'/privacy',env,[555])
        ui.catalog.job=Mock(return_value={'id':'TEST'})
        def msg(text):
            ui.message(SimpleNamespace(text=text,content_type='text',chat=SimpleNamespace(type='private',id=123),
                from_user=SimpleNamespace(id=123,is_bot=False,language_code='uk')))
        msg('/start facebook')
        msg('/start olx')
        st=ui.reviewed_store()
        st.record(123,'acknowledged','uk')
        for _ in range(2):
            ui.apply(123,'TEST')
            ui.message(SimpleNamespace(text=None,document=SimpleNamespace(mime_type='application/pdf',file_size=10,file_id='test-file'),
                chat=SimpleNamespace(type='private',id=123),from_user=SimpleNamespace(id=123,is_bot=False,language_code='uk')))
            assert ui.session(123)['form'].data['cv_file_id']=='test-file'
            for v in ['Test','Synthetic','+48000000000']:msg(v)
        rows=list(rcc.pending(st,'x'*32))
        assert len(rows)==1 and rows[0][4]=='facebook',rows
        assert any(str(c.args[0])=='555' for c in ui.bot.send_message.call_args_list)
        with patch('rcc.requests.post') as post:
            post.side_effect=TimeoutError
            try:rcc.deliver(ui)
            except TimeoutError:pass
            assert list(rcc.pending(st,'x'*32))==rows
            post.side_effect=None
            post.return_value.json.return_value={'ack':rows[0][0]}
            rcc.deliver(ui)
            assert not list(rcc.pending(st,'x'*32))
        print(json.dumps(rows[0]))
        st.close()
        ui.catalog.close()

if __name__=='__main__':test_flow()
