// Reading a response body up to a size limit, and turning its bytes into text.

const SNIFF_BYTES = 4096;
const HEADER_CHARSET = /;\s*charset\s*=\s*["']?([^"';\s]+)/i;
// Covers `<meta charset>` and the `content="...; charset=..."` of `http-equiv`.
const META_CHARSET = /<meta\s[^>]*?charset\s*=\s*["']?\s*([^"'/>;\s]+)/i;

/** Stops reading, and cancels the body, as soon as it is longer than `maxBytes`. */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  if (!body) return { ok: true, bytes: new Uint8Array() };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return { ok: false };
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function bomCharset(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

function decoderFor(label: string): TextDecoder {
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder();
  }
}

/** Charset: the header, else a `<meta>` near the top, else a BOM, else UTF-8. */
export function decodeText(bytes: Uint8Array, contentType: string | null): string {
  const head = () => new TextDecoder('latin1').decode(bytes.subarray(0, SNIFF_BYTES));
  const label =
    HEADER_CHARSET.exec(contentType ?? '')?.[1] ??
    META_CHARSET.exec(head())?.[1] ??
    bomCharset(bytes) ??
    'utf-8';

  const decoder = decoderFor(label);
  const text = decoder.decode(bytes);
  // windows-1258 writes tone marks as separate characters; compose them like other pages do.
  return decoder.encoding === 'windows-1258' ? text.normalize('NFC') : text;
}
