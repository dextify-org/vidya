import fs from "fs";
import os from "os";
import path from "path";
import { after } from "node:test";

// Points the backend at a throwaway data folder. Backend modules read the path
// when they load, so they must be imported dynamically after this call.
const useTemporaryData = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vidya-test-"));
  process.env.VIDYA_DATA_PATH = root;

  after(async () => {
    const { default: sequelize } = await import("../config/database.js");
    await sequelize.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  return root;
};

const loadModels = async () => {
  const { default: sequelize } = await import("../config/database.js");
  const models = await import("../models/index.js");
  await sequelize.sync();
  return models;
};

// The real routers and auth middleware, without the listening server.
const createTestApp = async () => {
  const { default: express } = await import("express");
  const { default: jwt } = await import("jsonwebtoken");
  const { jwtSecret } = await import("../config/secrets.js");
  const { populateUser } = await import("../middleware/owner.js");

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.isAuthenticated = () => false;
    next();
  });
  app.use(populateUser);
  app.use("/api/auth", (await import("../routes/auth.js")).default);
  app.use("/api/user", (await import("../routes/user.js")).default);
  app.use("/api/course", (await import("../routes/course.js")).default);

  const tokenFor = (user) => `Bearer ${jwt.sign({ id: user.id }, jwtSecret)}`;
  return { app, tokenFor };
};

export { useTemporaryData, loadModels, createTestApp };
