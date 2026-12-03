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
