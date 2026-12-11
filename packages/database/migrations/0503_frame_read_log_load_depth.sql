-- Migration: 0503_frame_read_log_load_depth.sql
--
-- Frame reads measured per LOAD (design document aa6166ee "A declared read
-- budget per page and cell", finding eec3b2d7). The frame host mints an id
-- per frame load and stamps each read with its depth (1 + the deepest read
-- of the same load that had answered when it was asked). The frame read door
-- logs both as the host sent them; they are never used for access. Two
-- nullable columns:
--   load_id  the host's id of the frame load (at most 64 characters of
--            [A-Za-z0-9_-]; anything else is logged null)
--   depth    the read's depth in its load (1 to 1000; else null)
-- A row without a load id is not a load (a host older than this, or a caller
-- outside a frame host). No index: the reads are bounded by the existing
-- (surface_kind, surface_key, at) and (at) indexes. Idempotent.

ALTER TABLE "frame_read_log" ADD COLUMN IF NOT EXISTS "load_id" text;
ALTER TABLE "frame_read_log" ADD COLUMN IF NOT EXISTS "depth" smallint;
