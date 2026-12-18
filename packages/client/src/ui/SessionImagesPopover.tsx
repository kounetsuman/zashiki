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
import { FooterPopover } from "./FooterPopover.js";

import "./SessionImagesPopover.css";

const TAB_LABEL_KEYS = {
  pasted: "footer.images.tabPasted",
  ai_referenced: "footer.images.tabAiReferenced",
} as const satisfies Record<SessionImageTab, string>;

const EMPTY_KEYS = {
  pasted: "footer.images.emptyPasted",
  ai_referenced: "footer.images.emptyAiReferenced",
} as const satisfies Record<SessionImageTab, string>;

export interface SessionImagesPopoverProps {
  images: readonly SessionImage[];
  imageUrl(key: string): string;
  onOpen(image: SessionImage): void;
  onClose(): void;
}

/** The active Claude Session's images as thumbnails, newest first; one opens in the Viewer. */
export function SessionImagesPopover({
  images,
  imageUrl,
  onOpen,
  onClose,
}: SessionImagesPopoverProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<SessionImageTab>("pasted");
  const counts = imageTabCounts(images);
  const tabImages = imagesInTab(images, tab);

  return (
    <FooterPopover
      icon="image"
      title={t("footer.images.title")}
      closeLabel={t("footer.images.close")}
      tabs={SESSION_IMAGE_TABS.map((each) => ({
        id: each,
        label: t(TAB_LABEL_KEYS[each]),
        count: counts[each],
      }))}
      tab={tab}
      onTab={(each) => setTab(each)}
      onClose={onClose}
    >
      {tabImages.length === 0 ? (
        <p className="fp-empty">{t(EMPTY_KEYS[tab])}</p>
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
    </FooterPopover>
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
