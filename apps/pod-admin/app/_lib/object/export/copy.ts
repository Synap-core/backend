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
  "share.back": "Back",
  "share.copy": "Copy",
  "share.copied": "Copied",
  "share.open": "Open",
  "share.team": "Copy link for your team",
  "share.pdf": "Download as PDF",
  "share.pdf.scripts": "Made before anything in the page runs",
  "share.pdf.release": "Made from its release, not from the changes made since",
  "share.now": "Shared now",
  "share.now.checking": "Checking who has this page…",
  "share.now.link": "a public link",
  "share.now.people": "{n, plural, one {1 person} other {{n} people}}",
  "share.now.both": "{link} and {people}",
  "share.now.name": "{label}. Shared with {who}",
  "share.now.tip": "Shared with {who}",
  "share.now.tip.none": "Share this page",
  "share.invite": "Invite someone",
  "share.invite.else": "Invite someone else",
  "share.invite.explain": "They get an email and see this page only.",
  "share.invite.until": "Access ends on",
  "share.invite.until.add": "Add an end date",
  "share.invite.send": "Send invitation",
  "share.link.shows": "Anyone with the link",
  "share.link.shows.old": "Shows an older version",
  "share.link.shows.nothing": "Shows nothing for now",
  "share.link.unread": "Couldn’t check whether this page has a public link.",
  "share.link.explain":
    "Anyone with the link can see this page, without an account.",
  "share.link.create": "Create link",
  "share.link.turnsOn":
    "Public links are off in {space}. This turns them on for everyone in that space.",
  "share.link.turnsOn.unnamed":
    "Public links are off in this space. This turns them on for everyone in it.",
  "share.link.updateTurnsOn":
    "Public links are off in {space}. Updating turns them on for everyone in that space.",
  "share.link.updateTurnsOn.unnamed":
    "Public links are off in this space. Updating turns them on for everyone in it.",
  "share.link.turnOnCreate": "Turn on and create link",
  "share.link.turnOnUpdate": "Turn on and update",
  "share.link.rule.off": "Turn public links off in {space}",
  "share.link.rule.off.unnamed": "Turn public links off in this space",
  "share.link.rule.on": "Turn public links on in {space}",
  "share.link.rule.on.unnamed": "Turn public links on in this space",
  "share.link.changed": "The page changed since you shared it.",
  "share.link.update": "Update",
  "share.link.updated": "The link now shows the newest version.",
  "share.link.open": "Open the public page",
  "share.link.copyByHand":
    "Couldn’t copy the link. Select it above and copy it yourself.",
  "share.link.notKept":
    "This link can’t be shown again. To get a new one, stop sharing and create it again.",
  "share.link.notKept.closed": "This link can’t be shown again.",
  "share.link.stop.title": "Stop the public link?",
  "share.link.stop.consequence":
    "The link stops working for everyone who has it. It can’t be brought back.",
  "share.public.link.checking": "Reading the link…",
  "share.public.link.elsewhere":
    "The link works, but it can’t be shown here. Open Synap in a browser to copy it.",
  "share.public.link.unread": "Couldn’t read the link.",
  "share.public.failed.unsure":
    "No confirmation came back: it may have happened or not. Check where it stands here, then try again.",
  "share.public.failed.unsureOn":
    "No confirmation came back: public links may be on in this space now, or not. Nothing was published. Check where it stands here, then try again.",
  "share.public.failed.on": "Public links are now on in this space.",
  "share.public.failed.afterOn":
    "Public links are now on in this space, but nothing was published. Try again.",
  "share.person.old": "They see the page as it was before your changes.",
  "share.person.sendNew": "Send new",
  "share.person.newest": "Sees the newest version of this page.",
  "share.person.waiting": "Invited. They haven’t opened it yet.",
  "share.person.inviteExpired": "Their invitation expired before they joined.",
  "share.person.inviteAgain": "Invite again",
  "share.person.ended": "Their access has ended.",
  "share.person.until": "Their access ends after {date}.",
  "share.person.copyTheirs": "Copy their link",
  "share.person.linkGone":
    "Their invitation link can’t be shown again. To get a new one, stop sharing and invite them again.",
  "share.person.stop.consequence": "{name} can no longer open this page.",
  "share.link.title": "Link for people who already have access",
  "share.link.audience.document":
    "Anyone who can already open this document can open the link. It gives no one new access.",
  "share.link.audience.page":
    "Anyone who can already open this page can open the link. It gives no one new access.",
  "share.link.copy": "Copy link",
  "share.link.copied": "Link copied",
  "share.link.copyFailed":
    "Couldn’t copy the link. Copy it from your browser’s address bar.",
  "share.public.title": "Public link",
  "share.public.explain":
    "A copy anyone with the link can read; updated when you publish again.",
  "share.public.checking": "Checking whether this can be shared publicly…",
  "share.public.unread": "Couldn’t check whether this can be shared publicly.",
  "share.public.notAllowed":
    "Only people who can edit this document can share it with a public link.",
  "share.public.notText":
    "Only a text document can have a public link for now.",
  "share.public.refused.not_found":
    "This document can’t be found any more. Reload the page to see where it stands.",
  "share.public.refused.no_owner":
    "This document doesn’t belong to an item, so it can’t be shared publicly. Add it to an item first.",
  "share.public.refused.pod_wide":
    "This document isn’t in a space, so no space allows sharing it publicly. Move it into a space first.",
  "share.public.refused.not_allowed":
    "This document can’t be shared publicly from here. Ask its owner to share it.",
  "share.public.policyOff": "Public links are off in this space.",
  "share.public.policyOff.named": "Public links are off in {space}.",
  "share.public.policyOff.ask": "{who} can allow them.",
  "share.public.policyOff.askOwner": "Its owner can allow them.",
  "share.public.policyOff.member":
    "Public links are off in this space. Its owner can allow them.",
  "share.public.allow": "Allow public links in this space",
  "share.public.allow.desc":
    "Anyone who can edit a document in this space will be able to create a public link to a copy of it, with its title.",
  "share.public.on":
    "Public links stay on in {space} until you turn them off here. Those already created keep working.",
  "share.public.on.unnamed":
    "Public links stay on in this space until you turn them off here. Those already created keep working.",
  "share.public.turnOff": "Turn them off",
  "share.public.explain.closed": "A copy anyone with the link can read.",
  "share.public.link.notHeld.closed":
    "The link was shown when it was created, and can’t be shown again.",
  "share.public.stop.consequence.closed":
    "The link stops working for everyone. Public links are off in this space, so no new one can be created until they are allowed.",
  "share.public.done.turnedOff": "Public links turned off in this space",
  "share.public.failed.disallow":
    "Public links couldn’t be turned off in this space.",
  "share.public.failed.changed":
    "The page just changed, so nothing was published. What you see is up to date now: check it, then try again.",
  "share.public.publish": "Create a public link",
  "share.public.published": "Published {date}",
  "share.public.link.copy": "Copy public link",
  "share.public.link.copied": "Public link copied",
  "share.public.link.once":
    "Copy this link now: it is shown only once. If you lose it, stop sharing and create it again.",
  "share.public.link.notHeld":
    "The link was shown when it was created. To get a new one, stop sharing and create it again.",
  "share.public.link.noAddress":
    "No public web address is set up here, so there is no link to give.",
  "share.public.update": "Update the copy",
  "share.public.update.off":
    "Public links are now off in this space: this one keeps working until you stop sharing it, but its copy can’t be updated.",
  "share.public.pagesOff":
    "Public pages are switched off in this space, so the link shows nothing until its owner turns them on.",
  "share.public.stop": "Stop sharing",
  "share.public.stop.question": "Stop sharing the public link?",
  "share.public.stop.consequence":
    "The link stops working for everyone. Creating it again makes a new one.",
  "share.public.stop.confirm": "Stop sharing",
  "share.public.stop.cancel": "Keep sharing",
  "share.public.done.published": "Public link created",
  "share.public.done.updated": "Copy updated",
  "share.public.done.stopped": "Stopped sharing the public link",
  "share.public.done.allowed": "Public links allowed in this space",
  "share.public.done.proposed": "Sent for review",
  "share.public.failed.publish": "That didn’t work, so nothing was published.",
  "share.public.failed.save":
    "The page as it is now couldn’t be saved as a version, so nothing was published. Try again.",
  "share.public.failed.stop": "The public link couldn’t be stopped.",
  "share.public.failed.allow":
    "Public links couldn’t be allowed in this space.",
  "share.public.failed.refresh":
    "Done, but the public link couldn’t be checked again. Close and reopen Share to see where it stands.",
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
  "share.page.link.copyFailed":
    "Couldn’t copy the invite link. Select it below and copy it yourself.",
  "share.page.link.field": "Invite link for {email}",
  "share.page.more": "Sharing with {name}",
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
  "share.sends.release": "Sends release {n} ({when}).",
  "share.sends.release.older": "The changes made since aren’t in it.",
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
  "share.person.invalid": "Enter an email address like name@example.com.",
  "share.person.copyLink.copy": "Copy invite link",
  "share.person.copyLink.copied": "Invite link copied",
  "share.person.proposed": "The invitation to {email} is waiting for approval.",
  "share.person.refused.policy":
    "This space doesn’t allow sharing with people outside it.",
  "share.person.list.invited": "Invited",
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
  "share.back": "Retour",
  "share.copy": "Copier",
  "share.copied": "Copié",
  "share.open": "Ouvrir",
  "share.team": "Copier le lien pour votre équipe",
  "share.pdf": "Télécharger en PDF",
  "share.pdf.scripts": "Créé avant que quoi que ce soit s’exécute dans la page",
  "share.pdf.release":
    "Créé à partir de sa version publiée, sans les changements faits depuis",
  "share.now": "Partagé en ce moment",
  "share.now.checking": "Vérification : qui a cette page ?",
  "share.now.link": "un lien public",
  "share.now.people": "{n, plural, one {1 personne} other {{n} personnes}}",
  "share.now.both": "{link} et {people}",
  "share.now.name": "{label}. Partagé avec {who}",
  "share.now.tip": "Partagé avec {who}",
  "share.now.tip.none": "Partager cette page",
  "share.invite": "Inviter une personne",
  "share.invite.else": "Inviter une autre personne",
  "share.invite.explain":
    "La personne reçoit un e-mail et ne voit que cette page.",
  "share.invite.until": "L’accès se termine le",
  "share.invite.until.add": "Ajouter une date de fin",
  "share.invite.send": "Envoyer l’invitation",
  "share.link.shows": "Toute personne qui a le lien",
  "share.link.shows.old": "Montre une version plus ancienne",
  "share.link.shows.nothing": "Ne montre rien pour l’instant",
  "share.link.unread": "Impossible de vérifier si cette page a un lien public.",
  "share.link.explain":
    "Toute personne qui a le lien peut voir cette page, sans compte.",
  "share.link.create": "Créer le lien",
  "share.link.turnsOn":
    "Les liens publics sont désactivés dans {space}. Ceci les active pour toutes les personnes de cet espace.",
  "share.link.turnsOn.unnamed":
    "Les liens publics sont désactivés dans cet espace. Ceci les active pour toutes les personnes qui y sont.",
  "share.link.updateTurnsOn":
    "Les liens publics sont désactivés dans {space}. Mettre à jour les active pour toutes les personnes de cet espace.",
  "share.link.updateTurnsOn.unnamed":
    "Les liens publics sont désactivés dans cet espace. Mettre à jour les active pour toutes les personnes qui y sont.",
  "share.link.turnOnCreate": "Activer et créer le lien",
  "share.link.turnOnUpdate": "Activer et mettre à jour",
  "share.link.rule.off": "Désactiver les liens publics dans {space}",
  "share.link.rule.off.unnamed": "Désactiver les liens publics dans cet espace",
  "share.link.rule.on": "Activer les liens publics dans {space}",
  "share.link.rule.on.unnamed": "Activer les liens publics dans cet espace",
  "share.link.changed": "La page a changé depuis que vous l’avez partagée.",
  "share.link.update": "Mettre à jour",
  "share.link.updated": "Le lien montre maintenant la dernière version.",
  "share.link.open": "Ouvrir la page publique",
  "share.link.copyByHand":
    "Impossible de copier le lien. Sélectionnez-le ci-dessus et copiez-le vous-même.",
  "share.link.notKept":
    "Ce lien ne peut plus être affiché. Pour en avoir un nouveau, arrêtez le partage et créez-le à nouveau.",
  "share.link.notKept.closed": "Ce lien ne peut plus être affiché.",
  "share.link.stop.title": "Arrêter le lien public ?",
  "share.link.stop.consequence":
    "Le lien ne fonctionnera plus pour personne. Il ne pourra pas être rétabli.",
  "share.public.link.checking": "Lecture du lien…",
  "share.public.link.elsewhere":
    "Le lien fonctionne, mais il ne peut pas être affiché ici. Ouvrez Synap dans un navigateur pour le copier.",
  "share.public.link.unread": "Impossible de lire le lien.",
  "share.public.failed.unsure":
    "Aucune confirmation n’est arrivée : c’est peut-être fait, ou non. Vérifiez ici où cela en est, puis réessayez.",
  "share.public.failed.unsureOn":
    "Aucune confirmation n’est arrivée : les liens publics sont peut-être activés dans cet espace, ou non. Rien n’a été publié. Vérifiez ici où cela en est, puis réessayez.",
  "share.public.failed.on":
    "Les liens publics sont maintenant activés dans cet espace.",
  "share.public.failed.afterOn":
    "Les liens publics sont maintenant activés dans cet espace, mais rien n’a été publié. Réessayez.",
  "share.person.old": "Cette personne voit la page d’avant vos changements.",
  "share.person.sendNew": "Envoyer la nouvelle",
  "share.person.newest": "Voit la dernière version de cette page.",
  "share.person.waiting": "Personne invitée. Elle ne l’a pas encore ouverte.",
  "share.person.inviteExpired":
    "Son invitation a expiré avant d’être acceptée.",
  "share.person.inviteAgain": "Inviter à nouveau",
  "share.person.ended": "Son accès est terminé.",
  "share.person.until": "Son accès se termine après le {date}.",
  "share.person.copyTheirs": "Copier son lien",
  "share.person.linkGone":
    "Son lien d’invitation ne peut plus être affiché. Pour en avoir un nouveau, arrêtez le partage et invitez à nouveau cette personne.",
  "share.person.stop.consequence": "{name} ne pourra plus ouvrir cette page.",
  "share.link.title": "Lien pour les personnes qui ont déjà accès",
  "share.link.audience.document":
    "Les personnes qui peuvent déjà ouvrir ce document peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.audience.page":
    "Les personnes qui peuvent déjà ouvrir cette page peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.copy": "Copier le lien",
  "share.link.copied": "Lien copié",
  "share.link.copyFailed":
    "Impossible de copier le lien. Copiez-le depuis la barre d’adresse de votre navigateur.",
  "share.public.title": "Lien public",
  "share.public.explain":
    "Une copie que toute personne ayant le lien peut lire ; mise à jour quand vous la publiez à nouveau.",
  "share.public.checking":
    "Vérification : ce document peut-il être partagé publiquement ?",
  "share.public.unread":
    "Impossible de vérifier si ce document peut être partagé publiquement.",
  "share.public.notAllowed":
    "Seules les personnes qui peuvent modifier ce document peuvent le partager par un lien public.",
  "share.public.notText":
    "Pour l’instant, seul un document texte peut avoir un lien public.",
  "share.public.refused.not_found":
    "Ce document est introuvable. Rechargez la page pour voir où il en est.",
  "share.public.refused.no_owner":
    "Ce document n’appartient à aucun élément : il ne peut donc pas être partagé publiquement. Ajoutez-le d’abord à un élément.",
  "share.public.refused.pod_wide":
    "Ce document n’est dans aucun espace : aucun espace ne permet donc de le partager publiquement. Déplacez-le d’abord dans un espace.",
  "share.public.refused.not_allowed":
    "Ce document ne peut pas être partagé publiquement d’ici. Demandez à son propriétaire de le partager.",
  "share.public.policyOff":
    "Les liens publics sont désactivés dans cet espace.",
  "share.public.policyOff.named":
    "Les liens publics sont désactivés dans {space}.",
  "share.public.policyOff.ask": "{who} peut les autoriser.",
  "share.public.policyOff.askOwner": "Son propriétaire peut les autoriser.",
  "share.public.policyOff.member":
    "Les liens publics sont désactivés dans cet espace. Son propriétaire peut les autoriser.",
  "share.public.allow": "Autoriser les liens publics dans cet espace",
  "share.public.allow.desc":
    "Toute personne qui peut modifier un document de cet espace pourra créer un lien public vers une copie, avec son titre.",
  "share.public.on":
    "Les liens publics restent activés dans {space} jusqu’à ce que vous les désactiviez ici. Ceux déjà créés continuent de fonctionner.",
  "share.public.on.unnamed":
    "Les liens publics restent activés dans cet espace jusqu’à ce que vous les désactiviez ici. Ceux déjà créés continuent de fonctionner.",
  "share.public.turnOff": "Les désactiver",
  "share.public.explain.closed":
    "Une copie que toute personne ayant le lien peut lire.",
  "share.public.link.notHeld.closed":
    "Le lien a été affiché à sa création et ne peut plus l’être.",
  "share.public.stop.consequence.closed":
    "Le lien ne fonctionnera plus pour personne. Les liens publics sont désactivés dans cet espace : aucun autre ne pourra être créé tant qu’ils ne sont pas autorisés.",
  "share.public.done.turnedOff": "Liens publics désactivés dans cet espace",
  "share.public.failed.disallow":
    "Les liens publics n’ont pas pu être désactivés dans cet espace.",
  "share.public.failed.changed":
    "La page vient de changer : rien n’a été publié. Ce que vous voyez est à jour, vérifiez puis réessayez.",
  "share.public.publish": "Créer un lien public",
  "share.public.published": "Publié le {date}",
  "share.public.link.copy": "Copier le lien public",
  "share.public.link.copied": "Lien public copié",
  "share.public.link.once":
    "Copiez ce lien maintenant : il n’est affiché qu’une fois. Si vous le perdez, arrêtez le partage puis créez-le à nouveau.",
  "share.public.link.notHeld":
    "Le lien a été affiché à sa création. Pour en obtenir un nouveau, arrêtez le partage puis créez-le à nouveau.",
  "share.public.link.noAddress":
    "Aucune adresse web publique n’est configurée ici : il n’y a pas de lien à donner.",
  "share.public.update": "Mettre à jour la copie",
  "share.public.update.off":
    "Les liens publics sont désormais désactivés dans cet espace : celui-ci fonctionne jusqu’à ce que vous arrêtiez de le partager, mais sa copie ne peut plus être mise à jour.",
  "share.public.pagesOff":
    "Les pages publiques sont désactivées dans cet espace : le lien n’affiche rien tant que son propriétaire ne les active pas.",
  "share.public.stop": "Arrêter le partage",
  "share.public.stop.question": "Arrêter de partager le lien public ?",
  "share.public.stop.consequence":
    "Le lien cesse de fonctionner pour tout le monde. Le créer à nouveau en donne un nouveau.",
  "share.public.stop.confirm": "Arrêter le partage",
  "share.public.stop.cancel": "Continuer le partage",
  "share.public.done.published": "Lien public créé",
  "share.public.done.updated": "Copie mise à jour",
  "share.public.done.stopped": "Partage du lien public arrêté",
  "share.public.done.allowed": "Liens publics autorisés dans cet espace",
  "share.public.done.proposed": "Envoyé pour validation",
  "share.public.failed.publish":
    "Cela n’a pas fonctionné : rien n’a été publié.",
  "share.public.failed.save":
    "La page dans son état actuel n’a pas pu être enregistrée comme version : rien n’a été publié. Réessayez.",
  "share.public.failed.stop":
    "Le partage du lien public n’a pas pu être arrêté.",
  "share.public.failed.allow":
    "Les liens publics n’ont pas pu être autorisés dans cet espace.",
  "share.public.failed.refresh":
    "C’est fait, mais le lien public n’a pas pu être vérifié à nouveau. Fermez puis rouvrez Partager pour voir où il en est.",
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
  "share.page.link.copyFailed":
    "Impossible de copier le lien d’invitation. Sélectionnez-le ci-dessous et copiez-le vous-même.",
  "share.page.link.field": "Lien d’invitation de {email}",
  "share.page.more": "Partage avec {name}",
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
  "share.sends.release": "Envoie la version publiée {n} ({when}).",
  "share.sends.release.older": "Les changements faits depuis n’y sont pas.",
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
  "share.person.invalid": "Saisissez une adresse e-mail comme nom@exemple.fr.",
  "share.person.copyLink.copy": "Copier le lien d’invitation",
  "share.person.copyLink.copied": "Lien d’invitation copié",
  "share.person.proposed": "L’invitation à {email} attend d’être approuvée.",
  "share.person.refused.policy":
    "Cet espace n’autorise pas le partage avec des personnes extérieures.",
  "share.person.list.invited": "Invitée",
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
