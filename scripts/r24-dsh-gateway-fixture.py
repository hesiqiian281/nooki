import importlib.util, pathlib, asyncio, json, sys, time
p=pathlib.Path(__file__).with_name('check-r24-model-gateway-offline.py')
spec=importlib.util.spec_from_file_location('fixture_setup',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def audit(event,args):
 if event=='socket.connect' and (not isinstance(args[1],tuple) or args[1][0] not in ('127.0.0.1','::1')):raise PermissionError('external_network_forbidden')
sys.addaudithook(audit)
count=0
def fake(req):
 global count
 count+=1;p=json.loads(req.content)
 assert p['thinking']=={'type':'enabled'} and p['reasoning_effort']=='max' and p['max_tokens']==100000
 if count==1:
  msg={'role':'assistant','content':'','reasoning_content':'private-r24-first','tool_calls':[{'id':'r24-call','type':'function','function':{'name':'whale_read_resource','arguments':json.dumps({'resourceId':'synthetic_target'})}}]}
 else:
  assert next(x for x in p['messages'] if x['role']=='assistant')['reasoning_content']=='private-r24-first'
  msg={'role':'assistant','content':json.dumps({'schema':1,'status':'completed'}),'reasoning_content':'private-r24-last'}
 return m.httpx.Response(200,json={'choices':[{'message':msg,'finish_reason':'tool_calls' if count==1 else 'stop'}],'usage':{'prompt_tokens':20,'completion_tokens':10,'total_tokens':30}})
m.llm.httpx.AsyncClient=lambda **kw:m.real(transport=m.httpx.MockTransport(fake),**kw)
async def main():
 token=m.gateway.begin({'task_id':'actual-dsh-r24','target_id':'synthetic_target','operation':'qq_process','expires_at':time.time()+120,'budget_cny':5.8,'context':{'persona_id':'p_b0230001','user_text':'test','request_id':'request-1'}})['token']
 print(json.dumps({'ready':True}),flush=True)
 try:
  for line in sys.stdin:
   req=json.loads(line)
   try:
    response=await m.gateway.model({'token':token,'payload':req['payload']})
    print(json.dumps({'id':req['id'],'response':response}),flush=True)
   except Exception as e:print(json.dumps({'id':req['id'],'error':type(e).__name__}),flush=True)
 finally:await m.gateway.finish({'token':token})
asyncio.run(main())

