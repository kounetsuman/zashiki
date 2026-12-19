import { PHOTO_SHELF_SIZE, photoPasteNumber } from "@zashiki/shared";
import { useTranslation } from "react-i18next";
import "./PhotoShelf.css";
import type { PhotoShelf as PhotoShelfModel } from "./usePhotoShelf.js";

/** The bar above the prompt that pastes the newest photos of the watched folder. */
export function PhotoShelf({
  shelf,
  thumbnailUrl,
}: {
  shelf: PhotoShelfModel;
  thumbnailUrl(name: string, arrivedMs: number): string;
}) {
  const { t } = useTranslation();
  const selectedCount = shelf.selection.selected.length;
  return (
    <section className="photo-shelf" aria-label={t("photoShelf.label")}>
      <div className="photo-shelf-head">
        <div className="photo-shelf-titles">
          <p className="photo-shelf-title">
            {shelf.arrivedCount > 0
              ? t("photoShelf.title", { count: shelf.arrivedCount })
              : t("photoShelf.recentTitle")}
          </p>
          <p className="photo-shelf-sub">
            {shelf.failed
              ? t("photoShelf.failed")
              : t("photoShelf.subtitle", {
                  folder: shelf.folder,
                  count: PHOTO_SHELF_SIZE,
                })}
          </p>
        </div>
        <button
          type="button"
          className="photo-shelf-ignore"
          onClick={shelf.ignore}
        >
          {t("photoShelf.ignore")}
        </button>
        <button
          type="button"
          className="photo-shelf-paste"
          onClick={shelf.paste}
          disabled={selectedCount === 0 || shelf.pasting}
          aria-keyshortcuts="Meta+Shift+V"
        >
          {t("photoShelf.paste", { count: selectedCount })}
          <kbd className="photo-shelf-kbd">⌘⇧V</kbd>
        </button>
      </div>
      <ul className="photo-shelf-row">
        {shelf.photos.map((photo) => {
          const number = photoPasteNumber(shelf.selection, photo.name);
          return (
            <li key={photo.name} className="photo-shelf-item">
              <button
                type="button"
                className="photo-shelf-thumb"
                aria-pressed={number !== null}
                aria-label={photo.name}
                title={photo.name}
                data-selected={number !== null}
                onClick={() => shelf.toggle(photo.name)}
              >
                <img
                  src={thumbnailUrl(photo.name, photo.arrivedMs)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                />
                <span className="photo-shelf-check" aria-hidden="true">
                  {number ?? ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
