import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("matching a statement line to its ledger entry reconciles it", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/banking/reconcile`);
  const status = page.getByText(/\d+ unreconciled/);
  await expect(status).toBeVisible();
  const before = Number((await status.innerText()).match(/(\d+) unreconciled/)![1]);
  test.skip(before === 0, "nothing left to reconcile in this database");

  // Walk the queue to the first line whose ledger entry the app found with confidence.
  const lines = page.getByRole("listbox", { name: "Unreconciled lines" }).getByRole("button");
  let found = false;
  for (let i = 0; i < (await lines.count()) && !found; i++) {
    await lines.nth(i).click();
    found = await page.getByText("strong match").first().isVisible({ timeout: 3_000 }).catch(() => false);
  }
  test.skip(!found, "no line with a strong match left in this database");
  await page.getByRole("button", { name: "Match", exact: true }).click();
  await expect(page.getByText(`${before - 1} unreconciled`)).toBeVisible();
});
