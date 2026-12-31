-- Media intake audit (Section 6). Run this BEFORE deploying the API Worker and the web app.
--
-- * assets.sound_tracks / sound_used: the file's sound tracks when there is more than one, and the one the clip was made from.
-- * assets.sound_track: the track the person chose (null = the first that is not silent).
-- * transcripts.sound_track: the chosen track a transcript was made from (null = the automatic one).
-- * MKV (OBS's usual recording) is an accepted video extension.
-- Row-level security is unchanged: people read their own rows, and only the Worker writes.

alter table public.assets add column if not exists sound_tracks jsonb;
alter table public.assets add column if not exists sound_used smallint check (sound_used >= 0);
alter table public.assets add column if not exists sound_track smallint check (sound_track >= 0);
alter table public.transcripts add column if not exists sound_track smallint check (sound_track >= 0);

alter table public.assets drop constraint if exists assets_ext_check;
alter table public.assets
  add constraint assets_ext_check check (ext in ('mp4', 'mov', 'webm', 'mkv', 'mp3', 'm4a', 'wav', 'ogg'));
alter table public.assets drop constraint if exists assets_kind_ext_check;
alter table public.assets
  add constraint assets_kind_ext_check check (
    (kind = 'video' and ext in ('mp4', 'mov', 'webm', 'mkv'))
    or (kind = 'audio' and ext in ('mp3', 'm4a', 'wav', 'ogg'))
  );
