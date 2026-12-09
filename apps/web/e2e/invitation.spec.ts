import { expect, test } from "@playwright/test";
import { acceptRegistrationTerms, signIn } from "./helpers";

// Invitations travel by email. The local stack delivers to Mailpit, whose API this test reads.
const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://localhost:8025";

async function inviteLink(email: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const found = (await res.json()) as { messages?: { ID: string }[] };
    if (found.messages?.length) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${found.messages[0].ID}`)).json()) as { Text: string };
      const link = msg.Text.match(/https?:\/\/\S+\/accept-invite\?token=\S+/);
      if (link) return link[0];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no invitation email for ${email}`);
}

test("an invited accountant registers from the email and lands in the business", async ({ page, browser }) => {
  test.skip(!(await fetch(`${MAILPIT}/api/v1/info`).then((r) => r.ok).catch(() => false)), "Mailpit is not running");
  const email = `accountant-${Date.now()}@example.test`;

  const owner = await browser.newPage();
  const business = await signIn(owner);
  await owner.goto(`/b/${business}/settings/members`);
  await owner.getByRole("button", { name: /Invite/ }).first().click();
  const dialog = owner.getByRole("dialog");
  await dialog.getByLabel(/Email/).fill(email);
  await dialog.getByLabel(/Role/).selectOption("accountant");
  await dialog.getByRole("button", { name: /Invite|Send/ }).click();
  await expect(owner.getByText(email)).toBeVisible();
  await owner.close();

  // Follow the emailed link: the path in the email must be a page that exists.
  const link = new URL(await inviteLink(email));
  await page.goto(link.pathname + link.search);
  await page.getByRole("link", { name: "Create your account" }).click();
  await page.fill("#full_name", "Sipho Nkosi");
  await page.fill("#email", email);
  await page.fill("#password", "ledgers balance on fridays");
  await acceptRegistrationTerms(page);
  await page.click("button[type=submit]");

  await page.waitForURL(/\/accept-invite\?token=/);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await page.waitForURL(new RegExp(`/b/${business}`));
  await expect(page.getByRole("heading", { name: /Good to see you, Sipho/ })).toBeVisible();
});
