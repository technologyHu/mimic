import { describe, expect, it } from "vitest";
import type { SkillPackage } from "../../apps/desktop-ui/src/core/artifacts";
import { verifySkillPackage } from "../../apps/desktop-ui/src/core/verification";

const baseSkillPackage: SkillPackage = {
  id: "skill-1",
  name: "demo-skill",
  createdAt: "2026-06-01T00:00:00.000Z",
  files: [
    {
      path: "SKILL.md",
      content: [
        "---",
        "name: demo-skill",
        "description: Demo skill for structure validation.",
        "---",
        "# demo-skill"
      ].join("\n")
    },
    {
      path: "references/task-model.json",
      content: "{}"
    },
    {
      path: "references/capability-plan.json",
      content: "{}"
    },
    {
      path: "scripts/run.py",
      content: "print('dry run')\n"
    }
  ],
  metadata: {}
};

describe("verifySkillPackage", () => {
  it("passes when the skill package has required structure and a minimal verification entry", () => {
    const result = verifySkillPackage(baseSkillPackage, {
      id: "verification-1",
      createdAt: "2026-06-01T00:00:00.000Z"
    });

    expect(result).toEqual({
      id: "verification-1",
      status: "passed",
      mode: "basic",
      command: "结构预检和最小 dry-run 入口检查（前端 fallback，未执行外部命令）",
      testInput: [
        "SKILL.md frontmatter",
        "references/task-model.json",
        "references/capability-plan.json",
        "最小 dry-run 入口文件"
      ],
      executionResult: {
        status: "not_run",
        summary: "已完成结构预检；真实沙盒命令需要后端 verify_skill 执行。",
        logs: [
          "检查 SKILL.md frontmatter。",
          "检查任务模型和能力计划引用文件。",
          "检查最小 dry-run 入口文件。"
        ],
        command: null,
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false
      },
      checkedOutputs: [
        "SKILL.md",
        "SKILL.md frontmatter:name",
        "SKILL.md frontmatter:description",
        "references/task-model.json",
        "references/capability-plan.json",
        "scripts/run.py"
      ],
      reportArtifacts: {
        jsonPath: "verification.json",
        markdownPath: "verification-report.md"
      },
      message: "结构预检通过：已确认技能包包含最小 dry-run 所需入口；普通安装前仍需真实沙箱验证通过。",
      errorMessage: null,
      suggestions: ["启用真实沙箱验证后重新验证，才能执行普通安装。"],
      createdAt: "2026-06-01T00:00:00.000Z"
    });
  });

  it("accepts a fixture file as a minimal verification entry", () => {
    const result = verifySkillPackage(
      packageWithFiles([
        ...baseSkillPackage.files.filter((file) => file.path !== "scripts/run.py"),
        {
          path: "tests/fixture.json",
          content: "{}"
        }
      ]),
      fixedOptions()
    );

    expect(result.status).toBe("passed");
    expect(result.checkedOutputs).toContain("tests/fixture.json");
  });

  it("fails when SKILL.md is missing", () => {
    const result = verifySkillPackage(
      packageWithout("SKILL.md"),
      fixedOptions()
    );

    expect(result.status).toBe("failed");
    expect(result.message).toBe("结构检查失败：技能包还不能进入安装前验证。");
    expect(result.errorMessage).toContain("缺少 SKILL.md");
    expect(result.suggestions).toContain("生成或恢复 SKILL.md 后重新验证。");
    expect(result.checkedOutputs).not.toContain("SKILL.md");
    expect(result.executionResult.status).toBe("not_run");
    expect(result.executionResult.logs).toContain("失败：缺少 SKILL.md");
    expect(result.reportArtifacts).toEqual({
      jsonPath: "verification.json",
      markdownPath: "verification-report.md"
    });
  });

  it("fails when required references are missing", () => {
    const result = verifySkillPackage(
      packageWithout("references/task-model.json", "references/capability-plan.json"),
      fixedOptions()
    );

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("缺少 references/task-model.json");
    expect(result.errorMessage).toContain("缺少 references/capability-plan.json");
    expect(result.suggestions).toContain("恢复 references/task-model.json 和 references/capability-plan.json 后重新验证。");
  });

  it("fails when SKILL.md frontmatter lacks required fields", () => {
    const result = verifySkillPackage(
      packageWithFile("SKILL.md", "---\nname: demo-skill\n---\n# demo"),
      fixedOptions()
    );

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("SKILL.md frontmatter 缺少 description");
    expect(result.suggestions).toContain("补全 SKILL.md frontmatter 的 name 和 description 后重新验证。");
  });

  it("fails when SKILL.md frontmatter is missing required fields", () => {
    const result = verifySkillPackage(
      packageWithFile("SKILL.md", "# demo"),
      fixedOptions()
    );

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("SKILL.md frontmatter 缺少 name");
    expect(result.errorMessage).toContain("SKILL.md frontmatter 缺少 description");
  });

  it("fails when scripts and tests do not contain a minimal verification entry", () => {
    const result = verifySkillPackage(
      packageWithFiles([
        ...baseSkillPackage.files.filter((file) => file.path !== "scripts/run.py"),
        {
          path: "scripts/README.md",
          content: "Only documentation."
        }
      ]),
      fixedOptions()
    );

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("缺少 scripts/ 或 tests/ 中的最小验证入口");
    expect(result.suggestions).toContain("添加 scripts/run.py 或 tests/fixture.json 作为最小 dry-run 入口后重新验证。");
  });
});

function fixedOptions() {
  return {
    id: "verification-1",
    createdAt: "2026-06-01T00:00:00.000Z"
  };
}

function packageWithout(...paths: string[]): SkillPackage {
  return {
    ...baseSkillPackage,
    files: baseSkillPackage.files.filter((file) => !paths.includes(file.path))
  };
}

function packageWithFile(path: string, content: string): SkillPackage {
  return {
    ...baseSkillPackage,
    files: baseSkillPackage.files.map((file) =>
      file.path === path ? { ...file, content } : file
    )
  };
}

function packageWithFiles(files: SkillPackage["files"]): SkillPackage {
  return {
    ...baseSkillPackage,
    files
  };
}
