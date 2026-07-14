const path = require('node:path');
const { driveFolderUrl } = require('../drive/indexer');
const express = require('express');
const mime = require('mime-types');

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.pdf', 'application/pdf'],
  ['.zip', 'application/zip'],
]);

function contentTypeFor(filePath) {
  const explicit = CONTENT_TYPES.get(
    path.posix.extname(filePath).toLowerCase(),
  );
  if (explicit) return explicit;
  return mime.lookup(filePath) || 'application/octet-stream';
}

function createReportsRouter({ db, drive, fileResolver }) {
  const router = express.Router();
  const findReport = db.prepare(`
    SELECT id, year, quarter, env_name, version_deployed, model, report_path,
           root_folder_id, has_index_html
    FROM reports
    WHERE id = ?
  `);

  function reportFromId(reportId) {
    const id = Number(reportId);
    if (!Number.isInteger(id) || id < 1) return null;
    return findReport.get(id) || null;
  }

  router.get('/view/:reportId', (request, response) => {
    const report = reportFromId(request.params.reportId);
    if (!report) {
      response.status(404).render('error', {
        title: 'Report not found',
        message: 'The selected report is not in the cached manifest.',
      });
      return;
    }

    if (!report.has_index_html) {
      response.redirect(driveFolderUrl(report.root_folder_id));
      return;
    }

    response.render('report', { report });
  });

  router.get(
    '/reports/:reportId/*',
    async (request, response, next) => {
      const report = reportFromId(request.params.reportId);
      if (!report) {
        response.status(404).send('Report not found');
        return;
      }

      const relativePath = request.params[0];
      try {
        const file = await fileResolver.resolveFile(
          report.id,
          relativePath,
        );
        if (!file) {
          response.status(404).send('Report file not found');
          return;
        }

        const driveResponse = await drive.files.get(
          {
            fileId: file.file_id,
            alt: 'media',
            supportsAllDrives: true,
          },
          { responseType: 'stream' },
        );
        response.set({
          'Content-Type': contentTypeFor(relativePath),
          'Cache-Control': 'public, max-age=31536000, immutable',
        });

        const upstream = driveResponse.data;
        upstream.once('error', (error) => {
          if (!response.headersSent) next(error);
          else response.destroy(error);
        });
        response.once('close', () => {
          if (!response.writableEnded && !upstream.destroyed) {
            upstream.destroy();
          }
        });
        upstream.pipe(response);
      } catch (error) {
        if (error?.code === 404 || error?.response?.status === 404) {
          response.status(404).send('Drive file not found');
          return;
        }
        error.status = error.status || 502;
        next(error);
      }
    },
  );

  return router;
}

module.exports = { CONTENT_TYPES, contentTypeFor, createReportsRouter };
