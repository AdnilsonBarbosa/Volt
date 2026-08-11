/**
 * A local server for exercising the response preview.
 *
 * Volt's own tests cover the parsing and the byte integrity; this is for
 * looking at the result with your eyes. It answers the shapes a real report
 * endpoint returns — including the awkward ones.
 *
 *     node examples/serve-reports.js
 *
 * Then point Volt at http://localhost:8099/ for the index.
 *
 * Node only — no dependencies, nothing installed, nothing left running.
 */
import http from "node:http";
import zlib from "node:zlib";

const PORT = 8099;

/**
 * Builds a valid PDF by hand.
 *
 * Real generators are heavier than this, but the structure is the same: a
 * catalog, a page tree, one content stream per page, and a cross-reference
 * table with byte offsets that have to be correct or nothing will open it.
 */
function buildPdf({ pages = 1, landscape = false, title = "Volt test report" } = {}) {
  const width = landscape ? 842 : 595;
  const height = landscape ? 595 : 842;

  const objects = [];
  const pageIds = [];

  // 1: catalog, 2: page tree, 3: font. Pages start at 4.
  let nextId = 4;
  for (let i = 0; i < pages; i += 1) {
    pageIds.push(nextId);
    nextId += 2; // one page object, one content stream
  }

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds
    .map((id) => `${id} 0 R`)
    .join(" ")}] /Count ${pages} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  pageIds.forEach((pageId, index) => {
    const contentId = pageId + 1;
    const text =
      `BT /F1 24 Tf 60 ${height - 90} Td (${title}) Tj ET\n` +
      `BT /F1 12 Tf 60 ${height - 130} Td (Page ${index + 1} of ${pages}) Tj ET\n` +
      // A drawn rectangle, so a rendering failure is obvious at a glance.
      `0.35 0.55 0.94 rg 60 ${height - 200} 200 40 re f\n`;

    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${text.length} >>\nstream\n${text}endstream`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets = [];

  for (let id = 1; id < objects.length; id += 1) {
    if (!objects[id]) continue;
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }

  const xrefStart = pdf.length;
  const count = objects.length;

  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id += 1) {
    const offset = offsets[id] ?? 0;
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}

/** A tiny valid PNG — a red square, drawn by hand rather than encoded. */
function buildPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });

  const crc32 = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };

  const size = 64;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour

  // One filter byte then RGB per pixel, per row.
  const raw = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = 220;
      raw[p + 1] = 80;
      raw[p + 2] = 70;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const ROUTES = {
  "/report/single": () => ({
    body: buildPdf({ pages: 1, title: "Single page" }),
    headers: { "Content-Type": "application/pdf" },
  }),

  "/report/ten": () => ({
    body: buildPdf({ pages: 10, title: "Ten pages" }),
    headers: { "Content-Type": "application/pdf" },
  }),

  "/report/large": () => ({
    body: buildPdf({ pages: 250, title: "Large report" }),
    headers: { "Content-Type": "application/pdf" },
  }),

  "/report/landscape": () => ({
    body: buildPdf({ pages: 2, landscape: true, title: "Landscape" }),
    headers: { "Content-Type": "application/pdf" },
  }),

  // `response()->download($path)`
  "/report/attachment": () => ({
    body: buildPdf({ pages: 3, title: "Attachment" }),
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="certificado.pdf"',
    },
  }),

  // `response()->file($path)`
  "/report/inline": () => ({
    body: buildPdf({ pages: 2, title: "Inline" }),
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="relatorio.pdf"',
    },
  }),

  // An accented name, which needs the RFC 5987 form.
  "/report/accented": () => ({
    body: buildPdf({ pages: 1, title: "Equivalência" }),
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition":
        "attachment; filename=\"equivalencia.pdf\"; filename*=UTF-8''pedido%20equival%C3%AAncia.pdf",
    },
  }),

  // `return response($pdf)` with no header set: the marker has to carry it.
  "/report/mislabelled": () => ({
    body: buildPdf({ pages: 1, title: "Mislabelled" }),
    headers: { "Content-Type": "text/html; charset=utf-8" },
  }),

  "/report/broken": () => ({
    body: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0x01, 0xff, 0xfe]),
    headers: { "Content-Type": "application/pdf" },
  }),

  "/image/png": () => ({
    body: buildPng(),
    headers: { "Content-Type": "image/png" },
  }),

  "/file/spreadsheet": () => ({
    // A ZIP header, which is what an xlsx really is.
    body: Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256)),
    ]),
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="relatorio.xlsx"',
    },
  }),

  "/json": () => ({
    body: Buffer.from(JSON.stringify({ ok: true, items: [1, 2, 3] }, null, 2)),
    headers: { "Content-Type": "application/json" },
  }),
};

const server = http.createServer((request, response) => {
  const path = (request.url ?? "/").split("?")[0];

  if (path === "/" || path === "/index") {
    const list = Object.keys(ROUTES)
      .map((route) => `  http://localhost:${PORT}${route}`)
      .join("\n");
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    response.end(`Volt preview fixtures\n\n${list}\n`);
    return;
  }

  const route = ROUTES[path];
  if (!route) {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "No such fixture", path }));
    return;
  }

  const { body, headers } = route();
  response.writeHead(200, { ...headers, "Content-Length": body.length });
  response.end(body);
});

server.listen(PORT, () => {
  console.log(`Volt preview fixtures on http://localhost:${PORT}`);
  console.log("Open that URL in Volt for the list of routes. Ctrl+C to stop.");
});
