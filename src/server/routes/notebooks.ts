/** Explicitly approved PDF files only. Never scan a private folder or write to originals. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, basename } from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { notebookConnectSchema, notebookUpdateSchema, type ConnectedNotebook } from '../../shared/notebooks';
import { body, type RouteContext } from '../http';
import { courses, documentPages, documents, settings } from '../db/schema';
import { extractPdfPages, pageHasText, reindexDocument, refreshTextStatus, saveUpload } from '../materials/store';
const KEY = 'notebooks.connections.v1';
export function registerNotebookRoutes(app: Hono, ctx: RouteContext) {
  const { db, dataDir, now, queue } = ctx;
  const read = (): ConnectedNotebook[] => JSON.parse(db.select().from(settings).where(eq(settings.key, KEY)).get()?.value ?? '[]');
  const write = (rows: ConnectedNotebook[]) => db.insert(settings).values({ key: KEY, value: JSON.stringify(rows) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(rows) } }).run();
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> { const p = chain.then(fn); chain = p.catch(() => {}); return p; }
  async function approvedPath(folder: string, file: string) {
    if (!isAbsolute(folder) || isAbsolute(file) || !file.toLowerCase().endsWith('.pdf')) throw new Error('Choose an absolute backup folder and a relative PDF file name.');
    const root = await realpath(folder);
    const path = await realpath(resolve(root, file));
    const rel = relative(root, path);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('PDF must stay inside the approved folder.');
    return path;
  }
  function course(id: number) { if (!db.select().from(courses).where(eq(courses.id, id)).get()) throw new HTTPException(400, { message: 'Choose an existing course.' }); }
  async function syncOne(n: ConnectedNotebook) {
    n.lastChecked = now().toISOString();
    try {
      const path = await approvedPath(n.folder, n.file);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.size > 150 * 1024 * 1024) throw new Error('Use a PDF smaller than 150 MB.');
        if (Date.now() - before.mtimeMs < 2000) throw new Error('Backup is still changing; will retry.');
        bytes = await handle.readFile();
        const after = await handle.stat();
        const current = await stat(path);
        if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || current.ino !== after.ino) throw new Error('Backup changed during reading; will retry.');
      } finally { await handle.close(); }
      const hash = createHash('sha256').update(bytes).digest('hex');
      let existing = n.documentId ? db.select().from(documents).where(eq(documents.id, n.documentId)).get() : undefined;
      if (!existing) {
        // The same PDF may already be in the Library (imported by hand): adopt it instead of importing a duplicate.
        const same = db.select().from(documents).where(and(eq(documents.courseId, n.courseId), eq(documents.sha256, hash))).get();
        if (same) {
          existing = same;
          n.documentId = same.id;
          n.hash = hash;
        }
      }
      if (hash !== n.hash || !existing) {
        // Extract before replacing the previous usable index. Failed PDFs leave it intact.
        const pages = await extractPdfPages(new Uint8Array(bytes));
        const saved = await saveUpload(dataDir, bytes, 'application/pdf');
        db.transaction(() => {
          const values = { ...saved, courseId: n.courseId, title: basename(n.file, '.pdf'), originalName: basename(n.file), source: n.provider, kind: 'notes' as const, pageCount: pages.length, textStatus: 'extracted' as const, textError: '' };
          if (existing) db.update(documents).set(values).where(eq(documents.id, existing.id)).run();
          else n.documentId = db.insert(documents).values(values).returning({ id: documents.id }).get()!.id;
          const id = n.documentId!;
          db.delete(documentPages).where(eq(documentPages.documentId, id)).run();
          pages.forEach((text, i) => db.insert(documentPages).values({ documentId: id, page: i + 1, text: pageHasText(text) ? text : '', origin: 'pdf' }).run());
          reindexDocument(db, id); refreshTextStatus(db, id);
          n.hash = hash;
          n.lastSync = now().toISOString(); n.error = '';
          write(read().map(row => row.id === n.id ? n : row));
        });
        await queue.enqueueOcr(n.documentId!);
      }
      n.lastSync = now().toISOString(); n.error = '';
    } catch { n.error = 'Could not sync this PDF. Check that it is downloaded, readable, valid, and finished backing up. The last imported copy is kept.'; }
    write(read().map(row => row.id === n.id ? n : row));
  }
  const syncAutomatic = () => serial(async () => { for (const n of read().filter(n => n.automatic)) await syncOne(n); });
  app.get('/notebooks', c => c.json(read()));
  app.post('/notebooks', async c => {
    const v = await body(c.req, notebookConnectSchema); course(v.courseId);
    try { await approvedPath(v.folder, v.file); } catch { throw new HTTPException(400, { message: 'Choose an existing PDF inside your approved local backup folder.' }); }
    return serial(async () => {
      const rows = read();
      // Compare real paths so "folder/", "./file.pdf" or a symlinked folder can't connect the same PDF twice.
      const target = await approvedPath(v.folder, v.file);
      for (const n of rows) {
        const other = await approvedPath(n.folder, n.file).catch(() => resolve(n.folder, n.file));
        if (other === target) throw new HTTPException(409, { message: 'This PDF is already connected.' });
      }
      const n: ConnectedNotebook = { ...v, id: randomUUID(), automatic: true, documentId: null, hash: '', lastSync: null, lastChecked: null, error: '' };
      write([...rows, n]); await syncOne(n); return c.json(n, 201);
    });
  });
  app.post('/notebooks/:id/sync', c => serial(async () => { const n = read().find(n => n.id === c.req.param('id')); if (!n) throw new HTTPException(404); await syncOne(n); return c.json(n); }));
  app.patch('/notebooks/:id', async c => {
    const v = await body(c.req, notebookUpdateSchema); if (v.courseId) course(v.courseId);
    return serial(async () => {
      const rows = read(); const n = rows.find(n => n.id === c.req.param('id')); if (!n) throw new HTTPException(404);
      db.transaction(() => {
        Object.assign(n, v);
        if (v.courseId && n.documentId) db.update(documents).set({ courseId: v.courseId, chapterId: null, topicId: null }).where(eq(documents.id, n.documentId)).run();
        write(rows);
      }); return c.json(n);
    });
  });
  app.delete('/notebooks/:id', c => serial(async () => { write(read().filter(n => n.id !== c.req.param('id'))); return c.json({ ok: true }); }));
  return { syncAutomatic };
}
