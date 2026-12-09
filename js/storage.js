/**
 * Penyimpanan Lokal (LocalStorage) — Tanpa Backend.
 * Mengelola Ujian, Kunci Jawaban (A-E), Hasil Pemeriksaan Siswa,
 * serta fitur Export CSV (Excel-ready) dan Backup/Restore JSON.
 */

import { MAX_QUESTIONS, OPTIONS } from './template.js';

const STORAGE_KEY = 'ljk_scanner_app_v1';

function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function createDefaultExam() {
  // Contoh ujian bawaan sesuai LJK (Informatika XII, 50 soal) agar langsung siap dicoba
  const sampleKey = [
    'A', 'C', 'B', 'D', 'E', 'A', 'B', 'C', 'D', 'A',
    'E', 'B', 'C', 'A', 'D', 'B', 'E', 'A', 'C', 'D',
    'B', 'A', 'D', 'E', 'C', 'A', 'C', 'B', 'D', 'E',
    'D', 'B', 'A', 'C', 'E', 'C', 'A', 'D', 'B', 'A',
    'E', 'D', 'C', 'B', 'A', 'B', 'C', 'D', 'E', 'A',
  ];
  return {
    id: createId('exam'),
    title: 'Ujian Informatika Kelas XII',
    subject: 'Informatika',
    className: 'XII',
    packet: '01',
    questionCount: 50,
    kkm: 75,
    scoring: {
      useScale100: true,
      correct: 2,
      wrong: 0,
      blank: 0,
    },
    answerKey: sampleKey,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function createInitialState() {
  const defaultExam = createDefaultExam();
  return {
    version: 1,
    activeExamId: defaultExam.id,
    exams: [defaultExam],
    results: [], // [{ id, examId, studentName, participantNo, className, packet, correct, wrong, blank, multiple, score, totalQuestions, keyedCount, details, scannedAt }]
    settings: {
      scanMode: 'jawaban', // 'jawaban' (default untuk kamera HP) | 'full'
      sensitivity: 0.50,
      autoSave: false,
      realtimeAutoScan: true,
    },
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const init = createInitialState();
      saveState(init);
      return init;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.exams) || parsed.exams.length === 0) {
      const init = createInitialState();
      saveState(init);
      return init;
    }
    // Pastikan activeExamId valid
    if (!parsed.exams.some((e) => e.id === parsed.activeExamId)) {
      parsed.activeExamId = parsed.exams[0].id;
    }
    if (!Array.isArray(parsed.results)) parsed.results = [];
    parsed.settings = {
      scanMode: 'jawaban',
      sensitivity: 0.50,
      autoSave: false,
      realtimeAutoScan: true,
      ...(parsed.settings || {}),
    };
    return parsed;
  } catch (err) {
    console.warn('Gagal membaca localStorage, memuat data awal:', err);
    return createInitialState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (err) {
    console.error('Gagal menyimpan ke localStorage:', err);
    return false;
  }
}

export function getActiveExam(state) {
  return state.exams.find((e) => e.id === state.activeExamId) || state.exams[0];
}

export function createExam(state, data) {
  const count = Math.max(1, Math.min(MAX_QUESTIONS, Number(data.questionCount) || 50));
  const exam = {
    id: createId('exam'),
    title: (data.title || 'Ujian Baru').trim(),
    subject: (data.subject || '').trim(),
    className: (data.className || '').trim(),
    packet: (data.packet || '').trim(),
    questionCount: count,
    kkm: Number(data.kkm) >= 0 ? Number(data.kkm) : 75,
    scoring: {
      useScale100: data.useScale100 !== false,
      correct: Number(data.correct ?? 2),
      wrong: Number(data.wrong ?? 0),
      blank: Number(data.blank ?? 0),
    },
    answerKey: Array.from({ length: MAX_QUESTIONS }, (_, i) =>
      data.answerKey && data.answerKey[i] ? data.answerKey[i] : ''
    ),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.exams.unshift(exam);
  state.activeExamId = exam.id;
  saveState(state);
  return exam;
}

export function updateExam(state, examId, patch) {
  const exam = state.exams.find((e) => e.id === examId);
  if (!exam) return null;
  Object.assign(exam, patch, { updatedAt: new Date().toISOString() });
  if (exam.answerKey.length < MAX_QUESTIONS) {
    while (exam.answerKey.length < MAX_QUESTIONS) exam.answerKey.push('');
  }
  saveState(state);
  return exam;
}

export function deleteExam(state, examId) {
  if (state.exams.length <= 1) return false;
  state.exams = state.exams.filter((e) => e.id !== examId);
  state.results = state.results.filter((r) => r.examId !== examId);
  if (state.activeExamId === examId) {
    state.activeExamId = state.exams[0].id;
  }
  saveState(state);
  return true;
}

export function addResult(state, record) {
  const item = {
    id: createId('res'),
    examId: record.examId,
    studentName: (record.studentName || 'Tanpa Nama').trim(),
    participantNo: (record.participantNo || '').trim(),
    className: (record.className || '').trim(),
    packet: (record.packet || '').trim(),
    correct: record.correct,
    wrong: record.wrong,
    blank: record.blank,
    multiple: record.multiple,
    score: record.score,
    totalQuestions: record.totalQuestions,
    keyedCount: record.keyedCount,
    // Simpan ringkasan detail jawaban (tanpa skor float mentah agar hemat kuota localStorage)
    details: record.details.map((d) => ({
      number: d.number,
      selected: d.selected,
      key: d.key,
      grade: d.grade,
    })),
    scannedAt: new Date().toISOString(),
  };
  state.results.unshift(item);
  saveState(state);
  return item;
}

export function deleteResult(state, resultId) {
  state.results = state.results.filter((r) => r.id !== resultId);
  saveState(state);
}

export function clearExamResults(state, examId) {
  state.results = state.results.filter((r) => r.examId !== examId);
  saveState(state);
}

export function getExamResults(state, examId) {
  return state.results.filter((r) => r.examId === examId);
}

/**
 * Mengurai string teks kunci jawaban cepat (mendukung "ABCDE...", "1.A 2.B 3.C", baris baru, koma, dll.)
 */
export function parseBulkAnswerKey(rawText, questionCount = MAX_QUESTIONS) {
  const text = (rawText || '').toUpperCase().trim();
  if (!text) return [];

  // Cek apakah memakai format bernomor seperti "1.A 2:B 3) C"
  const numberedMatches = [...text.matchAll(/(?:^|[\s,;|])(\d{1,2})\s*[.):\-=]\s*([A-E])/g)];
  if (numberedMatches.length >= 3) {
    const arr = Array(MAX_QUESTIONS).fill('');
    for (const m of numberedMatches) {
      const num = parseInt(m[1], 10);
      if (num >= 1 && num <= questionCount) {
        arr[num - 1] = m[2];
      }
    }
    return arr;
  }

  // Selain itu, ambil semua huruf A-E berurutan
  const letters = text.match(/[A-E]/g) || [];
  const arr = Array(MAX_QUESTIONS).fill('');
  for (let i = 0; i < Math.min(letters.length, questionCount); i++) {
    arr[i] = letters[i];
  }
  return arr;
}

/**
 * Menghitung statistik kelas dan analisis tingkat keberhasilan tiap butir soal.
 */
export function computeExamAnalytics(exam, results) {
  if (!results.length) {
    return {
      count: 0,
      avgScore: 0,
      maxScore: 0,
      minScore: 0,
      passCount: 0,
      passRate: 0,
      itemAnalysis: [],
    };
  }

  const scores = results.map((r) => Number(r.score) || 0);
  const sum = scores.reduce((a, b) => a + b, 0);
  const kkm = Number(exam.kkm) || 75;
  const passCount = scores.filter((s) => s >= kkm).length;

  const itemAnalysis = [];
  for (let q = 1; q <= exam.questionCount; q++) {
    let correctCnt = 0;
    let blankCnt = 0;
    const dist = { A: 0, B: 0, C: 0, D: 0, E: 0 };

    for (const r of results) {
      const det = r.details && r.details[q - 1];
      if (!det) continue;
      if (det.grade === 'correct') correctCnt++;
      if (!det.selected) {
        blankCnt++;
      } else if (OPTIONS.includes(det.selected)) {
        dist[det.selected]++;
      }
    }

    itemAnalysis.push({
      number: q,
      key: exam.answerKey[q - 1] || '-',
      correctCnt,
      correctRate: Math.round((correctCnt / results.length) * 100),
      blankCnt,
      dist,
    });
  }

  return {
    count: results.length,
    avgScore: Math.round((sum / results.length) * 100) / 100,
    maxScore: Math.max(...scores),
    minScore: Math.min(...scores),
    passCount,
    passRate: Math.round((passCount / results.length) * 100),
    itemAnalysis,
  };
}

/**
 * Export daftar nilai ke file CSV dengan UTF-8 BOM agar langsung rapi di Microsoft Excel.
 */
export function exportResultsToCSV(exam, results) {
  const esc = (v) => {
    const str = String(v ?? '');
    if (/[",\n;]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };

  const qHeaders = Array.from({ length: exam.questionCount }, (_, i) => `S${i + 1}`);
  const header = [
    'No',
    'Nama Peserta',
    'No. Peserta',
    'Kelas',
    'Paket',
    'Benar',
    'Salah',
    'Kosong',
    'Ganda',
    'Nilai',
    'Status KKM',
    'Waktu Scan',
    ...qHeaders,
  ];

  const rows = [header.map(esc).join(',')];
  const kkm = Number(exam.kkm) || 75;

  results.forEach((r, idx) => {
    const answers = Array.from({ length: exam.questionCount }, (_, i) => {
      const d = r.details && r.details[i];
      return d ? d.selected || '-' : '-';
    });
    const status = r.score >= kkm ? 'Tuntas' : 'Belum Tuntas';
    const timeStr = new Date(r.scannedAt).toLocaleString('id-ID');
    rows.push(
      [
        idx + 1,
        r.studentName,
        r.participantNo,
        r.className || exam.className,
        r.packet,
        r.correct,
        r.wrong,
        r.blank,
        r.multiple,
        r.score,
        status,
        timeStr,
        ...answers,
      ]
        .map(esc)
        .join(',')
    );
  });

  // Baris kunci jawaban sebagai referensi di paling bawah
  rows.push('');
  rows.push(
    ['KUNCI', exam.title, '', exam.className, exam.packet, '', '', '', '', '', `KKM ${kkm}`, '', ...exam.answerKey.slice(0, exam.questionCount)]
      .map(esc)
      .join(',')
  );

  const bom = '\uFEFF';
  const blob = new Blob([bom + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const safeName = (exam.title || 'hasil_ljk').replace(/[^a-z0-9-_]+/gi, '_').toLowerCase();
  triggerDownload(blob, `nilai_${safeName}.csv`);
}

export function exportBackupJSON(state) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const dateStr = new Date().toISOString().slice(0, 10);
  triggerDownload(blob, `backup_ljk_${dateStr}.json`);
}

export function parseBackupJSON(rawText) {
  const data = JSON.parse(rawText);
  if (!data || !Array.isArray(data.exams) || data.exams.length === 0) {
    throw new Error('Format file backup tidak valid (daftar ujian tidak ditemukan).');
  }
  return {
    version: 1,
    activeExamId: data.activeExamId || data.exams[0].id,
    exams: data.exams,
    results: Array.isArray(data.results) ? data.results : [],
    settings: {
      scanMode: 'full',
      sensitivity: 0.5,
      autoSave: false,
      ...(data.settings || {}),
    },
  };
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
