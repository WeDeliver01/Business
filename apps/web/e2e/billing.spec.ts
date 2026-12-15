import { expect, test } from "@playwright/test";
import { acceptRegistrationTerms } from "./helpers";

// Membership: a new owner is on a 14-day trial, presses Pay for membership to get an EFT
// invoice with a reference, can open and print that invoice, and can withdraw it.

test("a new owner sees the trial, issues an EFT invoice and cancels it", async ({ page }) => {
  const email = `member-${Date.now()}@example.test`;
  await page.goto("/register");
  await page.fill("#full_name", "Thandiwe Mokoena");
  await page.fill("#email", email);
  await page.fill("#password", "a long walk to the harbour");
  await acceptRegistrationTerms(page);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/businesses\/new/);
  await page.fill("#legal_name", "Mokoena Catering (Pty) Ltd");
  await page.getByRole("button", { name: "Create business" }).click();
  await page.waitForURL(/\/b\/mokoena-catering(-\d+)?$/);
  const slug = page.url().match(/\/b\/([a-z0-9-]+)$/)![1];

  // The billing section is in the account menu and under Settings.
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Membership and billing" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${slug}/settings/billing$`));
  await expect(page.getByText("Free trial", { exact: true })).toBeVisible();
  await expect(page.getByText("14 days left")).toBeVisible();
  await expect(page.getByText(/R\s99\.00/).first()).toBeVisible();
  await expect(page.getByText(/R\s1\s999\.00/).first()).toBeVisible();

  await page.getByRole("button", { name: "Pay for membership" }).click();
  const heading = page.getByRole("heading", { name: /Pay invoice MYB\d{6} by EFT/ });
  await expect(heading).toBeVisible();
  const number = (await heading.textContent())!.match(/MYB\d{6}/)![0];
  await expect(page.getByRole("link", { name: number })).toBeVisible();

  // The invoice opens as a printable document.
  await page.getByRole("link", { name: "View invoice" }).click();
  await expect(page).toHaveURL(/\/billing\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("article", { name: `Invoice ${number}` })).toBeVisible();
  await expect(page.getByText("Mind your Business membership: one month")).toBeVisible();
  await expect(page.getByText("Thandiwe Mokoena")).toBeVisible();
  await page.getByRole("link", { name: "Membership and billing" }).click();
  await expect(page).toHaveURL(/\/billing$/);

  await page.getByRole("button", { name: "Cancel invoice" }).click();
  await expect(page.getByRole("button", { name: "Pay for membership" })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(number) }).getByText("cancelled")).toBeVisible();

  // Members other than platform administrators cannot open the payments desk.
  const res = await page.request.get("/api/v1/admin/billing/invoices");
  expect(res.status()).toBe(403);
});
