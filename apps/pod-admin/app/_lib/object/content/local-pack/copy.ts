/**
 * Local pack words (the Building blocks › Renderers card and the banner), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. "Stop" and "Connect"
 * are this feature's own acts (not a domain verb of the vocabulary).
 */
import type { Catalog } from "@synap-core/types/i18n";
import { humanizeToken } from "@synap-core/types/vocabulary";

export const en = {
  "localPack.title": "Local pack",
  "localPack.hint":
    "Renderers built on this computer, drawn in this browser only. Nothing is saved on the pod.",
  "localPack.address": "Address",
  "localPack.address.invalid":
    "Use an address on this computer, such as http://localhost:4777.",
  "localPack.connect": "Connect",
  "localPack.connectMore": "Connect…",
  "localPack.stop": "Stop",
  "localPack.retry": "Try again",
  "localPack.details": "Details",
  "localPack.use": "Use for",
  "localPack.use.everything": "Everything",
  "localPack.use.types": "These types",
  "localPack.use.none": "Choose at least one type.",
  "localPack.group.documents": "Documents",
  "localPack.group.views": "Views",
  "localPack.group.records": "Records",
  "localPack.group.engine": "Engine pages",
  "localPack.group.console": "Console",
  "localPack.writes": "Let it change documents in this tab",
  "localPack.writes.hint":
    "Off: local document renderers open read-only. On: they edit the live document, in this tab only.",
  "localPack.onlyHere": "Only in this browser",
  "localPack.type.document": "Documents",
  "localPack.type.slides": "Slides",
  "localPack.type.page": "Pages",
  "localPack.type.entityCard": "Record cards",
  "localPack.type.entityDetail": "Record pages",
  "localPack.type.playbook": "Playbook pages",
  "localPack.type.automation": "Automation pages",
  "localPack.type.run": "Run pages",
  "localPack.type.commandBar": "Command bar",
  "localPack.type.view": "{name} views",
  "localPack.banner.label": "Local pack",
  "localPack.banner.what.everything": "everything",
  "localPack.banner.what.types": "{n, plural, one {# type} other {# types}}",
  "localPack.banner.connecting": "Connecting to {address}…",
  "localPack.banner.drawing": "{what} · built {when}",
  "localPack.banner.drawingNoTime": "{what}",
  "localPack.banner.rebuilding": "{what} · rebuilding…",
  "localPack.banner.buildFailed":
    "The build failed. The last good drawing stays.",
  "localPack.banner.notAnswering": "{address} is not answering.",
  "localPack.banner.refused":
    "This local pack failed its checks, so nothing of it is drawn.",
  "localPack.banner.needsOps":
    "{what} · it needs things this pod does not answer yet.",
  "localPack.banner.writesOff": "{what} · documents read-only",
  "localPack.banner.blocked":
    "If your browser asks, allow this site to reach devices on your local network.",
  "localPack.comment": "Comment",
  "localPack.comment.field": "Your comment",
  "localPack.comment.placeholder":
    "What do you see on this screen? You can paste a picture.",
  "localPack.comment.picture": "Picture sent with the comment",
  "localPack.comment.send": "Send",
  "localPack.comment.sent": "Sent to the agent.",
  "localPack.comment.sendFailed": "Your comment was not sent.",
  "localPack.comment.unsendable":
    "This screen cannot be described, so the comment was not sent.",
  "localPack.comment.listFailed": "The comments could not be loaded.",
  "localPack.comment.empty":
    "Your comments go to the agent working on this pack.",
  "localPack.comment.threads": "Comments on this pack",
  "localPack.comment.showAll": "Show all {n}",
  "localPack.comment.author.agent": "Agent",
  "localPack.comment.author.you": "You",
  "localPack.comment.author.person": "Someone",
  "localPack.preview.label": "Preview {tag}",
  "localPack.preview.home": "Your pod admin’s address",
  "localPack.preview.why":
    "Your comment is written there, in the work session. This browser remembers the address.",
  "localPack.preview.wrong": "Enter an https address, like admin.example.com.",
  "localPack.preview.continue": "Continue",
  "localPack.preview.title": "Comment on the preview",
  "comment.readers.view": "Everyone who can open this view reads it.",
  "comment.readers.page": "Everyone who can open this page reads it.",
  "comment.sent": "Comment added.",
  "comment.empty": "No comment yet.",
  "comment.threads": "Comments",
} as const;

export const fr: Catalog<typeof en> = {
  "localPack.title": "Pack local",
  "localPack.hint":
    "Des renderers construits sur cet ordinateur, dessinés dans ce navigateur seulement. Rien n’est enregistré sur le pod.",
  "localPack.address": "Adresse",
  "localPack.address.invalid":
    "Utilisez une adresse de cet ordinateur, comme http://localhost:4777.",
  "localPack.connect": "Connecter",
  "localPack.connectMore": "Connecter…",
  "localPack.stop": "Arrêter",
  "localPack.retry": "Réessayer",
  "localPack.details": "Détails",
  "localPack.use": "Utiliser pour",
  "localPack.use.everything": "Tout",
  "localPack.use.types": "Ces types",
  "localPack.use.none": "Choisissez au moins un type.",
  "localPack.group.documents": "Documents",
  "localPack.group.views": "Vues",
  "localPack.group.records": "Fiches",
  "localPack.group.engine": "Pages du moteur",
  "localPack.group.console": "Console",
  "localPack.writes": "Lui permettre de modifier les documents dans cet onglet",
  "localPack.writes.hint":
    "Désactivé : les renderers de documents locaux s’ouvrent en lecture seule. Activé : ils modifient le document en direct, dans cet onglet seulement.",
  "localPack.onlyHere": "Seulement dans ce navigateur",
  "localPack.type.document": "Documents",
  "localPack.type.slides": "Slides",
  "localPack.type.page": "Pages",
  "localPack.type.entityCard": "Cartes de fiche",
  "localPack.type.entityDetail": "Pages de fiche",
  "localPack.type.playbook": "Pages de playbook",
  "localPack.type.automation": "Pages d’automatisation",
  "localPack.type.run": "Pages d’exécution",
  "localPack.type.commandBar": "Barre de commande",
  "localPack.type.view": "Vues {name}",
  "localPack.banner.label": "Pack local",
  "localPack.banner.what.everything": "tout",
  "localPack.banner.what.types": "{n, plural, one {# type} other {# types}}",
  "localPack.banner.connecting": "Connexion à {address}…",
  "localPack.banner.drawing": "{what} · construit {when}",
  "localPack.banner.drawingNoTime": "{what}",
  "localPack.banner.rebuilding": "{what} · reconstruction…",
  "localPack.banner.buildFailed":
    "La construction a échoué. Le dernier bon dessin reste affiché.",
  "localPack.banner.notAnswering": "{address} ne répond pas.",
  "localPack.banner.refused":
    "Ce pack local n’a pas passé ses vérifications : rien n’en est dessiné.",
  "localPack.banner.needsOps":
    "{what} · il demande des choses que ce pod ne sait pas encore faire.",
  "localPack.banner.writesOff": "{what} · documents en lecture seule",
  "localPack.banner.blocked":
    "Si votre navigateur le demande, autorisez ce site à accéder aux appareils de votre réseau local.",
  "localPack.comment": "Commenter",
  "localPack.comment.field": "Votre commentaire",
  "localPack.comment.placeholder":
    "Que voyez-vous sur cet écran ? Vous pouvez coller une image.",
  "localPack.comment.picture": "Image envoyée avec le commentaire",
  "localPack.comment.send": "Envoyer",
  "localPack.comment.sent": "Envoyé à l’agent.",
  "localPack.comment.sendFailed": "Votre commentaire n’a pas été envoyé.",
  "localPack.comment.unsendable":
    "Cet écran ne peut pas être décrit : le commentaire n’a pas été envoyé.",
  "localPack.comment.listFailed": "Les commentaires n’ont pas pu être chargés.",
  "localPack.comment.empty":
    "Vos commentaires vont à l’agent qui travaille sur ce pack.",
  "localPack.comment.threads": "Commentaires sur ce pack",
  "localPack.comment.showAll": "Tout afficher ({n})",
  "localPack.comment.author.agent": "Agent",
  "localPack.comment.author.you": "Vous",
  "localPack.comment.author.person": "Quelqu’un",
  "localPack.preview.label": "Aperçu {tag}",
  "localPack.preview.home": "Adresse de votre pod admin",
  "localPack.preview.why":
    "Votre commentaire s’écrit là-bas, dans la session de travail. Ce navigateur retient l’adresse.",
  "localPack.preview.wrong":
    "Saisissez une adresse https, comme admin.example.com.",
  "localPack.preview.continue": "Continuer",
  "localPack.preview.title": "Commenter l’aperçu",
  "comment.readers.view":
    "Visible par toutes les personnes qui peuvent ouvrir cette vue.",
  "comment.readers.page":
    "Visible par toutes les personnes qui peuvent ouvrir cette page.",
  "comment.sent": "Commentaire ajouté.",
  "comment.empty": "Aucun commentaire pour l’instant.",
  "comment.threads": "Commentaires",
};

/**
 * The catalog key naming a content type. A view type is a param of
 * `localPack.type.view`, named through the vocabulary door ("table" → "Table"),
 * never as the raw token.
 */
export function contentTypeKey(
  type: string
):
  | { key: Exclude<keyof typeof en, "localPack.type.view">; name?: never }
  | { key: "localPack.type.view"; name: string } {
  if (type.startsWith("views.")) {
    return {
      key: "localPack.type.view",
      name: humanizeToken(type.slice("views.".length)),
    };
  }
  switch (type) {
    case "document":
      return { key: "localPack.type.document" };
    case "slides":
      return { key: "localPack.type.slides" };
    case "page":
      return { key: "localPack.type.page" };
    case "entity-card":
      return { key: "localPack.type.entityCard" };
    case "entity-detail":
      return { key: "localPack.type.entityDetail" };
    case "playbook":
      return { key: "localPack.type.playbook" };
    case "automation":
      return { key: "localPack.type.automation" };
    case "run":
      return { key: "localPack.type.run" };
    case "command-bar":
      return { key: "localPack.type.commandBar" };
    default:
      // `packContentTypes` answers only the types above; anything else is humanized.
      return { key: "localPack.type.view", name: humanizeToken(type) };
  }
}
