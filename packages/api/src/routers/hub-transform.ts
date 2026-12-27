/**
 * Hub Insight Transformation
 *
 * Reads the request lines a HubInsight asks the pod to write.
 */

import type { HubInsight } from "@synap-core/hub-protocol";
import { isValidEventType } from "@synap/events";
import { ValidationError } from "@synap-core/core";
import { createLogger } from "@synap-core/core";
import { randomUUID } from "crypto";

const logger = createLogger({ module: "hub-transform" });

/** One action of an insight, as the line it asks the pod to write. */
export interface InsightActionLine {
  type: string;
  subjectId: string;
  data: Record<string, unknown>;
  userId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
}

/**
 * The lines a HubInsight asks for, one per action
 *
 * @param insight - The insight to transform
 * @param userId - User ID
 * @param requestId - Request ID (for correlation)
 * @throws ValidationError if insight cannot be transformed
 */
export async function transformInsightToEvents(
  insight: HubInsight,
  userId: string,
  requestId: string
): Promise<InsightActionLine[]> {
  const events: InsightActionLine[] = [];

  // Verify that the insight type is supported
  if (insight.type !== "action_plan" && insight.type !== "automation") {
    throw new ValidationError(
      `Insight type '${insight.type}' cannot be transformed into events. Only 'action_plan' and 'automation' are supported.`,
      { insightType: insight.type }
    );
  }

  // If no actions, return empty array
  if (!insight.actions || insight.actions.length === 0) {
    logger.warn(
      { insightType: insight.type },
      "Insight has no actions to transform"
    );
    return events;
  }

  // Transform each action into an event
  for (const [index, action] of insight.actions.entries()) {
    // Validate that the event type is valid
    const isValid = isValidEventType(action.eventType);

    if (!isValid) {
      // DEBUG: Double check using isGeneratedEventType directly and log available types
      const { isGeneratedEventType, getAllGeneratedEventTypes } =
        await import("@synap/events");
      const isGenerated = isGeneratedEventType(action.eventType);
      const allEvents = getAllGeneratedEventTypes();

      logger.error(
        {
          eventType: action.eventType,
          isValidWrapper: isValid,
          isGeneratedDirect: isGenerated,
          availableEventCount: allEvents.length,
          sampleEvents: allEvents.slice(0, 5),
        },
        "Event type validation failed details"
      );

      if (!isGenerated) {
        throw new ValidationError(
          `Invalid event type: '${action.eventType}'. Action index: ${index}`,
          { eventType: action.eventType, actionIndex: index }
        );
      } else {
        logger.warn(
          { eventType: action.eventType },
          "isValidEventType returned false but isGeneratedEventType returned true. Proceeding."
        );
      }
    }

    // Create the event
    const event: InsightActionLine = {
      type: action.eventType,
      data: action.data,
      userId,
      subjectId:
        action.subjectId ||
        (action.data.entityId as string | undefined) ||
        (action.data.id as string | undefined) ||
        randomUUID(),
      correlationId: insight.correlationId,
      metadata: {
        requestId,
        ...action.metadata,
        requiresConfirmation: action.requiresConfirmation,
        priority: action.priority,
        hubInsightType: insight.type,
        hubConfidence: insight.confidence,
        hubReasoning: insight.reasoning,
      },
    };

    events.push(event);
  }

  logger.debug(
    {
      insightType: insight.type,
      eventsCount: events.length,
    },
    "Transformed insight to events"
  );

  return events;
}
