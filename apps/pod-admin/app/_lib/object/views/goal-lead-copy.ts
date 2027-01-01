/**
 * The words of a goal page's "latest word" block (`@synap-core/types/i18n`
 * catalogs): English is the source and the type. DRAFT French ("vous"),
 * awaiting the founder's review. What people and agents wrote is content,
 * shown as written; session names are passed in, never translated.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "goal.lead.title": "Latest word",
  /** Who wrote it: the pod stores no agent name on a message. */
  "goal.lead.byAgent": "Agent",
  "goal.lead.byYou": "You",
  /** Another person of the goal wrote it. */
  "goal.lead.byPerson": "Someone in this goal",
  "goal.lead.waiting": "Waiting for an answer",
  "goal.lead.question": "Waiting for your answer",
  "goal.lead.asking": "It is waiting for your answer. See Needs you.",
  "goal.lead.readAll": "Read it all",
  "goal.lead.readLess": "Show less",
  "goal.lead.truncated": "This message is longer than what is shown here.",
  "goal.lead.door": "Earlier in this conversation",
  /** The same door while nobody has written: nothing came earlier. */
  "goal.lead.doorEmpty": "Open the conversation",
  "goal.lead.empty":
    "Nobody has written in this goal yet. Ask the first question below.",
  "goal.lead.loading": "Loading the conversation",
  "goal.lead.failed": "The conversation couldn’t be loaded.",
  "goal.lead.composer.label": "Ask about this goal",
  "goal.lead.composer.placeholder": "Ask a question or give an instruction",
  "goal.lead.send": "Send",
  "goal.lead.answer": "Answer",
  "goal.lead.beside": "Send without answering",
  "goal.lead.to.session": "Goes to {name}, who leads this goal.",
  "goal.lead.to.somebody": "Goes to whoever leads this goal.",
  "goal.lead.to.nobody":
    "Stays in this goal’s conversation: nobody leads it yet.",
  "goal.lead.sent.woken": "Sent. The lead was woken and will answer.",
  "goal.lead.sent.delivered": "Delivered. The lead will see it.",
  "goal.lead.sent.nobody": "Saved. Nobody is there to answer yet.",
  "goal.lead.sent.unknown":
    "Kept in the conversation. We can’t tell yet whether anyone has seen it.",
  "goal.lead.sent.answered": "Sent. It answered an open question.",
  "goal.lead.sendFailed":
    "We couldn’t confirm it was sent. Try again: it won’t be sent twice.",
  "goal.lead.nobody": "Nobody leads this goal yet",
  "goal.lead.somebody": "Someone leads this goal",
  "goal.lead.charge": "Put in charge",
  "goal.lead.charge.aria": "Choose who leads this goal",
  "goal.lead.charge.held": "{name} now leads this goal.",
  "goal.lead.charge.proposed":
    "Proposed for review — it applies once approved.",
  "goal.lead.charge.refused":
    "Nothing changed: someone else may already lead this goal.",
  "goal.lead.charge.failed":
    "We couldn’t confirm the change. Check who leads, then try again.",
  "goal.lead.release.refused":
    "Nothing changed: only the person whose session it is can release it.",
  "goal.lead.release": "Release the lead",
  "goal.lead.released": "{name} no longer leads this goal.",
  "goal.lead.fact": "Led by",
} as const;

export const fr: Catalog<typeof en> = {
  "goal.lead.title": "Dernier mot",
  "goal.lead.byAgent": "Agent",
  "goal.lead.byYou": "Vous",
  "goal.lead.byPerson": "Quelqu’un de cet objectif",
  "goal.lead.waiting": "En attente de réponse",
  "goal.lead.question": "Attend votre réponse",
  "goal.lead.asking":
    "Il attend votre réponse. Voyez « Attend votre réponse ».",
  "goal.lead.readAll": "Tout lire",
  "goal.lead.readLess": "Afficher moins",
  "goal.lead.truncated": "Ce message est plus long que ce qui est affiché ici.",
  "goal.lead.door": "Plus tôt dans cette conversation",
  "goal.lead.doorEmpty": "Ouvrir la conversation",
  "goal.lead.empty":
    "Personne n’a encore écrit dans cet objectif. Posez la première question ci-dessous.",
  "goal.lead.loading": "Chargement de la conversation",
  "goal.lead.failed": "La conversation n’a pas pu être chargée.",
  "goal.lead.composer.label": "Poser une question sur cet objectif",
  "goal.lead.composer.placeholder": "Posez une question ou donnez une consigne",
  "goal.lead.send": "Envoyer",
  "goal.lead.answer": "Répondre",
  "goal.lead.beside": "Envoyer sans répondre",
  "goal.lead.to.session": "Part chez {name}, qui pilote cet objectif.",
  "goal.lead.to.somebody":
    "Part chez la personne ou l’agent qui pilote cet objectif.",
  "goal.lead.to.nobody":
    "Reste dans la conversation de l’objectif : personne ne le pilote encore.",
  "goal.lead.sent.woken":
    "Envoyé. Le responsable a été réveillé et va répondre.",
  "goal.lead.sent.delivered": "Remis. Le responsable le verra.",
  "goal.lead.sent.nobody":
    "Enregistré. Personne n’est là pour répondre pour l’instant.",
  "goal.lead.sent.unknown":
    "Gardé dans la conversation. Impossible de dire encore si quelqu’un l’a vu.",
  "goal.lead.sent.answered": "Envoyé. Cela répond à une question ouverte.",
  "goal.lead.sendFailed":
    "Envoi non confirmé. Réessayez : le message ne partira pas deux fois.",
  "goal.lead.nobody": "Personne ne pilote encore cet objectif",
  "goal.lead.somebody": "Quelqu’un pilote cet objectif",
  "goal.lead.charge": "Mettre aux commandes",
  "goal.lead.charge.aria": "Choisir qui pilote cet objectif",
  "goal.lead.charge.held": "{name} pilote maintenant cet objectif.",
  "goal.lead.charge.proposed":
    "Proposé pour relecture : la modification s’applique une fois approuvée.",
  "goal.lead.charge.refused":
    "Rien n’a changé : quelqu’un d’autre pilote peut-être déjà cet objectif.",
  "goal.lead.charge.failed":
    "Changement non confirmé. Vérifiez qui pilote, puis réessayez.",
  "goal.lead.release.refused":
    "Rien n’a changé : seule la personne à qui appartient la session peut la retirer.",
  "goal.lead.release": "Retirer le pilote",
  "goal.lead.released": "{name} ne pilote plus cet objectif.",
  "goal.lead.fact": "Piloté par",
};

export const GOAL_LEAD_CATALOGS = { en, fr };
