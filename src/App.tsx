import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, CircleHelp, Copy, Image as ImageIcon, Menu, MessageSquare, MoreHorizontal, Plus, Settings2, Sparkles, Square, Video, X, RotateCcw, PanelLeftClose, PanelLeftOpen, ExternalLink } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Mode = 'chat' | 'image' | 'video';
type Message = { id: string; role: 'user' | 'assistant'; content: string; kind?: 'image' | 'video'; url?: string; error?: boolean };
type Conversation = { id: string; title: string; updatedAt: number; messages: Message[] };
const storageKey = 'muse-chat-conversations-v1';
const keyStorage = 'muse-chat-key';
const suggestions = [
  { icon: Sparkles, title: '头脑风暴', text: '帮我想几个有创意的周末计划' },
  { icon: MessageSquare, title: '写作助手', text: '帮我写一封简洁友好的工作邮件' },
  { icon: ImageIcon, title: '生成图片', text: '一只在阳光下读书的橘猫', mode: 'image' as Mode },
  { icon: Video, title: '创作视频', text: '黄昏时分，海浪轻轻拍打沙滩', mode: 'video' as Mode },
];
function readConversations(): Conversation[] {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(value) ? value.filter(c => c && typeof c.id === 'string' && Array.isArray(c.messages)) : [];
  } catch { return []; }
}
function errorMessage(status: number, data: unknown): string {
  if (status === 401) return 'API Key 无效或尚未配置，请在连接设置中检查。';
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
function authHeaders(key: string) { return { 'Content-Type': 'application/json', ...(key ? { 'X-Muse-Key': key } : {}) }; }

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>(readConversations);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('chat');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [key, setKey] = useState(() => sessionStorage.getItem(keyStorage) || '');
  const [draftKey, setDraftKey] = useState(key);
  const [serverConfigured, setServerConfigured] = useState(false);
  const [upstreamSecure, setUpstreamSecure] = useState<boolean | null>(null);
  const [authStatus, setAuthStatus] = useState<'unverified' | 'verified' | 'invalid'>('unverified');
  const [serverName, setServerName] = useState('muse2api');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const active = conversations.find(c => c.id === activeId);
  const configured = serverConfigured || !!key;
  const connected = upstreamSecure === true && authStatus === 'verified';
  const connectionLabel = upstreamSecure === false ? '连接不安全' : authStatus === 'invalid' ? '认证失败' : connected ? '已连接' : configured ? '待验证' : '待连接';

  useEffect(() => {
    fetch('/api/config').then(r => r.json()).then(data => { setServerConfigured(!!data.configured); setServerName(data.upstream || 'muse2api'); setUpstreamSecure(data.secure === true); }).catch(() => {});
  }, []);
  useEffect(() => { try { localStorage.setItem(storageKey, JSON.stringify(conversations)); } catch { setNotice('浏览器存储空间已满，新消息可能无法保存。'); } }, [conversations]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [active?.messages, busy]);
  useEffect(() => {
    if (!showSettings) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keyInputRef.current?.focus();
    return () => opener?.focus();
  }, [showSettings]);
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer); } }, [notice]);

  function updateMessage(conversationId: string, messageId: string, patch: Partial<Message>) {
    setConversations(items => items.map(c => c.id === conversationId ? { ...c, updatedAt: Date.now(), messages: c.messages.map(m => m.id === messageId ? { ...m, ...patch } : m) } : c));
  }
  function startNew() { abortRef.current?.abort(); setBusy(false); setActiveId(null); setInput(''); setMode('chat'); setMobileOpen(false); textareaRef.current?.focus(); }
  function removeConversation(id: string) { if (!window.confirm('确定删除这段对话？删除后无法恢复。')) return; if (activeId === id) startNew(); setConversations(items => items.filter(c => c.id !== id)); setMenuId(null); }
  function renameConversation(id: string, title: string) { const name = window.prompt('重命名对话', title)?.trim(); if (name) setConversations(items => items.map(c => c.id === id ? { ...c, title: name.slice(0, 60) } : c)); setMenuId(null); }
  function selectConversation(id: string) { if (busy) abortRef.current?.abort(); setBusy(false); setActiveId(id); setInput(''); setMode('chat'); setMobileOpen(false); setMenuId(null); }
  function selectMode(next: Mode) { setMode(next); setShowMenu(false); textareaRef.current?.focus(); }
  function saveKey(e: FormEvent) { e.preventDefault(); const value = draftKey.trim(); if (value) sessionStorage.setItem(keyStorage, value); else sessionStorage.removeItem(keyStorage); setKey(value); setAuthStatus('unverified'); setShowSettings(false); setNotice(value ? '密钥已保存在当前标签页，尚未验证。' : '已清除当前标签页的密钥。'); }
  function stop() { abortRef.current?.abort(); setBusy(false); }

  async function send(override?: string, overrideMode?: Mode, overrideHistory?: Message[]) {
    const text = (override ?? input).trim();
    const chosenMode = overrideMode ?? mode;
    if (!text || busy) return;
    if (!configured) { setDraftKey(key); setShowSettings(true); return; }
    const id = activeId || crypto.randomUUID();
    const previous = overrideHistory ?? conversations.find(c => c.id === id)?.messages ?? [];
    const user: Message = { id: crypto.randomUUID(), role: 'user', content: text };
    const reply: Message = { id: crypto.randomUUID(), role: 'assistant', content: '', kind: chosenMode === 'chat' ? undefined : chosenMode };
    setConversations(items => {
      const found = items.find(c => c.id === id);
      if (found) return items.map(c => c.id === id ? { ...c, updatedAt: Date.now(), messages: [...c.messages, user, reply] } : c);
      return [{ id, title: text.slice(0, 28), updatedAt: Date.now(), messages: [user, reply] }, ...items];
    });
    setActiveId(id); setInput(''); setBusy(true);
    const controller = new AbortController(); abortRef.current = controller;
    try {
      if (chosenMode === 'chat') {
        const messages = [...previous, user].filter(m => !m.error && !m.kind && m.content).map(({ role, content }) => ({ role, content }));
        const response = await fetch('/api/chat', { method: 'POST', headers: authHeaders(key), body: JSON.stringify({ messages }), signal: controller.signal });
        if (response.status === 401 || response.status === 403) setAuthStatus('invalid');
        if (!response.ok) throw new Error(errorMessage(response.status, await response.json().catch(() => ({}))));
        setAuthStatus('verified');
        if (!response.body) throw new Error('浏览器不支持流式响应。');
        const reader = response.body.getReader(); const decoder = new TextDecoder();
        let buffer = ''; let answer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          const events = buffer.split('\n\n'); buffer = events.pop() || '';
          for (const event of events) {
            for (const line of event.split('\n')) {
              if (!line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;
              try {
                const chunk = JSON.parse(payload);
                const delta = chunk.choices?.[0]?.delta?.content;
                if (typeof delta === 'string') { answer += delta; updateMessage(id, reply.id, { content: answer }); }
              } catch { /* Ignore malformed SSE events. */ }
            }
          }
        }
        if (!answer) throw new Error('服务没有返回文字，请稍后重试。');
      } else if (chosenMode === 'image') {
        const response = await fetch('/api/image', { method: 'POST', headers: authHeaders(key), body: JSON.stringify({ prompt: text }), signal: controller.signal });
        if (response.status === 401 || response.status === 403) setAuthStatus('invalid');
        const data = await parseJson(response);
        setAuthStatus('verified');
        updateMessage(id, reply.id, { content: '图片已生成', url: data.url });
      } else {
        const response = await fetch('/api/video', { method: 'POST', headers: authHeaders(key), body: JSON.stringify({ prompt: text }), signal: controller.signal });
        if (response.status === 401 || response.status === 403) setAuthStatus('invalid');
        const task = await parseJson(response);
        setAuthStatus('verified');
        if (!task.id) throw new Error('服务未返回视频任务 ID。');
        updateMessage(id, reply.id, { content: '正在生成视频，通常需要一些时间…' });
        for (let i = 0; i < 120; i++) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 5000);
            controller.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
          });
          const poll = await fetch(`/api/video/${encodeURIComponent(task.id)}`, { headers: authHeaders(key), signal: controller.signal });
          if (poll.status === 401 || poll.status === 403) setAuthStatus('invalid');
          const status = await parseJson(poll);
          if (status.status === 'succeeded') { if (!status.result?.url) throw new Error('视频已完成，但没有可用的下载链接。'); updateMessage(id, reply.id, { content: '视频已生成', url: status.result.url }); break; }
          if (status.status === 'failed') throw new Error(status.error || '视频生成失败。');
          if (i === 119) throw new Error('视频等待超时，请稍后重试。');
        }
      }
    } catch (error) {
      if (controller.signal.aborted) updateMessage(id, reply.id, { content: '已停止生成。', error: true });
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
  function onDialogKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') { e.stopPropagation(); setShowSettings(false); return; }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href]') || []);
    if (!focusables.length) return;
    const first = focusables[0]; const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }

  return <div className="app-shell">
    {mobileOpen && <button className="mobile-backdrop" aria-label="关闭侧边栏" onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? '' : 'collapsed'} ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-top"><button className="brand" onClick={startNew} aria-label="Muse Chat 首页"><span className="brand-mark"><Sparkles size={18} strokeWidth={2.5}/></span><span>Muse<span className="brand-light"> Chat</span></span></button><button className="icon-button sidebar-toggle" onClick={() => { setSidebarOpen(false); setMobileOpen(false); }} title="收起侧边栏"><PanelLeftClose size={19}/></button></div>
      <button className="new-chat" onClick={startNew}><Plus size={18}/><span>新对话</span></button>
      <div className="sidebar-scroll"><div className="nav-label">最近的对话</div>
        {conversations.length === 0 ? <div className="empty-history">你的对话会显示在这里</div> : [...conversations].sort((a,b) => b.updatedAt-a.updatedAt).map(c => <div key={c.id} className={`history-item ${activeId === c.id ? 'selected' : ''}`}><button className="history-link" onClick={() => selectConversation(c.id)} title={c.title}><MessageSquare size={16}/><span>{c.title}</span></button><button className="history-more" onClick={() => setMenuId(menuId === c.id ? null : c.id)} aria-label={`管理 ${c.title}`} aria-expanded={menuId === c.id}><MoreHorizontal size={17}/></button>{menuId === c.id && <div className="history-menu"><button onClick={() => renameConversation(c.id,c.title)}>重命名</button><button className="danger" onClick={() => removeConversation(c.id)}>删除对话</button></div>}</div>)}
      </div>
      <div className="sidebar-bottom"><div className="storage-note"><span className="storage-dot"/>对话仅保存在此浏览器</div><button className="settings-link" onClick={() => { setDraftKey(key); setShowSettings(true); }}><Settings2 size={18}/><span>连接设置</span><span className={`connection-dot ${connected ? 'online' : ''}`} /></button></div>
    </aside>
    <div className="main-area">
      <header className="topbar"><div className="topbar-left"><button className="icon-button mobile-menu" onClick={() => setMobileOpen(true)} aria-label="打开侧边栏"><Menu size={20}/></button>{!sidebarOpen && <button className="icon-button desktop-expand" onClick={() => setSidebarOpen(true)} title="展开侧边栏"><PanelLeftOpen size={20}/></button>}<button className="model-name" onClick={() => { setDraftKey(key); setShowSettings(true); }}>Muse Chat <ChevronDown size={16}/></button></div><div className="topbar-right"><span className="topbar-status"><span className={`connection-dot ${connected ? 'online' : ''}`}/>{connectionLabel}</span><button className="icon-button help-button" onClick={() => { setDraftKey(key); setShowSettings(true); }} title="连接帮助"><CircleHelp size={19}/></button></div></header>
      <main className={`conversation ${active ? 'has-messages' : ''}`}>
        {!active ? <div className="welcome"><div className="welcome-icon"><Sparkles size={28} strokeWidth={1.8}/></div><div className="eyebrow">你的灵感伙伴</div><h1>让想法，继续生长。</h1><p>从一个问题开始，探索更多可能。</p><div className="suggestions">{suggestions.map(s => <button key={s.title} className="suggestion" onClick={() => { selectMode(s.mode || 'chat'); setInput(s.text); textareaRef.current?.focus(); }}><s.icon size={20} strokeWidth={1.7}/><span><strong>{s.title}</strong><small>{s.text}</small></span><ArrowUp className="suggestion-arrow" size={15}/></button>)}</div></div> : <div className="messages" aria-live="polite">{active.messages.map(m => <div key={m.id} className={`message-row ${m.role}`}><div className="message-body">{m.role === 'assistant' && <div className="assistant-avatar"><Sparkles size={15}/></div>}<div className={`message-content ${m.error ? 'error-message' : ''}`}>{m.role === 'user' ? <div className="user-bubble">{m.content}</div> : <div className="assistant-text">{m.url && m.kind === 'image' && <a href={m.url} target="_blank" rel="noreferrer" className="media-link"><img src={m.url} alt="生成的图片"/></a>}{m.url && m.kind === 'video' && <video src={m.url} controls playsInline className="generated-video"/>}{(!m.url || m.kind === 'video') && <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content || (busy ? '正在思考…' : '')}</ReactMarkdown>}{m.content && !m.error && !busy && !m.kind && <button className="copy-button" onClick={() => copy(m.content,m.id)} title="复制回答">{copiedId === m.id ? <Check size={15}/> : <Copy size={15}/>}<span>{copiedId === m.id ? '已复制' : '复制'}</span></button>}{m.error && <button className="retry-button" onClick={retry}><RotateCcw size={14}/> 重试</button>}</div>}</div></div></div>)}<div ref={endRef}/></div>}
      </main>
      <div className="composer-wrap"><div className="composer"><textarea ref={textareaRef} value={input} maxLength={4000} onChange={e => setInput(e.target.value)} onKeyDown={onKeyDown} rows={1} placeholder={mode === 'image' ? '描述你想生成的图片…' : mode === 'video' ? '描述你想生成的视频…' : '给 Muse 发送消息…'} aria-label="输入消息"/><div className="composer-toolbar"><div className="composer-tools"><div className="mode-holder"><button className="mode-button" onClick={() => setShowMenu(!showMenu)} aria-expanded={showMenu}>{mode === 'chat' ? <Sparkles size={16}/> : mode === 'image' ? <ImageIcon size={16}/> : <Video size={16}/>}<span>{mode === 'chat' ? 'Muse Spark' : mode === 'image' ? '生成图片' : '生成视频'}</span><ChevronDown size={14}/></button>{showMenu && <div className="mode-menu"><button className={mode === 'chat' ? 'active' : ''} onClick={() => selectMode('chat')}><Sparkles size={17}/><span><strong>对话</strong><small>提问、写作与代码</small></span>{mode === 'chat' && <Check size={15}/>}</button><button className={mode === 'image' ? 'active' : ''} onClick={() => selectMode('image')}><ImageIcon size={17}/><span><strong>生成图片</strong><small>将想法变成画面</small></span>{mode === 'image' && <Check size={15}/>}</button><button className={mode === 'video' ? 'active' : ''} onClick={() => selectMode('video')}><Video size={17}/><span><strong>生成视频</strong><small>将描述变成短片</small></span>{mode === 'video' && <Check size={15}/>}</button></div>}</div><span className="tool-divider"/><span className="composer-hint">{mode === 'chat' ? '支持连续对话' : mode === 'image' ? '正方形图片' : '5 秒短片'}</span></div>{busy ? <button className="send-button" onClick={stop} title="停止生成" aria-label="停止生成"><Square size={15} fill="currentColor"/></button> : <button className="send-button" disabled={!input.trim()} onClick={() => void send()} title="发送" aria-label="发送"><ArrowUp size={19}/></button>}</div></div><div className="disclaimer">Muse 可能会出错。重要信息请核实。<span className="separator">·</span><a href="https://app.devin.ai/sessions/44310c311b2340a89bb4c16a97e104dd" target="_blank" rel="noreferrer">提出建议 <ExternalLink size={11}/></a></div></div>
    </div>
    {notice && <div className="toast" role="status">{notice}</div>}
    {showSettings && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setShowSettings(false); }}><div className="settings-modal" ref={dialogRef} onKeyDown={onDialogKeyDown} role="dialog" aria-modal="true" aria-labelledby="settings-heading"><div className="modal-header"><div><span className="modal-eyebrow">PREFERENCES</span><h2 id="settings-heading">连接设置</h2></div><button className="icon-button" onClick={() => setShowSettings(false)} aria-label="关闭"><X size={19}/></button></div><p className="modal-description">连接 Muse 服务，开始对话与创作。</p><div className="connection-card"><div className="connection-icon"><Sparkles size={19}/></div><div><strong>muse2api</strong><small>{serverName}</small></div><span className={`connection-pill ${connected ? 'online' : ''}`}>{connectionLabel}</span></div><form onSubmit={saveKey}><label htmlFor="api-key">API Key</label><input ref={keyInputRef} id="api-key" type="password" autoComplete="off" value={draftKey} onChange={e => setDraftKey(e.target.value)} placeholder={serverConfigured ? '服务端已配置，无需在此输入' : '粘贴 muse2api 的 API Key'}/><p className="field-help">{upstreamSecure === false ? '当前上游仅支持明文 HTTP，服务端会拒绝发送密钥。请先配置可信的 HTTPS 上游。不要输入真实密钥。' : serverConfigured ? '当前使用服务端密钥；无需在浏览器输入。' : '密钥只保存在当前浏览器标签页，关闭后自动清除；首次请求后验证。'}</p><button className="save-button" type="submit">保存设置 <ArrowDown size={16} className="save-arrow"/></button></form><div className="modal-footer"><CircleHelp size={16}/><span>在 muse2api 控制台获取 API Key。服务不支持工具调用型智能体。</span></div></div></div>}
  </div>;
}
