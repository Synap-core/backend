/**
 * The console page a person opened Settings from, for "Back to your pod".
 * Kept in this tab (`sessionStorage`): some pages of Settings are drawn by
 * another layout, so the shell's own state does not survive the way there.
 */
import { isSettingsPath } from "../../../../lib/console-nav";

const KEY = "pod-console.settings.came-from";
const HOME = "/home";

/**
 * PURE: a kept address, if it is a page of this console outside Settings;
 * else Home. Storage is the browser's: never trusted to be ours.
 */
export function cameFrom(kept: string | null): string {
  if (!kept || !/^\/(?![/\\])/.test(kept)) return HOME;
  return isSettingsPath(kept.split(/[?#]/)[0]!) ? HOME : kept;
}

/** Remember the console page the person is on (never one of Settings). */
export function keepCameFrom(address: string): void {
  try {
    window.sessionStorage.setItem(KEY, address);
  } catch {
    // Not kept: Back leads Home.
  }
}

export function readCameFrom(): string {
  try {
    return cameFrom(window.sessionStorage.getItem(KEY));
  } catch {
    return HOME;
  }
}
