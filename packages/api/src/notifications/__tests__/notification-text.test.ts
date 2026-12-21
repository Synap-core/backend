/**
 * A notification's words come from its registry row (`renderNotificationText`).
 * A row declaring `messageSyntax: "icu"` picks its words from the producer's
 * tokens; every other row interpolates `{{variable}}` as before.
 *
 * `security.factor_changed` is driven from the producer's own data builder
 * (`factorChangedData`) through the real registry row, so a producer that
 * starts sending words again, or a row that stops reading `named`, fails here.
 * A Kratos passkey change has no label: it once read "Just now. If it wasn't
 * you…".
 */
import { describe, expect, it, vi } from "vitest";

// The presence gate and proof verifier are not this seam: only the data
// builder of `factors.ts` is read here.
vi.mock("../../services/presence/gate.js", () => ({}));
vi.mock("../../services/presence/proof.js", () => ({}));
import { parseMessage } from "@synap-core/types/i18n";
import { renderNotificationText } from "../NotificationService.js";
import { NOTIFICATION_REGISTRY, getNotificationDef } from "../registry.js";
import { factorChangedData } from "../../services/presence/factors.js";

const FACTOR_CHANGED = getNotificationDef("security.factor_changed")!;
const AFTERWORD = "If it wasn’t you, remove it in pod admin, Security.";

function factorChanged(
  factor: "passkey" | "device_key",
  change: "added" | "removed" | "changed",
  label: string | null
) {
  return renderNotificationText(
    FACTOR_CHANGED,
    factorChangedData({ factor, change, label })
  );
}

describe("security.factor_changed — the registry owns the words", () => {
  it("the row is an ICU message row", () => {
    expect(FACTOR_CHANGED.messageSyntax).toBe("icu");
  });

  it("a named factor: its name, then the afterword", () => {
    expect(factorChanged("device_key", "added", "Ana’s iPhone")).toEqual({
      title: "A device key was added to your account",
      body: `Ana’s iPhone. ${AFTERWORD}`,
    });
  });

  it("GUARDRAIL: no label (a Kratos passkey change) drops the label sentence: no 'Just now', no leading '. '", () => {
    const text = factorChanged("passkey", "changed", null);
    expect(text).toEqual({
      title: "A passkey was added to or removed from your account",
      body: AFTERWORD,
    });
    expect(text.body).not.toContain("Just now");
    expect(text.body.startsWith(".")).toBe(false);
  });

  it("a blank label is no label", () => {
    expect(factorChanged("device_key", "removed", "   ").body).toBe(AFTERWORD);
  });

  it("the label is content: braces in it print as typed", () => {
    expect(factorChanged("device_key", "added", "lab {x} #1").body).toBe(
      `lab {x} #1. ${AFTERWORD}`
    );
  });

  it.each([
    ["passkey", "added", "A passkey was added to your account"],
    ["passkey", "removed", "A passkey was removed from your account"],
    [
      "passkey",
      "changed",
      "A passkey was added to or removed from your account",
    ],
    ["device_key", "added", "A device key was added to your account"],
    ["device_key", "removed", "A device key was removed from your account"],
    [
      "device_key",
      "changed",
      "A device key was added to or removed from your account",
    ],
  ] as const)("%s %s: %s", (factor, change, title) => {
    expect(factorChanged(factor, change, "Key 1")).toEqual({
      title,
      body: `Key 1. ${AFTERWORD}`,
    });
  });

  it("the producer sends tokens only, never words", () => {
    expect(
      factorChangedData({ factor: "passkey", change: "added", label: null })
    ).toEqual({ change: "added", factor: "passkey", named: "no", label: null });
  });
});

describe("proposal.approval_failed — whose change, and why, never a verb list", () => {
  const FAILED = getNotificationDef("proposal.approval_failed")!;
  const render = (data: Record<string, string>) =>
    renderNotificationText(FAILED, data);

  it("an agent's receipt with no sentence says whose change, and claims no approval", () => {
    const text = render({ named: "no", reason: "no", agent: "yes" });
    expect(text).toEqual({
      title: "A change couldn’t apply",
      body: "An agent’s change couldn’t be applied.",
    });
    expect(FAILED.label).not.toMatch(/approv/i);
  });

  it("a person's change applied in the background reads as a change, not an agent's", () => {
    expect(render({ named: "no", reason: "no", agent: "no" }).body).toBe(
      "The change couldn’t be applied."
    );
  });

  it("the classified sentence and the proposal's name, when there are", () => {
    expect(
      render({
        named: "yes",
        name: "Create note Q3",
        reason: "yes",
        sentence: "The plan did not apply.",
        agent: "yes",
      })
    ).toEqual({
      title: "Couldn’t apply: Create note Q3",
      body: "The plan did not apply.",
    });
  });

  it("GUARDRAIL: no blame, no verbs the proposal may not offer", () => {
    for (const agent of ["yes", "no"]) {
      const { body } = render({ named: "no", reason: "no", agent });
      expect(body).not.toMatch(/nobody|watching|retry|repair|dismiss/i);
    }
  });
});

describe("renderNotificationText — mustache rows are unchanged", () => {
  it("interpolates {{variable}} and prints a missing value as nothing", () => {
    expect(
      renderNotificationText(
        { titleTemplate: "Hi {{name}}", bodyTemplate: "{{missing}}done" },
        { name: "Ana" }
      )
    ).toEqual({ title: "Hi Ana", body: "done" });
  });

  it("an ICU-looking text in a mustache row is left alone", () => {
    expect(
      renderNotificationText(
        { titleTemplate: "{a, select, other {x}}", bodyTemplate: "" },
        { a: "b" }
      ).title
    ).toBe("{a, select, other {x}}");
  });
});

describe("every ICU message row parses", () => {
  const icuRows = NOTIFICATION_REGISTRY.filter(
    (def) => def.messageSyntax === "icu"
  );

  it("the scan sees the ICU rows, and the parser still refuses a malformed message", () => {
    expect(icuRows.map((def) => def.type)).toContain("security.factor_changed");
    expect(() => parseMessage("{named, select, yes {x}}")).toThrow();
    expect(() => parseMessage("it wasn'{t}")).toThrow();
  });

  it.each(icuRows.map((def) => [def.type, def] as const))(
    "%s: title and body are in the ICU subset",
    (_type, def) => {
      expect(() => parseMessage(def.titleTemplate)).not.toThrow();
      expect(() => parseMessage(def.bodyTemplate)).not.toThrow();
    }
  );
});

// Contract b64cc9f4, Pod item 4: the person hears that the provider asked for
// a one-time password link, worded by intent, and never with the link.
describe("security.provider_link_issued — the registry owns the words", () => {
  const def = getNotificationDef("security.provider_link_issued")!;

  it("setup and recover read differently; neither carries a link", () => {
    const setup = renderNotificationText(def, { intent: "setup" });
    const recover = renderNotificationText(def, { intent: "recover" });
    expect(setup.title).toBe(
      "Synap Cloud sent you a link to set your password"
    );
    expect(recover.title).toBe(
      "Synap Cloud sent you a link to reset your password"
    );
    expect(setup.body).toContain("pod admin, Security");
    expect(`${setup.title}${setup.body}`).not.toMatch(/https?:|#code=/);
  });
});

// Review of backend#2050: a criterion spent by CLIPPED judge verdicts was not
// failed, the judge saw only part of the work; the push must not say "still
// not passing". The producer's data is pinned in
// `session-attention-notifications.pglite.test.ts`.
describe("session.criterion_escalated — the words follow `spentBy`", () => {
  const def = getNotificationDef("session.criterion_escalated")!;
  const data = {
    sessionTitle: "Write the report",
    criterionStatement: "Docs updated",
    attempts: 2,
  };

  it("spent by attempts: checked N times and still not passing", () => {
    expect(
      renderNotificationText(def, { ...data, spentBy: "attempts" })
    ).toEqual({
      title: "Needs your call: Write the report",
      body: "Docs updated — checked 2 times and still not passing. Mark it pass or fail.",
    });
  });

  it("no spentBy (a producer from before): the same words as attempts", () => {
    expect(renderNotificationText(def, data).body).toBe(
      "Docs updated — checked 2 times and still not passing. Mark it pass or fail."
    );
  });

  it("spent by clipped material: the judge saw only part of the work, never 'still not passing'", () => {
    const { body } = renderNotificationText(def, {
      ...data,
      spentBy: "clipped",
    });
    expect(body).toBe(
      "Docs updated — the AI judge could see only part of the work, so it needs your call. Mark it pass or fail."
    );
    expect(body).not.toContain("still not passing");
  });
});
