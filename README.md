# Reelwright

Script-first editor for short vertical video. Built one chat session at a time.

## Running a session
1. Start a new chat with code execution and network access on.
2. Paste the opener below with your repo URL, followed by one prompt from docs/SESSIONS.md.
3. Download the zip Claude returns. In your local clone, delete everything except `.git`
   (keep a copy of any untracked `.env` or `clips/`), unzip, review the diff, commit, push.
4. Do the "Your checks" listed in docs/PROGRESS.md before the next session.

Opener:

    Clone <REPO_URL> and read CLAUDE.md first. Then do the session below.

If you have not pushed yet, upload the zip instead and say "unzip this" in place of "Clone".

## This repo is public
Never commit API keys, .env files, your clips, or transcripts of real people.
If a key is ever pushed, revoke it. Deleting the file does not remove it from history.

## Commands
    pnpm install
    pnpm typecheck
    pnpm test
    pnpm --filter @reelwright/core transcribe -- path/to/clip.wav --lang en --lang2 sw
    pnpm --filter @reelwright/core captions -- out/clip.tokens.json
`transcribe` calls ElevenLabs with the key in `.env` (copy `.env.example`) and writes to `out/` (git-ignored). `captions` prints derived captions from a saved transcript (calls nothing).
