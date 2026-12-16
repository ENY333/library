const docs = require('./_data.json');

module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const isFromApp = req.headers['x-app-client'] === 'web';
  const fetchDest = req.headers['sec-fetch-dest'];
  if (!isFromApp || fetchDest === 'document') {
    return res.status(403).json({ error: 'Truy cập bị từ chối.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json(docs);
};
