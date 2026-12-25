import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Check, ChevronDown, Copy, Image as ImageIcon, Menu, MessageSquare, MoreHorizontal, Plus, Sparkles, Square, Video, RotateCcw, PanelLeftClose, PanelLeftOpen, ExternalLink, LogOut, Settings2 } from 'lucide-react';
import { Access, Admin, type User } from './Access';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Mode = 'chat' | 'image' | 'video';
type Message = { id: string; role: 'user' | 'assistant'; content: string; kind?: 'image' | 'video'; url?: string; error?: boolean; taskId?: string; hasReference?: boolean };
type Conversation = { id: string; title: string; updatedAt: number; messages: Message[] };
const storageKey = (id: string) => `lvovl-conversations-${id}`;
const suggestions = [
  { icon: Sparkles, title: '头脑风暴', text: '帮我想几个有创意的周末计划' },
  { icon: MessageSquare, title: '写作助手', text: '帮我写一封简洁友好的工作邮件' },
  { icon: ImageIcon, title: '生成图片', text: '一只在阳光下读书的橘猫', mode: 'image' as Mode },
  { icon: Video, title: '创作视频', text: '黄昏时分，海浪轻轻拍打沙滩', mode: 'video' as Mode },
];
function readConversations(id: string): Conversation[] {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(id)) || '[]');
    return Array.isArray(value) ? value.filter(c => c && typeof c.id === 'string' && Array.isArray(c.messages)) : [];
  } catch { return []; }
}
function errorMessage(status: number, data: unknown): string {
  if (status === 401) return '登录状态已失效，请重新登录。';
  if (data && typeof data === 'object' && 'error' in data) {
    const error = (data as { error: unknown }).error;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  }
  return `请求失败（HTTP ${status}），请稍后重试。`;
}
async function parseJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(errorMessage(response.status, data));
  return data;
}
const authHeaders = { 'Content-Type': 'application/json' };

function pause(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

async function readChat(response: Response, update: (text: string) => void) {
  if (!response.ok) throw new Error(errorMessage(response.status, await response.json().catch(() => ({}))));
  if (response.headers.get('content-type')?.includes('application/json')) {
    const { text } = await parseJson(response);
    if (!text) throw new Error('服务未返回聊天内容。');
    update(text);
    return;
  }
  if (!response.body) throw new Error('浏览器不支持流式响应。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '', answer = '', complete = false;
  while (true) {
    const { done, value } = await reader.read();
    buffer += value || '';
    const lines = buffer.split(/\r?\n/);
    buffer = done ? '' : lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { complete = true; continue; }
      if (!payload) continue;
      let chunk;
      try { chunk = JSON.parse(payload); } catch { throw new Error('聊天流格式异常，请重试。'); }
      if (chunk.error) throw new Error('上游中断了本次回答，请稍后重试。');
      if (chunk.choices?.[0]?.finish_reason) complete = true;
      const delta = chunk.choices?.[0]?.delta?.content;
      if (typeof delta === 'string') { answer += delta; update(answer); }
    }
    if (done) break;
  }
  if (!answer) throw new Error('服务没有返回文字，请稍后重试。');
  if (!complete) update(answer + '\n\n> 连接提前结束，回答可能不完整。');
}

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [historyUserId, setHistoryUserId] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [adminOpen, setAdminOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('chat');
  const [ratio, setRatio] = useState({ image: '1:1', video: '16:9' });
  const [duration, setDuration] = useState(5);
  const [reference, setReference] = useState<File | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const active = conversations.find(c => c.id === activeId);
  useEffect(() => { sessionStorage.removeItem('muse-chat-key'); fetch('/api/auth/me').then(r => r.json()).then(d => setUser(d.user || null)).catch(() => {}).finally(() => setLoading(false)); }, []);
  useEffect(() => { setConversations(user ? readConversations(user.id) : []); setHistoryUserId(user?.id || null); setActiveId(null); }, [user?.id]);
  useEffect(() => { if (user && historyUserId === user.id) try { localStorage.setItem(storageKey(user.id), JSON.stringify(conversations)); } catch { setNotice('浏览器存储空间已满，新消息可能无法保存。'); } }, [user, historyUserId, conversations]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [active?.messages, busy]);
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer); } }, [notice]);

  function updateMessage(conversationId: string, messageId: string, patch: Partial<Message>) {
    setConversations(items => items.map(c => c.id === conversationId ? { ...c, updatedAt: Date.now(), messages: c.messages.map(m => m.id === messageId ? { ...m, ...patch } : m) } : c));
  }
  function startNew() { setReference(null); abortRef.current?.abort(); setBusy(false); setActiveId(null); setInput(''); setMode('chat'); setMobileOpen(false); textareaRef.current?.focus(); }
  function removeConversation(id: string) { if (!window.confirm('确定删除这段对话？删除后无法恢复。')) return; if (activeId === id) startNew(); setConversations(items => items.filter(c => c.id !== id)); setMenuId(null); }
  function renameConversation(id: string, title: string) { const name = window.prompt('重命名对话', title)?.trim(); if (name) setConversations(items => items.map(c => c.id === id ? { ...c, title: name.slice(0, 60) } : c)); setMenuId(null); }
  function selectConversation(id: string) { setReference(null); if (busy) abortRef.current?.abort(); setBusy(false); setActiveId(id); setInput(''); setMode('chat'); setMobileOpen(false); setMenuId(null); }
  function selectMode(next: Mode) { if (mode !== next) setReference(null); setMode(next); setShowMenu(false); textareaRef.current?.focus(); }
  async function logout() { setReference(null); abortRef.current?.abort(); await fetch('/api/auth/logout', { method: 'POST' }); setUser(null); setAdminOpen(false); }
  function stop() { abortRef.current?.abort(); setBusy(false); }

  async function track(id: string, reply: Message, taskId: string, signal: AbortSignal) {
    const label = reply.kind === 'video' ? '视频' : '图片';
    const start = Date.now();
    let failures = 0;
    updateMessage(id, reply.id, { taskId, error: false, content: label + '任务已提交，正在查询…' });
    while (Date.now() - start < 900000) {
      await pause(signal, failures ? Math.min(15000, 3000 * 2 ** failures) : reply.kind === 'video' ? 5000 : 3000);
      const response = await fetch('/api/' + reply.kind + '/' + encodeURIComponent(taskId), { signal }).catch(() => null);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!response || response.status === 429 || response.status >= 500) {
        if (++failures < 5) continue;
        throw new Error(response ? errorMessage(response.status, await response.json().catch(() => ({}))) : '网络异常，稍后可以继续查询。');
      }
      failures = 0;
      const task = await parseJson(response);
      if (task.status === 'failed') {
        updateMessage(id, reply.id, { error: true, taskId: undefined, content: task.error || '任务失败。' });
        return;
      }
      if (task.url) {
        updateMessage(id, reply.id, { content: label + '已生成', url: task.url, taskId: undefined, error: false });
        return;
      }
      updateMessage(id, reply.id, { content: label + (task.status === 'queued' ? '排队中' : '生成中') + ' · 已等待 ' + Math.floor((Date.now()-start)/1000) + ' 秒' });
    }
    throw new Error('等待已超过 15 分钟，可以稍后继续查询原任务。');
  }
  async function resume(id: string, reply: Message) {
    if (busy || !reply.taskId) return;
    const controller = new AbortController(); abortRef.current = controller; setBusy(true);
    try { await track(id, reply, reply.taskId, controller.signal); }
    catch (error) { updateMessage(id, reply.id, { error: true, content: controller.signal.aborted ? '已停止查询。' : (error as Error).message }); }
    finally { if (abortRef.current === controller) { abortRef.current = null; setBusy(false); } }
  }
  async function send(override?: string, overrideMode?: Mode, overrideHistory?: Message[]) {
    const text = (override ?? input).trim();
    const chosenMode = overrideMode ?? mode;
    if (!text || busy) return;
    if (!user) return;
    const id = activeId || crypto.randomUUID();
    const previous = overrideHistory ?? conversations.find(c => c.id === id)?.messages ?? [];
    const userMessage: Message = { id: crypto.randomUUID(), role: 'user', content: text };
    const reply: Message = { id: crypto.randomUUID(), role: 'assistant', content: '', kind: chosenMode === 'chat' ? undefined : chosenMode, hasReference: chosenMode !== 'chat' && !!reference };
    setConversations(items => {
      const found = items.find(c => c.id === id);
      if (found) return items.map(c => c.id === id ? { ...c, updatedAt: Date.now(), messages: [...c.messages, userMessage, reply] } : c);
      return [{ id, title: text.slice(0, 28), updatedAt: Date.now(), messages: [userMessage, reply] }, ...items];
    });
    setActiveId(id); setInput(''); setBusy(true); setReference(null);
    const controller = new AbortController(); abortRef.current = controller;
    try {
      if (chosenMode === 'chat') {
        const messages = [...previous, userMessage].filter(m => !m.error && !m.kind && m.content).map(({ role, content }) => ({ role, content })).slice(-80);
        while (messages.length > 1 && JSON.stringify({ messages }).length > 32000) messages.shift();
        if (messages[0].role === 'assistant') messages.shift();
        const response = await fetch('/api/chat', { method: 'POST', headers: authHeaders, body: JSON.stringify({ messages }), signal: controller.signal });
        await readChat(response, content => updateMessage(id, reply.id, { content }));
      } else {
        const reference_image = reference ? await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('无法读取参考图。'));
          reader.readAsDataURL(reference);
        }) : undefined;
        const body = { prompt: text, size: ratio[chosenMode], reference_image, ...(chosenMode === 'video' ? { duration } : { async: true }) };
        const response = await fetch('/api/' + chosenMode, { method: 'POST', headers: authHeaders, body: JSON.stringify(body), signal: controller.signal });
        const task = await parseJson(response);
        if (task.url) updateMessage(id, reply.id, { content: chosenMode === 'image' ? '图片已生成' : '视频已生成', url: task.url });
        else if (task.id) await track(id, reply, task.id, controller.signal);
        else throw new Error(task.error || '没有收到任务编号。');
      }
    } catch (error) {
      if (controller.signal.aborted) updateMessage(id, reply.id, { content: chosenMode === 'chat' ? '已停止生成。' : '已停止等待，上游任务可能仍在运行。', error: true });
      else updateMessage(id, reply.id, { content: error instanceof Error ? error.message : '请求失败，请重试。', error: true });
    } finally { if (abortRef.current === controller) { abortRef.current = null; setBusy(false); } }
  }
  async function copy(text: string, id: string) { try { await navigator.clipboard.writeText(text); setCopiedId(id); setTimeout(() => setCopiedId(null), 2000); } catch { setNotice('复制失败，请检查浏览器剪贴板权限。'); } }
  function retry() {
    if (!active || busy) return;
    const last = active.messages.at(-1);
    const user = active.messages.at(-2);
    if (!last?.error || user?.role !== 'user') return;
    const prior = active.messages.slice(0, -2);
    setConversations(items => items.map(c => c.id === active.id ? { ...c, messages: prior } : c));
    // The request uses the current state on the next render.
    setTimeout(() => send(user.content, last.kind || 'chat', prior), 0);
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }

  if (loading) return <div className="access-page">正在载入 lvovl Ai…</div>;
  if (!user) return <Access onLogin={setUser}/>;
  if (adminOpen && user.role === 'admin') return <Admin onClose={() => setAdminOpen(false)} onLogout={() => void logout()}/>;
  return <div className="app-shell">
    {mobileOpen && <button className="mobile-backdrop" aria-label="关闭侧边栏" onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? '' : 'collapsed'} ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-top"><button className="brand" onClick={startNew} aria-label="lvovl Ai 首页"><span className="brand-mark"><Sparkles size={18} strokeWidth={2.5}/></span><span>lvovl<span className="brand-light"> Ai</span></span></button><button className="icon-button sidebar-toggle" onClick={() => { setSidebarOpen(false); setMobileOpen(false); }} title="收起侧边栏"><PanelLeftClose size={19}/></button></div>
      <button className="new-chat" onClick={startNew}><Plus size={18}/><span>新对话</span></button>
      <div className="sidebar-scroll"><div className="nav-label">最近的对话</div>
        {conversations.length === 0 ? <div className="empty-history">你的对话会显示在这里</div> : [...conversations].sort((a,b) => b.updatedAt-a.updatedAt).map(c => <div key={c.id} className={`history-item ${activeId === c.id ? 'selected' : ''}`}><button className="history-link" onClick={() => selectConversation(c.id)} title={c.title}><MessageSquare size={16}/><span>{c.title}</span></button><button className="history-more" onClick={() => setMenuId(menuId === c.id ? null : c.id)} aria-label={`管理 ${c.title}`} aria-expanded={menuId === c.id}><MoreHorizontal size={17}/></button>{menuId === c.id && <div className="history-menu"><button onClick={() => renameConversation(c.id,c.title)}>重命名</button><button className="danger" onClick={() => removeConversation(c.id)}>删除对话</button></div>}</div>)}
      </div>
      <div className="sidebar-bottom"><div className="storage-note"><span className="storage-dot"/>对话仅保存在此浏览器</div><button className="settings-link" onClick={() => user.role === 'admin' ? setAdminOpen(true) : void logout()}>{user.role === 'admin' ? <Settings2 size={18}/> : <LogOut size={18}/>}<span>{user.role === 'admin' ? '管理后台' : '退出登录'}</span></button></div>
    </aside>
    <div className="main-area">
      <header className="topbar"><div className="topbar-left"><button className="icon-button mobile-menu" onClick={() => setMobileOpen(true)} aria-label="打开侧边栏"><Menu size={20}/></button>{!sidebarOpen && <button className="icon-button desktop-expand" onClick={() => setSidebarOpen(true)} title="展开侧边栏"><PanelLeftOpen size={20}/></button>}<span className="model-name">lvovl Ai</span></div><div className="topbar-right"><span className="topbar-status">{user.email}</span><button className="icon-button help-button" onClick={() => void logout()} title="退出登录"><LogOut size={19}/></button></div></header>
      <main className={`conversation ${active ? 'has-messages' : ''}`}>
        {!active ? <div className="welcome"><div className="welcome-icon"><Sparkles size={28} strokeWidth={1.8}/></div><div className="eyebrow">你的灵感伙伴</div><h1>让想法，继续生长。</h1><p>从一个问题开始，探索更多可能。</p><div className="suggestions">{suggestions.map(s => <button key={s.title} className="suggestion" onClick={() => { selectMode(s.mode || 'chat'); setInput(s.text); textareaRef.current?.focus(); }}><s.icon size={20} strokeWidth={1.7}/><span><strong>{s.title}</strong><small>{s.text}</small></span><ArrowUp className="suggestion-arrow" size={15}/></button>)}</div></div> : <div className="messages" aria-live="polite">{active.messages.map(m => <div key={m.id} className={`message-row ${m.role}`}><div className="message-body">{m.role === 'assistant' && <div className="assistant-avatar"><Sparkles size={15}/></div>}<div className={`message-content ${m.error ? 'error-message' : ''}`}>{m.role === 'user' ? <div className="user-bubble">{m.content}</div> : <div className="assistant-text">{m.url && m.kind === 'image' && <a href={m.url} target="_blank" rel="noreferrer" className="media-link"><img src={m.url} alt="生成的图片"/></a>}{m.url && m.kind === 'video' && <video src={m.url} controls playsInline className="generated-video"/>}{(!m.url || m.kind === 'video') && <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content || (busy ? '正在思考…' : '')}</ReactMarkdown>}{m.content && !m.error && !busy && !m.kind && <button className="copy-button" onClick={() => copy(m.content,m.id)} title="复制回答">{copiedId === m.id ? <Check size={15}/> : <Copy size={15}/>}<span>{copiedId === m.id ? '已复制' : '复制'}</span></button>}{m.taskId && !busy && <button className="retry-button" onClick={() => void resume(active.id,m)}><RotateCcw size={14}/> 继续查询</button>}{m.error && m.hasReference && !m.taskId && <small>请重新选择参考图后提交。</small>}{m.error && !m.taskId && !m.hasReference && !busy && m.id === active.messages.at(-1)?.id && <button className="retry-button" onClick={retry}><RotateCcw size={14}/> 重试</button>}</div>}</div></div></div>)}<div ref={endRef}/></div>}
      </main>
      <div className="composer-wrap"><div className="composer"><textarea ref={textareaRef} value={input} maxLength={4000} onChange={e => setInput(e.target.value)} onKeyDown={onKeyDown} rows={1} placeholder={mode === 'image' ? '描述你想生成的图片…' : mode === 'video' ? '描述你想生成的视频…' : '给 lvovl Ai 发送消息…'} aria-label="输入消息"/>{mode !== 'chat' && <div className="media-settings">
        <label>比例 <select aria-label="画面比例" value={ratio[mode]} onChange={e => setRatio({ ...ratio, [mode]: e.target.value })}>
          {(mode === 'image' ? ['1:1','16:9','9:16','4:3','3:4'] : ['16:9','9:16','1:1']).map(v => <option key={v}>{v}</option>)}
        </select></label>
        {mode === 'video' && <label>时长 <select aria-label="视频时长" value={duration} onChange={e => setDuration(Number(e.target.value))}>
          {Array.from({ length: 30 }, (_, i) => <option key={i} value={i+1}>{i+1} 秒</option>)}
        </select></label>}
        {reference ? <button type="button" title="移除参考图" onClick={() => setReference(null)}>移除 · {reference.name}</button> :
          <label className="reference">＋ 参考图<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (!file) return;
            if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 2097152) setNotice('请选择不超过 2 MB 的 PNG、JPEG 或 WebP 图片。');
            else setReference(file);
          }}/></label>}
      </div>}<div className="composer-toolbar"><div className="composer-tools"><div className="mode-holder"><button className="mode-button" onClick={() => setShowMenu(!showMenu)} aria-expanded={showMenu}>{mode === 'chat' ? <Sparkles size={16}/> : mode === 'image' ? <ImageIcon size={16}/> : <Video size={16}/>}<span>{mode === 'chat' ? 'Muse Spark' : mode === 'image' ? '生成图片' : '生成视频'}</span><ChevronDown size={14}/></button>{showMenu && <div className="mode-menu"><button className={mode === 'chat' ? 'active' : ''} onClick={() => selectMode('chat')}><Sparkles size={17}/><span><strong>对话</strong><small>提问、写作与代码</small></span>{mode === 'chat' && <Check size={15}/>}</button><button className={mode === 'image' ? 'active' : ''} onClick={() => selectMode('image')}><ImageIcon size={17}/><span><strong>生成图片</strong><small>将想法变成画面</small></span>{mode === 'image' && <Check size={15}/>}</button><button className={mode === 'video' ? 'active' : ''} onClick={() => selectMode('video')}><Video size={17}/><span><strong>生成视频</strong><small>将描述变成短片</small></span>{mode === 'video' && <Check size={15}/>}</button></div>}</div><span className="tool-divider"/><span className="composer-hint">{mode === 'chat' ? '支持连续对话' : reference ? '参考图将发送到生成服务' : '可添加参考图'}</span></div>{busy ? <button className="send-button" onClick={stop} title="停止等待" aria-label="停止等待"><Square size={15} fill="currentColor"/></button> : <button className="send-button" disabled={!input.trim()} onClick={() => void send()} title="发送" aria-label="发送"><ArrowUp size={19}/></button>}</div></div><div className="disclaimer">lvovl Ai 可能会出错。重要信息请核实。<span className="separator">·</span><a href="https://app.devin.ai/sessions/44310c311b2340a89bb4c16a97e104dd" target="_blank" rel="noreferrer">提出建议 <ExternalLink size={11}/></a></div></div>
    </div>
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>;
}
