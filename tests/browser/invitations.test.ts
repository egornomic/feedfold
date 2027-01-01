import { expect, it } from "vitest";
import { openTestReader } from "./hosted-reader.js";

const endpoint = "/api/auth/invitations";

it("points to a malformed invite before starting passkey registration", async () => {
  const host = await openTestReader({ auth: { registrationMode: "invite" } });
  const page = await host.guest();
  await page.goto("/join");
  await page.getByLabel("Username").fill("reader");
  const invite = page.getByLabel("Invite code");
  await invite.fill("ABC!23");
  await page.getByRole("button", { name: "Create account with a passkey" }).click();
  expect(
    await invite.evaluate((field: HTMLInputElement) => ({
      focused: document.activeElement === field,
      hint: field.validationMessage,
    })),
  ).toEqual({ focused: true, hint: expect.stringMatching(/6 letters or digits/i) });
});

async function openInvites() {
  const host = await openTestReader({ auth: { registrationMode: "invite" } });
  const page = await host.reader("sender");
  await page.goto("/settings/account");
  const create = page.getByRole("button", { name: "Create invite" });
  const copy = page.getByRole("button", { name: "Copy code" });
  await create.waitFor();
  async function revokeInAnotherSession() {
    const device = await host.login("sender");
    try {
      const { invitations } = await (await device.request.get(endpoint)).json();
      expect((await device.request.delete(`${endpoint}/${invitations[0].id}`)).status()).toBe(204);
    } finally {
      await device.close();
    }
  }
  return { page, host, create, copy, revokeInAnotherSession };
}

it("stops offering a revoked code when a slow invite creation finishes", async () => {
  const { page, host, create, copy, revokeInAnotherSession } = await openInvites();
  const issued = host.holdResponse(endpoint);
  await create.click();
  expect(await issued.ready).toBe(201);
  try {
    await revokeInAnotherSession();
  } finally {
    issued.release();
  }
  await page.getByText(/^Revoked/).waitFor();
  expect(await copy.isVisible()).toBe(false);
  await create.click();
  await copy.waitFor();
  await page.getByRole("button", { name: "Replace invite 2" }).click();
  await page.getByRole("button", { name: "Revoke invite 3" }).click();
  await copy.waitFor({ state: "hidden" });
  await create.waitFor();
});

it("shows the current invite allowance on returning to Account after a second device revokes a code", async ({
  expect,
}) => {
  const { page, create, copy, revokeInAnotherSession } = await openInvites();
  await create.click();
  await copy.waitFor();
  await page.getByRole("button", { name: "Revoke invite 1" }).waitFor();
  await page.getByRole("tab", { name: "Reading" }).click();
  await revokeInAnotherSession();
  await page.getByRole("tab", { name: "Account" }).click();
  await expect.poll(() => create.isVisible()).toBe(true);
  await page.getByText(/^Revoked/).waitFor();
  expect(await page.getByRole("button", { name: "Replace invite 1" }).isVisible()).toBe(false);
});
