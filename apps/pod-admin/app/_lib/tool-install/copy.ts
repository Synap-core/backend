/**
 * The words of the one install flow of a tool onto a computer (marketplace
 * "Install on a computer", computer page "Installed here"), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. Status,
 * health and tool-state labels come from the vocabulary door, never from
 * here. DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "install.title": "Install on a computer",
  "install.hint":
    "Pick one of your computers, fill in its settings, and read what it will do there before it installs.",
  "install.loadFailed": "Couldn’t read where this tool can go.",
  "install.copyDetails": "Copy details",
  "install.noComputers":
    "None of your computers is connected yet. Connect one, then install it there.",
  "install.openComputers": "Your computers",
  "install.pick": "Which computer",
  "install.installedThere": "Installed there: {status}",
  "install.settingsTitle": "Its settings",
  "install.noSettings": "It has no settings.",
  "install.settingsBroken":
    "Its settings can’t be read, so it can’t be installed until its publisher fixes them: {problem}",
  "install.consentBroken":
    "What it installs can’t be read, so it can’t be installed: {problem}",
  "install.action": "Install on {computer}",
  "install.saveAction": "Save its settings on {computer}",
  "install.done": "{computer} installs it now.",
  "install.doneAdded": "Added to the pod. {computer} installs it now.",
  "install.saved": "Saved. {computer} applies the new settings now.",
  "install.proposed":
    "Waiting for a review. Nothing is installed until it is approved.",
  "install.openReview": "Open in Review",
  "install.openComputer": "Open {computer}",
  "install.fixFields": "Fix the settings marked below, then try again.",
  "install.refused": "It didn’t install. Nothing changed.",
  "install.failed": "The pod couldn’t take this. Nothing changed.",
  "install.again": "Start over",
  "install.changed":
    "This tool changed since you opened it. Read what it does again, then install it.",
  "install.addedNotInstalled":
    "Added to the pod, but not installed on {computer}: {error}",
  "field.optional": "Optional",
  "field.default": "Default: {value}",
  "field.choicesLater":
    "Its choices appear once it is installed. Type a value, or leave it to its default.",
  "field.choicesNotYet":
    "Type a value: the computer’s own list is not offered here yet.",
  "field.folderRw": "The tool may read and write in this folder.",
  "field.folderR": "The tool may read this folder.",
  "field.folderRules":
    "A full path, or one that starts with ~/. Never a whole disk or your whole home folder.",
  "field.folderWrong":
    "This folder will be refused: use a folder inside your home or a disk.",
  "field.addRow": "Add",
  "field.removeRow": "Remove",
  "field.maxItems": "{n, plural, one {Up to # item.} other {Up to # items.}}",
  "field.unit.seconds": "seconds",
  "field.unit.minutes": "minutes",
  "field.unit.hours": "hours",
  "field.computer": "Computer",
  "field.folderOn": "Folder on that computer",
  "field.locationRules":
    "A full path as that computer names it, starting with /. Not ~.",
  "field.locationWrong": "This folder will be refused on that computer.",
  "field.computersUnread":
    "Your computers could not be read here. Reload the page to try again.",
  "field.noComputers": "You have no computer connected yet.",
  "field.freeOn": "{free} free in {path} on {computer}, checked {when}.",
  "field.freeUnknown":
    "Free space there is not known yet: the computer reports it once it checks the folder.",
  "field.overFree": "More than the {free} free there.",
  "field.addApp": "Add an app",
  "field.noMatch": "Nothing matches.",
  "field.addValue": "Type a value, then press Enter.",
  "form.problems": "These settings can’t be saved:",
  "form.more": "{n, plural, one {# more setting} other {# more settings}}",
  "form.fewer": "Fewer settings",
  "consent.title": "Before it installs on {computer}",
  "consent.installs": "What it installs on {system}",
  "consent.noSystem": "It declares nothing to install on {system}.",
  "consent.step.package": "{name}, with {manager}",
  "consent.step.packageRemove": "Removes {name}, with {manager}",
  "consent.step.download": "Downloads {from}",
  "consent.step.downloadPinned": "Downloads {from}, checked before it is used",
  "consent.step.script": "Runs the script {name}, shown to you before it runs",
  "consent.folders": "Folders it uses",
  "consent.folder.rw": "{path}: read and write",
  "consent.folder.r": "{path}: read only",
  "consent.folder.chosen": "the folder you choose above",
  "consent.network": "Sites it reaches: {hosts}",
  "consent.networkAny": "Sites it reaches: any",
  "consent.uses": "It uses: {what}",
  "consent.loginItem": "Starts when you sign in",
  "consent.loginItemLine":
    "{name} starts each time you sign in to {computer}. {restart, select, never {It is not started again when it stops.} always {It starts again whenever it stops.} other {It starts again if it fails.}}",
  "consent.postInstall": "Once it is installed, you will",
  "consent.help": "How to do it",
  "here.title": "Installed here",
  "here.loadFailed": "Couldn’t read what is installed on {computer}.",
  "here.empty": "Nothing is installed on {computer} from the pod yet.",
  "here.browse": "Find a tool",
  "here.notOwner":
    "Only the person whose computer it is sees what is installed on it.",
  "here.showAll": "Show all {n}",
  "here.showFewer": "Show fewer",
  "here.version": "Version {version}",
  "here.toolState": "{state}: {reason}",
  "here.postInstallProblem": "Its steps to finish can’t be read: {problem}",
  "here.change": "Change settings",
  "here.verify": "Check",
  "here.remove": "Remove",
  "here.removeTitle": "Remove {name} from {computer}?",
  "here.removeConsequence":
    "{computer} uninstalls it when it next takes work from the pod.",
  "here.verifyQueued": "{computer} checks it now.",
  "here.removeQueued": "{computer} removes it now.",
  "here.failed": "Couldn’t do this. Nothing changed.",
  "here.editTitle": "{name} on {computer}",
  "here.save": "Save",
  "here.settingsLoadFailed": "Couldn’t read its settings.",
  "here.noSettings": "It has no settings to change.",
  "here.finishTitle": "To finish {name} on {computer}",
} as const;

export const fr: Catalog<typeof en> = {
  "install.title": "Installer sur un ordinateur",
  "install.hint":
    "Choisissez un de vos ordinateurs, remplissez ses réglages et lisez ce qu’il y fera avant l’installation.",
  "install.loadFailed": "Impossible de lire où cet outil peut aller.",
  "install.copyDetails": "Copier les détails",
  "install.noComputers":
    "Aucun de vos ordinateurs n’est encore connecté. Connectez-en un, puis installez-le dessus.",
  "install.openComputers": "Vos ordinateurs",
  "install.pick": "Quel ordinateur",
  "install.installedThere": "Installé ici : {status}",
  "install.settingsTitle": "Ses réglages",
  "install.noSettings": "Il n’a pas de réglages.",
  "install.settingsBroken":
    "Ses réglages sont illisibles : il ne peut pas être installé tant que son éditeur ne les a pas corrigés : {problem}",
  "install.consentBroken":
    "Ce qu’il installe est illisible : il ne peut pas être installé : {problem}",
  "install.action": "Installer sur {computer}",
  "install.saveAction": "Enregistrer ses réglages sur {computer}",
  "install.done": "{computer} l’installe maintenant.",
  "install.doneAdded": "Ajouté au pod. {computer} l’installe maintenant.",
  "install.saved":
    "Enregistré. {computer} applique les nouveaux réglages maintenant.",
  "install.proposed":
    "En attente de validation. Rien n’est installé avant l’approbation.",
  "install.openReview": "Ouvrir dans Validation",
  "install.openComputer": "Ouvrir {computer}",
  "install.fixFields":
    "Corrigez les réglages signalés ci-dessous, puis réessayez.",
  "install.refused": "Il n’a pas été installé. Rien n’a changé.",
  "install.failed": "Le pod n’a pas pu le prendre. Rien n’a changé.",
  "install.again": "Recommencer",
  "install.changed":
    "Cet outil a changé depuis que vous l’avez ouvert. Relisez ce qu’il fait, puis installez-le.",
  "install.addedNotInstalled":
    "Ajouté au pod, mais pas installé sur {computer} : {error}",
  "field.optional": "Facultatif",
  "field.default": "Par défaut : {value}",
  "field.choicesLater":
    "Ses choix apparaissent une fois installé. Saisissez une valeur, ou laissez sa valeur par défaut.",
  "field.choicesNotYet":
    "Saisissez une valeur : la liste de l’ordinateur n’est pas encore proposée ici.",
  "field.folderRw": "L’outil peut lire et écrire dans ce dossier.",
  "field.folderR": "L’outil peut lire ce dossier.",
  "field.folderRules":
    "Un chemin complet, ou qui commence par ~/. Jamais un disque entier ni tout votre dossier personnel.",
  "field.folderWrong":
    "Ce dossier sera refusé : choisissez un dossier dans votre dossier personnel ou sur un disque.",
  "field.addRow": "Ajouter",
  "field.removeRow": "Retirer",
  "field.unit.seconds": "secondes",
  "field.unit.minutes": "minutes",
  "field.unit.hours": "heures",
  "field.computer": "Ordinateur",
  "field.folderOn": "Dossier sur cet ordinateur",
  "field.locationRules":
    "Un chemin complet tel que cet ordinateur le nomme, qui commence par /. Pas ~.",
  "field.locationWrong": "Ce dossier sera refusé sur cet ordinateur.",
  "field.computersUnread":
    "Vos ordinateurs n’ont pas pu être lus ici. Rechargez la page pour réessayer.",
  "field.noComputers": "Aucun ordinateur n’est encore connecté.",
  "field.freeOn": "{free} libres dans {path} sur {computer}, vérifié {when}.",
  "field.freeUnknown":
    "L’espace libre n’y est pas encore connu : l’ordinateur l’indique quand il vérifie le dossier.",
  "field.overFree": "Plus que les {free} libres à cet endroit.",
  "field.addApp": "Ajouter une application",
  "field.noMatch": "Aucun résultat.",
  "field.addValue": "Saisissez une valeur, puis appuyez sur Entrée.",
  "field.maxItems":
    "{n, plural, one {Jusqu’à # élément.} other {Jusqu’à # éléments.}}",
  "form.problems": "Ces réglages ne peuvent pas être enregistrés :",
  "form.more": "{n, plural, one {# autre réglage} other {# autres réglages}}",
  "form.fewer": "Moins de réglages",
  "consent.title": "Avant l’installation sur {computer}",
  "consent.installs": "Ce qu’il installe sur {system}",
  "consent.noSystem": "Il ne déclare rien à installer sur {system}.",
  "consent.step.package": "{name}, avec {manager}",
  "consent.step.packageRemove": "Retire {name}, avec {manager}",
  "consent.step.download": "Télécharge {from}",
  "consent.step.downloadPinned":
    "Télécharge {from}, vérifié avant d’être utilisé",
  "consent.step.script": "Exécute le script {name}, qui vous est montré avant",
  "consent.folders": "Dossiers utilisés",
  "consent.folder.rw": "{path} : lecture et écriture",
  "consent.folder.r": "{path} : lecture seule",
  "consent.folder.chosen": "le dossier choisi plus haut",
  "consent.network": "Sites contactés : {hosts}",
  "consent.networkAny": "Sites contactés : tous",
  "consent.uses": "Il utilise : {what}",
  "consent.loginItem": "Démarre à l’ouverture de session",
  "consent.loginItemLine":
    "{name} démarre à chaque ouverture de session sur {computer}. {restart, select, never {Il n’est pas relancé s’il s’arrête.} always {Il est relancé chaque fois qu’il s’arrête.} other {Il est relancé en cas d’échec.}}",
  "consent.postInstall": "Une fois installé, vous devrez",
  "consent.help": "Comment faire",
  "here.title": "Installé ici",
  "here.loadFailed": "Impossible de lire ce qui est installé sur {computer}.",
  "here.empty": "Rien n’est encore installé sur {computer} depuis le pod.",
  "here.browse": "Trouver un outil",
  "here.notOwner":
    "Seule la personne à qui appartient cet ordinateur voit ce qui y est installé.",
  "here.showAll": "Tout afficher ({n})",
  "here.showFewer": "Afficher moins",
  "here.version": "Version {version}",
  "here.toolState": "{state} : {reason}",
  "here.postInstallProblem":
    "Ses étapes de fin d’installation sont illisibles : {problem}",
  "here.change": "Modifier les réglages",
  "here.verify": "Vérifier",
  "here.remove": "Retirer",
  "here.removeTitle": "Retirer {name} de {computer} ?",
  "here.removeConsequence":
    "{computer} le désinstalle la prochaine fois qu’il reçoit du travail du pod.",
  "here.verifyQueued": "{computer} le vérifie maintenant.",
  "here.removeQueued": "{computer} le retire maintenant.",
  "here.failed": "Impossible. Rien n’a changé.",
  "here.editTitle": "{name} sur {computer}",
  "here.save": "Enregistrer",
  "here.settingsLoadFailed": "Impossible de lire ses réglages.",
  "here.noSettings": "Il n’a pas de réglages à modifier.",
  "here.finishTitle": "Pour terminer {name} sur {computer}",
};

/** This flow's translator, in the ambient catalog locale. */
export function toolInstallT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
