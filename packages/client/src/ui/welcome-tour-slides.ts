import spotWaitingPoster from "@site-media/1-spot-the-waiting-session.jpg";
import spotWaitingClip from "@site-media/1-spot-the-waiting-session.mp4";
import getPingedPoster from "@site-media/2-get-pinged.jpg";
import getPingedClip from "@site-media/2-get-pinged.mp4";
import oneScreenPoster from "@site-media/3-one-screen.jpg";
import oneScreenClip from "@site-media/3-one-screen.mp4";
import backgroundTasksPoster from "@site-media/4-background-tasks.jpg";
import backgroundTasksClip from "@site-media/4-background-tasks.mp4";
import sessionStatsPoster from "@site-media/5-session-stats.jpg";
import sessionStatsClip from "@site-media/5-session-stats.mp4";
import sessionLinksPoster from "@site-media/6-session-links.jpg";
import sessionLinksClip from "@site-media/6-session-links.mp4";
import usageMeterPoster from "@site-media/7-usage-meter.jpg";
import usageMeterClip from "@site-media/7-usage-meter.mp4";
import viewerPoster from "@site-media/8-viewer.jpg";
import viewerClip from "@site-media/8-viewer.mp4";
import pastePreviewPoster from "@site-media/9-paste-preview.jpg";
import pastePreviewClip from "@site-media/9-paste-preview.mp4";

export interface OnboardingClipSource {
  video: string;
  poster: string;
}

export interface WelcomeTourSlide {
  /** Key under `onboarding.slides` for the title and the line below it. */
  id:
    | "spotWaiting"
    | "getPinged"
    | "usageMeter"
    | "oneScreen"
    | "backgroundTasks"
    | "sessionStats"
    | "viewer"
    | "sessionLinks"
    | "pastePreview";
  clip: OnboardingClipSource;
}

export const GET_PINGED_CLIP: OnboardingClipSource = {
  video: getPingedClip,
  poster: getPingedPoster,
};

/** One slide per landing-page feature clip, in the landing page's order. */
export const WELCOME_TOUR_SLIDES: readonly WelcomeTourSlide[] = [
  {
    id: "spotWaiting",
    clip: { video: spotWaitingClip, poster: spotWaitingPoster },
  },
  { id: "getPinged", clip: GET_PINGED_CLIP },
  {
    id: "usageMeter",
    clip: { video: usageMeterClip, poster: usageMeterPoster },
  },
  { id: "oneScreen", clip: { video: oneScreenClip, poster: oneScreenPoster } },
  {
    id: "backgroundTasks",
    clip: { video: backgroundTasksClip, poster: backgroundTasksPoster },
  },
  {
    id: "sessionStats",
    clip: { video: sessionStatsClip, poster: sessionStatsPoster },
  },
  { id: "viewer", clip: { video: viewerClip, poster: viewerPoster } },
  {
    id: "sessionLinks",
    clip: { video: sessionLinksClip, poster: sessionLinksPoster },
  },
  {
    id: "pastePreview",
    clip: { video: pastePreviewClip, poster: pastePreviewPoster },
  },
];
