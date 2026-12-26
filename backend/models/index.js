import User from "./User.js";
import Server from "./Server.js";
import Course from "./Course.js";
import Section from "./Section.js";
import Lecture from "./Lecture.js";
import LectureProgress from "./LectureProgress.js";
import CourseFolder from "./CourseFolder.js";
import Category from "./Category.js";
import DailyWatch from "./DailyWatch.js";
import Instructor from "./Instructor.js";
import PathFile from "./PathFile.js";
import TagsAndBookmark from "./TagsAndBookmark.js";
import CourseProgress from "./CourseProgress.js";
import sequelize from "../config/database.js";

CourseFolder.hasMany(Course, { foreignKey: "CourseFolderId", as: "courses" });
Course.belongsTo(CourseFolder, {
  foreignKey: "CourseFolderId",
  as: "coursefolder",
});
Course.hasMany(Section, {
  foreignKey: "CourseId",
  as: "sections",
  onDelete: "CASCADE",
  hooks: true,
});
Section.belongsTo(Course, { foreignKey: "CourseId", as: "course" });
Section.hasMany(Lecture, {
  foreignKey: "SectionId",
  as: "lectures",
  onDelete: "CASCADE",
  hooks: true,
});
Lecture.belongsTo(Section, { foreignKey: "SectionId", as: "section" });
Category.hasMany(Course, { foreignKey: "CategoryId", as: "courses" });
Course.belongsTo(Category, { foreignKey: "CategoryId", as: "category" });
const CourseIntructor = sequelize.define("CourseInstructor", {});
Instructor.belongsToMany(Course, {
  through: "CourseInstructor",
  as: "courses",
});
Course.belongsToMany(Instructor, {
  through: "CourseInstructor",
  as: "instructors",
});

User.hasMany(TagsAndBookmark, {
  foreignKey: "UserId",
  as: "tagsandbookmarks",
  onDelete: "CASCADE",
  hooks: true,
});
TagsAndBookmark.belongsTo(User, { foreignKey: "UserId", as: "user" });
Lecture.hasMany(LectureProgress, {
  foreignKey: "LectureId",
  as: "lectureprogresses",
  onDelete: "CASCADE",
  hooks: true,
});
LectureProgress.belongsTo(Lecture, { foreignKey: "LectureId", as: "lecture" });
User.hasMany(LectureProgress, {
  foreignKey: "UserId",
  as: "lectureprogresses",
  onDelete: "CASCADE",
  hooks: true,
});
LectureProgress.belongsTo(User, { foreignKey: "UserId", as: "user" });
Course.hasMany(LectureProgress, {
  foreignKey: "CourseId",
  as: "lectureprogresses",
});
LectureProgress.belongsTo(Course, { foreignKey: "CourseId", as: "course" });

User.hasMany(DailyWatch, {
  foreignKey: "UserId",
  as: "dailywatches",
  onDelete: "CASCADE",
  hooks: true,
});
DailyWatch.belongsTo(User, { foreignKey: "UserId", as: "user" });

User.hasMany(CourseProgress, {
  foreignKey: "UserId",
  as: "courseprogresses",
  onDelete: "CASCADE",
  hooks: true,
});
CourseProgress.belongsTo(User, { foreignKey: "UserId", as: "user" });

Course.hasMany(CourseProgress, {
  foreignKey: "CourseId",
  as: "courseprogresses",
  onDelete: "CASCADE",
  hooks: true,
});
CourseProgress.belongsTo(Course, { foreignKey: "CourseId", as: "course" });

Lecture.hasMany(CourseProgress, {
  foreignKey: "LectureId",
  as: "courseprogresses",
});
CourseProgress.belongsTo(Lecture, { foreignKey: "LectureId", as: "lecture" });

const transformWatchtimeData = (data, maxCategories = 5) => {
  const result = {
    totalWatchtime: 0,
    categoryWatchtime: [],
  };

  const categoryMap = new Map();
  let othersWatchtime = 0;

  data.forEach((entry) => {
    result.totalWatchtime += entry.totalWatchTime;

    const categoryName =
      entry.course.CategoryId && entry.course.category
        ? entry.course.category.category
        : null;

    if (categoryName === null) {
      othersWatchtime += entry.totalWatchTime;
    } else {
      if (categoryMap.has(categoryName)) {
        categoryMap.set(
          categoryName,
          categoryMap.get(categoryName) + entry.totalWatchTime
        );
      } else {
        categoryMap.set(categoryName, entry.totalWatchTime);
      }
    }
  });

  const sortedCategories = Array.from(categoryMap).sort((a, b) => b[1] - a[1]);

  const topCategories = sortedCategories.slice(0, maxCategories);

  if (sortedCategories.length > maxCategories) {
    for (let i = maxCategories; i < sortedCategories.length; i++) {
      othersWatchtime += sortedCategories[i][1];
    }
  }

  result.categoryWatchtime = topCategories.map(([category, watchtime]) => ({
    category,
    watchtime,
  }));

  if (othersWatchtime > 0) {
    result.categoryWatchtime.push({
      category: "Others",
      watchtime: othersWatchtime,
    });
  }

  return result;
};
// Sequelize's findOrCreate opens a transaction on a second connection, which
// makes concurrent progress updates fail with SQLITE_BUSY. The updates of a user
// run one after another instead, which also rules out duplicate rows.
const pendingUpdates = new Map();
const inUserQueue = (userId, update) => {
  const previous = pendingUpdates.get(userId) || Promise.resolve();
  const current = previous.catch(() => {}).then(update);
  pendingUpdates.set(userId, current);

  const cleanUp = () => {
    if (pendingUpdates.get(userId) === current) pendingUpdates.delete(userId);
  };
  current.then(cleanUp, cleanUp);
  return current;
};
const findOrCreateRow = async (model, where, defaults = {}) =>
  (await model.findOne({ where })) ||
  (await model.create({ ...where, ...defaults }));

const TrackingSystem = {
  updateWatchTime(userId, seconds, lectureId, progress, courseId) {
    return inUserQueue(userId, async () => {
      const today = new Date().toISOString().split("T")[0];

      const dailyWatch = await findOrCreateRow(
        DailyWatch,
        { date: today, UserId: userId },
        { watchTimeSeconds: 0 },
      );
      await dailyWatch.increment("watchTimeSeconds", { by: seconds });

      const lectureProgress = await findOrCreateRow(
        LectureProgress,
        { LectureId: lectureId, UserId: userId, CourseId: courseId },
        { watchTime: 0 },
      );
      await lectureProgress.update({
        progress,
        watchTime: lectureProgress.watchTime + seconds,
      });

      const courseProgress = await findOrCreateRow(CourseProgress, {
        CourseId: courseId,
        UserId: userId,
      });
      await courseProgress.update({ LectureId: lectureId, hasCompleted: false });
    });
  },
  setLectureComplete(userId, lectureId, courseId, hasCompleted) {
    return inUserQueue(userId, async () => {
      const lectureProgress = await findOrCreateRow(LectureProgress, {
        LectureId: lectureId,
        UserId: userId,
        CourseId: courseId,
      });
      await lectureProgress.update({ hasCompleted, progress: 0 });
    });
  },
  toggleLectureComplete(userId, lectureId, courseId) {
    return this.setLectureComplete(userId, lectureId, courseId, true);
  },
  toggleLectureNotComplete(userId, lectureId, courseId) {
    return this.setLectureComplete(userId, lectureId, courseId, false);
  },
  updateCourseProgress(UserId, CourseId, progress, hasCompleted) {
    return inUserQueue(UserId, async () => {
      const courseProgress = await findOrCreateRow(CourseProgress, {
        UserId,
        CourseId,
      });
      await courseProgress.update({ hasCompleted, progress });
    });
  },
  async getWatchStreak(userId) {
    const today = new Date().toISOString().split("T")[0];

    const stats = await DailyWatch.findAll({
      where: {
        UserId: userId,
        date: {
          [Op.gte]: sequelize.literal("date('now', '-30 days')"),
        },
      },
      order: [["date", "DESC"]],
    });

    let streak = 0;
    let currentDate = new Date(today);

    for (const stat of stats) {
      const statDate = new Date(stat.date);
      const diffDays = Math.floor(
        (currentDate - statDate) / (1000 * 60 * 60 * 24)
      );

      if (diffDays <= 1) {
        streak++;
        currentDate = statDate;
      } else {
        break;
      }
    }

    return streak;
  },

  async getCategoryWatchTime(userId) {
    const categoryWatchTime = await LectureProgress.findAll({
      attributes: [
        [sequelize.fn("SUM", sequelize.col("watchTime")), "totalWatchTime"],
      ],
      include: [
        {
          model: Course,
          as: "course",
          attributes: ["CategoryId"],
          include: [
            {
              model: Category,
              as: "category",
              attributes: ["category"],
            },
          ],
        },
      ],
      where: {
        UserId: userId,
      },
      group: ["course.CategoryId", "course.category.id"],
      raw: true,
      nest: true,
    });

    return transformWatchtimeData(categoryWatchTime);
  },
};

export {
  User,
  Server,
  Course,
  Section,
  Lecture,
  CourseFolder,
  LectureProgress,
  Category,
  Instructor,
  DailyWatch,
  PathFile,
  TagsAndBookmark,
  CourseProgress,
  TrackingSystem,
};
