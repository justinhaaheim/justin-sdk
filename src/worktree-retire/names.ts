/** One form for every name and text that is compared: the disk's, NFC and without regard to case. */
export function folded(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** `<repo>/<name>` as somebody typed it. */
export function nameKey(worktree: string): string {
  return folded(worktree.trim());
}
