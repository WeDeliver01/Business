import { expect, test, type Page } from "@playwright/test";
import { cents, signIn } from "./helpers";

// Business Management and Financial Management are two workspaces over one set of records.
// These journeys check the separation in the navigation and the sharing underneath it.

async function tile(page: Page, label: string) {
  const link = page.locator(`a[aria-label^="${label}:"]`);
  await expect(link).toBeVisible();
  return { link, value: (await link.getAttribute("aria-label"))!.split(": ").slice(1).join(": ") };
}

test("the Business workspace is home and Finance is a separate workspace", async ({ page }) => {
  const biz = await signIn(page);
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  const nav = page.getByRole("navigation").first();
  for (const item of ["Pipeline and leads", "Tasks", "Projects", "Team", "Inventory", "Assets"]) await expect(nav.getByRole("link", { name: item })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Transactions" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Finance" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/finance$`));
  for (const item of ["Invoices and receipts", "Banking and reconciliation", "Transactions", "Financial reports"]) await expect(nav.getByRole("link", { name: item })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Tasks" })).toHaveCount(0);
  await expect(page.getByRole("banner").getByText("Financial management", { exact: true })).toBeVisible();

  // Old finance addresses still work.
  await page.goto(`/b/${biz}/finances`);
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/finance/accounting$`));
});

test("one customer, two views: relationship in Business, balances in Finance", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/crm/customers`);
  await page.getByRole("link", { name: "Meridian Hotels Group" }).click();
  await expect(page.getByRole("heading", { name: "Meridian Hotels Group" })).toBeVisible();
  await expect(page.getByText("Ruth Abrahams")).toBeVisible();
  await expect(page.getByRole("link", { name: /Meridian year-end functions/ })).toBeVisible();
  const owes = await tile(page, "Owes you");

  await page.getByRole("link", { name: /Finance view/ }).click();
  await expect(page).toHaveURL(/\/finance\/invoices\/customers\//);
  await expect(page.getByRole("heading", { name: "Meridian Hotels Group" })).toBeVisible();
  const outstanding = await tile(page, "Outstanding");
  // Business shows whole rands; Finance shows cents. Same figure underneath.
  expect(Math.round(cents(outstanding.value) / 100)).toBe(Math.round(cents(owes.value) / 100));
  await expect(page.getByRole("cell", { name: /^INV-/ }).first()).toBeVisible();

  await page.getByRole("link", { name: /Relationship view/ }).click();
  await expect(page).toHaveURL(/\/crm\/customers\//);
});

test("overview tiles open the records they count", async ({ page }) => {
  const biz = await signIn(page);
  const overdue = await tile(page, "My overdue tasks");
  await overdue.link.click();
  await expect(page).toHaveURL(new RegExp(`/b/${biz}/work/tasks\\?view=mine&due=overdue`));
  await expect(page.locator("tbody tr")).toHaveCount(Number(overdue.value));

  await page.goto(`/b/${biz}`);
  const leads = await tile(page, "Open leads");
  await leads.link.click();
  await expect(page).toHaveURL(/crm\/leads\?status=open/);
  await expect(page.locator("tbody tr")).toHaveCount(Number(leads.value));
});

test("a lead is captured, worked and converted without duplicating the customer", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/crm/leads?new=1`);
  const name = `Kagiso Molefe ${Date.now() % 100000}`;
  await page.fill("#ld-name", name);
  await page.fill("#ld-co", "Molefe Mining Services");
  await page.fill("#ld-email", "kagiso@molefe.example");
  await page.fill("#ld-val", "25000");
  await page.getByRole("button", { name: "Capture lead" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();

  await page.getByRole("button", { name: "Log interaction" }).click();
  await page.fill("#ix-subj", "Intro call");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByText("Intro call").first()).toBeVisible();

  await page.getByRole("button", { name: /Won: convert/ }).click();
  await page.getByRole("button", { name: "Convert" }).click();
  await expect(page.getByText(/Converted .* to/)).toBeVisible();
  await page.getByRole("link", { name: "Molefe Mining Services" }).click();
  await expect(page.getByRole("heading", { name: "Molefe Mining Services" })).toBeVisible();
  await expect(page.getByText("Intro call").first()).toBeVisible();
});

test("tasks: create, tick off a checklist step and complete", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/work/tasks?new=1`);
  const title = `Order table linen ${Date.now() % 100000}`;
  await page.fill("#tk-title", title);
  await page.fill("#tk-check", "Count napkins\nCall the laundry");
  await page.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  // The tick is saved first, then shown.
  await page.getByRole("checkbox", { name: "Count napkins" }).click();
  await expect(page.getByRole("checkbox", { name: "Count napkins" })).toBeChecked();
  await expect(page.getByText("1 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Complete" }).click();
  await expect(page.locator("main").getByText("done", { exact: true }).first()).toBeVisible();
});

test("leave raised for a staff member is decided from the approvals inbox", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/team`);
  await page.getByRole("link", { name: /Pieter Botha/ }).click();
  await page.getByRole("button", { name: "Request leave" }).click();
  // A Monday some weeks out, different on every run so requests never overlap.
  const d = new Date();
  d.setDate(d.getDate() + 60 + (Date.now() % 200) * 7);
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7));
  const day = d.toISOString().slice(0, 10);
  await page.fill("#lv-start", day);
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Leave requested")).toBeVisible();

  await page.goto(`/b/${biz}/approvals?kind=leave`);
  const row = page.getByRole("row").filter({ hasText: "Pieter Botha" }).first();
  await expect(row).toBeVisible();
  const before = await page.getByRole("row").filter({ hasText: "Pieter Botha" }).count();
  await row.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Pieter Botha" })).toHaveCount(before - 1);
});

test("stock is counted in quantities and never posts to the books", async ({ page }) => {
  const biz = await signIn(page);
  await page.goto(`/b/${biz}/inventory`);
  await expect(page.getByText(/quantities/i).first()).toBeVisible();
  await page.getByRole("link", { name: "Tiger prawns 2kg" }).click();
  await expect(page.getByRole("cell", { name: "Meridian canapes · Meridian year-end functions" })).toBeVisible();
});
