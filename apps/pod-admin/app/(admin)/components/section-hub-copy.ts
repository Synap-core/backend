/**
 * The section pages' words (`section-hub.tsx`): what each section holds, and
 * one line per page of its list saying what that page is for. English is
 * the source and the type; DRAFT French ("vous"), awaiting the founder's
 * review. A page's NAME is the nav's (`copy.ts` `nav.page.*`, or the
 * vocabulary's plural for a kind), never repeated here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "about.data":
    "What your pod holds: the kinds of things and the things themselves.",
  "about.engine":
    "What moves your data: processes, automations and the tools they use.",
  "about.people":
    "Who uses your pod: the people you invited and the agents working for them.",
  "about.governance":
    "How work is allowed: the rules every piece of work follows, and who may do what.",
  "about.pod":
    "The pod’s own machine: health, security, backups, updates and the AI it calls.",
  "page.kinds":
    "The kinds of things your pod knows, their fields and how each one moves.",
  "page.entities": "Every record in your pod, across spaces.",
  "page.processes":
    "Playbooks seen whole: their steps, what they need, who may run them.",
  "page.automations":
    "What runs on its own when something happens or at a set time.",
  "page.tools": "The capabilities and skills on your pod.",
  "page.members": "The people of your pod, their roles and their keys.",
  "page.agents": "The agents working for your people, and what each may do.",
  "page.rules":
    "The always and never guidelines pushed into every piece of work.",
  "page.whoCan": "Every person and agent against every area: who can do what.",
  "page.approvals": "What runs on its own, what asks first, what never runs.",
  "page.health": "Memory, disks and database connections against their limits.",
  "page.security": "Trusted issuers, secrets and how people sign in.",
  "page.keys": "Every key that opens your pod, for a security sweep.",
  "page.backups": "Your pod’s backups and how to restore one.",
  "page.updates": "Your pod’s own software and the next version.",
  "page.intelligence": "The AI your pod calls, its models and what it costs.",
  "page.errors": "The exact cause of each server error.",
  "page.audit": "Every change made on your pod, newest first.",
  "list.label": "Pages in {section}",
  "empty.member":
    "No page of {section} is open to members yet. A member reaches only what their own access allows.",
} as const;

export const fr: Catalog<typeof en> = {
  "about.data":
    "Ce que contient votre pod : les types de choses et les choses elles-mêmes.",
  "about.engine":
    "Ce qui fait avancer vos données : processus, automatisations et les outils qu’ils utilisent.",
  "about.people":
    "Qui utilise votre pod : les personnes invitées et les agents qui travaillent pour elles.",
  "about.governance":
    "Ce qui est permis : les règles que suit chaque travail, et qui peut faire quoi.",
  "about.pod":
    "La machine du pod : santé, sécurité, sauvegardes, mises à jour et l’IA qu’il appelle.",
  "page.kinds":
    "Les types de choses que connaît votre pod, leurs champs et leur cycle de vie.",
  "page.entities": "Chaque fiche de votre pod, dans tous les espaces.",
  "page.processes":
    "Les playbooks vus en entier : leurs étapes, leurs besoins, qui peut les lancer.",
  "page.automations":
    "Ce qui s’exécute seul quand quelque chose arrive ou à heure fixe.",
  "page.tools": "Les capacités et compétences de votre pod.",
  "page.members": "Les personnes de votre pod, leurs rôles et leurs clés.",
  "page.agents":
    "Les agents qui travaillent pour vos personnes, et ce que chacun peut faire.",
  "page.rules": "Les consignes toujours / jamais appliquées à chaque travail.",
  "page.whoCan":
    "Chaque personne et chaque agent face à chaque domaine : qui peut faire quoi.",
  "page.approvals":
    "Ce qui s’exécute seul, ce qui demande d’abord, ce qui ne s’exécute jamais.",
  "page.health":
    "Mémoire, disques et connexions à la base face à leurs limites.",
  "page.security": "Émetteurs de confiance, secrets et façons de se connecter.",
  "page.keys": "Chaque clé qui ouvre votre pod, pour un contrôle de sécurité.",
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
};
