/**
 * Roles' words — what a role is called and allows, wherever a role is drawn
 * (Permissions' home, Roles, a role's page, an agent's role chip), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type.
 *
 * The built-in roles are the pod's presets (`GRANT_PRESETS`); their names
 * here are the product's words for them, keyed by preset id (founder, 10–11
 * Dec 2026: "AI — read & propose" is called Standard). A custom role's name
 * is content, shown as written.
 *
 * Not here, on purpose: the area names (`copy.ts` `access.area.*`), the level
 * words (None · See · Change · Full, the vocabulary's) and a person's role
 * names (Owner · Admin · Editor · Viewer, `resolveMemberRoleLabel`).
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // Built-in roles: name and one line of what each allows.
  "role.preset.agent-read-propose.name": "Standard",
  "role.preset.agent-read-propose.line":
    "Reads everything and changes things. Never deletes or approves.",
  "role.preset.read-only-site.name": "Read-only site",
  "role.preset.read-only-site.line":
    "Sees records, documents and views. Changes nothing.",
  "role.preset.full-access.name": "Full access",
  "role.preset.full-access.line":
    "Everything the person who added it can do, deleting and approving too.",

  // People's roles: one line each (the name is the vocabulary's).
  "role.member.owner.line": "Owns a space: everything in it.",
  "role.member.admin.line": "Runs a space: everything in it.",
  "role.member.editor.line": "Changes what is in their spaces.",
  "role.member.viewer.line": "Sees their spaces.",

  // A custom role with no description: what it allows, from its levels.
  "role.summary.full": "Everything in {areas}",
  "role.summary.change": "Changes {areas}",
  "role.summary.see": "Sees {areas}",
  "role.summary.everything": "Everything",
  "role.summary.nothing": "Allows nothing yet",
  "role.summary.join": "{head} · {tail}",

  // What a role never allows.
  "role.never.deleteApprove": "Delete or approve",
  "role.never.deleteApproveIn": "Delete or approve in {areas}",

  // Where a role is from.
  "role.origin.custom": "Custom",
  "role.newName": "New role",
  "role.newNameN": "New role {n}",

  // Holders.
  "role.holders.agents": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.people": "{n, plural, one {# person} other {# people}}",
  "role.holders.none": "No one yet",
} as const;

export const fr: Catalog<typeof en> = {
  "role.preset.agent-read-propose.name": "Standard",
  "role.preset.agent-read-propose.line":
    "Lit tout et modifie. Ne supprime ni n’approuve jamais.",
  "role.preset.read-only-site.name": "Site en lecture seule",
  "role.preset.read-only-site.line":
    "Voit les fiches, les documents et les vues. Ne modifie rien.",
  "role.preset.full-access.name": "Accès total",
  "role.preset.full-access.line":
    "Tout ce que peut faire la personne qui l’a ajouté, suppression et approbation comprises.",

  "role.member.owner.line": "Possède un espace : tout ce qu’il contient.",
  "role.member.admin.line": "Gère un espace : tout ce qu’il contient.",
  "role.member.editor.line": "Modifie ce que contiennent ses espaces.",
  "role.member.viewer.line": "Voit ses espaces.",

  "role.summary.full": "Tout dans {areas}",
  "role.summary.change": "Modifie {areas}",
  "role.summary.see": "Voit {areas}",
  "role.summary.everything": "Tout",
  "role.summary.nothing": "Ne permet encore rien",
  "role.summary.join": "{head} · {tail}",

  "role.never.deleteApprove": "Supprimer ou approuver",
  "role.never.deleteApproveIn": "Supprimer ou approuver dans {areas}",

  "role.origin.custom": "Personnalisé",
  "role.newName": "Nouveau rôle",
  "role.newNameN": "Nouveau rôle {n}",

  "role.holders.agents": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.people": "{n, plural, one {# personne} other {# personnes}}",
  "role.holders.none": "Personne pour l’instant",
};

export const ROLES_CATALOGS = { en, fr };
