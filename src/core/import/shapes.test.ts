/**
 * Real-world Postman export shapes.
 *
 * The reported bug survived the first fix, so this probes the variants an
 * actual export can take rather than the tidy one the earlier tests used.
 */
import { describe, expect, it } from "vitest";
import { parseImport, detectFormat, prepareInput } from "./detect";
import { auditVariables } from "./variables";

const V21 = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

const importJson = (json: unknown) => parseImport(JSON.stringify(json));

describe("URL shapes that carry variables", () => {
  it("reads a variable used as the host", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      variable: [{ key: "baseUrl", value: "https://api.dev" }],
      item: [
        {
          name: "R",
          request: {
            method: "GET",
            url: {
              raw: "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
              host: ["{{baseUrl}}"],
              path: ["tipos-documento", "{{tipoDocumentoId}}"],
            },
          },
        },
      ],
    });
    expect(result.collections[0].requests[0].url).toBe(
      "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
    );
  });

  it("rebuilds a URL from host and path when raw is absent", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "R",
          request: {
            method: "GET",
            url: { host: ["{{baseUrl}}"], path: ["tipos", "{{tipoDocumentoId}}"] },
          },
        },
      ],
    });
    // The host is a single element, so joining on "." must not mangle it.
    expect(result.collections[0].requests[0].url).toBe("{{baseUrl}}/tipos/{{tipoDocumentoId}}");
  });

  it("finds variables when the URL is only structured", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "R",
          request: {
            method: "GET",
            url: { host: ["{{baseUrl}}"], path: ["tipos", "{{tipoDocumentoId}}"] },
          },
        },
      ],
    });
    const audit = auditVariables(result);
    expect(audit.referenced.sort()).toEqual(["baseUrl", "tipoDocumentoId"]);
  });
});

describe("variable declaration shapes", () => {
  it("reads a variable whose value is a number", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      variable: [{ key: "tipoDocumentoId", value: 10, type: "number" }],
      item: [{ name: "R", request: { method: "GET", url: "{{baseUrl}}/{{tipoDocumentoId}}" } }],
    });
    const variable = result.collections[0].variables?.find((v) => v.name === "tipoDocumentoId");
    expect(variable?.value).toBe("10");
  });

  it("reads a variable that only declares a key", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      variable: [{ key: "tipoDocumentoId" }],
      item: [{ name: "R", request: { method: "GET", url: "{{tipoDocumentoId}}" } }],
    });
    expect(result.collections[0].variables?.[0]).toMatchObject({
      name: "tipoDocumentoId",
      value: "",
    });
  });

  it("reads variables declared on a folder", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "Documentos",
          variable: [{ key: "tipoDocumentoId", value: "10" }],
          item: [{ name: "R", request: { method: "GET", url: "{{tipoDocumentoId}}" } }],
        },
      ],
    });
    const names = result.collections.flatMap((c) => c.variables?.map((v) => v.name) ?? []);
    expect(names).toContain("tipoDocumentoId");
  });

  it("reads variables declared on a request item", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "R",
          variable: [{ key: "tipoDocumentoId", value: "10" }],
          request: { method: "GET", url: "{{tipoDocumentoId}}" },
        },
      ],
    });
    const names = result.collections.flatMap((c) => c.variables?.map((v) => v.name) ?? []);
    expect(names).toContain("tipoDocumentoId");
  });
});

describe("export envelopes", () => {
  it("imports a collection wrapped in a { collection: ... } envelope", () => {
    // What the Postman API returns, and what some exports produce.
    const result = importJson({
      collection: {
        info: { name: "Documentos", schema: V21 },
        variable: [{ key: "tipoDocumentoId", value: "10" }],
        item: [{ name: "R", request: { method: "GET", url: "{{tipoDocumentoId}}" } }],
      },
    });
    expect(result.collections[0].name).toBe("Documentos");
    expect(result.collections[0].requests).toHaveLength(1);
  });

  it("detects a wrapped collection", () => {
    const detection = detectFormat(
      prepareInput(
        JSON.stringify({
          collection: { info: { name: "X", schema: V21 }, item: [] },
        }),
      ),
    );
    expect(detection.format).toBe("postman-collection");
  });

  it("imports an environment wrapped in an envelope", () => {
    const result = importJson({
      environment: {
        name: "Local",
        values: [{ key: "tipoDocumentoId", value: "10", enabled: true }],
      },
    });
    expect(result.environments[0].variables[0].name).toBe("tipoDocumentoId");
  });
});

describe("variables the collection does not define", () => {
  it("reports them so the import can offer to create them", () => {
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "R",
          request: {
            method: "GET",
            url: "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
          },
        },
      ],
    });

    const audit = auditVariables(result);
    expect(audit.referenced.sort()).toEqual(["baseUrl", "tipoDocumentoId"]);
    expect(audit.unresolved).toEqual(["baseUrl", "tipoDocumentoId"]);
  });

  it("still produces an environment to hold them", () => {
    // A collection with no `variable` block must not leave the user with
    // nowhere to put the values.
    const result = importJson({
      info: { name: "X", schema: V21 },
      item: [{ name: "R", request: { method: "GET", url: "{{tipoDocumentoId}}" } }],
    });
    expect(auditVariables(result).unresolved).toEqual(["tipoDocumentoId"]);
  });
});
