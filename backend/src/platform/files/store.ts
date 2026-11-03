// Encrypted clinical file store in PostgreSQL (brief §3.6, §6 Phase 6.2).
//
// Upload: size limit → magic-byte sniff (the declared type is ignored) → ClamAV →
// images re-encoded by sharp (auto-orient, EXIF/GPS and all other metadata dropped,
// HEIC → JPEG, 512 px thumbnail) → each file encrypted with its own 256-bit data key
// (AES-256-GCM per 1 MiB chunk; the data key wrapped by the KEK) → file_objects +
// file_chunks rows in the caller's transaction. SHA-256 is of the stored plaintext.
//
// Download: chunks are decrypted one at a time; each chunk's GCM tag covers its
// position and the chunk count, so reordering, truncation or tampering fails, and the
// whole-file SHA-256 is checked before anything is released. Routes authorize against the owning record (document, report, image),
// never against a bare file id.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Response } from 'express';
import type { Prisma, PrismaClient } from '@prisma/client';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import heicConvert from 'heic-convert';
import { logger } from '../log/logger.ts';
import { AppError } from '../http/errors.ts';
import { open, seal } from '../crypto/secretbox.ts';
import { scan, ScannerUnavailable } from './clamav.ts';
import { uploadFailures } from '../metrics.ts';

type Tx = Prisma.TransactionClient | PrismaClient;

export const MiB = 1024 * 1024;
export const CHUNK_BYTES = 1 * MiB;
/** Largest upload any route accepts (PDF limit); images are checked against their own limit. */
export const MAX_UPLOAD_BYTES = 25 * MiB;
const LIMITS = { image: 20 * MiB, pdf: 25 * MiB } as const;
const THUMB_PX = 512;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic']);
export type StoredMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export interface StoredFile {
  id: string;
  publicId: string;
  mimeType: StoredMime;
  sizeBytes: number;
  sha256: string;
}

export interface StoreInput {
  data: Buffer;
  /** Original name from the client; only used (sanitised) for Content-Disposition. */
  filename: string;
  patientId: string | null;
  hospitalId: string | null;
  createdBy: string;
  /** 'image' accepts photographs only; 'document' accepts PDFs and photographs. */
  accept: 'image' | 'document';
}

const fail = (status: number, code: string, message: string) => {
  uploadFailures.inc({ reason: code });
  return new AppError(status, code, message);
};

/** Detects the real type from the bytes and enforces the allow-list and size limits. */
export async function sniff(data: Buffer, accept: StoreInput['accept']): Promise<string> {
  if (data.length === 0) throw fail(400, 'EMPTY_FILE', 'The file is empty');
  const type = await fileTypeFromBuffer(data);
  const mime = type?.mime ?? 'unknown';
  if (mime === 'application/dicom') {
    throw fail(415, 'UNSUPPORTED_FILE_TYPE', 'DICOM images are not accepted yet. Upload a PDF report or a photograph.');
  }
  const isImage = IMAGE_TYPES.has(mime) || mime === 'image/heif';
  const allowed = isImage || (accept === 'document' && mime === 'application/pdf');
  if (!allowed) {
    throw fail(
      415,
      'UNSUPPORTED_FILE_TYPE',
      accept === 'image'
        ? 'Upload a JPEG, PNG, WebP or HEIC photograph.'
        : 'Upload a PDF or a JPEG, PNG, WebP or HEIC image.',
    );
  }
  const limit = isImage ? LIMITS.image : LIMITS.pdf;
  if (data.length > limit) {
    throw fail(413, 'FILE_TOO_LARGE', `The file is larger than ${limit / MiB} MiB`);
  }
  return mime === 'image/heif' ? 'image/heic' : mime;
}

async function virusCheck(data: Buffer): Promise<void> {
  try {
    const result = await scan(data);
    if (!result.clean) {
      // The signature name is not personal data; the file name may be.
      logger.warn(`upload refused: malware signature ${result.signature}`);
      throw fail(422, 'FILE_REJECTED', 'The file was rejected by the virus scanner and was not stored.');
    }
  } catch (err) {
    if (err instanceof ScannerUnavailable) {
      logger.error(`upload refused: ${err.message}`);
      throw fail(
        503,
        'SCANNER_UNAVAILABLE',
        'Files cannot be checked for viruses right now, so uploads are paused. Please try again later.',
      );
    }
    throw err;
  }
}

/** Re-encodes an image: auto-oriented, every metadata block (EXIF, GPS, XMP, ICC) dropped. */
export async function normalizeImage(
  data: Buffer,
  mime: string,
): Promise<{ data: Buffer; mime: StoredMime; thumbnail: Buffer }> {
  try {
    let input = data;
    let format = mime;
    if (mime === 'image/heic') {
      input = Buffer.from(await heicConvert({ buffer: data, format: 'JPEG', quality: 0.92 }));
      format = 'image/jpeg';
    }
    // sharp writes no metadata unless asked to (no withMetadata/keepExif here).
    const base = sharp(input, { failOn: 'error', limitInputPixels: 80_000_000 }).rotate();
    const out =
      format === 'image/png'
        ? await base.png().toBuffer()
        : format === 'image/webp'
          ? await base.webp({ quality: 90 }).toBuffer()
          : await base.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    const thumbnail = await sharp(out)
      .resize(THUMB_PX, THUMB_PX, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { data: out, mime: format as StoredMime, thumbnail };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw fail(422, 'FILE_UNREADABLE', 'The image could not be read. Upload another copy.');
  }
}

/** Prisma's Bytes wants a Uint8Array over a plain ArrayBuffer. */
const bytes = (b: Buffer) => new Uint8Array(b);

const chunkAad = (publicId: string, chunkNo: number, chunkCount: number) =>
  Buffer.from(`mv-file:v1:${publicId}:${chunkNo}:${chunkCount}`);
const dekContext = (publicId: string) => `file-dek:${publicId}`;

/** Encrypts and inserts one blob (no validation: callers pass validated content). */
async function insertEncrypted(
  db: Tx,
  plain: Buffer,
  meta: {
    filename: string;
    mimeType: StoredMime;
    patientId: string | null;
    hospitalId: string | null;
    createdBy: string;
    parentId?: string;
  },
): Promise<StoredFile> {
  const publicId = `f_${randomBytes(15).toString('base64url')}`;
  const dek = randomBytes(32);
  const wrapped = seal(dek, dekContext(publicId));
  const chunkCount = Math.max(1, Math.ceil(plain.length / CHUNK_BYTES));
  const sha256 = createHash('sha256').update(plain).digest('hex');
  const file = await db.fileObject.create({
    data: {
      publicId,
      hospitalId: meta.hospitalId,
      patientId: meta.patientId,
      filename: safeFilename(meta.filename, meta.mimeType),
      mimeType: meta.mimeType,
      sizeBytes: BigInt(plain.length),
      sha256,
      chunkCount,
      dekCiphertext: bytes(wrapped.ciphertext),
      kekId: wrapped.keyId,
      scanStatus: 'CLEAN',
      createdBy: meta.createdBy,
      ...(meta.parentId && { kind: 'THUMBNAIL', parentId: meta.parentId }),
    },
    select: { id: true },
  });
  const chunks: Prisma.FileChunkCreateManyInput[] = [];
  for (let n = 0; n < chunkCount; n++) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(chunkAad(publicId, n, chunkCount));
    const data = Buffer.concat([cipher.update(plain.subarray(n * CHUNK_BYTES, (n + 1) * CHUNK_BYTES)), cipher.final()]);
    chunks.push({ fileId: file.id, chunkNo: n, iv: bytes(iv), authTag: bytes(cipher.getAuthTag()), data: bytes(data) });
  }
  // One chunk per statement keeps each bind well under protocol limits.
  for (const c of chunks) await db.fileChunk.createMany({ data: [c] });
  dek.fill(0);
  return { id: file.id, publicId, mimeType: meta.mimeType, sizeBytes: plain.length, sha256 };
}

export interface StoredUpload {
  file: StoredFile;
  /** 512 px JPEG preview, for images. */
  thumbnail: StoredFile | null;
}

/** The full upload pipeline. Runs inside the caller's (request) transaction. */
export async function storeUpload(db: Tx, input: StoreInput): Promise<StoredUpload> {
  const mime = await sniff(input.data, input.accept);
  await virusCheck(input.data);
  const meta = {
    filename: input.filename,
    patientId: input.patientId,
    hospitalId: input.hospitalId,
    createdBy: input.createdBy,
  };
  if (mime === 'application/pdf') {
    return { file: await insertEncrypted(db, input.data, { ...meta, mimeType: 'application/pdf' }), thumbnail: null };
  }
  const image = await normalizeImage(input.data, mime);
  const file = await insertEncrypted(db, image.data, { ...meta, mimeType: image.mime });
  const thumbnail = await insertEncrypted(db, image.thumbnail, {
    ...meta,
    filename: `thumbnail-${input.filename}`,
    mimeType: 'image/jpeg',
    parentId: file.id,
  });
  return { file, thumbnail };
}

/**
 * Stores a PDF the server rendered itself (generated clinical documents): encrypted like any
 * upload; no type sniffing or virus scan because the bytes never came from a client.
 */
export function storeGenerated(
  db: Tx,
  input: { data: Buffer; filename: string; patientId: string; hospitalId: string | null; createdBy: string },
): Promise<StoredFile> {
  if (input.data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('storeGenerated: not a PDF');
  return insertEncrypted(db, input.data, { ...input, mimeType: 'application/pdf' });
}

/** Decrypts a stored file chunk by chunk. Throws on any missing or altered chunk. */
export async function* decryptFile(db: Tx, fileId: string): AsyncGenerator<Buffer> {
  const f = await db.fileObject.findFirst({
    where: { id: fileId, deletedAt: null },
    select: { publicId: true, chunkCount: true, dekCiphertext: true, kekId: true, sha256: true },
  });
  if (!f) throw new AppError(404, 'NOT_FOUND', 'File not found');
  const dek = open(f.dekCiphertext, dekContext(f.publicId), f.kekId);
  const hash = createHash('sha256');
  try {
    for (let n = 0; n < f.chunkCount; n++) {
      const c = await db.fileChunk.findUnique({
        where: { fileId_chunkNo: { fileId, chunkNo: n } },
        select: { iv: true, authTag: true, data: true },
      });
      if (!c) throw new Error(`file ${f.publicId}: chunk ${n} missing`);
      // 16-byte tags only: a stored tag cut short would otherwise still verify.
      const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(c.iv), { authTagLength: 16 });
      decipher.setAAD(chunkAad(f.publicId, n, f.chunkCount));
      decipher.setAuthTag(Buffer.from(c.authTag));
      const plain = Buffer.concat([decipher.update(Buffer.from(c.data)), decipher.final()]);
      hash.update(plain);
      yield plain;
    }
    if (hash.digest('hex') !== f.sha256) throw new Error(`file ${f.publicId}: checksum mismatch`);
  } finally {
    dek.fill(0);
  }
}

/** ASCII-only download name with the stored type's extension (no path, quotes or controls). */
export function safeFilename(name: string, mime: string): string {
  const ext =
    mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const base = (name.split(/[\\/]/).pop() ?? '')
    .replace(/\.[^.]*$/, '')
    .normalize('NFKD')
    .replace(/[^\w .-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return `${base || 'document'}.${ext}`;
}

/**
 * Sends a file. Chunks are decrypted one at a time; the body is released by the policy
 * layer only after the request transaction — including its DOWNLOAD access-audit row —
 * commits, so no byte leaves without its audit record (files are ≤ 25 MiB). Headers:
 * the stored type, a safe Content-Disposition, no caching, no sniffing.
 */
export async function sendFile(
  res: Response,
  db: Tx,
  fileId: string,
  opts: { disposition?: 'inline' | 'attachment' } = {},
): Promise<void> {
  const f = await db.fileObject.findFirst({
    where: { id: fileId, deletedAt: null },
    select: { mimeType: true, filename: true },
  });
  if (!f) throw new AppError(404, 'NOT_FOUND', 'File not found');
  const parts: Buffer[] = [];
  for await (const piece of decryptFile(db, fileId)) parts.push(piece);
  const body = Buffer.concat(parts);
  res.status(200);
  res.setHeader('Content-Type', f.mimeType);
  res.setHeader(
    'Content-Disposition',
    `${opts.disposition ?? 'attachment'}; filename="${f.filename}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(body);
}
