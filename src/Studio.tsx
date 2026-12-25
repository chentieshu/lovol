import { ClipEditor, type Clip } from './ClipEditor';
import { jpeg } from './photos';
import { useEffect, useState, useRef } from 'react';
import { ArrowUpRight, Check, Clapperboard, Download, LockKeyhole, X } from 'lucide-react';
import { compile, initial, products, ratios, roles, validDraft, parseProject } from '../shared/studio.js';
import { FrameReview } from './FrameReview';
import './studio.css';

type Draft = ReturnType<typeof initial>;
export type Production = Partial<Clip> & { prompt: string; size: string; duration: number; images: string[] };
const catalog = (sku: string) => '/api/catalog/' + sku;
function load(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (validDraft(value)) return value as Draft;
  } catch {
    /* Storage may be disabled. */
  }
  return initial();
}
function save(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
export function Studio({
  userId,
  close,
  submit,
}: {
  userId: string;
  close: () => void;
  submit: (p: Production) => void;
}) {
  const key = 'vbox-studio:v1:' + userId;
  const [d, set] = useState(() => load(key));
  const patch = (delta: Partial<Draft>) => set((prev) => ({ ...prev, ...delta }));
  const [clip, apply] = useState<Clip>();
  const [source, choose] = useState<File>();
  const [revision, bump] = useState(0);
  function clearSource() {
    apply(undefined);
    choose(undefined);
    bump((x) => x + 1);
  }
  const [images, update] = useState(['', '', '']);
  const [notice, tell] = useState('');
  const [saved, persist] = useState(true);
  const [loading, busy] = useState(false);
  const [locked, lock] = useState(false);
  const [missing, broken] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const product = products.find((item) => item.sku === d.sku)!;
  const plan = compile(d, !!images[1], !!images[2]);
  if (clip) {
    plan.prompt +=
      '\n' +
      (clip.videoMode === 'edit'
        ? '按分镜编辑 @Video1，保留原片中的场景关系与动作连续性，不续拍。'
        : '从 @Video1 尾帧继续拍摄，分镜时间从接续点算起，保持人物、朝向、场景和光线连续。');
    if (plan.prompt.length > 4000 && !plan.errors.length) plan.errors.push('提示词超过 4000 字。');
  }
  const cuts = plan.shots.slice(0, -1).map((s) => s.end);
  function reorder(i: number, j: number) {
    const swap = (items: string[]) => items.map((v, k) => (k === i ? items[j] : k === j ? items[i] : v));
    patch({ shots: swap(d.shots), lines: swap(d.lines) });
  }
  function split(i: number) {
    const s = plan.shots[i];
    const insert = (arr: string[]) => [...arr.slice(0, i + 1), '', ...arr.slice(i + 1)];
    cuts.splice(i, 0, Math.floor((s.start + s.end) / 2));
    patch({ shots: insert(d.shots), lines: insert(d.lines), cuts });
  }
  function remove(i: number) {
    if (!confirm('删除本段画面与台词，并将时长并入相邻段？')) return;
    cuts.splice(Math.min(i, cuts.length - 1), 1);
    patch({ shots: d.shots.filter((_, j) => i !== j), lines: d.lines.filter((_, j) => i !== j), cuts });
  }
  const refs = plan.refs.map((r) => images[roles.indexOf(r)]);
  const errors = [...plan.errors];
  if (missing && !images[0]) errors.push('目录图不可用，请上传产品图。');
  if (new Set(refs).size !== refs.length) errors.push('请勿重复使用同一张参考图。');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(d));
      persist(true);
    } catch {
      persist(false);
    }
  }, [d, key]);
  async function upload(i: number, file?: File) {
    busy(true);
    tell('');
    try {
      const value = file ? await jpeg(file) : '';
      update((prev) => prev.map((v, j) => (j === i ? value : v)));
    } catch (e) {
      tell((e as Error).message);
    } finally {
      busy(false);
    }
  }
  // Snapshot the exact image shown before locking. A later catalogue update
  // must not change what is exported or sent.
  async function freeze() {
    if (locked) {
      lock(false);
      return;
    }
    tell('');
    busy(true);
    try {
      let product = images[0];
      if (!product) {
        const res = await fetch(catalog(d.sku), { signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw Error('无法获取产品图，请上传替代图。');
        product = await jpeg(await res.blob());
      }
      const selected = [product, d.mode === '出镜' ? images[1] : '', images[2]];
      const active = selected.filter(Boolean);
      if (new Set(active).size !== active.length) throw Error('参考图重复，请更换。');
      update(selected);
      lock(true);
    } catch (e) {
      tell((e as Error).message);
    } finally {
      busy(false);
    }
  }
  async function restore(file: File) {
    if (!confirm('导入会替换当前草稿与全部参考图并移除原片。继续？')) return;
    busy(true);
    tell('');
    try {
      if (file.size > 4300000) throw Error('方案文件过大。');
      const project = parseProject(await file.text());
      for (const image of project.images.filter(Boolean)) {
        const photo = new Image();
        photo.src = image;
        await photo.decode();
        if (photo.naturalWidth > 1440 || photo.naturalHeight > 1440) throw Error('方案图片尺寸不符合要求。');
      }
      clearSource();
      set(project.draft);
      update(project.images);
      broken(false);
    } catch {
      tell('无法读取方案，请使用本工作室导出的 JSON。');
    } finally {
      busy(false);
    }
  }
  function generate() {
    if (submitting.current || loading || errors.length || !locked) return;
    if (
      !confirm(
        '发送脚本和 ' +
          refs.length +
          ' 张参考图' +
          (clip ? '及选中的视频片段' : '') +
          '至已配置的上游，创建 1 个视频任务并消耗额度。确认拥有素材使用权并继续？',
      )
    )
      return;
    submitting.current = true;
    submit({ prompt: plan.prompt, size: d.size, duration: d.duration, images: refs, ...clip });
  }
  function edit(field: 'shots' | 'lines', i: number, value: string) {
    patch({ [field]: d[field].map((old, j) => (i === j ? value : old)) });
  }
  function changeSku(sku: string) {
    if (
      d.sku === sku ||
      !confirm('切换产品将重置场地、机位、镜头、台词、产品图、场景图和原片，保留主播、光线和画幅。继续？')
    )
      return;
    clearSource();
    const next = initial(sku);
    patch({
      ...next,
      mode: d.mode,
      host: d.host,
      voice: d.voice,
      light: d.light,
      size: d.size,
      duration: d.duration,
    });
    update(['', images[1], '']);
    broken(false);
    tell('');
  }
  function download() {
    const stamp = (s: number) => '00:00:' + String(s).padStart(2, '0') + ',000';
    const srt = plan.shots
      .map((s, i) => i + 1 + '\n' + stamp(s.start) + ' --> ' + stamp(s.end) + '\n' + s.line)
      .join('\n\n');
    save('Vbox-' + product.name + '.srt', srt + '\n');
  }
  return (
    <dialog
      className="vs"
      ref={dialog}
      aria-label="Vbox 视频工作室"
      onCancel={(e) => {
        e.preventDefault();
        if (!loading) close();
      }}
    >
      <header>
        <span>
          <Clapperboard size={19} /> Vbox 视频工作室
        </span>
        <small>MUSE VIDEO 2</small>
        <button disabled={loading} onClick={close} aria-label="关闭工作室">
          <X size={20} />
        </button>
      </header>
      <div className="vs-scroll">
        <fieldset disabled={locked || loading} className="vs-assets">
          <div className="vs-row">
            <h2>01　产品与人物</h2>
            <a href={'https://www.vboxlab.com/zh-CN/products/' + d.sku} target="_blank" rel="noreferrer">
              官网规格 <ArrowUpRight size={13} />
            </a>
          </div>
          <div className="vs-skus">
            {products.map((p) => (
              <button key={p.sku} aria-pressed={p.sku === d.sku} onClick={() => changeSku(p.sku)}>
                {p.name}
              </button>
            ))}
          </div>
          <figure>
            <img
              key={d.sku}
              src={images[0] || catalog(d.sku)}
              alt={'Vbox ' + product.name}
              onError={() => broken(true)}
            />
            <figcaption>
              <b>Vbox {product.name}</b>
              <span>{product.area} m²</span>
            </figcaption>
          </figure>
          <p>{product.shape}</p>
          <div className="vs-pair">
            <label>
              讲解形式
              <select value={d.mode} onChange={(e) => patch({ mode: e.target.value })}>
                {['旁白', '出镜', '无对白'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              拍摄方式
              <select
                value={d.camera}
                onChange={(e) => {
                  const camera = e.target.value;
                  if (confirm('切换机位将重置画面动作，保留台词。继续？'))
                    patch({
                      camera,
                      shots: d.shots.map((_, i) =>
                        camera === '固定机位'
                          ? i === 0
                            ? '平视全景，建筑占画宽约 75%'
                            : i === d.shots.length - 1
                              ? '保持相同构图，最后一秒静止'
                              : '只有树影和玻璃反光自然变化'
                          : initial(d.sku).shots[i === 0 ? 0 : i === d.shots.length - 1 ? 2 : 1],
                      ),
                    });
                }}
              >
                <option>分镜</option>
                <option>固定机位</option>
              </select>
            </label>
          </div>
          {d.mode === '出镜' && (
            <label>
              模特主播 · 形象与服饰
              <textarea maxLength={160} value={d.host} onChange={(e) => patch({ host: e.target.value })} />
            </label>
          )}
          {d.mode !== '无对白' && (
            <label>
              声音与语速
              <input maxLength={160} value={d.voice} onChange={(e) => patch({ voice: e.target.value })} />
            </label>
          )}
          <h2>02　场景与环境</h2>
          <label>
            场地与位置
            <input maxLength={160} value={d.site} onChange={(e) => patch({ site: e.target.value })} />
          </label>
          <label>
            时间、天气与光向
            <input maxLength={160} value={d.light} onChange={(e) => patch({ light: e.target.value })} />
          </label>
          <div className="vs-files">
            {roles.map((r, i) =>
              i === 1 && d.mode !== '出镜' ? null : (
                <div key={r}>
                  <label>
                    {images[i] ? <img src={images[i]} alt="" /> : <span>＋</span>} {r}图
                    <input
                      type="file"
                      aria-label={r + '图'}
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) void upload(i, f);
                      }}
                    />
                  </label>
                  {images[i] ? (
                    <button onClick={() => void upload(i)}>移除</button>
                  ) : (
                    <small>{i ? '可选' : '默认官网图'}</small>
                  )}
                </div>
              ),
            )}
          </div>
          <small>
            参考图不自动保存，每张 ≤ 5 MB。
            {d.mode === '出镜' && !images[1] ? '主播未配图，形象仅由文字约束。' : ''}
          </small>
          <ClipEditor key={revision} source={source} choose={choose} clip={clip} apply={apply} busy={busy} />
        </fieldset>
        <div className="vs-plan">
          <fieldset disabled={locked || loading}>
            <h2>03　讲解时间轴</h2>
            <div className="vs-pair">
              <label>
                画幅
                <select value={d.size} onChange={(e) => patch({ size: e.target.value })}>
                  {ratios.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label>
                目标片长
                <select value={d.duration} onChange={(e) => patch({ duration: +e.target.value, cuts: [] })}>
                  {Array.from({ length: 27 }, (_, i) => (
                    <option key={i} value={i + 4} disabled={i + 4 < d.shots.length}>
                      {i + 4} 秒
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="shot-track">
              {plan.shots.map((s, i) => (
                <span key={i} style={{ flex: s.end - s.start }}>
                  {i + 1}
                </span>
              ))}
            </div>
            <small>最多 8 段。移动时画面与台词一起移动，调整总时长会重新分配各段时间。</small>
            {plan.shots.map((s, i) => (
              <div key={i} className="vs-shot">
                <div className="clip-buttons">
                  <b>
                    {s.start} – {s.end} s · 镜头 {i + 1}
                  </b>
                  <button disabled={!i} aria-label={'上移镜头 ' + (i + 1)} onClick={() => reorder(i, i - 1)}>
                    ↑
                  </button>
                  <button
                    disabled={i === d.shots.length - 1}
                    aria-label={'下移镜头 ' + (i + 1)}
                    onClick={() => reorder(i, i + 1)}
                  >
                    ↓
                  </button>
                  <button disabled={s.end - s.start < 2 || d.shots.length >= 8} onClick={() => split(i)}>
                    拆分
                  </button>
                  <button disabled={d.shots.length === 1} onClick={() => remove(i)}>
                    删除
                  </button>
                </div>
                {i < cuts.length && (
                  <label className="shot-time">
                    切点 {s.end}s
                    <input
                      aria-label={'切点 ' + (i + 1)}
                      type="range"
                      min={s.start + 1}
                      max={plan.shots[i + 1].end - 1}
                      value={s.end}
                      onChange={(e) => patch({ cuts: cuts.map((t, j) => (i === j ? +e.target.value : t)) })}
                    />
                  </label>
                )}
                <input
                  aria-label={'画面 ' + (i + 1)}
                  maxLength={160}
                  value={d.shots[i]}
                  onChange={(e) => edit('shots', i, e.target.value)}
                />
                {d.mode !== '无对白' && (
                  <input
                    aria-label={'台词 ' + (i + 1)}
                    maxLength={160}
                    value={d.lines[i]}
                    onChange={(e) => edit('lines', i, e.target.value)}
                  />
                )}
              </div>
            ))}
          </fieldset>
          <details className="vs-script">
            <summary>完整提示词 · {plan.refs.map((r, i) => '@Image' + (i + 1) + ' ' + r).join(' / ')}</summary>
            <pre>{plan.prompt}</pre>
          </details>
          <div className="vs-tools">
            <button onClick={() => save('Vbox-' + product.name + '.txt', plan.prompt)}>
              <Download size={14} /> 提示词
            </button>
            {d.mode !== '无对白' && (
              <button onClick={download} disabled={!!errors.length}>
                <Download size={14} /> 字幕 SRT
              </button>
            )}
          </div>
          <div className="vs-tools">
            <button disabled={locked || loading} onClick={() => picker.current?.click()}>
              导入方案
            </button>
            <input
              ref={picker}
              type="file"
              hidden
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void restore(f);
              }}
            />
            <button
              disabled={!locked || loading}
              onClick={() =>
                save('Vbox-' + product.name + '.json', JSON.stringify({ version: 1, draft: d, images }))
              }
            >
              导出含图方案
            </button>
          </div>
          <p>锁定后可下载含参考图的 JSON，供下一条视频复用。含人物图片的文件请妥善保管。</p>
          <FrameReview source={source} size={d.size} seconds={d.duration} />
          <p>新版网关需支持 muse-video-2.0 与 images。参考图不能保证完全一致，请抽帧检查后发布。</p>
        </div>
      </div>
      <footer>
        <div role="status">
          {notice ||
            errors[0] ||
            (!saved ? '无法保存本机草稿' : locked ? '已锁定脚本和素材' : '文字草稿已保存在此浏览器')}
        </div>
        <button disabled={loading || (!locked && !!errors.length)} onClick={() => void freeze()}>
          {locked ? <Check size={16} /> : <LockKeyhole size={15} />}
          {locked ? '解锁修改' : '锁定方案'}
        </button>
        <button className="vs-go" disabled={!locked || loading || !!errors.length} onClick={generate}>
          {loading ? '准备素材…' : '生成视频 · ' + d.duration + 's'}
        </button>
      </footer>
    </dialog>
  );
}
