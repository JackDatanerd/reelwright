# Caption fonts

Open-licensed (SIL Open Font License 1.1) fonts used by the caption templates. Each font's licence text sits next to it.
The main file of each is the "latin" subset (basic Latin and Latin-1: English and Swahili), copied unchanged from the npm packages
`@fontsource/montserrat` 5.3.1, `@fontsource/poppins` 5.3.1, `@fontsource/inter` 5.3.2 and (Session 13) `@fontsource/anton`, `@fontsource/dm-serif-display`,
`@fontsource/space-grotesk`, `@fontsource/space-mono` and `@fontsource/caveat-brush`, all 5.3.1. Only fonts under the SIL OFL 1.1 are added here.

The list (`src/font-list.ts`) also holds the families added for the caption editor (latest 5.x of each `@fontsource` package,
latin and latin-ext, one or two weights), and Noto Sans Arabic and Hebrew as shared fallbacks. Arabic and Hebrew are now supported.

Behind each main file, from the 6.0.0 releases of the same packages (Section 14 audit):

- its "latin-ext" file (ĩ ũ š ł and other accented Latin);
- the shared fallbacks, Inter "latin-ext" and "vietnamese" (ŋ ɛ ɔ ₦ ẹ ọ), for letters a family does not have at all;
- Noto Color Emoji (`@fontsource/noto-color-emoji`, licence in `NotoColorEmoji-OFL.txt`), about 2 MB, loaded by the browser only when some text has an emoji.

Scripts outside these (Ethiopic, Chinese and so on) still fall back to whatever the machine has, and the export image has none:
they are not supported. The list of files is `src/fonts.ts`; a test checks every listed file exists.
The web app copies this folder to `apps/web/public/fonts` before it builds (`apps/web/scripts/sync-fonts.mjs`); that copy is git-ignored.
