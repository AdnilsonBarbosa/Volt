/**
 * What may appear in something Volt hands out.
 *
 * The counterpart of `security.rs`, for artefacts produced in the frontend:
 * generated code, exported scripts and documentation. All of those get pasted
 * into tickets, chat windows and repositories, so a literal credential must
 * never survive into one.
 *
 * The rule is deliberately in one file so the answer cannot differ between a
 * cURL script and an HTML document.
 *
 * This is about *generated* artefacts. Volt's own backup format is data, not a
 * handout: it keeps what the user typed, and it is secret *variables* — the
 * supported way to hold a credential — whose values it refuses to write.
 */
import { placeholderFor } from "./codegen/normalize";
import { looksSensitive } from "./import/types";
import type { AuthConfig, KeyValue } from "./types";

/** What a withheld value reads as in prose. */
export const WITHHELD = "(not shown)";

/** `{{name}}` is a reference, not a credential, so it is always printable. */
export const isTemplate = (value: string): boolean => /\{\{\s*[\w.-]+\s*\}\}/.test(value);

/**
 * Whether a value can be printed as-is.
 *
 * Returns [`WITHHELD`] when the key looks like a credential and the value is a
 * literal — the same test the import audit uses, so the two agree about what
 * counts as sensitive.
 */
export function safeValue(key: string, value: string): string {
  if (value === "") return "";
  if (isTemplate(value)) return value;
  return looksSensitive(key) ? WITHHELD : value;
}

/**
 * Swaps literal credentials for named placeholders.
 *
 * `safeValue` decides *whether* to print; this decides *what* to print
 * instead, so a generated command stays runnable once the reader substitutes
 * their own value.
 */
export function placeholderRows(rows: KeyValue[]): KeyValue[] {
  return rows.map((row) =>
    safeValue(row.key, row.value) === WITHHELD
      ? { ...row, value: placeholderFor(row.key) }
      : row,
  );
}

/** The same, for the credentials an auth config carries. */
export function placeholderAuth(auth: AuthConfig): AuthConfig {
  const swap = (field: string, value: string) =>
    safeValue(field, value) === WITHHELD ? placeholderFor(field) : value;

  return {
    ...auth,
    password: swap("password", auth.password),
    token: swap("token", auth.token),
    apiKeyValue: swap("apiKeyValue", auth.apiKeyValue),
    // The OAuth 2.0 client secret is a credential like the others, and it is
    // the one that would otherwise reach a shared document in full.
    ...(auth.oauth2
      ? { oauth2: { ...auth.oauth2, clientSecret: swap("clientSecret", auth.oauth2.clientSecret) } }
      : {}),
  };
}

/** True when anything in the request had to be replaced. */
export function hasLiteralCredentials(rows: KeyValue[], auth: AuthConfig): boolean {
  const replaced = (key: string, value: string) => safeValue(key, value) === WITHHELD;
  return (
    rows.some((row) => replaced(row.key, row.value)) ||
    replaced("password", auth.password) ||
    replaced("token", auth.token) ||
    replaced("apiKeyValue", auth.apiKeyValue) ||
    replaced("clientSecret", auth.oauth2?.clientSecret ?? "")
  );
}
