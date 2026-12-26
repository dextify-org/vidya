import express from "express";
import sequelize from "./config/database.js";
import cors from "cors";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import session from "express-session";
import sessionConnect from "connect-session-sequelize";
import {
  User,
  Server,
  CourseFolder,
  Course,
  Section,
  Lecture,
} from "./models/index.js";
import authRoutes from "./routes/auth.js";
import adminRoutes from "./routes/admin.js";
import driveRoutes from "./routes/drive.js";
import homeRoutes from "./routes/home.js";
import courseRoutes from "./routes/course.js";
import categoryRoutes from "./routes/category.js";
import instructorRoutes from "./routes/instructor.js";
import dashboardRoutes from "./routes/dashboard.js";
import userRoutes from "./routes/user.js";
import searchRoutes from "./routes/search.js";
import { populateUser } from "./middleware/owner.js";
import { authenticateUser } from "./security/authenticate.js";
import { promises as fsp } from "fs";
import path from "path";
import { ASSETS_PATH, WEB_PATH, PORT } from "./config/path.js";
import { expressSecret } from "./config/secrets.js";
import { warmUpVideoEncoder } from "./utils/transcode.js";
import { initHlsSessions, shutdownHlsSessions } from "./utils/hlsSession.js";
import { scanManager } from "./utils/scanManager.js";
import { DataTypes } from "sequelize";
const SequelizeStore = sessionConnect(session.Store);
const app = express();

const ensureUserPreferences = async () => {
  const queryInterface = sequelize.getQueryInterface();

  try {
    const tables = await queryInterface.showAllTables();
    const usersTable = tables.find(
      (table) => String(table?.tableName || table).toLowerCase() === "users",
    );

    if (!usersTable) return;

    const description = await queryInterface.describeTable(usersTable);
    if (!description.defvideo) {
      await queryInterface.addColumn(usersTable, "defvideo", {
        type: DataTypes.STRING,
      });
      console.log("Added Users.defvideo column");
    }
  } catch (error) {
    console.error("Failed to migrate user preferences:", error);
  }
};

const ensureServerScanColumns = async () => {
  const queryInterface = sequelize.getQueryInterface();

  try {
    const tables = await queryInterface.showAllTables();
    const serversTable = tables.find(
      (table) => String(table?.tableName || table).toLowerCase() === "servers",
    );

    if (!serversTable) return;

    const description = await queryInterface.describeTable(serversTable);

    if (!description.scanTrigger) {
      await queryInterface.addColumn(serversTable, "scanTrigger", {
        type: DataTypes.STRING,
        defaultValue: "disabled",
      });
      console.log("Added Servers.scanTrigger column");
    }

    if (!description.scanIntervalValue) {
      await queryInterface.addColumn(serversTable, "scanIntervalValue", {
        type: DataTypes.INTEGER,
        defaultValue: 0,
      });
      console.log("Added Servers.scanIntervalValue column");
    }

    if (!description.scanIntervalUnit) {
      await queryInterface.addColumn(serversTable, "scanIntervalUnit", {
        type: DataTypes.STRING,
        defaultValue: "hours",
      });
      console.log("Added Servers.scanIntervalUnit column");
    }

    if (!description.scanTime) {
      await queryInterface.addColumn(serversTable, "scanTime", {
        type: DataTypes.STRING,
        defaultValue: "02:00",
      });
      console.log("Added Servers.scanTime column");
    }

    if (!description.scanDays) {
      await queryInterface.addColumn(serversTable, "scanDays", {
        type: DataTypes.JSON,
        allowNull: true,
      });
      console.log("Added Servers.scanDays column");
    }

    if (!description.lastScanAt) {
      await queryInterface.addColumn(serversTable, "lastScanAt", {
        type: DataTypes.DATE,
        allowNull: true,
      });
      console.log("Added Servers.lastScanAt column");
    }
  } catch (error) {
    console.error("Failed to migrate server scan settings:", error);
  }
};

const ensureSourceIdColumns = async () => {
  const queryInterface = sequelize.getQueryInterface();

  for (const model of [CourseFolder, Course, Section, Lecture]) {
    const table = model.getTableName();
    const description = await queryInterface.describeTable(table);
    if (!description.sourceId) {
      await queryInterface.addColumn(table, "sourceId", {
        type: DataTypes.STRING,
      });
      console.log(`Added ${table}.sourceId column`);
    }
  }
};

// Bookmarks used to be unique per lecture instead of per user and lecture.
// Creating the new index is left to sequelize.sync().
const dropSharedBookmarkIndex = async () => {
  await sequelize.query(
    "DROP INDEX IF EXISTS `tags_and_bookmarks_lecture_id_type`",
  );
};

const syncdb = async () => {
  await sequelize.sync({ logging: false });
  console.log("Database & tables created!");
  await ensureUserPreferences();
  await ensureServerScanColumns();
  await ensureSourceIdColumns();
  await dropSharedBookmarkIndex();
  const [server] = await Server.findOrCreate({
    where: { name: "VIDYA" },
    defaults: { name: "VIDYA" },
  });

  scanManager.setSchedule({
    trigger: server.scanTrigger || "disabled",
    intervalValue: server.scanIntervalValue || 6,
    intervalUnit: server.scanIntervalUnit || "hours",
    time: server.scanTime || "02:00",
    days:
      Array.isArray(server.scanDays) && server.scanDays.length
        ? server.scanDays
        : [0],
  });
};

passport.use(
  new LocalStrategy(async (username, password, done) => {
    try {
      const user = await authenticateUser(username, password);
      if (!user) {
        return done(null, false, { message: "Invalid credentials" });
      }
      return done(null, user);
    } catch (error) {
      return done(error);
    }
  }),
);

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findByPk(id);
    done(null, user);
  } catch (error) {
    console.error(error);
    const serverError = new Error("Internal server error");
    serverError.status = 500;
    done(serverError);
  }
});

app.use(
  cors({
    origin: function (origin, callback) {
      callback(null, origin);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  }),
);

app.use(express.json());
app.use(
  "/assets",
  express.static(ASSETS_PATH, {
    maxAge: "1y",
  }),
);
app.use(express.static(WEB_PATH));

app.use(
  session({
    secret: expressSecret,
    store: new SequelizeStore({ db: sequelize }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      maxAge: 24 * 60 * 60 * 1000,
    },
  }),
);

app.use(passport.initialize());
app.use(passport.session());
app.use(populateUser);
app.use("/api/auth", authRoutes);
app.use("/api/user", userRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/drive", driveRoutes);
app.use("/api/home", homeRoutes);
app.use("/api/course", courseRoutes);
app.use("/api/category", categoryRoutes);
app.use("/api/instructor", instructorRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/search", searchRoutes);

app.get("/isFirstStartUp", async (req, res) => {
  const server = await Server.findAll();
  res.status(200).json(server[0].isFirstStartUp);
});
app.get("*", (req, res) => {
  res.sendFile(path.join(WEB_PATH, "index.html"));
});
try {
  await initHlsSessions();
} catch (error) {
  console.error("[hls] failed to initialise session storage:", error);
}

const shutdown = async (signal) => {
  console.log(`Received ${signal}, shutting down...`);
  try {
    await shutdownHlsSessions();
  } catch (error) {
    console.error("[hls] shutdown error:", error);
  }
  process.exit(0);
};

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

// Requests must not arrive before the tables exist and are migrated.
await syncdb();

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  warmUpVideoEncoder();
});
