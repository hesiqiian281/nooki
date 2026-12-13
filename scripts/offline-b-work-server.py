"""Explicit test-only bootstrap: actual backend/HTTPX wire, synthetic supplier replies."""
import json
import os
from pathlib import Path
import runpy
import sys
engine, data = map(Path, sys.argv[1:3])
os.environ.update(BOT_DATA_DIR=str(data), BOT_ENV_FILE=str(data/'unused.env'), HOME=str(data/'home'),USERPROFILE=str(data/'home'))
sys.path.insert(0,str(engine))
import httpx
original = httpx.AsyncClient
captures=[]
def mocked(request):
    assert request.method=='POST' and str(request.url)=='https://api.deepseek.com/chat/completions'
    payload=json.loads(request.content);captures.append(payload)
    (data/'httpx-payloads.synthetic.json').write_text(json.dumps(captures,ensure_ascii=False,indent=2),encoding='utf-8')
    message={'content':'接住了，这是离线假运输'};finish='stop'
    tool=payload['tools'][0]['function']['name']
    if tool=='request_readonly_work' and '样例需求文档' in payload['messages'][-1]['content']:
        message={'content':'','tool_calls':[dict(id='route-1',type='function',function=dict(name=tool,arguments=json.dumps(dict(resourceId='requirements',operation='list_pending_markers'))))]};finish='tool_calls'
    elif tool=='whale_read_resource':
        read=next((m for m in payload['messages'] if m['role']=='tool'),None)
        if read is None:
            message={'content':'','tool_calls':[dict(id='read-1',type='function',function=dict(name=tool,arguments=json.dumps(dict(resourceId='requirements'))))]};finish='tool_calls'
        else:
            receipt=json.loads(read['content']);task=json.loads(next(m['content'] for m in payload['messages'] if m['role']=='user'))
            facts=[dict(resourceId=receipt['resourceId'],line=i+1,quote=line,sha256=receipt['sha256']) for i,line in enumerate(receipt['content'].splitlines()) if line.startswith(('待明确：','待验证：'))]
            message={'content':json.dumps(dict(schema=1,taskId=task['taskId'],status='completed',facts=facts),ensure_ascii=False)}
    return httpx.Response(200,json=dict(model='deepseek-flash',choices=[dict(finish_reason=finish,message=message)],usage=dict(prompt_tokens=100,completion_tokens=30,total_tokens=130,completion_tokens_details=dict(reasoning_tokens=0))))
def client(*args,**kwargs):
    kwargs['transport']=httpx.MockTransport(mocked)
    return original(*args,**kwargs)
httpx.AsyncClient=client
runpy.run_path(str(engine/'b_work_trial.py'),run_name='__main__')
