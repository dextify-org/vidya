const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
].join("; ");

const CSP_META_PATTERN =
  /<meta\b[^>]*http-equiv\s*=\s*["']?\s*content-security-policy\b[^>]*>/gi;
const DOCTYPE_PATTERN = /^\s*<!doctype[^>]*>/i;

// The policy goes ahead of all other markup, after the doctype so that the
// document is not switched to quirks mode.
export const createSandboxedHtml = (html) => {
  const content = String(html ?? "").replace(CSP_META_PATTERN, "");
  const doctype = content.match(DOCTYPE_PATTERN)?.[0] ?? "";
  const policy = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`;

  return `${doctype}${policy}${content.slice(doctype.length)}`;
};
