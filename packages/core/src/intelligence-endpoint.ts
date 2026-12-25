/** Called when no AI service was ever set up: a developer's local one, or nobody. */
export const UNSET_INTELLIGENCE_ENDPOINT = "http://localhost:3002";

/**
 * Does `text` (an endpoint, or an error naming the one it called) mean the
 * built-in default, with no `INTELLIGENCE_HUB_URL` set? Then no AI service is
 * connected to this pod: a registered one has its own address (one registered
 * at this very address, a developer's, reads as none while it is down). Pure of any
 * database, so the failure door (`utils/ai-failure.ts`) may ask it.
 */
export function isUnsetIntelligenceEndpoint(text: string): boolean {
  return (
    !process.env.INTELLIGENCE_HUB_URL &&
    text.includes(UNSET_INTELLIGENCE_ENDPOINT)
  );
}
