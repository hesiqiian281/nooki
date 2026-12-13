
# Test-only synthetic HTTP, installed before bot.py; real sockets still denied.
import json
import httpx
from dotenv import load_dotenv
load_dotenv(os.environ['BOT_ENV_FILE'])
PHASE=(OWN/'phase.txt').read_text(encoding='utf-8').strip()
assert PHASE in {'initial','restart'}
from core import config
config.API_KEY='owned-synthetic-not-a-credential'
POSTS=[]
async def fake_post(self,url,**kwargs):
    assert PHASE=='initial', 'restart must not generate or resend'
    assert url==config.BASE_URL+'/chat/completions'
    payload=kwargs['json'];assert payload['stream'] is False
    POSTS.append(payload)
    (OWN/PHASE/'fake-http.json').write_text(json.dumps(POSTS,ensure_ascii=False),encoding='utf-8')
    if len(POSTS)==1:
        raise httpx.ReadTimeout('owned synthetic timeout')
    assert len(POSTS)==2, 'no retry or extra model calls allowed'
    text='隔离联启回复\n```python\nx = "[表情:无语]"\n\nprint(x)\n```'
    content=json.dumps({'version':2,'reply':text,'memory':{'intent':'none','source_id':'','quote':'','text':'','target_id':'','question':''},'action':None,'sticker':None},ensure_ascii=False)
    return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':content}}],
        'usage':{'prompt_tokens':20,'completion_tokens':20,'total_tokens':40}},request=httpx.Request('POST',url))
httpx.AsyncClient.post=fake_post

