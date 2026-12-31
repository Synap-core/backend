/**
 * The words of the pod's one input (Home's pill and the ⌘K bar): the routes
 * under what was typed and what each answers. Catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // Pod admin's own items in the ⌘K bar (frame contract 59, `host-items.ts`).
  "item.theme.light": "Switch to light mode",
  "item.theme.dark": "Switch to dark mode",
  "item.theme.system": "Use the device’s light or dark mode",
  "item.theme.group": "Appearance",
  "item.theme.keywords": "theme,appearance,mode,light,dark",
  "item.apps": "Your apps",
  "item.pinned": "Pinned",
  "item.asDesktop": "Open as a desktop",
  "item.asDesktop.failed": "Couldn’t open the desktop",
  "group.open": "Open",
  "group.startWork": "Start work",
  "group.keep": "Keep",
  "find.none": "Nothing found for “{words}”.",
  "find.searching": "Searching…",
  "keys.move": "move",
  "keys.open": "open",
  "keys.start": "start",
  "keys.clear": "clear",
  "keys.close": "close",
  "process.run": "Run {name}",
  "process.open": "Open {name}",
  "process.asks": "{reason} · Asks for: {inputs}",
  "process.page": "{reason} · It is started from its page",
  "session.row": "Start work on: {text}",
  "session.line": "A session on this goal; no process is run",
  "session.matchFailed":
    "A session on this goal. Couldn’t look for a matching process.",
  "note.row": "Keep as a note: {text}",
  "note.line": "Saved to your pod as a note",
  working: "Working…",
  "route.run.proposed":
    "Running {name} waits for approval. Nothing runs until it is approved.",
  "route.run.generated": "{name} drafted something for your review.",
  "route.run.alreadyRunning": "{name} is already running.",
  "route.run.draft":
    "{name} is created as a draft. It starts once it is accepted in its job.",
  "route.run.skipped": "{name} did not start: no record was ready for it.",
  "route.run.blocked": "{name} can’t run yet.",
  "route.run.notStarted": "{name} did not start.",
  "route.run.failed": "Couldn’t run the process.",
  "route.session.alreadyOpen": "{name} is already open with the same words.",
  "route.session.failed": "Couldn’t start the job.",
  "route.keep.done": "Kept as a note in your pod.",
  "route.keep.already": "Already in your pod: it matched a note you kept.",
  "route.keep.proposed": "The note waits for approval before it is saved.",
  "route.keep.none": "The note was not saved.",
  "route.keep.failed": "Couldn’t keep the note.",
  "route.door.request": "Open the request",
  "route.door.session": "Open the job",
  "route.door.note": "Open the note",
  "ask.title": "{name} needs",
  "ask.run": "Run",
  "ask.back": "Back",
  // The record a start is about, chosen or created in the same form.
  "ask.record.search":
    "Search or name {objV, select, yes {an {obj}} other {a {obj}}}",
  "ask.record.new": "New {obj}",
  "ask.record.create": "Create “{name}”",
  "ask.record.updated": "Updated {when}",
  "ask.record.untitled": "Untitled",
  "ask.record.sameName": "Already here with this name",
  "ask.record.makeRole":
    "“{name}” is already here as {objV, select, yes {an {obj}} other {a {obj}}}. Make them {roleV, select, yes {an {role}} other {a {role}}} and start?",
  "ask.record.use": "Use “{name}”",
  "ask.record.isItThem":
    "“{name}” is already here as {objV, select, yes {an {obj}} other {a {obj}}}. Is it them?",
  "ask.record.isItThemRole":
    "“{name}” is already here as {objV, select, yes {an {obj}} other {a {obj}}}. Is it them? Start also makes them {roleV, select, yes {an {role}} other {a {role}}}.",
  "ask.record.anyway": "Create “{name}” anyway",
  "ask.record.another": "Create another “{name}”",
  "ask.record.second": "A second {obj} with the same name",
  "ask.record.waiting":
    "A new “{name}” already waits for approval. Creating another makes two.",
  "ask.record.elsewhere":
    "Kept in another space, so a run here can’t use it: {names}.",
  "ask.record.unchecked":
    "Couldn’t fully check whether this name is already here.",
  "ask.record.justMade": "Just created",
  "ask.record.made": "“{name}” was created, but the job did not start.",
  "ask.record.madeTwin":
    "“{name}” was created, and looks like one that was already here. Choose which one to start with.",
  "ask.record.found":
    "{n, plural, =0 {Nothing found} one {# result} other {# results}}",
  "ask.record.none":
    "Nothing here yet. Type a name to create {objV, select, yes {an {obj}} other {a {obj}}}.",
  "ask.record.noMatch": "Nothing has this name yet.",
  "ask.record.more":
    "{n, plural, one {# more: type its name to find it.} other {# more: type a name to find one.}}",
  "ask.record.failed": "The records couldn’t be loaded.",
  "route.record.proposed":
    "“{name}” waits for approval. Start again once it is created.",
  "route.record.roleProposed":
    "Giving “{name}” this role waits for approval. Start again once it is approved.",
  "route.record.roleFailed":
    "Couldn’t give “{name}” this role. Nothing was started.",
  "route.record.failed": "Couldn’t create “{name}”. Nothing was started.",
  // A file attached to the input: it rides on the two routes only.
  "attach.add": "Attach a file",
  "attach.remove": "Remove {name}",
  "attach.with": "{line} · with {name}",
  "attach.noSession":
    "A file needs a space to live in, and work started here has none yet. Keep it as a note.",
  "note.rowFile": "Keep as a note: {name}",
  "attach.picture": "Add a picture",
  "attach.noSpace":
    "This work has no space to keep a picture in. Remove it to send your words.",
  "attach.notPicture": "{name} is not a picture. Pick an image.",
  "attach.empty": "{name} is empty. Pick another file.",
  "attach.tooLarge":
    "{name} is larger than {limit}, the most one attached file can be here.",
  "attach.unreadable": "Couldn’t read {name} on this device.",
  "attach.refused.signIn":
    "Your sign-in has expired. Sign in again, then retry.",
  "attach.refused.space": "You can’t add files to the session’s space.",
  "attach.refused.size": "The pod refused the file: it is larger than {limit}.",
  "attach.refused.type": "This type of file can’t be stored on the pod.",
  "attach.refused.other": "The upload didn’t go through.",
  "route.keep.proposedFile":
    "The note and its file wait for approval before they are saved.",
  "route.keepFile.done": "Kept as a note in your pod, with its file.",
  "route.keepFile.proposed": "The note is kept. Its file waits for approval.",
  "route.keepFile.denied": "The note is kept, but its file was refused.",
  "route.keepFile.failed": "The note is kept, but its file was not saved.",
  "route.session.fileNoSpace":
    "The session started without its file: the session is in no space, so there is nowhere to keep a file.",
  "route.session.fileFailed": "The session started without its file.",
  // Dictating into the input.
  "voice.start": "Dictate",
  "voice.stop": "Stop and write what was said",
  "voice.listening": "Listening…",
  "voice.listeningHint": "Say what you are looking for or what to work on.",
  "voice.writing": "Writing what you said…",
  "voice.denied":
    "The microphone is blocked for this page. Allow it in your browser’s site settings, then try again.",
  "voice.noMicrophone": "No microphone was found on this device.",
  "voice.notStarted": "Couldn’t start recording.",
  "voice.nothingHeard": "Nothing was recorded. Try again.",
  "voice.tooLong":
    "The recording is larger than {limit}, the most that can be turned into text at once. Record a shorter one.",
  "voice.refused.signIn":
    "Your sign-in has expired. Sign in again, then retry.",
  "voice.refused.type": "Your browser’s recording format isn’t supported.",
  "voice.refused.budget":
    "The AI budget is used up. Nothing was turned into text.",
  "voice.refused.notConfigured":
    "Dictation isn’t set up yet. Nothing was turned into text.",
  "voice.refused.cloudOff":
    "Online services are off and dictation isn’t installed here. Nothing was turned into text.",
  "voice.refused.engineBusy":
    "Dictation is busy with another recording. Nothing was turned into text. Try again in a moment.",
  "voice.refused.engineDown":
    "Dictation isn’t answering right now. Nothing was turned into text. Try again in a few minutes.",
  "voice.refused.other": "Couldn’t turn what you said into text. Try again.",
  "voice.empty": "The pod heard no words in the recording.",
} as const;

export const fr: Catalog<typeof en> = {
  "item.theme.light": "Passer en mode clair",
  "item.theme.dark": "Passer en mode sombre",
  "item.theme.system": "Suivre le mode clair ou sombre de l’appareil",
  "item.theme.group": "Apparence",
  "item.theme.keywords": "thème,apparence,mode,clair,sombre",
  "item.apps": "Vos applications",
  "item.pinned": "Épinglé",
  "item.asDesktop": "Ouvrir en bureau",
  "item.asDesktop.failed": "Impossible d’ouvrir le bureau",
  "group.open": "Ouvrir",
  "group.startWork": "Démarrer un travail",
  "group.keep": "Garder",
  "find.none": "Rien trouvé pour « {words} ».",
  "find.searching": "Recherche…",
  "keys.move": "se déplacer",
  "keys.open": "ouvrir",
  "keys.start": "démarrer",
  "keys.clear": "effacer",
  "keys.close": "fermer",
  "process.run": "Lancer {name}",
  "process.open": "Ouvrir {name}",
  "process.asks": "{reason} · Demande : {inputs}",
  "process.page": "{reason} · Se lance depuis sa page",
  "session.row": "Démarrer un travail sur : {text}",
  "session.line": "Une session sur cet objectif ; aucun processus n’est lancé",
  "session.matchFailed":
    "Une session sur cet objectif. Impossible de chercher un processus correspondant.",
  "note.row": "Garder comme note : {text}",
  "note.line": "Enregistrée dans votre pod comme note",
  working: "En cours…",
  "route.run.proposed":
    "Le lancement de {name} attend une approbation. Rien ne démarre avant.",
  "route.run.generated": "{name} a rédigé un brouillon à relire.",
  "route.run.alreadyRunning": "{name} est déjà en cours.",
  "route.run.draft":
    "{name} est créé en brouillon. Il démarre une fois accepté dans son travail.",
  "route.run.skipped":
    "{name} n’a pas démarré : aucun enregistrement n’était prêt.",
  "route.run.blocked": "{name} ne peut pas encore être lancé.",
  "route.run.notStarted": "{name} n’a pas démarré.",
  "route.run.failed": "Impossible de lancer le processus.",
  "route.session.alreadyOpen": "{name} est déjà ouvert avec les mêmes mots.",
  "route.session.failed": "Impossible de démarrer le travail.",
  "route.keep.done": "Gardée comme note dans votre pod.",
  "route.keep.already":
    "Déjà dans votre pod : elle correspond à une note que vous avez gardée.",
  "route.keep.proposed":
    "La note attend une approbation avant d’être enregistrée.",
  "route.keep.none": "La note n’a pas été enregistrée.",
  "route.keep.failed": "Impossible de garder la note.",
  "route.door.request": "Ouvrir la demande",
  "route.door.session": "Ouvrir le travail",
  "route.door.note": "Ouvrir la note",
  "ask.title": "{name} a besoin de",
  "ask.run": "Lancer",
  "ask.back": "Retour",
  "ask.record.search":
    "Chercher ou nommer {objG, select, f {une {obj}} m {un {obj}} other {un élément ({obj})}}",
  "ask.record.new": "À créer : {obj}",
  "ask.record.create": "Créer « {name} »",
  "ask.record.updated": "Modifié {when}",
  "ask.record.untitled": "Sans titre",
  "ask.record.sameName": "Déjà ici avec ce nom",
  "ask.record.makeRole":
    "« {name} » est déjà ici ({obj}). Lui donner le rôle {roleV, select, yes {d’{role}} other {de {role}}} et démarrer ?",
  "ask.record.use": "Utiliser « {name} »",
  "ask.record.isItThem": "« {name} » est déjà ici ({obj}). Est-ce bien cela ?",
  "ask.record.isItThemRole":
    "« {name} » est déjà ici ({obj}). Est-ce bien cela ? Démarrer lui donne aussi le rôle {roleV, select, yes {d’{role}} other {de {role}}}.",
  "ask.record.anyway": "Créer « {name} » quand même",
  "ask.record.another": "Créer un autre « {name} »",
  "ask.record.second": "Un doublon de même nom : {obj}",
  "ask.record.waiting":
    "Un nouveau « {name} » attend déjà une approbation. En créer un autre en ferait deux.",
  "ask.record.elsewhere":
    "Dans un autre espace, donc inutilisable ici : {names}.",
  "ask.record.unchecked":
    "Impossible de vérifier entièrement si ce nom est déjà pris.",
  "ask.record.justMade": "Vient d’être créé",
  "ask.record.made": "« {name} » a été créé, mais le travail n’a pas démarré.",
  "ask.record.madeTwin":
    "« {name} » a été créé et ressemble à un élément déjà présent. Choisissez avec lequel démarrer.",
  "ask.record.found":
    "{n, plural, =0 {Aucun résultat} one {# résultat} other {# résultats}}",
  "ask.record.none":
    "Rien ici pour l’instant. Tapez un nom pour créer {objG, select, f {une {obj}} m {un {obj}} other {un élément ({obj})}}.",
  "ask.record.noMatch": "Rien ne porte encore ce nom.",
  "ask.record.more":
    "{n, plural, one {# autre : tapez son nom pour l’afficher.} other {# autres : tapez un nom pour en trouver un.}}",
  "ask.record.failed": "Les fiches n’ont pas pu être chargées.",
  "route.record.proposed":
    "« {name} » attend une approbation. Recommencez une fois la fiche créée.",
  "route.record.roleProposed":
    "Donner ce rôle à « {name} » attend une approbation. Recommencez une fois approuvé.",
  "route.record.roleFailed":
    "Impossible de donner ce rôle à « {name} ». Rien n’a démarré.",
  "route.record.failed": "Impossible de créer « {name} ». Rien n’a démarré.",
  "attach.add": "Joindre un fichier",
  "attach.remove": "Retirer {name}",
  "attach.with": "{line} · avec {name}",
  "attach.noSession":
    "Un fichier a besoin d’un espace où vivre, et un travail démarré ici n’en a pas encore. Gardez-le comme note.",
  "note.rowFile": "Garder comme note : {name}",
  "attach.picture": "Ajouter une image",
  "attach.noSpace":
    "Ce travail n’a pas d’espace où garder une image. Retirez-la pour envoyer vos mots.",
  "attach.notPicture": "{name} n’est pas une image. Choisissez une image.",
  "attach.empty": "{name} est vide. Choisissez un autre fichier.",
  "attach.tooLarge":
    "{name} dépasse {limit}, le maximum pour un fichier joint ici.",
  "attach.unreadable": "Impossible de lire {name} sur cet appareil.",
  "attach.refused.signIn":
    "Votre session a expiré. Reconnectez-vous, puis réessayez.",
  "attach.refused.space":
    "Vous ne pouvez pas ajouter de fichier dans l’espace de la session.",
  "attach.refused.size": "Le pod a refusé le fichier : il dépasse {limit}.",
  "attach.refused.type":
    "Ce type de fichier ne peut pas être enregistré sur le pod.",
  "attach.refused.other": "L’envoi n’a pas abouti.",
  "route.keep.proposedFile":
    "La note et son fichier attendent une approbation avant d’être enregistrés.",
  "route.keepFile.done": "Gardée comme note dans votre pod, avec son fichier.",
  "route.keepFile.proposed":
    "La note est gardée. Son fichier attend une approbation.",
  "route.keepFile.denied": "La note est gardée, mais son fichier a été refusé.",
  "route.keepFile.failed":
    "La note est gardée, mais son fichier n’a pas été enregistré.",
  "route.session.fileNoSpace":
    "La session a démarré sans son fichier : elle n’est dans aucun espace, il n’y a donc nulle part où garder un fichier.",
  "route.session.fileFailed": "La session a démarré sans son fichier.",
  "voice.start": "Dicter",
  "voice.stop": "Arrêter et écrire ce qui a été dit",
  "voice.listening": "Écoute…",
  "voice.listeningHint": "Dites ce que vous cherchez ou sur quoi travailler.",
  "voice.writing": "Écriture de ce que vous avez dit…",
  "voice.denied":
    "Le microphone est bloqué pour cette page. Autorisez-le dans les réglages du site de votre navigateur, puis réessayez.",
  "voice.noMicrophone": "Aucun microphone n’a été trouvé sur cet appareil.",
  "voice.notStarted": "Impossible de démarrer l’enregistrement.",
  "voice.nothingHeard": "Rien n’a été enregistré. Réessayez.",
  "voice.tooLong":
    "L’enregistrement dépasse {limit}, le maximum transformé en texte en une fois. Enregistrez-en un plus court.",
  "voice.refused.signIn":
    "Votre session a expiré. Reconnectez-vous, puis réessayez.",
  "voice.refused.type":
    "Le format d’enregistrement de votre navigateur n’est pas pris en charge.",
  "voice.refused.budget": "Le budget IA est épuisé. Rien n’a été transcrit.",
  "voice.refused.notConfigured":
    "La dictée n’est pas encore activée. Rien n’a été transcrit.",
  "voice.refused.cloudOff":
    "Les services en ligne sont désactivés et la dictée n’est pas installée ici. Rien n’a été transcrit.",
  "voice.refused.engineBusy":
    "La dictée traite un autre enregistrement. Rien n’a été transcrit. Réessayez dans un instant.",
  "voice.refused.engineDown":
    "La dictée ne répond pas pour le moment. Rien n’a été transcrit. Réessayez dans quelques minutes.",
  "voice.refused.other":
    "Impossible de transcrire ce que vous avez dit. Réessayez.",
  "voice.empty": "Le pod n’a entendu aucun mot dans l’enregistrement.",
};

/** A key of this catalog: what the rules may name (checked by the build). */
export type CommandBarCopyKey = keyof typeof en;

export const COMMAND_BAR_CATALOGS = { en, fr };
