import { expect, test } from "@playwright/test";
import { cents, signIn } from "./helpers";

// An owner connects a custom-built store, its site pushes a paid order with the key shown once,
// and the order shows on the store with its sale recorded in the books and the buyer added.
test("connect a custom store, push an order and see it recorded", async ({ page }) => {
  const biz = await signIn(page);
  const n = Date.now() % 100000;
  await page.goto(`/b/${biz}`);
  await page.getByRole("navigation").getByRole("link", { name: "Online stores" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/stores$`));

  await page.getByRole("button", { name: /Connect (custom store|a store)/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Connect a store" });
  await dialog.getByRole("radio", { name: /Custom-built store/ }).click();
  await dialog.getByLabel("Store name").fill(`Site ${n}`);
  await dialog.getByLabel("Record paid orders as income in the books.", { exact: false }).check();
  await dialog.getByLabel(/Add buyers to Customers/).check();
  await dialog.getByRole("button", { name: "Create store and key" }).click();

  const keys = page.getByRole("dialog", { name: "Send orders from your store" });
  await expect(keys).toBeVisible();
  const url = (await keys.locator("code").nth(0).textContent())!.trim();
  const key = (await keys.locator("code").nth(1).textContent())!.trim();
  expect(key).toMatch(/^myb_/);
  expect(url).toMatch(/\/businesses\/[0-9a-f-]{36}\/stores\/[0-9a-f-]{36}\/ingest\/orders$/);

  const today = new Date().toISOString().slice(0, 10);
  const order = {
    id: `e2e-${n}`, number: `W${n}`, created_at: `${today}T09:30:00+02:00`, status: "paid", currency: "ZAR",
    total: "1150.00", tax: "150.00", shipping: "0", customer: { name: `Buyer ${n}`, email: `buyer${n}@example.co.za` },
    items: [{ name: "Rooibos tin", sku: `RB-${n}`, quantity: 2, unit_price: "575.00", total: "1150.00" }],
  };
  const push = (k: string) => page.request.post(new URL(url).pathname, { headers: { Authorization: `Bearer ${k}` }, data: { orders: [order] } });
  expect((await push("myb_wrong")).status()).toBe(401);
  const res = await push(key);
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ received: 1, saved: 1, new: 1, entries_posted: 1 });

  await keys.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/stores/[0-9a-f-]{36}$`));
  await expect(page.getByRole("heading", { name: `Site ${n}` })).toBeVisible();
  const sales = page.locator('div:has(> p:text-is("Sales this month"))');
  expect(cents((await sales.textContent())!)).toBeGreaterThanOrEqual(115000);

  const row = page.getByRole("row").filter({ hasText: `#W${n}` });
  await expect(row).toContainText("paid");
  await expect(row).toContainText("Recorded");
  await expect(row.getByRole("link", { name: `Buyer ${n}` })).toBeVisible();
  expect(cents((await row.getByRole("cell").last().textContent())!)).toBe(115000);

  await row.getByRole("link", { name: `#W${n}` }).click();
  await expect(page.getByRole("heading", { name: `Order #W${n}` })).toBeVisible();
  await expect(page.getByText("VAT included")).toBeVisible();
  await page.getByRole("link", { name: /^Entry \d+/ }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/finance/transactions/[0-9a-f-]{36}`));
  await expect(page.getByText(/store sale/i).first()).toBeVisible();
});
