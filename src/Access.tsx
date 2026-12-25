import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, LogOut, Mail, ShieldCheck } from 'lucide-react';

export type User = { id: string; email: string; role: 'admin' | 'user'; status: string };
type Usage = { email: string; kind: string; day: string; requests: number; failures: number; input_chars: number; output_chars: number; input_tokens: number; output_tokens: number };
type AdminUser = User & { created_at: number; requests: number; input_chars: number; output_chars: number; input_tokens: number; output_tokens: number };
async function api(path: string, method = 'GET', data?: object) {
  const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const body = await response.json().catch(() => ({}));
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
    event.preventDefault(); setBusy(true); setNotice('');
    try {
      if (step === 'email') {
        const result = await api(`/api/auth/${mode}`, 'POST', { email });
        setStep('code'); setNotice(result.message);
      } else {
        const result = await api('/api/auth/verify', 'POST', { email, code, purpose: mode });
        if (result.user) onLogin(result.user);
        else { setStep('email'); setNotice(result.message); }
      }
    } catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="access-page"><div className="access-panel"><div className="access-brand"><span className="access-logo">✦</span> lvovl Ai</div><div className="access-hero"><span>简单、安全、自在创作</span><h1>从一个想法开始。</h1><p>对话、生成图片与视频，所有能力都在一个地方。</p></div><div className="access-card"><div className="access-icon"><Mail size={22}/></div><h2>{mode === 'register' ? '申请加入 lvovl Ai' : '欢迎回来'}</h2><p>{mode === 'register' ? '完成邮箱验证后，管理员审核通过即可登录。' : '通过邮箱验证码安全登录。仅已批准的账号可以使用。'}</p><form onSubmit={submit}><label htmlFor="access-email">邮箱地址</label><input id="access-email" type="email" autoComplete="email" value={email} disabled={step === 'code'} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" required/>{step === 'code' && <><label htmlFor="access-code">六位验证码</label><input id="access-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value)} placeholder="000000" required/></>}{notice && <p className="access-notice" role="status">{notice}</p>}<button className="access-submit" disabled={busy}>{busy ? '请稍候…' : step === 'code' ? '验证并继续' : '发送验证码'} <ArrowRight size={17}/></button></form><button className="access-switch" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setStep('email'); setCode(''); setNotice(''); }}>{mode === 'login' ? '还没有账号？申请加入' : '已有账号？返回登录'}</button>{step === 'code' && <button className="access-switch" onClick={() => { setStep('email'); setCode(''); setNotice(''); }}>更换邮箱或重新发送</button>}</div><div className="access-foot">由 Cloudflare 邮件服务发送验证码 · 账号须经管理员批准</div></div></div>;
}

export function Admin({ onClose, onLogout }: { onClose: () => void; onLogout: () => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usage, setUsage] = useState<Usage[]>([]);
  const [checks, setChecks] = useState<{ path: string; status: number; ms: number; detail?: string; warning?: boolean }[]>([]);
  async function checkConnection() {
    setBusy(true); setChecks([]); setMessage('');
    try { setChecks((await api('/api/admin/diagnostics', 'POST')).checks); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  async function allPages(path: string, key: 'users' | 'usage') {
    const rows: (AdminUser | Usage)[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page = await api(`${path}?cursor=${cursor}`);
      rows.push(...page[key]);
      cursor = page.nextCursor;
    }
    return rows;
  }
  async function load() {
    try { const [people, settings, events] = await Promise.all([allPages('/api/admin/users', 'users'), api('/api/admin/settings'), allPages('/api/admin/usage', 'usage')]); setUsers(people as AdminUser[]); setBaseUrl(settings.baseUrl); setHasKey(settings.hasKey); setUsage(events as Usage[]); }
    catch (error) { setMessage((error as Error).message); }
  }
  useEffect(() => { void load(); }, []);
  async function action(id: string, status: string) {
    setBusy(true); setMessage('');
    try { await api(`/api/admin/users/${id}`, 'PATCH', { status }); await load(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    setChecks([]);
    try { const result = await api('/api/admin/settings', 'PUT', { baseUrl, ...(apiKey ? { apiKey } : {}) }); setBaseUrl(result.baseUrl); setHasKey(result.hasKey); setApiKey(''); setMessage('配置已保存。'); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  const shown = users.filter(u => u.email.toLowerCase().includes(filter.toLowerCase()));
  const total = users.reduce((sum, u) => sum + Number(u.requests), 0);
  return <div className="admin-page"><header className="admin-header"><strong>✦ lvovl Ai <span>管理后台</span></strong><div><button onClick={onClose}>返回聊天</button><button onClick={onLogout}><LogOut size={16}/> 退出登录</button></div></header><main className="admin-main"><div className="admin-title"><div><span>工作空间概览</span><h1>管理后台</h1><p>审批用户、维护接口配置与查看全体用量。</p></div><ShieldCheck size={36}/></div>{message && <div role="status" className="admin-notice">{message}</div>}<section className="admin-stats"><div><small>总用户数</small><strong>{users.length}</strong></div><div><small>待审核</small><strong>{users.filter(u => u.status === 'pending').length}</strong></div><div><small>请求总数</small><strong>{total}</strong></div><div><small>服务密钥</small><strong>{hasKey ? '已配置' : '未配置'}</strong></div></section><section className="admin-section"><div className="admin-section-head"><div><h2>用户与用量</h2><p>按账号查看请求数与输入、输出规模。</p></div><input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="搜索用户邮箱" aria-label="搜索用户邮箱"/></div><div className="admin-table-wrap"><table><thead><tr><th>邮箱</th><th>状态</th><th>请求</th><th>输入字符</th><th>输出字符</th><th>输入 Token</th><th>输出 Token</th><th>操作</th></tr></thead><tbody>{shown.map(u => <tr key={u.id}><td>{u.email}<small>{u.role === 'admin' ? '管理员' : new Date(u.created_at * 1000).toLocaleDateString('zh-CN')}</small></td><td><span className={`admin-badge ${u.status}`}>{u.status === 'pending' ? '待审核' : u.status === 'approved' ? '已批准' : '已拒绝'}</span></td><td>{u.requests}</td><td>{u.input_chars}</td><td>{u.output_chars}</td><td>{u.input_tokens}</td><td>{u.output_tokens}</td><td>{u.role !== 'admin' && <div className="admin-actions">{u.status !== 'approved' && <button disabled={busy} onClick={() => void action(u.id, 'approved')}><Check size={14}/> 批准</button>}{u.status !== 'rejected' && <button disabled={busy} onClick={() => void action(u.id, 'rejected')}>拒绝/禁用</button>}</div>}</td></tr>)}</tbody></table>{!shown.length && <p className="admin-empty">暂无用户</p>}</div></section><section className="admin-section"><div className="admin-section-head"><div><h2>近 30 天用量明细</h2><p>按日期、用户和能力统计；Token 数据由上游返回时才计入。</p></div></div><div className="admin-table-wrap"><table><thead><tr><th>日期</th><th>邮箱</th><th>类型</th><th>请求</th><th>失败</th><th>输入字符</th><th>输出字符</th><th>输入 Token</th><th>输出 Token</th></tr></thead><tbody>{usage.filter(row => row.email.toLowerCase().includes(filter.toLowerCase())).map(row => <tr key={`${row.day}-${row.email}-${row.kind}`}><td>{row.day}</td><td>{row.email}</td><td>{row.kind === 'chat' ? '对话' : row.kind === 'image' ? '图片' : '视频'}</td><td>{row.requests}</td><td>{row.failures}</td><td>{row.input_chars}</td><td>{row.output_chars}</td><td>{row.input_tokens}</td><td>{row.output_tokens}</td></tr>)}</tbody></table>{!usage.length && <p className="admin-empty">暂无请求记录</p>}</div></section><section className="admin-section admin-config"><div><h2>接口配置</h2><p>只有管理员能编辑。密钥加密存储，保存后不会显示原文。</p>
        <button className="check-connection" type="button" onClick={() => void checkConnection()} disabled={busy || !hasKey}>检查已保存的连接</button>
        <p>只读取服务状态、模型和文档，不提交生成任务。</p>
        <div className="connection-report" role="status">{checks.map(c => <div key={c.path}>
          <strong className={!c.warning && c.status >= 200 && c.status < 300 ? '' : 'unavailable'}>{c.path} · {c.status || '未连接'}</strong> · {c.ms} ms
          {c.detail && <div>{c.detail}</div>}
        </div>)}</div>
        {checks.length > 0 && <p>部分服务不公开健康检查或文档。模型列表可用也不保证生成成功。</p>}
      </div><form onSubmit={save}><label htmlFor="base-url">OpenAI 兼容接口地址（Base URL）</label><input id="base-url" type="url" required placeholder="https://api.example.com/v1" value={baseUrl} onChange={e => setBaseUrl(e.target.value)}/><label htmlFor="admin-api-key">API Key {hasKey && <span>（已配置，同一地址可留空）</span>}</label><input id="admin-api-key" type="password" required={!hasKey} autoComplete="off" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="请输入 API Key"/><p>支持 HTTPS 域名或以 /v1 结尾的地址。请仅填写可信服务的地址，更换域名时需重新输入 API Key。</p><button className="access-submit" disabled={busy}>保存配置 <ArrowRight size={16}/></button></form></section></main></div>;
}
