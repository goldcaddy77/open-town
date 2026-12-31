import { expect, test } from "bun:test";
import { AreaSpec } from "./pack";

test("an area reads no cards and cuts by buffer unless it says otherwise", () => {
  const a = AreaSpec.parse({ slug: "x", title: "X", select: { layer: "homes" } });
  expect(a.select.read_cards).toBe(false);
  expect(a.select.edge).toBe("buffer");
  expect(a.listed).toBe(false);
  expect(a.default).toBe(false);
  const w = AreaSpec.parse({
    slug: "w",
    title: "W",
    select: { layer: "homes", edge: "town_line", read_cards: true },
  });
  expect(w.select.edge).toBe("town_line");
  expect(w.select.read_cards).toBe(true);
});
