import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, ExternalLink, Expand, X } from 'lucide-react';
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

export async function previewUrl(url: string | undefined, userId: string, kind: string) {
  if (url?.startsWith('stored:')) {
    if (!url.startsWith('stored:' + userId + '/')) return;
    url = await fileOp(url.slice(7), 'get').catch(() => undefined);
  }
  const item = mediaItem(url, '', kind);
  return item?.kind === kind ? item.url : undefined;
}

export function removeMedia(media: Artifact[] = [], userId: string) {
  for (const item of media) if (item.url.startsWith('stored:' + userId + '/')) {
    void fileOp(item.url.slice(7), 'delete').catch(() => undefined);
  }
}

const labels: Record<string,string> = { image:'图片', video:'视频', audio:'音频', file:'文件' };
type Preview = { kind: 'image' | 'video'; url: string };
type Gallery = { items: Preview[]; index: number };

function Lightbox({ gallery, onClose, onChange }: { gallery: Gallery; onClose: () => void; onChange: (index: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const { items, index } = gallery;
  const item = items[index];
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { if (node?.open) node.close(); };
  }, []);
  function move(index: number) {
    setFailed(false);
    onChange((index + items.length) % items.length);
  }
  function keys(event: KeyboardEvent<HTMLDialogElement>) {
    if (items.length < 2 || event.target instanceof HTMLVideoElement) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  }
  const external = item.url.startsWith('https://');
  return createPortal(<dialog ref={dialog} className="media-lightbox" aria-label="媒体预览"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === dialog.current) onClose(); }} onKeyDown={keys}>
    <div className="lightbox-layout">
      <div className="lightbox-toolbar"><span aria-live="polite">{labels[item.kind]}{items.length > 1 && ` · ${index + 1} / ${items.length}`}</span>
        <div className="lightbox-actions">
          <a href={item.url} {...(external ? { target:'_blank', rel:'noopener noreferrer', referrerPolicy:'no-referrer' as const } : { download:true })}
            aria-label={external ? '打开原文件' : '下载文件'} title={external ? '打开原文件' : '下载文件'}>
            {external ? <ExternalLink size={18}/> : <Download size={18}/>}<span>{external ? '打开原文件' : '下载'}</span>
          </a>
          <button type="button" onClick={onClose} autoFocus aria-label="关闭预览" title="关闭预览 (Esc)"><X size={20}/></button>
        </div>
      </div>
      <div className="lightbox-stage">
        {items.length > 1 && <button className="lightbox-arrow" type="button" aria-label="上一个媒体" onClick={() => move(index - 1)}><ChevronLeft size={25}/></button>}
        <div className="lightbox-content" key={index}>
          {failed ? <div className="lightbox-error" role="alert">预览失败，文件可能已过期。<a href={item.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">尝试打开原文件</a></div>
            : item.kind === 'image' ? <img src={item.url} alt={`生成的图片 ${index + 1}`} referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
              : <video src={item.url} controls playsInline preload="metadata" onError={() => setFailed(true)}/>}
        </div>
        {items.length > 1 && <button className="lightbox-arrow" type="button" aria-label="下一个媒体" onClick={() => move(index + 1)}><ChevronRight size={25}/></button>}
      </div>
      {items.length > 1 && <div className="lightbox-counter" aria-hidden="true">使用左右方向键切换</div>}
    </div>
  </dialog>, document.body);
}

function Output({ item, userId, index, onOpen }: {item:Artifact; userId:string; index:number; onOpen:(index:number, item:Preview)=>void}) {
  const [saved, setSaved] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const isStored = item.url.startsWith('stored:');
  useEffect(() => {
    if (!isStored) return;
    if (!item.url.startsWith('stored:' + userId + '/')) return;
    let active = true;
    fileOp(item.url.slice(7),'get').then(value => { if (active) setSaved(value || ''); })
      .catch(() => { if (active) setSaved(''); });
    return () => { active = false; };
  }, [item.url, userId, isStored]);
  if (isStored && !item.url.startsWith('stored:' + userId + '/')) return <small>无法读取其他账号的本地附件。</small>;
  if (isStored && saved === undefined) return <small>正在读取本地文件…</small>;
  const asset = mediaItem(saved ?? item.url, '', item.kind);
  if (!asset) return <small>无法读取附件，可能已清除本地存储。</small>;
  const { kind, url } = asset;
  const label = labels[kind] || '文件';
  const external = url.startsWith('https://');
  const previewable = kind === 'image' || kind === 'video';
  const onError = () => setFailed(true);
  return <div className="output-item">
    {!failed && previewable && <button className="media-preview" type="button" onClick={() => onOpen(index, { kind, url })} aria-label={`预览${label}`} title={`预览${label}`}>
      {kind === 'image' ? <img key={attempt} src={url} alt="生成的图片" loading="lazy" referrerPolicy="no-referrer" onError={onError}/>
        : <video key={attempt} src={url} playsInline muted preload="metadata" onError={onError}/>}
      <span className="media-preview-label"><Expand size={15}/> {kind === 'video' ? '播放视频' : '查看大图'}</span>
    </button>}
    {!failed && kind === 'audio' && <audio key={attempt} src={url} controls preload="metadata" onError={onError}/>}
    <div className="file-actions">
      {failed && <><span>预览失败，文件可能已过期。</span><button type="button" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}>重新加载</button></>}
      <a href={url} {...(external ? { target:'_blank', rel:'noopener noreferrer', referrerPolicy:'no-referrer' as const } : { download:true })}>{external ? `打开原${label}` : `下载${label}`}</a>
    </div>
  </div>;
}

export function Outputs({ text, media, userId }: {text:string; media:Artifact[]; userId:string}) {
  const [gallery, setGallery] = useState<Gallery | null>(null);
  async function openMedia(index: number, selected: Preview) {
    const resolved = await Promise.all(media.map(async (item) => {
      if (item.url.startsWith('stored:') && !item.url.startsWith('stored:' + userId + '/')) return null;
      const value = item.url.startsWith('stored:') ? await fileOp(item.url.slice(7), 'get').catch(() => '') : item.url;
      const asset = mediaItem(value, '', item.kind);
      return asset && (asset.kind === 'image' || asset.kind === 'video') ? asset as Preview : null;
    }));
    const items = resolved.filter((item): item is Preview => item !== null);
    const selectedIndex = resolved.slice(0, index).filter(Boolean).length;
    if (!resolved[index]) { items.splice(selectedIndex, 0, selected); }
    setGallery({ items, index: selectedIndex });
  }
  return <>
    {text && <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      img: ({src,alt}) => {
        const item = mediaItem(src,'','image');
        return item ? <span className="inline-image">{item.kind === 'image'
          ? <button className="media-preview" type="button" onClick={() => setGallery({ items:[{ kind:'image', url:item.url }], index:0 })} aria-label={`放大预览${alt || '图片'}`}><img src={item.url} alt={alt || '图片'} loading="lazy" referrerPolicy="no-referrer"/><span className="media-preview-label"><Expand size={15}/> 查看大图</span></button>
          : <a href={item.url} target="_blank" rel="noreferrer">{alt || '外部图片'} ↗</a>}</span> : null;
      },
      a: ({href,children}) => {
        const target = mediaItem(href,'')?.url ?? href;
        return <a href={target} target="_blank" rel="noreferrer">{children}</a>;
      }
    }}>{text}</ReactMarkdown>}
    {media.map((item,i) => <Output key={i + item.url.slice(0,100)} index={i} onOpen={openMedia} item={item} userId={userId}/>)}
    {gallery && <Lightbox gallery={gallery} onClose={() => setGallery(null)} onChange={index => setGallery(current => current && { ...current, index })}/>}
  </>;
}
