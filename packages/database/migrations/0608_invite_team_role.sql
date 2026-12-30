-- 0608: an invite carries a TEAM ROLE.
--
-- A pod invite seated the person as a viewer in every open space, and the
-- Member row was held only on the pod seat, so an invited member could not
-- interact ("member can interact", founder, 29 Dec 2026). The inviter now
-- picks the role (default Member, never wider than their own) and the accept
-- door gives it on the seats it makes. NULL: an invite from before, read by
-- its `role` alone. No FK: a role is archived, never deleted.
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "team_role_id" uuid;
