const assert = require('node:assert/strict');
const test = require('node:test');
const { createDatabase } = require('../src/db/client');
const {
  createFileResolver,
  normalizeRelativePath,
} = require('../src/drive/fileResolver');

test('normalizeRelativePath rejects ambiguous and traversal paths', () => {
  assert.equal(normalizeRelativePath('data/suites.json'), 'data/suites.json');
  assert.equal(normalizeRelativePath('../secret'), null);
  assert.equal(normalizeRelativePath('data//suites.json'), null);
  assert.equal(normalizeRelativePath('data\\suites.json'), null);
});

test('file resolver walks nested folders once and persists the map', async () => {
  const db = createDatabase(':memory:');
  const result = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES ('2026', 'q2', 'staging', '1.0', 'phone', 'phone', 'root', 1, 'now')
  `).run();

  let listCalls = 0;
  const children = {
    root: [
      {
        id: 'data-folder',
        name: 'data',
        mimeType: 'application/vnd.google-apps.folder',
      },
      { id: 'index-file', name: 'index.html', mimeType: 'text/plain' },
    ],
    'data-folder': [
      {
        id: 'suites-file',
        name: 'suites.json',
        mimeType: 'text/plain',
      },
    ],
  };
  const drive = {
    files: {
      list: async ({ q }) => {
        listCalls += 1;
        const parentId = q.match(/^'([^']+)'/)[1];
        return { data: { files: children[parentId] || [] } };
      },
    },
  };

  const resolver = createFileResolver({ drive, db });
  const suites = await resolver.resolveFile(
    result.lastInsertRowid,
    'data/suites.json',
  );
  assert.equal(suites.file_id, 'suites-file');
  assert.equal(listCalls, 2);

  const index = await resolver.resolveFile(
    result.lastInsertRowid,
    'index.html',
  );
  assert.equal(index.file_id, 'index-file');
  assert.equal(listCalls, 2);
  assert.ok(
    db
      .prepare('SELECT files_indexed_at FROM reports WHERE id = ?')
      .get(result.lastInsertRowid).files_indexed_at,
  );
  db.close();
});

test('concurrent first requests share a single map build', async () => {
  const db = createDatabase(':memory:');
  const reportId = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES ('2026', 'q2', 'dev', '2.0', 'tablet', 'tablet', 'root', 1, 'now')
  `).run().lastInsertRowid;
  let calls = 0;
  const drive = {
    files: {
      list: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          data: {
            files: [
              { id: 'index-file', name: 'index.html', mimeType: 'text/html' },
            ],
          },
        };
      },
    },
  };
  const resolver = createFileResolver({ drive, db });

  await Promise.all([
    resolver.resolveFile(reportId, 'index.html'),
    resolver.resolveFile(reportId, 'index.html'),
  ]);
  assert.equal(calls, 1);
  db.close();
});

test('folder replacement during a walk cannot persist stale file IDs', async () => {
  const db = createDatabase(':memory:');
  const reportId = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES ('2026', 'q2', 'dev', '3.0', 'desktop', 'desktop', 'old-root', 1, 'now')
  `).run().lastInsertRowid;
  const visited = [];
  const drive = {
    files: {
      list: async ({ q }) => {
        const parentId = q.match(/^'([^']+)'/)[1];
        visited.push(parentId);
        if (parentId === 'old-root') {
          db.prepare(`
            UPDATE reports
            SET root_folder_id = 'new-root', files_indexed_at = NULL
            WHERE id = ?
          `).run(reportId);
          return {
            data: {
              files: [
                { id: 'old-index', name: 'index.html', mimeType: 'text/html' },
              ],
            },
          };
        }
        return {
          data: {
            files: [
              { id: 'new-index', name: 'index.html', mimeType: 'text/html' },
            ],
          },
        };
      },
    },
  };
  const resolver = createFileResolver({ drive, db });

  const file = await resolver.resolveFile(reportId, 'index.html');
  assert.equal(file.file_id, 'new-index');
  assert.deepEqual(visited, ['old-root', 'new-root']);
  db.close();
});
