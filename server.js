// Serveur local (tests ou hébergement classique) : node server.js
const path = require('path');
const express = require('express');
const { creerApp } = require('./lib/app');

const app = creerApp();
app.use(express.static(path.join(__dirname, 'public')));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Application FMPA : http://localhost:${PORT}`);
  if (!process.env.ADMIN_PASSWORD) console.log('⚠  Mot de passe par défaut "pompiers" — définissez ADMIN_PASSWORD');
});
