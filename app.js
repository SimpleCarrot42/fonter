import {
  NoInkError,
  binarizeForOcr,
  findMatches,
  librarySize,
  otsu,
  prepareQuery,
  rectifyCanvas,
} from './matcher.js';

const TESSERACT_URL =
  'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const OCR_MAX_SIDE = 1600;

const $ = (id) => document.getElementById(id);
const views = [...document.querySelectorAll('[data-view]')];

const ui = {
  fileInput: $('fileInput'),
  cameraInput: $('cameraInput'),
  captureBtn: $('captureBtn'),
  uploadBtn: $('uploadBtn'),
  sampleBtn: $('sampleBtn'),
  homeLink: $('homeLink'),
  reviewBack: $('reviewBack'),
  reviewImg: $('reviewImg'),
  photo: $('photo'),
  cropBox: $('cropBox'),
  cropNote: $('cropNote'),
  perspectiveBtn: $('perspectiveBtn'),
  quadOverlay: $('quadOverlay'),
  quadPolygon: $('quadPolygon'),
  quadHandles: $('quadHandles'),
  textInput: $('textInput'),
  ocrStatus: $('ocrStatus'),
  rereadBtn: $('rereadBtn'),
  findBtn: $('findBtn'),
  scanCanvas: $('scanCanvas'),
  searchPhrase: $('searchPhrase'),
  searchTitle: $('searchTitle'),
  searchSub: $('searchSub'),
  progress: $('progress'),
  searchCount: $('searchCount'),
  stopBtn: $('stopBtn'),
  resultsView: $('resultsView'),
  resultsBack: $('resultsBack'),
  libraryCount: $('libraryCount'),
  readPhrase: $('readPhrase'),
  bestResult: $('bestResult'),
  alternatives: $('alternatives'),
  newPhotoBtn: $('newPhotoBtn'),
  adjustBtn: $('adjustBtn'),
  errorPhrase: $('errorPhrase'),
  errorTitle: $('errorTitle'),
  errorMessage: $('errorMessage'),
  errorRetry: $('errorRetry'),
  errorNew: $('errorNew'),
  toast: $('toast'),
};

const state = {
  image: null,
  url: null,
  crop: null,
  quad: null,
  quadMode: false,
  ocr: null,
  ocrBusy: false,
  ocrToken: 0,
  userText: false,
  userCrop: false,
  text: '',
  results: [],
  searchToken: 0,
  view: 'home',
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

let toastTimer;
let tessScriptPromise;
let workerPromise;

// ---------- views ----------

function setView(name) {
  for (const section of views) section.hidden = section.dataset.view !== name;
  state.view = name;
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (name !== 'results') ui.resultsView.classList.remove('is-revealed');
}

function resetApp() {
  state.ocrToken++;
  state.searchToken++;
  state.ocrBusy = false;
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, {
    image: null,
    url: null,
    crop: null,
    quad: null,
    quadMode: false,
    ocr: null,
    text: '',
    userText: false,
    userCrop: false,
    results: [],
  });
  ui.reviewImg.removeAttribute('src');
  ui.textInput.value = '';
  ui.ocrStatus.textContent = '';
  ui.ocrStatus.classList.remove('is-busy');
  ui.cropNote.textContent = 'The box follows one line automatically. Drag to change it.';
  ui.bestResult.innerHTML = '';
  ui.alternatives.innerHTML = '';
  ui.findBtn.disabled = true;
  ui.fileInput.value = '';
  ui.cameraInput.value = '';
  ui.photo.classList.remove('is-quad');
  ui.quadOverlay.hidden = true;
  ui.quadHandles.hidden = true;
  ui.cropBox.hidden = false;
  ui.perspectiveBtn.textContent = 'correct perspective';
  setView('home');
}

function toast(message) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.classList.add('show');
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 2400);
}

// ---------- photo intake ----------

async function loadFile(file) {
  if (!file) return;
  const looksLikeImage =
    (file.type && file.type.startsWith('image/')) ||
    /\.(jpe?g|png|webp|avif|gif|bmp)$/i.test(file.name || '');
  if (!looksLikeImage) {
    toast('That file is not an image.');
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    toast('That photo is over 25 MB. Try a smaller one.');
    return;
  }

  const url = URL.createObjectURL(file);
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    toast('That image could not be opened. Try a JPG or PNG.');
    return;
  }

  if (state.url) URL.revokeObjectURL(state.url);
  beginSession(image, url, file.name || 'your photo');
}

function beginSession(image, url, name) {
  state.ocrToken++;
  state.searchToken++;
  state.ocrBusy = false;
  state.image = image;
  state.url = url;
  state.crop = {
    x: 0,
    y: 0,
    w: image.naturalWidth,
    h: image.naturalHeight,
  };
  state.quad = null;
  state.quadMode = false;
  state.ocr = null;
  state.text = '';
  state.userText = false;
  state.userCrop = false;
  state.results = [];

  ui.reviewImg.src = url;
  ui.reviewImg.alt = `Photo: ${name}`;
  ui.textInput.value = '';
  ui.ocrStatus.textContent = '';
  ui.ocrStatus.classList.remove('is-busy');
  ui.cropNote.textContent = 'The box follows one line automatically. Drag to change it.';
  ui.rereadBtn.disabled = false;
  ui.findBtn.disabled = true;
  ui.bestResult.innerHTML = '';
  ui.alternatives.innerHTML = '';
  ui.resultsView.classList.remove('is-revealed');
  ui.photo.classList.remove('is-quad');
  ui.quadOverlay.hidden = true;
  ui.quadHandles.hidden = true;
  ui.cropBox.hidden = false;
  ui.perspectiveBtn.textContent = 'correct perspective';

  setView('review');
  renderCrop();
  runOcr(true);
}

async function loadSample() {
  ui.sampleBtn.disabled = true;
  try {
    const response = await fetch('sample.jpg', { cache: 'no-store' });
    if (!response.ok) throw new Error('sample missing');
    const blob = await response.blob();
    await loadFile(new File([blob], 'sample.jpg', { type: blob.type || 'image/jpeg' }));
  } catch {
    toast('The sample could not be loaded. Try your own photo.');
  } finally {
    ui.sampleBtn.disabled = false;
  }
}

// ---------- crop ----------

function renderCrop() {
  if (!state.image || !state.crop) return;
  const { naturalWidth: w, naturalHeight: h } = state.image;
  const c = state.crop;
  ui.cropBox.style.left = `${(c.x / w) * 100}%`;
  ui.cropBox.style.top = `${(c.y / h) * 100}%`;
  ui.cropBox.style.width = `${(c.w / w) * 100}%`;
  ui.cropBox.style.height = `${(c.h / h) * 100}%`;
  ui.cropBox.hidden = state.quadMode;
}

function renderQuad() {
  if (!state.quad || !state.image) return;
  const { naturalWidth: w, naturalHeight: h } = state.image;
  const points = state.quad
    .map((point) => `${(point.x / w) * 100},${(point.y / h) * 100}`)
    .join(' ');
  ui.quadPolygon.setAttribute('points', points);
  [...ui.quadHandles.querySelectorAll('.quad-handle')].forEach((handle, index) => {
    handle.style.left = `${(state.quad[index].x / w) * 100}%`;
    handle.style.top = `${(state.quad[index].y / h) * 100}%`;
  });
}

function setQuadMode(on) {
  if (!state.image) return;
  state.quadMode = on;
  state.ocr = null;
  ui.photo.classList.toggle('is-quad', on);
  ui.quadOverlay.hidden = !on;
  ui.quadHandles.hidden = !on;
  ui.cropBox.hidden = on;
  ui.perspectiveBtn.textContent = on ? 'use the box' : 'correct perspective';
  if (on) {
    const c = state.crop;
    state.quad = [
      { x: c.x, y: c.y },
      { x: c.x + c.w, y: c.y },
      { x: c.x + c.w, y: c.y + c.h },
      { x: c.x, y: c.y + c.h },
    ];
    state.userCrop = true;
    ui.cropNote.textContent =
      'Drag the four corners onto the corners of the text block.';
    renderQuad();
  } else {
    state.quad = null;
    ui.cropNote.textContent =
      'The box follows one line automatically. Drag to change it.';
    renderCrop();
  }
}

let quadDrag = null;

ui.quadHandles.addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('.quad-handle');
  if (!handle || !state.quadMode) return;
  event.preventDefault();
  event.stopPropagation();
  quadDrag = Number(handle.dataset.corner);
  handle.setPointerCapture(event.pointerId);
});

ui.quadHandles.addEventListener('pointermove', (event) => {
  if (quadDrag == null || !state.quad) return;
  event.preventDefault();
  const point = dragPoint(event);
  const sx = state.image.naturalWidth / point.rect.width;
  const sy = state.image.naturalHeight / point.rect.height;
  state.quad[quadDrag] = { x: point.x * sx, y: point.y * sy };
  renderQuad();
});

function finishQuadDrag(event) {
  if (quadDrag == null) return;
  quadDrag = null;
  const handle = event.target.closest?.('.quad-handle');
  if (handle && event.pointerId != null && handle.hasPointerCapture(event.pointerId)) {
    handle.releasePointerCapture(event.pointerId);
  }
  ui.cropNote.textContent =
    'Corners set. Find the font when the outline hugs the text.';
  state.ocr = null;
}

ui.quadHandles.addEventListener('pointerup', finishQuadDrag);
ui.quadHandles.addEventListener('pointercancel', finishQuadDrag);

ui.quadHandles.addEventListener('keydown', (event) => {
  const handle = event.target.closest('.quad-handle');
  if (!handle || !state.quad) return;
  const step = event.shiftKey ? 0.05 : 0.01;
  const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
  const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
  if (!dx && !dy) return;
  event.preventDefault();
  const index = Number(handle.dataset.corner);
  const w = state.image.naturalWidth;
  const h = state.image.naturalHeight;
  state.quad[index] = {
    x: clamp(state.quad[index].x + dx * w, 0, w),
    y: clamp(state.quad[index].y + dy * h, 0, h),
  };
  renderQuad();
  state.ocr = null;
});

let drag = null;

function dragPoint(event) {
  const rect = ui.photo.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
    y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
    rect,
  };
}

function paintDrag(a, b) {
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  ui.cropBox.style.left = `${(left / a.rect.width) * 100}%`;
  ui.cropBox.style.top = `${(top / a.rect.height) * 100}%`;
  ui.cropBox.style.width = `${(width / a.rect.width) * 100}%`;
  ui.cropBox.style.height = `${(height / a.rect.height) * 100}%`;
}

ui.photo.addEventListener('pointerdown', (event) => {
  if (!state.image || state.quadMode) return;
  event.preventDefault();
  const point = dragPoint(event);
  drag = { start: point, last: point };
  ui.photo.setPointerCapture(event.pointerId);
});

ui.photo.addEventListener('pointermove', (event) => {
  if (!drag) return;
  drag.last = dragPoint(event);
  paintDrag(drag.start, drag.last);
});

function finishDrag(event) {
  if (!drag) return;
  const { start, last } = drag;
  drag = null;
  if (event.pointerId != null && ui.photo.hasPointerCapture(event.pointerId)) {
    ui.photo.releasePointerCapture(event.pointerId);
  }
  const width = Math.abs(start.x - last.x);
  const height = Math.abs(start.y - last.y);
  if (width < 14 || height < 14) {
    renderCrop();
    return;
  }
  const sx = state.image.naturalWidth / start.rect.width;
  const sy = state.image.naturalHeight / start.rect.height;
  state.crop = {
    x: Math.min(start.x, last.x) * sx,
    y: Math.min(start.y, last.y) * sy,
    w: width * sx,
    h: height * sy,
  };
  state.userCrop = true;
  renderCrop();
  ui.cropNote.textContent =
    'Box updated. Read the box again if the letters changed.';
}

ui.photo.addEventListener('pointerup', finishDrag);
ui.photo.addEventListener('pointercancel', finishDrag);

// ---------- OCR ----------

function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve();
  if (!tessScriptPromise) {
    tessScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TESSERACT_URL;
      script.async = true;
      script.onload = resolve;
      script.onerror = () => {
        tessScriptPromise = null;
        reject(new Error('Could not load the text reader'));
      };
      document.head.appendChild(script);
    });
  }
  return tessScriptPromise;
}

const OCR_LABELS = {
  'loading tesseract core': 'loading the reader',
  'initializing tesseract': 'starting the reader',
  'loading language traineddata': 'loading the language data',
  'initializing api': 'warming up the reader',
  'recognizing text': 'reading the letters',
};

function onTessLog(message) {
  if (!state.ocrBusy || state.view !== 'review') return;
  const label = OCR_LABELS[message.status];
  if (!label) return;
  const percent = Math.round((message.progress || 0) * 100);
  const suffix = message.status === 'recognizing text' ? ` ${percent}%` : '';
  setOcrStatus(`${label}…${suffix}`, true);
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = loadTesseractScript()
      .then(() =>
        window.Tesseract.createWorker('eng', 1, { logger: onTessLog }),
      )
      .catch((error) => {
        workerPromise = null;
        throw error;
      });
  }
  return workerPromise;
}

function setOcrStatus(text, busy = false) {
  ui.ocrStatus.textContent = text;
  ui.ocrStatus.classList.toggle('is-busy', busy);
}

function prepareOcrCanvas(source) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.filter = 'grayscale(1) contrast(1.15)';
  ctx.drawImage(source, 0, 0);
  ctx.filter = 'none';

  // Tesseract prefers dark ink on a light page. If the background is the dark
  // majority, invert the whole plate before reading it.
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const sample = [];
  for (let i = 0; i < pixels.length; i += 16) {
    sample.push(
      Math.round(
        0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2],
      ),
    );
  }
  const threshold = otsu(sample);
  let dark = 0;
  for (const value of sample) if (value <= threshold) dark++;
  if (dark > sample.length / 2) {
    ctx.globalCompositeOperation = 'difference';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  return canvas;
}

function getOcrSource() {
  if (state.ocr) return state.ocr;
  if (state.quad) {
    const rectified = rectifyCanvas(state.image, state.crop, state.quad);
    const prepared = prepareQuery(rectified);
    const canvas = prepareOcrCanvas(prepared.canvas);
    state.ocr = { canvas, scale: 1, quad: true };
    return state.ocr;
  }
  const { naturalWidth: w, naturalHeight: h } = state.image;
  const scale = Math.min(1, OCR_MAX_SIDE / Math.max(w, h));
  const base = document.createElement('canvas');
  base.width = Math.max(1, Math.round(w * scale));
  base.height = Math.max(1, Math.round(h * scale));
  base
    .getContext('2d', { willReadFrequently: true })
    .drawImage(state.image, 0, 0, base.width, base.height);
  state.ocr = { canvas: prepareOcrCanvas(base), scale, quad: false };
  return state.ocr;
}

function cleanText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function longestLine(value) {
  return String(value || '')
    .split('\n')
    .map((line) => cleanText(line))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)[0] || '';
}

function unionBbox(boxes) {
  return boxes.reduce(
    (box, next) => ({
      x0: Math.min(box.x0, next.x0),
      y0: Math.min(box.y0, next.y0),
      x1: Math.max(box.x1, next.x1),
      y1: Math.max(box.y1, next.y1),
    }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
  );
}

function linesFrom(data) {
  const lines = [];
  for (const block of data.blocks || []) {
    for (const paragraph of block.paragraphs || []) {
      for (const line of paragraph.lines || []) {
        if (!line.text || !line.text.trim() || !line.bbox) continue;
        // Paper edges and frame lines show up as punctuation-only words. Ignore
        // them and tighten the box to the words that actually carry letters.
        const words = (line.words || []).filter(
          (word) => word.bbox && /[\p{L}\p{N}]/u.test(word.text || ''),
        );
        if (!words.length) continue;
        const bbox = unionBbox(words.map((word) => word.bbox));
        const height = bbox.y1 - bbox.y0;
        if (height < 4) continue;
        const text = words.map((word) => word.text).join(' ').trim();
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        lines.push({
          text,
          bbox,
          confidence: line.confidence || 0,
          height,
        });
      }
    }
  }
  return lines;
}

function bestLine(lines) {
  return [...lines].sort(
    (a, b) =>
      b.height * (0.4 + Math.min(100, b.confidence) / 100) -
      a.height * (0.4 + Math.min(100, a.confidence) / 100),
  )[0];
}

function bboxToCrop(bbox, scale) {
  const { naturalWidth: w, naturalHeight: h } = state.image;
  const padX = Math.max(6, (bbox.x1 - bbox.x0) * 0.08);
  const padY = Math.max(6, (bbox.y1 - bbox.y0) * 0.2);
  const x0 = Math.max(0, (bbox.x0 - padX) / scale);
  const y0 = Math.max(0, (bbox.y0 - padY) / scale);
  const x1 = Math.min(w, (bbox.x1 + padX) / scale);
  const y1 = Math.min(h, (bbox.y1 + padY) / scale);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function centerCrop(canvas) {
  const w = Math.round(canvas.width * 0.7);
  const h = Math.round(canvas.height * 0.7);
  const x = Math.round((canvas.width - w) / 2);
  const y = Math.round((canvas.height - h) / 2);
  const inner = document.createElement('canvas');
  inner.width = w;
  inner.height = h;
  inner.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return { canvas: inner, offset: { x, y } };
}

function lineScore(line) {
  return line ? line.height * (0.4 + Math.min(100, line.confidence) / 100) : 0;
}

async function runOcr(auto) {
  if (!state.image) return;
  const token = ++state.ocrToken;
  if (!auto) state.userText = false;
  state.ocrBusy = true;
  setOcrStatus(auto ? 'reading the letters…' : 'reading the box…', true);
  ui.rereadBtn.disabled = true;
  ui.findBtn.disabled = true;

  try {
    const worker = await getWorker();
    if (token !== state.ocrToken) return;
    const source = getOcrSource();
    let rectangle;
    if (!auto && state.crop && !source.quad) {
      rectangle = {
        left: Math.round(state.crop.x * source.scale),
        top: Math.round(state.crop.y * source.scale),
        width: Math.round(state.crop.w * source.scale),
        height: Math.round(state.crop.h * source.scale),
      };
    }

    // Pass 1 reads the whole plate. A large sign can read as a blank page, so
    // pass 2 tries the middle, where a single line of display type usually sits.
    const attempts = [{ canvas: source.canvas, rectangle, offset: { x: 0, y: 0 } }];
    if (auto || source.quad) {
      const center = centerCrop(source.canvas);
      attempts.push({ canvas: center.canvas, offset: center.offset });
    }

    let line = null;
    let offset = { x: 0, y: 0 };
    let fallback = '';
    for (const attempt of attempts) {
      const { data } = await worker.recognize(
        attempt.canvas,
        attempt.rectangle ? { rectangle: attempt.rectangle } : {},
        { text: true, blocks: true },
      );
      if (token !== state.ocrToken) return;
      const found = bestLine(linesFrom(data));
      if (found && lineScore(found) > lineScore(line)) {
        line = found;
        offset = attempt.offset;
      }
      if (!fallback) fallback = longestLine(data.text);
      if (line && line.confidence >= 55) break;
    }

    // Pass 3 is for non-white paper: a local threshold separates ink from a
    // shadowed or coloured background better than Tesseract's global cut.
    if (!line || line.confidence < 45) {
      const binary = binarizeForOcr(source.canvas);
      const { data } = await worker.recognize(
        binary,
        rectangle ? { rectangle } : {},
        { text: true, blocks: true },
      );
      if (token !== state.ocrToken) return;
      const found = bestLine(linesFrom(data));
      if (found && lineScore(found) > lineScore(line)) {
        line = found;
        offset = { x: 0, y: 0 };
      }
      if (!fallback) fallback = longestLine(data.text);
    }

    if (auto) {
      if (line) {
        if (!state.userCrop && !source.quad) {
          const bbox = {
            x0: line.bbox.x0 + offset.x,
            y0: line.bbox.y0 + offset.y,
            x1: line.bbox.x1 + offset.x,
            y1: line.bbox.y1 + offset.y,
          };
          state.crop = bboxToCrop(bbox, source.scale);
          renderCrop();
        }
        if (!state.userText) {
          state.text = cleanText(line.text);
          ui.textInput.value = state.text;
        }
        ui.cropNote.textContent = source.quad
          ? 'Text read from the corrected photo. Check it, then find the font.'
          : 'The box follows the most prominent line. Drag to change it.';
      } else if (fallback && !state.userText) {
        state.text = fallback;
        ui.textInput.value = fallback;
      }
    } else if (!state.userText) {
      const found = cleanText(line?.text) || fallback;
      if (found) {
        state.text = found;
        ui.textInput.value = found;
      }
    }

    if (state.text.trim()) {
      setOcrStatus(
        state.userText
          ? 'Text is ready. Check it, then find the font.'
          : 'Text found. Check it, then find the font.',
      );
    } else {
      setOcrStatus('No text found. Type the letters you see.');
      ui.cropNote.textContent =
        'No text found. Drag a tighter box around one line and try again.';
    }
  } catch (error) {
    if (token !== state.ocrToken) return;
    console.warn('OCR unavailable:', error);
    setOcrStatus('The text reader did not load. Type the letters instead.');
    if (!state.text) {
      ui.cropNote.textContent =
        'The reader did not load. Drag a tight box and type the letters.';
    }
  } finally {
    if (token === state.ocrToken) {
      state.ocrBusy = false;
      ui.ocrStatus.classList.remove('is-busy');
      ui.rereadBtn.disabled = false;
      updateFindButton();
    }
  }
}

function updateFindButton() {
  ui.findBtn.disabled = state.view !== 'review' || !state.text.trim();
}

ui.textInput.addEventListener('input', () => {
  state.text = ui.textInput.value;
  state.userText = true;
  if (!state.ocrBusy) setOcrStatus('');
  updateFindButton();
});

ui.textInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !ui.findBtn.disabled) {
    event.preventDefault();
    startSearch();
  }
});

ui.rereadBtn.addEventListener('click', () => {
  if (state.ocrBusy) return;
  runOcr(false);
});

// ---------- search ----------

function setProgress(percent) {
  const clamped = Math.max(0, Math.min(100, percent));
  ui.progress.querySelector('span').style.width = `${clamped}%`;
  ui.progress.setAttribute('aria-valuenow', String(clamped));
}

async function startSearch() {
  const text = state.text.trim();
  if (!text || !state.image || !state.crop) return;

  state.ocrToken++;
  state.ocrBusy = false;
  const token = ++state.searchToken;

  ui.searchPhrase.textContent = `“${text}”`;
  ui.searchTitle.textContent = 'Reading the shapes…';
  ui.searchSub.textContent = 'Preparing the photo.';
  ui.searchCount.textContent = '';
  setProgress(0);
  setView('searching');
  await new Promise((resolve) => requestAnimationFrame(resolve));

  try {
    const rectified = rectifyCanvas(state.image, state.crop, state.quad);
    const query = prepareQuery(rectified);
    if (!query.variants.length) throw new NoInkError();
    ui.scanCanvas.width = query.canvas.width;
    ui.scanCanvas.height = query.canvas.height;
    ui.scanCanvas
      .getContext('2d', { willReadFrequently: true })
      .drawImage(query.canvas, 0, 0);
    if (query.angle) {
      ui.searchSub.textContent = `Straightened ${Math.abs(query.angle).toFixed(1)}° · loading the type library.`;
    }

    const results = await findMatches({
      query,
      text,
      onProgress: ({ percent, stage, done, total }) => {
        if (token !== state.searchToken) return;
        setProgress(percent);
        const labels = {
          shape: 'Round 1 · loading and comparing the library…',
          weight: 'Round 2 · checking weights on the finalists…',
          verify: 'Round 3 · a closer look at the top candidates…',
          done: 'Ranking the closest shapes…',
        };
        ui.searchSub.textContent = labels[stage] || 'Comparing typefaces…';
        if (stage === 'shape') {
          ui.searchCount.textContent = `${done} / ${total} typefaces`;
        } else if (stage === 'weight') {
          ui.searchCount.textContent = `${done} / ${total} weight checks`;
        } else if (stage === 'verify') {
          ui.searchCount.textContent = `top ${done} of ${total}`;
        } else {
          ui.searchCount.textContent = '';
        }
      },
      isCancelled: () => token !== state.searchToken,
    });

    if (token !== state.searchToken || !results) return;
    if (!results.length) {
      showError(
        'No close match.',
        'The library could not find a convincing match. Try a tighter crop around one line, or another photo.',
        'review',
      );
      return;
    }

    state.results = results;
    renderResults(results, text);
    setView('results');
    ui.resultsView.classList.remove('is-revealed');
    void ui.resultsView.offsetWidth;
    ui.resultsView.classList.add('is-revealed');
    const heading = ui.resultsView.querySelector('h2');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  } catch (error) {
    if (token !== state.searchToken) return;
    console.warn('Match failed:', error);
    if (error instanceof NoInkError) {
      showError(
        'No letters in that box.',
        'Drag the box tighter around one line of type, then try again.',
        'review',
      );
    } else if (error?.message === 'NO_TEXT') {
      showError(
        'Add the words first.',
        'Type the letters you see, then find the font.',
        'review',
      );
    } else {
      showError(
        'The search stopped.',
        'Something went wrong while comparing typefaces. Check your connection and try again.',
        'search',
      );
    }
  }
}

// ---------- results ----------

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

function familyCss(result) {
  const fallback =
    result.category === 'serif'
      ? 'serif'
      : result.category === 'mono'
        ? 'monospace'
        : 'sans-serif';
  return `'${result.family}', ${fallback}`;
}

function googleUrl(name) {
  return `https://fonts.google.com/specimen/${encodeURIComponent(name).replace(
    /%20/g,
    '+',
  )}`;
}

function categoryLabel(result) {
  if (!result.category) return 'closest match';
  if (result.category === 'display') return 'closest display match';
  return `closest ${result.category} match`;
}

function renderResults(results, text) {
  const [top] = results;
  const percent = Math.max(1, Math.round(top.score * 100));
  const style = `font-family:${familyCss(top)};font-weight:${top.weight}`;
  const link = top.google
    ? `<a class="ghost-btn" href="${googleUrl(top.name)}" target="_blank" rel="noopener">view on google fonts</a>`
    : '';

  ui.libraryCount.textContent = `${librarySize()} typefaces`;
  ui.readPhrase.textContent = `“${text}”`;

  ui.bestResult.innerHTML = `
    <article class="best-card">
      <p class="best-label">${categoryLabel(top)}</p>
      <div class="best-specimen" style="${style}">
        <div class="best-name">${escapeHtml(top.name)}</div>
        <div class="best-sample">“${escapeHtml(text)}”</div>
      </div>
      <div class="best-footer">
        <div class="meter" aria-hidden="true"><i style="width:${percent}%"></i></div>
        <span class="score">${percent}% similarity</span>
      </div>
      <div class="best-actions">
        <button class="copy-btn" type="button" data-copy="${escapeHtml(top.name)}">copy name</button>
        ${link}
      </div>
    </article>
  `;

  const compare = results.slice(0, 5);
  const metrics = [
    ['pixel', 'shape'],
    ['sharp', 'detail'],
    ['edge', 'edges'],
    ['col', 'rhythm'],
  ];
  const width = (parts, key) =>
    Math.max(2, Math.round(clamp(parts && parts[key] ? parts[key] : 0, 0, 1) * 100));

  ui.alternatives.innerHTML = `
    <p class="alt-label">side by side · ${compare.length} closest shapes</p>
    <div class="compare-strip" role="list">
      ${compare
        .map((result, index) => {
          const score = Math.max(1, Math.round(result.score * 100));
          const specimen = `font-family:${familyCss(result)};font-weight:${result.weight}`;
          return `
            <article class="compare-card${index === 0 ? ' is-best' : ''}" role="listitem">
              <div class="compare-top">
                <span class="compare-rank">${index === 0 ? 'best' : `#${index + 1}`}</span>
                <span class="compare-score">${score}%</span>
              </div>
              <div class="compare-specimen" style="${specimen}">
                <div class="compare-name">${escapeHtml(result.name)}</div>
                <div class="compare-sample">“${escapeHtml(text)}”</div>
              </div>
              <div class="compare-metrics">
                ${metrics
                  .map(
                    ([key, label]) => `
                      <span class="metric">
                        <span class="metric-label">${label}</span>
                        <i aria-hidden="true"><b style="width:${width(result.parts, key)}%"></b></i>
                      </span>`,
                  )
                  .join('')}
              </div>
              <button class="copy-mini" type="button" data-copy="${escapeHtml(result.name)}" aria-label="Copy ${escapeHtml(result.name)}">copy name</button>
            </article>`;
        })
        .join('')}
    </div>
  `;
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  toast(`Copied “${value}”`);
}

ui.resultsView.addEventListener('click', (event) => {
  const button = event.target.closest('[data-copy]');
  if (button) copyText(button.dataset.copy);
});

// ---------- errors ----------

function showError(title, message, retryMode) {
  ui.errorPhrase.textContent = state.text ? `“${state.text}”` : '';
  ui.errorTitle.textContent = title;
  ui.errorMessage.textContent = message;
  ui.errorRetry.dataset.mode = retryMode;
  ui.errorRetry.textContent =
    retryMode === 'review' ? 'adjust the crop' : 'try again';
  setView('error');
  const heading = ui.errorTitle;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

// ---------- wiring ----------

ui.captureBtn.addEventListener('click', () => ui.cameraInput.click());
ui.uploadBtn.addEventListener('click', () => ui.fileInput.click());
ui.sampleBtn.addEventListener('click', loadSample);
for (const input of [ui.fileInput, ui.cameraInput]) {
  input.addEventListener('change', () => {
    const [file] = input.files || [];
    if (file) {
      loadFile(file);
      input.value = '';
    }
  });
}
ui.homeLink.addEventListener('click', (event) => {
  event.preventDefault();
  resetApp();
});
ui.reviewBack.addEventListener('click', resetApp);
ui.perspectiveBtn.addEventListener('click', () => setQuadMode(!state.quadMode));
ui.findBtn.addEventListener('click', startSearch);
ui.resultsBack.addEventListener('click', () => setView('review'));
ui.adjustBtn.addEventListener('click', () => setView('review'));
ui.newPhotoBtn.addEventListener('click', () => ui.cameraInput.click());
ui.errorNew.addEventListener('click', () => ui.cameraInput.click());
ui.errorRetry.addEventListener('click', () => {
  if (ui.errorRetry.dataset.mode === 'review') {
    setView('review');
    updateFindButton();
  } else {
    startSearch();
  }
});
ui.stopBtn.addEventListener('click', () => {
  state.searchToken++;
  setView('review');
  updateFindButton();
});

window.addEventListener('paste', (event) => {
  const items = [...(event.clipboardData?.items || [])];
  const image = items.find((item) => item.type.startsWith('image/'));
  if (image) {
    event.preventDefault();
    loadFile(image.getAsFile());
  }
});

let dragDepth = 0;
window.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  dragDepth++;
  document.body.classList.add('is-dropping');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('is-dropping');
});
window.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('is-dropping');
  loadFile(event.dataTransfer.files[0]);
});
