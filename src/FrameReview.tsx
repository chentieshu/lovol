import { useEffect, useRef, useState } from 'react';

type Results = { frames: { url: string; time: number }[]; width: number; height: number; duration: number };
async function sample(file: File, signal: AbortSignal) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.playsInline = true;
  function wait(event: string) {
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener(event, success);
        video.removeEventListener('error', fail);
        signal.removeEventListener('abort', fail);
      };
      function success() {
        done();
        resolve();
      }
      function fail() {
        done();
        reject(Error('无法抽帧，请使用浏览器可播放的 MP4 或 WebM。'));
      }
      const timer = setTimeout(fail, 12000);
      signal.addEventListener('abort', fail, { once: true });
      video.addEventListener('error', fail, { once: true });
      video.addEventListener(event, success, { once: true });
    });
  }
  try {
    const ready = wait('loadeddata');
    video.src = url;
    await ready;
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!Number.isFinite(duration) || duration <= 0 || !width || !height) throw Error('无法读取时长或尺寸。');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 720 / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const frames = [];
    for (const pos of [0.01, 0.28, 0.5, 0.72, 0.98]) {
      signal.throwIfAborted();
      const ready = wait('seeked');
      video.currentTime = duration * pos;
      await ready;
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ time: video.currentTime, url: canvas.toDataURL('image/jpeg', 0.9) });
    }
    return { width, height, duration, frames };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function FrameReview({ size, seconds, source }: { source?: File; size: string; seconds: number }) {
  const [result, set] = useState<Results>();
  const [status, message] = useState('');
  const [grid, toggle] = useState(true);
  const [selected, select] = useState(0);
  const [passed, mark] = useState<string[]>([]);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  async function read(file: File) {
    job.current?.abort();
    const controller = (job.current = new AbortController());
    set(undefined);
    select(0);
    mark([]);
    message('正在本地读取关键帧…');
    try {
      const data = await sample(file, controller.signal);
      if (!controller.signal.aborted) {
        set(data);
        message('');
      }
    } catch (e) {
      if (!controller.signal.aborted) message((e as Error).message);
    }
  }
  const [w, h] = size.split(':').map(Number);
  const match =
    result && Math.abs(result.width / result.height - w / h) < 0.02 && Math.abs(result.duration - seconds) < 0.25;
  const checks = ['门窗与模块', '人物与服饰', '场景与光线', '动作与口播'];
  return (
    <details className="vs-review">
      <summary>抽帧复核 · 参考片或成片</summary>
      <p>在本机选取视频，读取 5 个时间点。抽帧不上传，人物和结构须人工核对。</p>
      {source && <button onClick={() => void read(source)}>复核已选原片</button>}
      <input
        type="file"
        aria-label="本地复核视频"
        accept="video/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
      <div role="status">{status}</div>
      {result && (
        <>
          <p>
            {result.width} × {result.height}　{result.duration.toFixed(2)} 秒　
            {match ? '符合目标尺寸比例和时长' : '与目标画幅或时长不同'}
          </p>
          <div className="vs-frames">
            {result.frames.map(({ url, time }, i) => (
              <button type="button" aria-pressed={selected === i} key={i} onClick={() => select(i)}>
                <img src={url} alt="" />
                {time.toFixed(2)}s
              </button>
            ))}
          </div>
          <div className="vs-focus">
            <div className={grid ? 'vs-gridlines' : ''}>
              <img src={result.frames[selected].url} alt="所选帧" />
            </div>
          </div>
          <label>
            <input type="checkbox" checked={grid} onChange={() => toggle(!grid)} /> 10% 构图网格
          </label>
          <p>人工核对 · {passed.length}/4</p>
          <div className="vs-checks">
            {checks.map((c) => (
              <label key={c}>
                <input
                  type="checkbox"
                  checked={passed.includes(c)}
                  onChange={(e) => mark(e.target.checked ? [...passed, c] : passed.filter((x) => x !== c))}
                />
                {c}
              </label>
            ))}
          </div>
        </>
      )}
    </details>
  );
}
