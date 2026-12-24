-- Migration: 0540_governance_optimistic_new_pod.sql
--
-- THE POD'S GOVERNANCE MODE (founder, 17 Dec 2026): "By default no friction
-- for a user creating and using the pod: as few asks and proposals as
-- possible. We only gate things that make real impact: sending data to a
-- tool, or a write whose reactions would reach outside."
--
-- One new pod class row in the ONE governance store, the same shape as
-- `@reversible` (0282), `@own-organise` (0346b) and the two floor switches
-- (0451): principal 'any', scope 'pod', target 'action', pattern '@internal'
-- (`INTERNAL_CLASS_PATTERN` in @synap/governance-policy). On, an agent's
-- writes that stay inside the pod apply with Undo. The pod's mode
-- (Optimistic / Careful) is READ from these class rows, never stored twice
-- (`readPodGovernanceMode`, @synap/database).
--
-- THIS MIGRATION ONLY KEEPS EXISTING PODS AS THEY ARE. A pod that already has
-- a person (the same reading as 0467) gets ONE '@internal' row written already
-- REVOKED: the switch is off (no active row, exactly as `setPodClassDefault`
-- leaves a switched-off class), so not one decision of the pod moves, and the
-- row's existence is what tells the boot seed this pod is not new. An admin
-- switches it from Settings › Approvals. (A non-auto class row matches no
-- write in the resolver either; the row is revoked so the off state is the
-- one every reader already knows.)
--
-- A NEW pod (no person when its migrations run) gets no row here: the boot
-- seeds it ONCE from the ONE default in code, `DEFAULT_POD_GOVERNANCE_MODE`
-- (`ensurePodGovernanceDefault`, startup-hooks), through the one mode
-- writer. "No '@internal' row has ever existed" is what marks a pod not yet
-- seeded, so this file and the boot never both decide one pod.
--
-- Seeded ONCE: only when no '@internal' row has ever existed. No new column.

INSERT INTO governance_rules (
  principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by,
  revoked_at, revoked_reason
)
SELECT 'any', 'pod', 'action', '@internal', 'auto', 'system:pod-governance-default',
       now(), 'off: an existing pod keeps its mode (0540)'
WHERE EXISTS (SELECT 1 FROM users u WHERE u.user_type = 'human')
  AND NOT EXISTS (
    SELECT 1 FROM governance_rules g
    WHERE g.principal_kind = 'any'
      AND g.scope_kind = 'pod'
      AND g.target_kind = 'action'
      AND g.target_pattern = '@internal'
  );
