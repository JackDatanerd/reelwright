-- Session 13: music files are assets too (kind 'audio'). Run this BEFORE deploying the Session 13 Worker.
--
-- * assets.kind: 'video' (every existing row) or 'audio' (a music file).
-- * assets.ext: the four audio extensions are allowed besides the three video ones, and the pair must agree:
--   a row can never be a video named .mp3 or music named .mp4. (Object keys are still built from ids and ext only.)
-- Nothing else changes: row-level security on assets is unchanged (users read their own rows; the Worker writes).

alter table public.assets
  add column kind text not null default 'video' check (kind in ('video', 'audio'));

alter table public.assets drop constraint if exists assets_ext_check;
alter table public.assets
  add constraint assets_ext_check check (ext in ('mp4', 'mov', 'webm', 'mp3', 'm4a', 'wav', 'ogg'));
alter table public.assets
  add constraint assets_kind_ext_check check (
    (kind = 'video' and ext in ('mp4', 'mov', 'webm'))
    or (kind = 'audio' and ext in ('mp3', 'm4a', 'wav', 'ogg'))
  );
