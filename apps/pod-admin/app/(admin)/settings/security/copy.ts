/**
 * The words of the Profile and security page (`SecurityView.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The 2FA app
 * card has its own (`two-factor-copy.ts`). DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  CLOUD_TRUST_OPTIONS,
  CREATE_RECOVERY_CODES_LABEL,
  type CloudTrustMode,
} from "@synap-core/types/account-recovery";
import type { Catalog } from "@synap-core/types/i18n";

const trust = (mode: CloudTrustMode) =>
  CLOUD_TRUST_OPTIONS.find((o) => o.mode === mode)!;

export const en = {
  "header.cloudOnly": "Signed in with Synap Cloud",
  "header.lead": "How you sign in to this pod, and how to get back in.",
  "header.leadEmail":
    "How {email} signs in to this pod, and how to get back in.",
  recovered: "You're back in. Set a new password within 15 minutes.",
  "signIn.title": "Signing in",
  copyDetails: "Copy details",
  copied: "Copied",
  signInAgain: "Sign in again",
  "refusal.reauth": "This needs a recent sign-in.",
  "refusal.cloudSession": "A Synap Cloud sign-in can't change this.",
  "refusal.forbidden": "Only the pod owner can change this.",
  "refusal.presence":
    "Not changed: new recovery codes need you to confirm it is you, with your passkey, Face ID, your authenticator app or one of your current recovery codes.",
  "refusal.ownerPodSignIn":
    "An owner signs in only with Synap Cloud. Each owner needs a password or passkey on this pod before Synap Cloud sign-in can be turned off.",
  "refusal.other": "Couldn't save that. Try again.",
  "codes.title": "Recovery codes",
  "codes.hint":
    "One-time codes that get you back in without email, Synap Cloud or the server, and confirm it’s you when an approval needs you in person",
  "codes.mark.noneLeft": "None left",
  "codes.mark.notSet": "Not set",
  "codes.mark.left": "{remaining} of {total} left",
  "codes.loadFailed": "Couldn't load your recovery status.",
  "codes.create": CREATE_RECOVERY_CODES_LABEL,
  "codes.confirmTitle": "Create new recovery codes?",
  "codes.confirmBody":
    "Your current codes stop working right away. Save the new ones before you leave this page.",
  "codes.copiedToast": "Codes copied",
  "codes.copyFailed": "Couldn't copy — select them instead",
  "codes.once":
    "Shown once. Keep them somewhere other than this device — each works one time.",
  "codes.copy": "Copy",
  "codes.download": "Download",
  "codes.saved": "I've saved them",
  "password.title": "Password",
  "password.hint": "Your password for this pod",
  "password.savedToast": "Password saved",
  "password.saveFailed": "Couldn't save the password. Try again.",
  "password.unreachable":
    "Couldn't reach this pod. Your password was not changed.",
  "password.loadFailed": "Couldn't load password settings.",
  "password.disabled": "Passwords aren't enabled on this pod.",
  "password.save": "Save password",
  "link.title": "Your {cloud} account",
  "link.hint":
    "Sign in here with {cloud}, and see this pod in your {cloud} account",
  "link.action": "Link {cloud}",
  "sessions.title": "Your sign-ins",
  "sessions.hint": "Browsers and apps signed in to your account",
  "sessions.signedOut":
    "Signed out {count, plural, one {# other sign-in} other {# other sign-ins}}",
  "sessions.signOutFailed": "Couldn't sign out everywhere else. Try again.",
  "sessions.loadFailed": "Couldn't list your sign-ins.",
  "sessions.onlyHere": "Only here",
  "sessions.count":
    "Here and {count, plural, one {# other sign-in} other {# other sign-ins}}",
  "sessions.signOut": "Sign out everywhere else",
  "trust.title": "Synap Cloud",
  "trust.hint": "What Synap Cloud may do on this pod",
  "trust.updated": "Synap Cloud access updated",
  "trust.aria": "Synap Cloud access",
  "trust.ownerOnly": "{detail} Only the pod owner can change this.",
  "trust.off.label": trust("off").label,
  "trust.off.detail": trust("off").detail,
  "trust.sign_in.label": trust("sign_in").label,
  "trust.sign_in.detail": trust("sign_in").detail,
  "trust.sign_in_recovery.label": trust("sign_in_recovery").label,
  "trust.sign_in_recovery.detail": trust("sign_in_recovery").detail,
} as const;

export const fr: Catalog<typeof en> = {
  "header.cloudOnly": "Connecté avec Synap Cloud",
  "header.lead": "Comment vous vous connectez à ce pod, et comment y revenir.",
  "header.leadEmail":
    "Comment {email} se connecte à ce pod, et comment y revenir.",
  recovered:
    "Vous êtes de retour. Définissez un nouveau mot de passe dans les 15 minutes.",
  "signIn.title": "Connexion",
  copyDetails: "Copier les détails",
  copied: "Copié",
  signInAgain: "Se reconnecter",
  "refusal.reauth": "Une connexion récente est nécessaire.",
  "refusal.cloudSession":
    "Une connexion avec Synap Cloud ne permet pas de changer cela.",
  "refusal.forbidden": "Seul le propriétaire du pod peut changer cela.",
  "refusal.presence":
    "Rien n’a changé : de nouveaux codes de récupération demandent que vous confirmiez que c’est vous, avec votre clé d’accès, Face ID, votre application d’authentification ou l’un de vos codes de récupération actuels.",
  "refusal.ownerPodSignIn":
    "Un propriétaire se connecte uniquement avec Synap Cloud. Chaque propriétaire doit avoir un mot de passe ou une clé d’accès sur ce pod avant que la connexion avec Synap Cloud puisse être désactivée.",
  "refusal.other": "Impossible d’enregistrer. Réessayez.",
  "codes.title": "Codes de récupération",
  "codes.hint":
    "Des codes à usage unique qui vous permettent de revenir sans e-mail, sans Synap Cloud ni le serveur, et qui confirment que c’est vous quand une approbation demande votre présence",
  "codes.mark.noneLeft": "Plus aucun code",
  "codes.mark.notSet": "Non configurés",
  "codes.mark.left":
    "{remaining, plural, one {# restant} other {# restants}} sur {total}",
  "codes.loadFailed": "Impossible de charger votre état de récupération.",
  "codes.create": "Créer des codes de récupération",
  "codes.confirmTitle": "Créer de nouveaux codes de récupération ?",
  "codes.confirmBody":
    "Vos codes actuels cessent aussitôt de fonctionner. Conservez les nouveaux avant de quitter cette page.",
  "codes.copiedToast": "Codes copiés",
  "codes.copyFailed": "Impossible de copier : sélectionnez-les",
  "codes.once":
    "Affichés une seule fois. Conservez-les ailleurs que sur cet appareil : chacun ne sert qu’une fois.",
  "codes.copy": "Copier",
  "codes.download": "Télécharger",
  "codes.saved": "Je les ai conservés",
  "password.title": "Mot de passe",
  "password.hint": "Votre mot de passe pour ce pod",
  "password.savedToast": "Mot de passe enregistré",
  "password.saveFailed": "Impossible d’enregistrer le mot de passe. Réessayez.",
  "password.unreachable":
    "Impossible de joindre ce pod. Votre mot de passe n’a pas changé.",
  "password.loadFailed": "Impossible de charger les réglages du mot de passe.",
  "password.disabled": "Les mots de passe ne sont pas activés sur ce pod.",
  "password.save": "Enregistrer le mot de passe",
  "link.title": "Votre compte {cloud}",
  "link.hint":
    "Connectez-vous ici avec {cloud}, et retrouvez ce pod dans votre compte {cloud}",
  "link.action": "Lier {cloud}",
  "sessions.title": "Vos connexions",
  "sessions.hint": "Navigateurs et applications connectés à votre compte",
  "sessions.signedOut":
    "{count, plural, one {# autre connexion fermée} other {# autres connexions fermées}}",
  "sessions.signOutFailed":
    "Impossible de fermer vos autres connexions. Réessayez.",
  "sessions.loadFailed": "Impossible d’afficher vos connexions.",
  "sessions.onlyHere": "Uniquement ici",
  "sessions.count":
    "Ici et {count, plural, one {# autre connexion} other {# autres connexions}}",
  "sessions.signOut": "Se déconnecter partout ailleurs",
  "trust.title": "Synap Cloud",
  "trust.hint": "Ce que Synap Cloud peut faire sur ce pod",
  "trust.updated": "Accès de Synap Cloud mis à jour",
  "trust.aria": "Accès de Synap Cloud",
  "trust.ownerOnly": "{detail} Seul le propriétaire du pod peut changer cela.",
  "trust.off.label": "Désactivé",
  "trust.off.detail":
    "Synap Cloud ne peut connecter personne à ce pod, et les invitations ne proposent plus « Continuer avec Synap Cloud ».",
  "trust.sign_in.label": "Connexion",
  "trust.sign_in.detail":
    "Synap Cloud vous connecte. Changer un mot de passe ou des codes de récupération demande une connexion faite sur ce pod.",
  "trust.sign_in_recovery.label": "Connexion et récupération",
  "trust.sign_in_recovery.detail":
    "Synap Cloud peut aussi récupérer des comptes ici. La personne qui contrôle votre compte Synap Cloud peut prendre le contrôle de celui-ci.",
};
