/**
 * Reproduces the reported bug: a Postman collection using `{{tipoDocumentoId}}`
 * imports, but the variable is not recognised.
 *
 * Written before the fix so the failure is demonstrated rather than assumed.
 */
import { describe, expect, it } from "vitest";
import { parseImport } from "./detect";
import { collectReferencedVariables } from "./variables";
import type { DetectInput } from "./types";

const V21 = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

/** The shape the user described. */
const COLLECTION = {
  info: { name: "Documentos", schema: V21 },
  variable: [
    { key: "baseUrl", value: "https://api.example.com", type: "string" },
    { key: "tipoDocumentoId", value: "10", type: "string" },
  ],
  item: [
    {
      name: "Get tipo documento",
      request: {
        method: "GET",
        url: "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
        header: [{ key: "X-Tipo-Documento", value: "{{tipoDocumentoId}}" }],
      },
    },
    {
      name: "Create documento",
      request: {
        method: "POST",
        url: "{{baseUrl}}/documentos",
        header: [{ key: "Content-Type", value: "application/json" }],
        body: {
          mode: "raw",
          raw: '{\n  "tipoDocumento": "{{tipoDocumentoId}}",\n  "entidade": "{{entidadeId}}"\n}',
          options: { raw: { language: "json" } },
        },
      },
    },
  ],
};

const input = (json: unknown): DetectInput => ({ text: JSON.stringify(json), json });

describe("Postman collection variables", () => {
  /** The collection's own variables, which need nothing selected to apply. */
  const collectionVariables = (result: { collections: { variables?: { name: string; value: string; enabled: boolean }[] }[] }) =>
    result.collections[0].variables ?? [];

  it("imports the collection variables onto the collection", () => {
    const result = parseImport(input(COLLECTION).text);

    // Not an environment: an environment would have to be selected first.
    expect(result.environments).toHaveLength(0);
    const names = collectionVariables(result).map((v) => v.name);
    expect(names).toContain("baseUrl");
    expect(names).toContain("tipoDocumentoId");
  });

  it("preserves the value of an imported variable", () => {
    const result = parseImport(input(COLLECTION).text);
    const variable = collectionVariables(result).find((v) => v.name === "tipoDocumentoId");
    expect(variable?.value).toBe("10");
    expect(variable?.enabled).toBe(true);
  });

  it("preserves the exact case of a variable name", () => {
    const result = parseImport(input(COLLECTION).text);
    const names = collectionVariables(result).map((v) => v.name);
    expect(names).toContain("tipoDocumentoId");
    expect(names).not.toContain("tipodocumentoid");
  });

  it("keeps the template in the saved request rather than substituting it", () => {
    const result = parseImport(input(COLLECTION).text);
    const request = result.collections[0].requests[0];
    expect(request.url).toBe("{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}");
  });
});

describe("referenced variables", () => {
  it("finds every variable used across a request", () => {
    const result = parseImport(input(COLLECTION).text);
    const referenced = collectReferencedVariables(result);

    expect([...referenced].sort()).toEqual([
      "baseUrl",
      "entidadeId",
      "tipoDocumentoId",
    ]);
  });

  it("finds variables in the URL, headers and body", () => {
    const result = parseImport(input(COLLECTION).text);
    const referenced = collectReferencedVariables(result);

    // baseUrl only appears in URLs, X-Tipo-Documento only in a header,
    // entidadeId only in a body.
    expect(referenced.has("baseUrl")).toBe(true);
    expect(referenced.has("tipoDocumentoId")).toBe(true);
    expect(referenced.has("entidadeId")).toBe(true);
  });

  it("finds variables in params and auth", () => {
    const withParamsAndAuth = {
      info: { name: "X", schema: V21 },
      item: [
        {
          name: "Search",
          request: {
            method: "GET",
            url: {
              raw: "{{baseUrl}}/search?tipo={{tipoDocumentoId}}",
              query: [{ key: "tipo", value: "{{tipoDocumentoId}}" }],
            },
            auth: { type: "bearer", bearer: [{ key: "token", value: "{{authToken}}" }] },
          },
        },
      ],
    };

    const referenced = collectReferencedVariables(parseImport(input(withParamsAndAuth).text));
    expect(referenced.has("tipoDocumentoId")).toBe(true);
    expect(referenced.has("authToken")).toBe(true);
  });

  it("reports which referenced variables the import did not define", () => {
    const result = parseImport(input(COLLECTION).text);
    const referenced = collectReferencedVariables(result);
    // Both places an import defines a name, or every collection variable
    // would be reported as missing.
    const defined = new Set([
      ...result.collections.flatMap((c) => c.variables?.map((v) => v.name) ?? []),
      ...result.environments.flatMap((e) => e.variables.map((v) => v.name)),
    ]);

    const unresolved = [...referenced].filter((name) => !defined.has(name));
    expect(unresolved).toEqual(["entidadeId"]);
  });
});

describe("Postman environment", () => {
  it("imports a value exactly as given", () => {
    const environment = {
      name: "Local",
      values: [{ key: "tipoDocumentoId", value: "10", enabled: true }],
    };
    const result = parseImport(input(environment).text);

    expect(result.environments[0].variables[0]).toMatchObject({
      name: "tipoDocumentoId",
      value: "10",
      enabled: true,
      secret: false,
    });
  });
});
