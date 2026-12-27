import { createElement, useEffect, useRef } from 'react';
import { jpeg } from './photos';
import { previewUrl } from './Outputs';
import { pending, type Conversation, type Message } from './threads';
import './canvas/board.js';

export type Creation = {
  kind: 'image' | 'video';
  prompt: string;
  size: string;
  duration?: number;
  reference_image?: string;
};

type Tile = { thread: string; id: string };
type Action = 'open' | 'resume' | 'pause';
type Props = {
  userId: string;
  visible: boolean;
  threads: Conversation[];
  running: string[];
  image: boolean;
  video: boolean;
  create: (request: Creation) => boolean;
  action: (action: Action, thread: string, message: Message) => void;
};
type Board = HTMLElement & {
  readImage: typeof jpeg;
  onCreate: Props['create'];
  onAction: (action: Action, tile: Tile) => void;
  update: (tiles: Tile[]) => void;
  setTools: (image: boolean, video: boolean) => void;
};

// The conversation store remains the source of truth. Opening the board never
// submits, polls, resumes, or copies tasks to a second persistent store.
export default function Canvas({ userId, visible, threads, running, image, video, create, action }: Props) {
  const ref = useRef<Board>(null);
  // Media messages are immutable. Reuse their resolved URLs while other jobs poll.
  const previews = useRef(new WeakMap<Message, Promise<string | undefined>>());
  useEffect(() => {
    const board = ref.current!;
    board.readImage = jpeg;
    board.setTools(image, video);
    board.onCreate = create;
    board.onAction = (cmd, tile) => {
      const message = threads.find(c => c.id === tile.thread)?.messages.find(m => m.id === tile.id);
      if (message) action(cmd, tile.thread, message);
    };
  }, [threads, image, video, create, action]);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    const items = threads.flatMap(c => c.messages.flatMap((m, i) => {
      if (m.role !== 'assistant' || !m.kind || !(m.kind === 'image' ? image : m.kind === 'video' && video)) return [];
      const media = m.media?.find(x => x.kind === m.kind);
      return [{
        id: m.id, thread: c.id, prompt: c.messages[i-1]?.content || c.title, kind: m.kind,
        phase: m.phase ?? (m.error ? 'failed' : 'done'), size: m.size, duration: m.duration,
        hasReference: m.hasReference, startedAt: m.startedAt ?? c.updatedAt, finishedAt: m.finishedAt,
        error: m.error ? m.content : '', detail: 'open', source: m, url: media?.url || m.url,
        canPause: !!m.taskId && !!pending(m) && running.includes(c.id),
        canResume: !!m.taskId && !c.messages.some(pending) && !running.includes(c.id)
      }];
    })).sort((a, b) => a.startedAt - b.startedAt);
    const recent = items.filter((m,i) => i >= items.length - 24 || !['done','failed'].includes(m.phase));
    void Promise.all(recent.map(async ({source, ...item}) => {
      if (!item.url) return item;
      const url = previews.current.get(source) ?? previewUrl(item.url, userId, item.kind);
      previews.current.set(source, url);
      return { ...item, url: await url };
    })).then(tiles => { if (live) ref.current?.update(tiles); });
    return () => { live = false; };
  }, [visible, threads, running, userId, image, video]);
  return createElement('creation-board', { ref, hidden: !visible });
}
