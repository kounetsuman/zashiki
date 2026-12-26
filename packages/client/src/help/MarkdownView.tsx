import { Fragment } from "react";

import { NAMED_ICONS, NamedIcon } from "../ui/SessionStateIcons.js";
import { HELP_CLIPS } from "./help-clips.js";
import {
  type InlineSpan,
  type MarkdownBlock,
  parseMarkdownBlocks,
  splitHighlight,
} from "./help-model.js";
import "./MarkdownView.css";

// What is rendered is immutable, static content that is just content/*.md parsed, with no
// reordering or insertion. So using the index as a key does not mix up element state.

/** Wraps case-insensitive `query` occurrences in `text` with a highlight mark. */
export function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitHighlight(text, query).map((seg, i) =>
        seg.match ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional segments, re-derived each render
          <mark key={i} className="help-md-mark">
            {seg.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional segments, re-derived each render
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  );
}

function Inline({ spans, query }: { spans: InlineSpan[]; query: string }) {
  return (
    <>
      {spans.map((s, i) => {
        if (s.kind === "icon") {
          const known = Object.hasOwn(NAMED_ICONS, s.name);
          return known ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
            <span key={i} className="help-md-icon">
              <NamedIcon name={s.name} />
            </span>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
            <span key={i}>{`:icon:${s.name}:`}</span>
          );
        }
        return s.kind === "code" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
          <code key={i} className="help-md-code">
            <Highlighted text={s.text} query={query} />
          </code>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
          <span key={i}>
            <Highlighted text={s.text} query={query} />
          </span>
        );
      })}
    </>
  );
}

function prefersReducedMotion(): boolean {
  return (
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  );
}

function Clip({ name }: { name: string }) {
  const clip = Object.hasOwn(HELP_CLIPS, name) ? HELP_CLIPS[name] : undefined;
  if (!clip) return <p className="help-md-p">{`:clip:${name}:`}</p>;
  return (
    <div className="help-md-clip">
      <video
        src={clip.video}
        poster={clip.poster}
        muted
        loop
        autoPlay={!prefersReducedMotion()}
        playsInline
        controls
        preload="metadata"
      />
    </div>
  );
}

function Block({ block, query }: { block: MarkdownBlock; query: string }) {
  switch (block.kind) {
    case "heading":
      return block.level === 1 ? (
        <h5 className="help-md-h1">
          <Inline spans={block.spans} query={query} />
        </h5>
      ) : (
        <h6 className="help-md-h2">
          <Inline spans={block.spans} query={query} />
        </h6>
      );
    case "paragraph":
      return (
        <p className="help-md-p">
          <Inline spans={block.spans} query={query} />
        </p>
      );
    case "list":
      return (
        <ul className="help-md-ul">
          {block.items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
            <li key={i}>
              <Inline spans={item} query={query} />
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <table className="help-md-table">
          <thead>
            <tr>
              {block.header.map((cell, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
                <th key={i}>
                  <Inline spans={cell} query={query} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
              <tr key={r}>
                {row.map((cell, c) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
                  <td key={c}>
                    <Inline spans={cell} query={query} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "code":
      return (
        <pre className="help-md-pre">
          <code>
            <Highlighted text={block.text} query={query} />
          </code>
        </pre>
      );
    case "clip":
      return <Clip name={block.name} />;
  }
}

/** Renders help body text (lightweight markdown), highlighting `query` occurrences when set. */
export function MarkdownView({
  source,
  query = "",
}: {
  source: string;
  query?: string;
}) {
  const blocks = parseMarkdownBlocks(source);
  return (
    <div className="help-md">
      {blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static content, no reordering
        <Block key={i} block={b} query={query} />
      ))}
    </div>
  );
}
