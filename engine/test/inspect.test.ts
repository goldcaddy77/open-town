import { expect, test } from "bun:test";
import { calm, fillTemplate } from "../src/inspect";

test("shouting source labels read calmly, house numbers untouched", () => {
  expect(calm("27A ELM STREET")).toBe("27A Elm Street");
  expect(calm("Already Fine")).toBe("Already Fine");
  expect(fillTemplate("{address.label}", { "address.label": "5-7 OAK ST" })).toBe("5-7 Oak St");
});
