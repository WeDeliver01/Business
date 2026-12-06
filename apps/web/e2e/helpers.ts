import { expect, type Page } from "@playwright/test";

export const DEMO = {
  email: process.env.DEMO_EMAIL ?? "demo@business-os.local",
  password: process.env.DEMO_PASSWORD ?? "harbour and vine local seed",
};

/** Signs in and returns the business slug the app lands on. */
export async function signIn(page: Page, email = DEMO.email, password = DEMO.password): Promise<string> {
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/b\/[a-z0-9-]{3,}/);
  return page.url().match(/\/b\/([a-z0-9-]{3,})/)![1];
}

/** "R 1 234.56", "-R 12.00", "R 1 004 730" (any space characters) to cents. */
export function cents(text: string): number {
  const m = text.replace(/[\s  ]/g, "").match(/(-?)R(-?)([\d]+)(?:\.(\d{2}))?/);
  if (!m) throw new Error(`no rand amount in "${text}"`);
  const sign = m[1] || m[2] ? -1 : 1;
  return sign * (Number(m[3]) * 100 + Number(m[4] ?? 0));
}

/** Text of the dashboard metric card with this label, for example "Net profit this financial year". */
export async function metric(page: Page, label: string) {
  const card = page.locator(`a[aria-label^="${label}:"]`);
  await expect(card).toBeVisible();
  return { card, value: cents((await card.getAttribute("aria-label"))!.split(":")[1]) };
}
