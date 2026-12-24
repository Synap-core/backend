/**
 * The look of a "do this now" button inside a card. On its own page it is the
 * page's filled primary; inside "Keep your access" (`quiet`) the page already
 * has ONE filled button (Continue), so the cards' actions are flat.
 */
export function actionLook(quiet?: boolean) {
  return quiet
    ? ({ color: "default", variant: "flat" } as const)
    : ({ color: "primary" } as const);
}
