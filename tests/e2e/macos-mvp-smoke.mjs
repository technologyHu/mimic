#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..", "..");
const args = new Set(process.argv.slice(2));
const mode = args.has("--mode") ? process.argv[process.argv.indexOf("--mode") + 1] : "mock";
const artifactDir = join(__dirname, ".artifacts");
const jsonReportPath = join(artifactDir, "macos-mvp-smoke.json");
const markdownReportPath = join(artifactDir, "macos-mvp-smoke.md");

const requiredQaSections = [
  "目的和适用范围",
  "环境准备",
  "macOS 权限准备",
  "mock 验收路径",
  "真实模型路径",
  "通过/失败判定",
  "失败排查",
  "测试分层：真实 key、真实权限与 mock",
  "真实验收记录/执行记录"
];

const requiredRealRecordFields = [
  "当前 Task25 状态",
  "执行人",
  "执行时间",
  ".app 路径",
  "启动结果",
  "上传样例视频步骤",
  "模型 key/真实权限是否使用",
  "验证/导出/安装确认结果",
  "删除会话结果",
  "跳过项和跳过原因"
];

const acceptanceFlow = [
  {
    id: "upload-video",
    label: "上传样例视频",
    evidence: [
      fileContains("apps/desktop-host/src/commands.rs", "import_video"),
      fileContains("apps/desktop-ui/src/App.tsx", "import_video"),
      fixtureContains("upload-video")
    ],
    mock: true,
    realRequires: ["真实 .mov/.mp4 样例视频", "用户确认上传/导入本地文件"]
  },
  {
    id: "model-understanding",
    label: "模型理解",
    evidence: [
      fileContains("apps/desktop-ui/src/model/providers.ts", "understandTask"),
      fileContains("apps/desktop-ui/src/model/config.ts", "allowVideoUpload"),
      fixtureContains("model-understanding")
    ],
    mock: true,
    realRequires: ["非 local provider 需要真实模型 key", "视频/上下文上传许可"]
  },
  {
    id: "capability-plan",
    label: "能力计划",
    evidence: [
      fileContains("apps/desktop-ui/src/core/capabilityPlan.ts", "CapabilityPlan"),
      fileContains("apps/desktop-host/src/capability_discovery.rs", "trusted-install"),
      fixtureContains("capability-plan")
    ],
    mock: true,
    realRequires: ["本机工具发现", "外部工具安装前的显式确认"]
  },
  {
    id: "skill-generation",
    label: "技能生成",
    evidence: [
      fileContains("apps/desktop-host/src/agent_orchestrator.rs", "skill-creator"),
      fileContains("apps/desktop-host/src/agent_orchestrator.rs", "generation-report.json"),
      fixtureContains("skill-generation")
    ],
    mock: true,
    realRequires: ["Agent runtime 可用", "Anthropic skill-creator skill 可用"]
  },
  {
    id: "sandbox-verification",
    label: "验证",
    evidence: [
      fileContains("apps/desktop-host/src/skill_verifier.rs", "verify_skill_package"),
      fileContains("apps/desktop-host/src/commands.rs", "verify_skill"),
      fixtureContains("sandbox-verification")
    ],
    mock: true,
    realRequires: ["真实沙盒执行环境", "必要测试 fixture 或 dry-run 脚本"]
  },
  {
    id: "export-archive",
    label: "导出",
    evidence: [
      fileContains("apps/desktop-host/src/skill_package.rs", "export_skill_package"),
      fileContains("apps/desktop-ui/src/App.tsx", "export_skill_package"),
      fixtureContains("export-archive")
    ],
    mock: true,
    realRequires: ["用户确认导出", "受管 exports 目录可写"]
  },
  {
    id: "install-confirmation",
    label: "安装确认",
    evidence: [
      fileContains("apps/desktop-ui/src/core/actionConfirmations.ts", "安装到 Codex"),
      fileContains("apps/desktop-ui/src/core/actionConfirmations.ts", "安装到 Claude Code"),
      fileContains("apps/desktop-host/src/commands.rs", "install_skill"),
      fixtureContains("install-confirmation")
    ],
    mock: true,
    realRequires: ["Codex 或 Claude Code 技能目录", "用户确认目标与写入位置"]
  },
  {
    id: "delete-session",
    label: "删除会话",
    evidence: [
      fileContains("apps/desktop-ui/src/core/actionConfirmations.ts", "delete-session"),
      fileContains("apps/desktop-host/src/commands.rs", "delete_session"),
      fixtureContains("delete-session")
    ],
    mock: true,
    realRequires: ["用户二次确认删除本地会话产物"]
  }
];

const checks = [
  checkPackageScripts(),
  checkTauriBundleConfig(),
  checkQaDoc(),
  checkFixture(),
  ...acceptanceFlow.map(checkFlowStep)
];

const failedChecks = checks.filter((check) => !check.pass);
const report = {
  name: "macos-mvp-smoke",
  mode,
  generatedAt: new Date().toISOString(),
  repoRoot,
  reports: {
    json: relative(repoRoot, jsonReportPath),
    markdown: relative(repoRoot, markdownReportPath)
  },
  realAcceptanceRecord: {
    document: "docs/superpowers/qa/macos-mvp-smoke-test.md",
    section: "真实验收记录/执行记录",
    status: "可验收准备完成，真实 GUI 冒烟待人工执行/部分待真实 key 执行"
  },
  fixture: relative(repoRoot, join(__dirname, "fixtures", "mock-upload-session.json")),
  summary: {
    passed: checks.length - failedChecks.length,
    failed: failedChecks.length,
    total: checks.length
  },
  checks,
  acceptanceFlow: acceptanceFlow.map((step) => ({
    id: step.id,
    label: step.label,
    mock: step.mock,
    realRequires: step.realRequires
  }))
};

mkdirSync(artifactDir, { recursive: true });
writeFileSync(jsonReportPath, `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(markdownReportPath, renderMarkdown(report));

if (failedChecks.length > 0) {
  console.error(`macOS MVP smoke failed ${failedChecks.length}/${checks.length} checks.`);
  for (const check of failedChecks) {
    console.error(`- ${check.id}: ${check.message}`);
  }
  process.exit(1);
}

console.log(`macOS MVP smoke passed ${checks.length}/${checks.length} checks.`);
console.log(`JSON report: ${relative(repoRoot, jsonReportPath)}`);
console.log(`Markdown report: ${relative(repoRoot, markdownReportPath)}`);

function checkPackageScripts() {
  const pkg = readJson("package.json");
  const scripts = pkg.scripts ?? {};
  const required = ["test:e2e:mock", "qa:macos", "smoke:macos", "tauri:build", "build:macos"];
  const missing = required.filter((script) => typeof scripts[script] !== "string");
  return result("package-scripts", missing.length === 0, missing.length === 0
    ? "package.json exposes mock E2E, QA, smoke, and macOS build scripts."
    : `Missing package scripts: ${missing.join(", ")}`);
}

function checkTauriBundleConfig() {
  const config = readJson("apps/desktop-host/tauri.conf.json");
  const bundle = config.bundle ?? {};
  const targets = Array.isArray(bundle.targets) ? bundle.targets : [bundle.targets];
  const iconPaths = Array.isArray(bundle.icon) ? bundle.icon : [];
  const required = [
    ["bundle.active", bundle.active === true],
    ["bundle.targets.app", targets.includes("app") || targets.includes("all")],
    ["bundle.category", bundle.category === "DeveloperTool"],
    ["bundle.shortDescription", typeof bundle.shortDescription === "string" && bundle.shortDescription.length > 0],
    ["bundle.longDescription", typeof bundle.longDescription === "string" && bundle.longDescription.length > 0],
    ["bundle.icon", iconPaths.length > 0 && iconPaths.every((icon) => existsSync(join(repoRoot, "apps/desktop-host", icon)))],
    ["bundle.macOS.minimumSystemVersion", typeof bundle.macOS?.minimumSystemVersion === "string"],
    ["bundle.macOS.hardenedRuntime", bundle.macOS?.hardenedRuntime === true]
  ];
  const missing = required.filter(([, pass]) => !pass).map(([name]) => name);
  return result("tauri-bundle-config", missing.length === 0, missing.length === 0
    ? "Tauri bundle config is active and has macOS app/dmg metadata."
    : `Invalid or missing Tauri bundle fields: ${missing.join(", ")}`);
}

function checkQaDoc() {
  const content = readText("docs/superpowers/qa/macos-mvp-smoke-test.md");
  const missingSections = requiredQaSections.filter((section) => !content.includes(section));
  const missingFields = requiredRealRecordFields.filter((field) => !content.includes(field));
  const missing = [...missingSections, ...missingFields];
  return result("qa-doc", missing.length === 0, missing.length === 0
    ? "macOS QA document includes required acceptance, troubleshooting, and real execution record template sections."
    : `QA document is missing sections or record fields: ${missing.join(", ")}`);
}

function checkFixture() {
  const fixture = readJson("tests/e2e/fixtures/mock-upload-session.json");
  const expected = Array.isArray(fixture.expectedFlow) ? fixture.expectedFlow : [];
  const missing = acceptanceFlow.map((step) => step.id).filter((id) => !expected.includes(id));
  return result("mock-fixture", missing.length === 0, missing.length === 0
    ? "Mock upload fixture enumerates the complete MVP acceptance flow."
    : `Fixture missing flow steps: ${missing.join(", ")}`);
}

function checkFlowStep(step) {
  const failedEvidence = step.evidence.filter((item) => !item.pass);
  return result(`flow-${step.id}`, failedEvidence.length === 0, failedEvidence.length === 0
    ? `${step.label} has source/config evidence for mock acceptance.`
    : `${step.label} missing evidence: ${failedEvidence.map((item) => item.message).join("; ")}`);
}

function fileContains(path, needle) {
  const content = readText(path);
  return {
    pass: content.includes(needle),
    message: `${path} should contain ${needle}`
  };
}

function fixtureContains(needle) {
  return fileContains("tests/e2e/fixtures/mock-upload-session.json", needle);
}

function readText(path) {
  return readFileSync(join(repoRoot, path), "utf8");
}

function readJson(path) {
  return JSON.parse(readText(path));
}

function result(id, pass, message) {
  return { id, pass, message };
}

function renderMarkdown(currentReport) {
  const lines = [
    "# macOS MVP Smoke Report",
    "",
    `- Mode: ${currentReport.mode}`,
    `- Generated: ${currentReport.generatedAt}`,
    `- Fixture: ${currentReport.fixture}`,
    `- Real acceptance record: ${currentReport.realAcceptanceRecord.document}#${currentReport.realAcceptanceRecord.section}`,
    `- Current Task25 status: ${currentReport.realAcceptanceRecord.status}`,
    `- Summary: ${currentReport.summary.passed}/${currentReport.summary.total} passed`,
    "",
    "## Checks",
    "",
    ...currentReport.checks.map((check) => `- ${check.pass ? "PASS" : "FAIL"} ${check.id}: ${check.message}`),
    "",
    "## Acceptance Flow",
    "",
    ...currentReport.acceptanceFlow.map((step) => [
      `### ${step.label}`,
      "",
      `- Step id: ${step.id}`,
      `- Mock acceptance: ${step.mock ? "yes" : "no"}`,
      `- Real path requires: ${step.realRequires.join("; ")}`
    ].join("\n")),
    ""
  ];
  return `${lines.join("\n")}\n`;
}
