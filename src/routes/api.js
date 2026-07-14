const express = require('express');
const indexProgress = require('../drive/indexProgress');

function createApiRouter({ indexer }) {
  const router = express.Router();

  router.get('/reindex/status', (_request, response) => {
    response.json(indexProgress.getStatus());
  });

  router.post('/reindex', async (_request, response, next) => {
    try {
      const result = await indexer.reindex();
      response.json({
        ok: true,
        reportCount: result.count,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createApiRouter };
