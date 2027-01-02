/**
 * What the pod's SHORT confirm window says of one request and only the pod
 * can read (founder decision b6c627c9, 2 Jan 2027): which app asked, which
 * account a message leaves from, whether it is the first one to that address,
 * and how long a deletion can be taken back.
 *
 * Added by `proposals.get` for a person at their own console who may decide
 * the request, while it waits. Each part is present only when the pod read it
 * for certain: an absent part is "not known", and the window then shows the
 * whole request instead (`short-sheet-model.ts` in pod admin).
 */

/** The app whose key filed the request. */
export interface ProposalConfirmApp {
  name: string;
  /** The id the app signs people in with. */
  clientId: string;
}

/** An email sent by a tool the person connected. */
export interface ProposalConfirmEmail {
  via: "tool";
  /** The run's parameters that carry the address, the subject and the text. */
  fields: { to: string; subject: string; text: string };
  /** The account it leaves from, by its own name. */
  account: string;
  /** The person the address belongs to, when the pod holds them with it. */
  recipientName: string | null;
  /**
   * The addresses (lower case) the pod holds no earlier message to: none
   * approved here, none in a conversation it keeps.
   */
  firstTo: string[];
}

/** A message in the one conversation the person has with someone. */
export interface ProposalConfirmChat {
  via: "conversation";
  /** The person the conversation is with. */
  recipientId: string;
  /** Their phone number, when the tool names people by it. */
  phone: string | null;
  /** The pod holds no message sent to them in that tool. */
  first: boolean;
}

export type ProposalConfirmSend = ProposalConfirmEmail | ProposalConfirmChat;

/** How long what is deleted can be taken back. */
export interface ProposalConfirmRestore {
  /** Days from the deletion; null when no date ends it. */
  days: number | null;
}

export interface ProposalConfirm {
  app?: ProposalConfirmApp;
  send?: ProposalConfirmSend;
  restore?: ProposalConfirmRestore;
}

/** One recipient, as an address line names them. */
export interface MailRecipient {
  name: string | null;
  address: string;
}

const ADDRESS =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
const NAMED = /^([^<>@",;:\\]{1,120})<([^<>\s]+)>$/;
/** More recipients than this are read on the whole request. */
export const MAIL_RECIPIENTS_MAX = 50;

/**
 * The recipients of an address line, in order, or null when any part of it is
 * not a plain `address` or `Name <address>`: never a list with one left out.
 */
export function readMailRecipients(line: unknown): MailRecipient[] | null {
  if (typeof line !== "string" || /\p{C}/u.test(line)) return null;
  const parts = line.split(",").map((part) => part.trim());
  if (parts.length > MAIL_RECIPIENTS_MAX) return null;
  const out: MailRecipient[] = [];
  for (const part of parts) {
    const named = NAMED.exec(part);
    const address = named ? named[2]! : part;
    if (!ADDRESS.test(address)) return null;
    out.push({ name: named ? named[1]!.trim() || null : null, address });
  }
  return out;
}
