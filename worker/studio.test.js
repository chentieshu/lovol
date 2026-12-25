import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, initial, products, ratios, validDraft } from '../shared/studio.js';
import { studioPayload, productImage } from './studio.js';

test('all product and duration presets partition the whole timeline, never mix models', () => {
  for (const p of products)
    for (const size of ratios)
      for (let duration = 4; duration <= 30; duration++) {
        const d = { ...initial(p.sku), duration, size };
        if (duration !== 20) d.mode = '无对白';
        const { prompt, shots, errors } = compile(d);
        assert.deepEqual(errors, []);
        assert.equal(shots[0].start, 0);
        assert.equal(shots[2].end, duration);
        assert.ok(shots.every((s, i) => s.end > s.start && (!i || s.start === shots[i - 1].end)));
        assert.ok(prompt.includes(p.shape) && prompt.includes(size));
      }
});
test('ordered images match the active roles and disabled fields do not leak', () => {
  const d = initial();
  const a = compile(d, true, true);
  assert.match(a.prompt, /@Image2 仅约束场景/);
  assert.ok(!a.prompt.includes(d.host));
  d.mode = '出镜';
  const b = compile(d, true, true);
  assert.deepEqual(b.refs, ['产品', '主播', '场景']);
  assert.match(b.prompt, /@Image3 仅约束场景/);
  assert.ok(b.prompt.includes(d.host));
  d.mode = '无对白';
  assert.ok(!compile(d).prompt.includes(d.lines[0]));
});
test('reject stale local data, mixing SKUs, camera conflicts, bad numbering and word overruns', () => {
  const d = initial();
  assert.ok(!validDraft({ ...d, sku: 'constructor' }));
  assert.ok(!validDraft({ ...d, shots: [] }));
  for (const change of [
    { duration: 4 },
    { site: 'Vbox Loft' },
    { light: '@Image4' },
    { camera: '固定机位' },
    { site: ' ' },
  ])
    assert.ok(compile({ ...d, ...change }).errors.length);
});
test('reject external, duplicate, oversized and ambiguous references', async () => {
  const photo = 'data:image/jpeg;base64,/9j/AAAA';
  for (const images of [
    [],
    [photo, photo],
    ['https://example.com'],
    [photo + 'A'.repeat(1400000)],
    {},
    [1],
    ['data:image/jpeg;base64,AAAA'],
  ])
    assert.equal(studioPayload({ images }), null);
  assert.equal(studioPayload({ images: [photo], reference_image: photo }), null);
  assert.equal((await productImage('../admin')).status, 404);
});

test('project files stay local and cannot inject remote resources or override submission', async () => {
  const { parseProject } = await import('../shared/studio.js');
  const photo = 'data:image/jpeg;base64,/9j/AAAA';
  const data = { version: 1, draft: { ...initial(), endpoint: 'https://example.com' }, images: [photo, '', ''] };
  const result = parseProject(JSON.stringify(data));
  assert.deepEqual(result.draft, initial());
  assert.equal(result.images[0], photo);
  for (const images of [['https://example.com', '', ''], [photo, photo, ''], ['', '', ''], [photo]])
    assert.throws(() => parseProject(JSON.stringify({ ...data, images })));
});

test('legacy timelines and custom cuts stay continuous, valid and importable',async()=>{
  const {parseProject}=await import('../shared/studio.js');
  const project=draft=>parseProject(JSON.stringify({version:1,draft,images:['data:image/jpeg;base64,/9j/AAAA','','']})).draft;
  const legacy=initial();delete legacy.cuts;
  assert.deepEqual(compile(project(legacy)).shots.map(s=>s.end),[6,14,20]);
  const draft={...legacy,shots:['a','b','c','d'],lines:['1','2','3','4'],cuts:[3,10,15]};
  assert.deepEqual(compile(project(draft)).shots.map(s=>[s.start,s.end]),[[0,3],[3,10],[10,15],[15,20]]);
  for(const cuts of [[1,1,3],[0,4,6],[3,4,20],[1,2],[3,2,8],[2,3,4.2]])assert.throws(()=>project({...draft,cuts}));
  for(let n=1;n<=8;n++){
    const d={...legacy,duration:Math.max(n,4),shots:Array(n).fill('a'),lines:Array(n).fill('a')};
    assert.ok(compile(project(d)).shots.every(s=>s.end>s.start));
  }
});
