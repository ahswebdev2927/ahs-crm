import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encryptSecret,
  decryptSecret,
  encryptSecretWithKey,
  decryptSecretWithKey,
} from "./encryption";

const GOOGLE_KEY_A = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const GOOGLE_KEY_B = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("Phase 0.8 & 3.2 - Credential Encryption Unit Tests", () => {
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

  it("should encrypt and decrypt Google tokens with an explicit 64-char key", () => {
    const refreshToken = "1//0g_sample_google_refresh_token_secret";
    const encrypted = encryptSecretWithKey(refreshToken, GOOGLE_KEY_A);

    assert.notEqual(encrypted, refreshToken);
    assert.equal(encrypted.split(":").length, 3);
    assert.equal(decryptSecretWithKey(encrypted, GOOGLE_KEY_A), refreshToken);
  });

  it("should reject missing or short (< 32 char) explicit encryption keys", () => {
    assert.throws(() => encryptSecretWithKey("token", ""), /at least 32 characters/);
    assert.throws(() => encryptSecretWithKey("token", "too_short_key"), /at least 32 characters/);
    assert.throws(() => decryptSecretWithKey("a:b:c", "short"), /at least 32 characters/);
  });

  it("should fail decryption when using a different explicit key or invalid IV/tag lengths", () => {
    const encrypted = encryptSecretWithKey("ya29.sample_access_token", GOOGLE_KEY_A);

    assert.throws(() => {
      decryptSecretWithKey(encrypted, GOOGLE_KEY_B);
    });

    assert.throws(() => {
      decryptSecretWithKey("abcd:ef01:1234", GOOGLE_KEY_A);
    }, /Invalid encrypted token/);
  });
});
