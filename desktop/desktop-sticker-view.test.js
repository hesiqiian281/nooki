'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const view=require('../ui/desktop-sticker-view');
test('only host-matching safe raster payload becomes data URL',()=>{
 const good={asset_id:'happy',mime:'image/png',base64:'YWJj'};
 assert.equal(view.source(good,'happy'),'data:image/png;base64,YWJj');
 for(const bad of [{...good,asset_id:'other'},{...good,mime:'image/svg+xml'},{...good,base64:'https://x'},{...good,base64:''}])assert.throws(()=>view.source(bad,'happy'));
});
test('present uses only validated host payload, never innerHTML',async()=>{
 const images=[],container={appendChild:x=>images.push(x)},document={createElement:tag=>({tag,addEventListener(){}})};
 const image=await view.present(container,'happy',async()=>({asset_id:'happy',mime:'image/png',base64:'YWJj'}),document);
 assert.equal(images.length,1);assert.equal(image.tag,'img');assert.equal(image.alt,'表情');assert.equal(image.innerHTML,undefined);
 await assert.rejects(view.present(container,'happy',async()=>({asset_id:'happy',mime:'text/html',base64:'YWJj'}),document));
 assert.equal(images.length,1);
});
