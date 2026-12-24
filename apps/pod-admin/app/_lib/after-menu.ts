/** A menu that never says it left does not swallow its act. */
const LONGEST_MS = 1000;

/**
 * Run a menu's act once the menu is gone and the focus is back on what opened
 * it. A dialog opened while the menu still leaves loses the focus to it: the
 * keyboard then stays on the page behind, Esc does nothing, and closing the
 * dialog has nowhere to give the focus back to.
 */
export function afterMenu(trigger: HTMLElement | null, act: () => void): void {
  const start = performance.now();
  const step = () => {
    if (
      document.querySelector('[role="menu"]') &&
      performance.now() - start < LONGEST_MS
    ) {
      requestAnimationFrame(step);
      return;
    }
    trigger?.focus();
    act();
  };
  requestAnimationFrame(step);
}
