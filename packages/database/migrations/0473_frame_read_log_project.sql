-- Migration: 0473_frame_read_log_project.sql
--
-- `frame_read_log` (0456) recorded only the space the host stamped. A cell on
-- a PROJECT (frame contract 7, the space map) reads a space op in every
-- space of the project the caller reads, so its line said one space when
-- the read ran in several. Two nullable columns:
--   project_id   the project the host named as its lens (a cell or a draft)
--   spaces_read  how many of its spaces the read ran in (a space op read
--                across the project); null for a read in one space
-- No foreign key (an append log, like the rest of the table). Idempotent.

ALTER TABLE "frame_read_log" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE "frame_read_log" ADD COLUMN IF NOT EXISTS "spaces_read" integer;
