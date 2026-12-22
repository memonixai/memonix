/**
 * Encryption at rest for third-party secrets we must store (MNX-062, launch-plan §5c),
 * such as tool header and env values. AES-256-GCM with a key derived from ENCRYPTION_KEY.
 *
 * Stored form: `enc:v1:<iv>:<tag>:<ciphertext>` (base64url parts). Values without the
 * prefix are legacy plaintext and are returned unchanged by decryptSecret, so rows
 * written before this change keep working until the boot backfill re-encrypts them.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { DEFAULT_DEV_SESSION_SECRET } from "../config.js";

const PREFIX = "enc:v1:";

export const DEFAULT_DEV_ENCRYPTION_KEY = "mymem-dev-encryption-key-change-me";

function keyMaterial(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.ENCRYPTION_KEY?.trim();
  if (explicit) return explicit;
  if (env.NODE_ENV === "production") {
    // assertProductionConfig refuses to boot without it; this guards direct callers.
    throw new Error("ENCRYPTION_KEY must be set in production");
  }
  // Dev/test: derive from the session secret so local data stays readable across restarts.
  return `${DEFAULT_DEV_ENCRYPTION_KEY}:${env.SESSION_SECRET?.trim() || DEFAULT_DEV_SESSION_SECRET}`;
}

/** 32-byte key: a 64-char hex or 44-char base64 value is used as-is, anything else is SHA-256 hashed. */
export function deriveKey(material: string): Buffer {
  if (/^[0-9a-f]{64}$/i.test(material)) return Buffer.from(material, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(material)) {
    const b = Buffer.from(material.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) return b;
  }
  return createHash("sha256").update(material, "utf8").digest();
}

let cached: { material: string; key: Buffer } | null = null;
function currentKey(): Buffer {
  const material = keyMaterial();
  if (!cached || cached.material !== material) cached = { material, key: deriveKey(material) };
  return cached.key;
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string {
  if (isEncrypted(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", currentKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`;
}

export function decryptSecret(stored: string): string {
  if (!isEncrypted(stored)) return stored;
  const [ivB64, tagB64, ctB64] = stored.slice(PREFIX.length).split(":");
  if (!ivB64 || !tagB64 || ctB64 === undefined) throw new Error("Malformed encrypted secret");
  const decipher = createDecipheriv("aes-256-gcm", currentKey(), Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
}

export function encryptStringMap(map: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map ?? {})) out[k] = encryptSecret(String(v));
  return out;
}

/** Decrypts every value; a value that fails to decrypt (wrong key) comes back empty, never as ciphertext. */
export function decryptStringMap(map: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    try {
      out[k] = decryptSecret(String(v));
    } catch {
      out[k] = "";
    }
  }
  return out;
}
