/**
 * The files a collection folder is made of, dropped into the import dialog.
 *
 * None of them is importable on its own — a folder is opened whole — and all
 * of them look enough like something importable to be tried. The first build
 * gave the manifest the same marker as the single-file export, so it was
 * claimed with full confidence and produced an empty collection without a
 * word. These hold that shut.
 */
import { describe, expect, it } from "vitest";
import { detectFormat, parseImport, prepareInput } from "./core/import/detect";
import { folderFileKind } from "./core/import/folder";

/** What `filestore.rs` writes as the folder's manifest today. */
const MANIFEST = JSON.stringify({
  format: "fogo.collection.folder",
  version: 1,
  name: "Test API",
  description: "The one we test",
  auth: { type: "bearer", token: "{{token}}" },
});

/** The same, as the first build wrote it. Folders like this exist on disk. */
const LEGACY_MANIFEST = JSON.stringify({
  format: "fogo.collection",
  version: 1,
  name: "Test API",
  description: "The one we test",
  auth: { type: "bearer", token: "{{token}}" },
});

const REQUEST_FILE = JSON.stringify({
  name: "Create user",
  method: "POST",
  url: "{{baseUrl}}/users",
  params: [],
  headers: [{ id: "h1", key: "Content-Type", value: "application/json", enabled: true }],
  body: { type: "json", raw: '{\n  "name": "Ana"\n}', form: [], graphqlVariables: "" },
  settings: { timeoutMs: 30000, followRedirects: true },
  auth: { type: "inherit" },
  tests: { assertions: [], captures: [], captureTarget: "" },
});

const FOLDER_FILE = JSON.stringify({ name: "Users" });

const ENVIRONMENT_FILE = JSON.stringify({
  name: "Dev",
  variables: [
    { name: "baseUrl", value: "https://api.dev", secret: false, enabled: true },
    { name: "token", value: "", secret: true, enabled: true },
  ],
});

/** A real single-file export, which must keep working exactly as before. */
const SINGLE_FILE = JSON.stringify({
  format: "fogo.collection",
  version: 1,
  exportedAt: "2026-08-13T09:00:00.000Z",
  collection: {
    name: "Billing",
    description: "",
    folders: [],
    requests: [
      {
        name: "Create invoice",
        method: "POST",
        url: "{{baseUrl}}/invoices",
        params: [],
        headers: [],
        body: { type: "json", raw: '{\n  "amount": 10\n}', form: [] },
        auth: { type: "none" },
      },
    ],
  },
  variables: [],
});

// ---------------------------------------------------------------------------
// The manifest is no longer mistaken for an export
// ---------------------------------------------------------------------------

describe("the folder manifest", () => {
  it("is not claimed by the single-file importer", () => {
    expect(detectFormat(prepareInput(MANIFEST, "fogo.json")).format).toBe("unknown");
  });

  it("is not claimed even when it carries the first build's marker", () => {
    // The marker alone cannot decide; the shape does.
    expect(detectFormat(prepareInput(LEGACY_MANIFEST, "fogo.json")).format).toBe("unknown");
  });

  it("says what it is and what to do instead of importing empty", () => {
    // The bug was silence: a confident import that produced nothing.
    expect(() => parseImport(MANIFEST, { fileName: "fogo.json" })).toThrow(
      /manifest of a Fogo collection folder/,
    );
  });

  it("refuses even when the format is forced by hand", () => {
    expect(() => parseImport(LEGACY_MANIFEST, { forceFormat: "fogo" })).toThrow(
      /manifest of a Fogo collection folder/,
    );
  });
});

// ---------------------------------------------------------------------------
// The other files in the folder
// ---------------------------------------------------------------------------

describe("the other files in a collection folder", () => {
  it("names a request file rather than failing blankly", () => {
    expect(() => parseImport(REQUEST_FILE, { fileName: "01-create-user.json" })).toThrow(
      /one request from a Fogo collection folder/,
    );
  });

  it("names a folder marker", () => {
    expect(() => parseImport(FOLDER_FILE, { fileName: "folder.json" })).toThrow(
      /folder marker/,
    );
  });

  it("names an environment file", () => {
    expect(() => parseImport(ENVIRONMENT_FILE, { fileName: "dev.json" })).toThrow(
      /environment from a Fogo collection folder/,
    );
  });

  it("points at the folder button every time", () => {
    for (const [name, text] of [
      ["fogo.json", MANIFEST],
      ["01-create-user.json", REQUEST_FILE],
      ["folder.json", FOLDER_FILE],
      ["dev.json", ENVIRONMENT_FILE],
    ] as const) {
      try {
        parseImport(text, { fileName: name });
        expect.unreachable(`${name} should not import`);
      } catch (error) {
        expect((error as { hint?: string }).hint, name).toMatch(/folder button/);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Nothing that used to import may stop importing
// ---------------------------------------------------------------------------

describe("what must keep working", () => {
  it("imports a real single-file export, body and all", () => {
    const detection = detectFormat(prepareInput(SINGLE_FILE, "billing.fogo.json"));
    expect(detection.format).toBe("fogo");
    expect(detection.confidence).toBe(1);

    const request = parseImport(SINGLE_FILE).collections[0].requests[0];
    expect(request.body.type).toBe("json");
    expect(JSON.parse(request.body.raw)).toEqual({ amount: 10 });
  });

  it("imports a Postman collection with a JSON body untouched", () => {
    const postman = JSON.stringify({
      info: {
        name: "Billing",
        schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      item: [
        {
          name: "Create invoice",
          request: {
            method: "POST",
            url: "https://api.example.com/invoices",
            body: {
              mode: "raw",
              raw: '{\n  "amount": 10,\n  "currency": "CVE"\n}',
              options: { raw: { language: "json" } },
            },
          },
        },
      ],
    });

    const request = parseImport(postman).collections[0].requests[0];
    expect(request.body.type).toBe("json");
    expect(request.body.raw).toBe('{\n  "amount": 10,\n  "currency": "CVE"\n}');
    expect(JSON.parse(request.body.raw)).toEqual({ amount: 10, currency: "CVE" });
  });

  it("leaves an unrelated document with the generic message", () => {
    // The hint must never hijack something it does not recognise.
    expect(() => parseImport('{"hello":"world"}')).toThrow(/was not recognised/);
  });
});

// ---------------------------------------------------------------------------
// The recogniser itself
// ---------------------------------------------------------------------------

describe("recognising a folder file", () => {
  it("tells the four kinds apart", () => {
    expect(folderFileKind(JSON.parse(MANIFEST))).toBe("manifest");
    expect(folderFileKind(JSON.parse(LEGACY_MANIFEST))).toBe("manifest");
    expect(folderFileKind(JSON.parse(REQUEST_FILE))).toBe("request");
    expect(folderFileKind(JSON.parse(FOLDER_FILE))).toBe("folder");
    expect(folderFileKind(JSON.parse(ENVIRONMENT_FILE))).toBe("environment");
  });

  it("does not claim a single-file export", () => {
    expect(folderFileKind(JSON.parse(SINGLE_FILE))).toBeNull();
  });

  it("does not claim a Postman environment", () => {
    // Postman spells its list `values`; ours is `variables`.
    expect(
      folderFileKind({ name: "Dev", values: [{ key: "baseUrl", value: "x" }] }),
    ).toBeNull();
  });

  it("does not claim a Postman item or an OpenAPI document", () => {
    expect(folderFileKind({ info: {}, item: [] })).toBeNull();
    expect(folderFileKind({ openapi: "3.0.0", paths: {} })).toBeNull();
    expect(
      folderFileKind({ name: "x", request: { method: "GET", url: "u" } }),
    ).toBeNull();
  });

  it("claims nothing that is not an object", () => {
    for (const value of [null, undefined, 7, "text", [1, 2]]) {
      expect(folderFileKind(value)).toBeNull();
    }
  });
});

/**
 * Files written before the application was renamed from Volt to Fogo.
 *
 * These are on people's disks and in their repositories. A rename is our
 * event, not theirs, and it must not turn a working file into an unreadable
 * one — nor into something claimed by the wrong importer.
 */
describe("the name before this one", () => {
  const oldName = (json: string) => json.replace(/fogo\./g, "volt.");

  it("still recognises a folder manifest", () => {
    expect(folderFileKind(JSON.parse(oldName(MANIFEST)))).toBe("manifest");
    expect(folderFileKind(JSON.parse(oldName(LEGACY_MANIFEST)))).toBe("manifest");
  });

  it("still imports a collection exported under the old name", () => {
    const exported = JSON.stringify({
      format: "volt.collection",
      version: 1,
      collection: {
        name: "Documentos",
        description: "",
        folders: [],
        requests: [
          {
            name: "Ping",
            method: "GET",
            url: "{{baseUrl}}/ping",
            params: [],
            headers: [],
            body: { bodyType: "none", raw: "", form: [] },
          },
        ],
      },
    });

    const detection = detectFormat(prepareInput(exported));
    expect(detection.format).toBe("fogo");

    const result = parseImport(exported);
    expect(result.collections[0].name).toBe("Documentos");
    expect(result.collections[0].requests).toHaveLength(1);
  });

  it("still refuses an old manifest as if it were an export", () => {
    // The rename must not quietly undo the distinction that was the whole
    // point of separating the two markers.
    const detection = detectFormat(prepareInput(oldName(LEGACY_MANIFEST)));
    expect(detection.confidence).toBeLessThan(1);
  });
});
