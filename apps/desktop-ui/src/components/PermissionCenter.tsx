import type { CollectorKey, RecordingSession } from "../core/artifacts";
import {
  COLLECTOR_PERMISSION_KEYS,
  type PermissionKey,
  type PermissionStates
} from "../core/sessionStore";

type PermissionCenterProps = {
  session: RecordingSession;
  permissions: PermissionStates;
  permissionRefreshError?: string | null;
  permissionRefreshPending?: boolean;
  onCollectorEnabledChange: (collector: CollectorKey, enabled: boolean) => void;
  onPermissionRefresh: () => void;
};

const COLLECTOR_COPY: Record<
  CollectorKey,
  {
    name: string;
    description: string;
    accessScope: string;
    usage: string;
    dataLeavesDevice: boolean;
    degradation: string;
  }
> = {
  screen: {
    name: "屏幕录制",
    description: "录制桌面演示视频，是生成技能包的基础输入。",
    accessScope: "用户选择的显示器或窗口视频。",
    usage: "生成时间线、关键帧和任务模型。",
    dataLeavesDevice: false,
    degradation: "未授权时不能录屏，可上传已有演示视频继续。"
  },
  accessibility: {
    name: "辅助功能",
    description: "读取可访问性结构，帮助理解按钮、菜单和文本控件。",
    accessScope: "前台应用、窗口、焦点控件和控件树摘要。",
    usage: "解释点击、菜单选择和文本输入位置。",
    dataLeavesDevice: false,
    degradation: "未授权时跳过控件元数据，使用视频和 OCR 分析。"
  },
  "window-title": {
    name: "窗口标题",
    description: "记录应用和窗口切换，便于定位关键步骤。",
    accessScope: "前台应用名称和窗口标题摘要。",
    usage: "定位关键步骤发生在哪个应用窗口。",
    dataLeavesDevice: false,
    degradation: "不可用时仅依赖视频画面和用户备注定位步骤。"
  },
  "browser-url": {
    name: "浏览器 URL",
    description: "记录浏览器页面地址，帮助生成可追溯引用。",
    accessScope: "支持浏览器当前标签 URL 和标题摘要。",
    usage: "为网页任务保留来源引用和页面上下文。",
    dataLeavesDevice: false,
    degradation: "未授权时不采集 URL，用户可在审查时手动补链接。"
  },
  "file-event": {
    name: "文件事件",
    description: "记录授权目录内文件变化，用于还原输入输出。",
    accessScope: "用户明确授权目录内的文件变化摘要。",
    usage: "识别输入文件、输出文件和中间产物。",
    dataLeavesDevice: false,
    degradation: "未选择目录时跳过文件事件，分析流程继续。"
  },
  clipboard: {
    name: "剪贴板",
    description: "记录剪贴板变化，可能包含敏感内容，默认关闭。",
    accessScope: "用户启用后的剪贴板变化摘要。",
    usage: "识别复制粘贴的输入、命令片段或输出摘要。",
    dataLeavesDevice: false,
    degradation: "关闭时不读取剪贴板，使用视频和 OCR 继续。"
  },
  terminal: {
    name: "终端历史",
    description: "记录命令摘要，帮助发现可复用 CLI 能力。",
    accessScope: "用户显式授权的命令摘要或导入记录。",
    usage: "发现可复用 CLI 能力和验证命令。",
    dataLeavesDevice: false,
    degradation: "未授权时不读取 shell 历史，由能力计划要求用户确认。"
  }
};

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  screenRecording: "屏幕录制",
  accessibility: "辅助功能",
  browserUrl: "浏览器 URL",
  fileEvents: "文件事件",
  clipboard: "剪贴板",
  terminal: "终端历史"
};

export function PermissionCenter({
  session,
  permissions,
  permissionRefreshError,
  permissionRefreshPending = false,
  onCollectorEnabledChange,
  onPermissionRefresh
}: PermissionCenterProps) {
  return (
    <section className="workspace-view" aria-labelledby="permissions-title">
      <div className="workspace-header">
        <div>
          <h1 id="permissions-title">设置</h1>
          <p>开启采集不等于系统授权</p>
          <p>系统权限和采集开关分开处理；Mimic 不会静默提升权限。</p>
          <span id="permission-status-summary-label" className="visually-hidden">
            权限状态摘要
          </span>
          {permissionRefreshError ? (
            <p role="status" aria-labelledby="permission-status-summary-label">
              {permissionRefreshError}。当前按未知权限降级继续；录制、上传和分析流程不会因权限查询失败而崩溃。
            </p>
          ) : (
            <p role="status" aria-labelledby="permission-status-summary-label">
              权限状态已从原生命令同步；未授权采集器会显示降级路径。
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onPermissionRefresh}
          disabled={permissionRefreshPending}
        >
          {permissionRefreshPending ? "刷新中" : "刷新权限状态"}
        </button>
      </div>

      <div className="settings-grid">
        <section className="tool-panel" aria-labelledby="collectors-title">
          <h2 id="collectors-title">上下文采集器</h2>
          <div className="collector-list">
            {Object.entries(session.collectors).map(([collector, state]) => {
              const key = collector as CollectorKey;
              const copy = COLLECTOR_COPY[key];
              const permissionKey = COLLECTOR_PERMISSION_KEYS[key];
              const permissionState = permissionKey ? permissions[permissionKey] : null;

              return (
                <article className="collector-row" key={key}>
                  <label className="collector-toggle">
                    <input
                      type="checkbox"
                      checked={state.enabled}
                      onChange={(event) =>
                        onCollectorEnabledChange(key, event.target.checked)
                      }
                    />
                    <span>{copy.name}</span>
                  </label>
                  <p>{copy.description}</p>
                  <div className="collector-state">
                    <span>{state.enabled ? "enabled：开启" : "enabled：关闭"}</span>
                    <span>
                      {state.authorized ? "authorized：已授权" : "authorized：未授权"}
                    </span>
                    <span>
                      系统权限：
                      {formatCollectorPermissionStatus(key, permissionState)}
                    </span>
                  </div>
                  <dl className="collector-details">
                    <div>
                      <dt>访问范围</dt>
                      <dd>{permissionState?.accessScope ?? copy.accessScope}</dd>
                    </div>
                    <div>
                      <dt>用途</dt>
                      <dd>{permissionState?.usage ?? copy.usage}</dd>
                    </div>
                    <div>
                      <dt>数据离开本机</dt>
                      <dd>
                        {permissionState?.dataLeavesDevice ?? copy.dataLeavesDevice
                          ? "可能离开本机，取决于模型上传设置"
                          : "不会因采集器本身离开本机"}
                      </dd>
                    </div>
                    <div>
                      <dt>拒绝后的降级路径</dt>
                      <dd>{permissionState?.degradation ?? copy.degradation}</dd>
                    </div>
                  </dl>
                  <p className="collector-live" aria-live="polite">
                    {copy.name}采集{state.enabled ? "已开启" : "已关闭"}
                  </p>
                </article>
              );
            })}
          </div>
        </section>

        <section className="tool-panel" aria-labelledby="permission-status-title">
          <h2 id="permission-status-title">macOS 权限状态</h2>
          <p>
            Screen Recording 和 Accessibility 需要在系统设置 &gt; 隐私与安全性中授权；
            浏览器 URL、文件事件、剪贴板和终端历史使用 Mimic 开关或显式导入，不会静默读取。
          </p>
          <dl className="permission-list">
            {Object.entries(permissions).map(([permission, state]) => {
              const key = permission as PermissionKey;

              return (
                <div className="permission-row" key={key}>
                  <dt>{PERMISSION_LABELS[key]}</dt>
                  <dd>
                    <span>
                      {PERMISSION_LABELS[key]}：{formatPermissionListStatus(key, state.status)}
                    </span>
                    {state.reason ? <span>，{state.reason}</span> : null}
                    {state.degradation ? <span> 降级：{state.degradation}</span> : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      </div>
    </section>
  );
}

function formatPermissionStatus(status: PermissionStates[PermissionKey]["status"]) {
  switch (status) {
    case "granted":
      return "已授权";
    case "pending":
      return "待确认";
    case "denied":
      return "已拒绝";
    case "restricted":
      return "受限";
    case "unknown":
      return "未知";
  }
}

function formatPermissionListStatus(
  permission: PermissionKey,
  status: PermissionStates[PermissionKey]["status"]
) {
  if (permission === "clipboard") {
    return "无需系统授权，受 Mimic 开关控制";
  }

  return formatPermissionStatus(status);
}

function formatCollectorPermissionStatus(
  collector: CollectorKey,
  permissionState: PermissionStates[PermissionKey] | null
) {
  if (collector === "clipboard") {
    return "无需系统授权，受 Mimic 开关控制";
  }

  return permissionState
    ? formatPermissionStatus(permissionState.status)
    : "不需要单独授权";
}
