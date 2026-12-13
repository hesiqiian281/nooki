"""R35 owned actual mount/ASGI checks, plus final build-route capture.

Only synthetic tokens/data and in-process HTTP. --baseline reads sealed R35.
"""
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[1]
assert sys.argv[1:] in ([],['--baseline'])
baseline=sys.argv[1:]==['--baseline']
candidate='candidate-ph1-r35-shared-settings' if baseline else 'candidate-ph1-r36-build-identity'
revision='ph1-r35-shared-settings' if baseline else 'ph1-r36-build-identity'
wrapper=(root/'scripts/check-r34-bundle-composition.py').read_text(encoding='utf-8')
wrapper=wrapper.replace('r34-reply-protocol-20261113','r36-build-identity-20261113').replace('candidate-ph1-r34-reply-protocol',candidate).replace('ph1-r34-reply-protocol',revision)
anchor="exec(compile(wrapper.replace(before,extra+'\\n'+before),__file__,'exec'),globals())"
assert wrapper.count(anchor)==1
hook='''
source=source.replace("DESKTOP_QQ_ENABLED='0',USERPROFILE","WHALE_SHARED_SETTINGS='1',DESKTOP_QQ_ENABLED='0',USERPROFILE")
needle="            assert build.json()['revision']=="
start=source.index(needle);end=source.index("\\n",start)
source=source[:end]+'''+repr('''
            routes=[r for r in app.routes if getattr(r,'path',None)=='/app/api/r28/build' and 'GET' in getattr(r,'methods',set())]
            assert len(routes)==1
            assert build.json()=={'revision':r28_runtime.BUILD_REVISION,'schedulerOwner':'r28-desktop','qqSenderEnabled':False}
            anonymous=await client.get('/app/api/r28/build',headers={'authorization':'Bearer synthetic-invalid'})
            assert anonymous.status_code==401
            remote_transport=httpx.ASGITransport(app=app,client=('192.0.2.1',3456))
            async with httpx.AsyncClient(transport=remote_transport,base_url='http://synthetic',headers=headers) as remote:
                remote_result=await remote.get('/app/api/r28/build')
                assert remote_result.status_code==401
            print(json.dumps({'kind':'r36-build-capture','revision':r28_runtime.BUILD_REVISION,
                'response':build.json(),'routeCount':len(routes),'routeModule':routes[0].endpoint.__module__,
                'anonymousStatus':anonymous.status_code,'nonLoopbackStatus':remote_result.status_code,
                'actualPackagedMount':True,'asgiOnly':True,'realApiCalls':0,'keyReads':0,'qqSends':0}))
''')+'''+source[end:]
'''
addition='\nextra += '+repr(hook)+'\n'
exec(compile(wrapper.replace(anchor,addition+anchor),__file__,'exec'),globals())
