/**
 * The section pages' words (`section-hub.tsx`): what each section holds, one
 * line per page of its list saying what that page is for, and the words of
 * its dashboard (Needs you now, Now, Coming up, Earlier). English is
 * the source and the type; DRAFT French ("vous"), awaiting the founder's
 * review. A page's NAME is the nav's (`copy.ts` `nav.page.*`, or the
 * vocabulary's plural for a kind), never repeated here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "about.data":
    "What your pod holds: the kinds of things, the things themselves and your documents.",
  "about.engine":
    "What runs by itself: the event, the automation that reacts, the process it starts, and the tools they use.",
  "about.knowhow":
    "What the work is told: skills when it calls for them, rules every time, personalities any agent can take on.",
  "about.status":
    "How your pod is doing: its machine, its disk and its server errors.",
  "about.safety":
    "What keeps your pod safe: how people sign in, its keys, its backups and every change made.",
  "page.kinds":
    "The kinds of things your pod knows, their fields and how each one moves.",
  "page.entities": "Every record in your pod, across spaces.",
  "page.documents":
    "Every document you can read, across your spaces: briefs, notes, reports.",
  "page.pages":
    "HTML pages you can open: slides, reports, any web page your AI built.",
  "page.processes":
    "Playbooks seen whole: their steps, what they need, who may run them.",
  "page.automations":
    "What runs on its own when something happens or at a set time.",
  "page.tools": "The capabilities and code skills on your pod.",
  "page.members": "The people of your pod, their roles and their keys.",
  "page.agents": "The agents working for your people, and what each may do.",
  "page.skills": "Know-how an agent loads when the work calls for it.",
  "page.rules":
    "The always and never guidelines pushed into every piece of work.",
  "page.personalities": "Ways of working any agent can take on.",
  "page.whoCan": "Every person and agent against every area: who can do what.",
  "page.approvals":
    "Where a role is not enough: what asks first, what goes ahead, what never happens.",
  "page.health": "What needs a look: its work, its reactions and its machine.",
  "page.security": "Trusted issuers, secrets and how people sign in.",
  "page.keys": "Every key that opens your pod, for a security sweep.",
  "page.storage": "Where the disk is heading, and what frees room on it.",
  "page.backups": "Your pod’s backups and how to restore one.",
  "page.updates": "Your pod’s own software and the next version.",
  "page.intelligence": "The AI your pod calls, its models and what it costs.",
  "page.errors": "The exact cause of each server error.",
  "page.audit": "Every change made on your pod, newest first.",
  "list.label": "Pages in {section}",
  "empty.member":
    "No page of {section} is open to members yet. A member reaches only what their own access allows.",
  "needs.title": "Needs you now",
  "needs.none": "Nothing in {section} needs you.",
  "needs.failed": "Couldn’t run the health checks.",
  "now.title": "Now",
  "next.title": "Coming up",
  "next.updates.auto":
    "{channel, select, stable {The next stable release installs on its own.} other {The next build installs on its own.}}",
  "earlier.link": "Earlier changes",
  "card.failed": "Couldn’t read",
  "card.retry": "Retry",
  "tone.ok": "All good",
  "tone.attention": "Worth a look",
  "tone.degraded": "Act now",
  "tone.neutral": "Not checked",
  "card.entities": "Records across every space",
  "card.members": "People with an account on your pod",
  "card.agents": "Working for your people",
  "card.checks.ok": "Its checks pass",
  "card.checks.attention": "A check needs a look",
  "card.checks.degraded": "A check is failing",
  "card.automations.ok": "None in error",
  "card.automations.error": "Some are in error",
  "card.backups.never": "No backup yet",
  "card.backups.last": "Last backup {when}",
  "card.updates.none": "No update recorded yet",
  "card.updates.landed": "Last update landed {when}",
  "card.updates.rolledBack": "The last update was rolled back",
  "card.updates.failed": "The last update failed",
  "card.intelligence.connected": "Synap AI is connected",
  "card.intelligence.paused": "Synap AI is paused",
  "card.intelligence.off": "Synap AI is not connected",
  "card.errors.none": "No server error recorded",
  "card.errors.latest": "Latest {when}",
} as const;

export const fr: Catalog<typeof en> = {
  "about.data":
    "Ce que contient votre pod : les types de choses, les choses elles-mêmes et vos documents.",
  "about.engine":
    "Ce qui tourne tout seul : l’évènement, l’automatisation qui réagit, le processus qu’elle lance et les outils qu’ils utilisent.",
  "about.knowhow":
    "Ce qui guide le travail : les compétences quand il en a besoin, les règles à chaque fois, les personnalités que tout agent peut adopter.",
  "about.status":
    "Comment va votre pod : sa machine, son disque et ses erreurs du serveur.",
  "about.safety":
    "Ce qui protège votre pod : la connexion, ses clés, ses sauvegardes et chaque changement fait.",
  "page.kinds":
    "Les types de choses que connaît votre pod, leurs champs et leur cycle de vie.",
  "page.entities": "Chaque fiche de votre pod, dans tous les espaces.",
  "page.documents":
    "Tous les documents que vous pouvez lire, dans vos espaces : briefs, notes, rapports.",
  "page.pages":
    "Les pages HTML que vous pouvez ouvrir : présentations, rapports, toute page web construite par votre IA.",
  "page.processes":
    "Les playbooks vus en entier : leurs étapes, leurs besoins, qui peut les lancer.",
  "page.automations":
    "Ce qui s’exécute seul quand quelque chose arrive ou à heure fixe.",
  "page.tools": "Les capacités et compétences en code de votre pod.",
  "page.members": "Les personnes de votre pod, leurs rôles et leurs clés.",
  "page.agents":
    "Les agents qui travaillent pour vos personnes, et ce que chacun peut faire.",
  "page.skills":
    "Le savoir-faire qu’un agent charge quand le travail le demande.",
  "page.rules": "Les consignes toujours / jamais appliquées à chaque travail.",
  "page.personalities": "Des façons de travailler que tout agent peut adopter.",
  "page.whoCan":
    "Chaque personne et chaque agent face à chaque domaine : qui peut faire quoi.",
  "page.approvals":
    "Là où un rôle ne suffit pas : ce qui demande d’abord, ce qui agit sans demander, ce qui n’arrive jamais.",
  "page.health":
    "Ce qui demande un coup d’œil : son travail, ses réactions et sa machine.",
  "page.security": "Émetteurs de confiance, secrets et façons de se connecter.",
  "page.keys": "Chaque clé qui ouvre votre pod, pour un contrôle de sécurité.",
  "page.storage": "Où va le disque, et ce qui y libère de la place.",
  "page.backups": "Les sauvegardes de votre pod et comment en restaurer une.",
  "page.updates": "Le logiciel de votre pod et sa prochaine version.",
  "page.intelligence":
    "L’IA qu’appelle votre pod, ses modèles et ce qu’elle coûte.",
  "page.errors": "La cause exacte de chaque erreur du serveur.",
  "page.audit":
    "Chaque changement fait sur votre pod, du plus récent au plus ancien.",
  "list.label": "Pages de {section}",
  "empty.member":
    "Aucune page de {section} n’est encore ouverte aux membres. Un membre n’atteint que ce que ses accès permettent.",
  "needs.title": "À traiter maintenant",
  "needs.none": "Rien dans {section} ne demande votre attention.",
  "needs.failed": "Impossible de lancer les vérifications.",
  "now.title": "Maintenant",
  "next.title": "À venir",
  "next.updates.auto":
    "{channel, select, stable {La prochaine version stable s’installera d’elle-même.} other {La prochaine version s’installera d’elle-même.}}",
  "earlier.link": "Changements précédents",
  "card.failed": "Lecture impossible",
  "card.retry": "Réessayer",
  "tone.ok": "Tout va bien",
  "tone.attention": "À regarder",
  "tone.degraded": "À traiter",
  "tone.neutral": "Non vérifié",
  "card.entities": "Fiches dans tous les espaces",
  "card.members": "Personnes ayant un compte sur votre pod",
  "card.agents": "Au travail pour vos personnes",
  "card.checks.ok": "Ses vérifications passent",
  "card.checks.attention": "Une vérification est à regarder",
  "card.checks.degraded": "Une vérification échoue",
  "card.automations.ok": "Aucune en erreur",
  "card.automations.error": "Certaines sont en erreur",
  "card.backups.never": "Aucune sauvegarde pour l’instant",
  "card.backups.last": "Dernière sauvegarde {when}",
  "card.updates.none": "Aucune mise à jour enregistrée",
  "card.updates.landed": "Dernière mise à jour installée {when}",
  "card.updates.rolledBack": "La dernière mise à jour a été annulée",
  "card.updates.failed": "La dernière mise à jour a échoué",
  "card.intelligence.connected": "Synap AI est connectée",
  "card.intelligence.paused": "Synap AI est en pause",
  "card.intelligence.off": "Synap AI n’est pas connectée",
  "card.errors.none": "Aucune erreur serveur enregistrée",
  "card.errors.latest": "La dernière {when}",
};
