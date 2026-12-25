// Product facts and shot defaults from https://www.vboxlab.com/zh-CN/products/{sku}
export const products = [
  {
    sku: 'studio',
    name: 'Studio',
    area: 29.7,
    shape: '单个40尺模块，推拉玻璃门连接木平台',
    site: '林边草地，木平台前方留空',
    detail: '沿玻璃门轨道看向木平台',
    lines: ['这是 Vbox Studio。', '推开玻璃门，客厅就连上了木平台。', '厨房和卫浴也在这个模块里。'],
  },
  {
    sku: 'mini',
    name: 'Mini',
    area: 14.8,
    shape: '工作室舱，落地玻璃、高侧窗、一体书桌',
    site: '住宅后院，窗前是低矮花圃',
    detail: '透过落地玻璃看窗边书桌',
    lines: ['这是 Vbox Mini。', '光从高侧窗照进来，落在书桌旁。', '在庭院里，也能有自己的工作间。'],
  },
  {
    sku: 'duo',
    name: 'Duo',
    area: 59.4,
    shape: '双模块拼接，两间卧室，入口木格栅',
    site: '庭院步道，入口右侧有草坪',
    detail: '斜看入口格栅的木纹与光影',
    lines: ['这是 Vbox Duo。', '入口的木格栅，给家里留了隐私。', '两个模块，容下两间卧室。'],
  },
  {
    sku: 'loft',
    name: 'Loft',
    area: 71.3,
    shape: '三个模块，上下两层，屋顶露台',
    site: '山坡平地，远处是山脊线',
    detail: '从楼下仰看上层露台边缘',
    lines: ['这是 Vbox Loft。', '三个模块，搭出上下两层空间。', '从主卧推门，就能走上露台。'],
  },
  {
    sku: 'pano',
    name: 'Pano',
    area: 29.7,
    shape: '全景玻璃套房，弧形玻璃与双层窗帘',
    site: '湖畔营地，玻璃朝湖面',
    detail: '近看弧形玻璃上的湖面倒影',
    lines: ['这是 Vbox Pano。', '弧形玻璃把湖景带进了房间。', '拉上双层窗帘，就能调节光线。'],
  },
  {
    sku: 'work',
    name: 'Work',
    area: 29.7,
    shape: '商业模块，三米宽玻璃门面，可锁卷帘',
    site: '步行街转角，浅灰石材地面',
    detail: '正视三米宽的玻璃门面',
    lines: ['这是 Vbox Work。', '隔着玻璃门面，就能看到店内陈列。', '无柱空间，展架位置随你安排。'],
  },
];
export const ratios = ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'];
export const roles = ['产品', '主播', '场景'];
export function initial(sku = 'studio') {
  const p = products.find((item) => item.sku === sku) || products[0];
  return {
    sku: p.sku,
    size: '16:9',
    duration: 20,
    mode: '旁白',
    site: p.site,
    light: '晴天清晨，左侧柔和暖光，阴影朝右，微风',
    host: '成年女建筑师，黑色低马尾，米色亚麻外套，深灰长裤',
    voice: '普通话，自然平稳，始终同一音色和语速',
    camera: '分镜',
    shots: ['平视全景，完整展示正面与场地关系', p.detail, '回到起始构图，最后一秒定格'],
    lines: [...p.lines],
    cuts: /** @type {number[]} */ ([]),
  };
}
export function validDraft(d) {
  const field = (x) => typeof x === 'string' && x.length <= 160;
  return (
    d &&
    products.some((p) => p.sku === d.sku) &&
    ratios.includes(d.size) &&
    Number.isInteger(d.duration) &&
    d.duration >= 4 &&
    d.duration <= 30 &&
    ['旁白', '出镜', '无对白'].includes(d.mode) &&
    ['分镜', '固定机位'].includes(d.camera) &&
    [d.site, d.light, d.host, d.voice].every(field) &&
    [d.shots, d.lines].every(
      (a) => Array.isArray(a) && a.length >= 1 && a.length <= Math.min(8, d.duration) && a.every(field),
    ) &&
    d.shots.length === d.lines.length &&
    (d.cuts === undefined ||
      (Array.isArray(d.cuts) &&
        (!d.cuts.length ||
          (d.cuts.length === d.shots.length - 1 &&
            d.cuts.every((t, i) => Number.isInteger(t) && t > (d.cuts[i - 1] || 0) && t < d.duration)))))
  );
}
/** @param {ReturnType<typeof initial>} d */
export function compile(d, hostRef = false, siteRef = false) {
  if (!validDraft(d)) throw Error('工作室参数无效');
  const p = products.find((item) => item.sku === d.sku);
  const cast = d.mode === '出镜',
    spoken = d.mode !== '无对白',
    fixed = d.camera === '固定机位';
  const refs = [roles[0], ...(cast && hostRef ? [roles[1]] : []), ...(siteRef ? [roles[2]] : [])];
  const n = d.shots.length;
  const cuts = d.cuts?.length
    ? d.cuts
    : n === 3
      ? [Math.round(d.duration * 0.3), Math.round(d.duration * 0.7)]
      : Array.from({ length: n - 1 }, (_, i) => Math.round(((i + 1) * d.duration) / n));
  const bounds = [0, ...cuts, d.duration];
  const shots = d.shots.map((action, i) => ({
    start: bounds[i],
    end: bounds[i + 1],
    action: action.trim(),
    line: spoken ? d.lines[i].trim() : '',
  }));
  const fields = [
    d.site,
    d.light,
    ...shots.map((s) => s.action),
    ...(cast ? [d.host] : []),
    ...(spoken ? [d.voice, ...shots.map((s) => s.line)] : []),
  ];
  const errors = [];
  if (fields.some((s) => !s.trim())) errors.push('请补全场景、镜头和启用的讲解内容。');
  if (fields.some((s) => /@(?:image|video|audio)\s*\d/i.test(s)))
    errors.push('素材编号由工作室分配，请去掉手写编号。');
  if (fields.some((s) => products.some((x) => x !== p && new RegExp('vbox\\s*' + x.name + '\\b', 'i').test(s))))
    errors.push('脚本中出现其他 Vbox 型号，请核对。');
  if (fixed && shots.some((s) => /推镜|拉远|摇镜|切镜|回到起始|特写|转场/.test(s.action)))
    errors.push('固定机位不允许切镜或改变景别。');
  const long = shots.findIndex(
    (s) => s.line.replace(/[\s，。、！？]/g, '').replace(/[a-z]+/gi, '字字').length > (s.end - s.start) * 5,
  );
  if (long >= 0) errors.push('第 ' + (long + 1) + ' 段口播偏长，请精简或增加片长。');
  const prompt = [
    'Vbox ' + p.name + ' · 产品讲解片，' + d.duration + ' 秒，' + d.size + '，写实建筑摄影。',
    '参考：' + refs.map((r, i) => '@Image' + (i + 1) + ' 仅约束' + r).join('；') + '。素材之间不得交换角色。',
    '产品：使用面积 ' +
      p.area +
      ' 平方米，' +
      p.shape +
      '。严格匹配产品图的材料、开口数量、朝向和比例。全程只有一栋，不镜像、不增建。',
    '人物：' +
      (cast
        ? d.host + '。同一人在画面左侧三分之一，面部、发型、衣着与身高不变，面向镜头同步口型，不遮挡门窗。'
        : '无人出镜。'),
    '场景：' + d.site + '。环境：' + d.light + '。保持地平线、光向和背景位置。',
    fixed ? '一个连续固定镜头，机位和焦距不变，无切镜。' : '只在下列时间边界硬切，保持同侧轴线，每段机位固定。',
    ...shots.map(
      (s) =>
        '[' + s.start + '–' + s.end + 's] ' + s.action + (spoken ? '。' + d.mode + '：「' + s.line + '」' : ''),
    ),
    '声音：' + (spoken ? d.voice + '。只读引号内台词。' : '仅自然环境声。') + '无配乐，无字幕，不添加图文或标识。',
  ].join('\n');
  if (prompt.length > 4000) errors.push('提示词超过 4000 字。');
  return { prompt, shots, refs, errors };
}

export function isPhoto(url) {
  return (
    typeof url === 'string' &&
    url.length <= 1400000 &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(url)
  );
}
export function parseProject(text) {
  const data = JSON.parse(text);
  if (
    data?.version !== 1 ||
    !validDraft(data.draft) ||
    !Array.isArray(data.images) ||
    data.images.length !== 3 ||
    !data.images[0] ||
    !data.images.every((v) => v === '' || isPhoto(v)) ||
    (data.draft.mode !== '出镜' && data.images[1])
  )
    throw Error('不是有效的 Vbox 方案文件。');
  const draft = initial();
  for (const key of Object.keys(draft)) draft[key] = data.draft[key] ?? draft[key];
  return { draft, images: data.images };
}
