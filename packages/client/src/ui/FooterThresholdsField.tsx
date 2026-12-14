import type { FooterBand, FooterThresholds } from "@zashiki/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  NumberInput,
  SettingsGroup,
  SettingsRow,
  Switch,
} from "./settings-layout.js";
import { useUnsavedField } from "./unsaved-changes.js";

type IndicatorKey = keyof FooterThresholds;
type BandKey = "warn" | "high" | "crit";

interface IndicatorMeta {
  key: IndicatorKey;
  bands: BandKey[];
  /** Stored value = displayed value × scale (elapsed is edited in hours, stored in ms). */
  scale: number;
  step: number;
  unit: "percent" | "tokens" | "hours";
}

const INDICATORS: IndicatorMeta[] = [
  {
    key: "usagePercent",
    bands: ["warn", "high", "crit"],
    scale: 1,
    step: 1,
    unit: "percent",
  },
  {
    key: "sessionTokens",
    bands: ["warn", "crit"],
    scale: 1,
    step: 100_000,
    unit: "tokens",
  },
  {
    key: "elapsedMs",
    bands: ["crit"],
    scale: 3_600_000,
    step: 1,
    unit: "hours",
  },
];

function bandOf(
  t: FooterThresholds,
  key: IndicatorKey,
  band: BandKey,
): FooterBand {
  return (t[key] as Record<BandKey, FooterBand>)[band];
}

function withBand(
  t: FooterThresholds,
  key: IndicatorKey,
  band: BandKey,
  patch: Partial<FooterBand>,
): FooterThresholds {
  const indicator = {
    ...t[key],
    [band]: { ...bandOf(t, key, band), ...patch },
  };
  return { ...t, [key]: indicator };
}

export interface FooterThresholdsFieldProps {
  value: FooterThresholds;
  onSave(thresholds: FooterThresholds): void;
}

/**
 * Editor for the status-footer severity thresholds: per indicator, per band an on/off switch and a
 * numeric boundary. Edits stay local until saved from the save bar, which pushes the whole object to the
 * server. Disabling a band lets a reading fall through to the next lower enabled band.
 */
export function FooterThresholdsField({
  value,
  onSave,
}: FooterThresholdsFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<FooterThresholds>(value);
  // Follow the persisted value when it changes externally (config.sync from another client).
  const persisted = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the serialized persisted value, not the object identity
  useEffect(() => setDraft(value), [persisted]);

  const dirty = JSON.stringify(draft) !== persisted;
  useUnsavedField("footer-thresholds", dirty, {
    save: () => onSave(draft),
    discard: () => setDraft(value),
  });

  return (
    <SettingsGroup
      name={t("settings.footerThresholds.group")}
      hint={t("settings.footerThresholds.groupHint")}
    >
      {INDICATORS.map((ind) => {
        const indicatorName = t(
          `settings.footerThresholds.indicator.${ind.key}`,
        );
        return (
          <SettingsRow key={ind.key} name={indicatorName}>
            <div className="footer-thresholds-bands">
              {ind.bands.map((band) => {
                const b = bandOf(draft, ind.key, band);
                const bandName = t(`settings.footerThresholds.band.${band}`);
                const label = `${indicatorName} ${bandName}`;
                return (
                  <div key={band} className="footer-thresholds-band">
                    <Switch
                      aria-label={t("settings.footerThresholds.useBand", {
                        indicator: indicatorName,
                        band: bandName,
                      })}
                      checked={b.enabled}
                      onChange={(e) =>
                        setDraft((d) =>
                          withBand(d, ind.key, band, {
                            enabled: e.target.checked,
                          }),
                        )
                      }
                    />
                    <span
                      className={`footer-thresholds-dot is-${band}`}
                      aria-hidden="true"
                    />
                    <span className="footer-thresholds-level">{bandName}</span>
                    <NumberInput
                      unit={t(`settings.footerThresholds.unit.${ind.unit}`)}
                      min={0}
                      step={ind.step}
                      value={b.value / ind.scale}
                      aria-label={label}
                      onChange={(e) => {
                        const shown = Number.parseFloat(e.target.value);
                        if (!Number.isFinite(shown) || shown < 0) return;
                        setDraft((d) =>
                          withBand(d, ind.key, band, {
                            value: Math.round(shown * ind.scale),
                          }),
                        );
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}
