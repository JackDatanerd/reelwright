# Caption fonts

Open-licensed (SIL Open Font License 1.1) fonts used by the caption templates. Each font's licence text sits next to it.
They are the "latin" subset (basic Latin and Latin-1: English and Swahili), copied unchanged from the npm packages
`@fontsource/montserrat` 5.3.1, `@fontsource/poppins` 5.3.1, `@fontsource/inter` 5.3.2 and (Session 13) `@fontsource/anton`, `@fontsource/dm-serif-display`,
`@fontsource/space-grotesk`, `@fontsource/space-mono` and `@fontsource/caveat-brush`, all 5.3.1. Only fonts under the SIL OFL 1.1 are added here.

Other scripts fall back to the system font. The list of files is `src/fonts.ts`; a test checks every listed file exists.
The web app copies this folder to `apps/web/public/fonts` before it builds (`apps/web/scripts/sync-fonts.mjs`); that copy is git-ignored.
