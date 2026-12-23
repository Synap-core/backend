-- 0567 — session-document artifacts by the object they point at.
--
-- The documents read rule asks, per candidate document, "is this the
-- designated document of a session the reader may not read?"
-- (`sessionDocumentReadableWhere`, api access/session-visibility.ts): a
-- correlated `artifacts.ref_id = documents.id::text` probe. Without an index
-- on `ref_id` the only way in was a full walk of `artifacts_session_ref_unique`
-- (~1.8 ms per candidate on the founder's pod, 22 Dec 2026) or building the
-- whole set of unreadable session documents (~330 ms, the pod's top statement).
-- Partial on the two NOT NULL filters the rule writes literally, so the
-- planner can prove the predicate whatever the bound parameters.

CREATE INDEX IF NOT EXISTS "idx_artifacts_session_ref_id"
  ON "artifacts" ("ref_id")
  WHERE "session_id" IS NOT NULL
    AND "ref_id" IS NOT NULL;
