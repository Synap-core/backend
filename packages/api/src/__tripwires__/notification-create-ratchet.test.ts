import { describeCallSiteRatchet } from "./call-site-ratchet.js";

/**
 * TRIPWIRE — direct notification create sites only go DOWN. A new notification
 * comes from a fact and a reaction to it, not from one more call beside a
 * write.
 *
 * Counted: every `NotificationService.create…(` / `.from…(` (the builders
 * `fromProposal`, `fromSkillTrigger`, …) and `createNotificationViaService(`
 * (the jobs side of the same door), including the door's own internal calls.
 *
 * NOT covered: a call through an injected function (`deps.notify(input)`: only
 * the line that names the service is counted, so a second caller of that seam
 * passes), a loop that multiplies one site, and a producer that writes the
 * table itself (`notifications-one-write-door` refuses that).
 */
describeCallSiteRatchet({
  noun: "notification create sites",
  insteadDo:
    "A new notification comes from a fact and a reactor: owe the fact (oweEvent) and declare the notify reaction in BUILT_IN_REACTIONS (packages/jobs/src/utils/reactions.ts).",
  forms: {
    service: /\bNotificationService\s*\.\s*(?:create\w*|from\w+)\s*\(/g,
    viaService: /\bcreateNotificationViaService\s*\(/g,
  },
  prefilter: ["NotificationService", "createNotificationViaService"],
  sample: [
    "// NotificationService.create(x) in prose",
    "export async function createNotificationViaService(input) {}",
    "type I = Parameters<typeof NotificationService.create>[0];",
    "await NotificationService.create({ type });",
    "await NotificationService.createForWorkspace({ type });",
    "void NotificationService.fromProposal({ id });",
    "const id = await createNotificationViaService({ type });",
  ],
  expected: { service: 3, viaService: 1 },
});
