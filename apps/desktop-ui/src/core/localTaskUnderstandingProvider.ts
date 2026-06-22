import type { TaskModel } from "./artifacts";
import type { TaskUnderstandingProvider } from "./pipeline";

const DEFAULT_TASK_GOAL = "未命名任务";

export const localTaskUnderstandingProvider: TaskUnderstandingProvider = {
  async understandTask(input) {
    const goal = input.goalDescription.trim() || DEFAULT_TASK_GOAL;
    const firstAction =
      goal === DEFAULT_TASK_GOAL
        ? "补充任务目标描述"
        : `确认目标描述：${goal}`;

    return {
      id: `task-${input.sessionId}`,
      goal,
      inputs: ["录制或上传的视频", "用户目标描述", "本地启发式分析", ...contextInputLabels(input)],
      outputs: ["可审查的任务模型"],
      preconditions: ["已获得用户发起的分析动作"],
      keyActions: [
        "使用本地启发式规则生成初稿，未调用真实视频理解模型",
        firstAction,
        "审查时间线证据",
        "确认后进入技能包生成"
      ],
      workflow: [
        "使用本地启发式规则生成任务模型初稿",
        firstAction,
        "审查时间线证据并修正关键动作",
        "确认任务模型后进入技能包生成"
      ],
      ignoredActions: ["录制过程中的短暂停顿"],
      evidence: input.traceEvents.map((event) => event.id),
      confidence: 0.55
    } satisfies TaskModel;
  }
};

function contextInputLabels(input: Parameters<TaskUnderstandingProvider["understandTask"]>[0]) {
  const labels: string[] = [];
  if (input.contextEvents.length > 0) {
    labels.push("已授权上下文事件");
  }
  if (input.ocrText.length > 0) {
    labels.push("OCR 文本");
  }
  return labels;
}
