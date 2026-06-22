import type {
  PendingAction,
  SkillGenerationReport,
  SkillPackage,
  VerificationResult
} from "../core/artifacts";
import { describePendingAction } from "../core/actionConfirmations";

type ActionConfirmationPanelProps = {
  action: PendingAction;
  skillPackage?: SkillPackage | null;
  report?: SkillGenerationReport | null;
  verification?: VerificationResult | null;
  modelProvider?: string;
  modelEndpoint?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ActionConfirmationPanel({
  action,
  skillPackage,
  report,
  verification,
  modelProvider,
  modelEndpoint,
  onConfirm,
  onCancel
}: ActionConfirmationPanelProps) {
  const copy = describePendingAction(action, {
    skillPackage,
    report,
    verification,
    modelProvider,
    modelEndpoint
  });

  return (
    <section className="action-confirmation-panel" aria-label="操作确认" role="dialog">
      <div>
        <h2>{copy.title}</h2>
        <p>该操作需要你明确确认后才会进入后续执行步骤。</p>
      </div>
      <ul className="compact-list">
        {copy.impact.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
      {copy.riskWarnings.length > 0 ? (
        <div className="action-risk-box" role="alert">
          <strong>风险提示</strong>
          <ul className="compact-list">
            {copy.riskWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="confirmation-actions">
        <button type="button" className="primary-action" onClick={onConfirm}>
          {copy.riskWarnings.length > 0 ? "我接受风险，确认执行" : copy.confirmLabel}
        </button>
        <button type="button" onClick={onCancel}>
          {copy.cancelLabel}
        </button>
      </div>
    </section>
  );
}
