// Archives ZIP sans compression, écrites et lues ici même : sauvegarde de la
// bibliothèque. Les fichiers restent des Blob, jamais tous en mémoire à la fois.

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

async function crcOf(blob) {
  let crc = 0xffffffff;
  const STEP = 4 * 1024 * 1024;
  for (let at = 0; at < blob.size; at += STEP) {
    const bytes = new Uint8Array(await blob.slice(at, at + STEP).arrayBuffer());
    for (let i = 0; i < bytes.length; i += 1) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const MAX_SIZE = 0xffffffff; // au-delà de 4 Go, il faudrait un autre format

function record(size, fill) {
  const view = new DataView(new ArrayBuffer(size));
  fill(view);
  return view.buffer;
}

/** `entries` : [{ name, blob }]. Retourne le Blob de l'archive. */
export async function writeZip(entries, { type = "application/zip", onProgress } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  let done = 0;
  for (const { name, blob } of entries) {
    const label = encoder.encode(name);
    const crc = await crcOf(blob);
    const common = (view, at) => {
      view.setUint16(at, 20, true); // version nécessaire
      view.setUint16(at + 2, 0x0800, true); // noms en UTF-8
      view.setUint16(at + 4, 0, true); // sans compression
      view.setUint32(at + 6, 0x00210000, true); // 1er janvier 1980 : pas de date
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, blob.size, true);
      view.setUint32(at + 18, blob.size, true);
      view.setUint16(at + 22, label.length, true);
    };
    parts.push(
      record(30, (view) => {
        view.setUint32(0, 0x04034b50, true);
        common(view, 4);
      }),
      label,
      blob
    );
    const at = offset;
    central.push(
      record(46, (view) => {
        view.setUint32(0, 0x02014b50, true);
        view.setUint16(4, 20, true);
        common(view, 6);
        view.setUint32(42, at, true);
      }),
      label
    );
    offset += 30 + label.length + blob.size;
    if (offset > MAX_SIZE) throw new Error("La bibliothèque dépasse 4 Go : elle ne tient pas dans une seule sauvegarde.");
    done += 1;
    onProgress?.(done / entries.length);
  }
  const directory = new Blob(central);
  const end = record(22, (view) => {
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, entries.length, true);
    view.setUint16(10, entries.length, true);
    view.setUint32(12, directory.size, true);
    view.setUint32(16, offset, true);
  });
  return new Blob([...parts, directory, end], { type });
}

// Fichier compressé d'une archive venue d'ailleurs (Word, EPUB). La taille est
// surveillée : une archive piégée peut se déplier en milliers de Go.
const MAX_INFLATED = 200 * 1024 * 1024;
async function inflate(blob, budget) {
  const reader = blob.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(parts);
    budget.left -= value.length;
    if (budget.left < 0) {
      reader.cancel().catch(() => {});
      throw new Error("Archive trop volumineuse.");
    }
    parts.push(value);
  }
}

/**
 * Retourne Map(nom → Blob). Refuse tout ce qui n'est pas une archive saine.
 * `wanted(nom)` : accepte aussi les fichiers compressés, pour ces noms-là.
 */
export async function readZip(blob, { wanted = null } = {}) {
  const budget = { left: MAX_INFLATED };
  const bad = () => new Error("Fichier de sauvegarde illisible.");
  const tailStart = Math.max(0, blob.size - 22 - 0xffff);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw bad();
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (start + size > blob.size) throw bad();
  const directory = new DataView(await blob.slice(start, start + size).arrayBuffer());
  const files = new Map();
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > directory.byteLength || directory.getUint32(at, true) !== 0x02014b50) throw bad();
    const method = directory.getUint16(at + 10, true);
    const length = directory.getUint32(at + 20, true);
    const nameLength = directory.getUint16(at + 28, true);
    const extra = directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
    const local = directory.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength));
    if (wanted && !wanted(name)) {
      at += 46 + nameLength + extra;
      continue;
    }
    if ((method !== 0 && !(wanted && method === 8)) || local + 30 > start) throw bad();
    const header = new DataView(await blob.slice(local, local + 30).arrayBuffer());
    const from = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (from + length > start) throw bad();
    const data = blob.slice(from, from + length);
    files.set(name, method === 8 ? await inflate(data, budget) : data);
    at += 46 + nameLength + extra;
  }
  return files;
}
