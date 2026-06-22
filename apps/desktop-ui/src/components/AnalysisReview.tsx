import type { TaskModel, TraceEvent } from "../core/artifacts";
import { ReviewTimeline } from "./ReviewTimeline";
import { TaskModelSummary } from "./TaskModelSummary";

export type AnalysisReviewProps = {
  traceEvents: TraceEvent[];
  task: TaskModel | null;
  onTaskChange: (task: TaskModel) => void;
  confirmationStatus: "pending" | "confirmed";
  confirmationCountdownSeconds: number;
  onConfirmAnalysis: () => void;
  onGenerateSkill: () => void;
};

export function AnalysisReview({
  traceEvents,
  task,
  onTaskChange,
  confirmationStatus,
  confirmationCountdownSeconds,
  onConfirmAnalysis,
  onGenerateSkill
}: AnalysisReviewProps) {
  if (!task) {
    return null;
  }

  return (
    <section className="analysis-review" aria-labelledby="analysis-review-title">
      <div className="analysis-header">
        <div>
          <h2 id="analysis-review-title">分析结果</h2>
          <p>审查任务模型和证据，必要时先轻量修正关键字段。</p>
        </div>
        {confirmationStatus === "pending" ? (
          <button type="button" onClick={onConfirmAnalysis}>
            确认分析结果
          </button>
        ) : null}
        <button className="primary-action" type="button" onClick={onGenerateSkill}>
          生成技能包
        </button>
      </div>
      {confirmationStatus === "pending" ? (
        <p className="risk-callout" role="status">
          请修改或确认本次视频分析结果；{confirmationCountdownSeconds} 秒后将自动确认。
        </p>
      ) : null}

      <TaskModelSummary task={task} onTaskChange={onTaskChange} />
      <ReviewTimeline traceEvents={traceEvents} />
    </section>
  );
}
