"""Synthetic privacy/projection checks; no application imports or user files."""
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent/'lib'))
import relation_metadata_projection as p

class Checks(unittest.TestCase):
    def test_body_is_never_decoded_or_retained(self):
        raw=json.dumps({'secret':{'body':'PRIVATE_BODY_秘密'*200},'wanted':{'a':12,'t':34}},ensure_ascii=False).encode()
        original=json.loads
        def decode(value,*a,**kw):
            self.assertNotIn(b'PRIVATE_BODY',bytes(value) if not isinstance(value,str) else value.encode())
            return original(value,*a,**kw)
        with patch.object(p.json,'loads',side_effect=decode):result=p.Projection(io.BytesIO(raw)).project({'wanted':{'a':True,'t':True}})
        self.assertEqual(result,{'wanted':{'a':12,'t':34}})
    def test_index_projection_skips_other_numeric_records(self):
        raw=b'{"records":[{"a":999,"body":"SECRET"},{"a":23}]}'
        value=p.Projection(io.BytesIO(raw)).project({'records':lambda i:{'a':True} if i==1 else None})
        self.assertEqual(value,{'records':[None,{'a':23}]})
    def test_count_does_not_decode_bodies(self):
        x=p.Projection(io.BytesIO(b'{"h":[{"body":"SECRET"},"OTHER",3]}'))
        self.assertEqual(x.project({'h':p.COUNT}),{'h':3});self.assertEqual(x.decoded,1)
    def test_selected_duplicate_refuses(self):
        with self.assertRaises(p.ProjectionError):p.Projection(io.BytesIO(b'{"a":1,"a":2}')).project({'a':True})
    def test_escapes_and_utf8_metadata(self):
        raw=json.dumps({'name':'合成"角色','skip':'\\"SECRET'},ensure_ascii=False).encode()
        self.assertEqual(p.Projection(io.BytesIO(raw)).project({'name':True}),{'name':'合成"角色'})
    def test_invalid_or_truncated_data_refuses_without_excerpt(self):
        for raw in (b'{"a":',b'{"a":SECRET}',b'{"a":NaN}',b'{"a":1}extra'):
            with self.assertRaises(p.ProjectionError) as caught:p.Projection(io.BytesIO(raw)).project({'a':True})
            self.assertNotIn('SECRET',str(caught.exception))
    def test_unselected_arrays_and_nested_strings(self):
        raw=b'{"skip":[{"deep":["x",{"y":"z"}]}],"a":true}'
        self.assertEqual(p.Projection(io.BytesIO(raw)).project({'a':True}),{'a':True})
    def test_metadata_string_limit_refuses(self):
        with self.assertRaises(p.ProjectionError):p.Projection(io.BytesIO(json.dumps({'a':'x'*5000}).encode())).project({'a':True})
    def test_leading_spaces_in_metadata_are_not_silently_changed(self):
        self.assertEqual(p.Projection(io.BytesIO(b'{"name":"  role"}')).project({'name':True}),{'name':'  role'})
    def test_trailing_comma_is_not_accepted(self):
        for raw in (b'{"a":1,}',b'{"a":[1,]}'):
            with self.assertRaises(p.ProjectionError):p.Projection(io.BytesIO(raw)).project({'a':True})
unittest.main(verbosity=2)
