import { describe, expect, it } from "vitest";
import { CLI_UPDATE_REFUSALS } from "../host-jobs/index.js";
import {
  resolveCliUpdateRefusalLine,
  resolveTrustedFolderRefusalLine,
} from "./index.js";

// Rules out (plan d8d386c6 review): a door's refusal written as a literal
// English sentence in the router, with no French and no shared words.
describe("computer refusal words", () => {
  it("every Update now refusal has its sentence, in each language", () => {
    for (const reason of CLI_UPDATE_REFUSALS) {
      const en = resolveCliUpdateRefusalLine({ reason });
      const fr = resolveCliUpdateRefusalLine({ reason, locale: "fr" });
      expect(en).not.toBe("");
      expect(fr).not.toBe(en);
    }
    expect(resolveCliUpdateRefusalLine({ reason: "installs_off" })).toBe(
      "Turn on “Installs from the pod” for this computer, or run `synap update` on it."
    );
  });

  it("a trusted folder's refusal says what it must be, in each language", () => {
    expect(resolveTrustedFolderRefusalLine()).toBe(
      "A trusted folder is a full path: it starts with / or ~/, has no .., and is never the whole disk or a home folder itself."
    );
    expect(resolveTrustedFolderRefusalLine({ locale: "fr" })).toMatch(
      /^Un dossier de confiance est un chemin complet/
    );
  });
});
