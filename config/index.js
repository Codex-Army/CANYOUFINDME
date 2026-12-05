'use strict';
const crypto = require('crypto');
module.exports = {
  port: Number(process.env.PORT) || 3000,
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  sessionSecretIsEphemeral: !process.env.SESSION_SECRET,
  flag: process.env.FLAG || 'FLAG{HUNT_THE_HIDDEN_LOCATION}',
  trustProxy: String(process.env.TRUST_PROXY).toLowerCase() === 'true'
};
