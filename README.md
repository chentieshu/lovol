# lvovl Ai

基于 Cloudflare Workers Static Assets、D1 和 Email Sending 的中文聊天应用，支持流式对话、图片与视频生成。普通账号提交申请并验证邮箱后须由管理员批准；前台不接触 API Key。管理员邮箱为 `chentieshu520@gmail.com`。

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
