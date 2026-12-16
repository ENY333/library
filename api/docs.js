const docs = require('./_data.json');

function extractDriveId(url) {
  if (!url) return null;
  const m1 = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  return null;
}

function extractYoutubeId(url) {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function parseMedia(doc) {
  const raw = doc.path || doc.filename || '';
  if (raw.startsWith('r2://')) {
    return { kind: 'r2', key: raw.slice(5), raw };
  }
  const ytId = extractYoutubeId(raw);
  if (ytId) return { kind: 'youtube', id: ytId, raw };
  const driveId = extractDriveId(raw);
  if (driveId) return { kind: 'drive', id: driveId, raw };
  return { kind: 'pdf', id: null, raw };
}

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

  if (req.query && req.query.id !== undefined) {
    const idx = Number(req.query.id);
    if (!Number.isInteger(idx) || idx < 0 || idx >= docs.length) {
      return res.status(404).json({ error: 'Không tìm thấy tài liệu.' });
    }

    const doc = docs[idx];
    const media = parseMedia(doc);
    const isVideo = media.kind === 'youtube' || (media.kind === 'drive' && doc.type === 'video');
    const action = req.query.action === 'download' ? 'download' : 'view';

    if (media.kind === 'r2') {
      if (action === 'download' && doc.noDownload) {
        return res.status(403).json({ error: 'Tài liệu này không cho phép tải về.' });
      }
      const r2Base = (process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
      if (!r2Base) {
        return res.status(500).json({ error: 'Chưa cấu hình R2_PUBLIC_URL trên Vercel.' });
      }
      const encodedKey = media.key.split('/').map(encodeURIComponent).join('/');
      return res.status(200).json({
        kind: 'r2',
        isVideo: false,
        fileUrl: `${r2Base}/${encodedKey}`,
        filename: media.key.split('/').pop() || 'tai-lieu.pdf'
      });
    }

    if (media.kind === 'youtube') {
      return res.status(200).json({
        kind: 'youtube',
        isVideo: true,
        embedUrl: `https://www.youtube-nocookie.com/embed/${media.id}?rel=0`
      });
    }

    if (media.kind === 'drive') {
      return res.status(200).json({
        kind: 'drive',
        isVideo,
        embedUrl: `https://drive.google.com/file/d/${media.id}/preview`,
        downloadUrl: `https://drive.google.com/uc?export=download&id=${media.id}`
      });
    }

    const encodedPath = media.raw.split('/').map(encodeURIComponent).join('/');
    return res.status(200).json({
      kind: 'pdf',
      isVideo: false,
      fileUrl: `./pdfs/${encodedPath}`,
      filename: media.raw.split('/').pop() || 'tai-lieu.pdf'
    });
  }

  const safeList = docs.map((doc, idx) => {
    const media = parseMedia(doc);
    const isVideo = media.kind === 'youtube' || (media.kind === 'drive' && doc.type === 'video');
    return {
      id: idx,
      title: doc.title || '',
      folder: doc.folder || '',
      description: doc.description || '',
      cover: doc.cover || '',
      autoThumb: !doc.cover && media.kind === 'youtube'
        ? `https://i.ytimg.com/vi/${media.id}/hqdefault.jpg`
        : '',
      date: doc.date || '',
      kind: media.kind,
      isVideo,
      noDownload: Boolean(doc.noDownload)
    };
  });

  return res.status(200).json(safeList);
};
