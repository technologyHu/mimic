import type { ContextEvent, RecordingSession, VideoSource } from "./artifacts";

export type ManagedVideoAsset = {
  id: string;
  sessionId: string;
  displayName: string;
  sourceKind: VideoSource["kind"];
  videoSource: VideoSource;
  videoPath: string;
  createdAt: string;
  status: "available" | "analyzed";
  sessionSnapshot: RecordingSession;
  contextEvents: ContextEvent[];
};

export function createManagedVideoAsset(input: {
  session: RecordingSession;
  displayName: string;
  videoSource: VideoSource;
  videoPath: string;
  createdAt: string;
  contextEvents?: ContextEvent[];
}): ManagedVideoAsset {
  const sessionSnapshot: RecordingSession = {
    ...input.session,
    status: "captured",
    startedAt: input.session.startedAt ?? input.createdAt,
    endedAt: input.session.endedAt ?? input.createdAt,
    updatedAt: input.createdAt,
    videoSource: { ...input.videoSource },
    artifacts: {
      ...input.session.artifacts,
      videoPath: input.videoPath
    },
    errorMessage: null
  };

  return {
    id: `${input.session.id}:${input.videoPath}`,
    sessionId: input.session.id,
    displayName: normalizeVideoDisplayName(input.displayName, input.videoPath),
    sourceKind: input.videoSource.kind,
    videoSource: { ...input.videoSource },
    videoPath: input.videoPath,
    createdAt: input.createdAt,
    status: "available",
    sessionSnapshot,
    contextEvents: (input.contextEvents ?? []).map((event) => ({
      ...event,
      payload: { ...event.payload }
    }))
  };
}

export function getPathFileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "视频文件.mov";
}

export function normalizeVideoDisplayName(name: string, fallbackPath: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : getPathFileName(fallbackPath);
}
