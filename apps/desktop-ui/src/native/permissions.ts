import { invoke } from "@tauri-apps/api/core";
import type { PermissionKey, PermissionState } from "../core/sessionStore";

type NativePermissionState = {
  name: string;
  granted: boolean;
  status: string;
  reason?: string | null;
  accessScope?: string | null;
  usage?: string | null;
  dataLeavesDevice?: boolean | null;
  degradation?: string | null;
};

type NativePermissionReport = {
  permissions: NativePermissionState[];
};

const NATIVE_PERMISSION_KEYS: Record<string, PermissionKey> = {
  screenCapture: "screenRecording",
  screenRecording: "screenRecording",
  accessibility: "accessibility",
  browserUrl: "browserUrl",
  fileEvents: "fileEvents",
  clipboard: "clipboard",
  terminal: "terminal"
};

type InvokePermissionReport = () => Promise<NativePermissionReport>;

export async function checkNativePermissions(
  now = new Date().toISOString(),
  invokePermissionReport: InvokePermissionReport = () =>
    invoke<NativePermissionReport>("check_permissions")
): Promise<Partial<Record<PermissionKey, PermissionState>>> {
  const report = await invokePermissionReport();
  return mapNativePermissionReport(report, now);
}

export async function checkScreenRecordingPermission(
  now = new Date().toISOString(),
  invokePermissionCheck: () => Promise<NativePermissionState> = () =>
    invoke<NativePermissionState>("check_screen_recording_permission")
): Promise<PermissionState> {
  const permission = await invokePermissionCheck();
  return mapScreenRecordingPermission(permission, now);
}

function mapScreenRecordingPermission(
  permission: NativePermissionState,
  now: string
): PermissionState {
  const mapped = mapNativePermissionReport({ permissions: [permission] }, now);
  return (
    mapped.screenRecording ?? {
      status: "unknown",
      checkedAt: now,
      reason: "macOS 未返回 Screen Recording 授权状态。",
      accessScope: null,
      usage: null,
      dataLeavesDevice: false,
      degradation: null
    }
  );
}

export function mapNativePermissionReport(
  report: NativePermissionReport,
  checkedAt: string
): Partial<Record<PermissionKey, PermissionState>> {
  return report.permissions.reduce<Partial<Record<PermissionKey, PermissionState>>>(
    (states, permission) => {
      const key = NATIVE_PERMISSION_KEYS[permission.name];
      if (!key) {
        return states;
      }

      states[key] = {
        status: mapNativePermissionStatus(permission),
        checkedAt,
        reason: permission.reason ?? `macOS 返回状态：${permission.status}`,
        accessScope: permission.accessScope ?? null,
        usage: permission.usage ?? null,
        dataLeavesDevice: permission.dataLeavesDevice ?? false,
        degradation: permission.degradation ?? null
      };
      return states;
    },
    {}
  );
}

function mapNativePermissionStatus(
  permission: NativePermissionState
): PermissionState["status"] {
  if (permission.granted) {
    return "granted";
  }

  switch (permission.status) {
    case "pending":
      return "pending";
    case "denied":
      return "denied";
    case "restricted":
      return "restricted";
    default:
      return "unknown";
  }
}
