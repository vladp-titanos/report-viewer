const path = require('node:path');
const express = require('express');
const { createApiRouter } = require('./routes/api');
const { createReportsRouter } = require('./routes/reports');

function createApp({ db, drive, indexer, fileResolver }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  app.use(
    '/static',
    express.static(path.join(__dirname, 'public'), {
      maxAge: '1h',
      etag: true,
    }),
  );
  app.use('/api', createApiRouter({ indexer }));
  app.use(createReportsRouter({ db, drive, fileResolver }));

  app.get('/', (_request, response) => {
    response.render('index', { reports: indexer.listReports() });
  });

  app.use((_request, response) => {
    response.status(404).render('error', {
      title: 'Page not found',
      message: 'The requested page does not exist.',
    });
  });

  app.use((error, request, response, _next) => {
    console.error(error);
    const status = error.status || 500;
    if (request.path.startsWith('/api/')) {
      response.status(status).json({
        error: status >= 500 ? 'Request failed' : error.message,
      });
      return;
    }
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    response.status(status).render('error', {
      title: status === 502 ? 'Google Drive unavailable' : 'Request failed',
      message:
        status >= 500
          ? 'The request could not be completed. Check the server logs.'
          : error.message,
    });
  });

  return app;
}

module.exports = { createApp };
