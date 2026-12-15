import { expect, test } from "@playwright/test";
import { acceptRegistrationTerms, signIn } from "./helpers";

// A new owner starts from nothing: every figure is zero and explained, and they cannot reach
// another business's records even with its address.

test("a new owner registers, creates a business and cannot open another tenant", async ({ page, browser }) => {
  const other = await browser.newPage();
  const demoBusiness = await signIn(other);
  await other.close();

  const email = `owner-${Date.now()}@example.test`;
  await page.goto("/register");
  await page.fill("#full_name", "Lindiwe Dube");
  await page.fill("#email", email);
  await page.fill("#password", "a long walk to the harbour");
  await acceptRegistrationTerms(page);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/businesses\/new/);

  await page.fill("#legal_name", "Dube Fresh Produce (Pty) Ltd");
  await page.getByRole("button", { name: "Create business" }).click();
  await page.waitForURL(/\/b\/dube-fresh-produce(-\d+)?$/);
  const mine = page.url().match(/\/b\/([a-z0-9-]+)$/)![1];
  expect(mine).not.toBe(demoBusiness);
  // The Business workspace is home; Finance starts at zero, every figure explained.
  await expect(page.getByRole("heading", { name: /Good to see you, Lindiwe/ })).toBeVisible();
  // The address names the business by its slug; a link made with its id is replaced by the slug.
  const { id } = await (await page.request.get(`/api/v1/businesses/${mine}`)).json();
  await page.goto(`/b/${id}/finance`);
  await expect(page).toHaveURL(new RegExp(`/b/${mine}/finance$`));
  await page.goto(`/b/${mine}/finance`);
  await expect(page.getByRole("heading", { name: "Finance: Dube Fresh Produce (Pty) Ltd" })).toBeVisible();
  await expect(page.locator('a[aria-label^="Owed to you:"]')).toHaveAttribute("aria-label", /R\s?0\.00/);

  // Row-level security: the demo business does not exist for this user.
  const res = await page.request.get(`/api/v1/businesses/${demoBusiness}/dashboard`);
  expect([403, 404]).toContain(res.status());
  await page.goto(`/b/${demoBusiness}`);
  await expect(page.getByText(/Harbour & Vine/)).toHaveCount(0);
});

test("signed-out visitors are sent to sign in", async ({ page }) => {
  await page.goto("/b/00000000-0000-0000-0000-000000000000/finance");
  await expect(page).toHaveURL(/\/login/);
});
