import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { mediaItem } from '../worker/outputs.js';

export type Artifact = { kind: string; url: string };

let opening: Promise<IDBDatabase> | undefined;
function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lvovl-generated', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function fileOp(key: string, action: 'get' | 'put' | 'delete', value = '') {
  const db = await database();
  return new Promise<string | undefined>((resolve, reject) => {
    const tx = db.transaction('files', action === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('files');
    const record = action === 'put' ? store.put(value, key) : action === 'get' ? store.get(key) : store.delete(key);
    tx.oncomplete = () => resolve(record.result as string | undefined);
    tx.onabort = () => reject(tx.error);
  });
}

export async function storeMedia(media: Artifact[], userId: string, notify: (s:string)=>void) {
  return Promise.all(media.map(async item => {
    if (!item.url.startsWith('data:')) return item;
    const key = userId + '/' + crypto.randomUUID();
    try {
      await fileOp(key,'put',item.url);
      return { kind:item.kind, url:'stored:' + key };
    } catch {
      notify('本机无法保存附件，请在离开页面前下载。');
      return item;
    }
  }));
}

export function removeMedia(media: Artifact[] = [], userId: string) {
  for (const item of media) if (item.url.startsWith('stored:' + userId + '/')) {
    void fileOp(item.url.slice(7), 'delete').catch(() => undefined);
  }
}

const labels: Record<string,string> = { image:'图片', video:'视频', audio:'音频', file:'文件' };
function Output({ item, userId }: {item:Artifact; userId:string}) {
  const [saved, setSaved] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const isStored = item.url.startsWith('stored:');
  useEffect(() => {
    if (!isStored || !item.url.startsWith('stored:' + userId + '/')) return;
    let active = true;
    fileOp(item.url.slice(7),'get').then(value => { if (active) setSaved(value || ''); })
      .catch(() => { if (active) setSaved(''); });
    return () => { active = false; };
  }, [item.url, userId, isStored]);
  if (isStored && saved === undefined) return <small>正在读取本地文件…</small>;
  const asset = mediaItem(saved ?? item.url, '', item.kind);
  if (!asset) return <small>无法读取附件，可能已清除本地存储。</small>;
  const { kind, url } = asset;
  const label = labels[kind] || '文件';
  if (url.startsWith('https://')) return <a className="external-artifact" href={url} target="_blank" rel="noopener noreferrer">打开外部{label} · {new URL(url).hostname} ↗</a>;
  const onError = () => setFailed(true);
  return <div className="output-item">
    {!failed && kind === 'image' && <a href={url} download className="media-link"><img key={attempt} src={url} alt="生成的图片" onError={onError}/></a>}
    {!failed && kind === 'video' && <video key={attempt} src={url} controls playsInline preload="metadata" className="generated-video" onError={onError}/>}
    {!failed && kind === 'audio' && <audio key={attempt} src={url} controls preload="metadata" onError={onError}/>}
    <div className="file-actions">
      {failed && <><span>预览失败，文件可能已过期。</span><button type="button" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}>重新加载</button></>}
      <a href={url} download>下载{label}</a>
    </div>
  </div>;
}

export function Outputs({ text, media, userId }: {text:string; media:Artifact[]; userId:string}) {
  return <>
    {text && <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      img: ({src,alt}) => {
        const item = mediaItem(src,'','image');
        return item ? <span className="inline-image">{item.url.startsWith('https://')
          ? <a href={item.url} target="_blank" rel="noreferrer">{alt || '外部图片'} ↗</a>
          : <img src={item.url} alt={alt || '图片'} loading="lazy"/>}</span> : null;
      },
      a: ({href,children}) => {
        const target = mediaItem(href,'')?.url ?? href;
        return <a href={target} target="_blank" rel="noreferrer">{children}</a>;
      }
    }}>{text}</ReactMarkdown>}
    {media.map((item,i) => <Output key={i + item.url.slice(0,100)} item={item} userId={userId}/>)}
  </>;
}
