import {
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  PackageCheck,
  RefreshCw,
  ShieldCheck
} from "lucide-react";
import type {
  SkillGenerationReport,
  SkillPackage,
  VerificationResult
} from "../core/artifacts";

type SkillResultPanelProps = {
  skillPackage: SkillPackage;
  report: SkillGenerationReport;
  verification?: VerificationResult;
  onOpenDirectory?: () => void;
  onVerify?: () => void;
  onInstallCodex?: () => void;
  onInstallClaude?: () => void;
  onExport?: () => void;
  onRegenerate?: () => void;
};

export function SkillResultPanel({
  skillPackage,
  report,
  verification,
  onOpenDirectory,
  onVerify,
  onInstallCodex,
  onInstallClaude,
  onExport,
  onRegenerate
}: SkillResultPanelProps) {
  const skillFile =
    skillPackage.files.find((file) => file.path === "SKILL.md") ?? skillPackage.files[0];
  const frontmatterLines = extractFrontmatterLines(skillFile?.content ?? "");
  const checks = report.checks.map((check) =>
    typeof check === "string" ? check : `${check.name}: ${check.status} - ${check.message}`
  );
  const reportFiles = report.files.map((file) =>
    typeof file === "string" ? file : file.path
  );
  const isFailed = report.status === "failed";
  const verificationAllowsInstall =
    verification?.mode === "sandbox" &&
    verification.status === "passed" &&
    verification.executionResult.status === "passed";
  const runtimeLabel = report.runtime?.label ?? report.agentRequest?.runtimeNote;

  return (
    <section className="skill-result-panel" aria-label="技能包预览">
      <div className="skill-result-header">
        <div>
          <h2>{skillPackage.name}</h2>
          <p>不会自动安装。请先预览、验证，再选择安装目标。</p>
        </div>
        <span className={report.status === "failed" ? "status-pill failed" : "status-pill"}>
          {report.status === "failed" ? "生成失败" : "已生成"}
        </span>
      </div>

      <div className="skill-action-bar" aria-label="技能包操作">
        <button type="button" onClick={onOpenDirectory} disabled={!onOpenDirectory}>
          <FolderOpen size={16} aria-hidden="true" />
          打开目录
        </button>
        <button type="button" onClick={onVerify} disabled={!onVerify}>
          <ShieldCheck size={16} aria-hidden="true" />
          验证
        </button>
        <button type="button" onClick={onRegenerate} disabled={!onRegenerate}>
          <RefreshCw size={16} aria-hidden="true" />
          重新生成
        </button>
        {!isFailed ? (
          <>
            <button
              type="button"
              onClick={onInstallCodex}
              disabled={!onInstallCodex || !verificationAllowsInstall}
            >
              <PackageCheck size={16} aria-hidden="true" />
              安装到 Codex
            </button>
            <button
              type="button"
              onClick={onInstallClaude}
              disabled={!onInstallClaude || !verificationAllowsInstall}
            >
              <PackageCheck size={16} aria-hidden="true" />
              安装到 Claude Code
            </button>
          </>
        ) : null}
        <button type="button" onClick={onExport} disabled={!onExport}>
          <Download size={16} aria-hidden="true" />
          导出
        </button>
      </div>

      <section
        className={`verification-panel ${verification?.status ?? "pending"}`}
        aria-label="验证结果"
      >
        <div className="verification-header">
          <h3>{verificationLabel(verification)}</h3>
          {verification ? (
            <span className={verificationStatusClassName(verification)}>
              {verificationStatusText(verification)}
            </span>
          ) : (
            <span className="status-pill pending">未验证</span>
          )}
        </div>
        {verification ? (
          <dl className="skill-report-list">
            <div>
              <dt>动作</dt>
              <dd>{verification.command}</dd>
            </div>
            <div>
              <dt>结果</dt>
              <dd>{verification.message}</dd>
            </div>
            <div>
              <dt>测试输入</dt>
              <dd>
                <ul className="compact-list">
                  {verification.testInput.map((input) => (
                    <li key={input}>{input}</li>
                  ))}
                </ul>
              </dd>
            </div>
            <div>
              <dt>执行结果</dt>
              <dd>{verification.executionResult.summary}</dd>
            </div>
            {verification.executionResult.command ? (
              <div>
                <dt>执行命令</dt>
                <dd>{verification.executionResult.command}</dd>
              </div>
            ) : null}
            {typeof verification.executionResult.exitCode !== "undefined" ? (
              <div>
                <dt>退出码</dt>
                <dd>
                  {verification.executionResult.timedOut
                    ? "timeout"
                    : verification.executionResult.exitCode ?? "未执行"}
                </dd>
              </div>
            ) : null}
            {verification.executionResult.stdout ? (
              <div>
                <dt>stdout</dt>
                <dd>
                  <pre>{verification.executionResult.stdout}</pre>
                </dd>
              </div>
            ) : null}
            {verification.executionResult.stderr ? (
              <div>
                <dt>stderr</dt>
                <dd>
                  <pre>{verification.executionResult.stderr}</pre>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>最后验证</dt>
              <dd>{verification.createdAt}</dd>
            </div>
            {verification.checkedOutputs.length > 0 ? (
              <div>
                <dt>已检查</dt>
                <dd>
                  <ul className="compact-list">
                    {verification.checkedOutputs.map((output) => (
                      <li key={output}>{output}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
            {verification.errorMessage ? (
              <div>
                <dt>失败原因</dt>
                <dd>{verification.errorMessage}</dd>
              </div>
            ) : null}
            {verification.executionResult.logs.length > 0 ? (
              <div>
                <dt>执行过程</dt>
                <dd>
                  <ul className="compact-list">
                    {verification.executionResult.logs.map((log) => (
                      <li key={log}>{log}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>报告产物</dt>
              <dd>
                <ul className="compact-list">
                  <li>{verification.reportArtifacts.jsonPath}</li>
                  <li>{verification.reportArtifacts.markdownPath}</li>
                </ul>
              </dd>
            </div>
            {verification.suggestions.length > 0 ? (
              <div>
                <dt>建议</dt>
                <dd>
                  <ul className="compact-list">
                    {verification.suggestions.map((suggestion) => (
                      <li key={suggestion}>{suggestion}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <p>尚未运行结构/最小 dry-run 验证。</p>
        )}
      </section>

      <div className="skill-preview-grid">
        <section className="skill-file-tree-panel" aria-label="文件树">
          <h3>文件树</h3>
          <ul role="tree" aria-label="技能包文件树" className="skill-file-tree">
            {skillPackage.files.map((file) => (
              <li role="treeitem" key={file.path}>
                <FileText size={15} aria-hidden="true" />
                {file.path}
              </li>
            ))}
          </ul>
        </section>

        <section className="skill-content-preview" aria-label="内容预览">
          <div className="skill-preview-title">
            <h3>{skillFile?.path ?? "SKILL.md"}</h3>
            <ExternalLink size={16} aria-hidden="true" />
          </div>
          {frontmatterLines.length > 0 ? (
            <div className="frontmatter-summary" aria-label="SKILL.md frontmatter">
              {frontmatterLines.map((line) => (
                <code key={line}>{line}</code>
              ))}
            </div>
          ) : null}
          <pre>{skillFile?.content ?? ""}</pre>
        </section>
      </div>

      <div className="skill-report-grid">
        <section>
          <h3>生成报告</h3>
          <dl className="skill-report-list">
            <div>
              <dt>状态</dt>
              <dd>{report.status}</dd>
            </div>
            <div>
              <dt>Agent 请求</dt>
              <dd>
                使用 Anthropic skill-creator 技能：
                {report.agentRequest?.requiredSkill ?? "skill-creator"}
              </dd>
            </div>
            {runtimeLabel ? (
              <div>
                <dt>Runtime</dt>
                <dd>{runtimeLabel}</dd>
              </div>
            ) : null}
            {report.failureStage ? (
              <div>
                <dt>失败阶段</dt>
                <dd>{report.failureStage}</dd>
              </div>
            ) : null}
            {report.errorMessage ? (
              <div>
                <dt>错误信息</dt>
                <dd>{report.errorMessage}</dd>
              </div>
            ) : null}
            <div>
              <dt>输入摘要</dt>
              <dd>{Array.isArray(report.inputSummary) ? report.inputSummary.join("；") : report.inputSummary}</dd>
            </div>
            {report.stdoutSummary ? (
              <div>
                <dt>stdout</dt>
                <dd>{report.stdoutSummary}</dd>
              </div>
            ) : null}
            {report.stderrSummary ? (
              <div>
                <dt>stderr</dt>
                <dd>{report.stderrSummary}</dd>
              </div>
            ) : null}
            {report.suggestions.length > 0 ? (
              <div>
                <dt>下一步</dt>
                <dd>
                  <ul className="compact-list">
                    {report.suggestions.map((suggestion) => (
                      <li key={suggestion}>{suggestion}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        <section>
          <h3>文件和校验</h3>
          <ul className="compact-list">
            {reportFiles.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
          <ul className="compact-list">
            {checks.map((check) => (
              <li key={check}>{check}</li>
            ))}
          </ul>
        </section>
      </div>
    </section>
  );
}

function verificationLabel(verification?: VerificationResult): string {
  if (!verification) {
    return "未验证";
  }
  if (verification.mode === "basic" && verification.executionResult.status === "passed") {
    return "基础验证通过，未执行沙箱";
  }
  if (verification.mode === "basic" && verification.status === "failed") {
    return "基础验证失败";
  }
  if (verification.executionResult.status === "passed") {
    return "真实沙盒验证通过";
  }
  if (verification.executionResult.status === "failed") {
    return "真实沙盒验证失败";
  }
  if (verification.executionResult.status === "not_run" && verification.status === "passed") {
    return "结构预检通过，尚未执行沙盒";
  }
  if (verification.executionResult.status === "not_run") {
    return "结构预检失败";
  }
  if (verification.status === "running") {
    return "验证中";
  }
  return "未验证";
}

function verificationStatusText(verification: VerificationResult): string {
  if (verification.mode === "basic" && verification.executionResult.status === "passed") {
    return "基础通过";
  }
  if (verification.executionResult.status === "passed") {
    return "沙盒通过";
  }
  if (verification.executionResult.status === "failed") {
    return "沙盒失败";
  }
  if (verification.executionResult.status === "not_run" && verification.status === "passed") {
    return "未执行";
  }
  if (verification.status === "failed") {
    return "失败";
  }
  if (verification.status === "running") {
    return "验证中";
  }
  return "未验证";
}

function verificationStatusClassName(verification: VerificationResult): string {
  if (verification.status === "failed") {
    return "status-pill failed";
  }
  if (verification.status === "pending" || verification.status === "running") {
    return "status-pill pending";
  }
  return "status-pill";
}

function extractFrontmatterLines(content: string): string[] {
  if (!content.startsWith("---\n")) {
    return [];
  }
  const end = content.indexOf("\n---", 4);
  if (end === -1) {
    return [];
  }
  return content
    .slice(4, end)
    .split("\n")
    .filter((line) => line.startsWith("name:") || line.startsWith("description:"));
}
