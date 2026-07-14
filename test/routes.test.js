const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createDatabase } = require('../src/db/client');
const { contentTypeFor } = require('../src/routes/reports');

function fixture({ resolveFile, getFile } = {}) {
  const db = createDatabase(':memory:');
  const reportId = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES (
      '2026', 'Q3', 'PROD', '0.2.2138',
      'allure-report-smoke',
      'PROD - 0.2.2138/allure-report-smoke',
      'root', 1, 'now'
    )
  `).run().lastInsertRowid;
  const indexer = {
    listReports: () => [],
    reindex: async () => ({ count: 1 }),
  };
  const fileResolver = {
    resolveFile:
      resolveFile ||
      (async () => ({
        file_id: 'drive-index',
        relative_path: 'index.html',
      })),
  };
  const drive = {
    files: {
      get:
        getFile ||
        (async () => ({
          data: Readable.from('<html>Allure</html>'),
        })),
    },
  };
  return {
    app: createApp({ db, drive, indexer, fileResolver }),
    db,
    reportId,
  };
}

test('content types are derived from extensions', () => {
  assert.equal(contentTypeFor('index.html'), 'text/html; charset=utf-8');
  assert.equal(contentTypeFor('data/test.json'), 'application/json; charset=utf-8');
  assert.equal(contentTypeFor('attachment.unknown'), 'application/octet-stream');
});

test('report proxy streams content with immutable cache headers', async () => {
  const { app, db, reportId } = fixture();
  const response = await request(app).get(`/reports/${reportId}/index.html`);

  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^text\/html/);
  assert.equal(
    response.headers['cache-control'],
    'public, max-age=31536000, immutable',
  );
  assert.equal(response.text, '<html>Allure</html>');
  db.close();
});

test('report proxy returns 404 for uncached missing paths', async () => {
  const { app, db, reportId } = fixture({
    resolveFile: async () => null,
  });
  const response = await request(app).get(
    `/reports/${reportId}/data/missing.json`,
  );

  assert.equal(response.status, 404);
  db.close();
});

test('Drive request failures become a 502 response', async () => {
  const { app, db, reportId } = fixture({
    getFile: async () => {
      throw new Error('Drive unavailable');
    },
  });
  const response = await request(app).get(`/reports/${reportId}/index.html`);

  assert.equal(response.status, 502);
  assert.match(response.text, /Google Drive unavailable/);
  db.close();
});

test('picker and report view templates render without a build step', async () => {
  const { app, db, reportId } = fixture();
  const picker = await request(app).get('/');
  const report = await request(app).get(`/view/${reportId}`);

  assert.equal(picker.status, 200);
  assert.match(picker.text, /Allure reports/);
  assert.equal(report.status, 200);
  assert.match(report.text, new RegExp(`/reports/${reportId}/index.html`));
  db.close();
});

test('report view redirects to Drive when index.html is missing', async () => {
  const db = createDatabase(':memory:');
  const reportId = db.prepare(`
    INSERT INTO reports (
      year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at
    ) VALUES (
      '2026', 'Q3', 'PROD', '0.2.2138',
      'allure-results-pending',
      'PROD - 0.2.2138/allure-results-pending',
      'drive-folder-99', 0, 'now'
    )
  `).run().lastInsertRowid;
  const indexer = { listReports: () => [], reindex: async () => ({ count: 0 }) };
  const fileResolver = { resolveFile: async () => null };
  const drive = { files: { get: async () => ({ data: null }) } };
  const app = createApp({ db, drive, indexer, fileResolver });
  const response = await request(app).get(`/view/${reportId}`);
  assert.equal(response.status, 302);
  assert.equal(
    response.headers.location,
    'https://drive.google.com/drive/folders/drive-folder-99',
  );
  db.close();
});

test('reindex endpoint returns the updated report count', async () => {
  const { app, db } = fixture();
  const response = await request(app).post('/api/reindex');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true, reportCount: 1 });
  db.close();
});
