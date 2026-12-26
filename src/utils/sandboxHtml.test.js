import { expect, test } from "vitest";
import { createSandboxedHtml } from "./sandboxHtml";

const parse = (html) => new DOMParser().parseFromString(html, "text/html");
const policies = (doc) =>
  [...doc.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')];

test("applies the strict policy before any other content", () => {
  const doc = parse(
    createSandboxedHtml(
      "<!DOCTYPE html><html><head><title>T</title></head><body><p>Hi</p></body></html>",
    ),
  );

  expect(doc.compatMode).toBe("CSS1Compat");
  expect(doc.head.firstElementChild).toBe(policies(doc)[0]);
  expect(policies(doc)[0].content).toBe(
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:",
  );
  expect(doc.body.textContent).toBe("Hi");
});

test("removes policies that ship with the document", () => {
  const doc = parse(
    createSandboxedHtml(
      `<meta http-equiv="Content-Security-Policy" content="script-src *">
       <META content="script-src *" HTTP-EQUIV = 'content-security-policy' />
       <meta http-equiv=Content-Security-Policy content="x"><meta charset="utf-8"><p>Hi</p>`,
    ),
  );

  expect(policies(doc)).toHaveLength(1);
  expect(policies(doc)[0].content).toContain("script-src 'none'");
  expect(doc.querySelector("meta[charset]")).not.toBeNull();
});

test("handles fragments and empty input", () => {
  expect(parse(createSandboxedHtml("<p>Hi</p>")).body.textContent).toBe("Hi");
  expect(policies(parse(createSandboxedHtml(null)))).toHaveLength(1);
});
