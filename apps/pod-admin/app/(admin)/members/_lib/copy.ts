/**
 * People's header words (a client place, audit a48761f2 PA-G-06; the Team
 * group's first row, founder 10–11 Dec 2026, so French says "Équipe" on the
 * group and "Personnes" here), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The lists,
 * invite form keeps its English words for now. DRAFT
 * French ("vous"), awaiting the founder's review.
 *
 * "Change the owner", the pod roles and Make / Remove admin (founder,
 * 15 Dec 2026) are catalogued here from the start.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "People",
  description:
    "The people who can sign in, what they can do, and the invitations still open.",
  add: "Add people",
  "add.mail.sent": "Email sent. The link is a backup.",
  "add.mail.no_mailer":
    "Email can’t be sent from here. Share this link directly.",
  "add.mail.no_answer":
    "The email may still arrive, but nothing confirmed it. Share this link to be sure.",
  "add.mail.not_sent": "The email didn’t go. Share this link directly.",
  "owner.change": "Change the owner",
  "owner.dialog.title": "Change the owner",
  "owner.dialog.lead": "They will own this pod. You will stay as an admin.",
  "owner.dialog.how":
    "They get an email with a link that works for 7 days. They finish their setup, accept, and only then does the pod change hands. You can cancel it until they accept.",
  "owner.dialog.email": "Their email",
  "owner.dialog.send": "Send the invitation",
  "owner.dialog.sending": "Sending…",
  "owner.dialog.cancel": "Cancel",
  "owner.dialog.done": "Done",
  "owner.dialog.sent": "Invitation sent to {email}.",
  "owner.dialog.mail.no_mailer":
    "Email can’t be sent from here. Send them this link yourself:",
  "owner.dialog.mail.no_answer":
    "The email may still arrive, but nothing confirmed it. To be sure, send them this link yourself:",
  "owner.dialog.mail.not_sent":
    "No email went out ({reason}). Send them this link yourself:",
  "owner.dialog.copy": "Copy the link",
  "owner.pending": "Invited to own this pod · {expiry}",
  "owner.pending.copy": "Copy a new link",
  "owner.pending.copied": "New link copied. The previous link no longer works.",
  "owner.pending.copyFailed": "Couldn’t copy the new link. Try again.",
  "owner.pending.revoke": "Cancel the change",
  "owner.pending.revoked": "The change of owner is cancelled.",
  "owner.failed": "That didn’t work",
  "admin.make": "Make admin",
  "admin.remove": "Remove admin",
  "admin.made": "{name} is now a pod admin.",
  "admin.removed": "{name} is no longer a pod admin.",
  "seat.remove": "Remove from {space}",
  "seat.title": "Remove from {space}?",
  "seat.consequence":
    "{name} loses access to this space now. They stay on the pod, their keys keep working elsewhere and nothing they made is deleted.",
  "seat.confirm": "Remove",
  "seat.removed": "Removed from the space.",
  "list.title": "Members by role",
  "list.title.all": "People",
  "list.hint.pod": "Grouped by their role on the pod",
  "list.hint.space": "Grouped by their role in this space",
  "list.in": "{email} · in {n, plural, one {# space} other {# spaces}}",
  "list.rolesFailed": "Couldn’t read pod roles.",
  "person.loading": "Loading this person",
  "person.ownerOfPod": "Owner of the pod",
  "person.role.change.aria": "{role}: what they can do",
  "person.tab.spaces": "Spaces",
  "person.tab.may": "May do",
  "person.tab.activity": "Activity",
  "person.spaces.title": "Spaces",
  "person.spaces.add": "Add to spaces",
  "person.spaces.none": "Not in any space you can see.",
  "person.spaces.role": "Role in {space}",
  "person.spaces.saved": "Role changed.",
  "person.spaces.proposed": "Waiting for approval.",
  "person.may.title": "What they can do",
  "person.may.ai.title": "Their AI acts within this",
  "person.may.ai.none": "No AI of theirs on this pod.",
  "person.may.ai.failed": "Couldn’t read their AI.",
  "person.activity.empty": "Nothing recorded from them yet.",
  "person.activity.failed": "Couldn’t read their activity.",
  "person.spaces.open": "Open {space}",
  "person.more": "More actions for {name}",
  "person.reset": "Reset password",
  "person.reset.sent": "Reset sent to {email}.",
  "person.revoke": "Revoke all keys",
  "person.revoke.self": "You can’t revoke your own keys here.",
  "person.revoke.title": "Revoke every key {email} holds?",
  "person.revoke.body":
    "Every active API key this person created stops working immediately: scripts, CLIs and apps that use them will fail.",
  "person.revoke.keeps":
    "They keep their account, their sign-in and their spaces, and can create new keys afterwards. Agents they connected hold their own keys: disconnect those from Agents.",
  "person.revoke.done":
    "{n, plural, one {# key revoked.} other {# keys revoked.}}",
  "person.remove": "Remove from pod",
  "person.remove.self": "You can’t remove yourself.",
  "person.remove.title": "Remove {email}?",
  "person.remove.body":
    "This removes them from every space and deletes their pod account. This cannot be undone.",
  "person.remove.keeps":
    "They can be invited again with the same email, and the data they created stays on the pod.",
  "person.remove.confirm": "Remove user",
  "person.remove.done": "{email} has been removed from the pod.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Personnes",
  description:
    "Les personnes qui peuvent se connecter, ce qu’elles peuvent faire, et les invitations en cours.",
  add: "Ajouter des personnes",
  "add.mail.sent": "E-mail envoyé. Le lien sert de secours.",
  "add.mail.no_mailer":
    "L’envoi d’e-mails n’est pas possible ici. Partagez ce lien directement.",
  "add.mail.no_answer":
    "L’e-mail peut encore arriver, mais rien ne le confirme. Pour être sûr, partagez ce lien.",
  "add.mail.not_sent":
    "L’e-mail n’est pas parti. Partagez ce lien directement.",
  "owner.change": "Changer de propriétaire",
  "owner.dialog.title": "Changer de propriétaire",
  "owner.dialog.lead":
    "Cette personne deviendra propriétaire de ce pod. Vous resterez administrateur.",
  "owner.dialog.how":
    "Elle reçoit un e-mail avec un lien valable 7 jours. Elle termine son installation, accepte, et c’est seulement alors que le pod change de mains. Vous pouvez annuler jusqu’à ce qu’elle accepte.",
  "owner.dialog.email": "Son adresse e-mail",
  "owner.dialog.send": "Envoyer l’invitation",
  "owner.dialog.sending": "Envoi…",
  "owner.dialog.cancel": "Annuler",
  "owner.dialog.done": "Terminé",
  "owner.dialog.sent": "Invitation envoyée à {email}.",
  "owner.dialog.mail.no_mailer":
    "L’envoi d’e-mails n’est pas possible ici. Envoyez-lui ce lien vous-même :",
  "owner.dialog.mail.no_answer":
    "L’e-mail peut encore arriver, mais rien ne le confirme. Pour être sûr, envoyez-lui ce lien vous-même :",
  "owner.dialog.mail.not_sent":
    "Aucun e-mail n’est parti ({reason}). Envoyez-lui ce lien vous-même :",
  "owner.dialog.copy": "Copier le lien",
  "owner.pending": "Invité à devenir propriétaire du pod · {expiry}",
  "owner.pending.copy": "Copier un nouveau lien",
  "owner.pending.copied":
    "Nouveau lien copié. L’ancien lien ne fonctionne plus.",
  "owner.pending.copyFailed":
    "Impossible de copier le nouveau lien. Réessayez.",
  "owner.pending.revoke": "Annuler le changement",
  "owner.pending.revoked": "Le changement de propriétaire est annulé.",
  "owner.failed": "Cela n’a pas fonctionné",
  "admin.make": "Nommer administrateur",
  "admin.remove": "Retirer l’administration",
  "admin.made": "{name} est maintenant administrateur du pod.",
  "admin.removed": "{name} n’est plus administrateur du pod.",
  "seat.remove": "Retirer de {space}",
  "seat.title": "Retirer de {space} ?",
  "seat.consequence":
    "{name} perd dès maintenant l’accès à cet espace. Cette personne reste sur le pod, ses clés continuent de fonctionner ailleurs et rien de ce qu’elle a créé n’est supprimé.",
  "seat.confirm": "Retirer",
  "seat.removed": "Retiré de l’espace.",
  "list.title": "Membres par rôle",
  "list.title.all": "Personnes",
  "list.hint.pod": "Groupés selon leur rôle sur le pod",
  "list.hint.space": "Groupés selon leur rôle dans cet espace",
  "list.in": "{email} · dans {n, plural, one {# espace} other {# espaces}}",
  "list.rolesFailed": "Impossible de lire les rôles du pod.",
  "person.loading": "Chargement de cette personne",
  "person.ownerOfPod": "Propriétaire du pod",
  "person.role.change.aria": "{role} : ce que cette personne peut faire",
  "person.tab.spaces": "Espaces",
  "person.tab.may": "Peut faire",
  "person.tab.activity": "Activité",
  "person.spaces.title": "Espaces",
  "person.spaces.add": "Ajouter à des espaces",
  "person.spaces.none": "Dans aucun espace que vous voyez.",
  "person.spaces.role": "Rôle dans {space}",
  "person.spaces.saved": "Rôle modifié.",
  "person.spaces.proposed": "En attente d’approbation.",
  "person.may.title": "Ce que cette personne peut faire",
  "person.may.ai.title": "Son IA agit dans ce cadre",
  "person.may.ai.none": "Aucune IA à elle sur ce pod.",
  "person.may.ai.failed": "Impossible de lire son IA.",
  "person.activity.empty": "Rien d’enregistré de sa part pour l’instant.",
  "person.activity.failed": "Impossible de lire son activité.",
  "person.spaces.open": "Ouvrir {space}",
  "person.more": "Autres actions pour {name}",
  "person.reset": "Réinitialiser le mot de passe",
  "person.reset.sent": "Réinitialisation envoyée à {email}.",
  "person.revoke": "Révoquer toutes les clés",
  "person.revoke.self": "Vous ne pouvez pas révoquer vos propres clés ici.",
  "person.revoke.title": "Révoquer toutes les clés de {email} ?",
  "person.revoke.body":
    "Toutes les clés d’API actives créées par cette personne cessent aussitôt de fonctionner : les scripts, CLI et apps qui les utilisent échoueront.",
  "person.revoke.keeps":
    "Elle garde son compte, sa connexion et ses espaces, et peut créer de nouvelles clés ensuite. Les agents qu’elle a connectés ont leurs propres clés : déconnectez-les depuis Agents.",
  "person.revoke.done":
    "{n, plural, one {# clé révoquée.} other {# clés révoquées.}}",
  "person.remove": "Retirer du pod",
  "person.remove.self": "Vous ne pouvez pas vous retirer vous-même.",
  "person.remove.title": "Retirer {email} ?",
  "person.remove.body":
    "Cette personne est retirée de tous les espaces et son compte sur le pod est supprimé. C’est irréversible.",
  "person.remove.keeps":
    "Elle peut être invitée à nouveau avec la même adresse, et les données qu’elle a créées restent sur le pod.",
  "person.remove.confirm": "Retirer la personne",
  "person.remove.done": "{email} a été retiré du pod.",
};
