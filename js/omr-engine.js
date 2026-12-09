/**
 * Mesin OMR (Optical Mark Recognition) Pure JavaScript + HTML5 Canvas
 * Tanpa backend, tanpa dependensi eksternal berat.
 *
 * Fitur utama:
 * - Integral Image Adaptive Thresholding (setara cv.adaptiveThreshold — kebal bayangan HP)
 * - Auto-deteksi fiducial biru (adaptif bayangan) & fotokopi hitam-putih
 * - Auto-deteksi Kotak Jawaban (1-50) untuk foto close-up (rasio 4:3, 16:9, portrait) maupun full A4
 * - 8-DOF Perspective Homography (Gaussian elimination) + bilinear warping
 * - Auto-Snap Grid 25-kolom x 10-baris pada kotak JAWABAN (tahan tepi terpotong & perspektif trapesium)
 * - Pembacaan bulatan invarian bayangan (Blue-channel drop-out + kontras proporsional lokal)
 * - Pembacaan otomatis Jawaban 1-50 (A-E), Nama Peserta, Nomor Peserta, Paket Soal
 */

import {
  OPTIONS,
  MAX_QUESTIONS,
  FULL_CANVAS,
  FULL_REF,
  JAWABAN_CANVAS,
  JAWABAN_V_ROWS,
  JAWABAN_U_GROUPS,
  FULL_JAWABAN_BOX,
  FULL_NAMA_GRID,
  FULL_NOPES_GRID,
  FULL_PAKET_GRID,
  DEFAULT_CORNERS,
  getJawabanBoxBubbles,
} from './template.js';

// ============================================================================
// Homography & Perspective Warping
// ============================================================================

export function computeHomography(dstPts, srcPts) {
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

// ============================================================================
// Integral Image Adaptive Thresholding (Kebal Bayangan & Cahaya Tidak Rata)
// ============================================================================

/**
 * Membangun peta biner adaptif menggunakan Integral Image (Summed-Area Table).
 * Menghilangkan efek bayangan berat dari foto kamera HP dalam O(W*H) ~2ms.
 * Channel yang dipakai adalah Red (membuat tinta biru LJK dan pensil hitam sama-sama gelap tajam).
 */
function buildAdaptiveInkMask(imgData, windowRadius = 15, relDrop = 0.12, minDrop = 12) {
  const { data, width: w, height: h } = imgData;
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  const gray = new Uint8Array(w * h);

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Dominan Red+Green agar tinta cetak biru LJK tampak sangat gelap terhadap kertas
      const v = (data[i] * 0.65 + data[i + 1] * 0.25 + data[i + 2] * 0.10) | 0;
      gray[y * w + x] = v;
      rowSum += v;
      integral[rowOff + x + 1] = integral[prevOff + x + 1] + rowSum;
    }
  }

  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - windowRadius);
    const y1 = Math.min(h - 1, y + windowRadius);
    const topOff = y0 * stride;
    const botOff = (y1 + 1) * stride;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - windowRadius);
      const x1 = Math.min(w - 1, x + windowRadius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[botOff + x1 + 1] -
        integral[topOff + x1 + 1] -
        integral[botOff + x0] +
        integral[topOff + x0];
      const localMean = sum / area;
      const v = gray[y * w + x];
      const drop = Math.max(minDrop, localMean * relDrop);
      if (localMean - v > drop) {
        mask[y * w + x] = 1;
      }
    }
  }
  return mask;
}

/**
 * Mengecek apakah gambar menggunakan tinta cetak biru (LJK asli) atau fotokopi hitam-putih.
 * Menggunakan rasio biru adaptif agar tetap terdeteksi di foto HP berbayang.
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
      const diff = b - r;
      if (diff > 18 && b > 55 && diff >= b * 0.14 && r < 195 && g >= r) {
        blueCount++;
      }
    }
  }
  const blueRatio = blueCount / Math.max(1, totalSampled);
  return {
    isBlueForm: blueRatio > 0.010,
    blueRatio,
  };
}

// ============================================================================
// Auto-Deteksi Sudut LJK (Mode Full A4 & Mode Kotak Jawaban 1-50)
// ============================================================================

export function detectCornersAuto(sourceCanvas, mode = 'full') {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;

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

  // Bangun adaptive ink mask sekali (kebal bayangan foto HP & fotokopi)
  const inkMask = buildAdaptiveInkMask(imgData, Math.max(10, Math.round(w * 0.028)), 0.11, 11);

  // 1. Coba deteksi 3 fiducial solid LJK utuh (bekerja untuk scanner datar & foto HP full A4!)
  const fullRes = detectFullFiducials(imgData, inkMask, isBlueForm);

  if (mode === 'full') {
    if (fullRes) {
      return {
        corners: fullRes.corners,
        autoDetected: true,
        confidence: fullRes.confidence,
        isBlueForm,
        message: 'Marker sudut LJK terdeteksi otomatis',
      };
    }
    return {
      corners: DEFAULT_CORNERS.full.map((p) => ({ ...p })),
      autoDetected: false,
      confidence: 0.2,
      isBlueForm,
      message: 'Deteksi otomatis belum yakin — geser 4 pin sudut agar tepat di sudut LJK',
    };
  }

  // MODE 'jawaban' (Scan Kotak Jawaban 1-50)
  // Kasus A: Foto yang diupload adalah LJK utuh (fiducial full-page terdeteksi) -> proyeksikan ke kotak JAWABAN & perhalus!
  if (fullRes) {
    const refQuad = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const H = computeHomography(refQuad, fullRes.corners);
    if (H) {
      const { u0, u1, v0, v1 } = FULL_JAWABAN_BOX;
      let jawCorners = [
        applyHomography(H, u0, v0),
        applyHomography(H, u1, v0),
        applyHomography(H, u1, v1),
        applyHomography(H, u0, v1),
      ];
      jawCorners = refineJawabanQuadOnMask(inkMask, w, h, jawCorners);
      return {
        corners: jawCorners,
        autoDetected: true,
        confidence: fullRes.confidence,
        isBlueForm,
        message: 'Kotak JAWABAN (1–50) pada LJK terdeteksi otomatis',
      };
    }
  }

  // Kasus B: Foto close-up kotak JAWABAN (berfungsi untuk SEMUA rasio kamera HP: 4:3, 16:9, portrait, maupun crop!)
  const boxResult = detectJawabanBoxCloseUp(inkMask, w, h);
  if (boxResult) {
    return {
      corners: boxResult.corners,
      autoDetected: true,
      confidence: boxResult.confidence,
      isBlueForm,
      message: 'Bingkai kotak JAWABAN (1–50) terdeteksi otomatis',
    };
  }

  // Fallback jika foto terlalu miring / terpotong: beri kotak awal proporsional 3.37:1 di tengah gambar
  const aspect = srcW / srcH;
  const targetRatio = 3.37;
  let boxW = 0.88;
  let boxH = (boxW * aspect) / targetRatio;
  if (boxH > 0.78) {
    boxH = 0.78;
    boxW = (boxH * targetRatio) / aspect;
  }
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
    confidence: 0.25,
    isBlueForm,
    message: 'Geser 4 pin sudut agar pas di bingkai kotak JAWABAN (1–50)',
  };
}

/**
 * Mendeteksi 3 kotak fiducial besar (TL, TR, BL) pada LJK utuh.
 * Memakai ambang biru adaptif bayangan (b > 42) + fallback adaptive inkMask untuk fotokopi/bayangan ekstrem.
 */
function detectFullFiducials(imgData, inkMask, isBlueForm) {
  const { data, width: w, height: h } = imgData;

  const findSquaresFromMask = (mask) => {
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const list = [];
    const minDim = Math.max(6, Math.floor(w * 0.015));
    const maxDim = Math.ceil(w * 0.055);

    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const start = y * w + x;
        if (!mask[start] || visited[start]) continue;

        let head = 0, tail = 0;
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
        if (aspect < 0.65 || aspect > 1.50) continue;
        const fillRatio = count / (bw * bh);
        if (fillRatio < 0.68) continue;

        list.push({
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
    return list;
  };

  let candidates = [];
  if (isBlueForm) {
    // Mask biru adaptif bayangan: tetap menangkap kotak biru gelap di bayangan (seperti RGB 46,77,90 pada foto HP!)
    const blueMask = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const diff = b - r;
      if (diff > 18 && b > 42 && diff >= b * 0.15 && r < 190 && g >= r) {
        blueMask[p] = 1;
      }
    }
    candidates = findSquaresFromMask(blueMask);
  }

  // Jika mask biru kurang dari 3 kandidat (misal fotokopi H/P atau cahaya sangat kuning), pakai adaptive inkMask
  if (candidates.length < 3) {
    candidates = findSquaresFromMask(inkMask);
  }

  if (candidates.length < 3) return null;

  // Kuadran diperluas (ny < 0.42 untuk foto HP 9:16 yang punya latar meja/lantai di atas kertas!)
  const tlCands = candidates.filter((c) => c.nx < 0.42 && c.ny < 0.42);
  const trCands = candidates.filter((c) => c.nx > 0.58 && c.ny < 0.42);
  const blCands = candidates.filter((c) => c.nx < 0.42 && c.ny > 0.52);

  if (!tlCands.length || !trCands.length || !blCands.length) return null;

  let bestTriple = null;
  let bestScore = -Infinity;

  for (const tl of tlCands) {
    for (const tr of trCands) {
      const dxTop = tr.x - tl.x;
      const dyTop = tr.y - tl.y;
      const distTop = Math.hypot(dxTop, dyTop);
      if (distTop < w * 0.42) continue;

      for (const bl of blCands) {
        const dxLeft = bl.x - tl.x;
        const dyLeft = bl.y - tl.y;
        const distLeft = Math.hypot(dxLeft, dyLeft);
        if (distLeft < h * 0.35) continue;

        const cosAngle = (dxTop * dxLeft + dyTop * dyLeft) / (distTop * distLeft);
        if (Math.abs(cosAngle) > 0.28) continue;

        const ratio = distTop / distLeft;
        if (ratio < 0.52 || ratio > 1.05) continue;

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
  // Estimasi awal BR (paralelogram / affine)
  let br = {
    x: tr.x + bl.x - tl.x,
    y: tr.y + bl.y - tl.y,
  };

  // Perhalus titik BR memakai inkMask adaptif (bekerja meskipun berbayang atau perspektif trapesium!)
  const refinedBR = refineBottomRightPerspective(inkMask, w, h, tl, tr, bl, br);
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
    confidence: Math.min(0.98, Math.max(0.68, bestScore / 135)),
  };
}

/**
 * Menyempurnakan sudut BR (u=1, v=1) menggunakan adaptive inkMask.
 * Mendeteksi pasangan garis atas & bawah kotak JAWABAN di sisi kanan, serta garis kanan (jika tidak terpotong).
 * Jika tepi kanan kertas melebar sedikit keluar tepi foto (perspektif foto HP), gunakan estimasi trapesium + kolom 5E.
 */
function refineBottomRightPerspective(inkMask, w, h, tl, tr, bl, brEst) {
  const vx1 = tr.x - tl.x, vy1 = tr.y - tl.y;
  const vx2 = bl.x - tl.x, vy2 = bl.y - tl.y;

  const predRightX = tl.x + 1.016 * vx1 + 0.865 * vx2;
  const predTopY = tl.y + 1.016 * vy1 + 0.75162 * vy2;
  const predBotY = tl.y + 1.016 * vy1 + 0.97767 * vy2;
  const expectedBoxH = predBotY - predTopY;
  if (expectedBoxH < 30) return null;

  // 1. Cari pasangan garis horizontal (top + bottom kotak JAWABAN) di kuadran kanan bawah
  const hxEnd = Math.min(w - 5, Math.floor(Math.min(w - 5, predRightX) - 4));
  const hxStart = Math.max(4, Math.floor(hxEnd - w * 0.25));
  const hSpan = hxEnd - hxStart;
  if (hSpan < 30) return null;

  const countH = (y) => {
    const yi = Math.round(y);
    if (yi < 2 || yi >= h - 2) return 0;
    let cnt = 0;
    for (let x = hxStart; x <= hxEnd; x++) {
      if (inkMask[yi * w + x] || inkMask[(yi - 1) * w + x] || inkMask[(yi + 1) * w + x]) cnt++;
    }
    return cnt;
  };

  const searchY = Math.max(5, Math.round(expectedBoxH * 0.08));
  let bestDy = 0;
  let bestPairScore = -1;
  let bestTopHits = 0;
  let bestBotHits = 0;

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
  const minHHits = hSpan * 0.50;
  if (bestTopHits >= minHHits && bestBotHits >= minHHits) {
    newY = brEst.y + bestDy / 0.978;
  }

  // 2. Cari tepi vertikal kanan kotak JAWABAN (hanya bila masih berada jauh di dalam gambar dan konsisten perspektif)
  let newX = brEst.x;
  let foundRightEdge = false;
  const leftExpand = tl.x - bl.x; // > 0 jika bagian bawah kertas melebar keluar (perspektif foto HP)
  // Jika kertas melebar di bawah, tepi kanan bawah juga pasti >= TR.x (tidak mungkin menyusut jauh ke kiri!)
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
        let cnt = 0;
        let outsideCnt = 0;
        for (let y = vyStart; y <= vyEnd; y++) {
          if (inkMask[y * w + x] || inkMask[y * w + x - 1] || inkMask[y * w + x + 1]) cnt++;
          if (x + 5 < w && inkMask[y * w + x + 5]) outsideCnt++;
        }
        if (outsideCnt > vSpan * 0.25) continue;
        const proxBonus = 1 - Math.abs(x - predRightX) / (searchX + 1) * 0.08;
        if (cnt * proxBonus > bestXScore) {
          bestXScore = cnt * proxBonus;
          bestX = x;
        }
      }
      if (bestX >= 0 && bestXScore >= vSpan * 0.58) {
        newX = brEst.x + (bestX - predRightX);
        foundRightEdge = true;
      }
    }
  }

  // Jika garis kanan terpotong tepi kanan foto HP (perspektif trapesium di mana sisi kiri melebar bl.x < tl.x),
  // estimasikan pelebaran kanan secara simetris agar seluruh grid LJK (Nama, No. Peserta, Jawaban) lurus presisi!
  if (!foundRightEdge && leftExpand > 2.5 && leftExpand < w * 0.09) {
    newX = tr.x + leftExpand * 0.72;
  }

  return { x: newX, y: newY };
}

/**
 * Memperhalus 4 sudut kotak JAWABAN langsung terhadap garis bingkai pada inkMask.
 * searchY dibatasi ±4.5% tinggi kotak agar tidak pernah melompat naik ke garis header "JAWABAN" (jarak ~8.3%).
 */
function refineJawabanQuadOnMask(inkMask, w, h, cornersNorm) {
  const pts = cornersNorm.map((p) => ({ x: p.x * w, y: p.y * h }));
  const boxH = Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y);
  const boxW = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  if (boxH < 25 || boxW < 80) return cornersNorm;

  const searchY = Math.max(3, Math.round(boxH * 0.045));

  const refineHStrip = (pStart, pEnd, frac0, frac1) => {
    let bestDy = 0, bestScore = -1;
    const steps = 60;
    for (let dy = -searchY; dy <= searchY; dy++) {
      let cnt = 0;
      for (let s = 0; s <= steps; s++) {
        const t = frac0 + (s / steps) * (frac1 - frac0);
        const x = Math.round(pStart.x + t * (pEnd.x - pStart.x));
        const y = Math.round(pStart.y + t * (pEnd.y - pStart.y) + dy);
        if (x >= 1 && x < w - 1 && y >= 1 && y < h - 1) {
          if (inkMask[y * w + x] || inkMask[(y - 1) * w + x] || inkMask[(y + 1) * w + x]) cnt++;
        }
      }
      const score = cnt * (1 - Math.abs(dy) / (searchY + 1) * 0.08);
      if (score > bestScore) { bestScore = score; bestDy = dy; }
    }
    return bestScore >= steps * 0.48 ? bestDy : 0;
  };

  const dyTL = refineHStrip(pts[0], pts[1], 0.06, 0.38);
  const dyTR = refineHStrip(pts[0], pts[1], 0.62, 0.94);
  const dyBL = refineHStrip(pts[3], pts[2], 0.06, 0.38);
  const dyBR = refineHStrip(pts[3], pts[2], 0.62, 0.94);

  pts[0].y += dyTL;
  pts[1].y += dyTR;
  pts[3].y += dyBL;
  pts[2].y += dyBR;

  return pts.map((p) => ({ x: p.x / w, y: p.y / h }));
}

/**
 * Mendeteksi bingkai kotak JAWABAN (1-50) pada foto close-up kamera HP
 * dengan rasio berapapun (4:3, 16:9, portrait, maupun crop landscape).
 * Mencari pasangan garis horizontal (top & bottom) yang jaraknya konsisten dengan rasio 3.37:1
 * dan mengandung pola kepadatan bulatan 10 baris di dalamnya.
 */
function detectJawabanBoxCloseUp(inkMask, w, h) {
  // 1. Cari semua garis horizontal panjang (mendukung kemiringan hingga ±6° dengan pita proyeksi 3px)
  const minRunRatio = 0.42;
  const hStrength = new Float32Array(h);
  const hLeft = new Int32Array(h);
  const hRight = new Int32Array(h);

  for (let y = 3; y < h - 3; y++) {
    let bestRun = 0, curRun = 0, runStart = 0;
    let bestL = 0, bestR = 0;
    let gap = 0;
    for (let x = 2; x < w - 2; x++) {
      const hit =
        inkMask[y * w + x] ||
        inkMask[(y - 1) * w + x] ||
        inkMask[(y + 1) * w + x] ||
        inkMask[(y - 2) * w + x] ||
        inkMask[(y + 2) * w + x];
      if (hit) {
        if (curRun === 0) runStart = x;
        curRun += 1 + gap;
        gap = 0;
        if (curRun > bestRun) {
          bestRun = curRun;
          bestL = runStart;
          bestR = x;
        }
      } else {
        gap++;
        if (gap > 6) {
          curRun = 0;
          gap = 0;
        }
      }
    }
    if (bestRun >= w * minRunRatio) {
      hStrength[y] = bestRun / w;
      hLeft[y] = bestL;
      hRight[y] = bestR;
    }
  }

  // Non-maximum suppression untuk mendapatkan puncak-puncak garis horizontal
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

  // 2. Evaluasi setiap pasangan (topLine, botLine) untuk menemukan kotak JAWABAN terbaik (rasio W/H ≈ 3.37)
  let bestCandidate = null;
  let bestScore = -Infinity;

  for (let i = 0; i < hLines.length; i++) {
    for (let j = i + 1; j < hLines.length; j++) {
      const top = hLines[i];
      const bot = hLines[j];
      const boxH = bot.y - top.y;
      if (boxH < h * 0.14 || boxH > h * 0.92) continue;

      // Cari garis vertikal kiri & kanan di antara top.y..bot.y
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
          if (inkMask[y * w + x] || inkMask[y * w + x - 1] || inkMask[y * w + x + 1]) cnt++;
        }
        if (cnt > lHits) { lHits = cnt; lx = x; }
      }

      let rx = -1, rHits = 0;
      const rightStart = Math.max(2, rightBound - Math.round(w * 0.10));
      for (let x = rightBound; x >= rightStart; x--) {
        let cnt = 0;
        let outsideCnt = 0;
        for (let y = vy0; y <= vy1; y++) {
          if (inkMask[y * w + x] || inkMask[y * w + x - 1] || inkMask[y * w + x + 1]) cnt++;
          if (x + 5 < w && inkMask[y * w + x + 5]) outsideCnt++;
        }
        if (outsideCnt > vSpan * 0.25) continue;
        if (cnt > rHits) { rHits = cnt; rx = x; }
      }

      const estL = lHits >= vSpan * 0.50 ? lx : Math.round((top.left + bot.left) / 2);
      // Jika garis horizontal mencapai tepi kanan gambar (garis kanan terpotong), pakai right horizontal atau proyeksi 3.37*boxH
      let estR;
      if (rHits >= vSpan * 0.55) {
        estR = rx;
      } else if (Math.max(top.right, bot.right) >= w - 8) {
        estR = Math.round(estL + boxH * 3.373);
      } else {
        estR = Math.round((top.right + bot.right) / 2);
      }
      const boxW = estR - estL;
      if (boxW < w * 0.45) continue;

      // Cek rasio aspek: kotak JAWABAN (tanpa header) ≈ 3.37, (dengan header) ≈ 3.11
      const ratio = boxW / boxH;
      if (ratio < 2.25 || ratio > 4.45) continue;

      // Cek apakah ada garis header "JAWABAN" di atasnya (~8% tinggi kotak) -> bonus kuat bahwa top adalah garis soal!
      let headerBonus = 0;
      for (let k = 0; k < i; k++) {
        const gapRatio = (top.y - hLines[k].y) / boxH;
        if (gapRatio >= 0.05 && gapRatio <= 0.13) {
          headerBonus = 22;
          break;
        }
      }

      // Cek pola 5-baris + gap tengah (v ≈ 0.51) + 5-baris di dalam kotak!
      const midY = Math.round(top.y + boxH * 0.512);
      let midInk = 0, rowInk = 0;
      const sampleX0 = estL + Math.round(boxW * 0.05);
      const sampleX1 = estR - Math.round(boxW * 0.04);
      const sampleStep = Math.max(1, Math.round((sampleX1 - sampleX0) / 140));
      let samples = 0;
      for (let x = sampleX0; x <= sampleX1; x += sampleStep) {
        samples++;
        if (inkMask[midY * w + x]) midInk++;
        const r3y = Math.round(top.y + boxH * 0.261);
        const r8y = Math.round(top.y + boxH * 0.760);
        if (inkMask[r3y * w + x] || inkMask[r8y * w + x]) rowInk++;
      }
      // Di tengah antara baris 5 & 6 harus relatif bersih, sementara baris 3 & 8 penuh lingkaran!
      const gapClearBonus = ((rowInk - midInk) / Math.max(1, samples)) * 30;

      const ratioPenalty = Math.abs(ratio - 3.373) * 28;
      const edgeScore = ((lHits + rHits) / (2 * vSpan)) * 25 + (top.strength + bot.strength) * 20;
      const totalScore = edgeScore + headerBonus + gapClearBonus - ratioPenalty;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestCandidate = {
          tl: { x: estL, y: top.y },
          tr: { x: estR, y: top.y },
          br: { x: estR, y: bot.y },
          bl: { x: estL, y: bot.y },
          ratio,
        };
      }
    }
  }

  if (!bestCandidate || bestScore < 20) return null;

  // Perhalus kemiringan 4 sudut secara independen (kiri vs kanan)
  const refined = refineJawabanQuadOnMask(inkMask, w, h, [
    { x: bestCandidate.tl.x / w, y: bestCandidate.tl.y / h },
    { x: bestCandidate.tr.x / w, y: bestCandidate.tr.y / h },
    { x: bestCandidate.br.x / w, y: bestCandidate.br.y / h },
    { x: bestCandidate.bl.x / w, y: bestCandidate.bl.y / h },
  ]);

  return {
    corners: refined,
    confidence: Math.min(0.95, Math.max(0.65, bestScore / 80)),
  };
}

// ============================================================================
// Auto-Snap Grid Alignment di dalam Kanvas Kotak JAWABAN (1100 x 326)
// ============================================================================

/**
 * Melakukan penyelarasan presisi (Auto-Snap) terhadap posisi 25 kolom bulatan A-E
 * dan 10 baris bulatan langsung dari ImageData kotak JAWABAN yang sudah di-warp.
 *
 * Sangat efektif mengatasi:
 * - Tepi kanan LJK yang sedikit terpotong di foto HP (seperti ljk-foto-hp.jpeg)
 * - Distorsi trapesium ringan dari lensa kamera HP
 * - Pergeseran beberapa piksel saat guru memfoto kotak jawaban tanpa fiducial atas
 */
function autoSnapJawabanLayout(jawImgData) {
  const { width: w, height: h } = jawImgData;
  const ink = buildAdaptiveInkMask(jawImgData, 14, 0.09, 10);

  // 1. Profil energi vertikal (Y) di sisi kiri (x=50..500) dan sisi kanan (x=550..1050)
  // untuk mengoreksi offset Y sekaligus sisa kemiringan (tilt) antar kolom 1..5!
  const yProfileLeft = new Float32Array(h);
  const yProfileRight = new Float32Array(h);
  for (let y = 8; y < h - 8; y++) {
    let sumL = 0, sumR = 0;
    const rowOff = y * w;
    for (let x = 50; x < 520; x++) sumL += ink[rowOff + x];
    for (let x = 550; x < w - 30; x++) sumR += ink[rowOff + x];
    yProfileLeft[y] = sumL / 470;
    yProfileRight[y] = sumR / Math.max(1, w - 580);
  }

  const fitYParams = (profile) => {
    let bestScore = -Infinity;
    let bestDy = 0, bestScaleY = 1.0;
    for (let sy = 0.94; sy <= 1.06; sy += 0.015) {
      for (let dy = -16; dy <= 16; dy += 1.5) {
        let score = 0;
        for (let r = 0; r < JAWABAN_V_ROWS.length; r++) {
          const cy = Math.round((JAWABAN_V_ROWS[r] - 0.5) * h * sy + h * 0.5 + dy);
          if (cy < 6 || cy >= h - 6) { score -= 5; continue; }
          // Energi lingkaran berada di pita [cy-7..cy+7]
          let band = 0;
          for (let d = -6; d <= 6; d++) band += profile[cy + d];
          score += band;
        }
        // Penalti jika gap tengah (v ≈ 0.512) malah mengenai baris bulatan!
        const gapY = Math.round((0.512 - 0.5) * h * sy + h * 0.5 + dy);
        if (gapY >= 4 && gapY < h - 4) {
          let gapInk = 0;
          for (let d = -3; d <= 3; d++) gapInk += profile[gapY + d];
          score -= gapInk * 2.2;
        }
        // Preferensi halus ke nilai nominal (mencegah drift liar)
        score -= (Math.abs(dy) * 0.015 + Math.abs(sy - 1) * 1.2);
        if (score > bestScore) {
          bestScore = score;
          bestDy = dy;
          bestScaleY = sy;
        }
      }
    }
    return { dy: bestDy, scaleY: bestScaleY };
  };

  const fitL = fitYParams(yProfileLeft);
  const fitR = fitYParams(yProfileRight);

  // 2. Profil energi horizontal (X) di sepanjang 10 baris bulatan untuk mengunci 25 kolom A-E (dx, scaleX)
  const xProfile = new Float32Array(w);
  for (let r = 0; r < JAWABAN_V_ROWS.length; r++) {
    const cyAvg = Math.round(JAWABAN_V_ROWS[r] * h + (fitL.dy + fitR.dy) * 0.5);
    const y0 = Math.max(4, cyAvg - 8);
    const y1 = Math.min(h - 5, cyAvg + 8);
    for (let y = y0; y <= y1; y++) {
      const rowOff = y * w;
      for (let x = 20; x < w - 10; x++) {
        xProfile[x] += ink[rowOff + x];
      }
    }
  }

  // Daftar 25 koordinat u ideal + 4 celah antar-grup (di mana TIDAK boleh ada bulatan!)
  const allU = JAWABAN_U_GROUPS.flat();
  const interGroupGapU = [0.205, 0.405, 0.605, 0.805];

  let bestXScore = -Infinity;
  let bestDx = 0;
  let bestScaleX = 1.0;

  for (let sx = 0.90; sx <= 1.12; sx += 0.008) {
    for (let dx = -34; dx <= 34; dx += 1.5) {
      let score = 0;
      let validCols = 0;
      for (let c = 0; c < allU.length; c++) {
        const cx = Math.round(allU[c] * w * sx + dx);
        if (cx < 8 || cx >= w - 8) continue;
        validCols++;
        let sum = 0;
        for (let d = -5; d <= 5; d++) sum += xProfile[cx + d];
        score += sum;
      }
      if (validCols < 20) continue;
      score /= validCols;

      // Kurangi jika celah antar-grup terkena kolom bulatan
      let gapPenalty = 0;
      for (const gu of interGroupGapU) {
        const gx = Math.round(gu * w * sx + dx);
        if (gx >= 6 && gx < w - 6) {
          for (let d = -4; d <= 4; d++) gapPenalty += xProfile[gx + d];
        }
      }
      score -= (gapPenalty / interGroupGapU.length) * 0.65;
      // Prior halus mendekati nominal
      score -= Math.abs(dx) * 0.4 + Math.abs(sx - 1) * 40;

      if (score > bestXScore) {
        bestXScore = score;
        bestDx = dx;
        bestScaleX = sx;
      }
    }
  }

  // Bangun layout bulatan 50 soal yang sudah terkunci presisi!
  const baseLayout = getJawabanBoxBubbles(w, h);
  const adjustedLayout = baseLayout.map((q) => {
    const rowIdx = (q.number - 1) % 10;
    const baseV = JAWABAN_V_ROWS[rowIdx];

    const bubbles = q.bubbles.map((b, optIdx) => {
      const baseU = JAWABAN_U_GROUPS[Math.floor((q.number - 1) / 10)][optIdx];
      const cx = baseU * w * bestScaleX + bestDx;
      // Interpolasi linear parameter Y antara kiri (u=0.2) dan kanan (u=0.8) untuk mengoreksi kemiringan sisa!
      const t = Math.max(0, Math.min(1, (baseU - 0.16) / 0.68));
      const dy = fitL.dy * (1 - t) + fitR.dy * t;
      const sy = fitL.scaleY * (1 - t) + fitR.scaleY * t;
      const cy = (baseV - 0.5) * h * sy + h * 0.5 + dy;
      return {
        option: b.option,
        cx,
        cy,
        r: b.r * Math.min(bestScaleX, sy),
      };
    });
    return { number: q.number, bubbles };
  });

  return {
    layout: adjustedLayout,
    snapInfo: {
      dx: bestDx,
      scaleX: bestScaleX,
      dyL: fitL.dy,
      dyR: fitR.dy,
    },
  };
}

// ============================================================================
// Pembacaan Bulatan (Invarian Bayangan + Blue-Channel Drop-Out)
// ============================================================================

/**
 * Menghitung skor kehitaman bulatan pada (cx, cy, r).
 * Menggunakan kontras proporsional terhadap latar belakang lokal (bgLocal),
 * sehingga tetap sangat akurat di area bayangan gelap foto HP (bgLocal ~100) maupun scanner terang (bgLocal ~245)!
 */
function scoreBubble(imgData, cx, cy, r, isBlueForm) {
  const { data, width: w, height: h } = imgData;
  const pxVal = (x, y) => {
    const i = (y * w + x) * 4;
    if (isBlueForm) {
      // Blue-dominant channel: tinta cetak biru hampir secerah kertas, arsiran pensil 2B gelap tajam
      return data[i + 2] * 0.72 + data[i + 1] * 0.18 + data[i] * 0.10;
    }
    return data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
  };

  // 1. Estimasi kecerahan kertas lokal di sekitar bulatan (persentil ke-80 pada ring 1.35r..1.9r)
  const bgSamples = [];
  const bgR1 = Math.max(4, r * 1.35);
  const bgR2 = Math.max(6, r * 1.90);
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
  const localBg = bgSamples.length ? bgSamples[Math.floor(bgSamples.length * 0.80)] : 220;

  // 2. Sampel inti dalam bulatan (radius 0.68 * r)
  const innerR = Math.max(2.5, r * 0.68);
  const innerR2 = innerR * innerR;
  const xMin = Math.max(0, Math.floor(cx - innerR));
  const xMax = Math.min(w - 1, Math.ceil(cx + innerR));
  const yMin = Math.max(0, Math.floor(cy - innerR));
  const yMax = Math.min(h - 1, Math.ceil(cy + innerR));

  const innerVals = [];
  let sumVal = 0;
  let softDarkCount = 0;
  const softCutoff = Math.min(localBg - 13, localBg * (isBlueForm ? 0.89 : 0.86));

  for (let y = yMin; y <= yMax; y++) {
    const dy = y - cy;
    for (let x = xMin; x <= xMax; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= innerR2) {
        const val = pxVal(x, y);
        innerVals.push(val);
        sumVal += val;
        if (val < softCutoff) softDarkCount++;
      }
    }
  }

  const total = innerVals.length;
  if (total === 0) return 0;
  const innerMean = sumVal / total;
  const meanContrast = Math.max(0, Math.min(1, (localBg - innerMean) / Math.max(45, localBg * 0.56)));

  innerVals.sort((a, b) => a - b);
  const darkSliceN = Math.max(1, Math.floor(total * 0.45));
  let darkSliceSum = 0;
  for (let k = 0; k < darkSliceN; k++) darkSliceSum += innerVals[k];
  const coreContrast = Math.max(0, Math.min(1, (localBg - darkSliceSum / darkSliceN) / Math.max(45, localBg * 0.60)));

  const softDarkFrac = softDarkCount / total;
  return 0.45 * meanContrast + 0.30 * coreContrast + 0.25 * softDarkFrac;
}

// ============================================================================
// Pipeline Utama OMR
// ============================================================================

export function processLJK(sourceCanvas, options = {}) {
  const {
    mode = 'full',
    cornersNorm = DEFAULT_CORNERS[mode],
    questionCount = MAX_QUESTIONS,
    sensitivity = 0.50,
    isBlueFormOverride = null,
    enableAutoSnap = true,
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

  const warpedCanvas = document.createElement('canvas');
  const jawabanCropCanvas = document.createElement('canvas');
  let identity = { name: '', participantNo: '', packet: '' };
  let jawImgData;

  if (mode === 'full') {
    warpedCanvas.width = FULL_CANVAS.width;
    warpedCanvas.height = FULL_CANVAS.height;
    const dstQuad = [
      { x: FULL_REF.x0, y: FULL_REF.y0 },
      { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 },
      { x: FULL_REF.x0 + FULL_REF.w, y: FULL_REF.y0 + FULL_REF.h },
      { x: FULL_REF.x0, y: FULL_REF.y0 + FULL_REF.h },
    ];
    const warpedImgData = warpPerspective(srcImageData, FULL_CANVAS.width, FULL_CANVAS.height, dstQuad, srcQuad);
    warpedCanvas.getContext('2d').putImageData(warpedImgData, 0, 0);

    // Baca identitas siswa (Nama, Nomor Peserta, Paket Soal) dari LJK utuh
    identity = readStudentIdentity(warpedImgData, isBlueForm, sensitivity);

    // Potong kotak JAWABAN beresolusi tinggi langsung dari gambar sumber
    const Href = computeHomography(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
      srcQuad
    );
    const jawSrcQuad = [
      applyHomography(Href, FULL_JAWABAN_BOX.u0, FULL_JAWABAN_BOX.v0),
      applyHomography(Href, FULL_JAWABAN_BOX.u1, FULL_JAWABAN_BOX.v0),
      applyHomography(Href, FULL_JAWABAN_BOX.u1, FULL_JAWABAN_BOX.v1),
      applyHomography(Href, FULL_JAWABAN_BOX.u0, FULL_JAWABAN_BOX.v1),
    ];
    const jawDstQuad = [
      { x: 0, y: 0 },
      { x: JAWABAN_CANVAS.width, y: 0 },
      { x: JAWABAN_CANVAS.width, y: JAWABAN_CANVAS.height },
      { x: 0, y: JAWABAN_CANVAS.height },
    ];
    jawImgData = warpPerspective(
      srcImageData,
      JAWABAN_CANVAS.width,
      JAWABAN_CANVAS.height,
      jawDstQuad,
      jawSrcQuad
    );
    jawabanCropCanvas.width = JAWABAN_CANVAS.width;
    jawabanCropCanvas.height = JAWABAN_CANVAS.height;
    jawabanCropCanvas.getContext('2d').putImageData(jawImgData, 0, 0);
  } else {
    // Mode 'jawaban': langsung warp 4 sudut kotak JAWABAN ke kanvas 1100 x 326
    const dstQuad = [
      { x: 0, y: 0 },
      { x: JAWABAN_CANVAS.width, y: 0 },
      { x: JAWABAN_CANVAS.width, y: JAWABAN_CANVAS.height },
      { x: 0, y: JAWABAN_CANVAS.height },
    ];
    jawImgData = warpPerspective(
      srcImageData,
      JAWABAN_CANVAS.width,
      JAWABAN_CANVAS.height,
      dstQuad,
      srcQuad
    );
    jawabanCropCanvas.width = JAWABAN_CANVAS.width;
    jawabanCropCanvas.height = JAWABAN_CANVAS.height;
    jawabanCropCanvas.getContext('2d').putImageData(jawImgData, 0, 0);
  }

  // Auto-Snap Grid 25x10 untuk mengunci pusat bulatan secara presisi (atasi perspektif / tepi terpotong!)
  const jawabanCropLayout = enableAutoSnap
    ? autoSnapJawabanLayout(jawImgData).layout
    : getJawabanBoxBubbles(JAWABAN_CANVAS.width, JAWABAN_CANVAS.height);

  const answers = readAnswersFromImageData(jawImgData, jawabanCropLayout, questionCount, isBlueForm, sensitivity);

  return {
    mode,
    isBlueForm,
    warpedCanvas: mode === 'full' ? warpedCanvas : jawabanCropCanvas,
    jawabanCanvas: jawabanCropCanvas,
    jawabanLayout: jawabanCropLayout,
    answers,
    identity,
  };
}

function readAnswersFromImageData(imgData, questionsLayout, questionCount, isBlueForm, sensitivity) {
  const count = Math.min(questionCount, questionsLayout.length);
  const s = Math.max(0.1, Math.min(0.9, sensitivity));

  const rowsData = [];
  const emptyDiffs = [];
  const rowMaxNets = [];

  for (let i = 0; i < count; i++) {
    const q = questionsLayout[i];
    const rawScores = q.bubbles.map((b) => scoreBubble(imgData, b.cx, b.cy, b.r, isBlueForm));
    const sorted = [...rawScores].sort((a, b) => a - b);
    const baseline = (sorted[0] + sorted[1] + sorted[2]) / 3;
    const netScores = rawScores.map((sc) => Math.max(0, sc - baseline));

    emptyDiffs.push(Math.max(0, sorted[2] - sorted[0]));
    const sortedNet = [...netScores].sort((a, b) => b - a);
    rowMaxNets.push(sortedNet[0]);
    rowsData.push({ q, rawScores, netScores, maxNet: sortedNet[0], secondNet: sortedNet[1] });
  }

  const sortedEmpty = [...emptyDiffs].sort((a, b) => a - b);
  const emptyNoise = sortedEmpty.length ? sortedEmpty[Math.floor(sortedEmpty.length * 0.85)] : 0.03;

  const significantNets = rowMaxNets.filter((v) => v > Math.max(0.055, emptyNoise * 1.8)).sort((a, b) => a - b);
  const typicalMarkNet = significantNets.length >= 3
    ? significantNets[Math.floor(significantNets.length * 0.60)]
    : 0.28;

  const sensScale = 1.0 - (s - 0.5) * 0.9;
  const noiseFloor = Math.max(isBlueForm ? 0.055 : 0.070, emptyNoise * 2.15);
  const adaptiveRelThresh = Math.max(
    noiseFloor,
    Math.min(isBlueForm ? 0.14 : 0.16, typicalMarkNet * 0.34)
  ) * sensScale;
  const adaptiveAbsThresh = Math.max(
    isBlueForm ? 0.095 : 0.13,
    Math.min(isBlueForm ? 0.24 : 0.29, adaptiveRelThresh * 1.45)
  );

  const results = [];
  for (let i = 0; i < count; i++) {
    const { q, rawScores, netScores, maxNet, secondNet } = rowsData[i];
    const markedIndices = [];

    for (let opt = 0; opt < 5; opt++) {
      const raw = rawScores[opt];
      const net = netScores[opt];
      const passesStandard = raw >= adaptiveAbsThresh && net >= adaptiveRelThresh;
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

function readStudentIdentity(imgData, isBlueForm, sensitivity) {
  const s = Math.max(0.1, Math.min(0.9, sensitivity));
  const absThresh = (isBlueForm ? 0.28 : 0.34) - (s - 0.5) * 0.18;
  const relThresh = (isBlueForm ? 0.14 : 0.16) - (s - 0.5) * 0.09;

  const readColumn = (cx, yList, r, labels) => {
    const scores = yList.map((cy) => scoreBubble(imgData, cx, cy, r, isBlueForm));
    const sorted = [...scores].sort((a, b) => a - b);
    const colMedian = sorted[Math.floor(sorted.length * 0.50)];
    let bestIdx = -1;
    let bestNet = 0;
    for (let i = 0; i < scores.length; i++) {
      // Gunakan baseline lokal (±2 tetangga vertikal) agar perbatasan bayangan di tengah kolom tidak jadi false positive
      const neighbors = [];
      for (let d = -2; d <= 2; d++) {
        if (d !== 0 && i + d >= 0 && i + d < scores.length) neighbors.push(scores[i + d]);
      }
      neighbors.sort((a, b) => a - b);
      const localBase = neighbors.length ? neighbors[Math.floor(neighbors.length / 2)] : colMedian;
      const baseline = Math.max(colMedian, localBase);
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
    let grade = 'unkeyed';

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

export async function generateSimulatedLJK(baseImageUrl, config = {}) {
  const img = await loadImage(baseImageUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const tl = { x: 91.0, y: 146.0 };
  const tr = { x: 1566.0, y: 140.0 };
  const bl = { x: 91.0, y: 2066.0 };
  const vx1 = tr.x - tl.x, vy1 = tr.y - tl.y;
  const vx2 = bl.x - tl.x, vy2 = bl.y - tl.y;

  const fullToImg = (u, v) => ({
    x: tl.x + u * vx1 + v * vx2,
    y: tl.y + u * vy1 + v * vy2,
  });

  const drawPencilBubble = (cx, cy, r = 13.5) => {
    ctx.save();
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

  const answerKey = config.answerKey || [];
  const questionCount = config.questionCount || 50;
  const jawBubbles = getJawabanBoxBubbles(1, 1);

  for (let q = 0; q < questionCount; q++) {
    const key = answerKey[q] || OPTIONS[q % 5];
    let toMark = [];

    if (config.exactAnswers && config.exactAnswers[q] !== undefined) {
      toMark = config.exactAnswers[q] ? config.exactAnswers[q].split(',') : [];
    } else {
      const roll = Math.random();
      if (roll < 0.82) toMark = [key];
      else if (roll < 0.94) {
        const others = OPTIONS.filter((o) => o !== key);
        toMark = [others[Math.floor(Math.random() * others.length)]];
      } else if (roll < 0.98) toMark = [];
      else {
        const other = OPTIONS.find((o) => o !== key);
        toMark = [key, other];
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
