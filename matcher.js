// On-device font matching. A photo is rectified (optional four-corner
// perspective), deskewed, turned into one or more ink masks, and compared with
// the same phrase rendered in every candidate face. Three passes: a library
// scan, a weight check on the finalists, then a finer-grid ensemble.
// Deliberately classical image processing: no model download, no server.

import { FONT_LIBRARY, SYSTEM_FONTS, systemFontAvailable } from './fonts.js';

const GRID_W = 128;
const GRID_H = 40;
const FINE_W = 192;
const FINE_H = 60;
const MAX_SIDE = 900;
const SOURCE_MAX_SIDE = 1600;
const CSS_BATCH = 40;
const COARSE_KEEP = 36;
const FINAL_KEEP = 8;
const MAX_RESULTS = 12;

export class NoInkError extends Error {
  constructor() {
    super('No letters found in the crop');
    this.name = 'NoInkError';
  }
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function sourceSize(image) {
  return {
    w: image.naturalWidth || image.width,
    h: image.naturalHeight || image.height,
  };
}

export function cropCanvas(image, rect) {
  const { w: iw, h: ih } = sourceSize(image);
  const x = Math.max(0, Math.min(iw - 2, Math.round(rect.x)));
  const y = Math.max(0, Math.min(ih - 2, Math.round(rect.y)));
  const w = Math.max(4, Math.min(iw - x, Math.round(rect.w)));
  const h = Math.max(4, Math.min(ih - y, Math.round(rect.h)));
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(4, Math.round(w * scale));
  canvas.height = Math.max(4, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Four corners (top-left, top-right, bottom-right, bottom-left) in source
// pixels. A projective map from the unit square samples the source once per
// destination pixel; mild keystone is corrected along with rotation.
function warpQuad(image, quad) {
  const { w: iw, h: ih } = sourceSize(image);
  const pts = quad.map((point) => ({
    x: clamp(point.x, 0, iw),
    y: clamp(point.y, 0, ih),
  }));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const widthTop = dist(pts[0], pts[1]);
  const widthBottom = dist(pts[3], pts[2]);
  const heightLeft = dist(pts[0], pts[3]);
  const heightRight = dist(pts[1], pts[2]);
  let outW = Math.max(8, (widthTop + widthBottom) / 2);
  let outH = Math.max(8, (heightLeft + heightRight) / 2);
  const scale = Math.min(1, MAX_SIDE / Math.max(outW, outH));
  outW = Math.max(8, Math.round(outW * scale));
  outH = Math.max(8, Math.round(outH * scale));

  const srcScale = Math.min(1, SOURCE_MAX_SIDE / Math.max(iw, ih));
  const sw = Math.max(1, Math.round(iw * srcScale));
  const sh = Math.max(1, Math.round(ih * srcScale));
  const src = document.createElement('canvas');
  src.width = sw;
  src.height = sh;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(image, 0, 0, sw, sh);
  const data = sctx.getImageData(0, 0, sw, sh).data;

  const [p0, p1, p2, p3] = pts.map((point) => ({
    x: point.x * srcScale,
    y: point.y * srcScale,
  }));
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  let a;
  let b;
  let c;
  let d;
  let e;
  let f;
  let g;
  let h;
  if (Math.abs(dx3) < 1e-6 && Math.abs(dy3) < 1e-6) {
    a = p1.x - p0.x;
    b = p3.x - p0.x;
    c = p0.x;
    d = p1.y - p0.y;
    e = p3.y - p0.y;
    f = p0.y;
    g = 0;
    h = 0;
  } else {
    const den = dx1 * dy2 - dx2 * dy1 || 1e-6;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
    a = p1.x - p0.x + g * p1.x;
    b = p3.x - p0.x + h * p3.x;
    c = p0.x;
    d = p1.y - p0.y + g * p1.y;
    e = p3.y - p0.y + h * p3.y;
    f = p0.y;
  }

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d', { willReadFrequently: true });
  const imageData = octx.createImageData(outW, outH);
  const pixels = imageData.data;
  for (let y = 0; y < outH; y++) {
    const v = outH > 1 ? y / (outH - 1) : 0;
    for (let x = 0; x < outW; x++) {
      const u = outW > 1 ? x / (outW - 1) : 0;
      const den = g * u + h * v + 1;
      let sx = (a * u + b * v + c) / den;
      let sy = (d * u + e * v + f) / den;
      sx = clamp(sx, 0, sw - 1);
      sy = clamp(sy, 0, sh - 1);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (y * outW + x) * 4;
      for (let channel = 0; channel < 4; channel++) {
        const top = data[i00 + channel] * (1 - fx) + data[i10 + channel] * fx;
        const bottom = data[i01 + channel] * (1 - fx) + data[i11 + channel] * fx;
        pixels[o + channel] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  octx.putImageData(imageData, 0, 0);
  return out;
}

export function rectifyCanvas(image, rect, quad) {
  if (quad && quad.length === 4) return warpQuad(image, quad);
  return cropCanvas(image, rect);
}

export function otsu(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let weightB = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    weightB += hist[t];
    if (!weightB) continue;
    const weightF = total - weightB;
    if (!weightF) break;
    sumB += t * hist[t];
    const meanB = sumB / weightB;
    const meanF = (sum - sumB) / weightF;
    const between = weightB * weightF * (meanB - meanF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

function readCanvas(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const data = canvas
    .getContext('2d', { willReadFrequently: true })
    .getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    if (data[p + 3] < 8) {
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
      data[p + 3] = 255;
      gray[i] = 255;
    } else {
      gray[i] = Math.round(
        0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2],
      );
    }
  }

  const edge = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < edge || y < edge || x >= w - edge || y >= h - edge) {
        const p = (y * w + x) * 4;
        r += data[p];
        g += data[p + 1];
        b += data[p + 2];
        n++;
      }
    }
  }
  if (!n) {
    r = 255;
    g = 255;
    b = 255;
    n = 1;
  }
  const bg = { r: r / n, g: g / n, b: b / n };
  return {
    w,
    h,
    gray,
    rgb: data,
    bg,
    fill: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
  };
}

function borderInkRatio(gray, w, h, threshold) {
  const edge = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  let dark = 0;
  let count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < edge || y < edge || x >= w - edge || y >= h - edge) {
        count++;
        if (gray[y * w + x] <= threshold) dark++;
      }
    }
  }
  return { dark, count };
}

function globalMask(gray, w, h, threshold, inkIsDark) {
  let mask = new Uint8Array(w * h);
  let ink = 0;
  for (let i = 0; i < mask.length; i++) {
    const dark = gray[i] <= threshold;
    mask[i] = (inkIsDark ? dark : !dark) ? 1 : 0;
    ink += mask[i];
  }
  if (ink / (w * h) > 0.6) {
    ink = 0;
    for (let i = 0; i < mask.length; i++) {
      mask[i] = mask[i] ? 0 : 1;
      ink += mask[i];
    }
  }
  return mask;
}

function integral(values, w, h) {
  const stride = w + 1;
  const sums = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += values[y * w + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  return sums;
}

// Local mean/std threshold (Niblack-like). Handles shadows, gradients and
// coloured paper where a single global cut splits the page badly.
function localMask(gray, w, h, inkIsDark) {
  const sums = integral(gray, w, h);
  const squares = new Float64Array(w * h);
  for (let i = 0; i < squares.length; i++) squares[i] = gray[i] * gray[i];
  const sumSq = integral(squares, w, h);
  const stride = w + 1;
  const radius = Math.max(8, Math.min(50, Math.round(Math.min(w, h) * 0.12)));
  const mask = new Uint8Array(w * h);
  let ink = 0;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        sums[(y1 + 1) * stride + x1 + 1] -
        sums[y0 * stride + x1 + 1] -
        sums[(y1 + 1) * stride + x0] +
        sums[y0 * stride + x0];
      const sq =
        sumSq[(y1 + 1) * stride + x1 + 1] -
        sumSq[y0 * stride + x1 + 1] -
        sumSq[(y1 + 1) * stride + x0] +
        sumSq[y0 * stride + x0];
      const mean = sum / count;
      const std = Math.sqrt(Math.max(0, sq / count - mean * mean));
      const delta = Math.max(5, std * 0.45);
      const on = inkIsDark ? gray[y * w + x] < mean - delta : gray[y * w + x] > mean + delta;
      mask[y * w + x] = on ? 1 : 0;
      ink += mask[y * w + x];
    }
  }
  if (ink / (w * h) > 0.6) {
    ink = 0;
    for (let i = 0; i < mask.length; i++) {
      mask[i] = mask[i] ? 0 : 1;
      ink += mask[i];
    }
  }
  return mask;
}

// Colour distance from the border colour. Useful when the letters and the
// background have similar brightness but different hue.
function colorMask(rgb, w, h, bg) {
  const dist = new Uint8Array(w * h);
  for (let i = 0; i < dist.length; i++) {
    const p = i * 4;
    dist[i] = Math.min(
      255,
      Math.round(Math.hypot(rgb[p] - bg.r, rgb[p + 1] - bg.g, rgb[p + 2] - bg.b)),
    );
  }
  const threshold = Math.max(18, otsu(dist));
  let mask = new Uint8Array(w * h);
  let ink = 0;
  for (let i = 0; i < mask.length; i++) {
    mask[i] = dist[i] > threshold ? 1 : 0;
    ink += mask[i];
  }
  if (ink / (w * h) > 0.6) {
    ink = 0;
    for (let i = 0; i < mask.length; i++) {
      mask[i] = mask[i] ? 0 : 1;
      ink += mask[i];
    }
  }
  return mask;
}

function boundingBox(mask, w, h) {
  const colHits = new Uint32Array(w);
  const rowHits = new Uint32Array(h);
  let ink = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        colHits[x]++;
        rowHits[y]++;
        ink++;
      }
    }
  }
  if (!ink) throw new NoInkError();
  const colMin = Math.max(1, Math.round(w * 0.005));
  const rowMin = Math.max(1, Math.round(h * 0.005));
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  for (let x = 0; x < w; x++) {
    if (colHits[x] >= colMin) {
      if (x < x0) x0 = x;
      x1 = x;
    }
  }
  for (let y = 0; y < h; y++) {
    if (rowHits[y] >= rowMin) {
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < x0 || y1 < y0) throw new NoInkError();
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function gridFromIntegral(sums, w, h, box, gw, gh) {
  const stride = w + 1;
  const grid = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.min(h - 1, Math.max(0, Math.floor(box.y + (gy * box.h) / gh)));
    const y1 = Math.min(
      h,
      Math.max(y0 + 1, Math.ceil(box.y + ((gy + 1) * box.h) / gh)),
    );
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.min(w - 1, Math.max(0, Math.floor(box.x + (gx * box.w) / gw)));
      const x1 = Math.min(
        w,
        Math.max(x0 + 1, Math.ceil(box.x + ((gx + 1) * box.w) / gw)),
      );
      const area = (x1 - x0) * (y1 - y0);
      const sum =
        sums[y1 * stride + x1] -
        sums[y0 * stride + x1] -
        sums[y1 * stride + x0] +
        sums[y0 * stride + x0];
      grid[gy * gw + gx] = area > 0 ? sum / area : 0;
    }
  }
  return grid;
}

function blur(grid, gw, gh) {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= gw) continue;
          sum += grid[yy * gw + xx];
          n++;
        }
      }
      out[y * gw + x] = sum / n;
    }
  }
  return out;
}

function columnProfile(grid, gw, gh) {
  const p = new Float32Array(gw);
  for (let x = 0; x < gw; x++) {
    let sum = 0;
    for (let y = 0; y < gh; y++) sum += grid[y * gw + x];
    p[x] = sum;
  }
  return p;
}

function rowProfile(grid, gw, gh) {
  const p = new Float32Array(gh);
  for (let y = 0; y < gh; y++) {
    let sum = 0;
    for (let x = 0; x < gw; x++) sum += grid[y * gw + x];
    p[y] = sum;
  }
  return p;
}

function edgeGrid(grid, gw, gh) {
  const out = new Float32Array(gw * gh);
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const i = y * gw + x;
      const tl = grid[i - gw - 1];
      const t = grid[i - gw];
      const tr = grid[i - gw + 1];
      const l = grid[i - 1];
      const r = grid[i + 1];
      const bl = grid[i + gw - 1];
      const b = grid[i + gw];
      const br = grid[i + gw + 1];
      const gx = tr + 2 * r + br - (tl + 2 * l + bl);
      const gy = bl + 2 * b + br - (tl + 2 * t + tr);
      out[i] = Math.hypot(gx, gy);
    }
  }
  return blur(out, gw, gh);
}

function pearson(a, b) {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= a.length;
  mb /= b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const den = Math.sqrt(da * db);
  return den ? num / den : 0;
}

function featureSet(grid, gw, gh, aspect) {
  const blurred = blur(grid, gw, gh);
  return {
    grid,
    blurred,
    edge: edgeGrid(blurred, gw, gh),
    col: columnProfile(blurred, gw, gh),
    row: rowProfile(blurred, gw, gh),
    aspect,
  };
}

function mean(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function variance(values) {
  const m = mean(values);
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += (values[i] - m) ** 2;
  return sum / values.length;
}

function maskInfo(mask, w, h, label) {
  const edge = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  let ink = 0;
  let borderInk = 0;
  let borderCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const on = mask[y * w + x];
      if (on) ink++;
      if (x < edge || y < edge || x >= w - edge || y >= h - edge) {
        borderCount++;
        if (on) borderInk++;
      }
    }
  }
  // A warp or a tight crop can leave a one-pixel light frame. Ignore the
  // outer ring so that frame does not become the whole bounding box.
  const inset = Math.min(2, Math.floor(Math.min(w, h) / 10));
  if (inset > 0) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < inset || y < inset || x >= w - inset || y >= h - inset) {
          mask[y * w + x] = 0;
        }
      }
    }
    ink = 0;
    for (let i = 0; i < mask.length; i++) ink += mask[i];
  }
  if (ink < 8) return null;
  let box;
  try {
    box = boundingBox(mask, w, h);
  } catch {
    return null;
  }
  if (box.w < 6 || box.h < 4) return null;
  const sums = integral(mask, w, h);
  const aspect = box.w / box.h;
  const coarseGrid = gridFromIntegral(sums, w, h, box, GRID_W, GRID_H);
  const fineGrid = gridFromIntegral(sums, w, h, box, FINE_W, FINE_H);
  const coarse = featureSet(coarseGrid, GRID_W, GRID_H, aspect);
  const fine = featureSet(fineGrid, FINE_W, FINE_H, aspect);
  const rowMean = mean(coarse.row);
  const rowVar = variance(coarse.row) / (rowMean * rowMean + 1e-6);
  const inkRatio = ink / (w * h);
  const borderRatio = borderInk / Math.max(1, borderCount);
  const inkFit = clamp(
    1 - Math.abs(Math.log((inkRatio + 1e-4) / 0.14)) / Math.log(6),
    0,
    1,
  );
  const rowFit = clamp(rowVar / 0.35, 0, 1);
  const quality =
    clamp(1 - borderRatio * 1.2, 0, 1) *
    (0.35 + 0.65 * rowFit) *
    (0.45 + 0.55 * inkFit);
  return { label, coarse, fine, aspect, quality, rowVar, mask, w, h };
}

function buildVariants(canvas) {
  const { gray, rgb, w, h, bg, fill } = readCanvas(canvas);
  const threshold = otsu(gray);
  const { dark, count } = borderInkRatio(gray, w, h, threshold);
  const inkIsDark = dark / Math.max(1, count) < 0.55;
  const masks = [
    { label: 'global', mask: globalMask(gray, w, h, threshold, inkIsDark) },
    { label: 'local', mask: localMask(gray, w, h, inkIsDark) },
    { label: 'color', mask: colorMask(rgb, w, h, bg) },
  ];
  const variants = [];
  for (const item of masks) {
    const info = maskInfo(item.mask, w, h, item.label);
    if (info) variants.push(info);
  }
  return { variants, fill };
}

function pickBest(variants) {
  return variants.slice().sort((a, b) => b.quality - a.quality)[0] || null;
}

// Projection-profile deskew. The angle that makes the ink rows sharpest is the
// rotation needed to straighten the line.
function estimateAngle(mask, w, h) {
  let points = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) points.push(x, y);
    }
  }
  let count = points.length / 2;
  if (count < 30) return 0;
  // Sample ink pixels, not a pixel grid: a regular stride aliases the rows.
  if (count > 30000) {
    const stride = Math.ceil(count / 30000);
    const sampled = [];
    for (let i = 0; i < count; i += stride) {
      sampled.push(points[i * 2], points[i * 2 + 1]);
    }
    points = sampled;
    count = points.length / 2;
  }
  let bestAngle = 0;
  let bestScore = -1;
  let baseScore = 0;
  const binSize = Math.max(1.5, Math.min(w, h) / 90);
  for (let deg = -10; deg <= 10; deg += 1) {
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    let min = Infinity;
    let max = -Infinity;
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const value = points[i * 2] * sin + points[i * 2 + 1] * cos;
      values[i] = value;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const bins = Math.max(8, Math.ceil((max - min) / binSize) + 1);
    const hist = new Uint32Array(bins);
    for (let i = 0; i < count; i++) {
      hist[Math.floor((values[i] - min) / binSize)]++;
    }
    // Squared bin counts measure how tightly ink collapses onto a few rows.
    // A fixed bin width keeps the score comparable across angles.
    let score = 0;
    for (let i = 0; i < bins; i++) score += hist[i] * hist[i];
    score /= count * count;
    if (deg === 0) baseScore = score;
    if (score > bestScore) {
      bestScore = score;
      bestAngle = deg;
    }
  }
  if (baseScore > 0 && bestScore < baseScore * 1.03) return 0;
  return bestAngle;
}

function rotateCanvas(canvas, deg, fill) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = canvas.width;
  const h = canvas.height;
  const out = document.createElement('canvas');
  out.width = Math.ceil(w * cos + h * sin);
  out.height = Math.ceil(w * sin + h * cos);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  return out;
}

export function prepareQuery(canvas) {
  let work = canvas;
  let built = buildVariants(work);
  let best = pickBest(built.variants);
  let angle = 0;
  if (best) {
    angle = estimateAngle(best.mask, best.w, best.h);
    if (Math.abs(angle) >= 1.2) {
      const rotated = rotateCanvas(work, angle, built.fill);
      const rotatedBuilt = buildVariants(rotated);
      const rotatedBest = pickBest(rotatedBuilt.variants);
      // Trust the rotation only if a second estimate finds the line straighter.
      // Row variance alone is not reliable on a short line of type.
      if (rotatedBest) {
        const residual = estimateAngle(rotatedBest.mask, rotatedBest.w, rotatedBest.h);
        if (Math.abs(residual) < Math.abs(angle) * 0.6) {
          work = rotated;
          built = rotatedBuilt;
          best = rotatedBest;
        } else {
          angle = 0;
        }
      } else {
        angle = 0;
      }
    }
  }
  for (const variant of built.variants) delete variant.mask;
  return {
    canvas: work,
    variants: built.variants,
    angle,
    quality: best ? best.quality : 0,
  };
}

export function binarizeForOcr(canvas) {
  const { gray, w, h } = readCanvas(canvas);
  const threshold = otsu(gray);
  const { dark, count } = borderInkRatio(gray, w, h, threshold);
  const inkIsDark = dark / Math.max(1, count) < 0.55;
  const mask = localMask(gray, w, h, inkIsDark);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  const imageData = ctx.createImageData(w, h);
  const pixels = imageData.data;
  for (let i = 0; i < mask.length; i++) {
    const value = mask[i] ? 0 : 255;
    const p = i * 4;
    pixels[p] = value;
    pixels[p + 1] = value;
    pixels[p + 2] = value;
    pixels[p + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return out;
}

function scoreFeatureSets(query, font) {
  const parts = {
    pixel: pearson(query.blurred, font.blurred),
    sharp: pearson(query.grid, font.grid),
    edge: pearson(query.edge, font.edge),
    col: pearson(query.col, font.col),
    row: pearson(query.row, font.row),
    aspect: Math.exp(-Math.abs(Math.log(query.aspect / font.aspect)) * 2.4),
  };
  const score =
    0.28 * parts.pixel +
    0.18 * parts.sharp +
    0.22 * parts.edge +
    0.16 * parts.col +
    0.06 * parts.row +
    0.1 * parts.aspect;
  return { parts, score: clamp(score, 0, 1) };
}

function averageParts(a, b) {
  const out = {};
  for (const key of Object.keys(a)) out[key] = (a[key] + b[key]) / 2;
  return out;
}

function combineParts(parts) {
  const score =
    0.28 * parts.pixel +
    0.18 * parts.sharp +
    0.22 * parts.edge +
    0.16 * parts.col +
    0.06 * parts.row +
    0.1 * parts.aspect;
  return clamp(score, 0, 1);
}

function scoreAgainstVariants(coarseFont, fineFont, variants) {
  let best = null;
  for (const variant of variants) {
    const coarse = scoreFeatureSets(variant.coarse, coarseFont);
    let parts = coarse.parts;
    let score = coarse.score;
    if (fineFont) {
      const fine = scoreFeatureSets(variant.fine, fineFont);
      parts = averageParts(parts, fine.parts);
      score = combineParts(parts);
    }
    if (!best || score > best.score) {
      best = { score, parts, variant: variant.label };
    }
  }
  return best;
}

function renderMask(text, family, weight, gw, gh) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let size = 140;
  let font = `${weight} ${size}px "${family}"`;
  ctx.font = font;
  let width = ctx.measureText(text).width;
  if (width > 3000) {
    size = Math.max(30, Math.floor((size * 3000) / width));
    font = `${weight} ${size}px "${family}"`;
    ctx.font = font;
    width = ctx.measureText(text).width;
  }
  const pad = Math.ceil(size * 0.35);
  canvas.width = Math.max(8, Math.ceil(width) + pad * 2);
  canvas.height = Math.ceil(size * 1.9);
  const draw = canvas.getContext('2d', { willReadFrequently: true });
  draw.font = font;
  draw.fillStyle = '#000';
  draw.textBaseline = 'alphabetic';
  draw.fillText(text, pad, Math.round(size * 1.4));
  const data = draw.getImageData(0, 0, canvas.width, canvas.height).data;
  const w = canvas.width;
  const h = canvas.height;
  const mask = new Float32Array(w * h);
  let ink = 0;
  for (let i = 0; i < mask.length; i++) {
    mask[i] = data[i * 4 + 3] / 255;
    ink += mask[i];
  }
  if (ink < 10) return null;

  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] > 0.04) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0 || y1 < y0) return null;
  const box = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  return {
    grid: gridFromIntegral(integral(mask, w, h), w, h, box, gw, gh),
    aspect: box.w / box.h,
  };
}

function fontCssUrl(fonts, phrase) {
  const families = fonts
    .map((font) => {
      const family = encodeURIComponent(font.family).replace(/%20/g, '+');
      return `family=${family}:wght@${font.weights.join(';')}`;
    })
    .join('&');
  return `https://fonts.googleapis.com/css2?${families}&text=${encodeURIComponent(
    phrase,
  )}&display=swap`;
}

const sheetPromises = new Map();

function loadStylesheet(href) {
  if (sheetPromises.has(href)) return sheetPromises.get(href);
  const promise = new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) {
        sheetPromises.set(href, Promise.resolve(true));
      } else {
        sheetPromises.delete(href);
      }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 15000);
    link.onload = () => done(true);
    link.onerror = () => done(false);
    document.head.appendChild(link);
  });
  sheetPromises.set(href, promise);
  return promise;
}

function ensureFace(font, weight, phrase) {
  if (!font.google) return Promise.resolve(true);
  if (!font._faces) font._faces = new Map();
  const key = `${weight}\u0000${phrase}`;
  if (!font._faces.has(key)) {
    // A batch stylesheet can report loaded before every face is registered.
    // Retry briefly so a cold first visit does not skip half the library.
    const promise = (async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const faces = await document.fonts.load(
            `${weight} 100px "${font.family}"`,
            phrase,
          );
          if (faces.some((face) => face.status === 'loaded')) return true;
        } catch {
          // Fall through to the retry delay.
        }
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
      return false;
    })().then((ready) => {
      if (!ready) font._faces.delete(key);
      return ready;
    });
    font._faces.set(key, promise);
  }
  return font._faces.get(key);
}

async function loadFonts(fonts, phrase, onFont, isCancelled) {
  for (let i = 0; i < fonts.length; i += CSS_BATCH) {
    if (isCancelled()) return;
    const chunk = fonts.slice(i, i + CSS_BATCH);
    const ok = await loadStylesheet(fontCssUrl(chunk, phrase));
    if (isCancelled()) return;
    if (!ok) {
      await Promise.all(
        chunk.map(async (font) => {
          if (isCancelled()) return;
          const singleOk = await loadStylesheet(fontCssUrl([font], phrase));
          const ready = singleOk && (await ensureFace(font, font.weights[0], phrase));
          await onFont(font, ready);
        }),
      );
    } else {
      await Promise.all(
        chunk.map(async (font) => {
          if (isCancelled()) return;
          const ready = await ensureFace(font, font.weights[0], phrase);
          await onFont(font, ready);
        }),
      );
    }
  }
}

export function librarySize() {
  return (
    FONT_LIBRARY.length + SYSTEM_FONTS.filter((f) => systemFontAvailable(f.family)).length
  );
}

export async function findMatches({
  query,
  text,
  onProgress,
  isCancelled = () => false,
}) {
  const phrase = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!phrase) throw new Error('NO_TEXT');
  if (!query || !query.variants || !query.variants.length) throw new NoInkError();

  const bestQuality = Math.max(...query.variants.map((variant) => variant.quality));
  const variants = query.variants.filter(
    (variant) => variant.quality >= Math.max(0.08, bestQuality * 0.45),
  );
  if (!variants.length) throw new NoInkError();

  const system = SYSTEM_FONTS.filter((font) => systemFontAvailable(font.family));
  const pool = [...system, ...FONT_LIBRARY];
  const features = new Map();
  const candidates = [];
  let done = 0;

  const fontFeatures = (font, weight, fine) => {
    const key = `${font.family}\u0000${weight}\u0000${fine ? 'f' : 'c'}`;
    if (features.has(key)) return features.get(key);
    let result = null;
    try {
      const rendered = renderMask(
        phrase,
        font.family,
        weight,
        fine ? FINE_W : GRID_W,
        fine ? FINE_H : GRID_H,
      );
      if (rendered) {
        result = featureSet(
          rendered.grid,
          fine ? FINE_W : GRID_W,
          fine ? FINE_H : GRID_H,
          rendered.aspect,
        );
      }
    } catch {
      // A font that cannot render this phrase simply does not compete.
    }
    features.set(key, result);
    return result;
  };

  const scoreFont = (font, weight, fine) => {
    const coarse = fontFeatures(font, weight, false);
    if (!coarse) return null;
    const fineFeatures = fine ? fontFeatures(font, weight, true) : null;
    return scoreAgainstVariants(coarse, fineFeatures, variants);
  };

  const record = async (font, ready) => {
    if (isCancelled()) return;
    if (ready) {
      // Bold display type is common in photos, and a face that looks ordinary
      // at 400 can be the answer at 700. Score both extremes before cutting.
      const weights = [...new Set([font.weights[0], font.weights[font.weights.length - 1]])];
      let best = null;
      for (const weight of weights) {
        if (weight !== font.weights[0] && !(await ensureFace(font, weight, phrase))) {
          continue;
        }
        const scored = scoreFont(font, weight, false);
        if (scored && (!best || scored.score > best.score)) {
          best = { ...scored, weight };
        }
      }
      if (best) {
        candidates.push({
          font,
          name: font.name,
          family: font.family,
          category: font.category,
          google: font.google,
          ...best,
        });
      }
    }
    done++;
    onProgress?.({
      percent: Math.round((done / pool.length) * 65),
      stage: 'shape',
      done,
      total: pool.length,
    });
  };

  for (const font of system) await record(font, true);
  await loadFonts(FONT_LIBRARY, phrase, record, isCancelled);
  if (isCancelled()) return null;

  candidates.sort((a, b) => b.score - a.score);
  const shortlist = candidates.slice(0, COARSE_KEEP);
  const weightWork = shortlist.reduce(
    (sum, item) => sum + Math.max(0, item.font.weights.length - 1),
    0,
  );
  let weightDone = 0;
  for (const item of shortlist) {
    if (isCancelled()) return null;
    for (const weight of item.font.weights.slice(1)) {
      let ready = true;
      if (item.font.google) ready = await ensureFace(item.font, weight, phrase);
      weightDone++;
      onProgress?.({
        percent: weightWork
          ? 65 + Math.round((weightDone / weightWork) * 27)
          : 92,
        stage: 'weight',
        done: weightDone,
        total: weightWork,
      });
      if (!ready || isCancelled()) continue;
      const scored = scoreFont(item.font, weight, false);
      if (scored && scored.score > item.score) {
        item.weight = weight;
        item.score = scored.score;
        item.parts = scored.parts;
        item.variant = scored.variant;
      }
    }
  }
  if (!weightWork) {
    onProgress?.({ percent: 92, stage: 'weight', done: 0, total: 0 });
  }

  candidates.sort((a, b) => b.score - a.score);
  const finalists = candidates.slice(0, FINAL_KEEP);
  let finalDone = 0;
  for (const item of finalists) {
    if (isCancelled()) return null;
    const coarse = fontFeatures(item.font, item.weight, false);
    const fine = fontFeatures(item.font, item.weight, true);
    if (coarse) {
      const scored = scoreAgainstVariants(coarse, fine, variants);
      if (scored) {
        item.score = scored.score;
        item.parts = scored.parts;
        item.variant = scored.variant;
      }
    }
    finalDone++;
    onProgress?.({
      percent: 92 + Math.round((finalDone / FINAL_KEEP) * 8),
      stage: 'verify',
      done: finalDone,
      total: FINAL_KEEP,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  onProgress?.({ percent: 100, stage: 'done', done: 1, total: 1 });
  return candidates.slice(0, MAX_RESULTS).map(({ font, ...rest }) => rest);
}
