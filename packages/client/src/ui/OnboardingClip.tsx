import type { OnboardingClipSource } from "./welcome-tour-slides.js";

function prefersReducedMotion(): boolean {
  return (
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  );
}

/**
 * The muted, looping clip at the top of an onboarding card. With reduced motion it shows the still
 * poster instead. Mount it with a `key` per clip so switching slides loads only the new one.
 */
export function OnboardingClip({ clip }: { clip: OnboardingClipSource }) {
  return (
    <div className="onboarding-clip" aria-hidden="true">
      {prefersReducedMotion() ? (
        <img className="onboarding-clip-media" src={clip.poster} alt="" />
      ) : (
        <video
          className="onboarding-clip-media"
          src={clip.video}
          poster={clip.poster}
          muted
          loop
          autoPlay
          playsInline
        />
      )}
    </div>
  );
}
