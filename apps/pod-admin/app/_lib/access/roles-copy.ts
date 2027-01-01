/**
 * Roles' words — what a role is called and allows, wherever a role is drawn
 * (Permissions' home, Roles, a role's page, an agent's role chip), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type.
 *
 * The built-in roles are the pod's presets (`GRANT_PRESETS`); their names
 * here are the product's words for them, keyed by preset id (founder, 10–11
 * Dec 2026: "AI — read & propose" was called Standard; 19 Dec 2026: Normal). A custom role's name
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
  "role.preset.agent-read-propose.name": "Normal",
  "role.preset.agent-read-propose.line":
    "Reads everything and changes things, deletes with Undo. Never purges or approves.",
  "role.preset.agent-read-suggest.name": "Read & suggest",
  "role.preset.agent-read-suggest.line":
    "Reads everything and suggests changes, each one waiting for your approval.",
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

  // Roles over the whole pod (Owner and Admin are the vocabulary's words).
  "role.pod.member.name": "Member",
  "role.pod.owner.line": "Owns the pod: everything in it.",
  "role.pod.admin.line": "Runs the pod: everything in it.",
  "role.pod.member.line": "Access comes from their spaces.",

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
  "role.holders.kind.agent": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.kind.computer":
    "{n, plural, one {# computer} other {# computers}}",
  "role.holders.kind.app": "{n, plural, one {# app} other {# apps}}",
  "role.holders.kind.key": "{n, plural, one {# key} other {# keys}}",
  "role.holders.join": "{head} · {tail}",
  "role.holderKind.computer": "Computer",
  "role.holderKind.app": "App",
  "role.holderKind.key": "Key",
  "role.holders.people": "{n, plural, one {# person} other {# people}}",
  "role.holders.none": "No one yet",
  // A built-in role leaves no trace: its holders have the same access.
  "role.holders.sameAccess": "Same access as {role}",
  "role.holders.byAccess": "Matched by their access",
  // A holder given a role that no longer equals it: it keeps the role's name.
  "role.held.customised": "{role} · customised",
  "role.held.narrowed": "{role} · narrowed",
  "role.origin.mine": "Only you",
  "role.madeBy": "Made by {name}",
  "role.where": "Where",
  "role.where.spaces": "Spaces",
  "role.where.everywhere": "Everywhere",
  "role.where.only": "{spaces} only",
  "role.where.count": "{n, plural, one {# space} other {# spaces}}",
  "role.where.projects": "{n, plural, one {# project} other {# projects}}",
} as const;

export const fr: Catalog<typeof en> = {
  "role.preset.agent-read-propose.name": "Normal",
  "role.preset.agent-read-propose.line":
    "Lit tout et modifie, supprime avec annulation. Ne purge ni n’approuve jamais.",
  "role.preset.agent-read-suggest.name": "Lecture et suggestions",
  "role.preset.agent-read-suggest.line":
    "Lit tout et suggère des modifications, chacune en attente de votre approbation.",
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

  "role.pod.member.name": "Membre",
  "role.pod.owner.line": "Possède le pod : tout ce qu’il contient.",
  "role.pod.admin.line": "Gère le pod : tout ce qu’il contient.",
  "role.pod.member.line": "Son accès vient de ses espaces.",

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

  "role.holders.kind.agent": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.kind.computer":
    "{n, plural, one {# ordinateur} other {# ordinateurs}}",
  "role.holders.kind.app":
    "{n, plural, one {# application} other {# applications}}",
  "role.holders.kind.key": "{n, plural, one {# clé} other {# clés}}",
  "role.holders.join": "{head} · {tail}",
  "role.holderKind.computer": "Ordinateur",
  "role.holderKind.app": "Application",
  "role.holderKind.key": "Clé",
  "role.holders.people": "{n, plural, one {# personne} other {# personnes}}",
  "role.holders.none": "Personne pour l’instant",
  "role.holders.sameAccess": "Même accès que {role}",
  "role.holders.byAccess": "Reconnus à leur accès",
  "role.held.customised": "{role} · personnalisé",
  "role.held.narrowed": "{role} · restreint",
  "role.origin.mine": "Vous seul",
  "role.madeBy": "Créé par {name}",
  "role.where": "Où",
  "role.where.spaces": "Espaces",
  "role.where.everywhere": "Partout",
  "role.where.only": "{spaces} seulement",
  "role.where.count": "{n, plural, one {# espace} other {# espaces}}",
  "role.where.projects": "{n, plural, one {# projet} other {# projets}}",
};

export const ROLES_CATALOGS = { en, fr };
