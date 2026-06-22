import type { TaskModel } from "../core/artifacts";

export type TaskModelSummaryProps = {
  task: TaskModel;
  lowConfidenceThreshold?: number;
  onTaskChange: (task: TaskModel) => void;
};

export function TaskModelSummary({
  task,
  lowConfidenceThreshold = 0.6,
  onTaskChange
}: TaskModelSummaryProps) {
  const confidencePercent = Math.round(task.confidence * 100);
  const isLowConfidence = task.confidence < lowConfidenceThreshold;

  return (
    <section className="analysis-section task-summary" aria-label="任务模型摘要">
      <div className="summary-metrics">
        <p>任务目标：{task.goal}</p>
        <p>置信度：{confidencePercent}%</p>
        <p>Prompt：task-understanding-v1</p>
      </div>

      {isLowConfidence ? (
        <p className="risk-callout" role="status">
          置信度较低，请补充目标描述或标记关键片段
        </p>
      ) : null}

      <div className="task-field-grid">
        <EditableStringList
          title="输入"
          labelPrefix="修正输入"
          values={task.inputs}
          onChange={(inputs) => onTaskChange({ ...task, inputs })}
        />
        <EditableStringList
          title="输出"
          labelPrefix="修正输出"
          values={task.outputs}
          onChange={(outputs) => onTaskChange({ ...task, outputs })}
        />
        <EditableStringList
          title="前置条件"
          labelPrefix="修正前置条件"
          values={task.preconditions}
          onChange={(preconditions) => onTaskChange({ ...task, preconditions })}
        />
        <EditableStringList
          title="可忽略动作"
          labelPrefix="修正可忽略动作"
          values={task.ignoredActions}
          onChange={(ignoredActions) => onTaskChange({ ...task, ignoredActions })}
        />
      </div>

      <div className="review-edit-grid">
        <label htmlFor="review-goal">
          <span>修正任务目标</span>
          <textarea
            id="review-goal"
            rows={3}
            value={task.goal}
            onChange={(event) =>
              onTaskChange({
                ...task,
                goal: event.target.value
              })
            }
          />
        </label>

        <div className="key-actions-editor">
          <h3>关键动作</h3>
          {task.keyActions.map((action, index) => (
            <label key={`key-action-${index}`} htmlFor={`key-action-${index}`}>
              <span>修正关键动作 {index + 1}</span>
              <input
                id={`key-action-${index}`}
                value={action}
                onChange={(event) =>
                  onTaskChange({
                    ...task,
                    keyActions: task.keyActions.map((currentAction, actionIndex) =>
                      actionIndex === index ? event.target.value : currentAction
                    )
                  })
                }
              />
            </label>
          ))}
        </div>
      </div>

      {task.workflow && task.workflow.length > 0 ? (
        <div>
          <h3>工作流</h3>
          <ol className="compact-list">
            {task.workflow.map((step, index) => (
              <li key={`workflow-${index}`}>{formatWorkflowStep(step)}</li>
            ))}
          </ol>
        </div>
      ) : null}

      {task.evidence.length > 0 ? (
        <div>
          <h3>模型证据</h3>
          <ul className="compact-list">
            {task.evidence.map((evidence) => (
              <li key={evidence}>{evidence}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function formatWorkflowStep(step: NonNullable<TaskModel["workflow"]>[number]): string {
  if (typeof step === "string") {
    return step;
  }
  return step.title || step.intent || step.stepId || "未命名工作流步骤";
}

type EditableStringListProps = {
  title: string;
  labelPrefix: string;
  values: string[];
  onChange: (values: string[]) => void;
};

function EditableStringList({
  title,
  labelPrefix,
  values,
  onChange
}: EditableStringListProps) {
  const editableValues = values.length > 0 ? values : [""];

  return (
    <div className="task-field-list">
      <h3>{title}</h3>
      {editableValues.map((value, index) => (
        <label key={`${title}-${index}`} htmlFor={`${title}-${index}`}>
          <span>{labelPrefix} {index + 1}</span>
          <input
            id={`${title}-${index}`}
            value={value}
            onChange={(event) =>
              onChange(updateEditableValues(editableValues, index, event.target.value))
            }
          />
        </label>
      ))}
    </div>
  );
}

function updateEditableValues(
  values: string[],
  index: number,
  nextValue: string
): string[] {
  return values
    .map((currentValue, valueIndex) =>
      valueIndex === index ? nextValue : currentValue
    )
    .filter((value) => value.trim().length > 0);
}
