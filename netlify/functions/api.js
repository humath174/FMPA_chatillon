// Point d'entrée Netlify : toutes les requêtes /api/* arrivent ici.
const serverless = require('serverless-http');
const { creerApp } = require('../../lib/app');

module.exports.handler = serverless(creerApp(), {
  binary: ['image/png', 'application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
});
