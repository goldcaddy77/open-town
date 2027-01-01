// The speed ratchet: the town's counts at three phone views may not grow more than 2% past the committed
// baseline unless it carries a reason. The first block is plain functions (no browser); the last test opens
// the invented town and needs a database and a browser (the pull request's check has both).
import { describe, expect, test } from "bun:test";
import {
  type Baseline,
  type Counts,
  type CountsByView,
  compare,
  measureTown,
  printTable,
  readBaseline,
  table,
  timesText,
  updated,
  urlFor,
  VIEWS,
} from "../../scripts/speed";

const counts = (n: number): Counts => ({
  triangles: n,
  shadowTriangles: n / 2,
  drawCalls: 100,
  shapeMb: 90,
  textureMb: 100,
});
const base = (reasons: Baseline["reasons"] = {}): Baseline => ({
  town: "x",
  views: { street: counts(100_000) },
  reasons,
});
const why = (count: number, text = "new porch rails") => ({
  "street.triangles": { count, why: text },
});
const at = (tri: number): CountsByView => ({ street: { ...counts(100_000), triangles: tri } });

describe("the ratchet", () => {
  test("a scene 3% heavier fails and names the count, the old and the new value", () => {
    const { failures } = compare(at(103_000), base());
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("triangles, without shadows at the street view: 100000 before, 103000 now");
    expect(failures[0]).toContain("3.0% over");
  });

  test("exactly 2% over passes and one past it fails", () => {
    expect(compare(at(102_000), base()).failures).toEqual([]);
    expect(compare(at(102_001), base()).failures).toHaveLength(1);
  });

  test("a lighter scene passes and is marked lighter", () => {
    const { failures, rows } = compare(at(90_000), base());
    expect(failures).toEqual([]);
    expect(rows.find((r) => r.metric === "triangles")?.status).toBe("lighter");
  });

  test("a scene 3% heavier with a reason in the baseline passes and shows the reason", () => {
    const { failures, rows } = compare(at(103_000), base(why(103_000)));
    expect(failures).toEqual([]);
    const row = rows.find((r) => r.metric === "triangles")!;
    expect(row.status).toBe("reason");
    expect(table(rows)).toContain("new porch rails");
  });

  test("a reason for one count does not excuse another", () => {
    const heavy: CountsByView = { street: { ...counts(100_000), drawCalls: 110 } };
    expect(compare(heavy, base(why(103_000))).failures[0]).toContain("draw calls");
  });

  test("a reason covers only its approved count: a later jump past it fails", () => {
    const old = base(why(103_000));
    expect(compare(at(103_000), old).failures).toEqual([]);
    expect(compare(at(500_000), old).failures[0]).toContain("the reason covers up to 103000");
    expect(compare(at(500_000), updated(at(103_000), old)).failures).toHaveLength(1);
  });

  test("a reason that is only spaces is no reason", () => {
    expect(compare(at(103_000), base(why(103_000, "  "))).failures).toHaveLength(1);
  });

  test("an empty baseline prints and does not fail; once seeded a missing view or count fails", () => {
    const empty = compare(at(500_000), { town: "x", views: {}, reasons: {} });
    expect(empty.failures).toEqual([]);
    expect(empty.rows.every((r) => r.status === "no baseline")).toBe(true);
    expect(compare({ back: counts(1) }, base()).failures).toHaveLength(6);
    const partial = base();
    delete (partial.views.street as Partial<Counts>).drawCalls;
    expect(compare(at(100_000), partial).failures[0]).toContain(
      "draw calls at the street view has no baseline",
    );
  });

  test("a baseline of zero fails any count above it", () => {
    const zero: Baseline = { town: "x", views: { street: { ...counts(1), drawCalls: 0 } }, reasons: {} };
    expect(compare({ street: { ...counts(1), drawCalls: 1 } }, zero).failures).toHaveLength(1);
  });

  test("updating lowers what got lighter and drops a reason the count no longer needs", () => {
    const old = base(why(103_000));
    const next = updated(at(90_000), old);
    expect(next.views.street?.triangles).toBe(90_000);
    expect(next.reasons).toEqual({});
  });

  test("updating never raises a count that got heavier and keeps its reason", () => {
    const old = base(why(103_000));
    const next = updated(at(103_000), old);
    expect(next.views.street?.triangles).toBe(100_000);
    expect(next.reasons).toEqual(why(103_000));
    expect(updated(at(110_000), base()).views.street?.triangles).toBe(100_000);
  });

  test("updating seeds a view that has no baseline", () => {
    expect(updated(at(5), { town: "x", views: {}, reasons: {} }).views.street?.triangles).toBe(5);
  });

  test("each fixed view keeps its height with exact=1 and the back view starts at the street's east end", () => {
    for (const name of Object.keys(VIEWS)) {
      const url = urlFor("t", name);
      expect(url).toContain("exact=1");
      const camera = JSON.parse(decodeURIComponent(url.match(/camera=([^&]*)/)![1]!));
      expect(camera.position.u).toBe(VIEWS[name]!.u);
    }
    expect(VIEWS.back!.e).toBeGreaterThan(VIEWS.street!.e);
  });

  test("the counted loads wait for the town past the area, and the timing load does not", () => {
    expect(urlFor("t", "street")).toContain("perfstable=1");
    expect(urlFor("t", "street", true)).toContain("perfstable=1");
    expect(urlFor("t", "street", false)).not.toContain("perfstable");
    expect(urlFor("t", "street", false)).toContain("perf=1&exact=1");
  });

  test("the table prints every count of every view", () => {
    const text = table(compare({ street: counts(1), back: counts(2) }, base()).rows);
    for (const view of ["street", "back"])
      expect((text.match(new RegExp(`^${view} `, "gm")) ?? []).length).toBe(5);
  });

  test("the printed times have the 4G row beside the 4x CPU row", () => {
    const text = timesText({
      firstPictureMs: 1500.4,
      fourGFirstPictureMs: 2900.6,
      longestTaskMs: 80,
      scriptKb: 10,
    });
    expect(text).toContain("first picture, CPU slowed 4x: 1500 ms");
    expect(text).toContain("first picture, 4G, nothing saved, CPU slowed 4x: 2901 ms");
  });

  test("the committed baseline parses", () => {
    const b = readBaseline();
    expect(b.town).not.toBe("");
  });
});

// Opens the town five times (three views, a repeat of the first, and once slowed 4x): slow on a software renderer, so it has its own limit.
test("the town at three phone views is held to the baseline, and a repeat counts the same", async () => {
  const baseline = readBaseline();
  const run = await measureTown(baseline.town);
  const { rows, failures } = compare(run.counts, baseline);
  printTable(`${table(rows)}\n\n${timesText(run.times)}`);
  expect(run.again).toEqual(Object.values(run.counts)[0]!);
  expect(failures).toEqual([]);
}, 600_000);
