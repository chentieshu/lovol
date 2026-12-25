import { useState, useRef, useEffect, type DragEvent, type ClipboardEvent } from 'react';
import { FileText, LoaderCircle, Paperclip, X, Plus, Mic, Square, AtSign, Slash } from 'lucide-react';
import { jpeg } from './photos';
import './attachments.css';

export type Attachment = { name: string; value: string; kind: 'document' | 'image' };
const types = 'image/jpeg,image/png,image/webp,.txt,.md,.csv,.tsv,.log,.json,.srt,.vtt,.pdf,.docx,.xlsx';
const actions = [
  ['提炼要点', '请基于附件总结要点，标注来源和待核实的信息。'],
  ['对比图片', '请对照图片检查人物、产品结构、场景和光线差异，按图片编号说明。'],
  ['编写分镜', '请根据资料写一份 20 秒产品讲解分镜，列出时间、景别、动作和台词。'],
  ['检查字幕', '请逐条检查字幕时长、口播速度、错字和产品表述。'],
];
function validate(files: Attachment[]) {
  if (files.length > 5 || files.filter((f) => f.kind === 'image').length > 3)
    throw Error('最多选择 5 份附件，其中图片最多 3 张。');
  if (files.reduce((n, f) => n + (f.kind === 'image' ? 0 : f.value.length), 0) > 24000)
    throw Error('附件正文合计超过 24000 字，请拆分后发送。');
  if (new Set(files.map((f) => f.value)).size !== files.length)
    throw Error('发现重复内容，请勿重复添加同一文件。');
}

export function useAttachments() {
  const [files, set] = useState<Attachment[]>([]);
  const [recent, remember] = useState<Attachment[]>([]);
  const [status, report] = useState('');
  const [error, warn] = useState('');
  const [dragging, drag] = useState(false);
  const [preview, view] = useState<Attachment>();
  const [menu, show] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const guard = useRef(0);
  const reading = useRef(false);
  const clear = (all = true) => {
    ++guard.current;
    reading.current = false;
    set([]);
    report('');
    warn('');
    drag(false);
    view(undefined);
    show('');
    if (all) remember([]);
  };
  function reuse(f: Attachment) {
    try {
      validate([...files, f]);
      set([...files, f]);
      show('');
      warn('');
    } catch (e) {
      warn((e as Error).message);
    }
  }
  async function add(list: File[]) {
    if (!list.length || reading.current) return;
    if (list.length + files.length > 5) {
      warn('每次最多选择 5 份附件。');
      return;
    }
    const current = ++guard.current;
    reading.current = true;
    warn('');
    show('');
    const next = files.slice();
    try {
      for (const file of list) {
        if (current !== guard.current) return;
        if (!file.size || file.name.length > 180 || /[\x00-\x1f]/.test(file.name))
          throw Error('文件为空或文件名无效。');
        report('本地读取 · ' + file.name);
        const image = file.type.startsWith('image/');
        const value = image ? await jpeg(file) : await (await import('./documents')).readText(file);
        next.push({ name: file.name, kind: image ? 'image' : 'document', value });
        validate(next);
      }
      if (current === guard.current) set(next);
    } catch (e) {
      if (current === guard.current) warn('本次未添加。' + ((e as Error).message || '文件解析失败。'));
    } finally {
      if (current === guard.current) {
        reading.current = false;
        report('');
      }
    }
  }
  const handlers = {
    onDragOver(e: DragEvent) {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        drag(true);
      }
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag(false);
    },
    onDrop(e: DragEvent) {
      e.preventDefault();
      drag(false);
      void add(Array.from(e.dataTransfer.files));
    },
    onPaste(e: ClipboardEvent) {
      if (e.clipboardData.files.length) {
        e.preventDefault();
        void add(Array.from(e.clipboardData.files));
      }
    },
  };
  return {
    files,
    set,
    recent,
    remember,
    status,
    error,
    dragging,
    preview,
    view,
    menu,
    show,
    picker,
    clear,
    add,
    reuse,
    handlers,
    warn,
    remove: (i: number) => {
      set(files.filter((_, j) => i !== j));
      warn('');
    },
    reading,
  };
}
type State = ReturnType<typeof useAttachments>;

function Preview({ item, close }: { item: Attachment; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="att-preview" ref={ref} onCancel={close} aria-label="附件预览">
      <header>
        <b>{item.name}</b>
        <button type="button" onClick={close} aria-label="关闭预览">
          <X size={19} />
        </button>
      </header>
      {item.kind === 'image' ? <img src={item.value} alt={item.name} /> : <pre>{item.value}</pre>}
    </dialog>
  );
}

export function Attachments({ a, input, change }: { a: State; input: string; change: (s: string) => void }) {
  const insert = (s: string) => {
    change(input.replace(/[@/]$/, '') + s);
    a.show('');
  };
  return (
    <>
      <input
        type="file"
        multiple
        hidden
        ref={a.picker}
        accept={types}
        aria-label="选择图片或文件"
        onChange={(e) => {
          void a.add(Array.from(e.target.files || []));
          e.target.value = '';
        }}
      />
      {a.dragging && <div className="att-drop">松开以添加图片或文件</div>}
      {a.status && (
        <div className="att-status" role="status">
          <LoaderCircle className="activity-spinner" size={15} />
          {a.status}
        </div>
      )}
      {a.error && (
        <div className="att-status att-error" role="alert">
          {a.error}
          <button onClick={() => a.warn('')} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}
      {!!a.files.length && (
        <div className="att-list">
          {a.files.map((f, i) => (
            <div className="att-card" key={i}>
              <button className="att-open" onClick={() => a.view(f)} aria-label={'预览 ' + f.name}>
                {f.kind === 'image' ? <img alt="" src={f.value} /> : <FileText size={22} />}
                <span>
                  <b>{f.name}</b>
                  <small>{f.kind === 'image' ? '图片 · 已压缩' : f.value.length + ' 字 · 正文'}</small>
                </span>
              </button>
              <button aria-label={'移除 ' + f.name} onClick={() => a.remove(i)} disabled={!!a.status}>
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      {a.menu && (
        <div className="att-popup">
          <header>
            {a.menu === 'sources' ? '添加上下文' : '快捷指令'}
            <button aria-label="关闭菜单" onClick={() => a.show('')}>
              <X size={15} />
            </button>
          </header>
          {a.menu === 'sources' ? (
            <>
              <button
                onClick={() => {
                  insert('');
                  a.picker.current?.click();
                }}
              >
                <Paperclip size={15} />
                选择文件或图片
              </button>
              {a.recent.map((f, i) => (
                <button
                  key={i}
                  disabled={a.files.includes(f)}
                  onClick={() => {
                    a.reuse(f);
                    insert('');
                  }}
                >
                  <AtSign size={15} />
                  再次引用 · {f.name}
                </button>
              ))}
              <small>
                JPG、PNG、WebP、PDF、DOCX、XLSX、TXT、MD、CSV、JSON、SRT 等。图片 ≤ 5 MB，文档 ≤ 8 MiB。
              </small>
            </>
          ) : (
            actions.map(([title, text]) => (
              <button key={title} onClick={() => insert(text)}>
                <Slash size={14} />
                {title}
              </button>
            ))
          )}
        </div>
      )}
      {a.preview && <Preview item={a.preview} close={() => a.view(undefined)} />}
    </>
  );
}

export function Sources({ a }: { a: State }) {
  return (
    <div className="att-buttons">
      <button
        aria-label="添加图片或文件"
        title="添加图片或文件"
        disabled={!!a.status}
        onClick={() => {
          a.show('');
          a.picker.current?.click();
        }}
      >
        <Plus size={19} />
      </button>
      <button
        aria-label="引用附件"
        aria-expanded={a.menu === 'sources'}
        disabled={!!a.status}
        onClick={() => a.show(a.menu === 'sources' ? '' : 'sources')}
      >
        <AtSign size={16} />
      </button>
      <button
        aria-label="快捷指令"
        aria-expanded={a.menu === 'commands'}
        onClick={() => a.show(a.menu === 'commands' ? '' : 'commands')}
      >
        <Slash size={15} />
      </button>
    </div>
  );
}

type Recognizer = {
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onend: () => void;
  onerror: () => void;
  onresult: (e: { results: { transcript: string }[][] }) => void;
};
export function Dictate({ append, warn }: { append: (s: string) => void; warn: (s: string) => void }) {
  const w = window as Window & {
    SpeechRecognition?: new () => Recognizer;
    webkitSpeechRecognition?: new () => Recognizer;
  };
  const Engine = w.SpeechRecognition || w.webkitSpeechRecognition;
  const [listening, toggle] = useState(false);
  const mic = useRef<Recognizer | null>(null);
  useEffect(
    () => () => {
      const r = mic.current;
      mic.current = null;
      r?.abort();
    },
    [],
  );
  if (!Engine) return null;
  function start() {
    if (!Engine) return;
    if (mic.current) {
      mic.current.stop();
      return;
    }
    if (!confirm('使用浏览器的普通话听写功能？音频可能由浏览器的语音服务处理。文字出现在输入框后可修改。')) return;
    const r = new Engine();
    mic.current = r;
    r.lang = 'zh-CN';
    r.onresult = (e) => {
      if (mic.current === r) append(e.results[0][0].transcript);
    };
    r.onend = () => {
      if (mic.current === r) {
        mic.current = null;
        toggle(false);
      }
    };
    r.onerror = () => {
      if (mic.current === r) warn('听写不可用，请检查浏览器支持和麦克风权限。');
      r.onend();
    };
    try {
      r.start();
      toggle(true);
    } catch {
      r.onerror();
    }
  }
  return (
    <button className="dictate" aria-label={listening ? '停止听写' : '语音听写'} onClick={start}>
      {listening ? <Square size={16} /> : <Mic size={17} />}
    </button>
  );
}
