import { useState } from 'react';
import { Link } from 'react-router';
import { useConnectNotebook, useCourses, useDisconnectNotebook, useNotebooks, useSyncNotebook, useUpdateNotebook } from '../lib/api';
export function ConnectedNotebooks() {
  const list = useNotebooks(); const courses = useCourses();
  const connect = useConnectNotebook(); const sync = useSyncNotebook(); const update = useUpdateNotebook(); const disconnect = useDisconnectNotebook();
  const [provider, setProvider] = useState<'Notability' | 'Goodnotes' | null>(null);
  const [folder, setFolder] = useState(''); const [file, setFile] = useState(''); const [courseId, setCourse] = useState(0); const [consent, setConsent] = useState(false);
  const options = courses.data?.map(c => <option key={c.id} value={c.id}>{c.curriculum === 'sabis' ? 'SABIS' : 'Cambridge'} · {c.name} {c.code}</option>);
  const error = list.error || connect.error || sync.error || update.error || disconnect.error;
  return <section className="panel panel-pad notebook-connections" aria-labelledby="connected-notebooks">
    <h2 id="connected-notebooks">Connected Notebooks</h2>
    <p>Connect a PDF from an automatic backup folder on this Mac. Only the PDF you approve is read. Original notebooks are never changed.</p>
    <p className="faint">Updates are checked every 30 seconds while StudyOS is running, after your iPad backup and cloud download finish. Keep PDFs downloaded on this Mac. A renamed or moved PDF must be reconnected.</p>
    <div className="btn-row">{(['Notability', 'Goodnotes'] as const).map(p => <button className="btn" key={p} onClick={() => { setProvider(p); setConsent(false); }}>Connect {p}</button>)}</div>
    {provider && <form className="notebook-form" onSubmit={e => { e.preventDefault(); connect.mutate({ provider, folder, file, courseId, consent: true }, { onSuccess: () => setProvider(null) }); }}>
      <h3>Connect {provider} PDF backup</h3>
      <p>{provider === 'Notability' ? 'On your iPad: Settings → Connected Services → Third-Party Backup. Select PDF and enable Paper to preserve backgrounds.' : 'On your iPad: Library menu → Cloud & Backup → Automatic Backup. Select PDF or Goodnotes & PDF.'} Use your existing cloud account and download its backup folder to this Mac. Do not upgrade a plan just for this setup.</p>
      <label>Backup folder on this Mac<input className="input" required value={folder} onChange={e => setFolder(e.target.value)} placeholder="/Users/yourname/…/backup folder" /></label>
      <label>One PDF inside that folder<input className="input" required value={file} onChange={e => setFile(e.target.value)} placeholder="Physics/Chapter 8.pdf" /></label>
      <label>Course<select className="select" required value={courseId} onChange={e => setCourse(Number(e.target.value))}><option value={0}>Choose curriculum and course</option>{options}</select></label>
      <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /> I approve reading and automatically refreshing this PDF locally. This does not approve sending it to external AI.</label>
      <div className="btn-row"><button className="btn primary" disabled={!consent || !courseId || connect.isPending}>Connect and import PDF</button><button type="button" className="btn" onClick={() => setProvider(null)}>Cancel</button></div>
    </form>}
    {error && <p role="alert">{error.message}</p>}
    {list.isLoading ? <p>Checking connections…</p> : !list.data?.length ? <p className="faint">No notebooks connected yet.</p> : list.data.map(n => <article key={n.id} className="notebook-item">
      <h3>{n.documentId ? <Link to={`/library/${n.documentId}`}>{n.file}</Link> : n.file}</h3>
      <p>{n.provider} · Automatic synchronization {n.automatic ? 'on' : 'paused'}</p>
      <p>Last successful synchronization: {n.lastSync ? new Date(n.lastSync).toLocaleString() : 'Not yet synced'}</p>
      {n.error && <p role="alert">{n.error}</p>}
      <label>Notebook course<select className="select" value={n.courseId} disabled={update.isPending} onChange={e => update.mutate({ id: n.id, courseId: Number(e.target.value) })}>{options}</select></label>
      <div className="btn-row"><button className="btn" disabled={sync.isPending} onClick={() => sync.mutate(n.id)}>Sync now</button><button className="btn" disabled={update.isPending} onClick={() => update.mutate({ id: n.id, automatic: !n.automatic })}>{n.automatic ? 'Pause automatic sync' : 'Resume automatic sync'}</button><button className="btn" disabled={disconnect.isPending} onClick={() => disconnect.mutate(n.id)}>Disconnect</button></div>
    </article>)}
    <p className="faint">Disconnect keeps imported copies. Handwriting is recognized on this Mac where possible; check flagged pages and formulas against the PDF. Diagrams remain visible in the original pages. External visual interpretation still requires separate image consent.</p>
  </section>;
}
