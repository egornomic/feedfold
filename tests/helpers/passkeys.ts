import type { Page } from "playwright-core";

export async function enableVirtualPasskeys(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const addAuthenticator = (transport: "internal" | "usb") =>
    cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport,
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
  await addAuthenticator("internal");
  return addAuthenticator;
}

export function createPasskey(page: Page, options: PublicKeyCredentialCreationOptionsJSON) {
  return page.evaluate(async (options) => {
    const credential = await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
    });
    if (!(credential instanceof PublicKeyCredential)) throw new Error("Passkey creation failed");
    return credential.toJSON();
  }, options);
}
