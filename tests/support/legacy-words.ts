// The places of the project this one forked from. Only this file, the licence, the notice and the file
// ledger may spell them; the guard test checks every other file.
export const LEGACY_WORDS = [
  "cambridge",
  "harvard",
  "kendall",
  "central square",
  "porter square",
  "alewife",
  "761000",
  "2963000",
];

/** The credit for the fork is not naming a place. */
export const CREDIT_PHRASES = ["open cambridge", "open-cambridge"];

/** Where the words may appear: the credits, the ledger, and this list. */
export const LEGACY_ALLOWED = new Set([
  "LICENSE",
  "NOTICE.md",
  "docs/file-ledger.tsv",
  "tests/support/legacy-words.ts",
]);
