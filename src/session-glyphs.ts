/**
 * The glyphs that mark a session's times and its number in its chain, defined
 * once (home-base-1rxt0.8 D2; ICON_ITERATION home-base-ej8ag.6): the Claude
 * Code statusline's timing segment
 * (home-base `src/starship/session-timing.ts`) and the cmux workspace
 * description's times line (`src/thread/workspace-times.ts`) both import them
 * from here, as `@justinhaaheim/justin-sdk/session-glyphs`.
 *
 * Nerd Font glyphs, chosen over the words "Started:" / "Last:" to keep the text
 * narrow. Both are in the Font Awesome block that every Nerd Font patches in;
 * verified present in Hack Nerd Font Mono (the WezTerm font) via fc-query,
 * 2026-09-05. They are Private Use Area codepoints, so they are built by
 * codepoint rather than pasted: a PUA glyph in source is invisible to
 * eyeballing (home-base `src/starship/CLAUDE.md`).
 */

/** nf-fa-clock_o: when the session started. */
export const ICON_STARTED = String.fromCodePoint(0xf017);

/** nf-fa-comment: when the session last had a message (statusline: Claude). */
export const ICON_LAST = String.fromCodePoint(0xf075);

/**
 * nf-fa-link: the session's number in its chain (home-base-ej8ag.6 S2), shown
 * by the statusline's threads segment. A chain link, because Justin calls
 * these "session chains"; not ⛓, whose width is ambiguous and the renderer
 * measures width to wrap. Same Font Awesome block as the two above.
 */
export const ICON_ITERATION = String.fromCodePoint(0xf0c1);

// ---------------------------------------------------------------------------
// The statusline's threads and chain cost segments (home-base-z2ynt.7 T1,
// z2ynt.6 S4). Justin, 2026-12-04: the 🧵 and 🛑 emojis "stand out like a
// sore thumb", and "use glyphs instead of the text `open` and `done`". Each
// codepoint is inside a range Hack Nerd Font Mono covers (fc-query charset,
// 2026-12-04: nf-fa U+F000-F381, nf-oct U+F400-F533, nf-md U+F0001-F1AF0);
// the names are the Nerd Fonts v3 cheat sheet's, which this Mac has no table
// to check. Justin judges them on screen.
// ---------------------------------------------------------------------------

/** nf-oct-comment_discussion: the session's thread (its requests). Was 🧵. */
export const ICON_THREAD = String.fromCodePoint(0xf442);

/** nf-md-alert_octagon, a stop sign: an open P0 question, the session is stopped on Justin. Was 🛑. */
export const ICON_P0 = String.fromCodePoint(0xf0028);

/** nf-oct-issue_opened: the session's open requests. Was the word "open". */
export const ICON_OPEN = String.fromCodePoint(0xf41b);

/** nf-oct-issue_closed: the session's closed requests. Was the word "done". */
export const ICON_DONE = String.fromCodePoint(0xf41d);

/** nf-fa-flag: the chain's cost since its start (S). */
export const ICON_COST_START = String.fromCodePoint(0xf024);

/** nf-fa-calendar: the chain's cost this usage week (W). */
export const ICON_COST_WEEK = String.fromCodePoint(0xf073);

/** nf-fa-refresh: the chain's cost since a mid-week usage reset (R). */
export const ICON_COST_RESET = String.fromCodePoint(0xf021);

/** nf-fa-sun_o: the chain's cost today, from local midnight (D). */
export const ICON_COST_DAY = String.fromCodePoint(0xf185);
