const indexProgress = require('./indexProgress');

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const ALLURE_FOLDER_RE = /^allure-(report|results)/i;
const TV_YEAR_RE = /^2k\d{2}$/i;
const DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;

function escapeDriveQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sortByName(items) {
  return items.sort((left, right) =>
    left.name.localeCompare(right.name, undefined, {
      numeric: true,
      sensitivity: 'base',
    }),
  );
}

async function listChildren(drive, parentId) {
  const folders = [];
  const files = [];
  let pageToken;

  do {
    const response = await drive.files.list({
      q:
        `'${escapeDriveQueryValue(parentId)}' in parents ` +
        'and trashed = false',
      fields: 'nextPageToken,files(id,name,mimeType)',
      pageSize: 1000,
      pageToken,
      spaces: 'drive',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });

    for (const item of response.data.files || []) {
      if (item.mimeType === DRIVE_FOLDER_MIME) folders.push(item);
      else files.push(item);
    }
    pageToken = response.data.nextPageToken || undefined;
  } while (pageToken);

  return {
    folders: sortByName(folders),
    files,
  };
}

async function listChildFolders(drive, parentId) {
  const { folders } = await listChildren(drive, parentId);
  return folders;
}

function isAllureReportFolderName(name) {
  return ALLURE_FOLDER_RE.test(name);
}

function isIndexHtmlFile(file) {
  return file.name.toLowerCase() === 'index.html';
}

async function folderHasIndexHtmlQuery(drive, folderId) {
  let pageToken;

  do {
    const response = await drive.files.list({
      q:
        `'${escapeDriveQueryValue(folderId)}' in parents ` +
        `and trashed = false and mimeType != '${DRIVE_FOLDER_MIME}'`,
      fields: 'nextPageToken,files(id,name)',
      pageSize: 1000,
      pageToken,
      spaces: 'drive',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    const files = response.data.files || [];
    if (files.some(isIndexHtmlFile)) return true;
    pageToken = response.data.nextPageToken || undefined;
  } while (pageToken);

  return false;
}

async function detectIndexHtml(drive, folderId, files) {
  if (files.some(isIndexHtmlFile)) return true;
  return folderHasIndexHtmlQuery(drive, folderId);
}

async function findNestedReportFolder(
  drive,
  childFolders,
  maxDepth,
  pathFromCandidateRoot = [],
) {
  if (maxDepth <= 0) return null;

  for (const child of childFolders) {
    const { folders, files } = await listChildren(drive, child.id);
    if (await detectIndexHtml(drive, child.id, files)) {
      return { folder: child, nestedAncestors: pathFromCandidateRoot };
    }

    const nested = await findNestedReportFolder(
      drive,
      folders,
      maxDepth - 1,
      [...pathFromCandidateRoot, child.name],
    );
    if (nested) return nested;
  }

  return null;
}

async function resolveReportCandidate(drive, folder, folders, files) {
  const hasIndexHtml = await detectIndexHtml(drive, folder.id, files);
  if (hasIndexHtml) {
    return { reportFolder: folder, hasIndexHtml: true, nestedAncestors: [] };
  }

  if (!isAllureReportFolderName(folder.name)) {
    return null;
  }

  const nestedReportFolder = await findNestedReportFolder(drive, folders, 2);
  if (nestedReportFolder) {
    return {
      reportFolder: nestedReportFolder.folder,
      hasIndexHtml: true,
      nestedAncestors: nestedReportFolder.nestedAncestors,
    };
  }

  return {
    reportFolder: folder,
    hasIndexHtml: false,
    nestedAncestors: [],
  };
}

function parseDashLabel(folderName) {
  const spaced = folderName.match(/^(.+?)\s+-\s+(.+)$/);
  if (spaced) {
    const left = spaced[1].trim();
    const right = spaced[2].trim();
    if (!left || !right) return null;

    if (DATE_RE.test(left)) {
      return { envName: right, versionDeployed: left, kind: 'date-env' };
    }
    return { envName: left, versionDeployed: right, kind: 'env-detail' };
  }

  const compact = folderName.match(/^([A-Za-z0-9]+)-(\d[\w.\-]*)$/);
  if (compact) {
    return {
      envName: compact[1],
      versionDeployed: compact[2],
      kind: 'env-detail',
    };
  }

  return null;
}

function parseMetadataLabel(folderName) {
  const dashed = parseDashLabel(folderName);
  if (dashed) return dashed;

  return {
    envName: folderName.trim(),
    versionDeployed: '',
    kind: 'brand',
  };
}

function parseEnvVersion(folderName) {
  const separator = folderName.indexOf('_');
  if (separator <= 0 || separator === folderName.length - 1) {
    return null;
  }

  // Legacy env_version folders split on the first underscore only.
  return {
    envName: folderName.slice(0, separator),
    versionDeployed: folderName.slice(separator + 1),
  };
}

function findTvYear(segments) {
  return segments.find((segment) => TV_YEAR_RE.test(segment)) || '';
}

function deriveMetadata(ancestors, reportFolderName) {
  let envName = '';
  let versionDeployed = '';

  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const parsed = parseMetadataLabel(ancestors[index]);
    if (parsed.kind === 'brand' && ancestors.length > 1) continue;
    if (!envName) envName = parsed.envName;
    if (!versionDeployed && parsed.versionDeployed) {
      versionDeployed = parsed.versionDeployed;
    }
    if (envName && versionDeployed) break;
  }

  if (!envName) {
    const parsed = ancestors[0]
      ? parseMetadataLabel(ancestors[0])
      : parseMetadataLabel(reportFolderName);
    envName = parsed.envName || 'Unknown';
    versionDeployed = versionDeployed || parsed.versionDeployed;
  }

  const tvYear = findTvYear(ancestors);
  const model = tvYear
    ? `${tvYear}/${reportFolderName}`
    : reportFolderName;

  return {
    envName,
    versionDeployed: versionDeployed || '—',
    model,
  };
}

function buildReportEntry(year, quarter, ancestors, folder, hasIndexHtml) {
  const reportPath = ancestors.length
    ? `${ancestors.join('/')}/${folder.name}`
    : folder.name;
  const metadata = deriveMetadata(ancestors, folder.name);

  return {
    year,
    quarter,
    envName: metadata.envName,
    versionDeployed: metadata.versionDeployed,
    model: metadata.model,
    reportPath,
    rootFolderId: folder.id,
    hasIndexHtml: hasIndexHtml ? 1 : 0,
  };
}

function driveFolderUrl(folderId) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

async function collectReports(
  drive,
  folder,
  year,
  quarter,
  ancestors,
  manifest,
  stats,
) {
  const folderPath = [year, quarter, ...ancestors, folder.name]
    .filter(Boolean)
    .join('/');
  const { folders, files } = await listChildren(drive, folder.id);
  stats.scanned += 1;
  indexProgress.noteScan(folderPath);

  const candidate = await resolveReportCandidate(drive, folder, folders, files);
  if (candidate) {
    const reportAncestors =
      candidate.reportFolder.id === folder.id
        ? ancestors
        : [...ancestors, folder.name, ...candidate.nestedAncestors];
    const entry = buildReportEntry(
      year,
      quarter,
      reportAncestors,
      candidate.reportFolder,
      candidate.hasIndexHtml,
    );
    manifest.push(entry);
    stats.found += 1;
    if (candidate.hasIndexHtml) stats.viewable += 1;
    indexProgress.noteFound(entry);
    return;
  }

  for (const child of folders) {
    await collectReports(
      drive,
      child,
      year,
      quarter,
      [...ancestors, folder.name],
      manifest,
      stats,
    );
  }
}

function reportKey(report) {
  return JSON.stringify([report.year, report.quarter, report.reportPath]);
}

async function walkManifest(drive, rootFolderId) {
  const manifest = [];
  const stats = { scanned: 0, found: 0, viewable: 0 };
  const years = await listChildFolders(drive, rootFolderId);

  indexProgress.logPhase(
    `walking ${years.length} year folder(s) under root ${rootFolderId}`,
  );

  for (const year of years) {
    const quarters = await listChildFolders(drive, year.id);
    indexProgress.logPhase(
      `year ${year.name}: ${quarters.length} quarter folder(s)`,
    );
    for (const quarter of quarters) {
      const children = await listChildFolders(drive, quarter.id);
      indexProgress.logPhase(
        `quarter ${year.name}/${quarter.name}: ${children.length} top folder(s)`,
      );
      for (const child of children) {
        await collectReports(
          drive,
          child,
          year.name,
          quarter.name,
          [],
          manifest,
          stats,
        );
      }
    }
  }

  return { manifest, stats };
}

function saveManifest(db, manifest, indexedAt = new Date().toISOString()) {
  const existingRows = db.prepare('SELECT * FROM reports').all();
  const existingByKey = new Map(
    existingRows.map((report) => [
      reportKey({
        year: report.year,
        quarter: report.quarter,
        reportPath: report.report_path,
      }),
      report,
    ]),
  );
  const incomingKeys = new Set(manifest.map(reportKey));

  const insert = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateUnchanged = db.prepare(`
    UPDATE reports
    SET indexed_at = ?, has_index_html = ?, env_name = ?, version_deployed = ?,
        model = ?
    WHERE id = ?
  `);
  const updateChanged = db.prepare(`
    UPDATE reports
    SET root_folder_id = ?, env_name = ?, version_deployed = ?, model = ?,
        has_index_html = ?, indexed_at = ?, files_indexed_at = NULL
    WHERE id = ?
  `);
  const deleteFiles = db.prepare(
    'DELETE FROM report_files WHERE report_id = ?',
  );
  const deleteReport = db.prepare('DELETE FROM reports WHERE id = ?');

  db.transaction(() => {
    for (const report of manifest) {
      const existing = existingByKey.get(reportKey(report));
      if (!existing) {
        insert.run(
          report.year,
          report.quarter,
          report.envName,
          report.versionDeployed,
          report.model,
          report.reportPath,
          report.rootFolderId,
          report.hasIndexHtml,
          indexedAt,
        );
      } else if (existing.root_folder_id === report.rootFolderId) {
        updateUnchanged.run(
          indexedAt,
          report.hasIndexHtml,
          report.envName,
          report.versionDeployed,
          report.model,
          existing.id,
        );
      } else {
        deleteFiles.run(existing.id);
        updateChanged.run(
          report.rootFolderId,
          report.envName,
          report.versionDeployed,
          report.model,
          report.hasIndexHtml,
          indexedAt,
          existing.id,
        );
      }
    }

    for (const existing of existingRows) {
      const key = reportKey({
        year: existing.year,
        quarter: existing.quarter,
        reportPath: existing.report_path,
      });
      if (!incomingKeys.has(key)) {
        deleteReport.run(existing.id);
      }
    }
  })();

  return manifest.length;
}

function listReports(db) {
  return db.prepare(`
    SELECT id, year, quarter, env_name, version_deployed, model, report_path,
           root_folder_id, has_index_html, indexed_at, files_indexed_at
    FROM reports
    ORDER BY year DESC, quarter DESC, env_name, version_deployed DESC, model
  `).all();
}

function createIndexer({ drive, db, rootFolderId }) {
  let activeReindex = null;

  async function reindex() {
    if (activeReindex) return activeReindex;
    activeReindex = (async () => {
      indexProgress.begin();
      try {
        const { manifest, stats } = await walkManifest(drive, rootFolderId);
        indexProgress.logPhase(`saving ${manifest.length} report(s) to SQLite`);
        const count = saveManifest(db, manifest);
        indexProgress.complete(stats);
        return { count };
      } catch (error) {
        indexProgress.abort();
        throw error;
      }
    })();

    try {
      return await activeReindex;
    } finally {
      activeReindex = null;
    }
  }

  return {
    reindex,
    listReports: () => listReports(db),
  };
}

module.exports = {
  ALLURE_FOLDER_RE,
  buildReportEntry,
  collectReports,
  createIndexer,
  deriveMetadata,
  driveFolderUrl,
  isAllureReportFolderName,
  isIndexHtmlFile,
  detectIndexHtml,
  listChildFolders,
  listChildren,
  listReports,
  parseDashLabel,
  parseEnvVersion,
  parseMetadataLabel,
  resolveReportCandidate,
  saveManifest,
  walkManifest,
};
