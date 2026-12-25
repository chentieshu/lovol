import { statuses, nextActions, maskText } from '../shared/access.js';

const viewStatus = "CASE WHEN u.disabled=1 THEN 'disabled' ELSE u.status END";
const selectAccount =
  'SELECT u.id,u.email,u.role,u.access_mask,u.revision,' + viewStatus + ' AS status FROM users u';
const pageSize = 30;
export const owner = (row, env) =>
  row.role === 'admin' && row.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();

export function audit(db, actor, subject, action, detail, time) {
  return db
    .prepare('INSERT INTO admin_events(id,actor,subject,action,detail,created_at) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), actor, subject, action, detail, time);
}

export async function management({ request, env, path, actor, bodyOf, json, fail, now }) {
  const db = env.DB,
    time = now(),
    query = new URL(request.url).searchParams;
  const cursor = query.get('cursor') || '0';
  if (!/^\d{1,8}$/.test(cursor)) return fail('无效的分页参数。');
  const offset = Number(cursor);
  const q = (query.get('q') || '').trim().toLowerCase();
  if (q.length > 254) return fail('搜索条件过长。');
  async function page(key, sql, params) {
    const { results } = await db
      .prepare(sql + ' LIMIT ? OFFSET ?')
      .bind(...params, pageSize + 1, offset)
      .all();
    return json({
      [key]: results.slice(0, pageSize),
      nextCursor: results.length > pageSize ? offset + pageSize : null,
    });
  }
  if (request.method === 'GET') {
    if (path === '/api/admin/overview') {
      const [counts, policy, activity] = await db.batch([
        db.prepare(
          "SELECT COUNT(*) total,COUNT(*) FILTER(WHERE status='pending') pending,COUNT(*) FILTER(WHERE disabled=1) disabled,COUNT(*) FILTER(WHERE status='approved' AND disabled=0) approved FROM users WHERE role='user'",
        ),
        db.prepare('SELECT * FROM access_policy WHERE id=1'),
        db
          .prepare(
            'SELECT COUNT(*) requests,COUNT(*) FILTER(WHERE status>=400) failures,COUNT(*) FILTER(WHERE status=202) processing FROM usage_events WHERE created_at>=?',
          )
          .bind(time - 86400),
      ]);
      return json({
        counts: counts.results[0],
        policy: policy.results[0],
        activity: activity.results[0],
        mailReady: !!env.EMAIL && !!env.DATA_KEY,
      });
    }
    if (path === '/api/admin/users') {
      const status = query.get('status') || '';
      if (status && !Object.hasOwn(statuses, status)) return fail('无效状态。');
      return page(
        'users',
        `SELECT u.id,u.email,u.role,u.created_at,u.approved_at,u.last_login,u.access_mask,u.revision,
        ${viewStatus} AS status,
        (SELECT count(*) FROM sessions s WHERE s.user_id=u.id AND s.expires_at>?) AS sessions,
        (SELECT count(*) FROM usage_events e WHERE e.user_id=u.id) AS requests
        FROM users u WHERE instr(lower(u.email),?)>0 AND (?='' OR ${viewStatus}=?)
        ORDER BY u.status='pending' DESC,u.created_at DESC,u.id`,
        [time, q, status, status],
      );
    }
    if (path === '/api/admin/audit') {
      return page(
        'events',
        `SELECT id,actor,subject,action,detail,note,created_at FROM admin_events
        WHERE instr(lower(subject),?)>0 ORDER BY created_at DESC,id`,
        [q],
      );
    }
    if (path === '/api/admin/usage') {
      const days = Number(query.get('days') || 30),
        kind = query.get('kind') || '';
      if (![1, 7, 30, 90].includes(days) || !['', 'chat', 'image', 'video'].includes(kind))
        return fail('无效统计参数。');
      return page(
        'usage',
        `SELECT u.email,e.kind,DATE(e.created_at,'unixepoch') AS day,COUNT(*) AS requests,
        SUM(e.status>=400) AS failures,SUM(e.status=202) AS processing,
        SUM(e.request_chars) AS input_chars,SUM(e.response_chars) AS output_chars,
        SUM(e.input_tokens) AS input_tokens,SUM(e.output_tokens) AS output_tokens
        FROM usage_events e JOIN users u ON u.id=e.user_id
        WHERE e.created_at>=? AND instr(lower(u.email),?)>0 AND (?='' OR e.kind=?)
        GROUP BY u.id,e.kind,day ORDER BY day DESC,u.email,e.kind`,
        [Math.floor(time / 86400) * 86400 - (days - 1) * 86400, q, kind, kind],
      );
    }
  }
  const id = crypto.randomUUID();
  const conflict = () => fail('记录已变更，请刷新后再操作。', 409);
  if (path === '/api/admin/policy' && request.method === 'PUT') {
    const d = await bodyOf(request);
    if (
      typeof d.registration !== 'boolean' ||
      ![1, 7, 30].includes(d.sessionDays) ||
      typeof d.revision !== 'string'
    )
      return fail('无效的访问策略。');
    const [result] = await db.batch([
      db
        .prepare('UPDATE access_policy SET registration=?,session_days=?,revision=? WHERE id=1 AND revision=?')
        .bind(Number(d.registration), d.sessionDays, id, d.revision),
      db
        .prepare(
          `INSERT INTO admin_events(id,actor,subject,action,detail,created_at) SELECT ?,?,'访问策略','policy',?,? FROM access_policy WHERE revision=?`,
        )
        .bind(
          id,
          actor.email,
          (d.registration ? '开放' : '暂停') + '申请 · 新会话 ' + d.sessionDays + ' 天',
          time,
          id,
        ),
    ]);
    return result.meta.changes ? json({ ok: true }) : conflict();
  }
  const match = path.match(/^\/api\/admin\/users\/([a-f0-9-]{36})$/);
  if (!match || request.method !== 'PATCH') return fail('找不到接口。', 404);
  const d = await bodyOf(request),
    uid = match[1];
  const user = await db
    .prepare(selectAccount + ' WHERE u.id=?')
    .bind(uid)
    .first();
  if (!user || user.role !== 'user' || user.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase())
    return fail('不能修改该账户。', 403);
  if (d.revision !== user.revision) return conflict();
  const action = d.action,
    note = d.note ?? '';
  if (!nextActions[user.status]?.includes(action) || typeof note !== 'string' || note.length > 240)
    return fail('操作或备注无效。');
  const edit = action === 'permissions' || action === 'approve';
  if (edit && (!Number.isInteger(d.mask) || d.mask < 0 || d.mask > 7)) return fail('请检查用户权限。');
  const mask = edit ? d.mask : user.access_mask;
  const state =
    { approve: 'approved', reject: 'rejected', restore: 'approved', reopen: 'pending', disable: 'disabled' }[
      action
    ] || user.status;
  const status = state === 'disabled' ? 'rejected' : state;
  const detail =
    statuses[user.status] +
    ' → ' +
    statuses[state] +
    (edit ? ' · 权限 ' + maskText(user.access_mask) + ' → ' + maskText(mask) : '');
  // Bind all side effects to a fresh revision so stale requests have no effect.
  const statements = [
    db
      .prepare(
        `UPDATE users SET status=?,disabled=?,access_mask=?,revision=?,
      approved_at=CASE WHEN ?!='approved' THEN NULL ELSE COALESCE(approved_at,?) END
      WHERE id=? AND revision=? AND role='user' AND email!=?`,
      )
      .bind(status, Number(state === 'disabled'), mask, id, status, time, uid, user.revision, env.ADMIN_EMAIL),
    db
      .prepare(
        `INSERT INTO admin_events(id,actor,subject,action,detail,note,created_at)
      SELECT ?,?,email,?,?,?,? FROM users WHERE id=? AND revision=?`,
      )
      .bind(id, actor.email, action, detail, note.trim(), time, uid, id),
  ];
  if (action !== 'permissions') {
    statements.push(
      db
        .prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE id=? AND revision=?)')
        .bind(uid, id),
      db
        .prepare('DELETE FROM challenges WHERE email IN (SELECT email FROM users WHERE id=? AND revision=?)')
        .bind(uid, id),
    );
  }
  const [result] = await db.batch(statements);
  if (!result.meta.changes) return conflict();
  let notification = 'none';
  if (['approve', 'reject', 'restore', 'disable'].includes(action)) {
    try {
      await env.EMAIL.send({
        to: user.email,
        from: env.EMAIL_FROM,
        subject: 'lvovl Ai 账号' + statuses[state],
        text:
          '你的 lvovl Ai 账号' +
          statuses[state] +
          '。' +
          (state === 'approved' ? '请使用邮箱验证码登录。' : '如有疑问，请联系总管理员。'),
      });
      notification = 'sent';
    } catch {
      notification = 'failed';
    }
  }
  return json({ ok: true, notification });
}
