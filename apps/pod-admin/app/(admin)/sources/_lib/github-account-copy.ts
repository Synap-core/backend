/**
 * The words of the GitHub account page (`/sources/code_host:<id>`, slice
 * BE5), as catalogs (`@synap-core/types/i18n`): English is the source and the
 * type. DRAFT French ("vous"), awaiting the founder's review. State words
 * shared with the list (Live, Needs you) come from `source-list-copy.ts`;
 * the intake's name comes from the vocabulary.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  noun: "GitHub account",
  "phase.choose_space": "No space yet",
  "move.open_github_settings": "Open GitHub settings",
  "move.choose_space": "Choose a space",
  "needs.body":
    "The installation was suspended on GitHub, so nothing new comes in and agents cannot push until it is unsuspended there.",
  "comesIn.title": "What comes in",
  "comesIn.pushed": "Pushed to the pod",
  "comesIn.last": "Pushed to the pod · last arrival {when}",
  "comesIn.nothingYet": "Pushed to the pod · nothing has arrived yet",
  "comesIn.stopped": "Pushed to the pod · stopped",
  "comesIn.landsIn": "Lands in",
  "comesIn.spaceUnread": "Your chosen space",
  "comesIn.change": "Change",
  "comesIn.chooseHint":
    "Choose where pull requests and checks land to start bringing them in.",
  "cameIn.title": "What came in",
  "cameIn.emptyTitle": "Nothing has come in yet",
  "cameIn.emptyBody":
    "Pull requests and checks start arriving once the GitHub App’s webhook is on for this pod. They will be listed here.",
  "rail.label": "About this GitHub account",
  "rail.account": "Account",
  "rail.verifiedAs": "Verified as",
  "verifiedAs.account_owner": "Owner of {login}",
  "verifiedAs.org_admin": "Admin of {login}",
  "rail.repositories": "Repositories",
  "repos.all": "Every repository of {login}",
  "repos.none": "No repository yet",
  "repos.more": "and {count} more",
  "repos.andMore": "and more",
  "repos.passesOff": "Listed again once agent passes are back on.",
  "repos.failed": "Couldn’t read its repositories.",
  "rail.agentsAccess": "Agents’ access",
  "agentsAccess.door": "Who may push where",
  "rail.failed": "Couldn’t read this account’s details.",
  retry: "Try again",
  "more.label": "More actions",
  "more.disconnect": "Disconnect",
  "disconnect.title": "Disconnect {name}?",
  "disconnect.consequence":
    "Pull requests and checks stop coming in, and your agents can no longer push to its repositories. You can connect it again from Settings › Review.",
  "disconnect.confirm": "Disconnect",
  "disconnect.done": "Disconnected {name}",
  "disconnect.failed": "Couldn’t disconnect {name}",
  "space.title": "Choose the space where pull requests and checks land",
  "space.group": "Spaces",
  "space.submit": "Bring into {space}",
  "space.submitNone": "Bring in",
  "space.showAll": "Show all {n}",
  "space.none":
    "You cannot write in any space yet. Ask a space’s owner to make you an editor.",
  "space.spacesFailed": "Couldn’t read your spaces.",
  "space.failed": "Couldn’t choose the space.",
} as const;

export const fr: Catalog<typeof en> = {
  noun: "Compte GitHub",
  "phase.choose_space": "Sans espace",
  "move.open_github_settings": "Ouvrir les réglages GitHub",
  "move.choose_space": "Choisir un espace",
  "needs.body":
    "L’installation a été suspendue sur GitHub : plus rien n’arrive et les agents ne peuvent plus envoyer de code tant qu’elle n’y est pas réactivée.",
  "comesIn.title": "Ce qui arrive",
  "comesIn.pushed": "Envoyé au serveur",
  "comesIn.last": "Envoyé au serveur · dernière arrivée {when}",
  "comesIn.nothingYet": "Envoyé au serveur · rien n’est encore arrivé",
  "comesIn.stopped": "Envoyé au serveur · arrêté",
  "comesIn.landsIn": "Arrive dans",
  "comesIn.spaceUnread": "L’espace choisi",
  "comesIn.change": "Changer",
  "comesIn.chooseHint":
    "Choisissez où arrivent les pull requests et les vérifications pour commencer à les recevoir.",
  "cameIn.title": "Ce qui est arrivé",
  "cameIn.emptyTitle": "Rien n’est encore arrivé",
  "cameIn.emptyBody":
    "Les pull requests et les vérifications arriveront dès que le webhook de l’App GitHub sera actif pour ce serveur. Elles s’afficheront ici.",
  "rail.label": "À propos de ce compte GitHub",
  "rail.account": "Compte",
  "rail.verifiedAs": "Vérifié comme",
  "verifiedAs.account_owner": "Propriétaire de {login}",
  "verifiedAs.org_admin": "Admin de {login}",
  "rail.repositories": "Dépôts",
  "repos.all": "Tous les dépôts de {login}",
  "repos.none": "Aucun dépôt pour l’instant",
  "repos.more": "et {count} de plus",
  "repos.andMore": "et d’autres",
  "repos.passesOff":
    "La liste reviendra quand les passes des agents seront réactivés.",
  "repos.failed": "Impossible de lire ses dépôts.",
  "rail.agentsAccess": "Accès des agents",
  "agentsAccess.door": "Qui peut envoyer où",
  "rail.failed": "Impossible de lire les détails de ce compte.",
  retry: "Réessayer",
  "more.label": "Plus d’actions",
  "more.disconnect": "Déconnecter",
  "disconnect.title": "Déconnecter {name} ?",
  "disconnect.consequence":
    "Les pull requests et les vérifications n’arriveront plus, et vos agents ne pourront plus envoyer de code vers ses dépôts. Vous pourrez le reconnecter depuis Réglages › Revue.",
  "disconnect.confirm": "Déconnecter",
  "disconnect.done": "{name} déconnecté",
  "disconnect.failed": "Impossible de déconnecter {name}",
  "space.title":
    "Choisissez l’espace où arrivent les pull requests et les vérifications",
  "space.group": "Espaces",
  "space.submit": "Faire arriver dans {space}",
  "space.submitNone": "Faire arriver",
  "space.showAll": "Tout afficher ({n})",
  "space.none":
    "Vous ne pouvez encore écrire dans aucun espace. Demandez au propriétaire d’un espace de vous nommer éditeur.",
  "space.spacesFailed": "Impossible de lire vos espaces.",
  "space.failed": "Impossible de choisir l’espace.",
};

export const GITHUB_ACCOUNT_CATALOGS = { en, fr };
