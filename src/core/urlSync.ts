/**
 * Two-way synchronisation between the URL bar and the Params table.
 *
 * Pure functions, no React and no store: editing the URL rewrites the params
 * rows, editing the rows rewrites the query string. Row identities are reused
 * whenever possible so the table does not lose focus while typing.
 *
 * The backend applies params to the URL again before sending; that merge is
 * idempotent, so the two layers cannot disagree about what gets sent.
 */
import type { KeyValue } from "./types";

interface UrlParts {
  base: string;
  query: string;
  hash: string;
}

/** Splits a URL without requiring it to be absolute (the user types it live). */
export function splitUrl(url: string): UrlParts {
  const hashIndex = url.indexOf("#");
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : "";
  const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;

  const queryIndex = withoutHash.indexOf("?");
  if (queryIndex < 0) return { base: withoutHash, query: "", hash };

  return {
    base: withoutHash.slice(0, queryIndex),
    query: withoutHash.slice(queryIndex + 1),
    hash,
  };
}

function parsePairs(query: string): { key: string; value: string }[] {
  if (query.trim() === "") return [];
  return Array.from(new URLSearchParams(query).entries()).map(([key, value]) => ({
    key,
    value,
  }));
}

function isBlank(row: KeyValue): boolean {
  return row.key.trim() === "" && row.value.trim() === "";
}

/** Appends a single blank row so there is always somewhere to type. */
function withTrailingBlank(rows: KeyValue[], makeRow: () => KeyValue): KeyValue[] {
  if (rows.length > 0 && isBlank(rows[rows.length - 1])) return rows;
  return [...rows, makeRow()];
}

/**
 * Rewrites the params rows from the URL's query string.
 *
 * Enabled rows mirror the URL exactly. Disabled rows are never dropped — they
 * are the user's parked values and simply do not appear in the query string.
 */
export function paramsFromUrl(
  url: string,
  current: KeyValue[],
  makeRow: (key?: string, value?: string) => KeyValue,
): KeyValue[] {
  const pairs = parsePairs(splitUrl(url).query);

  const reusable = current.filter((r) => r.enabled && r.key.trim() !== "");
  const consumed = new Set<string>();

  const synced = pairs.map(({ key, value }) => {
    const match = reusable.find((r) => r.key === key && !consumed.has(r.id));
    if (match) {
      consumed.add(match.id);
      return { ...match, value };
    }
    return makeRow(key, value);
  });

  const parked = current.filter((r) => !r.enabled && !isBlank(r));

  return withTrailingBlank([...synced, ...parked], () => makeRow());
}

/**
 * Rewrites the URL's query string from the params rows.
 * Disabled and unnamed rows are left out.
 */
export function urlFromParams(url: string, params: KeyValue[]): string {
  const { base, hash } = splitUrl(url);
  const active = params.filter((p) => p.enabled && p.key.trim() !== "");

  if (active.length === 0) return `${base}${hash}`;

  const query = active
    .map((p) => `${encodeURIComponent(p.key.trim())}=${encodeURIComponent(p.value)}`)
    .join("&");

  return `${base}?${query}${hash}`;
}
