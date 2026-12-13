import asyncio, importlib.util, json, pathlib, sys, tempfile, time, types
import httpx
root=pathlib.Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r24-r19-full/bundle/win-unpacked/resources/engine'
core=types.ModuleType('core');core.__path__=[str(root/'core')];sys.modules['core']=core
cfg=types.ModuleType('core.config');cfg.PROVIDER='deepseek';cfg.PROVIDER_NAME='DeepSeek';cfg.BASE_URL='https://api.deepseek.com';cfg.MODEL='deepseek-flash';cfg.API_KEY='SYNTHETIC_ONLY';cfg.DATA_DIR=pathlib.Path(tempfile.mkdtemp(prefix='r24-offline-'));cfg.LLM_MAX_CONCURRENCY=1;cfg.TEMPERATURE=0.7;cfg.MAX_TOKENS=1200;cfg.SAMPLING_EXTRAS=False;cfg.REQUEST_TIMEOUT=2
sys.modules['core.config']=cfg
for name in ('prompt','usage','media_usage'):
 m=types.ModuleType('core.'+name);m.over_budget=lambda:False;m.record=lambda *a:None;m.note_llm_usage=lambda *a:None;sys.modules['core.'+name]=m
nb=types.ModuleType('nonebot');log=types.ModuleType('nonebot.log');log.logger=types.SimpleNamespace(warning=lambda *a:None,debug=lambda *a:None,exception=lambda *a:None);sys.modules['nonebot']=nb;sys.modules['nonebot.log']=log
from core import llm,r24_dsh as gateway
calls=[]
def fake(req):
 p=json.loads(req.content);calls.append(p)
 assert p['thinking']=={'type':'enabled'} and p['reasoning_effort']=='max' and p['max_tokens']==100000
 return httpx.Response(200,json={'choices':[{'message':{'role':'assistant','content':'ok','reasoning_content':'PRIVATE'},'finish_reason':'stop'}],'usage':{'prompt_tokens':10,'completion_tokens':20,'total_tokens':30}})
real=httpx.AsyncClient
llm.httpx.AsyncClient=lambda **kw:real(transport=httpx.MockTransport(fake),**kw)
gateway.SCOPE_RESOLVER=lambda p:'desktop:local-user:persona:'+p
async def main():
 body={'task_id':'offline-1','target_id':'approved_qq','operation':'qq_process','expires_at':time.time()+100,'budget_cny':5.8,'context':{'persona_id':'p_b0230001','user_text':'test','request_id':'request-1'}}
 token=gateway.begin(body)['token'];payload={'model':'deepseek-flash','messages':[{'role':'user','content':'test'}],'thinking':{'type':'enabled'},'reasoning_effort':'max','max_tokens':100000}
 for _ in range(2):
  response=await gateway.model({'token':token,'payload':payload});assert response['choices'][0]['message']['reasoning_content']=='PRIVATE'
 try:await gateway.model({'token':token,'payload':payload});raise AssertionError('third call allowed')
 except gateway.BrokerDenied:pass
 assert len(calls)==2
 result=await gateway.finish({'token':token});assert result['closed']
 ledger=(cfg.DATA_DIR/'r24-dsh-ledgers/offline-1.json').read_text();assert 'PRIVATE' not in ledger and cfg.API_KEY not in ledger
 try:gateway.begin(body);raise AssertionError('replay')
 except gateway.BrokerDenied:pass
 print(json.dumps({'ok':True,'fake_http_posts':len(calls),'real_api_calls':0,'evidence':str(cfg.DATA_DIR)}))
if __name__=='__main__': asyncio.run(main())

