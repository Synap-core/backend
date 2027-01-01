/**
 * The 2FA app card's words (the recovery ladder, founder, 6 Nov 2026), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "totp.title": "Authenticator app",
  "totp.hint":
    "A code from an authenticator app confirms it’s you when an approval needs you in person",
  "totp.none": "Not set up",
  "totp.inUse": "In use",
  "totp.added": "{label}, added {when}",
  "totp.loadFailed": "Couldn’t load your authenticator app.",
  "totp.add": "Add an authenticator app",
  "totp.defaultLabel": "Authenticator app",
  "totp.scan":
    "Scan this code with your authenticator app (1Password, Dashlane, Google Authenticator…), or type the key below.",
  "totp.key": "Key",
  "totp.copyKey": "Copy the key",
  "totp.code": "Code from the app",
  "totp.confirm": "Confirm",
  "totp.cancel": "Cancel",
  "totp.addedToast": "Authenticator app added",
  "totp.remove": "Remove",
  "totp.remove.title": "Remove your authenticator app?",
  "totp.remove.consequence":
    "Its codes stop confirming it’s you right away. You’re told everywhere you’re signed in.",
  "totp.remove.confirm": "Remove",
  "totp.failed": "Not changed.",
} as const;

export const fr: Catalog<typeof en> = {
  "totp.title": "Application d’authentification",
  "totp.hint":
    "Un code d’une application d’authentification confirme que c’est vous quand une approbation demande votre présence",
  "totp.none": "Non configurée",
  "totp.inUse": "Utilisée",
  "totp.added": "{label}, ajoutée {when}",
  "totp.loadFailed":
    "Impossible de charger votre application d’authentification.",
  "totp.add": "Ajouter une application d’authentification",
  "totp.defaultLabel": "Application d’authentification",
  "totp.scan":
    "Scannez ce code avec votre application d’authentification (1Password, Dashlane, Google Authenticator…), ou saisissez la clé ci-dessous.",
  "totp.key": "Clé",
  "totp.copyKey": "Copier la clé",
  "totp.code": "Code de l’application",
  "totp.confirm": "Confirmer",
  "totp.cancel": "Annuler",
  "totp.addedToast": "Application d’authentification ajoutée",
  "totp.remove": "Retirer",
  "totp.remove.title": "Retirer votre application d’authentification ?",
  "totp.remove.consequence":
    "Ses codes cessent aussitôt de confirmer que c’est vous. Vous en êtes informé partout où vous êtes connecté.",
  "totp.remove.confirm": "Retirer",
  "totp.failed": "Rien n’a changé.",
};
