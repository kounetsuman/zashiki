import MarkdownIt from "markdown-it";

import { isWebLink } from "../lib/web-url.js";
import { type Frontmatter, splitFrontmatter } from "./frontmatter.js";
import { remoteImageHost } from "./remote-host.js";
import { parseWikiLink, resolveWikiLink, type WikiLink } from "./wiki-link.js";

type Markdown = InstanceType<typeof MarkdownIt>;

const TASK_MARKER = /^\[([ xX])\][ \u00A0]/;

const taskLists = (md: Markdown) => {
  md.core.ruler.after("inline", "task-list-items", (state) => {
    const { tokens } = state;
    for (let i = 2; i < tokens.length; i++) {
      const inline = tokens[i];
      const paragraph = tokens[i - 1];
      const listItem = tokens[i - 2];
      if (
        inline?.type !== "inline" ||
        paragraph?.type !== "paragraph_open" ||
        listItem?.type !== "list_item_open"
      ) {
        continue;
      }
      const match = TASK_MARKER.exec(inline.content);
      if (!match) continue;

      const checked = match[1] !== " ";
      const checkbox = new state.Token("html_inline", "", 0);
      checkbox.content = `<input class="task-list-item-checkbox" type="checkbox" disabled${
        checked ? " checked" : ""
      }>`;

      const firstText = inline.children?.[0];
      if (firstText?.type === "text") {
        firstText.content = firstText.content.replace(TASK_MARKER, "");
      }
      inline.content = inline.content.replace(TASK_MARKER, "");
      inline.children?.unshift(checkbox);

      listItem.attrJoin("class", "task-list-item");
    }
  });
};

const mermaidFences = (md: Markdown) => {
  const defaultFence =
    md.renderer.rules.fence ??
    ((tokens, idx, options, _env, self) =>
      self.renderToken(tokens, idx, options));
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token === undefined)
      return defaultFence(tokens, idx, options, env, self);
    const language = token.info.trim().split(/\s+/)[0]?.toLowerCase();
    if (language !== "mermaid")
      return defaultFence(tokens, idx, options, env, self);
    return `<div class="viewer-mermaid"><pre><code class="language-mermaid">${md.utils.escapeHtml(
      token.content,
    )}</code></pre></div>\n`;
  };
};

/**
 * The desktop window refuses to leave the app in place, so a web link has to open a new window,
 * which the app hands to the default browser.
 */
const webLinksInNewWindow = (md: Markdown) => {
  const defaultLinkOpen =
    md.renderer.rules.link_open ??
    ((tokens, idx, options, _env, self) =>
      self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token !== undefined && isWebLink(String(token.attrGet("href") ?? ""))) {
      token.attrSet("target", "_blank");
      token.attrSet("rel", "noopener noreferrer");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
};

export interface RenderMarkdownOptions {
  /** Remote image sources the user has asked to load; every other remote image stays a button. */
  loadedRemoteImages?: ReadonlySet<string>;
  /** Tooltip of a remote image's load button, which otherwise shows the source URL. */
  remoteImageLabel?: (host: string) => string;
  /** Repo-relative path of the file being rendered; wiki links prefer targets in its folder. */
  relPath?: string;
  /**
   * Repo-relative paths wiki links resolve against: undefined while they load (links render
   * without a target), null when the file has none (every link renders unresolved).
   */
  wikiLinkFiles?: readonly string[] | null;
  /** Tooltip of a wiki link that names no file. */
  wikiLinkMissingLabel?: (target: string) => string;
}

const remoteImages = (md: Markdown) => {
  const defaultImage = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = String(token?.attrGet("src") ?? "");
    const host = remoteImageHost(src);
    const { loadedRemoteImages, remoteImageLabel } = (env ??
      {}) as RenderMarkdownOptions;
    if (
      token === undefined ||
      host === null ||
      loadedRemoteImages?.has(src) === true
    ) {
      return defaultImage
        ? defaultImage(tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options);
    }
    const { escapeHtml } = md.utils;
    const alt = self.renderInlineAsText(token.children ?? [], options, env);
    const title = remoteImageLabel?.(host) ?? src;
    return `<button type="button" class="viewer-remote-image" data-remote-src="${escapeHtml(src)}" title="${escapeHtml(title)}"><span class="material-symbols-outlined" aria-hidden="true">image</span><span class="viewer-remote-image-alt">${escapeHtml(
      alt,
    )}</span><span class="viewer-remote-image-host">${escapeHtml(host)}</span></button>`;
  };
};

const WIKI_LINK = /^!?\[\[([^[\]\n]+)\]\]/;

const wikiLinks = (md: Markdown) => {
  md.inline.ruler.before("link", "wiki_link", (state, silent) => {
    const start = state.src.charCodeAt(state.pos);
    if (start !== 0x5b /* [ */ && start !== 0x21 /* ! */) return false;
    // Inside a link's text a wiki link would nest one link in another.
    if (silent || state.linkLevel > 0) return false;
    const match = WIKI_LINK.exec(state.src.slice(state.pos));
    const link = match === null ? null : parseWikiLink(match[1] ?? "");
    if (match === null || link === null) return false;
    const token = state.push("wiki_link", "", 0);
    token.meta = { link };
    state.pos += match[0].length;
    return true;
  });
  md.renderer.rules.wiki_link = (tokens, idx, _options, env) => {
    const link = (tokens[idx]?.meta as { link?: WikiLink } | undefined)?.link;
    if (link === undefined) return "";
    const { escapeHtml } = md.utils;
    const { relPath, wikiLinkFiles, wikiLinkMissingLabel } = (env ??
      {}) as RenderMarkdownOptions;
    const text =
      link.label ??
      (link.heading === null
        ? link.target
        : `${link.target} › ${link.heading}`);
    const content = `<span class="material-symbols-outlined" aria-hidden="true">description</span>${escapeHtml(text)}`;
    if (wikiLinkFiles === undefined)
      return `<a class="viewer-wikilink" href="#">${content}</a>`;
    const path =
      wikiLinkFiles === null
        ? null
        : resolveWikiLink(link.target, relPath ?? "", wikiLinkFiles);
    if (path === null) {
      const title = wikiLinkMissingLabel?.(link.target) ?? link.target;
      return `<span class="viewer-wikilink viewer-wikilink-unresolved" title="${escapeHtml(title)}">${content}</span>`;
    }
    return `<a class="viewer-wikilink" href="#" data-wiki-path="${escapeHtml(path)}" title="${escapeHtml(path)}">${content}</a>`;
  };
};

const renderer = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
})
  .use(taskLists)
  .use(mermaidFences)
  .use(webLinksInNewWindow)
  .use(remoteImages)
  .use(wikiLinks);

function renderFrontmatter(frontmatter: Frontmatter): string {
  const { escapeHtml } = renderer.utils;
  if (frontmatter.kind === "raw")
    return `<pre class="viewer-frontmatter viewer-frontmatter-raw">${escapeHtml(frontmatter.text)}</pre>\n`;
  const rows = frontmatter.properties.map(({ key, value }) => {
    const cell = Array.isArray(value)
      ? value
          .map(
            (item) =>
              `<span class="viewer-frontmatter-chip">${escapeHtml(item)}</span>`,
          )
          .join("")
      : escapeHtml(value);
    return `<tr><th scope="row">${escapeHtml(key)}</th><td>${cell}</td></tr>`;
  });
  return `<table class="viewer-frontmatter"><tbody>${rows.join("")}</tbody></table>\n`;
}

export function renderMarkdown(
  source: string,
  options: RenderMarkdownOptions = {},
): string {
  const { frontmatter, body } = splitFrontmatter(source);
  const head = frontmatter === null ? "" : renderFrontmatter(frontmatter);
  return head + renderer.render(body, { ...options });
}
