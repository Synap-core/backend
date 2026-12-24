/**
 * Is the reader on a PHONE?
 *
 * It matters for one reason: the invite's Done screen offers the mobile app's
 * pairing link (Relay) on a phone only (`open-in.ts` `joinedDoors`). A tablet
 * or a browser on a computer is not a phone.
 *
 * `mobileHint` is `navigator.userAgentData.mobile` where the browser has it
 * (Chromium): the browser's own answer, so it wins over sniffing. Everywhere
 * else (Safari, Firefox) the user agent string is all there is; the pattern is
 * the conventional phone set — iPhone/iPod, Android WITH "Mobile" (an Android
 * tablet omits it), and the long tail that still says "Mobi".
 */
export function isPhone(userAgent: string, mobileHint?: boolean): boolean {
  if (typeof mobileHint === "boolean") return mobileHint;
  if (/iPad/i.test(userAgent)) return false;
  return /iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile|Opera Mini|Mobi/i.test(
    userAgent
  );
}
