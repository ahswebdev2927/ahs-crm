import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret, decryptSecret } from "./encryption";

describe("Phase 0.8 - Credential Encryption Unit Tests", () => {
  it("should encrypt and decrypt a sensitive OAuth access token accurately", () => {
    const rawToken = "EAAGm0PX4ZCpsBAEZBZB_sample_facebook_graph_api_access_token_xyz123";
    const encrypted = encryptSecret(rawToken);

    assert.notEqual(encrypted, rawToken, "Encrypted payload must differ from plaintext");
    assert.ok(encrypted.includes(":"), "Encrypted string must contain colon-delimited components");

    const decrypted = decryptSecret(encrypted);
    assert.equal(decrypted, rawToken, "Decrypted token must exactly match original plaintext");
  });

  it("should return empty string for empty inputs", () => {
    assert.equal(encryptSecret(""), "");
    assert.equal(decryptSecret(""), "");
  });

  it("should fail gracefully on corrupted ciphertext", () => {
    assert.throws(() => {
      decryptSecret("corrupted:token");
    }, /Invalid encrypted token/);
  });
});
