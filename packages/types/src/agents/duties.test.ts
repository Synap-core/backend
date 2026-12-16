/**
 * The duty catalog (proposal 76e083c6, founder decisions 30 Nov 2026):
 *   - the starter duties: six official ones plus General (no duty), each with
 *     one sentence in English and French, skills, a write mode, a worker flag;
 *   - resolving a value: slug, label, or label written as a slug; nothing
 *     looser (D5: an unknown value is refused with the list);
 *   - a pod-local draft: every problem at once;
 *   - the ONE picker's view model, used by the agent page, the move dialog
 *     and the device approval row.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_DUTY_WRITE_MODES,
  OFFICIAL_AGENT_DUTIES,
  buildDutyPicker,
  dutyCatalogEn,
  dutyCatalogFr,
  dutyLabelOf,
  dutyPickerKey,
  dutyWords,
  findAgentDuty,
  isAgentRoleSlug,
  parseAgentDutyDraft,
  roleOfDutyPickerKey,
  unknownAgentDutyMessage,
  type AgentDuty,
} from "./index.js";
import { catalogProblems } from "../i18n/index.js";

const CRM_LOCAL: AgentDuty = {
  slug: "sales-desk",
  label: "Sales desk",
  sentence: null,
  skills: [],
  writeMode: null,
  worker: false,
  source: "pod",
};
const ALL: AgentDuty[] = [...OFFICIAL_AGENT_DUTIES, CRM_LOCAL];

describe("the official duties", () => {
  it("are the six starter duties of §3.3, in order, with the spellings already in use, then the orchestrator's", () => {
    expect(OFFICIAL_AGENT_DUTIES.map((d) => d.slug)).toEqual([
      "developer",
      "reviewer",
      "crm-worker",
      "researcher",
      "editor",
      "video-render",
      "orchestrator",
    ]);
  });

  it("the orchestrator is talked to, never woken: not a worker, and it asks first", () => {
    const o = OFFICIAL_AGENT_DUTIES.find((d) => d.slug === "orchestrator")!;
    expect(o.worker).toBe(false);
    expect(o.writeMode).toBe("ask-first");
    expect(o.skills).toEqual([
      "system/synap/hand-off",
      "system/synap/focus-sessions",
    ]);
  });

  it("each carries a valid slug, one sentence, skills, a write mode and a worker flag", () => {
    for (const d of OFFICIAL_AGENT_DUTIES) {
      expect(isAgentRoleSlug(d.slug)).toBe(true);
      expect(d.source).toBe("official");
      expect(d.sentence).toMatch(/^[A-Z].*\.$/);
      expect(d.sentence!.split(/\.\s/).length).toBe(1);
      expect(d.skills.length).toBeGreaterThan(0);
      for (const s of d.skills) expect(s).toMatch(/^system\/synap\/[a-z-]+$/);
      expect(AGENT_DUTY_WRITE_MODES).toContain(d.writeMode);
      expect(typeof d.worker).toBe("boolean");
    }
    expect(OFFICIAL_AGENT_DUTIES.find((d) => d.slug === "editor")!.worker).toBe(
      false
    );
  });

  it("speaks English and French: every official duty has a name and a sentence in both catalogs", () => {
    expect(catalogProblems({ en: dutyCatalogEn, fr: dutyCatalogFr })).toEqual(
      []
    );
    for (const d of OFFICIAL_AGENT_DUTIES) {
      const en = dutyWords(d, "en");
      const fr = dutyWords(d, "fr");
      expect(en).toEqual({ label: d.label, sentence: d.sentence });
      expect(fr.label).not.toBe(en.label);
      expect(fr.sentence).not.toBe(en.sentence);
    }
    expect(dutyCatalogFr["duty.noun"]).toBe("Fonction");
    expect(dutyCatalogEn["duty.noun"]).toBe("Duty");
  });

  it("shows a pod-local duty as written, never translated", () => {
    expect(dutyWords(CRM_LOCAL, "fr")).toEqual({
      label: "Sales desk",
      sentence: null,
    });
  });
});

describe("findAgentDuty", () => {
  it("finds by slug, by label in any case, and by a label written as a slug", () => {
    expect(findAgentDuty("crm-worker", ALL)?.slug).toBe("crm-worker");
    expect(findAgentDuty("CRM keeper", ALL)?.slug).toBe("crm-worker");
    expect(findAgentDuty("crm-keeper", ALL)?.slug).toBe("crm-worker");
    expect(findAgentDuty("  Reviewer ", ALL)?.slug).toBe("reviewer");
    expect(findAgentDuty("Sales Desk", ALL)?.slug).toBe("sales-desk");
  });

  it("finds nothing for an unknown value, an empty one, or a near miss", () => {
    expect(findAgentDuty("dev-worker", ALL)).toBeNull();
    expect(findAgentDuty("review", ALL)).toBeNull();
    expect(findAgentDuty("", ALL)).toBeNull();
    expect(findAgentDuty(null, ALL)).toBeNull();
  });

  it("refuses with the list and the way to add one (D5)", () => {
    const msg = unknownAgentDutyMessage("dev-worker", ALL);
    expect(msg).toContain('"dev-worker" is not a duty');
    expect(msg).toContain("crm-worker (CRM keeper)");
    expect(msg).toContain("sales-desk (Sales desk)");
    expect(msg).toContain('synap agents duties add "<name>"');
  });
});

describe("parseAgentDutyDraft", () => {
  it("derives the slug from the name and keeps the rest", () => {
    const r = parseAgentDutyDraft({
      label: "Sound mixer",
      sentence: "Mixes and masters audio.",
      skills: ["system/synap/creative-loop", "system/synap/creative-loop"],
      writeMode: "ask-first",
      worker: true,
    });
    expect(r).toEqual({
      ok: true,
      duty: {
        slug: "sound-mixer",
        label: "Sound mixer",
        sentence: "Mixes and masters audio.",
        skills: ["system/synap/creative-loop"],
        writeMode: "ask-first",
        worker: true,
      },
    });
  });

  it("names every problem at once", () => {
    const r = parseAgentDutyDraft({
      label: "!!!",
      sentence: "",
      skills: ["two words"],
      writeMode: "yolo" as never,
    });
    expect(r).toEqual({
      ok: false,
      problems: ["slug", "sentence", "skills", "writeMode"],
    });
  });
});

describe("the duty picker view model", () => {
  it("lists General first, then the official duties, then this pod's, with sentences and effects", () => {
    const m = buildDutyPicker({ duties: ALL, current: null, locale: "en" });
    expect(m.options.map((o) => o.key)).toEqual([
      "general",
      "duty:developer",
      "duty:reviewer",
      "duty:crm-worker",
      "duty:researcher",
      "duty:editor",
      "duty:video-render",
      "duty:orchestrator",
      "duty:sales-desk",
    ]);
    expect(m.selectedKey).toBe("general");
    expect(m.options[0]).toMatchObject({
      role: null,
      label: "General",
      sentence: "Does whatever you hand it; the engine’s own agent.",
      effects: null,
    });
    const reviewer = m.options.find((o) => o.role === "reviewer")!;
    expect(reviewer.sentence).toBe(
      "Reads others’ work and says what must change; never ships."
    );
    expect(reviewer.effects).toBe(
      "Loads 2 skills · Asks first · Runs as a worker"
    );
    const editor = m.options.find((o) => o.role === "editor")!;
    expect(editor.effects).toBe("Loads 2 skills · Asks first");
    expect(m.addLabel).toBe("Add a duty…");
    expect(m.noun).toBe("Duty");
  });

  it("marks a pod-local duty that still needs a sentence", () => {
    const m = buildDutyPicker({
      duties: ALL,
      current: "sales-desk",
      locale: "en",
    });
    const local = m.options.find((o) => o.role === "sales-desk")!;
    expect(local).toMatchObject({
      needsSentence: true,
      sentence: "No sentence yet: say what it does.",
      effects: "Writes as approved",
      source: "pod",
    });
    expect(m.selectedKey).toBe("duty:sales-desk");
  });

  it("keeps a current value the pod does not list, never showing it as General", () => {
    const m = buildDutyPicker({
      duties: OFFICIAL_AGENT_DUTIES,
      current: "legacy-job",
      locale: "en",
    });
    expect(m.selectedKey).toBe("duty:legacy-job");
    expect(m.options.at(-1)).toMatchObject({
      role: "legacy-job",
      needsSentence: true,
    });
  });

  it("speaks French", () => {
    const m = buildDutyPicker({ duties: ALL, current: null, locale: "fr" });
    expect(m.noun).toBe("Fonction");
    expect(m.addLabel).toBe("Ajouter une fonction…");
    expect(m.options[0]!.label).toBe("Générale");
    expect(m.options.find((o) => o.role === "crm-worker")!.effects).toBe(
      "Charge 2 compétences · Demande d’abord · Tourne en tâche de fond"
    );
  });

  it("round-trips a picker key to its value", () => {
    expect(roleOfDutyPickerKey(dutyPickerKey("reviewer"))).toBe("reviewer");
    expect(roleOfDutyPickerKey(dutyPickerKey(null))).toBeNull();
  });

  it("names a duty value by the catalog", () => {
    expect(dutyLabelOf("crm-worker", ALL, "en")).toBe("CRM keeper");
    expect(dutyLabelOf("crm-worker", ALL, "fr")).toBe("Gardien du CRM");
    expect(dutyLabelOf("sales-desk", ALL, "fr")).toBe("Sales desk");
    expect(dutyLabelOf(null, ALL)).toBeNull();
    expect(dutyLabelOf("unknown", ALL)).toBeNull();
  });
});
