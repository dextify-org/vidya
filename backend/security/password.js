import crypto from "crypto";
import { promisify } from "util";

const pbkdf2 = promisify(crypto.pbkdf2);

const SCHEME = "pbkdf2-sha512";
const VERSION = "1";
const ITERATIONS = 210000;
const LEGACY_ITERATIONS = 1000;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const DIGEST = "sha512";

const formatRecord = (salt, hash) =>
  [SCHEME, VERSION, ITERATIONS, salt, hash].join("$");

const safeEqualHex = (actual, expectedHex) => {
  const expected = Buffer.from(expectedHex, "hex");
  return (
    actual.length === expected.length &&
    crypto.timingSafeEqual(actual, expected)
  );
};

const digestOf = (algorithm, value) =>
  crypto.createHash(algorithm).update(value).digest();

// Synchronous because it backs the Sequelize password setter.
const createPasswordRecord = (password) => {
  const salt = crypto.randomBytes(SALT_BYTES).toString("hex");
  const hash = crypto
    .pbkdf2Sync(password, salt, ITERATIONS, KEY_BYTES, DIGEST)
    .toString("hex");

  return { password: formatRecord(salt, hash), salt };
};

const verifyLegacyPassword = async (password, storedHash, salt) => {
  if (!/^[a-f0-9]+$/i.test(storedHash)) return false;

  switch (storedHash.length) {
    case 32:
      return safeEqualHex(digestOf("md5", password), storedHash);
    case 64:
      return safeEqualHex(digestOf("sha256", password), storedHash);
    case KEY_BYTES * 2:
      if (!salt) return false;
      return safeEqualHex(
        await pbkdf2(password, salt, LEGACY_ITERATIONS, KEY_BYTES, DIGEST),
        storedHash,
      );
    default:
      return false;
  }
};

const verifyPassword = async (password, storedHash, salt) => {
  if (typeof password !== "string" || typeof storedHash !== "string") {
    return { valid: false, needsMigration: false };
  }

  if (!storedHash.startsWith(`${SCHEME}$`)) {
    const valid = await verifyLegacyPassword(password, storedHash, salt);
    return { valid, needsMigration: valid };
  }

  const [, version, iterations, recordSalt, hash] = storedHash.split("$");
  if (version !== VERSION || Number(iterations) !== ITERATIONS || !hash) {
    return { valid: false, needsMigration: false };
  }

  const derived = await pbkdf2(
    password,
    recordSalt,
    ITERATIONS,
    KEY_BYTES,
    DIGEST,
  );
  return { valid: safeEqualHex(derived, hash), needsMigration: false };
};

// Verified against when the username is unknown, so both paths cost the same.
const DUMMY_PASSWORD_RECORD = formatRecord(
  crypto.randomBytes(SALT_BYTES).toString("hex"),
  crypto.randomBytes(KEY_BYTES).toString("hex"),
);

export { createPasswordRecord, verifyPassword, DUMMY_PASSWORD_RECORD };
