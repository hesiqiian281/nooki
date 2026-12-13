"""Reuse R33 owned-data mount/shutdown, supplying the typed R34 wire."""
from pathlib import Path

root=Path(__file__).resolve().parents[1]
wrapper=(root/'scripts/check-r33-bundle-composition.py').read_text(encoding='utf-8')
wrapper=wrapper.replace('r33-daily-experience-20261112','r34-reply-protocol-20261113').replace('candidate-ph1-r33-daily-experience','candidate-ph1-r34-reply-protocol').replace('ph1-r33-daily-experience','ph1-r34-reply-protocol')
before="exec(compile(source,__file__,'exec'),globals())"
assert wrapper.count(before)==1
extra='''
start=source.index("            raw='确认后再登记<whale_action>'")
end=source.index("            assert card['reminderSource']",start)
assert start>0 and end>start
source=source[:start]+"""            from core import desktop_reply_protocol
            raw=json.dumps({'version':2,'reply':'登记这条合成提醒。','memory':{'intent':'none'},'action':{'tool':'reminder.create','args':{'when':'一分钟后','text':'喝水'}},'sticker':None},ensure_ascii=False)
            decoded=desktop_reply_protocol.decode(raw,allow_action=True)
            _,card,_=await capability.observe(identity,'bundle_request',source,user,decoded.reply,action=decoded.action)
            assert card['status']=='completed',card
"""+source[end:]
source=source.replace("'syntheticReminderCreated':True,","'syntheticReminderCreated':True,'typedProtocolToOriginalHost':True,")
'''
exec(compile(wrapper.replace(before,extra+'\n'+before),__file__,'exec'),globals())
