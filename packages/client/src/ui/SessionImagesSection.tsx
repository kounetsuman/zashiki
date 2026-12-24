import type { SessionImage, SessionImageTab } from "@zashiki/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  fmtImageTime,
  imageCaption,
  imagesInTab,
  imageTabCounts,
  SESSION_IMAGE_TABS,
} from "../session/session-images.js";
import { SessionInfoSection } from "./SessionInfoSection.js";

import "./SessionImagesSection.css";

const TAB_LABEL_KEYS = {
  pasted: "footer.images.tabPasted",
  ai_referenced: "footer.images.tabAiReferenced",
} as const satisfies Record<SessionImageTab, string>;

const EMPTY_KEYS = {
  pasted: "footer.images.emptyPasted",
  ai_referenced: "footer.images.emptyAiReferenced",
} as const satisfies Record<SessionImageTab, string>;

export interface SessionImagesSectionProps {
  images: readonly SessionImage[];
  imageUrl(key: string): string;
  onOpen(image: SessionImage): void;
}

/** The active Claude Session's images as thumbnails, newest first; one opens in the Viewer. */
export function SessionImagesSection({
  images,
  imageUrl,
  onOpen,
}: SessionImagesSectionProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<SessionImageTab>("pasted");
  const counts = imageTabCounts(images);
  const tabImages = imagesInTab(images, tab);

  return (
    <SessionInfoSection
      tabs={SESSION_IMAGE_TABS.map((each) => ({
        id: each,
        label: t(TAB_LABEL_KEYS[each]),
        count: counts[each],
      }))}
      tab={tab}
      onTab={(each) => setTab(each)}
    >
      {tabImages.length === 0 ? (
        <p className="sis-empty">{t(EMPTY_KEYS[tab])}</p>
      ) : (
        <ul className="si-grid">
          {tabImages.map((image) => (
            <ImageTile
              key={image.key}
              image={image}
              src={imageUrl(image.key)}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </SessionInfoSection>
  );
}

function ImageTile({
  image,
  src,
  onOpen,
}: {
  image: SessionImage;
  src: string;
  onOpen(image: SessionImage): void;
}) {
  const { t } = useTranslation();
  const caption = imageCaption(image);
  const time = fmtImageTime(image.timestamp);
  return (
    <li className="si-tile">
      <button
        type="button"
        className="si-thumb"
        aria-label={t("footer.images.open", {
          name: caption || t("footer.images.title"),
        })}
        onClick={() => onOpen(image)}
      >
        <img src={src} alt="" loading="lazy" />
      </button>
      <span className="si-caption">
        <span className="si-name" title={caption}>
          {caption}
        </span>
        <span className="si-time">{time}</span>
      </span>
    </li>
  );
}
