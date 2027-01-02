// Picking the car in a browser test, on either side of the mode switcher: where the page has the switcher
// (`#mode-open`), the car is chosen from its menu; where it does not, the button at the start point (`#action`) says "Car".
import type { Page } from "playwright-core";

/** Waits until the car can be picked. */
export const carOffered = (page: Page) =>
  page.waitForFunction(
    () =>
      !!document.querySelector("#mode-menu button[data-mode=car]") ||
      document.getElementById("action")?.textContent === "Car",
    null,
    { timeout: 60_000 },
  );

/** Picks the car: through the switcher's menu when the page has one, else with the button. `touch` taps instead of clicking. */
export async function pickCar(page: Page, touch = false) {
  await carOffered(page);
  const press = (selector: string) => (touch ? page.locator(selector).tap() : page.locator(selector).click());
  if (await page.locator("#mode-open").count()) {
    await press("#mode-open");
    await press("#mode-menu button[data-mode=car]");
  } else await press("#action");
}
