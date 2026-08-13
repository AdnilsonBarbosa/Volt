import { describe, expect, it } from "vitest";
import { baseName, looksLikeZip, readZip, ZipError } from "./zip";

/**
 * Builds a real archive rather than mocking one.
 *
 * Testing a header parser against hand-made bytes is the only way to know it
 * reads what other tools write, so these fixtures are assembled to the format's
 * actual layout — including the deflate path, via the same platform API the
 * reader uses in reverse.
 */

const encoder = new TextEncoder();

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });

  const reader = source.pipeThrough(new CompressionStream("deflate-raw")).getReader();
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

interface Member {
  name: string;
  content: string;
  /** 0 = stored, 8 = deflate. */
  method?: 0 | 8;
}

/** Assembles a zip with local headers, a central directory and an end record. */
async function makeZip(members: Member[]): Promise<Uint8Array> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const member of members) {
    const method = member.method ?? 8;
    const plain = encoder.encode(member.content);
    const stored = method === 0 ? plain : await deflateRaw(plain);
    const name = encoder.encode(member.name);

    const local = new Uint8Array(30 + name.length + stored.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(8, method, true);
    lv.setUint32(14, 0, true); // crc, unchecked by the reader
    lv.setUint32(18, stored.length, true);
    lv.setUint32(22, plain.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    local.set(stored, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, stored.length, true);
    cv.setUint32(24, plain.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, members.length, true);
  ev.setUint16(10, members.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const collection = (name: string) =>
  JSON.stringify({
    info: { name, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    item: [{ name: "ping", request: { method: "GET", url: "https://a.dev/ping" } }],
  });

describe("looksLikeZip", () => {
  it("recognises the local header signature", async () => {
    expect(looksLikeZip(await makeZip([{ name: "a.json", content: "{}" }]))).toBe(true);
  });

  it("rejects plain JSON", () => {
    expect(looksLikeZip(encoder.encode('{"info":{}}'))).toBe(false);
  });

  it("rejects something too short to be anything", () => {
    expect(looksLikeZip(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });
});

describe("readZip", () => {
  it("reads a deflated member back to its original text", async () => {
    const text = collection("Bolsa");
    const zip = await makeZip([{ name: "Bolsa.postman_collection.json", content: text }]);

    const { entries } = await readZip(zip);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("Bolsa.postman_collection.json");
    expect(entries[0].text).toBe(text);
  });

  it("reads a stored member", async () => {
    const zip = await makeZip([{ name: "a.json", content: '{"a":1}', method: 0 }]);
    const { entries } = await readZip(zip);
    expect(entries[0].text).toBe('{"a":1}');
  });

  it("reads a whole export in one pass", async () => {
    const zip = await makeZip([
      { name: "Bolsa.postman_collection.json", content: collection("Bolsa") },
      { name: "Pagamentos.postman_collection.json", content: collection("Pagamentos") },
      { name: "Local.postman_environment.json", content: JSON.stringify({ name: "Local", values: [] }) },
    ]);

    const { entries } = await readZip(zip);
    expect(entries.map((e) => e.name)).toEqual([
      "Bolsa.postman_collection.json",
      "Pagamentos.postman_collection.json",
      "Local.postman_environment.json",
    ]);
  });

  it("keeps members inside folders", async () => {
    const zip = await makeZip([
      { name: "export/collections/Bolsa.json", content: collection("Bolsa") },
    ]);
    const { entries } = await readZip(zip);
    expect(entries).toHaveLength(1);
    expect(baseName(entries[0].name)).toBe("Bolsa.json");
  });

  it("ignores directory entries and archive metadata", async () => {
    const zip = await makeZip([
      { name: "export/", content: "" },
      { name: "__MACOSX/._Bolsa.json", content: "junk" },
      { name: "Bolsa.json", content: collection("Bolsa") },
    ]);

    const { entries } = await readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(["Bolsa.json"]);
  });

  it("ignores files that are not JSON or YAML", async () => {
    const zip = await makeZip([
      { name: "readme.txt", content: "hello" },
      { name: "logo.png", content: "binary-ish" },
      { name: "Bolsa.json", content: collection("Bolsa") },
    ]);

    const { entries } = await readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(["Bolsa.json"]);
  });

  it("reports an unsupported compression method instead of dropping it silently", async () => {
    const zip = await makeZip([{ name: "a.json", content: "{}", method: 0 }]);
    // Rewrite the method in both the local and central records to something odd.
    const view = new DataView(zip.buffer);
    view.setUint16(8, 12, true); // local
    const centralAt = zip.length - 22 - (46 + "a.json".length);
    view.setUint16(centralAt + 10, 12, true);

    const { entries, skipped } = await readZip(zip);
    expect(entries).toHaveLength(0);
    expect(skipped[0].reason).toContain("compression method 12");
  });

  it("refuses something that is not a zip at all", async () => {
    await expect(readZip(encoder.encode("just some text"))).rejects.toBeInstanceOf(ZipError);
  });

  it("refuses an archive with no importable files", async () => {
    const zip = await makeZip([{ name: "readme.txt", content: "nothing here" }]);
    await expect(readZip(zip)).rejects.toBeInstanceOf(ZipError);
  });

  it("survives a truncated archive without throwing on every member", async () => {
    const zip = await makeZip([
      { name: "a.json", content: collection("A") },
      { name: "b.json", content: collection("B") },
    ]);
    // Corrupt the first member's local header so only it is unreadable.
    new DataView(zip.buffer).setUint32(0, 0xdeadbeef, true);

    const { entries, skipped } = await readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(["b.json"]);
    expect(skipped[0]).toMatchObject({ name: "a.json" });
  });
});

describe("baseName", () => {
  it("drops the folders", () => {
    expect(baseName("export/collections/Bolsa.json")).toBe("Bolsa.json");
    expect(baseName("Bolsa.json")).toBe("Bolsa.json");
  });
});
