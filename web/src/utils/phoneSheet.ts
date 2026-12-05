/*
 * Phone numbers from a file the admin uploads: .csv / .txt, or an Excel .xlsx (read in the browser:
 * an .xlsx is a zip of XML files, unzipped with the built-in DecompressionStream). Old .xls isn't read.
 */

/** "+91 98765 43210", "9876543210", "919876543210", "09876543210" → "+919876543210"; anything else → null. */
export function toIndianPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91") && /^[6-9]/.test(digits.slice(2))) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) return `+91${digits.slice(1)}`;
  return null;
}

/** All Indian mobile numbers in a piece of text (deduplicated, in order). */
export function phonesInText(text: string): string[] {
  const found = text.match(/\+?\d(?:[ -]?\d){9,13}/g) ?? [];
  return [...new Set(found.map(toIndianPhone).filter((p): p is string => !!p))];
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Text of the XML parts of an .xlsx that hold cell values (shared strings + sheets). */
async function xlsxText(buf: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  // End of central directory record (search backwards for its signature).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This file isn't a valid Excel (.xlsx) file.");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const parts: string[] = [];
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!(name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(name))) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    const data = method === 0 ? raw : method === 8 ? await inflateRaw(raw) : null;
    if (data) parts.push(decoder.decode(data).replace(/<[^>]+>/g, "\n"));
  }
  return parts.join("\n");
}

export async function phonesFromFile(file: File): Promise<string[]> {
  const name = file.name.toLowerCase();
  if (file.size > 5 * 1024 * 1024) throw new Error("The file is too large (5 MB at most).");
  if (name.endsWith(".xls")) throw new Error("Save the sheet as .xlsx or .csv and upload again.");
  const text = name.endsWith(".xlsx") ? await xlsxText(await file.arrayBuffer()) : await file.text();
  return phonesInText(text);
}
