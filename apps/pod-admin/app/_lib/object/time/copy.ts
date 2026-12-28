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
  // After "by" ("Released by you"): never a capital inside a sentence.
  "actor.youObject": "you",
  "actor.person": "Someone",
  "actor.agent": "An agent",
  "actor.pod": "Synap",
  "waiting.line": "{who} suggests a change",
  "waiting.review": "Review the change",
  "comment.line": "{who} commented",
  "comment.replies": "{n, plural, one {# reply} other {# replies}}",
  "show.all": "Show all {n}",
  "show.fewer": "Show fewer",
  loading: "Loading its time",
  "empty.title": "Nothing here yet",
  "empty.body":
    "A request an agent files or a comment fills this. Ask an agent to work on it.",
  "empty.feed": "No request or comment yet.",
  "empty.comments": "No comment yet.",
  "empty.changes": "No change yet.",
  "failed.title": "Its time couldn’t be read",
  "failed.body":
    "This is not “nothing happened”: the read failed. Nothing was changed.",
  retry: "Try again",
  "source.waiting": "Changes waiting on you couldn’t be checked.",
  "source.acts": "Past changes couldn’t be read.",
  "source.comments": "Comments couldn’t be read.",
  offline: "You are offline. Showing what was loaded.",
  // Versions and releases (versions plan b24e4f1a, Track 2 slice 4). A
  // release marks a saved draft as the agreed one; the working copy is the
  // document as it is edited.
  "versions.title": "Versions",
  "versions.working": "Working copy",
  "versions.working.mark": "Draft",
  // A colon: "{when}" may be a capitalised word ("Yesterday").
  "versions.working.saved": "Last saved: {when}",
  "versions.working.unsaved": "Not saved as a version yet",
  "versions.release": "Release {n}",
  "versions.release.label": "Release {n} · {label}",
  "versions.release.by": "Released by {who}",
  "versions.release.current": "Current",
  "versions.none.title": "No release yet",
  "versions.none.body":
    "A release marks a saved draft as the agreed one, so people and links can read exactly that text.",
  "versions.revisions.show": "Show all revisions",
  "versions.revisions.hide": "Hide revisions",
  "versions.revisions.none": "No saved revision yet.",
  "versions.revisions.more": "Load older revisions",
  "versions.draft.line": "{who} saved a draft",
  "versions.draft.pod": "Checkpoint saved",
  "versions.run":
    "{n, plural, one {# agent edit} other {# agent edits}} by {who}",
  "versions.run.show": "Show the {n} edits",
  "versions.run.hide": "Hide the edits",
  "versions.read": "Read {name}",
  "versions.compare": "Compare",
  "versions.compare.aria": "Compare {name}",
  "versions.compare.working": "Compare {name} with the working copy",
  "versions.compare.previous": "Compare {name} with release {n}",
  "versions.loading": "Loading versions",
  "versions.failed": "Versions couldn’t be read.",
  "versions.stale":
    "The versions couldn’t be refreshed. This list may be out of date.",
  "name.working": "the working copy",
  "name.release": "release {n}",
  "name.releaseLabel": "release {n} ({label})",
  "name.draft": "the draft saved {when}",
  // The versions as one line of marks (`version-circles.tsx`). The icons carry
  // the meaning; these words are for the card a mark opens and for a screen
  // reader, which hears what the icon shows.
  "line.label": "Versions, oldest first",
  "line.first": "Your first version",
  "line.version": "Version by {who}, {when}",
  "line.version.agent": "Version by {who} (agent), {when}",
  "line.version.pod": "Checkpoint, {when}",
  "line.release.aria": "{title}, released by {who}, {when}",
  "line.more": "Show {n} more versions",
  "line.fewer": "Show fewer versions",
  "line.waiting": "A change from {who} waits for you",
  "line.compare": "Compare with now",
  "line.open": "Open this version",
  "line.release": "Make this a release",
  "line.last": "the last saved version",
  "line.history": "Show the full history",
  // Make a release (the person's door; the pod decides who may).
  "release.make": "Make release",
  "release.make.aria": "Make release {n} from {name}",
  "release.confirm.title": "Make release {n}",
  "release.confirm.draft":
    "Creates release {n} from this draft. It does not change the working copy.",
  "release.confirm.working":
    "Creates release {n} from the working copy as last saved ({when}). Edits after that save are not in it. It does not change the working copy.",
  "release.confirm.permanent":
    "A release stays: it can’t be changed or deleted later.",
  "release.label": "Label (optional)",
  "release.label.hint":
    "Shown beside the number, for example “Pricing agreed”.",
  "release.cancel": "Cancel",
  "release.made": "Release {n} made",
  "release.already": "Already release {n}",
  "release.already.reason": "This save is already release {n}.",
  "release.conflict": "Already a release.",
  "release.read": "Read this release",
  "release.close": "Close",
  "release.refused":
    "Only an owner or admin of this document’s space can make a release. Nothing was released.",
  "release.failed": "The release couldn’t be made. Nothing was released.",
  "release.retry": "Try again",
  // An agent's ask to release a version, drawn on the document as one line
  // above the decision bar (the agent never releases; the person does).
  "release.ask": "Release this version?",
  "release.ask.draft": "Draft saved {when}",
  "release.ask.label": "Label: {label}",
  "release.ask.approve": "Release",
  "release.ask.notNow": "Not now",
  "release.ask.blocked":
    "Only an owner or admin of this space can release this. You can still choose Not now.",
  // Reading a past version on the document's page.
  "reading.label": "Version you are reading",
  "reading.release": "You are reading release {n}, not the latest.",
  "reading.releaseLabel":
    "You are reading release {n} ({label}), not the latest.",
  "reading.draft": "You are reading the draft saved {when}, not the latest.",
  "reading.readOnly": "Read-only",
  "reading.back": "Back to working copy",
  "reading.compare": "Compare with the working copy",
  "reading.loading": "Loading this version",
  "reading.missing": "This document has no such version.",
  "reading.failed": "This version couldn’t be read.",
  // Comparing two versions: the summary first, the changes on demand.
  "compare.title": "Changes from {from} to {to}",
  "compare.lines":
    "{added, plural, one {# line added} other {# lines added}}, {removed, plural, one {# line removed} other {# lines removed}}",
  "compare.blocks":
    "{n, plural, one {# block changed} other {# blocks changed}}",
  "compare.same": "These two versions are the same.",
  "compare.show": "Show the changes",
  "compare.hide": "Hide the changes",
  "compare.cannot": "These versions can’t be compared as text.",
  "compare.loading": "Comparing the two versions",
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
  "actor.youObject": "vous",
  "actor.person": "Quelqu’un",
  "actor.agent": "Un agent",
  "actor.pod": "Synap",
  "waiting.line": "{who} propose une modification",
  "waiting.review": "Examiner la modification",
  "comment.line": "{who} a commenté",
  "comment.replies": "{n, plural, one {# réponse} other {# réponses}}",
  "show.all": "Tout afficher ({n})",
  "show.fewer": "Afficher moins",
  loading: "Chargement de son historique",
  "empty.title": "Rien ici pour l’instant",
  "empty.body":
    "Une demande d’agent ou un commentaire l’alimente. Demandez à un agent d’y travailler.",
  "empty.feed": "Aucune demande ni aucun commentaire pour l’instant.",
  "empty.comments": "Aucun commentaire pour l’instant.",
  "empty.changes": "Aucune modification pour l’instant.",
  "failed.title": "Impossible de lire son historique",
  "failed.body":
    "Ce n’est pas « rien ne s’est passé » : la lecture a échoué. Rien n’a été modifié.",
  retry: "Réessayer",
  "source.waiting":
    "Impossible de vérifier les modifications qui vous attendent.",
  "source.acts": "Impossible de lire les modifications passées.",
  "source.comments": "Impossible de lire les commentaires.",
  offline: "Vous êtes hors ligne. Affichage de ce qui était chargé.",
  // "release" is rendered "version validée" in French (founder decision).
  "versions.title": "Versions",
  "versions.working": "Copie de travail",
  "versions.working.mark": "Brouillon",
  "versions.working.saved": "Dernier enregistrement\u00a0: {when}",
  "versions.working.unsaved": "Pas encore enregistrée comme version",
  "versions.release": "Version validée {n}",
  "versions.release.label": "Version validée {n} · {label}",
  "versions.release.by": "Validée par {who}",
  "versions.release.current": "Actuelle",
  "versions.none.title": "Aucune version validée pour l’instant",
  "versions.none.body":
    "Une version validée marque un brouillon enregistré comme la version convenue : les personnes et les liens peuvent alors lire exactement ce texte.",
  "versions.revisions.show": "Afficher toutes les révisions",
  "versions.revisions.hide": "Masquer les révisions",
  "versions.revisions.none": "Aucune révision enregistrée pour l’instant.",
  "versions.revisions.more": "Charger les révisions plus anciennes",
  "versions.draft.line": "{who} a enregistré un brouillon",
  "versions.draft.pod": "Point de sauvegarde enregistré",
  "versions.run":
    "{n, plural, one {# modification d’agent} other {# modifications d’agent}} par {who}",
  "versions.run.show": "Afficher les {n} modifications",
  "versions.run.hide": "Masquer les modifications",
  "versions.read": "Lire {name}",
  "versions.compare": "Comparer",
  "versions.compare.aria": "Comparer {name}",
  "versions.compare.working": "Comparer {name} avec la copie de travail",
  "versions.compare.previous": "Comparer {name} avec la version validée {n}",
  "versions.loading": "Chargement des versions",
  "versions.failed": "Impossible de lire les versions.",
  "versions.stale":
    "Impossible d’actualiser les versions. Cette liste n’est peut-être plus à jour.",
  "name.working": "la copie de travail",
  "name.release": "la version validée {n}",
  "name.releaseLabel": "la version validée {n} ({label})",
  "name.draft": "le brouillon enregistré {when}",
  "line.label": "Versions, de la plus ancienne à la plus récente",
  "line.first": "Votre première version",
  "line.version": "Version enregistrée par {who}, {when}",
  "line.version.agent": "Version enregistrée par {who} (agent), {when}",
  "line.version.pod": "Point de sauvegarde, {when}",
  "line.release.aria": "{title}, validée par {who}, {when}",
  "line.more": "Afficher {n} versions de plus",
  "line.fewer": "Afficher moins de versions",
  "line.waiting": "Une modification de {who} vous attend",
  "line.compare": "Comparer à maintenant",
  "line.open": "Ouvrir cette version",
  "line.release": "En faire une version validée",
  "line.last": "la dernière version enregistrée",
  "line.history": "Afficher tout l’historique",
  "release.make": "Valider une version",
  "release.make.aria": "Valider la version {n} depuis {name}",
  "release.confirm.title": "Valider la version {n}",
  "release.confirm.draft":
    "Crée la version validée {n} à partir de ce brouillon. La copie de travail ne change pas.",
  "release.confirm.working":
    "Crée la version validée {n} à partir de la copie de travail telle qu’enregistrée ({when}). Les modifications faites après cet enregistrement n’y figurent pas. La copie de travail ne change pas.",
  "release.confirm.permanent":
    "Une version validée reste : elle ne pourra être ni modifiée ni supprimée.",
  "release.label": "Libellé (facultatif)",
  "release.label.hint":
    "Affiché à côté du numéro, par exemple « Tarifs validés ».",
  "release.cancel": "Annuler",
  "release.made": "Version {n} validée",
  "release.already": "Déjà la version validée {n}",
  "release.already.reason":
    "Cet enregistrement est déjà la version validée {n}.",
  "release.conflict": "Déjà une version validée.",
  "release.read": "Lire cette version validée",
  "release.close": "Fermer",
  "release.refused":
    "Seul un propriétaire ou un administrateur de l’espace de ce document peut valider une version. Rien n’a été validé.",
  "release.failed":
    "La version n’a pas pu être validée. Aucune version validée n’a été créée.",
  "release.retry": "Réessayer",
  "release.ask": "Valider cette version\u00a0?",
  "release.ask.draft": "Brouillon enregistré {when}",
  "release.ask.label": "Libellé\u00a0: {label}",
  "release.ask.approve": "Valider",
  "release.ask.notNow": "Pas maintenant",
  "release.ask.blocked":
    "Seul un propriétaire ou un administrateur de cet espace peut valider ceci. Vous pouvez tout de même choisir «\u00a0Pas maintenant\u00a0».",
  "reading.label": "Version que vous lisez",
  "reading.release":
    "Vous lisez la version validée {n}, pas la dernière version.",
  "reading.releaseLabel":
    "Vous lisez la version validée {n} ({label}), pas la dernière version.",
  "reading.draft":
    "Vous lisez le brouillon enregistré {when}, pas la dernière version.",
  "reading.readOnly": "Lecture seule",
  "reading.back": "Revenir à la copie de travail",
  "reading.compare": "Comparer avec la copie de travail",
  "reading.loading": "Chargement de cette version",
  "reading.missing": "Ce document n’a pas cette version.",
  "reading.failed": "Impossible de lire cette version.",
  "compare.title": "Modifications de {from} à {to}",
  "compare.lines":
    "{added, plural, one {# ligne ajoutée} other {# lignes ajoutées}}, {removed, plural, one {# ligne supprimée} other {# lignes supprimées}}",
  "compare.blocks":
    "{n, plural, one {# bloc modifié} other {# blocs modifiés}}",
  "compare.same": "Ces deux versions sont identiques.",
  "compare.show": "Afficher les modifications",
  "compare.hide": "Masquer les modifications",
  "compare.cannot": "Ces versions ne peuvent pas être comparées en texte.",
  "compare.loading": "Comparaison des deux versions",
};

export const TIME_CATALOGS = { en, fr };
