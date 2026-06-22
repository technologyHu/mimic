import { useRef, type ChangeEvent } from "react";
import type {
  CaptureTarget,
  RecordingSession,
  VideoSource
} from "../core/artifacts";

type RecordingWorkspaceCallbacks = {
  onStartRecording: () => void;
  onPauseRecording: () => void;
  onResumeRecording: () => void;
  onStopRecording: () => void;
  onStartAnalysis: () => void;
  onUploadVideo: (file?: File) => void;
  onGoalDescriptionChange: (value: string) => void;
  onFileEventDirectoryChange: (value: string) => void;
  onTerminalSummaryChange: (value: string) => void;
  onSelectCaptureTarget: () => void;
  onChooseCaptureTarget: (target: CaptureTarget) => void;
};

export type RecordingWorkspaceProps = {
  session: RecordingSession;
  goalDescription: string;
  fileEventDirectory: string;
  terminalSummary: string;
  captureTarget: CaptureTarget | null;
  captureTargets: CaptureTarget[];
  captureTargetMessage: string | null;
  recordingCommandPending: "starting" | "stopping" | null;
  videoSource: VideoSource | null;
  canStartAnalysis: boolean;
  callbacks: RecordingWorkspaceCallbacks;
};

export function RecordingWorkspace({
  session,
  goalDescription,
  fileEventDirectory,
  terminalSummary,
  captureTarget,
  captureTargets,
  captureTargetMessage,
  recordingCommandPending,
  videoSource,
  canStartAnalysis: canStartAnalysisFromLibrary,
  callbacks
}: RecordingWorkspaceProps) {
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const isRecording = session.status === "recording";
  const isPaused =
    session.status === "idle" && session.startedAt !== null && session.endedAt === null;
  const isAnalyzing = session.status === "analyzing";
  const isCaptured = session.status === "captured";
  const isFreshIdle = session.status === "idle" && session.startedAt === null;
  const isCommandPending = recordingCommandPending !== null;
  const canStopRecording = isRecording && !isCommandPending;
  const canStartAnalysis = canStartAnalysisFromLibrary && !isCommandPending;
  const canUpload = !isRecording && !isAnalyzing && !isCommandPending;
  const canStart = isFreshIdle && !isCommandPending;
  const statusLabel = getStatusLabel(session, videoSource, recordingCommandPending);
  const videoFileName = getVideoFileName(videoSource);

  function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (file && canUpload) {
      callbacks.onUploadVideo(file);
    }

    event.target.value = "";
  }

  return (
    <section className="recording-workspace" aria-labelledby="recording-title">
      <div className="workspace-header">
        <div>
          <h1 id="recording-title">录制会话</h1>
          <p>手动录制桌面演示，或导入已有视频进入同一分析流程。</p>
        </div>
        <div className="workspace-status" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>状态：{statusLabel}</span>
        </div>
      </div>

      <div className="workspace-toolbar" aria-label="录制操作">
        <button
          className="primary-action"
          type="button"
          disabled={!canStart}
          onClick={callbacks.onStartRecording}
        >
          {recordingCommandPending === "starting" ? "启动中" : "开始录屏"}
        </button>
        <button
          type="button"
          disabled={!isRecording || isCommandPending}
          onClick={callbacks.onPauseRecording}
        >
          暂停
        </button>
        <button
          type="button"
          disabled={!isPaused || isCommandPending}
          onClick={callbacks.onResumeRecording}
        >
          恢复
        </button>
        <button
          type="button"
          disabled={!canStopRecording}
          onClick={callbacks.onStopRecording}
        >
          结束录制
        </button>
        <button
          type="button"
          disabled={!canStartAnalysis}
          onClick={callbacks.onStartAnalysis}
        >
          开始分析
        </button>
        <button
          className="upload-control"
          type="button"
          disabled={!canUpload}
          onClick={() => callbacks.onUploadVideo()}
        >
          上传视频
        </button>
        <input
          ref={uploadInputRef}
          id="video-upload"
          className="visually-hidden"
          type="file"
          accept="video/*"
          aria-label="上传视频"
          disabled={!canUpload}
          onChange={handleUpload}
        />
      </div>

      <div className="workspace-grid">
        <section className="preview-panel" aria-label="视频来源和状态预览">
          <div className="preview-frame">
            <p className="preview-state">{statusLabel}</p>
            {videoFileName ? <p className="file-name">{videoFileName}</p> : null}
          </div>
        </section>

        <aside className="session-panel" aria-label="会话设置">
          <button
            className="summary-row"
            type="button"
            onClick={callbacks.onSelectCaptureTarget}
          >
            <span>录制目标</span>
            <strong>{formatCaptureTarget(captureTarget)}</strong>
          </button>
          {captureTargetMessage ? (
            <p className="target-message" role="status">
              {captureTargetMessage}
            </p>
          ) : null}
          {captureTargets.length > 0 ? (
            <div className="target-list" aria-label="录制目标候选">
              {captureTargets.map((target) => (
                <button
                  key={createCaptureTargetKey(target)}
                  type="button"
                  onClick={() => callbacks.onChooseCaptureTarget(target)}
                >
                  {formatCaptureTarget(target)}
                </button>
              ))}
            </div>
          ) : null}
          <label className="goal-field" htmlFor="goal-description">
            <span>任务目标描述</span>
            <textarea
              id="goal-description"
              value={goalDescription}
              rows={7}
              onChange={(event) =>
                callbacks.onGoalDescriptionChange(event.target.value)
              }
            />
          </label>
          <label className="goal-field" htmlFor="file-event-directory">
            <span>文件事件授权目录</span>
            <input
              id="file-event-directory"
              type="text"
              value={fileEventDirectory}
              placeholder="/Users/you/project"
              disabled={!isFreshIdle}
              onChange={(event) =>
                callbacks.onFileEventDirectoryChange(event.target.value)
              }
            />
          </label>
          <label className="goal-field" htmlFor="terminal-summary">
            <span>终端摘要</span>
            <textarea
              id="terminal-summary"
              value={terminalSummary}
              rows={4}
              placeholder="仅粘贴你愿意让 Mimic 使用的命令摘要"
              disabled={!isFreshIdle && !isRecording && !isPaused}
              onChange={(event) =>
                callbacks.onTerminalSummaryChange(event.target.value)
              }
            />
          </label>
          {session.goalDescription ? (
            <p className="analysis-goal">分析目标：{session.goalDescription}</p>
          ) : null}
        </aside>
      </div>
    </section>
  );
}

function createCaptureTargetKey(target: CaptureTarget): string {
  return [
    target.kind,
    target.displayId ?? "",
    target.windowId ?? "",
    target.appBundleId ?? "",
    target.title ?? ""
  ].join(":");
}

function getStatusLabel(
  session: RecordingSession,
  videoSource: VideoSource | null,
  recordingCommandPending: "starting" | "stopping" | null
): string {
  if (recordingCommandPending === "starting") {
    return "正在启动录屏";
  }

  if (recordingCommandPending === "stopping") {
    return "正在结束录制";
  }

  if (session.status === "recording") {
    return "录制中";
  }

  if (session.status === "analyzing") {
    return "分析中";
  }

  if (session.status === "captured") {
    return "待分析";
  }

  if (session.status === "failed") {
    return "失败";
  }

  if (session.status === "idle" && session.startedAt && !session.endedAt) {
    return "已暂停";
  }

  if (videoSource?.kind === "upload") {
    return "已导入视频";
  }

  if (videoSource?.kind === "recording") {
    return "视频已保存";
  }

  return "准备录制";
}

function formatCaptureTarget(captureTarget: CaptureTarget | null): string {
  if (!captureTarget) {
    return "整个屏幕";
  }

  return captureTarget.title ?? (captureTarget.kind === "window" ? "窗口" : "屏幕");
}

function getVideoFileName(videoSource: VideoSource | null): string | null {
  if (!videoSource) {
    return null;
  }

  const path =
    videoSource.kind === "upload"
      ? videoSource.originalPath
      : videoSource.recordingPath;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}
