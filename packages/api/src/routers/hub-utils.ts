/**
 * Hub Protocol Utilities
 *
 * Functions for JWT token generation, validation, and audit logging
 * for the Hub Protocol V1.0
 */

import crypto from "crypto";
import jwt from "jsonwebtoken";
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import { recordLogOnly, type LogOnlyEventType } from "@synap/events";
import type { InsightActionLine } from "./hub-transform.js";

const logger = createLogger({ module: "hub-utils" });

// ============================================================================
// JWT CONFIGURATION
// ============================================================================

// HUB_JWT_SECRET: explicit env var takes priority. If not set, derive deterministically
// from JWT_SECRET (which every pod already has). This eliminates a redundant secret.
const HUB_JWT_SECRET =
  process.env.HUB_JWT_SECRET ||
  (process.env.JWT_SECRET
    ? crypto
        .createHmac("sha256", process.env.JWT_SECRET)
        .update("hub-jwt-secret")
        .digest("hex")
    : crypto.randomBytes(32).toString("hex"));

if (
  process.env.NODE_ENV === "production" &&
  !process.env.HUB_JWT_SECRET &&
  !process.env.JWT_SECRET &&
  process.env.SKIP_SECRET_VALIDATION !== "true"
) {
  throw new Error(
    "Neither HUB_JWT_SECRET nor JWT_SECRET is set. At least one is required in production."
  );
}

// ============================================================================
// TOKEN PAYLOAD TYPES
// ============================================================================

export interface HubTokenPayload {
  userId: string;
  requestId: string;
  scope: string[];
  iat: number;
  exp: number;
}

// ============================================================================
// TOKEN GENERATION
// ============================================================================

/**
 * Generate a JWT token for Hub access
 *
 * @param userId - User ID
 * @param requestId - Request ID from Hub
 * @param scope - List of permissions (e.g., ['preferences', 'calendar'])
 * @param expiresIn - Duration in seconds (60-300, default: 300)
 * @returns Token JWT and expiration timestamp
 */
export function generateHubAccessToken(
  userId: string,
  requestId: string,
  scope: string[],
  expiresIn: number = 300
): { token: string; expiresAt: number } {
  // Clamp expiresIn between 1 and 300 seconds
  const validExpiresIn = Math.max(1, Math.min(300, expiresIn));

  const now = Math.floor(Date.now() / 1000);
  const exp = now + validExpiresIn;

  const payload: HubTokenPayload = {
    userId,
    requestId,
    scope,
    iat: now,
    exp,
  };

  const token = jwt.sign(payload, HUB_JWT_SECRET, {
    algorithm: "HS256",
    // expiresIn provided via payload.exp
  });

  logger.debug(
    { userId, requestId, scope, expiresIn: validExpiresIn },
    "Hub access token generated"
  );

  return {
    token,
    expiresAt: exp * 1000, // Return in milliseconds
  };
}

// ============================================================================
// TOKEN VALIDATION
// ============================================================================

/**
 * Validate a Hub JWT token
 *
 * @param token - JWT token to validate
 * @returns Decoded payload or null if invalid
 */
export function validateHubToken(token: string): HubTokenPayload | null {
  try {
    const decoded = jwt.verify(token, HUB_JWT_SECRET, {
      algorithms: ["HS256"],
    }) as HubTokenPayload;

    // Verify token hasn't expired
    const now = Math.floor(Date.now() / 1000);
    if (decoded.exp < now) {
      logger.warn({ exp: decoded.exp, now }, "Hub token expired");
      return null;
    }

    // Verify required fields
    if (!decoded.userId || !decoded.requestId || !decoded.scope) {
      logger.warn({ decoded }, "Hub token missing required fields");
      return null;
    }

    return decoded;
  } catch (error) {
    logger.warn({ err: error }, "Hub token validation failed");
    return null;
  }
}

// ============================================================================
// AUDIT LOGGING
// ============================================================================

export type HubAccessEventType =
  | "token.generated"
  | "data.requested"
  | "insight.submitted"
  | "semantic.search";

/**
 * Log a Hub access event for audit trail
 *
 * @param userId - User ID
 * @param requestId - Request ID
 * @param action - Action type ('token.generated' | 'data.requested' | 'insight.submitted' | 'semantic.search')
 * @param metadata - Additional metadata
 */
export async function logHubAccess(
  userId: string,
  requestId: string,
  action: HubAccessEventType,
  metadata?: Record<string, unknown>
): Promise<void> {
  try {
    await recordLogOnly(db, {
      type: "accessLogs.create",
      subjectType: "accessLogs",
      subjectId: requestId,
      data: {
        action,
        requestId,
        ...metadata,
      },
      userId,
      source: "system",
      correlationId: requestId,
    });

    logger.debug({ userId, requestId, action }, "Hub access logged");
  } catch (error) {
    // Don't fail the request if audit logging fails
    logger.error(
      { err: error, type: "accessLogs.create", userId, requestId, action },
      "Failed to log Hub access"
    );
  }
}

/**
 * Write what a hub insight asks for: one request line per action. A hub never
 * writes a fact, so an action naming a type the pod itself announces (or one
 * nobody catalogued) is refused by the door, and the caller reports it.
 */
export async function recordInsightAction(
  action: InsightActionLine
): Promise<string> {
  const { id } = await recordLogOnly(db, {
    ...action,
    type: action.type as LogOnlyEventType,
    subjectType: action.type.split(".")[0]!,
    source: "automation",
  });
  return id;
}
