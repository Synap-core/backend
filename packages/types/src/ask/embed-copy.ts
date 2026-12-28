/**
 * The words around a `:::synap-ask` card, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. The question itself, its options and the answer controls
 * are the shared answer card's own words (`ASK_COPY`); this file only words
 * what surrounds it. A surface does `createT(locale, askEmbedCopy)`.
 */
import type { Catalog } from "../i18n/index.js";

const en = {
  "section.label": "Question waiting for your answer",
  "loading.aria": "Loading the question…",
  "failed.line": "This question couldn’t be loaded.",
  "failed.signed-out":
    "You’re signed out, so this question couldn’t be loaded. Sign in, then try again.",
  "failed.busy":
    "Too much was loading at once, so this question couldn’t be loaded.",
  "failed.unreachable":
    "Your pod didn’t answer, so this question couldn’t be loaded. Check your connection, then try again.",
  "failed.blocked":
    "This page isn’t set up to read questions, so this one couldn’t be loaded.",
  "failed.retry": "Try again",
  "failed.retrying": "Retrying…",
  "hidden.line": "This question isn’t available.",
  "broken.line": "This question can’t be shown: its reference is incomplete.",
  "unfiled.label": "Question not sent yet",
  "unfiled.line":
    "This question hasn’t been sent yet, so nobody can answer it here. Ask whoever wrote it to send it.",
  "closed.line": "This question was closed without an answer.",
  "elsewhere.line": "This one is answered on the {noun}’s own page.",
  "member.line": "Only the person who owns this {noun} can answer it.",
  "answered.mark": "Answered",
  "answered.attested": "Marked as done",
  "answered.sent": "Answer sent",
  "receipt.handedBack": "Handed back to the agent",
  "receipt.refused": "Refused",
  "from.named": "Question from {title}",
  "from.unnamed": "Question from this {noun}",
  "door.session": "Open the {noun}",
  "inline.mark": "Question",
} as const;

const fr: Catalog<typeof en> = {
  "section.label": "Question en attente de votre réponse",
  "loading.aria": "Chargement de la question…",
  "failed.line": "Impossible de charger cette question.",
  "failed.signed-out":
    "Vous êtes déconnecté : impossible de charger cette question. Reconnectez-vous, puis réessayez.",
  "failed.busy":
    "Trop de chargements en même temps : impossible de charger cette question.",
  "failed.unreachable":
    "Votre pod ne répond pas : impossible de charger cette question. Vérifiez votre connexion, puis réessayez.",
  "failed.blocked":
    "Cette page n’est pas prévue pour lire les questions : impossible de charger celle-ci.",
  "failed.retry": "Réessayer",
  "failed.retrying": "Nouvelle tentative…",
  "hidden.line": "Cette question n’est pas disponible.",
  "broken.line":
    "Cette question ne peut pas s’afficher : sa référence est incomplète.",
  "unfiled.label": "Question pas encore envoyée",
  "unfiled.line":
    "Cette question n’a pas encore été envoyée : personne ne peut y répondre ici. Demandez à la personne qui l’a écrite de l’envoyer.",
  "closed.line": "Cette question a été clôturée sans réponse.",
  "elsewhere.line": "On y répond depuis la page du {noun}.",
  "member.line":
    "Seule la personne à qui appartient ce {noun} peut y répondre.",
  "answered.mark": "Répondu",
  "answered.attested": "Marqué comme fait",
  "answered.sent": "Réponse envoyée",
  "receipt.handedBack": "Rendu à l’agent",
  "receipt.refused": "Refusé",
  "from.named": "Question de {title}",
  "from.unnamed": "Question de ce {noun}",
  "door.session": "Ouvrir le {noun}",
  "inline.mark": "Question",
};

export const askEmbedCopy = { en, fr };
