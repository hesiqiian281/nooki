"""Installed client redirect policy only: no constructor, await, socket or DSH."""
from pathlib import Path
import hashlib
import json
import sys

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/r47-dsh-preflight-review-20261116'
def audit(event,args):
    if event in {'socket.__new__','socket.bind','socket.connect','subprocess.Popen','os.system'}:raise RuntimeError('no_real_io_in_redirect_review')
sys.addaudithook(audit)
from websockets.asyncio.client import connect
from websockets.uri import parse_uri
from websockets.http11 import Response
from websockets.datastructures import Headers
from websockets.exceptions import InvalidStatus
import websockets.asyncio.client as client
observations=[]
for name,location in [('same_origin','ws://127.0.0.1:55471/changed'),('other_origin','ws://192.0.2.1:9/not-contacted')]:
    instance=object.__new__(connect)
    instance.uri='ws://127.0.0.1:55471/api/remote.mux';instance.ws_uri=parse_uri(instance.uri)
    instance.create_connection_kwargs={};instance.additional_headers=Headers({'Cookie':'SYNTHETIC_ONLY'})
    response=Response(302,'Found',Headers({'Location':location}),b'')
    result=instance.process_redirect(InvalidStatus(response))
    observations.append({'check':name+'_redirect_is_rejected','passed':isinstance(result,Exception),
        'returnedRedirectUri':result if isinstance(result,str) else None,
        'syntheticCookieRemoved':instance.additional_headers.get('Cookie') is None})
source=Path(client.__file__)
record={'observations':observations,'installedPublicClient':str(source),'sha256':hashlib.sha256(source.read_bytes()).hexdigest(),
    'libraryMaxRedirects':client.MAX_REDIRECTS,'realConstructorCalls':0,'realAwaitCalls':0,'realSockets':0,
    'conclusion':'proxy=None and one factory call do not disable underlying WebSocket redirects; real entry remains blocked'}
(OUT/'ws-redirect-observations.json').write_text(json.dumps(record,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'observations':len(observations),'unmetInvariants':sum(not r['passed'] for r in observations),'realNetworkCalls':0}))
sys.exit(1 if any(not r['passed'] for r in observations) else 0)
