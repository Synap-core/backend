/**
 * A why wraps inside the card and keeps its line breaks; a fenced block is a
 * command in its own selectable monospace block. The LinkedIn import ask
 * (3 Nov 2026) put a curl line with a 70-character URL in `why`. On the card
 * the why follows the question unlabelled, clamped to two lines, with the
 * rest one "Read more" away (founder, 8 Dec 2026).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AskContext, contextParts } from "./ask-context";

const URL_LINE =
  "https://pod.example.live/api/hub/messaging/accounts/ab60de0b-1b95-4346-aa4e-7af67d8a63be/import-history";

describe("contextParts", () => {
  it("keeps a plain why as one text part", () => {
    expect(contextParts("The launch post needs a date.")).toEqual([
      { kind: "text", text: "The launch post needs a date." },
    ]);
  });

  it("takes a fenced block as code, the words around it as text", () => {
    expect(
      contextParts(
        `Run this:\n\`\`\`sh\ncurl -X POST ${URL_LINE}\n\`\`\`\nThen wait.`
      )
    ).toEqual([
      { kind: "text", text: "Run this:" },
      { kind: "code", text: `curl -X POST ${URL_LINE}` },
      { kind: "text", text: "Then wait." },
    ]);
  });

  it("does not take a bare curl line for code", () => {
    expect(contextParts(`curl -X POST ${URL_LINE}`)[0]?.kind).toBe("text");
  });
});

describe("AskContext", () => {
  it("wraps a long line inside the card and keeps line breaks", () => {
    const html = renderToStaticMarkup(
      <AskContext context={`See ${URL_LINE}\nthen answer.`} />
    );
    expect(html).toContain("break-words");
    expect(html).toContain("whitespace-pre-wrap");
  });

  it("draws a fenced command in a wrapping, selectable monospace block", () => {
    const html = renderToStaticMarkup(
      <AskContext context={`Run:\n\`\`\`\ncurl ${URL_LINE}\n\`\`\``} />
    );
    expect(html).toMatch(/<pre[^>]*data-ask-command[^>]*>curl https/);
    expect(html).toContain("break-all");
    expect(html).toContain("font-mono");
  });
});

describe("AskContext clamped: the card's why, two lines at most", () => {
  it("clamps the why to two lines and keeps every part in the page", () => {
    const html = renderToStaticMarkup(
      <AskContext context={`See ${URL_LINE}\nthen answer.`} clamp />
    );
    expect(html).toMatch(/data-ask-why-clamped[^>]*class="[^"]*line-clamp-2/);
    // The rest is clamped, not cut: it is in the page, one "Read more" away.
    expect(html).toContain(URL_LINE);
  });

  it("unclamped, nothing is clamped", () => {
    const html = renderToStaticMarkup(<AskContext context="Short why." />);
    expect(html).not.toContain("line-clamp-2");
    expect(html).not.toContain("data-ask-why");
  });
});

describe("the ask card draws its why through AskContext, unlabelled and clamped", () => {
  const source = readFileSync(
    new URL("./ask-answer.tsx", import.meta.url),
    "utf8"
  );

  // Founder, 8 Dec 2026: no "Why" label; the why follows the question, at
  // most two lines. Both the card alone and Review's story draw it so.
  it("draws view.context with AskContext, clamped, and never under a Why label", () => {
    expect(
      source.match(/<AskContext context=\{view\.context\} clamp \/>/g)
    ).toHaveLength(2);
    expect(source).not.toContain("ASK_COPY.whyHeading");
  });
});
