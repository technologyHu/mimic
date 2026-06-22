type SaveVideoDialogProps = {
  fileName: string;
  recordingPath: string;
  onFileNameChange: (value: string) => void;
  onSave: () => void;
  onDiscard: () => void;
};

export function SaveVideoDialog({
  fileName,
  recordingPath,
  onFileNameChange,
  onSave,
  onDiscard
}: SaveVideoDialogProps) {
  return (
    <section className="action-confirmation-panel" role="dialog" aria-label="保存录制视频">
      <header>
        <p className="eyebrow">录制已结束</p>
        <h2>保存录制视频</h2>
      </header>
      <p>
        录屏文件已经写入受管会话目录。保存后会进入视频库，后续可从“开始分析”中选择它。
      </p>
      <label className="field-stack" htmlFor="recording-video-name">
        <span>视频文件名</span>
        <input
          id="recording-video-name"
          type="text"
          value={fileName}
          onChange={(event) => onFileNameChange(event.target.value)}
        />
      </label>
      <p className="artifact-path">{recordingPath}</p>
      <div className="confirmation-actions">
        <button className="primary-action" type="button" onClick={onSave}>
          保存视频
        </button>
        <button type="button" onClick={onDiscard}>
          不保存并删除
        </button>
      </div>
    </section>
  );
}
