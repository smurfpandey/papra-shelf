// Inbound upload handling: the browser's multipart body is proxied to Papra
// byte for byte (same boundary, same bytes), so Shelf never buffers or stores
// file content — it only decides whether the request is acceptable first.
//
// Two refusals happen here, both before anything reaches Papra:
//   - a bad or oversized request (missing `file` part, unusable name, too many
//     bytes), so no upload is started for a body we were going to reject anyway;
//   - a byte cap enforced while the body streams through, because a chunked
//     request declares no length up front and would otherwise be a relay for
//     unbounded payloads. The cap also aborts the upstream request.
import { Transform, type Readable } from "node:stream";
import { UPLOAD_FILE_FIELD, UPLOAD_MAX_FILE_BYTES, UploadFileNameSchema } from "../../shared/index.js";

/** A refusal Shelf makes itself (as opposed to a `PapraUpstreamError`): the
 *  upload route turns it into the matching response. */
export class UploadRejected extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UploadRejected";
    this.status = status;
  }
}

// A part header block is a few hundred bytes; anything longer is not a
// single-file part we are willing to look at.
const MAX_PART_HEADER_BYTES = 8 * 1024;
// Boundary, part headers, and closing boundary: the body is always a little
// bigger than the file, so a declared length is checked against the file cap
// plus this slack.
const MAX_MULTIPART_OVERHEAD = 1024;
const HEADER_TERMINATOR = Buffer.from("\r\n\r\n");
const CONTENT_DISPOSITION = /content-disposition:([^\r\n]*)/i;
// Anchored on a parameter boundary so `filename="…"` is never read as the field name.
const FIELD_NAME = /(?:^|;|\s)name="([^"]*)"/i;
const FILENAME = /filename\*?=(?:UTF-8''([^;\r\n]+)|"([^"]*)"|([^;\r\n]*))/i;

export interface UploadedPart {
  /** Validated name of the `file` part: what Papra stores as the document name. */
  fileName: string;
  /** The request stream, rewound to its very first byte (part headers included). */
  body: Readable;
}

/** Refuse an oversized body up front when the client declared its length. The
 *  stream cap is the backstop for the chunked case, where nothing is declared. */
export function rejectOversizedUpload(contentLength: string | undefined): void {
  const declared = Number(contentLength);
  if (!Number.isFinite(declared) || declared <= 0) return;
  if (declared > UPLOAD_MAX_FILE_BYTES + MAX_MULTIPART_OVERHEAD) {
    throw new UploadRejected(413, "file is too large");
  }
}

/** Read the first part's headers, check that it is the `file` part Papra expects
 *  and that its name is usable, then rewind the stream so the body (headers
 *  included) can be forwarded untouched. Only the first part is inspected: an
 *  upload is exactly one file, and skipping parts to find a file would let a
 *  client smuggle anything ahead of it. */
export async function readUploadFilePart(stream: Readable): Promise<UploadedPart> {
  const read = await readPartHeader(stream);
  // The header block is ASCII framing around a UTF-8 filename: decoding as UTF-8
  // keeps the framing intact and yields the name as Papra will read it.
  const disposition = CONTENT_DISPOSITION.exec(
    read.subarray(0, read.indexOf(HEADER_TERMINATOR) + HEADER_TERMINATOR.length).toString("utf8"),
  )?.[1] ?? "";
  if (FIELD_NAME.exec(disposition)?.[1] !== UPLOAD_FILE_FIELD) {
    throw new UploadRejected(400, `expected a "${UPLOAD_FILE_FIELD}" file field`);
  }
  const fileName = UploadFileNameSchema.safeParse(readFilename(disposition));
  if (!fileName.success) throw new UploadRejected(400, "invalid file name");
  // Everything that was read goes back, not just the header block: `read()` hands
  // over the whole buffered chunk, file bytes included, and rewinding only the
  // header would quietly truncate every upload by one read's worth.
  stream.unshift(read);
  return { fileName: fileName.data, body: stream };
}

function readFilename(disposition: string): string {
  const match = FILENAME.exec(disposition);
  if (!match) return "";
  const raw = match[1] ?? match[2] ?? match[3] ?? "";
  // `filename*` is RFC 5987 (UTF-8''percent-encoded); the quoted form is raw.
  if (match[1] !== undefined) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return "";
    }
  }
  return raw.trim();
}

/** Read up to and including the first part's header block, without consuming the
 *  body behind it, and hand back *everything* that was read so the caller can put
 *  it all back. Driven with `read()` rather than `for await`, which would destroy
 *  the stream when the loop stops. */
async function readPartHeader(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const chunk = stream.read() as Buffer | null;
    if (chunk) {
      chunks.push(chunk);
      size += chunk.length;
    } else if (stream.readableEnded) {
      throw new UploadRejected(400, "upload body ended before the file part");
    } else {
      await waitReadable(stream);
    }
    const read = Buffer.concat(chunks, size);
    if (read.includes(HEADER_TERMINATOR)) return read;
    if (size > MAX_PART_HEADER_BYTES) throw new UploadRejected(400, "malformed upload");
  }
}

function waitReadable(stream: Readable): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: Error): void => {
      stream.off("readable", onReadable);
      stream.off("end", onEnd);
      stream.off("error", onError);
      if (error) reject(error);
      else resolve();
    };
    const onReadable = (): void => settle();
    const onEnd = (): void => settle(new UploadRejected(400, "upload body ended before the file part"));
    const onError = (error: Error): void => settle(error);
    stream.once("readable", onReadable);
    stream.once("end", onEnd);
    stream.once("error", onError);
  });
}

/** Pipe the request body into the byte cap. `onLimit` fires the moment the cap
 *  trips, before the stream errors, so the route can abort the upload instead of
 *  waiting for the resulting network failure. */
export function capUploadStream(
  source: Readable,
  onLimit: (error: UploadRejected) => void,
): Readable {
  let forwarded = 0;
  const cap = new Transform({
    transform(chunk, _encoding, callback) {
      forwarded += chunk.length;
      if (forwarded > UPLOAD_MAX_FILE_BYTES) {
        const error = new UploadRejected(413, "file is too large");
        onLimit(error);
        callback(error);
        return;
      }
      callback(null, chunk);
    },
  });
  return source.pipe(cap);
}
