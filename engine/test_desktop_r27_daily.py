import base64
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from core.desktop_daily_delivery import Principal
from core.desktop_sticker_assets import StickerAssets
from core.desktop_proactive_outbox import ProactiveOutbox


class R27DailyTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.now=1800000000
        self.p=Principal('local-user','p_12345678','desktop:local-user:persona:p_12345678')
        self.other=Principal('local-user','p_87654321','desktop:local-user:persona:p_87654321')
        self.out=ProactiveOutbox(self.root/'proactive.json')

    def asset(self):
        stream=io.BytesIO();Image.new('RGB',(2,2),'blue').save(stream,format='PNG');raw=stream.getvalue()
        (self.root/'owned.png').write_bytes(raw)
        return raw,{'happy':{'file':'owned.png','sha256':hashlib.sha256(raw).hexdigest()}}

    def offer(self,**kw):
        return self.out.offer(self.p,'独立离线样例',now=self.now,local_hour=12,expected_epoch=self.out.snapshot(self.p)['epoch'],**kw)

    def test_static_raster_catalog_bytes(self):
        raw,manifest=self.asset();payload=StickerAssets(self.root,manifest).payload('happy')
        self.assertEqual(payload['mime'],'image/png');self.assertEqual(base64.b64decode(payload['base64']),raw)
        self.assertNotIn('file',payload)

    def test_paths_unknown_hash_svg_rejected(self):
        raw,manifest=self.asset()
        for path in ('../secret','C:/secret','/secret','file:///secret','a\\b'):
            with self.subTest(path=path),self.assertRaises(ValueError):
                StickerAssets(self.root,{'x':{'file':path,'sha256':'0'*64}})
        with self.assertRaises(ValueError):StickerAssets(self.root,manifest).payload('unknown')
        (self.root/'owned.png').write_bytes(b'changed')
        with self.assertRaises(ValueError):StickerAssets(self.root,manifest).payload('happy')
        svg=b'<svg xmlns="http://www.w3.org/2000/svg"><script>bad</script></svg>'
        (self.root/'x.svg').write_bytes(svg)
        with self.assertRaises(Exception):StickerAssets(self.root,{'x':{'file':'x.svg','sha256':hashlib.sha256(svg).hexdigest()}}).payload('x')

    def test_asset_size_and_pixels(self):
        raw,manifest=self.asset()
        with patch('core.desktop_sticker_assets.MAX_BYTES',1),self.assertRaises(ValueError):
            StickerAssets(self.root,manifest).payload('happy')
        with patch('core.desktop_sticker_assets.MAX_PIXELS',1),self.assertRaises(ValueError):
            StickerAssets(self.root,manifest).payload('happy')

    def test_default_off_no_file_or_external_action(self):
        self.assertFalse(self.out.snapshot(self.p)['enabled'])
        self.assertEqual(self.offer()['status'],'suppressed')
        self.assertFalse((self.root/'proactive.json').exists())

    def test_opt_in_queued_only_current_scope(self):
        self.out.configure(self.p,enabled=True);result=self.offer()
        self.assertEqual(result['status'],'queued')
        self.assertEqual(self.out.pending(self.other,now=self.now,local_hour=12),[])
        rows=self.out.pending(self.p,now=self.now,local_hour=12)
        self.assertEqual(rows[0]['event_id'],result['event_id'])
        self.assertEqual(rows,ProactiveOutbox(self.root/'proactive.json',session_id=self.out.session_id).pending(self.p,now=self.now,local_hour=12))
        self.assertEqual(self.out.acknowledge(self.p,result['event_id'],now=self.now,local_hour=12)['status'],'presented')
        self.assertEqual(self.out.pending(self.p,now=self.now,local_hour=12),[])
        self.assertEqual(self.offer()['status'],'cooldown_or_pending')

    def test_activity_disable_and_cancel_invalidate(self):
        self.out.configure(self.p,enabled=True);result=self.offer()
        self.out.activity(self.p,now=self.now)
        self.assertEqual(self.out.pending(self.p,now=self.now,local_hour=12),[])
        self.assertEqual(self.out.acknowledge(self.p,result['event_id'],now=self.now,local_hour=12)['status'],'not_found')
        old_epoch=self.out.snapshot(self.p)['epoch'];self.out.cancel(self.p)
        self.assertEqual(self.out.offer(self.p,'旧生成',now=self.now+4000,local_hour=12,expected_epoch=old_epoch)['status'],'stale_candidate')
        self.out.configure(self.p,enabled=False)
        self.assertFalse(self.out.snapshot(self.p)['enabled'])

    def test_sleep_chat_quiet_hour_rechecked_at_presentation(self):
        for flags in ({'sleeping':True},{'chatting':True},{'local_hour':23}):
            with self.subTest(flags=flags):
                out=ProactiveOutbox(self.root/('p'+str(len(str(flags)))+str(list(flags)[0])+'.json'))
                out.configure(self.p,enabled=True)
                result=out.offer(self.p,'样例',now=self.now,local_hour=12,expected_epoch=out.snapshot(self.p)['epoch'])
                args=dict(now=self.now,local_hour=12);args.update(flags)
                self.assertEqual(out.pending(self.p,**args),[])
                self.assertEqual(out.acknowledge(self.p,result['event_id'],**args)['status'],'not_found')

    def test_no_restart_catchup_and_rollback_clock(self):
        self.out.configure(self.p,enabled=True);self.offer()
        self.assertEqual(self.out.pending(self.p,now=self.now+301,local_hour=12),[])
        later=self.now+8000
        self.out.offer(self.p,'另一个',now=later,local_hour=12,expected_epoch=self.out.snapshot(self.p)['epoch'])
        self.assertEqual(self.out.pending(self.p,now=later-1,local_hour=12),[])

    def test_write_failure_does_not_claim_offer(self):
        self.out.configure(self.p,enabled=True)
        with patch('core.desktop_proactive_outbox.jsonstore.dump',side_effect=OSError('owned')):
            with self.assertRaises(OSError):self.offer()
        self.assertEqual(self.out.pending(self.p,now=self.now,local_hour=12),[])

    def test_new_boot_session_discards_old_pending_but_preserves_setting(self):
        enabled=self.out.configure(self.p,enabled=True);self.offer()
        restarted=ProactiveOutbox(self.root/'proactive.json')
        current=restarted.status(self.p)
        self.assertTrue(current['enabled']);self.assertGreater(current['epoch'],enabled['epoch'])
        self.assertEqual(restarted.pending(self.p,now=self.now+1,local_hour=12),[])
        self.assertEqual(restarted.activity(self.p,now=self.now+2)['epoch'],current['epoch']+1)

    def test_truncated_jpeg_and_damaged_later_gif_frame_rejected(self):
        from core.desktop_sticker_assets import validate_raster
        stream=io.BytesIO();Image.new('RGB',(32,32),'green').save(stream,format='JPEG')
        with self.assertRaises(ValueError):validate_raster(stream.getvalue()[:-10])
        frames=[Image.new('RGB',(32,32),color) for color in ('red','green','blue')]
        stream=io.BytesIO();frames[0].save(stream,format='GIF',save_all=True,append_images=frames[1:],duration=50,loop=0)
        raw=stream.getvalue()
        self.assertEqual(validate_raster(raw),'image/gif')
        with self.assertRaises(ValueError):validate_raster(raw[:-10])

    def test_cumulative_frame_decode_budget(self):
        from core.desktop_sticker_assets import validate_raster
        frames=[Image.new('RGB',(3,3),color) for color in ('red','blue')]
        stream=io.BytesIO();frames[0].save(stream,format='GIF',save_all=True,append_images=frames[1:])
        with patch('core.desktop_sticker_assets.MAX_DECODED_PIXELS',10),self.assertRaises(ValueError):
            validate_raster(stream.getvalue())

    def test_proactive_presentation_text_bound(self):
        self.out.configure(self.p,enabled=True);epoch=self.out.status(self.p)['epoch']
        with self.assertRaises(ValueError):self.out.offer(self.p,'字'*281,now=self.now,local_hour=12,expected_epoch=epoch)
        self.assertEqual(self.out.offer(self.p,'字'*280,now=self.now,local_hour=12,expected_epoch=epoch)['status'],'queued')
