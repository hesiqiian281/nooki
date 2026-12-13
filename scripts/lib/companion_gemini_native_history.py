"""Bounded native history for the isolated four-turn experiment, not a live sender."""
import copy
import json
from pathlib import Path

import companion_ab_experiment as ab
import companion_gemini_native as native
import companion_gemini_display_compare as display


class NativeHistory:
    def __init__(self, folder, chain_id, *, display_policy='exact'):
        self.folder = Path(folder)
        self.owner = dict(chainId=chain_id, model=native.MODEL, endpoint=native.ENDPOINT)
        ab.require(display_policy in ('exact',display.POLICY),'native_history_display_policy')
        self.display_policy=display_policy
        if display_policy!='exact':self.owner['displayPolicy']=display_policy
        ab.require(isinstance(chain_id,str) and 1 <= len(chain_id) <= 120, 'native_history_chain_invalid')
        self.folder.mkdir(parents=True,exist_ok=True)
        ab.contained(self.folder,self.folder)

    @staticmethod
    def _current(request):
        content=request['contents'][-1]
        ab.require(content.get('role')=='user' and len(content.get('parts',[]))==1
                   and set(content['parts'][0])=={'text'}, 'native_history_current_shape')
        text=ab.decode(content['parts'][0]['text'])['current_request']
        ab.require(isinstance(text,str) and text, 'native_history_current_text')
        return text

    @staticmethod
    def _prefix(records):
        result=[]
        for record in records:
            result.extend([copy.deepcopy(record['request']['contents'][-1]),
                           copy.deepcopy(record['response']['candidates'][0]['content'])])
        return result

    def load(self):
        paths=sorted(self.folder.glob('turn-*.json'))
        ab.require(len(paths)<=4 and [p.name for p in paths]==
                   [f'turn-{i+1:02}.json' for i in range(len(paths))], 'native_history_sequence')
        records=[]
        for index,path in enumerate(paths):
            record=ab.read_json(ab.contained(self.folder,path))
            ab.require(record.get('schema')==1 and record.get('owner')==self.owner and record.get('index')==index
                and record.get('recordSHA256')==ab.digest({k:v for k,v in record.items() if k!='recordSHA256'}),
                'native_history_binding_changed')
            request=record['request']
            ab.require(request['contents'][:-1]==self._prefix(records)
                and self._current(request)==record['userText']
                and record['requestSHA256']==ab.digest(request), 'native_history_request_changed')
            metadata={}
            result=native.from_native(record['response'],native_metadata=metadata)
            ab.require(result==record['result'] and metadata==record['nativeMetadata'],
                       'native_history_response_changed')
            if self.display_policy!='exact':
                compared=display.compare(ab.decode(result['content'])['reply'],record['displayComparison']['visibleReply'])
                ab.require(compared==record['displayComparison'],'native_history_display_changed')
            records.append(record)
        return records

    def _visible(self,record):
        if self.display_policy=='exact':return ab.decode(record['result']['content'])['reply']
        return record['displayComparison']['visibleReply']

    def request(self, desktop_payload):
        records=self.load()
        ab.require(len(records)<4, 'native_history_four_turns_only')
        base=native.to_native(desktop_payload)
        messages=desktop_payload['messages']
        ab.require(len(messages)==len(records)*2+2, 'native_history_missing_or_extra_turn')
        for index,record in enumerate(records):
            user,assistant=messages[1+index*2:3+index*2]
            ab.require(user['content']==record['userText']
                and ab.decode(assistant['content'])['reply']==self._visible(record),
                'native_history_visible_projection_changed')
        # Keep original user source packages and whole native model content. Do
        # not reconstruct signed model parts from the desktop's visible text.
        base['contents']=self._prefix(records)+[base['contents'][-1]]
        ab.require(len(json.dumps(base,ensure_ascii=False).encode('utf-8'))<=native.LIMITS['maxPayloadBytes'],
                   'native_history_payload_too_large')
        return base

    def append(self, request, raw_response, visible_history):
        records=self.load(); index=len(records)
        ab.require(index<4 and request['contents'][:-1]==self._prefix(records), 'native_history_append_order')
        response=ab.decode(raw_response) if isinstance(raw_response,(str,bytes)) else copy.deepcopy(raw_response)
        metadata={};result=native.from_native(response,native_metadata=metadata)
        user_text=self._current(request)
        expected=[]
        for record in records:
            expected.extend([('user',record['userText']),
                             ('assistant',self._visible(record))])
        raw_reply=ab.decode(result['content'])['reply']
        compared=None
        if self.display_policy!='exact':
            ab.require(len(visible_history)==2*(index+1),'native_history_visible_commit_changed')
            compared=display.compare(raw_reply,visible_history[-1]['content'])
        expected.extend([('user',user_text),('assistant',compared['visibleReply'] if compared else raw_reply)])
        ab.require([(r['role'],r['content']) for r in visible_history]==expected,
                   'native_history_visible_commit_changed')
        record=dict(schema=1,owner=self.owner,index=index,userText=user_text,
            request=copy.deepcopy(request),requestSHA256=ab.digest(request),response=response,
            result=result,nativeMetadata=metadata)
        if compared is not None:record['displayComparison']=compared
        record['recordSHA256']=ab.digest(record)
        ab.write_new(self.folder/f'turn-{index+1:02}.json',record)
        ab.require(self.load()==records+[record], 'native_history_reload_changed')
        return copy.deepcopy(record)
