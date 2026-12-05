import { NotFoundException } from '@nestjs/common';
import { Injectable, StreamableFile } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { config } from '../config';
import { currentUser } from '../common/context';
import { badRequest, notFound } from '../common/errors';
import { DbService } from '../db/db.service';
import { files } from '../db/schema';

export type FileKind = 'image' | 'document' | 'pdf';

const SIGNATURES: { mime: string; ext: string[]; test: (b: Buffer) => boolean }[] = [
  { mime: 'application/pdf', ext: ['.pdf'], test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: ['.png'], test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: ['.jpg', '.jpeg'], test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/webp',
    ext: ['.webp'],
    test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];

const ALLOWED: Record<FileKind, string[]> = {
  image: ['image/png', 'image/jpeg', 'image/webp'],
  document: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'],
  pdf: ['application/pdf'],
};

export interface UploadedFileLike {
  originalname: string;
  buffer: Buffer;
  size: number;
}

/**
 * File storage with content sniffing (the client-supplied MIME type is ignored).
 * STORAGE_DRIVER=disk keeps files under STORAGE_DIR; STORAGE_DRIVER=db keeps the bytes in `files.content`
 * (needed on Vercel, whose disk is read-only and not shared between instances).
 */
const DB_PREFIX = 'db:';

@Injectable()
export class StorageService {
  constructor(private readonly db: DbService) {}

  private root() {
    return resolve(config().STORAGE_DIR);
  }

  /** Is the stored file actually available? (A disk record can outlive its file, e.g. after a storage mishap.) */
  isOnDisk(storageKey: string): boolean {
    if (storageKey.startsWith(DB_PREFIX)) return true; // bytes live in the same row
    const abs = resolve(this.root(), storageKey);
    return abs.startsWith(this.root() + sep) && existsSync(abs);
  }

  /** Content check shared by uploads: size limit and real file type (magic bytes). */
  private sniff(file: UploadedFileLike | undefined, kind: FileKind) {
    if (!file?.buffer?.length) throw badRequest('Please attach a file');
    const max = config().MAX_UPLOAD_MB * 1024 * 1024;
    if (file.size > max || file.buffer.length > max) throw badRequest(`File is larger than ${config().MAX_UPLOAD_MB} MB`);
    const sig = SIGNATURES.find((s) => s.test(file.buffer));
    if (!sig || !ALLOWED[kind].includes(sig.mime)) {
      throw badRequest(`Unsupported file type. Allowed: ${ALLOWED[kind].map((m) => m.split('/')[1]).join(', ')}`);
    }
    return sig;
  }

  static sha256(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
  }

  /** `anonymous` skips recording the uploader (F3 anonymous complaints). */
  async save(file: UploadedFileLike | undefined, kind: FileKind, opts: { anonymous?: boolean } = {}) {
    const sig = this.sniff(file, kind);
    const user = currentUser();
    return this.persist(user.tenantId, file!.buffer, file!.originalname, sig, opts.anonymous ? null : user.userId);
  }

  /**
   * The same person uploading the exact same file again (double click, repeated submission, re-opening a form)
   * gets the copy they already uploaded, as long as `reusable(fileId)` says it isn't used elsewhere.
   */
  async saveOnce(file: UploadedFileLike | undefined, kind: FileKind, reusable: (fileId: string) => Promise<boolean>) {
    const sig = this.sniff(file, kind);
    const user = currentUser();
    const sha = StorageService.sha256(file!.buffer);
    const same = await this.db.tx
      .select({ id: files.id, storageKey: files.storageKey, originalName: files.originalName, mimeType: files.mimeType, size: files.size, sha256: files.sha256, tenantId: files.tenantId, uploadedByUserId: files.uploadedByUserId, createdAt: files.createdAt })
      .from(files)
      .where(and(eq(files.sha256, sha), eq(files.uploadedByUserId, user.userId)));
    for (const f of same) if (this.isOnDisk(f.storageKey) && (await reusable(f.id))) return { ...f, content: undefined, reused: true as const };
    return { ...(await this.persist(user.tenantId, file!.buffer, file!.originalname, sig, user.userId)), reused: false as const };
  }

  /** Files the system creates itself (e.g. salary slip PDFs); no signed-in user needed, runs in the tenant transaction. */
  async saveGenerated(tenantId: string, buffer: Buffer, name: string, mime: 'application/pdf') {
    const sig = SIGNATURES.find((s) => s.mime === mime)!;
    return this.persist(tenantId, buffer, name, sig, null);
  }

  private async persist(tenantId: string, buffer: Buffer, originalName: string, sig: (typeof SIGNATURES)[number], uploadedBy: string | null) {
    const now = new Date();
    const key = `${tenantId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}${sig.ext[0]}`;
    const inDb = config().STORAGE_DRIVER === 'db';
    if (!inDb) {
      const abs = resolve(this.root(), key);
      if (!abs.startsWith(this.root() + sep)) throw badRequest('Invalid storage path');
      await mkdir(resolve(abs, '..'), { recursive: true });
      await writeFile(abs, buffer, { flag: 'wx' });
    }

    const safeName = originalName.replace(/[^\w.\- ()]/g, '_').slice(0, 150) || `file${sig.ext[0]}`;
    const [row] = await this.db.tx
      .insert(files)
      .values({
        tenantId,
        storageKey: inDb ? `${DB_PREFIX}${key}` : key,
        content: inDb ? buffer : null,
        originalName: extname(safeName) ? safeName : `${safeName}${sig.ext[0]}`,
        mimeType: sig.mime,
        size: buffer.length,
        sha256: StorageService.sha256(buffer),
        uploadedByUserId: uploadedBy,
      })
      .returning();
    const { content: _bytes, ...meta } = row!; // never hand the file bytes back to callers/responses
    return meta;
  }

  /** The bytes of a stored file (for attachments). Callers MUST authorise access before calling. */
  async read(fileId: string): Promise<{ buffer: Buffer; name: string; mimeType: string }> {
    const [f] = await this.db.tx.select().from(files).where(eq(files.id, fileId)).limit(1);
    if (!f) throw notFound('File');
    if (f.storageKey.startsWith(DB_PREFIX)) {
      if (!f.content) throw new NotFoundException({ message: 'This file is missing from storage.', code: 'FILE_MISSING' });
      return { buffer: f.content, name: f.originalName, mimeType: f.mimeType };
    }
    const abs = resolve(this.root(), f.storageKey);
    if (!abs.startsWith(this.root() + sep) || !existsSync(abs)) throw new NotFoundException({ message: 'This file is missing from storage.', code: 'FILE_MISSING' });
    const { readFile } = await import('node:fs/promises');
    return { buffer: await readFile(abs), name: f.originalName, mimeType: f.mimeType };
  }

  /** Removes a file record and its bytes. Callers must make sure nothing references it any more. */
  async discard(fileId: string): Promise<void> {
    const [f] = await this.db.tx.delete(files).where(eq(files.id, fileId)).returning({ storageKey: files.storageKey });
    if (!f || f.storageKey.startsWith(DB_PREFIX)) return;
    const abs = resolve(this.root(), f.storageKey);
    if (abs.startsWith(this.root() + sep)) await unlink(abs).catch(() => undefined);
  }

  /** Stream a file. Callers MUST authorise access before calling. */
  async stream(fileId: string, disposition: 'inline' | 'attachment' = 'inline'): Promise<StreamableFile> {
    const [f] = await this.db.tx.select().from(files).where(eq(files.id, fileId)).limit(1);
    if (!f) throw notFound('File');
    const opts = { type: f.mimeType, length: f.size, disposition: `${disposition}; filename="${encodeURIComponent(f.originalName)}"` };
    if (f.storageKey.startsWith(DB_PREFIX)) {
      if (!f.content) throw new NotFoundException({ message: 'This file is missing from storage. Please upload it again.', code: 'FILE_MISSING' });
      return new StreamableFile(f.content, { ...opts, length: f.content.length });
    }
    const abs = resolve(this.root(), f.storageKey);
    if (!abs.startsWith(this.root() + sep)) throw notFound('File');
    // The record exists but the file is gone from storage: say so (a stream error would only give "Bad Request").
    if (!existsSync(abs)) throw new NotFoundException({ message: 'This file is missing from storage. Please upload it again.', code: 'FILE_MISSING' });
    return new StreamableFile(createReadStream(abs), opts);
  }
}
