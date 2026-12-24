import type { LucideIcon } from "lucide-react";
import type { KindShape, ProcessRefLike } from "../../../_lib/kind-home/model";
import type { KindReads } from "./kind-reads";
import type { KindField } from "./kind-cards-model";

/** What the page hands each tab and the side panel: one set of reads. */
export interface KindCtx {
  slug: string;
  /** The kind's profile id: a view of it is scoped to it. */
  profileId: string;
  name: string;
  role: boolean;
  shape: KindShape;
  mark: { Icon: LucideIcon; color: string };
  reads: KindReads;
  /** Entities of this kind; null = unread. */
  recordCount: number | null;
  fields: readonly KindField[];
  processes: readonly ProcessRefLike[] | null;
  processesRead: "loading" | "failed" | "ready";
  onRetryProcesses: () => void;
  /** Records filtered to one stage (the Records tab). */
  openStage: (key: string) => void;
  openRecord: (id: string) => void;
  /** The text a person hands their AI to set this kind up. */
  setupRequest: string;
}
