import type { ActivityPhase } from './ActivityTrace';
import type { Artifact } from './Outputs';

export type Message = {
  files?: string[];
  phase?: ActivityPhase;
  progress?: number;
  startedAt?: number;
  finishedAt?: number;
  media?: Artifact[];
  size?: string;
  duration?: number;
  id: string;
  role: 'user' | 'assistant';
  content: string;
  kind?: 'image' | 'video';
  url?: string;
  error?: boolean;
  taskId?: string;
  hasReference?: boolean;
};
export type Conversation = { id: string; title: string; updatedAt: number; messages: Message[] };
export const prefix = (uid: string) => 'lvovl-thread:' + encodeURIComponent(uid) + ':';
export const pending = (m: Message) => m.phase && !['done', 'failed', 'paused'].includes(m.phase);
export function readRow(key: string): Conversation | null {
  try {
    const c = JSON.parse(localStorage.getItem(key) || 'null');
    if (c && typeof c.id === 'string' && Array.isArray(c.messages) && key.endsWith(':' + c.id)) return c;
  } catch {
    /* Skip a damaged row without discarding other conversations. */
  }
  return null;
}
export function loadRows(uid: string, warn: () => void) {
  const rows = new Map<string, Conversation>();
  const base = prefix(uid),
    legacy = 'lvovl-conversations-' + uid;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(base)) continue;
      const c = readRow(key);
      if (c) rows.set(c.id, c);
    }
    const old = JSON.parse(localStorage.getItem(legacy) || '[]');
    if (Array.isArray(old)) {
      for (const c of old)
        if (typeof c?.id === 'string' && Array.isArray(c.messages) && !rows.has(c.id)) rows.set(c.id, c);
      for (const [id, c] of rows)
        if (!localStorage.getItem(base + id)) localStorage.setItem(base + id, JSON.stringify(c));
      localStorage.removeItem(legacy);
    }
  } catch {
    warn();
  }
  return rows;
}

// Hold a lock for the lifetime of a stream/poll, including while the tab is hidden.
// A closed document releases its locks, so another tab can take over a known task.
export async function exclusive(key: string, run: () => Promise<void>, busy: () => void) {
  if (!navigator.locks) return run();
  await navigator.locks.request(key, { ifAvailable: true }, (lock) => (lock ? run() : busy()));
}
export function pause(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', visible);
    };
    const wake = () => {
      if (navigator.onLine) {
        cleanup();
        resolve();
      }
    };
    const visible = () => {
      if (!document.hidden) wake();
    };
    const stop = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(wake, ms);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', visible);
  });
}
