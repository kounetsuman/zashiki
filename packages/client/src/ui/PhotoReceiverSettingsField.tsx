import type { PhotosReceiver } from "@zashiki/shared";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  PHOTO_SHORTCUT_URL,
  photoSetupText,
  qrModules,
} from "../lib/photo-receiver.js";
import "./PhotoReceiverSettingsField.css";

/** How long the renew button waits for its second click. */
const RENEW_CONFIRM_MS = 4000;

export interface PhotoReceiverSettingsFieldProps {
  receiver: PhotosReceiver | null;
  shortcutUrl?: string | null;
  onSetEnabled(enabled: boolean): void;
  onRenewToken(): void;
}

/**
 * Turns on receiving photos from an iPhone, says whether it is listening, and shows the two QR codes
 * the iPhone needs: one adds the Shortcut, the other gives it the address and the token.
 */
export function PhotoReceiverSettingsField({
  receiver,
  shortcutUrl = PHOTO_SHORTCUT_URL,
  onSetEnabled,
  onRenewToken,
}: PhotoReceiverSettingsFieldProps) {
  const { t } = useTranslation();
  const hintId = useId();
  const state = receiver?.state ?? "off";
  const [renewArmed, setRenewArmed] = useState(false);
  useEffect(() => {
    if (!renewArmed) return;
    const timer = setTimeout(() => setRenewArmed(false), RENEW_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [renewArmed]);

  const url = receiver?.url;
  const token = receiver?.token;
  const setup =
    state === "open" && url !== undefined && token !== undefined
      ? photoSetupText(url, token)
      : null;

  return (
    <div className="settings-field settings-field-column photo-receiver">
      <label className="settings-field settings-toggle">
        <input
          type="checkbox"
          checked={state !== "off"}
          aria-describedby={hintId}
          onChange={(e) => onSetEnabled(e.target.checked)}
        />
        <span className="settings-label">{t("photoReceiver.enable")}</span>
      </label>
      <span
        id={hintId}
        className="settings-hint"
        role={
          state === "no_tailscale" || state === "failed" ? "status" : undefined
        }
      >
        {t(`photoReceiver.state.${state}`, { url: url ?? "" })}
      </span>
      {setup !== null && (
        <>
          <div className="photo-receiver-codes">
            {shortcutUrl !== null && (
              <QrCard
                text={shortcutUrl}
                step={t("photoReceiver.stepShortcut")}
              />
            )}
            <QrCard text={setup} step={t("photoReceiver.stepSetup")} />
          </div>
          <span className="settings-hint">{t("photoReceiver.tokenHint")}</span>
          <button
            type="button"
            className="settings-save photo-receiver-renew"
            onClick={() => {
              if (renewArmed) {
                setRenewArmed(false);
                onRenewToken();
              } else {
                setRenewArmed(true);
              }
            }}
          >
            {renewArmed
              ? t("photoReceiver.renewConfirm")
              : t("photoReceiver.renew")}
          </button>
        </>
      )}
    </div>
  );
}

function QrCard({ text, step }: { text: string; step: string }) {
  return (
    <figure className="photo-receiver-code">
      <QrCode text={text} label={step} />
      <figcaption>{step}</figcaption>
    </figure>
  );
}

/** A QR code drawn as one SVG path, black on a white quiet zone so phone cameras read it in dark mode too. */
function QrCode({ text, label }: { text: string; label: string }) {
  const modules = useMemo(() => qrModules(text), [text]);
  const margin = 4;
  const size = modules.length + margin * 2;
  const path = modules
    .flatMap((row, y) =>
      row.flatMap((dark, x) =>
        dark ? [`M${x + margin} ${y + margin}h1v1h-1z`] : [],
      ),
    )
    .join("");
  return (
    <svg
      className="photo-receiver-qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
