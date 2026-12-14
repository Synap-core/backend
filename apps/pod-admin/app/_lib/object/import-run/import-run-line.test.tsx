/**
 * An import run's run line, RENDERED (react-dom/server): the pod runs it, so it
 * says "Running on the pod · <stage>" and never offers to hand it to an agent;
 * while a background read moves it says where it is, a stopped read says so,
 * and the line is a live region only while the run moves.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import { ImportRunLine } from "./import-run-line";

afterEach(() => setAmbientCatalogLocale("en"));

describe("ImportRunLine", () => {
  it("runs on the pod, at its stage, with how far the read got", () => {
    const html = renderToStaticMarkup(
      <ImportRunLine
        stage={{ key: "structure", name: "Structure" }}
        progress={{ kind: "files", n: 12, total: 40 }}
      />
    );
    expect(html).toContain("Who runs it");
    expect(html).toContain("Running on the pod");
    expect(html).toContain("Structure");
    expect(html).toContain("12 of 40 files read");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Hand it to an agent");
    expect(html).not.toContain("No agent is working on it");
  });

  it("on Review it is not a live region, and says nothing it cannot read", () => {
    const html = renderToStaticMarkup(
      <ImportRunLine
        stage={{ key: "review", name: "Review" }}
        progress={null}
      />
    );
    expect(html).toContain("Running on the pod");
    expect(html).toContain("Review");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("files read");
  });

  it("a stopped read says so; the part it is on when files are not counted", () => {
    expect(
      renderToStaticMarkup(
        <ImportRunLine stage={null} progress={{ kind: "failed" }} />
      )
    ).toContain("The background read stopped before the end.");
    expect(
      renderToStaticMarkup(
        <ImportRunLine
          stage={null}
          progress={{ kind: "part", chunk: 2, chunks: 5 }}
        />
      )
    ).toContain("Part 2 of 5");
  });

  it("speaks the page's language", () => {
    setAmbientCatalogLocale("fr");
    const html = renderToStaticMarkup(
      <ImportRunLine
        stage={{ key: "collect", name: "Collect" }}
        progress={{ kind: "files", n: 1, total: 40 }}
      />
    );
    expect(html).toContain("En cours sur le pod");
    expect(html).toContain("1 sur 40 fichiers lus");
  });
});
