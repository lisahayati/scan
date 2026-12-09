/**
 * Kontroler Utama Aplikasi PeriksaLJK
 * Menghubungkan Editor Kunci Jawaban, Mesin OMR (Kamera / Upload / Batch / Demo / Kalibrasi),
 * dan Rekap Nilai & Analisis Butir Soal (LocalStorage).
 */

import { OPTIONS, MAX_QUESTIONS, DEFAULT_CORNERS } from './template.js';
import {
  detectCornersAuto,
  processLJK,
  gradeAnswers,
  renderGradedOverlay,
  generateSimulatedLJK,
  loadImage,
} from './omr-engine.js';
import {
  loadState,
  saveState,
  getActiveExam,
  createExam,
  updateExam,
  deleteExam,
  addResult,
  deleteResult,
  clearExamResults,
  getExamResults,
  parseBulkAnswerKey,
  computeExamAnalytics,
  exportResultsToCSV,
  exportBackupJSON,
  parseBackupJSON,
} from './storage.js';

// ============================================================================
// State Aplikasi
// ============================================================================

let state = loadState();

const scanSession = {
  mode: state.settings.scanMode || 'full', // 'full' | 'jawaban'
  sensitivity: Number(state.settings.sensitivity) || 0.5,
  autoSave: Boolean(state.settings.autoSave),
  colorModeOverride: null, // null (auto) | true (blue) | false (bw)
  scanningForKey: false,

  sourceCanvas: null,
  corners: null, // [{x,y} x 4] normalized
  autoDetected: false,
  detectMessage: '',

  lastOmrResult: null,
  currentAnswers: null, // array mutable hasil bacaan (bisa dikoreksi manual)
  lastGraded: null,
  savedCurrent: false,

  // Kamera
  stream: null,
  facingMode: 'environment',

  // Batch upload
  batchFiles: [],
  batchIndex: -1,

  // Drag sudut
  draggingCornerIdx: -1,
  recomputeScheduled: false,
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const els = {
  // Header & tabs
  examSelect: $('exam-select'),
  btnEditExam: $('btn-edit-exam'),
  btnNewExam: $('btn-new-exam'),
  tablist: document.querySelector('[role="tablist"]'),
  tabs: [...document.querySelectorAll('[role="tab"]')],
  panels: [...document.querySelectorAll('[role="tabpanel"]')],
  badgeKeyCount: $('badge-key-count'),
  badgeResultCount: $('badge-result-count'),

  // Tab 1: Kunci Jawaban
  examTitleDisplay: $('exam-title-display'),
  examMetaDisplay: $('exam-meta-display'),
  keyProgressText: $('key-progress-text'),
  keyProgressBar: $('key-progress-bar'),
  quickQuestionCount: $('quick-question-count'),
  answerKeyGrid: $('answer-key-grid'),
  btnOpenBulkKey: $('btn-open-bulk-key'),
  btnScanAsKey: $('btn-scan-as-key'),
  btnClearKey: $('btn-clear-key'),
  btnGotoScan: $('btn-goto-scan'),

  // Tab 2: Scan & Periksa
  scanKeyBanner: $('scan-key-banner'),
  btnCancelScanKey: $('btn-cancel-scan-key'),
  segModeBtns: [...document.querySelectorAll('[data-scan-mode]')],
  btnStartCamera: $('btn-start-camera'),
  fileUpload: $('file-upload'),
  btnDemoLjk: $('btn-demo-ljk'),
  dropzone: $('dropzone'),
  chkAutoSave: $('chk-auto-save'),

  cameraPanel: $('camera-panel'),
  cameraVideo: $('camera-video'),
  cameraGuide: $('camera-guide'),
  cameraGuideLabel: $('camera-guide-label'),
  btnCapture: $('btn-capture'),
  btnSwitchCamera: $('btn-switch-camera'),
  btnStopCamera: $('btn-stop-camera'),
  cameraError: $('camera-error'),

  batchBar: $('batch-bar'),
  batchStatusText: $('batch-status-text'),
  batchFilename: $('batch-filename'),
  btnBatchPrev: $('btn-batch-prev'),
  btnBatchSaveNext: $('btn-batch-save-next'),
  btnBatchSaveAll: $('btn-batch-save-all'),

  scanResultArea: $('scan-result-area'),
  resScoreValue: $('res-score-value'),
  resKkmPill: $('res-kkm-pill'),
  resCorrect: $('res-correct'),
  resWrong: $('res-wrong'),
  resBlank: $('res-blank'),
  resMultiple: $('res-multiple'),
  detectStatusBadge: $('detect-status-badge'),

  inpStudentName: $('inp-student-name'),
  inpParticipantNo: $('inp-participant-no'),
  inpStudentClass: $('inp-student-class'),
  inpStudentPacket: $('inp-student-packet'),
  btnSaveResult: $('btn-save-result'),
  btnApplyAsKey: $('btn-apply-as-key'),
  btnRescanNew: $('btn-rescan-new'),

  rangeSensitivity: $('range-sensitivity'),
  valSensitivity: $('val-sensitivity'),
  overlayCanvas: $('overlay-canvas'),

  calibrationDetails: $('calibration-details'),
  btnAutoDetectAgain: $('btn-auto-detect-again'),
  btnResetCorners: $('btn-reset-corners'),
  selectColorMode: $('select-color-mode'),
  calibrationHint: $('calibration-hint'),
  cornerCanvas: $('corner-canvas'),
  scanDetailGrid: $('scan-detail-grid'),

  // Tab 3: Rekap Nilai
  statTotalStudents: $('stat-total-students'),
  statAvgScore: $('stat-avg-score'),
  statKkmLabel: $('stat-kkm-label'),
  statMinMax: $('stat-min-max'),
  statPassRate: $('stat-pass-rate'),
  statPassCount: $('stat-pass-count'),
  searchResults: $('search-results'),
  btnExportCsv: $('btn-export-csv'),
  btnPrintReport: $('btn-print-report'),
  btnBackupJson: $('btn-backup-json'),
  fileRestoreJson: $('file-restore-json'),
  btnClearResults: $('btn-clear-results'),
  emptyResultsState: $('empty-results-state'),
  btnEmptyGotoScan: $('btn-empty-goto-scan'),
  resultsTableContainer: $('results-table-container'),
  resultsTbody: $('results-tbody'),
  itemAnalysisCard: $('item-analysis-card'),
  itemAnalysisGrid: $('item-analysis-grid'),

  // Dialogs
  dialogExam: $('dialog-exam'),
  formExam: $('form-exam'),
  dialogExamTitle: $('dialog-exam-title'),
  examFormId: $('exam-form-id'),
  examFormTitle: $('exam-form-title'),
  examFormClass: $('exam-form-class'),
  examFormPacket: $('exam-form-packet'),
  examFormCount: $('exam-form-count'),
  examFormKkm: $('exam-form-kkm'),
  examFormScale100: $('exam-form-scale100'),
  customScoringFields: $('custom-scoring-fields'),
  examFormWCorrect: $('exam-form-w-correct'),
  examFormWWrong: $('exam-form-w-wrong'),
  examFormWBlank: $('exam-form-w-blank'),
  btnDeleteExam: $('btn-delete-exam'),

  dialogBulkKey: $('dialog-bulk-key'),
  formBulkKey: $('form-bulk-key'),
  bulkKeyTextarea: $('bulk-key-textarea'),
  bulkKeyPreview: $('bulk-key-preview'),

  dialogResultDetail: $('dialog-result-detail'),
  dialogDetailTitle: $('dialog-detail-title'),
  dialogDetailMeta: $('dialog-detail-meta'),
  dialogDetailStats: $('dialog-detail-stats'),
  dialogDetailGrid: $('dialog-detail-grid'),

  dialogConfirm: $('dialog-confirm'),
  dialogConfirmTitle: $('dialog-confirm-title'),
  dialogConfirmMessage: $('dialog-confirm-message'),
  dialogConfirmOk: $('dialog-confirm-ok'),

  toastContainer: $('toast-container'),
};

// ============================================================================
// Inisialisasi
// ============================================================================

function init() {
  setupDialogFallbacks();
  setupTabs();
  setupExamControls();
  setupKeyEditorControls();
  setupScanControls();
  setupCornerEditorEvents();
  setupResultsControls();

  // Sinkronkan kontrol dengan pengaturan tersimpan
  setScanMode(scanSession.mode, false);
  els.rangeSensitivity.value = String(Math.round(scanSession.sensitivity * 100));
  els.valSensitivity.textContent = `${els.rangeSensitivity.value}%`;
  els.chkAutoSave.checked = scanSession.autoSave;

  renderAll();
}

function renderAll() {
  renderExamSwitcher();
  renderKeyTab();
  renderResultsTab();
  // Jika sudah ada LJK yang sedang ditampilkan, hitung ulang skor terhadap ujian aktif
  if (scanSession.currentAnswers) {
    regradeAndRenderCurrent();
  }
}

// ============================================================================
// Dialog Helpers & Light-Dismiss Fallback (Modern Web Guidance: dialog)
// ============================================================================

function setupDialogFallbacks() {
  // Fallback light-dismiss hanya bila browser belum mendukung <dialog closedby>
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) {
          dialog.close('');
        }
        pressedOutside = false;
      });
    }
  }

  // Tombol tutup generik di dalam dialog
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dlg = btn.closest('dialog');
      if (dlg && dlg.open) dlg.close('');
    });
  });
}

function showConfirmDialog({ title, message, okLabel = 'Ya, Lanjutkan' }) {
  return new Promise((resolve) => {
    els.dialogConfirmTitle.textContent = title;
    els.dialogConfirmMessage.textContent = message;
    els.dialogConfirmOk.textContent = okLabel;

    const onClose = () => {
      const accepted = els.dialogConfirm.returnValue === 'confirm';
      els.dialogConfirm.returnValue = '';
      resolve(accepted);
    };

    els.dialogConfirm.addEventListener('close', onClose, { once: true });
    els.dialogConfirm.showModal();
  });
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

// ============================================================================
// Tab Navigation (Modern Web Guidance: tabs)
// ============================================================================

function setupTabs() {
  const activateTab = (targetTab, focusTab = false) => {
    const idx = els.tabs.indexOf(targetTab);
    if (idx < 0) return;

    els.tabs.forEach((tab, i) => {
      const selected = i === idx;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });

    els.panels.forEach((panel, i) => {
      if (i === idx) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', 'until-found');
      }
    });

    targetTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focusTab) targetTab.focus();

    // Matikan kamera jika pindah keluar dari tab Scan
    if (targetTab.id !== 'tab-scan' && scanSession.stream) {
      stopCamera();
    }
    if (targetTab.id === 'tab-results') {
      renderResultsTab();
    }
  };

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', () => activateTab(tab, false));
  });

  // Navigasi keyboard (ArrowLeft/Right, Home, End) — selection follows focus
  els.tablist.addEventListener('keydown', (e) => {
    const currentIdx = els.tabs.indexOf(document.activeElement);
    if (currentIdx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % els.tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + els.tabs.length) % els.tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = els.tabs.length - 1;

    if (nextIdx >= 0) {
      e.preventDefault();
      activateTab(els.tabs[nextIdx], true);
    }
  });

  // Sinkronkan tab saat find-in-page membuka panel dengan hidden="until-found"
  els.panels.forEach((panel, i) => {
    panel.addEventListener('beforematch', () => {
      activateTab(els.tabs[i], false);
    });
  });

  // Shortcut tombol antar tab
  els.btnGotoScan.addEventListener('click', () => activateTab($('tab-scan')));
  els.btnEmptyGotoScan.addEventListener('click', () => activateTab($('tab-scan')));

  // Simpan helper global di modul
  window.__activateTabById = (id) => activateTab($(id));
}

// ============================================================================
// Manajemen Ujian (Header & Modal Ujian)
// ============================================================================

function setupExamControls() {
  els.examSelect.addEventListener('change', () => {
    state.activeExamId = els.examSelect.value;
    saveState(state);
    renderAll();
    showToast(`Berpindah ke ujian: ${getActiveExam(state).title}`, 'info');
  });

  els.btnNewExam.addEventListener('click', () => openExamDialog(null));
  els.btnEditExam.addEventListener('click', () => openExamDialog(getActiveExam(state)));

  els.examFormScale100.addEventListener('change', () => {
    els.customScoringFields.hidden = els.examFormScale100.checked;
  });

  els.btnDeleteExam.addEventListener('click', async () => {
    const examId = els.examFormId.value;
    if (!examId || state.exams.length <= 1) return;
    const exam = state.exams.find((e) => e.id === examId);
    const ok = await showConfirmDialog({
      title: 'Hapus Ujian?',
      message: `Hapus "${exam?.title}" beserta seluruh hasil scan siswa di dalamnya? Tindakan ini tidak bisa dibatalkan.`,
      okLabel: 'Hapus Permanen',
    });
    if (ok) {
      deleteExam(state, examId);
      els.dialogExam.close('');
      renderAll();
      showToast('Ujian berhasil dihapus.', 'info');
    }
  });

  els.dialogExam.addEventListener('close', () => {
    const action = els.dialogExam.returnValue;
    els.dialogExam.returnValue = '';
    if (action !== 'save') return;

    const payload = {
      title: els.examFormTitle.value.trim() || 'Ujian Baru',
      className: els.examFormClass.value.trim(),
      packet: els.examFormPacket.value.trim(),
      questionCount: Math.max(1, Math.min(MAX_QUESTIONS, parseInt(els.examFormCount.value, 10) || 50)),
      kkm: Math.max(0, Math.min(100, Number(els.examFormKkm.value) || 75)),
      scoring: {
        useScale100: els.examFormScale100.checked,
        correct: Number(els.examFormWCorrect.value) || 0,
        wrong: Number(els.examFormWWrong.value) || 0,
        blank: Number(els.examFormWBlank.value) || 0,
      },
    };

    const existingId = els.examFormId.value;
    if (existingId) {
      updateExam(state, existingId, payload);
      showToast('Pengaturan ujian diperbarui.', 'success');
    } else {
      createExam(state, {
        ...payload,
        useScale100: payload.scoring.useScale100,
        correct: payload.scoring.correct,
        wrong: payload.scoring.wrong,
        blank: payload.scoring.blank,
      });
      showToast(`Ujian "${payload.title}" dibuat.`, 'success');
    }
    renderAll();
  });
}

function openExamDialog(exam) {
  if (exam) {
    els.dialogExamTitle.textContent = 'Pengaturan Ujian';
    els.examFormId.value = exam.id;
    els.examFormTitle.value = exam.title;
    els.examFormClass.value = exam.className || '';
    els.examFormPacket.value = exam.packet || '';
    els.examFormCount.value = exam.questionCount;
    els.examFormKkm.value = exam.kkm ?? 75;
    els.examFormScale100.checked = exam.scoring?.useScale100 !== false;
    els.examFormWCorrect.value = exam.scoring?.correct ?? 2;
    els.examFormWWrong.value = exam.scoring?.wrong ?? 0;
    els.examFormWBlank.value = exam.scoring?.blank ?? 0;
    els.btnDeleteExam.hidden = state.exams.length <= 1;
  } else {
    els.dialogExamTitle.textContent = 'Buat Ujian Baru';
    els.examFormId.value = '';
    els.examFormTitle.value = '';
    els.examFormClass.value = '';
    els.examFormPacket.value = '';
    els.examFormCount.value = 50;
    els.examFormKkm.value = 75;
    els.examFormScale100.checked = true;
    els.examFormWCorrect.value = 2;
    els.examFormWWrong.value = 0;
    els.examFormWBlank.value = 0;
    els.btnDeleteExam.hidden = true;
  }
  els.customScoringFields.hidden = els.examFormScale100.checked;
  els.dialogExam.showModal();
}

function renderExamSwitcher() {
  els.examSelect.innerHTML = '';
  for (const exam of state.exams) {
    const opt = document.createElement('option');
    opt.value = exam.id;
    opt.textContent = exam.className ? `${exam.title} (${exam.className})` : exam.title;
    opt.selected = exam.id === state.activeExamId;
    els.examSelect.appendChild(opt);
  }
}

// ============================================================================
// TAB 1: Editor Kunci Jawaban
// ============================================================================

function setupKeyEditorControls() {
  els.quickQuestionCount.addEventListener('change', () => {
    const count = Math.max(1, Math.min(MAX_QUESTIONS, parseInt(els.quickQuestionCount.value, 10) || 50));
    els.quickQuestionCount.value = count;
    const exam = getActiveExam(state);
    updateExam(state, exam.id, { questionCount: count });
    renderKeyTab();
    if (scanSession.sourceCanvas) runOmrPipeline();
  });

  // Event delegation klik bulatan A-E
  els.answerKeyGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.bubble-btn');
    if (!btn) return;
    const qIdx = parseInt(btn.dataset.q, 10);
    const opt = btn.dataset.opt;
    const exam = getActiveExam(state);

    // Klik opsi yang sama akan mengosongkannya, klik opsi lain akan memilihnya
    exam.answerKey[qIdx] = exam.answerKey[qIdx] === opt ? '' : opt;
    updateExam(state, exam.id, { answerKey: exam.answerKey });

    // Update tombol dalam baris ini saja agar sangat responsif
    const row = btn.closest('.key-row');
    row.querySelectorAll('.bubble-btn').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.opt === exam.answerKey[qIdx]));
    });
    updateKeyProgressUI(exam);
    if (scanSession.currentAnswers) regradeAndRenderCurrent();
  });

  // Modal Input Kilat Teks
  els.btnOpenBulkKey.addEventListener('click', () => {
    const exam = getActiveExam(state);
    const existing = exam.answerKey.slice(0, exam.questionCount).join('');
    els.bulkKeyTextarea.value = existing;
    updateBulkPreview();
    els.dialogBulkKey.showModal();
  });

  els.bulkKeyTextarea.addEventListener('input', updateBulkPreview);

  els.dialogBulkKey.addEventListener('close', () => {
    const action = els.dialogBulkKey.returnValue;
    els.dialogBulkKey.returnValue = '';
    if (action !== 'apply') return;

    const exam = getActiveExam(state);
    const parsed = parseBulkAnswerKey(els.bulkKeyTextarea.value, exam.questionCount);
    const filled = parsed.slice(0, exam.questionCount).filter(Boolean).length;
    if (filled === 0) {
      showToast('Tidak ada huruf A–E yang valid pada teks.', 'error');
      return;
    }
    updateExam(state, exam.id, { answerKey: parsed });
    renderKeyTab();
    if (scanSession.currentAnswers) regradeAndRenderCurrent();
    showToast(`${filled} kunci jawaban berhasil diterapkan!`, 'success');
  });

  // Scan Kunci dari LJK Master
  els.btnScanAsKey.addEventListener('click', () => {
    setScanningForKeyMode(true);
    window.__activateTabById('tab-scan');
    showToast('Scan lembar LJK kunci jawaban, lalu klik "Terapkan Sebagai Kunci Jawaban".', 'info');
  });

  // Kosongkan Kunci
  els.btnClearKey.addEventListener('click', async () => {
    const ok = await showConfirmDialog({
      title: 'Kosongkan Semua Kunci Jawaban?',
      message: 'Seluruh kunci jawaban pada ujian aktif akan dihapus dan harus diisi ulang.',
      okLabel: 'Kosongkan',
    });
    if (!ok) return;
    const exam = getActiveExam(state);
    updateExam(state, exam.id, { answerKey: Array(MAX_QUESTIONS).fill('') });
    renderKeyTab();
    if (scanSession.currentAnswers) regradeAndRenderCurrent();
    showToast('Kunci jawaban telah dikosongkan.', 'info');
  });
}

function updateBulkPreview() {
  const exam = getActiveExam(state);
  const parsed = parseBulkAnswerKey(els.bulkKeyTextarea.value, exam.questionCount);
  const filled = parsed.slice(0, exam.questionCount).filter(Boolean).length;
  els.bulkKeyPreview.textContent = `${filled} dari ${exam.questionCount} soal terdeteksi (A–E)`;
}

function renderKeyTab() {
  const exam = getActiveExam(state);
  els.examTitleDisplay.textContent = exam.title;
  const scoringDesc =
    exam.scoring?.useScale100 !== false
      ? 'Skala 0–100'
      : `Bobot +${exam.scoring.correct} / ${exam.scoring.wrong} / ${exam.scoring.blank}`;
  const classPart = exam.className ? `Kelas ${exam.className} • ` : '';
  const packetPart = exam.packet ? `Paket ${exam.packet} • ` : '';
  els.examMetaDisplay.textContent = `${classPart}${packetPart}${exam.questionCount} Soal • KKM ${exam.kkm} • ${scoringDesc}`;
  els.quickQuestionCount.value = exam.questionCount;

  updateKeyProgressUI(exam);

  // Bangun grid 5 kolom (1-10, 11-20, 21-30, 31-40, 41-50)
  const frag = document.createDocumentFragment();
  const numCols = Math.ceil(exam.questionCount / 10);

  for (let col = 0; col < numCols; col++) {
    const startQ = col * 10 + 1;
    const endQ = Math.min((col + 1) * 10, exam.questionCount);

    const colDiv = document.createElement('div');
    colDiv.className = 'key-column';

    const header = document.createElement('div');
    header.className = 'key-col-header';
    header.textContent = `Soal ${startQ} – ${endQ}`;
    colDiv.appendChild(header);

    for (let q = startQ; q <= endQ; q++) {
      const qIdx = q - 1;
      const currentVal = exam.answerKey[qIdx] || '';

      const row = document.createElement('div');
      row.className = 'key-row' + ((q - startQ) === 5 ? ' group-gap' : '');

      const num = document.createElement('span');
      num.className = 'key-num';
      num.textContent = `${q}.`;
      row.appendChild(num);

      const bubbles = document.createElement('div');
      bubbles.className = 'key-bubbles';
      bubbles.setAttribute('role', 'group');
      bubbles.setAttribute('aria-label', `Kunci jawaban soal nomor ${q}`);

      for (const opt of OPTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'bubble-btn';
        btn.dataset.q = String(qIdx);
        btn.dataset.opt = opt;
        btn.textContent = opt;
        btn.setAttribute('aria-pressed', String(currentVal === opt));
        bubbles.appendChild(btn);
      }

      row.appendChild(bubbles);
      colDiv.appendChild(row);
    }

    frag.appendChild(colDiv);
  }

  els.answerKeyGrid.innerHTML = '';
  els.answerKeyGrid.appendChild(frag);
}

function updateKeyProgressUI(exam) {
  const filled = exam.answerKey.slice(0, exam.questionCount).filter(Boolean).length;
  const pct = Math.round((filled / Math.max(1, exam.questionCount)) * 100);
  els.keyProgressText.textContent = `${filled} / ${exam.questionCount}`;
  els.keyProgressBar.style.width = `${pct}%`;
  els.badgeKeyCount.textContent = `${filled}/${exam.questionCount}`;
}

// ============================================================================
// TAB 2: Scanner, Kamera Live, Upload Single/Batch, Demo LJK
// ============================================================================

function setupScanControls() {
  // Mode Scan: Full LJK vs Kotak Jawaban
  els.segModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.scanMode;
      setScanMode(mode, true);
      if (scanSession.sourceCanvas) {
        autoDetectAndProcess();
      }
    });
  });

  els.chkAutoSave.addEventListener('change', () => {
    scanSession.autoSave = els.chkAutoSave.checked;
    state.settings.autoSave = scanSession.autoSave;
    saveState(state);
  });

  els.btnCancelScanKey.addEventListener('click', () => {
    setScanningForKeyMode(false);
  });

  // Kamera Live
  els.btnStartCamera.addEventListener('click', () => startCamera());
  els.btnStopCamera.addEventListener('click', () => stopCamera());
  els.btnSwitchCamera.addEventListener('click', () => {
    scanSession.facingMode = scanSession.facingMode === 'environment' ? 'user' : 'environment';
    startCamera();
  });
  els.btnCapture.addEventListener('click', () => captureFromCamera());

  // File Upload (Single & Batch)
  els.fileUpload.addEventListener('change', (e) => {
    const files = [...(e.target.files || [])].filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length) handleUploadedFiles(files);
  });

  // Drag & Drop Zone
  els.dropzone.addEventListener('click', () => els.fileUpload.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileUpload.click();
    }
  });
  els.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('dragover');
  });
  els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('dragover'));
  els.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) handleUploadedFiles(files);
  });

  // Demo LJK Instan (menggunakan ljk/ljk.png)
  els.btnDemoLjk.addEventListener('click', async () => {
    await runDemoSimulation();
  });

  // Batch Controls
  els.btnBatchPrev.addEventListener('click', () => {
    if (scanSession.batchIndex > 0) loadBatchFile(scanSession.batchIndex - 1);
  });
  els.btnBatchSaveNext.addEventListener('click', () => {
    if (!scanSession.savedCurrent) saveCurrentResultToStorage();
    if (scanSession.batchIndex + 1 < scanSession.batchFiles.length) {
      loadBatchFile(scanSession.batchIndex + 1);
    } else {
      clearBatchQueue();
      showToast('Semua lembar dalam antrean batch selesai diperiksa!', 'success');
    }
  });
  els.btnBatchSaveAll.addEventListener('click', () => processAndSaveEntireBatch());

  // Sensitivitas & Kalibrasi
  els.rangeSensitivity.addEventListener('input', () => {
    const val = parseInt(els.rangeSensitivity.value, 10);
    els.valSensitivity.textContent = `${val}%`;
    scanSession.sensitivity = val / 100;
    state.settings.sensitivity = scanSession.sensitivity;
    saveState(state);
    if (scanSession.sourceCanvas) runOmrPipeline();
  });

  els.selectColorMode.addEventListener('change', () => {
    const v = els.selectColorMode.value;
    scanSession.colorModeOverride = v === 'blue' ? true : v === 'bw' ? false : null;
    if (scanSession.sourceCanvas) runOmrPipeline();
  });

  els.btnAutoDetectAgain.addEventListener('click', () => {
    if (scanSession.sourceCanvas) autoDetectAndProcess();
  });

  els.btnResetCorners.addEventListener('click', () => {
    if (!scanSession.sourceCanvas) return;
    scanSession.corners = DEFAULT_CORNERS[scanSession.mode].map((p) => ({ ...p }));
    drawCornerEditor();
    runOmrPipeline();
  });

  // Simpan Hasil / Terapkan Sebagai Kunci / Scan Lagi
  els.btnSaveResult.addEventListener('click', () => {
    saveCurrentResultToStorage();
  });

  els.btnApplyAsKey.addEventListener('click', () => {
    if (!scanSession.currentAnswers) return;
    const exam = getActiveExam(state);
    const newKey = Array(MAX_QUESTIONS).fill('');
    let appliedCount = 0;
    scanSession.currentAnswers.forEach((ans, idx) => {
      if (idx < exam.questionCount && ans.readStatus === 'single' && OPTIONS.includes(ans.selected)) {
        newKey[idx] = ans.selected;
        appliedCount++;
      }
    });
    updateExam(state, exam.id, { answerKey: newKey });
    setScanningForKeyMode(false);
    renderKeyTab();
    window.__activateTabById('tab-key');
    showToast(`${appliedCount} kunci jawaban berhasil dibaca dari LJK!`, 'success');
  });

  els.btnRescanNew.addEventListener('click', () => {
    scanSession.sourceCanvas = null;
    scanSession.currentAnswers = null;
    scanSession.lastGraded = null;
    scanSession.savedCurrent = false;
    els.scanResultArea.hidden = true;
    clearBatchQueue();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Koreksi manual per nomor soal pada grid detail
  els.scanDetailGrid.addEventListener('click', (e) => {
    const item = e.target.closest('.detail-item');
    if (!item || !scanSession.currentAnswers) return;
    const idx = parseInt(item.dataset.idx, 10);
    if (Number.isNaN(idx) || !scanSession.currentAnswers[idx]) return;

    const cycle = ['', 'A', 'B', 'C', 'D', 'E'];
    const cur = scanSession.currentAnswers[idx].selected;
    const nextIdx = (cycle.indexOf(cur) + 1) % cycle.length;
    const nextVal = cycle[nextIdx];

    scanSession.currentAnswers[idx] = {
      ...scanSession.currentAnswers[idx],
      selected: nextVal,
      readStatus: nextVal ? 'single' : 'blank',
    };
    scanSession.savedCurrent = false;
    els.btnSaveResult.disabled = false;
    els.btnSaveResult.textContent = 'Simpan ke Rekap Nilai';
    regradeAndRenderCurrent();
  });
}

function setScanMode(mode, persist = true) {
  scanSession.mode = mode === 'jawaban' ? 'jawaban' : 'full';
  if (persist) {
    state.settings.scanMode = scanSession.mode;
    saveState(state);
  }
  els.segModeBtns.forEach((b) => {
    const active = b.dataset.scanMode === scanSession.mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });

  // Perbarui overlay bingkai kamera
  els.cameraGuide.className = `camera-guide mode-${scanSession.mode}`;
  els.cameraGuideLabel.textContent =
    scanSession.mode === 'full'
      ? 'Paskan 4 sudut kotak biru LJK di dalam bingkai'
      : 'Paskan 4 sudut kotak JAWABAN (soal 1–50) di dalam bingkai';
}

function setScanningForKeyMode(active) {
  scanSession.scanningForKey = active;
  els.scanKeyBanner.hidden = !active;
  els.btnApplyAsKey.hidden = !active;
  els.btnSaveResult.hidden = active;
}

async function startCamera() {
  stopCamera();
  els.cameraError.hidden = true;
  els.cameraPanel.hidden = false;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.cameraError.textContent = 'Browser ini tidak mendukung akses kamera langsung (atau butuh koneksi HTTPS). Silakan gunakan tombol Upload Foto / Scan.';
    els.cameraError.hidden = false;
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: scanSession.facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1440 },
      },
      audio: false,
    });
    scanSession.stream = stream;
    els.cameraVideo.srcObject = stream;
    await els.cameraVideo.play();
  } catch (err) {
    console.warn('Kamera gagal dibuka:', err);
    els.cameraError.textContent =
      'Tidak dapat mengakses kamera. Pastikan izin kamera diaktifkan (HTTPS / localhost), atau gunakan tombol Upload Foto.';
    els.cameraError.hidden = false;
  }
}

function stopCamera() {
  if (scanSession.stream) {
    scanSession.stream.getTracks().forEach((t) => t.stop());
    scanSession.stream = null;
  }
  els.cameraVideo.srcObject = null;
  els.cameraPanel.hidden = true;
}

function captureFromCamera() {
  const video = els.cameraVideo;
  if (!video.videoWidth || !video.videoHeight) return;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  let sx = 0, sy = 0, sw = vw, sh = vh;

  // Pada mode 'jawaban', potong tepat di sekitar bingkai panduan (guide-box) + margin 14%
  // agar bagian atas LJK / meja tidak mengganggu deteksi bingkai kotak jawaban 1-50.
  if (scanSession.mode === 'jawaban') {
    const guideBox = els.cameraGuide.querySelector('.guide-box');
    const vRect = video.getBoundingClientRect();
    const gRect = guideBox?.getBoundingClientRect();
    if (gRect && vRect.width > 0 && vRect.height > 0) {
      // Hitung pemetaan object-fit: cover dari elemen <video> ke resolusi frame asli
      const elemAspect = vRect.width / vRect.height;
      const vidAspect = vw / vh;
      let renderW, renderH, offsetX, offsetY;
      if (vidAspect > elemAspect) {
        renderH = vRect.height;
        renderW = renderH * vidAspect;
        offsetX = (renderW - vRect.width) / 2;
        offsetY = 0;
      } else {
        renderW = vRect.width;
        renderH = renderW / vidAspect;
        offsetX = 0;
        offsetY = (renderH - vRect.height) / 2;
      }

      const relX0 = (gRect.left - vRect.left + offsetX) / renderW;
      const relY0 = (gRect.top - vRect.top + offsetY) / renderH;
      const relX1 = (gRect.right - vRect.left + offsetX) / renderW;
      const relY1 = (gRect.bottom - vRect.top + offsetY) / renderH;

      const padX = (relX1 - relX0) * 0.10;
      const padY = (relY1 - relY0) * 0.22;
      const cx0 = Math.max(0, relX0 - padX);
      const cy0 = Math.max(0, relY0 - padY);
      const cx1 = Math.min(1, relX1 + padX);
      const cy1 = Math.min(1, relY1 + padY);

      sx = Math.round(cx0 * vw);
      sy = Math.round(cy0 * vh);
      sw = Math.max(200, Math.round((cx1 - cx0) * vw));
      sh = Math.max(80, Math.round((cy1 - cy0) * vh));
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);

  stopCamera();
  clearBatchQueue();
  loadSourceCanvas(canvas, 'Hasil Kamera');
}

async function handleUploadedFiles(files) {
  stopCamera();
  if (files.length === 1) {
    clearBatchQueue();
    await loadFileIntoScanner(files[0]);
  } else {
    scanSession.batchFiles = files;
    scanSession.batchIndex = 0;
    els.batchBar.hidden = false;
    await loadBatchFile(0);
    showToast(`${files.length} file dimuat ke antrean batch.`, 'info');
  }
}

async function loadBatchFile(index) {
  scanSession.batchIndex = index;
  const file = scanSession.batchFiles[index];
  els.batchStatusText.textContent = `Antrean Batch: ${index + 1} / ${scanSession.batchFiles.length}`;
  els.batchFilename.textContent = file.name;
  els.btnBatchPrev.disabled = index === 0;
  els.btnBatchSaveNext.textContent =
    index + 1 < scanSession.batchFiles.length ? 'Simpan & Lanjut →' : 'Simpan & Selesai';
  await loadFileIntoScanner(file);
}

function clearBatchQueue() {
  scanSession.batchFiles = [];
  scanSession.batchIndex = -1;
  els.batchBar.hidden = true;
}

async function processAndSaveEntireBatch() {
  if (!scanSession.batchFiles.length) return;
  const exam = getActiveExam(state);
  let savedCount = 0;

  for (let i = scanSession.batchIndex; i < scanSession.batchFiles.length; i++) {
    const file = scanSession.batchFiles[i];
    try {
      const canvas = await fileToCanvas(file);
      const det = detectCornersAuto(canvas, scanSession.mode);
      const omr = processLJK(canvas, {
        mode: scanSession.mode,
        cornersNorm: det.corners,
        questionCount: exam.questionCount,
        sensitivity: scanSession.sensitivity,
        isBlueFormOverride: scanSession.colorModeOverride,
      });
      const graded = gradeAnswers(omr.answers, exam.answerKey, exam.scoring);
      const fallbackName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      addResult(state, {
        examId: exam.id,
        studentName: omr.identity.name || fallbackName,
        participantNo: omr.identity.participantNo || '',
        className: exam.className || '',
        packet: omr.identity.packet || exam.packet || '',
        ...graded,
      });
      savedCount++;
    } catch (err) {
      console.error('Gagal memproses file batch:', file.name, err);
    }
  }

  clearBatchQueue();
  renderResultsTab();
  showToast(`${savedCount} lembar LJK berhasil diperiksa & disimpan ke Rekap Nilai!`, 'success');
  window.__activateTabById('tab-results');
}

async function loadFileIntoScanner(file) {
  try {
    const canvas = await fileToCanvas(file);
    loadSourceCanvas(canvas, file.name);
  } catch (err) {
    showToast('Gagal membaca file gambar. Pastikan format JPG/PNG valid.', 'error');
  }
}

async function fileToCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    // Batasi dimensi maksimum agar tetap sangat cepat di perangkat mobile (maks 1800px sisi panjang)
    const maxSide = 1800;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function runDemoSimulation() {
  stopCamera();
  clearBatchQueue();
  const exam = getActiveExam(state);
  const demoStudents = [
    { name: 'ANDI PRATAMA', participantNo: '120450187', packet: '01' },
    { name: 'SITI RAHMAWATI', participantNo: '120450214', packet: '01' },
    { name: 'BUDI SANTOSO', participantNo: '120450309', packet: '02' },
    { name: 'DEWI LESTARI', participantNo: '120450412', packet: '01' },
  ];
  const sample = demoStudents[Math.floor(Math.random() * demoStudents.length)];

  try {
    els.btnDemoLjk.disabled = true;
    const simCanvas = await generateSimulatedLJK('ljk/ljk.png', {
      name: sample.name,
      participantNo: sample.participantNo,
      packet: sample.packet,
      answerKey: exam.answerKey,
      questionCount: exam.questionCount,
    });
    setScanMode('full', false);
    loadSourceCanvas(simCanvas, `Demo_${sample.name}.png`);
    showToast(`Simulasi LJK "${sample.name}" selesai di-scan!`, 'success');
  } catch (err) {
    console.error(err);
    showToast('File contoh ljk/ljk.png tidak ditemukan di server lokal.', 'error');
  } finally {
    els.btnDemoLjk.disabled = false;
  }
}

function loadSourceCanvas(canvas, sourceLabel = '') {
  scanSession.sourceCanvas = canvas;
  scanSession.sourceLabel = sourceLabel;
  scanSession.savedCurrent = false;
  els.scanResultArea.hidden = false;
  autoDetectAndProcess();
  els.scanResultArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function autoDetectAndProcess() {
  const det = detectCornersAuto(scanSession.sourceCanvas, scanSession.mode);
  scanSession.corners = det.corners;
  scanSession.autoDetected = det.autoDetected;
  scanSession.manualCorners = false;
  scanSession.detectMessage = det.message;

  els.detectStatusBadge.textContent = det.autoDetected ? 'Sudut Terdeteksi Otomatis' : 'Perlu Cek 4 Sudut';
  els.detectStatusBadge.className = `pill ${det.autoDetected ? 'pill-success' : 'pill-warning'}`;

  // Jika auto-deteksi ragu-ragu, buka panel kalibrasi 4 sudut secara otomatis
  els.calibrationDetails.open = !det.autoDetected;

  const cStr = det.corners
    .map((p, i) => `${['TL', 'TR', 'BR', 'BL'][i]}(${(p.x * 100).toFixed(1)}%,${(p.y * 100).toFixed(1)}%)`)
    .join(' · ');
  els.calibrationHint.innerHTML = `Seret pin <strong>TL</strong>, <strong>TR</strong>, <strong>BR</strong>, <strong>BL</strong> untuk koreksi real-time. <span class="muted-text">[${cStr}]</span>`;

  drawCornerEditor();
  runOmrPipeline(true);
}

function runOmrPipeline(populateIdentity = false) {
  if (!scanSession.sourceCanvas || !scanSession.corners) return;
  const exam = getActiveExam(state);

  const omr = processLJK(scanSession.sourceCanvas, {
    mode: scanSession.mode,
    cornersNorm: scanSession.corners,
    questionCount: exam.questionCount,
    sensitivity: scanSession.sensitivity,
    isBlueFormOverride: scanSession.colorModeOverride,
    enableAutoSnap: !scanSession.manualCorners,
  });

  scanSession.lastOmrResult = omr;
  scanSession.currentAnswers = omr.answers.map((a) => ({ ...a }));
  scanSession.savedCurrent = false;

  if (populateIdentity) {
    const fallbackName =
      scanSession.sourceLabel && !scanSession.sourceLabel.startsWith('Hasil Kamera')
        ? scanSession.sourceLabel.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
        : '';
    els.inpStudentName.value = omr.identity.name || fallbackName;
    els.inpParticipantNo.value = omr.identity.participantNo || '';
    els.inpStudentClass.value = exam.className || '';
    els.inpStudentPacket.value = omr.identity.packet || exam.packet || '';
  }

  regradeAndRenderCurrent();

  // Auto-simpan bila diaktifkan dan bukan sedang scan kunci
  if (populateIdentity && scanSession.autoSave && !scanSession.scanningForKey && scanSession.autoDetected) {
    saveCurrentResultToStorage(true);
  }
}

function regradeAndRenderCurrent() {
  if (!scanSession.currentAnswers || !scanSession.lastOmrResult) return;
  const exam = getActiveExam(state);
  const graded = gradeAnswers(scanSession.currentAnswers, exam.answerKey, exam.scoring);
  scanSession.lastGraded = graded;

  // Skor & breakdown
  els.resScoreValue.textContent = formatScore(graded.score);
  els.resCorrect.textContent = graded.correct;
  els.resWrong.textContent = graded.wrong;
  els.resBlank.textContent = graded.blank;
  els.resMultiple.textContent = graded.multiple;

  const kkm = Number(exam.kkm) || 75;
  if (scanSession.scanningForKey) {
    els.resKkmPill.textContent = 'Mode Kunci';
    els.resKkmPill.className = 'pill pill-info';
  } else if (graded.keyedCount === 0) {
    els.resKkmPill.textContent = 'Kunci Belum Diisi';
    els.resKkmPill.className = 'pill pill-warning';
  } else if (graded.score >= kkm) {
    els.resKkmPill.textContent = `Tuntas (≥ ${kkm})`;
    els.resKkmPill.className = 'pill pill-success';
  } else {
    els.resKkmPill.textContent = `Belum Tuntas (< ${kkm})`;
    els.resKkmPill.className = 'pill pill-danger';
  }

  // Tombol simpan
  els.btnSaveResult.disabled = scanSession.savedCurrent;
  els.btnSaveResult.textContent = scanSession.savedCurrent ? '✓ Sudah Tersimpan' : 'Simpan ke Rekap Nilai';

  // Gambar overlay hasil pemeriksaan kotak jawaban
  const overlay = renderGradedOverlay(
    scanSession.lastOmrResult.jawabanCanvas,
    scanSession.lastOmrResult.jawabanLayout,
    graded.details
  );
  els.overlayCanvas.width = overlay.width;
  els.overlayCanvas.height = overlay.height;
  els.overlayCanvas.getContext('2d').drawImage(overlay, 0, 0);

  // Render grid detail interaktif (klik untuk koreksi manual)
  renderDetailGrid(els.scanDetailGrid, graded.details, false);
}

function renderDetailGrid(container, details, readonly = false) {
  const frag = document.createDocumentFragment();
  details.forEach((d, idx) => {
    const tag = readonly ? 'div' : 'button';
    const el = document.createElement(tag);
    if (!readonly) el.type = 'button';
    el.className = `detail-item grade-${d.grade}${readonly ? ' readonly' : ''}`;
    el.dataset.idx = String(idx);
    if (!readonly) {
      el.title = `Klik untuk koreksi manual soal nomor ${d.number}`;
    }

    const icon =
      d.grade === 'correct'
        ? '✓'
        : d.grade === 'wrong'
        ? '✗'
        : d.grade === 'multiple'
        ? '!'
        : '—';

    el.innerHTML = `
      <div class="detail-item-top">
        <span>No. ${d.number}</span>
        <span>${icon}</span>
      </div>
      <div class="detail-item-val">
        <span class="detail-selected">${escapeHtml(d.selected || 'Kosong')}</span>
        <span class="detail-key">Kunci: <strong>${escapeHtml(d.key || '-')}</strong></span>
      </div>
    `;
    frag.appendChild(el);
  });
  container.innerHTML = '';
  container.appendChild(frag);
}

function saveCurrentResultToStorage(silent = false) {
  if (!scanSession.lastGraded) return;
  const exam = getActiveExam(state);
  const existingCount = getExamResults(state, exam.id).length;
  const studentName = els.inpStudentName.value.trim() || `Peserta #${existingCount + 1}`;

  addResult(state, {
    examId: exam.id,
    studentName,
    participantNo: els.inpParticipantNo.value.trim(),
    className: els.inpStudentClass.value.trim() || exam.className || '',
    packet: els.inpStudentPacket.value.trim() || exam.packet || '',
    ...scanSession.lastGraded,
  });

  scanSession.savedCurrent = true;
  els.btnSaveResult.disabled = true;
  els.btnSaveResult.textContent = '✓ Sudah Tersimpan';
  renderResultsTab();

  showToast(
    silent
      ? `Tersimpan otomatis: ${studentName} (Nilai ${formatScore(scanSession.lastGraded.score)})`
      : `Hasil "${studentName}" tersimpan ke Rekap Nilai!`,
    'success'
  );
}

// ============================================================================
// Editor 4 Sudut Interaktif (Mouse & Touch Pointer Events)
// ============================================================================

function setupCornerEditorEvents() {
  const canvas = els.cornerCanvas;

  const getPointerNorm = (e) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0.005, Math.min(0.995, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0.005, Math.min(0.995, (e.clientY - rect.top) / rect.height)),
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!scanSession.corners) return;
    const p = getPointerNorm(e);
    let bestIdx = -1;
    let bestDist = 0.085; // radius sentuh besar agar nyaman di layar HP
    scanSession.corners.forEach((c, idx) => {
      const d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    if (bestIdx >= 0) {
      scanSession.draggingCornerIdx = bestIdx;
      canvas.setPointerCapture(e.pointerId);
      drawCornerEditor();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (scanSession.draggingCornerIdx < 0 || !scanSession.corners) return;
    const p = getPointerNorm(e);
    scanSession.corners[scanSession.draggingCornerIdx] = p;
    scanSession.manualCorners = true;
    drawCornerEditor();

    if (!scanSession.recomputeScheduled) {
      scanSession.recomputeScheduled = true;
      requestAnimationFrame(() => {
        scanSession.recomputeScheduled = false;
        runOmrPipeline(false);
      });
    }
  });

  const endDrag = () => {
    if (scanSession.draggingCornerIdx >= 0) {
      scanSession.draggingCornerIdx = -1;
      drawCornerEditor();
      runOmrPipeline(false);
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
}

function drawCornerEditor() {
  if (!scanSession.sourceCanvas || !scanSession.corners) return;
  const src = scanSession.sourceCanvas;
  const canvas = els.cornerCanvas;

  // Ukuran pratinjau proporsional
  const maxW = 760;
  const scale = Math.min(1, maxW / src.width);
  canvas.width = Math.round(src.width * scale);
  canvas.height = Math.round(src.height * scale);

  const ctx = canvas.getContext('2d');
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);

  const pts = scanSession.corners.map((p) => ({
    x: p.x * canvas.width,
    y: p.y * canvas.height,
  }));

  // Poligon pembatas area LJK
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(14, 165, 233, 0.12)';
  ctx.fill();
  ctx.strokeStyle = '#0284c7';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Handle 4 sudut
  const labels = ['TL', 'TR', 'BR', 'BL'];
  pts.forEach((pt, idx) => {
    const active = idx === scanSession.draggingCornerIdx;
    const r = active ? 16 : 13;

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#f59e0b' : '#0f569c';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labels[idx], pt.x, pt.y);
  });
  ctx.restore();
}

// ============================================================================
// TAB 3: Rekap Nilai, Analisis Butir Soal, Export CSV / JSON
// ============================================================================

function setupResultsControls() {
  els.searchResults.addEventListener('input', () => renderResultsTableOnly());

  els.btnExportCsv.addEventListener('click', () => {
    const exam = getActiveExam(state);
    const results = getExamResults(state, exam.id);
    if (!results.length) {
      showToast('Belum ada data nilai untuk diexport.', 'error');
      return;
    }
    exportResultsToCSV(exam, results);
    showToast('File CSV (Excel) berhasil diunduh!', 'success');
  });

  els.btnPrintReport.addEventListener('click', () => window.print());

  els.btnBackupJson.addEventListener('click', () => {
    exportBackupJSON(state);
    showToast('Backup data JSON berhasil diunduh.', 'success');
  });

  els.fileRestoreJson.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const restored = parseBackupJSON(text);
      const ok = await showConfirmDialog({
        title: 'Restore Backup Data?',
        message: `File backup berisi ${restored.exams.length} ujian dan ${restored.results.length} hasil siswa. Data saat ini di browser akan digantikan.`,
        okLabel: 'Restore Sekarang',
      });
      if (!ok) return;
      state = restored;
      saveState(state);
      renderAll();
      showToast('Data backup berhasil dipulihkan!', 'success');
    } catch (err) {
      showToast(err.message || 'Gagal membaca file backup JSON.', 'error');
    }
  });

  els.btnClearResults.addEventListener('click', async () => {
    const exam = getActiveExam(state);
    const count = getExamResults(state, exam.id).length;
    if (!count) return;
    const ok = await showConfirmDialog({
      title: 'Hapus Semua Hasil Ujian Ini?',
      message: `Hapus ${count} data hasil scan siswa pada ujian "${exam.title}"?`,
      okLabel: 'Hapus Semua',
    });
    if (!ok) return;
    clearExamResults(state, exam.id);
    renderResultsTab();
    showToast('Seluruh hasil ujian ini telah dihapus.', 'info');
  });

  // Event delegation tombol Detail / Hapus pada tabel
  els.resultsTbody.addEventListener('click', async (e) => {
    const btnDetail = e.target.closest('[data-view-result]');
    if (btnDetail) {
      const rec = state.results.find((r) => r.id === btnDetail.dataset.viewResult);
      if (rec) openResultDetailModal(rec);
      return;
    }
    const btnDel = e.target.closest('[data-delete-result]');
    if (btnDel) {
      const rec = state.results.find((r) => r.id === btnDel.dataset.deleteResult);
      if (!rec) return;
      const ok = await showConfirmDialog({
        title: 'Hapus Hasil Siswa?',
        message: `Hapus hasil pemeriksaan milik "${rec.studentName}"?`,
        okLabel: 'Hapus',
      });
      if (ok) {
        deleteResult(state, rec.id);
        renderResultsTab();
        showToast('Data siswa dihapus.', 'info');
      }
    }
  });
}

function renderResultsTab() {
  const exam = getActiveExam(state);
  const results = getExamResults(state, exam.id);
  els.badgeResultCount.textContent = String(results.length);

  const analytics = computeExamAnalytics(exam, results);
  els.statTotalStudents.textContent = String(analytics.count);
  els.statAvgScore.textContent = formatScore(analytics.avgScore);
  els.statKkmLabel.textContent = `KKM: ${exam.kkm ?? 75}`;
  els.statMinMax.textContent = analytics.count
    ? `${formatScore(analytics.maxScore)} / ${formatScore(analytics.minScore)}`
    : '0 / 0';
  els.statPassRate.textContent = `${analytics.passRate}%`;
  els.statPassCount.textContent = `${analytics.passCount} dari ${analytics.count} siswa tuntas`;

  const hasData = results.length > 0;
  els.emptyResultsState.hidden = hasData;
  els.resultsTableContainer.hidden = !hasData;
  els.itemAnalysisCard.hidden = !hasData;

  renderResultsTableOnly();

  if (hasData) {
    renderItemAnalysis(analytics.itemAnalysis);
  }
}

function renderResultsTableOnly() {
  const exam = getActiveExam(state);
  const kkm = Number(exam.kkm) || 75;
  const query = els.searchResults.value.trim().toLowerCase();
  const results = getExamResults(state, exam.id).filter((r) => {
    if (!query) return true;
    return (
      (r.studentName || '').toLowerCase().includes(query) ||
      (r.participantNo || '').toLowerCase().includes(query) ||
      (r.className || '').toLowerCase().includes(query)
    );
  });

  const frag = document.createDocumentFragment();
  for (const r of results) {
    const pass = Number(r.score) >= kkm;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <th scope="row">${escapeHtml(r.studentName)}</th>
      <td>${escapeHtml(r.participantNo || '—')}</td>
      <td>${escapeHtml(r.className || exam.className || '—')}</td>
      <td><strong>${r.correct}</strong></td>
      <td>${r.wrong}</td>
      <td>${r.blank}</td>
      <td><strong>${formatScore(r.score)}</strong></td>
      <td><span class="pill ${pass ? 'pill-success' : 'pill-danger'}">${pass ? 'Tuntas' : 'Belum'}</span></td>
      <td class="no-print">
        <div class="table-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-view-result="${r.id}">Detail</button>
          <button type="button" class="btn btn-sm btn-outline-danger" data-delete-result="${r.id}">Hapus</button>
        </div>
      </td>
    `;
    frag.appendChild(tr);
  }
  els.resultsTbody.innerHTML = '';
  els.resultsTbody.appendChild(frag);
}

function renderItemAnalysis(items) {
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const barClass = it.correctRate >= 70 ? 'bar-high' : it.correctRate >= 40 ? 'bar-mid' : 'bar-low';
    const cell = document.createElement('div');
    cell.className = 'analysis-cell';
    cell.innerHTML = `
      <div class="analysis-cell-top">
        <span>No. ${it.number} (${escapeHtml(it.key)})</span>
        <span>${it.correctRate}%</span>
      </div>
      <div class="analysis-bar-track" aria-hidden="true">
        <div class="analysis-bar-fill ${barClass}" style="width: ${it.correctRate}%"></div>
      </div>
    `;
    frag.appendChild(cell);
  }
  els.itemAnalysisGrid.innerHTML = '';
  els.itemAnalysisGrid.appendChild(frag);
}

function openResultDetailModal(rec) {
  els.dialogDetailTitle.textContent = rec.studentName;
  const timeStr = new Date(rec.scannedAt).toLocaleString('id-ID');
  els.dialogDetailMeta.textContent = `No. Peserta: ${rec.participantNo || '—'} • Kelas: ${rec.className || '—'} • Nilai: ${formatScore(rec.score)} • ${timeStr}`;

  els.dialogDetailStats.innerHTML = `
    <div class="stat-mini stat-correct"><span>Benar</span><strong>${rec.correct}</strong></div>
    <div class="stat-mini stat-wrong"><span>Salah</span><strong>${rec.wrong}</strong></div>
    <div class="stat-mini stat-blank"><span>Kosong</span><strong>${rec.blank}</strong></div>
    <div class="stat-mini stat-multi"><span>Ganda</span><strong>${rec.multiple || 0}</strong></div>
  `;

  renderDetailGrid(els.dialogDetailGrid, rec.details || [], true);
  els.dialogResultDetail.showModal();
}

// ============================================================================
// Utilities
// ============================================================================

function formatScore(num) {
  const n = Number(num) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Jalankan aplikasi
init();
