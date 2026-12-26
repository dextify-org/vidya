import assert from "node:assert/strict";
import crypto from "crypto";
import { before, mock, test } from "node:test";
import request from "supertest";
import { createTestApp, loadModels, useTemporaryData } from "./helpers.js";

useTemporaryData();

const PASSWORD = "correct horse battery";
const RECORD_PATTERN =
  /^pbkdf2-sha512\$1\$210000\$[a-f0-9]{32}\$[a-f0-9]{128}$/;

let User, sequelize, passwords, authenticateUser, toSafeUser, app, tokenFor;

before(async () => {
  ({ default: sequelize } = await import("../config/database.js"));
  ({ User } = await loadModels());
  passwords = await import("../security/password.js");
  ({ authenticateUser } = await import("../security/authenticate.js"));
  ({ toSafeUser } = await import("../security/user.js"));
  ({ app, tokenFor } = await createTestApp());
});

const legacyHashes = {
  "PBKDF2 with 1,000 iterations": (salt) =>
    crypto.pbkdf2Sync(PASSWORD, salt, 1000, 64, "sha512").toString("hex"),
  "SHA-256": () => crypto.createHash("sha256").update(PASSWORD).digest("hex"),
  MD5: () => crypto.createHash("md5").update(PASSWORD).digest("hex"),
};

const createLegacyUser = async (username, hash, salt) => {
  const user = await User.create({ username, password: PASSWORD });
  await sequelize.query(
    "UPDATE Users SET password = ?, salt = ? WHERE id = ?",
    { replacements: [hash, salt, user.id] },
  );
  return user;
};

test("hashes passwords with a random salt in the documented format", async () => {
  const first = passwords.createPasswordRecord(PASSWORD);
  const second = passwords.createPasswordRecord(PASSWORD);

  assert.match(first.password, RECORD_PATTERN);
  assert.notEqual(first.password, second.password);
  assert.deepEqual(await passwords.verifyPassword(PASSWORD, first.password), {
    valid: true,
    needsMigration: false,
  });
  assert.equal(
    (await passwords.verifyPassword("wrong", first.password)).valid,
    false,
  );
});

test("compares hashes in constant time", async () => {
  const { password } = passwords.createPasswordRecord(PASSWORD);
  const compare = mock.method(crypto, "timingSafeEqual");

  await passwords.verifyPassword(PASSWORD, password);
  await passwords.verifyPassword("wrong", password);

  assert.equal(compare.mock.callCount(), 2);
  compare.mock.restore();
});

test("does the same hashing work for unknown usernames", async () => {
  const derive = await passwords.verifyPassword(
    PASSWORD,
    passwords.DUMMY_PASSWORD_RECORD,
  );
  assert.equal(derive.valid, false);
  assert.match(passwords.DUMMY_PASSWORD_RECORD, RECORD_PATTERN);
  assert.equal(await authenticateUser("nobody", PASSWORD), null);
});

test("rejects malformed input and stored values", async () => {
  const { password } = passwords.createPasswordRecord(PASSWORD);
  const cases = [
    [undefined, password],
    [{ length: 8 }, password],
    [PASSWORD, null],
    [PASSWORD, ""],
    [PASSWORD, "not-a-hash"],
    [PASSWORD, "pbkdf2-sha512$1$210000$salt"],
    [PASSWORD, password.replace("$210000$", "$1$")],
  ];
  for (const [input, stored] of cases) {
    assert.equal(
      (await passwords.verifyPassword(input, stored, "")).valid,
      false,
    );
  }
});

for (const [name, createHash] of Object.entries(legacyHashes)) {
  test(`migrates ${name} hashes on successful login only`, async () => {
    const username = `legacy-${name}`;
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = createHash(salt);
    const user = await createLegacyUser(username, hash, salt);

    assert.equal(await authenticateUser(username, "wrong"), null);
    await user.reload();
    assert.equal(user.password, hash);

    assert.equal((await authenticateUser(username, PASSWORD)).id, user.id);
    await user.reload();
    assert.match(user.password, RECORD_PATTERN);
    assert.equal((await authenticateUser(username, PASSWORD)).id, user.id);
    assert.equal(await authenticateUser(username, "wrong"), null);
  });
}

test("password change requires the current password", async () => {
  const user = await User.create({ username: "changer", password: PASSWORD });
  const change = (body) =>
    request(app)
      .post("/api/auth/password-change")
      .set("Authorization", tokenFor(user))
      .send(body);

  const newPassword = "a brand new password";
  assert.equal((await change({ newPassword })).status, 400);
  assert.equal(
    (await change({ currentPassword: "wrong", newPassword })).status,
    400,
  );
  assert.equal(
    (await change({ currentPassword: PASSWORD, newPassword: "short" })).status,
    400,
  );
  assert.ok(await authenticateUser("changer", PASSWORD));

  assert.equal(
    (await change({ currentPassword: PASSWORD, newPassword })).status,
    201,
  );
  assert.equal(await authenticateUser("changer", PASSWORD), null);
  assert.ok(await authenticateUser("changer", newPassword));
});

test("user responses contain safe fields only", async () => {
  const user = await User.create({ username: "safe", password: PASSWORD });
  const allowed = ["id", "username", "role", "featuredCourse", "deflang"];

  const { body } = await request(app)
    .get("/api/auth/user")
    .set("Authorization", tokenFor(user));
  assert.equal(body.username, "safe");
  for (const value of [body, toSafeUser(user)]) {
    assert.deepEqual(
      Object.keys(value).filter((key) => !allowed.includes(key)),
      [],
    );
  }
  assert.equal(toSafeUser(null), null);
});
