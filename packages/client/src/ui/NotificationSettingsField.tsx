import {
  MAX_VISIBLE_TOASTS_MAX,
  MAX_VISIBLE_TOASTS_MIN,
  NOTIFY_CATEGORIES,
  type NotificationSettings,
  type NotifyCategory,
  type NotifyCategoryPref,
  SOUND_PRESETS,
  type SoundPreset,
} from "@zashiki/shared";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { playNotifySound } from "../lib/notify-sound.js";
import { SettingsRow, SettingsSection, Switch } from "./settings-layout.js";

const MAX_VISIBLE_TOASTS_CHOICES = Array.from(
  { length: MAX_VISIBLE_TOASTS_MAX - MAX_VISIBLE_TOASTS_MIN + 1 },
  (_, i) => MAX_VISIBLE_TOASTS_MIN + i,
);

export interface NotificationSettingsFieldProps {
  value: NotificationSettings;
  /** Persist the whole settings object (the server re-broadcasts it via config.sync). */
  onChange(value: NotificationSettings): void;
  /** Play a preset once. Defaults to the Web Audio synth; injected in tests. */
  previewSound?(preset: SoundPreset): void;
}

/**
 * The Notifications tab's sections: a master switch and how many toasts show at once; then per event an
 * independent "notify" switch, "sound" switch, and sound-preset picker that plays the preset it is set
 * to. Everything is inert while the master is off. Each change persists the whole settings object
 * immediately, without the save bar.
 */
export function NotificationSettingsField({
  value,
  onChange,
  previewSound = playNotifySound,
}: NotificationSettingsFieldProps) {
  const { t } = useTranslation();

  const setCategory = (
    category: NotifyCategory,
    patch: Partial<NotifyCategoryPref>,
  ): void => {
    onChange({
      ...value,
      categories: {
        ...value.categories,
        [category]: { ...value.categories[category], ...patch },
      },
    });
  };

  return (
    <>
      <SettingsSection heading={t("settings.section.notificationsGeneral")}>
        <SettingsRow nameFor="control" name={t("settings.notificationsMaster")}>
          {({ controlId }) => (
            <Switch
              id={controlId}
              checked={value.enabled}
              onChange={(e) =>
                onChange({ ...value, enabled: e.target.checked })
              }
            />
          )}
        </SettingsRow>
        <SettingsRow
          nameFor="control"
          name={t("settings.notificationsMaxVisibleToasts")}
          hint={t("settings.notificationsMaxVisibleToastsHint")}
        >
          {({ controlId, hintId }) => (
            <select
              id={controlId}
              aria-describedby={hintId}
              className="settings-select"
              value={value.maxVisibleToasts}
              disabled={!value.enabled}
              onChange={(e) =>
                onChange({ ...value, maxVisibleToasts: Number(e.target.value) })
              }
            >
              {MAX_VISIBLE_TOASTS_CHOICES.map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          )}
        </SettingsRow>
      </SettingsSection>
      <SettingsSection heading={t("settings.section.notificationsEvents")}>
        <div className="notifications-grid">
          <span className="settings-column-label">
            {t("settings.notificationsEvent")}
          </span>
          <span className="settings-column-label notifications-col">
            {t("settings.notificationsShow")}
          </span>
          <span className="settings-column-label notifications-col">
            {t("settings.notificationsSound")}
          </span>
          <span className="settings-column-label">
            {t("settings.notificationsSoundType")}
          </span>
          {NOTIFY_CATEGORIES.map((category) => {
            const label = t(`settings.notifyCategory.${category}`);
            const pref = value.categories[category];
            return (
              <Fragment key={category}>
                <span className="settings-row-name">{label}</span>
                <Switch
                  aria-label={`${label} — ${t("settings.notificationsShow")}`}
                  checked={pref.notify}
                  disabled={!value.enabled}
                  onChange={(e) =>
                    setCategory(category, { notify: e.target.checked })
                  }
                />
                <Switch
                  aria-label={`${label} — ${t("settings.notificationsSound")}`}
                  checked={pref.sound}
                  disabled={!value.enabled}
                  onChange={(e) =>
                    setCategory(category, { sound: e.target.checked })
                  }
                />
                <select
                  className="settings-select notifications-sound-select"
                  aria-label={`${label} — ${t("settings.notificationsSoundType")}`}
                  value={pref.soundType}
                  disabled={!value.enabled || !pref.sound}
                  onChange={(e) => {
                    const preset = e.target.value as SoundPreset;
                    setCategory(category, { soundType: preset });
                    previewSound(preset);
                  }}
                >
                  {SOUND_PRESETS.map((preset) => (
                    <option key={preset} value={preset}>
                      {t(`settings.soundPreset.${preset}`)}
                    </option>
                  ))}
                </select>
              </Fragment>
            );
          })}
        </div>
      </SettingsSection>
    </>
  );
}
