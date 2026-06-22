import type { SkillPackage, VerificationResult } from "./artifacts";

export type VerifySkillPackageOptions = {
  id?: string;
  createdAt?: string;
};

const VERIFICATION_COMMAND =
  "结构预检和最小 dry-run 入口检查（前端 fallback，未执行外部命令）";
const VERIFICATION_ENTRY_PATHS = new Set([
  "scripts/run.py",
  "scripts/run.js",
  "scripts/verify.py",
  "scripts/verify.js",
  "tests/fixture.json",
  "tests/fixtures.json"
]);

export function verifySkillPackage(
  skillPackage: SkillPackage,
  options: VerifySkillPackageOptions = {}
): VerificationResult {
  const checkedOutputs: string[] = [];
  const failures: string[] = [];
  const suggestions = new Set<string>();
  const filesByPath = new Map(
    skillPackage.files.map((file) => [normalizeSkillPath(file.path), file])
  );
  const skillFile = filesByPath.get("SKILL.md");

  if (!skillFile) {
    failures.push("缺少 SKILL.md");
    suggestions.add("生成或恢复 SKILL.md 后重新验证。");
  } else {
    checkedOutputs.push("SKILL.md");
    const frontmatter = parseFrontmatter(skillFile.content);
    if (!frontmatter.has("name")) {
      failures.push("SKILL.md frontmatter 缺少 name");
      suggestions.add("补全 SKILL.md frontmatter 的 name 和 description 后重新验证。");
    } else {
      checkedOutputs.push("SKILL.md frontmatter:name");
    }
    if (!frontmatter.has("description")) {
      failures.push("SKILL.md frontmatter 缺少 description");
      suggestions.add("补全 SKILL.md frontmatter 的 name 和 description 后重新验证。");
    } else {
      checkedOutputs.push("SKILL.md frontmatter:description");
    }
  }

  for (const referencePath of [
    "references/task-model.json",
    "references/capability-plan.json"
  ]) {
    if (filesByPath.has(referencePath)) {
      checkedOutputs.push(referencePath);
    } else {
      failures.push(`缺少 ${referencePath}`);
    }
  }

  if (
    !filesByPath.has("references/task-model.json") ||
    !filesByPath.has("references/capability-plan.json")
  ) {
    suggestions.add("恢复 references/task-model.json 和 references/capability-plan.json 后重新验证。");
  }

  const verificationEntry = skillPackage.files
    .map((file) => normalizeSkillPath(file.path))
    .find(isVerificationEntry);
  if (verificationEntry) {
    checkedOutputs.push(verificationEntry);
  } else {
    failures.push("缺少 scripts/ 或 tests/ 中的最小验证入口");
    suggestions.add("添加 scripts/run.py 或 tests/fixture.json 作为最小 dry-run 入口后重新验证。");
  }

  const createdAt = options.createdAt ?? new Date().toISOString();
  const id = options.id ?? `verification-${skillPackage.id}-${createdAt}`;
  const commonResultFields = {
    testInput: [
      "SKILL.md frontmatter",
      "references/task-model.json",
      "references/capability-plan.json",
      "最小 dry-run 入口文件"
    ],
    reportArtifacts: {
      jsonPath: "verification.json",
      markdownPath: "verification-report.md"
    },
    createdAt
  };

  if (failures.length === 0) {
    return {
      id,
      status: "passed",
      mode: "basic",
      command: VERIFICATION_COMMAND,
      ...commonResultFields,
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
      checkedOutputs,
      message: "结构预检通过：已确认技能包包含最小 dry-run 所需入口；普通安装前仍需真实沙箱验证通过。",
      errorMessage: null,
      suggestions: ["启用真实沙箱验证后重新验证，才能执行普通安装。"]
    };
  }

  return {
    id,
    status: "failed",
    mode: "basic",
    command: VERIFICATION_COMMAND,
    ...commonResultFields,
      executionResult: {
        status: "not_run",
        summary: "结构检查未通过，因此没有进入外部命令执行阶段。",
        logs: failures.map((failure) => `失败：${failure}`),
        command: null,
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false
      },
    checkedOutputs,
    message: "结构检查失败：技能包还不能进入安装前验证。",
    errorMessage: failures.join("；"),
    suggestions: [...suggestions],
  };
}

function normalizeSkillPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function parseFrontmatter(content: string): Map<string, string> {
  const fields = new Map<string, string>();
  if (!content.startsWith("---\n")) {
    return fields;
  }

  const end = content.indexOf("\n---", 4);
  if (end === -1) {
    return fields;
  }

  for (const line of content.slice(4, end).split("\n")) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (key && value) {
      fields.set(key, value);
    }
  }

  return fields;
}

function isVerificationEntry(path: string): boolean {
  return VERIFICATION_ENTRY_PATHS.has(path);
}
