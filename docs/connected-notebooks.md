# Connected notebooks

Implemented locally on 2026-11-22. No real notebooks or cloud accounts are connected yet.

Duplicates are prevented three ways: a PDF already connected (compared by real path, so `folder/` or `./file.pdf` can't connect it twice), a PDF whose exact bytes are already in the same course's Library (adopted, not re-imported), and unchanged content on re-sync (sha256 compared; nothing re-imported).

## Verified vendor capabilities (re-checked 2026-11-22)

- **Notability** has an official read-only MCP connector (`https://notability.com/mcp`) for AI apps such as ChatGPT and Claude: "Read only. It can't edit or delete anything", covering recognized handwriting, typed notes, PDFs and transcripts. Its page lists it as included with Plus, Pro, Business and Business Pro and suggests upgrading otherwise. It is built for hosted AI apps, sends note content to them, and may need a paid plan, so StudyOS does **not** use it. Source: https://notability.com/integrations/ai-apps (read 2026-11-22).
- **Notability Auto-Backup** (support article dated 2026-10-06) supports Box, Dropbox, Google Drive, OneDrive and WebDAV; iCloud is only for two-way sync, not a backup target. Formats: Note, PDF (turn on "Paper" for backgrounds; no audio or bookmarks), PDF + Recording, RTF. Notes back up when backup is turned on and whenever you edit a note and return to the Library. Password-protected notes are skipped. One-way: deleting a note doesn't delete its backup. Source: https://support.gingerlabs.com/en-us/articles/16300117-auto-backup-third-party-backup-guide.
- **Goodnotes** has no public API. Its official ChatGPT app / Claude connector only *creates* new documents (text, whiteboards, diagrams) in your library; it can't read or search existing notebooks. Source: https://support.goodnotes.com/hc/en-us/articles/15790373823887 (via search summary; the page blocks automated reading) and https://claude.com/connectors/goodnotes.
- **Goodnotes Auto Backup** can write PDF copies to a cloud service (PDF, or Goodnotes & PDF). The support page blocks automated reading, so check the exact list of services in the app. Source: https://support.goodnotes.com/hc/en-us/articles/7352786555279-How-to-Set-Up-Auto-Backup-in-Goodnotes.
- **Conclusion:** for both apps the supported, plan-independent way to get notebooks into StudyOS is their own automatic PDF backup to a folder that syncs to this Mac. That is what StudyOS implements.

## Setup still needed

User chose Dropbox or Google Drive and had neither configured; Dropbox is the proposed route. Sign into the official Dropbox Mac client and iPad backup settings yourself. Do not purchase a subscription. Enable PDF automatic backups separately in each notes app, wait for cloud uploads, and keep the backup PDFs downloaded on this Mac. Approve one named test notebook per app before importing.

In StudyOS Library → Connected Notebooks, select the app, absolute local backup folder, relative PDF path, and exact curriculum/course. Approval covers only that individual PDF and future versions at that path. There is no folder scan, automatic bulk import, or account/password storage. Classification is deliberately manual to avoid guessing SABIS versus Cambridge; course changes remain editable. Existing Cambridge active-paper settings are untouched.

## Behavior and limits

The StudyOS server (both `npm run dev` and `npm start`) checks approved PDFs once at startup and then every 30 seconds while it runs; tests and imports of `createApp` never poll. StudyOS and cloud desktop sync must be running; total delay includes iPad export, cloud upload/download and the next poll. Checks hash each approved PDF; unchanged content is not reimported. Updated PDFs retain their document ID, refresh page text and FTS search transactionally, then run existing local OCR for empty pages. Invalid/unavailable/in-progress PDFs retain the last usable copy. A connection is serialized against other connection changes and syncs. A stable path is the identity: renamed/moved PDFs must be reconnected. Disconnect retains imported materials. No original is written or deleted. Old content-addressed local file copies are retained.

The existing tutor retrieval reads the refreshed search index with document/page references. OCR confidence flags and existing external-AI consent gates remain in use. Diagrams and equations remain in the PDF; OCR cannot guarantee exact handwritten equations. No external model is called during synchronization. Live vision interpretation requires separate consent; no AI credits or paid API calls were used for implementation/testing.

Generated-PDF tests verify both source labels, duplicate prevention (path spellings, an already-imported PDF, unchanged re-syncs), original-byte preservation, in-place update, refreshed tutor retrieval/page references, duplicates, pause, remapping, disconnect retention, consent enforcement, path containment and malformed-PDF recovery. Real iPad update/export/cloud/tutor-answer tests remain pending authorized notebooks and sign-in. Test retrieval does not make a model request.
