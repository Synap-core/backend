/**
 * Words of Accounts (`/accounts`) and its landing (`/accounts/connect`), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French, awaiting the founder's review. Nouns from the vocabulary
 * ("Account", never connection, connector or integration); the service's
 * name from the service-marks door (`resolveServiceName`).
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // ── /accounts ──
  "page.title": "Accounts and secrets",
  "page.description":
    "The accounts Synap can use for you, and the secrets you keep in your vault. Only you can see and change them.",
  "accounts.title": "Accounts",
  "accounts.hint":
    "{n, plural, =0 {None connected} one {# connected} other {# connected}}",
  "accounts.empty": "No account is connected yet.",
  "accounts.emptyWhy":
    "Connect one so Synap AI can read your mail, calendar or files for you.",
  "accounts.connect": "Connect an account",
  "accounts.pick": "Choose the account to connect",
  "accounts.unreadable": "Your accounts couldn’t be read.",
  "accounts.noBroker":
    "Accounts can’t be connected on this pod yet: a pod admin has to set it up.",
  "accounts.retry": "Try again",
  "accounts.sourcesDoor": "Your sources",
  "secrets.title": "Secrets",
  "secrets.hint":
    "{n, plural, =0 {None saved} one {# in your vault} other {# in your vault}}",
  "secrets.empty": "No secret is saved yet.",
  "secrets.emptyWhy":
    "Save a key or password here once, then give it to an AI when it asks.",
  "secrets.unreadable": "Your vault couldn’t be read.",
  "secrets.saved": "{name} is saved in your vault.",
  "secrets.delete": "Delete {name}",
  "secrets.deleteTitle": "Delete “{name}”?",
  "secrets.deleteConsequence":
    "The stored value stops working for any AI you gave it to. It does not change the key or password at the service it belongs to: change it there too.",
  "secrets.deleteConfirm": "Delete secret",
  "secrets.deleted": "Secret deleted",
  "secrets.deleteFailed": "It wasn’t deleted. Try again.",
  "secrets.compromised": "Compromised",
  "secrets.updated": "updated {at}",
  "secrets.lastUsed": "last used {at}",
  "secrets.neverUsed": "never used",
  "attention.title": "Needs attention",
  "attention.hint":
    "Counted from what is stored about each secret: none is decrypted to count them.",
  "attention.compromised":
    "{n, plural, one {# secret marked compromised} other {# secrets marked compromised}}: flagged as leaked and still stored.",
  "attention.reused":
    "{n, plural, one {# reused password} other {# reused passwords}}: they share a password with another of your secrets.",
  "attention.weakPasswords":
    "{n, plural, one {# weak password} other {# weak passwords}}: scored below 3 out of 4 when saved.",
  "attention.oldPasswords":
    "{n, plural, one {# password} other {# passwords}} unchanged for 90 days.",
  "attention.noTotp":
    "{n, plural, one {# login} other {# logins}} without two-step sign-in.",
  // ── /accounts/connect ──
  "landing.title": "Connect {service}",
  "landing.titleConnected": "{service}",
  "landing.titleNone": "Connect an account",
  "landing.noService": "This link doesn’t say which account to connect.",
  "landing.noServiceWhy":
    "Open your accounts to choose one, or ask Synap AI again.",
  "landing.openAccounts": "Open your accounts",
  "landing.connected":
    "{service} is connected. Go back to Synap AI to continue.",
  "landing.connectedClose":
    "{service} is connected. You can close this tab and go back to Synap AI.",
  "landing.closeTab": "You can close this tab and go back to Synap AI.",
  "landing.back": "Back to Synap AI",
  "landing.backPlain": "Back",
  "landing.needsApproval": "Adding {service} needs your OK first.",
  "landing.needsApprovalWhy":
    "Approve it below, fill in what it asks for, and {service} is connected on the same card.",
  "landing.needsApprovalMember":
    "A pod admin has to OK adding {service} first. You can connect it here once they do.",
  "landing.declined":
    "Adding {service} was declined, so there is nothing to connect.",
  "landing.declinedNext": "Ask Synap AI for another way, or ask a pod admin.",
  "landing.seeRequest": "See the request",
};

export const fr: Catalog<typeof en> = {
  "page.title": "Comptes et secrets",
  "page.description":
    "Les comptes que Synap peut utiliser pour vous, et les secrets gardés dans votre coffre. Personne d’autre que vous ne peut les voir ni les modifier.",
  "accounts.title": "Comptes",
  "accounts.hint":
    "{n, plural, =0 {Aucun connecté} one {# connecté} other {# connectés}}",
  "accounts.empty": "Aucun compte n’est encore connecté.",
  "accounts.emptyWhy":
    "Connectez-en un pour que Synap AI lise vos e-mails, votre agenda ou vos fichiers pour vous.",
  "accounts.connect": "Connecter un compte",
  "accounts.pick": "Choisissez le compte à connecter",
  "accounts.unreadable": "Vos comptes n’ont pas pu être lus.",
  "accounts.noBroker":
    "Les comptes ne peuvent pas encore être connectés sur ce pod : un admin du pod doit le configurer.",
  "accounts.retry": "Réessayer",
  "accounts.sourcesDoor": "Vos sources",
  "secrets.title": "Secrets",
  "secrets.hint":
    "{n, plural, =0 {Aucun enregistré} one {# dans votre coffre} other {# dans votre coffre}}",
  "secrets.empty": "Aucun secret n’est encore enregistré.",
  "secrets.emptyWhy":
    "Enregistrez ici une clé ou un mot de passe une fois, puis donnez-le à une IA quand elle le demande.",
  "secrets.unreadable": "Votre coffre n’a pas pu être lu.",
  "secrets.saved": "{name} est enregistré dans votre coffre.",
  "secrets.delete": "Supprimer {name}",
  "secrets.deleteTitle": "Supprimer « {name} » ?",
  "secrets.deleteConsequence":
    "La valeur enregistrée ne fonctionne plus pour les IA à qui vous l’avez donnée. La clé ou le mot de passe ne change pas chez le service concerné : changez-le aussi là-bas.",
  "secrets.deleteConfirm": "Supprimer le secret",
  "secrets.deleted": "Secret supprimé",
  "secrets.deleteFailed": "Il n’a pas été supprimé. Réessayez.",
  "secrets.compromised": "Compromis",
  "secrets.updated": "modifié {at}",
  "secrets.lastUsed": "utilisé {at}",
  "secrets.neverUsed": "jamais utilisé",
  "attention.title": "À surveiller",
  "attention.hint":
    "Compté à partir de ce qui est enregistré sur chaque secret : aucun n’est déchiffré pour le compter.",
  "attention.compromised":
    "{n, plural, one {# secret marqué compromis} other {# secrets marqués compromis}} : signalés comme ayant fuité et toujours enregistrés.",
  "attention.reused":
    "{n, plural, one {# mot de passe réutilisé} other {# mots de passe réutilisés}} : ils partagent un mot de passe avec un autre de vos secrets.",
  "attention.weakPasswords":
    "{n, plural, one {# mot de passe faible} other {# mots de passe faibles}} : notés sous 3 sur 4 à l’enregistrement.",
  "attention.oldPasswords":
    "{n, plural, one {# mot de passe inchangé} other {# mots de passe inchangés}} depuis 90 jours.",
  "attention.noTotp":
    "{n, plural, one {# connexion} other {# connexions}} sans validation en deux étapes.",
  "landing.title": "Connecter {service}",
  "landing.titleConnected": "{service}",
  "landing.titleNone": "Connecter un compte",
  "landing.noService": "Ce lien n’indique pas quel compte connecter.",
  "landing.noServiceWhy":
    "Ouvrez vos comptes pour en choisir un, ou redemandez à Synap AI.",
  "landing.openAccounts": "Ouvrir vos comptes",
  "landing.connected":
    "{service} est connecté. Revenez à Synap AI pour continuer.",
  "landing.connectedClose":
    "{service} est connecté. Vous pouvez fermer cet onglet et revenir à Synap AI.",
  "landing.closeTab": "Vous pouvez fermer cet onglet et revenir à Synap AI.",
  "landing.back": "Retour à Synap AI",
  "landing.backPlain": "Retour",
  "landing.needsApproval": "Ajouter {service} demande votre accord.",
  "landing.needsApprovalWhy":
    "Approuvez ci-dessous, renseignez ce qui est demandé, et {service} est connecté sur la même carte.",
  "landing.needsApprovalMember":
    "Un admin du pod doit d’abord accepter l’ajout de {service}. Vous pourrez ensuite le connecter ici.",
  "landing.declined":
    "L’ajout de {service} a été refusé : il n’y a rien à connecter.",
  "landing.declinedNext":
    "Demandez une autre solution à Synap AI, ou à un admin du pod.",
  "landing.seeRequest": "Voir la demande",
};

export const ACCOUNTS_CATALOGS = { en, fr };
