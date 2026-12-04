// Vercel entry point: every /api/... request is answered by this Express app (see vercel.json for the rewrite).
module.exports = require('../server/serverless').createServerlessApp();
