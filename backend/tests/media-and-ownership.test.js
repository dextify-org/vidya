import assert from "node:assert/strict";
import { before, test } from "node:test";
import request from "supertest";
import { createTestApp, loadModels, useTemporaryData } from "./helpers.js";

useTemporaryData();

let models, app, tokenFor, owner, other, admin, course, lecture;

before(async () => {
  models = await loadModels();
  ({ app, tokenFor } = await createTestApp());

  const { User, Course, Section, Lecture } = models;
  const password = "password123";
  owner = await User.create({ username: "owner", password });
  other = await User.create({ username: "other", password });
  admin = await User.create({ username: "admin", password, role: "admin" });
  course = await Course.create({ originalName: "Course" });
  const section = await Section.create({ CourseId: course.id });
  lecture = await Lecture.create({ SectionId: section.id });
});

const post = (user, url, body) => {
  const call = request(app).post(url);
  if (user) call.set("Authorization", tokenFor(user));
  return call.send(body);
};

const createBookmark = async (type) => {
  await post(owner, "/api/course/tagsandbookmark", {
    lectureId: lecture.id,
    courseId: course.id,
    name: "Lecture",
    type,
  }).expect(201);
  return models.TagsAndBookmark.findOne({ where: { type } });
};

test("only the owner or an admin can delete a bookmark or tag", async () => {
  const { TagsAndBookmark } = models;
  const bookmark = await createBookmark("bookmark");
  const tag = await createBookmark("important");
  const url = "/api/user/remove-tag";

  await post(null, url, { id: bookmark.id }).expect(401);
  await post(other, url, { id: bookmark.id }).expect(403);
  assert.ok(await TagsAndBookmark.findByPk(bookmark.id));

  await post(owner, url, { id: bookmark.id }).expect(200);
  await post(admin, url, { id: tag.id }).expect(200);
  assert.equal(await TagsAndBookmark.count(), 0);

  await post(owner, url, { id: bookmark.id }).expect(404);
});

test("ownership check accepts the id from the route as well", async () => {
  const { isOwnerOrAdmin } = await import("../middleware/owner.js");
  const bookmark = await createBookmark("difficult");
  const run = async (user) => {
    let result;
    const res = {
      status: (code) => ({ json: () => (result = code) }),
    };
    await isOwnerOrAdmin(models.TagsAndBookmark)(
      { params: { id: bookmark.id }, body: {}, user },
      res,
      () => (result = "next"),
    );
    return result;
  };

  assert.equal(await run(owner), "next");
  assert.equal(await run(admin), "next");
  assert.equal(await run(other), 403);
  assert.equal(await run(undefined), 403);
});

test("progress is written and read per user", async () => {
  await post(owner, "/api/course/progress/watchtime", {
    seconds: 5,
    progress: 7,
    lectureId: lecture.id,
    courseId: course.id,
    UserId: other.id,
  }).expect(201);
  await post(owner, "/api/course/progress/courseprogress", {
    CourseId: course.id,
    progress: 50,
    hasCompleted: false,
  }).expect(201);

  const read = async (user) => {
    const progress = await post(user, "/api/course/lectureprogress", {
      lectureId: lecture.id,
      courseId: course.id,
    });
    const details = await post(user, "/api/course/individual", {
      CourseId: course.id,
    });
    return {
      lecture: progress.body?.progress ?? null,
      course: details.body.course.courseprogresses.map((p) => p.progress),
    };
  };

  assert.deepEqual(await read(owner), { lecture: 7, course: [50] });
  assert.deepEqual(await read(other), { lecture: null, course: [] });
});

test("media routes require authentication", async () => {
  for (const route of ["stream", "download", "qualities", "content"]) {
    await request(app).get(`/api/course/${route}/${lecture.id}`).expect(401);
  }
});
