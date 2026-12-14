import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { getHelpTopics, HELP_CATEGORIES } from "../help/help-content.js";
import {
  filterTopics,
  groupTopics,
  type HelpCategoryDef,
  type HelpTopic,
} from "../help/help-model.js";
import { Highlighted, MarkdownView } from "../help/MarkdownView.js";
import { Modal } from "./Modal.js";
import {
  ModalSection,
  ModalTabNav,
  ModalTabPanel,
  TABBED_MODAL_CLASS,
  useModalTabs,
} from "./modal-tabs.js";
import "./HelpModal.css";

export interface HelpModalProps {
  /** The help topics to display (defaults to the bundled content for the active locale). Replaceable in tests. */
  topics?: readonly HelpTopic[];
  /** Category classification (defaults to HELP_CATEGORIES). Replaceable in tests. */
  categories?: readonly HelpCategoryDef[];
  /** Dismiss the modal (Escape, backdrop click, or the close button). */
  onClose(): void;
}

function TopicList({
  topics,
  query,
}: {
  topics: readonly HelpTopic[];
  query: string;
}) {
  return topics.map((topic) => (
    <ModalSection
      key={topic.id}
      heading={<Highlighted text={topic.title} query={query} />}
    >
      <MarkdownView source={topic.body} query={query} />
    </ModalSection>
  ));
}

/**
 * User-facing help as a modal in the Settings layout: the right-hand tabs are the help categories and
 * each page lists the selected category's topics (from content/<locale>/*.md), titled on the left with
 * the body on the right. A non-empty search box, above the pages, replaces the category page with the
 * cross-category matches. Filtering commits per keystroke, except mid-IME-composition it holds until
 * `compositionend` so the query reflects confirmed text rather than intermediate romaji/kana.
 */
export function HelpModal({
  topics,
  categories = HELP_CATEGORIES,
  onClose,
}: HelpModalProps) {
  const { t, i18n } = useTranslation();
  const localizedTopics = useMemo(
    () => topics ?? getHelpTopics(i18n.language),
    [topics, i18n.language],
  );
  const groups = useMemo(
    () => groupTopics(localizedTopics, categories),
    [localizedTopics, categories],
  );
  const tabs = groups.map((g) => ({ id: g.id, label: t(g.titleKey) }));
  const selectedTabState = useModalTabs<string>(groups[0]?.id ?? "");
  // The selected category can drop out when the topics are reloaded (e.g. a language change).
  const tabState = groups.some((g) => g.id === selectedTabState.active)
    ? selectedTabState
    : { ...selectedTabState, active: groups[0]?.id ?? "" };
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const composing = useRef(false);
  const searching = query.trim() !== "";

  const selectCategory = (id: string) => {
    setInput("");
    setQuery("");
    tabState.select(id, !searching);
  };

  const results = searching ? filterTopics(localizedTopics, query) : [];

  return (
    <Modal
      title={t("view.help")}
      closeLabel={t("help.close")}
      onClose={onClose}
      className={`${TABBED_MODAL_CLASS} help-modal`}
    >
      <div className="modal-main">
        <ModalTabNav
          tabs={tabs}
          active={searching ? null : tabState.active}
          idPrefix="help"
          onSelect={selectCategory}
        />
        <div className="help-content">
          <div className="help-search-bar">
            <input
              className="help-search"
              type="text"
              aria-label={t("help.search")}
              placeholder={t("help.search")}
              value={input}
              onChange={(e) => {
                const value = e.target.value;
                setInput(value);
                if (!composing.current) setQuery(value);
              }}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(e) => {
                composing.current = false;
                const value = e.currentTarget.value;
                setInput(value);
                setQuery(value);
              }}
            />
          </div>
          <div className="modal-tab-panels">
            {searching ? (
              <ModalTabPanel
                title={
                  <span aria-live="polite">
                    {t("help.resultCount", { count: results.length })}
                  </span>
                }
              >
                {results.length === 0 ? (
                  <p className="help-empty">{t("help.noResults")}</p>
                ) : (
                  <TopicList topics={results} query={query} />
                )}
              </ModalTabPanel>
            ) : (
              groups.map((g) => (
                <ModalTabPanel
                  key={g.id}
                  title={t(g.titleKey)}
                  tab={{ id: g.id, state: tabState, idPrefix: "help" }}
                >
                  <TopicList topics={g.topics} query="" />
                </ModalTabPanel>
              ))
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
