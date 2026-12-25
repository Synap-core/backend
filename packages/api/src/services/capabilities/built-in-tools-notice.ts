/**
 * Tell the pod's admins, once, what a start did with the built-in tools
 * (`ensure-synap-core.ts`), through the shared admin door. Never throws.
 *
 *   added        an update brought tools to a pod that already had some, from
 *                before the list of seeded tools: one somebody had removed may
 *                be among them;
 *   switchedOff  removed here, made again by an older version of the software;
 *   leftAsIs     the same, but changed since: left as it is.
 */
const SHOWN = 10;

function listed(tools: string[]): string {
  const more = tools.length - SHOWN;
  return (
    tools.slice(0, SHOWN).join(", ") + (more > 0 ? ` and ${more} more` : "")
  );
}

export async function tellBuiltInTools(what: {
  added?: string[];
  switchedOff?: string[];
  leftAsIs?: string[];
}): Promise<void> {
  const { added = [], switchedOff = [], leftAsIs = [] } = what;
  const summary = [
    added.length > 0 &&
      `Added with this update: ${listed(added)}. Switch off or remove what you do not want.`,
    switchedOff.length > 0 &&
      `Removed here before, brought back by an older version of the software, and now switched off: ${listed(switchedOff)}.`,
    leftAsIs.length > 0 &&
      `Removed here before, brought back by an older version of the software, and changed since, so left as it is: ${listed(leftAsIs)}.`,
  ]
    .filter(Boolean)
    .join(" ");
  if (!summary) return;
  // On use: the presence gate comes with it, and every install imports this.
  const { notifyPodAdmins } = await import("../presence/mode-change.js");
  await notifyPodAdmins({ type: "system.built_in_tools", data: { summary } });
}
