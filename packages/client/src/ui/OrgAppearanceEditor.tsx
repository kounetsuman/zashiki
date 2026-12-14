import {
  ORG_ALIAS_MAX_CHARS,
  resolveOrgColor,
  resolveOrgName,
} from "@zashiki/shared";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";

import { UnsavedField } from "./unsaved-changes.js";

export interface OrgAppearanceEditorProps {
  /** Orgs to list (display order from state.sync). */
  orgs: string[];
  /** org → explicit color from repos.conf (absent falls back to the automatic hash color). */
  colors: Record<string, string>;
  /** org → explicit alias from repos.conf (absent falls back to the org identity). */
  aliases: Record<string, string>;
  /** Set an org's color (a blank value resets to the automatic color). */
  onSaveColor(org: string, color: string): void;
  /** Set an org's alias (a blank value resets to the org identity). */
  onSaveAlias(org: string, alias: string): void;
}

/** `<input type="color">` accepts only `#rrggbb`; expand a `#rgb` shorthand and reject anything else. */
function toHexInputValue(color: string): string {
  const short = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(color);
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#000000";
}

/**
 * A per-org appearance editor for the SETTINGS → Organizations tab: one row per org with a native color
 * picker (and a reset-to-automatic button while a color is set) plus an alias field. The color persists
 * on blur (so dragging across the picker does not fire a write per intermediate value); the alias is a
 * draft saved from the save bar. Clearing either resets it. The rendered name and swatch follow the
 * stored values, which update via state.sync.
 */
export function OrgAppearanceEditor({
  orgs,
  colors,
  aliases,
  onSaveColor,
  onSaveAlias,
}: OrgAppearanceEditorProps) {
  const { t } = useTranslation();
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const [colorDrafts, setColorDrafts] = useState<Record<string, string>>({});

  if (orgs.length === 0) {
    return (
      <span className="settings-row-hint">
        {t("settings.orgAppearanceEmpty")}
      </span>
    );
  }
  return (
    <div className="settings-org-appearance">
      <span className="settings-column-label">
        {t("settings.orgColumnOrg")}
      </span>
      <span className="settings-column-label">
        {t("settings.orgColumnColor")}
      </span>
      <span className="settings-column-label">
        {t("settings.orgColumnAlias")}
      </span>
      {orgs.map((org) => {
        const name = resolveOrgName(org, aliases);
        const storedAlias = aliases[org] ?? "";
        const aliasDraft = aliasDrafts[org] ?? storedAlias;
        const storedColor = toHexInputValue(resolveOrgColor(org, colors));
        const colorValue = colorDrafts[org] ?? storedColor;
        const automatic = colors[org] === undefined;
        return (
          <Fragment key={org}>
            <span
              className="settings-org-appearance-name"
              title={name}
              style={{ color: resolveOrgColor(org, colors) }}
            >
              {name}
            </span>
            <span className="settings-org-color-cell">
              <input
                type="color"
                className="settings-org-color"
                aria-label={t("settings.orgColorLabel", { org: name })}
                value={colorValue}
                onChange={(e) =>
                  setColorDrafts((d) => ({ ...d, [org]: e.target.value }))
                }
                onBlur={() => {
                  if (colorValue !== storedColor) onSaveColor(org, colorValue);
                }}
              />
              {automatic ? (
                <span className="settings-value-text">
                  {t("settings.orgColorAuto")}
                </span>
              ) : (
                <button
                  type="button"
                  className="settings-button-ghost"
                  onClick={() => {
                    setColorDrafts(({ [org]: _drop, ...rest }) => rest);
                    onSaveColor(org, "");
                  }}
                >
                  {t("settings.orgColorReset")}
                </button>
              )}
            </span>
            <input
              type="text"
              className="settings-input settings-org-alias"
              aria-label={t("settings.orgAliasLabel", { org })}
              value={aliasDraft}
              placeholder={t("settings.orgAliasPlaceholder")}
              maxLength={ORG_ALIAS_MAX_CHARS}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) =>
                setAliasDrafts((d) => ({ ...d, [org]: e.target.value }))
              }
            />
            <UnsavedField
              id={`org-alias:${org}`}
              dirty={aliasDraft.trim() !== storedAlias}
              save={() => onSaveAlias(org, aliasDraft.trim())}
              discard={() =>
                setAliasDrafts(({ [org]: _drop, ...rest }) => rest)
              }
            />
          </Fragment>
        );
      })}
    </div>
  );
}
