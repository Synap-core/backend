/** One word per mode, and "off" (the matrix's wire value) reads "Never". */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { matrixMarkMode } from "@synap-core/types/agent-matrix";
import { VerdictMark, verdictStatus } from "./verdict-mark";

describe("VerdictMark", () => {
  it.each([
    ["auto", "Goes ahead"],
    ["ask", "Asks first"],
    ["off", "Never"],
  ] as const)("says %s as %s, with its icon", (mark, word) => {
    const html = renderToStaticMarkup(
      <VerdictMark mode={matrixMarkMode(mark)} />
    );
    expect(html).toContain(word);
    expect(html).toContain("<svg");
  });

  it("is the same words and icon as a row's status", () => {
    expect(verdictStatus("never", "fr").label).toBe("Jamais");
    expect(verdictStatus("never").icon).toBeDefined();
  });
});
