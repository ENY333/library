pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let docs = [];
let currentFolder = '';
let renderToken = 0;
let pageObserver = null;
let currentLoadingTask = null;
let currentPdf = null;
let lastFocusedEl = null;
let inertEls = [];
const itemCache = new Map();

const searchEl = document.getElementById('search');
const breadcrumbEl = document.getElementById('breadcrumb');
const folderSection = document.getElementById('folderSection');
const folderListEl = document.getElementById('folderList');
const docSectionTitle = document.getElementById('docSectionTitle');
const docListEl = document.getElementById('docList');
const modal = document.getElementById('modal');
const pdfViewer = document.getElementById('pdfViewer');
const modalTitle = document.getElementById('modalTitle');
const closeModalBtn = document.getElementById('closeModal');

const PALETTE = ['#0284c7', '#2563eb', '#0f766e', '#7c3aed', '#be123c', '#b45309', '#334155'];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function fetchApiJson(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'x-app-client': 'web' }
    });
  } catch {
    throw new ApiError(0, 'Không thể kết nối mạng. Vui lòng kiểm tra Internet và thử lại.');
  }

  let data = null;
  try {
    data = await res.json();
  } catch {}

  if (!res.ok) {
    throw new ApiError(res.status, data?.error || '');
  }
  return data;
}

function formatErrorMessage(err, fallback = 'Đã xảy ra lỗi. Vui lòng thử lại.') {
  if (err instanceof ApiError) {
    if (err.status === 0) return err.message;
    if (err.status === 400) return err.message || 'Yêu cầu không hợp lệ (400).';
    if (err.status === 403) return err.message || 'Bạn không có quyền truy cập hoặc tải tài liệu này (403).';
    if (err.status === 404) return err.message || 'Không tìm thấy tài liệu (404).';
    if (err.status === 429) return err.message || 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút (429).';
    if (err.status >= 500) return err.message || 'Lỗi máy chủ (500). Vui lòng thử lại sau.';
  }
  return fallback;
}

function colorFor(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = text.charCodeAt(i) + ((hash << 5) - hash);
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

function normalizeFolder(f) {
  return (f || '')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
    .join('/');
}

function normalizeText(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

function getFocusableElements(container) {
  const selector = [
    'button:not([disabled])',
    '[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    '[tabindex]:not([tabindex="-1"])'
  ].join(', ');

  return Array.from(container.querySelectorAll(selector)).filter((el) => {
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function setBackgroundInert(isInert) {
  if (isInert) {
    inertEls = [];
    Array.from(document.body.children).forEach((el) => {
      if (el !== modal && !el.inert) {
        el.inert = true;
        inertEls.push(el);
      }
    });
  } else {
    inertEls.forEach((el) => {
      el.inert = false;
    });
    inertEls = [];
  }
}

function cleanupPdf() {
  if (pageObserver) {
    pageObserver.disconnect();
    pageObserver = null;
  }
  if (currentPdf) {
    const pdf = currentPdf;
    currentPdf = null;
    try {
      pdf.destroy().catch(() => {});
    } catch {}
  }
  if (currentLoadingTask) {
    const task = currentLoadingTask;
    currentLoadingTask = null;
    try {
      task.destroy().catch(() => {});
    } catch {}
  }
}

function updateUrl(folder, docId, query = searchEl.value.trim(), replace = false) {
  const params = new URLSearchParams();
  if (folder) params.set('folder', folder);
  if (query) params.set('q', query);
  if (docId !== '' && docId !== null && docId !== undefined) params.set('doc', String(docId));
  const qs = params.toString();
  const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  const state = { folder, docId, query };

  if (replace) {
    history.replaceState(state, '', newUrl);
  } else {
    history.pushState(state, '', newUrl);
  }
}

function applyStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  currentFolder = normalizeFolder(params.get('folder') || '');
  searchEl.value = params.get('q') || '';
  const docId = params.get('doc');

  renderAll();

  if (docId !== null && docId !== '') {
    const found = docs.find(d => String(d.id) === docId);
    if (found) {
      openDoc(found, false);
      return;
    }
  }
  closePreview(false);
}

async function loadDocs() {
  try {
    docs = await fetchApiJson('/api/docs');
    applyStateFromUrl();
  } catch (err) {
    docListEl.replaceChildren();
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = formatErrorMessage(err, 'Không tải được danh sách tài liệu.');
    docListEl.appendChild(p);
  }
}

async function getItemDetail(id, action = 'view') {
  const cacheKey = `${id}:${action}`;
  const cached = itemCache.get(cacheKey);
  if (cached && (!cached.expiresAt || Date.now() < cached.expiresAt - 60000)) {
    return cached.data;
  }
  const url = `/api/docs?id=${encodeURIComponent(id)}&action=${encodeURIComponent(action)}`;
  const data = await fetchApiJson(url);
  if (action !== 'download') {
    itemCache.set(cacheKey, { data, expiresAt: data.expiresAt || 0 });
  }
  return data;
}

function createFolderSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('class', 'folder-icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z');
  svg.appendChild(path);
  return svg;
}

function createDocIconSvg(isVideo) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '36');
  svg.setAttribute('height', '36');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');

  if (isVideo) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '10');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', '10 8 16 12 10 16 10 8');
    poly.setAttribute('fill', 'currentColor');
    svg.append(circle, poly);
  } else {
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p1.setAttribute('d', 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    p2.setAttribute('points', '14 2 14 8 20 8');
    svg.append(p1, p2);
  }
  return svg;
}

function setViewerMessage(text) {
  pdfViewer.replaceChildren();
  const div = document.createElement('div');
  div.className = 'pdf-loading';
  div.textContent = text;
  pdfViewer.appendChild(div);
}

async function openDoc(doc, pushHistory = true) {
  if (!modal.classList.contains('open')) {
    lastFocusedEl = document.activeElement;
  }
  if (pushHistory) updateUrl(currentFolder, doc.id, searchEl.value.trim(), false);

  const currentToken = ++renderToken;
  cleanupPdf();

  modalTitle.textContent = doc.title;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  pdfViewer.tabIndex = 0;
  pdfViewer.classList.remove('is-video', 'is-drive');
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  setBackgroundInert(true);
  closeModalBtn?.focus();
  setViewerMessage('Đang tải tài liệu...');

  try {
    const info = await getItemDetail(doc.id, 'view');
    if (currentToken !== renderToken) return;

    if (info.kind === 'youtube' || info.kind === 'drive') {
      openEmbed(info.embedUrl, doc.title, info.kind === 'drive');
    } else {
      await renderPdfPages(info.fileUrl, currentToken);
    }
  } catch (err) {
    if (currentToken === renderToken) {
      setViewerMessage(formatErrorMessage(err, 'Không tải được tài liệu. Vui lòng thử lại.'));
    }
  }
}

function unloadPage(slot, totalPages) {
  if (slot.dataset.loaded !== '1') return;
  const canvas = slot.querySelector('canvas');
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
  slot.dataset.loaded = '';
  if (slot.dataset.ratio) {
    slot.style.aspectRatio = slot.dataset.ratio;
  }
  slot.textContent = `Trang ${slot.dataset.pageNum}/${totalPages}`;
}

async function renderSinglePage(pdf, pageNum, slot, baseScale, currentToken) {
  if (currentToken !== renderToken || slot.dataset.loaded) return;
  slot.dataset.loaded = 'loading';

  try {
    const page = await pdf.getPage(pageNum);
    if (currentToken !== renderToken || slot.dataset.visible !== '1') {
      slot.dataset.loaded = '';
      return;
    }

    const rawViewport = page.getViewport({ scale: 1 });
    const maxCanvasWidth = window.innerWidth <= 600 ? 950 : 1450;
    const safeScale = Math.min(baseScale, maxCanvasWidth / rawViewport.width);
    const viewport = page.getViewport({ scale: safeScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    canvas.style.display = 'block';

    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    if (currentToken !== renderToken || slot.dataset.visible !== '1') {
      canvas.width = 0;
      canvas.height = 0;
      slot.dataset.loaded = '';
      return;
    }

    slot.dataset.ratio = `${viewport.width} / ${viewport.height}`;
    slot.style.aspectRatio = 'auto';
    slot.dataset.loaded = '1';
    slot.replaceChildren(canvas);
  } catch {
    slot.dataset.loaded = '';
  }
}

async function renderPdfPages(url, currentToken) {
  try {
    let isReady = false;
    const loadingTask = pdfjsLib.getDocument({
      url,
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: 512 * 1024,
      isEvalSupported: false
    });
    currentLoadingTask = loadingTask;

    loadingTask.onProgress = ({ loaded, total }) => {
      if (isReady || currentToken !== renderToken) return;
      if (total > 0) {
        if (loaded >= total) {
          setViewerMessage('Đã tải xong dữ liệu, đang dựng trang 1...');
        } else {
          const pct = Math.min(99, Math.round((loaded / total) * 100));
          setViewerMessage(`Đang tải tài liệu... ${pct}%`);
        }
      } else {
        const mb = (loaded / (1024 * 1024)).toFixed(1);
        setViewerMessage(`Đang tải tài liệu... (${mb} MB)`);
      }
    };

    const pdf = await loadingTask.promise;
    if (currentToken !== renderToken) {
      pdf.destroy().catch(() => {});
      return;
    }
    currentPdf = pdf;

    isReady = true;
    loadingTask.onProgress = null;

    setViewerMessage('Đang dựng trang 1...');
    const isMobile = window.innerWidth <= 600;
    const baseScale = isMobile ? 1.4 : 1.8;
    const firstPage = await pdf.getPage(1);
    if (currentToken !== renderToken) return;

    const rawFirst = firstPage.getViewport({ scale: 1 });
    const maxCanvasWidth = isMobile ? 950 : 1450;
    const safeFirstScale = Math.min(baseScale, maxCanvasWidth / rawFirst.width);
    const baseViewport = firstPage.getViewport({ scale: safeFirstScale });
    const defaultRatio = `${baseViewport.width} / ${baseViewport.height}`;

    pdfViewer.replaceChildren();

    const slots = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const slot = document.createElement('div');
      slot.dataset.pageNum = String(pageNum);
      slot.dataset.ratio = defaultRatio;
      slot.dataset.visible = '0';
      slot.style.width = '100%';
      slot.style.maxWidth = `${Math.round(baseViewport.width)}px`;
      slot.style.aspectRatio = defaultRatio;
      slot.style.margin = '0 auto 12px';
      slot.style.background = '#fff';
      slot.style.display = 'flex';
      slot.style.alignItems = 'center';
      slot.style.justifyContent = 'center';
      slot.style.color = '#64748b';
      slot.style.fontSize = '0.9rem';
      slot.textContent = `Trang ${pageNum}/${pdf.numPages}`;
      pdfViewer.appendChild(slot);
      slots.push(slot);
    }

    const maxConcurrent = isMobile ? 1 : 2;
    let activeRenders = 0;
    const renderQueue = [];

    const processQueue = () => {
      if (currentToken !== renderToken) return;
      while (activeRenders < maxConcurrent && renderQueue.length > 0) {
        const slot = renderQueue.shift();
        slot.dataset.queued = '';
        if (slot.dataset.visible !== '1' || slot.dataset.loaded) continue;

        activeRenders++;
        const pNum = Number(slot.dataset.pageNum);
        renderSinglePage(pdf, pNum, slot, baseScale, currentToken).finally(() => {
          activeRenders--;
          processQueue();
        });
      }
    };

    const enqueueRender = (slot) => {
      if (slot.dataset.loaded || slot.dataset.queued === '1') return;
      slot.dataset.queued = '1';
      renderQueue.push(slot);
      processQueue();
    };

    slots[0].dataset.visible = '1';
    await renderSinglePage(pdf, 1, slots[0], baseScale, currentToken);

    pageObserver = new IntersectionObserver(
      (entries) => {
        if (currentToken !== renderToken) return;
        entries.forEach((entry) => {
          const target = entry.target;
          if (entry.isIntersecting) {
            target.dataset.visible = '1';
            enqueueRender(target);
          } else {
            target.dataset.visible = '0';
            unloadPage(target, pdf.numPages);
          }
        });
      },
      { root: null, rootMargin: isMobile ? '900px 0px' : '1400px 0px' }
    );

    slots.forEach((slot) => pageObserver.observe(slot));
  } catch (err) {
    if (currentToken === renderToken) {
      const msg =
        err?.name === 'MissingPDFException'
          ? 'Tệp PDF không tồn tại trên kho lưu trữ (404).'
          : 'Không tải được PDF. Vui lòng kiểm tra mạng hoặc dùng nút Tải về.';
      setViewerMessage(msg);
    }
  }
}

function openEmbed(embedUrl, title, isDrive) {
  pdfViewer.classList.add('is-video');
  if (isDrive) pdfViewer.classList.add('is-drive');

  pdfViewer.replaceChildren();
  const iframe = document.createElement('iframe');
  iframe.className = 'video-frame';
  iframe.src = embedUrl;
  iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  iframe.title = title || 'Trình xem tài liệu';
  pdfViewer.appendChild(iframe);
}

function closePreview(pushHistory = true) {
  const wasOpen = modal.classList.contains('open');
  if (pushHistory && wasOpen) {
    updateUrl(currentFolder, '', searchEl.value.trim(), false);
  }
  renderToken++;
  cleanupPdf();
  modal.classList.remove('open');
  pdfViewer.classList.remove('is-video', 'is-drive');
  document.body.style.overflow = '';
  setBackgroundInert(false);
  pdfViewer.replaceChildren();

  if (wasOpen && lastFocusedEl && lastFocusedEl.isConnected) {
    lastFocusedEl.focus();
  }
  lastFocusedEl = null;
}

function renderFolders() {
  const q = normalizeText(searchEl.value);
  if (q) {
    folderSection.style.display = 'none';
    return 0;
  }

  const prefix = currentFolder ? `${currentFolder}/` : '';
  const counts = new Map();

  docs.forEach(d => {
    const f = normalizeFolder(d.folder);
    if (f && f.startsWith(prefix)) {
      const rest = f.slice(prefix.length);
      if (rest) {
        const nextName = rest.split('/')[0];
        const fullPath = prefix + nextName;
        counts.set(fullPath, {
          name: nextName,
          count: (counts.get(fullPath)?.count || 0) + 1
        });
      }
    }
  });

  folderListEl.replaceChildren();
  if (!counts.size) {
    folderSection.style.display = 'none';
    return 0;
  }

  folderSection.style.display = 'block';
  counts.forEach((info, fullPath) => {
    const btn = document.createElement('button');
    btn.className = 'folder-card';
    btn.type = 'button';

    const icon = createFolderSvg();
    icon.style.color = colorFor(info.name);

    const title = document.createElement('div');
    title.className = 'folder-name';
    title.textContent = info.name;

    const sub = document.createElement('div');
    sub.className = 'folder-count';
    sub.textContent = `${info.count} tài liệu`;

    btn.append(icon, title, sub);
    btn.addEventListener('click', () => {
      currentFolder = fullPath;
      updateUrl(currentFolder, '', '', false);
      renderAll();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    folderListEl.appendChild(btn);
  });

  return counts.size;
}

function renderBreadcrumb() {
  if (!currentFolder) {
    breadcrumbEl.style.display = 'none';
    return;
  }
  breadcrumbEl.style.display = 'flex';
  breadcrumbEl.replaceChildren();

  const homeBtn = document.createElement('button');
  homeBtn.className = 'crumb-btn';
  homeBtn.textContent = '← Trang chủ';
  homeBtn.addEventListener('click', () => {
    currentFolder = '';
    updateUrl('', '', searchEl.value.trim(), false);
    renderAll();
  });
  breadcrumbEl.appendChild(homeBtn);

  const parts = currentFolder.split('/');
  let acc = '';
  parts.forEach((part, idx) => {
    acc = acc ? `${acc}/${part}` : part;
    const sep = document.createElement('span');
    sep.textContent = '/';
    breadcrumbEl.appendChild(sep);

    if (idx === parts.length - 1) {
      const curr = document.createElement('span');
      curr.className = 'crumb-current';
      curr.textContent = part;
      breadcrumbEl.appendChild(curr);
    } else {
      const targetPath = acc;
      const btn = document.createElement('button');
      btn.className = 'crumb-btn';
      btn.textContent = part;
      btn.addEventListener('click', () => {
        currentFolder = targetPath;
        updateUrl(currentFolder, '', searchEl.value.trim(), false);
        renderAll();
      });
      breadcrumbEl.appendChild(btn);
    }
  });
}

function buildThumbnail(doc) {
  const isVideo = Boolean(doc.isVideo);
  const wrap = document.createElement('div');
  wrap.className = 'thumb-wrap';

  const folderLabel = normalizeFolder(doc.folder).split('/').pop() || (isVideo ? 'Video bài giảng' : 'Tài liệu PDF');

  const makeFallback = () => {
    const fb = document.createElement('div');
    fb.className = 'thumb-fallback';
    fb.style.background = colorFor(folderLabel || doc.title || 'PDF');
    const label = document.createElement('div');
    label.style.fontSize = '0.82rem';
    label.style.fontWeight = '600';
    label.style.opacity = '0.9';
    label.textContent = folderLabel;
    fb.append(createDocIconSvg(isVideo), label);
    return fb;
  };

  const imgSrc = doc.cover ? `./covers/${encodePath(doc.cover)}` : (doc.autoThumb || '');

  if (imgSrc) {
    const img = document.createElement('img');
    img.className = 'thumb-img';
    img.loading = 'lazy';
    img.alt = doc.title || 'Ảnh bìa';
    img.src = imgSrc;
    img.addEventListener('error', () => {
      img.replaceWith(makeFallback());
    });
    wrap.appendChild(img);
  } else {
    wrap.appendChild(makeFallback());
  }

  return wrap;
}

async function handleDownload(doc, btn) {
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Đang tải...';

  try {
    const info = await getItemDetail(doc.id, 'download');
    const targetUrl = info.downloadUrl || info.fileUrl;

    if (!targetUrl) {
      throw new Error('Không tìm thấy đường dẫn tải xuống.');
    }

    if (info.kind === 'drive' || info.kind === 'r2') {
      window.location.assign(targetUrl);
      return;
    }

    // Tải trực tiếp file nội bộ
    const tempLink = document.createElement('a');
    tempLink.href = targetUrl;
    tempLink.download = info.filename || 'tai-lieu.pdf';
    tempLink.rel = 'noopener noreferrer';
    document.body.appendChild(tempLink);
    tempLink.click();
    tempLink.remove();
  } catch (err) {
    alert(formatErrorMessage(err, 'Không tải được file. Vui lòng thử lại.'));
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

    // Tải trực tiếp file nội bộ, không nạp toàn bộ vào RAM qua Blob
    const tempLink = document.createElement('a');
    tempLink.href = info.fileUrl;
    tempLink.download = info.filename || 'tai-lieu.pdf';
    tempLink.rel = 'noopener noreferrer';
    document.body.appendChild(tempLink);
    tempLink.click();
    tempLink.remove();
  } catch (err) {
    alert(formatErrorMessage(err, 'Không tải được file. Vui lòng thử lại.'));
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

function renderDocs(subfolderCount) {
  const q = normalizeText(searchEl.value);

  const filtered = docs.filter(d => {
    const folderPath = normalizeFolder(d.folder);
    if (q) {
      return normalizeText(d.title).includes(q) ||
             normalizeText(d.description).includes(q) ||
             normalizeText(folderPath).includes(q);
    }
    if (!currentFolder) return true;
    return folderPath === currentFolder;
  });

  if (!q && currentFolder && !filtered.length && subfolderCount > 0) {
    docSectionTitle.style.display = 'none';
    docListEl.replaceChildren();
    return;
  }

  docSectionTitle.style.display = 'block';
  const currentName = currentFolder.split('/').pop();
  docSectionTitle.textContent = q
    ? 'Kết quả tìm kiếm'
    : (currentFolder ? `Tài liệu trong "${currentName}"` : 'Tất cả tài liệu');

  docListEl.replaceChildren();
  if (!filtered.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Không tìm thấy tài liệu nào phù hợp.';
    docListEl.appendChild(p);
    return;
  }

  filtered.forEach(doc => {
    const card = document.createElement('article');
    card.className = 'card';

    card.appendChild(buildThumbnail(doc));

    const body = document.createElement('div');
    body.className = 'card-body';

    const metaRow = document.createElement('div');
    metaRow.className = 'meta-row';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = normalizeFolder(doc.folder).split('/').pop() || 'Chung';
    metaRow.appendChild(badge);
    if (doc.date) {
      const date = document.createElement('span');
      date.className = 'date';
      date.textContent = doc.date;
      metaRow.appendChild(date);
    }

    const title = document.createElement('h2');
    title.textContent = doc.title;

    const desc = document.createElement('p');
    desc.className = 'desc';
    desc.textContent = doc.description || '';

    const actions = document.createElement('div');
    actions.className = 'actions';

    const viewBtn = document.createElement('button');
    viewBtn.className = 'btn btn-view';
    viewBtn.textContent = doc.isVideo ? 'Xem video' : 'Xem';
    viewBtn.addEventListener('click', () => openDoc(doc, true));

    if (doc.kind === 'youtube' || doc.noDownload) {
      viewBtn.style.gridColumn = '1 / -1';
      actions.append(viewBtn);
    } else {
      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn btn-dl';
      dlBtn.type = 'button';
      dlBtn.textContent = 'Tải về';
      dlBtn.addEventListener('click', () => handleDownload(doc, dlBtn));
      actions.append(viewBtn, dlBtn);
    }

    body.append(metaRow, title, desc, actions);
    card.appendChild(body);
    docListEl.appendChild(card);
  });
}

function renderAll() {
  renderBreadcrumb();
  const subfolderCount = renderFolders();
  renderDocs(subfolderCount);
}

document.getElementById('homeBtn').addEventListener('click', () => {
  currentFolder = '';
  searchEl.value = '';
  updateUrl('', '', '', false);
  renderAll();
});

closeModalBtn.addEventListener('click', () => closePreview(true));
modal.addEventListener('click', (e) => { if (e.target === modal) closePreview(true); });

document.addEventListener('keydown', (e) => {
  if (!modal.classList.contains('open')) return;

  if (e.key === 'Escape') {
    closePreview(true);
    return;
  }

  if (e.key === 'Tab') {
    const focusables = getFocusableElements(modal);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || !modal.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !modal.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }
});

window.addEventListener('popstate', applyStateFromUrl);

searchEl.addEventListener('input', () => {
  updateUrl(currentFolder, '', searchEl.value.trim(), true);
  renderAll();
});

loadDocs();
