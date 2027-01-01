/**
 * "Ownership": who owns the pod and handing it over, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The page's
 * name is the shell's (`settings.page.ownership`). DRAFT French ("vous"),
 * awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description: "Who this pod belongs to.",
  "owner.title": "Owner",
  "owner.you": "You",
  "owner.line": "Owns this pod",
  "owner.read.failed": "Couldn’t read who owns this pod.",
  "owner.change": "Change the owner",
  "owner.pending.linkFailed": "Couldn’t make a new link",
  "owner.pending.revokeFailed": "Couldn’t cancel the change of owner",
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
  "owner.pending.show":
    "Here is the new link. The previous link no longer works.",
  "owner.pending.revoke": "Cancel the change",
  "owner.pending.revoked": "The change of owner is cancelled.",
} as const;

export const fr: Catalog<typeof en> = {
  description: "À qui appartient ce pod.",
  "owner.title": "Propriétaire",
  "owner.you": "Vous",
  "owner.line": "Possède ce pod",
  "owner.read.failed": "Impossible de lire à qui appartient ce pod.",
  "owner.change": "Changer de propriétaire",
  "owner.pending.linkFailed": "Impossible de créer un nouveau lien",
  "owner.pending.revokeFailed":
    "Impossible d’annuler le changement de propriétaire",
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
    "L’envoi d’e-mails n’est pas possible ici. Envoyez-lui ce lien vous-même :",
  "owner.dialog.mail.no_answer":
    "L’e-mail peut encore arriver, mais rien ne le confirme. Pour être sûr, envoyez-lui ce lien vous-même :",
  "owner.dialog.mail.not_sent":
    "Aucun e-mail n’est parti ({reason}). Envoyez-lui ce lien vous-même :",
  "owner.dialog.copy": "Copier le lien",
  "owner.pending": "Invité à devenir propriétaire du pod · {expiry}",
  "owner.pending.copy": "Copier un nouveau lien",
  "owner.pending.copied":
    "Nouveau lien copié. L’ancien lien ne fonctionne plus.",
  "owner.pending.show":
    "Voici le nouveau lien. L’ancien lien ne fonctionne plus.",
  "owner.pending.revoke": "Annuler le changement",
  "owner.pending.revoked": "Le changement de propriétaire est annulé.",
};
