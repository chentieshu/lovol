import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.js';

const origin = 'https://lvovl.ai';
const base = 'https://api.example.com';
const messages = [{ role: 'user', content: 'hello' }];

async function app(t, respond) {
  const admin = { id: 'u1', email: 'admin@example.com', role: 'admin' };
  const account = { ...admin };
  const events = new Map();
  const leases = new Map();
  let settings;
  const env = {
    ADMIN_EMAIL: admin.email, DATA_KEY: btoa('x'.repeat(32)),
    DB: { batch: statements => Promise.all(statements.map(s=>s.run())), prepare(sql) {
      return {
        bind(...args) { this.args = args; return this; },
        async first() {
          if (sql.includes('FROM sessions')) return account;
          if (sql.includes('FROM app_settings')) return settings;
          const event = events.get(this.args[0]);
          return event && event.user === this.args[1] ? event : null;
        },
        async run() {
          const [a,b,c,d,e,f,g,h] = this.args;
          if (sql.includes('INSERT INTO rate_limits')) {
            if (leases.get(a)>c) return {meta:{changes:0}};
            leases.set(a,b);
            return {meta:{changes:1}};
          }
          if (sql.includes('INSERT INTO app_settings')) settings = { base_url: a, encrypted_key: b };
          if (sql.includes('INSERT INTO usage_events')) events.set(a, { user:b, kind:c, input:d, output:e, tokens:[f,g], status:h });
          if (sql.includes('UPDATE usage_events') && events.get(c)?.status === 202) events.get(c).status = a;
        }
      };
    } }
  };
  const request = (path, data, headers = {}) => worker.fetch(new Request(origin + '/api/' + path, {
    method: !data ? 'GET' : path === 'admin/settings' ? 'PUT' : 'POST',
    headers: { Origin: origin, Cookie: 'lvovl_session=' + 'a'.repeat(64), 'Content-Type':'application/json', ...headers },
    body: JSON.stringify(data)
  }), env, { waitUntil() {} });
  assert.equal((await request('admin/settings', { baseUrl:base + '/v1', apiKey:'dummy-key' })).status, 200);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const call = { url, headers: new Headers(init.headers), body: init.body && JSON.parse(init.body), redirect:init.redirect };
    calls.push(call);
    return respond(call);
  });
  return { request, calls, account, events };
}

test('async image survives resume and polling only updates one usage event', async t => {
  const { request, calls, account, events } = await app(t, ({body}) => Response.json(body ?
    { id:'img_1', status:'queued' } : { status:'completed', data:[{ url:'http://api.example.com/v1/media/a.webp' }] }));
  const reference_image = 'data:image/png;base64,iVBORw0KGgo=';
  const task = await request('image', { prompt:'a', size:'4:3', async:true, reference_image });
  assert.equal((await task.json()).id, 'img_1');
  assert.equal(calls[0].url, base + '/v1/images/tasks');
  assert.equal(calls[0].body.reference_image, reference_image);
  assert.equal(calls[0].body.size, '4:3');
  assert.equal([...events.values()][0].status, 202);
  account.id = 'u2';
  assert.equal((await request('image/img_1')).status, 404);
  assert.equal(calls.length, 1);
  account.id = 'u1';
  for (let i=0; i<2; i++) assert.equal((await (await request('image/img_1')).json()).url, '/api/media/a.webp');
  assert.equal(events.size, 1);
  assert.equal([...events.values()][0].status, 200);
});

test('missing async endpoint falls back once, never after an ambiguous failure', async t => {
  let status = 405;
  const { request, calls } = await app(t, ({url}) => url.endsWith('/tasks') ? new Response(null,{status}) :
    Response.json({ data:[{url:'/v1/media/p.png'}] }));
  const params = { prompt:'a', async:true };
  assert.equal((await (await request('image', params)).json()).url, '/api/media/p.png');
  assert.equal(calls[1].url, base + '/v1/images/generations');
  status = 504;
  assert.equal((await request('image', params)).status, 503);
  assert.equal(calls.length, 3);
});

test('video supports two success states, top-level links and authenticated Range content', async t => {
  let result = { status:'succeeded', url:'/v1/media/v.mp4' };
  const {request,calls} = await app(t, ({url,body}) => url.endsWith('/content') ?
    new Response('AB', {status:206, headers:{'Content-Type':'video/mp4','Content-Range':'bytes 0-1/10'}}) :
    Response.json(body ? { id:'task_1', status:'queued' } : result));
  await request('video', {prompt:'x',duration:10,size:'9:16'});
  assert.equal(calls[0].body.duration, 10);
  assert.equal((await (await request('video/task_1')).json()).result.url,'/api/media/v.mp4');
  result = { status:'completed', result:{url:'https://other.example.com/a.mp4'} };
  assert.equal((await (await request('video/task_1')).json()).url, '/api/video/task_1/content');
  const response = await request('video/task_1/content', undefined, {Range:'bytes=0-1'});
  assert.equal(response.status,206);
  assert.equal(response.headers.get('Content-Range'),'bytes 0-1/10');
  assert.equal(calls.at(-1).url,base + '/v1/videos/task_1/content');
  assert.equal(calls.at(-1).headers.get('Range'),'bytes=0-1');
  assert.equal(calls.at(-1).headers.get('Authorization'),'Bearer dummy-key');
});

test('media and diagnostic requests disclose credentials only to the models endpoint', async t => {
  const {request,calls,account} = await app(t, ({url}) => url.includes('/media/') ?
    new Response('<html>',{headers:{'Content-Type':'text/html'}}) :
    Response.json({ data:[{ id:'muse-spark' }], paths:{'/v1/images/tasks':{post:{}}}, secret:'dummy-key' }));
  assert.equal((await request('media/unsafe.html')).status, 502);
  const report = await (await request('admin/diagnostics', {})).text();
  assert.match(report,/muse-spark/);
  assert.match(report,/异步生图/);
  assert.doesNotMatch(report,/dummy-key/);
  account.role = 'user';
  assert.equal((await request('admin/diagnostics', {})).status,403);
  assert.equal(calls.length,5);
  for (const call of calls) {
    assert.equal(call.redirect,'manual');
    assert.equal(call.headers.has('Authorization'),call.url === base + '/v1/models');
  }
});

test('invalid settings for media never reach upstream', async t => {
  const {request,calls} = await app(t, () => Response.json({}));
  for (const params of [{duration:31},{size:'bad'},{reference_image:'https://invalid.example.com/x'}]) {
    assert.equal((await request('video',{prompt:'test',...params})).status,400);
  }
  assert.equal(calls.length,0);
});

test('upstream auth is distinct from session auth and JSON chat is supported', async t => {
  let status = 401;
  const {request} = await app(t, () => Response.json({choices:[{message:{content:'ok'}}]}, {status}));
  const response = await request('chat',{messages});
  assert.equal(response.status,502);
  assert.match(await response.text(),/上游鉴权/);
  status = 200;
  assert.equal((await (await request('chat',{messages})).json()).text,'ok');
});

test('SSE usage accepts fragmented CRLF and an unterminated final data line', async t => {
  const chunks = ['data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\r','\n\r\n','data: {"usage":{"prompt_tokens":8,"completion_tokens":1}}'];
  const {request,events} = await app(t, () => new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); }
  })));
  assert.equal(await (await request('chat',{messages})).text(),chunks.join(''));
  assert.equal([...events.values()][0].status,200);
  assert.equal([...events.values()][0].output,1);
  assert.deepEqual([...events.values()][0].tokens,[8,1]);
});

test('terminal failure is recorded once and does not leak raw provider errors', async t => {
  const {request,events} = await app(t, ({body}) => Response.json(body ?
    { id:'task_42', status:'queued' } : { status:'failed', error:'private upstream details' }));
  await request('video', {prompt:'test'});
  const result = await (await request('video/task_42')).json();
  assert.equal(result.status, 'failed');
  assert.doesNotMatch(result.error, /private/);
  assert.equal([...events.values()][0].status,502);
  assert.equal(events.size,1);
});

test('a truncated stream cannot be counted as a successful response', async t => {
  const {request,events} = await app(t, () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
  await (await request('chat',{messages})).text();
  assert.equal([...events.values()][0].status,502);
});

test('video accepts all six upstream ratios and enforces the actual duration range', async t => {
  const {request,calls} = await app(t, () => Response.json({url:'/v1/media/sample.mp4'}));
  assert.equal((await request('video',{prompt:'test',duration:3})).status,400);
  for (const size of ['16:9','9:16','21:9','4:3','3:4','1:1']) {
    const r = await request('video',{prompt:'test',duration:4,size});
    assert.equal(r.status,200);
    assert.equal(calls.at(-1).url,base+'/v1/videos');
    assert.equal(calls.at(-1).body.size,size);
  }
});

test('binary and b64 images produce one or more displayable attachments', async t => {
  const {request} = await app(t, ({body}) => body.prompt === 'binary'
    ? new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}})
    : Response.json({data:[{b64_json:'iVBORw0KGgo='},{url:'/v1/media/img.webp'}]}));
  for (const prompt of ['binary','multiple']) {
    const r = await (await request('image',{prompt})).json();
    assert.equal(r.media.length,prompt === 'binary' ? 1 : 2);
    assert.match(r.media[0].url,/^data:image\/png;base64,/);
  }
});

test('diagnostics distinguishes HTTP 200 from readiness and does not return raw fields', async t => {
  const {request} = await app(t, () => Response.json({status:'no_account',accounts:0,browser_running:false,secret:'hidden'}));
  const r = await (await request('admin/diagnostics',{})).json();
  const ready = r.checks.find(c=>c.path === '/readyz');
  assert.equal(ready.status,200);
  assert.equal(ready.warning,true);
  assert.match(ready.detail,/没有可用账号/);
  assert.doesNotMatch(JSON.stringify(r),/hidden/);
});

test('studio checks model support and sends only ordered images, once, via the usual video route', async t=>{
  let enabled=false;
  const {calls,request,events}=await app(t,({url})=>url.endsWith('/models')
    ?Response.json({data:[{id:enabled?'muse-video-2.0':'muse-video'}]})
    :Response.json({id:'studio_1',status:'queued'}));
  const images=['/9j/AAAA','/9j/AAAB','/9j/AAAC'].map(s=>'data:image/jpeg;base64,'+s);
  const body={prompt:'@Image1 @Image2 @Image3',images,duration:30,size:'9:16'};
  assert.equal((await request('video',body)).status,422);
  assert.equal(calls.length,1);
  enabled=true;
  assert.equal((await (await request('video',body)).json()).id,'studio_1');
  assert.deepEqual(calls.at(-1).body,{...body,model:'muse-video-2.0',images:images.map(url=>({url}))});
  assert.equal((await request('video',body)).status,409);
  assert.equal(calls.filter(c=>c.url.endsWith('/videos')).length,1);
  assert.equal(events.size,1);
  assert.equal((await request('image',body)).status,400);
});

test('multimodal chat sends ordered images and document text on the last turn only',async t=>{
  const {request,calls}=await app(t,()=>Response.json({choices:[{message:{content:'ok'}}]}));
  const a={name:'a.jpg',kind:'image',value:'data:image/jpeg;base64,/9j/AAAA'};
  const b={...a,name:'b.jpg',value:'data:image/jpeg;base64,/9j/BBBB'};
  const doc={name:'studio.txt',kind:'document',value:'Vbox Studio 29.7 m²'};
  const history=[...messages,{role:'assistant',content:'hi'},{role:'user',content:'Compare',tool_calls:[]}];
  const r=await request('chat',{messages:history,attachments:[a,doc,b]});
  assert.equal(r.status,200);
  const body=calls[0].body;
  assert.deepEqual(body.messages.slice(0,2),history.slice(0,2));
  const [text,...images]=body.messages[2].content;
  assert.match(text.text,/Vbox Studio 29.7/);
  assert.deepEqual(images,[a,b].map(x=>({type:'image_url',image_url:{url:x.value}})));
  assert.equal(body.messages[2].tool_calls,undefined);
  for(const attachments of [[a,a],[{...b,value:'https://example.com/image'}],[{...doc,value:'x'.repeat(24001)}],[{...doc,name:'bad\nname'}],Array(6).fill(doc)]){
    assert.equal((await request('chat',{messages,attachments})).status,400);
  }
  assert.equal(calls.length,1);
});

test('studio validates MP4 source and deduplicates per video and mode',async t=>{
  const {request,calls}=await app(t,({url})=>Response.json(url.endsWith('models')?
    {data:[{id:'muse-video-2.0'}]}:{id:'video_1',status:'queued'}));
  const videoSource='data:video/mp4;base64,'+btoa('\0\0\0\x18ftypisom'+ '0'.repeat(12));
  const data={prompt:'@Video1',videoSource,videoMode:'extend',images:['data:image/jpeg;base64,/9j/AAAA']};
  for(const patch of [{videoMode:'ignore'},{images:undefined},{videoSource:'https://example.com/a.mp4'},{videoSource:'data:video/mp4;base64,'+btoa('random text here')}]){
    assert.equal((await request('video',{...data,...patch})).status,400);
  }
  assert.equal(calls.length,0);
  for(const videoMode of ['edit','extend']){
    const params={...data,videoMode};
    assert.ok((await request('video',params)).ok);
    const {body}=calls.at(-1);
    assert.equal(body.video_mode,videoMode);
    assert.deepEqual(body.videos,[{url:videoSource}]);
    assert.equal((await request('video',params)).status,409);
  }
  assert.equal(calls.filter(c=>c.url.endsWith('/videos')).length,2);
});
