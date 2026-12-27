import { useEffect, useState } from 'react';
import { Check, ChevronDown, Circle, LoaderCircle, Sparkles } from 'lucide-react';

export type ActivityPhase = 'connecting' | 'receiving' | 'submitted' | 'queued' | 'generating' | 'saving' | 'retrying' | 'done' | 'paused' | 'failed';

type Props = {
  kind?: 'image' | 'video';
  phase: ActivityPhase;
  progress?: number;
  startedAt: number;
  finishedAt?: number;
};

const terminal = (phase: ActivityPhase) => ['done', 'paused', 'failed'].includes(phase);

export function ActivityTrace({ kind, phase, progress, startedAt, finishedAt }: Props) {
  const [expanded, setExpanded] = useState(!kind && !terminal(phase));
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (terminal(phase)) { setExpanded(false); return; }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const [history, record] = useState<{phase: ActivityPhase;at:number}[]>([]);
  useEffect(()=>{
    record(prev=>prev.at(-1)?.phase===phase ? prev : [...prev,{phase,at:Date.now()}].slice(-12));
  },[phase]);
  const media = kind === 'image' || kind === 'video';
  const label = kind === 'video' ? '视频' : '图片';
  const labels = media ? {
    connecting:`正在提交${label}请求`, submitted:'生成请求已提交', queued:`${label}任务排队中`, retrying:'连接不稳定，正在重试',
    generating:`正在生成${label}`, saving:'正在准备预览', done:`${label}已生成`,
    paused:'查询已暂停', failed:'生成未完成', receiving:'正在处理',
  } : {
    connecting:'正在连接服务', receiving:'正在接收回复', submitted:'正在等待回复', queued:'正在等待回复', retrying:'正在重新连接',
    generating:'正在接收回复', saving:'正在整理回复', done:'回复已生成', paused:'回复已中断', failed:'回复未完成',
  };
  const title = media && !terminal(phase) ? (expanded ? '收起任务详情' : '查看任务详情') : labels[phase];
  const seconds = Math.max(0, Math.floor(((finishedAt ?? now) - startedAt) / 1000));
  const steps = media ? ['发送生成请求', phase === 'retrying' ? '重试查询任务' : '等待上游任务', '准备媒体预览'] : ['连接服务', '接收内容', '完成回复'];
  const stage = media ? phase === 'connecting' ? 0 : phase === 'retrying' || phase === 'submitted' || phase === 'queued' || phase === 'generating' ? 1 : 2
    : phase === 'connecting' ? 0 : phase === 'done' ? 3 : 1;
  const stopped = phase === 'paused' || phase === 'failed';
  const currentStage = phase === 'done' ? 3 : stage;
  const percent = typeof progress === 'number' && Number.isFinite(progress) && progress >= 0 && progress < 100 ? Math.floor(progress) : null;
  return <div className={`activity-trace ${terminal(phase) ? 'is-finished' : 'is-active'} ${stopped ? 'is-stopped' : ''}`}>
    <button className="activity-summary" type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span className="activity-spark"><Sparkles size={14}/></span>
      <span className="activity-title">{title}</span>
      {percent !== null && phase === 'generating' && <span className="activity-percent">{percent}%</span>}
      <span className="activity-time" aria-hidden="true">{seconds} 秒</span>
      <ChevronDown className="activity-chevron" size={14}/>
    </button>
    {expanded && <div className="activity-detail">
      {media && history.length>1 ? <ol className="activity-steps">
        {history.map((entry,index)=><li key={index} className={index===history.length-1 && phase!=='done'?'is-current':'is-done'}>
          {index===history.length-1 && !terminal(phase)?<LoaderCircle size={13} className="activity-spinner"/>:<Circle size={12}/>}
          <span>{labels[entry.phase]}</span><small>+{Math.max(0, Math.floor((entry.at-startedAt)/1000))} 秒</small>
        </li>)}
      </ol> : <ol className="activity-steps">
        {stopped ? <li className="is-current"><Circle size={13}/><span>本次请求已结束，详情见下方提示</span></li>
          : steps.map((step, index) => <li className={index < currentStage ? 'is-done' : index === currentStage ? 'is-current' : 'is-pending'} key={step}>
            {index < currentStage ? <Check size={13}/> : index === currentStage ? <LoaderCircle size={13} className="activity-spinner"/> : <Circle size={13}/>}
            <span>{step}</span>
          </li>)}
      </ol>}
      {media && percent !== null && phase === 'generating' && <div className="activity-progress" role="progressbar" aria-label={`${label}生成进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{width:`${percent}%`}}/></div>}
    </div>}
  </div>;
}
