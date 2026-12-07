// Vercel serverless entry point.
// vercel.json rewrites every /api/* request to this function, and this
// module simply exports the shared Express app (a (req, res) handler).
// The static frontend in public/ is served by Vercel's CDN directly;
// when running locally, server/index.js serves everything from one port.
const { createApp } = require('../server/app');

module.exports = createApp();
