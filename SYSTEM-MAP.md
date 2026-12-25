# lovol 与 muse2api 的调用关系

核对基线为 [lovol 5e1936a3](https://github.com/chentieshu/lovol/tree/5e1936a3e8c1d1057107e34779cc0f858bdf94af) 和 [muse2api 0ac3e59a · 1.6.20](https://github.com/chentieshu/muse2api/tree/0ac3e59a8a75088ed8163c43251c2c5f96bd2357)。下图的实线表示请求路径，虚线表示返回数据、进度或本地保存。生产上游版本须在管理后台另行核对。

```mermaid
flowchart TB
  subgraph UI["lovol · 浏览器"]
    A[账号审批与登录] --> B[会话与附件]
    A --> C[Vbox 视频工作室]
    B -. 对话与已知任务编号 .-> L[(本机存储)]
    C -. 方案与参考图 .-> F[用户导出的文件]
  end
  subgraph Edge["lvovl.ai · Cloudflare Worker"]
    W[账号、状态、权限检查] --> H[对话]
    W --> I[图片]
    W --> V[视频]
    W --> D[(D1 · 会话、用量、任务归属)]
    W --> M[媒体读取]
    W --> P[总管理员与连接诊断]
  end
  A --> W
  B --> W
  C --> V0[脚本、参考图及可选原片]
  V0 --> W
  subgraph G["muse2api · FastAPI"]
    H --> S["/v1/chat/completions"]
    I --> T["/v1/images/tasks"]
    I -->|仅任务接口 404 或 405| Y["/v1/images/generations"]
    V --> X["/v1/videos"]
    T --> Q[排队与生成调度]
    X --> Q
    Y --> Q
    S --> E[engine.py · Muse 会话]
    Q --> E
    Q --> K[(store.py · 任务)]
    M --> R[媒体文件与视频内容]
    P --> Z[健康、就绪、模型与文档]
  end
  E --> U[Muse]
  S -. SSE 增量与结束标记 .-> B
  K -. 按编号查询 .-> W
  R -. 预览与下载 .-> B
```

## 哪一层负责继续任务

| 路径 | 上游契约 | 下游决策 |
| --- | --- | --- |
| 聊天 | [app.py 对话](https://github.com/chentieshu/muse2api/blob/0ac3e59a8a75088ed8163c43251c2c5f96bd2357/app.py#L2209-L2404) 持有一条 SSE。返回文本、用量和结束标记，未提供按对话编号续流的 GET | 切换会话时保留原连接，每个会话独立取消。真断流保留部分回答，续写须用户明确发起新请求 |
| 文件与图片 | [chat_images](https://github.com/chentieshu/muse2api/blob/0ac3e59a8a75088ed8163c43251c2c5f96bd2357/app.py#L928-L970) 识别用户消息的 image_url 与 input_image | 文档本机提取文字，图片按顺序发给模型。文件名不等于文件内容。避免自动重传上次附件 |
| 生图 | [任务接口](https://github.com/chentieshu/muse2api/blob/0ac3e59a8a75088ed8163c43251c2c5f96bd2357/app.py#L1887-L1925) 接受任务后返回编号，状态查询与创建分开 | 刷新后仅对已有编号执行 GET。同步回退没有可恢复编号 |
| 视频 | [视频路由](https://github.com/chentieshu/muse2api/blob/0ac3e59a8a75088ed8163c43251c2c5f96bd2357/app.py#L2027-L2142) 支持有序参考素材、编辑或续拍、进度和取片 | 工作室传递 images、videos 和 video_mode。编辑修改原片，续拍从尾帧接续。轮询前核对账号和网关地址 |
| 排队 | [队列说明](https://github.com/chentieshu/muse2api/blob/0ac3e59a8a75088ed8163c43251c2c5f96bd2357/GENERATION_QUEUE.md) 将等待资源与生成耗时分开。排队时间可能超过前端原有 15 分钟 | 查询超时、隐藏页面和离线均不代表上游失败。进度为网关里程碑，不是逐帧完成率 |
| 权限 | lovol 管理员审批普通账号并分配能力。muse2api 的管理接口独立 | 浏览器只持有站内 Cookie。上游密钥由 Worker 使用，账号池和代理配置不开放给普通用户 |

## 切换故障定位

基线的 startNew 和 selectConversation 均调用同一个 abortRef，导致切换站内会话主动断开原请求。浏览器标签页切换另有两种风险，后台计时器被限速，以及另一标签页用过期会话列表覆盖本机记录。上游的聊天流与媒体任务有不同的恢复条件，不能用相同的重试策略处理。页面被系统销毁、关机或实际断网时，单靠前端无法保证聊天流持续运行。

## 变更关系与验证

[PR 1 · 基础应用](https://github.com/chentieshu/lovol/pull/1) → [PR 2 · Vbox 工作室](https://github.com/chentieshu/lovol/pull/2) → [PR 3 · 总管理员审批](https://github.com/chentieshu/lovol/pull/3) → [会话恢复、附件与剪辑](https://github.com/chentieshu/lovol/tree/feat/creative-attachments)。依赖顺序由分支祖先确定。发布以 Worker 版本为准，PR 状态独立于线上版本。

- [会话协调](./src/threads.ts) 与 [前端调度](./src/App.tsx) 使用每个账号、每段会话独立的本机记录。支持 Web Locks 的同源标签页互斥处理同一会话，通过 storage 事件更新其他窗口。旧记录按会话迁移。在隐私模式、本机空间不足或浏览器不支持锁时，跨窗口接管能力受限。不同域名、设备和浏览器之间不共享历史。
- 切到新对话时保留原连接。关闭原页后，仍在运行且已保存编号的媒体任务可由其他页面接管。手动停止查询会保存暂停状态。停止等待不能撤销上游任务。离线等待恢复网络，连续 5 次在线查询异常后可手动续查。没有任务编号时不自动重提。
- [聊天附件](./src/Attachments.tsx) 和 [本地解析器](./src/documents.ts) → [网关输入检查](./worker/attachments.js)。每轮至多 5 份，其中图片至多 3 张。文本、图片只在选中轮提交，后续需再次引用。历史中可包含回答复述的附件内容。关闭或刷新后必须重新选取文件。
- [原片剪辑](./src/ClipEditor.tsx) 与 [时间轴](./shared/studio.js) → [工作室](./src/Studio.tsx) → [Worker](./worker/index.js)。只提交用户明确应用的片段，镜头切点同时影响提示词与 SRT。模型实际输出需对照关键帧复核。
- 验收时在两个同源标签页打开同一账户。A 发起对话后切换到 B 查看增量，另建对话并停止，确认 A 继续。刷新一次运行中的媒体任务，网络面板只应新增查询和取片请求。手动停止再刷新，应保留「继续查询」。退出登录后，其他页面在前台校验登录状态时清空内存草稿。
