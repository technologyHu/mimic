import type { ManagedVideoAsset } from "../core/videoAssets";

type VideoAnalysisPickerDialogProps = {
  videos: ManagedVideoAsset[];
  selectedVideoId: string | null;
  onSelectVideo: (videoId: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
};

export function VideoAnalysisPickerDialog({
  videos,
  selectedVideoId,
  onSelectVideo,
  onConfirm,
  onCancel
}: VideoAnalysisPickerDialogProps) {
  return (
    <section className="action-confirmation-panel" role="dialog" aria-label="选择分析视频">
      <header>
        <p className="eyebrow">开始分析</p>
        <h2>选择分析视频</h2>
      </header>
      <div className="video-picker-list" role="radiogroup" aria-label="可分析视频">
        {videos.map((video) => (
          <label className="video-picker-option" key={video.id}>
            <input
              type="radio"
              name="analysis-video"
              checked={video.id === selectedVideoId}
              onChange={() => onSelectVideo(video.id)}
            />
            <span>
              <strong>{video.displayName}</strong>
              <small>{video.sourceKind === "recording" ? "录制" : "上传"}</small>
            </span>
          </label>
        ))}
      </div>
      <div className="confirmation-actions">
        <button
          className="primary-action"
          type="button"
          disabled={!selectedVideoId}
          onClick={onConfirm}
        >
          确认分析
        </button>
        <button type="button" onClick={onCancel}>
          取消
        </button>
      </div>
    </section>
  );
}
