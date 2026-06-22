export type PipelineProgressStatus = "pending" | "running" | "done" | "failed";

export type PipelineProgressArtifact = {
  label: string;
  value: string;
};

export type PipelineProgressStep = {
  id: string;
  label: string;
  status: PipelineProgressStatus;
  detail?: string;
  artifacts?: PipelineProgressArtifact[];
};

export type PipelineProgressPanelProps = {
  title: string;
  emptyMessage?: string;
  steps: PipelineProgressStep[];
};

const STATUS_LABELS: Record<PipelineProgressStatus, string> = {
  pending: "待执行",
  running: "进行中",
  done: "已完成",
  failed: "失败"
};

export function PipelineProgressPanel({
  title,
  emptyMessage = "暂无进展。",
  steps
}: PipelineProgressPanelProps) {
  return (
    <section className="tool-panel pipeline-progress" aria-label={title} aria-live="polite">
      <h2>{title}</h2>
      {steps.length === 0 ? (
        <p>{emptyMessage}</p>
      ) : (
        <ol className="pipeline-progress-list">
          {steps.map((step) => (
            <li key={step.id} className={`pipeline-step ${step.status}`}>
              <div className="pipeline-step-header">
                <strong>{step.label}</strong>
                <span>{STATUS_LABELS[step.status]}</span>
              </div>
              {step.detail ? <p>{step.detail}</p> : null}
              {step.artifacts && step.artifacts.length > 0 ? (
                <div className="pipeline-artifacts">
                  <h3>中间结果</h3>
                  <dl>
                    {step.artifacts.map((artifact) => (
                      <div key={`${step.id}-${artifact.label}`}>
                        <dt>{artifact.label}</dt>
                        <dd>{artifact.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
