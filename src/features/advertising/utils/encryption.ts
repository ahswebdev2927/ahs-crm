import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 12-byte IV standard for AES-GCM
const AUTH_TAG_LENGTH = 16; // 16-byte authentication tag for AES-GCM
const HEX_PATTERN = /^[0-9a-f]+$/i;
export const MIN_ENCRYPTION_SECRET_LENGTH = 32;

function deriveAes256Key(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

function assertExplicitEncryptionSecret(secret: string): string {
  const trimmed = typeof secret === "string" ? secret.trim() : "";
  if (trimmed.length < MIN_ENCRYPTION_SECRET_LENGTH) {
    throw new Error(
      `Encryption secret must be at least ${MIN_ENCRYPTION_SECRET_LENGTH} characters.`
    );
  }
  return trimmed;
}

function getEncryptionKey(): Buffer {
  const secret =
    process.env.ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    "ahs_advertising_default_encryption_secret_key_2026";

  return deriveAes256Key(secret);
}

function encryptWithDerivedKey(plainText: string, key: Buffer): string {
  if (!plainText) return "";

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptWithDerivedKey(cipherText: string, key: Buffer): string {
  if (!cipherText) return "";

  const parts = cipherText.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted token payload format.");
  }

  const [ivHex, tagHex, encryptedHex] = parts;
  if (
    !HEX_PATTERN.test(ivHex) ||
    !HEX_PATTERN.test(tagHex) ||
    (encryptedHex.length > 0 && !HEX_PATTERN.test(encryptedHex))
  ) {
    throw new Error("Invalid encrypted token payload format.");
  }

  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const encrypted = Buffer.from(encryptedHex, "hex");

  if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
    throw new Error("Invalid encrypted token payload format.");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString("utf8");
}

/**
 * Encrypts sensitive secrets at rest using AES-256-GCM with an explicit caller-provided secret.
 * Rejects missing or short (< 32 char) secrets without any fallback.
 */
export function encryptSecretWithKey(plainText: string, secret: string): string {
  const validSecret = assertExplicitEncryptionSecret(secret);
  return encryptWithDerivedKey(plainText, deriveAes256Key(validSecret));
}

/**
 * Decrypts AES-256-GCM ciphertext using an explicit caller-provided secret.
 * Rejects missing or short (< 32 char) secrets without any fallback.
 */
export function decryptSecretWithKey(cipherText: string, secret: string): string {
  const validSecret = assertExplicitEncryptionSecret(secret);
  return decryptWithDerivedKey(cipherText, deriveAes256Key(validSecret));
}

/**
 * Encrypts sensitive secrets (e.g. OAuth access and refresh tokens) at rest using AES-256-GCM.
 * Formats output as: <iv_hex>:<auth_tag_hex>:<ciphertext_hex>
 */
export function encryptSecret(plainText: string): string {
  return encryptWithDerivedKey(plainText, getEncryptionKey());
}

/**
 * Decrypts AES-256-GCM ciphertext.
 */
export function decryptSecret(cipherText: string): string {
  return decryptWithDerivedKey(cipherText, getEncryptionKey());
}
