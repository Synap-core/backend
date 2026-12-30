/**
 * The space page's "Open to everyone on this pod" control, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT French
 * ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "open.title": "Open to everyone on this pod",
  "open.hint":
    "Everybody on this pod can see this space’s records and documents, calendar events kept there included. Mail and outside conversations stay with the people who have them. People invited to the whole pod later join it. Seeing is not editing: what they can change is the role they are invited with. Closing it again does not remove anyone already in it.",
  "open.locked":
    "This space is private or shared by link, so it cannot be opened to the pod from here.",
  "open.switch": "Open {name} to everyone on this pod",
  "open.confirm.title": "Open {name} to everyone on this pod?",
  "open.confirm.body":
    "The records and documents in {name} become visible to every member of this pod (not mail or outside conversations), and people invited to the whole pod will join it. You can close it later, but people who joined stay.",
  "open.confirm.yes": "Open it",
  "open.confirm.no": "Cancel",
  "open.failed": "Couldn’t change who {name} is open to.",
  "open.proposed": "Your request for {name} is waiting for approval.",
};

export const fr: Catalog<typeof en> = {
  "open.title": "Ouvert à tout le monde sur ce pod",
  "open.hint":
    "Toutes les personnes de ce pod voient les fiches et documents de cet espace, événements d’agenda compris. Les e-mails et conversations extérieures restent à ceux qui les ont. Les personnes invitées plus tard sur tout le pod le rejoignent. Voir n’est pas modifier : ce qu’elles peuvent changer dépend du rôle de leur invitation. Le refermer ne retire personne de ceux qui y sont déjà.",
  "open.locked":
    "Cet espace est privé ou partagé par lien : il ne peut pas être ouvert au pod d’ici.",
  "open.switch": "Ouvrir {name} à tout le monde sur ce pod",
  "open.confirm.title": "Ouvrir {name} à tout le monde sur ce pod ?",
  "open.confirm.body":
    "Les fiches et documents de {name} deviennent visibles pour chaque membre de ce pod (pas les e-mails ni les conversations extérieures), et les personnes invitées sur tout le pod le rejoignent. Vous pourrez le refermer, mais celles qui l’ont rejoint restent.",
  "open.confirm.yes": "Ouvrir",
  "open.confirm.no": "Annuler",
  "open.failed": "Impossible de changer qui peut accéder à {name}.",
  "open.proposed": "Votre demande pour {name} attend une approbation.",
};

export const OPEN_TO_POD_CATALOGS = { en, fr };
