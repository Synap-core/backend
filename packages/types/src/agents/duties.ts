/**
 * Agent DUTIES — what an agent is for (founder decisions, 30 Nov 2026, on
 * proposal 76e083c6 "Agent jobs: what they are and how to choose one").
 *
 * A duty is a standing responsibility ("Reviewer", "CRM keeper"), chosen
 * from a defined, discoverable catalog, never typed as free text. People see
 * the word "Duty" (French « Fonction »); the wire keeps `role` and the column
 * keeps `users.agent_role` (decision D8), so every CLI, playbook
 * `runner: { role }` and package that names a role keeps working.
 *
 * The catalog has two parts, built like agent templates (0404):
 *  - OFFICIAL duties: {@link OFFICIAL_AGENT_DUTIES}, seeded on every pod by
 *    migration 0469 into `agent_duties` (source `official`);
 *  - POD-LOCAL duties: added on one pod (source `pod`) — by a person or a pod
 *    admin directly, by an agent only through a proposal — or written by
 *    0469 from a value an agent already had ("needs a sentence").
 *
 * "General" — no duty — is the engine's own agent: `role` null.
 *
 * ONE OBJECT (0506, founder decisions of 10-11 Dec 2026): a duty IS a
 * personality. Every duty is a pod-wide `personalities` row with the same
 * slug, carrying its write mode and worker flag; an agent's duty is its
 * DEFAULT personality, and it may hold others it can also be. The
 * `AgentDuty` shape below stays the duty doors' projection of that row.
 * A personality never grants access.
 *
 * This file is the ONE place a duty value is resolved, refused and shown:
 * the pod's doors, pod-admin's picker, the MCP roster and the CLI read it.
 * Pure: no I/O, safe in Node, the browser, Electron and the CLI.
 */

import {
  ambientCatalogLocale,
  createT,
  type Catalog,
  type Locale,
} from "../i18n/index.js";
import { agentRoleSlug, isAgentRoleSlug } from "./seats.js";

/** Where a duty comes from: the Synap catalog, or this pod. */
export type AgentDutySource = "official" | "pod";

/**
 * How a duty suggests its agent's writes land when it is approved (D6). The
 * person still confirms at approval; nothing is applied unseen. `null` on a
 * duty = "as approved": it suggests nothing.
 */
export type AgentDutyWriteMode = "ask-first" | "create-with-undo";

export const AGENT_DUTY_WRITE_MODES: readonly AgentDutyWriteMode[] = [
  "ask-first",
  "create-with-undo",
];

/** A duty's one-sentence limit (the picker shows it whole). */
export const AGENT_DUTY_SENTENCE_MAX = 200;
/** A duty's name limit (the same as the old job label). */
export const AGENT_DUTY_LABEL_MAX = 80;
/** At most this many skills ride a duty. */
export const AGENT_DUTY_SKILLS_MAX = 12;

/** One duty, as the pod stores and serves it. */
export interface AgentDuty {
  /** The value stored in `users.agent_role` and matched by `runner: { role }`. */
  slug: string;
  /**
   * Its name. An official duty's is the catalog's English word (a person sees
   * it in their language through {@link dutyWords}); a pod-local one's is
   * what its author wrote, never translated.
   */
  label: string;
  /** One plain sentence: what it does. `null` = it still needs one. */
  sentence: string | null;
  /** Skills its agent loads (attached as the agent's `duty` preset). */
  skills: string[];
  /** The write mode it suggests at approval; `null` = as approved. */
  writeMode: AgentDutyWriteMode | null;
  /** Meant to run headless, as a worker (`synap worker --agent <slug>`). */
  worker: boolean;
  source: AgentDutySource;
}

/**
 * The starter duties (D3: all seven of §3.3, "General" being no duty), and
 * the orchestrator's (15 Dec 2026).
 * `crm-worker`, `editor` and `video-render` keep the spellings already in use
 * (the pod's one real job, the playbook-runner fixtures), so nothing is
 * renamed. Skills name seeded teaching skills (`skills/synap/*`).
 */
export const OFFICIAL_AGENT_DUTIES: readonly AgentDuty[] = [
  {
    slug: "developer",
    label: "Developer",
    sentence: "Writes and fixes code in the repositories on its computer.",
    skills: ["system/synap/focus-sessions", "system/synap/work-flow"],
    writeMode: "create-with-undo",
    worker: true,
    source: "official",
  },
  {
    slug: "reviewer",
    label: "Reviewer",
    sentence: "Reads others’ work and says what must change; never ships.",
    skills: ["system/synap/reading", "system/synap/asks"],
    writeMode: "ask-first",
    worker: true,
    source: "official",
  },
  {
    slug: "crm-worker",
    label: "CRM keeper",
    sentence: "Keeps people, companies and deals in your pod up to date.",
    skills: ["system/synap/crm", "system/synap/multi-entity-capture"],
    writeMode: "ask-first",
    worker: true,
    source: "official",
  },
  {
    slug: "researcher",
    label: "Researcher",
    sentence: "Finds and reads sources, and files what it learned.",
    skills: ["system/synap/reading", "system/synap/capture"],
    writeMode: "create-with-undo",
    worker: true,
    source: "official",
  },
  {
    slug: "editor",
    label: "Editor",
    sentence: "Drafts and edits text for you to publish.",
    skills: ["system/synap/content-os", "system/synap/writing-titles"],
    writeMode: "ask-first",
    // "Optional" in the proposal: it may run as a worker, it is not meant to.
    worker: false,
    source: "official",
  },
  {
    slug: "video-render",
    label: "Media renderer",
    sentence: "Renders and cuts video and audio with its computer’s tools.",
    skills: ["system/synap/creative-loop"],
    writeMode: "create-with-undo",
    worker: true,
    source: "official",
  },
  // The designated orchestrator's role (founder decisions, 15 Dec 2026;
  // seeded by 0529, not 0469/0506): plans, hands each piece with a role,
  // follows, brings results to review. Not a worker: an orchestrator is
  // talked to (a chat app, Synap AI, an interactive agent), never woken.
  {
    slug: "orchestrator",
    label: "Orchestrator",
    sentence:
      "Plans the work, hands each piece to an agent with a role, and brings the results to you.",
    skills: ["system/synap/hand-off", "system/synap/focus-sessions"],
    writeMode: "ask-first",
    worker: false,
    source: "official",
  },
];

export const OFFICIAL_AGENT_DUTY_SLUGS: readonly string[] =
  OFFICIAL_AGENT_DUTIES.map((d) => d.slug);

export function isOfficialAgentDutySlug(slug: string): boolean {
  return OFFICIAL_AGENT_DUTY_SLUGS.includes(slug);
}

/**
 * The duty a value names, or null. Accepts the slug ("crm-worker"), the
 * label in any case ("crm keeper"), or a label written as a slug
 * ("crm-keeper") — what an older CLI sends from `--as "CRM keeper"`. Never a
 * guess beyond that: an unknown value is refused (D5), not matched loosely.
 */
export function findAgentDuty(
  value: string | null | undefined,
  duties: readonly AgentDuty[]
): AgentDuty | null {
  const v = value?.trim();
  if (!v) return null;
  const bySlug = duties.find((d) => d.slug === v);
  if (bySlug) return bySlug;
  const lower = v.toLowerCase();
  const byLabel = duties.find((d) => d.label.trim().toLowerCase() === lower);
  if (byLabel) return byLabel;
  const asSlug = agentRoleSlug(v);
  if (!asSlug) return null;
  return (
    duties.find((d) => d.slug === asSlug) ??
    duties.find((d) => agentRoleSlug(d.label) === asSlug) ??
    null
  );
}

/**
 * The refusal of an unknown duty value (D5): the value, every duty the pod
 * knows, and how to add one. English: the CLI, MCP and the API's errors are
 * never translated (i18n §7).
 */
export function unknownAgentDutyMessage(
  value: string,
  duties: readonly AgentDuty[]
): string {
  const known = duties.map((d) => `${d.slug} (${d.label})`).join(", ");
  return (
    `"${value}" is not a duty on this pod. ` +
    (known ? `Its duties: ${known}. ` : "It has no duties yet. ") +
    `Leave it out for the engine's own agent, or add one: synap agents duties add "<name>".`
  );
}

/** The reason code every door answers an unknown duty with. */
export const UNKNOWN_AGENT_DUTY = "UNKNOWN_AGENT_DUTY";

export type AgentDutyDraftProblem =
  "label" | "sentence" | "skills" | "writeMode" | "slug";

/** A pod-local duty a person or an agent asks to add. */
export interface AgentDutyDraft {
  label: string;
  sentence: string;
  skills?: readonly string[];
  writeMode?: AgentDutyWriteMode | null;
  worker?: boolean;
}

/**
 * Check a draft duty and derive its slug from its name. Every problem at
 * once, so a form marks each field.
 */
export function parseAgentDutyDraft(
  draft: AgentDutyDraft
):
  | { ok: true; duty: Omit<AgentDuty, "source"> }
  | { ok: false; problems: AgentDutyDraftProblem[] } {
  const problems: AgentDutyDraftProblem[] = [];
  const label = draft.label?.trim() ?? "";
  const sentence = draft.sentence?.trim() ?? "";
  if (!label || label.length > AGENT_DUTY_LABEL_MAX) problems.push("label");
  const slug = agentRoleSlug(label);
  if (label && !isAgentRoleSlug(slug)) problems.push("slug");
  if (!sentence || sentence.length > AGENT_DUTY_SENTENCE_MAX)
    problems.push("sentence");
  const skills = [
    ...new Set((draft.skills ?? []).map((s) => s.trim()).filter(Boolean)),
  ];
  if (
    skills.length > AGENT_DUTY_SKILLS_MAX ||
    skills.some((s) => s.length > 200 || /\s/.test(s))
  )
    problems.push("skills");
  const writeMode = draft.writeMode ?? null;
  if (writeMode !== null && !AGENT_DUTY_WRITE_MODES.includes(writeMode))
    problems.push("writeMode");
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    duty: {
      slug,
      label,
      sentence,
      skills,
      writeMode,
      worker: draft.worker === true,
    },
  };
}

// ── Words ────────────────────────────────────────────────────────────────

/**
 * The duty words a person reads (i18n: chrome goes through a catalog). An
 * official duty's name and sentence are Synap's words, so they are here; a
 * pod-local duty's are content, shown as written.
 */
export const dutyCatalogEn = {
  "duty.noun": "Duty",
  "duty.general.label": "General",
  "duty.general.sentence": "Does whatever you hand it; the engine’s own agent.",
  "duty.developer.label": "Developer",
  "duty.developer.sentence":
    "Writes and fixes code in the repositories on its computer.",
  "duty.reviewer.label": "Reviewer",
  "duty.reviewer.sentence":
    "Reads others’ work and says what must change; never ships.",
  "duty.crm-worker.label": "CRM keeper",
  "duty.crm-worker.sentence":
    "Keeps people, companies and deals in your pod up to date.",
  "duty.researcher.label": "Researcher",
  "duty.researcher.sentence":
    "Finds and reads sources, and files what it learned.",
  "duty.editor.label": "Editor",
  "duty.editor.sentence": "Drafts and edits text for you to publish.",
  "duty.video-render.label": "Media renderer",
  "duty.video-render.sentence":
    "Renders and cuts video and audio with its computer’s tools.",
  "duty.orchestrator.label": "Orchestrator",
  "duty.orchestrator.sentence":
    "Plans the work, hands each piece to an agent with a role, and brings the results to you.",
  "duty.needsSentence": "No sentence yet: say what it does.",
  "duty.effect.skills":
    "{n, plural, one {Loads # skill} other {Loads # skills}}",
  "duty.effect.askFirst": "Asks first",
  "duty.effect.createWithUndo": "Creates with undo",
  "duty.effect.asApproved": "Writes as approved",
  "duty.effect.worker": "Runs as a worker",
  "duty.add": "Add a duty…",
  "duty.podLocal": "Added on this pod",
} as const;

export const dutyCatalogFr: Catalog<typeof dutyCatalogEn> = {
  "duty.noun": "Fonction",
  "duty.general.label": "Générale",
  "duty.general.sentence":
    "Fait ce que vous lui confiez ; l’agent propre au moteur.",
  "duty.developer.label": "Développeur",
  "duty.developer.sentence":
    "Écrit et corrige le code des dépôts de son ordinateur.",
  "duty.reviewer.label": "Relecteur",
  "duty.reviewer.sentence":
    "Relit le travail des autres et dit ce qui doit changer ; ne livre jamais.",
  "duty.crm-worker.label": "Gardien du CRM",
  "duty.crm-worker.sentence":
    "Tient à jour les personnes, entreprises et affaires de votre pod.",
  "duty.researcher.label": "Chercheur",
  "duty.researcher.sentence":
    "Trouve et lit des sources, et classe ce qu’il a appris.",
  "duty.editor.label": "Rédacteur",
  "duty.editor.sentence": "Rédige et corrige des textes que vous publiez.",
  "duty.video-render.label": "Monteur média",
  "duty.video-render.sentence":
    "Rend et coupe la vidéo et le son avec les outils de son ordinateur.",
  "duty.orchestrator.label": "Orchestrateur",
  "duty.orchestrator.sentence":
    "Planifie le travail, confie chaque partie à un agent avec un rôle, et vous en rapporte les résultats.",
  "duty.needsSentence": "Pas encore de phrase : dites ce qu’elle fait.",
  "duty.effect.skills":
    "{n, plural, one {Charge # compétence} other {Charge # compétences}}",
  "duty.effect.askFirst": "Demande d’abord",
  "duty.effect.createWithUndo": "Crée avec annulation",
  "duty.effect.asApproved": "Écrit comme approuvé",
  "duty.effect.worker": "Tourne en tâche de fond",
  "duty.add": "Ajouter une fonction…",
  "duty.podLocal": "Ajoutée sur ce pod",
};

export const dutyCatalogs = { en: dutyCatalogEn, fr: dutyCatalogFr } as const;

type DutyKey = keyof typeof dutyCatalogEn;

/** A duty's name and sentence in `locale` (official: the catalog; pod: as written). */
export function dutyWords(
  duty: Pick<AgentDuty, "slug" | "label" | "sentence" | "source">,
  locale: Locale = ambientCatalogLocale()
): { label: string; sentence: string | null } {
  const t = createT(locale, dutyCatalogs);
  if (duty.source === "official") {
    const labelKey = `duty.${duty.slug}.label` as DutyKey;
    const sentenceKey = `duty.${duty.slug}.sentence` as DutyKey;
    if (labelKey in dutyCatalogEn && sentenceKey in dutyCatalogEn) {
      return {
        label: (t as (k: DutyKey) => string)(labelKey),
        sentence: (t as (k: DutyKey) => string)(sentenceKey),
      };
    }
  }
  return { label: duty.label, sentence: duty.sentence };
}

/** The name a duty value shows ("crm-worker" → "CRM keeper"); null for none. */
export function dutyLabelOf(
  role: string | null | undefined,
  duties: readonly AgentDuty[],
  locale: Locale = ambientCatalogLocale()
): string | null {
  if (!role) return null;
  const duty = duties.find((d) => d.slug === role);
  return duty ? dutyWords(duty, locale).label : null;
}

// ── The picker (one view model for the agent page, the move dialog and the
//    device approval row) ───────────────────────────────────────────────────

export interface DutyPickerOption {
  /** The value to send: a slug, or null for General. */
  role: string | null;
  /** A stable key for the radio (General = "general"). */
  key: string;
  label: string;
  /** Its sentence; for a pod-local duty without one, the "needs" line. */
  sentence: string;
  needsSentence: boolean;
  /** "Loads 2 skills · Asks first · Runs as a worker"; null for General. */
  effects: string | null;
  source: AgentDutySource | null;
}

export interface DutyPickerModel {
  /** General first, then the official duties, then this pod's (by name). */
  options: DutyPickerOption[];
  /** The selected option's key. */
  selectedKey: string;
  /** The last item's words: "Add a duty…". */
  addLabel: string;
  /** The noun to title the picker with: "Duty" / « Fonction ». */
  noun: string;
}

/** The key the General option is listed under. */
export const GENERAL_DUTY_KEY = "general";

/** The picker key of a duty value (General for none). */
export function dutyPickerKey(role: string | null | undefined): string {
  return role ? `duty:${role}` : GENERAL_DUTY_KEY;
}

/** The duty value a picker key stands for. */
export function roleOfDutyPickerKey(key: string): string | null {
  return key.startsWith("duty:") ? key.slice("duty:".length) : null;
}

/**
 * Build the picker: every duty with its sentence and what it changes.
 *
 * `current` is the agent's value. A value the pod no longer lists (a duty
 * read before 0469 backfilled it) is still shown, by its slug, so a person
 * never sees their agent's duty silently replaced by General.
 */
export function buildDutyPicker(input: {
  duties: readonly AgentDuty[];
  current: string | null | undefined;
  locale?: Locale;
}): DutyPickerModel {
  const locale = input.locale ?? ambientCatalogLocale();
  const t = createT(locale, dutyCatalogs);
  const official = input.duties.filter((d) => d.source === "official");
  const officialOrder = new Map(
    OFFICIAL_AGENT_DUTY_SLUGS.map((s, i) => [s, i])
  );
  official.sort(
    (a, b) =>
      (officialOrder.get(a.slug) ?? 99) - (officialOrder.get(b.slug) ?? 99)
  );
  const local = input.duties
    .filter((d) => d.source !== "official")
    .sort((a, b) => a.label.localeCompare(b.label));

  const effectsOf = (d: AgentDuty): string => {
    const parts: string[] = [];
    if (d.skills.length)
      parts.push(t("duty.effect.skills", { n: d.skills.length }));
    parts.push(
      d.writeMode === "ask-first"
        ? t("duty.effect.askFirst")
        : d.writeMode === "create-with-undo"
          ? t("duty.effect.createWithUndo")
          : t("duty.effect.asApproved")
    );
    if (d.worker) parts.push(t("duty.effect.worker"));
    // Marks, not a sentence: each is its own message.
    return parts.join(" · ");
  };

  const options: DutyPickerOption[] = [
    {
      role: null,
      key: GENERAL_DUTY_KEY,
      label: t("duty.general.label"),
      sentence: t("duty.general.sentence"),
      needsSentence: false,
      effects: null,
      source: null,
    },
    ...[...official, ...local].map((d): DutyPickerOption => {
      const words = dutyWords(d, locale);
      return {
        role: d.slug,
        key: dutyPickerKey(d.slug),
        label: words.label,
        sentence: words.sentence ?? t("duty.needsSentence"),
        needsSentence: !words.sentence,
        effects: effectsOf(d),
        source: d.source,
      };
    }),
  ];
  const current = input.current?.trim() || null;
  if (current && !options.some((o) => o.role === current)) {
    options.push({
      role: current,
      key: dutyPickerKey(current),
      label: current,
      sentence: t("duty.needsSentence"),
      needsSentence: true,
      effects: null,
      source: "pod",
    });
  }
  return {
    options,
    selectedKey: dutyPickerKey(current),
    addLabel: t("duty.add"),
    noun: t("duty.noun"),
  };
}
