const { createApp } = require('./app');
const { loadConfig } = require('./config');

const app = createApp();

// Local / traditional hosting entry point. On Vercel this file is NOT used;
// api/index.js exports the same Express app as a serverless function.
if (require.main === module) {
  const config = loadConfig();
  (async () => {
    try {
      await app.locals.db.init();
    } catch (err) {
      console.error('[db] initialisation failed:', err.message);
      process.exit(1);
    }
    const server = app.listen(config.port, () => {
      console.log(`ImagePro running at http://localhost:${config.port}`);
      console.log(`Database backend: ${app.locals.db.kind}${app.locals.db.persistent ? '' : ' (ephemeral file)'}`);
    });
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => {
        console.log(`[shutdown] ${signal} received, closing server…`);
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 5000).unref();
      });
    }
  })();
}

module.exports = app;
