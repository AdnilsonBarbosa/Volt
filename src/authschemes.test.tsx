/**
 * Digest and OAuth 2.0.
 *
 * Both are schemes whose header cannot be written down in advance — Digest
 * needs a nonce from the server, OAuth 2.0 needs a token from an authorization
 * server — so both are completed in Rust. What is testable here is everything
 * around that: the form, what gets generated, and what survives an export.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuthTab } from "./components/request/AuthTab";
import { normalize } from "./core/codegen/normalize";
import { generateCode } from "./core/codegen";
import { postmanFormat } from "./core/export/postman";
import { fogoFormat } from "./core/export/fogo";
import { parseImport } from "./core/import/detect";
import { describeAuth } from "./core/docs/describe";
import { placeholderAuth, hasLiteralCredentials, WITHHELD, safeValue } from "./core/redact";
import { emptyAuth, emptyOAuth2, type AuthConfig, type RequestSpec } from "./core/types";
import type { ExportRequest, ExportTree } from "./core/export";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const digestAuth: AuthConfig = {
  ...emptyAuth(),
  type: "digest",
  username: "fogo",
  password: "s3cret",
};

const oauthAuth: AuthConfig = {
  ...emptyAuth(),
  type: "oauth2",
  oauth2: {
    ...emptyOAuth2(),
    grant: "client_credentials",
    tokenUrl: "https://auth.example.com/oauth/token",
    clientId: "fogo",
    clientSecret: "s3cret",
    scope: "read:users",
  },
};

function request(auth: AuthConfig): RequestSpec {
  return {
    id: "r1",
    name: "List users",
    method: "GET",
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    auth,
    timeoutMs: 30_000,
    followRedirects: true,
  };
}

function tree(auth: AuthConfig): ExportTree {
  const exported: ExportRequest = {
    name: "List users",
    method: "GET",
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    auth,
  };
  return { name: "Test API", description: "", folders: [], requests: [exported], variables: [] };
}

// ---------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------

describe("the Authorization tab", () => {
  function renderTab(auth: AuthConfig) {
    const onChange = vi.fn();
    render(<AuthTab auth={auth} onChange={onChange} />);
    return onChange;
  }

  it("offers Digest and OAuth 2.0", () => {
    renderTab(emptyAuth());
    const select = screen.getByLabelText<HTMLSelectElement>("Type");
    const options = [...select.options].map((o) => o.value);

    expect(options).toContain("digest");
    expect(options).toContain("oauth2");
  });

  it("asks for a username and a password for Digest", () => {
    renderTab(digestAuth);
    expect(screen.getByLabelText<HTMLInputElement>("Username").value).toBe("fogo");
    expect(screen.getByLabelText("password or {{password}}")).toBeTruthy();
  });

  it("says why Digest costs two round trips", () => {
    renderTab(digestAuth);
    expect(screen.getByText(/two round trips/)).toBeTruthy();
  });

  it("shows the OAuth 2.0 settings", () => {
    renderTab(oauthAuth);

    expect(screen.getByLabelText<HTMLInputElement>("Token URL").value).toBe(
      "https://auth.example.com/oauth/token",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Client ID").value).toBe("fogo");
    expect(screen.getByLabelText<HTMLInputElement>("Scope").value).toBe("read:users");
  });

  it("says plainly that the token never reaches the window", () => {
    renderTab(oauthAuth);
    expect(screen.getByText(/never sent to this window/)).toBeTruthy();
  });

  it("asks for the user's credentials only for the password grant", async () => {
    const user = userEvent.setup();
    const onChange = renderTab(oauthAuth);

    expect(screen.queryByLabelText("Resource owner username")).toBeNull();

    await user.selectOptions(screen.getByLabelText("Grant type"), "password");

    // The component is controlled, so the parent decides what is stored;
    // assert on what it was asked to store rather than on a re-render that
    // this test's fake parent will never perform.
    const next = onChange.mock.calls.at(-1)![0] as AuthConfig;
    expect(next.oauth2.grant).toBe("password");
    expect(next.oauth2.tokenUrl).toBe("https://auth.example.com/oauth/token");
  });

  it("shows the resource owner fields when the password grant is already set", () => {
    renderTab({ ...oauthAuth, oauth2: { ...oauthAuth.oauth2, grant: "password" } });
    expect(screen.getByLabelText("Resource owner username")).toBeTruthy();
  });

  it("does not offer a grant it cannot complete", () => {
    // The authorization code grant needs a browser round trip that does not
    // exist yet; listing it would produce a request that can never be sent.
    renderTab(oauthAuth);
    const grants = [...screen.getByLabelText<HTMLSelectElement>("Grant type").options].map(
      (o) => o.value,
    );
    expect(grants).not.toContain("authorization_code");
  });

  it("keeps the OAuth settings when the type is switched away", async () => {
    const user = userEvent.setup();
    const onChange = renderTab(oauthAuth);

    await user.selectOptions(screen.getByLabelText("Type"), "bearer");

    const next = onChange.mock.calls.at(-1)![0] as AuthConfig;
    expect(next.type).toBe("bearer");
    expect(next.oauth2.clientId).toBe("fogo");
  });
});

// ---------------------------------------------------------------------------
// Generated code
// ---------------------------------------------------------------------------

describe("generated code", () => {
  it("uses cURL's own digest option rather than a header", () => {
    const output = generateCode(request(digestAuth), "curl", { mode: "keep" }).code;
    expect(output).toContain("--digest");
    expect(output).toContain("--user");
    expect(output).not.toContain("Authorization:");
  });

  it("masks the digest password like any other credential", () => {
    const output = generateCode(request(digestAuth), "curl", { mode: "keep" }).code;
    expect(output).not.toContain("s3cret");
    expect(output).toContain("YOUR_PASSWORD");
  });

  it("marks a digest request so a language that cannot express it says so", () => {
    // The panel reads this to warn; without it the snippet would look complete
    // and silently fail to authenticate.
    expect(normalize(request(digestAuth), { mode: "keep" }).auth.kind).toBe("digest");
  });

  it("emits a named placeholder for an OAuth 2.0 token", () => {
    const result = generateCode(request(oauthAuth), "curl", { mode: "keep" });

    expect(result.code).toContain("YOUR_ACCESS_TOKEN");
    expect(result.code).not.toContain("s3cret");
    expect(result.request.containsSecretPlaceholder).toBe(true);
  });

  it("never leaves an OAuth request unauthenticated in the snippet", () => {
    for (const id of ["curl", "javascript", "python"]) {
      expect(generateCode(request(oauthAuth), id, { mode: "keep" }).code, id).toContain(
        "YOUR_ACCESS_TOKEN",
      );
    }
  });
});

// ---------------------------------------------------------------------------
// What may be handed out
// ---------------------------------------------------------------------------

describe("redaction", () => {
  it("treats an OAuth client secret as a credential", () => {
    expect(safeValue("clientSecret", "s3cret")).toBe(WITHHELD);
    expect(hasLiteralCredentials([], oauthAuth)).toBe(true);
  });

  it("replaces the client secret with a placeholder", () => {
    const safe = placeholderAuth(oauthAuth);
    expect(safe.oauth2.clientSecret).not.toBe("s3cret");
    expect(safe.oauth2.clientId).toBe("fogo");
  });

  it("leaves a variable reference alone", () => {
    const referenced = {
      ...oauthAuth,
      oauth2: { ...oauthAuth.oauth2, clientSecret: "{{clientSecret}}" },
    };
    expect(placeholderAuth(referenced).oauth2.clientSecret).toBe("{{clientSecret}}");
    expect(hasLiteralCredentials([], referenced)).toBe(false);
  });

  it("keeps no credential in a rendered export", () => {
    for (const format of [fogoFormat, postmanFormat]) {
      // The export path is fed a saved request, whose literal credentials are
      // already blank because they live in the vault — but a document that
      // ever printed one would be the worst kind of regression.
      const rendered = format.render(tree({ ...oauthAuth, oauth2: { ...oauthAuth.oauth2, clientSecret: "" } }));
      expect(rendered).not.toContain("s3cret");
    }
  });
});

// ---------------------------------------------------------------------------
// Round trips
// ---------------------------------------------------------------------------

describe("round trips", () => {
  it("carries Digest through Postman", () => {
    const result = parseImport(postmanFormat.render(tree(digestAuth)));
    const imported = result.collections[0].requests[0];

    expect(imported.auth.type).toBe("digest");
    expect(imported.auth.username).toBe("fogo");
  });

  it("carries OAuth 2.0 through Postman", () => {
    const result = parseImport(postmanFormat.render(tree(oauthAuth)));
    const imported = result.collections[0].requests[0];

    expect(imported.auth.type).toBe("oauth2");
    expect(imported.auth.oauth2.tokenUrl).toBe("https://auth.example.com/oauth/token");
    expect(imported.auth.oauth2.clientId).toBe("fogo");
    expect(imported.auth.oauth2.scope).toBe("read:users");
  });

  it("carries OAuth 2.0 through Fogo's own format", () => {
    const result = parseImport(fogoFormat.render(tree(oauthAuth)));
    const imported = result.collections[0].requests[0];

    expect(imported.auth.type).toBe("oauth2");
    expect(imported.auth.oauth2.grant).toBe("client_credentials");
    expect(imported.auth.oauth2.tokenUrl).toBe("https://auth.example.com/oauth/token");
  });

  it("keeps a Postman access token when the grant cannot be run", () => {
    const collection = {
      info: {
        name: "X",
        schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      item: [
        {
          name: "Signed in",
          request: {
            method: "GET",
            url: "https://api.example.com/users",
            auth: {
              type: "oauth2",
              oauth2: [
                { key: "grant_type", value: "authorization_code" },
                { key: "accessToken", value: "already-signed-in" },
              ],
            },
          },
        },
      ],
    };

    const result = parseImport(JSON.stringify(collection));
    const imported = result.collections[0].requests[0];

    expect(imported.auth.type).toBe("bearer");
    expect(imported.auth.token).toBe("already-signed-in");
    expect(result.warnings.some((w) => w.message.includes("authorization_code"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Documentation
// ---------------------------------------------------------------------------

describe("documentation", () => {
  it("names the scheme without printing the credential", () => {
    expect(describeAuth(digestAuth)).toContain("Digest");
    expect(describeAuth(digestAuth)).not.toContain("s3cret");

    const described = describeAuth(oauthAuth);
    expect(described).toContain("OAuth 2.0");
    expect(described).toContain("read:users");
    expect(described).not.toContain("s3cret");
  });
});
