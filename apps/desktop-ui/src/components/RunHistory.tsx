import type { RecordingSession } from "../core/artifacts";
import type { HistorySessionSummary } from "../core/historyStore";

type RunHistoryProps = {
  sessions: (RecordingSession | HistorySessionSummary)[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onOpenSession?: (session: RecordingSession) => void;
  onDeleteSession?: (session: RecordingSession) => void;
  onLoadMore?: () => void;
};

export function RunHistory({
  sessions,
  hasMore = false,
  isLoadingMore = false,
  onOpenSession,
  onDeleteSession,
  onLoadMore
}: RunHistoryProps) {
  return (
    <section className="workspace-view" aria-labelledby="history-title">
      <div className="workspace-header">
        <div>
          <h1 id="history-title">运行历史</h1>
          <p>回看录制会话、目标描述和主要产物入口。</p>
        </div>
      </div>

      <div className="history-list">
        {sessions.map((entry) => {
          const summary = normalizeEntry(entry);
          const session = summary.session;

          return (
          <article className="history-row" key={session.id}>
            <div>
              <h2>{session.id}</h2>
              <p>状态：{session.status}</p>
            </div>
            <p className="history-goal">
              {session.goalDescription || "未填写目标"}
            </p>
            <dl className="history-artifacts">
              <div>
                <dt>主要产物入口</dt>
                <dd>
                  {summary.artifacts.skillPackage.exists
                    ? `技能包：${summary.artifacts.skillPackage.name ?? "未命名技能包"}`
                    : "尚未生成技能包"}
                </dd>
              </div>
              <div>
                <dt>产物摘要</dt>
                <dd>
                  {summary.primaryArtifactLabels.length > 0
                    ? summary.primaryArtifactLabels.join("、")
                    : "暂无主要产物"}
                </dd>
              </div>
              <div>
                <dt>视频路径</dt>
                <dd>视频路径：{session.artifacts.videoPath ?? "未生成"}</dd>
              </div>
            </dl>
            <div className="history-actions">
              <button
                type="button"
                onClick={() => onOpenSession?.(session)}
                disabled={!onOpenSession}
              >
                打开 {session.id}
              </button>
              <button
                type="button"
                className="danger-action"
                onClick={() => onDeleteSession?.(session)}
                disabled={!onDeleteSession}
              >
                删除会话
              </button>
            </div>
          </article>
          );
        })}
      </div>
      {hasMore ? (
        <div className="history-actions">
          <button type="button" onClick={onLoadMore} disabled={isLoadingMore}>
            {isLoadingMore ? "加载中..." : "加载更多"}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function normalizeEntry(entry: RecordingSession | HistorySessionSummary): HistorySessionSummary {
  if ("session" in entry) {
    return entry;
  }

  return {
    session: entry,
    artifacts: {
      trace: Boolean(entry.artifacts.tracePath),
      taskModel: Boolean(entry.artifacts.taskModelPath),
      capabilityPlan: Boolean(entry.artifacts.capabilityPlanPath),
      generationReport: Boolean(entry.artifacts.generationReportPath),
      skillPackage: {
        exists: Boolean(entry.artifacts.skillPackagePath),
        name: inferNameFromPath(entry.artifacts.skillPackagePath),
        path: entry.artifacts.skillPackagePath
      },
      verification: Boolean(entry.artifacts.verificationPath)
    },
    primaryArtifactLabels: [
      entry.artifacts.tracePath ? "时间线" : null,
      entry.artifacts.taskModelPath ? "任务模型" : null,
      entry.artifacts.capabilityPlanPath ? "能力计划" : null,
      entry.artifacts.skillPackagePath ? "技能包" : null,
      entry.artifacts.verificationPath ? "验证报告" : null
    ].filter((label): label is string => Boolean(label))
  };
}

function inferNameFromPath(path: string | null): string | null {
  if (!path) {
    return null;
  }
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : null;
}
