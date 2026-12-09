/**
 * Koordinat kanonik LJK (Lembar Jawaban Komputer)
 * Dikalibrasi langsung dari ljk/ljk.png (1654 x 2338 px, 50 soal A-E).
 *
 * Dua sistem koordinat disediakan:
 * 1. FULL_TEMPLATE: Relatif terhadap 4 sudut fiducial utama:
 *    TL = pusat kotak biru kiri atas  (91, 146)
 *    TR = pusat kotak biru kanan atas (1566, 140)
 *    BL = pusat kotak biru kiri bawah (91, 2066)
 *    BR = proyeksi kanan bawah        (1566, 2060)
 *
 * 2. JAWABAN_TEMPLATE: Relatif terhadap 4 sudut bingkai kotak JAWABAN (di bawah tulisan JAWABAN):
 *    TL = (125.5, 1588)  TR = (1589, 1584)
 *    BL = (126.0, 2022)  BR = (1590, 2018)
 */

export const OPTIONS = ['A', 'B', 'C', 'D', 'E'];
export const MAX_QUESTIONS = 50;

// Dimensi kanvas kanonik untuk pemrosesan warp
export const FULL_CANVAS = {
  width: 900,
  height: 1172, // rasio tepat 1475 : 1920 = 0.76823
  // Padding di sekitar 4 fiducial agar margin kanan (kotak JAWABAN & PAKET) tetap masuk kanvas
  padLeft: 40,
  padTop: 40,
  padRight: 50,
  padBottom: 55,
};

// Area referensi 4 fiducial di dalam FULL_CANVAS:
// fiducial (u=0,v=0) -> (padLeft, padTop)
// fiducial (u=1,v=1) -> (padLeft + refW, padTop + refH)
export const FULL_REF = {
  x0: FULL_CANVAS.padLeft,
  y0: FULL_CANVAS.padTop,
  w: FULL_CANVAS.width - FULL_CANVAS.padLeft - FULL_CANVAS.padRight,   // 810 px
  h: FULL_CANVAS.height - FULL_CANVAS.padTop - FULL_CANVAS.padBottom, // 1077 px
};

export const JAWABAN_CANVAS = {
  width: 1100,
  height: 326, // rasio tepat 1464 : 434 = 3.3733
};

// Posisi normalisasi (u, v) setiap baris (10 baris) dan kolom (5 grup x 5 opsi) di dalam kotak JAWABAN
export const JAWABAN_V_ROWS = [
  0.09424, 0.17728, 0.26134, 0.34581, 0.42986, // Baris 1-5
  0.59443, 0.67728, 0.76042, 0.84489, 0.92950, // Baris 6-10
];

export const JAWABAN_U_GROUPS = [
  [0.06098, 0.08606, 0.11096, 0.13614, 0.16091], // Soal 1-10
  [0.25965, 0.28496, 0.30994, 0.33498, 0.35992], // Soal 11-20
  [0.46002, 0.48524, 0.51028, 0.53539, 0.56030], // Soal 21-30
  [0.66050, 0.68578, 0.71079, 0.73584, 0.76081], // Soal 31-40
  [0.85972, 0.88493, 0.90987, 0.93488, 0.95972], // Soal 41-50
];

// Radius bulatan relatif terhadap lebar kotak JAWABAN (14.35 / 1464 = 0.00980)
export const JAWABAN_BUBBLE_RADIUS_U = 0.0098;

// Posisi kotak JAWABAN di dalam sistem koordinat FULL_REF (u, v)
export const FULL_JAWABAN_BOX = {
  u0: 0.02356,
  u1: 1.01593,
  v0: 0.75162,
  v1: 0.97767,
};

// Grid NAMA PESERTA (20 kolom x 26 huruf A-Z) di dalam FULL_REF
export const FULL_NAMA_GRID = {
  cols: 20,
  rows: 26,
  uFirst: 0.03553,
  uLast: 0.50624,
  vFirst: 0.24386,
  vLast: 0.71617,
  radiusU: 0.0095,
};

// Grid NOMOR PESERTA (9 kolom x 10 digit 0-9) di dalam FULL_REF
export const FULL_NOPES_GRID = {
  uCols: [0.55471, 0.57959, 0.62908, 0.65403, 0.67871, 0.72841, 0.75329, 0.77797, 0.82759],
  rows: 10,
  vFirst: 0.22870,
  vLast: 0.39927,
  radiusU: 0.0095,
};

// Grid PAKET SOAL (2 kolom x 10 digit 0-9) di dalam FULL_REF
export const FULL_PAKET_GRID = {
  cols: 2,
  rows: 10,
  uFirst: 0.97722,
  uLast: 1.00197,
  vFirst: 0.47753,
  vLast: 0.64740,
  radiusU: 0.0095,
};

/**
 * Menghasilkan daftar koordinat pusat bulatan untuk 50 soal (q = 1..50, opsi 0..4)
 * pada kanvas kotak JAWABAN (1100 x 326).
 */
export function getJawabanBoxBubbles(width = JAWABAN_CANVAS.width, height = JAWABAN_CANVAS.height) {
  const radius = width * JAWABAN_BUBBLE_RADIUS_U;
  const questions = [];
  for (let q = 1; q <= MAX_QUESTIONS; q++) {
    const groupIdx = Math.floor((q - 1) / 10);
    const rowIdx = (q - 1) % 10;
    const cy = JAWABAN_V_ROWS[rowIdx] * height;
    const bubbles = JAWABAN_U_GROUPS[groupIdx].map((u, optIdx) => ({
      option: OPTIONS[optIdx],
      cx: u * width,
      cy,
      r: radius,
    }));
    questions.push({ number: q, bubbles });
  }
  return questions;
}

/**
 * Menghasilkan koordinat pusat bulatan 50 soal pada kanvas FULL_CANVAS (900 x 1172),
 * dengan opsi pergeseran fine-alignment (dx, dy).
 */
export function getFullCanvasJawabanBubbles(offsetX = 0, offsetY = 0) {
  const jx0 = FULL_REF.x0 + FULL_JAWABAN_BOX.u0 * FULL_REF.w + offsetX;
  const jx1 = FULL_REF.x0 + FULL_JAWABAN_BOX.u1 * FULL_REF.w + offsetX;
  const jy0 = FULL_REF.y0 + FULL_JAWABAN_BOX.v0 * FULL_REF.h + offsetY;
  const jy1 = FULL_REF.y0 + FULL_JAWABAN_BOX.v1 * FULL_REF.h + offsetY;
  const jw = jx1 - jx0;
  const jh = jy1 - jy0;
  const radius = jw * JAWABAN_BUBBLE_RADIUS_U;

  const questions = [];
  for (let q = 1; q <= MAX_QUESTIONS; q++) {
    const groupIdx = Math.floor((q - 1) / 10);
    const rowIdx = (q - 1) % 10;
    const cy = jy0 + JAWABAN_V_ROWS[rowIdx] * jh;
    const bubbles = JAWABAN_U_GROUPS[groupIdx].map((u, optIdx) => ({
      option: OPTIONS[optIdx],
      cx: jx0 + u * jw,
      cy,
      r: radius,
    }));
    questions.push({ number: q, bubbles });
  }
  return {
    box: { x: jx0, y: jy0, w: jw, h: jh },
    questions,
  };
}

/**
 * Posisi default 4 sudut (ternormalisasi 0..1 terhadap gambar input)
 * sebagai titik awal jika auto-deteksi belum menemukan fiducial.
 */
export const DEFAULT_CORNERS = {
  full: [
    { x: 0.055, y: 0.062 }, // TL fiducial
    { x: 0.947, y: 0.060 }, // TR fiducial
    { x: 0.947, y: 0.881 }, // BR virtual
    { x: 0.055, y: 0.884 }, // BL fiducial
  ],
  jawaban: [
    { x: 0.076, y: 0.679 }, // TL kotak jawaban
    { x: 0.961, y: 0.677 }, // TR kotak jawaban
    { x: 0.961, y: 0.863 }, // BR kotak jawaban
    { x: 0.076, y: 0.865 }, // BL kotak jawaban
  ],
};
