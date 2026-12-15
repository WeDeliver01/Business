import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { acceptRegistrationTerms, totp } from "./helpers";

// Registration records the three acknowledgements; the privacy settings show them; the funding
// page is a coming-soon page that sends nothing to a funder. With E2E_GRANT_CMD set, a platform
// admin publishes counsel-approved disclosure wording, which opens the interest form, and moves a
// registered interest along while the owner watches.
const grant = process.env.E2E_GRANT_CMD;
const headers = { "X-Requested-With": "e2e" };
const password = "funding end to end only";

test("registration needs the acknowledgements, and privacy and funding show what was agreed", async ({ page }) => {
  const n = Date.now() % 1_000_000;
  await page.goto("/register");
  await page.fill("#full_name", "Nomsa Zulu");
  await page.fill("#email", `nomsa${n}@example.test`);
  await page.fill("#password", "a long walk to the harbour");
  await page.click("button[type=submit]");
  await expect(page.getByText("Accept the Terms and Conditions to continue")).toBeVisible();
  await expect(page).toHaveURL(/\/register/);

  await acceptRegistrationTerms(page);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/businesses\/new/);
  await page.fill("#legal_name", `Zulu Logistics ${n} (Pty) Ltd`);
  await page.getByRole("button", { name: "Create business" }).click();
  await page.waitForURL(/\/b\/[a-z0-9-]{3,}/);
  const base = page.url().match(/\/b\/[a-z0-9-]{3,}/)![0];

  await page.goto(`${base}/settings/privacy`);
  await expect(page.getByRole("row", { name: /Terms and Conditions \(version [\d.]+\) acknowledged At registration/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Privacy Policy \(version [\d.]+\) acknowledged/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Product updates by email declined/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();

  await page.goto(`${base}/funding`);
  await expect(page.getByRole("heading", { name: /Funding Opportunities/ })).toBeVisible();
  await expect(page.getByText("Coming soon").first()).toBeVisible();
  await expect(page.getByText(/Nothing about your business is sent to a bank, lender or funder/)).toBeVisible();
});

test("after legal review an owner registers funding interest and the funding team updates it", async ({ page, browser, baseURL }) => {
  test.skip(!grant, "set E2E_GRANT_CMD to run the funding desk test");
  const n = Date.now() % 1_000_000;

  // The platform admin, through the console's two-step door.
  const adminEmail = `fundadmin${n}@example.co.za`;
  expect((await page.request.post("/api/v1/auth/register", { headers, data: { email: adminEmail, password, full_name: "Funding Admin", accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true } })).status()).toBe(201);
  execSync(`${grant} ${adminEmail}`, { stdio: "pipe" });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  const setup = page.getByRole("dialog", { name: "Set up two-step sign-in" });
  const secret = (await setup.locator("code").textContent())!.trim();
  await setup.getByLabel(/Enter the 6-digit code/).fill(totp(secret));
  await setup.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  // Counsel-approved disclosure wording, published as a non-material update so other tests'
  // users are not asked to acknowledge it.
  const current = await (await page.request.get("/api/v1/legal/financial_intelligence_disclosure")).json();
  const draft = await page.request.post("/api/v1/admin/governance/documents", { headers, data: {
    document_type: "financial_intelligence_disclosure", version: `9.${n}`, title: current.title, summary: "Reviewed wording (end-to-end test).",
    content: current.content, material: false, legal_reviewed: true } });
  expect(draft.status()).toBe(201);
  expect((await page.request.post(`/api/v1/admin/governance/documents/${(await draft.json()).id}/publish`, { headers })).status()).toBe(200);

  // An owner registers after the publication, so they acknowledge the current version.
  const ownerCtx = await browser.newContext({ baseURL });
  const owner = await ownerCtx.newPage();
  expect((await owner.request.post("/api/v1/auth/register", { headers, data: { email: `fundowner${n}@example.co.za`, password, full_name: "Bongani Owner", accept_terms: true, acknowledge_privacy: true, acknowledge_future_services: true } })).status()).toBe(201);
  const biz = await (await owner.request.post("/api/v1/businesses", { headers, data: { legal_name: `Owner Funding ${n} (Pty) Ltd` } })).json();
  await owner.goto(`/b/${biz.id}/funding`);
  await expect(owner.getByRole("heading", { name: "Register your interest" })).toBeVisible();
  await owner.fill("#amount", "250000");
  await owner.selectOption("#funding_type", "business_loan");
  await owner.selectOption("#funding_purpose", "working_capital");
  await owner.selectOption("#desired_timeframe", "1_to_3_months");
  await owner.fill("#contact_name", "Bongani Owner");
  await owner.fill("#contact_email", `fundowner${n}@example.co.za`);
  await owner.getByRole("button", { name: "Register interest" }).click();
  await expect(owner.getByText("we need your permission to keep this information")).toBeVisible();
  await owner.check("#consent_to_keep");
  await owner.getByRole("button", { name: "Register interest" }).click();
  await expect(owner.getByText("Your funding interest")).toBeVisible();
  const reference = (await owner.locator("span.font-mono").first().textContent())!.trim();
  expect(reference).toMatch(/^FI-/);

  // The funding desk sees it, without the business's figures (no review permission), and updates it.
  await page.goto("/admin/funding");
  await page.getByRole("link", { name: reference }).click();
  await expect(page.getByText("has not given permission to review a financial summary")).toBeVisible();
  await page.getByRole("button", { name: "Update status" }).click();
  const dialog = page.getByRole("dialog", { name: "Update status" });
  await dialog.getByLabel("Status").selectOption("under_review");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Under review").first()).toBeVisible();

  await owner.reload();
  await expect(owner.getByText("Under review").first()).toBeVisible();
  await ownerCtx.close();
});
