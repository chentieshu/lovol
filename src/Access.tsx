import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, RefreshCw, LogOut, Mail, ShieldCheck } from 'lucide-react';

export type User = { id: string; email: string; role: 'admin' | 'user'; status: string; access: number };
import { actions, abilities, labels, statuses, nextActions, maskText } from '../shared/access.js';
import './admin.css';
type Status = keyof typeof statuses;
type Action = keyof typeof actions;
type AdminUser = User & {
  status: Status;
  created_at: number;
  approved_at: number | null;
  last_login: number | null;
  access_mask: number;
  revision: string;
  sessions: number;
  requests: number;
};
type Usage = {
  email: string;
  day: string;
  kind: keyof typeof abilities;
  requests: number;
  failures: number;
  processing: number;
  input_chars: number;
  output_chars: number;
  input_tokens: number | null;
  output_tokens: number | null;
};
type EventRow = {
  id: string;
  actor: string;
  subject: string;
  action: Action;
  created_at: number;
  detail: string;
  note: string;
};
type Page = { users?: AdminUser[]; usage?: Usage[]; events?: EventRow[]; nextCursor: number | null };
type Overview = {
  counts: { pending: number; approved: number; disabled: number; total: number };
  activity: { requests: number; failures: number; processing: number };
  policy: { registration: number; session_days: number; revision: string };
  mailReady: boolean;
};
async function api(path: string, method = 'GET', data?: object) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && path.startsWith('/api/admin/')) window.dispatchEvent(new Event('session-check'));
  if (!response.ok) throw new Error(body.error || `请求失败（${response.status}）`);
  return body;
}
export function Access({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      if (step === 'email') {
        const result = await api(`/api/auth/${mode}`, 'POST', { email });
        setStep('code');
        setNotice(result.message);
      } else {
        const result = await api('/api/auth/verify', 'POST', { email, code, purpose: mode });
        if (result.user) onLogin(result.user);
        else {
          setMode('login');
          setStep('email');
          setCode('');
          setNotice(result.message);
        }
      }
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="access-page">
      <div className="access-panel">
        <div className="access-brand">
          <span className="access-logo">✦</span> lvovl Ai
        </div>
        <div className="access-hero">
          <span>简单、安全、自在创作</span>
          <h1>从一个想法开始。</h1>
          <p>对话、生成图片与视频，所有能力都在一个地方。</p>
        </div>
        <div className="access-card">
          <div className="access-icon">
            <Mail size={22} />
          </div>
          <h2>
            {mode === 'register'
              ? '申请加入 lvovl Ai'
              : location.pathname.startsWith('/admin')
                ? '总管理员登录'
                : '欢迎回来'}
          </h2>
          <p>
            {mode === 'register'
              ? '验证邮箱并提交申请。总管理员批准后，请重新获取登录验证码。'
              : '通过邮箱验证码安全登录。仅已批准的账号可以使用。'}
          </p>
          <form onSubmit={submit}>
            <label htmlFor="access-email">邮箱地址</label>
            <input
              id="access-email"
              type="email"
              autoComplete="email"
              value={email}
              disabled={step === 'code'}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              required
            />
            {step === 'code' && (
              <>
                <label htmlFor="access-code">六位验证码</label>
                <input
                  id="access-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="000000"
                  required
                />
              </>
            )}
            {notice && (
              <p className="access-notice" role="status">
                {notice}
              </p>
            )}
            <button className="access-submit" disabled={busy}>
              {busy ? '请稍候…' : step === 'code' ? '验证并继续' : '发送验证码'} <ArrowRight size={17} />
            </button>
          </form>
          <button
            className="access-switch"
            disabled={busy}
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setStep('email');
              setCode('');
              setNotice('');
            }}
          >
            {mode === 'login' ? '还没有账号？申请加入' : '已有账号？返回登录'}
          </button>
          {step === 'code' && (
            <button
              className="access-switch"
              disabled={busy}
              onClick={() => {
                setStep('email');
                setCode('');
                setNotice('');
              }}
            >
              更换邮箱或重新发送
            </button>
          )}
        </div>
        <div className="access-foot">由 Cloudflare 邮件服务发送验证码 · 账号须经总管理员批准</div>
      </div>
    </div>
  );
}

function Settings() {
  const [checks, setChecks] = useState<
    { path: string; status: number; ms: number; detail?: string; warning?: boolean }[]
  >([]);
  async function checkConnection() {
    setBusy(true);
    setChecks([]);
    setMessage('');
    try {
      setChecks((await api('/api/admin/diagnostics', 'POST')).checks);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setChecks([]);
    try {
      const result = await api('/api/admin/settings', 'PUT', { baseUrl, ...(apiKey ? { apiKey } : {}) });
      setBaseUrl(result.baseUrl);
      setHasKey(result.hasKey);
      setApiKey('');
      setMessage('配置已保存。');
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let live = true;
    api('/api/admin/settings')
      .then((s) => {
        if (live) {
          setBaseUrl(s.baseUrl);
          setHasKey(s.hasKey);
        }
      })
      .catch((e) => {
        if (live) setMessage(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      {message && (
        <div role="status" className="admin-notice">
          {message}
        </div>
      )}
      <section className="admin-section admin-config">
        <div>
          <h2>接口配置</h2>
          <p>只有管理员能编辑。密钥加密存储，保存后不会显示原文。</p>
          <button
            className="check-connection"
            type="button"
            onClick={() => void checkConnection()}
            disabled={busy || !hasKey}
          >
            检查已保存的连接
          </button>
          <p>只读取服务状态、模型和文档，不提交生成任务。</p>
          <div className="connection-report" role="status">
            {checks.map((c) => (
              <div key={c.path}>
                <strong className={!c.warning && c.status >= 200 && c.status < 300 ? '' : 'unavailable'}>
                  {c.path} · {c.status || '未连接'}
                </strong>{' '}
                · {c.ms} ms
                {c.detail && <div>{c.detail}</div>}
              </div>
            ))}
          </div>
          {checks.length > 0 && <p>部分服务不公开健康检查或文档。模型列表可用也不保证生成成功。</p>}
        </div>
        <form onSubmit={save}>
          <label htmlFor="base-url">OpenAI 兼容接口地址（Base URL）</label>
          <input
            id="base-url"
            type="url"
            required
            placeholder="https://api.example.com/v1"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
          <label htmlFor="admin-api-key">API Key {hasKey && <span>（已配置，同一地址可留空）</span>}</label>
          <input
            id="admin-api-key"
            type="password"
            required={!hasKey}
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="请输入 API Key"
          />
          <p>支持 HTTPS 域名或以 /v1 结尾的地址。请仅填写可信服务的地址，更换域名时需重新输入 API Key。</p>
          <button className="access-submit" disabled={busy}>
            保存配置 <ArrowRight size={16} />
          </button>
        </form>
      </section>
    </>
  );
}

const tabs = { users: '账号审批', usage: '用量分析', audit: '操作记录', policy: '访问策略', settings: '接口配置' };
const explain = {
  approve: '批准后，用户仍需重新获取登录验证码。',
  reject: '拒绝本次申请。如需重新考虑，可将其退回待审核。',
  disable: '立即注销所有设备并作废验证码，恢复前不能登录。',
  restore: '恢复原有权限。旧会话不会重新生效。',
  reopen: '退回待审核，必须再次批准才能登录。',
  revoke: '立即注销全部设备并作废验证码，用户可重新验证登录。',
  permissions: '新权限从下一次接口请求起生效。已提交的任务不会被取消。',
};
type Operation = keyof typeof explain;
const date = (value: number | null) =>
  value ? new Date(value * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';
function Review({
  row,
  action,
  close,
  done,
}: {
  row: AdminUser;
  action: Operation;
  close: () => void;
  done: (msg: string) => void;
}) {
  const [mask, setMask] = useState(row.access_mask);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await api('/api/admin/users/' + row.id, 'PATCH', { action, mask, note, revision: row.revision });
      done(
        row.email +
          ' · ' +
          actions[action] +
          '成功。' +
          (r.notification === 'failed' ? '通知邮件发送失败，账号变更已生效。' : ''),
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="review-dialog"
      aria-labelledby="review-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form onSubmit={send}>
        <h2 id="review-title">{actions[action]}账号</h2>
        <strong>{row.email}</strong>
        <p>{explain[action]}</p>
        {['approve', 'permissions'].includes(action) && (
          <fieldset>
            <legend>允许使用的功能</legend>
            {Object.entries(abilities).map(([k, v]) => (
              <label key={k}>
                <input type="checkbox" checked={!!(mask & v)} onChange={() => setMask(mask ^ v)} />
                {labels[k as keyof typeof labels]}
              </label>
            ))}
            {!mask && <p>允许登录，关闭所有创作功能。</p>}
          </fieldset>
        )}
        <label>
          内部备注（可选）
          <textarea
            maxLength={240}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="仅总管理员可见，勿填写密码或密钥"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="op-row">
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="op-primary" disabled={busy || (action === 'permissions' && row.access_mask === mask)}>
            {busy ? '处理中…' : '确认' + actions[action]}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Policy({ info, done }: { info: Overview; done: (text: string) => void }) {
  const [registration, allow] = useState(!!info.policy.registration);
  const [days, setDays] = useState(info.policy.session_days);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    try {
      await api('/api/admin/policy', 'PUT', { registration, sessionDays: days, revision: info.policy.revision });
      done('访问策略已保存。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="admin-section op-policy">
      <h2>申请与登录</h2>
      <label>
        <input type="checkbox" checked={registration} onChange={(e) => allow(e.target.checked)} /> 接受新用户申请
      </label>
      <p>关闭后停止注册及注册验证，不影响已有申请和登录。所有普通账号始终须经总管理员批准。</p>
      <label>
        普通用户登录有效期{' '}
        <select value={days} onChange={(e) => setDays(+e.target.value)}>
          {[1, 7, 30].map((n) => (
            <option key={n} value={n}>
              {n} 天
            </option>
          ))}
        </select>
      </label>
      <p>仅影响后续新登录。需要立即撤销已有会话时，请在账号审批中选择强制下线。</p>
      <h3>邮箱验证 · {info.mailReady ? '已绑定邮件服务和密钥' : '缺少邮件服务或密钥'}</h3>
      <p>
        绑定不代表送达。若 Cloudflare Email Sending 为 verified_only，仅已验证收件人可收到邮件。请在 Cloudflare
        中核对收件人和发送权限。
      </p>
      {error && <p role="alert">{error}</p>}
      <button
        className="op-primary"
        disabled={busy || (Number(registration) === info.policy.registration && days === info.policy.session_days)}
        onClick={() => void save()}
      >
        保存访问策略
      </button>
    </section>
  );
}

export function Admin({ onClose, onLogout }: { onClose: () => void; onLogout: () => void }) {
  const [tab, setTab] = useState<keyof typeof tabs>('users');
  const [overview, setOverview] = useState<Overview>();
  const [page, setPage] = useState<Page>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [days, setDays] = useState('30');
  const [cursor, move] = useState(0);
  const [revision, refresh] = useState(0);
  const [notice, tell] = useState('');
  const [error, report] = useState('');
  const [edit, review] = useState<{ row: AdminUser; action: Operation }>();
  const listing = ['users', 'usage', 'audit'].includes(tab);
  function reload(msg = '') {
    review(undefined);
    tell(msg);
    refresh((v) => v + 1);
  }
  function open(key: keyof typeof tabs, filter = '') {
    setTab(key);
    setQuery('');
    setStatus(filter);
    setKind('');
    move(0);
    tell('');
    report('');
  }
  useEffect(() => {
    let live = true;
    api('/api/admin/overview')
      .then((info) => {
        if (live) setOverview(info);
      })
      .catch((e) => {
        if (live) report(e.message);
      });
    return () => {
      live = false;
    };
  }, [revision, tab]);
  useEffect(() => {
    report('');
    setPage(undefined);
    if (!listing) return;
    let live = true;
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({ q: query.trim(), cursor: String(cursor), status, days, kind });
        api('/api/admin/' + tab + '?' + params)
          .then((data) => {
            if (!live) return;
            if (cursor && !(data.users || data.usage || data.events)?.length) move(0);
            else setPage(data);
          })
          .catch((e) => {
            if (live) report(e.message);
          });
      },
      query ? 220 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [listing, tab, revision, cursor, query, status, days, kind]);
  useEffect(() => {
    if (tab !== 'users' || edit) return;
    const timer = setInterval(() => {
      if (!document.hidden) refresh((value) => value + 1);
    }, 60000);
    return () => clearInterval(timer);
  }, [tab, edit]);
  const counts = overview?.counts;
  return (
    <div className="admin-page owner">
      <header className="admin-header">
        <strong>
          ✦ lvovl Ai <span>总管理员</span>
        </strong>
        <div>
          <button onClick={onClose}>返回聊天</button>
          <button onClick={onLogout}>
            <LogOut size={15} />
            退出
          </button>
        </div>
      </header>
      <main className="admin-main">
        <div className="admin-title">
          <div>
            <span>工作空间管理</span>
            <h1>管理后台</h1>
          </div>
          <button onClick={() => reload()}>
            <RefreshCw size={15} />
            刷新
          </button>
        </div>
        <div className="op-summary">
          <button onClick={() => open('users', 'pending')}>
            <small>待审核申请</small>
            <strong>{counts?.pending ?? '—'}</strong>
          </button>
          <button onClick={() => open('users')}>
            <small>普通用户 · 已批准 / 总数</small>
            <strong>{counts ? counts.approved + ' / ' + counts.total : '—'}</strong>
          </button>
          <button onClick={() => open('users', 'disabled')}>
            <small>已停用</small>
            <strong>{counts?.disabled ?? '—'}</strong>
          </button>
          <button onClick={() => open('usage')}>
            <small>24 小时请求 · 失败 {overview?.activity.failures ?? '—'}</small>
            <strong>{overview?.activity.requests ?? '—'}</strong>
          </button>
        </div>
        <nav aria-label="管理功能">
          {Object.entries(tabs).map(([k, v]) => (
            <button key={k} aria-pressed={tab === k} onClick={() => open(k as keyof typeof tabs)}>
              {v}
            </button>
          ))}
        </nav>
        {notice && (
          <div className="admin-notice" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="admin-notice" role="alert">
            {error}
          </div>
        )}
        {tab === 'settings' && <Settings key={revision} />}
        {tab === 'policy' && overview && (
          <Policy info={overview} key={overview.policy.revision + revision} done={reload} />
        )}
        {listing && (
          <section className="admin-section">
            <div className="op-toolbar">
              <div>
                <h2>{tabs[tab]}</h2>
                <p>
                  {tab === 'users'
                    ? '邮箱验证后进入待审核。只有总管理员批准后才能登录。'
                    : tab === 'audit'
                      ? '记录账号与配置变更。备注不发送给用户。'
                      : '按 UTC 自然日汇总，包含今天。未返回 Token 时显示 —。'}
                </p>
              </div>
              <div className="op-row">
                <input
                  type="search"
                  aria-label="搜索"
                  placeholder={tab === 'audit' ? '搜索操作对象' : '搜索邮箱'}
                  value={query}
                  maxLength={254}
                  onChange={(e) => {
                    move(0);
                    setQuery(e.target.value);
                  }}
                />
                {tab === 'users' && (
                  <select
                    aria-label="账号状态"
                    value={status}
                    onChange={(e) => {
                      move(0);
                      setStatus(e.target.value);
                    }}
                  >
                    <option value="">全部状态</option>
                    {Object.entries(statuses).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                )}
                {tab === 'usage' && (
                  <>
                    <select
                      aria-label="能力"
                      value={kind}
                      onChange={(e) => {
                        move(0);
                        setKind(e.target.value);
                      }}
                    >
                      <option value="">全部能力</option>
                      {Object.entries(labels).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="统计周期"
                      value={days}
                      onChange={(e) => {
                        move(0);
                        setDays(e.target.value);
                      }}
                    >
                      {[1, 7, 30, 90].map((n) => (
                        <option value={n} key={n}>
                          近 {n} 天
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>
            </div>
            {page?.users?.map((u) => (
              <article className="op-person" key={u.id}>
                <div>
                  <strong>{u.email}</strong>{' '}
                  <span className={'admin-badge ' + u.status}>
                    {u.role === 'admin' ? '总管理员' : statuses[u.status]}
                  </span>
                  <p>
                    申请 {date(u.created_at)}　{u.approved_at ? '批准 ' + date(u.approved_at) : ''}
                  </p>
                  {u.status === 'approved' && (
                    <p>
                      最近登录 {date(u.last_login)}　{u.sessions} 个有效会话 · {u.requests} 次请求
                    </p>
                  )}
                </div>
                <div>
                  {u.role === 'user' && (
                    <>
                      <div className="op-row">
                        {nextActions[u.status].map((a) => (
                          <button
                            key={a}
                            className={a === 'approve' ? 'op-primary' : ''}
                            onClick={() => review({ row: u, action: a as Operation })}
                          >
                            {actions[a as Action]}
                          </button>
                        ))}
                      </div>
                      {['approved', 'disabled'].includes(u.status) && <p>{maskText(u.access_mask)}</p>}
                    </>
                  )}
                </div>
              </article>
            ))}
            {page?.events?.map((e) => (
              <article key={e.id} className="op-person">
                <div>
                  <strong>
                    {actions[e.action]} · {e.subject}
                  </strong>
                  <p>{e.detail}</p>
                  {e.note && <p>备注 · {e.note}</p>}
                </div>
                <div>
                  {date(e.created_at)}
                  <p>{e.actor}</p>
                </div>
              </article>
            ))}
            {!!page?.usage?.length && (
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      {[
                        '日期',
                        '邮箱',
                        '能力',
                        '请求',
                        '进行中',
                        '失败',
                        '输入 / 输出字符',
                        '输入 / 输出 Token',
                      ].map((s) => (
                        <th key={s}>{s}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.usage.map((r) => (
                      <tr key={r.day + r.email + r.kind}>
                        <td>{r.day}</td>
                        <td>{r.email}</td>
                        <td>{labels[r.kind]}</td>
                        <td>{r.requests}</td>
                        <td>{r.processing}</td>
                        <td>{r.failures}</td>
                        <td>
                          {r.input_chars} / {r.output_chars}
                        </td>
                        <td>
                          {r.input_tokens ?? '—'} / {r.output_tokens ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!error && !(page?.usage || page?.users || page?.events)?.length && (
              <div className="admin-empty" role="status">
                <ShieldCheck size={23} />
                <p>{!page ? '正在加载…' : status === 'pending' ? '没有待审核的申请' : '暂无符合条件的记录'}</p>
              </div>
            )}
            {page && (cursor > 0 || page.nextCursor !== null) && (
              <div className="op-row">
                <button disabled={!cursor} onClick={() => move(Math.max(0, cursor - 30))}>
                  上一页
                </button>
                第 {cursor / 30 + 1} 页
                <button disabled={page.nextCursor === null} onClick={() => move(page.nextCursor ?? 0)}>
                  下一页
                </button>
              </div>
            )}
          </section>
        )}
      </main>
      {edit && <Review {...edit} close={() => review(undefined)} done={reload} />}
    </div>
  );
}
