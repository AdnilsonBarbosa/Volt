/**
 * Reading a ZIP archive, so an export can be imported as it was downloaded.
 *
 * Postman's *Export Data* produces a zip holding one JSON per collection and
 * one per environment. Making the user unzip it first is a step that exists
 * only because the importer could not read the container.
 *
 * There is no dependency here on purpose. The two compression methods a real
 * export uses are *stored* and *deflate*, and the webview already has
 * `DecompressionStream("deflate-raw")` — so this is a header parser plus a call
 * to something the platform provides, rather than a library to audit and carry.
 *
 * Nothing is executed and nothing is written: bytes in, named text out.
 */

/** Enough for any export; a stricter bound than "whatever is in the file". */
const MAX_ENTRIES = 500;

/** Guards against an archive that expands far beyond its own size. */
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** ZIP64 marks sizes it cannot hold with this sentinel. */
const ZIP64_SENTINEL = 0xffffffff;

export interface ZipEntry {
  /** Path inside the archive, as stored. */
  name: string;
  text: string;
}

export interface ZipReadResult {
  entries: ZipEntry[];
  /** Files skipped, with why — never silent. */
  skipped: { name: string; reason: string }[];
}

export class ZipError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "ZipError";
  }
}

/** The local-file-header signature every zip starts with. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

/**
 * The end-of-central-directory record, searched from the back.
 *
 * It sits at the end unless the archive carries a comment, which is why this
 * scans rather than reading a fixed offset.
 */
function findEndRecord(view: DataView): number | null {
  const shortest = 22;
  const furthest = Math.min(view.byteLength, shortest + 0xffff);

  for (let back = shortest; back <= furthest; back += 1) {
    const at = view.byteLength - back;
    if (at < 0) break;
    if (view.getUint32(at, true) === EOCD_SIGNATURE) return at;
  }
  return null;
}

/**
 * Inflates a raw deflate stream using the platform's own decompressor.
 *
 * Built from a `ReadableStream` rather than `Blob.stream()`, and drained with a
 * reader rather than `Response` — those two exist in the webview but not in
 * every test environment, and code that cannot be tested is not worth shipping.
 */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new ZipError(
      "This build cannot decompress zip files.",
      "Unzip the export and choose the JSON files instead.",
    );
  }

  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });

  const reader = source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Files worth importing; everything else is reported as skipped. */
function isInteresting(name: string): boolean {
  if (name.endsWith("/")) return false;
  // Archive utilities on macOS add a parallel tree of metadata.
  if (name.startsWith("__MACOSX/") || name.split("/").pop()?.startsWith("._")) return false;
  return /\.(json|yaml|yml)$/i.test(name);
}

/**
 * Extracts every importable file from an archive.
 *
 * A single unreadable member is skipped with a reason rather than failing the
 * whole archive — one odd file must not cost the user the other nineteen.
 */
export async function readZip(bytes: Uint8Array): Promise<ZipReadResult> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEndRecord(view);

  if (end === null) {
    throw new ZipError(
      "This does not look like a zip file.",
      "If it came from Postman, choose the exported JSON files instead.",
    );
  }

  const count = view.getUint16(end + 10, true);
  const directoryOffset = view.getUint32(end + 16, true);

  if (directoryOffset === ZIP64_SENTINEL || count === 0xffff) {
    throw new ZipError(
      "This zip uses the ZIP64 format, which Fogo does not read.",
      "Unzip it and choose the files instead.",
    );
  }

  const entries: ZipEntry[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let at = directoryOffset;

  for (let index = 0; index < Math.min(count, MAX_ENTRIES); index += 1) {
    if (at + 46 > view.byteLength) break;
    if (view.getUint32(at, true) !== CENTRAL_SIGNATURE) break;

    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);

    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if (!isInteresting(name)) continue;

    if (compressedSize === ZIP64_SENTINEL || uncompressedSize === ZIP64_SENTINEL) {
      skipped.push({ name, reason: "too large for the zip format Fogo reads" });
      continue;
    }

    total += uncompressedSize;
    if (total > MAX_TOTAL_BYTES) {
      skipped.push({ name, reason: "the archive expands beyond 100 MB" });
      break;
    }

    // The central directory records where the member starts, but the name and
    // extra fields are repeated in the local header and may differ in length.
    if (localOffset + 30 > view.byteLength || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
      skipped.push({ name, reason: "its entry in the archive is damaged" });
      continue;
    }

    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(start, start + compressedSize);

    try {
      let plain: Uint8Array;
      if (method === 0) {
        plain = data;
      } else if (method === 8) {
        plain = await inflateRaw(data);
      } else {
        skipped.push({ name, reason: `compression method ${method} is not supported` });
        continue;
      }
      entries.push({ name, text: decoder.decode(plain) });
    } catch {
      skipped.push({ name, reason: "it could not be decompressed" });
    }
  }

  if (entries.length === 0 && skipped.length === 0) {
    throw new ZipError(
      "The zip holds no JSON or YAML files.",
      "A Postman export contains one .json per collection and environment.",
    );
  }

  return { entries, skipped };
}

/** The name without its folders, for display and format detection. */
export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}
