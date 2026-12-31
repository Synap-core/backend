-- 0608: an invite carries a TEAM ROLE.
--
-- The inviter picks the role (default Member, never wider than their own) and
-- the accept door gives it on the seats it makes ("member can interact",
-- founder, 29 Dec 2026). NULL: an invite from before, read by its `role`
-- alone. No FK: a role is archived, never deleted.
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "team_role_id" uuid;
