/**
 * The words of the changes waiting on an object, drawn on its page
 * (`proposed-changes.tsx`), as catalogs (`@synap-core/types/i18n`): English
 * is the source and the type. Member words: a change, a request, never the
 * internal ones (`lib/member-console-words.test.ts` scans this file). DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "chip.count":
    "{n, plural, one {# proposed change} other {# proposed changes}}",
  "chip.countMore": "More than {n} proposed changes",
  "chip.overlap": "they overlap",
  "read.failed": "Couldn’t check for proposed changes.",
  "read.retry": "Try again",
  "panel.label": "Proposed changes, oldest first",
  "panel.position": "{i} of {n}",
  "panel.previous": "Previous change",
  "panel.next": "Next change",
  "panel.showNow": "Show as it is now",
  "panel.overlap":
    "This change touches the same part as another one waiting. Approving one shows the other as changed since it was asked.",
  "picker.item": "{title} · {when}",
  "picker.itemBy": "{title} · {who} · {when}",
  "request.loading": "Loading the proposed change",
  "decideThere.text":
    "This change needs a choice that only its request page offers: which existing record it means, or the values it runs with.",
  "decideThere.door": "Decide on the request page",
  // Decided here, but the request could not be read again to draw its line.
  "decided.unread": "Decided. This page couldn’t show it yet: reload it.",
  // A board change, when the board's own renderer cannot draw it.
  "board.loading": "Loading the board",
  "board.changes":
    "{n, plural, one {Changes # shape on the board} other {Changes # shapes on the board}}",
  "board.removes":
    "{n, plural, one {Removes # shape from the board} other {Removes # shapes from the board}}",
  // A board change decided shape by shape: each shape can be left out.
  "board.shapes.toggle": "Choose shapes · {kept} of {n} will change",
  "board.shapes.label": "The shapes this change touches",
  "board.shapes.none":
    "Every shape is left out: approving changes nothing on the board.",
  "board.shape.name": "Shape {n}",
  "board.shape.text": "“{text}”",
  "board.shape.line": "{name}: {what}",
  "board.shape.moved": "moved",
  "board.shape.resized": "resized",
  "board.shape.restyled": "restyled",
  "board.shape.removed": "removed",
  "board.shape.leftOut": "Left out, stays as it is",
} as const;

export const fr: Catalog<typeof en> = {
  "chip.count":
    "{n, plural, one {# modification proposée} other {# modifications proposées}}",
  "chip.countMore": "Plus de {n} modifications proposées",
  "chip.overlap": "elles se recoupent",
  "read.failed": "Impossible de vérifier les modifications proposées.",
  "read.retry": "Réessayer",
  "panel.label":
    "Modifications proposées, de la plus ancienne à la plus récente",
  "panel.position": "{i} sur {n}",
  "panel.previous": "Modification précédente",
  "panel.next": "Modification suivante",
  "panel.showNow": "Afficher tel quel",
  "panel.overlap":
    "Cette modification touche la même partie qu’une autre en attente. Approuver l’une affiche l’autre comme modifiée depuis la demande.",
  "picker.item": "{title} · {when}",
  "picker.itemBy": "{title} · {who} · {when}",
  "request.loading": "Chargement de la modification proposée",
  "decideThere.text":
    "Cette modification demande un choix que seule sa page de demande propose : l’enregistrement existant qu’elle désigne, ou les valeurs avec lesquelles elle s’exécute.",
  "decideThere.door": "Décider sur la page de la demande",
  "decided.unread":
    "C’est décidé. Cette page n’a pas encore pu l’afficher : rechargez-la.",
  "board.loading": "Chargement du tableau",
  "board.changes":
    "{n, plural, one {Modifie # forme du tableau} other {Modifie # formes du tableau}}",
  "board.removes":
    "{n, plural, one {Retire # forme du tableau} other {Retire # formes du tableau}}",
  "board.shapes.toggle": "Choisir les formes · {kept} sur {n} changeront",
  "board.shapes.label": "Les formes que touche cette modification",
  "board.shapes.none":
    "Toutes les formes sont laissées de côté\u00a0: approuver ne change rien au tableau.",
  "board.shape.name": "Forme {n}",
  "board.shape.text": "«\u00a0{text}\u00a0»",
  "board.shape.line": "{name} : {what}",
  "board.shape.moved": "déplacée",
  "board.shape.resized": "redimensionnée",
  "board.shape.restyled": "restylée",
  "board.shape.removed": "retirée",
  "board.shape.leftOut": "Laissée de côté, reste telle quelle",
};

export const PROPOSED_CHANGES_CATALOGS = { en, fr };
