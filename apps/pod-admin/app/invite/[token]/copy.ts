/**
 * The words of the invite's Done screen, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "join.passkeyCancelled":
    "No passkey was created, so you haven’t joined yet. Press the button again. If no prompt appeared, open this page in Safari or Chrome: an app’s built-in browser can’t create passkeys.",
  "done.open": "Open in the Synap mobile app",
  "done.home": "Manage your account on the web",
  "done.signIn": "Sign in on the web",
  "done.finish": "Finish setting up",
  "done.phoneGet": "Get the Synap mobile app",
  "done.phoneHint": "On your phone too: decide requests wherever you are.",
  "done.signInAs":
    "Sign in to {where} as {email}{way, select, passkey { with your passkey.} password { with your company’s Synap password.} synap_cloud { with Synap Cloud.} other {.}}",
  "done.yourSynap": "your company’s Synap",
  "done.in": "You’re in {name}",
  "done.already": "You’re already a member of {name}",
  "done.gave": "You can now work in {names}.",
  "done.gaveOpen": "You can now open {names}.",
  "done.gaveNone":
    "No space is shared with you yet. Ask {inviter}, who invited you, to add you to one.",
  "done.gaveNoneYet":
    "No space is shared with you yet. Ask the person who invited you to add you to one.",
  "done.apps.title": "The apps your team uses",
  "done.apps.lead":
    "Your team trusts these. Sign in to them with your account.",
  "done.apps.open": "Open {name}",
  "done.openPod": "Open {name}",
  "done.address": "Show the pod address",
  // An ownership invite ("Change the owner", founder 15 Dec 2026).
  "owner.title": "Become the owner",
  "owner.line":
    "{inviter} invited you to own this pod. You’ll become the owner of {where}, and {inviter} will stay as an admin.",
  "owner.joined": "You now own {where}",
  "owner.thisPod": "this pod",
  // Synap Cloud is not offered, and the admin meant it to be (or it broke).
  "cloud.off.turned_off":
    "Synap Cloud sign-in is turned off on this pod by its admin. Use {passkey, select, yes {a passkey or a password} other {a password}} instead.",
  "cloud.off.sign_in_unavailable":
    "Synap Cloud sign-in isn’t working on this pod right now. Use {passkey, select, yes {a passkey or a password} other {a password}} instead.",
  // The invite, before it is accepted (`invite-outcome.ts`).
  "invite.something": "something",
  "invite.quoted": "“{title}”",
  "invite.open.title": "Open {title}",
  "invite.open.untitled": "Open what was shared with you",
  "invite.join.title": "Join {name}",
  "invite.join.thisPod": "Join this pod",
  "invite.open.line":
    "{inviter} shared {what} with you. You can read it; you can’t change it.",
  "invite.join.spaceLine":
    "{inviter} invited you to the {obj} {name} as {role}.",
  "invite.join.podLine": "{inviter} invited you to this pod as {role}.",
  "invite.join.podLineOnly": "{inviter} invited you to this pod.",
  "invite.spaces.some": "You get into: {names}.",
  "invite.spaces.viewOnly": "{name} (view only)",
  "invite.spaces.none":
    "You join the pod first; its people then invite you to their spaces.",
  "invite.joined.read": "You can now read {what}",
  "invite.joined.space": "You joined {name} on {where}",
  "invite.joined.pod": "You joined {where}",
  "invite.accept.open": "Accept and open",
  "invite.accept.join": "Accept and join",
  "invite.expires": "Expires {when} · {date}",
  "invite.expired": "Expired {when} · {date}",
  "invite.underAMinute": "in under a minute",
  // What failed, in words (`invite-outcome.ts`, `join-ways.ts`).
  "refusal.generic":
    "We could not accept the invitation just now. Try again in a moment.",
  "refusal.unreachable":
    "We could not reach this pod. Check your connection and try again.",
  "refusal.createFailed":
    "We could not create your account just now. Try again in a moment.",
  "refusal.signInUnreachable":
    "We could not reach this pod’s sign-in. Check your connection and try again.",
  "refusal.signInFailed":
    "Signing in did not work. Check your password and try again.",
  "refusal.signInAgain": "Please sign in again.",
  "join.failed": "Joining did not work. Try again, or choose another way.",
  "join.passkeyUnavailable":
    "This pod can’t create a passkey right now. Choose another way.",
  // The form.
  "form.howToJoin": "How to join",
  "form.email": "Email",
  "form.name": "Your name",
  "form.namePlaceholder": "Jane Smith",
  "form.nameWhy": "Your colleagues see this name.",
  "form.password": "Password",
  "form.passwordMin": "At least {n} characters.",
  "form.creating": "Creating account…",
  "form.signingIn": "Signing in…",
  "form.joining": "Joining…",
  "form.signInAndJoin": "Sign in and join",
  "form.copyDetails": "Copy details",
  "form.passkeyNoReason":
    "The passkey prompt ended without a passkey and gave no reason. Browser: {browser}",
  "form.switchToSignIn": "Already have an account on this pod? Sign in",
  "form.switchToJoin": "No account here yet? Join instead",
  "form.accountExists":
    "This pod already has an account for this email. Sign in with it to join. Forgot the password?",
  "form.resetIt": "Reset it",
  "form.cloudUse": "Use the Synap Cloud account for {email}.",
  "form.cloudLast":
    "Last step: link your {cloud} account, so this pod shows in it.",
  "form.cloudLink": "Link {cloud}",
  "form.podAddressAsk": "If the mobile app asks for this pod’s address:",
  "form.copy": "Copy",
  "form.copyAddress": "Copy this pod’s address",
  // The states that replace the form.
  "state.loadFailed": "We could not load this invitation",
  "state.loadFailedHint":
    "This pod did not answer. Check your connection and try again.",
  "state.notFound.title": "This invitation is no longer valid",
  "state.notFound.body":
    "It was already used or withdrawn. Ask the person who invited you to send a new one.",
  "state.notFound.haveAccount": "Already have an account?",
  "state.notFound.signIn": "Sign in",
  "state.expired.title": "This invitation has expired",
  "state.expired.body": "Ask the person who invited you to send a new one.",
  "wrong.title": "This invitation is for {email}",
  "wrong.signedInAs": "You are signed in as {email}.",
  "wrong.signOutTo": "Sign out to join as {email}.",
  "wrong.signOut": "Sign out and continue",
  "wrong.signOutFailed": "We could not sign you out. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  "join.passkeyCancelled":
    "Aucune clé d’accès n’a été créée, vous n’avez donc pas encore rejoint. Appuyez de nouveau sur le bouton. Si aucune fenêtre ne s’est ouverte, ouvrez cette page dans Safari ou Chrome : le navigateur intégré d’une application ne peut pas créer de clé d’accès.",
  "done.open": "Ouvrir dans l’application mobile Synap",
  "done.home": "Gérer votre compte sur le web",
  "done.signIn": "Se connecter sur le web",
  "done.finish": "Terminer la configuration",
  "done.phoneGet": "Installer l’application mobile Synap",
  "done.phoneHint":
    "Aussi sur votre téléphone : décidez des demandes où que vous soyez.",
  "done.signInAs":
    "Connectez-vous sur {where} avec l’adresse {email}{way, select, passkey { et votre clé d’accès.} password { et le mot de passe du Synap de votre entreprise.} synap_cloud { via Synap Cloud.} other {.}}",
  "done.yourSynap": "le Synap de votre entreprise",
  "done.in": "Vous êtes dans {name}",
  "done.already": "Vous êtes déjà membre de {name}",
  "done.gave": "Vous pouvez maintenant travailler dans {names}.",
  "done.gaveOpen": "Vous pouvez maintenant ouvrir : {names}.",
  "done.gaveNone":
    "Aucun espace n’est encore partagé avec vous. Demandez à {inviter}, qui vous a invité, de vous en ouvrir un.",
  "done.gaveNoneYet":
    "Aucun espace n’est encore partagé avec vous. Demandez à la personne qui vous a invité de vous en ouvrir un.",
  "done.apps.title": "Les apps de votre équipe",
  "done.apps.lead":
    "Votre équipe leur fait confiance. Connectez-vous-y avec votre compte.",
  "done.apps.open": "Ouvrir {name}",
  "done.openPod": "Ouvrir {name}",
  "done.address": "Afficher l’adresse du pod",
  "owner.title": "Devenir propriétaire",
  "owner.line":
    "{inviter} vous invite à devenir propriétaire de ce pod. Vous deviendrez propriétaire de {where}, et {inviter} restera administrateur.",
  "owner.joined": "Vous êtes propriétaire de {where}",
  "owner.thisPod": "ce pod",
  "cloud.off.turned_off":
    "La connexion Synap Cloud est désactivée sur ce pod par son administrateur. Utilisez à la place {passkey, select, yes {une clé d’accès ou un mot de passe} other {un mot de passe}}.",
  "cloud.off.sign_in_unavailable":
    "La connexion Synap Cloud ne fonctionne pas sur ce pod pour le moment. Utilisez à la place {passkey, select, yes {une clé d’accès ou un mot de passe} other {un mot de passe}}.",
  "invite.something": "quelque chose",
  "invite.quoted": "« {title} »",
  "invite.open.title": "Ouvrir {title}",
  "invite.open.untitled": "Ouvrir ce qui a été partagé avec vous",
  "invite.join.title": "Rejoindre {name}",
  "invite.join.thisPod": "Rejoindre ce pod",
  "invite.open.line":
    "{inviter} a partagé {what} avec vous. Vous pouvez le lire, mais pas le modifier.",
  "invite.join.spaceLine":
    "{inviter} vous invite dans {objV, select, yes {l’{obj}} other {{objG, select, f {la {obj}} other {le {obj}}}}} {name} avec le rôle {role}.",
  "invite.join.podLine":
    "{inviter} vous invite sur ce pod avec le rôle {role}.",
  "invite.join.podLineOnly": "{inviter} vous invite sur ce pod.",
  "invite.spaces.some": "Vous aurez accès à : {names}.",
  "invite.spaces.viewOnly": "{name} (lecture seule)",
  "invite.spaces.none":
    "Vous rejoignez d’abord le pod ; ses membres vous inviteront ensuite dans leurs espaces.",
  "invite.joined.read": "Vous pouvez maintenant lire {what}",
  "invite.joined.space": "Vous avez rejoint {name} sur {where}",
  "invite.joined.pod": "Vous avez rejoint {where}",
  "invite.accept.open": "Accepter et ouvrir",
  "invite.accept.join": "Accepter et rejoindre",
  "invite.expires": "Expire {when} · {date}",
  "invite.expired": "Expirée {when} · {date}",
  "invite.underAMinute": "dans moins d’une minute",
  "refusal.generic":
    "Nous n’avons pas pu accepter l’invitation pour le moment. Réessayez dans un instant.",
  "refusal.unreachable":
    "Nous n’avons pas pu joindre ce pod. Vérifiez votre connexion et réessayez.",
  "refusal.createFailed":
    "Nous n’avons pas pu créer votre compte pour le moment. Réessayez dans un instant.",
  "refusal.signInUnreachable":
    "Nous n’avons pas pu joindre la connexion de ce pod. Vérifiez votre connexion et réessayez.",
  "refusal.signInFailed":
    "La connexion n’a pas abouti. Vérifiez votre mot de passe et réessayez.",
  "refusal.signInAgain": "Veuillez vous reconnecter.",
  "join.failed":
    "Vous n’avez pas pu rejoindre. Réessayez, ou choisissez une autre méthode.",
  "join.passkeyUnavailable":
    "Ce pod ne peut pas créer de clé d’accès pour le moment. Choisissez une autre méthode.",
  "form.howToJoin": "Comment rejoindre",
  "form.email": "Adresse e-mail",
  "form.name": "Votre nom",
  "form.namePlaceholder": "Marie Dupont",
  "form.nameWhy": "Vos collègues verront ce nom.",
  "form.password": "Mot de passe",
  "form.passwordMin": "Au moins {n} caractères.",
  "form.creating": "Création du compte…",
  "form.signingIn": "Connexion…",
  "form.joining": "Vous rejoignez…",
  "form.signInAndJoin": "Se connecter et rejoindre",
  "form.copyDetails": "Copier les détails",
  "form.passkeyNoReason":
    "La fenêtre de la clé d’accès s’est fermée sans clé et sans raison donnée. Navigateur : {browser}",
  "form.switchToSignIn": "Vous avez déjà un compte sur ce pod ? Connectez-vous",
  "form.switchToJoin": "Pas encore de compte ici ? Rejoignez plutôt",
  "form.accountExists":
    "Ce pod a déjà un compte pour cette adresse. Connectez-vous avec pour rejoindre. Mot de passe oublié ?",
  "form.resetIt": "Le réinitialiser",
  "form.cloudUse": "Utilisez le compte Synap Cloud de {email}.",
  "form.cloudLast":
    "Dernière étape : liez votre compte {cloud}, pour que ce pod y apparaisse.",
  "form.cloudLink": "Lier {cloud}",
  "form.podAddressAsk": "Si l’application mobile demande l’adresse de ce pod :",
  "form.copy": "Copier",
  "form.copyAddress": "Copier l’adresse de ce pod",
  "state.loadFailed": "Nous n’avons pas pu charger cette invitation",
  "state.loadFailedHint":
    "Ce pod n’a pas répondu. Vérifiez votre connexion et réessayez.",
  "state.notFound.title": "Cette invitation n’est plus valable",
  "state.notFound.body":
    "Elle a déjà été utilisée ou retirée. Demandez à la personne qui vous a invité de vous en envoyer une nouvelle.",
  "state.notFound.haveAccount": "Vous avez déjà un compte ?",
  "state.notFound.signIn": "Se connecter",
  "state.expired.title": "Cette invitation a expiré",
  "state.expired.body":
    "Demandez à la personne qui vous a invité de vous en envoyer une nouvelle.",
  "wrong.title": "Cette invitation est pour {email}",
  "wrong.signedInAs": "Session ouverte avec {email}.",
  "wrong.signOutTo": "Déconnectez-vous pour rejoindre avec {email}.",
  "wrong.signOut": "Se déconnecter et continuer",
  "wrong.signOutFailed": "Nous n’avons pas pu vous déconnecter. Réessayez.",
};

/** The invite page's translator, in the ambient catalog locale. */
export function inviteT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
