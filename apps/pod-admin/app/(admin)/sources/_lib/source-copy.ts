/**
 * The Source page's words (`/sources/<connectionId>`, Sources design be766def
 * §4, slice S5), as catalogs (`@synap-core/types/i18n`): English is the source
 * and the type. DRAFT French ("vous"), awaiting the founder's review. Kind
 * nouns, outcome and phase words come from the vocabulary door, never from
 * here; rule labels, tool names and record titles are content, shown as
 * written.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // Header: one sentence on the state (the chip is the phase's own word).
  "summary.not_started": "Nothing has arrived yet.",
  "summary.fetching": "Bringing in what changed.",
  "summary.review_ready":
    "What it found waits for your review before anything lands.",
  "summary.synced": "Up to date. Last brought in {when}.",
  "summary.synced.never": "Up to date.",
  "summary.paused": "It brings nothing in while paused.",
  // The records inside the records it brings (the songs of each playlist).
  "members.progress":
    "Bringing in {members}: {read} so far, {done} of {known} {parents} done.",
  "members.progressOf":
    "Bringing in {members}: {read} of {announced} so far, {done} of {known} {parents} done.",
  "members.notStarted": "Its {members} have not been read yet.",
  "members.stopped":
    "Some {members} did not come in: {done} of {known} {parents} done.",
  "members.failed":
    "{n, plural, one {# could not be read and is tried again.} other {# could not be read and are tried again.}}",
  // A failure: ONE sentence per remedy, never the raw error (Sources wave
  // 9783abbc, defect 5); the raw text is only behind "Details".
  "failure.reconnect":
    "Its sign-in to {service} no longer works: connect it again.",
  "failure.provider_setup":
    "{service} refuses until something is turned on in its own settings.",
  "failure.provider_setup.member":
    "{service} refuses until something is turned on in its own settings. Ask your pod admin to turn it on.",
  "failure.permission":
    "It needs a permission you can grant: its request waits for you.",
  "failure.choose_space":
    "Several of your spaces can hold what it brings: one must be chosen.",
  "failure.rate_limit":
    "{service} asked to wait. Synap tries again on its own.",
  "failure.rate_limit.until":
    "{service} asked to wait. Synap tries again {when}.",
  "failure.temporary":
    "A temporary problem stopped its last run. Synap tries again on its own.",
  "failure.our_bug":
    "Its last run failed on our side, not yours. Synap tries again on its own.",
  "failure.details": "Details",
  "action.reconnect": "Connect again",
  "action.provider_setup": "Open {service} setup",
  "action.permission": "Review the request",
  // A failure in a list: a few words.
  "remedy.reconnect": "Sign-in no longer works",
  "remedy.provider_setup": "Needs a setting turned on at {service}",
  "remedy.permission": "Needs a permission",
  "remedy.choose_space": "Needs a space to be chosen",
  "remedy.rate_limit": "{service} asked to wait",
  "remedy.temporary": "A temporary problem",
  "remedy.our_bug": "Failed on our side",
  "primary.choose": "Choose what comes in",
  "primary.reviewOne": "Review what waits",
  "primary.reviewMany": "Review {n} waiting",
  "primary.syncAgain": "Sync again",
  "more.openTool": "Open its tool",
  "sync.queued": "A sync is on its way.",
  "sync.debounced": "A sync is already on its way.",
  "sync.failed": "Couldn’t start a sync.",
  "pause.failed": "Couldn’t pause this source.",
  "resume.failed": "Couldn’t resume this source.",
  "read.failed": "Couldn’t read this source.",
  // Kind switch.
  "kinds.label": "What it brings",
  // What comes in.
  "in.title": "What comes in: {kind}",
  "in.skips": "Skips",
  "in.skipsNone": "Nothing: everything comes in",
  "in.landsIn": "Lands in",
  "in.pod": "Your pod: {kinds} belong to the whole pod, every space sees them",
  "in.channel": "Your pod, as conversations: each one keeps its messages",
  "in.unknown": "A space this page cannot read",
  "space.pod": "your pod",
  "in.more": "More about what comes in",
  "in.lastImportDeclined":
    "You declined what its last import found: none of it landed.",
  "in.lastImportOpen": "See what you declined",
  "in.truncated":
    "Its first import stopped at {itemLimit} {kinds}: older ones of the last {windowDays} days were not brought in.",
  "in.continues":
    "Its first import brought in the first {itemLimit} {kinds}. The rest arrives in the next runs.",
  "in.rateLimited":
    "{service} stopped its last run early: some items may have been passed by.",
  // Bring in again from a date (connectors.rereadKind).
  "reread.open": "Bring in again from…",
  "reread.title": "Bring {kinds} in again",
  "reread.body":
    "From the day you pick, it reads {kinds} again. What is already in the pod is matched, never duplicated; your rules still apply.",
  "reread.date": "From",
  "reread.submit": "Bring in again",
  "reread.done": "It brings {kinds} in again from {date}.",
  "reread.failed": "Couldn’t bring it in again.",
  "in.asks": "Asks first",
  "in.asks.yes": "Asks you first",
  "in.asks.no": "Lands without asking",
  "in.edit": "Edit what it skips",
  "in.try": "Try these rules",
  "in.tryFailed": "Couldn’t try the rules.",
  "in.noRules": "Rules can’t filter this kind yet.",
  "in.noRulesWhy":
    "Its tool brings it without a mapping rules can read. Everything of this kind comes in.",
  "in.invite":
    "{tool} suggests skipping: {rules}. You turned these off, so nothing is skipped.",
  "in.rulesFailed": "Couldn’t read the rules of this kind.",
  "in.rulesReadFailed": "Couldn’t read what this source skips.",
  // The dry run's line.
  "trial.line":
    "Tried on the last {read}: {comeIn} come in · {skipped} skipped",
  "trial.byMapping": "its tool’s own rules",
  // The feed.
  "feed.title": "What came in",
  "feed.hint": "Newest first, the last {days} days",
  "feed.outcome": "Outcome",
  "feed.failed": "Couldn’t read what came in.",
  "feed.nextFailed": "Couldn’t read older items.",
  "feed.empty": "Nothing came in during the last {days} days.",
  "feed.emptyWaiting":
    "Nothing yet. What it found waits for your review; once you approve it, each item shows here with what it became.",
  "feed.emptyFiltered": "Nothing with this outcome in the last {days} days.",
  "feed.lastRunSkipped":
    "{n, plural, one {Its last run skipped # item: {parts}} other {Its last run skipped # items: {parts}}}",
  // One part of that line: a record its provider could not read is not a rule.
  "feed.skipPart.unreadable": "{n} couldn’t be read",
  "feed.skipPart.rule": "{n} by {rule}",
  "feed.skipPart.removed":
    "{n, plural, one {# left out because you removed it from the pod} other {# left out because you removed them from the pod}}",
  "feed.unchanged": "Checked {n}, nothing changed",
  "feed.repeats": "Repeats · next {date}",
  "feed.repeatsNoNext": "Repeats",
  "feed.landedIn": "{noun} in {space}",
  "feed.waitingItems":
    "{n, plural, one {# item waits} other {# items wait}} for your review",
  "feed.byRule": "by {rule}",
  "feed.unreadable": "couldn’t be read",
  "feed.removed": "because you removed it from the pod",
  "feed.anItem": "An item",
  "feed.from": "from {sender}",
  "feed.extracted": "taken from an item not kept",
  "feed.gone": "no longer in the pod",
  // The trail (rail).
  "trail.title": "Its trail",
  "trail.close": "Close its trail",
  "trail.cameIn": "Came in",
  "trail.via.sync": "by a sync run",
  "trail.via.first_import": "with the first import you approved",
  "trail.via.review": "with a run that waits for your review",
  "trail.via.intake": "and a rule skipped it",
  "trail.openIn": "Open in {service}",
  "trail.review": "Review it",
  "trail.extracted": "Also made from it",
  "trail.links": "{n, plural, one {# link} other {# links}} drawn between them",
  "trail.truncated": "More were made than one trail shows.",
  "trail.failed": "Couldn’t read its trail.",
  "trail.nothingMore": "Nothing else was made from it.",
  // The rail at rest.
  "rail.reach": "May reach",
  "rail.rules": "Rules",
  "rail.rulesCount": "{n, plural, one {# rule} other {# rules}}",
  "rail.rulesNone": "No rule",
  "rail.connected": "Connected",
  // The rules panel.
  "rules.title": "{kind}: what it skips",
  "rules.suggested": "suggested by its tool",
  "rules.yours": "your rule",
  "rules.edit": "Edit",
  "rules.add": "Add a rule",
  "rules.cancel": "Cancel",
  "rules.save": "Save rules",
  "rules.saved": "Rules saved. The next run applies them.",
  "rules.saveFailed": "Couldn’t save the rules.",
  "rules.empty":
    "Its tool suggests no rule for this kind, and you have none yet.",
  "rules.form.title.new": "New rule",
  "rules.form.title.edit": "Edit rule",
  "rules.form.like": "Works like",
  "rules.form.name": "Name",
  "rules.form.matches": "Matches, one per line (* stands for anything)",
  "rules.form.equals": "Is exactly",
  "rules.form.contains": "Holds",
  "rules.form.present": "Applies whenever it holds a value it tests",
  "rules.form.done": "Keep this rule",
  "rules.form.remove": "Remove",
  "rules.form.needsName": "Give it a name.",
  "rules.form.needsValue": "Fill every value.",
  "rules.noTemplate":
    "None of these rules tests a value you can change, so a new rule can’t start from one.",
  // Disconnect, from the connection's own page.
  "disconnect.title": "Disconnect {name}",
  "disconnect.consequence":
    "Synap stops reading from this account. What it already brought stays in the pod.",
  "disconnect.confirm": "Disconnect",
  "disconnect.done": "Disconnected.",
  "disconnect.alreadyGone":
    "It was already gone on the other side. Removed from your pod.",
  "disconnect.failed": "Couldn’t disconnect it",
  "disconnect.orphanConsequence":
    "Its tool was removed, so this connection brings nothing in. Removing it disconnects the account; what it already brought stays in the pod.",
  "disconnect.orphanItem": "Remove connection",
} as const;

export const fr: Catalog<typeof en> = {
  "summary.not_started": "Rien n’est encore arrivé.",
  "summary.fetching": "Apporte ce qui a changé.",
  "summary.review_ready":
    "Ce qu’elle a trouvé attend votre revue avant que rien n’arrive.",
  "summary.synced": "À jour. Dernier apport {when}.",
  "summary.synced.never": "À jour.",
  "summary.paused": "Elle n’apporte rien tant qu’elle est en pause.",
  "members.progress":
    "Apporte les {members} : {read} pour l’instant. {parents} : {done} sur {known}.",
  "members.progressOf":
    "Apporte les {members} : {read} sur {announced} pour l’instant. {parents} : {done} sur {known}.",
  "members.notStarted": "Pas encore lu : {members}.",
  "members.stopped": "Il manque des {members}. {parents} : {done} sur {known}.",
  "members.failed":
    "{n, plural, one {# n’a pas pu être lu, nouvel essai au prochain passage.} other {# n’ont pas pu être lus, nouvel essai au prochain passage.}}",
  "failure.reconnect":
    "Sa connexion à {service} ne fonctionne plus : connectez-la à nouveau.",
  "failure.provider_setup":
    "{service} refuse tant qu’un réglage n’est pas activé de son côté.",
  "failure.provider_setup.member":
    "{service} refuse tant qu’un réglage n’est pas activé de son côté. Demandez à l’administrateur de votre pod de l’activer.",
  "failure.permission":
    "Il lui faut une permission que vous pouvez accorder : sa demande vous attend.",
  "failure.choose_space":
    "Plusieurs de vos espaces peuvent recevoir ce qu’elle apporte : il faut en choisir un.",
  "failure.rate_limit":
    "{service} a demandé d’attendre. Synap réessaie de lui-même.",
  "failure.rate_limit.until":
    "{service} a demandé d’attendre. Synap réessaie {when}.",
  "failure.temporary":
    "Un problème passager a arrêté son dernier passage. Synap réessaie de lui-même.",
  "failure.our_bug":
    "Son dernier passage a échoué de notre côté, pas du vôtre. Synap réessaie de lui-même.",
  "failure.details": "Détails",
  "action.reconnect": "Connecter à nouveau",
  "action.provider_setup": "Ouvrir les réglages de {service}",
  "action.permission": "Revoir la demande",
  "remedy.reconnect": "La connexion ne fonctionne plus",
  "remedy.provider_setup": "Un réglage à activer chez {service}",
  "remedy.permission": "Une permission manque",
  "remedy.choose_space": "Un espace à choisir",
  "remedy.rate_limit": "{service} a demandé d’attendre",
  "remedy.temporary": "Un problème passager",
  "remedy.our_bug": "Échec de notre côté",
  "primary.choose": "Choisir ce qui arrive",
  "primary.reviewOne": "Revoir ce qui attend",
  "primary.reviewMany": "Revoir les {n} en attente",
  "primary.syncAgain": "Synchroniser à nouveau",
  "more.openTool": "Ouvrir son outil",
  "sync.queued": "Une synchronisation est en route.",
  "sync.debounced": "Une synchronisation est déjà en route.",
  "sync.failed": "Impossible de lancer une synchronisation.",
  "pause.failed": "Impossible de mettre cette source en pause.",
  "resume.failed": "Impossible de reprendre cette source.",
  "read.failed": "Impossible de lire cette source.",
  "kinds.label": "Ce qu’elle apporte",
  "in.title": "Ce qui arrive : {kind}",
  "in.skips": "Ignore",
  "in.skipsNone": "Rien : tout arrive",
  "in.landsIn": "Arrive dans",
  "in.pod":
    "Votre pod : les {kinds} appartiennent à tout le pod, chaque espace les voit",
  "in.channel": "Votre pod, en conversations : chacune garde ses messages",
  "in.unknown": "Un espace que cette page ne peut pas lire",
  "space.pod": "votre pod",
  "in.more": "Plus sur ce qui arrive",
  "in.lastImportDeclined":
    "Vous avez refusé ce que son dernier import a trouvé : rien n’en est arrivé.",
  "in.lastImportOpen": "Voir ce que vous avez refusé",
  "in.truncated":
    "Son premier import s’est arrêté à {itemLimit} {kinds} : les plus anciens des {windowDays} derniers jours n’ont pas été apportés.",
  "in.continues":
    "Son premier import a apporté les {itemLimit} premiers {kinds}. Le reste arrive aux prochains passages.",
  "in.rateLimited":
    "{service} a arrêté son dernier passage plus tôt : des éléments ont pu être sautés.",
  "reread.open": "Apporter à nouveau depuis…",
  "reread.title": "Apporter à nouveau les {kinds}",
  "reread.body":
    "À partir du jour choisi, elle relit les {kinds}. Ce qui est déjà dans le pod est rapproché, jamais dupliqué ; vos règles s’appliquent toujours.",
  "reread.date": "Depuis",
  "reread.submit": "Apporter à nouveau",
  "reread.done": "Elle apporte à nouveau les {kinds} depuis le {date}.",
  "reread.failed": "Impossible de l’apporter à nouveau.",
  "in.asks": "Demande d’abord",
  "in.asks.yes": "Vous demande d’abord",
  "in.asks.no": "Arrive sans demander",
  "in.edit": "Modifier ce qu’elle ignore",
  "in.try": "Essayer ces règles",
  "in.tryFailed": "Impossible d’essayer les règles.",
  "in.noRules": "Les règles ne peuvent pas encore filtrer ce type.",
  "in.noRulesWhy":
    "Son outil l’apporte sans correspondance que les règles savent lire. Tout ce type arrive.",
  "in.invite":
    "{tool} suggère d’ignorer : {rules}. Vous les avez désactivées, rien n’est ignoré.",
  "in.rulesFailed": "Impossible de lire les règles de ce type.",
  "in.rulesReadFailed": "Impossible de lire ce que cette source ignore.",
  "trial.line":
    "Essayé sur les {read} derniers : {comeIn} arrivent · {skipped} ignorés",
  "trial.byMapping": "les règles de son outil",
  "feed.title": "Ce qui est arrivé",
  "feed.hint": "Les plus récents d’abord, sur {days} jours",
  "feed.outcome": "Résultat",
  "feed.failed": "Impossible de lire ce qui est arrivé.",
  "feed.nextFailed": "Impossible de lire les éléments plus anciens.",
  "feed.empty": "Rien n’est arrivé ces {days} derniers jours.",
  "feed.emptyWaiting":
    "Rien pour l’instant. Ce qu’elle a trouvé attend votre revue ; une fois approuvé, chaque élément s’affiche ici avec ce qu’il est devenu.",
  "feed.emptyFiltered": "Rien avec ce résultat ces {days} derniers jours.",
  "feed.lastRunSkipped":
    "{n, plural, one {Son dernier passage a ignoré # élément : {parts}} other {Son dernier passage a ignoré # éléments : {parts}}}",
  "feed.skipPart.unreadable":
    "{n, plural, one {# illisible} other {# illisibles}}",
  "feed.skipPart.rule": "{n} par {rule}",
  "feed.skipPart.removed":
    "{n, plural, one {# laissé de côté car vous l’avez retiré du pod} other {# laissés de côté car vous les avez retirés du pod}}",
  "feed.unchanged": "{n} relus, rien n’a changé",
  "feed.repeats": "Se répète · prochaine le {date}",
  "feed.repeatsNoNext": "Se répète",
  "feed.landedIn": "{noun} dans {space}",
  "feed.waitingItems":
    "{n, plural, one {# élément attend} other {# éléments attendent}} votre revue",
  "feed.byRule": "par {rule}",
  "feed.unreadable": "illisible",
  "feed.removed": "car vous l’avez retiré du pod",
  "feed.anItem": "Un élément",
  "feed.from": "de {sender}",
  "feed.extracted": "tiré d’un élément non gardé",
  "feed.gone": "n’est plus dans le pod",
  "trail.title": "Son parcours",
  "trail.close": "Fermer son parcours",
  "trail.cameIn": "Arrivé",
  "trail.via.sync": "par une synchronisation",
  "trail.via.first_import": "avec le premier import que vous avez approuvé",
  "trail.via.review": "avec un passage qui attend votre revue",
  "trail.via.intake": "et une règle l’a ignoré",
  "trail.openIn": "Ouvrir dans {service}",
  "trail.review": "Le revoir",
  "trail.extracted": "Aussi tiré de lui",
  "trail.links":
    "{n, plural, one {# lien tracé} other {# liens tracés}} entre eux",
  "trail.truncated":
    "Plus d’éléments ont été créés qu’un parcours n’en montre.",
  "trail.failed": "Impossible de lire son parcours.",
  "trail.nothingMore": "Rien d’autre n’en a été tiré.",
  "rail.reach": "Peut atteindre",
  "rail.rules": "Règles",
  "rail.rulesCount": "{n, plural, one {# règle} other {# règles}}",
  "rail.rulesNone": "Aucune règle",
  "rail.connected": "Connectée",
  "rules.title": "{kind} : ce qu’elle ignore",
  "rules.suggested": "suggérée par son outil",
  "rules.yours": "votre règle",
  "rules.edit": "Modifier",
  "rules.add": "Ajouter une règle",
  "rules.cancel": "Annuler",
  "rules.save": "Enregistrer les règles",
  "rules.saved": "Règles enregistrées. Le prochain passage les applique.",
  "rules.saveFailed": "Impossible d’enregistrer les règles.",
  "rules.empty":
    "Son outil ne suggère aucune règle pour ce type, et vous n’en avez pas encore.",
  "rules.form.title.new": "Nouvelle règle",
  "rules.form.title.edit": "Modifier la règle",
  "rules.form.like": "Fonctionne comme",
  "rules.form.name": "Nom",
  "rules.form.matches":
    "Correspond à, un par ligne (* remplace n’importe quoi)",
  "rules.form.equals": "Est exactement",
  "rules.form.contains": "Contient",
  "rules.form.present": "S’applique dès qu’il porte une valeur qu’elle teste",
  "rules.form.done": "Garder cette règle",
  "rules.form.remove": "Retirer",
  "rules.form.needsName": "Donnez-lui un nom.",
  "rules.form.needsValue": "Remplissez chaque valeur.",
  "rules.noTemplate":
    "Aucune de ces règles ne teste une valeur modifiable : une nouvelle règle ne peut partir d’aucune.",
  "disconnect.title": "Déconnecter {name}",
  "disconnect.consequence":
    "Synap cesse de lire ce compte. Ce qu’il a déjà apporté reste dans le pod.",
  "disconnect.confirm": "Déconnecter",
  "disconnect.done": "Déconnectée.",
  "disconnect.alreadyGone":
    "Elle n’existait déjà plus de l’autre côté. Retirée de votre pod.",
  "disconnect.failed": "Impossible de la déconnecter",
  "disconnect.orphanConsequence":
    "Son outil a été retiré : cette connexion n’apporte plus rien. La retirer déconnecte le compte ; ce qu’elle a déjà apporté reste dans le pod.",
  "disconnect.orphanItem": "Retirer la connexion",
};

export const SOURCE_CATALOGS = { en, fr };
