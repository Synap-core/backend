/**
 * WebSocket Server Setup for Real-Time Collaboration
 *
 * This is a standalone Node.js/Bun server that handles:
 * - Phase 4: Generic presence (documents, timelines, sidebar)
 * - Phase 5: Yjs sync (whiteboards + documents)
 *
 * Can run independently or alongside the main API server
 */

import { Server as SocketIOServer } from "socket.io";
import { createServer } from "http";
import { CollaborationManager } from "./collaboration-manager.js";
import { setupYjsServer, type YjsServerInstance } from "./yjs-server.js";
import { setupBridge } from "./bridge.js";
import { startDeviceSocketSweep, trackDeviceSocket } from "./device-sockets.js";
import {
  startTicketSocketSweep,
  trackPresenceTicketSocket,
  trackTicketSocket,
} from "./ticket-sockets.js";
import type { RealtimePrincipal } from "./room-authz.js";
import { handshakeRooms } from "./presence-rooms.js";
import {
  admitPresenceHandshake,
  mayJoinPresenceRoom,
  selfRoomsOf,
} from "./presence-auth.js";
import {
  startPresenceSweep,
  sweepPresenceSocket,
  type SweptSocket,
} from "./presence-sweep.js";
import { startYjsSweep } from "./yjs-sweep.js";
import { createAccessRecheck, type StoredSessions } from "./access-recheck.js";
import { isAllowedRealtimeOrigin } from "./realtime-origin.js";

const PORT = parseInt(process.env.REALTIME_PORT || "4001", 10);

// Create HTTP server
const httpServer = createServer();

// Create Socket.IO server
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: (origin, cb) => {
      void isAllowedRealtimeOrigin(origin)
        .then((ok) => cb(null, ok))
        // Never surface the DB/parse error to the client as a 500 — deny.
        .catch(() => cb(null, false));
    },
    credentials: true,
    methods: ["GET", "POST", "OPTIONS"], // Include OPTIONS for preflight
  },
  transports: ["websocket", "polling"],
  // Allow Socket.IO to work behind reverse proxy (Caddy)
  allowEIO3: true,
  // Path for Socket.IO (must match Caddy route)
  path: "/socket.io/",
  // Connection state recovery (helps with reconnections). A recovered socket
  // gets its rooms back, so it must pass the auth middlewares again: with
  // skipMiddlewares it kept streaming after its session, key or membership
  // ended. presence-sweep.ts re-checks the sockets that stay open.
  connectionStateRecovery: {
    maxDisconnectionDuration: 2 * 60 * 1000, // 2 minutes
    skipMiddlewares: false,
  },
});

// ============================================================================
// PHASE 3: Setup HTTP Bridge for Inngest Workers
// ============================================================================
// Allows workers to emit real-time events to connected clients via HTTP POST
// Also handles Yjs state management endpoints
// Use lazy getter because yjsServer is created after bridge setup
let yjsServerRef: YjsServerInstance | null = null;
setupBridge(
  io,
  httpServer,
  () => yjsServerRef,
  createAccessRecheck({
    presence: () =>
      io.of("/presence").sockets.values() as Iterable<SweptSocket>,
    yjs: () => yjsServerRef?.openSockets() ?? [],
    stored: () => storedSessionsOf(io),
  })
);

/** What each namespace keeps of dropped connections (state recovery is on above). */
function storedSessionsOf(server: SocketIOServer): StoredSessions[] {
  return [...server._nsps.values()].flatMap(
    (nsp) => (nsp.adapter as { sessions?: StoredSessions }).sessions ?? []
  );
}

// Log all connection attempts (for debugging WebSocket routing)
io.engine.on("connection_error", (err) => {
  console.error("[Socket.IO] Connection error:", err.req?.headers, err.message);
});

io.engine.on("initial_headers", (headers, req) => {
  console.log("[Socket.IO] Initial connection attempt:", {
    method: req.method,
    url: req.url,
    origin: req.headers.origin,
    upgrade: req.headers.upgrade,
    connection: req.headers.connection,
  });
});

// Namespace for generic presence/collaboration
const presenceNamespace = io.of("/presence");
const collaborationManager = new CollaborationManager(presenceNamespace);

// Setup Yjs CRDT sync
// NOTE: y-socket.io creates /yjs namespace internally!
// Don't create io.of('/yjs') manually - just pass the full io server
const yjsServer = setupYjsServer({
  io, // Pass full server, y-socket.io creates /yjs namespace
  persistenceInterval: 10000,
});
yjsServerRef = yjsServer; // Make available to bridge for /yjs/state and /yjs/restore endpoints

/**
 * Generic Presence WebSocket Handler (/presence namespace)
 *
 * Auth contract (Phase 3A):
 *   • `userId` (existing path) — human or agent user. The handshake also
 *     supplies `viewId` or `workspaceId` for room membership. Unchanged.
 *   • `apiKey` (new path)      — a service-account API key with the
 *     `realtime:observe` scope. The key is bcrypt-validated against
 *     `api_keys` and the resolved row's `userId` is used as the socket's
 *     principal.
 *   • `userId` + a presence ticket (0488) — pod admin's signed-in session:
 *     its person's own `user:` room only (presence-auth.ts).
 *
 * Both paths converge on the same downstream behavior (room joins, presence
 * tracking). The only observable difference is the principal type, exposed
 * to the rest of the server via `socket.data.principal`.
 *
 * Room authorization: every room a socket joins — the handshake's
 * `workspaceId` / `viewId` and every `join-room` — passes ONE gate,
 * `canPrincipalJoinRoom` (room-authz.ts). A key gets no bypass: it joins what
 * its owner may join, narrowed by its bound workspace and grant.
 */
presenceNamespace.use(async (socket, next) => {
  // The one admission (presence-auth.ts): exactly one of (userId, apiKey),
  // a presence ticket only for its person's own room, and the handshake's
  // workspace / view rooms through the room gate.
  const admitted = await admitPresenceHandshake(
    socket.handshake.auth as Record<string, unknown>
  );
  if (!admitted.ok) return next(new Error(admitted.error));

  socket.data.principal = admitted.principal;
  if (admitted.deviceId) trackDeviceSocket(socket, admitted.deviceId);
  // A presence ticket's socket ends with the Kratos session it recorded, and
  // at its max age (a sign-out is not seen: the client asks a fresh ticket).
  if (admitted.sessionTicket)
    trackPresenceTicketSocket(socket, admitted.sessionTicket);
  // A pod app's presence ticket's socket ends with its connection key (0552).
  if (admitted.appTicket)
    trackTicketSocket(socket, admitted.appTicket.apiKeyId);
  return next();
});

presenceNamespace.on("connection", (socket) => {
  console.log(`[Presence] Client connected: ${socket.id}`);

  // The middleware above guarantees one of these two principal shapes.
  const principal = socket.data.principal as
    (RealtimePrincipal & { keyName?: string }) | undefined;

  // Back from a drop with the rooms it had (state recovery): the middleware
  // asked again about its handshake's rooms, this asks about the others.
  if (socket.recovered)
    void sweepPresenceSocket(socket as unknown as SweptSocket);

  if (!principal) {
    // Defense in depth — should never happen given the middleware.
    console.error("[Presence] No principal on socket, disconnecting");
    socket.disconnect();
    return;
  }

  // The desktop app says what it is: it opens what an agent shows, where a
  // browser tab does not (`GET /bridge/screens`).
  socket.data.desktop = socket.handshake.auth.client === "desktop";

  const { userId } = principal;
  const isServiceAccount = principal.kind === "service";

  // Service-account observers connect at the workspace (or pod) level; they
  // skip user-level handshake fields entirely.
  const userName = isServiceAccount
    ? (principal.keyName ?? null)
    : typeof socket.handshake.auth.userName === "string"
      ? socket.handshake.auth.userName
      : null;
  const viewType =
    typeof socket.handshake.auth.viewType === "string"
      ? socket.handshake.auth.viewType
      : null;
  const workspaceId =
    typeof socket.handshake.auth.workspaceId === "string"
      ? socket.handshake.auth.workspaceId
      : null;

  // The view (or workspace-level view) this socket is present in, and the
  // rooms it joins unasked: the SAME derivation the handshake gate authorized
  // (presence-rooms.ts). NULL is a legitimate state — see the pod-altitude
  // note below.
  const { effectiveViewId, rooms: handshakeRoomIds } = handshakeRooms(
    socket.handshake.auth as Record<string, unknown>
  );

  // ── Self-scoped rooms — joined at EVERY altitude ────────────────────────
  // Join user-specific room so bridge emissions to user:${userId} reach this client.
  // Service accounts get their own user room too — keeps direct-to-key
  // emits possible in the future without a special-case branch.
  // A pod app's presence ticket (0552) joins its one channel's room instead
  // (`selfRoomsOf`): never its person's own room.
  for (const room of selfRoomsOf(principal)) socket.join(room);

  // POD ALTITUDE. The Browser boots with NO active Space (SynapProvider clears
  // the remembered workspace on first membership resolution), so `workspaceId`
  // is null on the very first connect. This handler used to disconnect such a
  // socket outright ("Missing viewId or workspaceId"), which meant the realtime
  // connection never established until the user entered a Space.
  //
  // The socket is nevertheless FULLY authenticated: the handshake middleware
  // validated the Kratos session token and matched it to `auth.userId` (that
  // check does not depend on a workspace). So we hold the connection and give
  // it its self-scoped rooms — no auth was weakened to get here.
  //
  // No separate `pod:` room: pod-wide events already route to `user:${userId}`
  // (see `domain-event-bridge.ts` — no workspaceId ⇒ the owner's user room), and
  // the socket joins that unconditionally below. A pod room keyed on the user's
  // own id would hold the same single principal and have no producer, while
  // costing a `pod_members` lookup on EVERY connection. A *shared* pod room is
  // not an option either: `pod-membership.ts:24-31` is explicit that "an
  // un-faceted pod-wide entity stays owner-private", so pod-wide ≠ visible to
  // all pod members, and fanning one out would leak owner-private rows.
  //
  // The view (or workspace-level view) room, and the workspace room so bridge
  // emissions to workspace:${workspaceId} reach this client — each one passed
  // the handshake gate.
  for (const room of handshakeRoomIds) socket.join(room);

  // Presence is defined RELATIVE TO A VIEW — a pod-altitude socket has nothing
  // to be present in, so it registers no presence session (and no stale
  // `view:null` room shows up in the stats). It still gets `presence:init` so
  // the client's ready-state handshake completes identically at both altitudes.
  if (effectiveViewId) {
    // Register user in collaboration manager. Service-account sessions are
    // tracked too, so presence indicators in the dashboard reflect "Eve is
    // watching." (UX layer can choose to hide them if undesirable.)
    // NOTE: the `as` cast preserves pre-existing behavior — the runtime has
    // always allowed `"workspace"` as a viewType for workspace-level sockets,
    // but the literal isn't in the type union in presence-manager.ts. Fixing
    // that union is out of scope for this Phase 3A change.
    const session = collaborationManager.userJoined({
      viewId: effectiveViewId,
      viewType: (viewType || (workspaceId ? "workspace" : "document")) as
        "whiteboard" | "document" | "timeline" | "kanban" | "ai-chat",
      userId,
      userName: userName || (isServiceAccount ? "Service" : "Anonymous"),
      socketId: socket.id,
    });

    console.log(
      `[Presence] ${isServiceAccount ? "Service" : "User"} ${userName || userId} (${userId}) joined ${effectiveViewId}`
    );

    // Send current active users to the new joiner
    const activeUsers = collaborationManager.getActiveUsers(effectiveViewId);
    socket.emit("presence:init", {
      users: activeUsers,
      yourColor: session.color,
    });
  } else {
    console.log(
      `[Presence] ${isServiceAccount ? "Service" : "User"} ${userName || userId} (${userId}) connected at pod altitude (no view/workspace)`
    );
    socket.emit("presence:init", { users: [], yourColor: null });
  }

  // Event: Cursor movement (for non-Yjs views)
  socket.on("cursor:move", (cursor: { x: number; y: number }) => {
    if (!effectiveViewId) return; // pod altitude — no view to broadcast into
    collaborationManager.updateCursor({
      socketId: socket.id,
      viewId: effectiveViewId,
      cursor,
    });
  });

  // Event: Typing indicator
  socket.on(
    "typing",
    (payload: boolean | { isTyping?: boolean; documentId?: string }) => {
      if (!effectiveViewId) return; // pod altitude — no view to broadcast into
      const isTyping =
        typeof payload === "boolean" ? payload : payload?.isTyping === true;
      const documentId =
        typeof payload === "object" && typeof payload?.documentId === "string"
          ? payload.documentId
          : undefined;
      collaborationManager.setTyping({
        socketId: socket.id,
        viewId: effectiveViewId,
        isTyping,
        documentId,
      });
    }
  );

  // Event: Heartbeat (keep session alive). Accept both the legacy fire-and-
  // forget event and the client heartbeat that expects an explicit pong.
  socket.on("heartbeat", () => {
    collaborationManager.heartbeat(socket.id);
  });
  socket.on("ping_heartbeat", () => {
    collaborationManager.heartbeat(socket.id);
    socket.emit("pong_heartbeat");
  });

  // Event: Custom collaboration event
  socket.on("collaboration:event", (event: any) => {
    if (!effectiveViewId) return; // pod altitude — no view to broadcast into
    collaborationManager.broadcastEvent({
      type: event.type,
      viewId: effectiveViewId,
      userId,
      data: event.data,
      timestamp: Date.now(),
    });
  });

  // Event: Request presence update
  socket.on("presence:request", () => {
    const activeUsers = effectiveViewId
      ? collaborationManager.getActiveUsers(effectiveViewId)
      : [];
    socket.emit("presence:update", activeUsers);
  });

  // Event: Dynamic room join/leave (so clients can subscribe to extra rooms after connection)
  socket.on("join-room", async (roomId: string) => {
    if (typeof roomId !== "string" || roomId.length === 0) return;
    // Every principal must be authorized for the room — otherwise any socket
    // could join channel:<id>/workspace:<id> and read its stream. A presence
    // ticket's socket joins only a channel's room the gate admits it to.
    if (await mayJoinPresenceRoom(roomId, principal)) {
      socket.join(roomId);
    } else {
      console.error(`[Presence] join-room denied: ${userId} → ${roomId}`);
    }
  });
  socket.on("leave-room", (roomId: string) => {
    if (typeof roomId === "string") {
      socket.leave(roomId);
    }
  });

  // Event: Disconnect
  socket.on("disconnect", () => {
    console.log(`[Presence] Client disconnected: ${socket.id}`);
    collaborationManager.userLeft(socket.id);
  });
});

/**
 * Monitoring
 */
presenceNamespace.adapter.on("create-room", (room: string) => {
  console.log(`[Room] Created: ${room}`);
});

presenceNamespace.adapter.on("delete-room", (room: string) => {
  console.log(`[Room] Deleted: ${room}`);
});

/**
 * Start server
 */
// Listen on 0.0.0.0 to accept connections from other containers (Caddy)
httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(
    `✅ Real-time WebSocket server running on http://0.0.0.0:${PORT}`
  );
  console.log(`   - Generic presence (/presence): ✅`);
  console.log(`   - Yjs CRDT sync (/yjs): ✅`);
  console.log(`   - Cursor tracking: ✅`);
  console.log(`   - Typing indicators: ✅`);
  console.log(`   - HTTP Bridge (/bridge/emit): ✅`);
});

// A socket opened with a device token closes when its device ends.
startDeviceSocketSweep();
// A pod app's room-ticket sockets end with its connection (0438).
startTicketSocketSweep();
// Every open /presence socket: its credential, handshake rooms and joined
// rooms are re-checked periodically.
startPresenceSweep(
  () => presenceNamespace.sockets.values() as Iterable<SweptSocket>
);
// Every open /yjs socket: its session and its room access, likewise.
startYjsSweep(() => yjsServer.openSockets());

/**
 * Graceful shutdown
 */
process.on("SIGTERM", async () => {
  console.log("[Shutdown] Flushing Yjs pending saves...");
  if (yjsServerRef?.flushAll) {
    await yjsServerRef.flushAll();
  }
  console.log("[Shutdown] Closing WebSocket server...");
  httpServer.close(() => {
    console.log("[Shutdown] Server closed");
    process.exit(0);
  });
});

process.on("SIGINT", async () => {
  console.log("[Shutdown] Flushing Yjs pending saves (SIGINT)...");
  if (yjsServerRef?.flushAll) {
    await yjsServerRef.flushAll();
  }
  process.exit(0);
});

/**
 * Stats endpoint (for monitoring)
 */
setInterval(() => {
  const stats = collaborationManager.getStats();
  if (stats.totalSessions > 0) {
    console.log(`[Stats] Active sessions: ${stats.totalSessions}`);
    console.log(`[Stats] Sessions by view:`, stats.sessionsByView);
  }
}, 60000); // Every minute

export { io, collaborationManager, yjsServer };
