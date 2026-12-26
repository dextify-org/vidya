import path from "path";
import os from "os";
import fs, { promises as fsp } from "fs";
import { execFile } from "child_process";
import {
  Server,
  User,
  CourseFolder,
  Lecture,
  Section,
  Course,
  PathFile,
  TagsAndBookmark,
} from "../models/index.js";
import { ffprobePath } from "../utils/transcode.js";
import { toSafeUser } from "../security/user.js";
import {
  getSourceId,
  matchSources,
  hasMostNames,
} from "../utils/sourceMatch.js";
const isWindows = os.platform() === "win32";
const durationCache = {
  cache: new Map(),
  async initialize() {
    this.cache = new Map();
  },
  get(filePath) {
    if (!this.cache.has(filePath) || !fs.existsSync(filePath)) {
      return null;
    }

    const stats = fs.statSync(filePath);
    const cached = this.cache.get(filePath);

    if (cached.size === stats.size && cached.mtime === stats.mtime.getTime()) {
      return cached.duration;
    }

    return null;
  },
  set(filePath, duration) {
    if (!fs.existsSync(filePath)) return;

    const stats = fs.statSync(filePath);
    this.cache.set(filePath, {
      size: stats.size,
      mtime: stats.mtime.getTime(),
      duration,
    });
  },
  async save() {},
};

const normalizePath = (inputPath) => {
  if (!inputPath) return isWindows ? "C:\\" : "/";
  if (isWindows) {
    if (inputPath.match(/^[A-Za-z]:$/)) {
      return `${inputPath}\\`;
    }
    const normalized = path.normalize(inputPath);
    return normalized.endsWith("\\") ? normalized : `${normalized}\\`;
  }
  return path.normalize(inputPath);
};

const VIDEO_EXT = new Set([".mp4", ".mkv", ".avi", ".mov"]);
const CONTENT_EXT = new Set([".html", ".txt", ".pdf", ".zip", ".md"]);
const SUB_EXT = new Set([".vtt", ".srt"]);

const naturalSort = (files) => {
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  return files.sort((a, b) => collator.compare(a, b));
};

const cleanNameCourse = (filename) => {
  return filename
    .replace(/^\d+[\d.-]*\s*[-.]?\s*/, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/^[^-]+-\s*/, "")
    .replace(/\.[^.]+$/, "")
    .replace(/\s*\[[^\]]+\]\s*$/, "")
    .trim();
};

const cleanName = (filename) => {
  return filename
    .replace(/^\d+[\d.-]*\s*[-.]?\s*/, "")
    .replace(/\.[^.]+$/, "")
    .trim();
};

const parseBaseNumber = (filename) => {
  const match = filename.match(/^(\d+)/);
  return match ? parseInt(match[1], 10) : null;
};

const groupFiles = (files) => {
  const groups = new Map();
  files.forEach((file) => {
    const base = parseBaseNumber(file);
    if (base === null) return;
    if (!groups.has(base)) {
      groups.set(base, {
        main: null,
        contents: [],
        subtitles: [],
      });
    }
    const ext = path.extname(file).toLowerCase();
    const group = groups.get(base);
    if (VIDEO_EXT.has(ext)) {
      // An attachment that sorts before the video is not the lecture itself.
      if (
        group.main &&
        !VIDEO_EXT.has(path.extname(group.main).toLowerCase())
      ) {
        group.contents.unshift(group.main);
      }
      group.main = file;
    } else if (SUB_EXT.has(ext)) {
      group.subtitles.push(file);
    } else if (CONTENT_EXT.has(ext) && !group.main) {
      group.main = group.main || file;
    } else if (CONTENT_EXT.has(ext)) {
      group.contents.push(file);
    }
  });
  return groups;
};

const listDirectories = (directory) =>
  naturalSort(
    fs
      .readdirSync(directory)
      .filter((f) => fs.statSync(path.join(directory, f)).isDirectory()),
  );

const listLectureGroups = (sectionPath) =>
  Array.from(groupFiles(naturalSort(fs.readdirSync(sectionPath)))).filter(
    ([, group]) => group.main,
  );

const toSourceEntry = (directory, name) => ({
  name,
  path: path.join(directory, name),
  sourceId: getSourceId(path.join(directory, name)),
});

const isSameName = (record, entry) => record.originalName === entry.name;

const matchSections = (sections, entries) =>
  matchSources(sections, entries, isSameName, [
    (section, entry) =>
      hasMostNames(
        section.lectures.map((lecture) => lecture.originalName),
        fs.readdirSync(entry.path),
      ),
  ]);

const matchLectures = (lectures, entries) => {
  const isSameType = (lecture, entry) =>
    path.extname(lecture.originalName).toLowerCase() ===
    path.extname(entry.name).toLowerCase();

  return matchSources(lectures, entries, isSameName, [
    (lecture, entry) =>
      isSameType(lecture, entry) &&
      lecture.cleanedName === cleanName(entry.name),
    (lecture, entry) =>
      isSameType(lecture, entry) &&
      lecture.order === parseBaseNumber(entry.name),
  ]);
};

// Keeps the PathFile id of an attachment stable when its file was renamed.
const resolvePathId = async (filePath, previousId) => {
  const pathFile =
    (previousId && (await PathFile.findByPk(previousId))) ||
    (await PathFile.create({ path: filePath }));

  if (pathFile.path !== filePath) await pathFile.update({ path: filePath });
  return pathFile.id;
};

// Maps each attachment file to the id it was stored under before the scan.
const matchAttachmentIds = (previousItems, files) => {
  const previous = (previousItems || []).filter((item) => item.pathId);
  const isSameType = (item, entry) =>
    item.type === path.extname(entry.name).replace(".", "");
  const matches = matchSources(
    previous,
    files.map((name) => ({ name })),
    isSameName,
    [
      (item, entry) =>
        isSameType(item, entry) && item.cleanedName === cleanName(entry.name),
      isSameType,
    ],
  );

  return new Map(
    Array.from(matches, ([item, entry]) => [entry.name, item.pathId]),
  );
};

const getVideoDurations = async (filePaths) => {
  const existingFiles = filePaths.filter((fp) => fs.existsSync(fp));

  const results = {};
  const filesToProcess = [];

  for (const filePath of existingFiles) {
    const cachedDuration = durationCache.get(filePath);
    if (cachedDuration !== null) {
      results[filePath] = cachedDuration;
    } else {
      filesToProcess.push(filePath);
    }
  }

  const concurrencyLimit = 10;

  for (let i = 0; i < filesToProcess.length; i += concurrencyLimit) {
    const chunk = filesToProcess.slice(i, i + concurrencyLimit);
    const promises = chunk.map((filePath) => {
      return new Promise((resolve) => {
        execFile(
          ffprobePath,
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            filePath,
          ],
          (error, stdout) => {
            if (error) {
              console.error(`Error getting duration for ${filePath}:`, error);
              results[filePath] = 0;
            } else {
              const duration = parseFloat(stdout.trim()) || 0;
              results[filePath] = duration;
              durationCache.set(filePath, duration);
            }
            resolve();
          },
        );
      });
    });

    await Promise.all(promises);
  }

  await durationCache.save();

  return results;
};

const updateSectionDuration = async (sectionId) => {
  const lectures = await Lecture.findAll({
    where: { SectionId: sectionId },
  });

  const totalDuration = lectures.reduce(
    (sum, lecture) => sum + (lecture.duration || 0),
    0,
  );

  await Section.update(
    { duration: totalDuration },
    { where: { id: sectionId } },
  );

  return totalDuration;
};

const updateCourseDuration = async (courseId) => {
  const sections = await Section.findAll({
    where: { CourseId: courseId },
  });

  const totalDuration = sections.reduce(
    (sum, section) => sum + (section.duration || 0),
    0,
  );

  await Course.update({ duration: totalDuration }, { where: { id: courseId } });

  return totalDuration;
};

const collectPathIdsForLecture = (lecture) => {
  const pathIds = new Set();

  if (lecture.content && Array.isArray(lecture.content)) {
    lecture.content.forEach((item) => {
      if (item.pathId) pathIds.add(item.pathId);
    });
  }

  if (lecture.subtitles && Array.isArray(lecture.subtitles)) {
    lecture.subtitles.forEach((item) => {
      if (item.pathId) pathIds.add(item.pathId);
    });
  }

  return Array.from(pathIds);
};

const collectPathIdsForSection = async (sectionId) => {
  const lectures = await Lecture.findAll({ where: { SectionId: sectionId } });

  const pathIds = new Set();
  lectures.forEach((lecture) => {
    collectPathIdsForLecture(lecture).forEach((id) => pathIds.add(id));
  });

  return Array.from(pathIds);
};

// Bookmarks and tags reference lectures by id without a foreign key.
const removeBookmarks = async (lectures = []) => {
  if (lectures.length === 0) return;
  await TagsAndBookmark.destroy({
    where: { lectureId: lectures.map((lecture) => lecture.id) },
  });
};

const syncCourseDirectory = async (coursedirectory, courseFolderId) => {
  await durationCache.initialize();

  const stalePathIds = new Set();
  const directory = normalizePath(coursedirectory);

  if (!fs.existsSync(directory)) {
    const course = await Course.findOne({ where: { directory } });
    if (course) {
      await deleteCourse(course.id);
      console.log(`Deleted course: ${course.cleanedName}`);
    }
    return null;
  }

  let course = await Course.findOne({ where: { directory } });
  if (!course) {
    course = await Course.create({
      originalName: path.basename(directory),
      cleanedName: cleanNameCourse(path.basename(directory)),
      directory,
      sourceId: getSourceId(directory),
      duration: 0,
      CourseFolderId: courseFolderId,
    });
    console.log("new course created");
  }

  const sectionEntries = listDirectories(directory).map((name) =>
    toSourceEntry(directory, name),
  );

  const existingSections = await Section.findAll({
    where: { CourseId: course.id },
    include: [{ model: Lecture, as: "lectures" }],
  });
  const matchedSections = matchSections(existingSections, sectionEntries);

  for (const section of existingSections) {
    if (matchedSections.has(section)) continue;

    const pathIds = await collectPathIdsForSection(section.id);
    await removeBookmarks(section.lectures);
    await section.destroy();
    console.log(`Deleted section: ${section.cleanedName}`);
    pathIds.forEach((id) => stalePathIds.add(id));
  }

  const sectionsByName = new Map(
    Array.from(matchedSections, ([section, entry]) => [entry.name, section]),
  );

  const activePathIds = new Set();
  const lectureRecords = [];

  for (const sectionEntry of sectionEntries) {
    const { name: sectionDir, path: sectionPath } = sectionEntry;
    const sectionAttributes = {
      originalName: sectionDir,
      cleanedName: cleanName(sectionDir),
      sourceId: sectionEntry.sourceId,
      order: parseBaseNumber(sectionDir) || 0,
    };
    let section = sectionsByName.get(sectionDir);

    if (section) {
      await section.update(sectionAttributes);
    } else {
      section = await Section.create({
        ...sectionAttributes,
        CourseId: course.id,
        duration: 0,
      });
    }

    const lectureGroups = listLectureGroups(sectionPath);
    const existingLectures = section.lectures || [];
    const matchedLectures = matchLectures(
      existingLectures,
      lectureGroups.map(([, group]) => toSourceEntry(sectionPath, group.main)),
    );

    for (const lecture of existingLectures) {
      if (matchedLectures.has(lecture)) continue;

      await removeBookmarks([lecture]);
      await lecture.destroy();
      console.log(`Deleted lecture: ${lecture.cleanedName}`);
      collectPathIdsForLecture(lecture).forEach((id) => stalePathIds.add(id));
    }

    const lecturesByName = new Map(
      Array.from(matchedLectures, ([lecture, entry]) => [entry.name, lecture]),
    );

    for (const [base, group] of lectureGroups) {
      if (
        group.subtitles.length > 0 &&
        !VIDEO_EXT.has(path.extname(group.main).toLowerCase())
      ) {
        continue;
      }

      const mainFile = group.main;
      const ext = path.extname(mainFile).toLowerCase();
      const isVideo = VIDEO_EXT.has(ext);
      const lectureType = isVideo
        ? "video"
        : path.extname(mainFile).replace(".", "");
      const filePath = path.join(sectionPath, mainFile);

      const lecture = lecturesByName.get(mainFile);
      const previousPathIds = lecture ? collectPathIdsForLecture(lecture) : [];
      const attributes = {
        originalName: mainFile,
        cleanedName: cleanName(mainFile),
        sourceId: getSourceId(filePath),
        order: base,
        type: lectureType,
        path: filePath,
      };

      const contentIds = matchAttachmentIds(lecture?.content, group.contents);
      const content = await Promise.all(
        group.contents.map(async (f) => ({
          type: path.extname(f).replace(".", ""),
          pathId: await resolvePathId(
            path.join(sectionPath, f),
            contentIds.get(f),
          ),
          originalName: f,
          cleanedName: cleanName(f),
        })),
      );

      const languageMap = {
        afrikaans: "af",
        albanian: "sq",
        amharic: "am",
        arabic: "ar",
        armenian: "hy",
        assamese: "as",
        azerbaijani: "az",
        bambara: "bm",
        basque: "eu",
        belarusian: "be",
        bengali: "bn",
        bosnian: "bs",
        bulgarian: "bg",
        burmese: "my",
        catalan: "ca",
        cebuano: "ceb",
        chichewa: "ny",
        chinese: "zh",
        corsican: "co",
        croatian: "hr",
        czech: "cs",
        danish: "da",
        dhivehi: "dv",
        dutch: "nl",
        english: "en",
        esperanto: "eo",
        estonian: "et",
        ewe: "ee",
        filipino: "fil",
        finnish: "fi",
        french: "fr",
        frisian: "fy",
        galician: "gl",
        georgian: "ka",
        german: "de",
        greek: "el",
        gujarati: "gu",
        "haitian creole": "ht",
        hausa: "ha",
        hawaiian: "haw",
        hebrew: "he",
        hindi: "hi",
        hmong: "hmn",
        hungarian: "hu",
        icelandic: "is",
        igbo: "ig",
        indonesian: "id",
        irish: "ga",
        italian: "it",
        japanese: "ja",
        javanese: "jv",
        kannada: "kn",
        kazakh: "kk",
        khmer: "km",
        kinyarwanda: "rw",
        korean: "ko",
        krio: "kri",
        kurdish: "ku",
        kyrgyz: "ky",
        lao: "lo",
        latin: "la",
        latvian: "lv",
        lithuanian: "lt",
        luxembourgish: "lb",
        macedonian: "mk",
        malagasy: "mg",
        malay: "ms",
        malayalam: "ml",
        maltese: "mt",
        maori: "mi",
        marathi: "mr",
        mongolian: "mn",
        nepali: "ne",
        norwegian: "no",
        odia: "or",
        oriya: "or",
        pashto: "ps",
        persian: "fa",
        polish: "pl",
        portuguese: "pt",
        punjabi: "pa",
        romanian: "ro",
        russian: "ru",
        samoan: "sm",
        "scottish gaelic": "gd",
        serbian: "sr",
        sesotho: "st",
        shona: "sn",
        sindhi: "sd",
        sinhala: "si",
        slovak: "sk",
        slovenian: "sl",
        somali: "so",
        spanish: "es",
        sundanese: "su",
        swahili: "sw",
        swedish: "sv",
        tagalog: "tl",
        tajik: "tg",
        tamil: "ta",
        telugu: "te",
        thai: "th",
        turkish: "tr",
        ukrainian: "uk",
        urdu: "ur",
        uyghur: "ug",
        uzbek: "uz",
        vietnamese: "vi",
        welsh: "cy",
        xhosa: "xh",
        yiddish: "yi",
        yoruba: "yo",
        zulu: "zu",
        "simplified chinese": "zh",
      };

      const subtitleIds = matchAttachmentIds(
        lecture?.subtitles,
        group.subtitles,
      );
      const subtitles = await Promise.all(
        group.subtitles.map(async (f) => {
          const subtitlePath = path.join(sectionPath, f);
          const subtitlePathId = await resolvePathId(
            subtitlePath,
            subtitleIds.get(f),
          );

          const langMatch = f.match(
            /(?:[\s_\-]+)([A-Za-z\s]+)(?=\.[a-z]{3}$)/i,
          );
          let detectedLang = "en";

          if (langMatch) {
            const rawLang = langMatch[1]
              .toLowerCase()
              .replace(/\s+/g, " ")
              .trim();

            if (languageMap[rawLang]) {
              detectedLang = languageMap[rawLang];
            } else if (/^[a-z]{2}$/.test(rawLang)) {
              detectedLang = rawLang;
            } else {
              const matchedKey = Object.keys(languageMap).find((key) =>
                rawLang.includes(key),
              );
              detectedLang = matchedKey ? languageMap[matchedKey] : "en";
            }
          }

          return {
            language: detectedLang,
            pathId: subtitlePathId,
            type: path.extname(f).replace(".", ""),
            originalName: f,
            cleanedName: cleanName(f),
          };
        }),
      );

      previousPathIds.forEach((id) => stalePathIds.add(id));
      [...content, ...subtitles].forEach((item) =>
        activePathIds.add(item.pathId),
      );
      lectureRecords.push({
        lecture,
        attributes: { ...attributes, content, subtitles },
        sectionId: section.id,
        filePath: isVideo ? filePath : null,
      });
    }
  }

  const durations = await getVideoDurations(
    lectureRecords.map((record) => record.filePath).filter(Boolean),
  );

  const lecturesToCreate = [];
  for (const { lecture, attributes, sectionId, filePath } of lectureRecords) {
    const values = { ...attributes, duration: durations[filePath] || 0 };
    if (lecture) {
      await lecture.update(values);
    } else {
      lecturesToCreate.push({ ...values, SectionId: sectionId });
    }
  }

  if (lecturesToCreate.length > 0) {
    await Lecture.bulkCreate(lecturesToCreate);
  }

  const unusedPathIds = [...stalePathIds].filter(
    (id) => !activePathIds.has(id),
  );
  if (unusedPathIds.length > 0) {
    await PathFile.destroy({ where: { id: unusedPathIds } });
  }

  const sections = await Section.findAll({
    where: { CourseId: course.id },
  });

  for (const section of sections) {
    await updateSectionDuration(section.id);
  }

  await updateCourseDuration(course.id);

  return course;
};

const scanForDirectory = async (directory) =>
  new Set(listDirectories(directory).map((f) => path.join(directory, f)));

const listLecturePaths = (directory) =>
  listDirectories(directory).flatMap((section) =>
    fs
      .readdirSync(path.join(directory, section))
      .map((file) => path.join(section, file)),
  );

// Follows renamed course folders and removes courses whose folder is gone.
const reconcileCourseFolder = async (folder, directories) => {
  const entries = Array.from(directories, (directory) => ({
    name: path.basename(directory),
    path: normalizePath(directory),
    sourceId: getSourceId(directory),
  }));
  const courses = await Course.findAll({
    where: { CourseFolderId: folder.id },
    include: [
      {
        model: Section,
        as: "sections",
        attributes: ["id"],
        include: [{ model: Lecture, as: "lectures", attributes: ["path"] }],
      },
    ],
  });

  const matches = matchSources(
    courses,
    entries,
    (course, entry) => course.directory === entry.path,
    [
      (course, entry) =>
        hasMostNames(
          course.sections.flatMap((section) =>
            section.lectures.map((lecture) =>
              path.relative(course.directory, lecture.path || ""),
            ),
          ),
          listLecturePaths(entry.path),
        ),
    ],
  );

  for (const [course, entry] of matches) {
    const changes = { sourceId: entry.sourceId };
    if (course.directory !== entry.path) {
      changes.directory = entry.path;
      changes.originalName = entry.name;
      // Keep a title that was edited by an admin.
      if (course.cleanedName === cleanNameCourse(course.originalName)) {
        changes.cleanedName = cleanNameCourse(entry.name);
      }
      console.log(`Renamed course: ${course.originalName} -> ${entry.name}`);
    }
    await course.update(changes);
  }

  // An unmounted drive leaves an empty folder with a different identity behind.
  // Never treat that as every course having been deleted.
  const folderSourceId = getSourceId(folder.directory);
  const missing = courses.filter((course) => !matches.has(course));
  if (
    missing.length > 0 &&
    matches.size === 0 &&
    (!folderSourceId || folder.sourceId !== folderSourceId)
  ) {
    console.warn(
      `[scan] no known courses found in ${folder.directory}, keeping existing records`,
    );
    return;
  }

  for (const course of missing) {
    await deleteCourse(course.id);
    console.log(`Deleted course: ${course.cleanedName}`);
  }
  if (folder.sourceId !== folderSourceId) {
    await folder.update({ sourceId: folderSourceId });
  }
};

const collectPathIdsForCourse = async (courseId) => {
  const sections = await Section.findAll({
    where: { CourseId: courseId },
    include: [
      {
        model: Lecture,
        as: "lectures",
      },
    ],
  });

  const pathIds = new Set();

  for (const section of sections) {
    if (section.lectures) {
      for (const lecture of section.lectures) {
        if (lecture.content && Array.isArray(lecture.content)) {
          lecture.content.forEach((item) => {
            if (item.pathId) pathIds.add(item.pathId);
          });
        }

        if (lecture.subtitles && Array.isArray(lecture.subtitles)) {
          lecture.subtitles.forEach((item) => {
            if (item.pathId) pathIds.add(item.pathId);
          });
        }

        if (lecture.pathId) pathIds.add(lecture.pathId);
      }
    }
  }

  return Array.from(pathIds);
};
const deleteCourse = async (courseId) => {
  const pathIdsToDelete = await collectPathIdsForCourse(courseId);

  const course = await Course.findByPk(courseId);
  if (course) {
    await TagsAndBookmark.destroy({ where: { courseId } });
    await course.destroy();
  }

  if (pathIdsToDelete.length > 0) {
    await PathFile.destroy({
      where: {
        id: pathIdsToDelete,
      },
    });
  }

  return {
    courseDeleted: course ? true : false,
    pathFilesDeleted: pathIdsToDelete.length,
  };
};
const register = async (req, res) => {
  try {
    const user = await User.create({
      username: req.body.username,
      password: req.body.password,
      role: "admin",
    });

    const folders = await Promise.all(
      req.body.folders.map(async (folder) => {
        const stats = await fsp.stat(folder);
        return {
          directory: normalizePath(folder),
          sourceId: getSourceId(folder),
          lastModified: stats.mtime,
          lastChecked: new Date(),
        };
      }),
    );

    const coursefolder = await CourseFolder.bulkCreate(folders, {
      returning: true,
    });

    for (const folder of coursefolder) {
      const individualCourseDirectory = await scanForDirectory(
        folder.directory,
      );
      for (const individualCourse of individualCourseDirectory) {
        await syncCourseDirectory(normalizePath(individualCourse), folder.id);
      }
    }

    const server = await Server.findAll();
    await server[0].update({ isFirstStartUp: false });

    req.login(user, (err) => {
      if (err) return res.status(500).json({ error: "Login failed" });
      res.json({ message: "Registration successful", user: toSafeUser(user) });
    });
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: error });
  }
};

const addCourseFolder = async (req, res) => {
  try {
    const folders = await Promise.all(
      req.body.folders.map(async (folder) => {
        const stats = await fsp.stat(folder);
        return {
          directory: normalizePath(folder),
          sourceId: getSourceId(folder),
          lastModified: stats.mtime,
          lastChecked: new Date(),
        };
      }),
    );

    const coursefolder = await CourseFolder.bulkCreate(folders);
    res.status(201).send("folder successfully ceated");
  } catch (error) {
    console.error(error);
    res.status(500).send("Internal Server Error");
  }
};
const deleteFolder = async (req, res) => {
  try {
    const { folderId } = req.body;
    const coursefolder = await CourseFolder.findByPk(folderId);

    if (coursefolder) {
      const courses = await Course.findAll({
        where: { CourseFolderId: folderId },
      });

      const deletionResults = [];
      for (const course of courses) {
        const result = await deleteCourse(course.id);
        deletionResults.push(result);
      }

      await coursefolder.destroy();

      res.status(200).json({
        message: "Successfully removed folder and associated courses",
        folder: coursefolder,
        coursesRemoved: deletionResults,
      });
    } else {
      res.status(404).json({ message: "Folder not found" });
    }
  } catch (error) {
    console.error(error);
    res.status(500).send("Error removing folder");
  }
};
export {
  register,
  addCourseFolder,
  deleteFolder,
  normalizePath,
  scanForDirectory,
  reconcileCourseFolder,
  syncCourseDirectory,
};
