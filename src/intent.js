// Explicit selection always wins. Questions, writing tasks and negations stay in chat.
export function detectMode(input) {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ');
  const segments = s.split(/[，,。！!；;]+/).map(part => part.trim()).filter(Boolean);
  if (segments.length > 1 && segments.some(part => /^(不要|不用|别|无需)/.test(part))) {
    const positive = segments.filter(part => !/^(不要|不用|别|无需)/.test(part)).join(' ');
    if (positive) return detectMode(positive);
  }
  if (!s || /如何|怎么|为什么|能不能|是否|别生成|不要画|(?:不要|无需|不用|不需要|不能|无法|禁止|停止|取消).{0,5}(?:生成|制作|做|视频|图片)|教程|提示词|脚本|文案|分镜稿|分析|解释|总结|翻译|代码|接口|报错|失败|不可用|多少钱|how (to|do|can)|explain|prompt|script|tutorial|do not|don't|[?？]$/.test(s)) return 'chat';
  const video = /(?:生成|制作|创作|做|拍|输出|直接出|给我|我要|只要|来|转成|变成|导出).{0,60}(?:视频|短片|动画|影片|mp4)|(?:图|文)生视频|^(视频|短片)[：:]|(?:make|create|generate|render|animate).{0,45}\b(video|animation|clip|movie)\b/.test(s);
  const image = /(?:生成|制作|创作|做|绘制|设计|画|给我|我要|来).{0,50}(?:图片|图像|照片|海报|插画|壁纸|张图|头像|封面|一幅画|效果图|风景图|图[，。！ ]|图$)|^(?:画一|画个|画幅|帮我画|请画|给我画|生图|文生图|图生图)|(?:make|create|generate|render).{0,40}\b(image|photo|picture|poster|illustration)\b|^draw /.test(s);
  if (video && !/视频.{0,6}(封面|海报|缩略图)/.test(s)) return 'video';
  return image ? 'image' : 'chat';
}
