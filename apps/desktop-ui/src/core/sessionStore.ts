import {
  createEmptySession,
  type CaptureTarget,
  type CollectorKey,
  type ContextEvent,
  type ModelConfig,
  type RecordingSession,
  type SessionStatus
} from "./artifacts";

export type CapturePipelineStatus =
  | "idle"
  | "running"
  | "degraded"
  | "stopped"
  | "failed";

export type CapturePipelineState = {
  status: CapturePipelineStatus;
  errorMessage: string | null;
};

export type PermissionKey =
  | "screenRecording"
  | "accessibility"
  | "browserUrl"
  | "fileEvents"
  | "clipboard"
  | "terminal";

export type PermissionStatus =
  | "unknown"
  | "pending"
  | "granted"
  | "denied"
  | "restricted";

export type PermissionState = {
  status: PermissionStatus;
  checkedAt: string | null;
  reason: string | null;
  accessScope?: string | null;
  usage?: string | null;
  dataLeavesDevice?: boolean;
  degradation?: string | null;
};

export type PermissionStates = Record<PermissionKey, PermissionState>;

export type SessionState = {
  currentSession: RecordingSession;
  modelConfig: ModelConfig | null;
  captureTarget: CaptureTarget | null;
  contextEvents: ContextEvent[];
  capturePipeline: CapturePipelineState;
  permissions: PermissionStates;
};

export type CreateInitialSessionStateInput = {
  currentSession?: RecordingSession;
  sessionId?: string;
  createdAt?: string;
  modelConfig?: ModelConfig | null;
  captureTarget?: CaptureTarget | null;
  contextEvents?: ContextEvent[];
  capturePipeline?: CapturePipelineState;
  permissions?: Partial<PermissionStates>;
};

export type SessionAction =
  | {
      type: "startRecording";
      now: string;
      captureTarget?: CaptureTarget | null;
    }
  | { type: "pauseRecording"; now: string }
  | { type: "resumeRecording"; now: string }
  | {
      type: "stopRecording";
      now: string;
      recordingPath: string;
      goalDescription: string;
    }
  | {
      type: "importVideo";
      now: string;
      originalPath: string;
      importedPath: string;
      goalDescription: string;
    }
  | { type: "startAnalysis"; now: string }
  | {
      type: "startAnalysisForSession";
      session: RecordingSession;
      contextEvents: ContextEvent[];
      now: string;
    }
  | {
      type: "setCollectorEnabled";
      collector: CollectorKey;
      enabled: boolean;
      now?: string;
    }
  | {
      type: "setCollectorAuthorized";
      collector: CollectorKey;
      authorized: boolean;
      now?: string;
    }
  | {
      type: "setCaptureTarget";
      captureTarget: CaptureTarget | null;
      now?: string;
    }
  | { type: "setModelConfig"; modelConfig: ModelConfig | null }
  | {
      type: "setCapturePipelineState";
      pipeline: CapturePipelineState;
    }
  | {
      type: "setPermissionState";
      permission: PermissionKey;
      state: PermissionState;
    }
  | {
      type: "appendContextEvent";
      event: ContextEvent;
      contextEventsPath?: string | null;
    }
  | { type: "setStatus"; status: SessionStatus; now: string }
  | {
      type: "resetSessionForRetry";
      sessionId: string;
      now: string;
      goalDescription: string;
    }
  | { type: "failSession"; errorMessage: string; now: string };

export const idleCapturePipelineState: CapturePipelineState = {
  status: "idle",
  errorMessage: null
};

export const PERMISSION_KEYS = [
  "screenRecording",
  "accessibility",
  "browserUrl",
  "fileEvents",
  "clipboard",
  "terminal"
] as const satisfies readonly PermissionKey[];

export const COLLECTOR_PERMISSION_KEYS: Partial<Record<CollectorKey, PermissionKey>> = {
  screen: "screenRecording",
  accessibility: "accessibility",
  "browser-url": "browserUrl",
  "file-event": "fileEvents",
  clipboard: "clipboard",
  terminal: "terminal"
};

export function createInitialSessionState(
  input: CreateInitialSessionStateInput = {}
): SessionState {
  const currentSession = input.currentSession ?? createSessionFromInput(input);
  const captureTarget = input.captureTarget ?? currentSession.target;

  return {
    currentSession: cloneSession(currentSession),
    modelConfig: cloneModelConfig(input.modelConfig ?? null),
    captureTarget: cloneCaptureTarget(captureTarget),
    contextEvents: (input.contextEvents ?? []).map(cloneContextEvent),
    capturePipeline: cloneCapturePipeline(
      input.capturePipeline ?? idleCapturePipelineState
    ),
    permissions: createDefaultPermissions(input.permissions)
  };
}

export function sessionReducer(
  state: SessionState,
  action: SessionAction
): SessionState {
  switch (action.type) {
    case "startRecording": {
      if (state.currentSession.status !== "idle") {
        return state;
      }

      const captureTarget =
        action.captureTarget === undefined
          ? state.captureTarget
          : action.captureTarget;

      return {
        ...state,
        captureTarget: cloneCaptureTarget(captureTarget),
        currentSession: updateSession(state.currentSession, {
          status: "recording",
          startedAt: state.currentSession.startedAt ?? action.now,
          updatedAt: action.now,
          target: cloneCaptureTarget(captureTarget),
          errorMessage: null
        })
      };
    }

    case "pauseRecording":
      if (state.currentSession.status !== "recording") {
        return state;
      }
      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: "idle",
          updatedAt: action.now
        })
      };

    case "resumeRecording":
      if (
        state.currentSession.status !== "idle" ||
        state.currentSession.startedAt === null ||
        state.currentSession.endedAt !== null
      ) {
        return state;
      }
      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: "recording",
          updatedAt: action.now,
          errorMessage: null
        })
      };

    case "stopRecording":
      if (state.currentSession.status !== "recording") {
        return state;
      }
      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: "captured",
          endedAt: action.now,
          updatedAt: action.now,
          goalDescription: action.goalDescription,
          videoSource: {
            kind: "recording",
            recordingPath: action.recordingPath
          },
          artifacts: {
            ...state.currentSession.artifacts,
            videoPath: action.recordingPath
          },
          errorMessage: null
        })
      };

    case "importVideo":
      if (
        state.currentSession.status !== "idle" ||
        state.currentSession.startedAt !== null ||
        state.currentSession.endedAt !== null
      ) {
        return state;
      }

      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: "captured",
          startedAt: state.currentSession.startedAt ?? action.now,
          endedAt: action.now,
          updatedAt: action.now,
          goalDescription: action.goalDescription,
          videoSource: {
            kind: "upload",
            originalPath: action.originalPath,
            importedPath: action.importedPath,
            importedAt: action.now
          },
          artifacts: {
            ...state.currentSession.artifacts,
            videoPath: action.importedPath
          },
          errorMessage: null
        })
      };

    case "startAnalysis":
      if (state.currentSession.status !== "captured") {
        return state;
      }
      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: "analyzing",
          updatedAt: action.now,
          errorMessage: null
        })
      };

    case "startAnalysisForSession":
      if (action.session.status !== "captured") {
        return state;
      }
      return {
        ...state,
        contextEvents: action.contextEvents.map(cloneContextEvent),
        currentSession: updateSession(action.session, {
          status: "analyzing",
          updatedAt: action.now,
          errorMessage: null
        })
      };

    case "setCollectorEnabled":
      return {
        ...state,
        currentSession: updateCollector(state.currentSession, action.collector, {
          enabled: action.enabled
        }, action.now)
      };

    case "setCollectorAuthorized":
      return {
        ...state,
        currentSession: updateCollector(state.currentSession, action.collector, {
          authorized: action.authorized
        }, action.now)
      };

    case "setCaptureTarget":
      return {
        ...state,
        captureTarget: cloneCaptureTarget(action.captureTarget),
        currentSession: updateSession(state.currentSession, {
          target: cloneCaptureTarget(action.captureTarget),
          updatedAt: action.now ?? state.currentSession.updatedAt
        })
      };

    case "setModelConfig":
      return {
        ...state,
        modelConfig: cloneModelConfig(action.modelConfig),
        currentSession: updateSession(state.currentSession, {
          modelConfigId: action.modelConfig?.id ?? null
        })
      };

    case "setCapturePipelineState":
      return {
        ...state,
        capturePipeline: cloneCapturePipeline(action.pipeline)
      };

    case "setPermissionState":
      return {
        ...state,
        permissions: {
          ...state.permissions,
          [action.permission]: clonePermissionState(action.state)
        }
      };

    case "appendContextEvent":
      if (state.contextEvents.some((event) => event.id === action.event.id)) {
        return state;
      }

      return {
        ...state,
        currentSession:
          action.contextEventsPath === undefined
            ? state.currentSession
            : updateSession(state.currentSession, {
                artifacts: {
                  ...state.currentSession.artifacts,
                  contextEventsPath: action.contextEventsPath
                }
              }),
        contextEvents: [...state.contextEvents, cloneContextEvent(action.event)]
      };

    case "setStatus":
      return {
        ...state,
        currentSession: updateSession(state.currentSession, {
          status: action.status,
          updatedAt: action.now
        })
      };

    case "resetSessionForRetry":
      return {
        ...state,
        contextEvents: [],
        capturePipeline: cloneCapturePipeline(idleCapturePipelineState),
        currentSession: createEmptySession({
          id: action.sessionId,
          createdAt: action.now,
          target: state.captureTarget,
          goalDescription: action.goalDescription,
          collectors: state.currentSession.collectors
        })
      };

    case "failSession":
      return {
        ...state,
        capturePipeline: cloneCapturePipeline({
          status: "failed",
          errorMessage: action.errorMessage
        }),
        currentSession: updateSession(state.currentSession, {
          status: "failed",
          errorMessage: action.errorMessage,
          updatedAt: action.now
        })
      };
  }
}

function createDefaultPermissions(
  overrides: Partial<PermissionStates> = {}
): PermissionStates {
  return PERMISSION_KEYS.reduce((states, key) => {
    states[key] = clonePermissionState(
      overrides[key] ?? {
        status: "unknown",
        checkedAt: null,
        reason: null
      }
    );
    return states;
  }, {} as PermissionStates);
}

function createSessionFromInput(
  input: CreateInitialSessionStateInput
): RecordingSession {
  if (!input.sessionId || !input.createdAt) {
    throw new Error(
      "createInitialSessionState requires currentSession or sessionId and createdAt."
    );
  }

  const session = createEmptySession({
    id: input.sessionId,
    createdAt: input.createdAt,
    target: input.captureTarget ?? null
  });

  return {
    ...session,
    modelConfigId: input.modelConfig?.id ?? null
  };
}

function updateSession(
  session: RecordingSession,
  patch: Partial<RecordingSession>
): RecordingSession {
  return {
    ...session,
    ...patch,
    target:
      patch.target === undefined ? cloneCaptureTarget(session.target) : patch.target,
    collectors:
      patch.collectors === undefined ? { ...session.collectors } : patch.collectors,
    artifacts:
      patch.artifacts === undefined ? { ...session.artifacts } : patch.artifacts
  };
}

function updateCollector(
  session: RecordingSession,
  collector: CollectorKey,
  patch: Partial<RecordingSession["collectors"][CollectorKey]>,
  now: string | undefined
): RecordingSession {
  return updateSession(session, {
    collectors: {
      ...session.collectors,
      [collector]: {
        ...session.collectors[collector],
        ...patch
      }
    },
    updatedAt: now ?? session.updatedAt
  });
}

function cloneSession(session: RecordingSession): RecordingSession {
  return {
    ...session,
    target: cloneCaptureTarget(session.target),
    videoSource: session.videoSource ? { ...session.videoSource } : null,
    collectors: Object.fromEntries(
      Object.entries(session.collectors).map(([key, value]) => [
        key,
        { ...value }
      ])
    ) as RecordingSession["collectors"],
    artifacts: { ...session.artifacts }
  };
}

function cloneCaptureTarget(target: CaptureTarget | null): CaptureTarget | null {
  return target ? { ...target } : null;
}

function cloneModelConfig(modelConfig: ModelConfig | null): ModelConfig | null {
  return modelConfig ? { ...modelConfig } : null;
}

function cloneCapturePipeline(
  pipeline: CapturePipelineState
): CapturePipelineState {
  return { ...pipeline };
}

function clonePermissionState(state: PermissionState): PermissionState {
  return { ...state };
}

function cloneContextEvent(event: ContextEvent): ContextEvent {
  return {
    ...event,
    payload: cloneJsonLikeRecord(event.payload)
  };
}

function cloneJsonLikeRecord(payload: Record<string, unknown>): Record<string, unknown> {
  return cloneJsonLikeValue(payload) as Record<string, unknown>;
}

function cloneJsonLikeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneJsonLikeValue);
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key,
        cloneJsonLikeValue(nestedValue)
      ])
    );
  }

  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}
