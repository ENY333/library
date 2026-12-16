import fs from 'fs';
import path from 'path';

export default function handler(req, res) {
  // Chỉ cho phép phương thức GET
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Chặn người dùng gõ thẳng link /api/docs trên thanh địa chỉ trình duyệt
  const isFromApp = req.headers['x-app-client'] === 'web';
  const fetchDest = req.headers['sec-fetch-dest'];
  if (!isFromApp || fetchDest === 'document') {
    return res.status(403).json({ error: 'Truy cập bị từ chối.' });
  }

  try {
    const filePath = path.join(process.cwd(), 'api', '_data.json');
    const rawData = fs.readFileSync(filePath, 'utf8');
    const docs = JSON.parse(rawData);

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(docs);
  } catch {
    return res.status(500).json({ error: 'Không đọc được dữ liệu.' });
  }
}
