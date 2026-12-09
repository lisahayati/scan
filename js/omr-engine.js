/**
 * Mesin OMR (Optical Mark Recognition) Pure JavaScript + HTML5 Canvas
 * Tanpa backend, tanpa dependensi eksternal berat.
 *
 * Fitur utama:
 * - Auto-deteksi fiducial biru / fotokopi hitam-putih
 * - 8-DOF Perspective Homography (Gaussian elimination) + bilinear warping
 * - Fine-alignment mikro pada garis bingkai kotak JAWABAN
 * - Blue-channel drop-out scoring (tinta biru LJK menghilang, pensil 2B sangat kontras)
 * - Fallback adaptif untuk LJK fotokopi hitam-putih
 * - Pembacaan otomatis Jawaban 1-50 (A-E), Nama Peserta, Nomor Peserta, Paket Soal
 * - Generator simulasi arsiran pensil 2B di atas ljk/ljk.png untuk demo instan
 */

import {
  OPTIONS,
  MAX_QUESTIONS,
  FULL_CANVAS,
  FULL_REF,
  JAWABAN_CANVAS,
  FULL_JAWABAN_BOX,
  FULL_NAMA_GRID,
  FULL_NOPES_GRID,
  FULL_PAKET_GRID,
  DEFAULT_CORNERS,
  getJawabanBoxBubbles,
  getFullCanvasJawabanBubbles,
} from './template.js';

/**
 * Menyelesaikan matriks homografi 3x3 (8-DOF) dari 4 titik dst -> 4 titik src
 * sehingga kita dapat melakukan inverse-mapping (dst x,y -> src x,y) saat warp.
 */
export function computeHomography(dstPts, srcPts) {
  // Persamaan:
  // u = (h0*x + h1*y + h2) / (h6*x + h7*y + 1)
  // v = (h3*x + h4*y + h5) / (h6*x + h7*y + 1)
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = dstPts[i].x;
    const y = dstPts[i].y;
    const u = srcPts[i].x;
    const v = srcPts[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinearSystem(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    // Partial pivoting
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

/**
 * Melakukan perspective warp dari source ImageData ke kanvas tujuan berukuran (dstW x dstH)
 * menggunakan interpolasi bilinear.
 */
export function warpPerspective(srcImageData, dstW, dstH, dstQuad, srcQuad) {
  const H = computeHomography(dstQuad, srcQuad);
  const out = new ImageData(dstW, dstH);
  if (!H) return out;

  const srcData = srcImageData.data;
  const srcW = srcImageData.width;
  const srcH = srcImageData.height;
  const dstData = out.data;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < dstH; y++) {
    const rowNumX = h1 * y + h2;
    const rowNumY = h4 * y + h5;
    const rowDen = h7 * y + h8;
    const dstRowOffset = y * dstW * 4;

    for (let x = 0; x < dstW; x++) {
      const invW = 1 / (h6 * x + rowDen);
      const sx = (h0 * x + rowNumX) * invW;
      const sy = (h3 * x + rowNumY) * invW;
      const dstIdx = dstRowOffset + x * 4;

      if (sx < 0 || sy < 0 || sx >= srcW - 1 || sy >= srcH - 1) {
        dstData[dstIdx] = 255;
        dstData[dstIdx + 1] = 255;
        dstData[dstIdx + 2] = 255;
        dstData[dstIdx + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const ifx = 1 - fx;
      const ify = 1 - fy;

      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      dstData[dstIdx] = (srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11) | 0;
      dstData[dstIdx + 1] = (srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11) | 0;
      dstData[dstIdx + 2] = (srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11) | 0;
      dstData[dstIdx + 3] = 255;
    }
  }
  return out;
}

/**
 * Mengecek apakah gambar menggunakan tinta cetak biru (LJK asli) atau fotokopi hitam-putih.
 */
export function detectColorMode(imageData) {
  const { data, width, height } = imageData;
  let blueCount = 0;
  let totalSampled = 0;
  const step = Math.max(2, Math.floor(Math.sqrt((width * height) / 25000)));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      totalSampled++;
      if (b - r > 28 && b > 105 && r < 185) {
        blueCount++;
      }
    }
  }
  const blueRatio = blueCount / Math.max(1, totalSampled);
  return {
    isBlueForm: blueRatio > 0.012,
    blueRatio,
  };
}

/**
 * Mendeteksi 4 sudut referensi secara otomatis pada gambar sumber.
 * Mengembalikan koordinat ternormalisasi [TL, TR, BR, BL] (masing-masing x,y dalam 0..1)
 * serta status `autoDetected` dan `confidence`.
 */
export function detectCornersAuto(sourceCanvas, mode = 'full') {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;

  // Downsample ke lebar ~540px agar deteksi sangat cepat (< 20ms)
  const targetW = Math.min(540, srcW);
  const scale = targetW / srcW;
  const w = Math.round(srcW * scale);
  const h = Math.round(srcH * scale);

  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = w;
  tmpCanvas.height = h;
  const ctx = tmpCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const { isBlueForm } = detectColorMode(imgData);

  // Jika mode 'jawaban' dan gambar adalah landscape crop (rasio > 1.8), langsung deteksi kotak jawaban
  if (mode === 'jawaban' && srcW / srcH > 1.8) {
    const boxResult = detectJawabanBoxEdges(imgData, isBlueForm);
    if (boxResult) {
      return {
        corners: boxResult.corners,
        autoDetected: true,
        confidence: boxResult.confidence,
        isBlueForm,
        message: 'Bingkai kotak JAWABAN terdeteksi otomatis',
      };
    }
    return {
      corners: [
        { x: 0.04, y: 0.08 },
        { x: 0.96, y: 0.08 },
        { x: 0.96, y: 0.92 },
        { x: 0.04, y: 0.92 },
      ],
      autoDetected: false,
      confidence: 0.3,
      isBlueForm,
      message: 'Geser 4 pin sudut agar pas di bingkai kotak JAWABAN',
    };
  }

  // Coba deteksi 3 fiducial solid utama LJK (TL, TR, BL)
  const fullRes = detectFullFiducials(imgData, isBlueForm);
  if (fullRes) {
    if (mode === 'full') {
      return {
        corners: fullRes.corners,
        autoDetected: true,
        confidence: fullRes.confidence,
        isBlueForm,
        message: 'Marker sudut LJK terdeteksi otomatis',
      };
    } else {
      // User di mode 'jawaban', tetapi mengupload foto LJK utuh: proyeksikan langsung ke 4 sudut kotak JAWABAN!
      const refQuad = [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ];
      const H = computeHomography(refQuad, fullRes.corners);
      if (H) {
        const { u0, u1, v0, v1 } = FULL_JAWABAN_BOX;
        return {
          corners: [
            applyHomography(H, u0, v0),
            applyHomography(H, u1, v0),
            applyHomography(H, u1, v1),
            applyHomography(H, u0, v1),
          ],
          autoDetected: true,
          confidence: fullRes.confidence,
          isBlueForm,
          message: 'Kotak JAWABAN pada LJK utuh terdeteksi otomatis',
        };
      }
    }
  }

  // Fallback jika fiducial tidak terdeteksi
  return {
    corners: DEFAULT_CORNERS[mode].map((p) => ({ ...p })),
    autoDetected: false,
    confidence: 0.2,
    isBlueForm,
    message: 'Deteksi otomatis belum yakin — geser 4 pin sudut agar tepat di sudut LJK',
  };
}

/**
 * Mencari 3 kotak fiducial besar (TL, TR, BL) dan menyempurnakan titik BR.
 */
function detectFullFiducials(imgData, isBlueForm) {
  const { data, width: w, height: h } = imgData;
  const mask = new Uint8Array(w * h);

  if (isBlueForm) {
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      // Piksel tinta biru LJK yang solid (bukan kertas putih atau arsiran pensil abu-abu)
      if (b - r > 26 && b > 95 && r < 185 && g > 50) {
        mask[p] = 1;
      }
    }
  } else {
    // Fotokopi hitam-putih: hitung ambang adaptif sederhana per blok 32x32
    const bs = 32;
    const gw = Math.ceil(w / bs);
    const gh = Math.ceil(h / bs);
    const blockMean = new Float32Array(gw * gh);
    const blockCnt = new Uint32Array(gw * gh);
    for (let y = 0; y < h; y++) {
      const gy = (y / bs) | 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const bi = gy * gw + ((x / bs) | 0);
        blockMean[bi] += lum;
        blockCnt[bi]++;
      }
    }
    for (let i = 0; i < blockMean.length; i++) {
      blockMean[i] /= Math.max(1, blockCnt[i]);
    }
    for (let y = 0; y < h; y++) {
      const gy = (y / bs) | 0;
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const i = p * 4;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const mean = blockMean[gy * gw + ((x / bs) | 0)];
        if (lum < Math.min(145, mean - 32)) {
          mask[p] = 1;
        }
      }
    }
  }

  // Connected components untuk mencari kotak padat berukuran ~1.4%..4.8% lebar gambar
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const candidates = [];
  const minDim = Math.max(5, Math.floor(w * 0.011));
  const maxDim = Math.ceil(w * 0.055);

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const start = y * w + x;
      if (!mask[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x, maxX = x, minY = y, maxY = y;
      let sumX = 0, sumY = 0, count = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur / w) | 0;
        count++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 4-connectivity
        if (cx > 0) {
          const ni = cur - 1;
          if (mask[ni] && !visited[ni]) { visited[ni] = 1; queue[tail++] = ni; }
        }
        if (cx + 1 < w) {
          const ni = cur + 1;
          if (mask[ni] && !visited[ni]) { visited[ni] = 1; queue[tail++] = ni; }
        }
        if (cy > 0) {
          const ni = cur - w;
          if (mask[ni] && !visited[ni]) { visited[ni] = 1; queue[tail++] = ni; }
        }
        if (cy + 1 < h) {
          const ni = cur + w;
          if (mask[ni] && !visited[ni]) { visited[ni] = 1; queue[tail++] = ni; }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < minDim || bw > maxDim || bh < minDim || bh > maxDim) continue;

      const aspect = bh / bw;
      // Kotak fiducial hampir persegi (38x36 -> aspect ~0.95); timing mark tipis (~0.30) tersaring keluar!
      if (aspect < 0.62 || aspect > 1.55) continue;

      const fillRatio = count / (bw * bh);
      if (fillRatio < 0.52) continue;

      candidates.push({
        x: sumX / count,
        y: sumY / count,
        bw,
        bh,
        area: count,
        fillRatio,
        nx: (sumX / count) / w,
        ny: (sumY / count) / h,
      });
    }
  }

  if (candidates.length < 3) return null;

  // Kuadran kandidat
  const tlCands = candidates.filter((c) => c.nx < 0.35 && c.ny < 0.30);
  const trCands = candidates.filter((c) => c.nx > 0.65 && c.ny < 0.30);
  const blCands = candidates.filter((c) => c.nx < 0.35 && c.ny > 0.65);

  if (!tlCands.length || !trCands.length || !blCands.length) return null;

  // Evaluasi kombinasi terbaik (TL, TR, BL) berdasarkan kesamaan ukuran, jarak ekstrem, dan sudut ~90 derajat
  let bestTriple = null;
  let bestScore = -Infinity;

  for (const tl of tlCands) {
    for (const tr of trCands) {
      const dxTop = tr.x - tl.x;
      const dyTop = tr.y - tl.y;
      const distTop = Math.hypot(dxTop, dyTop);
      if (distTop < w * 0.45) continue;

      for (const bl of blCands) {
        const dxLeft = bl.x - tl.x;
        const dyLeft = bl.y - tl.y;
        const distLeft = Math.hypot(dxLeft, dyLeft);
        if (distLeft < h * 0.45) continue;

        // Sudut antara TL->TR dan TL->BL harus dekat 90 derajat (cos ~ 0)
        const cosAngle = (dxTop * dxLeft + dyTop * dyLeft) / (distTop * distLeft);
        if (Math.abs(cosAngle) > 0.28) continue;

        // Rasio distTop / distLeft ideal = 1475 / 1920 = 0.768
        const ratio = distTop / distLeft;
        if (ratio < 0.52 || ratio > 1.10) continue;

        // Ukuran ketiga fiducial harus relatif seragam
        const avgSize = (tl.bw + tr.bw + bl.bw) / 3;
        const sizeVar =
          (Math.abs(tl.bw - avgSize) + Math.abs(tr.bw - avgSize) + Math.abs(bl.bw - avgSize)) /
          Math.max(1, avgSize);

        // Preferensi TR paling kanan (menghindari kotak fiducial atas sekunder di x=0.86)
        const score =
          (1 - Math.abs(cosAngle) * 3) * 35 +
          (1 - Math.abs(ratio - 0.768) * 2.5) * 35 +
          (1 - sizeVar) * 15 +
          (tr.nx - tl.nx) * 25 +
          (bl.ny - tl.ny) * 20 +
          (tl.fillRatio + tr.fillRatio + bl.fillRatio) * 5;

        if (score > bestScore) {
          bestScore = score;
          bestTriple = { tl, tr, bl };
        }
      }
    }
  }

  if (!bestTriple) return null;

  const { tl, tr, bl } = bestTriple;
  // Titik BR awal dari estimasi paralelogram (affine)
  let br = {
    x: tr.x + bl.x - tl.x,
    y: tr.y + bl.y - tl.y,
  };

  // Coba perhalus perspektif titik BR menggunakan sudut kanan bawah kotak JAWABAN (1.016, 0.978)
  const refinedBR = refineBottomRightPerspective(mask, w, h, tl, tr, bl, br);
  if (refinedBR) {
    br = refinedBR;
  }

  return {
    corners: [
      { x: tl.x / w, y: tl.y / h },
      { x: tr.x / w, y: tr.y / h },
      { x: br.x / w, y: br.y / h },
      { x: bl.x / w, y: bl.y / h },
    ],
    confidence: Math.min(0.98, Math.max(0.65, bestScore / 130)),
  };
}

/**
 * Menyempurnakan estimasi titik BR (u=1, v=1) jika foto memiliki kemiringan perspektif,
 * dengan mencari tepi kanan serta PASANGAN garis horizontal (atas & bawah kotak JAWABAN)
 * yang jaraknya tepat sesuai proporsi template (0.226 * tinggi fiducial).
 * Pencocokan berpasangan mencegah detektor melompat ke garis kotak SALINLAH di bawahnya.
 */
function refineBottomRightPerspective(mask, w, h, tl, tr, bl, brEst) {
  const vx1 = tr.x - tl.x, vy1 = tr.y - tl.y;
  const vx2 = bl.x - tl.x, vy2 = bl.y - tl.y;

  // Prediksi sudut kanan-atas & kanan-bawah kotak JAWABAN:
  // u = 1.016, vTop = 0.75162, vBot = 0.97767
  const predRightX = tl.x + 1.016 * vx1 + 0.865 * vx2;
  const predTopY = tl.y + 1.016 * vy1 + 0.75162 * vy2;
  const predBotY = tl.y + 1.016 * vy1 + 0.97767 * vy2;
  const expectedBoxH = predBotY - predTopY;
  if (expectedBoxH < 30) return null;

  // Batas pencarian konservatif (±2.6% lebar/tinggi) agar tidak melompat ke fitur lain
  const searchX = Math.max(8, Math.round(w * 0.028));
  const searchY = Math.max(8, Math.round(expectedBoxH * 0.16));

  const x0 = Math.max(4, Math.floor(predRightX - searchX));
  const x1 = Math.min(w - 5, Math.ceil(predRightX + searchX));
  const vyStart = Math.max(4, Math.floor(predTopY + expectedBoxH * 0.12));
  const vyEnd = Math.min(h - 5, Math.ceil(predBotY - expectedBoxH * 0.12));
  if (x1 - x0 < 6 || vyEnd - vyStart < 20) return null;

  // 1. Cari garis vertikal tepi kanan kotak JAWABAN
  let bestX = -1, bestXScore = -1;
  for (let x = x0; x <= x1; x++) {
    let cnt = 0;
    for (let y = vyStart; y <= vyEnd; y++) {
      if (mask[y * w + x] || mask[y * w + x - 1] || mask[y * w + x + 1]) cnt++;
    }
    // Sedikit preferensi pada posisi yang dekat dengan prediksi affine untuk mencegah tie-break acak
    const proxBonus = 1 - Math.abs(x - predRightX) / (searchX + 1) * 0.08;
    const score = cnt * proxBonus;
    if (score > bestXScore) {
      bestXScore = score;
      bestX = x;
    }
  }

  const minVHits = (vyEnd - vyStart) * 0.55;
  if (bestX < 0 || bestXScore < minVHits) return null;

  // 2. Cari pasangan (dy) yang memaksimalkan garis horizontal ATAS + BAWAH kotak JAWABAN bersamaan
  const hxStart = Math.max(4, Math.floor(bestX - w * 0.25));
  const hxEnd = Math.min(w - 5, Math.floor(bestX - 4));
  const hSpan = hxEnd - hxStart;
  if (hSpan < 30) return null;

  const countH = (y) => {
    const yi = Math.round(y);
    if (yi < 2 || yi >= h - 2) return 0;
    let cnt = 0;
    for (let x = hxStart; x <= hxEnd; x++) {
      if (mask[yi * w + x] || mask[(yi - 1) * w + x] || mask[(yi + 1) * w + x]) cnt++;
    }
    return cnt;
  };

  let bestDy = 0;
  let bestPairScore = -1;
  let bestTopHits = 0;
  let bestBotHits = 0;
  for (let dy = -searchY; dy <= searchY; dy++) {
    const topHits = countH(predTopY + dy);
    const botHits = countH(predBotY + dy);
    // Keduanya (atas & bawah) harus kuat sekaligus!
    const pairScore = Math.min(topHits, botHits) * 1.4 + (topHits + botHits) * 0.5;
    const proxBonus = 1 - Math.abs(dy) / (searchY + 1) * 0.06;
    if (pairScore * proxBonus > bestPairScore) {
      bestPairScore = pairScore * proxBonus;
      bestDy = dy;
      bestTopHits = topHits;
      bestBotHits = botHits;
    }
  }

  const minHHits = hSpan * 0.50;
  if (bestTopHits < minHHits || bestBotHits < minHHits) {
    return null;
  }

  // Konversi pergeseran kotak JAWABAN (v ≈ 0.978) ke titik virtual BR (v = 1.0)
  const dx = bestX - predRightX;
  return {
    x: brEst.x + dx,
    y: brEst.y + bestDy / 0.978,
  };
}

/**
 * Mendeteksi bingkai kotak JAWABAN pada foto yang sudah fokus/crop ke area JAWABAN (landscape).
 */
function detectJawabanBoxEdges(imgData, isBlueForm) {
  const { data, width: w, height: h } = imgData;
  const mask = new Uint8Array(w * h);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (isBlueForm) {
      if (b - r > 22 && b > 90 && r < 190) mask[p] = 1;
    } else {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 135) mask[p] = 1;
    }
  }

  // Cari tepi kiri & kanan pada pita tengah vertikal (y = 20%..80%)
  const yMid0 = Math.floor(h * 0.22);
  const yMid1 = Math.floor(h * 0.78);
  const minV = (yMid1 - yMid0) * 0.45;
  let leftX = -1, rightX = -1;

  for (let x = 2; x < Math.floor(w * 0.22); x++) {
    let cnt = 0;
    for (let y = yMid0; y < yMid1; y++) if (mask[y * w + x]) cnt++;
    if (cnt >= minV) { leftX = x; break; }
  }
  for (let x = w - 3; x > Math.floor(w * 0.78); x--) {
    let cnt = 0;
    for (let y = yMid0; y < yMid1; y++) if (mask[y * w + x]) cnt++;
    if (cnt >= minV) { rightX = x; break; }
  }

  if (leftX < 0 || rightX < 0 || rightX - leftX < w * 0.55) return null;

  // Cari tepi horizontal (header atas, garis bawah header, dan tepi bawah kotak)
  const xMid0 = leftX + Math.floor((rightX - leftX) * 0.15);
  const xMid1 = rightX - Math.floor((rightX - leftX) * 0.15);
  const minH = (xMid1 - xMid0) * 0.40;

  const hLines = [];
  for (let y = 2; y < h - 2; y++) {
    let cnt = 0;
    for (let x = xMid0; x < xMid1; x++) if (mask[y * w + x]) cnt++;
    if (cnt >= minH) {
      if (hLines.length === 0 || y - hLines[hLines.length - 1] > 4) {
        hLines.push(y);
      }
    }
  }

  if (hLines.length < 2) return null;
  const bottomY = hLines[hLines.length - 1];
  // Jika ada 2 garis berdekatan di atas (header tulisan JAWABAN), ambil garis kedua (batas atas area bulatan)
  let topY = hLines[0];
  if (hLines.length >= 3 && hLines[1] - hLines[0] < h * 0.18 && hLines[1] < h * 0.35) {
    topY = hLines[1];
  }

  if (bottomY - topY < h * 0.45) return null;

  return {
    corners: [
      { x: leftX / w, y: topY / h },
      { x: rightX / w, y: topY / h },
      { x: rightX / w, y: bottomY / h },
      { x: leftX / w, y: bottomY / h },
    ],
    confidence: 0.85,
  };
}

/**
 * Fine-alignment mikro (±8 px) pada kotak JAWABAN yang sudah di-warp di FULL_CANVAS,
 * dengan mencari garis border kiri/kanan/atas/bawah kotak JAWABAN agar pusat bulatan tepat.
 */
function refineFullJawabanOffset(imgData, isBlueForm) {
  const { data, width: w, height: h } = imgData;
  const jx0 = Math.round(FULL_REF.x0 + FULL_JAWABAN_BOX.u0 * FULL_REF.w);
  const jx1 = Math.round(FULL_REF.x0 + FULL_JAWABAN_BOX.u1 * FULL_REF.w);
  const jy0 = Math.round(FULL_REF.y0 + FULL_JAWABAN_BOX.v0 * FULL_REF.h);
  const jy1 = Math.round(FULL_REF.y0 + FULL_JAWABAN_BOX.v1 * FULL_REF.h);

  const isBorderPx = (x, y) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return false;
    const i = (y * w + x) * 4;
    if (isBlueForm) return (data[i + 2] - data[i]) > 24 && data[i + 2] > 95 && data[i] < 190;
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return lum < 145;
  };

  let bestDy = 0, bestYScore = -1;
  for (let dy = -8; dy <= 8; dy++) {
    let score = 0;
    for (let x = jx0 + 30; x < jx1 - 30; x += 4) {
      if (isBorderPx(x, jy0 + dy)) score++;
      if (isBorderPx(x, jy1 + dy)) score++;
    }
    if (score > bestYScore) {
      bestYScore = score;
      bestDy = dy;
    }
  }

  let bestDx = 0, bestXScore = -1;
  for (let dx = -8; dx <= 8; dx++) {
    let score = 0;
    for (let y = jy0 + 15; y < jy1 - 15; y += 3) {
      if (isBorderPx(jx0 + dx, y)) score++;
      if (isBorderPx(jx1 + dx, y)) score++;
    }
    if (score > bestXScore) {
      bestXScore = score;
      bestDx = dx;
    }
  }

  // Hanya terapkan jika garis border memang terlihat kuat
  return {
    dx: bestXScore > 30 ? bestDx : 0,
    dy: bestYScore > 60 ? bestDy : 0,
  };
}

/**
 * Menghitung skor kehitaman sebuah bulatan pada posisi (cx, cy, r).
 * Memakai Blue-channel drop-out pada LJK biru sehingga cetakan lingkaran/huruf biru nyaris tak terdeteksi,
 * sementara arsiran pensil 2B atau pulpen hitam menghasilkan skor sangat tinggi.
 */
function scoreBubble(imgData, cx, cy, r, isBlueForm) {
  const { data, width: w, height: h } = imgData;
  const pxVal = (x, y) => {
    const i = (y * w + x) * 4;
    if (isBlueForm) {
      // Blue-dominant channel: tinta cetak biru hampir secerah kertas putih, pensil 2B sangat gelap!
      return data[i + 2] * 0.74 + data[i + 1] * 0.18 + data[i] * 0.08;
    }
    return data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
  };

  // 1. Estimasi kecerahan kertas lokal di sekitar bulatan (ring 1.35*r .. 1.85*r)
  // Ambil persentil ke-75 agar kebal terhadap angka nomor soal / garis di sebelahnya.
  const bgSamples = [];
  const bgR1 = Math.max(4, r * 1.35);
  const bgR2 = Math.max(6, r * 1.85);
  const bgStep = Math.max(1, Math.round(r * 0.3));
  const xMinBg = Math.max(0, Math.floor(cx - bgR2));
  const xMaxBg = Math.min(w - 1, Math.ceil(cx + bgR2));
  const yMinBg = Math.max(0, Math.floor(cy - bgR2));
  const yMaxBg = Math.min(h - 1, Math.ceil(cy + bgR2));

  for (let y = yMinBg; y <= yMaxBg; y += bgStep) {
    for (let x = xMinBg; x <= xMaxBg; x += bgStep) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 >= bgR1 * bgR1 && d2 <= bgR2 * bgR2) {
        bgSamples.push(pxVal(x, y));
      }
    }
  }
  bgSamples.sort((a, b) => a - b);
  const localBg = bgSamples.length ? bgSamples[Math.floor(bgSamples.length * 0.78)] : 240;

  // 2. Sampel bagian dalam bulatan (radius 0.68 * r agar fokus pada isi arsiran, bukan tepi lingkaran)
  const innerR = Math.max(2.5, r * 0.68);
  const innerR2 = innerR * innerR;
  const xMin = Math.max(0, Math.floor(cx - innerR));
  const xMax = Math.min(w - 1, Math.ceil(cx + innerR));
  const yMin = Math.max(0, Math.floor(cy - innerR));
  const yMax = Math.min(h - 1, Math.ceil(cy + innerR));

  let sumVal = 0;
  let darkCount = 0;
  let total = 0;
  const darkCutoff = Math.max(35, localBg - (isBlueForm ? 42 : 48));

  for (let y = yMin; y <= yMax; y++) {
    const dy = y - cy;
    for (let x = xMin; x <= xMax; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= innerR2) {
        const val = pxVal(x, y);
        sumVal += val;
        if (val < darkCutoff) darkCount++;
        total++;
      }
    }
  }

  if (total === 0) return 0;
  const innerMean = sumVal / total;
  const contrastDarkness = Math.max(0, Math.min(1, (localBg - innerMean) / Math.max(90, localBg * 0.85)));
  const darkFraction = darkCount / total;

  return 0.55 * contrastDarkness + 0.45 * darkFraction;
}

/**
 * Memproses gambar LJK secara penuh:
 * 1. Warp perspektif sesuai 4 sudut
 * 2. Fine-alignment (untuk mode full)
 * 3. Membaca 1..questionCount jawaban (A-E), mendeteksi tunggal/kosong/ganda
 * 4. Jika mode 'full', membaca Nama Peserta, Nomor Peserta, dan Paket Soal
 * 5. Menghasilkan kanvas potongan kotak JAWABAN yang bersih untuk overlay hasil
 */
export function processLJK(sourceCanvas, options = {}) {
  const {
    mode = 'full',
    cornersNorm = DEFAULT_CORNERS[mode],
    questionCount = MAX_QUESTIONS,
    sensitivity = 0.50, // 0.15 (ketat/arsiran tebal) .. 0.85 (sensitif/arsiran tipis)
    isBlueFormOverride = null,
  } = options;

  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const srcImageData = srcCtx.getImageData(0, 0, srcW, srcH);

  const colorInfo = detectColorMode(srcImageData);
  const isBlueForm = isBlueFormOverride !== null ? isBlueFormOverride : colorInfo.isBlueForm;

  const srcQuad = cornersNorm.map((p) => ({
    x: p.x * srcW,
    y: p.y * srcH,
  }));

  let warpedCanvas = document.createElement('canvas');
  let warpedImgData;
  let questionsLayout;
  let jawabanCropCanvas = document.createElement('canvas');
  let jawabanCropLayout;
  let identity = { name: '', participantNo: '', packet: '' };

  if (mode === 'full') {
    warpedCanvas.width = FULL_CANVAS.width;
    warpedCanvas.height = FULL_CANVAS.height;
    const dstQuad = [
      { x: FULL_REF.x0, y: FULL_REF.y0 },
      { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 },
      { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 + FULL_REF.h },
      { x: FULL_REF.x0, y: FULL_REF.y0 + FULL_REF.h },
    ];
    warpedImgData = warpPerspective(srcImageData, FULL_CANVAS.width, FULL_CANVAS.height, dstQuad, srcQuad);
    const wCtx = warpedCanvas.getContext('2d');
    wCtx.putImageData(warpedImgData, 0, 0);

    // Fine-align kotak JAWABAN
    const { dx, dy } = refineFullJawabanOffset(warpedImgData, isBlueForm);
    const fullLayout = getFullCanvasJawabanBubbles(dx, dy);
    questionsLayout = fullLayout.questions;

    // Baca identitas siswa (Nama, Nomor Peserta, Paket Soal) dari LJK utuh
    identity = readStudentIdentity(warpedImgData, isBlueForm, sensitivity);

    // Buat potongan kotak JAWABAN beresolusi tinggi langsung dari gambar sumber untuk tampilan overlay yang tajam!
    const Href = computeHomography(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
      srcQuad
    );
    const du = dx / FULL_REF.w;
    const dv = dy / FULL_REF.h;
    const jawSrcQuad = [
      applyHomography(Href, FULL_JAWABAN_BOX.u0 + du, FULL_JAWABAN_BOX.v0 + dv),
      applyHomography(Href, FULL_JAWABAN_BOX.u1 + du, FULL_JAWABAN_BOX.v0 + dv),
      applyHomography(Href, FULL_JAWABAN_BOX.u1 + du, FULL_JAWABAN_BOX.v1 + dv),
      applyHomography(Href, FULL_JAWABAN_BOX.u0 + du, FULL_JAWABAN_BOX.v1 + dv),
    ];
    const jawDstQuad = [
      { x: 0, y: 0 },
      { x: JAWABAN_CANVAS.width, y: 0 },
      { x: JAWABAN_CANVAS.width, y: JAWABAN_CANVAS.height },
      { x: 0, y: JAWABAN_CANVAS.height },
    ];
    const jawImgData = warpPerspective(
      srcImageData,
      JAWABAN_CANVAS.width,
      JAWABAN_CANVAS.height,
      jawDstQuad,
      jawSrcQuad
    );
    jawabanCropCanvas.width = JAWABAN_CANVAS.width;
    jawabanCropCanvas.height = JAWABAN_CANVAS.height;
    jawabanCropCanvas.getContext('2d').putImageData(jawImgData, 0, 0);

    // Gunakan jawImgData beresolusi lebih tinggi (1100x326) untuk membaca 50 soal agar akurasi maksimal!
    jawabanCropLayout = getJawabanBoxBubbles(JAWABAN_CANVAS.width, JAWABAN_CANVAS.height);
    const answers = readAnswersFromImageData(jawImgData, jawabanCropLayout, questionCount, isBlueForm, sensitivity);

    return {
      mode,
      isBlueForm,
      warpedCanvas,
      jawabanCanvas: jawabanCropCanvas,
      jawabanLayout: jawabanCropLayout,
      answers,
      identity,
    };
  } else {
    // Mode 'jawaban' langsung ke kanvas JAWABAN (1100 x 326)
    const dstQuad = [
      { x: 0, y: 0 },
      { x: JAWABAN_CANVAS.width, y: 0 },
      { x: JAWABAN_CANVAS.width, y: JAWABAN_CANVAS.height },
      { x: 0, y: JAWABAN_CANVAS.height },
    ];
    const jawImgData = warpPerspective(
      srcImageData,
      JAWABAN_CANVAS.width,
      JAWABAN_CANVAS.height,
      dstQuad,
      srcQuad
    );
    jawabanCropCanvas.width = JAWABAN_CANVAS.width;
    jawabanCropCanvas.height = JAWABAN_CANVAS.height;
    jawabanCropCanvas.getContext('2d').putImageData(jawImgData, 0, 0);

    jawabanCropLayout = getJawabanBoxBubbles(JAWABAN_CANVAS.width, JAWABAN_CANVAS.height);
    const answers = readAnswersFromImageData(jawImgData, jawabanCropLayout, questionCount, isBlueForm, sensitivity);

    return {
      mode,
      isBlueForm,
      warpedCanvas: jawabanCropCanvas,
      jawabanCanvas: jawabanCropCanvas,
      jawabanLayout: jawabanCropLayout,
      answers,
      identity,
    };
  }
}

/**
 * Membaca seluruh jawaban 1..questionCount dari ImageData kotak JAWABAN.
 */
function readAnswersFromImageData(imgData, questionsLayout, questionCount, isBlueForm, sensitivity) {
  const count = Math.min(questionCount, questionsLayout.length);
  // Kalibrasi ambang berdasarkan sensitivity (0.15 = ketat, 0.50 = seimbang, 0.85 = sangat sensitif)
  const s = Math.max(0.1, Math.min(0.9, sensitivity));
  const absThresh = (isBlueForm ? 0.30 : 0.36) - (s - 0.5) * 0.24;
  const relThresh = (isBlueForm ? 0.14 : 0.16) - (s - 0.5) * 0.12;

  const results = [];
  for (let i = 0; i < count; i++) {
    const q = questionsLayout[i];
    const rawScores = q.bubbles.map((b) => scoreBubble(imgData, b.cx, b.cy, b.r, isBlueForm));

    // Baseline kosong = rata-rata 3 opsi paling terang pada baris soal ini
    const sorted = [...rawScores].sort((a, b) => a - b);
    const baseline = (sorted[0] + sorted[1] + sorted[2]) / 3;
    const netScores = rawScores.map((sc) => Math.max(0, sc - baseline));
    const maxNet = Math.max(...netScores);

    const markedIndices = [];
    for (let opt = 0; opt < 5; opt++) {
      if (rawScores[opt] >= absThresh && netScores[opt] >= relThresh) {
        // Saring noda penghapus ringan jika ada bulatan lain yang jauh lebih gelap
        if (netScores[opt] >= maxNet * 0.58) {
          markedIndices.push(opt);
        }
      }
    }

    let selected = '';
    let status = 'blank'; // 'single' | 'blank' | 'multiple'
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
      confidence: markedIndices.length === 1 ? Math.min(1, maxNet / Math.max(0.15, relThresh * 2.2)) : 0,
    });
  }

  return results;
}

/**
 * Membaca Nama Peserta (20x26), Nomor Peserta (9x10), dan Paket Soal (2x10)
 * dari kanvas LJK utuh yang sudah di-warp.
 */
function readStudentIdentity(imgData, isBlueForm, sensitivity) {
  const s = Math.max(0.1, Math.min(0.9, sensitivity));
  const absThresh = (isBlueForm ? 0.28 : 0.34) - (s - 0.5) * 0.22;
  const relThresh = (isBlueForm ? 0.13 : 0.15) - (s - 0.5) * 0.10;

  const readColumn = (cx, yList, r, labels) => {
    const scores = yList.map((cy) => scoreBubble(imgData, cx, cy, r, isBlueForm));
    const sorted = [...scores].sort((a, b) => a - b);
    // Ambil median sebagai baseline kosong kolom
    const baseline = sorted[Math.floor(sorted.length * 0.45)];
    let bestIdx = -1;
    let bestNet = 0;
    for (let i = 0; i < scores.length; i++) {
      const net = scores[i] - baseline;
      if (scores[i] >= absThresh && net >= relThresh && net > bestNet) {
        bestNet = net;
        bestIdx = i;
      }
    }
    return bestIdx >= 0 ? labels[bestIdx] : '';
  };

  // 1. NAMA PESERTA (20 kolom, A-Z)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const namaR = FULL_REF.w * FULL_NAMA_GRID.radiusU;
  const namaYs = [];
  for (let r = 0; r < FULL_NAMA_GRID.rows; r++) {
    const v =
      FULL_NAMA_GRID.vFirst +
      (r / (FULL_NAMA_GRID.rows - 1)) * (FULL_NAMA_GRID.vLast - FULL_NAMA_GRID.vFirst);
    namaYs.push(FULL_REF.y0 + v * FULL_REF.h);
  }
  const namaChars = [];
  for (let c = 0; c < FULL_NAMA_GRID.cols; c++) {
    const u =
      FULL_NAMA_GRID.uFirst +
      (c / (FULL_NAMA_GRID.cols - 1)) * (FULL_NAMA_GRID.uLast - FULL_NAMA_GRID.uFirst);
    const ch = readColumn(FULL_REF.x0 + u * FULL_REF.w, namaYs, namaR, alphabet);
    namaChars.push(ch || ' ');
  }
  const name = namaChars.join('').replace(/\s+/g, ' ').trim();

  // 2. NOMOR PESERTA (9 kolom, 0-9)
  const digits = '0123456789'.split('');
  const nopesR = FULL_REF.w * FULL_NOPES_GRID.radiusU;
  const nopesYs = [];
  for (let r = 0; r < FULL_NOPES_GRID.rows; r++) {
    const v =
      FULL_NOPES_GRID.vFirst +
      (r / (FULL_NOPES_GRID.rows - 1)) * (FULL_NOPES_GRID.vLast - FULL_NOPES_GRID.vFirst);
    nopesYs.push(FULL_REF.y0 + v * FULL_REF.h);
  }
  const nopesDigits = FULL_NOPES_GRID.uCols.map((u) =>
    readColumn(FULL_REF.x0 + u * FULL_REF.w, nopesYs, nopesR, digits)
  );
  const participantNo = nopesDigits.some(Boolean)
    ? [
        nopesDigits.slice(0, 2).join(''),
        nopesDigits.slice(2, 5).join(''),
        nopesDigits.slice(5, 8).join(''),
        nopesDigits.slice(8, 9).join(''),
      ]
        .filter(Boolean)
        .join('-')
    : '';

  // 3. PAKET SOAL (2 kolom, 0-9)
  const paketR = FULL_REF.w * FULL_PAKET_GRID.radiusU;
  const paketYs = [];
  for (let r = 0; r < FULL_PAKET_GRID.rows; r++) {
    const v =
      FULL_PAKET_GRID.vFirst +
      (r / (FULL_PAKET_GRID.rows - 1)) * (FULL_PAKET_GRID.vLast - FULL_PAKET_GRID.vFirst);
    paketYs.push(FULL_REF.y0 + v * FULL_REF.h);
  }
  const packet = [FULL_PAKET_GRID.uFirst, FULL_PAKET_GRID.uLast]
    .map((u) => readColumn(FULL_REF.x0 + u * FULL_REF.w, paketYs, paketR, digits))
    .join('');

  return { name, participantNo, packet };
}

/**
 * Menilai hasil pembacaan jawaban terhadap Kunci Jawaban ujian.
 */
export function gradeAnswers(readAnswers, answerKey, scoring = { correct: 2, wrong: 0, blank: 0, useScale100: true }) {
  const total = Math.min(readAnswers.length, answerKey.length);
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  let multiple = 0;
  let keyedCount = 0;

  const details = [];
  for (let i = 0; i < total; i++) {
    const ans = readAnswers[i];
    const key = (answerKey[i] || '').toUpperCase();
    let grade = 'unkeyed'; // 'correct' | 'wrong' | 'blank' | 'multiple' | 'unkeyed'

    if (key) {
      keyedCount++;
      if (ans.readStatus === 'blank' || !ans.selected) {
        blank++;
        grade = 'blank';
      } else if (ans.readStatus === 'multiple' || ans.selected.includes(',')) {
        multiple++;
        wrong++;
        grade = 'multiple';
      } else if (ans.selected === key) {
        correct++;
        grade = 'correct';
      } else {
        wrong++;
        grade = 'wrong';
      }
    }

    details.push({
      number: i + 1,
      selected: ans.selected,
      key,
      grade,
      readStatus: ans.readStatus,
      scores: ans.scores,
    });
  }

  let score = 0;
  if (keyedCount > 0) {
    if (scoring.useScale100) {
      score = (correct / keyedCount) * 100;
    } else {
      const pureWrong = wrong - multiple;
      score =
        correct * (Number(scoring.correct) || 0) +
        (pureWrong + multiple) * (Number(scoring.wrong) || 0) +
        blank * (Number(scoring.blank) || 0);
    }
  }

  return {
    totalQuestions: total,
    keyedCount,
    correct,
    wrong,
    blank,
    multiple,
    score: Math.round(score * 100) / 100,
    details,
  };
}

/**
 * Menggambar anotasi hasil koreksi (lingkaran hijau/merah/oranye/kunci) di atas kanvas kotak JAWABAN.
 */
export function renderGradedOverlay(jawabanCanvas, jawabanLayout, gradedDetails) {
  const out = document.createElement('canvas');
  out.width = jawabanCanvas.width;
  out.height = jawabanCanvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(jawabanCanvas, 0, 0);

  for (let i = 0; i < gradedDetails.length && i < jawabanLayout.length; i++) {
    const det = gradedDetails[i];
    const layout = jawabanLayout[i];
    const keyIdx = OPTIONS.indexOf(det.key);
    const selList = det.selected ? det.selected.split(',') : [];

    // Gambar tanda kunci jawaban benar jika siswa salah / kosong / ganda
    if (keyIdx >= 0 && det.grade !== 'correct' && det.grade !== 'unkeyed') {
      const kb = layout.bubbles[keyIdx];
      ctx.save();
      ctx.beginPath();
      ctx.arc(kb.cx, kb.cy, kb.r * 1.18, 0, Math.PI * 2);
      ctx.strokeStyle = '#16a34a';
      ctx.lineWidth = 2.6;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.fillStyle = 'rgba(22, 163, 74, 0.14)';
      ctx.fill();
      ctx.restore();
    }

    // Gambar tanda pada pilihan siswa
    for (const sel of selList) {
      const idx = OPTIONS.indexOf(sel);
      if (idx < 0) continue;
      const b = layout.bubbles[idx];
      ctx.save();
      ctx.beginPath();
      ctx.arc(b.cx, b.cy, b.r * 1.15, 0, Math.PI * 2);
      if (det.grade === 'correct') {
        ctx.strokeStyle = '#15803d';
        ctx.fillStyle = 'rgba(34, 197, 94, 0.28)';
      } else if (det.grade === 'multiple') {
        ctx.strokeStyle = '#d97706';
        ctx.fillStyle = 'rgba(245, 158, 11, 0.30)';
      } else if (det.grade === 'wrong') {
        ctx.strokeStyle = '#dc2626';
        ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
      } else {
        ctx.strokeStyle = '#2563eb';
        ctx.fillStyle = 'rgba(59, 130, 246, 0.24)';
      }
      ctx.lineWidth = 2.8;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  return out;
}

/**
 * Membuat gambar simulasi LJK yang sudah diisi pensil 2B secara realistis di atas `ljk/ljk.png`
 * untuk keperluan demo & pengujian instan.
 */
export async function generateSimulatedLJK(baseImageUrl, config = {}) {
  const img = await loadImage(baseImageUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  // Koordinat 3 fiducial asli ljk/ljk.png (1654 x 2338)
  const tl = { x: 91.0, y: 146.0 };
  const tr = { x: 1566.0, y: 140.0 };
  const bl = { x: 91.0, y: 2066.0 };
  const vx1 = tr.x - tl.x, vy1 = tr.y - tl.y;
  const vx2 = bl.x - tl.x, vy2 = bl.y - tl.y;

  const fullToImg = (u, v) => ({
    x: tl.x + u * vx1 + v * vx2,
    y: tl.y + u * vy1 + v * vy2,
  });

  // Fungsi menggambar arsiran pensil 2B realistis
  const drawPencilBubble = (cx, cy, r = 13.5) => {
    ctx.save();
    // Lapisan grafit utama
    const grad = ctx.createRadialGradient(cx - 2, cy - 2, 1, cx, cy, r);
    grad.addColorStop(0, 'rgba(38, 38, 42, 0.94)');
    grad.addColorStop(0.75, 'rgba(52, 52, 58, 0.90)');
    grad.addColorStop(1, 'rgba(75, 75, 82, 0.65)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(
      cx + (Math.random() - 0.5) * 1.4,
      cy + (Math.random() - 0.5) * 1.4,
      r * (0.9 + Math.random() * 0.1),
      r * (0.88 + Math.random() * 0.12),
      Math.random() * Math.PI,
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
  };

  // 1. Isi NAMA PESERTA
  const sampleName = (config.name || 'ANDI PRATAMA').toUpperCase().slice(0, 20);
  for (let c = 0; c < sampleName.length; c++) {
    const code = sampleName.charCodeAt(c) - 65;
    if (code < 0 || code > 25) continue;
    const u =
      FULL_NAMA_GRID.uFirst +
      (c / (FULL_NAMA_GRID.cols - 1)) * (FULL_NAMA_GRID.uLast - FULL_NAMA_GRID.uFirst);
    const v =
      FULL_NAMA_GRID.vFirst +
      (code / (FULL_NAMA_GRID.rows - 1)) * (FULL_NAMA_GRID.vLast - FULL_NAMA_GRID.vFirst);
    const p = fullToImg(u, v);
    drawPencilBubble(p.x, p.y, 13.5);
  }

  // 2. Isi NOMOR PESERTA (9 digit)
  const sampleNopes = (config.participantNo || '120450187').replace(/\D/g, '').slice(0, 9);
  for (let c = 0; c < sampleNopes.length; c++) {
    const d = parseInt(sampleNopes[c], 10);
    if (Number.isNaN(d)) continue;
    const u = FULL_NOPES_GRID.uCols[c];
    const v =
      FULL_NOPES_GRID.vFirst +
      (d / (FULL_NOPES_GRID.rows - 1)) * (FULL_NOPES_GRID.vLast - FULL_NOPES_GRID.vFirst);
    const p = fullToImg(u, v);
    drawPencilBubble(p.x, p.y, 13.5);
  }

  // 3. Isi PAKET SOAL (2 digit)
  const samplePaket = (config.packet || '01').replace(/\D/g, '').slice(0, 2);
  [FULL_PAKET_GRID.uFirst, FULL_PAKET_GRID.uLast].forEach((u, idx) => {
    const d = parseInt(samplePaket[idx], 10);
    if (Number.isNaN(d)) return;
    const v =
      FULL_PAKET_GRID.vFirst +
      (d / (FULL_PAKET_GRID.rows - 1)) * (FULL_PAKET_GRID.vLast - FULL_PAKET_GRID.vFirst);
    const p = fullToImg(u, v);
    drawPencilBubble(p.x, p.y, 13.5);
  });

  // 4. Isi JAWABAN 1..N
  const answerKey = config.answerKey || [];
  const questionCount = config.questionCount || 50;
  const jawBubbles = getJawabanBoxBubbles(1, 1);

  for (let q = 0; q < questionCount; q++) {
    const key = answerKey[q] || OPTIONS[q % 5];
    let toMark = [];

    if (config.exactAnswers && config.exactAnswers[q] !== undefined) {
      toMark = config.exactAnswers[q] ? config.exactAnswers[q].split(',') : [];
    } else {
      // Simulasi realistis: ~82% benar, ~12% salah, ~4% kosong, ~2% ganda
      const roll = Math.random();
      if (roll < 0.82) {
        toMark = [key];
      } else if (roll < 0.94) {
        const others = OPTIONS.filter((o) => o !== key);
        toMark = [others[Math.floor(Math.random() * others.length)]];
      } else if (roll < 0.98) {
        toMark = []; // kosong
      } else {
        const other = OPTIONS.find((o) => o !== key);
        toMark = [key, other]; // ganda
      }
    }

    for (const opt of toMark) {
      const idx = OPTIONS.indexOf(opt);
      if (idx < 0) continue;
      const b = jawBubbles[q].bubbles[idx];
      const u = FULL_JAWABAN_BOX.u0 + b.cx * (FULL_JAWABAN_BOX.u1 - FULL_JAWABAN_BOX.u0);
      const v = FULL_JAWABAN_BOX.v0 + b.cy * (FULL_JAWABAN_BOX.v1 - FULL_JAWABAN_BOX.v0);
      const p = fullToImg(u, v);
      drawPencilBubble(p.x, p.y, 13.8);
    }
  }

  return canvas;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar: ' + src));
    img.src = src;
  });
}
