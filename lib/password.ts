import { randomBytes, scrypt, timingSafeEqual } from "crypto"
import { promisify } from "util"

const scryptAsync = promisify(scrypt)

const SCRYPT_PREFIX = "$scrypt$"
const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LEN = 64
const SALT_LEN = 16

/**
 * Checks whether a stored password string is already hashed with scrypt.
 */
export function isHashedPassword(stored: string): boolean {
  return stored.startsWith(SCRYPT_PREFIX)
}

/**
 * Hashes a plaintext password using Node.js crypto.scrypt with a random 16-byte salt.
 * Format: $scrypt$N=16384,r=8,p=1$<salt_base64url>$<hash_base64url>
 */
export async function hashPassword(plain: string): Promise<string> {
  if (!plain || typeof plain !== "string") {
    throw new Error("Password must be a non-empty string")
  }
  const salt = randomBytes(SALT_LEN)
  const derived = (await scryptAsync(plain, salt, KEY_LEN)) as Buffer
  return `${SCRYPT_PREFIX}N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`
}

export interface VerifyPasswordResult {
  valid: boolean
  needsRehash: boolean
}

/**
 * Verifies a plaintext password against a stored password (scrypt hash or legacy plaintext).
 * Returns `needsRehash: true` when a legacy plaintext password matches, so callers can
 * transparently upgrade it to a scrypt hash.
 */
export async function verifyPassword(
  plain: string,
  stored: string | null | undefined
): Promise<VerifyPasswordResult> {
  if (!plain || !stored || typeof plain !== "string" || typeof stored !== "string") {
    return { valid: false, needsRehash: false }
  }

  if (isHashedPassword(stored)) {
    const parts = stored.split("$")
    // Expected: ["", "scrypt", "N=16384,r=8,p=1", "<salt>", "<hash>"]
    if (parts.length !== 5) {
      return { valid: false, needsRehash: false }
    }
    const saltB64 = parts[3]
    const hashB64 = parts[4]
    if (!saltB64 || !hashB64) {
      return { valid: false, needsRehash: false }
    }

    try {
      const salt = Buffer.from(saltB64, "base64url")
      const expectedHash = Buffer.from(hashB64, "base64url")
      const derived = (await scryptAsync(plain, salt, expectedHash.length)) as Buffer
      if (derived.length !== expectedHash.length) {
        return { valid: false, needsRehash: false }
      }
      const valid = timingSafeEqual(derived, expectedHash)
      return { valid, needsRehash: false }
    } catch {
      return { valid: false, needsRehash: false }
    }
  }

  // Legacy plaintext comparison using constant-time equality where lengths match
  const plainBuf = Buffer.from(plain, "utf8")
  const storedBuf = Buffer.from(stored, "utf8")
  if (plainBuf.length !== storedBuf.length) {
    return { valid: false, needsRehash: false }
  }
  const valid = timingSafeEqual(plainBuf, storedBuf)
  return { valid, needsRehash: valid }
}
