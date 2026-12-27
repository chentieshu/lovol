import { Attachments, Sources, Dictate, useAttachments } from './Attachments';
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  PanelsTopLeft,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Sparkles,
  Square,
  Video,
  RotateCcw,
  PanelLeftClose,
  PanelLeftOpen,
  ExternalLink,
  LogOut,
  Settings2,
} from 'lucide-react';
import { Access, Admin, type User } from './Access';
import { Outputs, removeMedia, storeMedia, type Artifact } from './Outputs';
import { chatParts, explainFailure } from '../worker/outputs.js';
import { detectMode } from './intent.js';
import { Studio, type Production } from './Studio';
import { hasAccess } from '../shared/access.js';
import { ratios } from '../shared/studio.js';
import type { Creation } from './Canvas';
import './canvas/board.css';
import { ActivityTrace } from './ActivityTrace';

type Mode = 'chat' | 'image' | 'video';
type Selection = Mode | 'auto';
import { exclusive, readRow, loadRows, prefix, pending, pause, type Conversation, type Message } from './threads';
const Canvas = lazy(() => import('./Canvas'));
const suggestions = [
  { icon: Sparkles, title: '头脑风暴', text: '帮我想几个有创意的周末计划' },
  { icon: MessageSquare, title: '写作助手', text: '帮我写一封简洁友好的工作邮件' },
  { icon: ImageIcon, title: '生成图片', text: '一只在阳光下读书的橘猫', mode: 'image' as Mode },
  { icon: Video, title: '创作视频', text: '黄昏时分，海浪轻轻拍打沙滩', mode: 'video' as Mode },
];
function errorMessage(status: number, data: unknown): string {
  if (status === 401) {
    window.dispatchEvent(new Event('session-check'));
    return '登录状态已失效，请重新登录。';
  }
  if (data && typeof data === 'object' && 'error' in data) {
    const error = (data as { error: unknown }).error;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string')
      return error.message;
  }
  return `请求失败（HTTP ${status}），请稍后重试。`;
}
async function parseJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(errorMessage(response.status, data));
  return data;
}
const authHeaders = { 'Content-Type': 'application/json' };

async function readChat(
  response: Response,
  update: (text: string) => void,
): Promise<{ text: string; media: Artifact[]; complete: boolean }> {
  if (!response.ok) throw new Error(errorMessage(response.status, await response.json().catch(() => ({}))));
  if (response.headers.get('content-type')?.includes('application/json')) {
    const { text, media = [] } = await parseJson(response);
    if (!text && !media.length) throw new Error('服务未返回内容。');
    return { text: text || '', media, complete: true };
  }
  if (!response.body) throw new Error('浏览器不支持流式响应。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '',
    answer = '',
    complete = false;
  const media: Artifact[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += value || '';
      const lines = buffer.split(/\r?\n/);
      buffer = done ? '' : lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          complete = true;
          continue;
        }
        if (!payload) continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          throw new Error('聊天流格式异常。');
        }
        const parts = chatParts(chunk);
        if (parts.failed) throw new Error(explainFailure(chunk) || '上游中断了本次回答。');
        if (parts.done) complete = true;
        if (parts.text) {
          answer += parts.text;
          update(answer);
        }
        for (const item of parts.media)
          if (media.length < 12 && !media.some((m) => m.url === item.url)) media.push(item);
      }
      if (done) break;
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (!answer && !media.length) throw error;
    complete = false;
  }
  if (!answer && !media.length) throw new Error('服务没有返回内容，请稍后重试。');
  return { text: answer, media, complete };
}

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [historyUserId, setHistoryUserId] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [board, setBoard] = useState(location.hash === '#canvas');
  const [visitedCanvas, setVisitedCanvas] = useState(board);
  function showBoard(open: boolean) {
    if (open) setVisitedCanvas(true);
    setBoard(open);
    setMobileOpen(false);
    setShowMenu(false);
    history.replaceState(null, '', open ? '/#canvas' : '/');
  }
  const [studio, setStudio] = useState(false);
  const [adminOpen, setAdminOpen] = useState(() => ['/admin', '/admin/'].includes(location.pathname));
  function navigateAdmin(open: boolean, returnToBoard = board) {
    history.replaceState(null, '', open ? '/admin' : returnToBoard ? '/#canvas' : '/');
    setAdminOpen(open);
    setMobileOpen(false);
  }
  useEffect(() => {
    if (user && user.role !== 'admin' && adminOpen) navigateAdmin(false);
  }, [user, adminOpen]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selection, setMode] = useState<Selection>('auto');
  const [ratio, setRatio] = useState({ image: '1:1', video: '16:9' });
  const [duration, setDuration] = useState(5);
  const uploads = useAttachments();
  const [input, setInput] = useState('');
  const documents = uploads.files.some((f) => f.kind === 'document');
  const mode: Mode =
    selection === 'auto' ? (documents || uploads.files.length > 1 ? 'chat' : detectMode(input)) : selection;
  const incompatible = mode !== 'chat' && (documents || uploads.files.length > 1);
  const canSend =
    !!(input.trim() || (mode === 'chat' && uploads.files.length)) && !uploads.status && !incompatible;
  useEffect(() => {
    const field = textareaRef.current;
    if (field) {
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
    }
  }, [input, studio, adminOpen, board]);
  const controllers = useRef(new Map<string, AbortController>());
  const [running, display] = useState<string[]>([]);
  const stored = useRef(new Map<string, Conversation>());
  const drafts = useRef(
    new Map<
      string | null,
      {
        input: string;
        selection: Selection;
        ratio: typeof ratio;
        duration: number;
        files: typeof uploads.files;
        recent: typeof uploads.recent;
      }
    >(),
  );
  const loadingNew = useRef(false);
  function cancelAll() {
    controllers.current.forEach((c) => c.abort());
    controllers.current.clear();
    display([]);
    drafts.current.clear();
    uploads.clear();
  }
  const storageWarning = () => setNotice('浏览器无法保存对话，请检查本机存储空间。');
  const [showMenu, setShowMenu] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const allowed = (kind: Mode) => user?.role === 'admin' || hasAccess(user?.access ?? 0, kind);
  const hasCanvas = allowed('image') || allowed('video');
  const inCanvas = board && hasCanvas;
  useEffect(() => {
    if (!user) return;
    let live = true,
      checking = false;
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const response = await fetch('/api/auth/me', { cache: 'no-store' });
        if (!response.ok) return;
        const { user: next } = await response.json();
        if (!live) return;
        if (next?.id !== user?.id) {
          cancelAll();
          setBoard(false);
          navigateAdmin(false, false);
          setStudio(false);
          uploads.clear();
          setInput('');
          setConversations([]);
          setUser(null);
          if (next) window.location.reload();
        } else if (next.access !== user?.access || next.role !== user?.role) {
          setUser(next);
          if (!hasAccess(next.access, 'video')) setStudio(false);
        }
      } catch {
        /* Transient network errors do not revoke credentials. */
      } finally {
        checking = false;
      }
    }
    const timer = setInterval(check, 60000);
    window.addEventListener('session-check', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('session-check', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [user]);
  const active = conversations.find((c) => c.id === activeId);
  const local = !!activeId && running.includes(activeId);
  const busy = local || !!active?.messages.some(pending);
  const latest = useRef(conversations);
  latest.current = conversations;
  const account = useRef(user?.id);
  account.current = user?.id;
  useEffect(() => {
    sessionStorage.removeItem('muse-chat-key');
    fetch('/api/auth/me')
      .then((r) => r.json())
      .then((d) => setUser(d.user || null))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    const uid = user?.id;
    stored.current = uid ? loadRows(uid, storageWarning) : new Map();
    setConversations([...stored.current.values()]);
    setHistoryUserId(uid || null);
    setActiveId(null);
    if (!uid) return;
    const base = prefix(uid);
    function sync(e: StorageEvent) {
      if (!e.key?.startsWith(base)) return;
      const id = e.key.slice(base.length),
        row = readRow(e.key);
      if (row) {
        if (controllers.current.has(id)) return;
        stored.current.set(id, row);
        setConversations((list) => [row, ...list.filter((c) => c.id !== id)]);
      } else {
        controllers.current.get(id)?.abort();
        stored.current.delete(id);
        drafts.current.delete(id);
        setConversations((list) => list.filter((c) => c.id !== id));
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [user?.id]);
  useEffect(() => {
    if (!user || historyUserId !== user.id) return;
    try {
      for (const c of conversations)
        if (stored.current.get(c.id) !== c) {
          localStorage.setItem(prefix(user.id) + c.id, JSON.stringify(c));
          stored.current.set(c.id, c);
        }
    } catch {
      storageWarning();
    }
    if (activeId && !active) {
      drafts.current.delete(activeId);
      switchTo(null, false);
    }
  }, [user, historyUserId, conversations]);
  useEffect(() => {
    if (!user || historyUserId !== user.id) return;
    const uid = user.id;
    function recover() {
      if (document.hidden || account.current !== uid) return;
      for (const c of latest.current) {
        if (controllers.current.has(c.id)) continue;
        const m = c.messages.find(pending);
        if (!m) continue;
        void exclusive(
          prefix(uid) + c.id,
          async () => {
            if (account.current !== uid || controllers.current.has(c.id)) return;
            const current = readRow(prefix(uid) + c.id)?.messages.find((x) => x.id === m.id);
            if (!current || !pending(current)) return;
            if (current.taskId && current.kind && allowed(current.kind)) {
              await runPoll(c.id, current);
            } else {
              updateMessage(c.id, m.id, {
                phase: 'paused',
                finishedAt: Date.now(),
                error: !current.content,
                content: current.content || '原页面已关闭，未收到完整回复。',
              });
            }
          },
          () => {},
        );
      }
    }
    const first = setTimeout(recover, 100),
      timer = setInterval(recover, 12000);
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    };
  }, [historyUserId, user]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [active?.messages, busy]);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => setNotice(''), 4500);
      return () => clearTimeout(timer);
    }
  }, [notice]);

  function updateMessage(conversationId: string, messageId: string, patch: Partial<Message>) {
    setConversations((items) =>
      items.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              updatedAt: Date.now(),
              messages: c.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
            }
          : c,
      ),
    );
  }
  function saveDraft() {
    drafts.current.set(activeId, {
      input,
      selection,
      duration,
      ratio,
      files: uploads.files,
      recent: uploads.recent,
    });
  }
  function switchTo(id: string | null, save = true) {
    if (board) showBoard(false);
    if (save) saveDraft();
    const d = drafts.current.get(id);
    uploads.clear();
    uploads.set(d?.files || []);
    uploads.remember(d?.recent || []);
    setActiveId(id);
    setInput(d?.input || '');
    setMode(d?.selection || 'auto');
    setDuration(d?.duration || 5);
    setRatio(d?.ratio || { image: '1:1', video: '16:9' });
    setMobileOpen(false);
    setMenuId(null);
    setShowMenu(false);
    textareaRef.current?.focus();
  }
  function startNew() {
    switchTo(null);
  }
  function removeConversation(id: string) {
    if (!window.confirm('确定删除这段对话？删除后无法恢复。')) return;
    controllers.current.get(id)?.abort();
    if (activeId === id) switchTo(null, false);
    drafts.current.delete(id);
    stored.current.delete(id);
    if (user) {
      try {
        localStorage.removeItem(prefix(user.id) + id);
      } catch {
        storageWarning();
      }
      conversations.find((c) => c.id === id)?.messages.forEach((m) => removeMedia(m.media, user.id));
    }
    setConversations((items) => items.filter((c) => c.id !== id));
    setMenuId(null);
  }
  function renameConversation(id: string, title: string) {
    const name = window.prompt('重命名对话', title)?.trim();
    if (name)
      setConversations((items) => items.map((c) => (c.id === id ? { ...c, title: name.slice(0, 60) } : c)));
    setMenuId(null);
  }
  function selectConversation(id: string) {
    switchTo(id);
  }
  function selectMode(next: Selection) {
    uploads.show('');
    setMode(next);
    setShowMenu(false);
    textareaRef.current?.focus();
  }
  async function logout() {
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST' });
      if (!r.ok) throw Error();
      cancelAll();
      setBoard(false);
      setInput('');
      setMode('auto');
      setUser(null);
      navigateAdmin(false, false);
      setStudio(false);
    } catch {
      window.alert('退出失败，请检查网络后重试。');
    }
  }
  function stop() {
    if (activeId) controllers.current.get(activeId)?.abort();
  }
  function begin(id: string) {
    const controller = new AbortController();
    controllers.current.set(id, controller);
    display([...controllers.current.keys()]);
    return controller;
  }
  function end(id: string, controller: AbortController) {
    if (controllers.current.get(id) !== controller) return;
    controllers.current.delete(id);
    display([...controllers.current.keys()]);
  }
  async function finishMedia(id: string, reply: Message, task: { media?: Artifact[]; url?: string }) {
    const files = task.media?.length
      ? task.media
      : task.url
        ? [{ kind: reply.kind || 'file', url: task.url }]
        : [];
    if (!files.length || !user) throw new Error('任务已结束，未收到文件。');
    const media = await storeMedia(files, user.id, setNotice);
    updateMessage(id, reply.id, {
      content: '',
      media,
      taskId: undefined,
      error: false,
      phase: 'done',
      progress: 100,
      finishedAt: Date.now(),
    });
  }

  async function track(id: string, reply: Message, taskId: string, signal: AbortSignal, status?: string) {
    const start = reply.startedAt || Date.now();
    let failures = 0;
    let immediate = !!reply.taskId;
    updateMessage(id, reply.id, {
      taskId,
      error: false,
      content: '',
      phase: status === 'queued' ? 'queued' : status === 'processing' ? 'generating' : 'submitted',
      progress: undefined,
      startedAt: start,
      finishedAt: undefined,
    });
    while (true) {
      await pause(
        signal,
        immediate
          ? 0
          : failures
            ? Math.min(15000, 3000 * 2 ** failures)
            : Date.now() - start > 900000
              ? 15000
              : reply.kind === 'video'
                ? 5000
                : 3000,
      );
      immediate = false;
      const response = await fetch('/api/' + reply.kind + '/' + encodeURIComponent(taskId), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      }).catch(() => null);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (response?.status === 404 || response?.status === 410) {
        updateMessage(id, reply.id, {
          error: true,
          taskId: undefined,
          content: '当前账号或当前上游找不到该任务，请检查服务配置。',
          phase: 'failed',
          finishedAt: Date.now(),
        });
        return;
      }
      if (!response || response.status === 429 || response.status >= 500) {
        if (!navigator.onLine || ++failures < 5) {
          updateMessage(id, reply.id, { phase: 'retrying' });
          continue;
        }
        throw new Error(
          response
            ? errorMessage(response.status, await response.json().catch(() => ({})))
            : '网络异常，稍后可以继续查询。',
        );
      }
      failures = 0;
      const task = await parseJson(response);
      if (task.status === 'failed') {
        updateMessage(id, reply.id, {
          error: true,
          taskId: undefined,
          content: task.error || '任务失败。',
          phase: 'failed',
          finishedAt: Date.now(),
        });
        return;
      }
      if (task.url || task.media?.length) {
        updateMessage(id, reply.id, { phase: 'saving' });
        await finishMedia(id, reply, task);
        return;
      }
      if (!['queued', 'processing'].includes(task.status)) {
        throw new Error('无法识别任务状态，稍后可以继续查询。');
      }
      updateMessage(id, reply.id, {
        phase: task.status === 'queued' ? 'queued' : 'generating',
        progress: Number.isFinite(task.progress) ? task.progress : undefined,
      });
    }
  }
  async function resume(id: string, reply: Message) {
    if (!user || !reply.taskId || !reply.kind || !allowed(reply.kind) ||
        controllers.current.has(id) || conversations.find(c => c.id === id)?.messages.some(pending)) return;
    await exclusive(
      prefix(user.id) + id,
      () => runPoll(id, reply),
      () => setNotice('其他窗口正在查询该任务。'),
    );
  }
  async function runPoll(id: string, reply: Message) {
    if (!reply.taskId || controllers.current.has(id)) return;
    const controller = begin(id);
    try {
      await track(id, reply, reply.taskId, controller.signal);
    } catch (e) {
      updateMessage(id, reply.id, {
        error: true,
        content: controller.signal.aborted ? '查询已暂停，任务仍可能在运行。' : (e as Error).message,
        phase: 'paused',
        finishedAt: Date.now(),
      });
    } finally {
      end(id, controller);
    }
  }
  async function send(
    override?: string,
    overrideMode?: Mode,
    overrideHistory?: Message[],
    retryOptions?: Message,
    production?: Production,
    creation?: Creation,
  ) {
    if (!creation && !production && (uploads.reading.current || (!override && incompatible))) return;
    const files = override ? [] : uploads.files;
    const text =
      (override ?? input).trim() ||
      (mode === 'chat' && files.length ? '请分析这些附件，提炼要点并指出需要核实的内容。' : '');
    const chosenMode = overrideMode ?? mode;
    if (!text || (!creation && !production && busy) || loadingNew.current) return;
    if (!user) return;
    if (!allowed(chosenMode)) {
      setNotice('该功能未获授权，请联系总管理员。');
      return;
    }
    const id = production || creation ? crypto.randomUUID() : activeId || crypto.randomUUID();
    if (controllers.current.has(id)) return;
    loadingNew.current = true;
    await exclusive(
      prefix(user.id) + id,
      async () => {
        loadingNew.current = false;
        if (account.current !== user.id) return;
        if (!creation) {
          if (production) saveDraft();
          else drafts.current.delete(activeId);
        }
        const disk = readRow(prefix(user.id) + id);
        const previous =
          overrideHistory ?? disk?.messages ?? conversations.find((c) => c.id === id)?.messages ?? [];
        const options =
          chosenMode === 'chat'
            ? {}
            : {
                size: creation?.size || production?.size || retryOptions?.size || ratio[chosenMode],
                duration: creation?.duration || production?.duration || retryOptions?.duration || duration,
              };
        const userMessage: Message = {
          files: files.map((f) => f.name),
          id: crypto.randomUUID(),
          role: 'user',
          content: text,
          kind: chosenMode === 'chat' ? undefined : chosenMode,
        };
        const reply: Message = {
          ...options,
          id: crypto.randomUUID(),
          role: 'assistant',
          content: '',
          phase: 'connecting',
          startedAt: Date.now(),
          kind: chosenMode === 'chat' ? undefined : chosenMode,
          hasReference: !!creation?.reference_image || !!production || !!files.length,
        };
        setConversations((items) => {
          const found = items.find((c) => c.id === id);
          if (found)
            return items.map((c) =>
              c.id === id ? { ...c, updatedAt: Date.now(), messages: [...previous, userMessage, reply] } : c,
            );
          return [
            { id, title: text.slice(0, 28), updatedAt: Date.now(), messages: [userMessage, reply] },
            ...items,
          ];
        });
        if (!creation) {
          setActiveId(id);
          setInput('');
          if (production) {
            setMode('auto');
            setDuration(5);
            setRatio({ image: '1:1', video: '16:9' });
          }
          if (files.length) uploads.remember(files);
          uploads.clear(!!production);
        }
        const controller = begin(id);
        try {
          if (chosenMode === 'chat') {
            const messages = [...previous, userMessage]
              .filter((m) => !m.error && !m.kind && m.content)
              .map(({ role, content }) => ({ role, content }))
              .slice(-80);
            while (messages.length > 1 && JSON.stringify({ messages }).length > 32000) messages.shift();
            if (messages[0].role === 'assistant') messages.shift();
            const response = await fetch('/api/chat', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ messages, ...(files.length ? { attachments: files } : {}) }),
              signal: controller.signal,
            });
            if (response.ok) updateMessage(id, reply.id, { phase: 'receiving' });
            const result = await readChat(response, (content) => updateMessage(id, reply.id, { content }));
            const media = await storeMedia(result.media, user.id, setNotice);
            updateMessage(id, reply.id, {
              content: result.text,
              media,
              phase: result.complete ? 'done' : 'paused',
              finishedAt: Date.now(),
            });
          } else {
            const reference_image = creation?.reference_image ?? files[0]?.value;
            const body = production ?? {
              prompt: text,
              size: options.size,
              reference_image,
              ...(chosenMode === 'video' ? { duration: options.duration } : { async: true }),
            };
            const response = await fetch('/api/' + chosenMode, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify(body),
              signal: controller.signal,
            }).catch(() => {
              throw new Error('未收到提交结果，任务可能已创建。请先核对任务记录，避免重复提交。');
            });
            const task = await parseJson(response);
            if (task.url || task.media?.length) {
              updateMessage(id, reply.id, { phase: 'saving' });
              await finishMedia(id, reply, task);
            } else if (task.id) {
              // A read failure leaves a valid task. Only an explicit terminal result clears its ID.
              try {
                await track(id, reply, task.id, controller.signal, task.status);
              } catch (error) {
                updateMessage(id, reply.id, {
                  phase: 'paused', error: true, finishedAt: Date.now(),
                  content: controller.signal.aborted ? '查询已暂停，任务仍可能在运行。' : (error as Error).message,
                });
              }
            } else throw new Error(task.error || '没有收到任务编号。');
          }
        } catch (error) {
          if (controller.signal.aborted)
            updateMessage(id, reply.id, {
              content: chosenMode === 'chat' ? '已停止生成。' : '已停止等待，上游任务可能仍在运行。',
              error: true,
              phase: 'paused',
              finishedAt: Date.now(),
            });
          else
            updateMessage(id, reply.id, {
              content: error instanceof Error ? error.message : '请求失败，请重试。',
              error: true,
              phase: 'failed',
              finishedAt: Date.now(),
            });
        } finally {
          end(id, controller);
        }
      },
      () => {
        loadingNew.current = false;
        setNotice('另一窗口正在处理该对话，请等待完成。');
      },
    );
  }
  async function copy(text: string, id: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setNotice('复制失败，请检查浏览器剪贴板权限。');
    }
  }
  function retry() {
    if (!active || busy) return;
    if (input || uploads.files.length || uploads.reading.current) {
      setNotice('请先发送或移除当前草稿。');
      return;
    }
    if (!allowed(active.messages.at(-1)?.kind || 'chat')) {
      setNotice('该功能未获授权。');
      return;
    }
    const last = active.messages.at(-1);
    const user = active.messages.at(-2);
    if (!last?.error || user?.role !== 'user') return;
    if (last.kind && !window.confirm('重新生成将创建新任务，可能再次消耗额度。确定继续吗？')) return;
    const prior = active.messages.slice(0, -2);

    void send(user.content, last.kind || 'chat', prior, last);
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape') {
      uploads.show('');
      setShowMenu(false);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  if (loading) return <div className="access-page">正在载入 lvovl Ai…</div>;
  if (!user) return <Access onLogin={setUser} />;
  if (adminOpen && user.role === 'admin')
    return <Admin onClose={() => navigateAdmin(false)} onLogout={() => void logout()} />;
  return (
    <div className="app-shell">
      {mobileOpen && (
        <button className="mobile-backdrop" aria-label="关闭侧边栏" onClick={() => setMobileOpen(false)} />
      )}
      <aside className={`sidebar ${sidebarOpen ? '' : 'collapsed'} ${mobileOpen ? 'mobile-open' : ''}`}>
        <div className="sidebar-top">
          <button className="brand" onClick={startNew} aria-label="lvovl Ai 首页">
            <span className="brand-mark">
              <Sparkles size={18} strokeWidth={2.5} />
            </span>
            <span>
              lvovl<span className="brand-light"> Ai</span>
            </span>
          </button>
          <button
            className="icon-button sidebar-toggle"
            onClick={() => {
              setSidebarOpen(false);
              setMobileOpen(false);
            }}
            title="收起侧边栏"
          >
            <PanelLeftClose size={19} />
          </button>
        </div>
        <button className="new-chat" onClick={startNew}>
          <Plus size={18} />
          <span>新对话</span>
        </button>
        <div className="sidebar-scroll">
          <div className="nav-label">最近的对话</div>
          {conversations.length === 0 ? (
            <div className="empty-history">你的对话会显示在这里</div>
          ) : (
            [...conversations]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((c) => (
                <div key={c.id} className={`history-item ${activeId === c.id ? 'selected' : ''}`}>
                  <button className="history-link" onClick={() => selectConversation(c.id)} title={c.title}>
                    <MessageSquare size={16} />
                    {c.messages.some(pending) && <i className="thread-live" aria-label="进行中" />}
                    <span>{c.title}</span>
                  </button>
                  <button
                    className="history-more"
                    onClick={() => setMenuId(menuId === c.id ? null : c.id)}
                    aria-label={`管理 ${c.title}`}
                    aria-expanded={menuId === c.id}
                  >
                    <MoreHorizontal size={17} />
                  </button>
                  {menuId === c.id && (
                    <div className="history-menu">
                      <button
                        disabled={c.messages.some(pending)}
                        onClick={() => renameConversation(c.id, c.title)}
                      >
                        重命名
                      </button>
                      <button className="danger" onClick={() => removeConversation(c.id)}>
                        删除对话
                      </button>
                    </div>
                  )}
                </div>
              ))
          )}
        </div>
        <div className="sidebar-bottom">
          <div className="storage-note">
            <span className="storage-dot" />
            对话仅保存在此浏览器
          </div>
          <button
            className="settings-link"
            onClick={() => (user.role === 'admin' ? navigateAdmin(true) : void logout())}
          >
            {user.role === 'admin' ? <Settings2 size={18} /> : <LogOut size={18} />}
            <span>{user.role === 'admin' ? '管理后台' : '退出登录'}</span>
          </button>
        </div>
      </aside>
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              className="icon-button mobile-menu"
              onClick={() => setMobileOpen(true)}
              aria-label="打开侧边栏"
            >
              <Menu size={20} />
            </button>
            {!sidebarOpen && (
              <button
                className="icon-button desktop-expand"
                onClick={() => setSidebarOpen(true)}
                title="展开侧边栏"
              >
                <PanelLeftOpen size={20} />
              </button>
            )}
            <span className="model-name">lvovl Ai</span>
          </div>
          <div className="topbar-right">
            {hasCanvas && (
              <button className="canvas-entry" aria-pressed={inCanvas} onClick={() => showBoard(!inCanvas)}>
                {inCanvas ? <MessageSquare size={16} /> : <PanelsTopLeft size={16} />}
                {inCanvas ? '回到对话' : '创作画布'}
                {!inCanvas && conversations.some(c => c.messages.some(m => m.kind && pending(m))) &&
                  <i className="mc-breathe" aria-label="有生成任务进行中" />}
              </button>
            )}
            {allowed('video') && (
              <button
                className="vs-entry"
                onClick={() => {
                  setShowMenu(false);
                  setStudio(true);
                }}
              >
                <Video size={16} /> 视频工作室
              </button>
            )}
            <span className="topbar-status">{user.email}</span>
            <button className="icon-button help-button" onClick={() => void logout()} title="退出登录">
              <LogOut size={19} />
            </button>
          </div>
        </header>
        {visitedCanvas && hasCanvas && historyUserId === user.id && (
          <Suspense fallback={<div className="canvas-loading" role="status"><i className="mc-breathe" />载入画布…</div>}>
            <Canvas key={user.id} userId={user.id} visible={inCanvas} threads={conversations} running={running}
              image={allowed('image')} video={allowed('video')}
              create={data => {
                if (loadingNew.current || !allowed(data.kind) || historyUserId !== user.id) return false;
                void send(data.prompt, data.kind, [], undefined, undefined, data);
                return true;
              }}
              action={(cmd, id, m) => {
                if (cmd === 'open') selectConversation(id);
                if (cmd === 'resume') void resume(id, m);
                if (cmd === 'pause') controllers.current.get(id)?.abort();
              }} />
          </Suspense>
        )}
        <main className={`conversation ${active ? 'has-messages' : ''}`}>
          {!active ? (
            <div className="welcome">
              <div className="welcome-icon">
                <Sparkles size={28} strokeWidth={1.8} />
              </div>
              <div className="eyebrow">你的灵感伙伴</div>
              <h1>让想法，继续生长。</h1>
              <p>从一个问题开始，探索更多可能。</p>
              <div className="suggestions">
                {suggestions.map((s) => (
                  <button
                    key={s.title}
                    className="suggestion"
                    onClick={() => {
                      selectMode(s.mode || 'auto');
                      setInput(s.text);
                      textareaRef.current?.focus();
                    }}
                  >
                    <s.icon size={20} strokeWidth={1.7} />
                    <span>
                      <strong>{s.title}</strong>
                      <small>{s.text}</small>
                    </span>
                    <ArrowUp className="suggestion-arrow" size={15} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="messages" aria-live="polite">
              {active.messages.map((m) => (
                <div key={m.id} className={`message-row ${m.role}`}>
                  <div className="message-body">
                    {m.role === 'assistant' && (
                      <div className="assistant-avatar">
                        <Sparkles size={15} />
                      </div>
                    )}
                    <div className={`message-content ${m.error ? 'error-message' : ''} ${m.kind && m.role === 'assistant' ? 'media-message' : ''}`}>
                      {m.role === 'user' ? (
                        <div className="user-bubble">
                          {m.files?.map((name, i) => (
                            <div className="sent-file" key={i}>
                              ↳ {name}
                            </div>
                          ))}
                          {m.content}
                        </div>
                      ) : (
                        <div className="assistant-text">
                          {m.kind && pending(m) && (
                            <button className="mc-inline" onClick={() => showBoard(true)} disabled={!allowed(m.kind)}>
                              <i className="mc-breathe" aria-hidden="true" />
                              <span role="status">{m.phase === 'queued' ? '排队中' : m.phase === 'retrying' ? '重新连接中' :
                                m.phase === 'connecting' ? '正在提交' : m.phase === 'saving' ? '准备预览' :
                                m.phase === 'submitted' ? '已提交' : m.kind === 'video' ? '正在生成视频' : '正在生成图片'}</span>
                              <small>{m.size}{m.kind === 'video' ? ' · ' + m.duration + ' 秒' : ''} · 在画布中查看</small>
                            </button>
                          )}
                          {m.phase && m.startedAt && (
                            <ActivityTrace
                              key={m.id}
                              kind={m.kind}
                              phase={m.phase}
                              progress={m.kind ? undefined : m.progress}
                              startedAt={m.startedAt}
                              finishedAt={m.finishedAt}
                            />
                          )}
                          <Outputs
                            userId={user.id}
                            text={m.content}
                            media={m.media ?? (m.url && m.kind ? [{ kind: m.kind, url: m.url }] : [])}
                          />
                          {m.content && !m.error && !busy && !m.kind && (
                            <button className="copy-button" onClick={() => copy(m.content, m.id)} title="复制回答">
                              {copiedId === m.id ? <Check size={15} /> : <Copy size={15} />}
                              <span>{copiedId === m.id ? '已复制' : '复制'}</span>
                            </button>
                          )}
                          {!m.kind &&
                            m.phase === 'paused' &&
                            !m.error &&
                            m.content &&
                            m === active.messages.at(-1) &&
                            !busy && (
                              <button
                                className="retry-button"
                                disabled={!!input || !!uploads.files.length}
                                onClick={() => void send('请从上条回答中断的位置继续，避免重复已有内容。', 'chat')}
                              >
                                <RotateCcw size={14} /> 继续回答
                              </button>
                            )}
                          {m.taskId && !busy && (
                            <button className="retry-button" onClick={() => void resume(active.id, m)}>
                              <RotateCcw size={14} /> 继续查询
                            </button>
                          )}
                          {m.error && m.hasReference && !m.taskId && (
                            <small>请重新选择素材后提交。最近附件可通过 @ 再次引用。</small>
                          )}
                          {m.error &&
                            !m.taskId &&
                            !m.hasReference &&
                            !busy &&
                            m.id === active.messages.at(-1)?.id && (
                              <button className="retry-button" onClick={retry}>
                                <RotateCcw size={14} /> {m.kind ? '重新生成' : '重试'}
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
          )}
        </main>
        <div className="composer-wrap">
          {!allowed(mode) && (
            <p className="intent-note" role="status">
              当前模式未授权，请切换创作模式或联系总管理员。
            </p>
          )}
          <div className="composer" {...uploads.handlers}>
            <Attachments
              a={uploads}
              input={input}
              change={(s) => {
                setInput(s.slice(0, 4000));
                textareaRef.current?.focus();
              }}
            />
            {incompatible && (
              <div className="att-status">
                此模式只接受一张图片。<button onClick={() => selectMode('chat')}>切换到对话</button>
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={input}
              maxLength={4000}
              onChange={(e) => {
                const next = e.target.value;
                setInput(next);
                uploads.show(/(?:^|\s)@$/.test(next) ? 'sources' : /(?:^|\s)\/$/.test(next) ? 'commands' : '');
                if (selection === 'auto' && detectMode(next) === 'video') {
                  const seconds = next.match(/(\d{1,3})\s*(?:秒|seconds?\b)/i);
                  if (seconds) setDuration(Math.max(4, Math.min(30, Number(seconds[1]))));
                  const aspect = next.match(/(?:21:9|16:9|9:16|4:3|3:4|1:1)/)?.[0];
                  if (aspect) setRatio((r) => ({ ...r, video: aspect }));
                }
              }}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder={
                mode === 'image'
                  ? '描述你想生成的图片…'
                  : mode === 'video'
                    ? '描述你想生成的视频…'
                    : '输入消息，@ 引用附件，/ 快捷指令…'
              }
              aria-label="输入消息"
            />
            {mode !== 'chat' && (
              <div className="media-settings">
                {selection === 'auto' && (
                  <span className="intent-note" role="status">
                    已识别为{mode === 'video' ? '视频' : '图片'} ·{' '}
                    <button type="button" onClick={() => selectMode('chat')}>
                      仅对话
                    </button>
                  </span>
                )}
                <label>
                  比例{' '}
                  <select
                    aria-label="画面比例"
                    value={ratio[mode]}
                    onChange={(e) => setRatio({ ...ratio, [mode]: e.target.value })}
                  >
                    {(mode === 'image' ? ['1:1', '16:9', '9:16', '4:3', '3:4'] : ratios).map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                {mode === 'video' && (
                  <label>
                    时长{' '}
                    <select
                      aria-label="视频时长"
                      value={duration}
                      onChange={(e) => setDuration(Number(e.target.value))}
                    >
                      {Array.from({ length: 27 }, (_, i) => (
                        <option key={i} value={i + 4}>
                          {i + 4} 秒
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            <div className="composer-toolbar">
              <div className="composer-tools">
                <Sources a={uploads} />
                <div className="mode-holder">
                  <button
                    className="mode-button"
                    onClick={() => {
                      uploads.show('');
                      setShowMenu(!showMenu);
                    }}
                    aria-expanded={showMenu}
                  >
                    {mode === 'chat' ? (
                      <Sparkles size={16} />
                    ) : mode === 'image' ? (
                      <ImageIcon size={16} />
                    ) : (
                      <Video size={16} />
                    )}
                    <span>
                      {selection === 'auto' && mode === 'chat'
                        ? '自动'
                        : mode === 'chat'
                          ? '仅对话'
                          : mode === 'image'
                            ? '生成图片'
                            : '生成视频'}
                    </span>
                    <ChevronDown size={14} />
                  </button>
                  {showMenu && (
                    <div className="mode-menu">
                      <button className={selection === 'auto' ? 'active' : ''} onClick={() => selectMode('auto')}>
                        <Sparkles size={17} />
                        <span>
                          <strong>自动</strong>
                          <small>识别对话、图片和视频请求</small>
                        </span>
                        {selection === 'auto' && <Check size={15} />}
                      </button>
                      <button
                        disabled={!allowed('chat')}
                        className={selection === 'chat' ? 'active' : ''}
                        onClick={() => selectMode('chat')}
                      >
                        <Sparkles size={17} />
                        <span>
                          <strong>仅对话</strong>
                          <small>提问、写作与代码</small>
                        </span>
                        {selection === 'chat' && <Check size={15} />}
                      </button>
                      <button
                        disabled={!allowed('image')}
                        className={selection === 'image' ? 'active' : ''}
                        onClick={() => selectMode('image')}
                      >
                        <ImageIcon size={17} />
                        <span>
                          <strong>生成图片</strong>
                          <small>将想法变成画面</small>
                        </span>
                        {selection === 'image' && <Check size={15} />}
                      </button>
                      <button
                        disabled={!allowed('video')}
                        className={selection === 'video' ? 'active' : ''}
                        onClick={() => selectMode('video')}
                      >
                        <Video size={17} />
                        <span>
                          <strong>生成视频</strong>
                          <small>将描述变成短片</small>
                        </span>
                        {selection === 'video' && <Check size={15} />}
                      </button>
                    </div>
                  )}
                </div>
              </div>
              <div className="att-send">
                <Dictate
                  key={user.id + (activeId || '')}
                  warn={uploads.warn}
                  append={(s) => setInput((prev) => (prev + s).slice(0, 4000))}
                />
                {busy && !local ? (
                  <small>另一窗口处理中</small>
                ) : busy ? (
                  <button className="send-button" onClick={stop} title="停止等待" aria-label="停止等待">
                    <Square size={15} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send-button"
                    disabled={!canSend || !allowed(mode)}
                    onClick={() => void send()}
                    title={mode === 'video' ? '提交视频任务' : mode === 'image' ? '提交图片任务' : '发送'}
                    aria-label="发送"
                  >
                    <ArrowUp size={19} />
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="disclaimer">
            {uploads.files.length
              ? '发送时仅提交本轮所选图片和提取的文字，文件名会保留在本机历史。'
              : '可拖入文件或粘贴图片 · '}
            lvovl Ai 可能会出错。重要信息请核实。<span className="separator">·</span>
            <a
              href="https://app.devin.ai/sessions/44310c311b2340a89bb4c16a97e104dd"
              target="_blank"
              rel="noreferrer"
            >
              提出建议 <ExternalLink size={11} />
            </a>
          </div>
        </div>
      </div>
      {studio && (
        <Studio
          key={user.id}
          userId={user.id}
          close={() => setStudio(false)}
          submit={(plan) => {
            setStudio(false);
            void send(plan.prompt, 'video', [], undefined, plan);
          }}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}
