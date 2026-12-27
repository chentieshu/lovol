# lvovl Ai

基于 Cloudflare Workers Static Assets、D1 和 Email Sending 的中文聊天应用，支持流式对话、图片与视频生成。普通账号提交申请并验证邮箱后须由管理员批准；前台不接触 API Key。管理员邮箱为 `chentieshu520@gmail.com`。

[上下游关系与恢复策略](./SYSTEM-MAP.md) · [视频编辑与复核](./VIDEO-STUDIO.md)

## 创作画布

登录后从顶部打开「创作画布」，或访问 `/#canvas`。入口和可用模式随账号的图片、视频权限变化。可以先点灵感卡，再编辑提示词、选择比例和参考图。视频还可指定 4 到 30 秒的时长。点击发送或按 Ctrl / ⌘ + Enter 才会创建任务。图片和视频各自保留当前页面的草稿。

每次提交都会新建一段对话。卡片用呼吸圆点、实际阶段和已用时间表示等待。拖动卡片可以比较作品，拖动空白处或用方向键平移，右上角可缩放、整理。完成后点击卡片预览，或将站内图片点「转视频」作为视频草稿的参考图。继续编辑、多图和续拍仍可使用「视频工作室」。

画布从本机当前账号的对话中读取最近 24 项及更早的未结束任务。刷新后可凭已保存的任务号继续查询。「暂停查询」只停止本地查询，服务端可能仍在生成。网络恢复或手动继续查询时只读取原任务。复用提示词后再次发送会消耗新的生成额度。

画布组件位于 `src/canvas/`，与上游 `web/canvas/` 使用相同的 JS 和 CSS。两端独立构建。安装 Python Playwright、Chromium 和 FFmpeg 后，可在 `npm run build` 后运行 `python tools/check_canvas.py`。该脚本拦截浏览器请求，用本地素材模拟延迟响应、刷新和断线恢复。

## 本地开发

需要 Node.js 20.19+ 或 22.12+。

```bash
npm ci
npm run build
npx wrangler d1 migrations apply lvovl-ai --local
```

在本地创建 **不提交** 的 `.dev.vars`，设置 `DATA_KEY` 为随机 32 字节的 Base64 字符串（例如用 `openssl rand -base64 32` 生成）；然后运行 `npm run dev`，访问 `http://localhost:8787`。本地邮件仅模拟发送，验证码保存在 `.wrangler/tmp/email/` 中；不能用真实服务密钥测试 HTTP 上游。

```bash
npm test
npm run build
npx wrangler deploy --dry-run
```

## Cloudflare 部署

`wrangler.jsonc` 使用独立的 `lvovl-ai` Worker、`lvovl-ai` D1 数据库与 `lvovl.ai`、`www.lvovl.ai` Custom Domains，不会覆盖其他 Worker。

1. 使用 `wrangler login` 登录拥有该账号权限的 Cloudflare 用户，并核对账号和域名。
2. `npx wrangler d1 migrations apply lvovl-ai --remote` 建立生产数据表。
3. 用 `npx wrangler secret put DATA_KEY` 配置随机 32 字节 Base64 密钥；**不要丢失或轮换这个密钥而不迁移数据**，否则已有 API Key 不能解密、已发送的验证码不能验证。
4. `npm run deploy` 部署 Worker 和静态资源，并验证两个域名的 HTTPS 页面及认证接口。
5. Cloudflare Email Sending 需要在 `lvovl.ai` 启用、DNS 验证完成。Workers Free 只能给账户里已验证的收件人发邮件；任意用户邮箱验证码需要 Workers Paid。管理员邮箱先在 Email Routing 的 Destination Addresses 完成验证。
6. 管理员登录后，在「管理后台 → 接口配置」填写可信的 OpenAI 兼容接口地址和 API Key。支持 `https://api.example.com` 或 `https://api.example.com/v1`，不要填写完整的聊天路径。更换域名时须重新输入密钥。服务需支持应用请求的模型及媒体格式。

管理员 Key 在 D1 中使用 `DATA_KEY` AES-GCM 加密；响应仅返回是否配置，不返回明文。登录会话使用 HttpOnly、Secure、SameSite=Lax Cookie，数据库仅存会话令牌 SHA-256 摘要。记录按用户、日期和能力汇总，Token 数仅在上游返回用量时可用。聊天记录按用户区分并保存在当前浏览器 localStorage；清理浏览器会丢失记录。

[查看接口图谱、能力对照和排查步骤](./API-MAP.md)

[视频工作室、参考素材与验收步骤](./VIDEO-STUDIO.md)

## 总管理员与账号审批

打开站点的 `/admin` 或登录后进入「管理后台」。仅部署配置中 ADMIN_EMAIL 对应且角色为 admin 的账号可以使用管理 API。总管理员首次使用登录验证码建立账号。普通邮箱走申请入口，验证后只建待审核记录，不签发会话。只有总管理员明确批准后才能申请登录验证码。Cloudflare Email Sending 处于 verified_only 时，先在 Cloudflare 验证收件人。账号审批不会改变收件限制。

- 账号审批支持邮箱搜索、状态筛选、按页加载、内部备注。拒绝申请后可退回待审。停用会撤销全部会话和验证码，恢复后仍需重新登录。强制下线保留登录许可。管理动作使用版本校验，冲突后请刷新再处理。
- 对话、图片、视频及工作室按账号独立授权。关闭功能会拒绝相关新请求和任务查询。已发送的上游任务不会自动取消。历史文件与通用媒体链接仍按原登录策略处理。
- 访问策略可以暂停新申请，设置普通用户新会话的有效期为 1、7 或 30 天。默认开放申请，有效期 7 天。总管理员会话维持 7 天。审核不能关闭。
- 统计按 UTC 自然日或滚动 24 小时展示。操作记录含操作者、目标、时间、变更与内部备注。不要在备注中写入密钥或验证码。
- 生产发布前先对绑定的 D1 执行增量迁移 0002_owner.sql。原表和账号保留。一次性迁移应跟随 d1_migrations 登记，不要重复执行 ALTER TABLE。回退到旧版会失去分项权限及注册开关，紧急回退应先暂停外部访问。
- Node 22.13+ 或 24 可运行基于 node:sqlite 的审批与并发测试。旧版本缺少该模块时会跳过这些测试。
