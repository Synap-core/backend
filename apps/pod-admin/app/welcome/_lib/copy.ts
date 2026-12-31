/**
 * The words of `/welcome`, the invited member's setup, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. Read by members: plain
 * words only (`member-console-words.test.ts`). App and tool names are
 * content, passed in.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.title": "Finish setting up",
  "page.lead": "A few short steps. Skip any of them and come back later.",
  "state.loading": "Checking what is left to do",
  "state.ready": "Ready. Step {n} of {of}: {title}",
  "done.title": "You’re all set",
  "done.line": "Everything here is done or set aside. Your home is ready.",
  "done.home": "Go to your home",
  "step.accounts.title": "Connect your accounts",
  "step.apps.title": "The apps your admin trusts",
  "step.ai.title": "Connect your AI",
  "step.access.title": "Keep your access",
  "step.next": "Next",
  "step.later": "Later",
  "step.skip": "Skip for now",
  "step.stepOf": "Step {n} of {of}",
  "step.done": "Done",
  "step.skipped": "Skipped",
  "step.failed": "Couldn’t check this step.",
  "step.reopen": "Do it now",
  "accounts.lead":
    "Your admin set these tools up. Each one works with your own account, so connect yours.",
  "accounts.connect": "Connect",
  "accounts.connect.named": "Connect {name}",
  "accounts.connected": "Connected",
  "accounts.waits": "Connected, waiting for your admin’s approval",
  "accounts.none":
    "Your admin hasn’t set up a tool that needs your account yet.",
  "accounts.noBroker":
    "Accounts can’t be connected yet: your admin has to set that up first.",
  "apps.lead":
    "Your admin approved these apps for everyone. They work only in your own spaces.",
  "apps.none": "Your admin hasn’t approved an app for everyone yet.",
  "apps.open": "Open",
  "apps.open.named": "Open {name}",
  "ai.lead":
    "Connect the AI you use, so it can work with you here. It only does what you allow, and you can remove it any time.",
  "list.showAll": "Show all {n}",
} as const;

export const fr: Catalog<typeof en> = {
  "page.title": "Terminer la configuration",
  "page.lead":
    "Quelques courtes étapes. Passez celles que vous voulez, vous y reviendrez plus tard.",
  "state.loading": "Vérification de ce qu’il reste à faire",
  "state.ready": "Prêt. Étape {n} sur {of} : {title}",
  "done.title": "Tout est prêt",
  "done.line": "Tout est fait ou mis de côté ici. Votre accueil est prêt.",
  "done.home": "Aller à votre accueil",
  "step.accounts.title": "Connectez vos comptes",
  "step.apps.title": "Les applications de confiance de votre administrateur",
  "step.ai.title": "Connectez votre IA",
  "step.access.title": "Gardez votre accès",
  "step.next": "Ensuite",
  "step.later": "Plus tard",
  "step.skip": "Passer pour l’instant",
  "step.stepOf": "Étape {n} sur {of}",
  "step.done": "Fait",
  "step.skipped": "Passée",
  "step.failed": "Impossible de vérifier cette étape.",
  "step.reopen": "Le faire maintenant",
  "accounts.lead":
    "Votre administrateur a installé ces outils. Chacun fonctionne avec votre propre compte : connectez le vôtre.",
  "accounts.connect": "Connecter",
  "accounts.connect.named": "Connecter {name}",
  "accounts.connected": "Connecté",
  "accounts.waits":
    "Connecté, en attente de l’approbation de votre administrateur",
  "accounts.none":
    "Votre administrateur n’a pas encore installé d’outil qui demande votre compte.",
  "accounts.noBroker":
    "Les comptes ne peuvent pas encore être connectés : votre administrateur doit d’abord le configurer.",
  "apps.lead":
    "Votre administrateur a approuvé ces applications pour tout le monde. Elles n’agissent que dans vos propres espaces.",
  "apps.none":
    "Votre administrateur n’a pas encore approuvé d’application pour tout le monde.",
  "apps.open": "Ouvrir",
  "apps.open.named": "Ouvrir {name}",
  "ai.lead":
    "Connectez l’IA que vous utilisez, pour qu’elle travaille avec vous ici. Elle ne fait que ce que vous autorisez, et vous pouvez la retirer à tout moment.",
  "list.showAll": "Tout afficher ({n})",
};

export const WELCOME_CATALOGS = { en, fr };
