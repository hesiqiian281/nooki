"""Test-only server process: real broker/server with intercepted official HTTP."""
import sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'engine'))
import httpx
import full_trial_broker_server as server
from core.full_trial_transport import OfficialTransport

def audit(event,args):
    if event=='socket.connect' and (not isinstance(args[1],tuple) or args[1][0] not in ('127.0.0.1','::1')):
        raise PermissionError('test_external_network_denied')
sys.addaudithook(audit)
count=0
async def fake(request):
    global count
    count+=1
    p=json.loads(request.content)
    assert p['thinking']=={'type':'enabled'} and p['reasoning_effort']=='max'
    if count==1:
        message={'role':'assistant','content':'','reasoning_content':'fixture-private-first','tool_calls':[{'id':'fixture-call','type':'function','function':{'name':'whale_read_resource','arguments':json.dumps({'resourceId':'synthetic_target'})}}]}
    else:
        assistant=next(m for m in p['messages'] if m['role']=='assistant')
        assert assistant['reasoning_content']=='fixture-private-first'
        message={'role':'assistant','content':json.dumps({'schema':1,'status':'completed'}),'reasoning_content':'fixture-private-last'}
    return httpx.Response(200,json={'model':'deepseek-flash','choices':[{'message':message,'finish_reason':'tool_calls' if count==1 else 'stop'}],'usage':{'prompt_tokens':20,'completion_tokens':10,'total_tokens':30,'completion_tokens_details':{'reasoning_tokens':5}}})
server.OfficialTransport=lambda:OfficialTransport(http_transport=httpx.MockTransport(fake))
server.main()
