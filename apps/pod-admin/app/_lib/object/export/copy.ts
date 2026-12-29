/**
 * The words of the Share popover (`../share/share-menu.tsx`), its Download
 * section (`download-section.tsx`) and the print view
 * (`app/open/_views/document-print-view.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 *
 * The trigger's "Share" is the vocabulary's verb (`resolveActionLabel`), not
 * a word of this catalog. There is no "export" verb in the vocabulary: what
 * the person reads says Download (founder, 11 Dec 2026). The keys keep their
 * `export.*` names where the words were already the Export menu's.
 *
 * "document", "page" and "space" appear inside whole sentences here, not as a
 * label for a kind token, so they are copy, not vocabulary
 * (`resolveObjectNoun` gives a bare noun, and French needs the article and
 * agreement each sentence carries: `rules/vocabulary`, "What does NOT
 * belong").
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "share.running": "Making the PDF…",
  "share.link.title": "Send a link",
  "share.link.audience.document":
    "Anyone who can already open this document can open the link. It gives no one new access.",
  "share.link.audience.page":
    "Anyone who can already open this page can open the link. It gives no one new access.",
  "share.link.copy": "Copy link",
  "share.link.copied": "Link copied",
  "share.link.copyFailed":
    "Couldn’t copy the link. Copy it from your browser’s address bar.",
  "share.public.title": "Public copy",
  "share.public.explain":
    "A copy anyone with the link can read; updated when you publish again.",
  "share.public.checking": "Checking whether this can be shared publicly…",
  "share.public.unread": "Couldn’t check whether this can be shared publicly.",
  "share.public.notAllowed":
    "Only people who can edit this document can share a public copy of it.",
  "share.public.notText":
    "Only a text document can be shared as a public copy for now.",
  "share.public.refused.not_found":
    "This document can’t be found any more. Reload the page to see where it stands.",
  "share.public.refused.no_owner":
    "This document doesn’t belong to an item, so it can’t be shared publicly. Add it to an item first.",
  "share.public.refused.pod_wide":
    "This document isn’t in a space, so no space allows sharing it publicly. Move it into a space first.",
  "share.public.refused.not_allowed":
    "This document can’t be shared publicly from here. Ask its owner to share it.",
  "share.public.policyOff": "Public copies are off in this space.",
  "share.public.policyOff.member":
    "Public copies are off in this space. Its owner can allow them.",
  "share.public.allow": "Allow public copies in this space",
  "share.public.allow.desc":
    "Anyone who can edit a document in this space will be able to publish a copy of it, with its title, that anyone with the link can read.",
  "share.public.publish": "Publish a copy",
  "share.public.published": "Published {date}",
  "share.public.link.copy": "Copy public link",
  "share.public.link.copied": "Public link copied",
  "share.public.link.once":
    "Copy this link now: it is shown only once. If you lose it, stop sharing and publish again.",
  "share.public.link.notHeld":
    "The link was shown when you published. To get a new one, stop sharing and publish again.",
  "share.public.link.noAddress":
    "No public web address is set up here, so the copy has no link to give.",
  "share.public.update": "Update the copy",
  "share.public.update.off":
    "Public copies are now off in this space: this copy stays readable until you stop sharing it, but it can’t be updated.",
  "share.public.pagesOff":
    "Public pages are switched off in this space, so the link shows nothing until its owner turns them on.",
  "share.public.stop": "Stop sharing",
  "share.public.stop.question": "Stop sharing the public copy?",
  "share.public.stop.consequence":
    "The link stops working for everyone. Publishing again makes a new link.",
  "share.public.stop.confirm": "Stop sharing",
  "share.public.stop.cancel": "Keep sharing",
  "share.public.done.published": "Copy published",
  "share.public.done.updated": "Copy updated",
  "share.public.done.stopped": "Stopped sharing the copy",
  "share.public.done.allowed": "Public copies allowed in this space",
  "share.public.done.proposed": "Sent for review",
  "share.public.failed.publish": "The copy couldn’t be published.",
  "share.public.failed.stop": "The copy couldn’t be stopped.",
  "share.public.failed.allow":
    "Public copies couldn’t be allowed in this space.",
  "share.public.failed.refresh":
    "Done, but the section couldn’t check the copy again. Close and reopen Share to see where it stands.",
  "share.download.title": "Download a copy",
  "download.pdf": "PDF",
  "download.pdf.pod":
    "Makes a PDF and keeps it with this document, for anyone who can read it.",
  "download.pdf.off":
    "PDFs aren’t made here, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.down":
    "A PDF can’t be made here right now, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.checking": "Checking whether a PDF can be made here…",
  "download.pdf.unchecked":
    "Couldn’t check whether a PDF can be made here, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.readOnly":
    "You can read this document but can’t add to the space it’s kept in, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.keepUnchecked":
    "Couldn’t check whether a PDF can be kept with this document, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.running": "Making the PDF. It can take up to 3 minutes.",
  "download.page.pod":
    "Makes a PDF and keeps it with this page, for anyone who can read it.",
  "download.page.off": "PDFs aren’t made here, so this page has no PDF.",
  "download.page.down":
    "A PDF of this page can’t be made right now. Try again in a few minutes.",
  "download.page.readOnly":
    "You can read this page but can’t add to the space it’s kept in, so no PDF can be made.",
  "download.markdown": "Markdown (.md)",
  "download.markdown.desc": "The document’s text, as a file on this computer.",
  "download.markdown.failed": "The Markdown copy couldn’t be made.",
  "download.print": "Print",
  "download.print.desc":
    "Opens a print view for paper or a PDF. Nothing is kept here.",
  "download.offReason": "{item}: {reason}",
  "export.page": "A web page can’t be downloaded or printed from here yet.",
  "export.notText":
    "Only a text document can be downloaded or printed from here.",
  "export.loading": "Reading the document…",
  "export.unread": "Couldn’t read the document, so no copy can be made.",
  "export.done": "PDF ready",
  "export.done.aria": "PDF ready: open {title}",
  "export.done.live": "PDF ready: {title}",
  "export.sent": "Sent for review",
  "export.sent.aria": "Sent for review: open the review of the PDF",
  "export.failed.engineOff":
    "PDFs aren’t made here, so no PDF was made. Use Print instead.",
  "export.failed.engineDown":
    "The PDF couldn’t be made right now. Try again in a few minutes.",
  "export.failed.timeout":
    "Making the PDF took too long, so none was made. Try again later, or use Print.",
  "export.failed.notReadable":
    "This document isn’t one you can read, so no PDF was made.",
  "export.failed.notKept":
    "You can read this document but can’t add to the space it’s kept in, so no PDF was made. Use Print instead.",
  "export.failed.notText":
    "Only a text document can be made into a PDF, so no PDF was made.",
  "export.failed.other": "The PDF couldn’t be made.",
  "print.bar.aria": "Print view",
  "print.print": "Print",
  "print.back": "Back to the document",
  "print.hint": "Your browser’s print dialog can save it as a PDF.",
  "print.loading": "Preparing the print view…",
  "print.failed": "This document couldn’t be read for printing.",
  "print.retry": "Try again",
  "print.untitled": "Untitled document",
  "share.page.explain":
    "They open the page’s newest version and nothing else: not the document it was made from. Make it again and they keep that one until you send the new one.",
  "share.page.checking": "Checking who this page is shared with…",
  "share.page.unread": "Couldn’t check who this page is shared with.",
  "share.page.notAllowed":
    "Only the page’s owner or an admin of its space can share it with a person, or see who has it.",
  "share.page.noSpace":
    "This page isn’t in a space, so it can’t be shared with a person. Move it into a space first.",
  "share.page.emailed": "Invitation sent to {email}.",
  "share.page.copyLink":
    "Invitation made for {email}. {mail} Once you leave this page it can’t be shown again.",
  "share.page.copyLink.until": "It works until {date}.",
  // Why the link is here to copy: what is known of the email, never more.
  "share.page.mail.no_mailer":
    "Email can’t be sent from here: copy this link and send it yourself.",
  "share.page.mail.no_answer":
    "The email may still arrive, but nothing confirmed it: copy this link and send it yourself to be sure.",
  "share.page.mail.not_sent":
    "No email was sent: copy this link and send it yourself.",
  "share.page.alreadyInvited":
    "{email} already has an open invitation, now to the newest version. No new email was sent; for a new link, stop sharing and invite them again.",
  "share.page.joined": "{email} can open the newest version now.",
  "share.page.sentVersion": "{email} can open the new version now.",
  "share.page.sentVersion.invited":
    "{email} hasn’t joined yet. The invitation link they have now opens the new version.",
  "share.page.sentVersion.copyLink":
    "{email} never joined, and their invitation had expired. This new link opens the new version. {mail} Once you leave this page it can’t be shown again.",
  "share.page.until": "Ends after (optional)",
  "share.page.until.none": "With no date, they keep it until you stop.",
  "share.page.until.held": "They keep the end date they have, {date}.",
  "share.page.until.noEnd": "No end date",
  "share.page.until.past": "Choose today or a later day.",
  "share.page.until.unfinished": "Finish the date, or clear it.",
  "share.page.status.until": "until {date}",
  "share.page.status.joined": "Can open it",
  "share.page.status.inviteExpired": "Invitation expired",
  "share.page.status.expired": "Access ended",
  "share.page.status.behind": "Has an older version",
  "share.page.status.blocked": "Can’t open it: sharing is off in this space",
  "share.page.status.linkNotCopied": "Link not copied yet",
  "share.page.link.copyTheirs": "Copy their invite link",
  "share.page.link.again": "The invite link for {email}:",
  "share.page.link.copyFailed":
    "Couldn’t copy the invite link. Select it below and copy it yourself.",
  "share.page.link.field": "Invite link for {email}",
  "share.page.more": "Sharing with {name}",
  "share.page.sendVersion": "Send the new version",
  "share.page.showAll": "Show all {n}",
  "share.page.truncated": "Only the latest {n} are listed.",
  "share.page.stop.question": "Stop sharing with {name}?",
  "share.page.stop.consequence":
    "They can’t open the page any more, and an unused invitation stops working. A copy already open in their browser can’t be taken back.",
  "share.page.stopped":
    "Stopped sharing. A copy already open in their browser can’t be taken back.",
  "share.page.failed.changed":
    "This just changed, so nothing was done. The list is up to date now: try again.",
  "share.page.failed.noVersion":
    "The page has no saved version to send. Make it again, then invite them.",
  "share.page.failed.notRead":
    "Couldn’t check the page’s newest version, so nothing was sent. Try again.",
  "share.page.failed.version":
    "This version of the page can’t be opened, so nothing was sent. Make the page again, then send it.",
  "share.page.failed.ended":
    "Their access has ended, so nothing was sent. Invite them again.",
  "share.page.failed.unsure":
    "No confirmation came back: it may have happened or not. Check the list below, then try again.",
  "share.person.title": "Share with a person",
  "share.person.explain":
    "They get read-only access to what is shared in this project, this view included. They can’t change anything.",
  "share.person.email": "Email address",
  "share.person.invite": "Invite",
  "share.person.checking": "Checking who this view can be shared with…",
  "share.person.unread": "Couldn’t check who this view can be shared with.",
  "share.person.retry": "Try again",
  "share.person.noProject":
    "This view isn’t part of a project, so it can’t be shared with a person yet. Add it to a project first.",
  "share.person.invalid": "Enter an email address like name@example.com.",
  "share.person.sending": "Sending the invitation…",
  "share.person.sent": "Invitation sent to {email}. They can view this.",
  "share.person.copyLink": "Invitation made for {email}. {mail}",
  "share.person.copyLink.why": "Reason: {why}",
  "share.person.mail.no_mailer": "Email can’t be sent from here.",
  "share.person.mail.no_answer":
    "The email may still arrive, but nothing confirmed it.",
  "share.person.mail.not_sent": "The email didn’t go.",
  "share.person.copyLink.copy": "Copy invite link",
  "share.person.copyLink.copied": "Invite link copied",
  "share.person.copyLink.once": "Copy it now: the link is shown only once.",
  "share.person.alreadyInvited":
    "{email} already has an open invitation. Nothing new was sent.",
  "share.person.alreadyMember": "{email} can already view this.",
  "share.person.proposed": "The invitation to {email} is waiting for approval.",
  "share.person.refused.pinned":
    "This view belongs to another project, so it can’t be shared here.",
  "share.person.refused.notAllowed":
    "Only people who can edit this view and manage its project can invite someone.",
  "share.person.refused.policy":
    "This space doesn’t allow sharing with people outside it.",
  "share.person.refused.email": "That doesn’t look like an email address.",
  "share.person.refused.other": "The invitation wasn’t sent. Try again.",
  "share.person.failed": "The invitation wasn’t sent. Try again.",
  "share.person.list.title": "Can view",
  "share.person.list.joined": "Can view",
  "share.person.list.invited": "Invited",
  "share.person.list.more": "and {count} more",
  "share.person.list.failed": "Couldn’t read who can view this.",
  "share.person.list.retry": "Try again",
  "share.person.list.none": "No one yet.",
} as const;

export const fr: Catalog<typeof en> = {
  "share.running": "Création du PDF…",
  "share.link.title": "Envoyer un lien",
  "share.link.audience.document":
    "Les personnes qui peuvent déjà ouvrir ce document peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.audience.page":
    "Les personnes qui peuvent déjà ouvrir cette page peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.copy": "Copier le lien",
  "share.link.copied": "Lien copié",
  "share.link.copyFailed":
    "Impossible de copier le lien. Copiez-le depuis la barre d’adresse de votre navigateur.",
  "share.public.title": "Copie publique",
  "share.public.explain":
    "Une copie que toute personne ayant le lien peut lire ; mise à jour quand vous la publiez à nouveau.",
  "share.public.checking":
    "Vérification : ce document peut-il être partagé publiquement ?",
  "share.public.unread":
    "Impossible de vérifier si ce document peut être partagé publiquement.",
  "share.public.notAllowed":
    "Seules les personnes qui peuvent modifier ce document peuvent en partager une copie publique.",
  "share.public.notText":
    "Pour l’instant, seul un document texte peut être partagé en copie publique.",
  "share.public.refused.not_found":
    "Ce document est introuvable. Rechargez la page pour voir où il en est.",
  "share.public.refused.no_owner":
    "Ce document n’appartient à aucun élément : il ne peut donc pas être partagé publiquement. Ajoutez-le d’abord à un élément.",
  "share.public.refused.pod_wide":
    "Ce document n’est dans aucun espace : aucun espace ne permet donc de le partager publiquement. Déplacez-le d’abord dans un espace.",
  "share.public.refused.not_allowed":
    "Ce document ne peut pas être partagé publiquement d’ici. Demandez à son propriétaire de le partager.",
  "share.public.policyOff":
    "Les copies publiques sont désactivées dans cet espace.",
  "share.public.policyOff.member":
    "Les copies publiques sont désactivées dans cet espace. Son propriétaire peut les autoriser.",
  "share.public.allow": "Autoriser les copies publiques dans cet espace",
  "share.public.allow.desc":
    "Toute personne qui peut modifier un document de cet espace pourra en publier une copie, avec son titre, que toute personne ayant le lien peut lire.",
  "share.public.publish": "Publier une copie",
  "share.public.published": "Publiée le {date}",
  "share.public.link.copy": "Copier le lien public",
  "share.public.link.copied": "Lien public copié",
  "share.public.link.once":
    "Copiez ce lien maintenant : il n’est affiché qu’une fois. Si vous le perdez, arrêtez le partage puis publiez à nouveau.",
  "share.public.link.notHeld":
    "Le lien a été affiché lors de la publication. Pour en obtenir un nouveau, arrêtez le partage puis publiez à nouveau.",
  "share.public.link.noAddress":
    "Aucune adresse web publique n’est configurée ici : la copie n’a pas de lien à donner.",
  "share.public.update": "Mettre à jour la copie",
  "share.public.update.off":
    "Les copies publiques sont désormais désactivées dans cet espace : cette copie reste lisible jusqu’à ce que vous arrêtiez de la partager, mais elle ne peut plus être mise à jour.",
  "share.public.pagesOff":
    "Les pages publiques sont désactivées dans cet espace : le lien n’affiche rien tant que son propriétaire ne les active pas.",
  "share.public.stop": "Arrêter le partage",
  "share.public.stop.question": "Arrêter de partager la copie publique ?",
  "share.public.stop.consequence":
    "Le lien cesse de fonctionner pour tout le monde. Publier à nouveau crée un nouveau lien.",
  "share.public.stop.confirm": "Arrêter le partage",
  "share.public.stop.cancel": "Continuer le partage",
  "share.public.done.published": "Copie publiée",
  "share.public.done.updated": "Copie mise à jour",
  "share.public.done.stopped": "Partage de la copie arrêté",
  "share.public.done.allowed": "Copies publiques autorisées dans cet espace",
  "share.public.done.proposed": "Envoyé pour validation",
  "share.public.failed.publish": "La copie n’a pas pu être publiée.",
  "share.public.failed.stop": "Le partage de la copie n’a pas pu être arrêté.",
  "share.public.failed.allow":
    "Les copies publiques n’ont pas pu être autorisées dans cet espace.",
  "share.public.failed.refresh":
    "C’est fait, mais la copie n’a pas pu être vérifiée à nouveau. Fermez puis rouvrez Partager pour voir où elle en est.",
  "share.download.title": "Télécharger une copie",
  "download.pdf": "PDF",
  "download.pdf.pod":
    "Crée un PDF et le garde avec ce document, lisible par toute personne qui peut lire ce document.",
  "download.pdf.off":
    "Les PDF ne sont pas créés ici : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.down":
    "Impossible de créer un PDF ici pour l’instant : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.checking": "Vérification : un PDF peut-il être créé ici ?",
  "download.pdf.unchecked":
    "Impossible de vérifier si un PDF peut être créé ici : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.readOnly":
    "Vous pouvez lire ce document, mais pas ajouter à l’espace où il est gardé : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.keepUnchecked":
    "Impossible de vérifier si un PDF peut être gardé avec ce document : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.running":
    "Création du PDF en cours. Cela peut prendre jusqu’à 3 minutes.",
  "download.page.pod":
    "Crée un PDF et le conserve avec cette page, pour toute personne qui peut la lire.",
  "download.page.off":
    "Les PDF ne sont pas créés ici : cette page n’a donc pas de PDF.",
  "download.page.down":
    "Impossible de créer un PDF de cette page pour le moment. Réessayez dans quelques minutes.",
  "download.page.readOnly":
    "Vous pouvez lire cette page mais pas ajouter à l’espace où elle est conservée : aucun PDF ne peut être créé.",
  "download.markdown": "Markdown (.md)",
  "download.markdown.desc":
    "Le texte du document, en fichier sur cet ordinateur.",
  "download.markdown.failed": "La copie Markdown n’a pas pu être créée.",
  "download.print": "Imprimer",
  "download.print.desc":
    "Ouvre une vue d’impression, sur papier ou en PDF. Rien n’est gardé ici.",
  "download.offReason": "{item} : {reason}",
  "export.page":
    "Une page web ne peut pas encore être téléchargée ni imprimée d’ici.",
  "export.notText":
    "Seul un document texte peut être téléchargé ou imprimé d’ici.",
  "export.loading": "Lecture du document…",
  "export.unread":
    "Impossible de lire le document : aucune copie ne peut être créée.",
  "export.done": "PDF prêt",
  "export.done.aria": "PDF prêt : ouvrir {title}",
  "export.done.live": "PDF prêt : {title}",
  "export.sent": "Envoyé pour validation",
  "export.sent.aria": "Envoyé pour validation : ouvrir la validation du PDF",
  "export.failed.engineOff":
    "Les PDF ne sont pas créés ici : aucun PDF n’a été créé. Utilisez plutôt Imprimer.",
  "export.failed.engineDown":
    "Le PDF n’a pas pu être créé pour l’instant. Réessayez dans quelques minutes.",
  "export.failed.timeout":
    "La création du PDF a pris trop de temps : aucun PDF n’a été créé. Réessayez plus tard, ou utilisez Imprimer.",
  "export.failed.notReadable":
    "Vous ne pouvez pas lire ce document : aucun PDF n’a été créé.",
  "export.failed.notKept":
    "Vous pouvez lire ce document, mais pas ajouter à l’espace où il est gardé : aucun PDF n’a été créé. Utilisez plutôt Imprimer.",
  "export.failed.notText":
    "Seul un document texte peut devenir un PDF : aucun PDF n’a été créé.",
  "export.failed.other": "Le PDF n’a pas pu être créé.",
  "print.bar.aria": "Vue d’impression",
  "print.print": "Imprimer",
  "print.back": "Retour au document",
  "print.hint":
    "La fenêtre d’impression de votre navigateur peut l’enregistrer en PDF.",
  "print.loading": "Préparation de la vue d’impression…",
  "print.failed": "Ce document n’a pas pu être lu pour l’impression.",
  "print.retry": "Réessayer",
  "print.untitled": "Document sans titre",
  "share.page.explain":
    "Elle ouvre la dernière version de la page et rien d’autre : pas le document dont elle est tirée. Si vous créez la page à nouveau, elle garde cette version jusqu’à ce que vous lui envoyiez la nouvelle.",
  "share.page.checking":
    "Vérification des personnes avec qui cette page est partagée…",
  "share.page.unread":
    "Impossible de vérifier avec qui cette page est partagée.",
  "share.page.notAllowed":
    "Seul le propriétaire de la page ou un administrateur de son espace peut la partager avec une personne, ou voir qui y a accès.",
  "share.page.noSpace":
    "Cette page n’est dans aucun espace : elle ne peut pas être partagée avec une personne. Placez-la d’abord dans un espace.",
  "share.page.emailed": "Invitation envoyée à {email}.",
  "share.page.copyLink":
    "Invitation créée pour {email}. {mail} Une fois cette page quittée, il ne pourra plus être affiché.",
  "share.page.copyLink.until": "Il fonctionne jusqu’au {date}.",
  "share.page.mail.no_mailer":
    "L’envoi d’e-mails n’est pas possible ici : copiez ce lien et envoyez-le vous-même.",
  "share.page.mail.no_answer":
    "L’e-mail peut encore arriver, mais rien ne le confirme : pour être sûr, copiez ce lien et envoyez-le vous-même.",
  "share.page.mail.not_sent":
    "Aucun e-mail n’a été envoyé : copiez ce lien et envoyez-le vous-même.",
  "share.page.alreadyInvited":
    "{email} a déjà une invitation ouverte, désormais pour la dernière version. Aucun nouvel e-mail n’a été envoyé ; pour un nouveau lien, arrêtez le partage puis invitez à nouveau.",
  "share.page.joined": "{email} peut maintenant ouvrir la dernière version.",
  "share.page.sentVersion":
    "{email} peut maintenant ouvrir la nouvelle version.",
  "share.page.sentVersion.invited":
    "{email} n’a pas encore accepté. Le lien d’invitation déjà reçu ouvre désormais la nouvelle version.",
  "share.page.sentVersion.copyLink":
    "{email} n’a jamais accepté, et son invitation avait expiré. Ce nouveau lien ouvre la nouvelle version. {mail} Une fois cette page quittée, il ne pourra plus être affiché.",
  "share.page.until": "Prend fin après le (facultatif)",
  "share.page.until.none":
    "Sans date, l’accès dure jusqu’à ce que vous l’arrêtiez.",
  "share.page.until.held": "La date de fin actuelle est conservée : {date}.",
  "share.page.until.noEnd": "Sans date de fin",
  "share.page.until.past": "Choisissez aujourd’hui ou un jour suivant.",
  "share.page.until.unfinished": "Complétez la date, ou effacez-la.",
  "share.page.status.until": "jusqu’au {date}",
  "share.page.status.joined": "Peut l’ouvrir",
  "share.page.status.inviteExpired": "Invitation expirée",
  "share.page.status.expired": "Accès terminé",
  "share.page.status.behind": "A une version plus ancienne",
  "share.page.status.blocked":
    "Ne peut pas l’ouvrir : le partage est désactivé dans cet espace",
  "share.page.status.linkNotCopied": "Lien pas encore copié",
  "share.page.link.copyTheirs": "Copier son lien d’invitation",
  "share.page.link.again": "Le lien d’invitation de {email} :",
  "share.page.link.copyFailed":
    "Impossible de copier le lien d’invitation. Sélectionnez-le ci-dessous et copiez-le vous-même.",
  "share.page.link.field": "Lien d’invitation de {email}",
  "share.page.more": "Partage avec {name}",
  "share.page.sendVersion": "Envoyer la nouvelle version",
  "share.page.showAll": "Tout afficher ({n})",
  "share.page.truncated": "Seules les {n} dernières sont affichées.",
  "share.page.stop.question": "Arrêter le partage avec {name} ?",
  "share.page.stop.consequence":
    "Cette personne ne pourra plus ouvrir la page, et une invitation non utilisée ne fonctionnera plus. Une copie déjà ouverte dans son navigateur ne peut pas être reprise.",
  "share.page.stopped":
    "Partage arrêté. Une copie déjà ouverte dans son navigateur ne peut pas être reprise.",
  "share.page.failed.changed":
    "Cela vient de changer : rien n’a été fait. La liste est à jour, réessayez.",
  "share.page.failed.noVersion":
    "La page n’a aucune version enregistrée à envoyer. Créez-la à nouveau, puis invitez.",
  "share.page.failed.notRead":
    "Impossible de vérifier la dernière version de la page : rien n’a été envoyé. Réessayez.",
  "share.page.failed.version":
    "Cette version de la page ne peut pas être ouverte : rien n’a été envoyé. Créez la page à nouveau, puis envoyez-la.",
  "share.page.failed.ended":
    "Son accès est terminé : rien n’a été envoyé. Invitez à nouveau cette personne.",
  "share.page.failed.unsure":
    "Aucune confirmation reçue : cela a peut-être eu lieu, ou non. Regardez la liste ci-dessous, puis réessayez.",
  "share.person.title": "Partager avec une personne",
  "share.person.explain":
    "Elle obtient un accès en lecture seule à ce qui est partagé dans ce projet, cette vue comprise. Elle ne peut rien modifier.",
  "share.person.email": "Adresse e-mail",
  "share.person.invite": "Inviter",
  "share.person.checking":
    "Vérification des personnes avec qui cette vue peut être partagée…",
  "share.person.unread":
    "Impossible de vérifier avec qui cette vue peut être partagée.",
  "share.person.retry": "Réessayer",
  "share.person.noProject":
    "Cette vue ne fait partie d’aucun projet : elle ne peut pas encore être partagée avec une personne. Ajoutez-la d’abord à un projet.",
  "share.person.invalid": "Saisissez une adresse e-mail comme nom@exemple.fr.",
  "share.person.sending": "Envoi de l’invitation…",
  "share.person.sent":
    "Invitation envoyée à {email}. Cette personne peut la consulter.",
  "share.person.copyLink": "Invitation créée pour {email}. {mail}",
  "share.person.copyLink.why": "Raison : {why}",
  "share.person.mail.no_mailer": "L’envoi d’e-mails n’est pas possible ici.",
  "share.person.mail.no_answer":
    "L’e-mail peut encore arriver, mais rien ne le confirme.",
  "share.person.mail.not_sent": "L’e-mail n’est pas parti.",
  "share.person.copyLink.copy": "Copier le lien d’invitation",
  "share.person.copyLink.copied": "Lien d’invitation copié",
  "share.person.copyLink.once":
    "Copiez-le maintenant : le lien n’est affiché qu’une seule fois.",
  "share.person.alreadyInvited":
    "{email} a déjà une invitation ouverte. Rien de nouveau n’a été envoyé.",
  "share.person.alreadyMember": "{email} peut déjà consulter cette vue.",
  "share.person.proposed": "L’invitation à {email} attend d’être approuvée.",
  "share.person.refused.pinned":
    "Cette vue appartient à un autre projet : elle ne peut pas être partagée ici.",
  "share.person.refused.notAllowed":
    "Seules les personnes qui peuvent modifier cette vue et gérer son projet peuvent inviter quelqu’un.",
  "share.person.refused.policy":
    "Cet espace n’autorise pas le partage avec des personnes extérieures.",
  "share.person.refused.email": "Cela ne ressemble pas à une adresse e-mail.",
  "share.person.refused.other": "L’invitation n’a pas été envoyée. Réessayez.",
  "share.person.failed": "L’invitation n’a pas été envoyée. Réessayez.",
  "share.person.list.title": "Peuvent consulter",
  "share.person.list.joined": "Peut consulter",
  "share.person.list.invited": "Invitée",
  "share.person.list.more": "et {count} autres",
  "share.person.list.failed":
    "Impossible de lire qui peut consulter cette vue.",
  "share.person.list.retry": "Réessayer",
  "share.person.list.none": "Personne pour l’instant.",
};

/** The Share popover's and print view's translator, in the ambient catalog locale. */
export function exportT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

export type ExportCopyKey = keyof typeof en;
