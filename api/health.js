'use strict';

const { setCors } = require('./_utils.js');

module.exports = function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  return res.status(200).json({
    ok: true,
    platform: 'vercel',
    service: 'aerochess-bot-and-license'
  });
};
