// `bun run smoke`: the site builds with the invented town, and a headless browser gets a page it can use.
// The other tests break that page three ways and show the same check turns red. Needs a database and a browser.
// One site build and one browser serve every test in the file.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startTown, type TestTown } from "../support/site";
import { smoke } from "./check";

let town: TestTown;

beforeAll(async () => {
  town = await startTown("smoke");
}, 120_000);

afterAll(async () => {
  await town?.close();
}, 60_000);

test("the page is ready, a frame is drawn, a tap opens a house, walking moves and nothing is thrown", async () => {
  await smoke(town.browser, town.url);
}, 90_000);

test("a page that throws turns the check red", async () => {
  const run = smoke(town.browser, town.url, {
    sabotage: (page) =>
      page.addInitScript(() => {
        setTimeout(() => {
          throw new Error("thrown on purpose");
        }, 0);
      }),
  });
  await expect(run).rejects.toThrow("the page threw: thrown on purpose");
}, 90_000);

test("a page that never gets ready turns the check red", async () => {
  const run = smoke(town.browser, town.url, {
    readyMs: 3000,
    // The town's data never answers.
    sabotage: (page) => page.route("**/data/**", () => {}),
  });
  await expect(run).rejects.toThrow("the page never said it was ready");
}, 60_000);

test("a page that draws nothing turns the check red", async () => {
  const run = smoke(town.browser, town.url, {
    sabotage: (page) =>
      page.addInitScript(() => {
        const gl = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
        for (const name of [
          "drawArrays",
          "drawElements",
          "drawArraysInstanced",
          "drawElementsInstanced",
          "drawRangeElements",
        ])
          gl[name] = () => {};
        const extension = gl.getExtension as (name: string) => unknown;
        gl.getExtension = function (this: WebGL2RenderingContext, name: string) {
          return name === "WEBGL_multi_draw" ? null : extension.call(this, name);
        };
      }),
  });
  await expect(run).rejects.toThrow("the frame is blank");
}, 90_000);
