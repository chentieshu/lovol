import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectMode } from '../src/intent.js';
import { chatParts, mediaItem, collectMedia } from './outputs.js';
import { normalizeTask } from './index.js';

const base = 'https://api.example.test';

test('direct generation requests select a media route while questions and writing stay in chat', () => {
  for (const phrase of ['帮我生成一个视频','直接出视频，不要连环画','请生成 8 秒的擂台对打视频','make a video of an ocean','图生视频']) {
    assert.equal(detectMode(phrase),'video',phrase);
  }
  for (const phrase of ['做一张写实的擂台对打图','给我画一张猫的图','制作视频封面','generate a photo of an apple']) {
    assert.equal(detectMode(phrase),'image',phrase);
  }
  for (const phrase of ['怎么生成视频','写一份视频脚本','不要做视频','帮我向 Muse 团队反馈视频不可用','生成视频的提示词','你能生成视频吗？','解释这段代码']) {
    assert.equal(detectMode(phrase),'chat',phrase);
  }
});

test('multi-part chat handles text, images, audio, downloadable files and JSON', () => {
  const data = chatParts({ choices: [{message:{content:[
    {type:'text',text:'你好'}, {type:'image_url',image_url:{url:base+'/v1/media/a.png'}},
    {type:'audio',url:'/v1/media/song.mp3'}, {type:'file',url:'https://cdn.example.org/p.pdf'}
  ]}}]}, base);
  assert.equal(data.text,'你好');
  assert.deepEqual(data.media.map(x=>x.kind),['image','audio','file']);
  assert.equal(data.media[0].url,'/api/media/a.png');
  assert.match(chatParts({choices:[{message:{content:{a:1}}}]}).text,/"a": 1/);
  assert.equal(chatParts({type:'response.output_text.delta',delta:'片段'}).text,'片段');
  assert.equal(chatParts({candidates:[{content:{parts:[{text:'A'},{text:'B'}]}}]}).text,'AB');
  assert.equal(chatParts({type:'content_block_delta',delta:{text:'ok'}}).text,'ok');
});

test('unsafe links and active inline formats are rejected', () => {
  for (const value of ['javascript:alert(1)','data:text/html;base64,YQ==','data:image/svg+xml;base64,YQ==','http://bad.example/image.jpg','https://user:pass@example.org/x','/api/admin/users']) {
    assert.equal(mediaItem(value,base),null);
  }
  assert.equal(collectMedia({data:[{b64_json:'iVBORw0KGgo='}]},base)[0].url,'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(collectMedia({url:'/v1/media/a.png',result:{url:'/v1/media/a.png'}},base).length,1);
});

test('task aliases, progress, completed files and failures are distinct', () => {
  assert.deepEqual(normalizeTask('video',{state:'pending',task_id:'j1',progress:22},base), {id:'j1',status:'queued',progress:22});
  assert.equal(normalizeTask('video',{state:'SUCCESS',video:{url:'/v1/media/a.mp4'}},base).url,'/api/media/a.mp4');
  assert.equal(normalizeTask('image',{status:'done',output:['/v1/media/a.png','/v1/media/b.png']},base).media.length,2);
  assert.equal(normalizeTask('image',{status:'completed'},base).status,'failed');
  for (const [detail,match] of [['region restricted',/地区/],['quota exceeded',/额度/],['policy',/审核/],['no account',/账号/]]) {
    const result = normalizeTask('video',{status:'failed',error:detail+' private'},base);
    assert.match(result.error,match);
    assert.doesNotMatch(result.error,/private/);
  }
});
