/**
 * The reading of an agent's ask that a document version become its next
 * release (`document/release`): the version and the label it suggests, from
 * the stored payload; nothing guessed when it is missing. Titled by what
 * approving does, in English and in French ("version publiée").
 */
import { describe, expect, it } from "vitest";
import { releaseRequestView } from "./release.js";
import { proposalHeading, readProposal, readingKindOf } from "./index.js";
import { proposalsT } from "../copy.js";

const VERSION = "00000000-0000-4000-8000-0000000000e1";
const RELEASE = {
  versionId: VERSION,
  savedAt: "2026-12-18T10:00:00.000Z",
  label: "  Pricing agreed  ",
};
const ROW = {
  targetType: "document",
  targetId: "00000000-0000-4000-8000-0000000000d1",
  targetName: "Pricing plan",
  proposalType: "release",
  data: { changeType: "release", release: RELEASE },
};

describe("an agent's ask to release a document version", () => {
  it("is read as the version and its label", () => {
    expect(releaseRequestView({ release: RELEASE })).toEqual({
      versionId: VERSION,
      savedAt: "2026-12-18T10:00:00.000Z",
      label: "Pricing agreed",
    });
    // The pod's rebuilt request nests the payload under `data`.
    expect(releaseRequestView({ data: { release: RELEASE } })?.versionId).toBe(
      VERSION
    );
    // No label, an unreadable date: said as absent, never guessed.
    expect(
      releaseRequestView({
        release: { versionId: VERSION, savedAt: "soon", label: " " },
      })
    ).toEqual({ versionId: VERSION, savedAt: null, label: null });
  });

  it("is generic when the payload names no version", () => {
    expect(releaseRequestView({})).toBeNull();
    expect(releaseRequestView({ release: { label: "x" } })).toBeNull();
    expect(
      readProposal({ ...ROW, data: { changeType: "release" } }).body
    ).toEqual({ kind: "generic" });
  });

  it("is registered for document/release and drawn from the row", () => {
    expect(
      readingKindOf({ targetType: "document", proposalType: "release" })
    ).toBe("release");
    const reading = readProposal(ROW);
    expect(reading.key).toBe("document/release");
    expect(reading.body).toEqual({
      kind: "release",
      release: {
        versionId: VERSION,
        savedAt: "2026-12-18T10:00:00.000Z",
        label: "Pricing agreed",
      },
    });
  });

  it("is titled by what approving does, never the bare token", () => {
    const heading = proposalHeading(ROW, ROW.data);
    expect(heading.heading).toBe('Release a version of "Pricing plan"');
    expect(heading.generic).toBe(false);
    expect(
      proposalsT("fr")("proposals.reading.release.heading", {
        name: "Plan tarifaire",
      })
    ).toBe("Publier une version de «\u00a0Plan tarifaire\u00a0»");
  });
});
