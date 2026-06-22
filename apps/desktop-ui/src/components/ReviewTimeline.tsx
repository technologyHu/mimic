import type { TraceEvent } from "../core/artifacts";

export type ReviewTimelineProps = {
  traceEvents: TraceEvent[];
};

export function ReviewTimeline({ traceEvents }: ReviewTimelineProps) {
  if (traceEvents.length === 0) {
    return (
      <section className="analysis-section" aria-label="分析时间线">
        <h3>时间线</h3>
        <p className="muted-text">暂无可审查的时间线事件。</p>
      </section>
    );
  }

  return (
    <section className="analysis-section">
      <h3>时间线</h3>
      <ol className="review-timeline" aria-label="分析时间线">
        {traceEvents.map((event) => (
          <li key={event.id}>
            <div className="timeline-main">
              <span className="timeline-time">{formatTimestamp(event.timestampMs)}</span>
              <span>{event.summary}</span>
            </div>
            {event.evidence.length > 0 ? (
              <ul className="evidence-list" aria-label={`${event.summary} 证据`}>
                {event.evidence.map((evidence, index) => (
                  <li key={`${event.id}-evidence-${index}`}>
                    证据：{evidence.summary}
                    {evidence.framePath ? (
                      <span className="evidence-path">关键帧：{evidence.framePath}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function formatTimestamp(timestampMs: number): string {
  const seconds = Math.floor(timestampMs / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
}
