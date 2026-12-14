import { useTranslation } from "react-i18next";

import { OnboardingClip } from "./OnboardingClip.js";
import { GET_PINGED_CLIP } from "./welcome-tour-slides.js";

import "./onboarding-card.css";

export interface FirstRunSetupWizardProps {
  /** Whether a non-zashiki statusLine is present (registering will wrap it to preserve it). */
  statusLineConflict: boolean;
  /** Install the integration (hooks.register) and dismiss. */
  onEnable(): void;
  /** Dismiss without installing (remembered so it won't reappear). */
  onDismiss(): void;
}

const ADDS = [
  { key: "notifications", setting: "hooks" },
  { key: "instantStatus", setting: "hooks" },
  { key: "usageFooter", setting: "statusLine" },
] as const;

/**
 * First-run dialog offered while zashiki's Claude Code integration is absent. One click installs the
 * hooks + statusLine so notifications and the usage footer work; dismissing is remembered per machine.
 * Dismissed only through its buttons, not by a backdrop click or Escape.
 */
export function FirstRunSetupWizard({
  statusLineConflict,
  onEnable,
  onDismiss,
}: FirstRunSetupWizardProps) {
  const { t } = useTranslation();

  return (
    <div className="onboarding-backdrop">
      <div
        className="onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-label={t("firstRun.title")}
      >
        <OnboardingClip clip={GET_PINGED_CLIP} />
        <h2 className="onboarding-title">{t("firstRun.title")}</h2>
        <p className="onboarding-body">{t("firstRun.body")}</p>
        <ul className="onboarding-adds" aria-label={t("firstRun.addsLabel")}>
          {ADDS.map(({ key, setting }) => (
            <li key={key} className="onboarding-add">
              <span>{t(`firstRun.adds.${key}`)}</span>
              <span className="onboarding-add-tag">{setting}</span>
            </li>
          ))}
        </ul>
        {statusLineConflict && (
          <p className="onboarding-conflict" role="status">
            {t("firstRun.statusLineConflict")}
          </p>
        )}
        <div className="onboarding-footer">
          <div className="onboarding-actions">
            <button
              type="button"
              className="onboarding-button"
              onClick={onDismiss}
            >
              {t("firstRun.notNow")}
            </button>
            <button
              type="button"
              className="onboarding-button onboarding-button-primary"
              onClick={onEnable}
            >
              {t("firstRun.enable")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
