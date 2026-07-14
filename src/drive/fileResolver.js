const path = require('node:path');

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

function escapeDriveQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function normalizeRelativePath(relativePath) {
  if (
    !relativePath ||
    relativePath.includes('\\') ||
    relativePath.includes('\0')
  ) {
    return null;
  }

  const segments = relativePath.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }

  const normalized = path.posix.normalize(relativePath);
  return normalized.startsWith('../') ? null : normalized;
}

async function listChildren(drive, parentId) {
  const children = [];
  let pageToken;

  do {
    const response = await drive.files.list({
      q: `'${escapeDriveQueryValue(parentId)}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType)',
      pageSize: 1000,
      pageToken,
      spaces: 'drive',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    children.push(...(response.data.files || []));
    pageToken = response.data.nextPageToken || undefined;
  } while (pageToken);

  return children;
}

async function walkReportFiles(drive, rootFolderId) {
  const files = [];

  async function visit(folderId, prefix) {
    const children = await listChildren(drive, folderId);
    for (const child of children) {
      if (child.name.includes('/') || child.name === '.' || child.name === '..') {
        console.warn(`Skipping unsupported Drive filename: ${child.name}`);
        continue;
      }

      const relativePath = prefix
        ? `${prefix}/${child.name}`
        : child.name;
      if (child.mimeType === DRIVE_FOLDER_MIME) {
        await visit(child.id, relativePath);
      } else {
        files.push({
          relativePath,
          fileId: child.id,
          mimeType: child.mimeType || null,
        });
      }
    }
  }

  await visit(rootFolderId, '');
  return files;
}

function saveReportFiles(db, reportId, rootFolderId, files) {
  const insert = db.prepare(`
    INSERT INTO report_files (
      report_id, relative_path, file_id, mime_type
    ) VALUES (?, ?, ?, ?)
  `);
  const clear = db.prepare(
    'DELETE FROM report_files WHERE report_id = ?',
  );
  const markIndexed = db.prepare(`
    UPDATE reports SET files_indexed_at = ? WHERE id = ?
  `);
  const getReport = db.prepare(
    'SELECT root_folder_id FROM reports WHERE id = ?',
  );

  return db.transaction(() => {
    const currentReport = getReport.get(reportId);
    if (!currentReport) return 'missing';
    if (currentReport.root_folder_id !== rootFolderId) return 'changed';

    clear.run(reportId);
    for (const file of files) {
      insert.run(
        reportId,
        file.relativePath,
        file.fileId,
        file.mimeType,
      );
    }
    markIndexed.run(new Date().toISOString(), reportId);
    return 'saved';
  })();
}

function createFileResolver({ drive, db }) {
  const activeBuilds = new Map();
  const getReport = db.prepare(`
    SELECT id, root_folder_id, files_indexed_at
    FROM reports WHERE id = ?
  `);
  const getFile = db.prepare(`
    SELECT relative_path, file_id, mime_type
    FROM report_files
    WHERE report_id = ? AND relative_path = ?
  `);

  async function ensureFileMap(reportId) {
    if (activeBuilds.has(reportId)) return activeBuilds.get(reportId);

    const build = (async () => {
      while (true) {
        const report = getReport.get(reportId);
        if (!report) {
          const error = new Error('Report no longer exists');
          error.status = 404;
          throw error;
        }
        if (report.files_indexed_at) return;

        const files = await walkReportFiles(drive, report.root_folder_id);
        if (!files.some((file) => file.relativePath === 'index.html')) {
          throw new Error(
            'Drive model folder does not contain an index.html report',
          );
        }
        const outcome = saveReportFiles(
          db,
          reportId,
          report.root_folder_id,
          files,
        );
        if (outcome === 'saved') return;
        if (outcome === 'missing') {
          const error = new Error('Report no longer exists');
          error.status = 404;
          throw error;
        }
        // A reindex replaced the model folder during the walk. Retry against
        // the new folder rather than marking stale file IDs as current.
      }
    })();
    activeBuilds.set(reportId, build);

    try {
      await build;
    } finally {
      activeBuilds.delete(reportId);
    }
  }

  async function resolveFile(reportId, relativePath) {
    const normalized = normalizeRelativePath(relativePath);
    if (!normalized) return null;
    await ensureFileMap(reportId);
    return getFile.get(reportId, normalized) || null;
  }

  return { ensureFileMap, resolveFile };
}

module.exports = {
  createFileResolver,
  listChildren,
  normalizeRelativePath,
  saveReportFiles,
  walkReportFiles,
};
