import { describe, expect, it } from "vitest";

import en from "../i18n/locales/en.json";
import ja from "../i18n/locales/ja.json";
import { NAMED_ICONS } from "../ui/SessionStateIcons.js";
import { VIEW_DEFS } from "../ui/views.js";
import { HELP_CLIPS } from "./help-clips.js";
import { getHelpTopics, HELP_CATEGORIES } from "./help-content.js";

// Hiragana, katakana, and CJK ideographs — used to assert per-locale content.
const HAS_JP = /[぀-ヿ㐀-鿿]/;

describe("getHelpTopics", () => {
  it("exposes the same set of topic ids in every locale", () => {
    const jaIds = getHelpTopics("ja")
      .map((t) => t.id)
      .sort();
    const enIds = getHelpTopics("en")
      .map((t) => t.id)
      .sort();
    expect(jaIds.length).toBeGreaterThan(0);
    expect(enIds).toEqual(jaIds);
  });

  it("serves Japanese content for ja and English (no Japanese) for en", () => {
    const ja = getHelpTopics("ja");
    const en = getHelpTopics("en");
    expect(ja.some((t) => HAS_JP.test(t.title))).toBe(true);
    expect(en.every((t) => !HAS_JP.test(t.title))).toBe(true);
    expect(en.every((t) => !HAS_JP.test(t.body))).toBe(true);
  });

  it("treats any non-Japanese locale as English (fallback)", () => {
    expect(getHelpTopics("en-US")).toBe(getHelpTopics("en"));
    expect(getHelpTopics("fr")).toBe(getHelpTopics("en"));
    expect(getHelpTopics("")).toBe(getHelpTopics("en"));
  });

  it("resolves any ja-* tag to Japanese", () => {
    expect(getHelpTopics("ja-JP")).toBe(getHelpTopics("ja"));
  });

  it("provides every category-referenced topic in both locales", () => {
    const referenced = HELP_CATEGORIES.flatMap((c) => c.topicIds);
    for (const locale of ["ja", "en"]) {
      const ids = new Set(getHelpTopics(locale).map((t) => t.id));
      for (const id of referenced) expect(ids.has(id)).toBe(true);
    }
  });
});

describe("view-switch shortcuts in the Help", () => {
  for (const topicId of ["keybindings", "navigation"]) {
    for (const locale of ["ja", "en"]) {
      it(`lists every VIEW_DEFS shortcut in ${topicId} (${locale})`, () => {
        const body =
          getHelpTopics(locale).find((t) => t.id === topicId)?.body ?? "";
        for (const def of VIEW_DEFS) {
          expect(body).toContain(
            `\`Ctrl+Alt+${def.shortcutKey.toUpperCase()}\``,
          );
        }
      });
    }
  }
});

describe("icons in the Help", () => {
  for (const locale of ["ja", "en"]) {
    it(`names only icons the app can draw (${locale})`, () => {
      for (const topic of getHelpTopics(locale)) {
        for (const m of topic.body.matchAll(/:icon:([a-z_]+):/g)) {
          expect(Object.keys(NAMED_ICONS)).toContain(m[1]);
        }
      }
    });

    it(`explains every session-list icon in session-list (${locale})`, () => {
      const body =
        getHelpTopics(locale).find((t) => t.id === "session-list")?.body ?? "";
      for (const name of Object.keys(NAMED_ICONS)) {
        expect(body).toContain(`:icon:${name}:`);
      }
    });
  }
});

describe("the subagent row in the Help", () => {
  for (const locale of ["ja", "en"]) {
    it(`calls its marker the chevron the Timeline draws (${locale})`, () => {
      const body =
        getHelpTopics(locale).find((t) => t.id === "session")?.body ?? "";
      expect(body).toContain("›");
      expect(body).not.toContain("▸");
    });
  }
});

describe("the repeated failure notice in the Help", () => {
  for (const [locale, strings] of [
    ["ja", ja],
    ["en", en],
  ] as const) {
    it(`names its button as the Timeline labels it (${locale})`, () => {
      const body =
        getHelpTopics(locale).find((t) => t.id === "session")?.body ?? "";
      expect(body).toContain(`**${strings.sessionStats.goToRow}**`);
    });
  }
});

describe("the Timeline search in the Help", () => {
  for (const [locale, strings] of [
    ["ja", ja],
    ["en", en],
  ] as const) {
    it(`gives its shortcut under keybindings and says what shows when nothing matches (${locale})`, () => {
      const topic = (id: string) =>
        getHelpTopics(locale).find((t) => t.id === id)?.body ?? "";
      expect(topic("keybindings")).toContain("`Cmd+K`");
      expect(topic("session")).toContain("`Cmd+K`");
      expect(topic("session")).toContain(
        `**${strings.sessionSearch.noMatches}**`,
      );
    });
  }
});

describe("clips in the Help", () => {
  it("names only clips that exist, and the same clips in every locale", () => {
    const names = (locale: string) =>
      getHelpTopics(locale).flatMap((t) =>
        [...t.body.matchAll(/^:clip:([a-z0-9/-]+):$/gm)].map(
          (m) => `${t.id}:${m[1]}`,
        ),
      );
    const en = names("en");
    expect(en.length).toBeGreaterThan(0);
    expect(names("ja")).toEqual(en);
    for (const entry of en) {
      expect(Object.keys(HELP_CLIPS)).toContain(entry.split(":")[1]);
    }
  });
});
