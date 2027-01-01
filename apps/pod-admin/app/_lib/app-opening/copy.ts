import type { Catalog } from "@synap-core/types/i18n";

/** The "Opening <app>" screen (`app-opening.tsx`), wherever it is drawn. */
export const en = {
  "opening.unknown": "One moment…",
  "opening.app": "Opening {name}",
  "opening.slow": "One more moment.",
  "opening.failed": "{name} didn’t open",
  "opening.failedUnknown": "The page didn’t open",
  "opening.noAnswer": "Your account didn’t answer.",
  "opening.retry": "Try again",
};

export const fr: Catalog<typeof en> = {
  "opening.unknown": "Un instant…",
  "opening.app": "On ouvre {name}",
  "opening.slow": "Encore un instant.",
  "opening.failed": "{name} ne s’est pas ouvert",
  "opening.failedUnknown": "La page ne s’est pas ouverte",
  "opening.noAnswer": "Votre compte n’a pas répondu.",
  "opening.retry": "Réessayer",
};
