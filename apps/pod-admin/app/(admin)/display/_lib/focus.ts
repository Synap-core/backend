/**
 * Display's keyboard focus mark: an OUTLINE in the measured focus token
 * (`outline-focus`, `--synap-focus-ring`: 3:1 on every neutral ground), never
 * a box-shadow ring (rule keyboard-and-focus §4). One string, so every door
 * of the Views and Building blocks pages shows the same mark.
 */
export const FOCUS_OUTLINE =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/**
 * A text link drawn as an underlined word (a cell's name, a kind's name):
 * the underline dims until hover, with the same focus mark.
 */
export const LINK_UNDERLINE = `rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`;
