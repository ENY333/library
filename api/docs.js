const crypto = require('crypto');
const rawDocs = require('./_data.json');

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 120;
const VIEW_TOKEN_TTL_SEC = 30 * 60;     // Link xem sống 30 phút
const DOWNLOAD_TOKEN_TTL_SEC = 3 * 60;  // Link tải sống 3 phút
const rateBucket = new Map();

function encodePathSegments(p) {
  return String(p || '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function toBase64Url(input) {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function buildSignedR2Url(workerBase, secret, key, filename, isDownload) {
  const ttl = isDownload ? DOWNLOAD_TOKEN_TTL_SEC : VIEW_TOKEN_TTL_SEC;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload = {
    k: key,
    d: isDownload ? 1 : 0,
    e: exp
  };
  if (isDownload && filename) payload.f = filename;

  const p = toBase64Url(JSON.stringify(payload));
  const s = crypto
    .createHmac('sha256', secret)
    .update(p)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  return {
    url: `${workerBase}/f?p=${encodeURIComponent(p)}&s=${encodeURIComponent(s)}`,
    expiresAt: exp * 1000
  };
}

function extractYoutubeId(url) {
  const m = String(url || '').match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
  );
  return m ? m[1] : null;
}

function extractDriveId(url) {
  const str = String(url || '');
  const m =
    str.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/) ||
    str.match(/drive\.google\.com\/(?:open|uc)\?[^#]*id=([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

function detectKind(rawPath) {
  const p = String(rawPath || '').trim();
  if (p.startsWith('r2://')) return 'r2';
  if (extractYoutubeId(p)) return 'youtube';
  if (extractDriveId(p)) return 'drive';
  return 'local';
}

function makeStableId(item, usedIds) {
  if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
    const explicit = String(item.id).trim();
    usedIds.add(explicit);
    return explicit;
  }

  const seed = `${item.path || ''}|${item.folder || ''}|${item.title || ''}`;
  const base = 'doc_' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 10);
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${suffix++}`;
  }
  usedIds.add(candidate);
  return candidate;
}

function prepareCatalog(list) {
  const usedIds = new Set();
  const catalog = [];
  const byId = new Map();

  for (const item of Array.isArray(list) ? list : []) {
    const rawPath = String(item.path || '').trim();
    const kind = detectKind(rawPath);
    const id = makeStableId(item, usedIds);
    const ytId = kind === 'youtube' ? extractYoutubeId(rawPath) : null;
    const isVideo = kind === 'youtube' || String(item.type || '').toLowerCase() === 'video';
    const noDownload = Boolean(item.noDownload) || kind === 'youtube';

    const record = {
      id,
      title: item.title || '',
      description: item.description || '',
      folder: item.folder || '',
      date: item.date || '',
      cover: item.cover || '',
      autoThumb: ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : '',
      kind,
      isVideo,
      noDownload,
      rawPath
    };

    catalog.push(record);
    byId.set(id, record);
  }

  return { catalog, byId };
}

const { catalog: DOCS, byId: DOCS_BY_ID } = prepareCatalog(rawDocs);

function checkRateLimit(req) {
  const fwd = req.headers['x-forwarded-for'];
  const ip = (Array.isArray(fwd) ? fwd[0] : String(fwd || '')).split(',')[0].trim() || 'unknown';
  const now = Date.now();

  if (rateBucket.size > 1000) {
    for (const [key, entry] of rateBucket) {
      if (now > entry.resetAt) rateBucket.delete(key);
    }
  }

  const current = rateBucket.get(ip);
  if (!current || now > current.resetAt) {
    rateBucket.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }

  current.count += 1;
  return current.count <= RATE_LIMIT_MAX;
}

function sendError(res, status, message) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: message });
}

function setSuccessCache(res) {
  res.setHeader('Vary', 'x-app-client');
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
}

module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'Phương thức không được hỗ trợ.');
  }

  if (req.headers['x-app-client'] !== 'web') {
    return sendError(res, 403, 'Truy cập không hợp lệ.');
  }

  if (!checkRateLimit(req)) {
    return sendError(res, 429, 'Quá nhiều yêu cầu, vui lòng thử lại sau ít phút.');
  }

  const query = req.query || {};
  const hasIdParam = Object.prototype.hasOwnProperty.call(query, 'id');
  const hasActionParam = Object.prototype.hasOwnProperty.call(query, 'action');

  if (!hasIdParam) {
    if (hasActionParam) {
      return sendError(res, 400, 'Thiếu tham số id cho hành động yêu cầu.');
    }
    setSuccessCache(res);
    return res.status(200).json(
      DOCS.map(({ rawPath, ...publicFields }) => publicFields)
    );
  }

  const rawId = Array.isArray(query.id) ? '' : String(query.id ?? '').trim();
  if (!rawId) {
    return sendError(res, 400, 'Tham số id không được để trống.');
  }

  const action = hasActionParam
    ? (Array.isArray(query.action) ? '' : String(query.action ?? '').trim())
    : 'view';

  if (action !== 'view' && action !== 'download') {
    return sendError(res, 400, 'Tham số action chỉ chấp nhận view hoặc download.');
  }

  const doc = DOCS_BY_ID.get(rawId);
  if (!doc) {
    return sendError(res, 404, 'Không tìm thấy tài liệu.');
  }

  if (action === 'download' && doc.noDownload) {
    return sendError(res, 403, 'Tài liệu này không hỗ trợ tải về.');
  }

  if (doc.kind === 'youtube') {
    const ytId = extractYoutubeId(doc.rawPath);
    if (!ytId) return sendError(res, 500, 'Đường dẫn YouTube không hợp lệ.');
    setSuccessCache(res);
    return res.status(200).json({
      kind: 'youtube',
      embedUrl: `https://www.youtube.com/embed/${ytId}`
    });
  }

  if (doc.kind === 'drive') {
    const driveId = extractDriveId(doc.rawPath);
    if (!driveId) return sendError(res, 500, 'Đường dẫn Google Drive không hợp lệ.');
    setSuccessCache(res);
    if (action === 'download') {
      return res.status(200).json({
        kind: 'drive',
        downloadUrl: `https://drive.google.com/uc?export=download&id=${driveId}`
      });
    }
    return res.status(200).json({
      kind: 'drive',
      embedUrl: `https://drive.google.com/file/d/${driveId}/preview`
    });
  }

  if (doc.kind === 'r2') {
    const workerBase = String(process.env.R2_WORKER_URL || '').trim().replace(/\/+$/, '');
    const secret = String(process.env.R2_SIGNING_SECRET || '').trim();
    if (!workerBase || !secret) {
      return sendError(res, 500, 'Máy chủ chưa cấu hình R2_WORKER_URL hoặc R2_SIGNING_SECRET.');
    }

    const key = doc.rawPath.slice('r2://'.length).replace(/^\/+/, '');
    if (!key || key.includes('..')) {
      return sendError(res, 500, 'Đường dẫn tệp trên R2 không hợp lệ.');
    }

    const filename = key.split('/').pop() || 'tai-lieu.pdf';
    const isDownload = action === 'download';
    const signed = buildSignedR2Url(workerBase, secret, key, filename, isDownload);

    // Không cache token ký ở CDN để tránh trả về link sắp hết hạn
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json({
      kind: 'r2',
      fileUrl: isDownload ? undefined : signed.url,
      downloadUrl: isDownload ? signed.url : undefined,
      filename,
      expiresAt: signed.expiresAt
    });
  }

  const cleaned = doc.rawPath.replace(/^(\.\/|\/)+/, '');
  if (!cleaned || cleaned.includes('..')) {
    return sendError(res, 500, 'Đường dẫn tệp nội bộ không hợp lệ.');
  }
  const normalizedPath = cleaned.startsWith('pdfs/') ? cleaned : `pdfs/${cleaned}`;
  const fileUrl = `/${encodePathSegments(normalizedPath)}`;
  const filename = cleaned.split('/').pop() || 'tai-lieu.pdf';

  setSuccessCache(res);
  return res.status(200).json({
    kind: 'local',
    fileUrl,
    filename
  });
};
