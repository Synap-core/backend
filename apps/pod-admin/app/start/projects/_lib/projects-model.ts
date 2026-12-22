/**
 * `/start/projects` — "Start your first projects": the templates the step
 * proposes.
 *
 * Pure. Deterministic for now: the intent answer names the template to start
 * with, and a few strong signals in the tools already on the pod add a
 * second (plan 07f25702 §"Admin" 3). A card is a TEMPLATE of the pod's own
 * catalog: what it sets up is a space and what goes with it (one space per
 * domain: a project is a filter across spaces, never a space named after it),
 * and nothing is created until the admin confirms in the Marketplace's guided
 * install, which is direct for the signed-in admin.
 *
 * SEAM (a later wave): `proposeFirstProjects` is the ONE place the proposals
 * are decided. AI-analysed proposals replace its body (reading the intent,
 * the tools and what the person said) and keep this signature; no page reads
 * the tables below.
 */

/** How many template cards the step proposes at most. */
export const PROJECT_CARD_COUNT = 3;

/** What `proposeFirstProjects` reads. */
export interface ProjectProposalInput {
  /** The start slug the person picked, or null. */
  intent: string | null;
  /** The names of the tools already on the pod (may be empty). */
  toolNames: readonly string[];
}

/** A template proposed, with why (shown as the card's one line of reason). */
export interface ProposedTemplate {
  slug: string;
  because: "intent" | "tools";
}

/** The start slugs of the bundled templates are template slugs themselves. */
const TEMPLATE_BY_INTENT = new Set([
  "crm",
  "builder",
  "content-os",
  "operations",
]);

/** A tool name that strongly says which template its owner works in. */
const TEMPLATE_BY_TOOL: ReadonlyArray<readonly [RegExp, string]> = [
  [/github/i, "builder"],
  [/postiz|canva/i, "content-os"],
  [/apollo|stripe|cal\.?com|hubspot/i, "crm"],
];

/** THE seam: the templates to propose, in order, each once. */
export function proposeFirstProjects(
  input: ProjectProposalInput
): ProposedTemplate[] {
  const out: ProposedTemplate[] = [];
  const add = (slug: string, because: ProposedTemplate["because"]) => {
    if (out.length < PROJECT_CARD_COUNT && !out.some((p) => p.slug === slug)) {
      out.push({ slug, because });
    }
  };
  if (input.intent && TEMPLATE_BY_INTENT.has(input.intent)) {
    add(input.intent, "intent");
  }
  for (const name of input.toolNames) {
    for (const [pattern, slug] of TEMPLATE_BY_TOOL) {
      if (pattern.test(name)) add(slug, "tools");
    }
  }
  return out;
}

/**
 * The cards: each proposed template the catalog holds, in proposal order. A
 * template the catalog does not hold is never drawn.
 */
export function pickTemplateCards<T extends { slug: string }>(
  catalog: readonly T[],
  proposals: readonly ProposedTemplate[]
): Array<{ entry: T; because: ProposedTemplate["because"] }> {
  const out: Array<{ entry: T; because: ProposedTemplate["because"] }> = [];
  for (const p of proposals) {
    const entry = catalog.find((e) => e.slug === p.slug);
    if (entry) out.push({ entry, because: p.because });
  }
  return out;
}
