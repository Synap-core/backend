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
  "share.public.policyOff.named": "Public copies are off in {space}.",
  "share.public.policyOff.ask": "{who} can allow them.",
  "share.public.policyOff.askOwner": "Its owner can allow them.",
  "share.public.policyOff.member":
    "Public copies are off in this space. Its owner can allow them.",
  "share.public.allow": "Allow public copies in this space",
  "share.public.allow.desc":
    "Anyone who can edit a document in this space will be able to publish a copy of it, with its title, that anyone with the link can read.",
  "share.public.on":
    "Public copies stay on in {space} until you turn them off here. Copies already published stay readable.",
  "share.public.on.unnamed":
    "Public copies stay on in this space until you turn them off here. Copies already published stay readable.",
  "share.public.turnOff": "Turn them off",
  "share.public.explain.closed": "A copy anyone with the link can read.",
  "share.public.link.notHeld.closed":
    "The link was shown when you published, and can’t be shown again.",
  "share.public.stop.consequence.closed":
    "The link stops working for everyone. Public copies are off in this space, so no new one can be made until they are allowed.",
  "share.public.done.turnedOff": "Public copies turned off in this space",
  "share.public.failed.disallow":
    "Public copies couldn’t be turned off in this space.",
  "share.public.failed.changed":
    "The page just changed, so nothing was published. What you see is up to date now: check it, then publish.",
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
  "share.public.failed.save":
    "The page as it is now couldn’t be saved as a version, so nothing was published. Try again.",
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
  "share.page.explain.own":
    "They open this version of the page and nothing else. Change the page and they keep it until you send the new one.",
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
  "share.page.failed.pageChanged":
    "The page just changed, so nothing was sent. What you see is up to date now: check it, then send it.",
  "share.page.failed.notSaved":
    "The page as it is now couldn’t be saved as a version, so nothing was sent. Try again.",
  "share.page.failed.version":
    "This version of the page can’t be opened, so nothing was sent. Make the page again, then send it.",
  "share.page.failed.ended":
    "Their access has ended, so nothing was sent. Invite them again.",
  "share.page.failed.unsure":
    "No confirmation came back: it may have happened or not. Check the list below, then try again.",
  "share.sends.checking": "Checking what sharing this page sends…",
  "share.sends.unread": "Couldn’t check what sharing this page sends.",
  "share.sends.partOf.look":
    "This page is how something else looks here, so it isn’t sent on its own.",
  "share.sends.version": "Sends version {n} ({when}).",
  "share.sends.release": "Sends release {n} ({when}).",
  "share.sends.release.older": "The changes made since aren’t in it.",
  "share.sends.now":
    "Sends the page as it is now: it is saved as a version first.",
  "share.sends.open": "Open it",
  "share.sends.saving": "Saving a version…",
  "share.sends.inviting": "Sending the invitation…",
  "share.sends.data":
    "A copy also holds data read here when you send it, never more than you can see: {what}.",
  "share.sends.left":
    "Left out of a copy, so the page shows nothing there: {what}.",
  "share.sends.data.records": "records of the kind “{kind}”",
  "share.sends.data.role": "with the role “{role}”",
  "share.sends.data.limit": "{n} at most",
  "share.sends.data.everyRecord": "records of every kind",
  "share.sends.data.record": "single records",
  "share.sends.data.counts": "counts of records",
  "share.sends.data.document": "documents",
  "share.sends.data.view": "views",
  "share.sends.data.kinds": "the kinds of records",
  "share.sends.data.boards": "boards and their stages",
  "share.sends.data.links": "links between records",
  "share.sends.data.work": "work under way and what waits on you",
  "share.sends.data.tools": "automations and tools",
  "share.sends.data.messages": "messages and comments",
  "share.sends.data.figures": "figures about this space",
  "share.sends.data.searches": "searches",
  "share.sends.data.activity": "recent activity",
  "share.sends.data.sources": "connected services",
  "share.sends.data.pictures": "pictures",
  "share.sends.data.people": "who is looking at it",
  "share.sends.data.op": "what it reads as “{op}”",
  "share.sends.limit.code":
    "This page needs code from {hosts}, which never loads here, so it doesn’t run in a copy.",
  "share.sends.limit.assets":
    "Pictures, fonts or styles from {hosts} don’t show in a copy.",
  "share.sends.limit.reads":
    "This page asks for data without saying which, so a copy shows none.",
  "share.sends.limit.acts":
    "What changes or opens something here does nothing in a copy.",
  "share.sends.limit.ids":
    "The internal ids written in this page are blanked out in a copy, so a button that uses one may not work.",
  "share.person.title": "Share with a person",
  "share.person.email": "Email address",
  "share.person.invite": "Invite",
  "share.person.invalid": "Enter an email address like name@example.com.",
  "share.person.copyLink.copy": "Copy invite link",
  "share.person.copyLink.copied": "Invite link copied",
  "share.person.proposed": "The invitation to {email} is waiting for approval.",
  "share.person.refused.policy":
    "This space doesn’t allow sharing with people outside it.",
  "share.person.list.invited": "Invited",
  "share.person.list.none": "No one yet.",
  "share.view.explain":
    "Someone on your team here sees the live view. Anyone else gets a copy as it is now.",
  "share.view.notAllowed":
    "Only the view’s owner, or an owner or admin of its space, can share it with a person.",
  "share.view.listUnread": "Couldn’t check who has a copy of this view.",
  "share.view.loading": "Checking who has a copy of this view…",
  "share.view.checking": "Checking what {email} would see…",
  "share.view.unread": "Couldn’t check what {email} would see.",
  "share.view.self": "That’s your own address.",
  "share.view.copy":
    "{email} is not on your team here: they get a copy as it is now.",
  "share.view.copy.here":
    "{email} is on your team here, but this view is in no space, so only you can open it live. They get a copy as it is now.",
  "share.view.copy.again": "It replaces the copy they have.",
  "share.view.copy.rows": "Rows: {rows}.",
  "share.view.copy.rows.more": "Rows: the first {rows}. The view has more.",
  "share.view.copy.columns": "Columns: {columns}.",
  "share.view.copy.leftOut":
    "Not copied, because they point to other records or are private: {columns}.",
  "share.view.copy.send": "Send a copy",
  "share.view.none.type":
    "{email} is not on your team here, and only a table or a list can be sent as a copy for now.",
  "share.view.none.type.here":
    "{email} is on your team here, but this view is in no space, so only you can open it. Only a table or a list can be sent as a copy for now.",
  "share.view.none.policy":
    "This space doesn’t allow sharing its views with people outside it.",
  "share.view.none.filter":
    "One of this view’s filters can’t be read, so a copy could show more than you mean. Fix the filter first.",
  "share.view.none.nothing": "Nothing this view shows can be copied.",
  "share.view.live": "{email} is on your team here: they see the live view.",
  "share.view.live.all": "They see all the rows you see ({of}).",
  "share.view.live.some": "They see {seen} of the {of} rows you see.",
  "share.view.live.some.more":
    "They see {seen} of the first {of} rows you see.",
  "share.view.live.zero":
    "They can open it, but they see none of the rows you see.",
  "share.view.live.send":
    "They aren’t notified: copy the link above and send it to them.",
  "share.view.blocked":
    "{email} is on your team here but can’t open this view: it is in {space}, and they aren’t.",
  "share.view.blocked.add": "Add to {space} as Viewer",
  "share.view.blocked.reach":
    "Adding them gives them the Viewer role in {space}: they can read everything in it, not only this view.",
  "share.view.blocked.ask": "Ask {admins} to add them to {space}.",
  "share.view.blocked.askAny": "Ask an owner or admin of {space} to add them.",
  "share.view.blocked.orCopy": "Or send only a copy of this view as it is now.",
  "share.view.added": "{email} is now in {space}, as Viewer.",
  "share.view.added.proposed":
    "Adding {email} to {space} is waiting for approval.",
  "share.view.sent.rows":
    "The copy holds {rows, plural, one {# row} other {# rows}}.",
  "share.view.sent.rows.more": "The copy holds the first {rows} rows.",
  "share.view.joined": "{email} sees the new copy now. They aren’t notified.",
  "share.view.alreadyInvited":
    "{email} hasn’t joined yet. The invitation they already have opens the new copy. No new email was sent.",
  "share.view.failed.changed":
    "This view just changed, so nothing was sent. Check what will be sent, then try again.",
  "share.view.failed.unsure":
    "No confirmation came back: it may have happened or not. Check the list below, then try again.",
  "share.view.failed.often":
    "You have checked many addresses in a short time, so nothing was done. Wait ten minutes, then try again.",
  "share.view.list": "Have a copy",
  "share.view.list.on": "Copy of {date}",
  "share.view.again": "Send it as it is now",
  "share.view.stop.consequence":
    "They can’t open their copy any more, and an unused invitation stops working. A copy already open in their browser can’t be taken back.",
  "share.view.col.title": "Title",
  "share.view.col.created": "Created",
  "share.view.col.updated": "Updated",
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
  "share.public.policyOff.named":
    "Les copies publiques sont désactivées dans {space}.",
  "share.public.policyOff.ask": "{who} peut les autoriser.",
  "share.public.policyOff.askOwner": "Son propriétaire peut les autoriser.",
  "share.public.policyOff.member":
    "Les copies publiques sont désactivées dans cet espace. Son propriétaire peut les autoriser.",
  "share.public.allow": "Autoriser les copies publiques dans cet espace",
  "share.public.allow.desc":
    "Toute personne qui peut modifier un document de cet espace pourra en publier une copie, avec son titre, que toute personne ayant le lien peut lire.",
  "share.public.on":
    "Les copies publiques restent activées dans {space} jusqu’à ce que vous les désactiviez ici. Les copies déjà publiées restent lisibles.",
  "share.public.on.unnamed":
    "Les copies publiques restent activées dans cet espace jusqu’à ce que vous les désactiviez ici. Les copies déjà publiées restent lisibles.",
  "share.public.turnOff": "Les désactiver",
  "share.public.explain.closed":
    "Une copie que toute personne ayant le lien peut lire.",
  "share.public.link.notHeld.closed":
    "Le lien a été affiché lors de la publication et ne peut plus l’être.",
  "share.public.stop.consequence.closed":
    "Le lien ne fonctionnera plus pour personne. Les copies publiques sont désactivées dans cet espace : aucune autre ne pourra être faite tant qu’elles ne sont pas autorisées.",
  "share.public.done.turnedOff": "Copies publiques désactivées dans cet espace",
  "share.public.failed.disallow":
    "Les copies publiques n’ont pas pu être désactivées dans cet espace.",
  "share.public.failed.changed":
    "La page vient de changer : rien n’a été publié. Ce que vous voyez est à jour, vérifiez puis publiez.",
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
  "share.public.failed.save":
    "La page dans son état actuel n’a pas pu être enregistrée comme version : rien n’a été publié. Réessayez.",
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
  "share.page.explain.own":
    "Elle ouvre cette version de la page et rien d’autre. Si vous modifiez la page, elle garde cette version jusqu’à ce que vous lui envoyiez la nouvelle.",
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
  "share.page.failed.pageChanged":
    "La page vient de changer : rien n’a été envoyé. Ce que vous voyez est à jour, vérifiez puis envoyez.",
  "share.page.failed.notSaved":
    "La page dans son état actuel n’a pas pu être enregistrée comme version : rien n’a été envoyé. Réessayez.",
  "share.page.failed.version":
    "Cette version de la page ne peut pas être ouverte : rien n’a été envoyé. Créez la page à nouveau, puis envoyez-la.",
  "share.page.failed.ended":
    "Son accès est terminé : rien n’a été envoyé. Invitez à nouveau cette personne.",
  "share.page.failed.unsure":
    "Aucune confirmation reçue : cela a peut-être eu lieu, ou non. Regardez la liste ci-dessous, puis réessayez.",
  "share.sends.checking": "Vérification de ce que le partage envoie…",
  "share.sends.unread":
    "Impossible de vérifier ce que le partage de cette page envoie.",
  "share.sends.partOf.look":
    "Cette page est l’apparence d’un autre élément ici : elle ne s’envoie pas seule.",
  "share.sends.version": "Envoie la version {n} ({when}).",
  "share.sends.release": "Envoie la version publiée {n} ({when}).",
  "share.sends.release.older": "Les changements faits depuis n’y sont pas.",
  "share.sends.now":
    "Envoie la page dans son état actuel : elle est d’abord enregistrée comme version.",
  "share.sends.open": "L’ouvrir",
  "share.sends.saving": "Enregistrement d’une version…",
  "share.sends.inviting": "Envoi de l’invitation…",
  "share.sends.data":
    "Une copie contient aussi des données lues ici au moment de l’envoi, jamais plus que ce que vous pouvez voir : {what}.",
  "share.sends.left":
    "Absent de la copie, la page n’y affiche donc rien : {what}.",
  "share.sends.data.records": "les fiches du type « {kind} »",
  "share.sends.data.role": "avec le rôle « {role} »",
  "share.sends.data.limit": "{n} au plus",
  "share.sends.data.everyRecord": "les fiches de tous les types",
  "share.sends.data.record": "des fiches précises",
  "share.sends.data.counts": "des nombres de fiches",
  "share.sends.data.document": "des documents",
  "share.sends.data.view": "des vues",
  "share.sends.data.kinds": "les types de fiches",
  "share.sends.data.boards": "des tableaux et leurs étapes",
  "share.sends.data.links": "les liens entre les fiches",
  "share.sends.data.work": "le travail en cours et ce qui vous attend",
  "share.sends.data.tools": "les automatisations et les outils",
  "share.sends.data.messages": "des messages et des commentaires",
  "share.sends.data.figures": "des chiffres sur cet espace",
  "share.sends.data.searches": "des recherches",
  "share.sends.data.activity": "l’activité récente",
  "share.sends.data.sources": "des services connectés",
  "share.sends.data.pictures": "des images",
  "share.sends.data.people": "la personne qui la regarde",
  "share.sends.data.op": "ce qu’elle lit sous le nom « {op} »",
  "share.sends.limit.code":
    "Cette page a besoin de code venant de {hosts}, qui n’est jamais chargé ici : elle ne fonctionne donc pas dans une copie.",
  "share.sends.limit.assets":
    "Les images, polices ou styles venant de {hosts} n’apparaissent pas dans une copie.",
  "share.sends.limit.reads":
    "Cette page demande des données sans dire lesquelles : une copie n’en montre aucune.",
  "share.sends.limit.acts":
    "Ce qui modifie ou ouvre quelque chose ici ne fait rien dans une copie.",
  "share.sends.limit.ids":
    "Les identifiants internes écrits dans cette page sont masqués dans une copie : un bouton qui en utilise un peut ne pas marcher.",
  "share.person.title": "Partager avec une personne",
  "share.person.email": "Adresse e-mail",
  "share.person.invite": "Inviter",
  "share.person.invalid": "Saisissez une adresse e-mail comme nom@exemple.fr.",
  "share.person.copyLink.copy": "Copier le lien d’invitation",
  "share.person.copyLink.copied": "Lien d’invitation copié",
  "share.person.proposed": "L’invitation à {email} attend d’être approuvée.",
  "share.person.refused.policy":
    "Cet espace n’autorise pas le partage avec des personnes extérieures.",
  "share.person.list.invited": "Invitée",
  "share.person.list.none": "Personne pour l’instant.",
  "share.view.explain":
    "Une personne de votre équipe ici voit la vue en direct. Toute autre personne reçoit une copie dans son état actuel.",
  "share.view.notAllowed":
    "Seul le propriétaire de la vue, ou un propriétaire ou administrateur de son espace, peut la partager avec une personne.",
  "share.view.listUnread":
    "Impossible de vérifier qui a une copie de cette vue.",
  "share.view.loading":
    "Vérification des personnes qui ont une copie de cette vue…",
  "share.view.checking": "Vérification de ce que {email} verrait…",
  "share.view.unread": "Impossible de vérifier ce que {email} verrait.",
  "share.view.self": "C’est votre propre adresse.",
  "share.view.copy":
    "{email} ne fait pas partie de votre équipe ici : cette personne reçoit une copie de la vue dans son état actuel.",
  "share.view.copy.here":
    "{email} fait partie de votre équipe ici, mais cette vue n’est dans aucun espace : vous seul pouvez l’ouvrir en direct. Cette personne reçoit une copie dans son état actuel.",
  "share.view.copy.again": "Elle remplace la copie déjà reçue.",
  "share.view.copy.rows": "Lignes : {rows}.",
  "share.view.copy.rows.more":
    "Lignes : les {rows} premières. La vue en contient d’autres.",
  "share.view.copy.columns": "Colonnes : {columns}.",
  "share.view.copy.leftOut":
    "Non copiées, car elles renvoient à d’autres fiches ou sont privées : {columns}.",
  "share.view.copy.send": "Envoyer une copie",
  "share.view.none.type":
    "{email} ne fait pas partie de votre équipe ici, et seul un tableau ou une liste peut être envoyé en copie pour l’instant.",
  "share.view.none.type.here":
    "{email} fait partie de votre équipe ici, mais cette vue n’est dans aucun espace : vous seul pouvez l’ouvrir. Seul un tableau ou une liste peut être envoyé en copie pour l’instant.",
  "share.view.none.policy":
    "Cet espace n’autorise pas le partage de ses vues avec des personnes extérieures.",
  "share.view.none.filter":
    "Un des filtres de cette vue est illisible : une copie pourrait montrer plus que prévu. Corrigez d’abord le filtre.",
  "share.view.none.nothing":
    "Rien de ce que montre cette vue ne peut être copié.",
  "share.view.live":
    "{email} fait partie de votre équipe ici : cette personne voit la vue en direct.",
  "share.view.live.all": "Elle voit toutes les lignes que vous voyez ({of}).",
  "share.view.live.some":
    "Lignes visibles pour cette personne : {seen} sur les {of} que vous voyez.",
  "share.view.live.some.more":
    "Lignes visibles pour cette personne : {seen} sur les {of} premières que vous voyez.",
  "share.view.live.zero":
    "Cette personne peut l’ouvrir, mais ne voit aucune des lignes que vous voyez.",
  "share.view.live.send":
    "Aucune notification n’est envoyée : copiez le lien ci-dessus et envoyez-le-lui.",
  "share.view.blocked":
    "{email} fait partie de votre équipe ici mais ne peut pas ouvrir cette vue : elle est dans {space}, dont cette personne n’est pas membre.",
  "share.view.blocked.add": "Ajouter à {space} comme Lecteur",
  "share.view.blocked.reach":
    "L’ajouter lui donne le rôle Lecteur dans {space} : cette personne peut lire tout ce qui s’y trouve, pas seulement cette vue.",
  "share.view.blocked.ask": "Demandez à {admins} de l’ajouter à {space}.",
  "share.view.blocked.askAny":
    "Demandez à un propriétaire ou administrateur de {space} de l’ajouter.",
  "share.view.blocked.orCopy":
    "Ou envoyez seulement une copie de cette vue dans son état actuel.",
  "share.view.added":
    "{email} fait maintenant partie de {space}, comme Lecteur.",
  "share.view.added.proposed":
    "L’ajout de {email} à {space} attend d’être approuvé.",
  "share.view.sent.rows":
    "La copie contient {rows, plural, one {# ligne} other {# lignes}}.",
  "share.view.sent.rows.more": "La copie contient les {rows} premières lignes.",
  "share.view.joined":
    "{email} voit maintenant la nouvelle copie. Aucune notification n’est envoyée.",
  "share.view.alreadyInvited":
    "{email} n’a pas encore accepté. L’invitation déjà reçue ouvre la nouvelle copie. Aucun nouvel e-mail n’a été envoyé.",
  "share.view.failed.changed":
    "Cette vue vient de changer : rien n’a été envoyé. Vérifiez ce qui sera envoyé, puis réessayez.",
  "share.view.failed.unsure":
    "Aucune confirmation reçue : cela a peut-être eu lieu, ou non. Regardez la liste ci-dessous, puis réessayez.",
  "share.view.failed.often":
    "Vous avez vérifié beaucoup d’adresses en peu de temps : rien n’a été fait. Attendez dix minutes, puis réessayez.",
  "share.view.list": "Ont une copie",
  "share.view.list.on": "Copie du {date}",
  "share.view.again": "Envoyer l’état actuel",
  "share.view.stop.consequence":
    "Cette personne ne pourra plus ouvrir sa copie, et une invitation non utilisée ne fonctionnera plus. Une copie déjà ouverte dans son navigateur ne peut pas être reprise.",
  "share.view.col.title": "Titre",
  "share.view.col.created": "Création",
  "share.view.col.updated": "Modification",
};

/** The Share popover's and print view's translator, in the ambient catalog locale. */
export function exportT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

export type ExportCopyKey = keyof typeof en;
