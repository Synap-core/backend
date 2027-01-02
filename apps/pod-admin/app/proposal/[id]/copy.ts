/**
 * The proposal page's counted sentences, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review with the vocabulary's (session 1129210f).
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "deferredWrites.count": "{n, plural, one {# write} other {# writes}}",
  "deferredWrites.showAll":
    "Show all {n, plural, one {# write} other {# writes}}",
  "deferredWrites.unreadable":
    "{n, plural, one {# write} other {# writes}} could not be read — the raw request is under Details.",
  "move.final": "Final",
  "move.label": "Status",
  "session.stage": "Moves to the step",
  "session.completes": "Marks done",
  "session.withdraws": "Withdraws",
  // The agent's own words for a withdrawal (untrusted text, drawn plain).
  "session.retireReason": "Why",
  "session.outputs": "Outputs",
  "session.criteria": "What counts as done",
  "session.goal": "Files it into the goal",
  "session.progress": "Progress",
  "session.progressValue": "{n}%",
  // A hand-off (`assign_agent`) and its other half (`remove_agent`).
  "session.handTo": "Hands it to",
  "session.takeOff": "Takes off",
  "session.unchanged":
    "{n, plural, one {# check unchanged} other {# checks unchanged}}",
  "session.added": "Added",
  "session.changed": "Changed",
  "session.removed": "Removed",
  "session.was": "Was: {text}",
  // The session drawn with its update on it (wave 7 slice 3, design §2.6).
  "session.step": "Step",
  "session.loading": "Reading it as it is now…",
  "session.fold": "{n, plural, one {# unchanged} other {# unchanged}}",
  // A process's steps drawn with its update on them.
  "stages.title": "Steps",
  "stages.fold":
    "{n, plural, one {# step unchanged} other {# steps unchanged}}",
  "stages.loading": "Reading its steps as they are now…",
  "stage.name": "Name",
  "stage.goal": "Goal",
  "stage.description": "Description",
  "stage.tools": "Tools",
  "stage.lessons": "Lessons",
  "toolRun.sends": "What it sends",
  "toolRun.noArguments": "It sends no arguments.",
  "toolRun.details": "Details",
  "toolRun.edit": "Edit",
  "toolRun.undoEdit": "Back to what was proposed",
  "toolRun.yourChange": "Your change, sent when you approve",
  "toolRun.proposedAs": "Proposed as",
  "toolRun.through": "through {tool}",
  "toolRun.as": "as {account}",
  "toolRun.approveWithChanges": "Approve with your changes",
  "toolRun.secret": "Hidden — a credential",
  "toolRun.empty": "empty",
  "toolRun.yes": "Yes",
  "toolRun.no": "No",
  "toolRun.returned": "What it returned",
  "toolRun.returnedNote": "The run finished. This is what it handed back.",
  // An action on the outside world drawn as a flow (`OutboundFlow.tsx`): who
  // sends, where it lands, what comes back. Its sentence and labels come from
  // the shared reading (`@synap-core/types/proposals/readings`).
  "outbound.from.pod": "Your Synap",
  "outbound.from.person": "A person",
  "outbound.as": "as {account}",
  "outbound.yourConnection": "through your connection",
  "outbound.unsendable": "Can’t be unsent once approved.",
  "outbound.irreversible": "Can’t be taken back once approved.",
  "outbound.got.sent": "Sent",
  "outbound.got.held": "Held",
  "outbound.got.done": "Done",
  "outbound.openConversation": "Open the conversation",
  "read.notFound.title": "This request couldn’t be found",
  "read.notFound": "It may have been withdrawn, or the link is out of date.",
  "read.forbidden.title": "You don’t have access to this request",
  "read.forbidden":
    "You’re signed in, but this request isn’t one you can see. Ask the person who sent you the link.",
  "read.failed.title": "This request couldn’t be loaded",
  "read.failed": "It didn’t load. Check your connection and try again.",
  "read.loading": "Reading the request…",
  "read.signIn.title": "Signing you in",
  "read.signIn": "You’re signed out. Taking you to sign in…",
  "html.reading.label": "Read this change as",
  "html.reading.lines": "Lines",
  // One line on the one frame: the new page runs with no data door until it
  // is approved (decision 508800cf); Before is the live page as it runs.
  "html.afterNote": "Not approved yet: this page reads none of your data.",
  "html.beforeNow": "The page as it is now.",
  "html.before": "Before",
  "html.after": "After",
  "html.loading": "Reading the page…",
  "html.unreadable":
    "The current page couldn’t be read, so this shows the text changes instead.",
  "html.noBefore":
    "The previous page isn’t kept for this change, so only the new page is shown.",
  "html.unchanged": "The page is the same before and after.",
  "decide.pickFirst": "Pick the record for each item first.",
  // An irreversible approve asks once more, in place (feedback-and-forms §3):
  // the verb on the button, named, and Cancel focused beside it.
  "decide.confirmIrreversible": "{verb} · can’t be undone",
  "decide.confirmCancel": "Cancel",
  // An AI-made verb's own request: the person may let it run without review
  // (founder, 21 Nov 2026). Taken back on the tool's page.
  "decide.allowWithoutReview":
    "From now on, let AIs run “{action}” without asking",
  "decide.allowWithoutReviewHint":
    "Its runs stop coming here for review. You can take this back on its tool’s page.",
  "decide.recorded": "Recorded in the",
  "decide.recordedMember": "Recorded in Activity.",
  "outcome.approved": "You approved this change: it’s now in your company.",
  "outcome.auto_approved":
    "This matched an auto-approve rule and is already applied.",
  // One verb with the bar, its sheet and its consequence: reject.
  "outcome.rejected": "You rejected this: the AI was told why.",
  "outcome.reverted": "This change was undone after it was applied.",
  // Expired and withdrawn: the status says it, the end line says who and why
  // (`proposalEndLine`), so this line says only what was left.
  "outcome.expired": "Nothing was applied.",
  "outcome.withdrawn": "Nothing was applied.",
  // A failed plan whose undo left items in place (`proposalItemsLeft`).
  "outcome.partlyLeft":
    "Not applied; {n, plural, one {# item} other {# items}} could not be rolled back",
  // One word with the chip: "Couldn’t apply".
  "repair.label": "Why it couldn’t apply",
  "repair.default": "No reason was recorded.",
  "repair.loadFailed": "Couldn’t load what can be fixed.",
  "repair.checking": "Checking what to fix…",
  "repair.use": "Use “{value}” and approve",
  "repair.add": "Add “{value}” as a choice and approve",
  "repair.missingKind":
    "The kind “{kind}” does not exist here. Create it, or ask the AI to file this under a kind that exists.",
  "repair.approved": "Repaired and approved",
  "repair.approveFailed": "Repaired, but couldn’t approve",
  "repair.failed": "Couldn’t repair this request",
  "repair.cause": "Open the server error",
  // The pod's refusals about whose request it is (`refusal-words.ts`).
  "refusal.accountOfAnother":
    "This request uses somebody's own account: only they can approve it.",
  "refusal.nobodyMayApprove":
    "This request uses somebody's own account, and they may not approve requests in this space, so nobody can approve it here. They can do it themselves.",
  "refusal.askerMayNotApprove":
    "This was asked with {name}'s account, so nothing was sent. {name} may not approve it here, so nobody can. {name} can do it themselves, or you can ask for it yourself.",
  "refusal.ofNobody":
    "This request does not say whose it is, so it cannot use anybody's account. Ask again.",
  "refusal.notStarted":
    "This request does not say whose it is, so nothing was started. Ask again.",
  "refusal.mayNotStart":
    "The person this request is for may not start it in this space, so nothing was started.",
  "refusal.wrongRuntime":
    "This request is another person's. Skills run on a service here that cannot be kept to their own accounts, so nothing ran.",
  "refusal.notInSpace":
    "The person this request is for is not in this space, so nothing was started.",
  "refusal.projectNotTheirs":
    "The person this request is for cannot open its project, so nothing was started.",
  "refusal.workOfAnother":
    "This work belongs to the person who asked: only they can approve this. Nothing was started.",
  "refusal.cannotOpenRun":
    "This would run something you cannot open, so nothing was started. Somebody who can open it has to approve it.",
  "refusal.homeNotTheirs":
    "This home uses a space the person who asked cannot open. Nothing was started.",
  "refusal.newChecks": "Only its person can approve new automatic checks.",
  "refusal.personLeft": "Its person has left. Start a new goal.",
  "stopped.filed":
    "{filed} of {total, plural, one {# item} other {# items}} filed",
  "stopped.couldNot": "{n} could not be filed",
  "stopped.notTried": "{n} not tried",
  "stopped.waiting": "{n, plural, one {# link waits} other {# links wait}}",
  "stopped.waitingOn": "Waiting for it:",
  // One fix per item that could not be filed (founder, 3 Dec 2026): a
  // button, never only a sentence. The approval then files the rest.
  "fix.shareKind": "Make {kind} usable in {space}",
  "fix.fileElsewhere": "File it in {space} instead",
  "fix.createKind": "Create the kind {kind}",
  "fix.sent":
    "Sent for approval. Approve this request again once it’s allowed.",
  "fix.failed": "Couldn’t fix this item",
  "stopped.landed": "Filed",
  "stopped.linked": "already there, linked",
  "stopped.failed": "Could not be filed",
  "stopped.skipped": "Left out",
  "stopped.notRun": "Not tried: filing stopped before these",
  // An approved request: what of it did not apply, and why.
  "notApplied.title": "Not applied",
  "notApplied.item": "{item} — {reason}",
  "stopped.kindMissing": "Kind “{kind}” isn’t available in {space}.",
  "stopped.kindMissingHere": "Kind “{kind}” isn’t available in this space.",
  "stopped.kindElsewhere": "It exists in {spaces}.",
  "stopped.kindNowhere": "No other space you can see has it either.",
  "stopped.and": "and",
  "advanced.proposalId": "Proposal id",
  "advanced.change": "Change",
  "advanced.targetId": "Target id",
  "review.asksFor": "What it asks for",
  "review.keyAfterApprove":
    "It gets a key only after you approve, and its writes still follow your review rules.",
  "review.doublesSpace":
    'This doubles your space "{name}", which is already the home of this. Something that should become true is a goal; one piece of work is a job.',
  "review.doublesProject":
    'This has the name of your project "{name}". A space is the home of one main thing and never ends; the work on something stays in its project.',
  "review.turnsOnUnread":
    "{n, plural, one {It also turns on # skill you cannot read.} other {It also turns on # skills you cannot read.}}",
  "review.turnsOnTool":
    "Turns on the tool {name}. It sends its key to {hosts}.",
  "review.turnsOnToolNoAddress":
    "Turns on the tool {name}. It has no address set.",
  "review.turnsOnToolsUnread":
    "{n, plural, one {It also turns on # tool you cannot read.} other {It also turns on # tools you cannot read.}}",
  "review.why": "Why",
  "review.noteFrom": "Note from {who}",
  "review.whoAsks": "Who is asking",
  "review.note": "Their note",
  "review.forYou": "you",
  "undo.cannot": "Approving applies it now, and it cannot be undone from here.",
  "undo.unknown":
    "Nobody checked whether this can be undone, so treat it as permanent.",
  // The door to the object a proposal updates (`UpdatedDoor`): the verb and
  // the noun bundle, so French says "Ouvrir le constat" / "Ouvrir la tâche".
  "updated.open": "{verb} {obj}",
  "made.title": "What it made",
  "made.showAll":
    "Show all {n, plural, one {# object} other {# objects}} it made",
  "doc.preview": "Document preview",
  // The document drawn with its proposed change on it (wave 7, design
  // fe9803a4 §2.3-§3.4): the frame's corner mark, drift, the live read.
  "frame.create": "Proposed · New",
  "frame.replace": "Proposed · New version",
  "frame.update": "Proposed · {n, plural, one {# change} other {# changes}}",
  "frame.drift": "Changed since asked",
  "doc.movedSince":
    "The page changed since this draft: review against the current text.",
  // An entity drawn with its proposed change on it (wave 7 slice 2, design
  // fe9803a4 §2.4): its move, its removal, a capture's items, the read floor.
  "frame.move": "Proposed · Status",
  "frame.delete": "Proposed · Will be removed",
  "frame.leftOut": "Left out",
  "item.leaveOut": "Leave out",
  "item.putBack": "Put back",
  "item.failed": "That didn’t go through. Try again.",
  "item.retry": "Try again",
  // A per-item write the pod refused: no "try again", it would fail the same.
  "item.decided": "This request was already decided, so it can’t change now.",
  "item.refused": "You can’t change this request.",
  // A cleanup pack reviewed item by item (pod health W3 lane E).
  "pack.count": "{n, plural, one {# item} other {# items}}",
  "pack.picture.summary":
    "{items, plural, one {# item} other {# items}} linked to {targets, plural, one {# thing} other {# things}}",
  "pack.picture.toggle": "Picture",
  "pack.glance": "Applies {apply} of {total}",
  "pack.glanceLeftOut": "{n} left out",
  "pack.glanceKept": "{n} kept as it is",
  "pack.receiptApplied": "{n} applied",
  "pack.receiptRefused": "{n} couldn’t be applied",
  "pack.receiptUndone": "{n} undone",
  "pack.decision.apply": "Apply",
  "pack.decision.leave_out": "Leave out",
  "pack.decision.keep": "Keep as it is",
  "pack.decisionHint.apply": "Applied when you approve the pack",
  "pack.decisionHint.leave_out": "Not this time: it may be proposed again",
  "pack.decisionHint.keep": "It is fine as it is: never proposed again",
  "pack.decisionMenu": "What to do with {name}",
  "pack.humanOnly":
    "Applies only with your own approval, never an automatic one",
  "pack.fromAnalysis": "Found by an AI analysis",
  "pack.factsShow": "Show what was measured",
  "pack.factsHide": "Hide what was measured",
  "pack.notMeasured": "Not measured",
  "pack.keptAfter": "Kept as it is: never proposed again",
  "pack.applying": "Being applied",
  "pack.undo": "Undo",
  "pack.undoFailed": "Couldn’t undo it. Try again.",
  "pack.showAll": "Show all {n, plural, one {# item} other {# items}}",
  "pack.showMore":
    "Show {step} more ({shown, plural, other {#}} of {total, plural, other {#}} shown)",
  // Many records to delete with one approval (`delete-pack-model.ts`).
  "removalPack.kind": "{n, plural, one {# {obj}} other {# {objs}}}",
  "removalPack.records": "{n, plural, one {# record} other {# records}}",
  "removalPack.leftOut":
    "{n, plural, one {# you chose to keep} other {# you chose to keep}}",
  "removalPack.synced":
    "{n, plural, one {# record came} other {# records came}} from a connected source ({sources}). Its next sync will not bring {n, plural, one {it} other {them}} back; Undo does.",
  "removalPack.synced.unnamed":
    "{n, plural, one {# record came} other {# records came}} from a connection. Its next sync will not bring {n, plural, one {it} other {them}} back; Undo does.",
  "removalPack.spaces": "{n, plural, one {In # space} other {In # spaces}}",
  "removalPack.spaces.list": "{head}: {parts}",
  "removalPack.spaces.named": "{name} ({n, plural, other {#}})",
  "removalPack.spaces.more":
    "{spaces, plural, one {# more} other {# more}} ({n, plural, other {#}})",
  "removalPack.spaces.closed":
    "{spaces, plural, one {# you can’t open} other {# you can’t open}} ({n, plural, other {#}})",
  "removalPack.spaces.none": "in no space ({n, plural, other {#}})",
  "removalPack.stays":
    "Everything else stays. A record a person changes before you approve is kept too. One Undo puts them all back.",
  "removalPack.removed": "{n, plural, one {# deleted} other {# deleted}}",
  "removalPack.back": "{n, plural, one {# put back} other {# put back}}",
  "removalPack.keptLine":
    "{n, plural, one {# not deleted} other {# not deleted}}: {why}",
  "removalPack.kept.gone":
    "{n, plural, one {it was already gone} other {they were already gone}}",
  "removalPack.kept.changed":
    "{n, plural, one {a person changed it after this was asked} other {a person changed them after this was asked}}",
  "removalPack.kept.notAllowed":
    "{n, plural, one {you may not delete it} other {you may not delete them}}",
  "removalPack.decision.delete": "Delete",
  "removalPack.decision.keep": "Keep",
  "removalPack.decisionHint.delete": "Deleted when you approve",
  "removalPack.decisionHint.keep": "Stays as it is",
  "pack.unreadable":
    "{n, plural, one {# item} other {# items}} could not be read — the raw request is under Details.",
  "pack.readFailed": "This pack’s items couldn’t be read",
  "pack.readFailedHint":
    "Nothing in it is shown as fine. The raw request is under Details.",
  "object.hidden":
    "You can’t open this {obj}, so only what this request would set is shown.",
  "object.hiddenAny":
    "You can’t open what this changes, so only what this request would set is shown.",
  "object.failed":
    "The rest of this {obj} couldn’t be read, so only what this request changes is shown.",
  "object.failedAny":
    "What this changes couldn’t be read, so only what this request changes is shown.",
  "object.now": "Now",
  "object.markAdd": "Added:",
  "object.markChange": "Changed:",
  "object.markRemove": "Removed:",
  "object.markBefore": "Before:",
  "object.markAfter": "After:",
  "record.showAllFields": "Show all {n} fields",
  "doc.loading": "Reading the document…",
  "doc.hidden":
    "You can’t open this document, so only the parts this request changes are shown.",
  "doc.unreadable":
    "The document couldn’t be read, so only the parts this request changes are shown.",
  "doc.driftedRegion":
    "This part no longer reads as it did when it was asked, so it is shown on its own.",
  // A document edit decided change by change (`document-hunks-model.ts`).
  "hunk.label": "Change {i} of {n}",
  "hunk.willApply": "Will apply",
  "hunks.approveAll": "Approve all",
  "hunks.rejectAll": "Reject all",
  "hunks.approveSelected":
    "{n, plural, one {Approve this change} other {Approve # selected}}",
  "hunks.counts":
    "{accepted} to apply · {rejected} left out · {undecided} to decide",
  "hunks.decideRest":
    "{n, plural, one {Decide the other change first, or approve all.} other {Decide the # other changes first, or approve all.}}",
  "hunks.unexpressible":
    "One of these changes can only be approved with the rest: approve all, or reject all.",
  "hunks.allLeftOut":
    "Every change is left out: reject all to close the request. Approve all would still apply them.",
  // The one line a decided document request shows (design §3.4).
  "decided.approvedByYou": "Approved by you",
  "decided.approvedBy": "Approved by {who}",
  "decided.approvedByRule": "Approved by an exception",
  "decided.approvedByYourRule": "Approved by your exception “{rule}”",
  // Approved with some of its items left out (a board change's shapes).
  "decided.kept": "Kept {kept} of {of}",
  "decided.undoRule": "Undo exception",
  "decided.editRule": "Edit exception",
  "decided.ruleUndone": "Exception removed",
  "decided.ruleUndoneHint":
    "The next request like this one will ask you again.",
  "decided.ruleUndoFailed": "The exception wasn’t removed",
  // The reason mark's door: the rule or the setting behind the ask.
  "reason.openRule": "See the exception",
  "reason.openDefaults": "See your approval settings",
  "decided.approved": "Approved",
  "decided.rejectedByYou": "Rejected by you",
  "decided.rejectedBy": "Rejected by {who}",
  "decided.rejected": "Rejected",
  "decided.undo": "Undo",
  "decided.undoConfirm":
    "Undo this change? What it changed goes back to how it was.",
  "decided.undoKeep": "Keep it",
  // The door from a decided request's line on its object to the request's
  // own page, where everything about it is (who asked, the change, why).
  "decided.details": "Details",
  // Once it applied, the request is the object it landed on, live; the
  // change folds under it (founder, 30 Nov and 1 Dec 2026, `LiveObject.tsx`).
  "live.title": "As it is now",
  "live.hidden": "You can’t open this {obj}, so it isn’t shown here.",
  "live.failed": "It couldn’t be loaded.",
  // A field the request sets to another item the pod did not name (a bare
  // reference): the row is still drawn, so nothing is approved unseen.
  "record.otherItem": "Another item (not named here)",
  // One of the records a request puts on a site, gone since: every one this
  // reader may open is named, and a request with one they may not is not shown.
  "record.closedItem": "An item you can’t open",
  // The space a pod-wide record is filed for, and its two empty readings.
  "record.filedIn": "Filed in",
  "record.noSpace": "No space",
  "record.noDocument": "No document",
  // On the object, a request whose change draws nothing: its rows by name,
  // and its own page, never the verbs over an empty view.
  "emptyChange.text": "The details can’t be shown here.",
  "emptyChange.fields": "It changes: {fields}",
  "emptyChange.door": "See the request",
  // An install request's own two rows (`install-request-model.ts`).
  "install.what": "What it is",
  "install.appliesTo": "Applies to",
  // A personality the template adds pod-wide, its full words beneath.
  "install.personality": "Adds the personality {name}",
  // A waiting deletion, from what the pod measured of it (`RemovalView`).
  "removal.goes": "Goes with it: {parts}",
  "removal.fields":
    "{n, plural, =0 {no filled-in field} one {# filled-in field} other {# filled-in fields}}",
  "removal.links":
    "{n, plural, =0 {no links you can see} one {# link you can see} other {# links you can see}}",
  "removal.document": "its document",
  "removal.noDocument": "no document",
  "removal.roles": "{n, plural, one {role: {names}} other {roles: {names}}}",
  "removal.canUndo": "The deletion can be undone afterwards.",
  "removal.cannotUndo": "The deletion can’t be undone.",
  "live.changed": "What changed",
  "live.previewNote": "The change as it was asked. It reads none of your data.",
  // Once it applied, one door to start work from it (plan 1fb5ec9a §3.3, D6):
  // the matching process, else a job about it, opened where work is done.
  "doc.showLess": "Show less",
  "doc.readWhole": "Read the whole document",
  "doc.truncated":
    "Only the first {percent}% is drawn here. The whole text is in Details, under the request.",
  "record.showAll": "Show all",
  "record.showAllLines": "Show all {lines} lines",
  "record.before": "Before",
  "record.after": "After",
  "record.empty": "empty",
  "record.removed": "removed",
  /** An agent's ask to add a duty (`agentDuty/create`), its fields. */
  "duty.sentence": "What it does",
  "duty.skills": "Skills it loads",
  "duty.writeMode": "How its changes land, suggested at approval",
  "duty.asApproved": "As the person approves it",
  "duty.worker": "Runs as a worker",
  "duty.yes": "Yes",
  "duty.no": "No",
  /**
   * A plan's playbook, what starts it once approved (each start becomes a
   * live rule) and when it runs on no subject.
   */
  "playbook.noSubject": "None: it collects on its schedule",
  "playbook.start.run": "{when}: runs on its own",
  "playbook.start.propose": "{when}: asks you before each run",
  "playbook.start.appointment": "{when}: opens a job for you",
  "playbook.start.handedTo": "{when}: runs on its own, handed to the AI",
  "playbook.start.invalid":
    "{when}: not a valid start, the step will not apply",
  "playbook.steps": "{n, plural, one {# step} other {# steps}}",
  // A vault import reviewed in the order of the act (decision 99b638b1):
  // its projects, its views, then its records, one step at a time.
  "vault.steps": "Steps",
  "vault.stepOf": "Step {n} of {total}",
  "vault.step.records": "Records",
  "vault.next": "Next",
  "vault.projects.lead": "Tick the folders to make into projects.",
  "vault.views.lead":
    "Tick the views to make. Each lists what this import brings in, and the next import adds to it.",
  "vault.signal.frontmatter": "Its note says it is a project",
  "vault.signal.folder-note": "It has a folder note",
  "vault.signal.folder": "Only its folder",
  "vault.notes": "{n, plural, one {# note} other {# notes}}",
  "vault.reuses": "Reuses the project {name}",
  "vault.lists.kind": "Lists {kind}",
  "vault.lists.folder": "Lists the folder {folder}",
  "vault.lists.project": "Lists the project {project}",
  "vault.records": "{n, plural, one {# record} other {# records}}",
  "vault.projectLeftOut": "Its project is left out.",
  // An import's review: what it adds and what to check, the count on Approve,
  // and why a card was changed.
  "import.adds": "Adds {list}",
  "import.quality.check":
    "{n, plural, one {# thing to check} other {# things to check}}",
  "import.changedBy": "Why the import changed this",
  "import.quality.blocker": "Blocker",
  "import.leftOut.count":
    "{n, plural, =0 {No passage left out} one {# passage left out} other {# passages left out}}",
  "import.leftOut.showAll":
    "Show all {n, plural, one {# passage} other {# passages}}",
  "import.leftOut.make": "Make a record",
  "import.leftOut.added": "Will be added",
  "import.leftOut.adding": "Adding…",
  "import.leftOut.leaving": "Leaving out…",
  "import.leftOut.failedAdd": "Couldn’t add this passage.",
  "import.leftOut.failedLeave": "Couldn’t leave this passage out.",
  "import.approveCount": "Approve {ticked} of {total}",
  // What the import found, one sentence per finding the pod files
  // (`import-review-model.ts` IMPORT_FINDING_IDS). An id not here shows the
  // pod's own sentence.
  "import.finding.empty-graph":
    "This import found nothing to add. Reject it and check the files.",
  "import.finding.structure-failures":
    "{n, plural, one {# file} other {# files}} could not be read in full (too long, or empty).",
  "import.finding.not-structured":
    "{n, plural, one {# file was added as a plain note} other {# files were added as plain notes}}: the agent did not answer in time, so nothing was drawn out of {n, plural, one {it} other {them}}.",
  "import.finding.ai-unavailable":
    "Read without the agent: each file is one note and nothing was drawn out of it. Import again later to sort it.",
  "import.finding.empty-files":
    "{n, plural, one {# empty file was} other {# empty files were}} skipped: nothing to add.",
  "import.finding.all-pod-wide":
    "{n, plural, one {# record is} other {All # records are}} open to every space: none goes into a space of its own.",
  "import.finding.multi-home": "The records go into several spaces.",
  "import.finding.low-type-diversity":
    "Almost everything was added as the same kind of record, mostly notes: little was sorted.",
  "import.finding.schema-degraded-to-note":
    "{n, plural, one {# record was added as a note} other {# records were added as notes}}: the files did not give what {n, plural, one {its kind needs} other {their kinds need}}. Title and text are kept.",
  "import.finding.no-entity-fill":
    "{n, plural, one {# record has} other {# records have}} only a title: no text and no details.",
  "import.finding.lost-bodies":
    "{n, plural, one {# file would lose its text} other {# files would lose their text}}: merged into another record, or matched by name to an older one.",
  "import.finding.proposed-updates":
    "{n, plural, one {# file matches an older record by name, with other text: its text is} other {# files match older records by name, with other text: their text is}} offered as an update, for you to tick.",
  "import.finding.folded-files":
    "{n, plural, one {# file was} other {# files were}} merged into another record of this import.",
  "import.finding.path-twins":
    "{n, plural, one {# file name is} other {# file names are}} written two ways with the same letters, and read as one file.",
  "import.finding.empty-extracted":
    "{n, plural, one {# record drawn out of your notes has} other {# records drawn out of your notes have}} nothing of {n, plural, one {its} other {their}} own: no text, no description, no details.",
  "import.finding.claim-repeats-title":
    "{n, plural, one {# piece of knowledge only repeats its title} other {# pieces of knowledge only repeat their title}}: opening {n, plural, one {it} other {them}} tells nothing more.",
  "import.finding.drawn-as-note":
    "{n, plural, one {# record drawn out of your notes is a plain note} other {# records drawn out of your notes are plain notes}}: the idea was not given a kind.",
  "import.finding.empty-records":
    "{n, plural, one {# record to be made has} other {# records to be made have}} only a name: no text, no description, no details.",
  "import.finding.hollow-extracted":
    "{n, plural, one {# record drawn out of your notes carries no passage of its note} other {# records drawn out of your notes carry no passage of their note}}: opening {n, plural, one {it} other {them}} shows only a title.",
  "import.finding.invented-fields":
    "{n, plural, one {# detail the agent filled in was} other {# details the agent filled in were}} removed: your notes never said so. The records start from their usual values.",
  "import.finding.restated-notes":
    "{n, plural, one {# record only repeated its note and was} other {# records only repeated their note and were}} merged into it.",
  "import.finding.units-grouping-failed":
    "For {n, plural, one {# note} other {# notes}}, related passages could not be grouped, so some ideas may be split across several records.",
  "import.finding.units-left-out":
    "{n, plural, one {# passage of your notes was} other {# passages of your notes were}} left out, each with its reason.",
  "import.finding.folded-records":
    "{n, plural, one {# record drawn out of a note was merged into its note} other {# records drawn out of notes were merged into their note}}.",
  "import.finding.drawn-unaccounted":
    "The count of records drawn out of your notes does not add up: {n, plural, one {# record is} other {# records are}} missing or counted twice.",
  "import.finding.engine-fallback":
    "The closer reading of your notes could not run, so they were read the usual way.",
  "import.finding.units-not-labelled":
    "{n, plural, one {# note was not read closely: it is} other {# notes were not read closely: they are}} added as {n, plural, one {a note} other {notes}}, with nothing drawn out.",
  "import.finding.units-invalid-kinds":
    "{n, plural, one {# idea was given a kind the agent was not offered, so it was added as a note} other {# ideas were given a kind the agent was not offered, so they were added as notes}}.",
  "import.finding.kind-disagreements":
    "{n, plural, one {# record was} other {# records were}} given another kind than the agent chose, following what your note says.",
  "import.finding.ai-links-dropped":
    "{n, plural, one {# link the agent suggested was} other {# links the agent suggested were}} left out: the import links a record only to its note, to the records its passage names, and as you linked your notes.",
  "import.finding.mentions-by-rule":
    "{n, plural, one {# link was} other {# links were}} made because a record’s passage names another record of this import.",
  "import.finding.folded-into-note":
    "{n, plural, one {# idea only repeated an older copy of its note and was} other {# ideas only repeated an older copy of their note and were}} merged into it.",
  "import.finding.drawn-before":
    "{n, plural, one {# record or link from an earlier import was} other {# records or links from an earlier import were}} reused, not added again.",
  "import.finding.linked-existing":
    "{n, plural, one {# record is} other {# records are}} linked to something already in your pod.",
  "import.finding.match-reads-failed":
    "Your pod could not be checked for records it already has, so some may be added twice.",
  "vault.showAll": "Show all {n}",
  // The confirm sheet an app opens in a popup (`sheet-model.ts`).
  "confirmSheet.back": "Back to the app",
  "confirmSheet.close": "You can close this window.",
  "confirmSheet.sending": "Sending your answer to the app…",
  "confirmSheet.approved": "Approved. Your answer was sent back to the app.",
  "confirmSheet.rejected": "Rejected. Your answer was sent back to the app.",
  "confirmSheet.alreadyApproved": "Already approved. The app was told.",
  "confirmSheet.alreadyRejected": "Already rejected. The app was told.",
  "confirmSheet.alreadyDecided": "Already decided.",
  "confirmSheet.alreadyBy": "Already decided by {name}.",
  "confirmSheet.failed": "We couldn’t send your answer to the app.",
  "confirmSheet.approvalFailed":
    "The approval didn’t go through. Try again with the button above.",
  "confirmSheet.retry": "Try again",
  "confirmSheet.changed": "This request changed; review it again.",
  // An ask about a runbook kept by name (a knowledge key).
  "knowledgeKey.create": "Add the runbook {key}",
  "knowledgeKey.update": "Change the runbook {key}",
  "knowledgeKey.archive": "Archive the runbook {key}",
  "knowledgeKey.space": "In {space}",
  "knowledgeKey.podWide": "Every space reads it",
  "knowledgeKey.before": "Now",
  "knowledgeKey.after": "Becomes",
  "knowledgeKey.says": "Says",
} as const;

export const fr: Catalog<typeof en> = {
  "confirmSheet.changed": "Cette demande a changé\u00a0: relisez-la.",
  "confirmSheet.back": "Revenir à l’appli",
  "confirmSheet.close": "Vous pouvez fermer cette fenêtre.",
  "confirmSheet.sending": "Envoi de votre réponse à l’application…",
  "confirmSheet.approved":
    "Approuvé. Votre réponse a été renvoyée à l’application.",
  "confirmSheet.rejected":
    "Refusé. Votre réponse a été renvoyée à l’application.",
  "confirmSheet.alreadyApproved":
    "Déjà approuvé. L’application en a été informée.",
  "confirmSheet.alreadyRejected":
    "Déjà refusé. L’application en a été informée.",
  "confirmSheet.alreadyDecided": "Déjà traité.",
  "confirmSheet.alreadyBy": "Déjà traité par {name}.",
  "confirmSheet.failed":
    "Nous n’avons pas pu envoyer votre réponse à l’application.",
  "confirmSheet.approvalFailed":
    "L’approbation n’a pas abouti. Réessayez avec le bouton ci-dessus.",
  "confirmSheet.retry": "Réessayer",
  "deferredWrites.count":
    "{n, plural, one {# écriture} many {# d’écritures} other {# écritures}}",
  "deferredWrites.showAll":
    "{n, plural, one {Afficher l’écriture} other {Afficher les # écritures}}",
  "deferredWrites.unreadable":
    "{n, plural, one {# écriture n’a pas pu être lue} other {# écritures n’ont pas pu être lues}}\u00a0: la requête brute est dans Détails.",
  "move.final": "Final",
  "move.label": "Statut",
  "session.stage": "Passe à l’étape",
  "session.completes": "Marque comme fait",
  "session.withdraws": "Retire",
  "session.retireReason": "Pourquoi",
  "session.outputs": "Livrables",
  "session.criteria": "Ce qui compte comme fini",
  "session.goal": "La classe dans l’objectif",
  "session.progress": "Avancement",
  "session.progressValue": "{n} %",
  "session.handTo": "La confie à",
  "session.takeOff": "En retire",
  "session.unchanged":
    "{n, plural, one {# contrôle inchangé} other {# contrôles inchangés}}",
  "session.added": "Ajouté",
  "session.changed": "Modifié",
  "session.removed": "Retiré",
  "session.was": "Avant : {text}",
  "session.step": "Étape",
  "session.loading": "Lecture de son état actuel…",
  "session.fold": "{n, plural, one {# inchangé} other {# inchangés}}",
  "stages.title": "Étapes",
  "stages.fold":
    "{n, plural, one {# étape inchangée} other {# étapes inchangées}}",
  "stages.loading": "Lecture de ses étapes actuelles…",
  "stage.name": "Nom",
  "stage.goal": "Objectif",
  "stage.description": "Description",
  "stage.tools": "Outils",
  "stage.lessons": "Leçons",
  "toolRun.sends": "Ce qu’il envoie",
  "toolRun.noArguments": "Il n’envoie aucun argument.",
  "toolRun.details": "Détails",
  "toolRun.edit": "Modifier",
  "toolRun.undoEdit": "Revenir à la demande",
  "toolRun.yourChange": "Votre modification, envoyée à l’approbation",
  "toolRun.proposedAs": "Proposé\u00a0:",
  "toolRun.through": "via {tool}",
  "toolRun.as": "en tant que {account}",
  "toolRun.approveWithChanges": "Approuver avec vos modifications",
  "toolRun.secret": "Masqué\u00a0: un identifiant",
  "toolRun.empty": "vide",
  "toolRun.yes": "Oui",
  "toolRun.no": "Non",
  "toolRun.returned": "Ce qu’il a renvoyé",
  "toolRun.returnedNote":
    "L’exécution est terminée. Voici ce qu’elle a renvoyé.",
  "outbound.from.pod": "Votre Synap",
  "outbound.from.person": "Une personne",
  "outbound.as": "en tant que {account}",
  "outbound.yourConnection": "via votre connexion",
  "outbound.unsendable": "Ne peut plus être annulé une fois approuvé.",
  "outbound.irreversible": "Irréversible une fois approuvé.",
  "outbound.got.sent": "Envoyé",
  "outbound.got.held": "Retenu",
  "outbound.got.done": "Terminé",
  "outbound.openConversation": "Ouvrir la conversation",
  "read.notFound.title": "Cette demande est introuvable",
  "read.notFound":
    "Elle a peut-être été retirée, ou le lien n’est plus à jour.",
  "read.forbidden.title": "Vous n’avez pas accès à cette demande",
  "read.forbidden":
    "Cette demande n’est pas visible depuis votre compte. Demandez à la personne qui vous a envoyé le lien.",
  "read.failed.title": "Cette demande ne s’est pas chargée",
  "read.failed":
    "Elle ne s’est pas chargée. Vérifiez votre connexion et réessayez.",
  "read.loading": "Lecture de la demande…",
  "read.signIn.title": "Connexion",
  "read.signIn": "Votre compte n’est plus connecté. Ouverture de la connexion…",
  "html.reading.label": "Lire ce changement comme",
  "html.reading.lines": "Lignes",
  "html.afterNote":
    "Pas encore approuvée : cette page ne lit aucune de vos données.",
  "html.beforeNow": "La page telle qu’elle est maintenant.",
  "html.before": "Avant",
  "html.after": "Après",
  "html.loading": "Lecture de la page…",
  "html.unreadable":
    "La page actuelle n’a pas pu être lue : voici à la place les changements du texte.",
  "html.noBefore":
    "La page précédente n’est pas conservée pour ce changement : seule la nouvelle page est affichée.",
  "html.unchanged": "La page est identique avant et après.",
  "decide.pickFirst": "Choisissez d’abord la fiche de chaque élément.",
  "decide.confirmIrreversible": "{verb} · irréversible",
  "decide.confirmCancel": "Annuler",
  "decide.allowWithoutReview":
    "Désormais, laisser les IA lancer « {action} » sans vous demander",
  "decide.allowWithoutReviewHint":
    "Ses lancements ne passeront plus par votre revue. Vous pouvez revenir dessus sur la page de son outil.",
  "decide.recorded": "Enregistré dans",
  "decide.recordedMember": "Enregistré dans l’Activité.",
  "outcome.approved":
    "Vous avez approuvé ce changement\u00a0: il est maintenant dans votre entreprise.",
  "outcome.auto_approved":
    "Cette demande correspondait à une règle d’approbation automatique et est déjà appliquée.",
  "outcome.rejected":
    "Vous avez rejeté cette demande\u00a0: l’IA a été prévenue du motif.",
  "outcome.reverted": "Ce changement a été annulé après son application.",
  "outcome.expired": "Rien n’a été appliqué.",
  "outcome.withdrawn": "Rien n’a été appliqué.",
  "outcome.partlyLeft":
    "Non appliqué\u00a0; {n, plural, one {# élément n’a pas pu être annulé} other {# éléments n’ont pas pu être annulés}}",
  "repair.label": "Pourquoi elle n’a pas été appliquée",
  "repair.default": "Aucune raison n’a été enregistrée.",
  "repair.loadFailed": "Impossible de charger ce qui peut être corrigé.",
  "repair.checking": "Recherche de ce qu’il faut corriger…",
  "repair.use": "Utiliser «\u00a0{value}\u00a0» et approuver",
  "repair.add": "Ajouter «\u00a0{value}\u00a0» comme choix et approuver",
  "repair.missingKind":
    "Le type «\u00a0{kind}\u00a0» n’existe pas ici. Créez-le, ou demandez à l’IA de classer cette demande sous un type qui existe.",
  "repair.approved": "Corrigée et approuvée",
  "repair.approveFailed": "Corrigée, mais impossible de l’approuver",
  "repair.failed": "Impossible de corriger cette demande",
  "repair.cause": "Ouvrir l’erreur serveur",
  "refusal.accountOfAnother":
    "Cette demande utilise le compte personnel de quelqu’un : seule cette personne peut l’approuver.",
  "refusal.nobodyMayApprove":
    "Cette demande utilise le compte personnel de quelqu’un qui ne peut pas approuver de demandes dans cet espace : personne ne peut donc l’approuver ici. Cette personne peut le faire elle-même.",
  "refusal.askerMayNotApprove":
    "La demande a été faite avec le compte de {name}, rien n’a donc été envoyé. {name} ne peut pas l’approuver ici, donc personne ne le peut. {name} peut le faire directement, ou vous pouvez en faire la demande vous-même.",
  "refusal.ofNobody":
    "Cette demande n’indique pas pour qui elle est faite, elle ne peut donc utiliser le compte de personne. Refaites la demande.",
  "refusal.notStarted":
    "Cette demande n’indique pas pour qui elle est faite, rien n’a donc été lancé. Refaites la demande.",
  "refusal.mayNotStart":
    "La personne pour qui cette demande est faite ne peut pas le lancer dans cet espace, rien n’a donc été lancé.",
  "refusal.wrongRuntime":
    "Cette demande est celle d’une autre personne. Ici, les compétences tournent sur un service qui ne peut pas s’en tenir à ses comptes : rien n’a été lancé.",
  "refusal.notInSpace":
    "La personne pour qui cette demande est faite n’est pas dans cet espace, rien n’a donc été lancé.",
  "refusal.projectNotTheirs":
    "La personne pour qui cette demande est faite ne peut pas ouvrir son projet, rien n’a donc été lancé.",
  "refusal.workOfAnother":
    "Ce travail est celui de la personne qui a fait la demande : elle seule peut l’approuver. Rien n’a été lancé.",
  "refusal.cannotOpenRun":
    "Cette demande lancerait quelque chose que vous ne pouvez pas ouvrir, rien n’a donc été lancé. Une personne qui peut l’ouvrir doit l’approuver.",
  "refusal.homeNotTheirs":
    "Cette maison utilise un espace que la personne qui a fait la demande ne peut pas ouvrir. Rien n’a été lancé.",
  "refusal.newChecks":
    "Seule la personne à qui est cet objectif peut approuver de nouvelles vérifications automatiques.",
  "refusal.personLeft":
    "La personne à qui était cet objectif est partie. Créez un nouvel objectif.",
  "stopped.filed":
    "{filed} sur {total, plural, one {# élément classé} other {# éléments classés}}",
  "stopped.couldNot":
    "{n, plural, one {# n’a pas pu être classé} other {# n’ont pas pu être classés}}",
  "stopped.notTried": "{n} non tentés",
  "stopped.waiting":
    "{n, plural, one {# lien attend} other {# liens attendent}}",
  "stopped.waitingOn": "En attente de cet élément :",
  "fix.shareKind": "Rendre {kind} utilisable dans {space}",
  "fix.fileElsewhere": "Le classer plutôt dans {space}",
  "fix.createKind": "Créer le type {kind}",
  "fix.sent":
    "Envoyé pour approbation. Approuvez de nouveau cette demande une fois autorisé.",
  "fix.failed": "Impossible de corriger cet élément",
  "stopped.landed": "Classés",
  "stopped.linked": "déjà là, relié",
  "stopped.failed": "N’a pas pu être classé",
  "stopped.skipped": "Laissés de côté",
  "stopped.notRun": "Non tentés : le classement s’est arrêté avant",
  "notApplied.title": "Non appliqué",
  "notApplied.item": "{item} — {reason}",
  "stopped.kindMissing":
    "Le type « {kind} » n’est pas disponible dans {space}.",
  "stopped.kindMissingHere":
    "Le type « {kind} » n’est pas disponible dans cet espace.",
  "stopped.kindElsewhere": "Il existe dans {spaces}.",
  "stopped.kindNowhere": "Aucun autre espace visible ne l’a non plus.",
  "stopped.and": "et",
  "advanced.proposalId": "Identifiant de la demande",
  "advanced.change": "Changement",
  "advanced.targetId": "Identifiant de la cible",
  "review.asksFor": "Ce qu’elle demande",
  "review.keyAfterApprove":
    "Elle ne reçoit une clé qu’après votre approbation, et ses écritures suivent toujours vos règles de revue.",
  "review.doublesSpace":
    "Ceci fait doublon avec votre espace « {name} », qui en est déjà la maison. Ce qui doit devenir vrai est un objectif ; une seule chose à faire est un travail.",
  "review.doublesProject":
    "Ceci porte le nom de votre projet « {name} ». Un espace est la maison d’une seule grande chose et ne finit jamais ; le travail reste dans son projet.",
  "review.turnsOnUnread":
    "{n, plural, one {Elle active aussi # compétence que vous ne pouvez pas lire.} other {Elle active aussi # compétences que vous ne pouvez pas lire.}}",
  "review.turnsOnTool": "Active l’outil {name}. Il envoie sa clé à {hosts}.",
  "review.turnsOnToolNoAddress": "Active l’outil {name}. Il n’a pas d’adresse.",
  "review.turnsOnToolsUnread":
    "{n, plural, one {Elle active aussi # outil que vous ne pouvez pas lire.} other {Elle active aussi # outils que vous ne pouvez pas lire.}}",
  "review.why": "Pourquoi",
  "review.noteFrom": "Note de {who}",
  "review.whoAsks": "Qui demande",
  "review.note": "Sa note",
  "review.forYou": "vous",
  "undo.cannot":
    "Approuver l’applique maintenant, et cela ne peut pas être annulé d’ici.",
  "undo.unknown":
    "Personne n’a vérifié si cela peut être annulé : considérez-le comme définitif.",
  "updated.open":
    "{verb} {objG, select, f {{objV, select, yes {l’{obj}} other {la {obj}}}} m {{objV, select, yes {l’{obj}} other {le {obj}}}} other {l’élément {Obj}}}",
  "made.title": "Ce qui a été fait",
  "made.showAll":
    "Voir {n, plural, one {l’objet} other {les # objets}} concernés",
  "doc.preview": "Aperçu du document",
  "frame.create": "Proposé · Nouveau",
  "frame.replace": "Proposé · Nouvelle version",
  "frame.update":
    "Proposé · {n, plural, one {# changement} other {# changements}}",
  "frame.drift": "Modifié depuis la demande",
  "doc.movedSince":
    "La page a changé depuis ce brouillon\u00a0: comparez avec le texte actuel.",
  "frame.move": "Proposé · Statut",
  "frame.delete": "Proposé · Sera supprimé",
  "frame.leftOut": "Laissé de côté",
  "item.leaveOut": "Laisser de côté",
  "item.putBack": "Remettre",
  "item.failed": "Cela n’a pas abouti. Réessayez.",
  "item.retry": "Réessayer",
  "item.decided":
    "Cette demande a déjà été traitée\u00a0: elle ne peut plus changer.",
  "item.refused": "Vous ne pouvez pas modifier cette demande.",
  "pack.count": "{n, plural, one {# élément} other {# éléments}}",
  "pack.picture.summary":
    "{items, plural, one {# élément relié à} other {# éléments reliés à}} {targets, plural, one {# objet} other {# objets}}",
  "pack.picture.toggle": "Schéma",
  "pack.glance": "Applique {apply} sur {total}",
  "pack.glanceLeftOut":
    "{n, plural, one {# laissé de côté} other {# laissés de côté}}",
  "pack.glanceKept":
    "{n, plural, one {# gardé tel quel} other {# gardés tels quels}}",
  "pack.receiptApplied": "{n, plural, one {# appliqué} other {# appliqués}}",
  "pack.receiptRefused":
    "{n, plural, one {# n’a pas pu être appliqué} other {# n’ont pas pu être appliqués}}",
  "pack.receiptUndone": "{n, plural, one {# annulé} other {# annulés}}",
  "pack.decision.apply": "Appliquer",
  "pack.decision.leave_out": "Laisser de côté",
  "pack.decision.keep": "Garder tel quel",
  "pack.decisionHint.apply": "Appliqué quand vous approuvez le lot",
  "pack.decisionHint.leave_out":
    "Pas cette fois : il pourra être proposé de nouveau",
  "pack.decisionHint.keep": "Il convient tel quel : plus jamais proposé",
  "pack.decisionMenu": "Que faire de {name}",
  "pack.humanOnly":
    "S’applique seulement avec votre propre approbation, jamais une approbation automatique",
  "pack.fromAnalysis": "Trouvé par une analyse IA",
  "pack.factsShow": "Afficher ce qui a été mesuré",
  "pack.factsHide": "Masquer ce qui a été mesuré",
  "pack.notMeasured": "Non mesuré",
  "pack.keptAfter": "Gardé tel quel : plus jamais proposé",
  "pack.applying": "En cours d’application",
  "pack.undo": "Annuler",
  "pack.undoFailed": "Impossible de l’annuler. Réessayez.",
  "pack.showAll":
    "Afficher {n, plural, one {l’élément} other {les # éléments}}",
  "pack.showMore":
    "Afficher {step} de plus ({shown, plural, other {#}} sur {total, plural, other {#}} affichés)",
  "removalPack.kind":
    "{n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}",
  "removalPack.records":
    "{n, plural, one {# fiche} many {# de fiches} other {# fiches}}",
  "removalPack.leftOut":
    "{n, plural, one {# que vous gardez} other {# que vous gardez}}",
  "removalPack.synced":
    "{n, plural, one {# fiche vient} many {# de fiches viennent} other {# fiches viennent}} d’une source connectée ({sources}). Sa prochaine synchronisation ne {n, plural, one {la} other {les}} ramènera pas ; Annuler le fait.",
  "removalPack.synced.unnamed":
    "{n, plural, one {# fiche vient} many {# de fiches viennent} other {# fiches viennent}} d’une connexion. Sa prochaine synchronisation ne {n, plural, one {la} other {les}} ramènera pas ; Annuler le fait.",
  "removalPack.spaces":
    "{n, plural, one {Dans # espace} other {Dans # espaces}}",
  "removalPack.spaces.list": "{head} : {parts}",
  "removalPack.spaces.named": "{name} ({n, plural, other {#}})",
  "removalPack.spaces.more":
    "{spaces, plural, one {# autre} other {# autres}} ({n, plural, other {#}})",
  "removalPack.spaces.closed":
    "{spaces, plural, one {# que vous ne pouvez pas ouvrir} other {# que vous ne pouvez pas ouvrir}} ({n, plural, other {#}})",
  "removalPack.spaces.none": "dans aucun espace ({n, plural, other {#}})",
  "removalPack.stays":
    "Tout le reste est conservé. Une fiche modifiée par une personne avant votre approbation est gardée aussi. Un seul Annuler les remet toutes.",
  "removalPack.removed": "{n, plural, one {# supprimée} other {# supprimées}}",
  "removalPack.back": "{n, plural, one {# remise} other {# remises}}",
  "removalPack.keptLine":
    "{n, plural, one {# non supprimée} other {# non supprimées}} : {why}",
  "removalPack.kept.gone":
    "{n, plural, one {elle n’existait déjà plus} other {elles n’existaient déjà plus}}",
  "removalPack.kept.changed":
    "{n, plural, one {une personne l’a modifiée après cette demande} other {une personne les a modifiées après cette demande}}",
  "removalPack.kept.notAllowed":
    "{n, plural, one {vous ne pouvez pas la supprimer} other {vous ne pouvez pas les supprimer}}",
  "removalPack.decision.delete": "Supprimer",
  "removalPack.decision.keep": "Garder",
  "removalPack.decisionHint.delete": "Supprimée quand vous approuvez",
  "removalPack.decisionHint.keep": "Reste telle quelle",
  "pack.unreadable":
    "{n, plural, one {# élément n’a pas pu être lu} other {# éléments n’ont pas pu être lus}} — la demande brute est sous Détails.",
  "pack.readFailed": "Les éléments de ce lot n’ont pas pu être lus",
  "pack.readFailedHint":
    "Rien n’y est présenté comme correct. La demande brute est sous Détails.",
  "object.hidden":
    "Vous ne pouvez pas ouvrir {objG, select, f {cette {obj}} m {{objV, select, yes {cet {obj}} other {ce {obj}}}} other {cet élément}} : seul ce que cette demande définirait est affiché.",
  "object.failed":
    "Le reste {objG, select, f {de cette {obj}} m {{objV, select, yes {de cet {obj}} other {de ce {obj}}}} other {de cet élément}} n’a pas pu être lu : seul ce que cette demande modifie est affiché.",
  "object.hiddenAny":
    "Vous ne pouvez pas ouvrir ce que cette demande modifie : seul ce qu’elle définirait est affiché.",
  "object.failedAny":
    "Ce que cette demande modifie n’a pas pu être lu : seul ce qu’elle change est affiché.",
  "object.now": "Maintenant",
  "object.markAdd": "Ajouté :",
  "object.markChange": "Modifié :",
  "object.markRemove": "Supprimé :",
  "object.markBefore": "Avant :",
  "object.markAfter": "Après :",
  "record.showAllFields": "Afficher les {n} champs",
  "doc.loading": "Lecture du document…",
  "doc.hidden":
    "Vous ne pouvez pas ouvrir ce document : seules les parties que cette demande modifie sont affichées.",
  "doc.unreadable":
    "Le document n’a pas pu être lu : seules les parties que cette demande modifie sont affichées.",
  "doc.driftedRegion":
    "Cette partie a changé depuis la demande : elle est affichée à part.",
  "hunk.label": "Modification {i} sur {n}",
  "hunk.willApply": "Sera appliquée",
  "hunks.approveAll": "Tout approuver",
  "hunks.rejectAll": "Tout rejeter",
  "hunks.approveSelected":
    "{n, plural, one {Approuver cette modification} other {Approuver les # sélectionnées}}",
  "hunks.counts":
    "{accepted} à appliquer · {rejected, plural, one {# laissée de côté} other {# laissées de côté}} · {undecided} à décider",
  "hunks.decideRest":
    "{n, plural, one {Décidez d’abord l’autre modification, ou approuvez tout.} other {Décidez d’abord les # autres modifications, ou approuvez tout.}}",
  "hunks.unexpressible":
    "L’une de ces modifications ne peut être approuvée qu’avec les autres\u00a0: approuvez tout, ou rejetez tout.",
  "hunks.allLeftOut":
    "Toutes les modifications sont laissées de côté\u00a0: rejetez tout pour clore la demande. Tout approuver les appliquerait quand même.",
  "decided.approvedByYou": "Approuvé par vous",
  "decided.approvedBy": "Approuvé par {who}",
  "decided.approvedByRule": "Approuvé par une exception",
  "decided.approvedByYourRule":
    "Approuvé par votre exception «\u00a0{rule}\u00a0»",
  "decided.kept": "{kept} sur {of} gardées",
  "decided.undoRule": "Annuler l’exception",
  "decided.editRule": "Modifier l’exception",
  "decided.ruleUndone": "Exception retirée",
  "decided.ruleUndoneHint":
    "La prochaine demande comme celle-ci vous sera de nouveau soumise.",
  "decided.ruleUndoFailed": "L’exception n’a pas été retirée",
  "reason.openRule": "Voir l’exception",
  "reason.openDefaults": "Voir vos réglages d’approbation",
  "decided.approved": "Approuvé",
  "decided.rejectedByYou": "Rejeté par vous",
  "decided.rejectedBy": "Rejeté par {who}",
  "decided.rejected": "Rejeté",
  "decided.undo": "Annuler",
  "decided.undoConfirm":
    "Annuler ce changement ? Ce qu’il a modifié revient à l’état d’avant.",
  "decided.undoKeep": "Le garder",
  "decided.details": "Détails",
  "live.title": "Tel qu’il est maintenant",
  "live.hidden":
    "Vous ne pouvez pas ouvrir {objG, select, f {cette {obj}} m {{objV, select, yes {cet {obj}} other {ce {obj}}}} other {cet élément}} : {objG, select, f {elle n’est pas affichée} other {il n’est pas affiché}} ici.",
  "live.failed": "Le chargement a échoué.",
  "record.otherItem": "Un autre élément (non nommé ici)",
  "record.closedItem": "Un élément que vous ne pouvez pas ouvrir",
  "record.filedIn": "Rangé dans",
  "record.noSpace": "Aucun espace",
  "record.noDocument": "Aucun document",
  "emptyChange.text": "Les détails ne peuvent pas être affichés ici.",
  "emptyChange.fields": "Il modifie : {fields}",
  "emptyChange.door": "Voir la demande",
  "install.what": "Ce que c’est",
  "install.appliesTo": "S’applique à",
  "install.personality": "Ajoute la personnalité {name}",
  "removal.goes": "Disparaît aussi : {parts}",
  "removal.fields":
    "{n, plural, =0 {aucun champ rempli} one {# champ rempli} other {# champs remplis}}",
  "removal.links":
    "{n, plural, =0 {aucun lien que vous pouvez voir} one {# lien que vous pouvez voir} other {# liens que vous pouvez voir}}",
  "removal.document": "son document",
  "removal.noDocument": "aucun document",
  "removal.roles": "{n, plural, one {rôle : {names}} other {rôles : {names}}}",
  "removal.canUndo": "La suppression pourra être annulée ensuite.",
  "removal.cannotUndo": "La suppression ne pourra pas être annulée.",
  "live.changed": "Ce qui a changé",
  "live.previewNote":
    "Le changement tel qu’il a été demandé. Il ne lit aucune de vos données.",
  "doc.showLess": "Afficher moins",
  "doc.readWhole": "Lire tout le document",
  "doc.truncated":
    "Seuls les {percent} % premiers sont affichés ici. Le texte entier est dans Détails, sous la demande.",
  "record.showAll": "Tout afficher",
  "record.showAllLines": "Afficher les {lines} lignes",
  "record.before": "Avant",
  "record.after": "Après",
  "record.empty": "vide",
  "record.removed": "supprimé",
  "duty.sentence": "Ce qu’elle fait",
  "duty.skills": "Compétences chargées",
  "duty.writeMode": "Comment ses changements arrivent, suggéré à l’approbation",
  "duty.asApproved": "Comme la personne l’approuve",
  "duty.worker": "Tourne en tâche de fond",
  "duty.yes": "Oui",
  "duty.no": "Non",
  "playbook.noSubject": "Aucun\u00a0: il collecte selon son calendrier",
  "playbook.start.run": "{when}\u00a0: s’exécute seul",
  "playbook.start.propose": "{when}\u00a0: vous demande avant chaque exécution",
  "playbook.start.appointment": "{when}\u00a0: ouvre une tâche pour vous",
  "playbook.start.handedTo": "{when}\u00a0: s’exécute seul, confié à l’IA",
  "playbook.start.invalid":
    "{when}\u00a0: démarrage invalide, l’étape ne s’appliquera pas",
  "playbook.steps": "{n, plural, one {# étape} other {# étapes}}",
  "vault.steps": "Étapes",
  "vault.stepOf": "Étape {n} sur {total}",
  "vault.step.records": "Fiches",
  "vault.next": "Suivant",
  "vault.projects.lead": "Cochez les dossiers à transformer en projets.",
  "vault.views.lead":
    "Cochez les vues à créer. Chacune liste ce que cet import apporte, et le prochain import la complète.",
  "vault.signal.frontmatter": "Sa note dit que c’est un projet",
  "vault.signal.folder-note": "Il a une note de dossier",
  "vault.signal.folder": "Seulement son dossier",
  "vault.notes": "{n, plural, one {# note} other {# notes}}",
  "vault.reuses": "Réutilise le projet {name}",
  "vault.lists.kind": "Liste\u00a0: {kind}",
  "vault.lists.folder": "Liste le dossier {folder}",
  "vault.lists.project": "Liste le projet {project}",
  "vault.records": "{n, plural, one {# fiche} other {# fiches}}",
  "vault.projectLeftOut": "Son projet est laissé de côté.",
  "import.adds": "Ajoute {list}",
  "import.quality.check":
    "{n, plural, one {# point à vérifier} other {# points à vérifier}}",
  "import.changedBy": "Pourquoi l’import a modifié cette fiche",
  "import.quality.blocker": "Bloquant",
  "import.leftOut.count":
    "{n, plural, =0 {Aucun passage laissé de côté} one {# passage laissé de côté} other {# passages laissés de côté}}",
  "import.leftOut.showAll":
    "{n, plural, one {Afficher le passage} other {Afficher les # passages}}",
  "import.leftOut.make": "En faire une fiche",
  "import.leftOut.added": "Sera ajouté",
  "import.leftOut.adding": "Ajout en cours…",
  "import.leftOut.leaving": "Mise de côté en cours…",
  "import.leftOut.failedAdd": "Impossible d’ajouter ce passage.",
  "import.leftOut.failedLeave": "Impossible de laisser ce passage de côté.",
  "import.approveCount": "Approuver {ticked} sur {total}",
  "import.finding.empty-graph":
    "Cet import n’a rien trouvé à ajouter. Rejetez-le et vérifiez les fichiers.",
  "import.finding.structure-failures":
    "{n, plural, one {# fichier n’a pas pu être lu} other {# fichiers n’ont pas pu être lus}} en entier (trop long ou vide).",
  "import.finding.not-structured":
    "{n, plural, one {# fichier a été ajouté comme simple note} other {# fichiers ont été ajoutés comme simples notes}}\u00a0: l’agent n’a pas répondu à temps, rien n’en a été tiré.",
  "import.finding.ai-unavailable":
    "Lu sans l’agent\u00a0: chaque fichier devient une note, sans rien en tirer. Relancez l’import plus tard pour le trier.",
  "import.finding.empty-files":
    "{n, plural, one {# fichier vide a été ignoré} other {# fichiers vides ont été ignorés}}\u00a0: rien à ajouter.",
  "import.finding.all-pod-wide":
    "{n, plural, one {# fiche est visible} other {Les # fiches sont visibles}} dans tous les espaces\u00a0: aucune n’est rangée dans un espace.",
  "import.finding.multi-home":
    "Les fiches sont réparties dans plusieurs espaces.",
  "import.finding.low-type-diversity":
    "Presque tout a été ajouté comme un même type de fiche, surtout des notes\u00a0: peu de choses ont été triées.",
  "import.finding.schema-degraded-to-note":
    "{n, plural, one {# fiche a été ajoutée comme note} other {# fiches ont été ajoutées comme notes}}\u00a0: les fichiers ne donnaient pas ce que leur type demande. Le titre et le texte sont gardés.",
  "import.finding.no-entity-fill":
    "{n, plural, one {# fiche n’a} other {# fiches n’ont}} qu’un titre\u00a0: ni texte ni détails.",
  "import.finding.lost-bodies":
    "{n, plural, one {# fichier perdrait son texte} other {# fichiers perdraient leur texte}}\u00a0: fusionné dans une autre fiche, ou rapproché par son nom d’une fiche plus ancienne.",
  "import.finding.proposed-updates":
    "{n, plural, one {# fichier porte le nom d’une fiche plus ancienne au texte différent\u00a0: son texte est proposé} other {# fichiers portent le nom de fiches plus anciennes au texte différent\u00a0: leur texte est proposé}} en mise à jour, à cocher.",
  "import.finding.folded-files":
    "{n, plural, one {# fichier a été fusionné} other {# fichiers ont été fusionnés}} dans une autre fiche de cet import.",
  "import.finding.path-twins":
    "{n, plural, one {# nom de fichier est écrit} other {# noms de fichier sont écrits}} de deux façons avec les mêmes lettres, et lus comme un seul fichier.",
  "import.finding.empty-extracted":
    "{n, plural, one {# fiche tirée de vos notes n’a} other {# fiches tirées de vos notes n’ont}} rien en propre\u00a0: ni texte, ni description, ni détails.",
  "import.finding.claim-repeats-title":
    "{n, plural, one {# connaissance ne fait que répéter son titre} other {# connaissances ne font que répéter leur titre}}\u00a0: les ouvrir n’apprend rien de plus.",
  "import.finding.drawn-as-note":
    "{n, plural, one {# fiche tirée de vos notes est une simple note} other {# fiches tirées de vos notes sont de simples notes}}\u00a0: l’idée n’a pas reçu de type.",
  "import.finding.empty-records":
    "{n, plural, one {# fiche à créer n’a} other {# fiches à créer n’ont}} qu’un nom\u00a0: ni texte, ni description, ni détails.",
  "import.finding.hollow-extracted":
    "{n, plural, one {# fiche tirée de vos notes ne reprend aucun passage de sa note} other {# fiches tirées de vos notes ne reprennent aucun passage de leur note}}\u00a0: on n’y voit qu’un titre.",
  "import.finding.invented-fields":
    "{n, plural, one {# détail rempli par l’agent a été retiré} other {# détails remplis par l’agent ont été retirés}}\u00a0: vos notes ne disaient rien de tel. Les fiches partent de leurs valeurs habituelles.",
  "import.finding.restated-notes":
    "{n, plural, one {# fiche ne faisait que répéter sa note et y a été fusionnée} other {# fiches ne faisaient que répéter leur note et y ont été fusionnées}}.",
  "import.finding.units-grouping-failed":
    "Pour {n, plural, one {# note} other {# notes}}, les passages liés n’ont pas pu être regroupés\u00a0: certaines idées peuvent être réparties sur plusieurs fiches.",
  "import.finding.units-left-out":
    "{n, plural, one {# passage de vos notes a été laissé de côté} other {# passages de vos notes ont été laissés de côté}}, chacun avec sa raison.",
  "import.finding.folded-records":
    "{n, plural, one {# fiche tirée d’une note a été fusionnée dans sa note} other {# fiches tirées de notes ont été fusionnées dans leur note}}.",
  "import.finding.drawn-unaccounted":
    "Le compte des fiches tirées de vos notes ne tombe pas juste\u00a0: {n, plural, one {# fiche manque ou est comptée} other {# fiches manquent ou sont comptées}} deux fois.",
  "import.finding.engine-fallback":
    "La lecture fine de vos notes n’a pas pu avoir lieu\u00a0: elles ont été lues de la façon habituelle.",
  "import.finding.units-not-labelled":
    "{n, plural, one {# note n’a pas été lue en détail\u00a0: elle est ajoutée comme note} other {# notes n’ont pas été lues en détail\u00a0: elles sont ajoutées comme notes}}, sans rien en tirer.",
  "import.finding.units-invalid-kinds":
    "{n, plural, one {# idée a reçu un type non proposé à l’agent\u00a0: elle a été ajoutée comme note} other {# idées ont reçu un type non proposé à l’agent\u00a0: elles ont été ajoutées comme notes}}.",
  "import.finding.kind-disagreements":
    "{n, plural, one {# fiche a reçu un autre type} other {# fiches ont reçu un autre type}} que celui choisi par l’agent, d’après ce que dit votre note.",
  "import.finding.ai-links-dropped":
    "{n, plural, one {# lien suggéré par l’agent a été laissé de côté} other {# liens suggérés par l’agent ont été laissés de côté}}\u00a0: l’import relie une fiche seulement à sa note, aux fiches que son passage nomme, et comme vous avez relié vos notes.",
  "import.finding.mentions-by-rule":
    "{n, plural, one {# lien a été créé} other {# liens ont été créés}} parce que le passage d’une fiche nomme une autre fiche de cet import.",
  "import.finding.folded-into-note":
    "{n, plural, one {# idée ne faisait que répéter une ancienne version de sa note et y a été fusionnée} other {# idées ne faisaient que répéter une ancienne version de leur note et y ont été fusionnées}}.",
  "import.finding.drawn-before":
    "{n, plural, one {# fiche ou lien d’un import précédent a été repris, sans être ajouté de nouveau} other {# fiches ou liens d’un import précédent ont été repris, sans être ajoutés de nouveau}}.",
  "import.finding.linked-existing":
    "{n, plural, one {# fiche est reliée} other {# fiches sont reliées}} à ce qui existe déjà dans votre pod.",
  "import.finding.match-reads-failed":
    "Votre pod n’a pas pu être vérifié pour les fiches qu’il contient déjà\u00a0: certaines pourraient être ajoutées en double.",
  "vault.showAll": "Tout afficher ({n})",
  "knowledgeKey.create": "Ajouter la procédure {key}",
  "knowledgeKey.update": "Modifier la procédure {key}",
  "knowledgeKey.archive": "Archiver la procédure {key}",
  "knowledgeKey.space": "Dans {space}",
  "knowledgeKey.podWide": "Tous les espaces la lisent",
  "knowledgeKey.before": "Actuellement",
  "knowledgeKey.after": "Devient",
  "knowledgeKey.says": "Contenu",
};

/** The catalog keys of a decided request's one-line outcome. */
export type OutcomeKey = Extract<keyof typeof en, `outcome.${string}`>;

/** The page's translator, in the ambient catalog locale. */
export function proposalPageT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

/**
 * "Always approve…" / "Always reject…" (`AlwaysApproveMenu.tsx`, design
 * c38564eb, founder-validated 3 Dec 2026): the trigger opens a sheet with the
 * two levels the ONE derivation offers (`deriveAlwaysRuleOptions`: this AI,
 * then your AIs, both pod-wide), what still asks, and, for an approve, the
 * opt-in "Also approve the N waiting like this one". The option and rule
 * words are the derivation's (`@synap-core/types`); the sheet's own words are
 * here. A rule set from a request is taken back in Settings › How I review, which
 * lists the "your AIs" rows too, or in Exceptions.
 * `never.reason` is the rejection reason the AI reads.
 */
export const alwaysEn = {
  "always.trigger": "Always approve…",
  "always.title": "Always approve",
  "always.save": "Approve and save exception",
  "always.alsoWaiting":
    "{n, plural, one {Also approve the other request waiting like this one} other {Also approve the # waiting like this one}}",
  "always.done.body": "From now on: {name}. Take it back in Settings.",
  "always.ruleSaved": "Exception saved",
  "always.ruleFailed": "Approved, but the exception wasn’t saved",
  "always.ruleFailedHint": "The next request like this one will ask you again.",
  "always.editRule": "Edit exception",
  "sheet.levels": "Who it applies to",
  "sheet.cancel": "Cancel",
  "sheet.changeLater": "Change it later in Exceptions",
  "sheet.loading": "Reading what this exception would cover…",
  "sheet.failed": "What this exception would cover couldn’t be read.",
  "sheet.none": "No exception fits this change. Decide it here.",
  "sheet.refused": "No exception can skip this: {sentence}",
  "never.trigger": "Always reject…",
  "never.title": "Always reject",
  "never.save": "Reject and save exception",
  "never.reason":
    "Refused for good: you will not be allowed to make this change again.",
  "never.done.body": "From now on: {name}. Take it back in Settings.",
  "never.ruleFailed": "Nothing changed: the exception wasn’t saved",
  "never.ruleFailedHint": "This request is still waiting for you.",
  "never.rejectFailed": "Refused from now on, but this request is still open",
} as const;

export const alwaysFr: Catalog<typeof alwaysEn> = {
  "always.trigger": "Toujours approuver…",
  "always.title": "Toujours approuver",
  "always.save": "Approuver et enregistrer l’exception",
  "always.alsoWaiting":
    "{n, plural, one {Approuver aussi l’autre demande en attente comme celle-ci} other {Approuver aussi les # en attente comme celle-ci}}",
  "always.done.body":
    "Désormais\u00a0: {name}. Vous pouvez le retirer dans Réglages.",
  "always.ruleSaved": "Exception enregistrée",
  "always.ruleFailed": "Approuvée, mais l’exception n’a pas été enregistrée",
  "always.ruleFailedHint":
    "La prochaine demande comme celle-ci vous sera de nouveau soumise.",
  "always.editRule": "Modifier l’exception",
  "sheet.levels": "À qui elle s’applique",
  "sheet.cancel": "Annuler",
  "sheet.changeLater": "Modifiable ensuite dans Exceptions",
  "sheet.loading": "Lecture de ce que cette exception couvrirait…",
  "sheet.failed": "Ce que cette exception couvrirait n’a pas pu être lu.",
  "sheet.none": "Aucune exception ne convient à ce changement. Décidez-le ici.",
  "sheet.refused": "Aucune exception ne peut éviter ceci\u00a0: {sentence}",
  "never.trigger": "Toujours rejeter…",
  "never.title": "Toujours rejeter",
  "never.save": "Rejeter et enregistrer l’exception",
  "never.reason":
    "Refusé définitivement\u00a0: vous ne pourrez plus faire ce changement.",
  "never.done.body":
    "Désormais\u00a0: {name}. Vous pouvez le retirer dans Réglages.",
  "never.ruleFailed":
    "Rien n’a changé\u00a0: l’exception n’a pas été enregistrée",
  "never.ruleFailedHint": "Cette demande vous attend toujours.",
  "never.rejectFailed": "Refusé désormais, mais cette demande reste ouverte",
};

/** The "Approve & always…" and "Reject & never…" menus' translator, in the ambient catalog locale. */
export function alwaysApproveT() {
  return createT(ambientCatalogLocale(), { en: alwaysEn, fr: alwaysFr });
}
