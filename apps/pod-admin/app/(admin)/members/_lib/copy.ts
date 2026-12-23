/**
 * People's header words (a client place, audit a48761f2 PA-G-06; the Team
 * group's first row, founder 10–11 Dec 2026, so French says "Équipe" on the
 * group and "Personnes" here), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The lists,
 * drawer and invite form below keep their English words for now. DRAFT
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
  "badge.member": "Member",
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
  "owner.dialog.noEmail":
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
} as const;

export const fr: Catalog<typeof en> = {
  title: "Personnes",
  description:
    "Les personnes qui peuvent se connecter, ce qu’elles peuvent faire, et les invitations en cours.",
  add: "Ajouter des personnes",
  "badge.member": "Membre",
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
  "owner.dialog.noEmail":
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
};
