import { expect, test } from "@playwright/test";
import { cents, metric, signIn } from "./helpers";

// The product promise: no financial number without its explanation. Each dashboard figure opens
// the report or ledger behind it, and that page must show the same amount.

test.beforeEach(async ({ page }) => {
  const biz = await signIn(page);
  // The figures live on the Finance workspace's overview.
  await page.goto(`/b/${biz}/finance`);
  await page.waitForLoadState("networkidle");
});

test("net profit matches the income statement it opens", async ({ page }) => {
  const { card, value } = await metric(page, "Net profit this financial year");
  await card.click();
  await expect(page).toHaveURL(/reports\/profit-and-loss\?from=/);
  const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: /^Net profit/ }) });
  await expect(row).toBeVisible();
  expect(cents(await row.getByRole("cell").nth(1).innerText())).toBe(value);
});

for (const [label, slug] of [["Owed to you", "aged-receivables"], ["You owe suppliers", "aged-payables"]] as const) {
  test(`${label.toLowerCase()} matches the ageing total`, async ({ page }) => {
    const { card, value } = await metric(page, label);
    await card.click();
    await expect(page).toHaveURL(new RegExp(`reports/${slug}`));
    const total = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Total", exact: true }) });
    await expect(total).toBeVisible();
    expect(cents(await total.getByRole("cell").last().innerText())).toBe(value);
  });
}

test("revenue this month matches the revenue lines in the ledger", async ({ page }) => {
  const { card, value } = await metric(page, "Revenue this month");
  await card.click();
  await expect(page).toHaveURL(/transactions\?.*subtype=revenue/);
  const figure = (term: string) => page.locator("dt", { hasText: term }).locator("xpath=following-sibling::dd[1]");
  await expect(figure("Credits")).toBeVisible();
  // Revenue is a credit balance: credits less any debits (credit notes, reversals) in the period.
  expect(cents(await figure("Credits").innerText()) - cents(await figure("Debits").innerText())).toBe(value);
});

test("cash in bank matches the bank ledger closing balance", async ({ page }) => {
  const { card, value } = await metric(page, "Cash in bank");
  await card.click();
  await expect(page).toHaveURL(/transactions\?/);
  const closing = page.locator("dt", { hasText: "Closing balance" }).locator("xpath=following-sibling::dd[1]");
  await expect(closing).toBeVisible();
  expect(cents(await closing.innerText())).toBe(value);
});
