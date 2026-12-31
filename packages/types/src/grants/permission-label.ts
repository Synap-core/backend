/**
 * One permission in words — the ONE wording for a grant-grammar permission
 * that a person reads one at a time: the consent page, the key editor's
 * "what changes", a refusal, an access request (Access in pod admin P1,
 * design 8a6437cb §7.1: moved here from pod admin's consent model so the
 * editor, the refusals and the requests say the same thing).
 *
 * Every noun and gate verb comes from the vocabulary door through
 * `./catalog.ts`; the plain verbs are the consent page's ("Edit", never
 * "Update"). Pure.
 */

import { intentRunLabel } from "../capability-intents/index.js";
import {
  hasIntentLabel,
  hasVocabularyNoun,
  resolveGrantPermissionSentence,
  resolveIntentLabel,
} from "../vocabulary/index.js";
import { catalogLocaleOf } from "../vocabulary/translate.js";
import {
  grantActionLabel,
  grantKindLabel,
  grantPlainAction,
  grantSubjectLabel,
  isKindQualifiedGrantSubject,
  resolveEventFamilyPermissionLabel,
} from "./catalog.js";
import { GRANT_ACTIONS, parsePermission } from "./grammar.js";
import { FULL_ACCESS_LABEL } from "./summary.js";

/**
 * A permission's object and verb, read by the grammar's own parse
 * (`<subject>[.<kind>].<action>`, a kind only on a qualified subject):
 * `entity.post.read` → object `entity.post`, kind `post`, action `read`;
 * `entity.read` → kind `*`; `document.update` → object `document`;
 * `playbook.run` → object `playbook`, action `run`; a bare `entity.post`,
 * `entity.*` or `proposal` → action null (it grants read, create, update and
 * delete); `*` → subject `*`.
 */
export function permissionParts(permission: string): {
  object: string;
  subject: string;
  kind: string | null;
  action: string | null;
} {
  let segs: string[];
  try {
    segs = parsePermission(permission);
  } catch {
    segs = permission.split(".");
  }
  const subject = segs[0] ?? "";
  const verb = (v: string | undefined) => (v && v !== "*" ? v : null);
  // A capability's qualifier is an INTENT, not a kind: the object stays
  // `capability` (one "Tools" row), the intent rides in `kind` for the label.
  if (subject === "capability") {
    return {
      object: subject,
      subject,
      kind: verb(segs[1]),
      action: verb(segs[2]),
    };
  }
  // An activity FAMILY (`event.ci.create`) is not a kind either: one
  // Activity row, the family named in the permission's label.
  if (subject === "event") {
    return {
      object: subject,
      subject,
      kind: null,
      action: verb(segs[2]),
    };
  }
  if (isKindQualifiedGrantSubject(subject)) {
    const kind = segs[1] ?? "*";
    return {
      object: `${subject}.${kind}`,
      subject,
      kind,
      action: verb(segs[2]),
    };
  }
  return {
    object: subject,
    subject,
    kind: null,
    // `facet.attach` IS `facet.create` (#411): one treatment for both.
    action: grantPlainAction(subject, verb(segs[1])),
  };
}

/**
 * A DECISION permission: any verb a pattern NAMES beyond read / create /
 * update / delete (`proposal.approve`, `entity.post.archive`, `playbook.run`),
 * and full access (`*`).
 */
export function isDecisionPermission(permission: string): boolean {
  const { subject, action } = permissionParts(permission);
  if (subject === "*") return true;
  return (
    action !== null && !(GRANT_ACTIONS as readonly string[]).includes(action)
  );
}

const ACTION_WORDS: Record<string, string> = {
  read: "Read",
  create: "Create",
  update: "Edit",
  delete: "Delete",
};

/**
 * A role on a record (`facet.create`, `facet.delete`, and the door's spelling
 * `facet.attach` / `facet.detach`): the person reads the act, not the row.
 */
const ROLE_ON_RECORD_WORDS: Record<string, string> = {
  create: "Add roles to records",
  delete: "Remove roles from records",
};

/**
 * A bare subject or kind (`entity.post`, `entity.*`): every plain verb,
 * "Read, create, edit and delete".
 */
const ALL_PLAIN_VERBS = GRANT_ACTIONS.map((a, i) =>
  i === 0 ? ACTION_WORDS[a] : ACTION_WORDS[a]!.toLowerCase()
)
  .join(", ")
  .replace(/, (\w+)$/, " and $1");

/** A table's own row for `key` (never `constructor` or `__proto__`). */
const own = <T>(
  table: Readonly<Record<string, T>>,
  key: string
): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * The name a person gave a kind the vocabulary has no noun for: control
 * characters out, cut at 60, or null. Only such a kind takes a name: a
 * system kind always reads as the vocabulary says it.
 */
function givenName(
  kind: string,
  kindNames: Readonly<Record<string, string>> | undefined
): string | null {
  if (!kindNames || hasVocabularyNoun(kind)) return null;
  const raw = own(kindNames, kind);
  if (typeof raw !== "string") return null;
  const name = raw
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return name ? name.slice(0, 60) : null;
}

/** A vocabulary noun mid-sentence: "Posts" → "posts"; "AI agents" stays. */
const midSentence = (noun: string) =>
  /^[A-Z]{2}/.test(noun) ? noun : noun.charAt(0).toLowerCase() + noun.slice(1);

/**
 * A plain-language line for a grant-grammar permission
 * (`<subject>[.<kind>].<action>`), every noun and gate verb from the
 * vocabulary door: `entity.post.create` → "Create posts", `document.update` →
 * "Edit documents", `entity.read` → "Read everything in it",
 * `proposal.approve` → "Approve changes waiting for your review",
 * `entity.post.archive` → "Archive posts", `playbook.run` → "Run processes",
 * `entity.deal.transition` → "Move deals", `entity.*.delete` → "Delete
 * everything in it, with Undo" (the soft delete), `entity.*` → "Read, create, edit
 * and delete everything in it", `capability.publish_post.run` → "Publish
 * posts with your tools", `*` → "Full access". The raw permission is
 * shown beside it, so an unusual one is never hidden behind a friendly word.
 */
export function permissionLabel(permission: string): string {
  return permissionLabelNamed(permission);
}

/**
 * {@link permissionLabel} with the pod's own names for kinds the vocabulary
 * has no noun for (`kind` → name). A separate function, so
 * `permissions.map(permissionLabel)` stays a map over one argument.
 */
export function permissionLabelNamed(
  permission: string,
  /** The pod's own names for kinds a person defined (`kind` → name). */
  kindNames?: Readonly<Record<string, string>>
): string {
  if (catalogLocaleOf(undefined) === "fr")
    return permissionLabelFr(permission, kindNames);
  const { subject, kind, action } = permissionParts(permission);
  if (subject === "*") return FULL_ACCESS_LABEL;
  // The narrow in-app right (founder, 29 Dec 2026): a trusted app lets the
  // person approve an everyday change or a simple import, start a playbook that
  // cannot act outside the pod or let it go on, with a tap. Never sending,
  // deleting, sharing or paying: those keep the pod's own confirm page.
  if (subject === "proposal" && action === "approve_ordinary") {
    return "Approve everyday changes and simple imports, start playbooks and move them to their next step, with a tap in the app (never sending, deleting or sharing)";
  }
  if (subject === "proposal" && action && isDecisionPermission(permission)) {
    return `${grantActionLabel(action)} changes waiting for your review`;
  }
  // A capability's qualifier is the INTENT a run serves, never a kind
  // (decision 2A, 2026-10-28): `capability.publish_post.run` → "Publish posts
  // with your tools". Every other capability permission reads as before
  // (`capability.run` → "Run tools"): `permissionParts` gives it no kind.
  if (subject === "capability" && action === "run" && kind)
    return intentRunLabel(kind);
  if (subject === "event" && action) {
    const family = resolveEventFamilyPermissionLabel(permission);
    if (family) return family;
  }
  // "Add to your Library", never "Create library groups": the act is keeping
  // a link, not making a group (founder, 29 Dec 2026).
  if (subject === "library" && action === "create") {
    const said = resolveGrantPermissionSentence(permission);
    if (said) return said;
  }
  if (subject === "facet" && action && ROLE_ON_RECORD_WORDS[action]) {
    return ROLE_ON_RECORD_WORDS[action];
  }
  // A gate verb (archive, merge, run, …) in the vocabulary's words.
  const verb =
    action === null
      ? ALL_PLAIN_VERBS
      : (own(ACTION_WORDS, action) ?? grantActionLabel(action));
  // A record's delete is the SOFT delete (`entities.delete`: Undo restores
  // it); deleting for good is a pod admin's act no key holds. Said, so
  // "Delete everything" never reads as a purge (permission model B.2).
  const undo = subject === "entity" && action === "delete" ? ", with Undo" : "";
  if (kind === "*") return `${verb} everything in it${undo}`;
  const given = kind ? givenName(kind, kindNames) : null;
  if (given) return `${verb} “${given}”${undo}`;
  const noun = kind ? grantKindLabel(kind) : grantSubjectLabel(subject);
  return `${verb} ${midSentence(noun)}${undo}`;
}

/** The plain verbs in French (the vocabulary's own words for gate verbs). */
const FR_ACTION_WORDS: Record<string, string> = {
  read: "Lire",
  create: "Créer",
  update: "Modifier",
  delete: "Supprimer",
};

/** The intents whose run is not "with your tools" (as the English says it). */
const FR_INTENTS_WITHOUT_TOOLS: ReadonlySet<string> = new Set([
  "delegate_agent_task",
  "search_library",
]);

/** The activity families in French, as a plural noun phrase. */
const FR_EVENT_FAMILIES: Readonly<Record<string, string>> = {
  dev: "événements de développement",
  ci: "événements d’intégration continue (CI)",
};

/** A permission in French: the same reading as {@link permissionLabel}. */
const FR_SESSION_WORDS: Readonly<Record<string, string>> = {
  read: "Lire",
  create: "Lancer",
  update: "Modifier",
};

function permissionLabelFr(
  permission: string,
  kindNames?: Readonly<Record<string, string>>
): string {
  const { subject, kind, action } = permissionParts(permission);
  if (subject === "*") return "Accès complet";
  if (subject === "proposal" && action === "approve_ordinary") {
    return "Approuver les modifications courantes et les imports simples, lancer des processus et les faire passer à l’étape suivante, d’un geste dans l’application (jamais d’envoi, de suppression ni de partage)";
  }
  if (subject === "proposal" && action && isDecisionPermission(permission)) {
    return `${grantActionLabel(action)} les modifications en attente de votre validation`;
  }
  if (subject === "proposal" && action === "read") {
    return "Lire les modifications en attente de votre validation";
  }
  if (subject === "chat" && action === "stream") {
    return "Discuter avec l’IA dans la conversation";
  }
  if (subject === "library" && action === "create") {
    const said = resolveGrantPermissionSentence(permission);
    if (said) return said;
  }
  // "Travaux" alone reads as building jobs to a tradesperson: say whose.
  if (subject === "session" && action) {
    const verbFr = own(FR_SESSION_WORDS, action);
    if (verbFr) return `${verbFr} le travail de l’assistant`;
  }
  if (subject === "facet" && action === "create") {
    return "Ajouter des rôles aux fiches";
  }
  if (subject === "facet" && action === "delete") {
    return "Retirer des rôles des fiches";
  }
  // An intent a run serves, in the vocabulary's French short name; one it
  // does not name keeps the English sentence, never a humanized slug.
  if (subject === "capability" && action === "run" && kind) {
    if (!hasIntentLabel(kind)) return intentRunLabel(kind);
    const said = resolveIntentLabel(kind, { locale: "fr" });
    return FR_INTENTS_WITHOUT_TOOLS.has(kind)
      ? said
      : `${said} avec vos outils`;
  }
  // One activity family; a family the French does not name keeps English.
  if (subject === "event" && action) {
    const english = resolveEventFamilyPermissionLabel(permission, "en");
    if (english) {
      const family = own(
        FR_EVENT_FAMILIES,
        parsePermission(permission)[1] ?? ""
      );
      if (!family) return english;
      const verbFr = own(FR_ACTION_WORDS, action) ?? grantActionLabel(action);
      return `${verbFr} ${action === "create" ? "des" : "les"} ${family}`;
    }
  }
  const verb =
    action === null
      ? "Lire, créer, modifier et supprimer"
      : (own(FR_ACTION_WORDS, action) ?? grantActionLabel(action));
  const undo =
    subject === "entity" && action === "delete" ? ", avec Annuler" : "";
  if (kind === "*") return `${verb} tout${undo}`;
  const given = kind ? givenName(kind, kindNames) : null;
  const noun = given
    ? `« ${given} »`
    : midSentence(kind ? grantKindLabel(kind) : grantSubjectLabel(subject));
  // "Créer des notes", "Lire les notes": a plural noun, every time.
  return `${verb} ${action === "create" ? "des" : "les"} ${noun}${undo}`;
}
