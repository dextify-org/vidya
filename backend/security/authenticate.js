import { User } from "../models/index.js";
import { verifyPassword, DUMMY_PASSWORD_RECORD } from "./password.js";

// Returns the user when the credentials are valid, otherwise null. Legacy
// password hashes are upgraded on the first successful login.
const authenticateUser = async (username, password) => {
  const user = await User.findOne({ where: { username } });
  const { valid, needsMigration } = await verifyPassword(
    password,
    user ? user.password : DUMMY_PASSWORD_RECORD,
    user?.salt,
  );

  if (!user || !valid) return null;

  if (needsMigration) {
    try {
      await user.update({ password });
    } catch (error) {
      console.error("Failed to migrate password hash:", error);
    }
  }

  return user;
};

export { authenticateUser };
