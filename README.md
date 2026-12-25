# Muse Chat

一个简洁的中文聊天界面，连接 [muse2api](http://fr5.switched.cloud:20188/) 提供的 OpenAI 兼容接口。支持流式对话、Markdown、图片生成、视频生成与本地会话记录。

## 启动

需要 Node.js 20.19+ 或 22.12+。

```bash
npm install
cp .env.example .env
npm run dev:api   # 终端 1，http://localhost:3001
npm run dev       # 终端 2，http://localhost:5173
```

也可运行 `npm run build && npm start`，生产服务默认监听 3001 端口并托管 `dist/`。

安全提示：参考站点目前仅提供明文 HTTP。真实密钥不能通过该地址安全传输；请先将 `MUSE2API_BASE_URL` 改为可信的 HTTPS 地址（或本机回环地址供开发测试）。未配置安全地址时，服务会拒绝认证请求。

在服务端设置 `MUSE2API_KEY`，或在界面「连接设置」中输入站点的 API Key（只保存在当前浏览器标签页的 sessionStorage 中，不写入聊天记录）。未配置密钥时仍可浏览界面，但不能请求模型。服务端固定代理 `MUSE2API_BASE_URL`，不会把浏览器提供的任意 URL 当作上游。

聊天记录仅保存在当前浏览器的 localStorage 中；清除浏览器数据后无法恢复。媒体由上游服务保存，链接有效期取决于上游。本站不支持工具调用型智能体，因为上游不支持 `tool_calls`。

## 检查

```bash
npm test
npm run build
```
