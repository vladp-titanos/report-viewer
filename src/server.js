const { google } = require('googleapis');
const { createApp } = require('./app');
const { createGoogleAuth } = require('./auth/googleAuth');
const { loadConfig } = require('./config');
const { createDatabase } = require('./db/client');
const { createFileResolver } = require('./drive/fileResolver');
const { createIndexer } = require('./drive/indexer');

async function start() {
  const config = loadConfig();
  const db = createDatabase(config.dbPath);
  const auth = await createGoogleAuth(config);
  const drive = google.drive({ version: 'v3', auth });
  const indexer = createIndexer({
    drive,
    db,
    rootFolderId: config.driveRootFolderId,
  });
  const fileResolver = createFileResolver({ drive, db });

  const app = createApp({ db, drive, indexer, fileResolver });
  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`Allure report viewer: http://localhost:${config.port}`);
    console.log('Indexer: recursive year/quarter walker (v2)');
  });

  if (
    db.prepare('SELECT COUNT(*) AS count FROM reports').get().count === 0
  ) {
    indexer
      .reindex()
      .then(({ count }) => {
        console.log(`Initial Drive index contains ${count} reports.`);
      })
      .catch((error) => {
        console.error(
          'Initial Drive indexing failed; use Reindex Drive to retry.',
          error,
        );
      });
  }

  let closing = false;
  function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`Received ${signal}; shutting down.`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  }

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  start().catch((error) => {
    console.error('Failed to start application:', error);
    process.exitCode = 1;
  });
}

module.exports = { start };
