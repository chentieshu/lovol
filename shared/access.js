export const abilities = { chat: 1, image: 2, video: 4 };
export const labels = { chat: '对话', image: '图片', video: '视频及工作室' };
export const statuses = { pending: '待审核', approved: '已批准', rejected: '已拒绝', disabled: '已停用' };
export const actions = {
  approve: '批准',
  reject: '拒绝',
  disable: '停用',
  restore: '恢复',
  reopen: '重新审核',
  revoke: '强制下线',
  permissions: '调整权限',
  policy: '修改访问策略',
  settings: '修改接口配置',
};
export const nextActions = {
  pending: ['approve', 'reject'],
  approved: ['permissions', 'revoke', 'disable'],
  rejected: ['reopen'],
  disabled: ['restore', 'reopen'],
};
export const hasAccess = (mask, kind) => Boolean(mask & abilities[kind]);

export const maskText = (mask) =>
  Object.entries(abilities)
    .filter(([, v]) => mask & v)
    .map(([k]) => labels[k])
    .join('、') || '仅登录';
