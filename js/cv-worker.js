/**
 * Web Worker OpenCV.js (WASM) — Mesin OMR Dual-Resolution & Realtime Tracking
 *
 * Berjalan 100% di background thread (tidak memblokir UI/kamera):
 * - Stream 1 ('track'): Tracking 4 sudut real-time pada resolusi ringan (~480 px, ~15-35ms)
 *   menggunakan OpenCV adaptiveThreshold + morphology + findContours + approxPolyDP.
 * - Stream 2 ('process'): Pemrosesan High-Res penuh dengan cv.warpPerspective (INTER_CUBIC),
 *   Flat-Field Illumination Normalization (GaussianBlur background division — kebal bayangan HP!),
 *   Auto-Snap Grid 25x10 + Micro-Centering per blok soal, dan pembacaan A-E + Identitas.
 *
 * Semua objek cv.Mat / cv.MatVector dibebaskan secara eksplisit di blok try/finally (zero memory leak).
 */

/* global cv, importScripts */

const OPENCV_SOURCES = [
  '../vendor/opencv.js',
  'https://docs.opencv.org/4.10.0/opencv.js',
  'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js',
];

// Konstanta template kanonik (disinkronkan dengan js/template.js)
const OPTIONS = ['A', 'B', 'C', 'D', 'E'];
const MAX_QUESTIONS = 50;

const JAW_W = 1464;
const JAW_H = 434;

const FULL_W = 900;
const FULL_H = 1172;
const FULL_REF = { x0: 40, y0: 40, w: 810, h: 1077 };

const JAWABAN_V_ROWS = [
  0.09424, 0.17728, 0.26134, 0.34581, 0.42986,
  0.59443, 0.67728, 0.76042, 0.84489, 0.92950,
];

const JAWABAN_U_GROUPS = [
  [0.06098, 0.08606, 0.11096, 0.13614, 0.16091],
  [0.25965, 0.28496, 0.30994, 0.33498, 0.35992],
  [0.46002, 0.48524, 0.51028, 0.53539, 0.56030],
  [0.66050, 0.68578, 0.71079, 0.73584, 0.76081],
  [0.85972, 0.88493, 0.90987, 0.93488, 0.95972],
];

const JAWABAN_BUBBLE_RADIUS_U = 0.0098;

const FULL_JAWABAN_BOX = {
  u0: 0.02356,
  u1: 1.01593,
  v0: 0.75162,
  v1: 0.97767,
};

const FULL_NAMA_GRID = {
  cols: 20,
  rows: 26,
  uFirst: 0.03553,
  uLast: 0.50624,
  vFirst: 0.24386,
  vLast: 0.71617,
  radiusU: 0.0095,
};

const FULL_NOPES_GRID = {
  uCols: [0.55471, 0.57959, 0.62908, 0.65403, 0.67871, 0.72841, 0.75329, 0.77797, 0.82759],
  rows: 10,
  vFirst: 0.22870,
  vLast: 0.39927,
  radiusU: 0.0095,
};

const FULL_PAKET_GRID = {
  cols: 2,
  rows: 10,
  uFirst: 0.97722,
  uLast: 1.00197,
  vFirst: 0.47753,
  vLast: 0.64740,
  radiusU: 0.0095,
};

const DEFAULT_CORNERS = {
  full: [
    { x: 0.055, y: 0.062 },
    { x: 0.947, y: 0.060 },
    { x: 0.947, y: 0.881 },
    { x: 0.055, y: 0.884 },
  ],
  jawaban: [
    { x: 0.06, y: 0.25 },
    { x: 0.94, y: 0.25 },
    { x: 0.94, y: 0.75 },
    { x: 0.06, y: 0.75 },
  ],
};

let cvReady = false;
let cvInitPromise = null;

// ============================================================================
// Inisialisasi OpenCV.js WASM
// ============================================================================

async function loadOpenCV() {
  if (cvReady) return true;
  if (cvInitPromise) return cvInitPromise;

  cvInitPromise = (async () => {
    let lastErr = null;
    for (const url of OPENCV_SOURCES) {
      try {
        const isLocal = url.startsWith('.');
        self.postMessage({
          type: 'status',
          message: isLocal ? 'Memuat OpenCV.js WASM lokal...' : 'Mengunduh OpenCV.js WASM...',
        });

        await new Promise((resolve, reject) => {
          let settled = false;
          const finish = (cvObj) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            // PENTING: OpenCV 4.10 Emscripten mengembalikan objek thenable yang masih punya .then!
            // Hapus properti .then agar tidak memicu infinite assimilation loop saat dipakai di async/Promise.
            if (cvObj && typeof cvObj.then === 'function') {
              try { delete cvObj.then; } catch { /* ignore */ }
            }
            self.cv = cvObj;
            resolve(true);
          };

          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error('Timeout inisialisasi WASM OpenCV (15s)'));
            }
          }, 15000);

          self.Module = {
            onRuntimeInitialized: () => {
              const obj = self.cv && typeof self.cv.Mat === 'function' ? self.cv : self.Module;
              finish(obj);
            },
          };

          importScripts(url);

          const cand = self.cv;
          if (cand && typeof cand.Mat === 'function') {
            finish(cand);
          } else if (typeof cand === 'function') {
            cand(self.Module).then((resolved) => finish(resolved)).catch(reject);
          } else if (cand && typeof cand.then === 'function') {
            cand.then((resolved) => finish(resolved));
          }
        });

        if (self.cv && typeof self.cv.Mat === 'function') {
          cvReady = true;
          return true;
        }
      } catch (err) {
        lastErr = err;
        console.warn('[cv-worker] Gagal memuat dari', url, err);
      }
    }
    throw lastErr || new Error('Gagal memuat OpenCV.js dari semua sumber.');
  })();

  return cvInitPromise;
}

// ============================================================================
// Helper Matematika & Geometri
// ============================================================================

function orderQuadPoints(pts) {
  // Urutkan 4 titik menjadi [TL, TR, BR, BL]
  const sortedBySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const tl = sortedBySum[0];
  const br = sortedBySum[3];
  const rem = [sortedBySum[1], sortedBySum[2]];
  // TR memiliki (x - y) lebih besar dibanding BL
  rem.sort((a, b) => b.x - b.y - (a.x - a.y));
  const tr = rem[0];
  const bl = rem[1];
  return [tl, tr, br, bl];
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function quadAnglesOk(q) {
  // Cek keempat sudut berada dalam kisaran wajar (55°..125°) agar tidak melengkung aneh
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4];
    const cur = q[i];
    const next = q[(i + 1) % 4];
    const v1x = prev.x - cur.x, v1y = prev.y - cur.y;
    const v2x = next.x - cur.x, v2y = next.y - cur.y;
    const d1 = Math.hypot(v1x, v1y);
    const d2 = Math.hypot(v2x, v2y);
    if (d1 < 10 || d2 < 10) return false;
    const cos = (v1x * v2x + v1y * v2y) / (d1 * d2);
    if (Math.abs(cos) > 0.56) return false;
  }
  return true;
}

function computeHomographyMat(srcPts, dstPts) {
  const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    srcPts[0].x, srcPts[0].y,
    srcPts[1].x, srcPts[1].y,
    srcPts[2].x, srcPts[2].y,
    srcPts[3].x, srcPts[3].y,
  ]);
  const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    dstPts[0].x, dstPts[0].y,
    dstPts[1].x, dstPts[1].y,
    dstPts[2].x, dstPts[2].y,
    dstPts[3].x, dstPts[3].y,
  ]);
  const M = cv.getPerspectiveTransform(srcTri, dstTri);
  srcTri.delete();
  dstTri.delete();
  return M;
}

function projectPointWithM(M, x, y) {
  const d = M.data64F;
  const w = d[6] * x + d[7] * y + d[8];
  return {
    x: (d[0] * x + d[1] * y + d[2]) / w,
    y: (d[3] * x + d[4] * y + d[5]) / w,
  };
}

// ============================================================================
// Deteksi Warna & Pra-Pemrosesan OpenCV
// ============================================================================

function detectColorModeFromRGBA(rgbaData, width, height) {
  let blueCount = 0;
  let total = 0;
  const step = Math.max(2, Math.floor(Math.sqrt((width * height) / 20000)));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const r = rgbaData[i];
      const g = rgbaData[i + 1];
      const b = rgbaData[i + 2];
      total++;
      const diff = b - r;
      if (diff > 18 && b > 55 && diff >= b * 0.14 && r < 195 && g >= r) {
        blueCount++;
      }
    }
  }
  const blueRatio = blueCount / Math.max(1, total);
  return { isBlueForm: blueRatio > 0.010, blueRatio };
}

/**
 * Membuat citra 1-channel Red-weighted (0.65R + 0.25G + 0.10B)
 * di mana tinta cetak biru LJK DAN arsiran pensil 2B keduanya tampak sangat gelap & tajam.
 */
function buildRedWeightedMat(srcRgba) {
  const w = srcRgba.cols;
  const h = srcRgba.rows;
  const src = srcRgba.data;
  const out = new cv.Mat(h, w, cv.CV_8UC1);
  const dst = out.data;
  const n = w * h;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    dst[p] = (src[i] * 0.65 + src[i + 1] * 0.25 + src[i + 2] * 0.10) | 0;
  }
  return out;
}

/**
 * Membuat citra 1-channel Blue-weighted (0.72B + 0.18G + 0.10R) untuk drop-out tinta biru LJK,
 * atau Luminance standar untuk fotokopi hitam-putih.
 */
function buildBubbleChannelMat(srcRgba, isBlueForm) {
  const w = srcRgba.cols;
  const h = srcRgba.rows;
  const src = srcRgba.data;
  const out = new cv.Mat(h, w, cv.CV_8UC1);
  const dst = out.data;
  const n = w * h;
  if (isBlueForm) {
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      dst[p] = (src[i + 2] * 0.72 + src[i + 1] * 0.18 + src[i] * 0.10) | 0;
    }
  } else {
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      dst[p] = (src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114) | 0;
    }
  }
  return out;
}

/**
 * Flat-Field Illumination Normalization dengan OpenCV Morphological Closing + GaussianBlur:
 * MORPH_CLOSE (Dilate -> Erode) pada resolusi 1/4 menghapus 100% semua bulatan hitam (29px)
 * sehingga menyisakan murni permukaan kertas + gradien bayangan tanpa ikut menggelapkan
 * isi bulatan yang dihitamkan pensil 2B!
 */
function normalizeIlluminationCV(grayMat) {
  const w = grayMat.cols;
  const h = grayMat.rows;
  const sw = Math.max(64, Math.round(w / 4));
  const sh = Math.max(32, Math.round(h / 4));

  const small = new cv.Mat();
  const closed = new cv.Mat();
  const smooth = new cv.Mat();
  const bgFull = new cv.Mat();
  const norm = new cv.Mat(h, w, cv.CV_8UC1);
  let kernel = null;

  try {
    // 1. Downscale 1/4 agar Morphological Closing besar (setara ~44px di full-res) selesai dalam < 2 ms!
    cv.resize(grayMat, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
    const kSize = Math.max(11, ((Math.round(sw * 0.032) | 1))); // ~13x13 di 1/4 res = ~52x52 px di full res!
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(kSize, kSize));
    // Dilate menghapus seluruh bulatan gelap & huruf; Erode mengembalikan tingkat kecerahan kertas lokal
    cv.morphologyEx(small, closed, cv.MORPH_CLOSE, kernel);
    cv.GaussianBlur(closed, smooth, new cv.Size(15, 15), 0, 0, cv.BORDER_REPLICATE);
    cv.resize(smooth, bgFull, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);

    const src = grayMat.data;
    const bg = bgFull.data;
    const dst = norm.data;
    const n = w * h;
    for (let p = 0; p < n; p++) {
      const b = bg[p] < 32 ? 32 : bg[p];
      const v = (src[p] * 245) / b;
      dst[p] = v >= 255 ? 255 : v <= 0 ? 0 : v | 0;
    }
    return norm;
  } finally {
    small.delete();
    closed.delete();
    smooth.delete();
    bgFull.delete();
    if (kernel) kernel.delete();
  }
}

/**
 * Membangun mask biner adaptif OpenCV (GAUSSIAN_C) + operasi morfologi opsional.
 */
function buildAdaptiveBinaryCV(redMat, blockSize = 25, C = 8, closeKernelSize = 0) {
  const blurred = new cv.Mat();
  const bin = new cv.Mat();
  try {
    cv.GaussianBlur(redMat, blurred, new cv.Size(3, 3), 0);
    const bs = blockSize % 2 === 1 ? blockSize : blockSize + 1;
    cv.adaptiveThreshold(blurred, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, bs, C);
    if (closeKernelSize > 0) {
      const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(closeKernelSize, closeKernelSize));
      cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k);
      k.delete();
    }
    return bin;
  } finally {
    blurred.delete();
  }
}

// ============================================================================
// Detektor 4 Sudut OpenCV: Kotak Jawaban (1-50) & LJK Utuh (A4)
// ============================================================================

/**
 * Mencari kontur persegi panjang / trapesium kotak JAWABAN menggunakan OpenCV findContours + approxPolyDP.
 * Sangat kuat untuk kamera HP live (termasuk rotasi miring ±25°, latar meja ramai, dan bayangan berat!).
 * Otomatis membedakan kotak luar (dengan header "JAWABAN", rasio ~3.11) vs kotak dalam (soal 1-50, rasio ~3.37).
 */
function findJawabanQuadByContoursCV(binMat) {
  const w = binMat.cols;
  const h = binMat.rows;
  const imgArea = w * h;

  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const work = binMat.clone();
  let bestQuad = null;
  let bestScore = -Infinity;

  try {
    // Tutup celah tipis 1-2px pada border agar kontur kotak tertutup sempurna
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.morphologyEx(work, work, cv.MORPH_CLOSE, kernel);
    kernel.delete();

    cv.findContours(work, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const binData = binMat.data;

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < imgArea * 0.05 || area > imgArea * 0.92) {
        cnt.delete();
        continue;
      }

      const peri = cv.arcLength(cnt, true);
      let foundPoly = null;

      for (const epsFactor of [0.018, 0.028, 0.04]) {
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, epsFactor * peri, true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          const pts = [];
          for (let k = 0; k < 4; k++) {
            pts.push({ x: approx.data32S[k * 2], y: approx.data32S[k * 2 + 1] });
          }
          approx.delete();
          foundPoly = orderQuadPoints(pts);
          break;
        }
        approx.delete();
      }
      cnt.delete();
      if (!foundPoly || !quadAnglesOk(foundPoly)) continue;

      const topW = dist(foundPoly[0], foundPoly[1]);
      const botW = dist(foundPoly[3], foundPoly[2]);
      const leftH = dist(foundPoly[0], foundPoly[3]);
      const rightH = dist(foundPoly[1], foundPoly[2]);
      const avgW = (topW + botW) / 2;
      const avgH = (leftH + rightH) / 2;
      if (avgW < w * 0.35 || avgH < 30) continue;

      // Perspektif wajar: perbandingan sisi berlawanan tidak ekstrem
      const wSym = Math.min(topW, botW) / Math.max(topW, botW);
      const hSym = Math.min(leftH, rightH) / Math.max(leftH, rightH);
      if (wSym < 0.72 || hSym < 0.72) continue;

      const ratio = avgW / avgH;
      // Kotak JAWABAN: ~3.37 (tanpa header) atau ~3.11 (termasuk header "JAWABAN")
      if (ratio < 2.45 || ratio > 4.25) continue;

      // Cek apakah kontur ini termasuk baris header "JAWABAN" (ada garis horizontal di v ≈ 0.076 dari atas!)
      let quad = foundPoly;
      const hasInnerHeaderLine = checkLineAcrossQuad(binData, w, h, foundPoly, 0.0766);
      if (hasInnerHeaderLine && ratio < 3.45) {
        // Potong bagian header atas (36 / 470 = 0.0766) supaya tepat di batas atas area soal 1-50!
        const t = 0.0766;
        quad = [
          { x: foundPoly[0].x + (foundPoly[3].x - foundPoly[0].x) * t, y: foundPoly[0].y + (foundPoly[3].y - foundPoly[0].y) * t },
          { x: foundPoly[1].x + (foundPoly[2].x - foundPoly[1].x) * t, y: foundPoly[1].y + (foundPoly[2].y - foundPoly[1].y) * t },
          foundPoly[2],
          foundPoly[3],
        ];
      }

      // Verifikasi pola khas isi kotak JAWABAN: gap tengah (v ≈ 0.512) harus JAUH lebih bersih dibanding baris soal (v ≈ 0.26 & 0.76)!
      const gapDensity = sampleRowDensityInQuad(binData, w, h, quad, 0.512);
      const row3Density = sampleRowDensityInQuad(binData, w, h, quad, 0.261);
      const row8Density = sampleRowDensityInQuad(binData, w, h, quad, 0.760);
      const avgBubbleDensity = (row3Density + row8Density) * 0.5;
      if (avgBubbleDensity < 0.14 || avgBubbleDensity - gapDensity < 0.06) continue;

      const finalRatio = ((dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2) /
                         ((dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2);
      const ratioScore = Math.max(0, 40 - Math.abs(finalRatio - 3.373) * 32);
      const contentScore = (avgBubbleDensity - gapDensity) * 90;
      const areaScore = Math.min(28, (area / imgArea) * 65);
      const symScore = (wSym + hSym) * 12;
      const totalScore = ratioScore + contentScore + areaScore + symScore;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestQuad = quad;
      }
    }
  } finally {
    work.delete();
    contours.delete();
    hierarchy.delete();
  }

  if (!bestQuad || bestScore < 42) return null;
  return {
    corners: bestQuad.map((p) => ({ x: p.x / w, y: p.y / h })),
    confidence: Math.min(0.98, Math.max(0.68, bestScore / 105)),
  };
}

function checkLineAcrossQuad(binData, w, h, quad, vFrac) {
  const left = {
    x: quad[0].x + (quad[3].x - quad[0].x) * vFrac,
    y: quad[0].y + (quad[3].y - quad[0].y) * vFrac,
  };
  const right = {
    x: quad[1].x + (quad[2].x - quad[1].x) * vFrac,
    y: quad[1].y + (quad[2].y - quad[1].y) * vFrac,
  };
  let hits = 0;
  const steps = 60;
  for (let s = 5; s <= steps - 5; s++) {
    const t = s / steps;
    const x = Math.round(left.x + (right.x - left.x) * t);
    const y = Math.round(left.y + (right.y - left.y) * t);
    let found = false;
    for (let dy = -2; dy <= 2; dy++) {
      const yy = y + dy;
      if (x >= 0 && x < w && yy >= 0 && yy < h && binData[yy * w + x] > 0) {
        found = true;
        break;
      }
    }
    if (found) hits++;
  }
  return hits / (steps - 9) > 0.62;
}

function sampleRowDensityInQuad(binData, w, h, quad, vFrac) {
  const left = {
    x: quad[0].x + (quad[3].x - quad[0].x) * vFrac,
    y: quad[0].y + (quad[3].y - quad[0].y) * vFrac,
  };
  const right = {
    x: quad[1].x + (quad[2].x - quad[1].x) * vFrac,
    y: quad[1].y + (quad[2].y - quad[1].y) * vFrac,
  };
  let hits = 0;
  const steps = 90;
  for (let s = 4; s <= steps - 4; s++) {
    const t = s / steps;
    const x = Math.round(left.x + (right.x - left.x) * t);
    const y = Math.round(left.y + (right.y - left.y) * t);
    if (x >= 0 && x < w && y >= 0 && y < h && binData[y * w + x] > 0) hits++;
  }
  return hits / (steps - 7);
}

/**
 * Mendeteksi 3 kotak fiducial solid (TL, TR, BL) menggunakan OpenCV findContours
 * pada mask biru adaptif bayangan (atau binary adaptive untuk fotokopi).
 */
function detectFullFiducialsCV(srcRgba, binMat, isBlueForm) {
  const w = srcRgba.cols;
  const h = srcRgba.rows;
  const minDim = Math.max(6, Math.floor(w * 0.014));
  const maxDim = Math.ceil(w * 0.060);

  const extractSquares = (maskMat) => {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const list = [];
    try {
      cv.findContours(maskMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const cnt = contours.get(i);
        const rect = cv.boundingRect(cnt);
        if (rect.width < minDim || rect.width > maxDim || rect.height < minDim || rect.height > maxDim) {
          cnt.delete();
          continue;
        }
        const asp = rect.height / rect.width;
        if (asp < 0.62 || asp > 1.52) {
          cnt.delete();
          continue;
        }
        const area = cv.contourArea(cnt);
        const fill = area / (rect.width * rect.height);
        cnt.delete();
        if (fill < 0.64) continue;

        const cx = rect.x + rect.width * 0.5;
        const cy = rect.y + rect.height * 0.5;
        list.push({
          x: cx,
          y: cy,
          bw: rect.width,
          bh: rect.height,
          fillRatio: fill,
          nx: cx / w,
          ny: cy / h,
        });
      }
    } finally {
      contours.delete();
      hierarchy.delete();
    }
    return list;
  };

  let candidates = [];
  if (isBlueForm) {
    const blueMask = new cv.Mat(h, w, cv.CV_8UC1);
    try {
      const s = srcRgba.data;
      const d = blueMask.data;
      const n = w * h;
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        const r = s[i], g = s[i + 1], b = s[i + 2];
        const diff = b - r;
        d[p] = diff > 16 && b > 40 && diff >= b * 0.14 && r < 192 && g >= r ? 255 : 0;
      }
      candidates = extractSquares(blueMask);
    } finally {
      blueMask.delete();
    }
  }

  if (candidates.length < 3) {
    candidates = extractSquares(binMat);
  }
  if (candidates.length < 3) return null;

  const tlCands = candidates.filter((c) => c.nx < 0.42 && c.ny < 0.42);
  const trCands = candidates.filter((c) => c.nx > 0.58 && c.ny < 0.42);
  const blCands = candidates.filter((c) => c.nx < 0.42 && c.ny > 0.52);
  if (!tlCands.length || !trCands.length || !blCands.length) return null;

  let bestTriple = null;
  let bestScore = -Infinity;

  for (const tl of tlCands) {
    for (const tr of trCands) {
      const dxTop = tr.x - tl.x, dyTop = tr.y - tl.y;
      const distTop = Math.hypot(dxTop, dyTop);
      if (distTop < w * 0.40) continue;

      for (const bl of blCands) {
        const dxLeft = bl.x - tl.x, dyLeft = bl.y - tl.y;
        const distLeft = Math.hypot(dxLeft, dyLeft);
        if (distLeft < h * 0.34) continue;

        const cosAngle = (dxTop * dxLeft + dyTop * dyLeft) / (distTop * distLeft);
        if (Math.abs(cosAngle) > 0.30) continue;

        const ratio = distTop / distLeft;
        if (ratio < 0.50 || ratio > 1.08) continue;

        const avgSize = (tl.bw + tr.bw + bl.bw) / 3;
        const sizeVar =
          (Math.abs(tl.bw - avgSize) + Math.abs(tr.bw - avgSize) + Math.abs(bl.bw - avgSize)) /
          Math.max(1, avgSize);

        const score =
          (1 - Math.abs(cosAngle) * 3) * 35 +
          (1 - Math.abs(ratio - 0.768) * 2.5) * 38 +
          (1 - sizeVar) * 15 +
          (tr.nx - tl.nx) * 26 +
          (bl.ny - tl.ny) * 20 +
          (tl.fillRatio + tr.fillRatio + bl.fillRatio) * 8;

        if (score > bestScore) {
          bestScore = score;
          bestTriple = { tl, tr, bl };
        }
      }
    }
  }

  if (!bestTriple) return null;
  const { tl, tr, bl } = bestTriple;
  let br = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
  const refined = refineBottomRightCV(binMat.data, w, h, tl, tr, bl, br);
  if (refined) br = refined;

  return {
    corners: [
      { x: tl.x / w, y: tl.y / h },
      { x: tr.x / w, y: tr.y / h },
      { x: br.x / w, y: br.y / h },
      { x: bl.x / w, y: bl.y / h },
    ],
    confidence: Math.min(0.98, Math.max(0.68, bestScore / 135)),
  };
}

function refineBottomRightCV(binData, w, h, tl, tr, bl, brEst) {
  const vx1 = tr.x - tl.x, vy1 = tr.y - tl.y;
  const vx2 = bl.x - tl.x, vy2 = bl.y - tl.y;

  const predRightX = tl.x + 1.016 * vx1 + 0.865 * vx2;
  const predTopY = tl.y + 1.016 * vy1 + 0.75162 * vy2;
  const predBotY = tl.y + 1.016 * vy1 + 0.97767 * vy2;
  const expectedBoxH = predBotY - predTopY;
  if (expectedBoxH < 28) return null;

  const hxEnd = Math.min(w - 5, Math.floor(Math.min(w - 5, predRightX) - 4));
  const hxStart = Math.max(4, Math.floor(hxEnd - w * 0.25));
  const hSpan = hxEnd - hxStart;
  if (hSpan < 26) return null;

  const countH = (y) => {
    const yi = Math.round(y);
    if (yi < 2 || yi >= h - 2) return 0;
    let cnt = 0;
    for (let x = hxStart; x <= hxEnd; x++) {
      if (binData[yi * w + x] || binData[(yi - 1) * w + x] || binData[(yi + 1) * w + x]) cnt++;
    }
    return cnt;
  };

  const searchY = Math.max(5, Math.round(expectedBoxH * 0.08));
  let bestDy = 0, bestPairScore = -1, bestTopHits = 0, bestBotHits = 0;
  for (let dy = -searchY; dy <= searchY; dy++) {
    const topHits = countH(predTopY + dy);
    const botHits = countH(predBotY + dy);
    const pairScore = Math.min(topHits, botHits) * 1.4 + (topHits + botHits) * 0.5;
    const proxBonus = 1 - Math.abs(dy) / (searchY + 1) * 0.08;
    if (pairScore * proxBonus > bestPairScore) {
      bestPairScore = pairScore * proxBonus;
      bestDy = dy;
      bestTopHits = topHits;
      bestBotHits = botHits;
    }
  }

  let newY = brEst.y;
  if (bestTopHits >= hSpan * 0.48 && bestBotHits >= hSpan * 0.48) {
    newY = brEst.y + bestDy / 0.978;
  }

  let newX = brEst.x;
  let foundRightEdge = false;
  const leftExpand = tl.x - bl.x;
  const minPlausibleRightX = leftExpand > 2.5 ? tr.x + 1 : predRightX - w * 0.032;

  if (predRightX < w - 12 && minPlausibleRightX < w - 5) {
    const searchX = Math.max(8, Math.round(w * 0.032));
    const x0 = Math.max(4, Math.floor(Math.max(minPlausibleRightX, predRightX - searchX)));
    const x1 = Math.min(w - 3, Math.ceil(predRightX + searchX));
    const vyStart = Math.max(4, Math.floor(predTopY + bestDy + expectedBoxH * 0.12));
    const vyEnd = Math.min(h - 5, Math.ceil(predBotY + bestDy - expectedBoxH * 0.12));
    const vSpan = vyEnd - vyStart;

    if (x1 - x0 >= 4 && vSpan >= 20) {
      let bestX = -1, bestXScore = -1;
      for (let x = x0; x <= x1; x++) {
        let cnt = 0, outsideCnt = 0;
        for (let y = vyStart; y <= vyEnd; y++) {
          if (binData[y * w + x] || binData[y * w + x - 1] || binData[y * w + x + 1]) cnt++;
          if (x + 5 < w && binData[y * w + x + 5]) outsideCnt++;
        }
        if (outsideCnt > vSpan * 0.25) continue;
        const proxBonus = 1 - Math.abs(x - predRightX) / (searchX + 1) * 0.08;
        if (cnt * proxBonus > bestXScore) {
          bestXScore = cnt * proxBonus;
          bestX = x;
        }
      }
      if (bestX >= 0 && bestXScore >= vSpan * 0.56) {
        newX = brEst.x + (bestX - predRightX);
        foundRightEdge = true;
      }
    }
  }

  if (!foundRightEdge && leftExpand > 2.5 && leftExpand < w * 0.09) {
    newX = tr.x + leftExpand * 0.72;
  }

  return { x: newX, y: newY };
}

/**
 * Fallback detektor kotak JAWABAN berbasis pasangan garis horizontal (saat 1 tepi terpotong keluar layar).
 */
function detectJawabanBoxLinesCV(binData, w, h) {
  const hStrength = new Float32Array(h);
  const hLeft = new Int32Array(h);
  const hRight = new Int32Array(h);

  for (let y = 3; y < h - 3; y++) {
    let bestRun = 0, curRun = 0, runStart = 0, bestL = 0, bestR = 0, gap = 0;
    for (let x = 2; x < w - 2; x++) {
      const hit =
        binData[y * w + x] ||
        binData[(y - 1) * w + x] ||
        binData[(y + 1) * w + x] ||
        binData[(y - 2) * w + x] ||
        binData[(y + 2) * w + x];
      if (hit) {
        if (curRun === 0) runStart = x;
        curRun += 1 + gap;
        gap = 0;
        if (curRun > bestRun) { bestRun = curRun; bestL = runStart; bestR = x; }
      } else {
        gap++;
        if (gap > 6) { curRun = 0; gap = 0; }
      }
    }
    if (bestRun >= w * 0.42) {
      hStrength[y] = bestRun / w;
      hLeft[y] = bestL;
      hRight[y] = bestR;
    }
  }

  const hLines = [];
  for (let y = 4; y < h - 4; y++) {
    if (hStrength[y] <= 0) continue;
    let isPeak = true;
    for (let d = -4; d <= 4; d++) {
      if (d !== 0 && hStrength[y + d] > hStrength[y]) { isPeak = false; break; }
    }
    if (isPeak && (hLines.length === 0 || y - hLines[hLines.length - 1].y > 6)) {
      hLines.push({ y, strength: hStrength[y], left: hLeft[y], right: hRight[y] });
    }
  }

  if (hLines.length < 2) return null;

  let bestCand = null, bestScore = -Infinity;
  for (let i = 0; i < hLines.length; i++) {
    for (let j = i + 1; j < hLines.length; j++) {
      const top = hLines[i], bot = hLines[j];
      const boxH = bot.y - top.y;
      if (boxH < h * 0.14 || boxH > h * 0.92) continue;

      const vy0 = top.y + Math.round(boxH * 0.12);
      const vy1 = bot.y - Math.round(boxH * 0.12);
      const vSpan = vy1 - vy0;
      if (vSpan < 20) continue;

      const leftBound = Math.max(2, Math.min(top.left, bot.left) - 18);
      const rightBound = Math.min(w - 3, Math.max(top.right, bot.right) + 18);

      let lx = -1, lHits = 0;
      for (let x = leftBound; x <= Math.min(w - 3, leftBound + Math.round(w * 0.14)); x++) {
        let cnt = 0;
        for (let y = vy0; y <= vy1; y++) {
          if (binData[y * w + x] || binData[y * w + x - 1] || binData[y * w + x + 1]) cnt++;
        }
        if (cnt > lHits) { lHits = cnt; lx = x; }
      }

      let rx = -1, rHits = 0;
      for (let x = rightBound; x >= Math.max(2, rightBound - Math.round(w * 0.10)); x--) {
        let cnt = 0, outCnt = 0;
        for (let y = vy0; y <= vy1; y++) {
          if (binData[y * w + x] || binData[y * w + x - 1] || binData[y * w + x + 1]) cnt++;
          if (x + 5 < w && binData[y * w + x + 5]) outCnt++;
        }
        if (outCnt > vSpan * 0.25) continue;
        if (cnt > rHits) { rHits = cnt; rx = x; }
      }

      const estL = lHits >= vSpan * 0.50 ? lx : Math.round((top.left + bot.left) / 2);
      let estR;
      if (rHits >= vSpan * 0.55) estR = rx;
      else if (Math.max(top.right, bot.right) >= w - 8) estR = Math.round(estL + boxH * 3.373);
      else estR = Math.round((top.right + bot.right) / 2);

      const boxW = estR - estL;
      if (boxW < w * 0.45) continue;
      const ratio = boxW / boxH;
      if (ratio < 2.25 || ratio > 4.45) continue;

      let headerBonus = 0;
      for (let k = 0; k < i; k++) {
        const g = (top.y - hLines[k].y) / boxH;
        if (g >= 0.05 && g <= 0.13) { headerBonus = 22; break; }
      }

      const quad = [
        { x: estL, y: top.y },
        { x: estR, y: top.y },
        { x: estR, y: bot.y },
        { x: estL, y: bot.y },
      ];
      const gapD = sampleRowDensityInQuad(binData, w, h, quad, 0.512);
      const rowD = (sampleRowDensityInQuad(binData, w, h, quad, 0.261) +
                    sampleRowDensityInQuad(binData, w, h, quad, 0.760)) * 0.5;
      if (rowD < 0.12) continue;

      const score =
        ((lHits + rHits) / (2 * vSpan)) * 24 +
        (top.strength + bot.strength) * 20 +
        headerBonus +
        (rowD - gapD) * 40 -
        Math.abs(ratio - 3.373) * 26;

      if (score > bestScore) {
        bestScore = score;
        bestCand = quad;
      }
    }
  }

  if (!bestCand || bestScore < 22) return null;
  const refined = refineQuadOnBinary(binData, w, h, bestCand);
  return {
    corners: refined.map((p) => ({ x: p.x / w, y: p.y / h })),
    confidence: Math.min(0.92, Math.max(0.62, bestScore / 82)),
  };
}

function refineQuadOnBinary(binData, w, h, pts) {
  const out = pts.map((p) => ({ ...p }));
  const boxH = Math.hypot(out[3].x - out[0].x, out[3].y - out[0].y);
  const searchY = Math.max(3, Math.round(boxH * 0.045));

  const refineStrip = (p0, p1, f0, f1) => {
    let bestDy = 0, bestSc = -1;
    const steps = 55;
    for (let dy = -searchY; dy <= searchY; dy++) {
      let cnt = 0;
      for (let s = 0; s <= steps; s++) {
        const t = f0 + (s / steps) * (f1 - f0);
        const x = Math.round(p0.x + t * (p1.x - p0.x));
        const y = Math.round(p0.y + t * (p1.y - p0.y) + dy);
        if (x >= 1 && x < w - 1 && y >= 1 && y < h - 1) {
          if (binData[y * w + x] || binData[(y - 1) * w + x] || binData[(y + 1) * w + x]) cnt++;
        }
      }
      const sc = cnt * (1 - Math.abs(dy) / (searchY + 1) * 0.08);
      if (sc > bestSc) { bestSc = sc; bestDy = dy; }
    }
    return bestSc >= steps * 0.46 ? bestDy : 0;
  };

  out[0].y += refineStrip(out[0], out[1], 0.06, 0.38);
  out[1].y += refineStrip(out[0], out[1], 0.62, 0.94);
  out[3].y += refineStrip(out[3], out[2], 0.06, 0.38);
  out[2].y += refineStrip(out[3], out[2], 0.62, 0.94);
  return out;
}

/**
 * Deteksi 4 sudut terpadu menggunakan OpenCV.js WASM.
 * Digunakan oleh Stream 1 (tracking realtime) maupun Stream 2 (high-res processing).
 */
function detectCornersCV(srcRgbaFull, mode = 'jawaban', targetW = 540) {
  const srcW = srcRgbaFull.cols;
  const srcH = srcRgbaFull.rows;
  const scale = Math.min(1, targetW / srcW);
  const w = Math.max(120, Math.round(srcW * scale));
  const h = Math.max(80, Math.round(srcH * scale));

  const resized = new cv.Mat();
  let redMat = null;
  let binMat = null;

  try {
    if (scale < 0.999) {
      cv.resize(srcRgbaFull, resized, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
    } else {
      srcRgbaFull.copyTo(resized);
    }

    const { isBlueForm } = detectColorModeFromRGBA(resized.data, w, h);
    redMat = buildRedWeightedMat(resized);
    binMat = buildAdaptiveBinaryCV(redMat, Math.max(17, (Math.round(w * 0.045) | 1)), 8, 0);

    if (mode === 'full') {
      const fullRes = detectFullFiducialsCV(resized, binMat, isBlueForm);
      if (fullRes) {
        return {
          corners: fullRes.corners,
          autoDetected: true,
          confidence: fullRes.confidence,
          isBlueForm,
          method: 'cv-fiducials',
          message: 'Marker sudut LJK terdeteksi (OpenCV)',
        };
      }
      return {
        corners: DEFAULT_CORNERS.full.map((p) => ({ ...p })),
        autoDetected: false,
        confidence: 0,
        isBlueForm,
        method: 'fallback',
        message: 'Arahkan kamera agar 4 sudut LJK terlihat jelas',
      };
    }

    // MODE 'jawaban' (Utama untuk kamera HP!)
    // Strategi 1: OpenCV Contour Quad Detector (mendukung miring ±25°, latar ramai, bayangan berat!)
    const contourRes = findJawabanQuadByContoursCV(binMat);
    if (contourRes && contourRes.confidence >= 0.72) {
      return {
        corners: contourRes.corners,
        autoDetected: true,
        confidence: contourRes.confidence,
        isBlueForm,
        method: 'cv-contour',
        message: 'Bingkai kotak JAWABAN (1–50) terkunci (OpenCV)',
      };
    }

    // Strategi 2: Jika foto adalah LJK utuh (misal upload A4 di mode Kotak Jawaban) -> deteksi fiducial lalu proyeksikan!
    const fullRes = detectFullFiducialsCV(resized, binMat, isBlueForm);
    if (fullRes) {
      const M = computeHomographyMat(
        [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
        fullRes.corners
      );
      try {
        const { u0, u1, v0, v1 } = FULL_JAWABAN_BOX;
        const projPts = [
          projectPointWithM(M, u0, v0),
          projectPointWithM(M, u1, v0),
          projectPointWithM(M, u1, v1),
          projectPointWithM(M, u0, v1),
        ];
        const refinedPx = refineQuadOnBinary(
          binMat.data,
          w,
          h,
          projPts.map((p) => ({ x: p.x * w, y: p.y * h }))
        );
        return {
          corners: refinedPx.map((p) => ({ x: p.x / w, y: p.y / h })),
          autoDetected: true,
          confidence: fullRes.confidence,
          isBlueForm,
          method: 'cv-fiducial-proj',
          message: 'Kotak JAWABAN pada LJK terdeteksi (OpenCV)',
        };
      } finally {
        M.delete();
      }
    }

    // Strategi 3: Detektor garis horizontal berpasangan (jika tepi kanan kotak terpotong keluar foto!)
    const lineRes = detectJawabanBoxLinesCV(binMat.data, w, h);
    if (lineRes) {
      return {
        corners: lineRes.corners,
        autoDetected: true,
        confidence: lineRes.confidence,
        isBlueForm,
        method: 'cv-lines',
        message: 'Bingkai kotak JAWABAN terdeteksi (OpenCV)',
      };
    }

    // Fallback bila belum terdeteksi
    const aspect = srcW / srcH;
    const targetRatio = 3.37;
    let boxW = 0.88;
    let boxH = (boxW * aspect) / targetRatio;
    if (boxH > 0.78) { boxH = 0.78; boxW = (boxH * targetRatio) / aspect; }
    const x0 = (1 - boxW) / 2;
    const y0 = (1 - boxH) / 2;
    return {
      corners: [
        { x: x0, y: y0 },
        { x: x0 + boxW, y: y0 },
        { x: x0 + boxW, y: y0 + boxH },
        { x: x0, y: y0 + boxH },
      ],
      autoDetected: false,
      confidence: 0,
      isBlueForm,
      method: 'fallback',
      message: 'Arahkan kotak JAWABAN (1–50) ke tengah kamera',
    };
  } finally {
    resized.delete();
    if (redMat) redMat.delete();
    if (binMat) binMat.delete();
  }
}

// ============================================================================
// Auto-Snap Grid 25x10 + Micro-Centering per Grup di Resolusi Penuh (1464x434)
// ============================================================================

function getBaseJawabanLayout(w = JAW_W, h = JAW_H) {
  const radius = w * JAWABAN_BUBBLE_RADIUS_U;
  const questions = [];
  for (let q = 1; q <= MAX_QUESTIONS; q++) {
    const groupIdx = Math.floor((q - 1) / 10);
    const rowIdx = (q - 1) % 10;
    const cy = JAWABAN_V_ROWS[rowIdx] * h;
    const bubbles = JAWABAN_U_GROUPS[groupIdx].map((u, optIdx) => ({
      option: OPTIONS[optIdx],
      cx: u * w,
      cy,
      r: radius,
    }));
    questions.push({ number: q, bubbles });
  }
  return questions;
}

function autoSnapJawabanLayoutCV(jawRgbaMat) {
  const w = jawRgbaMat.cols;
  const h = jawRgbaMat.rows;
  const redMat = buildRedWeightedMat(jawRgbaMat);
  const binMat = buildAdaptiveBinaryCV(redMat, 31, 9, 0);

  try {
    const ink = binMat.data;

    // 1. Profil vertikal kiri & kanan untuk koreksi Y + sisa kemiringan (tilt)
    const yProfL = new Float32Array(h);
    const yProfR = new Float32Array(h);
    const xL0 = Math.round(w * 0.04), xL1 = Math.round(w * 0.46);
    const xR0 = Math.round(w * 0.50), xR1 = Math.round(w * 0.97);
    for (let y = 8; y < h - 8; y++) {
      let sL = 0, sR = 0;
      const off = y * w;
      for (let x = xL0; x < xL1; x++) if (ink[off + x]) sL++;
      for (let x = xR0; x < xR1; x++) if (ink[off + x]) sR++;
      yProfL[y] = sL / (xL1 - xL0);
      yProfR[y] = sR / (xR1 - xR0);
    }

    const fitY = (prof) => {
      let bestSc = -Infinity, bestDy = 0, bestSy = 1.0;
      for (let sy = 0.93; sy <= 1.07; sy += 0.014) {
        for (let dy = -22; dy <= 22; dy += 2) {
          let sc = 0;
          for (let r = 0; r < JAWABAN_V_ROWS.length; r++) {
            const cy = Math.round((JAWABAN_V_ROWS[r] - 0.5) * h * sy + h * 0.5 + dy);
            if (cy < 8 || cy >= h - 8) { sc -= 5; continue; }
            for (let d = -8; d <= 8; d++) sc += prof[cy + d];
          }
          const gapY = Math.round((0.512 - 0.5) * h * sy + h * 0.5 + dy);
          if (gapY >= 5 && gapY < h - 5) {
            let gInk = 0;
            for (let d = -4; d <= 4; d++) gInk += prof[gapY + d];
            sc -= gInk * 2.3;
          }
          sc -= Math.abs(dy) * 0.015 + Math.abs(sy - 1) * 1.4;
          if (sc > bestSc) { bestSc = sc; bestDy = dy; bestSy = sy; }
        }
      }
      return { dy: bestDy, scaleY: bestSy };
    };

    const fitL = fitY(yProfL);
    const fitR = fitY(yProfR);

    // 2. Profil horizontal 25 kolom A-E untuk mengunci dx & scaleX
    const xProf = new Float32Array(w);
    for (let r = 0; r < JAWABAN_V_ROWS.length; r++) {
      const cyAvg = Math.round(JAWABAN_V_ROWS[r] * h + (fitL.dy + fitR.dy) * 0.5);
      const y0 = Math.max(4, cyAvg - 10);
      const y1 = Math.min(h - 5, cyAvg + 10);
      for (let y = y0; y <= y1; y++) {
        const off = y * w;
        for (let x = 20; x < w - 10; x++) {
          if (ink[off + x]) xProf[x]++;
        }
      }
    }

    const allU = JAWABAN_U_GROUPS.flat();
    const interGroupGaps = [0.205, 0.405, 0.605, 0.805];
    let bestXSc = -Infinity, bestDx = 0, bestSx = 1.0;

    for (let sx = 0.90; sx <= 1.12; sx += 0.008) {
      for (let dx = -44; dx <= 44; dx += 2) {
        let sc = 0, valid = 0;
        for (let c = 0; c < allU.length; c++) {
          const cx = Math.round(allU[c] * w * sx + dx);
          if (cx < 10 || cx >= w - 10) continue;
          valid++;
          for (let d = -7; d <= 7; d++) sc += xProf[cx + d];
        }
        if (valid < 20) continue;
        sc /= valid;

        let gapPen = 0;
        for (const gu of interGroupGaps) {
          const gx = Math.round(gu * w * sx + dx);
          if (gx >= 8 && gx < w - 8) {
            for (let d = -5; d <= 5; d++) gapPen += xProf[gx + d];
          }
        }
        sc -= (gapPen / interGroupGaps.length) * 0.65;
        sc -= Math.abs(dx) * 0.4 + Math.abs(sx - 1) * 45;

        if (sc > bestXSc) { bestXSc = sc; bestDx = dx; bestSx = sx; }
      }
    }

    // 3. Micro-centering lokal (±3 px X & ±4 px Y) per blok 10-soal untuk mengatasi kertas HP yang agak melengkung.
    // Hanya menyampel opsi B, C, D, E (indeks 1..4) agar tidak tertarik ke angka nomor soal (1..50) di kiri opsi A!
    const groupOffsets = [];
    for (let g = 0; g < 5; g++) {
      const gU = JAWABAN_U_GROUPS[g];
      const uMid = gU[2];
      const t = Math.max(0, Math.min(1, (uMid - 0.16) / 0.68));
      const baseDy = fitL.dy * (1 - t) + fitR.dy * t;
      const baseSy = fitL.scaleY * (1 - t) + fitR.scaleY * t;

      let bestGScore = -Infinity, bestGdx = 0, bestGdy = 0;
      const ringR = Math.round(w * JAWABAN_BUBBLE_RADIUS_U * bestSx * 0.92);
      const d7 = Math.round(ringR * 0.707);

      for (let gdy = -4; gdy <= 4; gdy += 1) {
        for (let gdx = -3; gdx <= 3; gdx += 1) {
          let sc = 0;
          for (let r = 0; r < 10; r++) {
            const cy = Math.round((JAWABAN_V_ROWS[r] - 0.5) * h * baseSy + h * 0.5 + baseDy + gdy);
            if (cy < 12 || cy >= h - 12) continue;
            for (let opt = 1; opt < 5; opt++) {
              const cx = Math.round(gU[opt] * w * bestSx + bestDx + gdx);
              if (cx < 12 || cx >= w - 12) continue;
              if (ink[cy * w + (cx + ringR)]) sc++;
              if (ink[cy * w + (cx - ringR)]) sc++;
              if (ink[(cy + ringR) * w + cx]) sc++;
              if (ink[(cy - ringR) * w + cx]) sc++;
              if (ink[(cy + d7) * w + (cx + d7)]) sc++;
              if (ink[(cy + d7) * w + (cx - d7)]) sc++;
              if (ink[(cy - d7) * w + (cx + d7)]) sc++;
              if (ink[(cy - d7) * w + (cx - d7)]) sc++;
            }
          }
          sc -= (Math.abs(gdx) + Math.abs(gdy)) * 1.8;
          if (sc > bestGScore) { bestGScore = sc; bestGdx = gdx; bestGdy = gdy; }
        }
      }
      groupOffsets.push({ dx: bestGdx, dy: bestGdy });
    }

    const base = getBaseJawabanLayout(w, h);
    return base.map((q) => {
      const gIdx = Math.floor((q.number - 1) / 10);
      const rIdx = (q.number - 1) % 10;
      const baseV = JAWABAN_V_ROWS[rIdx];
      const gOff = groupOffsets[gIdx];
      const bubbles = q.bubbles.map((b, optIdx) => {
        const baseU = JAWABAN_U_GROUPS[gIdx][optIdx];
        const cx = baseU * w * bestSx + bestDx + gOff.dx;
        const t = Math.max(0, Math.min(1, (baseU - 0.16) / 0.68));
        const dy = fitL.dy * (1 - t) + fitR.dy * t + gOff.dy;
        const sy = fitL.scaleY * (1 - t) + fitR.scaleY * t;
        const cy = (baseV - 0.5) * h * sy + h * 0.5 + dy;
        return {
          option: b.option,
          cx,
          cy,
          r: b.r * Math.min(bestSx, sy),
        };
      });
      return { number: q.number, bubbles };
    });
  } finally {
    redMat.delete();
    binMat.delete();
  }
}

// ============================================================================
// Pembacaan Bulatan Berbasis Citra Flat-Field Normalized OpenCV
// ============================================================================

function scoreBubbleNorm(normMat, cx, cy, r, isBlueForm) {
  const w = normMat.cols;
  const h = normMat.rows;
  const data = normMat.data;

  // 1. Estimasi kecerahan kertas lokal di ring luar bulatan (persentil ke-80)
  const bgSamples = [];
  const bgR1 = Math.max(4, r * 1.35);
  const bgR2 = Math.max(6, r * 1.85);
  const bgStep = Math.max(1, Math.round(r * 0.3));
  const xMinBg = Math.max(0, Math.floor(cx - bgR2));
  const xMaxBg = Math.min(w - 1, Math.ceil(cx + bgR2));
  const yMinBg = Math.max(0, Math.floor(cy - bgR2));
  const yMaxBg = Math.min(h - 1, Math.ceil(cy + bgR2));

  for (let y = yMinBg; y <= yMaxBg; y += bgStep) {
    const off = y * w;
    for (let x = xMinBg; x <= xMaxBg; x += bgStep) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 >= bgR1 * bgR1 && d2 <= bgR2 * bgR2) {
        bgSamples.push(data[off + x]);
      }
    }
  }
  bgSamples.sort((a, b) => a - b);
  const localBg = bgSamples.length ? bgSamples[Math.floor(bgSamples.length * 0.80)] : 245;

  // 2. Sampel isi dalam bulatan (radius 0.68 * r)
  const innerR = Math.max(3, r * 0.68);
  const innerR2 = innerR * innerR;
  const xMin = Math.max(0, Math.floor(cx - innerR));
  const xMax = Math.min(w - 1, Math.ceil(cx + innerR));
  const yMin = Math.max(0, Math.floor(cy - innerR));
  const yMax = Math.min(h - 1, Math.ceil(cy + innerR));

  const innerVals = [];
  let sumVal = 0;
  let softDarkCount = 0;
  // Ambang lembut: turun ~11% dari kertas lokal sudah terhitung piksel arsiran pensil tipis!
  const softCutoff = Math.min(localBg - 14, localBg * (isBlueForm ? 0.89 : 0.86));

  for (let y = yMin; y <= yMax; y++) {
    const dy = y - cy;
    const off = y * w;
    for (let x = xMin; x <= xMax; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= innerR2) {
        const val = data[off + x];
        innerVals.push(val);
        sumVal += val;
        if (val < softCutoff) softDarkCount++;
      }
    }
  }
  const total = innerVals.length;
  if (total === 0) return 0;

  // Rata-rata keseluruhan isi bulatan
  const innerMean = sumVal / total;
  const meanContrast = Math.max(0, Math.min(1, (localBg - innerMean) / Math.max(45, localBg * 0.56)));

  // Rata-rata 45% piksel tergelap di dalam bulatan: sangat peka terhadap arsiran tipis / tidak penuh 100%!
  innerVals.sort((a, b) => a - b);
  const darkSliceN = Math.max(1, Math.floor(total * 0.45));
  let darkSliceSum = 0;
  for (let k = 0; k < darkSliceN; k++) darkSliceSum += innerVals[k];
  const darkSliceMean = darkSliceSum / darkSliceN;
  const coreContrast = Math.max(0, Math.min(1, (localBg - darkSliceMean) / Math.max(45, localBg * 0.60)));

  const softDarkFrac = softDarkCount / total;

  // Gabungan seimbang: peka terhadap arsiran tipis & tidak penuh, namun tetap stabil pada bulatan kosong
  return 0.45 * meanContrast + 0.30 * coreContrast + 0.25 * softDarkFrac;
}

/**
 * Pembacaan 2-Pass Sheet-Adaptive:
 * - Pass 1: Ukur skor seluruh bulatan & estimasi tingkat kebisingan bulatan kosong (emptyNoise)
 *   serta ketebalan arsiran khas siswa pada lembar ini (typicalMarkNet).
 * - Pass 2: Sesuaikan ambang secara otomatis per lembar siswa sehingga pensil tipis (kurang hitam)
 *   tetap terdeteksi akurat tanpa menimbulkan false positive pada soal yang benar-benar kosong!
 */
function readAnswersCV(normMat, layout, questionCount, isBlueForm, sensitivity) {
  const count = Math.min(questionCount, layout.length);
  const s = Math.max(0.1, Math.min(0.9, sensitivity));

  // Pass 1: hitung skor mentah dan netScore (relatif terhadap 3 bulatan paling terang per baris)
  const rowsData = [];
  const emptyDiffs = [];
  const rowMaxNets = [];

  for (let i = 0; i < count; i++) {
    const q = layout[i];
    const rawScores = q.bubbles.map((b) => scoreBubbleNorm(normMat, b.cx, b.cy, b.r, isBlueForm));
    const sorted = [...rawScores].sort((a, b) => a - b);
    const baseline = (sorted[0] + sorted[1] + sorted[2]) / 3;
    const netScores = rawScores.map((sc) => Math.max(0, sc - baseline));

    // Catat sebaran noise antar bulatan kosong pada baris ini (selisih sorted[2] - sorted[0])
    emptyDiffs.push(Math.max(0, sorted[2] - sorted[0]));
    const sortedNet = [...netScores].sort((a, b) => b - a);
    rowMaxNets.push(sortedNet[0]);
    rowsData.push({ q, rawScores, baseline, netScores, maxNet: sortedNet[0], secondNet: sortedNet[1] });
  }

  // Estimasi noise bulatan kosong (persentil ke-85) & ketebalan arsiran khas siswa (persentil ke-65)
  const sortedEmpty = [...emptyDiffs].sort((a, b) => a - b);
  const emptyNoise = sortedEmpty.length ? sortedEmpty[Math.floor(sortedEmpty.length * 0.85)] : 0.03;

  const significantNets = rowMaxNets.filter((v) => v > Math.max(0.055, emptyNoise * 1.8)).sort((a, b) => a - b);
  const typicalMarkNet = significantNets.length >= 3
    ? significantNets[Math.floor(significantNets.length * 0.60)]
    : 0.28;

  // Kalibrasi ambang adaptif (dipengaruhi slider sensitivity: 0.50 = seimbang, >0.50 = makin sensitif untuk pensil sangat tipis)
  const sensScale = 1.0 - (s - 0.5) * 0.9; // 0.5 -> 1.0, 0.8 -> 0.73, 0.2 -> 1.27
  const noiseFloor = Math.max(isBlueForm ? 0.055 : 0.070, emptyNoise * 2.15);
  const adaptiveRelThresh = Math.max(
    noiseFloor,
    Math.min(isBlueForm ? 0.14 : 0.16, typicalMarkNet * 0.34)
  ) * sensScale;
  const adaptiveAbsThresh = Math.max(
    isBlueForm ? 0.095 : 0.13,
    Math.min(isBlueForm ? 0.24 : 0.29, adaptiveRelThresh * 1.45)
  );

  // Pass 2: keputusan tiap nomor soal
  const results = [];
  for (let i = 0; i < count; i++) {
    const { q, rawScores, netScores, maxNet, secondNet } = rowsData[i];
    const markedIndices = [];

    for (let opt = 0; opt < 5; opt++) {
      const raw = rawScores[opt];
      const net = netScores[opt];
      const passesStandard = raw >= adaptiveAbsThresh && net >= adaptiveRelThresh;

      // Jalur khusus arsiran sangat tipis namun tunggal & sangat menonjol dibanding 4 bulatan kosong di baris itu
      const isClearSinglePeak =
        net === maxNet &&
        net >= noiseFloor * (0.92 * sensScale) &&
        raw >= adaptiveAbsThresh * 0.78 &&
        maxNet >= Math.max(0.045, secondNet * 2.15);

      if ((passesStandard || isClearSinglePeak) && net >= maxNet * 0.56) {
        markedIndices.push(opt);
      }
    }

    let selected = '';
    let status = 'blank';
    if (markedIndices.length === 1) {
      selected = OPTIONS[markedIndices[0]];
      status = 'single';
    } else if (markedIndices.length > 1) {
      selected = markedIndices.map((idx) => OPTIONS[idx]).join(',');
      status = 'multiple';
    }

    results.push({
      number: q.number,
      selected,
      markedIndices,
      readStatus: status,
      scores: rawScores,
      netScores,
      confidence: markedIndices.length === 1 ? Math.min(1, maxNet / Math.max(0.10, adaptiveRelThresh * 2.0)) : 0,
    });
  }
  return results;
}

function readStudentIdentityCV(warpedRgbaMat, isBlueForm, sensitivity) {
  const bubbleCh = buildBubbleChannelMat(warpedRgbaMat, isBlueForm);
  const normMat = normalizeIlluminationCV(bubbleCh);
  bubbleCh.delete();

  try {
    const s = Math.max(0.1, Math.min(0.9, sensitivity));
    const absThresh = (isBlueForm ? 0.27 : 0.33) - (s - 0.5) * 0.18;
    const relThresh = (isBlueForm ? 0.14 : 0.16) - (s - 0.5) * 0.09;

    const readCol = (cx, yList, r, labels) => {
      const scores = yList.map((cy) => scoreBubbleNorm(normMat, cx, cy, r, isBlueForm));
      const sorted = [...scores].sort((a, b) => a - b);
      const colMed = sorted[Math.floor(sorted.length * 0.5)];
      let bestIdx = -1, bestNet = 0;
      for (let i = 0; i < scores.length; i++) {
        const nb = [];
        for (let d = -2; d <= 2; d++) {
          if (d !== 0 && i + d >= 0 && i + d < scores.length) nb.push(scores[i + d]);
        }
        nb.sort((a, b) => a - b);
        const localBase = nb.length ? nb[Math.floor(nb.length / 2)] : colMed;
        const base = Math.max(colMed, localBase);
        const net = scores[i] - base;
        if (scores[i] >= absThresh && net >= relThresh && net > bestNet) {
          bestNet = net;
          bestIdx = i;
        }
      }
      return bestIdx >= 0 ? labels[bestIdx] : '';
    };

    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    const namaR = FULL_REF.w * FULL_NAMA_GRID.radiusU;
    const namaYs = Array.from({ length: FULL_NAMA_GRID.rows }, (_, r) =>
      FULL_REF.y0 + (FULL_NAMA_GRID.vFirst + (r / (FULL_NAMA_GRID.rows - 1)) * (FULL_NAMA_GRID.vLast - FULL_NAMA_GRID.vFirst)) * FULL_REF.h
    );
    const namaChars = Array.from({ length: FULL_NAMA_GRID.cols }, (_, c) => {
      const u = FULL_NAMA_GRID.uFirst + (c / (FULL_NAMA_GRID.cols - 1)) * (FULL_NAMA_GRID.uLast - FULL_NAMA_GRID.uFirst);
      return readCol(FULL_REF.x0 + u * FULL_REF.w, namaYs, namaR, alphabet) || ' ';
    });
    const name = namaChars.join('').replace(/\s+/g, ' ').trim();

    const digits = '0123456789'.split('');
    const nopesR = FULL_REF.w * FULL_NOPES_GRID.radiusU;
    const nopesYs = Array.from({ length: FULL_NOPES_GRID.rows }, (_, r) =>
      FULL_REF.y0 + (FULL_NOPES_GRID.vFirst + (r / (FULL_NOPES_GRID.rows - 1)) * (FULL_NOPES_GRID.vLast - FULL_NOPES_GRID.vFirst)) * FULL_REF.h
    );
    const nopesDigits = FULL_NOPES_GRID.uCols.map((u) => readCol(FULL_REF.x0 + u * FULL_REF.w, nopesYs, nopesR, digits));
    const participantNo = nopesDigits.some(Boolean)
      ? [nopesDigits.slice(0, 2).join(''), nopesDigits.slice(2, 5).join(''), nopesDigits.slice(5, 8).join(''), nopesDigits.slice(8, 9).join('')].filter(Boolean).join('-')
      : '';

    const paketR = FULL_REF.w * FULL_PAKET_GRID.radiusU;
    const paketYs = Array.from({ length: FULL_PAKET_GRID.rows }, (_, r) =>
      FULL_REF.y0 + (FULL_PAKET_GRID.vFirst + (r / (FULL_PAKET_GRID.rows - 1)) * (FULL_PAKET_GRID.vLast - FULL_PAKET_GRID.vFirst)) * FULL_REF.h
    );
    const packet = [FULL_PAKET_GRID.uFirst, FULL_PAKET_GRID.uLast]
      .map((u) => readCol(FULL_REF.x0 + u * FULL_REF.w, paketYs, paketR, digits))
      .join('');

    return { name, participantNo, packet };
  } finally {
    normMat.delete();
  }
}

// ============================================================================
// Pipeline High-Res Full Processing
// ============================================================================

function processHighResCV(msg) {
  const t0 = performance.now();
  const {
    buffer,
    width,
    height,
    mode = 'jawaban',
    cornersNorm = null,
    autoDetect = true,
    questionCount = MAX_QUESTIONS,
    sensitivity = 0.50,
    isBlueFormOverride = null,
    enableAutoSnap = true,
  } = msg;

  const srcRgba = cv.matFromArray(height, width, cv.CV_8UC4, new Uint8Array(buffer));
  let jawMat = null;
  let fullMat = null;
  let bubbleCh = null;
  let normMat = null;

  try {
    let corners = cornersNorm;
    let autoDetected = false;
    let confidence = 0.5;
    let detectMessage = 'Penyesuaian sudut manual';
    let isBlueForm;

    if (autoDetect || !corners) {
      const det = detectCornersCV(srcRgba, mode, 620);
      corners = det.corners;
      autoDetected = det.autoDetected;
      confidence = det.confidence;
      detectMessage = det.message;
      isBlueForm = isBlueFormOverride !== null ? isBlueFormOverride : det.isBlueForm;
    } else {
      const colorInfo = detectColorModeFromRGBA(srcRgba.data, width, height);
      isBlueForm = isBlueFormOverride !== null ? isBlueFormOverride : colorInfo.isBlueForm;
    }

    const srcQuad = corners.map((p) => ({ x: p.x * width, y: p.y * height }));
    let identity = { name: '', participantNo: '', packet: '' };

    if (mode === 'full') {
      // 1. Warp LJK utuh untuk baca identitas siswa
      const fullDst = [
        { x: FULL_REF.x0, y: FULL_REF.y0 },
        { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 },
        { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 + FULL_REF.h },
        { x: FULL_REF.x0, y: FULL_REF.y0 + FULL_REF.h },
      ];
      const Mfull = computeHomographyMat(srcQuad, fullDst);
      fullMat = new cv.Mat();
      cv.warpPerspective(srcRgba, fullMat, Mfull, new cv.Size(FULL_W, FULL_H), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
      Mfull.delete();

      identity = readStudentIdentityCV(fullMat, isBlueForm, sensitivity);

      // 2. Proyeksikan langsung ke kotak JAWABAN beresolusi tinggi (1464 x 434)
      const Mref = computeHomographyMat(
        [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
        srcQuad
      );
      const jawSrc = [
        projectPointWithM(Mref, FULL_JAWABAN_BOX.u0, FULL_JAWABAN_BOX.v0),
        projectPointWithM(Mref, FULL_JAWABAN_BOX.u1, FULL_JAWABAN_BOX.v0),
        projectPointWithM(Mref, FULL_JAWABAN_BOX.u1, FULL_JAWABAN_BOX.v1),
        projectPointWithM(Mref, FULL_JAWABAN_BOX.u0, FULL_JAWABAN_BOX.v1),
      ];
      Mref.delete();

      const Mjaw = computeHomographyMat(jawSrc, [
        { x: 0, y: 0 }, { x: JAW_W, y: 0 }, { x: JAW_W, y: JAW_H }, { x: 0, y: JAW_H },
      ]);
      jawMat = new cv.Mat();
      cv.warpPerspective(srcRgba, jawMat, Mjaw, new cv.Size(JAW_W, JAW_H), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
      Mjaw.delete();
    } else {
      const Mjaw = computeHomographyMat(srcQuad, [
        { x: 0, y: 0 }, { x: JAW_W, y: 0 }, { x: JAW_W, y: JAW_H }, { x: 0, y: JAW_H },
      ]);
      jawMat = new cv.Mat();
      cv.warpPerspective(srcRgba, jawMat, Mjaw, new cv.Size(JAW_W, JAW_H), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
      Mjaw.delete();
    }

    // 3. Auto-Snap Grid 25x10 + Micro-Centering per blok soal di resolusi 1464x434
    const jawabanLayout = enableAutoSnap ? autoSnapJawabanLayoutCV(jawMat) : getBaseJawabanLayout(JAW_W, JAW_H);

    // 4. Flat-Field Illumination Normalization (menghilangkan bayangan HP!) & Baca 50 soal
    bubbleCh = buildBubbleChannelMat(jawMat, isBlueForm);
    normMat = normalizeIlluminationCV(bubbleCh);
    const answers = readAnswersCV(normMat, jawabanLayout, questionCount, isBlueForm, sensitivity);

    // Salin RGBA kotak JAWABAN hasil warp untuk dikirim ke main thread (Transferable zero-copy)
    const jawOutBytes = new Uint8ClampedArray(jawMat.data);
    const elapsedMs = Math.round(performance.now() - t0);

    return {
      result: {
        mode,
        isBlueForm,
        corners,
        autoDetected,
        confidence,
        detectMessage,
        jawabanWidth: JAW_W,
        jawabanHeight: JAW_H,
        jawabanBuffer: jawOutBytes.buffer,
        jawabanLayout,
        answers,
        identity,
        elapsedMs,
        engine: 'opencv-wasm',
      },
      transfer: [jawOutBytes.buffer],
    };
  } finally {
    srcRgba.delete();
    if (jawMat) jawMat.delete();
    if (fullMat) fullMat.delete();
    if (bubbleCh) bubbleCh.delete();
    if (normMat) normMat.delete();
  }
}

// ============================================================================
// Message Handler
// ============================================================================

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || !msg.type) return;

  if (msg.type === 'init') {
    try {
      await loadOpenCV();
      self.postMessage({
        type: 'ready',
        backend: 'opencv-wasm',
        version: (self.cv && self.cv.VERSION) || '4.10.0',
      });
    } catch (err) {
      self.postMessage({
        type: 'init-error',
        error: err?.message || 'Gagal memuat OpenCV.js WASM',
      });
    }
    return;
  }

  if (!cvReady) {
    try {
      await loadOpenCV();
    } catch (err) {
      self.postMessage({ type: 'job-error', id: msg.id, error: err?.message || 'OpenCV belum siap' });
      return;
    }
  }

  if (msg.type === 'track') {
    const t0 = performance.now();
    const srcRgba = cv.matFromArray(msg.height, msg.width, cv.CV_8UC4, new Uint8Array(msg.buffer));
    try {
      const det = detectCornersCV(srcRgba, msg.mode || 'jawaban', 460);
      self.postMessage({
        type: 'track-result',
        id: msg.id,
        detected: det.autoDetected,
        corners: det.corners,
        confidence: det.confidence,
        isBlueForm: det.isBlueForm,
        method: det.method,
        message: det.message,
        elapsedMs: Math.round(performance.now() - t0),
      });
    } catch (err) {
      self.postMessage({
        type: 'track-result',
        id: msg.id,
        detected: false,
        corners: null,
        confidence: 0,
        error: err?.message || 'Track error',
      });
    } finally {
      srcRgba.delete();
    }
    return;
  }

  if (msg.type === 'process') {
    try {
      const { result, transfer } = processHighResCV(msg);
      self.postMessage({ type: 'process-result', id: msg.id, ...result }, transfer);
    } catch (err) {
      self.postMessage({
        type: 'job-error',
        id: msg.id,
        error: err?.message || 'Gagal memproses LJK di OpenCV Worker',
      });
    }
  }
};
