/**
 * Template updates' words (Marketplace › Updates, the Review page, the
 * package page's installed states), as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. The words of a field's state are not
 * here: they come from the one derivation shared with the CLI and Relay
 * (`packageFieldStateLabel`, `contract.ts`). DRAFT French ("vous"), awaiting
 * the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "tab.updates": "Updates",
  "list.loading": "Loading updates",
  "list.failed": "Couldn’t check your installed packages against the catalog.",
  "list.current":
    "Everything you installed matches the catalog. Checked {when}.",
  "list.currentCount":
    "{n, plural, one {# package already matches the catalog: {names}.} other {# packages already match the catalog: {names}.}}",
  "list.applyNothing":
    "{n, plural, one {Accept # update with nothing to choose} other {Accept # updates with nothing to choose}}",
  "list.applying": "Applying {done} of {n}…",
  "list.applied":
    "{n, plural, one {# update applied.} other {# updates applied.}}",
  "list.appliedSome": "{done} of {n} applied. {failed} could not apply.",
  "list.proposedSome":
    "{n, plural, one {# update went for approval.} other {# updates went for approval.}}",
  "group.choice.meta": "You edited what the catalog changed",
  "group.consent.meta": "The update changes existing records",
  "group.review.meta": "Nothing changes until you say yes",
  "group.elsewhere": "Not yours to accept",
  "group.elsewhere.meta": "Private spaces no pod admin is in",
  "group.approval.meta": "Approve the proposals first, then update",
  "approval.waiting":
    "{n, plural, one {Waiting on # proposal} other {Waiting on # proposals}}",
  "approval.proposal": "Proposal {n}",
  "holds.failed":
    "Couldn’t check whether any update waits on a proposal or on your OK.",
  "group.nothing.meta": "You edited it; the catalog has not changed it",
  "list.others":
    "{n, plural, one {One more item has a new version, and is} other {# more items have a new version, and are}} in private spaces or somebody’s own: not yours to update, so nothing changes there.",
  "group.unreadable": "Can’t check",
  "group.unreadable.meta":
    "The pod could not compare these packages with the catalog: each says why",
  "toName.title": "Which template is this space from?",
  "toName.meta":
    "The pod cannot tell, so it offers no update. Your answer changes nothing in the space",
  "toName.ask": "{name} comes from",
  "toName.failed": "Your answer was not saved.",
  "setup.fold": "Waits for your setup ({n})",
  "setup.needs": "Waits for: {needs}",
  "setup.finish":
    "Once {n, plural, one {it is} other {they are}} there, update here to finish.",
  "setup.mark": "Waits for your setup",
  "setup.readyMark": "Ready to finish",
  "setup.readySummary": "Everything it needed is set up.",
  "setup.summary":
    "Everything is installed except what needs {n, plural, one {this account} other {these accounts}}.",
  "setup.heading": "Finish the setup",
  "setup.rail": "Finishing {name}",
  "setup.done": "Finished",
  "setup.waits": "Waits for:",
  "setup.unchecked":
    "The pod could not check whether {n, plural, one {this is there; if it is} other {these are there; if they are}}, update here to finish:",
  "setup.open": "Set up {name}",
  "setup.there": "What it waited for is there now: update to finish.",
  "stopped.mark": "Not finished",
  "stopped.summary":
    "Updating again finishes it {edits, select, replaced {and keeps your edits, except in what is listed as replaced or as following the template} unread {but may replace some of your edits: a space could not be read, so what it replaces there is not known} other {and keeps your edits}}.",
  "mark.choice": "Your edit and a catalog change",
  "mark.consent": "Changes your records",
  "mark.review": "Ready",
  "mark.owner": "Its owner accepts",
  "mark.nobody": "Nobody can accept it",
  "mark.nothing": "Yours",
  "mark.unreadable": "Can’t check",
  "mark.current": "Up to date",
  "count.both": "{n, plural, one {# to choose} other {# to choose}}",
  "count.updates":
    "{n, plural, one {# field is new in the catalog} other {# fields are new in the catalog}}",
  "count.yours": "{n, plural, one {# stays yours} other {# stay yours}}",
  "count.same": "{n, plural, one {# the same} other {# the same}}",
  "count.data":
    "{n, plural, one {# change to your records} other {# changes to your records}}",
  "row.secondary": "{kind} · {counts}",
  "row.newVersion": "New version in the catalog",
  "review.loading": "Loading the update",
  "review.failed": "Couldn’t read this update from the pod.",
  "review.retry": "Try again",
  "review.gone.title": "No update waits for this package",
  "review.gone.body":
    "It is not installed on this pod, or it already matches the catalog.",
  "review.gone.back": "See all updates",
  "review.conflict":
    "The catalog changed this package again since you opened the page. Nothing was written.",
  "review.conflict.reload": "Reload the update",
  "review.trail": "Updates",
  "review.trail.space": "This space",
  "parts.title": "Parts for the whole pod",
  "parts.meta": "From a private space: every space would use them",
  "parts.choices": "These only change if you tick them.",
  "parts.showAll": "Show all {n}",
  "parts.partly": "Saved. What was not shown yet still waits for you.",
  "parts.yes": "Accept",
  "parts.no": "Leave them out",
  "parts.added": "Added. Every space can use them now.",
  "parts.agreed": "Accepted. They come when the space’s owner says yes too.",
  "parts.leftOut": "Left out. The space keeps the rest of its update.",
  "parts.already": "Another admin answered first: it is done.",
  "parts.alreadyWaits":
    "Your part is already answered; the other part still waits.",
  "parts.changed":
    "These parts changed since you opened the page. Read them again.",
  "parts.unfinished":
    "The rest of this update waits in a space you cannot see.",
  "parts.failed": "It didn’t apply. Nothing was written.",
  "forAdmin.agreed": "A pod admin accepted these: they come with your update.",
  "forAdmin.leftOut":
    "A pod admin left these out. The rest is yours to accept.",
  "yourPart.done": "Your part is done; an admin has theirs.",
  "yourPart.finishing": "Your part is done; the pod is finishing the rest.",
  "bar.skip": "Skip this version",
  "forAdmin.title": "For the pod’s admin",
  "forAdmin.note":
    "Every space would use these, so a pod admin answers for them. The rest of your update does not wait.",
  "review.summary.choose":
    "The catalog changed this {kind}, and it was also edited on your pod. Choose what to keep.",
  "review.summary.consent":
    "This update changes records on your pod. Read what it does, then give your OK.",
  "review.summary.auto":
    "The catalog changed this {kind}; nobody edited what changed. Untick what you do not want.",
  "review.summary.yours":
    "You edited this {kind}; the catalog has not changed what you edited.",
  "review.version": "Version",
  "review.notes": "What this version brings",
  "review.summary.package":
    "The catalog has a new version of this {kind}. Updating adds what it brings {edits, select, replaced {and keeps your edits, except in what is listed as replaced or as following the template} unread {but may replace some of your edits: a space could not be read, so what it replaces there is not known} other {and keeps your edits}}.",
  "review.queue": "{index} of {total}",
  "review.previous": "Previous update",
  "review.next": "Next update",
  "review.sameRest":
    "{n, plural, one {# other field is the same in the catalog and here.} other {# other fields are the same in the catalog and here.}}",
  "lane.base": "Catalog when you installed",
  "lane.desired": "Catalog now",
  "lane.live": "Yours",
  "lane.empty": "Empty",
  "lane.chars": "{n, plural, one {# character} other {# characters}}",
  "tab.catalog": "What the catalog changed",
  "tab.yours": "What you changed",
  "tab.side": "Side by side",
  "tab.result": "Result",
  "tabs.aria": "Read this field as",
  "reading.same": "No difference here.",
  "field.take": "Take the catalog’s",
  "field.take.no":
    "It stays as it is. Synap asks again only when the catalog changes it again.",
  "field.yours": "Stays as you wrote it: the catalog did not change it.",
  "choice.question": "What should {field} be?",
  "choice.recommended": "Recommended",
  "choice.catalog": "Take the catalog’s",
  "choice.combine": "Combine both",
  "choice.mine": "Keep mine",
  "choice.edit": "Edit the result",
  "choice.catalog.hint": "The catalog’s text replaces yours.",
  "choice.catalog.hintOverlap": "Your change is already in it, word for word.",
  "choice.combine.hint": "Both changes, together.",
  "choice.combine.conflict": "Not offered: both changed the same lines.",
  "choice.combine.notText": "Not offered for this kind of field.",
  "choice.combine.sameAsCatalog":
    "Same result as the catalog’s here: your change is in it.",
  "choice.combine.sameAsMine":
    "Same result as yours here: the catalog’s change is in it.",
  "choice.mine.hint": "Stay on your text, without the catalog’s change.",
  "choice.edit.hint": "Start from both, write it yourself.",
  "consequence.catalog":
    "{field} becomes the catalog’s. Synap asks you before the next catalog change reaches it.",
  "consequence.catalogOverlap":
    "{field} becomes the catalog’s. You lose nothing: your change is in it.",
  "consequence.combine":
    "{field} keeps your change and gains the catalog’s. Synap compares the next catalog change with the catalog’s new value.",
  "consequence.mine":
    "Your {field} stays. The catalog’s change does not reach it, and Synap asks again only when the catalog changes it again.",
  "consequence.edit":
    "You write {field}. What you save becomes yours, and Synap compares the next catalog change with the catalog’s new value.",
  "edit.label": "{field}, as it will read",
  "space.title": "What changes in {name}",
  "space.choices": "Tick what you want changed",
  "space.saidNo": "Said no before ({n})",
  "space.unread":
    "What there is to choose here could not be read. Nothing here is taken as a no.",
  "space.reaches": "Also changes it in the other spaces that use it.",
  "space.moves":
    "Items come over one at a time. If one fails, apply again: it finishes the rest.",
  "space.waits": "Steps that now require something (no record is edited)",
  "space.wait":
    "“{state}” ({kind}) now requires “{requirement}”: {n, plural, =0 {no record waits on it} one {# record will wait on it} other {# records will wait on it}}",
  "space.waitAtLeast":
    "“{state}” ({kind}) now requires “{requirement}”: more than {n} records will wait on it",
  "space.waitUnread":
    "“{state}” ({kind}) now requires “{requirement}”: couldn’t count the records that would wait ({why})",
  "space.labels": "Field names updated from the template",
  "space.label": "“{from}” ({kind}) becomes “{to}”",
  "space.labelsKept": "Field names you chose, kept",
  "space.labelKept": "“{from}” ({kind}): the template now says “{to}”",
  "records.title": "Changes to your records",
  "records.meta": "Runs once, when you apply",
  "records.destructive": "An operator step: an update never runs it.",
  "records.affected": "{n, plural, one {# record} other {# records}}",
  "records.note":
    "Nothing is deleted; the old values stay in each record’s history.",
  "preview.title.rekind": "{from} at {status} become {to}",
  "preview.title.renameField": "A field is renamed on {kinds}",
  "preview.title.renameKind": "The kind {from} is renamed {to}",
  "preview.title.translateValues":
    "The values of {field} on {kinds} are translated",
  "preview.scope":
    "{n, plural, one {# {kind} looked at} other {# {kinds} looked at}}",
  "preview.field": "field “{field}”",
  "preview.before": "Before",
  "preview.after": "After",
  "preview.note.sameRecords":
    "Same records: content, links and history are kept.",
  "preview.note.valuesMove": "Every value moves as it is.",
  "preview.note.value": "{from} becomes {to} ({n})",
  "preview.see":
    "{n, plural, one {See the # {kind}} other {See the # {kinds}}}",
  "preview.hide": "Hide the list",
  "preview.more": "and {n} more",
  "preview.kept.title": "Stay as {kinds}",
  "preview.kept.fieldsSet": "{fields} already set",
  "preview.kept.see": "{n, plural, one {See it} other {See the #}}",
  "why.title": "What the catalog changed",
  "why.version": "Installed {from} · catalog now {to}",
  "after.title": "What applying does",
  "after.write":
    "Writes what you chose, as you, through the {kind}’s usual edit door. Recorded in History.",
  "after.baseline":
    "Records the catalog’s version as the new starting point: the update leaves the list, and the next catalog change is compared with it.",
  "after.undo": "Keeps what it replaced: Undo puts it back for 30 days.",
  "after.package.add":
    "Applies this version as you, through the {kind}’s own update: it adds what is new and {edits, select, replaced {keeps what you edited (a playbook or a rule you changed is merged, never overwritten), except in what is listed as replaced or as following the template} unread {merges a playbook or a rule you changed, but may replace other edits: a space could not be read, so what it replaces there is not known} other {keeps what you edited (a playbook or a rule you changed is merged, never overwritten)}}.",
  "after.package.stamp":
    "Records this version once all of it applied: the update leaves the list.",
  "after.package.noUndo":
    "There is no Undo: {edits, select, replaced {what you changed in what is listed as replaced or as following the template is lost} unread {a space could not be read, so what it replaces there is not known} other {nothing you edited is replaced}}.",
  "after.agents":
    "Agents get it the next time they load it; a run already going keeps what it loaded.",
  "bar.update":
    "{changing, plural, one {# field changes} other {# fields change}}",
  "bar.keep":
    "{keeping, plural, one {# field stays yours} other {# fields stay yours}}",
  "bar.nothing": "Nothing is written; this update leaves the list.",
  "bar.owner": "Its owner accepts it, in the space.",
  "bar.nobody":
    "Nobody can accept it: this private space has no owner on this pod.",
  "bar.missing":
    "{n, plural, one {Choose what to keep for {fields} first.} other {Choose what to keep for # fields first: {fields}.}}",
  "bar.keepMine": "Keep mine",
  "bar.withoutRecords":
    "{n, plural, one {Runs without # change to your records} other {Runs without # changes to your records}}",
  "bar.primary": "Update {kind}",
  "bar.notNow": "Not now",
  "bar.stop": "Stop updates",
  "bar.version": "The catalog named no version: reload the update.",
  "bar.applying": "Applying…",
  "bar.package":
    "Applies the catalog’s version; {edits, select, replaced {your edits are kept, except in what is listed as replaced or as following the template} unread {some of your edits may be replaced: a space could not be read, so what it replaces there is not known} other {your edits are kept}}.",
  "bar.ticked":
    "Adds what is new {edits, select, replaced {and keeps your edits, except in what is listed as replaced or as following the template} unread {but may replace some of your edits: a space could not be read, so what it replaces there is not known} other {and keeps your edits}}. Only what you tick is renamed, moved or archived.",
  "bar.records": "Agree to each change to your records first.",
  "stop.title": "Stop updates for {name}?",
  "stop.body":
    "It becomes fully yours: the catalog never changes it again, and it leaves this list. You can install the catalog’s version again later.",
  "stop.confirm": "Stop updates",
  "stop.done": "Updates stopped. {name} is fully yours now.",
  "stop.failed": "Couldn’t stop updates. Nothing changed.",
  "apply.failed": "The update didn’t apply. Nothing was written.",
  "mark.partly": "Your part is done",
  "after.package.partly":
    "The update stays open until a pod admin takes what is listed for them.",
  "receipt.partly": "Your part is updated in {name}.",
  "receipt.partly.detail":
    "{n, plural, one {One change waits} other {# changes wait}} for a pod admin, so the update stays open. Your edits were kept.",
  "receipt.applied": "Updated. {name} follows the catalog’s version {version}.",
  "receipt.open": "The update of {name} stays open.",
  "receipt.unread":
    "Your answer was sent to {name}. Whether the update is finished could not be read.",
  "receipt.changed": "Changed: {fields}. What it replaced is kept for 30 days.",
  "receipt.nothing": "Your choice is recorded; nothing on the pod changed.",
  "receipt.package":
    "What the new version brings was added; {edits, select, replaced {your edits were kept, except in what was listed as replaced or as following the template} unread {some of your edits may have been replaced: a space could not be read before it} other {your edits were kept}}.",
  "receipt.proposed":
    "Sent for approval. It applies once someone with access approves it.",
  "receipt.newChoices": "See the choices left",
  "receipt.openRequest": "Open the request",
  "receipt.next": "Next update",
  "receipt.all": "Back to updates",
  "receipt.space": "Open the space",
  "receipt.undo": "Undo update",
  "receipt.undoing": "Undoing…",
  "receipt.undone": "Undone. {name} is back to what it was.",
  "receipt.undoFailed": "Couldn’t undo the update. Nothing changed.",
  "receipt.undoChanged":
    "Couldn’t undo: a field it changed was edited again since. Nothing changed.",
  "receipt.undoExpired": "Couldn’t undo: the 30 days to undo it are over.",
  "installed.update": "Review update",
  "installed.compare": "Compare with the catalog",
  "installed.stop": "Stop updates for this {kind}",
  "installed.stop.hint":
    "It becomes fully yours; the catalog never changes it again",
  "installed.lastYes": "Last update: {name} said yes, {when}.",
  "installed.lastUndone":
    "Last update: {name} said yes, {when}. It was undone since.",
  "installed.title": "Your installed copy",
  "installed.failed": "Couldn’t compare your installed copy with the catalog.",
  "installed.current": "Matches the catalog.",
  "installed.promise":
    "When the catalog changes it, the change waits for your yes in Updates.",
  "actions.title": "Its actions",
  "actions.added": "{n, plural, one {Adds # action} other {Adds # actions}}",
  "actions.changed":
    "{n, plural, one {Changes # action} other {Changes # actions}}",
  "actions.removed":
    "{n, plural, one {Removes # action} other {Removes # actions}}",
  "actions.none": "Its actions stay as they are.",
  "actions.unread": "Couldn’t compare its actions with the catalog: {reason}",
  "actions.breaking":
    "{n, plural, one {# change can break something you use} other {# changes can break something you use}}",
  "actions.removedUse": "{action} is removed. Used by:",
  "actions.argumentsUse": "{action} takes new arguments. Used by:",
  "actions.breakingNote":
    "Check these after the update. A removed action stays on your pod, but the catalog no longer maintains it.",
  "actions.seeThem": "See them",
} as const;

export const fr: Catalog<typeof en> = {
  "tab.updates": "Mises à jour",
  "list.loading": "Chargement des mises à jour",
  "list.failed":
    "Impossible de comparer vos paquets installés avec le catalogue.",
  "list.current":
    "Tout ce que vous avez installé correspond au catalogue. Vérifié {when}.",
  "list.currentCount":
    "{n, plural, one {# paquet correspond déjà au catalogue : {names}.} other {# paquets correspondent déjà au catalogue : {names}.}}",
  "list.applyNothing":
    "{n, plural, one {Accepter # mise à jour sans choix à faire} other {Accepter # mises à jour sans choix à faire}}",
  "list.applying": "Application {done} sur {n}…",
  "list.applied":
    "{n, plural, one {# mise à jour appliquée.} other {# mises à jour appliquées.}}",
  "list.appliedSome":
    "{done} sur {n} appliquées. {failed} n’ont pas pu s’appliquer.",
  "list.proposedSome":
    "{n, plural, one {# mise à jour envoyée pour approbation.} other {# mises à jour envoyées pour approbation.}}",
  "group.choice.meta": "Vous avez modifié ce que le catalogue a changé",
  "group.consent.meta": "La mise à jour modifie des fiches existantes",
  "group.review.meta": "Rien ne change sans votre accord",
  "group.elsewhere": "Pas à vous d’accepter",
  "group.elsewhere.meta":
    "Des espaces privés dont aucun administrateur du pod n’est membre",
  "group.approval.meta":
    "Approuvez d’abord les propositions, puis mettez à jour",
  "approval.waiting":
    "{n, plural, one {En attente de # proposition} other {En attente de # propositions}}",
  "approval.proposal": "Proposition {n}",
  "holds.failed":
    "Impossible de vérifier si une mise à jour attend une proposition ou votre accord.",
  "group.nothing.meta": "Vous l’avez modifié ; le catalogue ne l’a pas changé",
  "list.others":
    "{n, plural, one {Un autre élément a une nouvelle version, mais il est} other {# autres éléments ont une nouvelle version, mais ils sont}} dans des espaces privés ou à quelqu’un d’autre : ce n’est pas à vous de les mettre à jour, rien n’y change.",
  "group.unreadable": "Vérification impossible",
  "group.unreadable.meta":
    "Le pod n’a pas pu comparer ces paquets au catalogue : chacun dit pourquoi",
  "mark.choice": "Votre modification et celle du catalogue",
  "mark.consent": "Modifie vos fiches",
  "mark.review": "Prête",
  "mark.owner": "À son propriétaire",
  "mark.nobody": "Personne ne peut l’accepter",
  "mark.nothing": "À vous",
  "toName.title": "De quel modèle vient cet espace ?",
  "toName.meta":
    "Le pod ne peut pas le savoir, il ne propose donc aucune mise à jour. Votre réponse ne change rien dans l’espace",
  "toName.ask": "{name} vient de",
  "toName.failed": "Votre réponse n’a pas été enregistrée.",
  "setup.fold": "En attente de votre configuration ({n})",
  "setup.needs": "En attente de : {needs}",
  "setup.finish":
    "Une fois {n, plural, one {qu’il est là} other {qu’ils sont là}}, mettez à jour ici pour terminer.",
  "setup.mark": "En attente de votre configuration",
  "setup.readyMark": "Prêt à terminer",
  "setup.readySummary": "Tout ce qu’il lui fallait est configuré.",
  "setup.summary":
    "Tout est installé, sauf ce qui a besoin de {n, plural, one {ce compte} other {ces comptes}}.",
  "setup.heading": "Terminer la configuration",
  "setup.rail": "Terminer {name}",
  "setup.done": "Terminé",
  "setup.waits": "En attente de :",
  "setup.unchecked":
    "Le pod n’a pas pu vérifier {n, plural, one {s’il est déjà là} other {s’ils sont déjà là}} ; si oui, mettez à jour ici pour terminer :",
  "setup.open": "Configurer {name}",
  "setup.there": "Ce qu’il attendait est là : mettez à jour pour terminer.",
  "stopped.mark": "Pas terminé",
  "stopped.summary":
    "Une nouvelle mise à jour le termine {edits, select, replaced {et garde vos modifications, sauf dans ce qui est indiqué comme remplacé ou comme suivant le modèle} unread {mais peut remplacer certaines de vos modifications : un espace n’a pas pu être lu, on ne sait donc pas ce qu’elle y remplace} other {et garde vos modifications}}.",
  "mark.unreadable": "Vérification impossible",
  "mark.current": "À jour",
  "count.both": "{n, plural, one {# à choisir} other {# à choisir}}",
  "count.updates":
    "{n, plural, one {# champ est nouveau au catalogue} other {# champs sont nouveaux au catalogue}}",
  "count.yours": "{n, plural, one {# reste à vous} other {# restent à vous}}",
  "count.same": "{n, plural, one {# identique} other {# identiques}}",
  "count.data":
    "{n, plural, one {# changement sur vos fiches} other {# changements sur vos fiches}}",
  "row.secondary": "{kind} · {counts}",
  "row.newVersion": "Nouvelle version dans le catalogue",
  "review.loading": "Chargement de la mise à jour",
  "review.failed": "Impossible de lire cette mise à jour sur le pod.",
  "review.retry": "Réessayer",
  "review.gone.title": "Aucune mise à jour n’attend pour ce paquet",
  "review.gone.body":
    "Il n’est pas installé sur ce pod, ou il correspond déjà au catalogue.",
  "review.gone.back": "Voir toutes les mises à jour",
  "review.conflict":
    "Le catalogue a encore changé ce paquet depuis l’ouverture de la page. Rien n’a été écrit.",
  "review.conflict.reload": "Recharger la mise à jour",
  "review.trail": "Mises à jour",
  "review.trail.space": "Cet espace",
  "parts.title": "Des éléments pour tout le pod",
  "parts.meta": "Venus d’un espace privé : tous les espaces s’en serviraient",
  "parts.choices": "Ceux-ci ne changent que si vous les cochez.",
  "parts.showAll": "Tout afficher ({n})",
  "parts.partly":
    "Enregistré. Ce qui n’a pas encore été affiché vous attend toujours.",
  "parts.yes": "Accepter",
  "parts.no": "Ne pas les prendre",
  "parts.added": "Ajoutés. Tous les espaces peuvent s’en servir.",
  "parts.agreed":
    "Acceptés. Ils arrivent quand le propriétaire de l’espace accepte aussi.",
  "parts.leftOut":
    "Laissés de côté. L’espace garde le reste de sa mise à jour.",
  "parts.already": "Un autre administrateur a déjà répondu : c’est fait.",
  "parts.alreadyWaits":
    "Votre part a déjà sa réponse ; l’autre part attend encore.",
  "parts.changed":
    "Ces éléments ont changé depuis l’ouverture de la page. Relisez-les.",
  "parts.unfinished":
    "Le reste de cette mise à jour attend dans un espace que vous ne voyez pas.",
  "parts.failed": "Rien n’a été appliqué ni écrit.",
  "forAdmin.agreed":
    "Un administrateur du pod les a acceptés : ils arrivent avec votre mise à jour.",
  "forAdmin.leftOut":
    "Un administrateur du pod les a laissés de côté. Le reste vous appartient.",
  "yourPart.done": "Votre part est faite ; un administrateur a la sienne.",
  "yourPart.finishing": "Votre part est faite ; le pod termine le reste.",
  "bar.skip": "Passer cette version",
  "forAdmin.title": "Pour l’administrateur du pod",
  "forAdmin.note":
    "Tous les espaces s’en serviraient : un administrateur du pod répond pour eux. Votre mise à jour n’attend pas.",
  "review.summary.choose":
    "Le catalogue a changé cet élément ({kind}), et il a aussi été modifié sur votre pod. Choisissez ce que vous gardez.",
  "review.summary.consent":
    "Cette mise à jour modifie des fiches sur votre pod. Lisez ce qu’elle fait, puis donnez votre accord.",
  "review.summary.auto":
    "Le catalogue a changé cet élément ({kind}) ; personne n’a modifié ce qui a changé. Décochez ce dont vous ne voulez pas.",
  "review.summary.yours":
    "Vous avez modifié cet élément ({kind}) ; le catalogue n’a pas changé ce que vous avez modifié.",
  "review.version": "Version",
  "review.notes": "Ce qu’apporte cette version",
  "review.summary.package":
    "Le catalogue a une nouvelle version de cet élément ({kind}). La mise à jour ajoute ce qu’elle apporte {edits, select, replaced {et garde vos modifications, sauf dans ce qui est indiqué comme remplacé ou comme suivant le modèle} unread {mais peut remplacer certaines de vos modifications : un espace n’a pas pu être lu, on ne sait donc pas ce qu’elle y remplace} other {et garde vos modifications}}.",
  "review.queue": "{index} sur {total}",
  "review.previous": "Mise à jour précédente",
  "review.next": "Mise à jour suivante",
  "review.sameRest":
    "{n, plural, one {# autre champ est identique dans le catalogue et ici.} other {# autres champs sont identiques dans le catalogue et ici.}}",
  "lane.base": "Catalogue à l’installation",
  "lane.desired": "Catalogue actuel",
  "lane.live": "Le vôtre",
  "lane.empty": "Vide",
  "lane.chars": "{n, plural, one {# caractère} other {# caractères}}",
  "tab.catalog": "Ce que le catalogue a changé",
  "tab.yours": "Ce que vous avez changé",
  "tab.side": "Côte à côte",
  "tab.result": "Résultat",
  "tabs.aria": "Lire ce champ comme",
  "reading.same": "Aucune différence ici.",
  "field.take": "Prendre celle du catalogue",
  "field.take.no":
    "Il reste tel quel. Synap ne redemande que si le catalogue le change encore.",
  "field.yours":
    "Reste tel que vous l’avez écrit : le catalogue ne l’a pas changé.",
  "choice.question": "Que doit devenir {field} ?",
  "choice.recommended": "Recommandé",
  "choice.catalog": "Prendre celui du catalogue",
  "choice.combine": "Combiner les deux",
  "choice.mine": "Garder le mien",
  "choice.edit": "Modifier le résultat",
  "choice.catalog.hint": "Le texte du catalogue remplace le vôtre.",
  "choice.catalog.hintOverlap": "Votre modification y est déjà, mot pour mot.",
  "choice.combine.hint": "Les deux modifications, ensemble.",
  "choice.combine.notText": "Non proposé pour ce type de champ.",
  "choice.combine.conflict":
    "Non proposé : les deux ont changé les mêmes lignes.",
  "choice.combine.sameAsCatalog":
    "Même résultat que celui du catalogue ici : votre modification y est.",
  "choice.combine.sameAsMine":
    "Même résultat que le vôtre ici : la modification du catalogue y est.",
  "choice.mine.hint":
    "Rester sur votre texte, sans la modification du catalogue.",
  "choice.edit.hint": "Partir des deux, l’écrire vous-même.",
  "consequence.catalog":
    "{field} prend la valeur du catalogue. Synap vous demande avant d’y appliquer le prochain changement du catalogue.",
  "consequence.catalogOverlap":
    "{field} prend la valeur du catalogue. Vous ne perdez rien : votre modification y est.",
  "consequence.combine":
    "{field} garde votre modification et reçoit celle du catalogue. Synap compare le prochain changement du catalogue avec sa nouvelle valeur.",
  "consequence.mine":
    "Votre version de {field} reste. Le changement du catalogue ne s’y applique pas, et Synap redemande seulement quand le catalogue le change à nouveau.",
  "consequence.edit":
    "Vous écrivez {field}. Ce que vous enregistrez devient le vôtre, et Synap compare le prochain changement du catalogue avec sa nouvelle valeur.",
  "edit.label": "{field}, tel qu’il se lira",
  "space.title": "Ce qui change dans {name}",
  "space.choices": "Cochez ce que vous voulez changer",
  "space.saidNo": "Déjà refusé ({n})",
  "space.unread":
    "Les choix de cet espace n’ont pas pu être lus. Rien ici n’est pris pour un non.",
  "space.reaches": "Le change aussi dans les autres espaces qui s’en servent.",
  "space.moves":
    "Les éléments arrivent un par un. Si l’un échoue, appliquez de nouveau : le reste se termine.",
  "space.waits":
    "Étapes qui exigent désormais quelque chose (aucune fiche n’est modifiée)",
  "space.wait":
    "« {state} » ({kind}) exige désormais « {requirement} » : {n, plural, =0 {aucune fiche n’attend} one {# fiche attendra} other {# fiches attendront}}",
  "space.waitAtLeast":
    "« {state} » ({kind}) exige désormais « {requirement} » : plus de {n} fiches attendront",
  "space.waitUnread":
    "« {state} » ({kind}) exige désormais « {requirement} » : impossible de compter les fiches qui attendraient ({why})",
  "space.labels": "Noms de champs mis à jour depuis le modèle",
  "space.label": "« {from} » ({kind}) devient « {to} »",
  "space.labelsKept": "Noms de champs choisis par vous, conservés",
  "space.labelKept": "« {from} » ({kind}) : le modèle dit désormais « {to} »",
  "records.title": "Changements sur vos fiches",
  "records.meta": "S’exécute une fois, quand vous appliquez",
  "records.destructive":
    "Une étape d’opérateur : une mise à jour ne l’exécute jamais.",
  "records.affected": "{n, plural, one {# fiche} other {# fiches}}",
  "records.note":
    "Rien n’est supprimé ; les anciennes valeurs restent dans l’historique de chaque fiche.",
  "preview.title.rekind": "{from} à {status} deviennent {to}",
  "preview.title.renameField": "Un champ change de nom sur {kinds}",
  "preview.title.renameKind": "Le type {from} s’appelle désormais {to}",
  "preview.title.translateValues":
    "Les valeurs de {field} sur {kinds} sont traduites",
  "preview.scope":
    "{n, plural, one {# fiche examinée} other {# fiches examinées}}",
  "preview.field": "champ « {field} »",
  "preview.before": "Avant",
  "preview.after": "Après",
  "preview.note.sameRecords":
    "Mêmes fiches : contenu, liens et historique sont conservés.",
  "preview.note.valuesMove": "Chaque valeur est déplacée telle quelle.",
  "preview.note.value": "{from} devient {to} ({n})",
  "preview.see": "{n, plural, one {Voir la fiche} other {Voir les # fiches}}",
  "preview.hide": "Masquer la liste",
  "preview.more": "et {n} de plus",
  "preview.kept.title": "Restent des {kinds}",
  "preview.kept.fieldsSet": "Déjà renseigné : {fields}",
  "preview.kept.see": "{n, plural, one {La voir} other {Voir les #}}",
  "why.title": "Ce que le catalogue a changé",
  "why.version": "Installé {from} · catalogue actuel {to}",
  "after.title": "Ce que fait l’application",
  "after.write":
    "Écrit ce que vous avez choisi, en votre nom, par la porte de modification habituelle ({kind}). Enregistré dans l’historique.",
  "after.baseline":
    "Enregistre la version du catalogue comme nouveau point de départ : la mise à jour quitte la liste, et le prochain changement du catalogue est comparé à elle.",
  "after.undo":
    "Garde ce qu’elle remplace : Annuler le remet en place pendant 30 jours.",
  "after.package.add":
    "Applique cette version en votre nom, par la mise à jour propre à l’élément ({kind}) : elle ajoute ce qui est nouveau et {edits, select, replaced {garde ce que vous avez modifié (un playbook ou une règle que vous avez changé est fusionné, jamais écrasé), sauf dans ce qui est indiqué comme remplacé ou comme suivant le modèle} unread {fusionne un playbook ou une règle que vous avez changé, mais peut remplacer d’autres modifications : un espace n’a pas pu être lu, on ne sait donc pas ce qu’elle y remplace} other {garde ce que vous avez modifié (un playbook ou une règle que vous avez changé est fusionné, jamais écrasé)}}.",
  "after.package.stamp":
    "Enregistre cette version une fois tout appliqué : la mise à jour quitte la liste.",
  "after.package.noUndo":
    "Pas d’annulation : {edits, select, replaced {ce que vous avez changé dans ce qui est indiqué comme remplacé ou comme suivant le modèle est perdu} unread {un espace n’a pas pu être lu, on ne sait donc pas ce qui y est remplacé} other {rien de ce que vous avez modifié n’est remplacé}}.",
  "after.agents":
    "Les agents la reçoivent au prochain chargement ; une exécution en cours garde ce qu’elle a chargé.",
  "bar.update":
    "{changing, plural, one {# champ change} other {# champs changent}}",
  "bar.keep":
    "{keeping, plural, one {# champ reste à vous} other {# champs restent à vous}}",
  "bar.nothing": "Rien n’est écrit ; cette mise à jour quitte la liste.",
  "bar.owner": "Son propriétaire l’accepte, dans l’espace.",
  "bar.nobody":
    "Personne ne peut l’accepter : cet espace privé n’a plus de propriétaire sur ce pod.",
  "bar.missing":
    "{n, plural, one {Choisissez d’abord ce que vous gardez pour {fields}.} other {Choisissez d’abord ce que vous gardez pour # champs : {fields}.}}",
  "bar.keepMine": "Garder le mien",
  "bar.withoutRecords":
    "{n, plural, one {S’exécute sans # changement sur vos fiches} other {S’exécute sans # changements sur vos fiches}}",
  "bar.primary": "Mettre à jour : {kind}",
  "bar.notNow": "Pas maintenant",
  "bar.stop": "Arrêter les mises à jour",
  "bar.version":
    "Le catalogue n’a pas donné de version : rechargez la mise à jour.",
  "bar.applying": "Application…",
  "bar.package":
    "Applique la version du catalogue ; {edits, select, replaced {vos modifications sont gardées, sauf dans ce qui est indiqué comme remplacé ou comme suivant le modèle} unread {certaines de vos modifications peuvent être remplacées : un espace n’a pas pu être lu, on ne sait donc pas ce qu’elle y remplace} other {vos modifications sont gardées}}.",
  "bar.ticked":
    "Ajoute ce qui est nouveau {edits, select, replaced {et garde vos modifications, sauf dans ce qui est indiqué comme remplacé ou comme suivant le modèle} unread {mais peut remplacer certaines de vos modifications : un espace n’a pas pu être lu, on ne sait donc pas ce qu’elle y remplace} other {et garde vos modifications}}. Seul ce que vous cochez est renommé, déplacé ou archivé.",
  "bar.records":
    "Donnez d’abord votre accord à chaque changement sur vos fiches.",
  "stop.title": "Arrêter les mises à jour de {name} ?",
  "stop.body":
    "Il devient entièrement le vôtre : le catalogue ne le change plus jamais, et il quitte cette liste. Vous pourrez réinstaller la version du catalogue plus tard.",
  "stop.confirm": "Arrêter les mises à jour",
  "stop.done": "Mises à jour arrêtées. {name} est entièrement à vous.",
  "stop.failed": "Impossible d’arrêter les mises à jour. Rien n’a changé.",
  "apply.failed": "La mise à jour ne s’est pas appliquée. Rien n’a été écrit.",
  "mark.partly": "Votre part est faite",
  "after.package.partly":
    "La mise à jour reste ouverte jusqu’à ce qu’un administrateur du pod prenne ce qui lui revient.",
  "receipt.partly": "Votre part est à jour dans {name}.",
  "receipt.partly.detail":
    "{n, plural, one {Un changement attend} other {# changements attendent}} un administrateur du pod : la mise à jour reste donc ouverte. Vos modifications sont conservées.",
  "receipt.applied":
    "Mis à jour. {name} suit la version {version} du catalogue.",
  "receipt.open": "La mise à jour de {name} reste ouverte.",
  "receipt.unread":
    "Votre réponse a été envoyée à {name}. Impossible de lire si la mise à jour est terminée.",
  "receipt.changed":
    "Modifié : {fields}. Ce qui a été remplacé est gardé 30 jours.",
  "receipt.nothing": "Votre choix est enregistré ; rien n’a changé sur le pod.",
  "receipt.package":
    "Ce qu’apporte la nouvelle version a été ajouté ; {edits, select, replaced {vos modifications sont gardées, sauf dans ce qui était indiqué comme remplacé ou comme suivant le modèle} unread {certaines de vos modifications ont pu être remplacées : un espace n’avait pas pu être lu} other {vos modifications sont gardées}}.",
  "receipt.proposed":
    "Envoyée pour approbation. Elle s’applique dès qu’une personne autorisée l’approuve.",
  "receipt.newChoices": "Voir les choix restants",
  "receipt.openRequest": "Ouvrir la demande",
  "receipt.next": "Mise à jour suivante",
  "receipt.all": "Retour aux mises à jour",
  "receipt.space": "Ouvrir l’espace",
  "receipt.undo": "Annuler la mise à jour",
  "receipt.undoing": "Annulation…",
  "receipt.undone": "Annulé. {name} est revenu à ce qu’il était.",
  "receipt.undoChanged":
    "Annulation impossible : un champ modifié a été changé depuis. Rien n’a changé.",
  "receipt.undoExpired":
    "Annulation impossible : les 30 jours pour l’annuler sont passés.",
  "receipt.undoFailed": "Impossible d’annuler la mise à jour. Rien n’a changé.",
  "installed.update": "Voir la mise à jour",
  "installed.compare": "Comparer avec le catalogue",
  "installed.stop": "Arrêter les mises à jour ({kind})",
  "installed.stop.hint":
    "Il devient entièrement le vôtre ; le catalogue ne le change plus jamais",
  "installed.lastYes": "Dernière mise à jour : acceptée par {name}, {when}.",
  "installed.lastUndone":
    "Dernière mise à jour : acceptée par {name}, {when}. Annulée depuis.",
  "installed.title": "Votre copie installée",
  "installed.failed":
    "Impossible de comparer votre copie installée avec le catalogue.",
  "installed.current": "Correspond au catalogue.",
  "installed.promise":
    "Quand le catalogue le change, le changement attend votre accord dans Mises à jour.",
  "actions.title": "Ses actions",
  "actions.added":
    "{n, plural, one {Ajoute # action} other {Ajoute # actions}}",
  "actions.changed":
    "{n, plural, one {Modifie # action} other {Modifie # actions}}",
  "actions.removed":
    "{n, plural, one {Retire # action} other {Retire # actions}}",
  "actions.none": "Ses actions restent telles quelles.",
  "actions.unread":
    "Impossible de comparer ses actions avec le catalogue : {reason}",
  "actions.breaking":
    "{n, plural, one {# changement peut casser quelque chose que vous utilisez} other {# changements peuvent casser quelque chose que vous utilisez}}",
  "actions.removedUse": "{action} est retirée. Utilisée par :",
  "actions.argumentsUse":
    "{action} prend de nouveaux arguments. Utilisée par :",
  "actions.breakingNote":
    "Vérifiez-les après la mise à jour. Une action retirée reste sur votre pod, mais le catalogue ne l’entretient plus.",
  "actions.seeThem": "Les voir",
};
