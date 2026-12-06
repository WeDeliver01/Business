import { expect, test } from "@playwright/test";
import { cents, signIn } from "./helpers";

// An owner enters money by hand: income with a new source, an investment account with its value,
// and a later change in that value. Each shows on the Money page from the books.
test("record income, add an investment and update its value", async ({ page }) => {
  const biz = await signIn(page);
  const n = Date.now() % 100000;
  await page.goto(`/b/${biz}/finance`);
  await page.getByRole("link", { name: "Record income" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/finance/money\\?new=income`));

  const dialog = page.getByRole("dialog", { name: "Record income" });
  await dialog.getByLabel("Amount (R)").fill("1234.50");
  await dialog.getByLabel("Income source").selectOption("__new");
  await dialog.getByLabel("Income source").fill(`Workshops ${n}`);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByLabel("Income source")).toHaveValue(/[0-9a-f-]{36}/);
  await dialog.getByLabel("Received from").fill(`Client ${n}`);
  await dialog.getByRole("button", { name: "Record income" }).click();
  await expect(dialog).toBeHidden();
  const receipt = page.getByRole("listitem").filter({ hasText: `Client ${n}` });
  await expect(receipt).toContainText(`Workshops ${n}`);
  expect(cents((await receipt.textContent())!)).toBe(123450);

  await page.getByRole("button", { name: "Add account" }).click();
  const add = page.getByRole("dialog", { name: "Add an account" });
  await add.getByLabel("Type").selectOption("investment");
  await add.getByLabel("Account name").fill(`Unit trust ${n}`);
  await add.getByLabel("Balance (R)").fill("50000");
  await add.getByRole("button", { name: "Add account" }).click();
  const row = page.getByRole("row").filter({ hasText: `Unit trust ${n}` });
  await expect(row).toContainText("Investment");
  expect(cents((await row.getByRole("cell").nth(3).textContent())!)).toBe(5000000);

  await row.getByRole("button", { name: "Update balance" }).click();
  const upd = page.getByRole("dialog", { name: `Update Unit trust ${n}` });
  await upd.getByLabel("Balance now (R)").fill("52500");
  await expect(upd).toContainText("rise of");
  await upd.getByRole("button", { name: "Update balance" }).click();
  await expect(upd).toBeHidden();
  await expect.poll(async () => cents((await row.getByRole("cell").nth(3).textContent())!)).toBe(5250000);
});
