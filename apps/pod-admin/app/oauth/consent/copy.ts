/**
 * The words of the app consent (design A: "It can", "In", "It changes
 * things in"), its short ask and the app page's access lines, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review. Names (an app's, a space's) and the
 * developer's reasons are content: they are passed in, never translated.
 * Every place phrase ("in Builder", "everywhere in your pod") is a message
 * here, so no English is ever injected into a French sentence.
 */
import { grantKindLabel } from "@synap-core/types/grants";
import {
  hasVocabularyNoun,
  resolveOAuthScopeLabel,
} from "@synap-core/types/vocabulary";
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "eyebrow.connection": "Connection request",
  "eyebrow.access": "Access request",
  "tier.verified": "Synap app",
  "tier.unverified": "Unverified app",
  "who.callsItself": "Calls itself “{name}”.",
  "who.podAs": "To your pod {host}, as {identity}.",
  "who.pod": "To your pod {host}.",
  "who.yourPod": "To your pod.",
  "title.connect": "Connect {name} to your pod?",
  "title.confirm": "Confirm {name}’s access",
  "line.can": "It can",
  "line.in": "In",
  "line.write": "It changes things in",
  "door.review": "Review",
  "door.change": "Change",
  "door.pick": "Pick",
  "mark.changed": "Changed",
  "mark.unchanged": "Unchanged",
  "mark.new": "New",
  "level.mixed": "Mixed",
  "can.nothing": "Nothing yet",
  "can.records":
    "{n, plural, one {records (# kind)} other {records (# kinds)}}",
  "can.more": "{n, plural, one {# more} other {# more}}",
  "can.notDecide": "{what}: off (it asked)",
  "can.onlyPicked":
    "Not included with every space: {names}. The app named none of your spaces for them; pick spaces to include them.",
  "list.and": " and ",
  "list.or": ", or ",
  "place.in": "in {name}",
  "place.inProject": "in project {name}",
  "place.project": "project {name}",
  "place.everywhere": "everywhere in your pod",
  "place.everyProject": "in every project",
  "place.goneSpace": "a space you no longer see",
  "place.goneProject": "a project you no longer see",
  "headline.sees": "Sees {what} {where}.",
  "headline.seesEverywhere": "Sees {what} everywhere in your pod.",
  "headline.seesEverywhereAndIn":
    "Sees {what} everywhere in your pod, and {pinned} only in {where}.",
  "headline.changes": "Changes {what} in {where}.",
  "headline.changesPick": "Wants to change {what} (pick where).",
  "headline.nothing": "Nothing is given yet.",
  "write.pickWhere": "Pick where",
  "write.undeclared": "{name} declared no space for its changes.",
  "sheet.can": "What it can do",
  "sheet.canHint":
    "Turn off anything you don’t want. It has to ask you again to get it back.",
  "sheet.in": "Where it can look",
  "sheet.write": "Where it can make changes",
  "sheet.done": "Done",
  "sheet.cancel": "Cancel",
  "sheet.save": "Save",
  "sheet.close": "Close",
  "fine.toggle": "Fine-tune",
  "fine.label": "{object}: each permission",
  "in.spaces": "Spaces",
  "in.allSpaces": "All spaces",
  "in.allSpacesHint": "Includes spaces you create later.",
  "in.pickSpaces": "Only the spaces I pick",
  "in.projects": "Projects",
  "in.allProjects": "All projects",
  "in.allProjectsHint": "Includes projects you create later.",
  "in.allProjectsNoneYet":
    "You have no projects yet. This includes the ones you create later.",
  "in.pickProjects": "Only the projects I pick",
  "in.noProjects": "No projects",
  "in.allIncludesProjects":
    "Every project is included: “All spaces” already reaches records filed in a project, and ones outside any space.",
  "in.everyProject": "every project, including new ones",
  "in.notEverywhere":
    "With all spaces it still cannot see {names}: the app named none of your spaces for them, so they hold only in spaces you pick.",
  "in.pinnedAcross": "Across all your spaces: {reads}.",
  "in.pinnedOnly": "Only in {spaces}: {reads}.",
  "in.nowhere": "Nowhere yet",
  "in.every": "Every space and every project, including ones you create later",
  "in.union":
    "It reaches a record when it is in a space you picked, or filed in a project you picked. A project’s records outside your picked spaces are included.",
  "write.spaces": "Spaces it can change things in",
  "write.projects": "Projects it can change things in",
  "write.asked": "Asked",
  "write.viewOnly":
    "{names} {n, plural, one {isn’t listed: you can only view it.} other {aren’t listed: you can only view them.}}",
  "write.noEverywhere":
    "Pick each place. There is no “everywhere” for changes.",
  "write.noPlace": "You have no space where it could make changes.",
  "kinds.count": "{n, plural, one {# kind} other {# kinds}}",
  "kinds.all":
    "{n, plural, one {The # kind it asked for} other {All # kinds it asked for}}",
  "kinds.someOn": "{on} of {n} on",
  "kinds.label": "Kinds of records",
  "kinds.access": "{kind}: access",
  "kinds.podWide":
    "{names}: kept across your whole pod, not in one space. In the spaces you pick it reaches them only through a role there, or when they were filed there.",
  "reason.prefix": "Its reason:",
  "dev.toggle": "Details for developers",
  "reconsent.title":
    "{n, plural, one {# change to confirm} other {# changes to confirm}}",
  "reconsent.body":
    "{name}’s access needs a quick check: {n, plural, one {one thing would} other {# things would}} reach a bit further. Nothing changes until you confirm.",
  "reconsent.nowWas": "now {now} (was {was})",
  "reconsent.turnedOff": "turned off",
  "reconsent.undo": "Undo",
  "reconsent.rest": "Everything else stays as you allowed it.",
  "reconsent.new":
    "{n, plural, one {# new request} other {# new requests}} since you last allowed",
  "reconsent.allowNew": "Allow the new ones",
  "reconsent.wider": "Wider",
  "reconsent.narrower": "Narrower",
  "reconsent.keepKinds":
    "{n, plural, one {Keep to the # kind} other {Keep to the # kinds}}",
  "reconsent.turnOffEverywhere": "Turn {what} off everywhere",
  "reconsent.noLonger": "no longer {where}",
  "reconsent.nowhere": "nowhere",
  "cant.title":
    "{n, plural, one {It also asked for # thing you can’t give} other {It also asked for # things you can’t give}}",
  "cant.notGiven": "Not given",
  "cant.rest":
    "It still connects with the rest. If it needs these, it will tell you.",
  "cant.ignored": "Apps are never given this.",
  "cant.noWriteSpace":
    "You have no space where you can let it make this change.",
  "cant.noReadSpace": "You have no space where you can let it see this.",
  "create.none":
    "Create a space in Synap (or ask for edit rights in one), then reload this page.",
  "create.offer": "Create a space it can work in:",
  "create.from": "Create a space from “{name}”",
  "create.proposed":
    "Creating the space was sent for review. Approve it, then reload this page.",
  "create.refused": "This space can’t be created here.",
  "facts.sendsBack": "Sends you back to",
  "facts.firstSeen": "First seen",
  "act.allow": "Allow",
  "act.decline": "Decline",
  "act.confirm": "Confirm",
  "act.notNow": "Not now",
  "act.tryAgain": "Try again",
  "allowFailed.title": "Couldn’t connect {name}",
  "allowFailed.hint": "Nothing was given. Your choices are kept.",
  "revoke.before": "You can change or revoke it any time from",
  "revoke.link": "Connected",
  "revoke.after":
    ". Revoking there stops it in every browser, not just this one.",
  "loading.label": "Loading what this app asks for",
  "readFailed.title": "Couldn’t read what this app asks for",
  "readFailed.hint": "Your pod did not answer. Nothing was given.",
  "readFailed.decline": "Decline and go back",
  "blocked.noSpace": "You have no space to give it yet.",
  "blocked.nothing": "Turn on at least one thing it asks for.",
  "blocked.onlyPicked":
    "{names} can only be given in spaces you pick: pick spaces under In, or turn on something else.",
  "blocked.writeOrView":
    "Pick where it can make changes, or set {names} to {level}.",
  "blocked.write": "Pick where it can make changes.",
  "blocked.read": "Pick at least one space or project it can work in.",
  "ask.title":
    "{name} asks for {n, plural, one {one more thing} other {# more things}}",
  "ask.line": "{what} {where}",
  "ask.stays":
    "Asking for more never changes where it works. To change that, open",
  "ask.page": "its page",
  "ask.pickFor": "Pick where it can make this change",
  "ask.newChoice": "It changes nothing yet, so this is a new choice.",
  "ask.withinIn": "Only places it can already look in are listed.",
  "ask.blocked": "Pick at least one place for it.",
  "ask.unavailableBlocked":
    "Part of this ask is somewhere it doesn’t work yet: connect it again to choose its places.",
  "ask.unavailable":
    "It also asked for something none of your spaces can hold; that part is left out.",
  "ask.keeps": "What it already has stays as it is.",
  "connected.needsReview": "Needs your review",
  "page.heading": "Access",
  "page.applies":
    "A change applies now: its current access stops, and the next one carries what you saved. It can never get more than it asked for; to give more, it asks again.",
  "page.offerFailed": "Couldn’t read what it asked for. Nothing was changed.",
  "page.nothing": "It has no access yet.",
  "page.confirmHere":
    "Synap now keeps one “where” per app. Below is its access in that form; nothing changes until you confirm it here, or at its next sign-in.",
  "page.saved": "Access changed",
  "page.saveFailed": "Couldn’t change its access",
  "page.undoChanged": "It changed since, so nothing was undone.",
  "page.undone": "Change undone",
  "page.unsaved": "You have unsaved changes.",
  "page.discard": "Discard",
  "page.keepEditing": "Keep editing",
  "page.revokeInstead": "To take everything away, revoke it.",
  "page.confirmLaterTitle": "One thing to confirm",
  "podApproved.connecting": "Connecting {name}…",
  "podApproved.why":
    "Your pod admin approved it for everyone here. It works only in your own spaces.",
  "podApproved.remembered":
    "You already allowed it. Signing in is enough, with the same access as before.",
  "podApproved.lapsed":
    "Your pod admin approved this app, but it changed since. Review it yourself, or ask them to look at it again.",
  "firstParty.eyebrow": "Sign-in request",
  "firstParty.confirm": "Confirm it's you",
  "firstParty.title": "Sign in to {name}",
  "firstParty.computer": "On this computer",
  "firstParty.phone": "On your phone",
  "firstParty.to": ", to {host}",
  "firstParty.as": " as {identity}",
  "firstParty.signedIn": "{name} is already signed in.",
  "firstParty.willAct": "{name} will act as you.",
  "firstParty.noteConfirm":
    "It asks before it changes a key, a connection or a secret. Only continue if you just asked {name} to do that.",
  "firstParty.noteSignIn":
    "It can do whatever you are allowed to do. Only continue if you just opened {name} and asked it to sign in.",
  "firstParty.publishedBy": "Published by",
  "firstParty.thisComputer": "This computer",
  "firstParty.signIn": "Sign in",
  "firstParty.signOutBefore": "You can sign it out any time from",
  "firstParty.signOutLink": "Signed-in apps",
  "generic.signIn": "Sign in to {name}",
  "generic.connect": "Connect {name}",
  "generic.anApp": "an application",
  "generic.asks": "It is asking to connect to your Synap pod.",
  "row.application": "Application",
  "row.registered": "Registered",
  "row.registeredBy": "Registered by",
  "row.actsAsYou": "It will act as you",
  "row.willBeAbleTo": "It will be able to",
  "revoke.generic": "You can revoke this connection at any time from",
  "invalid.title": "This authorization request isn't valid",
  "invalid.requester": "the app that sent you here",
  "invalid.hint.podApp":
    "Close this tab, go back to the app's website and connect again. A fresh request will carry valid details.",
  "invalid.hint.signIn":
    "Close this tab, go back to the app and sign in again. A fresh request will carry valid details.",
  "invalid.hint.firstParty":
    "Close this tab and sign in again from {name}. A fresh request will carry valid details.",
  "invalid.hint.mcp":
    "Close this tab and start the connection again from Claude. A fresh request will carry valid details.",
  "denied.title": "Declined",
  "denied.kept":
    "Nothing was added; what it already has stays. You can close this tab.",
  "denied.none": "Nothing was connected. You can close this tab.",
  "failed.title": "Couldn't complete the authorization",
  "reconfirm.title": "Confirming it's you…",
  "reconfirm.body": "Taking you to sign in again. You come back here after.",
  "podCred.title": "Confirm with your password or passkey",
  "podCred.why":
    "{name} asks you to confirm it's you. Synap Cloud can't confirm that here, because it can sign you in without asking.",
  "podCred.cloudOnly":
    "Only sign in with Synap Cloud? Make the change from this console, in your browser.",
  "podCred.button": "Use your password or passkey",
  "reach.spaces":
    "It sees what a member of these spaces sees: what is stored there, plus the people, companies and other records of your pod that have a role there or were filed there.",
  "reach.pod":
    "It reads these in every space and outside any space, as you can. It cannot change them.",
  "reach.podPlace":
    "It changes things in your pod that belong to no space, as you can.",
  "reach.unbounded":
    "It reaches anything you can reach in your pod, as you can.",
  "reach.projects":
    "It sees what is filed in these projects, in any space, as you can see it.",
  "decide.labelPerson": "Decide for you",
  "decide.labelAgent": "Act, after your review",
  "decide.levelPerson": "Let it decide for you",
  "decide.levelAgent": "Let it ask to act, after your review",
  "decide.fullPerson":
    "Everything you can do in these spaces, approving included, as you",
  "decide.fullAgent":
    "Everything you can do in these spaces, each change sent to you for review first. It never approves or rejects for you",
  "decide.asks": "{actions}, each sent to you for review first",
  "decide.never": "It never approves or rejects for you",
  "decide.onReview": "{actions} a change waiting for your review, as you",
  "decide.asYou": "{actions}, as you",
  "object.reviewQueue": "Changes waiting for your review",
  "object.everything": "Everything",
  "object.alsoSee": "It can also see",
  "object.fullAccess": "Full access",
  "object.records": "Records",
  "podWide.note":
    "{label} kept across your whole pod, not in one space, reach it only through a role in a space you give it, or when filed there.",
  "scope.mcp.read": "Read your entities, documents, and relations",
  "scope.mcp.write":
    "Create and update things in your pod — every write still goes through your workspace's AI governance as a proposal you review",
  "signIn.registeredByMember": "a member of this pod",
  "signIn.cannot": "It cannot {list}.",
  "signIn.cannot.delete": "delete",
  "signIn.cannot.keys": "manage keys",
  "signIn.cannot.approve": "approve changes",
  "signIn.cannot.approveOutside": "approve outside these spaces",
  "signIn.cannot.see":
    "see anything outside what a member of these spaces sees",
  "signIn.cannot.seeMore":
    "see anything else outside what a member of these spaces sees",
  "signIn.note":
    "What you do in {name} is saved as you, right away — not sent for review. You stay signed in for {days, plural, one {# day} other {# days}}, and you can sign it out any time from Connected.",
  "actsAs.cannot": "It cannot {list}.",
  "actsAs.cannot.approve": "approve changes",
  "actsAs.cannot.delete": "delete",
  "actsAs.cannot.keys": "create keys",
  "actsAs.note":
    "What you do in {name} is saved as you, right away — not sent for review{approving}. {cannot} You can sign it out any time from Connected.",
  "actsAs.approving": ", approving changes included",
  "actsAs.noteTrusted":
    "{name} acts as you. What you do in it is saved as you, right away. When it suggests a change for you to look over, you approve it on Synap with a tap; the app itself can never approve. {cannot} You can sign it out any time from Connected.",
  "refusal.pod_unconfigured":
    "This pod is not configured with a canonical PUBLIC_URL",
  "refusal.client_id_missing": "client_id is required",
  "refusal.unknown_client": "Unknown client_id",
  "refusal.app_cannot_sign_in":
    "This app cannot sign anyone in on this pod: it is not approved here, or its owner has not registered where to send you back.",
  "refusal.unverified_apps_off":
    "This pod's admin has turned off apps that are not Synap apps, so {app} cannot connect. Ask your pod admin to allow unverified apps.",
  "refusal.app_not_approved":
    "This pod's admin allows only the apps they approved, so {app} cannot connect. Ask your pod admin to approve it.",
  "refusal.app_description_unreadable":
    "This app's description could not be read.",
  "refusal.redirect_uri_missing": "redirect_uri is required",
  "refusal.redirect_uri_mismatch":
    "redirect_uri does not match a registered redirect URI for this client",
  "refusal.no_shared_space":
    "You are not in any space {app} was approved for, so it cannot act as you here.",
  "refusal.no_pod_access":
    "You're in no open space on this pod, so {app} can't connect for you. Ask a pod admin to add you first.",
  "refusal.nothing_to_give":
    "This app asks for something you cannot give it: none of your spaces can hold it.",
  "refusal.grant_changed":
    "What {app} may do changed since this page was shown — review it again.",
  "refusal.app_not_for_you":
    "{app} was registered by a member of this pod who is not an administrator, so only that member can sign in to it.",
  "refusal.thisApp": "this app",
  "signIn.headline": "It will act as you {where}.",
  "signIn.place": "in {name}",
  "signIn.placeWhole": "across the whole pod",
  "refusal.approval_changed":
    "{app}'s approval for this pod changed since this page was shown — review it again.",
  "refusal.connection_ended":
    "{app}'s connection ended while you signed in — connect it again.",
  "refusal.nothing_declared":
    "This app asks for nothing a pod app can be given (it declared no permission it requested).",
  "signIn.wholeAccount": "The whole pod",
  "object.assistantWork": "Jobs",
  "actsAs.deleting": "deleting, ",
  "actsAs.noteUntrustedAsks":
    "If you turn on approving everyday changes with a tap, it takes effect only once an admin of this pod trusts {name}.",
  "actsAs.noteTrustedAsks":
    "{name} acts as you. What you do in it is saved as you, right away. When it suggests a change for you to look over, you approve it on Synap with a tap. If you turn it on, you can approve everyday changes with a tap in {name}. Sending, {deleting}sharing or paying always goes through Synap's own page. {cannot} You can sign it out any time from Connected.",
} as const;

export const fr: Catalog<typeof en> = {
  "eyebrow.connection": "Demande de connexion",
  "eyebrow.access": "Demande d’accès",
  "tier.verified": "Application Synap",
  "tier.unverified": "Application non vérifiée",
  "who.callsItself": "Se présente comme « {name} ».",
  "who.podAs": "Vers le compte {host}, en tant que {identity}.",
  "who.pod": "Vers le compte {host}.",
  "who.yourPod": "Vers ce compte.",
  "title.connect": "Connecter {name} à ce compte ?",
  "title.confirm": "Confirmer l’accès de {name}",
  "line.can": "Elle peut",
  "line.in": "Dans",
  "line.write": "Elle modifie dans",
  "door.review": "Vérifier",
  "door.change": "Changer",
  "door.pick": "Choisir",
  "mark.changed": "Modifié",
  "mark.unchanged": "Inchangé",
  "mark.new": "Nouveau",
  "level.mixed": "Mixte",
  "can.nothing": "Rien pour l’instant",
  "can.records":
    "{n, plural, one {des fiches (# type)} other {des fiches (# types)}}",
  "can.more":
    "{n, plural, one {# autre type d’information} other {# autres types d’informations}}",
  "can.notDecide": "{what} : désactivé (demandé), à activer si vous le voulez",
  "can.onlyPicked":
    "Pas inclus avec tous les espaces : {names}. L’application n’a nommé aucun de vos espaces pour eux ; choisissez des espaces pour les inclure.",
  "list.and": " et ",
  "list.or": ", ou ",
  "place.in": "dans {name}",
  "place.inProject": "dans le projet {name}",
  "place.project": "le projet {name}",
  "place.everywhere": "partout dans le compte",
  "place.everyProject": "dans chaque projet",
  "place.goneSpace": "un espace que vous ne voyez plus",
  "place.goneProject": "un projet que vous ne voyez plus",
  "headline.sees": "Peut voir : {what} {where}.",
  "headline.seesEverywhere": "Peut voir : {what} partout dans le compte.",
  "headline.seesEverywhereAndIn":
    "Peut voir : {what} partout dans le compte, et {pinned} seulement dans {where}.",
  "headline.changes": "Modifie : {what} dans {where}.",
  "headline.changesPick": "Veut modifier : {what} (choisissez où).",
  "headline.nothing": "Rien n’est encore accordé.",
  "write.pickWhere": "Choisir où",
  "write.undeclared": "{name} n’a déclaré aucun espace pour ses modifications.",
  "sheet.can": "Ce qu’elle peut faire",
  "sheet.canHint":
    "Désactivez ce que vous ne voulez pas. L’application devra vous le redemander.",
  "sheet.in": "Où elle peut regarder",
  "sheet.write": "Où elle peut faire des modifications",
  "sheet.done": "Terminé",
  "sheet.cancel": "Annuler",
  "sheet.save": "Enregistrer",
  "sheet.close": "Fermer",
  "fine.toggle": "Choisir chaque droit",
  "fine.label": "{object} : chaque permission",
  "in.spaces": "Espaces",
  "in.allSpaces": "Tous les espaces",
  "in.allSpacesHint": "Y compris les espaces que vous créerez.",
  "in.pickSpaces": "Seulement les espaces que je choisis",
  "in.projects": "Projets",
  "in.allProjects": "Tous les projets",
  "in.allProjectsHint": "Y compris les projets que vous créerez.",
  "in.allProjectsNoneYet":
    "Vous n’avez pas encore de projet. Cela inclut ceux que vous créerez.",
  "in.pickProjects": "Seulement les projets que je choisis",
  "in.noProjects": "Aucun projet",
  "in.allIncludesProjects":
    "Chaque projet est inclus : « Tous les espaces » atteint déjà les fiches classées dans un projet, et celles hors de tout espace.",
  "in.everyProject": "chaque projet, y compris les nouveaux",
  "in.notEverywhere":
    "Avec tous les espaces, elle ne voit toujours pas {names} : l’application n’a nommé aucun de vos espaces pour eux, ils ne valent donc que dans les espaces que vous choisissez.",
  "in.pinnedAcross": "Dans tous vos espaces : {reads}.",
  "in.pinnedOnly": "Seulement dans {spaces} : {reads}.",
  "in.nowhere": "Nulle part pour l’instant",
  "in.every": "Chaque espace et chaque projet, y compris ceux que vous créerez",
  "in.union":
    "Elle atteint une fiche lorsqu’elle est dans un espace choisi, ou classée dans un projet choisi. Les fiches d’un projet hors de vos espaces choisis sont incluses.",
  "write.spaces": "Espaces où elle peut modifier",
  "write.projects": "Projets où elle peut modifier",
  "write.asked": "Demandé",
  "write.viewOnly":
    "{names} {n, plural, one {n’apparaît pas : vous pouvez seulement le consulter.} other {n’apparaissent pas : vous pouvez seulement les consulter.}}",
  "write.noEverywhere":
    "Choisissez chaque lieu. Il n’y a pas de « partout » pour les modifications.",
  "write.noPlace":
    "Vous n’avez aucun espace où elle pourrait faire des modifications.",
  "kinds.count": "{n, plural, one {# type} other {# types}}",
  "kinds.all":
    "{n, plural, one {Le # type demandé} other {Les # types demandés}}",
  "kinds.someOn": "{on} sur {n} activés",
  "kinds.label": "Types de fiches",
  "kinds.access": "{kind} : accès",
  "kinds.podWide":
    "{names} : gardés dans tout le compte, pas dans un espace. Dans les espaces choisis, elle ne les atteint que par un rôle dans l’espace, ou s’ils y ont été classés.",
  "reason.prefix": "Sa raison :",
  "dev.toggle": "Détails pour les développeurs",
  "reconsent.title":
    "{n, plural, one {# modification à confirmer} other {# modifications à confirmer}}",
  "reconsent.body":
    "L’accès de {name} demande une vérification rapide : {n, plural, one {un point irait} other {# points iraient}} un peu plus loin. Rien ne change avant votre confirmation.",
  "reconsent.nowWas": "désormais {now} (avant : {was})",
  "reconsent.turnedOff": "désactivé",
  "reconsent.undo": "Rétablir",
  "reconsent.rest": "Tout le reste reste comme vous l’aviez autorisé.",
  "reconsent.new":
    "{n, plural, one {# nouvelle demande} other {# nouvelles demandes}} depuis votre dernière autorisation",
  "reconsent.allowNew": "Autoriser les nouveautés",
  "reconsent.wider": "Plus large",
  "reconsent.narrower": "Plus étroit",
  "reconsent.keepKinds":
    "{n, plural, one {S’en tenir au # type} other {S’en tenir aux # types}}",
  "reconsent.turnOffEverywhere": "Désactiver partout : {what}",
  "reconsent.noLonger": "ne vaut plus {where}",
  "reconsent.nowhere": "nulle part",
  "cant.title":
    "{n, plural, one {Elle a aussi demandé # chose que vous ne pouvez pas donner} other {Elle a aussi demandé # choses que vous ne pouvez pas donner}}",
  "cant.notGiven": "Non accordé",
  "cant.rest":
    "Elle se connecte quand même avec le reste. Si elle en a besoin, elle vous le dira.",
  "cant.ignored": "Les applications ne reçoivent jamais cela.",
  "cant.noWriteSpace":
    "Vous n’avez aucun espace où vous pouvez la laisser faire cette modification.",
  "cant.noReadSpace":
    "Vous n’avez aucun espace où vous pouvez la laisser voir cela.",
  "create.none":
    "Créez un espace dans Synap (ou demandez des droits de modification sur un espace), puis rechargez cette page.",
  "create.offer": "Créez un espace où elle peut travailler :",
  "create.from": "Créer un espace à partir de « {name} »",
  "create.proposed":
    "La création de l’espace a été envoyée pour vérification. Approuvez-la, puis rechargez cette page.",
  "create.refused": "Cet espace ne peut pas être créé ici.",
  "facts.sendsBack": "Vous renvoie vers",
  "facts.firstSeen": "Première visite",
  "act.allow": "Autoriser",
  "act.decline": "Refuser",
  "act.confirm": "Confirmer",
  "act.notNow": "Pas maintenant",
  "act.tryAgain": "Réessayer",
  "allowFailed.title": "Impossible de connecter {name}",
  "allowFailed.hint": "Rien n’a été accordé. Vos choix sont gardés.",
  "revoke.before":
    "Vous pouvez changer ou retirer cet accès à tout moment dans",
  "revoke.link": "Apps connectées",
  "revoke.after": ". Le retrait vaut pour toutes vos connexions.",
  "loading.label": "Chargement de ce que cette application demande",
  "readFailed.title": "Impossible de lire ce que cette application demande",
  "readFailed.hint": "Le compte n’a pas répondu. Rien n’a été accordé.",
  "readFailed.decline": "Refuser et revenir",
  "blocked.noSpace": "Vous n’avez pas encore d’espace à lui donner.",
  "blocked.nothing": "Activez au moins une chose qu’elle demande.",
  "blocked.onlyPicked":
    "{names} ne peuvent être donnés que dans les espaces choisis : choisissez des espaces sous Dans, ou activez autre chose.",
  "blocked.writeOrView":
    "Choisissez où elle peut faire des modifications, ou réglez {names} sur {level}.",
  "blocked.write": "Choisissez où elle peut faire des modifications.",
  "blocked.read":
    "Choisissez au moins un espace ou un projet où elle peut travailler.",
  "ask.title":
    "{name} demande {n, plural, one {une chose de plus} other {# choses de plus}}",
  "ask.line": "{what} {where}",
  "ask.stays":
    "Demander plus ne change jamais où elle travaille. Pour changer cela, ouvrez",
  "ask.page": "sa page",
  "ask.pickFor": "Choisissez où elle peut faire cette modification",
  "ask.newChoice":
    "Elle ne modifie rien pour l’instant, c’est donc un nouveau choix.",
  "ask.withinIn": "Seuls les lieux où elle peut déjà regarder sont proposés.",
  "ask.blocked": "Choisissez au moins un lieu.",
  "ask.unavailableBlocked":
    "Une partie de cette demande vise un lieu où elle ne travaille pas encore : reconnectez-la pour choisir ses lieux.",
  "ask.unavailable":
    "Elle a aussi demandé quelque chose qu’aucun de vos espaces ne peut accueillir ; cette partie est laissée de côté.",
  "ask.keeps": "Ce qu’elle a déjà reste tel quel.",
  "connected.needsReview": "À vérifier",
  "page.heading": "Accès",
  "page.applies":
    "Une modification s’applique tout de suite : son accès actuel s’arrête, et le suivant contient ce que vous avez enregistré. Elle ne peut jamais obtenir plus que ce qu’elle a demandé ; pour donner plus, elle redemande.",
  "page.offerFailed":
    "Impossible de lire ce qu’elle a demandé. Rien n’a été modifié.",
  "page.nothing": "Elle n’a encore aucun accès.",
  "page.confirmHere":
    "Synap garde désormais un seul « où » par application. Voici son accès sous cette forme ; rien ne change avant votre confirmation ici, ou à sa prochaine connexion.",
  "page.saved": "Accès modifié",
  "page.saveFailed": "Impossible de modifier son accès",
  "page.undoChanged": "Elle a changé depuis, rien n’a donc été annulé.",
  "page.undone": "Modification annulée",
  "page.unsaved": "Vous avez des modifications non enregistrées.",
  "page.discard": "Abandonner",
  "page.keepEditing": "Continuer",
  "page.revokeInstead": "Pour tout retirer, révoquez-le.",
  "page.confirmLaterTitle": "Un point à confirmer",
  "podApproved.connecting": "Connexion de {name}…",
  "podApproved.why":
    "L’administrateur du compte l’a approuvée pour tout le monde ici. Elle n’agit que dans vos propres espaces.",
  "podApproved.remembered":
    "Vous l’avez déjà autorisée. Se connecter suffit, avec le même accès qu’avant.",
  "podApproved.lapsed":
    "L’administrateur du compte a approuvé cette application, mais elle a changé depuis. Vérifiez-la vous-même, ou demandez-lui de la revoir.",
  "firstParty.eyebrow": "Demande de connexion",
  "firstParty.confirm": "Confirmez que c’est vous",
  "firstParty.title": "Connexion à {name}",
  "firstParty.computer": "Sur cet ordinateur",
  "firstParty.phone": "Sur votre téléphone",
  "firstParty.to": ", vers {host}",
  "firstParty.as": ", en tant que {identity}",
  "firstParty.signedIn": "{name} est déjà connectée.",
  "firstParty.willAct": "{name} agira en votre nom.",
  "firstParty.noteConfirm":
    "Elle demande avant de modifier une clé, une connexion ou un secret. Continuez seulement si vous venez de le demander à {name}.",
  "firstParty.noteSignIn":
    "Elle peut faire tout ce que vous avez le droit de faire. Continuez seulement si vous venez d’ouvrir {name} pour vous connecter.",
  "firstParty.publishedBy": "Publiée par",
  "firstParty.thisComputer": "Cet ordinateur",
  "firstParty.signIn": "Se connecter",
  "firstParty.signOutBefore": "Vous pouvez la déconnecter à tout moment depuis",
  "firstParty.signOutLink": "Apps connectées",
  "generic.signIn": "Connexion à {name}",
  "generic.connect": "Connecter {name}",
  "generic.anApp": "une application",
  "generic.asks": "Elle demande à se connecter à ce compte Synap.",
  "row.application": "Application",
  "row.registered": "Enregistrée",
  "row.registeredBy": "Enregistrée par",
  "row.actsAsYou": "Elle agira en votre nom",
  "row.willBeAbleTo": "Elle pourra",
  "revoke.generic": "Vous pouvez révoquer cette connexion à tout moment depuis",
  "invalid.title": "Cette demande n’est pas valide",
  "invalid.requester": "l’application qui vous a envoyé ici",
  "invalid.hint.podApp":
    "Fermez cet onglet, retournez sur le site de l’application et reconnectez-la. Une nouvelle demande sera valide.",
  "invalid.hint.signIn":
    "Fermez cet onglet, retournez à l’application et reconnectez-vous. Une nouvelle demande sera valide.",
  "invalid.hint.firstParty":
    "Fermez cet onglet et reconnectez-vous depuis {name}. Une nouvelle demande sera valide.",
  "invalid.hint.mcp":
    "Fermez cet onglet et relancez la connexion depuis Claude. Une nouvelle demande sera valide.",
  "denied.title": "Refusée",
  "denied.kept":
    "Rien n’a été ajouté ; ce qu’elle avait déjà reste. Vous pouvez fermer cet onglet.",
  "denied.none": "Rien n’a été connecté. Vous pouvez fermer cet onglet.",
  "failed.title": "L’autorisation n’a pas abouti",
  "reconfirm.title": "Vérification de votre identité…",
  "reconfirm.body": "Vous allez vous reconnecter, puis revenir ici.",
  "podCred.title": "Confirmez avec votre mot de passe ou votre clé d’accès",
  "podCred.why":
    "{name} vous demande de confirmer que c’est vous. Synap Cloud ne peut pas le faire ici : il peut vous connecter sans rien demander.",
  "podCred.cloudOnly":
    "Vous n’utilisez que Synap Cloud ? Faites ce changement depuis cette console, dans votre navigateur.",
  "podCred.button": "Utiliser mon mot de passe ou ma clé d’accès",
  "reach.spaces":
    "Elle voit ce que voit un membre de ces espaces : ce qui y est rangé, et les personnes, entreprises et autres fiches du compte qui y ont un rôle ou y sont classées.",
  "reach.pod":
    "Elle les lit dans tous les espaces et hors de tout espace, avec vos propres droits. Elle ne peut pas les modifier.",
  "reach.podPlace":
    "Elle modifie ce qui, dans le compte, n’est dans aucun espace, avec vos propres droits.",
  "reach.unbounded":
    "Elle atteint tout ce que vous atteignez dans le compte, avec vos propres droits.",
  "reach.projects":
    "Elle voit ce qui est classé dans ces projets, dans n’importe quel espace, avec vos propres droits.",
  "decide.labelPerson": "Décider à votre place",
  "decide.labelAgent": "Agir, après votre validation",
  "decide.levelPerson": "La laisser décider à votre place",
  "decide.levelAgent": "La laisser demander d’agir, après votre validation",
  "decide.fullPerson":
    "Tout ce que vous pouvez faire dans ces espaces, approbations comprises, en votre nom",
  "decide.fullAgent":
    "Tout ce que vous pouvez faire dans ces espaces, chaque modification vous étant d’abord soumise. Elle n’approuve ni ne refuse jamais à votre place",
  "decide.asks": "{actions}, chaque fois après votre validation",
  "decide.never": "Elle n’approuve ni ne refuse jamais à votre place",
  "decide.onReview":
    "{actions} une modification en attente de votre validation, en votre nom",
  "decide.asYou": "{actions}, en votre nom",
  "object.reviewQueue": "Modifications à valider",
  "object.everything": "Tout",
  "object.assistantWork": "Travail de l’assistant",
  "object.alsoSee": "Peut aussi voir",
  "object.fullAccess": "Accès complet",
  "object.records": "Fiches",
  "podWide.note":
    "{label} : rangé dans tout le compte et non dans un espace. L’application n’y accède que par un rôle dans un espace donné, ou si l’élément y est classé.",
  "scope.mcp.read": "Lire vos fiches, documents et liens",
  "scope.mcp.write":
    "Créer et modifier des éléments dans le compte : chaque modification vous est soumise pour validation",
  "signIn.registeredByMember": "un membre du compte",
  "signIn.cannot": "Elle ne peut pas {list}.",
  "signIn.cannot.delete": "supprimer",
  "signIn.cannot.keys": "gérer les clés",
  "signIn.cannot.approve": "approuver des modifications",
  "signIn.cannot.approveOutside": "approuver en dehors de ces espaces",
  "signIn.cannot.see":
    "voir autre chose que ce que voit un membre de ces espaces",
  "signIn.cannot.seeMore":
    "voir quoi que ce soit d’autre en dehors de ce que voit un membre de ces espaces",
  "signIn.note":
    "Ce que vous faites dans {name} est enregistré à votre nom, tout de suite, sans validation. Vous restez connecté {days, plural, one {# jour} other {# jours}} ; vous pouvez la déconnecter à tout moment dans Apps connectées.",
  "actsAs.cannot": "Elle ne peut pas {list}.",
  "actsAs.cannot.approve": "approuver des modifications",
  "actsAs.cannot.delete": "supprimer",
  "actsAs.cannot.keys": "créer des clés",
  "actsAs.note":
    "Ce que vous faites dans {name} est enregistré à votre nom, tout de suite, sans validation{approving}. {cannot} Vous pouvez la déconnecter à tout moment dans Apps connectées.",
  "actsAs.approving": ", approbations comprises",
  "actsAs.noteTrusted":
    "{name} agit en votre nom. Ce que vous y faites est enregistré à votre nom, tout de suite. Quand elle propose une modification à relire, vous l’approuvez d’un geste depuis Synap ; l’application elle-même ne peut jamais approuver. {cannot} Vous pouvez la déconnecter à tout moment dans Apps connectées.",
  "refusal.pod_unconfigured":
    "Ce compte n’a pas d’adresse publique configurée. Prévenez son administrateur.",
  "refusal.client_id_missing":
    "La demande ne dit pas quelle application se connecte.",
  "refusal.unknown_client": "Cette application est inconnue ici.",
  "refusal.app_cannot_sign_in":
    "Cette application ne peut connecter personne ici : elle n’est pas approuvée, ou son propriétaire n’a pas indiqué où vous renvoyer.",
  "refusal.unverified_apps_off":
    "L’administrateur du compte a désactivé les applications qui ne sont pas des applications Synap : {app} ne peut pas se connecter. Demandez-lui d’autoriser les applications non vérifiées.",
  "refusal.app_not_approved":
    "L’administrateur du compte n’autorise que les applications qu’il a approuvées : {app} ne peut pas se connecter. Demandez-lui d’approuver celle-ci.",
  "refusal.app_description_unreadable":
    "La description de cette application n’a pas pu être lue.",
  "refusal.redirect_uri_missing": "La demande ne dit pas où vous renvoyer.",
  "refusal.redirect_uri_mismatch":
    "L’adresse de retour ne correspond à aucune de celles enregistrées pour cette application.",
  "refusal.no_shared_space":
    "Vous n’êtes dans aucun espace pour lequel {app} a été approuvée : elle ne peut pas agir en votre nom ici.",
  "refusal.no_pod_access":
    "Vous n’êtes dans aucun espace ouvert dans ce compte : {app} ne peut pas se connecter pour vous. Demandez d’abord à un administrateur de vous ajouter.",
  "refusal.nothing_to_give":
    "Cette application demande quelque chose que vous ne pouvez pas lui donner : aucun de vos espaces ne peut l’accueillir.",
  "refusal.grant_changed":
    "Ce que {app} peut faire a changé depuis l’affichage de cette page : relisez-le.",
  "refusal.app_not_for_you":
    "{app} a été enregistrée par un membre du compte qui n’est pas administrateur : seul ce membre peut s’y connecter.",
  "refusal.thisApp": "cette application",
  "signIn.headline": "Elle agira en votre nom {where}.",
  "signIn.place": "dans {name}",
  "signIn.placeWhole": "dans tout le compte",
  "refusal.approval_changed":
    "L’approbation de {app} par l’administrateur du compte a changé depuis l’affichage de cette page : relisez-la.",
  "refusal.connection_ended":
    "La connexion de {app} s’est terminée pendant votre connexion : connectez-la de nouveau.",
  "refusal.nothing_declared":
    "Cette application ne demande rien qu’une application du compte puisse recevoir (elle n’a déclaré aucune des permissions demandées).",
  "signIn.wholeAccount": "Tout le compte",
  "actsAs.deleting": "supprimer, ",
  "actsAs.noteUntrustedAsks":
    "Si vous activez l’approbation des modifications courantes d’un geste, elle ne prend effet que lorsqu’un administrateur du compte fait confiance à {name}.",
  "actsAs.noteTrustedAsks":
    "{name} agit en votre nom. Ce que vous y faites est enregistré à votre nom, tout de suite. Quand elle propose une modification à relire, vous l’approuvez d’un geste depuis Synap. Si vous l’activez, vous pouvez approuver les modifications courantes d’un geste dans {name}. Envoyer, {deleting}partager ou payer passe toujours par la page de Synap. {cannot} Vous pouvez la déconnecter à tout moment dans Apps connectées.",
};

/**
 * A scope's words in the reader's language (`mcp.read`, `mcp.write`), else
 * the shared vocabulary's (an unknown scope reads as its token).
 */
export function scopeWords(scope: string): string {
  const key = `scope.${scope}`;
  return key === "scope.mcp.read" || key === "scope.mcp.write"
    ? consentT()(key)
    : resolveOAuthScopeLabel(scope);
}

/**
 * The pod's own names for the kinds the app asks about (`app.kindNames`),
 * set where the page draws, read where a kind is named: a kind a person
 * defined reads as the pod names it, never humanized from its slug. Ambient
 * like the catalog locale.
 */
let podKindNames: Readonly<Record<string, string>> = {};
export function setPodKindNames(
  names: Readonly<Record<string, string>> | undefined
) {
  podKindNames = names ?? {};
}

export const kindNamesNow = () => podKindNames;

/**
 * A kind's words on this screen: the vocabulary's noun, or, for a kind a
 * person defined (no vocabulary noun), the name the pod gives it, quoted as
 * a name a person gave. Own keys only: a kind called `constructor` is just a
 * kind.
 */
export function kindWordsOf(kind: string): string {
  const raw = Object.hasOwn(podKindNames, kind)
    ? podKindNames[kind]
    : undefined;
  if (typeof raw === "string" && !hasVocabularyNoun(kind)) {
    const name = raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    if (name)
      return ambientCatalogLocale() === "fr" ? `« ${name} »` : `“${name}”`;
  }
  return grantKindLabel(kind);
}

/** The consent's translator, in the ambient catalog locale. */
export function consentT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
