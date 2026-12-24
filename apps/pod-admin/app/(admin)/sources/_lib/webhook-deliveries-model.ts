/**
 * The body of a webhook source's page, as pure functions: ONE state of the
 * "what came in" section, and ONE outcome mark per delivery. The door
 * (`integrations.adminListInboundDeliveries`) derives each delivery's state
 * once; this only decides how the page says it.
 */
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { SourceTone } from "./source-page-model";

/** `InboundDeliveryState` of the API door. */
export type DeliveryState =
  "delivered" | "retrying" | "failed" | "nothing_reacted";

export interface DeliveryInput {
  id: string;
  event: string | null;
  deliveryId: string | null;
  receivedAt: Date | string;
  state: DeliveryState;
  attempts: number;
  lastError: string | null;
  nextTryAt: Date | string | null;
  /** What it became, on a source that belongs to a service; null = a plain source, or not run yet. */
  arrival?: DeliveryArrival | null;
}

/** `InboundArrival` of the API door (the link is not drawn here). */
export type DeliveryArrival =
  | { kind: "fact"; type: string; subjectRef: string; duplicate?: true }
  | { kind: "not_used"; reason: string }
  | { kind: "failed"; reason: string; retry: boolean };

/** Which line says what a delivery became; none for a plain source. */
export function arrivalView(
  arrival: DeliveryArrival | null | undefined
): "none" | "fact" | "not_used" | "failed" | "retry" {
  if (!arrival) return "none";
  if (arrival.kind === "failed") return arrival.retry ? "retry" : "failed";
  return arrival.kind;
}

/** The ONE thing the section draws, in this order of precedence. */
export type DeliveriesBody =
  "admin_only" | "loading" | "failed" | "empty" | "rows";

export function deliveriesBody(input: {
  /** A pod admin, on a source with a space: the door's own condition. */
  canRead: boolean;
  isLoading: boolean;
  isError: boolean;
  rowCount: number;
}): DeliveriesBody {
  if (!input.canRead) return "admin_only";
  // A failed read is never "empty": rows already read stay (a failed next page).
  if (input.isError && input.rowCount === 0) return "failed";
  if (input.isLoading) return "loading";
  return input.rowCount === 0 ? "empty" : "rows";
}

/** The mark of a delivery: a tone and a catalog key, never two chips. */
export function deliveryMark(state: DeliveryState): {
  tone: SourceTone;
  labelKey: `deliveries.state.${DeliveryState}`;
} {
  switch (state) {
    case "delivered":
      return { tone: "healthy", labelKey: "deliveries.state.delivered" };
    case "retrying":
      return { tone: "stale", labelKey: "deliveries.state.retrying" };
    case "failed":
      return { tone: "down", labelKey: "deliveries.state.failed" };
    case "nothing_reacted":
      return { tone: "unknown", labelKey: "deliveries.state.nothing_reacted" };
  }
}

/** A row's title: the sender's event, humanized; a delivery with none says so. */
export function deliveryTitle(event: string | null, noEvent: string): string {
  const trimmed = event?.trim();
  return trimmed ? humanizeToken(trimmed) : noEvent;
}

/** Which detail line follows the time, from the delivery alone. */
export type DeliveryDetail =
  | { kind: "none" }
  | { kind: "retry"; attempts: number; nextTryAt: Date | string | null }
  | { kind: "error"; message: string | null }
  | { kind: "no_rule"; message: string | null };

export function deliveryDetail(d: DeliveryInput): DeliveryDetail {
  const message = d.lastError?.trim() || null;
  switch (d.state) {
    case "delivered":
      return { kind: "none" };
    case "retrying":
      return { kind: "retry", attempts: d.attempts, nextTryAt: d.nextTryAt };
    case "failed":
      return { kind: "error", message };
    case "nothing_reacted":
      return { kind: "no_rule", message };
  }
}
