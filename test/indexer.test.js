const assert = require('node:assert/strict');
const test = require('node:test');
const { createDatabase } = require('../src/db/client');
const {
  buildReportEntry,
  deriveMetadata,
  isIndexHtmlFile,
  listChildFolders,
  parseDashLabel,
  parseEnvVersion,
  parseMetadataLabel,
  resolveReportCandidate,
  saveManifest,
} = require('../src/drive/indexer');

test('parseDashLabel handles env-version and date-env folders', () => {
  assert.deepEqual(parseDashLabel('PROD - 0.2.2138'), {
    envName: 'PROD',
    versionDeployed: '0.2.2138',
    kind: 'env-detail',
  });
  assert.deepEqual(parseDashLabel('ACC-0.2.2182'), {
    envName: 'ACC',
    versionDeployed: '0.2.2182',
    kind: 'env-detail',
  });
  assert.deepEqual(parseDashLabel('31/03/2026 - PROD'), {
    envName: 'PROD',
    versionDeployed: '31/03/2026',
    kind: 'date-env',
  });
  assert.deepEqual(parseDashLabel('STG - Smoke 03/06/2026'), {
    envName: 'STG',
    versionDeployed: 'Smoke 03/06/2026',
    kind: 'env-detail',
  });
});

test('parseMetadataLabel treats plain names as brand/model labels', () => {
  assert.deepEqual(parseMetadataLabel('Samsung'), {
    envName: 'Samsung',
    versionDeployed: '',
    kind: 'brand',
  });
});

test('deriveMetadata supports nested date-env and tv year paths', () => {
  assert.deepEqual(
    deriveMetadata(
      ['31/03/2026 - PROD', '2k26'],
      'allure-report-2k26-690-smoke',
    ),
    {
      envName: 'PROD',
      versionDeployed: '31/03/2026',
      model: '2k26/allure-report-2k26-690-smoke',
    },
  );
});

test('isIndexHtmlFile matches index.html case-insensitively', () => {
  assert.equal(isIndexHtmlFile({ name: 'index.html' }), true);
  assert.equal(isIndexHtmlFile({ name: 'Index.HTML' }), true);
  assert.equal(isIndexHtmlFile({ name: 'report.html' }), false);
});

test('resolveReportCandidate finds nested index.html inside allure folders', async () => {
  const drive = {
    files: {
      list: async ({ q }) => {
        if (q.includes("'parent-results'")) {
          return {
            data: {
              files: [
                {
                  id: 'child-report',
                  name: 'allure-report-smoke',
                  mimeType: 'application/vnd.google-apps.folder',
                },
              ],
            },
          };
        }
        if (q.includes("'child-report'")) {
          return {
            data: {
              files: [
                {
                  id: 'index-file',
                  name: 'index.html',
                  mimeType: 'text/html',
                },
              ],
            },
          };
        }
        return { data: { files: [] } };
      },
    },
  };

  const candidate = await resolveReportCandidate(
    drive,
    { id: 'parent-results', name: 'allure-results-2k25-smoke' },
    [
      {
        id: 'child-report',
        name: 'allure-report-smoke',
        mimeType: 'application/vnd.google-apps.folder',
      },
    ],
    [],
  );

  assert.equal(candidate.hasIndexHtml, true);
  assert.equal(candidate.reportFolder.id, 'child-report');
});

test('buildReportEntry stores index.html availability and report path', () => {
  const withIndex = buildReportEntry(
    '2026',
    'Q3',
    ['PROD - 0.2.2138'],
    { id: 'folder-1', name: 'allure-results-2k25-9676-smoke' },
    true,
  );
  assert.equal(withIndex.hasIndexHtml, 1);

  const withoutIndex = buildReportEntry(
    '2026',
    'Q3',
    ['PROD - 0.2.2138'],
    { id: 'folder-2', name: 'allure-results-pending' },
    false,
  );
  assert.equal(withoutIndex.hasIndexHtml, 0);
  assert.equal(withoutIndex.envName, 'PROD');
  assert.equal(withoutIndex.versionDeployed, '0.2.2138');
  assert.equal(
    withoutIndex.reportPath,
    'PROD - 0.2.2138/allure-results-pending',
  );
});

test('parseEnvVersion still splits legacy env_version folders', () => {
  assert.deepEqual(parseEnvVersion('staging_1.2_build_9'), {
    envName: 'staging',
    versionDeployed: '1.2_build_9',
  });
  assert.equal(parseEnvVersion('missing-separator'), null);
});

test('listChildFolders follows pagination and sorts naturally', async () => {
  const calls = [];
  const drive = {
    files: {
      list: async (options) => {
        calls.push(options);
        if (!options.pageToken) {
          return {
            data: {
              nextPageToken: 'next',
              files: [{
                id: '2',
                name: '2025',
                mimeType: 'application/vnd.google-apps.folder',
              }],
            },
          };
        }
        return {
          data: {
            files: [{
              id: '1',
              name: '2026',
              mimeType: 'application/vnd.google-apps.folder',
            }],
          },
        };
      },
    },
  };

  const folders = await listChildFolders(drive, 'root');
  assert.deepEqual(
    folders.map((folder) => folder.name),
    ['2025', '2026'],
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].pageToken, 'next');
  assert.match(calls[0].q, /'root' in parents/);
});

test('saveManifest preserves unchanged maps and invalidates replacements', () => {
  const db = createDatabase(':memory:');
  const original = {
    year: '2026',
    quarter: 'q2',
    envName: 'PROD',
    versionDeployed: '0.2.2138',
    model: 'allure-report-smoke',
    reportPath: 'PROD - 0.2.2138/allure-report-smoke',
    rootFolderId: 'folder-a',
    hasIndexHtml: 1,
  };

  saveManifest(db, [original], '2026-01-01T00:00:00.000Z');
  const report = db.prepare('SELECT * FROM reports').get();
  db.prepare(`
    INSERT INTO report_files (report_id, relative_path, file_id, mime_type)
    VALUES (?, 'index.html', 'file-a', 'text/html')
  `).run(report.id);
  db.prepare(`
    UPDATE reports SET files_indexed_at = '2026-01-01' WHERE id = ?
  `).run(report.id);

  saveManifest(db, [original], '2026-01-02T00:00:00.000Z');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM report_files').get().count,
    1,
  );

  saveManifest(
    db,
    [{ ...original, rootFolderId: 'folder-b' }],
    '2026-01-03T00:00:00.000Z',
  );
  const replaced = db.prepare('SELECT * FROM reports').get();
  assert.equal(replaced.root_folder_id, 'folder-b');
  assert.equal(replaced.files_indexed_at, null);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM report_files').get().count,
    0,
  );

  saveManifest(db, [], '2026-01-04T00:00:00.000Z');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM reports').get().count,
    0,
  );
  db.close();
});
