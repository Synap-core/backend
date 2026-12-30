/**
 * An app the desktop app made and kept on the computer, handed to this page so
 * it can be made a cell of the pod. The desktop app answers only the window it
 * opened for that, and keeps its file until the pod has the cell.
 */
export interface AppOnComputer {
  name: string;
  /** What was asked for when it was made. */
  wish: string;
  html: string;
}

type Call = (
  name: string,
  input?: unknown
) => Promise<{ result?: unknown; error?: string }>;

async function ask(name: string, input?: unknown): Promise<unknown> {
  const { synapDesktop } = window as { synapDesktop?: { call?: Call } };
  if (!synapDesktop?.call) throw new Error("nobody answers");
  const { result, error } = await synapDesktop.call(name, input);
  if (error) throw new Error(error);
  return result;
}

export async function appOnComputer(): Promise<AppOnComputer> {
  const app = (await ask("cell.toMove")) as Partial<AppOnComputer> | null;
  if (!app?.html || !app.name) throw new Error("nothing to move");
  return { name: app.name, wish: app.wish ?? "", html: app.html };
}

/** The pod has it: the desktop app checks, then lets go of its own copy. */
export const keptOnPod = (typeKey: string) => ask("cell.moved", { typeKey });
