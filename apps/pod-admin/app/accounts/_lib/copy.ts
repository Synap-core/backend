/**
 * Words of My secrets (`/accounts`), as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review. Connecting an account is not here: that is Sources.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.title": "My secrets",
  "page.description":
    "The keys and passwords you keep in your vault for an AI to use. Only you can see and change them.",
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
};

export const fr: Catalog<typeof en> = {
  "page.title": "Mes secrets",
  "page.description":
    "Les clés et mots de passe gardés dans votre coffre pour qu’une IA les utilise. Personne d’autre que vous ne peut les voir ni les modifier.",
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
};

export const ACCOUNTS_CATALOGS = { en, fr };
