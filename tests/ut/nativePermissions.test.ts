import { describe, expect, it } from "vitest";

import {
  checkNativePermissions,
  mapNativePermissionReport
} from "../../apps/desktop-ui/src/native/permissions";

describe("native permission mapping", () => {
  const checkedAt = "2026-06-01T00:00:00.000Z";

  it("maps Tauri permission names into frontend permission keys", () => {
    const permissions = mapNativePermissionReport(
      {
        permissions: [
          { name: "screenCapture", granted: true, status: "granted" },
          { name: "accessibility", granted: false, status: "pending" },
          { name: "browserUrl", granted: false, status: "denied" },
          { name: "unknownNativePermission", granted: true, status: "granted" }
        ]
      },
      checkedAt
    );

    expect(permissions.screenRecording).toMatchObject({
      status: "granted",
      checkedAt,
      reason: "macOS 返回状态：granted"
    });
    expect(permissions.accessibility).toMatchObject({
      status: "pending",
      checkedAt,
      reason: "macOS 返回状态：pending"
    });
    expect(permissions.browserUrl?.status).toBe("denied");
    expect(Object.keys(permissions)).not.toContain("unknownNativePermission");
  });

  it("uses the injected invoke function when checking native permissions", async () => {
    const permissions = await checkNativePermissions(checkedAt, async () => ({
      permissions: [{ name: "terminal", granted: false, status: "restricted" }]
    }));

    expect(permissions.terminal).toMatchObject({
      status: "restricted",
      checkedAt,
      reason: "macOS 返回状态：restricted"
    });
  });

  it("keeps non-macOS unavailable states as unknown or restricted instead of fake granted", () => {
    const permissions = mapNativePermissionReport(
      {
        permissions: [
          {
            name: "screenCapture",
            granted: false,
            status: "unknown",
            reason: "当前平台不是 macOS，无法查询 Screen Recording TCC 状态。"
          },
          {
            name: "accessibility",
            granted: false,
            status: "restricted",
            reason: "当前平台不是 macOS，无法查询 Accessibility 授权状态。"
          }
        ]
      },
      checkedAt
    );

    expect(permissions.screenRecording).toMatchObject({
      status: "unknown",
      checkedAt
    });
    expect(permissions.accessibility).toMatchObject({
      status: "restricted",
      checkedAt
    });
  });

  it("does not trust granted status text unless native granted is true", () => {
    const permissions = mapNativePermissionReport(
      {
        permissions: [
          { name: "clipboard", granted: false, status: "granted" },
          { name: "screenCapture", granted: true, status: "denied" }
        ]
      },
      checkedAt
    );

    expect(permissions.clipboard).toMatchObject({
      status: "unknown",
      checkedAt,
      reason: "macOS 返回状态：granted"
    });
    expect(permissions.screenRecording?.status).toBe("granted");
  });

  it("preserves native permission explanations for the permission center", () => {
    const permissions = mapNativePermissionReport(
      {
        permissions: [
          {
            name: "fileEvents",
            granted: false,
            status: "restricted",
            reason: "需要用户选择目录",
            accessScope: "授权目录内文件变化",
            usage: "还原输入输出",
            dataLeavesDevice: false,
            degradation: "跳过文件事件"
          }
        ]
      },
      checkedAt
    );

    expect(permissions.fileEvents).toEqual({
      status: "restricted",
      checkedAt,
      reason: "需要用户选择目录",
      accessScope: "授权目录内文件变化",
      usage: "还原输入输出",
      dataLeavesDevice: false,
      degradation: "跳过文件事件"
    });
  });
});
