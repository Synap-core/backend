/**
 * A why wraps inside the card and keeps its line breaks; a fenced block is a
 * command in its own selectable monospace block. The LinkedIn import ask
 * (3 Nov 2026) put a curl line with a 70-character URL in `why`. On the card
 * the why is clamped: its leading prose, two lines at most, the rest one
 * "Read more" away.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AskContext,
  clampedWhy,
  contextParts,
  whyHasMore,
} from "./ask-context";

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

describe("clampedWhy / whyHasMore: what the closed why holds back", () => {
  it("plain prose: all of it leads, nothing is held", () => {
    expect(clampedWhy("The launch post needs a date.")).toEqual({
      lead: [{ kind: "text", text: "The launch post needs a date." }],
      held: [],
    });
  });

  it("a command and what follows are held until opened", () => {
    const { lead, held } = clampedWhy(
      `Run this:\n\`\`\`sh\ncurl ${URL_LINE}\n\`\`\`\nThen wait.`
    );
    expect(lead).toEqual([{ kind: "text", text: "Run this:" }]);
    expect(held.map((p) => p.kind)).toEqual(["code", "text"]);
  });

  it("Read more: always when a part is held, else only when the prose overflows", () => {
    expect(whyHasMore([{ kind: "code", text: "ls" }], false)).toBe(true);
    expect(whyHasMore([], true)).toBe(true);
    expect(whyHasMore([], false)).toBe(false);
  });
});

describe("AskContext clamped", () => {
  it("closed: the leading prose clamped to two lines, the command not drawn, Read more wired to what it opens", () => {
    const html = renderToStaticMarkup(
      <AskContext
        context={`Run this:\n\`\`\`\ncurl ${URL_LINE}\n\`\`\``}
        clamp
      />
    );
    expect(html).toMatch(/data-ask-why-clamped[^>]*class="[^"]*line-clamp-2/);
    expect(html).toContain("Run this:");
    expect(html).not.toContain("data-ask-command");
    const button = /<button[^>]*aria-expanded="false"[^>]*>/.exec(html)?.[0];
    expect(button).toBeDefined();
    const controls = /aria-controls="([^"]+)"/.exec(button!)?.[1];
    expect(controls).toBeTruthy();
    expect(html).toContain(`id="${controls}"`);
  });

  it("prose alone: no Read more until a measure says it overflows", () => {
    const html = renderToStaticMarkup(
      <AskContext context="Short why." clamp />
    );
    expect(html).toContain("line-clamp-2");
    expect(html).not.toContain("aria-expanded");
  });

  it("unclamped, nothing is clamped or held", () => {
    const html = renderToStaticMarkup(
      <AskContext context={`Run:\n\`\`\`\nls\n\`\`\``} />
    );
    expect(html).not.toContain("line-clamp-2");
    expect(html).not.toContain("data-ask-why");
    expect(html).toContain("data-ask-command");
  });
});
