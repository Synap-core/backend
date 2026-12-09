/**
 * The words of a document's time panel (`time-panel.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. One message
 * per sentence; names are the pod's, never translated. Client words (audit
 * 110dd4ab G1): a change, a request, never a proposal. DRAFT French ("vous"),
 * awaiting the founder's review. `check:copy` exempts this file.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // The quiet control on the title row (D1 v2 / D2 v2, founder 7 Dec 2026).
  "door.time": "History",
  "door.waits": "A change waits for you",
  "door.title": "Show its requests, versions and comments",
  "panel.label": "Its time",
  "head.waiting": "{n, plural, one {# waiting} other {# waiting}}",
  "head.clear": "Nothing is waiting for you.",
  "filter.label": "Filter its time",
  "filter.all": "All",
  "filter.comments": "Comments",
  "filter.changes": "Changes",
  "filter.versions": "Versions",
  "day.waiting": "Waiting for you",
  "day.today": "Today",
  "day.yesterday": "Yesterday",
  "when.now": "Now",
  "actor.you": "You",
  "actor.person": "Someone",
  "actor.agent": "An agent",
  "actor.pod": "Synap",
  "waiting.line": "{who} suggests a change",
  "waiting.review": "Review the change",
  "version.line": "{who} saved a version",
  "version.pod": "Checkpoint saved",
  "version.number": "Version {n}",
  "comment.line": "{who} commented",
  "comment.replies": "{n, plural, one {# reply} other {# replies}}",
  "show.all": "Show all {n}",
  "show.fewer": "Show fewer",
  loading: "Loading its time",
  "empty.title": "Nothing here yet",
  "empty.body":
    "A request an agent files, a version or a comment fills this. Ask an agent to work on it, or save a version in the app.",
  "empty.comments": "No comment yet.",
  "empty.changes": "No change yet.",
  "empty.versions": "No version saved yet.",
  "failed.title": "Its time couldn’t be read",
  "failed.body":
    "This is not “nothing happened”: the read failed. Nothing was changed.",
  retry: "Try again",
  "source.waiting": "Changes waiting on you couldn’t be checked.",
  "source.acts": "Past changes couldn’t be read.",
  "source.versions": "Versions couldn’t be read.",
  "source.comments": "Comments couldn’t be read.",
  offline: "You are offline. Showing what was loaded.",
} as const;

export const fr: Catalog<typeof en> = {
  "door.time": "Historique",
  "door.waits": "Une modification vous attend",
  "door.title": "Afficher ses demandes, ses versions et ses commentaires",
  "panel.label": "Son historique",
  "head.waiting": "{n, plural, one {# en attente} other {# en attente}}",
  "head.clear": "Rien n’attend votre réponse.",
  "filter.label": "Filtrer son historique",
  "filter.all": "Tout",
  "filter.comments": "Commentaires",
  "filter.changes": "Modifications",
  "filter.versions": "Versions",
  "day.waiting": "En attente de vous",
  "day.today": "Aujourd’hui",
  "day.yesterday": "Hier",
  "when.now": "Maintenant",
  "actor.you": "Vous",
  "actor.person": "Quelqu’un",
  "actor.agent": "Un agent",
  "actor.pod": "Synap",
  "waiting.line": "{who} propose une modification",
  "waiting.review": "Examiner la modification",
  "version.line": "{who} a enregistré une version",
  "version.pod": "Point de sauvegarde enregistré",
  "version.number": "Version {n}",
  "comment.line": "{who} a commenté",
  "comment.replies": "{n, plural, one {# réponse} other {# réponses}}",
  "show.all": "Tout afficher ({n})",
  "show.fewer": "Afficher moins",
  loading: "Chargement de son historique",
  "empty.title": "Rien ici pour l’instant",
  "empty.body":
    "Une demande d’agent, une version ou un commentaire l’alimente. Demandez à un agent d’y travailler, ou enregistrez une version dans l’application.",
  "empty.comments": "Aucun commentaire pour l’instant.",
  "empty.changes": "Aucune modification pour l’instant.",
  "empty.versions": "Aucune version enregistrée pour l’instant.",
  "failed.title": "Impossible de lire son historique",
  "failed.body":
    "Ce n’est pas « rien ne s’est passé » : la lecture a échoué. Rien n’a été modifié.",
  retry: "Réessayer",
  "source.waiting":
    "Impossible de vérifier les modifications qui vous attendent.",
  "source.acts": "Impossible de lire les modifications passées.",
  "source.versions": "Impossible de lire les versions.",
  "source.comments": "Impossible de lire les commentaires.",
  offline: "Vous êtes hors ligne. Affichage de ce qui était chargé.",
};

export const TIME_CATALOGS = { en, fr };
