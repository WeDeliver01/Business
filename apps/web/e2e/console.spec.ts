import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { totp } from "./helpers";

// E2E_GRANT_CMD makes an account a platform admin, for example
// "docker compose -f ../../compose.yaml exec -T api /api platform-admin grant". The test appends the email.
const grant = process.env.E2E_GRANT_CMD;
const password = "console end to end only";

// A platform admin turns on two-step sign-in at the console's door, records a business's EFT
// payment, suspends it (its owner then sees only how to pay) and reactivates it.
test("platform console: payment, suspension and reactivation", async ({ page, browser, baseURL }) => {
  test.skip(!grant, "set E2E_GRANT_CMD to run the platform console test");
  const n = Date.now() % 1_000_000;
  const headers = { "X-Requested-With": "e2e" };

  // An owner with a new business, in a browser of their own.
  const ownerCtx = await browser.newContext({ baseURL });
  const owner = await ownerCtx.newPage();
  const name = `Console Test ${n}`;
  expect((await owner.request.post("/api/v1/auth/register", { headers, data: { email: `owner${n}@example.co.za`, password, full_name: "Console Owner" } })).status()).toBe(201);
  const created = await owner.request.post("/api/v1/businesses", { headers, data: { legal_name: `${name} (Pty) Ltd` } });
  expect(created.status()).toBe(201);
  const biz = await created.json();

  // The admin's account, granted from the command line.
  const adminEmail = `admin${n}@example.co.za`;
  expect((await page.request.post("/api/v1/auth/register", { headers, data: { email: adminEmail, password, full_name: "Console Admin" } })).status()).toBe(201);
  execSync(`${grant} ${adminEmail}`, { stdio: "pipe" });

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Turn on two-step sign-in" })).toBeVisible();
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const setup = page.getByRole("dialog", { name: "Set up two-step sign-in" });
  const secret = (await setup.locator("code").textContent())!.trim();
  await setup.getByLabel(/Enter the 6-digit code/).fill(totp(secret));
  await setup.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.locator('div:has(> p:text-is("Monthly recurring revenue"))')).toBeVisible();

  await page.getByRole("navigation", { name: "Platform console" }).getByRole("link", { name: "Businesses", exact: true }).click();
  await page.getByLabel("Search").fill(name);
  await page.getByLabel("Search").press("Enter");
  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText(biz.slug, { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "Record payment" }).click();
  const pay = page.getByRole("dialog", { name: "Record a payment" });
  await expect(pay.getByLabel("Amount received (R)")).toHaveValue("499.00");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay).toBeHidden();
  const payments = page.locator("div.rounded-xl", { has: page.getByRole("heading", { name: "Payments" }) });
  await expect(payments.getByRole("row")).toHaveCount(2);
  await expect(page.getByText("active", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Suspend" }).click();
  const sus = page.getByRole("dialog", { name: `Suspend ${name}` });
  await sus.getByLabel("Reason, shown to the business").fill("End to end test suspension");
  await sus.getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByText(/Suspended since/)).toBeVisible();

  // The owner sees only the suspension and how to pay, with their own reference.
  await owner.goto(`/b/${biz.slug}`);
  await expect(owner.getByRole("heading", { name: new RegExp(`^${name}.* is suspended$`) })).toBeVisible();
  await expect(owner.getByText("End to end test suspension")).toBeVisible();
  const ref = (await page.locator("dd span.font-mono").first().textContent())!.trim();
  await expect(owner.getByText(ref).first()).toBeVisible();

  await page.getByRole("button", { name: "Reactivate" }).click();
  await page.getByRole("dialog", { name: `Reactivate ${name}` }).getByRole("button", { name: "Reactivate" }).click();
  await expect(page.getByText(/Suspended since/)).toBeHidden();
  await owner.reload();
  await expect(owner.getByRole("heading", { name: new RegExp(`^${name}.* is suspended$`) })).toBeHidden();
  await expect(owner.getByRole("navigation").first()).toBeVisible();

  // The console log has every step.
  await page.getByRole("link", { name: "Console log" }).click();
  for (const what of ["Reactivated", "Suspended", "Payment recorded", "Made a platform admin"]) {
    await expect(page.getByRole("cell", { name: what, exact: true }).first()).toBeVisible();
  }
  await ownerCtx.close();
});
