import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import axios from "../../api/axiosInstance";
import VideoPlayer from "./VideoPlayer";

const duration = 60;
const subtitles = [];

beforeEach(() => {
  vi.spyOn(axios, "get").mockResolvedValue({
    data: { source: { duration }, profiles: [{ id: "direct", kind: "direct" }] },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderPlayer(otherControls, playerProps = {}) {
  const view = render(
    <>
      {otherControls}
      <VideoPlayer
        videoSource="/api/course/stream/1"
        LectureId={1}
        CourseId={1}
        subtitles={subtitles}
        videoDuration={duration}
        defvideo="direct"
        {...playerProps}
      />
    </>
  );
  await screen.findByText(playerProps.defvideo ?? "Direct Play");
  return { ...view, video: view.container.querySelector("video") };
}

test("Space toggles playback from page focus once per press", async () => {
  const { video } = await renderPlayer();
  let interruptPlay;
  const paused = vi.spyOn(video, "paused", "get");
  const play = vi.spyOn(video, "play").mockImplementation(() => {
    paused.mockReturnValue(false);
    return new Promise((_, reject) => {
      interruptPlay = reject;
    });
  });
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {
    paused.mockReturnValue(true);
    interruptPlay(new DOMException("Playback interrupted", "AbortError"));
  });

  expect(fireEvent.keyDown(document.body, { key: " " })).toBe(false);
  expect(play).toHaveBeenCalledTimes(1);
  expect(fireEvent.keyDown(document.body, { key: " ", repeat: true })).toBe(false);
  expect(pause).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { key: " " });
  expect(pause).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledTimes(1);
});

test("the arrows seek in ten-second steps within the lecture", async () => {
  const { video } = await renderPlayer();
  vi.spyOn(video, "readyState", "get").mockReturnValue(HTMLMediaElement.HAVE_METADATA);
  video.currentTime = 20;

  expect(fireEvent.keyDown(document.body, { key: "ArrowRight" })).toBe(false);
  expect(video.currentTime).toBe(30);
  expect(fireEvent.keyDown(document.body, { key: "ArrowRight", repeat: true })).toBe(false);
  expect(video.currentTime).toBe(30);
  fireEvent.keyDown(document.body, { key: "ArrowLeft" });
  expect(video.currentTime).toBe(20);

  video.currentTime = 3;
  fireEvent.keyDown(document.body, { key: "ArrowLeft" });
  expect(video.currentTime).toBe(0);
  video.currentTime = 57;
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  expect(video.currentTime).toBeCloseTo(duration - 0.1);
});

test("Space cancels pending playback while a transcoded seek loads", async () => {
  axios.get.mockResolvedValue({
    data: {
      source: { duration },
      profiles: [{ id: "720p", kind: "transcode", label: "720p" }],
    },
  });
  const { video } = await renderPlayer(null, {
    defvideo: "720p",
    initialVideoProgress: 20,
  });
  const paused = vi.spyOn(video, "paused", "get").mockReturnValue(false);
  const readyState = vi
    .spyOn(video, "readyState", "get")
    .mockReturnValue(HTMLMediaElement.HAVE_METADATA);
  const play = vi.spyOn(video, "play").mockResolvedValue();
  vi.spyOn(video, "pause").mockImplementation(() => {});

  // Rewinding before the stream's current offset starts a replacement stream.
  expect(video.getAttribute("src")).toContain("start=20.00");
  fireEvent.keyDown(document.body, { key: "ArrowLeft" });
  expect(video.getAttribute("src")).toContain("start=10.00");
  paused.mockReturnValue(true);
  readyState.mockReturnValue(HTMLMediaElement.HAVE_NOTHING);

  expect(fireEvent.keyDown(document.body, { key: " " })).toBe(false);
  readyState.mockReturnValue(HTMLMediaElement.HAVE_FUTURE_DATA);
  fireEvent.canPlay(video);
  expect(play).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { key: " " });
  expect(play).toHaveBeenCalledTimes(1);
});

test("seeking waits for media metadata", async () => {
  const { video } = await renderPlayer();
  expect(fireEvent.keyDown(document.body, { key: "ArrowRight" })).toBe(true);
  expect(video.currentTime).toBe(0);
});

test("focused inputs and buttons keep their keyboard events", async () => {
  const { container, video } = await renderPlayer(
    <>
      <input type="search" aria-label="Search" />
      <button type="button">Lecture</button>
    </>
  );
  const play = vi.spyOn(video, "play").mockResolvedValue();
  vi.spyOn(video, "readyState", "get").mockReturnValue(HTMLMediaElement.HAVE_METADATA);
  fireEvent.mouseEnter(container.querySelector(".volume-container"));

  const controls = [
    screen.getByRole("searchbox"),
    screen.getByRole("button", { name: "Lecture" }),
    screen.getByRole("slider"),
  ];
  for (const control of controls) {
    control.focus();
    expect(fireEvent.keyDown(control, { key: " " })).toBe(true);
    expect(fireEvent.keyDown(control, { key: "ArrowRight" })).toBe(true);
  }
  expect(play).not.toHaveBeenCalled();
  expect(video.currentTime).toBe(0);
});

test("modified, composing, unrelated, and consumed keys do not toggle playback", async () => {
  const { video } = await renderPlayer();
  const play = vi.spyOn(video, "play").mockResolvedValue();

  expect(fireEvent.keyDown(document.body, { key: " ", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(document.body, { key: " ", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(document.body, { key: "ArrowDown" })).toBe(true);

  const consumed = createEvent.keyDown(document.body, { key: " " });
  consumed.preventDefault();
  fireEvent(document.body, consumed);
  expect(play).not.toHaveBeenCalled();
});

test("unmounting the player releases the shortcuts", async () => {
  const { video, unmount } = await renderPlayer();
  const play = vi.spyOn(video, "play").mockResolvedValue();
  unmount();

  expect(fireEvent.keyDown(document.body, { key: " " })).toBe(true);
  expect(play).not.toHaveBeenCalled();
});
