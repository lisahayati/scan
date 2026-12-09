/**
 * Kontroler Utama Aplikasi PeriksaLJK
 *
 * Arsitektur Dual-Resolution OpenCV.js (WASM Web Worker):
 * - Stream 1 (Low-Res ~460px): Live realtime tracking di kamera HP (~10-15 FPS)
 *   dengan poligon overlay 4 sudut + stability lock + auto-capture tanpa upload!
 * - Stream 2 (High-Res penuh): Pemrosesan presisi di OpenCV.js WASM Worker
 *   (cv.warpPerspective 1464x434, Flat-Field Illumination Normalization, Auto-Snap 25x10).
 * - Semua data ujian, kunci jawaban, dan rekap nilai tersimpan di LocalStorage (tanpa backend).
 */

import { OPTIONS, MAX_QUESTIONS, DEFAULT_CORNERS } from './template.js';
import {
  gradeAnswers,
  renderGradedOverlay,
  generateSimulatedLJK,
  loadImage,
} from './omr-engine.js';
import { cvClient } from './cv-client.js';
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
  mode: state.settings.scanMode || 'jawaban', // 'jawaban' | 'full'
  sensitivity: Number(state.settings.sensitivity) || 0.5,
  autoSave: Boolean(state.settings.autoSave),
  realtimeAutoScan: state.settings.realtimeAutoScan !== false,
  colorModeOverride: null, // null (auto) | true (blue) | false (bw)
  scanningForKey: false,

  sourceCanvas: null,
  sourceLabel: '',
  corners: null,
  autoDetected: false,
  manualCorners: false,
  detectMessage: '',

  lastOmrResult: null,
  currentAnswers: null,
  lastGraded: null,
  savedCurrent: false,
  processToken: 0,

  // Kamera & Realtime Dual-Resolution Tracking
  stream: null,
  videoTrack: null,
  torchOn: false,
  facingMode: 'environment',
  rtActive: false,
  rtPausedForResult: false,
  rtProcessingHighRes: false,
  rtRafId: 0,
  rtLastTrackTime: 0,
  rtPrevCorners: null,
  rtStableCount: 0,
  rtLastDetectedCorners: null,
  rtLowResCanvas: document.createElement('canvas'),

  // Batch upload
  batchFiles: [],
  batchIndex: -1,

  // Drag sudut manual
  draggingCornerIdx: -1,
  recomputeScheduled: false,
};

// ============================================================================
// DOM References
// ============================================================================

const $ = (id) => document.getElementById(id);

const els = {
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
  cvEngineBadge: $('cv-engine-badge'),
  scanKeyBanner: $('scan-key-banner'),
  btnCancelScanKey: $('btn-cancel-scan-key'),
  segModeBtns: [...document.querySelectorAll('[data-scan-mode]')],
  btnStartCamera: $('btn-start-camera'),
  fileUpload: $('file-upload'),
  btnDemoLjk: $('btn-demo-ljk'),
  dropzone: $('dropzone'),
  chkAutoSave: $('chk-auto-save'),

  // Kamera Realtime
  cameraPanel: $('camera-panel'),
  cameraStage: $('camera-stage'),
  cameraVideo: $('camera-video'),
  cameraOverlay: $('camera-overlay'),
  cameraGuide: $('camera-guide'),
  cameraGuideLabel: $('camera-guide-label'),
  rtStatusDot: $('rt-status-dot'),
  rtStatusText: $('rt-status-text'),
  chkRealtimeAuto: $('chk-realtime-auto'),
  rtLockBar: $('rt-lock-bar'),
  rtLiveHud: $('rt-live-hud'),
  rtHudVal: $('rt-hud-val'),
  rtHudCorrect: $('rt-hud-correct'),
  rtHudWrong: $('rt-hud-wrong'),
  rtHudBlank: $('rt-hud-blank'),
  btnRtSaveNext: $('btn-rt-save-next'),
  btnRtResume: $('btn-rt-resume'),
  btnRtInspect: $('btn-rt-inspect'),
  btnCapture: $('btn-capture'),
  btnToggleTorch: $('btn-toggle-torch'),
  btnSwitchCamera: $('btn-switch-camera'),
  btnStopCamera: $('btn-stop-camera'),
  cameraError: $('camera-error'),

  // Batch
  batchBar: $('batch-bar'),
  batchStatusText: $('batch-status-text'),
  batchFilename: $('batch-filename'),
  btnBatchPrev: $('btn-batch-prev'),
  btnBatchSaveNext: $('btn-batch-save-next'),
  btnBatchSaveAll: $('btn-batch-save-all'),

  // Hasil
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
  setupOpenCVStatus();
  setupDialogFallbacks();
  setupTabs();
  setupExamControls();
  setupKeyEditorControls();
  setupScanControls();
  setupCornerEditorEvents();
  setupResultsControls();

  setScanMode(scanSession.mode, false);
  els.rangeSensitivity.value = String(Math.round(scanSession.sensitivity * 100));
  els.valSensitivity.textContent = `${els.rangeSensitivity.value}%`;
  els.chkAutoSave.checked = scanSession.autoSave;
  els.chkRealtimeAuto.checked = scanSession.realtimeAutoScan;

  renderAll();
}

function setupOpenCVStatus() {
  cvClient.onStatusChange(({ status, version, message }) => {
    if (!els.cvEngineBadge) return;
    if (status === 'ready') {
      els.cvEngineBadge.textContent = `OpenCV.js ${version || '4.10'} WASM Siap`;
      els.cvEngineBadge.className = 'pill pill-success';
    } else if (status === 'loading') {
      els.cvEngineBadge.textContent = message || 'Memuat OpenCV.js WASM...';
      els.cvEngineBadge.className = 'pill pill-info';
    } else if (status === 'fallback') {
      els.cvEngineBadge.textContent = message || 'Mode JS Lokal (Offline)';
      els.cvEngineBadge.className = 'pill pill-warning';
    }
  });
  // Mulai memuat OpenCV.js WASM secara asynchronous di Web Worker segera
  cvClient.init();
}

function renderAll() {
  renderExamSwitcher();
  renderKeyTab();
  renderResultsTab();
  if (scanSession.currentAnswers) {
    regradeAndRenderCurrent();
  }
}

// ============================================================================
// Dialog Helpers & Light-Dismiss Fallback (Modern Web Guidance: dialog)
// ============================================================================

function setupDialogFallbacks() {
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
  setTimeout(() => el.remove(), 3200);
}

// Nada beep singkat & getar saat auto-capture berhasil di kamera realtime
function playCaptureFeedback() {
  try {
    if (navigator.vibrate) navigator.vibrate(55);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
    setTimeout(() => ctx.close().catch(() => {}), 250);
  } catch {
    // Abaikan bila autoplay audio dibatasi
  }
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

  els.panels.forEach((panel, i) => {
    panel.addEventListener('beforematch', () => activateTab(els.tabs[i], false));
  });

  els.btnGotoScan.addEventListener('click', () => activateTab($('tab-scan')));
  els.btnEmptyGotoScan.addEventListener('click', () => activateTab($('tab-scan')));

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
    if (scanSession.sourceCanvas) runOmrPipeline(false, false);
  });

  els.answerKeyGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.bubble-btn');
    if (!btn) return;
    const qIdx = parseInt(btn.dataset.q, 10);
    const opt = btn.dataset.opt;
    const exam = getActiveExam(state);

    exam.answerKey[qIdx] = exam.answerKey[qIdx] === opt ? '' : opt;
    updateExam(state, exam.id, { answerKey: exam.answerKey });

    const row = btn.closest('.key-row');
    row.querySelectorAll('.bubble-btn').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.opt === exam.answerKey[qIdx]));
    });
    updateKeyProgressUI(exam);
    if (scanSession.currentAnswers) regradeAndRenderCurrent();
  });

  els.btnOpenBulkKey.addEventListener('click', () => {
    const exam = getActiveExam(state);
    els.bulkKeyTextarea.value = exam.answerKey.slice(0, exam.questionCount).join('');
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

  els.btnScanAsKey.addEventListener('click', () => {
    setScanningForKeyMode(true);
    window.__activateTabById('tab-scan');
    showToast('Scan lembar LJK kunci jawaban, lalu klik "Terapkan Sebagai Kunci Jawaban".', 'info');
  });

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
      row.className = 'key-row' + (q - startQ === 5 ? ' group-gap' : '');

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
// TAB 2: Scanner Realtime Dual-Resolution, Kamera Live, Upload & Batch
// ============================================================================

function setupScanControls() {
  els.segModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.scanMode;
      setScanMode(mode, true);
      resetRealtimeLock();
      if (scanSession.sourceCanvas) {
        runOmrPipeline(true, true);
      }
    });
  });

  els.chkAutoSave.addEventListener('change', () => {
    scanSession.autoSave = els.chkAutoSave.checked;
    state.settings.autoSave = scanSession.autoSave;
    saveState(state);
  });

  els.chkRealtimeAuto.addEventListener('change', () => {
    scanSession.realtimeAutoScan = els.chkRealtimeAuto.checked;
    state.settings.realtimeAutoScan = scanSession.realtimeAutoScan;
    saveState(state);
    resetRealtimeLock();
  });

  els.btnCancelScanKey.addEventListener('click', () => setScanningForKeyMode(false));

  // Kamera Live Realtime
  els.btnStartCamera.addEventListener('click', () => startCamera());
  els.btnStopCamera.addEventListener('click', () => stopCamera());
  els.btnSwitchCamera.addEventListener('click', () => {
    scanSession.facingMode = scanSession.facingMode === 'environment' ? 'user' : 'environment';
    startCamera();
  });
  els.btnToggleTorch.addEventListener('click', () => toggleTorch());
  els.btnCapture.addEventListener('click', () => captureManualFromCamera());

  // Live HUD Buttons (scan berkelanjutan tanpa menutup kamera!)
  els.btnRtSaveNext.addEventListener('click', () => {
    if (!scanSession.savedCurrent && !scanSession.scanningForKey) {
      saveCurrentResultToStorage();
    }
    resumeRealtimeScanning();
  });
  els.btnRtResume.addEventListener('click', () => resumeRealtimeScanning());
  els.btnRtInspect.addEventListener('click', () => {
    stopCamera();
    els.scanResultArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // File Upload (Single & Batch)
  els.fileUpload.addEventListener('change', (e) => {
    const files = [...(e.target.files || [])].filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length) handleUploadedFiles(files);
  });

  // Dropzone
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

  // Uji Demo LJK
  els.btnDemoLjk.addEventListener('click', () => runDemoSimulation());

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
    if (scanSession.sourceCanvas) runOmrPipeline(false, false);
  });

  els.selectColorMode.addEventListener('change', () => {
    const v = els.selectColorMode.value;
    scanSession.colorModeOverride = v === 'blue' ? true : v === 'bw' ? false : null;
    if (scanSession.sourceCanvas) runOmrPipeline(false, false);
  });

  els.btnAutoDetectAgain.addEventListener('click', () => {
    if (scanSession.sourceCanvas) {
      scanSession.manualCorners = false;
      runOmrPipeline(true, true);
    }
  });

  els.btnResetCorners.addEventListener('click', () => {
    if (!scanSession.sourceCanvas) return;
    scanSession.corners = DEFAULT_CORNERS[scanSession.mode].map((p) => ({ ...p }));
    scanSession.manualCorners = true;
    drawCornerEditor();
    runOmrPipeline(false, false);
  });

  els.btnSaveResult.addEventListener('click', () => saveCurrentResultToStorage());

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

  // Koreksi manual per nomor soal
  els.scanDetailGrid.addEventListener('click', (e) => {
    const item = e.target.closest('.detail-item');
    if (!item || !scanSession.currentAnswers) return;
    const idx = parseInt(item.dataset.idx, 10);
    if (Number.isNaN(idx) || !scanSession.currentAnswers[idx]) return;

    const cycle = ['', 'A', 'B', 'C', 'D', 'E'];
    const cur = scanSession.currentAnswers[idx].selected;
    const nextVal = cycle[(cycle.indexOf(cur) + 1) % cycle.length];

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
  scanSession.mode = mode === 'full' ? 'full' : 'jawaban';
  if (persist) {
    state.settings.scanMode = scanSession.mode;
    saveState(state);
  }
  els.segModeBtns.forEach((b) => {
    const active = b.dataset.scanMode === scanSession.mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });

  els.cameraGuide.className = `camera-guide mode-${scanSession.mode}`;
  els.cameraGuideLabel.textContent =
    scanSession.mode === 'full'
      ? 'Paskan seluruh lembar LJK A4 — otomatis mengunci saat stabil'
      : 'Paskan kotak JAWABAN (1–50) — otomatis mengunci saat stabil';
}

function setScanningForKeyMode(active) {
  scanSession.scanningForKey = active;
  els.scanKeyBanner.hidden = !active;
  els.btnApplyAsKey.hidden = !active;
  els.btnSaveResult.hidden = active;
}

// ============================================================================
// Kamera Live + Dual-Resolution Realtime Auto-Scan Loop
// ============================================================================

async function startCamera() {
  stopCamera();
  els.cameraError.hidden = true;
  els.cameraPanel.hidden = false;
  els.rtLiveHud.hidden = true;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.cameraError.textContent =
      'Browser ini tidak mendukung akses kamera langsung (atau butuh koneksi HTTPS / localhost). Silakan gunakan Upload Foto / Scan.';
    els.cameraError.hidden = false;
    return;
  }

  try {
    // Minta resolusi tinggi + autofocus kontinu untuk akurasi OMR maksimal di HP
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: scanSession.facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        focusMode: { ideal: 'continuous' },
      },
      audio: false,
    });

    scanSession.stream = stream;
    scanSession.videoTrack = stream.getVideoTracks()[0] || null;
    scanSession.torchOn = false;

    // Cek dukungan Senter / Flash HP
    let hasTorch = false;
    try {
      const caps = scanSession.videoTrack?.getCapabilities?.();
      hasTorch = Boolean(caps && caps.torch);
    } catch {
      hasTorch = false;
    }
    els.btnToggleTorch.hidden = !hasTorch;
    els.btnToggleTorch.textContent = 'Senter: Mati';

    els.cameraVideo.srcObject = stream;
    await els.cameraVideo.play();

    // Mulai loop Dual-Resolution Realtime Tracking!
    scanSession.rtActive = true;
    scanSession.rtPausedForResult = false;
    scanSession.rtProcessingHighRes = false;
    resetRealtimeLock();
    startRealtimeLoop();
  } catch (err) {
    console.warn('Kamera gagal dibuka:', err);
    els.cameraError.textContent =
      'Tidak dapat mengakses kamera. Pastikan izin kamera diaktifkan (HTTPS / localhost), atau gunakan tombol Upload Foto.';
    els.cameraError.hidden = false;
  }
}

function stopCamera() {
  scanSession.rtActive = false;
  if (scanSession.rtRafId) {
    cancelAnimationFrame(scanSession.rtRafId);
    scanSession.rtRafId = 0;
  }
  if (scanSession.stream) {
    scanSession.stream.getTracks().forEach((t) => t.stop());
    scanSession.stream = null;
  }
  scanSession.videoTrack = null;
  scanSession.torchOn = false;
  els.cameraVideo.srcObject = null;
  els.cameraPanel.hidden = true;
  els.rtLiveHud.hidden = true;
  clearCameraOverlay();
}

async function toggleTorch() {
  if (!scanSession.videoTrack) return;
  try {
    scanSession.torchOn = !scanSession.torchOn;
    await scanSession.videoTrack.applyConstraints({
      advanced: [{ torch: scanSession.torchOn }],
    });
    els.btnToggleTorch.textContent = scanSession.torchOn ? 'Senter: Nyala' : 'Senter: Mati';
  } catch {
    scanSession.torchOn = false;
    els.btnToggleTorch.hidden = true;
  }
}

function resetRealtimeLock() {
  scanSession.rtPrevCorners = null;
  scanSession.rtStableCount = 0;
  scanSession.rtLastDetectedCorners = null;
  els.rtLockBar.style.width = '0%';
  setRealtimeStatus('searching', scanSession.mode === 'jawaban' ? 'Mencari kotak JAWABAN (1–50)...' : 'Mencari 4 sudut LJK A4...');
  clearCameraOverlay();
}

function resumeRealtimeScanning() {
  scanSession.rtPausedForResult = false;
  els.rtLiveHud.hidden = true;
  resetRealtimeLock();
}

function setRealtimeStatus(stateKind, text) {
  els.rtStatusDot.className = `rt-dot ${stateKind}`;
  els.rtStatusText.textContent = text;
}

function clearCameraOverlay() {
  const c = els.cameraOverlay;
  if (!c) return;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
}

/**
 * Menghitung kotak pemetaan object-fit: cover dari video asli ke elemen <video> di layar.
 */
function getVideoCoverMapping() {
  const video = els.cameraVideo;
  const vRect = video.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !vRect.width || !vRect.height) return null;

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
  return { vw, vh, elemW: vRect.width, elemH: vRect.height, renderW, renderH, offsetX, offsetY };
}

/**
 * Menggambar poligon 4 sudut real-time hasil tracking OpenCV di atas tampilan kamera.
 */
function drawCameraOverlayQuad(cornersNorm, stableRatio) {
  const canvas = els.cameraOverlay;
  const map = getVideoCoverMapping();
  if (!map) return;

  if (canvas.width !== Math.round(map.elemW) || canvas.height !== Math.round(map.elemH)) {
    canvas.width = Math.round(map.elemW);
    canvas.height = Math.round(map.elemH);
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!cornersNorm) return;

  // Konversi koordinat ternormalisasi frame video (0..1) ke posisi layar (mengkompensasi object-fit: cover)
  const pts = cornersNorm.map((p) => ({
    x: p.x * map.renderW - map.offsetX,
    y: p.y * map.renderH - map.offsetY,
  }));

  const isLocking = stableRatio > 0.25;
  const strokeColor = isLocking ? '#22c55e' : '#facc15';
  const fillColor = isLocking ? 'rgba(34, 197, 94, 0.16)' : 'rgba(250, 204, 21, 0.12)';

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 3.5;
  ctx.stroke();

  // Titik 4 sudut
  for (const pt of pts) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Loop Tracking Dual-Resolution (Stream 1: Low-Res ~460px, ~10-12 FPS non-blocking).
 * Jika stabil selama 4 frame berturut-turut, otomatis memicu Stream 2 (High-Res Capture & OMR Grading)!
 */
function startRealtimeLoop() {
  const REQUIRED_STABLE_FRAMES = 4;
  const TRACK_INTERVAL_MS = 95;

  const tick = async (now) => {
    if (!scanSession.rtActive) return;
    scanSession.rtRafId = requestAnimationFrame(tick);

    if (scanSession.rtPausedForResult || scanSession.rtProcessingHighRes) return;
    if (now - scanSession.rtLastTrackTime < TRACK_INTERVAL_MS) return;

    const video = els.cameraVideo;
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;

    scanSession.rtLastTrackTime = now;

    // Stream 1: Downsample frame video ke ~460px untuk tracking ultra-cepat di OpenCV Worker
    const targetW = Math.min(460, video.videoWidth);
    const scale = targetW / video.videoWidth;
    const lw = Math.round(video.videoWidth * scale);
    const lh = Math.round(video.videoHeight * scale);
    const lowCanvas = scanSession.rtLowResCanvas;
    if (lowCanvas.width !== lw || lowCanvas.height !== lh) {
      lowCanvas.width = lw;
      lowCanvas.height = lh;
    }
    lowCanvas.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, lw, lh);

    const track = await cvClient.trackFrame(lowCanvas, scanSession.mode);
    if (!scanSession.rtActive || scanSession.rtPausedForResult || !track) return;

    if (track.detected && track.corners) {
      scanSession.rtLastDetectedCorners = track.corners;

      // Cek stabilitas pergerakan sudut dibanding frame sebelumnya
      if (scanSession.rtPrevCorners) {
        let maxDelta = 0;
        for (let i = 0; i < 4; i++) {
          const d = Math.hypot(
            track.corners[i].x - scanSession.rtPrevCorners[i].x,
            track.corners[i].y - scanSession.rtPrevCorners[i].y
          );
          if (d > maxDelta) maxDelta = d;
        }
        if (maxDelta < 0.022) {
          scanSession.rtStableCount++;
        } else {
          scanSession.rtStableCount = Math.max(0, scanSession.rtStableCount - 1);
        }
      } else {
        scanSession.rtStableCount = 1;
      }
      scanSession.rtPrevCorners = track.corners;

      const ratio = Math.min(1, scanSession.rtStableCount / REQUIRED_STABLE_FRAMES);
      els.rtLockBar.style.width = `${Math.round(ratio * 100)}%`;
      drawCameraOverlayQuad(track.corners, ratio);

      if (scanSession.realtimeAutoScan) {
        if (scanSession.rtStableCount >= REQUIRED_STABLE_FRAMES) {
          // STREAM 2 TRIGGER: Terkunci stabil -> langsung tangkap High-Res penuh & periksa!
          await triggerHighResCaptureFromCamera(track.corners, true);
        } else {
          setRealtimeStatus('locking', `Terkunci (${Math.round(ratio * 100)}%) — tahan sebentar...`);
        }
      } else {
        setRealtimeStatus('locking', 'Kotak terdeteksi! Klik "Jepret Manual" untuk memeriksa');
      }
    } else {
      scanSession.rtStableCount = Math.max(0, scanSession.rtStableCount - 1);
      if (scanSession.rtStableCount === 0) {
        scanSession.rtPrevCorners = null;
        scanSession.rtLastDetectedCorners = null;
      }
      els.rtLockBar.style.width = `${Math.round((scanSession.rtStableCount / REQUIRED_STABLE_FRAMES) * 100)}%`;
      drawCameraOverlayQuad(null, 0);
      setRealtimeStatus(
        'searching',
        scanSession.mode === 'jawaban'
          ? 'Arahkan kamera ke kotak JAWABAN (1–50)...'
          : 'Arahkan kamera ke seluruh lembar LJK A4...'
      );
    }
  };

  scanSession.rtRafId = requestAnimationFrame(tick);
}

/**
 * Stream 2: Mengambil frame High-Res penuh dari <video> dan memprosesnya di OpenCV.js WASM Worker.
 * Jika dipicu dari Realtime Auto-Scan, kamera tetap terbuka dengan Live Result HUD agar guru bisa langsung lanjut!
 */
async function triggerHighResCaptureFromCamera(trackedCornersNorm = null, stayInCameraHud = true) {
  const video = els.cameraVideo;
  if (!video.videoWidth || !video.videoHeight || scanSession.rtProcessingHighRes) return;

  scanSession.rtProcessingHighRes = true;
  setRealtimeStatus('locked', 'Memproses High-Res (OpenCV.js)...');
  els.rtLockBar.style.width = '100%';

  try {
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = video.videoWidth;
    fullCanvas.height = video.videoHeight;
    fullCanvas.getContext('2d').drawImage(video, 0, 0);

    playCaptureFeedback();
    clearBatchQueue();

    scanSession.sourceCanvas = fullCanvas;
    scanSession.sourceLabel = 'Scan Kamera Realtime';
    scanSession.savedCurrent = false;
    scanSession.manualCorners = false;
    // Jika tracking baru saja mendeteksi sudut dengan akurat, tetap biarkan High-Res autoDetect menyempurnakannya di 620px
    scanSession.corners = trackedCornersNorm || null;
    els.scanResultArea.hidden = false;

    await runOmrPipeline(true, true);

    if (stayInCameraHud && scanSession.rtActive && scanSession.lastGraded) {
      scanSession.rtPausedForResult = true;
      updateRealtimeHud(scanSession.lastGraded);
      els.rtLiveHud.hidden = false;
      setRealtimeStatus(
        'locked',
        `Selesai (${scanSession.lastOmrResult?.elapsedMs || 0} ms) — Benar ${scanSession.lastGraded.correct} / Salah ${scanSession.lastGraded.wrong}`
      );
    }
  } finally {
    scanSession.rtProcessingHighRes = false;
  }
}

async function captureManualFromCamera() {
  const video = els.cameraVideo;
  if (!video.videoWidth || !video.videoHeight) return;

  // Jika kamera tidak sedang tracking (atau ingin jepret paksa sesuai bingkai panduan),
  // bila ada tracked corners pakai full frame; bila tidak ada dan mode 'jawaban', crop di sekitar guide-box + margin!
  const map = getVideoCoverMapping();
  let canvas;
  if (!scanSession.rtLastDetectedCorners && scanSession.mode === 'jawaban' && map) {
    const guideBox = els.cameraGuide.querySelector('.guide-box');
    const vRect = video.getBoundingClientRect();
    const gRect = guideBox?.getBoundingClientRect();
    if (gRect) {
      const relX0 = (gRect.left - vRect.left + map.offsetX) / map.renderW;
      const relY0 = (gRect.top - vRect.top + map.offsetY) / map.renderH;
      const relX1 = (gRect.right - vRect.left + map.offsetX) / map.renderW;
      const relY1 = (gRect.bottom - vRect.top + map.offsetY) / map.renderH;
      const padX = (relX1 - relX0) * 0.12;
      const padY = (relY1 - relY0) * 0.25;
      const sx = Math.round(Math.max(0, relX0 - padX) * map.vw);
      const sy = Math.round(Math.max(0, relY0 - padY) * map.vh);
      const sw = Math.max(240, Math.round((Math.min(1, relX1 + padX) - Math.max(0, relX0 - padX)) * map.vw));
      const sh = Math.max(100, Math.round((Math.min(1, relY1 + padY) - Math.max(0, relY0 - padY)) * map.vh));
      canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      canvas.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
    }
  }

  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
  }

  playCaptureFeedback();
  stopCamera();
  clearBatchQueue();
  await loadSourceCanvas(canvas, 'Hasil Kamera');
}

function updateRealtimeHud(graded) {
  els.rtHudVal.textContent = formatScore(graded.score);
  els.rtHudCorrect.textContent = String(graded.correct);
  els.rtHudWrong.textContent = String(graded.wrong);
  els.rtHudBlank.textContent = String(graded.blank);
  els.btnRtSaveNext.textContent = scanSession.scanningForKey
    ? 'Terapkan Kunci'
    : scanSession.savedCurrent
    ? 'Scan Berikutnya →'
    : 'Simpan & Scan Lagi';
}

// ============================================================================
// Upload File, Batch & Demo Simulation
// ============================================================================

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
  els.btnBatchSaveAll.disabled = true;

  try {
    for (let i = scanSession.batchIndex; i < scanSession.batchFiles.length; i++) {
      const file = scanSession.batchFiles[i];
      try {
        const canvas = await fileToCanvas(file);
        const omr = await cvClient.processCanvasHighRes(canvas, {
          mode: scanSession.mode,
          autoDetect: true,
          questionCount: exam.questionCount,
          sensitivity: scanSession.sensitivity,
          isBlueFormOverride: scanSession.colorModeOverride,
          enableAutoSnap: true,
        });
        const graded = gradeAnswers(omr.answers, exam.answerKey, exam.scoring);
        const fallbackName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
        addResult(state, {
          examId: exam.id,
          studentName: omr.identity?.name || fallbackName,
          participantNo: omr.identity?.participantNo || '',
          className: exam.className || '',
          packet: omr.identity?.packet || exam.packet || '',
          ...graded,
        });
        savedCount++;
      } catch (err) {
        console.error('Gagal memproses file batch:', file.name, err);
      }
    }
  } finally {
    els.btnBatchSaveAll.disabled = false;
  }

  clearBatchQueue();
  renderResultsTab();
  showToast(`${savedCount} lembar LJK berhasil diperiksa & disimpan ke Rekap Nilai!`, 'success');
  window.__activateTabById('tab-results');
}

async function loadFileIntoScanner(file) {
  try {
    const canvas = await fileToCanvas(file);
    await loadSourceCanvas(canvas, file.name);
  } catch {
    showToast('Gagal membaca file gambar. Pastikan format JPG/PNG valid.', 'error');
  }
}

async function fileToCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    // Resolusi tinggi (maks 2200px) agar OpenCV.js WASM mendapatkan detail bulatan maksimal
    const maxSide = 2200;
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
    await loadSourceCanvas(simCanvas, `Demo_${sample.name}.png`);
    showToast(`Simulasi LJK "${sample.name}" selesai di-scan!`, 'success');
  } catch (err) {
    console.error(err);
    showToast('File contoh ljk/ljk.png tidak ditemukan di server lokal.', 'error');
  } finally {
    els.btnDemoLjk.disabled = false;
  }
}

async function loadSourceCanvas(canvas, sourceLabel = '') {
  scanSession.sourceCanvas = canvas;
  scanSession.sourceLabel = sourceLabel;
  scanSession.savedCurrent = false;
  scanSession.manualCorners = false;
  els.scanResultArea.hidden = false;
  await runOmrPipeline(true, true);
  els.scanResultArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ============================================================================
// Pipeline OMR High-Res Asynchronous (OpenCV.js WASM Worker)
// ============================================================================

async function runOmrPipeline(populateIdentity = false, autoDetect = false) {
  if (!scanSession.sourceCanvas) return;
  const exam = getActiveExam(state);
  const token = ++scanSession.processToken;

  els.detectStatusBadge.textContent = 'Memproses (OpenCV)...';
  els.detectStatusBadge.className = 'pill pill-info';

  const omr = await cvClient.processCanvasHighRes(scanSession.sourceCanvas, {
    mode: scanSession.mode,
    cornersNorm: autoDetect ? null : scanSession.corners,
    autoDetect,
    questionCount: exam.questionCount,
    sensitivity: scanSession.sensitivity,
    isBlueFormOverride: scanSession.colorModeOverride,
    enableAutoSnap: !scanSession.manualCorners,
  });

  // Abaikan jika sudah ada permintaan baru yang menggantikannya
  if (token !== scanSession.processToken) return;

  scanSession.corners = omr.corners;
  scanSession.autoDetected = omr.autoDetected;
  scanSession.detectMessage = omr.detectMessage;
  scanSession.lastOmrResult = omr;
  scanSession.currentAnswers = omr.answers.map((a) => ({ ...a }));
  scanSession.savedCurrent = false;

  const engineTag = omr.engine === 'opencv-wasm' ? 'OpenCV' : 'JS';
  if (autoDetect) {
    els.detectStatusBadge.textContent = omr.autoDetected
      ? `Terdeteksi Otomatis (${engineTag} · ${omr.elapsedMs} ms)`
      : 'Perlu Cek 4 Sudut';
    els.detectStatusBadge.className = `pill ${omr.autoDetected ? 'pill-success' : 'pill-warning'}`;
    els.calibrationDetails.open = !omr.autoDetected;
  } else {
    els.detectStatusBadge.textContent = `Diperbarui (${engineTag} · ${omr.elapsedMs} ms)`;
    els.detectStatusBadge.className = 'pill pill-success';
  }

  const cStr = scanSession.corners
    .map((p, i) => `${['TL', 'TR', 'BR', 'BL'][i]}(${(p.x * 100).toFixed(1)}%,${(p.y * 100).toFixed(1)}%)`)
    .join(' · ');
  els.calibrationHint.innerHTML = `Seret pin <strong>TL</strong>, <strong>TR</strong>, <strong>BR</strong>, <strong>BL</strong> untuk koreksi real-time. <span class="muted-text">[${cStr}]</span>`;

  drawCornerEditor();

  if (populateIdentity) {
    const fallbackName =
      scanSession.sourceLabel &&
      !scanSession.sourceLabel.startsWith('Hasil Kamera') &&
      !scanSession.sourceLabel.startsWith('Scan Kamera')
        ? scanSession.sourceLabel.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
        : '';
    els.inpStudentName.value = omr.identity?.name || fallbackName;
    els.inpParticipantNo.value = omr.identity?.participantNo || '';
    els.inpStudentClass.value = exam.className || '';
    els.inpStudentPacket.value = omr.identity?.packet || exam.packet || '';
  }

  regradeAndRenderCurrent();

  if (populateIdentity && scanSession.autoSave && !scanSession.scanningForKey && scanSession.autoDetected) {
    saveCurrentResultToStorage(true);
  }
}

function regradeAndRenderCurrent() {
  if (!scanSession.currentAnswers || !scanSession.lastOmrResult) return;
  const exam = getActiveExam(state);
  const graded = gradeAnswers(scanSession.currentAnswers, exam.answerKey, exam.scoring);
  scanSession.lastGraded = graded;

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

  els.btnSaveResult.disabled = scanSession.savedCurrent;
  els.btnSaveResult.textContent = scanSession.savedCurrent ? '✓ Sudah Tersimpan' : 'Simpan ke Rekap Nilai';

  const overlay = renderGradedOverlay(
    scanSession.lastOmrResult.jawabanCanvas,
    scanSession.lastOmrResult.jawabanLayout,
    graded.details
  );
  els.overlayCanvas.width = overlay.width;
  els.overlayCanvas.height = overlay.height;
  els.overlayCanvas.getContext('2d').drawImage(overlay, 0, 0);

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
    if (!readonly) el.title = `Klik untuk koreksi manual soal nomor ${d.number}`;

    const icon = d.grade === 'correct' ? '✓' : d.grade === 'wrong' ? '✗' : d.grade === 'multiple' ? '!' : '—';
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
// Editor 4 Sudut Interaktif (Mouse & Touch)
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
    let bestDist = 0.085;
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
    scanSession.corners[scanSession.draggingCornerIdx] = getPointerNorm(e);
    scanSession.manualCorners = true;
    drawCornerEditor();
  });

  const endDrag = () => {
    if (scanSession.draggingCornerIdx >= 0) {
      scanSession.draggingCornerIdx = -1;
      drawCornerEditor();
      runOmrPipeline(false, false);
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
}

function drawCornerEditor() {
  if (!scanSession.sourceCanvas || !scanSession.corners) return;
  const src = scanSession.sourceCanvas;
  const canvas = els.cornerCanvas;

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
  if (hasData) renderItemAnalysis(analytics.itemAnalysis);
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

init();
