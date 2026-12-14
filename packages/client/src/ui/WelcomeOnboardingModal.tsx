import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { OnboardingClip } from "./OnboardingClip.js";
import { useModalEscape } from "./useModalEscape.js";
import { WELCOME_TOUR_SLIDES } from "./welcome-tour-slides.js";

import "./onboarding-card.css";

export interface WelcomeOnboardingModalProps {
  /** Continue into the Claude Code integration setup step. */
  onStart(): void;
  /** Close the tour without continuing (remembered so it won't reappear). */
  onSkip(): void;
}

const LAST_SLIDE = WELCOME_TOUR_SLIDES.length - 1;

/**
 * First step of the first-run onboarding: a tour of the feature clips that hands off to the Claude
 * Code integration setup (FirstRunSetupWizard). Escape and a backdrop click close it like Close tour.
 */
export function WelcomeOnboardingModal({
  onStart,
  onSkip,
}: WelcomeOnboardingModalProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const slide = WELCOME_TOUR_SLIDES[index];
  const isLast = index === LAST_SLIDE;

  useModalEscape(onSkip);

  const onArrowKey = (e: React.KeyboardEvent): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "ArrowRight") setIndex((i) => Math.min(i + 1, LAST_SLIDE));
    else if (e.key === "ArrowLeft") setIndex((i) => Math.max(i - 1, 0));
  };

  // A drag that starts inside the card and ends on the backdrop still fires a backdrop click.
  const pressedOnBackdrop = useRef(false);

  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => primaryRef.current?.focus(), []);

  if (slide === undefined) return null;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: overlay only captures outside clicks (Escape is handled by useModalEscape)
    // biome-ignore lint/a11y/noStaticElementInteractions: receiver for outside clicks, not an interactive widget
    <div
      className="onboarding-backdrop"
      onMouseDown={(e) => {
        pressedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedOnBackdrop.current) onSkip();
      }}
    >
      <div
        className="onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-label={t("onboarding.title")}
        onKeyDown={onArrowKey}
      >
        <OnboardingClip key={slide.id} clip={slide.clip} />
        <h2 className="onboarding-title">
          {t(`onboarding.slides.${slide.id}.title`)}
        </h2>
        <p className="onboarding-body">
          {t(`onboarding.slides.${slide.id}.body`)}
        </p>
        <div className="onboarding-footer">
          <div className="onboarding-dots">
            {WELCOME_TOUR_SLIDES.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className="onboarding-dot"
                aria-label={t("onboarding.goToSlide", { n: i + 1 })}
                aria-current={i === index ? "step" : undefined}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
          <div className="onboarding-actions">
            <button
              type="button"
              className="onboarding-button"
              onClick={onSkip}
            >
              {t("onboarding.closeTour")}
            </button>
            <button
              ref={primaryRef}
              type="button"
              className="onboarding-button onboarding-button-primary"
              onClick={isLast ? onStart : () => setIndex(index + 1)}
            >
              {isLast ? t("onboarding.getStarted") : t("onboarding.next")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
