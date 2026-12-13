"""Opaque signature metadata, saved original response replay and strict refusal cases."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_native as native
from test_companion_gemini_native import response, envelope

RAW = ROOT/'.runtime-cache/companion-ab-experiment/native-c1-e6ef4bd74d8a4976ae7fa00c8ae3ba16/response.http.bin'
RAW_SHA = 'ba7c8e8cb795a4701f61045517a67b083e8d77b17186381c8856a242fe626920'


class SignatureTests(unittest.TestCase):
    def test_saved_response_visible_body_and_signature_position_preserved(self):
        raw = RAW.read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), RAW_SHA)
        metadata = {}
        result = native.from_native(raw, native_metadata=metadata)
        obj = ab.decode(raw)
        parts = obj['candidates'][0]['content']['parts']
        self.assertEqual(result['content'], ''.join(p['text'] for p in parts
            if 'text' in p and p.get('thought') is not True))
        self.assertEqual(result['completion_tokens'], 291)
        self.assertEqual(metadata['signatures'], [dict(partIndex=5, partKind='standalone',
            value=parts[5]['thoughtSignature'])])
        self.assertEqual(metadata['thoughtPartIndices'], [0])
        self.assertEqual(metadata['sourceContentSHA256'], ab.digest(obj['candidates'][0]['content']))
        self.assertEqual(hashlib.sha256(metadata['signatures'][0]['value'].encode()).hexdigest(),
                         '01895a508c2c0ebf39b74a25a41a54f4320d225b7f875db162ce51a5e80dafc4')
        self.assertEqual(hashlib.sha256(RAW.read_bytes()).hexdigest(), RAW_SHA)

    def test_signature_only_and_attached_values_are_opaque_not_reply(self):
        for attached in (False, True):
            obj = response()
            value = 'OWNED_OPAQUE\n  +=/ DO_NOT_EXECUTE'
            if attached:
                obj['candidates'][0]['content']['parts'][1]['thoughtSignature'] = value
                index = 1
            else:
                obj['candidates'][0]['content']['parts'].append(dict(thoughtSignature=value))
                index = 3
            before = copy.deepcopy(obj)
            metadata = {}
            result = native.from_native(obj, native_metadata=metadata)
            self.assertEqual(json.loads(result['content']), envelope())
            self.assertNotIn(value, result['content'])
            self.assertEqual(metadata['signatures'], [dict(partIndex=index,
                partKind='text' if attached else 'standalone', value=value)])
            self.assertEqual(obj, before)
            metadata['signatures'][0]['value'] = 'OWNED_MUTATION'
            self.assertEqual(obj, before)

    def test_signed_response_requires_explicit_empty_metadata_sink(self):
        obj = response();obj['candidates'][0]['content']['parts'].append(dict(thoughtSignature='OWNED'))
        with self.assertRaisesRegex(ab.Denied, 'native_signature_metadata_sink_required'):
            native.from_native(obj)
        for sink in ([], {'old': 'other response'}, 'OWNED'):
            with self.subTest(sink=sink), self.assertRaises(ab.Denied):
                native.from_native(obj, native_metadata=sink)

    def test_bad_signatures_and_unknown_fields_still_denied(self):
        for value in (None, False, 42, {}, [], '', 'X'*128001):
            obj = response();obj['candidates'][0]['content']['parts'].append(dict(thoughtSignature=value))
            metadata = {}
            with self.subTest(valueType=type(value).__name__), self.assertRaises(ab.Denied):
                native.from_native(obj, native_metadata=metadata)
            self.assertEqual(metadata, {})
        for part in ({'thoughtSignature':'OWNED','functionCall':{}},
                     {'thoughtSignature':'OWNED','unknown':1},
                     {'thoughtSignature':'OWNED','thought':True}):
            obj = response();obj['candidates'][0]['content']['parts'].append(part)
            with self.assertRaises(ab.Denied):native.from_native(obj, native_metadata={})

    def test_signatures_never_bypass_json_memory_usage_or_stop_checks(self):
        invalid = []
        invalid.append(response('{"reply":"bad\nliteral"}'))
        obj = response();obj['candidates'][0]['finishReason']='MAX_TOKENS';invalid.append(obj)
        obj = response();obj['usageMetadata'].pop('thoughtsTokenCount');invalid.append(obj)
        obj = response();obj['usageMetadata'].update(candidatesTokenCount=1200,thoughtsTokenCount=7,totalTokenCount=1307);invalid.append(obj)
        obj = envelope();obj['memory']['intent']='remember';invalid.append(response(json.dumps(obj)))
        for obj in invalid:
            obj['candidates'][0]['content']['parts'].append(dict(thoughtSignature='OWNED'))
            metadata = {}
            with self.assertRaises(ab.Denied):native.from_native(obj, native_metadata=metadata)
            self.assertEqual(metadata, {})

    def test_multiple_signatures_keep_original_order_without_merging(self):
        obj = response();parts=obj['candidates'][0]['content']['parts']
        parts[0]['thoughtSignature']='OWNED_THOUGHT_SIGNATURE'
        parts[1]['thoughtSignature']='OWNED_TEXT_SIGNATURE'
        parts.append(dict(thoughtSignature='OWNED_SEPARATE_SIGNATURE'))
        metadata = {}; result=native.from_native(obj,native_metadata=metadata)
        self.assertEqual([s['partIndex'] for s in metadata['signatures']],[0,1,3])
        self.assertEqual([s['value'] for s in metadata['signatures']],
                         ['OWNED_THOUGHT_SIGNATURE','OWNED_TEXT_SIGNATURE','OWNED_SEPARATE_SIGNATURE'])
        self.assertEqual(json.loads(result['content']),envelope())
