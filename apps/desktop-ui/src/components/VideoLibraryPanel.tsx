import type { ManagedVideoAsset } from "../core/videoAssets";

type VideoLibraryPanelProps = {
  videos: ManagedVideoAsset[];
  onDeleteVideo: (videoId: string) => void;
};

export function VideoLibraryPanel({ videos, onDeleteVideo }: VideoLibraryPanelProps) {
  return (
    <section className="tool-panel video-library-panel" role="region" aria-label="视频库">
      <div className="panel-heading-row">
        <div>
          <p className="eyebrow">视频库</p>
          <h2>已保存视频</h2>
        </div>
        <span>{videos.length} 个</span>
      </div>
      {videos.length === 0 ? (
        <p className="empty-state">录制或上传视频后会出现在这里。</p>
      ) : (
        <div className="video-library-list">
          {videos.map((video) => (
            <article className="video-library-item" key={video.id}>
              <div>
                <strong>{video.displayName}</strong>
                <p>
                  <span>{video.sourceKind === "recording" ? "录制" : "上传"}</span>
                  <span>{video.createdAt}</span>
                </p>
                <small>{video.videoPath}</small>
              </div>
              <button
                type="button"
                aria-label={`删除 ${video.displayName}`}
                onClick={() => onDeleteVideo(video.id)}
              >
                删除
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
