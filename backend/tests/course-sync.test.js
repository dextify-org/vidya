import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { before, beforeEach, test } from "node:test";
import { loadModels, useTemporaryData } from "./helpers.js";

const root = useTemporaryData();
const library = path.join(root, "library");

let models, controller, user, folder;

before(async () => {
  models = await loadModels();
  controller = await import("../controllers/courseController.js");
  user = await models.User.create({ username: "u", password: "password123" });
});

const write = (file, content = file) => {
  const target = path.join(library, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};
const rename = (from, to) =>
  fs.renameSync(path.join(library, from), path.join(library, to));
const remove = (file) =>
  fs.rmSync(path.join(library, file), { recursive: true });

const scan = async () => {
  await folder.reload();
  const directories = await controller.scanForDirectory(library);
  await controller.reconcileCourseFolder(folder, directories);
  for (const directory of directories) {
    await controller.syncCourseDirectory(directory, folder.id);
  }
};

const findLecture = (originalName) =>
  models.Lecture.findOne({ where: { originalName } });
const courseNames = async () =>
  (await models.Course.findAll({ order: ["originalName"] })).map(
    (course) => course.originalName,
  );

const trackProgress = async (lecture, course) => {
  await models.TrackingSystem.updateWatchTime(
    user.id,
    5,
    lecture.id,
    5,
    course.id,
  );
  await models.TagsAndBookmark.create({
    UserId: user.id,
    lectureId: lecture.id,
    courseId: course.id,
    type: "bookmark",
  });
};
const countProgress = (lecture) =>
  Promise.all([
    models.LectureProgress.count({ where: { LectureId: lecture.id } }),
    models.TagsAndBookmark.count({ where: { lectureId: lecture.id } }),
  ]);

const forgetIdentities = async () => {
  for (const model of ["CourseFolder", "Course", "Section", "Lecture"]) {
    await models[model].update({ sourceId: null }, { where: {} });
  }
};

beforeEach(async () => {
  for (const course of await models.Course.findAll()) await course.destroy();
  await models.TagsAndBookmark.destroy({ where: {} });
  await models.CourseFolder.destroy({ where: {} });
  await models.PathFile.destroy({ where: {} });
  fs.rmSync(library, { recursive: true, force: true });

  write("Alpha/1 Start/1 Intro.txt");
  write("Alpha/1 Start/1 Worksheet.pdf");
  write("Alpha/1 Start/2 Basics.txt");
  write("Alpha/2 More/1 Deep Dive.txt");
  write("Beta/1 Start/1 Intro to Beta.txt");
  folder = await models.CourseFolder.create({ directory: library });
  await scan();
});

for (const legacy of [false, true]) {
  const label = legacy ? " for records without a stored identity" : "";

  test(`renames keep lectures, progress and bookmarks${label}`, async () => {
    const lecture = await findLecture("1 Intro.txt");
    const course = await models.Course.findOne({
      where: { originalName: "Alpha" },
    });
    await trackProgress(lecture, course);
    if (legacy) await forgetIdentities();

    rename("Alpha", "Alpha Renamed");
    await scan();
    if (legacy) await forgetIdentities();
    rename("Alpha Renamed/1 Start", "Alpha Renamed/1 Getting Started");
    await scan();
    if (legacy) await forgetIdentities();
    rename(
      "Alpha Renamed/1 Getting Started/1 Intro.txt",
      "Alpha Renamed/1 Getting Started/1 Introduction.txt",
    );
    await scan();

    assert.deepEqual(await courseNames(), ["Alpha Renamed", "Beta"]);
    await course.reload();
    await lecture.reload();
    assert.equal(course.cleanedName, "Alpha Renamed");
    assert.equal(lecture.originalName, "1 Introduction.txt");
    assert.equal(lecture.cleanedName, "Introduction");
    assert.equal(
      lecture.path,
      path.join(library, "Alpha Renamed/1 Getting Started/1 Introduction.txt"),
    );
    assert.deepEqual(await countProgress(lecture), [1, 1]);
    assert.equal(await models.Lecture.count(), 4);
    assert.equal(await models.Section.count(), 3);
  });
}

test("attachments are stored and keep their id when renamed", async () => {
  const lecture = await findLecture("1 Intro.txt");
  const [attachment] = lecture.content;
  assert.equal(attachment.originalName, "1 Worksheet.pdf");

  rename("Alpha/1 Start/1 Worksheet.pdf", "Alpha/1 Start/1 Workbook.pdf");
  await scan();

  await lecture.reload();
  assert.equal(lecture.content[0].pathId, attachment.pathId);
  assert.equal(lecture.content[0].originalName, "1 Workbook.pdf");
  const pathFile = await models.PathFile.findByPk(attachment.pathId);
  assert.equal(
    pathFile.path,
    path.join(library, "Alpha/1 Start/1 Workbook.pdf"),
  );

  remove("Alpha/1 Start/1 Workbook.pdf");
  await scan();
  assert.equal(await models.PathFile.count(), 0);
});

test("inserting a lecture and renumbering the rest keeps records apart", async () => {
  const intro = await findLecture("1 Intro.txt");
  const basics = await findLecture("2 Basics.txt");
  const dir = "Alpha/1 Start";
  rename(`${dir}/2 Basics.txt`, `${dir}/3 Basics.txt`);
  rename(`${dir}/1 Intro.txt`, `${dir}/2 Intro.txt`);
  rename(`${dir}/1 Worksheet.pdf`, `${dir}/2 Worksheet.pdf`);
  write(`${dir}/1 Preface.txt`);
  write(`${dir}/1 Worksheet.pdf`, "a different worksheet");
  await scan();

  await intro.reload();
  await basics.reload();
  const preface = await findLecture("1 Preface.txt");
  assert.deepEqual([intro.order, basics.order, preface.order], [2, 3, 1]);

  const pathOf = async (lecture) =>
    path.basename(
      (await models.PathFile.findByPk(lecture.content[0].pathId)).path,
    );
  assert.equal(await pathOf(intro), "2 Worksheet.pdf");
  assert.equal(await pathOf(preface), "1 Worksheet.pdf");
});

test("deleted courses are removed together with their progress", async () => {
  const lecture = await findLecture("1 Intro.txt");
  await trackProgress(
    lecture,
    await models.Course.findOne({ where: { originalName: "Alpha" } }),
  );

  remove("Alpha");
  await scan();
  assert.deepEqual(await courseNames(), ["Beta"]);
  assert.deepEqual(await countProgress(lecture), [0, 0]);
  assert.equal(await models.CourseProgress.count(), 0);

  remove("Beta");
  await scan();
  assert.deepEqual(await courseNames(), []);
});

test("a new course in place of a deleted one does not inherit it", async () => {
  const before = await models.Course.findOne({
    where: { originalName: "Beta" },
  });
  remove("Beta");
  write("Gamma/1 Start/1 Intro to Beta.txt");
  await scan();

  assert.deepEqual(await courseNames(), ["Alpha", "Gamma"]);
  assert.equal(await models.Course.findByPk(before.id), null);
});

test("an unmounted library does not delete its courses", async () => {
  fs.renameSync(library, `${library}-offline`);
  fs.mkdirSync(library);
  await scan();
  assert.deepEqual(await courseNames(), ["Alpha", "Beta"]);

  fs.rmdirSync(library);
  fs.renameSync(`${library}-offline`, library);
  await scan();
  assert.deepEqual(await courseNames(), ["Alpha", "Beta"]);
});

test("renaming keeps a title that was edited by an admin", async () => {
  const course = await models.Course.findOne({
    where: { originalName: "Alpha" },
  });
  await course.update({ cleanedName: "My Title" });
  rename("Alpha", "Omega");
  await scan();
  await course.reload();
  assert.equal(course.originalName, "Omega");
  assert.equal(course.cleanedName, "My Title");
});

test("an attachment that sorts before the video is kept", async () => {
  write("Delta/1 Start/1 A note.txt");
  write("Delta/1 Start/1 Video.mp4");
  write("Delta/1 Start/1 Zip.zip");
  await scan();

  const lecture = await findLecture("1 Video.mp4");
  assert.equal(lecture.type, "video");
  assert.deepEqual(
    lecture.content.map((item) => item.originalName),
    ["1 A note.txt", "1 Zip.zip"],
  );
});

test("file names are never run as shell commands", async () => {
  const marker = path.join(root, "pwned");
  // A slash cannot be part of a file name, so the path comes from a variable.
  process.env.VIDYA_TEST_MARKER = marker;
  write('Delta/1 Start/1 $(touch "$VIDYA_TEST_MARKER").mp4'.replace(/"/g, ""));
  await scan();

  assert.ok(await findLecture("1 $(touch $VIDYA_TEST_MARKER).mp4"));
  assert.equal(fs.existsSync(marker), false);
});
