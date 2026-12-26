import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import FileRenderer from "./FileRenderer";

beforeEach(() => {
  vi.spyOn(axios, "get").mockImplementation(async (src) => ({
    data: `<p>${src}</p><script>window.hacked = true</script>`,
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("renders HTML in an isolated iframe only after a click", async () => {
  render(<FileRenderer fileType="html" fileSrc="/a" fileName="Reading" />);

  expect(screen.getByText(/security note/i)).toBeInTheDocument();
  expect(axios.get).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Render HTML" }));

  const frame = await screen.findByTitle("Reading");
  expect(frame.tagName).toBe("IFRAME");
  expect(frame).toHaveAttribute("sandbox", "");
  expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
  expect(frame.getAttribute("srcdoc")).toContain("script-src 'none'");
  expect(frame.getAttribute("srcdoc")).toContain("<p>/a</p>");
});

test("asks again when switching to another HTML lecture", async () => {
  const view = render(
    <FileRenderer fileType="html" fileSrc="/a" fileName="First" />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Render HTML" }));
  await screen.findByTitle("First");

  view.rerender(<FileRenderer fileType="html" fileSrc="/b" fileName="Second" />);

  expect(screen.queryByTitle("Second")).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Render HTML" }),
  ).toBeInTheDocument();
  expect(axios.get).toHaveBeenCalledTimes(1);
});
