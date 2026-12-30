import type { AppEnv } from "./env";

type EncryptionEnv = Pick<AppEnv, "NEON_AUTH_COOKIE_SECRET" | "TOKEN_ENCRYPTION_KEY">;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveScopedAesKey(secret: string, scope: string): Promise<CryptoKey> {
  const cacheKey = `${scope}::${secret}`;
  let cached = keyCache.get(cacheKey);
  if (!cached) {
    if (keyCache.size >= 32) keyCache.clear();
    cached = (async () => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`simple-crm:${scope}:v1:${secret}`),
      );
      return crypto.subtle.importKey(
        "raw",
        digest,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    })();
    keyCache.set(cacheKey, cached);
  }
  return cached;
}

export function hasDedicatedEncryptionKey(
  env: Pick<AppEnv, "TOKEN_ENCRYPTION_KEY">,
): boolean {
  return Boolean(env.TOKEN_ENCRYPTION_KEY && env.TOKEN_ENCRYPTION_KEY.trim().length >= 32);
}

export function resolveEncryptionSecrets(env: EncryptionEnv): {
  primary: string;
  fallback: string | null;
} {
  const dedicated = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (dedicated && dedicated.length >= 32) {
    return {
      primary: dedicated,
      fallback: dedicated !== env.NEON_AUTH_COOKIE_SECRET ? env.NEON_AUTH_COOKIE_SECRET : null,
    };
  }
  return { primary: env.NEON_AUTH_COOKIE_SECRET, fallback: null };
}

/**
 * Encrypt a plaintext secret using AES-256-GCM with a domain-separated key.
 * Format: `v1.<base64-iv>.<base64-ciphertext-with-tag>`
 */
export async function encryptScopedSecret(
  plaintext: string,
  secret: string,
  scope: string,
): Promise<string> {
  const key = await deriveScopedAesKey(secret, scope);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(encrypted))}`;
}

export async function decryptScopedSecret(
  encoded: string,
  secret: string,
  scope: string,
): Promise<string | null> {
  const parts = encoded.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const key = await deriveScopedAesKey(secret, scope);
    const iv = base64ToBytes(parts[1]!);
    const ciphertext = base64ToBytes(parts[2]!);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ciphertext as BufferSource,
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}

export async function encryptAppSecret(
  plaintext: string,
  env: EncryptionEnv,
  scope: string,
): Promise<string> {
  const { primary } = resolveEncryptionSecrets(env);
  return encryptScopedSecret(plaintext, primary, scope);
}

/**
 * Decrypt a secret using TOKEN_ENCRYPTION_KEY when set, transparently falling back
 * to NEON_AUTH_COOKIE_SECRET so rotating or introducing a dedicated key never breaks
 * existing encrypted records.
 */
export async function decryptAppSecret(
  encoded: string,
  env: EncryptionEnv,
  scope: string,
): Promise<string | null> {
  const { primary, fallback } = resolveEncryptionSecrets(env);
  const first = await decryptScopedSecret(encoded, primary, scope);
  if (first !== null) return first;
  if (fallback) {
    return decryptScopedSecret(encoded, fallback, scope);
  }
  return null;
}

export function extractSafeHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "calendar feed";
  }
}
