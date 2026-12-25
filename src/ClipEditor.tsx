import { useEffect, useRef, useState } from 'react';
import { Scissors, Download, Play } from 'lucide-react';

export type Clip = { videoMode: 'edit' | 'extend'; videoSource: string };
async function trim(file: File, start: number, end: number, progress: (x: number) => void) {
  const { Input, BlobSource, MP4, Output, Mp4OutputFormat, BufferTarget, Conversion } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: [MP4] });
  try {
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const job = await Conversion.init({ input, output, trim: { start, end }, tracks: 'primary' });
    if (!job.isValid || job.discardedTracks.length) throw Error();
    job.onProgress = progress;
    await job.execute();
    if (!target.buffer?.byteLength) throw Error();
    return new File([target.buffer], 'clip.mp4', { type: 'video/mp4' });
  } catch {
    throw Error('当前浏览器无法剪辑这个文件的画面或音轨。请使用支持 WebCodecs 的浏览器，或导入已剪好的 MP4。');
  } finally {
    input.dispose();
  }
}
function dataURL(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error('片段读取失败。'));
    reader.readAsDataURL(blob);
  });
}
type Props = {
  clip?: Clip;
  apply: (v?: Clip) => void;
  busy: (v: boolean) => void;
  source?: File;
  choose: (v?: File) => void;
};
export function ClipEditor({ clip, apply, busy, source, choose }: Props) {
  const [url, show] = useState('');
  const [seconds, length] = useState(0);
  const [start, from] = useState(0),
    [end, to] = useState(0);
  const [status, tell] = useState('');
  const [mode, select] = useState<Clip['videoMode']>('edit');
  const [ready, save] = useState<File>();
  const player = useRef<HTMLVideoElement>(null);
  const playing = useRef(false);
  useEffect(() => {
    if (!source) return;
    const src = URL.createObjectURL(source);
    show(src);
    return () => URL.revokeObjectURL(src);
  }, [source]);
  function change(file?: File) {
    if (file && (file.type !== 'video/mp4' || file.size > 100 * 1024 * 1024 || !file.size)) {
      tell('请选择 100 MiB 内可播放的 MP4。');
      return;
    }
    choose(file);
    show('');
    length(0);
    from(0);
    to(0);
    save(undefined);
    apply();
    tell('');
    playing.current = false;
  }
  function edge(left: boolean, t: number) {
    if (!Number.isFinite(t) || !player.current) return;
    const value = left ? Math.min(end - 0.1, Math.max(t, 0)) : Math.max(start + 0.1, Math.min(t, seconds));
    playing.current = false;
    player.current.pause();
    player.current.currentTime = value;
    if (left) from(value);
    else to(value);
    save(undefined);
    apply();
    tell('');
  }
  async function prepare(send: boolean) {
    if (!source || !seconds) return;
    busy(true);
    tell('正在本机处理…');
    try {
      const file =
        ready ||
        (start === 0 && end === seconds
          ? source
          : await trim(source, start, end, (p) => tell('正在剪辑 · ' + Math.round(p * 100) + '%')));
      save(file);
      if (send) {
        if (file.size > 8 * 1024 * 1024 || end - start > 120)
          throw Error('片段超过 8 MiB 或 120 秒。请缩短选区，或先导出再压缩。');
        apply({ videoMode: mode, videoSource: await dataURL(file) });
        tell('');
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file);
        a.download = 'Vbox-' + start.toFixed(1) + '-' + end.toFixed(1) + '.mp4';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        tell('已导出本地片段。');
      }
    } catch (e) {
      tell((e as Error).message);
    } finally {
      busy(false);
    }
  }
  return (
    <div className="clip-box">
      <b>
        <Scissors size={15} /> 原片剪辑
      </b>
      <small>MP4 · 本机剪辑保留主画面与主音轨。仅已应用的片段会随生成请求上传，方案文件不含视频。</small>
      {!source ? (
        <input
          type="file"
          aria-label="导入原片"
          accept="video/mp4"
          onChange={(e) => {
            change(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      ) : (
        <>
          <div className="vs-row">
            <span>{source.name}</span>
            <button onClick={() => change()}>移除原片</button>
          </div>
          {url && (
            <video
              ref={player}
              src={url}
              playsInline
              controls
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (!v.videoWidth || !Number.isFinite(v.duration) || v.duration < 0.1) {
                  tell('无法读取视频。');
                  return;
                }
                length(v.duration);
                to(v.duration);
              }}
              onError={() => {
                tell('无法播放此原片，请重新选择。');
                length(0);
                apply();
              }}
              onTimeUpdate={(e) => {
                if (playing.current && e.currentTarget.currentTime >= end) {
                  playing.current = false;
                  e.currentTarget.pause();
                  e.currentTarget.currentTime = end;
                }
              }}
            />
          )}
          {seconds > 0 && (
            <>
              <div
                className="clip-track"
                style={{
                  background:
                    'linear-gradient(to right,#e0e5e1 ' +
                    (start / seconds) * 100 +
                    '%,#388465 0 ' +
                    (end / seconds) * 100 +
                    '%,#e0e5e1 0)',
                }}
              />
              <div className="vs-pair">
                {[true, false].map((left) => (
                  <label key={String(left)}>
                    {left ? '入点' : '出点'} · 秒
                    <input
                      aria-label={left ? '入点 · 秒' : '出点 · 秒'}
                      type="number"
                      step="0.1"
                      min="0"
                      max={seconds}
                      value={Number((left ? start : end).toFixed(2))}
                      onChange={(e) => edge(left, e.target.valueAsNumber)}
                    />
                    <button onClick={() => edge(left, player.current!.currentTime)}>
                      用当前帧作{left ? '入点' : '出点'}
                    </button>
                  </label>
                ))}
              </div>
              <div className="clip-buttons">
                <button
                  onClick={() => {
                    const v = player.current!;
                    playing.current = true;
                    v.currentTime = start;
                    void v.play().catch(() => tell('无法播放选区。'));
                  }}
                >
                  <Play size={13} />
                  预览 {(end - start).toFixed(1)}s
                </button>
                <button onClick={() => void prepare(false)}>
                  <Download size={13} />
                  导出 MP4
                </button>
              </div>
              <div className="clip-buttons">
                <select
                  aria-label="原片用途"
                  value={mode}
                  onChange={(e) => {
                    select(e.target.value as Clip['videoMode']);
                    apply();
                    tell('');
                  }}
                >
                  <option value="edit">编辑原片</option>
                  <option value="extend">接续尾帧</option>
                </select>
                {clip ? (
                  <button onClick={() => apply()}>取消应用</button>
                ) : (
                  <button onClick={() => void prepare(true)}>应用片段</button>
                )}
              </div>
              <small>
                {clip
                  ? '已应用 @Video1 · ' +
                    (mode === 'edit' ? '编辑原片' : '接续尾帧') +
                    ' · ' +
                    (ready!.size / 1048576).toFixed(2) +
                    ' MiB'
                  : '未应用 · 生成不会上传原片。应用上限 8 MiB / 120 秒。'}
              </small>
            </>
          )}
        </>
      )}
      {status && <small role="status">{status}</small>}
    </div>
  );
}
