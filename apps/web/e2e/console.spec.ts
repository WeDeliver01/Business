import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { totp } from "./helpers";

// E2E_GRANT_CMD makes an account a platform admin, for example
// "docker compose -f ../../compose.yaml exec -T api /api grant-admin". The test appends the email.
const grant = process.env.E2E_GRANT_CMD;
const password = "console end to end only";

// A platform admin turns on two-step sign-in at the console's door, finds an owner's membership
// invoice on the payments desk, records the EFT, and sees the membership and the log follow.
test("platform console: two-step door, payments desk, membership and log", async ({ page, browser, baseURL }) => {
  test.skip(!grant, "set E2E_GRANT_CMD to run the platform console test");
  const n = Date.now() % 1_000_000;
  const headers = { "X-Requested-With": "e2e" };

  // An owner with a new business asks to pay for a month, in a browser of their own.
  const ownerCtx = await browser.newContext({ baseURL });
  const owner = await ownerCtx.newPage();
  const name = `Console Test ${n}`;
  expect((await owner.request.post("/api/v1/auth/register", { headers, data: { email: `owner${n}@example.co.za`, password, full_name: `Console Owner ${n}`, accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true } })).status()).toBe(201);
  expect((await owner.request.post("/api/v1/businesses", { headers, data: { legal_name: `${name} (Pty) Ltd` } })).status()).toBe(201);
  const issued = await owner.request.post("/api/v1/me/billing/invoices", { headers, data: { kind: "monthly" } });
  expect(issued.status()).toBe(201);
  const invoice = await issued.json();

  // The admin's account, granted from the command line.
  const adminEmail = `admin${n}@example.co.za`;
  expect((await page.request.post("/api/v1/auth/register", { headers, data: { email: adminEmail, password, full_name: "Console Admin", accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true } })).status()).toBe(201);
  execSync(`${grant} ${adminEmail}`, { stdio: "pipe" });

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Turn on two-step sign-in" })).toBeVisible();
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const setup = page.getByRole("dialog", { name: "Set up two-step sign-in" });
  const secret = (await setup.locator("code").textContent())!.trim();
  await setup.getByLabel(/Enter the 6-digit code/).fill(totp(secret));
  await setup.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("cell", { name: invoice.reference })).toBeVisible();

  // The payments desk: record the EFT against the invoice.
  await page.getByRole("navigation", { name: "Platform console" }).getByRole("link", { name: "Payments desk" }).click();
  const row = page.getByRole("row", { name: new RegExp(invoice.reference) });
  await row.getByRole("button", { name: "Record payment" }).click();
  const pay = page.getByRole("dialog", { name: `Record payment for ${invoice.reference}` });
  await expect(pay.getByLabel("Amount received")).toHaveValue("99.00");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay).toBeHidden();
  await expect(page.getByRole("row", { name: new RegExp(invoice.reference) })).toBeHidden();

  // The owner's page shows the paid month, the invoice and the payment.
  await page.getByRole("navigation", { name: "Platform console" }).getByRole("link", { name: "People" }).click();
  await page.getByLabel("Search").fill(`owner${n}@`);
  await page.getByLabel("Search").press("Enter");
  await page.getByRole("link", { name: `Console Owner ${n}` }).click();
  await expect(page.getByRole("heading", { name: `Console Owner ${n}` })).toBeVisible();
  await expect(page.getByText("paid monthly").first()).toBeVisible();
  const payments = page.locator("div.rounded-xl", { has: page.getByRole("heading", { name: "Payments" }) });
  await expect(payments.getByRole("row")).toHaveCount(2);

  // Their business has full access, following the owner's membership.
  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("full access").first()).toBeVisible();

  // The console log has every step.
  await page.getByRole("link", { name: "Console log" }).click();
  for (const what of ["Payment recorded", "Made a platform admin"]) {
    await expect(page.getByRole("cell", { name: what, exact: true }).first()).toBeVisible();
  }
  await ownerCtx.close();
});
