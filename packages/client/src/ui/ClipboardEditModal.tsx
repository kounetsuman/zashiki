import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  type IndentSetting,
  MAX_SPACE_COUNT,
  MIN_SPACE_COUNT,
} from "../lib/clipboard-edit-indent.js";
import { trimLineEndWhitespace } from "../lib/clipboard-edit-modal.js";
import { canShareText, shareText } from "../lib/share-text.js";
import { editorIndent } from "./editor-indent.js";
import { editorSearch } from "./editor-search-panel.js";
import { useClipboardIndentSetting } from "./useClipboardIndentSetting.js";
import "./ClipboardEditModal.css";

const SPACE_COUNT_OPTIONS = Array.from(
  { length: MAX_SPACE_COUNT - MIN_SPACE_COUNT + 1 },
  (_, i) => MIN_SPACE_COUNT + i,
);

export interface ClipboardEditModalProps {
  /** The just-copied selection, prefilled into the editable editor. */
  text: string;
  /** The selection with the line breaks Claude Code made at the terminal width joined back, if any. */
  joinedText?: string | null;
  /** Current setting; the in-modal switch reflects and flips it (checked = "don't show again"). */
  enabled: boolean;
  onSetEnabled(enabled: boolean): void;
  onClose(): void;
}

/**
 * The CodeMirror editor inside the modal. It reuses the shared find/replace panel ({@link editorSearch})
 * so Ctrl+F searches here too, and the shared Tab / Shift+Tab block indent ({@link editorIndent}).
 * The live indent unit is read through a ref so flipping the radios takes effect without rebuilding
 * the editor.
 */
function ClipboardCodeMirror({
  initialDoc,
  setting,
  viewRef,
  onDocChange,
}: {
  initialDoc: string;
  setting: IndentSetting;
  viewRef: RefObject<EditorView | null>;
  onDocChange: (doc: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const settingRef = useRef(setting);
  settingRef.current = setting;
  const onDocChangeRef = useRef(onDocChange);
  onDocChangeRef.current = onDocChange;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          editorIndent(() => settingRef.current),
          editorSearch(),
          EditorView.updateListener.of((update) => {
            if (update.docChanged)
              onDocChangeRef.current(update.state.doc.toString());
          }),
          basicSetup,
          oneDark,
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": { overflow: "auto" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    view.focus();
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [initialDoc, viewRef]);

  return <div className="clip-edit-cm" ref={hostRef} />;
}

/**
 * A scratchpad for the just-copied selection so a hard-wrapped one-liner can be rejoined by hand and
 * re-copied manually before pasting, or handed to the macOS share sheet. The dialog never writes to
 * the clipboard itself: the close button, Escape, and backdrop all dismiss without touching it.
 */
export function ClipboardEditModal({
  text,
  joinedText = null,
  enabled,
  onSetEnabled,
  onClose,
}: ClipboardEditModalProps) {
  const { t } = useTranslation();
  const { setting, setSetting } = useClipboardIndentSetting();
  const [initialDoc] = useState(() => trimLineEndWhitespace(text));
  const [joinedDoc] = useState(() =>
    joinedText === null ? null : trimLineEndWhitespace(joinedText),
  );
  const [showingJoined, setShowingJoined] = useState(false);
  const onDocChange = (doc: string): void =>
    setShowingJoined(doc === joinedDoc);
  const viewRef = useRef<EditorView | null>(null);
  const canJoin = joinedDoc !== null && joinedDoc !== initialDoc;

  const toggleJoined = (): void => {
    const view = viewRef.current;
    if (view === null || joinedDoc === null) return;
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: showingJoined ? initialDoc : joinedDoc,
      },
    });
    view.focus();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: overlay only captures outside clicks (Escape is handled by the dialog onKeyDown)
    // biome-ignore lint/a11y/noStaticElementInteractions: receiver for outside clicks, not an interactive widget
    <div className="clip-edit-backdrop" onClick={onClose}>
      <div
        className="clip-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("clipboardEdit.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Skip when the editor already consumed Escape (e.g. closing the open search panel), so the
          // first Escape only dismisses the panel and a second one closes the modal.
          if (e.key === "Escape" && !e.defaultPrevented) onClose();
          e.stopPropagation();
        }}
      >
        <h2 className="clip-edit-title">{t("clipboardEdit.title")}</h2>
        <p className="clip-edit-desc">{t("clipboardEdit.description")}</p>
        <div className="clip-edit-editor">
          <ClipboardCodeMirror
            initialDoc={initialDoc}
            setting={setting}
            viewRef={viewRef}
            onDocChange={onDocChange}
          />
        </div>
        <div className="clip-edit-indent">
          <span className="clip-edit-indent-label">
            {t("clipboardEdit.indent.label")}
          </span>
          <label>
            <input
              type="radio"
              name="clip-edit-indent-kind"
              checked={!setting.useTab}
              onChange={() => setSetting({ ...setting, useTab: false })}
            />
            <span>{t("clipboardEdit.indent.spaces")}</span>
          </label>
          <label>
            <input
              type="radio"
              name="clip-edit-indent-kind"
              checked={setting.useTab}
              onChange={() => setSetting({ ...setting, useTab: true })}
            />
            <span>{t("clipboardEdit.indent.tab")}</span>
          </label>
          {!setting.useTab && (
            <label className="clip-edit-indent-size">
              <span>{t("clipboardEdit.indent.width")}</span>
              <select
                value={setting.spaceCount}
                onChange={(e) =>
                  setSetting({
                    ...setting,
                    spaceCount: Number.parseInt(e.target.value, 10),
                  })
                }
              >
                {SPACE_COUNT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label className="clip-edit-never">
          <input
            type="checkbox"
            checked={!enabled}
            onChange={(e) => onSetEnabled(!e.target.checked)}
          />
          <span>{t("clipboardEdit.neverShow")}</span>
        </label>
        <div className="clip-edit-actions">
          {canJoin && (
            <button
              type="button"
              className="clip-edit-join"
              aria-pressed={showingJoined}
              onClick={toggleJoined}
            >
              {showingJoined
                ? t("clipboardEdit.unjoinWraps")
                : t("clipboardEdit.joinWraps")}
            </button>
          )}
          {canShareText() && (
            <button
              type="button"
              className="clip-edit-share"
              onClick={(e) => {
                const view = viewRef.current;
                if (view === null) return;
                void shareText(
                  view.state.doc.toString(),
                  e.currentTarget.getBoundingClientRect(),
                );
              }}
            >
              {t("clipboardEdit.share")}
            </button>
          )}
          <button type="button" className="clip-edit-close" onClick={onClose}>
            {t("clipboardEdit.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
