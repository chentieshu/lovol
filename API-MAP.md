# lvovl Ai 接口图谱

## 哪些信息已经核实

生产 D1 的配置地址与本次指定的 HTTPS 隧道一致，已存有加密密钥。核查时有两次聊天请求记录为 HTTP 200。旧版本按流结束统计成功，不能据此证明每次都收到完整回答。

从本次检查环境访问隧道的首页、文档、OpenAPI 和模型接口均返回 403。以下对照采用仓库历史 README 指向的[参考服务接入说明](http://fr5.switched.cloud:20188/)和 [OpenAPI 1.6.12](http://fr5.switched.cloud:20188/openapi.json)。它们是公开的 HTTP 参考资料，未向其发送凭据，也未将其配置为生产地址。隧道是否运行相同版本仍需确认。打开管理后台的「检查已保存的连接」可从生产 Worker 读取实际接口信息。

## 请求与数据流

```mermaid
flowchart LR
  U[浏览器] -->|站内 Cookie| W[Cloudflare Worker]
  W -->|页面和脚本| A[Static Assets]
  W -->|申请与登录验证码| E[Email Sending]
  W -->|会话、审批、加密配置和用量| D[(D1)]
  W -->|管理员检查| H[健康、就绪、模型和文档]
  W -->|Bearer| C[对话]
  W -->|Bearer| G[图片与视频任务]
  G -->|任务编号| W
  W -->|按账号核对任务后轮询| G
  W -->|固定 HTTPS 来源| M[媒体与视频内容]
  U -->|按用户保存会话与待查编号| L[浏览器本地存储]
```

## 能力对照

| 站内入口 | 上游接口 | 行为与限制 |
| --- | --- | --- |
| 管理后台 POST /api/admin/diagnostics | GET /healthz、/readyz、/v1/models、/openapi.json | 仅管理员。每项限时 10 秒。只有模型查询带密钥。文档只展示版本和已识别的 POST 路径，不提交生成任务。 |
| POST /api/chat | POST /v1/chat/completions | muse-spark。按行处理 SSE，支持跨块换行、尾行、用量和 JSON 文本响应。客户端只发送最近能放入 80 条、32000 个 JSON 字符的上下文。 |
| POST /api/image | POST /v1/images/tasks、/v1/images/generations | muse-image。新前端优先异步，只有任务路由 404 或 405 时回退同步。原同步调用仍可用。比例有 1:1、16:9、9:16、4:3、3:4。 |
| GET /api/image/{id} | GET /v1/images/tasks/{id} | 查询已提交的图片任务，读取 data[0].url 或结果 URL。 |
| POST /api/video | POST /v1/videos | muse-video。时长 1–30 秒，默认 5 秒，比例支持 16:9、9:16、1:1。实际时长取决于提供方。 |
| GET /api/video/{id} | GET /v1/videos/{id} | 识别 succeeded、completed、失败和取消。兼容 result.url 与顶层 url。 |
| GET /api/video/{id}/content | GET /v1/videos/{id}/content | 成功但无可用同源链接时按任务编号取片，支持 Range。 |
| GET /api/media/* | GET /v1/media/* | 登录后从已配置的 HTTPS 地址读取，不转发密钥或第三方地址。只接受指定媒体类型。 |

## 运行和排查

- 图片和视频可以附一张不超过 2 MiB 的 PNG、JPEG 或 WebP。浏览器通过 reference_image 发送 data URL，聊天记录不保存原图。参考规范声明该字段为字符串，实际服务对编码的支持尚未实测。
- 任务创建后用来源、用户、类型和任务编号生成用量记录 ID。轮询和取片先核对归属，重复查询不增加生成次数。202 表示已接收，终态更新同一行。部署前没有归属记录的在途任务无法续查。媒体链接本身沿用登录可访问模式。
- 图片每 3 秒、视频每 5 秒查询。短暂网络错误、429 或 5xx 会退避，连续 5 次失败或等待 15 分钟后暂停。刷新后在原会话点击「继续查询」。停止等待不会取消上游任务，重新生成可能另计额度。
- 站内 401 表示需要重新登录。上游 401 提示检查密钥，403 提示检查访问策略，429 提示检查额度。健康检查或文档 404 可能仅代表该接口未开放。临时隧道换域名后需要重新保存密钥，原任务不会转发到新域名。
- 暂未提供独立 Responses、Messages、工具调用、上游账号池管理、任意外链代理或 Base64 输出入口。对话统一使用 Chat Completions，图片编辑和图生视频复用参考图字段。不会向浏览器开放上游管理权限。
