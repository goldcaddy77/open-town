// The places of the project this one forked from. Only this file, the licence, the notice, the file
// ledger and the agent skills folder may spell them; the guard test checks every other file.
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

/** Where the words may appear: the credits, the ledger, this list and agent tooling outside the code. */
export const LEGACY_ALLOWED = new Set([
  "LICENSE",
  "NOTICE.md",
  "docs/file-ledger.tsv",
  "tests/support/legacy-words.ts",
]);
export const LEGACY_ALLOWED_DIRS = [".claude/"];
