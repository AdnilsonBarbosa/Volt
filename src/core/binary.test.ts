import { describe, expect, it } from "vitest";
import { describeContentType, suggestedFilename } from "./binary";

describe("suggested filename", () => {
  it("uses the name the server sent", () => {
    expect(suggestedFilename("certificado.pdf", "https://api.dev/x", "pdf")).toBe(
      "certificado.pdf",
    );
  });

  it("falls back to the last path segment", () => {
    expect(suggestedFilename(null, "https://api.dev/reports/summary.pdf", "pdf")).toBe(
      "summary.pdf",
    );
  });

  it("adds an extension when the segment has none", () => {
    expect(suggestedFilename(null, "https://api.dev/reports/summary", "pdf")).toBe("summary.pdf");
    expect(suggestedFilename(null, "https://api.dev/files/avatar", "image")).toBe("avatar.img");
  });

  it("ignores the query string", () => {
    expect(suggestedFilename(null, "https://api.dev/r/report.pdf?v=2&t=x", "pdf")).toBe(
      "report.pdf",
    );
  });

  it("never uses the host as a filename", () => {
    // `api.dev` looks like a filename with an extension, which is exactly the
    // trap: a bare host has no path to take a name from.
    expect(suggestedFilename(null, "https://api.dev/", "binary")).toBe("response.bin");
    expect(suggestedFilename(null, "https://api.dev", "pdf")).toBe("response.pdf");
  });

  it("ignores an empty suggestion", () => {
    expect(suggestedFilename("   ", "https://api.dev/r/x.pdf", "pdf")).toBe("x.pdf");
  });
});

describe("describing a content type", () => {
  it("names the formats a developer meets", () => {
    expect(describeContentType("application/zip")).toBe("ZIP archive");
    expect(
      describeContentType(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    ).toBe("Excel spreadsheet");
  });

  it("ignores parameters and casing", () => {
    expect(describeContentType("APPLICATION/ZIP; charset=binary")).toBe("ZIP archive");
  });

  it("falls back to the family, then to the raw type", () => {
    expect(describeContentType("audio/flac")).toBe("Audio file");
    expect(describeContentType("application/x-custom")).toBe("application/x-custom");
  });

  it("says something sensible when there is no type at all", () => {
    expect(describeContentType(null)).toBe("Binary file");
  });
});
