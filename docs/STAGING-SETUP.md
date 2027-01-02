# Staging setup (Session 4)

Goal: on staging, a phone clip uploads, processes and plays, and a second user cannot reach it.
Work top to bottom and send me the first error text you hit.

## How it fits together

    Browser --(Supabase JWT)--> API Worker --signed PUT URL--> R2 (private bucket)
       |                           |  complete: check size, make job
       |                           v
       |                       Queue --> Worker consumer --> MediaContainer (Durable Object)
       |                                                          |  no internet
       |                                                          v  http://storage.internal only
       |                                                    FFmpeg container  --(StorageGate Worker)--> R2
       +--(signed GET URL)-- plays proxy.mp4 straight from R2

Security shape (SPEC 12):
- The bucket is private. The browser gets 15-minute signed PUT URLs and 1-hour signed GET URLs, only after the API checks ownership.
- Object keys are always `u/<user>/<project>/<asset>/...`, built from ids, never read from the database.
- Users can only READ `assets` and `jobs` (row-level security). All writes go through the Worker after limit and ownership checks.
- The container has no internet and no credentials. Its only route out is a Worker (`StorageGate`) that lets it read this job's original and write this job's three outputs, and nothing else.
- FFmpeg runs with fixed arguments, a file-only protocol whitelist, a demuxer allow-list (mp4/mov/webm), a timeout and a non-root user.

## Worker host decision

First attempt: **Cloudflare Containers** (as you asked). It is GA, keeps everything on one platform, and gives the no-internet sandbox described above for free.

What I could not check: that a real FFmpeg job finishes inside it (CPU time, the 100 MiB request-body cap on outbound handlers, cold start). The container code (`apps/workers/src/container.ts`) was written from the docs and type definitions, and wrangler accepts its config, but it has not run.

Known limits to watch:
- Outbound-handler request bodies are capped at 100 MiB. The gate caps parts at 64 MiB and the container uploads big files as multipart, so proxies of any size should work. If staging shows a 413, that is where to look.
- `standard-3` (2 vCPU, 8 GiB, 16 GB disk) is set in `container.ts`. A 10-minute 1080p clip should encode in a few minutes. One FFmpeg run may take 30 minutes and one attempt of a job 45 (`packages/media/src/limits.ts`); raise to `standard-4` if jobs hit those.
- Queue consumers have a wall-time limit. If long jobs get cut off, the symptom is retries ending in `failed` with `ffmpeg_failed` or `timeout`.

**Fallback if it fails (Fly.io Machines).** Only one file's job changes. The container speaks plain HTTP (`GET /health`, `GET /selftest`, `POST /run`, `/export`, `/faces`), so:
1. Deploy the same `apps/media-worker` image to Fly.
2. Replace `MediaContainer`'s `run`, `runExport` and `runFaces` with a `fetch` to the Fly app, and give it presigned R2 URLs instead of the gate (a small change in `apps/media-worker/src/storage.ts`: a `PresignedStorage` next to `GateStorage`).
3. Keep everything else (API, queue, database, tests).
Tell me the staging error and I will do this.

## Before every deploy

Run any new file in `supabase/migrations/` first. The deploy workflow stops if a table, column or function is missing,
but it cannot see a migration that only changes rules (policies, grants, limits).

## 1. Supabase (staging project)

1. Create a new project (name it `reelwright-staging`). Pick a region close to you and your users. Note it for the data-protection review.
2. SQL editor: paste and run each file in `supabase/migrations/`, one at a time, in this order (skip any already run; the workflow never runs migrations):
   - `20261213000100_core_schema.sql`
   - `20261213000200_transcripts_documents.sql`
   - `20261214000100_exports.sql`
   - `20261217000100_audio_assets.sql`
   - `20261219000100_faces_jobs.sql`
   - `20261221000100_export_ratio.sql`
   - `20261225000100_export_opening.sql`
   - `20261226000100_command_log.sql`
   - `20261227000100_post_results.sql`
   - `20261228000100_api_hardening.sql`
   - `20261229000100_audit_database_rules.sql`
   - `20261230000100_media_intake.sql`
   - `20261231000100_storage_retention.sql`
   - `20270101000100_document_room.sql`
   - `20270102000100_resumable_uploads.sql`
   - `20270103000100_audit_claims_retention.sql`
   - `20270104000100_api_audit.sql` (run it **before** deploying: the new API needs its columns and functions)
   - `20270105000100_document_backup.sql`
   - `20270106000100_upload_activity.sql` (run it **before** deploying the API)
   - `20270107000100_paid_calls.sql` (run it **before** deploying the API, or voice commands fail)
   - `20270108000100_background_jobs.sql` (run it **before** deploying: the new Worker needs its columns and functions)
   - `20270109000100_document_set_aside.sql` (run it **before** deploying the API, or restoring and repairing an unreadable project fail)
   - `20270110000100_result_counted_at.sql` (run it **before** deploying the API, or results cannot be loaded)
   - `20270111000100_container_slots.sql` (run it **before** deploying: the new Worker claims all container work through it)
   - `20270112000100_document_set_aside_backup.sql`
   - `20270113000100_media_warning.sql` (run it **before** deploying: the project page asks for its column, and a damaged upload cannot be saved without it)
   - `20270114000100_storage_audit.sql` (run it **before** deploying: exports cannot be started without it)
   - `20270115000100_lost_transcriptions.sql` (run it **before** deploying: without it the new Worker refuses every transcription)
   - `20270116000100_background_jobs_round4.sql` (run it **before** deploying: without it a clip that fails with the new `unavailable` code loses its file)
   - `20270117000100_storage_round4.sql` (run it **before** deploying the API Worker: it writes a new column when an upload begins)
   - `20270118000100_sound_tracks_and_mkv.sql` (run it **before** deploying: the new Worker reads and writes these columns, and MKV uploads are refused without it)
   - `20270119000100_moments.sql` (run it **before** deploying: finding moments needs it, and the deploy check stops without it)
   - `20270120000100_saved_clips.sql` (run it **before** deploying: exporting a saved clip needs it, and the deploy check stops without it)
   - `20270121000100_storage_by_project_errors.sql` (without it the storage breakdown by project leaves out clips that failed as `unavailable`)
   - `20270122000100_presets_and_fonts.sql` (run it **before** deploying: saved styles and uploaded fonts need it, and the deploy check stops without it)
   - `20270123000100_api_entry_audit.sql` (run it **before** deploying: long face searches and refunds for deleted work need it, and the deploy check stops without it)
   - `20270124000100_database_audit.sql` (run it **before** deploying: the deploy check asks it what the database is made of)
3. Authentication > URL configuration: Site URL = your staging web URL (see step 4), and add the same URL to Redirect URLs.
4. Authentication > Providers: Email is on. The built-in email sender has a very low hourly limit; for more than a couple of sign-ins configure custom SMTP. The e2e script does not send email.
5. Project settings > API Keys: copy the project URL, the **publishable** key (`sb_publishable_...`) and a **secret** key (`sb_secret_...`). Older projects may show `anon` and `service_role` instead, which also work, but Supabase is retiring them. The publishable key goes in the `..._ANON_KEY` settings below and the secret key in `..._SERVICE_ROLE_KEY`; the secret one goes only into GitHub secrets.

## 2. Cloudflare

You need a Workers Paid plan (Queues and Containers are paid features; check the current pricing page).

1. Note your account id and your `workers.dev` subdomain. Your URLs will be:
   - API: `https://reelwright-api-staging.<subdomain>.workers.dev`
   - Web: `https://reelwright-web-staging.<subdomain>.workers.dev`
2. R2: create bucket `reelwright-staging` (keep it private; do not enable the public `r2.dev` URL).
3. R2 > bucket > Settings > CORS policy:

        [
          {
            "AllowedOrigins": ["https://reelwright-web-staging.<subdomain>.workers.dev"],
            "AllowedMethods": ["GET", "PUT", "HEAD"],
            "AllowedHeaders": ["content-type", "range"],
            "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
            "MaxAgeSeconds": 3600
          }
        ]

   Large files are uploaded in parts, so that a failed upload can be continued. Keep the bucket's default rule
   (bucket > Settings > Object lifecycle) that aborts unfinished multipart uploads after 7 days.
   Every run of the cron also compares a page of the bucket with the database and **logs** files that no record claims (`sweep orphans`). It removes nothing until `ORPHAN_CLEANUP` in `apps/workers/wrangler.jsonc` is changed from `report` to `delete`. Before changing it, read a few days of those lines and check that the Worker's bucket and database belong to each other.
4. R2 > Manage API tokens: create a token with **Object Read & Write** on `reelwright-staging` only. Keep the Access Key Id and Secret.
5. Queues: create `reelwright-media-staging` and `reelwright-media-staging-dlq`.
6. Create an API token for GitHub (My Profile > API Tokens) with: Workers Scripts Edit, Workers R2 Storage Edit, Queues Edit, Containers/Cloudchamber Edit (if listed), Account Settings Read. If the first deploy says a permission is missing, add what it names.

## 3. GitHub

Repo > Settings > Environments > create `staging`. Add:

Variables:
- `CLOUDFLARE_ACCOUNT_ID`
- `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_ANON_KEY`
- `STAGING_API_URL`, `STAGING_WEB_URL` (the two URLs from step 2.1). Write all three addresses as `https://host`, with no trailing slash.

Secrets:
- `CLOUDFLARE_API_TOKEN`
- `STAGING_SUPABASE_SERVICE_ROLE_KEY`
- `STAGING_R2_ACCESS_KEY_ID`, `STAGING_R2_SECRET_ACCESS_KEY`
- `STAGING_ELEVENLABS_API_KEY` (Session 5). Each deploy sends the 4-second test clip to ElevenLabs, which may be billed.

## 4. Deploy and check

1. Push to `main`. Confirm the **CI** workflow is green (it also builds the Docker image).
2. Run **Deploy staging** (Actions > Deploy staging > Run workflow), or push a `staging` branch.
   - It runs all of CI first, then checks the settings and the database, and only then uploads anything.
   - Do not deploy the API Worker by hand: `wrangler deploy` alone would replace the settings with the placeholders.
   - The first deploy of a container can take several minutes before it accepts requests.
3. The last step runs `e2e:staging`. Green means: the web page loads, the API and the bucket accept its origin, a clip uploaded by user A is processed and plays (206 + MP4 header, proxy is 30 fps H.264), and user B gets 404/empty/403 on every route.
4. Manual phone test (the real "Done when"): open the web URL on your phone, sign in with email, create a project, upload a clip recorded on that phone, wait for "Play", press Play. Then sign in as someone else and confirm they see no projects.

Run the e2e script yourself any time:

    STAGING_API_URL=... STAGING_WEB_URL=... SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... \
    pnpm --filter @reelwright/workers e2e:staging -- path/to/phone-clip.mov

## If something fails

| Symptom | Likely place |
|---|---|
| Deploy says Docker/permission error | API token permissions (step 2.6) |
| Upload PUT blocked in browser | R2 CORS origin does not match the web URL exactly |
| Upload 403 | Content-Type header must equal the one the API returned (it is signed) |
| Asset stays "Preparing" | Queue consumer or container: `wrangler tail --env staging` in `apps/workers`; check the DLQ |
| Job fails `ffmpeg_failed` / `timeout` | Container size, 100 MiB cap, wall-time limit (see above) |
| Playback 403 | Clock skew or CORS `range` header; check the signed URL has not expired |
| Magic link goes nowhere | Supabase email rate limit; use custom SMTP |

## Checks that are yours, not mine

- **FFmpeg licence (SPEC 12).** The Debian FFmpeg in the image is a GPL build (it includes libx264). We run it as a service and do not distribute the binary to users, but the image is stored in Cloudflare's registry. Decide whether that is acceptable, or switch to an LGPL build with a different H.264 encoder. I did not make a legal judgement.
- **Kenya Data Protection Act (SPEC 12).** Uploads are personal data (faces, voices). Decide the Supabase region and R2 location, register as a data controller if required, and plan the privacy notice. Deleting a clip, project or account removes its R2 files within about 5 minutes (the API Worker's cron).
- **Cleanup.** The API Worker's scheduled run (every 5 minutes) removes files of deleted clips, projects and accounts, drops uploads left unfinished for 24 hours, restarts or fails stalled jobs, removes a finished video an hour after a newer one of the same shape and opening replaced it, and removes the files of exports that failed more than a week ago (those cannot be retried). Files of projects deleted before `20261228000100` are unknown to the database: remove them from the bucket by hand.

## Command bar (Session 25, optional)
Until these three are set, the command bar says it is not set up. Choose them after running `plan-eval` (docs/PROGRESS.md).
In the GitHub "staging" environment: variables `STAGING_PLANNER_PROVIDER` (`anthropic`, `openai` or `google`) and
`STAGING_PLANNER_MODEL` (a model listed in `packages/core/src/planner-models.ts`), and the secret `STAGING_PLANNER_API_KEY`.
For Google use a paid key: the unpaid tier's data is used by Google and may be read by people.

Finding moments in long recordings uses the same provider and key. Optional variable `STAGING_MOMENTS_MODEL` picks a
stronger model for it; without it, `STAGING_PLANNER_MODEL` is used. With Anthropic, `claude-sonnet-5-6` is the better
choice: an hour of talk costs roughly US$0.05 to 0.10 a search at the list price, and each person has 20 searches a day.
