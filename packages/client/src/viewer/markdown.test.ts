import { describe, expect, it } from "vitest";

import { renderMarkdown } from "./markdown.js";

describe("renderMarkdown", () => {
  it("renders GFM tables as a table element", () => {
    const html = renderMarkdown("| A | B |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>1</td>");
  });

  it("renders an unchecked task list item as a disabled unchecked checkbox", () => {
    const html = renderMarkdown("- [ ] todo");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("disabled");
    expect(html).not.toContain("checked");
    expect(html).not.toContain("[ ]");
    expect(html).toContain("todo");
  });

  it("renders a checked task list item as a disabled checked checkbox", () => {
    const html = renderMarkdown("- [x] done");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("checked");
    expect(html).not.toContain("[x]");
    expect(html).toContain("done");
  });

  it("tags task list items so their bullet marker can be hidden", () => {
    const html = renderMarkdown("- [ ] a\n- [x] b");
    expect(html).toContain("task-list-item");
  });

  it("leaves ordinary list items untouched", () => {
    const html = renderMarkdown("- plain\n- [not a task] still text");
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("[not a task] still text");
  });

  it("resolves reference-style links and hides their definitions", () => {
    const html = renderMarkdown("See [v1].\n\n[v1]: https://example.com/v1");
    expect(html).toContain('href="https://example.com/v1"');
    expect(html).not.toContain("]: https");
  });

  it("opens web links in a new window, which the desktop app hands to the browser", () => {
    for (const source of [
      "[site](https://example.com/a)",
      "Visit https://example.com/b today",
      "[plain](http://example.com/c)",
      "[relative to the scheme](//example.com/d)",
    ]) {
      const html = renderMarkdown(source);
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
    }
  });

  it("keeps in-document links in place", () => {
    expect(renderMarkdown("[top](#heading)")).toContain(
      '<a href="#heading">top</a>',
    );
  });

  it("points a relative link at the repo file it names, never at the app's own address", () => {
    expect(
      renderMarkdown("[next](./メモ.md#part)", { relPath: "docs/index.md" }),
    ).toContain(
      '<a href="#" data-repo-path="docs/メモ.md" title="docs/メモ.md">next</a>',
    );
  });

  it("keeps the title a relative link was given", () => {
    const html = renderMarkdown('[next](a.md "Next page")', {
      relPath: "index.md",
    });
    expect(html).toContain('title="Next page"');
    expect(html).not.toContain('title="a.md"');
  });

  it("leaves a relative link without a target when it names no repo file", () => {
    const inert = '<a class="viewer-link-unresolved">next</a>';
    expect(renderMarkdown("[next](a.md)")).toContain(inert);
    expect(
      renderMarkdown("[next](../a.md)", { relPath: "index.md" }),
    ).toContain(inert);
  });

  it("does not emit raw HTML from the source", () => {
    const html = renderMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script>");
  });

  it("wraps a mermaid fence in a diagram placeholder keeping the source as a code block", () => {
    const html = renderMarkdown("```mermaid\ngraph TD;\n  A-->B;\n```");
    expect(html).toContain('class="viewer-mermaid"');
    expect(html).toContain('<code class="language-mermaid">');
    expect(html).toContain("graph TD;");
  });

  it("escapes HTML inside a mermaid fence", () => {
    const html = renderMarkdown(
      '```mermaid\ngraph TD;\n  A["<script>x</script>"]\n```',
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("leaves non-mermaid fences as plain code blocks", () => {
    const html = renderMarkdown("```js\nconst a = 1;\n```");
    expect(html).not.toContain("viewer-mermaid");
    expect(html).toContain('<code class="language-js">');
  });

  it("does not emit raw <img> HTML from the source", () => {
    const html = renderMarkdown('<img src="https://tracker.example/p.gif">');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  describe("remote images", () => {
    it.each([
      ["https", "https://tracker.example/p.png", "tracker.example"],
      ["http", "http://tracker.example:8080/p.png", "tracker.example:8080"],
      ["protocol-relative", "//tracker.example/p.png", "tracker.example"],
      ["other scheme", "ftp://tracker.example/p.png", "tracker.example"],
      [
        "scheme without slashes",
        "http:tracker.example/p.png",
        "tracker.example",
      ],
    ])("renders a %s image as a load button without a src", (_, url, host) => {
      const html = renderMarkdown(`![a chart](${url})`);
      expect(html).not.toContain("<img");
      expect(html).not.toMatch(/\ssrc=/);
      expect(html).toContain('class="viewer-remote-image"');
      expect(html).toContain('type="button"');
      expect(html).toContain("a chart");
      expect(html).toContain(host);
    });

    it("keeps a remote image inside a link as a load button", () => {
      const html = renderMarkdown(
        "[![badge](https://img.example/b.svg)](https://ci.example)",
      );
      expect(html).not.toContain("<img");
      expect(html).toContain('class="viewer-remote-image"');
    });

    it("titles the load button with the given text for its host", () => {
      const html = renderMarkdown("![x](https://img.example/a.png)", {
        remoteImageLabel: (host) => `Load from ${host}`,
      });
      expect(html).toContain('title="Load from img.example"');
    });

    it("escapes the alt text and URL on the load button", () => {
      const html = renderMarkdown(
        '![<b>"q"</b>](https://img.example/a.png?x="1")',
      );
      expect(html).not.toContain("<b>");
      expect(html).not.toMatch(/data-remote-src="[^"]*"1"/);
    });

    it("renders a remote image as an img once its URL is loaded", () => {
      const src = "https://img.example/a.png";
      const html = renderMarkdown(`![a chart](${src})`, {
        loadedRemoteImages: new Set([src]),
      });
      expect(html).toContain(`<img src="${src}" alt="a chart">`);
      expect(html).not.toContain("viewer-remote-image");
    });

    it("leaves other remote images as buttons when one is loaded", () => {
      const html = renderMarkdown(
        "![a](https://img.example/a.png) ![b](https://img.example/b.png)",
        { loadedRemoteImages: new Set(["https://img.example/a.png"]) },
      );
      expect(html).toContain('<img src="https://img.example/a.png"');
      expect(html).toContain('data-remote-src="https://img.example/b.png"');
    });
  });

  describe("local images", () => {
    it.each([
      ["relative", "docs/shot.png"],
      ["dot-relative", "./shot.png"],
      ["root-relative", "/shot.png"],
      ["data", "data:image/png;base64,iVBORw0KGgo="],
    ])("renders a %s image as an img exactly as before", (_, url) => {
      const html = renderMarkdown(`![shot](${url})`);
      expect(html).toContain(`<img src="${url}" alt="shot">`);
      expect(html).not.toContain("viewer-remote-image");
    });
  });

  describe("frontmatter", () => {
    it("shows the properties as a table above the body instead of a rule and a paragraph", () => {
      const html = renderMarkdown(
        "---\ntitle: A note\ntags: [a, b]\n---\n# Body\n",
      );
      expect(html).toMatch(/^<table class="viewer-frontmatter">/);
      expect(html).toContain('<th scope="row">title</th><td>A note</td>');
      expect(html).toContain(
        '<span class="viewer-frontmatter-chip">a</span><span class="viewer-frontmatter-chip">b</span>',
      );
      expect(html).not.toContain("<hr>");
      expect(html).toContain("<h1>Body</h1>");
    });

    it("escapes property keys and values", () => {
      const html = renderMarkdown("---\nk: <b>x</b>\n---\n");
      expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
      expect(html).not.toContain("<b>x</b>");
    });

    it("shows a block it cannot read as properties as raw text in the same place", () => {
      const html = renderMarkdown("---\na:\n  b: c\n---\nbody\n");
      expect(html).toContain(
        '<pre class="viewer-frontmatter viewer-frontmatter-raw">a:\n  b: c</pre>',
      );
      expect(html).toContain("<p>body</p>");
    });
  });

  describe("wiki links", () => {
    const files = ["notes/a.md", "notes/sub/b.md"];
    const options = {
      relPath: "notes/sub/b.md",
      wikiLinkFiles: files,
      wikiLinkMissingLabel: (target: string) => `missing ${target}`,
    };

    it("links a found note by its repo-relative path, with a note icon and the path on hover", () => {
      const html = renderMarkdown("see [[a]] here", options);
      expect(html).toContain(
        '<a class="viewer-wikilink" href="#" data-repo-path="notes/a.md" title="notes/a.md"><span class="material-symbols-outlined" aria-hidden="true">description</span>a</a>',
      );
      expect(html).not.toContain("[[");
    });

    it("shows the label of [[target|label]] and the heading of [[target#heading]]", () => {
      expect(renderMarkdown("[[a|shown]]", options)).toContain(
        "</span>shown</a>",
      );
      expect(renderMarkdown("[[a#Part]]", options)).toContain(
        "</span>a › Part</a>",
      );
    });

    it("treats an embed ![[target]] as a link to the file", () => {
      const html = renderMarkdown("![[a]]", options);
      expect(html).toContain('data-repo-path="notes/a.md"');
      expect(html).not.toContain("!");
    });

    it("shows a link with no matching file as unresolved text, not a link", () => {
      const html = renderMarkdown("[[nope]]", options);
      expect(html).toContain(
        '<span class="viewer-wikilink viewer-wikilink-unresolved" title="missing nope">',
      );
      expect(html).not.toContain("data-repo-path");
    });

    it("shows links as unresolved when there is no file list for the file", () => {
      const html = renderMarkdown("[[a]]", { ...options, wikiLinkFiles: null });
      expect(html).toContain("viewer-wikilink-unresolved");
    });

    it("keeps links looking like links, without a target, while the file list loads", () => {
      const html = renderMarkdown("[[a]]", {
        ...options,
        wikiLinkFiles: undefined,
      });
      expect(html).toContain('<a class="viewer-wikilink" href="#">');
      expect(html).not.toContain("unresolved");
    });

    it("escapes the target and label", () => {
      const html = renderMarkdown("[[<x>|<y>]]", options);
      expect(html).not.toContain("<x>");
      expect(html).not.toContain("<y>");
    });

    it("leaves brackets inside code alone", () => {
      expect(renderMarkdown("`[[a]]`", options)).toContain(
        "<code>[[a]]</code>",
      );
    });

    it("keeps a web link whose text holds a wiki link one link, with the brackets as its text", () => {
      const html = renderMarkdown("[see [[a]]](https://x.com)", options);
      expect(html).toContain(
        '<a href="https://x.com" target="_blank" rel="noopener noreferrer">see [[a]]</a>',
      );
      expect(html).not.toContain("viewer-wikilink");
    });

    it("leaves an empty or unclosed pair of brackets as text", () => {
      expect(renderMarkdown("[[]] and [[open", options)).toContain(
        "[[]] and [[open",
      );
    });
  });
});
