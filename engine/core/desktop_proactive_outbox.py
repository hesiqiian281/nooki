"""Opt-in, current-desktop-only proactive outbox. No scheduler or generation.
No reminder calls: proactive cancellation cannot cancel scheduled reminders.
"""
from __future__ import annotations
import copy
import uuid
from pathlib import Path
from . import jsonstore
from .desktop_daily_delivery import _stamp, _text


class ProactiveOutbox:
    def __init__(self,path,*,session_id=None):
        self.path=Path(path)
        self.session_id=session_id or uuid.uuid4().hex
        if not isinstance(self.session_id,str) or len(self.session_id)>80:
            raise ValueError('invalid host boot session')

    def _change(self,principal,operation):
        scope=principal.key()
        with jsonstore.lock_for(self.path):
            data=jsonstore.load(self.path,{'version':1,'scopes':{}})
            if not isinstance(data,dict) or data.get('version')!=1 or not isinstance(data.get('scopes'),dict):
                raise ValueError('invalid proactive store')
            if scope not in data['scopes'] and len(data['scopes'])>=128:
                raise ValueError('scope capacity')
            row=data['scopes'].get(scope,{'enabled':False,'quiet_start':22,'quiet_end':8,'cooldown':7200,
                'idle':1800,'epoch':0,'last_activity':0,'last_offered':0,'pending':None,'session':self.session_id})
            restarted=row.get('session')!=self.session_id
            if restarted:
                row.update(session=self.session_id,pending=None,epoch=row['epoch']+1)
            result,changed=operation(row)
            if changed or restarted:
                data['scopes'][scope]=row;jsonstore.dump(self.path,data)
            return copy.deepcopy(result)

    def snapshot(self,principal):
        def op(row):
            return {k:row[k] for k in ('enabled','epoch','quiet_start','quiet_end','cooldown','idle')},False
        return self._change(principal,op)

    def status(self,principal):
        return self.snapshot(principal)

    def configure(self,principal,*,enabled,quiet_start=22,quiet_end=8,cooldown=7200,idle=1800):
        """Only host-confirmed settings may call this; never a model tool."""
        if type(enabled)is not bool or any(type(x)is not int for x in (quiet_start,quiet_end,cooldown,idle)):
            raise ValueError('invalid policy types')
        if not 0<=quiet_start<=23 or not 0<=quiet_end<=23 or cooldown<3600 or idle<600:
            raise ValueError('unsafe policy limits')
        def op(row):
            row.update(enabled=enabled,quiet_start=quiet_start,quiet_end=quiet_end,cooldown=cooldown,idle=idle,
                epoch=row['epoch']+1,pending=None)
            return {'enabled':enabled,'epoch':row['epoch']},True
        return self._change(principal,op)

    def activity(self,principal,*,now):
        now=_stamp(now)
        def op(row):
            row.update(last_activity=max(now,row['last_activity']),pending=None,epoch=row['epoch']+1)
            return {'status':'activity_recorded','epoch':row['epoch']},True
        return self._change(principal,op)

    @staticmethod
    def _allowed(row,now,hour,sleeping,chatting):
        if type(hour)is not int or not 0<=hour<=23 or type(sleeping)is not bool or type(chatting)is not bool:
            raise ValueError('invalid host state')
        start,end=row['quiet_start'],row['quiet_end']
        quiet=start<=hour<end if start<end else hour>=start or hour<end
        return row['enabled'] is True and not sleeping and not chatting and not quiet and now-row['last_activity']>=row['idle']

    def offer(self,principal,text,*,now,local_hour,expected_epoch=None,sleeping=False,chatting=False):
        now=_stamp(now)
        if not isinstance(text,str) or len(text)>280:
            raise ValueError('proactive text exceeds presentation budget')
        def op(row):
            if type(expected_epoch)is not int or expected_epoch!=row['epoch']:
                return {'status':'stale_candidate'},False
            if not self._allowed(row,now,local_hour,sleeping,chatting):
                return {'status':'suppressed'},False
            if row['pending'] or now-row['last_offered']<row['cooldown']:
                return {'status':'cooldown_or_pending'},False
            event={'event_id':uuid.uuid4().hex,'epoch':row['epoch'],'text':_text(text),
                'created':now,'expires':now+300,'status':'queued'}
            row.update(pending=event,last_offered=now)
            return {'status':'queued','event_id':event['event_id']},True
        return self._change(principal,op)

    def pending(self,principal,*,now,local_hour,sleeping=False,chatting=False):
        now=_stamp(now)
        def op(row):
            event=row['pending']
            if event is None:return [],False
            if event['epoch']!=row['epoch'] or now<event['created'] or now>=event['expires'] or not self._allowed(row,now,local_hour,sleeping,chatting):
                row['pending']=None;return [],True
            return [event],False
        return self._change(principal,op)

    def cancel(self,principal):
        def op(row):
            row.update(pending=None,epoch=row['epoch']+1)
            return {'status':'cancelled'},True
        return self._change(principal,op)

    def acknowledge(self,principal,event_id,*,now,local_hour,sleeping=False,chatting=False):
        """Trusted host presentation receipt only, not proof the user read it."""
        now=_stamp(now)
        def op(row):
            event=row['pending']
            if event is None or event['event_id']!=event_id:return {'status':'not_found'},False
            allowed=(event['epoch']==row['epoch'] and event['created']<=now<event['expires']
                and self._allowed(row,now,local_hour,sleeping,chatting))
            row['pending']=None
            return {'status':'presented' if allowed else 'cancelled'},True
        return self._change(principal,op)

    def shared_setup(self,principal,binding,*,qq_previously_enabled=False):
        """Original outbox is the single linked-owner policy and event authority.

        QQ roster remains a separate external-send permission, not a scheduler.
        No model spending permit or money store is created here.
        """
        import re
        if not isinstance(binding,str) or not re.fullmatch(r'[a-f0-9]{64}',binding) or type(qq_previously_enabled)is not bool:
            raise ValueError('invalid shared owner metadata')
        def op(row):
            old=row.get('shared')
            if old and old.get('binding')!=binding:return {'status':'binding_changed'},False
            if old:return {'status':'ready'},False
            row['shared']={'binding':binding,'last_attempt':0,'day':'','count':0,'max_per_day':2,
                'attempt':None,'events':[],'baseline':{k:row[k] for k in ('enabled','quiet_start','quiet_end','cooldown','idle')}}
            row.update(enabled=row['enabled'] or qq_previously_enabled,cooldown=max(10800,row['cooldown']),
                idle=max(1800,row['idle']),pending=None,epoch=row['epoch']+1)
            return {'status':'ready'},True
        return self._change(principal,op)

    def shared_policy(self,principal,binding):
        def op(row):
            s=row.get('shared')
            if not s or s.get('binding')!=binding:return None,False
            return {**{k:row[k] for k in ('enabled','epoch','quiet_start','quiet_end','cooldown','idle')},
                'sharedOwner':True,'max_per_day':s['max_per_day'],'last_activity':row['last_activity']},False
        return self._change(principal,op)

    def shared_configure(self,principal,binding,*,enabled,policy=None):
        """Same original management operation; policy never grants QQ send rights."""
        keys={'quiet_start','quiet_end','cooldown','idle','max_per_day'}
        if type(enabled)is not bool:raise ValueError('invalid shared switch')
        if policy is not None and (type(policy)is not dict or set(policy)!=keys
                or any(type(v)is not int for v in policy.values())
                or not 0<=policy['quiet_start']<=23 or not 0<=policy['quiet_end']<=23
                or policy['quiet_start']==policy['quiet_end']
                or not 10800<=policy['cooldown']<=7*86400 or not 1800<=policy['idle']<=7*86400
                or not 1<=policy['max_per_day']<=24):raise ValueError('invalid shared policy')
        def op(row):
            s=row.get('shared')
            if not s or s.get('binding')!=binding:raise ValueError('shared owner changed')
            if policy is not None:
                row.update({k:v for k,v in policy.items() if k!='max_per_day'})
                s['max_per_day']=policy['max_per_day']
            row.update(enabled=enabled,epoch=row['epoch']+1,pending=None)
            return {'enabled':enabled,'epoch':row['epoch']},True
        return self._change(principal,op)

    def shared_claim(self,principal,binding,*,now,local_hour,day,desktop_present,qq_authorized,sleeping=False,chatting=False,context=None):
        """Both existing ticks claim the same event before any model or send."""
        import re
        now=_stamp(now)
        if type(desktop_present)is not bool or type(qq_authorized)is not bool or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',day or ''):
            raise ValueError('invalid shared host state')
        def op(row):
            s=row.get('shared')
            if not s or s.get('binding')!=binding:return {'status':'not_authorized'},False
            attempt=s.get('attempt');changed=False
            if attempt and attempt['status'] in {'generating','queued','sending'} and (
                    attempt['session']!=self.session_id or now>=attempt['expires']):
                if attempt['status']=='generating':s['count']+=1
                outcome='expired' if attempt['status']=='queued' else 'unknown'
                attempt.update(status=outcome,text=None);row['pending']=None;changed=True
                for record in s['events']:
                    if record['event_id']==attempt['event_id']:record.update(status=outcome,settled=now)
            if not self._allowed(row,now,local_hour,sleeping,chatting):return {'status':'suppressed'},changed
            if attempt and attempt['status'] in {'generating','queued','sending'}:return {'status':'inflight'},changed
            if now-s['last_attempt']<row['cooldown']:return {'status':'cooldown_or_changed'},changed
            if s['day']!=day:s.update(day=day,count=0);changed=True
            if s['count']>=s['max_per_day'] or len(s['events'])>=2048:return {'status':'suppressed'},changed
            destination='desktop' if desktop_present else 'qq_private' if qq_authorized else None
            if destination is None:return {'status':'suppressed'},changed
            event={'event_id':uuid.uuid4().hex,'epoch':row['epoch'],'destination':destination,'created':now,
                'expires':now+120,'status':'generating','session':self.session_id,'text':None,'context':context}
            s.update(attempt=event,last_attempt=now)
            s['events'].append({k:event[k] for k in ('event_id','destination','created','status','session')})
            return {**event,'status':'reserved'},True
        return self._change(principal,op)

    def shared_guard(self,principal,binding,event_id,*,now):
        now=_stamp(now)
        def op(row):
            s=row.get('shared') or {};event=s.get('attempt')
            return bool(row['enabled'] and s.get('binding')==binding and event and event['event_id']==event_id
                and event['session']==self.session_id and event['epoch']==row['epoch']
                and event['status']=='generating' and now<event['expires']),False
        return self._change(principal,op)

    def shared_finish(self,principal,binding,event_id,*,now,worth,text=None):
        """No new call on decline, unknown, restart or an invalidated candidate."""
        now=_stamp(now)
        if type(worth)is not bool:raise ValueError('invalid worth decision')
        if worth and (not isinstance(text,str) or not text.strip() or len(text)>280):raise ValueError('invalid shared text')
        def op(row):
            s=row.get('shared') or {};event=s.get('attempt')
            if not event or s.get('binding')!=binding or event['event_id']!=event_id:return {'status':'discarded'},False
            if event['status']!='generating':return {'status':event['status']},False
            live=(row['enabled'] and event['session']==self.session_id and event['epoch']==row['epoch'] and now<event['expires'])
            status='discarded' if not live else 'declined' if not worth else 'queued' if event['destination']=='desktop' else 'sending'
            event.update(status=status,text=_text(text) if worth and live else None)
            if status in {'queued','sending'}:
                s['count']+=1;event['expires']=now+300
            for record in s['events']:
                if record['event_id']==event_id:record['status']=status
            if status=='queued':row['pending']=dict(event)
            return dict(event),True
        return self._change(principal,op)

    def shared_delivery_live(self,principal,binding,event_id,*,now):
        now=_stamp(now)
        def op(row):
            s=row.get('shared') or {};event=s.get('attempt')
            return bool(s.get('binding')==binding and event and event['event_id']==event_id
                and event['session']==self.session_id and event['epoch']==row['epoch']
                and event['status'] in {'queued','sending'} and now<event['expires']),False
        return self._change(principal,op)

    def shared_settle(self,principal,binding,event_id,*,now,status):
        if status not in {'unknown','delivered','presented','discarded','expired'}:raise ValueError('invalid shared outcome')
        now=_stamp(now)
        def op(row):
            s=row.get('shared') or {};event=s.get('attempt')
            if not event or s.get('binding')!=binding or event['event_id']!=event_id:return {'status':'not_found'},False
            if event['status'] not in {'generating','queued','sending'}:return {'status':event['status']},False
            if status=='delivered' and event['status']!='sending' or status=='presented' and event['status']!='queued':
                return {'status':'not_ready'},False
            # Delivery uncertainty consumes that one event; never re-route it.
            if status=='unknown' and event['status']=='generating':s['count']+=1
            event.update(status=status,text=None);row['pending']=None
            for record in s['events']:
                if record['event_id']==event_id:record.update(status=status,settled=now)
            return {'status':status},True
        return self._change(principal,op)

    def shared_pending(self,principal,binding,*,now,local_hour,desktop_present,sleeping=False,chatting=False,context=None):
        now=_stamp(now)
        def op(row):
            s=row.get('shared') or {};event=s.get('attempt')
            if s.get('binding')!=binding or not event or event['status']!='queued':return [],False
            if (not desktop_present or event['epoch']!=row['epoch'] or event['session']!=self.session_id
                    or event.get('context')!=context
                    or event['destination']!='desktop' or now>=event['expires']
                    or not self._allowed(row,now,local_hour,sleeping,chatting)):
                event.update(status='discarded',text=None);row['pending']=None
                for record in s['events']:
                    if record['event_id']==event['event_id']:record['status']='discarded'
                return [],True
            return [dict(event)],False
        return self._change(principal,op)
