import { mkdtempSync, writeFileSync, utimesSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db/client';
import { seedIfEmpty } from '../src/server/db/seed';
import { retrieveSources } from '../src/server/tutor';
import type { ConnectedNotebook } from '../src/shared/notebooks';
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(f => f()));
async function fixture() {
 const folder = mkdtempSync(join(tmpdir(), 'studyos-notebook-test-'));
 const db = openDatabase(':memory:'); seedIfEmpty(db);
 const app = createApp({ db, dataDir: join(folder, 'local') });
 cleanup.push(() => { db.$client.close(); rmSync(folder, { recursive: true, force: true }); });
 async function pdf(name: string, text: string) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText(text, { font, size: 12 });
  const bytes = Buffer.from(await doc.save()); writeFileSync(join(folder, name), bytes); utimesSync(join(folder, name), 1, 1); return bytes;
 }
 async function call(method: string, path: string, data?: unknown) {
  const res = await app.request('/api/notebooks'+path, { method, headers: { 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  return { status: res.status, data: await res.json() as any };
 }
 return { folder, db, app, pdf, call };
}
it('updates each provider in place, refreshes tutor page citations, keeps originals, and disconnects safely', async () => {
 const { folder, db, app, pdf, call } = await fixture();
 for (const provider of ['Notability', 'Goodnotes']) {
  const file = provider+'.pdf'; const original = await pdf(file, 'Gravitational potential energy teacher explanation version old');
  const created = await call('POST', '', { provider, folder, file, courseId: 1, consent: true });
  expect(created.status).toBe(201); const n = created.data as ConnectedNotebook;
  expect(n.lastSync).toBeTruthy(); expect(readFileSync(join(folder, file))).toEqual(original);
  expect((await call('POST', '', { provider, folder, file, courseId: 1, consent: true })).status).toBe(409);
  const updated = await pdf(file, 'Orbital energy updated teacher derivation for gravitational potential');
  await app.notebooks.syncAutomatic();
  const latest = (await call('GET', '')).data.find((x: ConnectedNotebook) => x.id === n.id);
  expect(latest.documentId).toBe(n.documentId); expect(latest.hash).not.toBe(n.hash);
  const sources = retrieveSources(db, { courseId: 1, topicId: null }, 'Orbital energy');
  expect(sources.texts.join(' ')).toContain('Orbital energy updated');
  expect(sources.sources.some(s => s.documentId === n.documentId && s.page === 1)).toBe(true);
  expect(db.$client.prepare('select count(*) as n from documents where source = ?').get(provider)).toEqual({ n: 1 });
  expect(readFileSync(join(folder, file))).toEqual(updated);
  await call('PATCH', '/'+n.id, { automatic: false });
  await pdf(file, 'Paused backup text should not replace the last synchronized version'); await app.notebooks.syncAutomatic();
  expect((await call('GET', '')).data.find((x: ConnectedNotebook) => x.id === n.id).hash).toBe(latest.hash);
  await call('PATCH', '/'+n.id, { courseId: 2 });
  expect(db.$client.prepare('select course_id from documents where id = ?').get(n.documentId)).toEqual({ course_id: 2 });
  await call('DELETE', '/'+n.id); expect(db.$client.prepare('select id from documents where id = ?').get(n.documentId)).toBeTruthy();
 }
 expect((await call('GET', '')).data).toEqual([]);
});
it('requires consent, rejects traversal and symlinks escaping the folder, and retains the prior index for broken PDFs', async () => {
 const { folder, db, pdf, call } = await fixture(); await pdf('notes.pdf', 'Definitions and explanations from the teacher physics lesson');
 const args = { provider: 'Goodnotes', folder, file: 'notes.pdf', courseId: 1 };
 expect((await call('POST', '', args)).status).toBe(400);
 expect((await call('POST', '', { ...args, consent: true, file: '../outside.pdf' })).status).toBe(400);
 symlinkSync('/etc/hosts', join(folder, 'escape.pdf'));
 expect((await call('POST', '', { ...args, consent: true, file: 'escape.pdf' })).status).toBe(400);
 const n = (await call('POST', '', { ...args, consent: true })).data;
 writeFileSync(join(folder, 'notes.pdf'), 'not a PDF'); utimesSync(join(folder, 'notes.pdf'), 1, 1);
 const failed = (await call('POST', '/'+n.id+'/sync')).data;
 expect(failed.error).toBeTruthy(); expect(failed.hash).toBe(n.hash); expect(failed.lastSync).toBe(n.lastSync);
 expect(retrieveSources(db, { courseId: 1, topicId: null }, 'Definitions').texts.join(' ')).toContain('Definitions');
});

it('never imports the same PDF twice: path spellings, a PDF already in the Library, and unchanged re-syncs', async () => {
 const { folder, db, pdf, call, app } = await fixture();
 const bytes = await pdf('lesson.pdf', 'Moles and titration calculations from class');
 // Imported by hand earlier into the same course.
 const fd = new FormData(); fd.set('courseId', '1'); fd.append('file', new File([new Uint8Array(bytes)], 'lesson.pdf', { type: 'application/pdf' }));
 const up = await app.request('/api/documents', { method: 'POST', body: fd }); expect(up.status).toBe(201);
 await app.queue.idle();
 const count = () => (db.$client.prepare('select count(*) as n from documents').get() as { n: number }).n;
 const before = count();
 const n = (await call('POST', '', { provider: 'Notability', folder, file: 'lesson.pdf', courseId: 1, consent: true })).data as ConnectedNotebook;
 expect(count()).toBe(before);
 expect(n.documentId).toBe((db.$client.prepare('select id from documents limit 1').get() as { id: number }).id);
 expect((await call('POST', '', { provider: 'Notability', folder: folder + '/', file: './lesson.pdf', courseId: 1, consent: true })).status).toBe(409);
 // Unchanged file: re-syncing doesn't re-import.
 await app.notebooks.syncAutomatic(); await app.notebooks.syncAutomatic();
 expect(count()).toBe(before);
});
