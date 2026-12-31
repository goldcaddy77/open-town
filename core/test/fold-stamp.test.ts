// What a folded run of repeated rows keeps: the newest date, and never the loss of a source or a note.
import { expect, test } from "bun:test";
import { foldedStamp } from "../src/db/intervals";

const row = (as_of: string | null, source_id: string | null = null, note: string | null = null) => ({
  as_of,
  source_id,
  note,
});

test("a folded run keeps the newest date whatever order its rows come in", () => {
  expect(foldedStamp([row("2020-01-02"), row("2022-05-06"), row("2021-03-04")]).as_of).toBe("2022-05-06");
  expect(foldedStamp([row(null), row("2021-03-04"), row(null)]).as_of).toBe("2021-03-04");
});

test("a folded run keeps a source and a note that only a dropped row held, the newest when several do", () => {
  const s = foldedStamp([
    row("2020-01-01", "s1", "first"),
    row("2021-01-01", null, null),
    row("2022-01-01", "s3", null),
  ]);
  expect(s).toEqual({ as_of: "2022-01-01", source_id: "s3", note: "first" });
});

test("a run of rows with nothing set keeps nothing, and one row keeps itself", () => {
  expect(foldedStamp([row(null), row(null)])).toEqual(row(null));
  expect(foldedStamp([row("2020-01-01", "s", "n")])).toEqual(row("2020-01-01", "s", "n"));
});

test("a newer row with no date still wins the source and the note over an older dated row", () => {
  const s = foldedStamp([row("2020-01-01", "s1", "old"), row(null, "s2", "new")]);
  expect(s).toEqual({ as_of: "2020-01-01", source_id: "s2", note: "new" });
});
