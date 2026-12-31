/**
 * Settings › Appearance's words, as catalogs (`@synap-core/types/i18n`): English
 * is the source and the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Appearance",
  hint: "Re-skin this console with one theme file: colours, corners, fonts, motion. It applies to everyone who signs in to this site.",
  "mode.title": "Light or dark",
  "mode.hint": "Only on this device. System follows your device.",
  "mode.system": "System",
  "mode.light": "Light",
  "mode.dark": "Dark",
  "status.default": "The Modern look, Synap's default.",
  "status.custom": "A custom theme is applied. Updated {when}.",
  "status.invalid":
    "The stored theme can't be applied, so the console uses the Modern look:",
  "status.unsupported":
    "This site is too old to keep a theme. Ask your admin to update it.",
  "status.loadFailed": "Couldn’t read the current theme",
  "status.loadFailedHint": "Nothing changed. Reload to try again.",
  "admin.only": "Your admin chooses the look of this console.",
  "update.notice": "A newer version of {name} is available for this site.",
  "update.action": "Update to the latest {name}",
  "examples.title": "Start from an example",
  "examples.use": "Use {name}",
  "starter.download": "Download the starter file",
  "file.choose": "Choose a theme file",
  "file.tooLarge": "That file is larger than 32 KiB.",
  "file.unreadable": "Couldn’t read that file.",
  "draft.label": "Theme file",
  "draft.placeholder":
    "Paste a theme file, choose one, or start from an example.",
  "check.ok": "This theme is valid and readable.",
  "check.failed": "This theme can't be applied:",
  "check.checking": "Checking…",
  apply: "Apply to this site",
  "apply.done": "Theme applied",
  "apply.failed": "Couldn’t apply the theme",
  "apply.failedHint": "Nothing changed. Try again.",
  reset: "Back to the Modern look",
  "reset.done": "Back to the Modern look",
  "reset.failed": "Couldn’t reset the look",
  "reset.failedHint": "Nothing changed. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Apparence",
  hint: "Changez l’habillage de cette console avec un seul fichier de thème : couleurs, angles, polices, animations. Il s’applique à toute personne qui se connecte à ce site.",
  "mode.title": "Clair ou sombre",
  "mode.hint": "Uniquement sur cet appareil. Système suit votre appareil.",
  "mode.system": "Système",
  "mode.light": "Clair",
  "mode.dark": "Sombre",
  "status.default": "L’apparence Modern, celle de Synap par défaut.",
  "status.custom": "Un thème personnalisé est appliqué. Mis à jour le {when}.",
  "status.invalid":
    "Le thème enregistré ne peut pas être appliqué, la console garde donc l’apparence Modern :",
  "status.unsupported":
    "Ce site est trop ancien pour garder un thème. Demandez à votre administrateur de le mettre à jour.",
  "status.loadFailed": "Impossible de lire le thème actuel",
  "status.loadFailedHint": "Rien n’a changé. Rechargez pour réessayer.",
  "admin.only": "Votre administrateur choisit l’apparence de cette console.",
  "update.notice":
    "Une version plus récente de {name} est disponible pour ce site.",
  "update.action": "Passer à la dernière version de {name}",
  "examples.title": "Partir d’un exemple",
  "examples.use": "Utiliser {name}",
  "starter.download": "Télécharger le fichier de départ",
  "file.choose": "Choisir un fichier de thème",
  "file.tooLarge": "Ce fichier dépasse 32 Kio.",
  "file.unreadable": "Impossible de lire ce fichier.",
  "draft.label": "Fichier de thème",
  "draft.placeholder":
    "Collez un fichier de thème, choisissez-en un ou partez d’un exemple.",
  "check.ok": "Ce thème est valide et lisible.",
  "check.failed": "Ce thème ne peut pas être appliqué :",
  "check.checking": "Vérification…",
  apply: "Appliquer à ce site",
  "apply.done": "Thème appliqué",
  "apply.failed": "Impossible d’appliquer le thème",
  "apply.failedHint": "Rien n’a changé. Réessayez.",
  reset: "Revenir à l’apparence Modern",
  "reset.done": "Retour à l’apparence Modern",
  "reset.failed": "Impossible de réinitialiser l’apparence",
  "reset.failedHint": "Rien n’a changé. Réessayez.",
};
