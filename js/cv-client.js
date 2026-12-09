/**
 * Client Wrapper untuk OpenCV.js WASM Web Worker (Dual-Resolution Pipeline)
 *
 * - Stream 1 (trackFrame): Tracking 4 sudut real-time pada resolusi ringan (~460px) dengan drop-frame lock
 * - Stream 2 (processCanvasHighRes): Grading OMR presisi tinggi pada resolusi penuh (1464x434 warp + flat-field)
 * - Fallback otomatis ke pure-JS omr-engine.js jika offline total / CDN tidak terjangkau
 */

import { detectCornersAuto as detectJS, processLJK as processJS } from './omr-engine.js';

class CVClient {
  constructor() {
    this.worker = null;
    this.status = 'idle'; // 'idle' | 'loading' | 'ready' | 'fallback'
    this.version = '';
    this.statusListeners = new Set();
    this.pendingJobs = new Map();
    this.nextJobId = 1;
    this.trackBusy = false;
    this.initPromise = null;
  }

  onStatusChange(cb) {
    this.statusListeners.add(cb);
    cb({ status: this.status, version: this.version });
    return () => this.statusListeners.delete(cb);
  }

  _emitStatus(status, message = '') {
    this.status = status;
    for (const cb of this.statusListeners) {
      cb({ status: this.status, version: this.version, message });
    }
  }

  init() {
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise((resolve) => {
      if (typeof Worker === 'undefined') {
        this._emitStatus('fallback', 'Web Worker tidak didukung — menggunakan mesin JS lokal');
        resolve(false);
        return;
      }

      this._emitStatus('loading', 'Memuat OpenCV.js WASM...');
      try {
        this.worker = new Worker('js/cv-worker.js?v=4.10.4');
      } catch (err) {
        console.warn('[cv-client] Gagal membuat Worker:', err);
        this._emitStatus('fallback', 'Mode JS Lokal aktif');
        resolve(false);
        return;
      }

      this.worker.onmessage = (e) => {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'status') {
          this._emitStatus('loading', msg.message);
          return;
        }

        if (msg.type === 'ready') {
          this.version = msg.version || '4.10';
          this._emitStatus('ready', `OpenCV.js ${this.version} WASM Siap`);
          resolve(true);
          return;
        }

        if (msg.type === 'init-error') {
          console.warn('[cv-client] OpenCV.js gagal dimuat, beralih ke fallback JS:', msg.error);
          this._emitStatus('fallback', 'Offline — Mode JS Lokal aktif');
          resolve(false);
          return;
        }

        if (msg.type === 'track-result') {
          this.trackBusy = false;
          const job = this.pendingJobs.get(msg.id);
          if (job) {
            this.pendingJobs.delete(msg.id);
            job.resolve(msg);
          }
          return;
        }

        if (msg.type === 'process-result') {
          const job = this.pendingJobs.get(msg.id);
          if (job) {
            this.pendingJobs.delete(msg.id);
            job.resolve(msg);
          }
          return;
        }

        if (msg.type === 'job-error') {
          this.trackBusy = false;
          const job = this.pendingJobs.get(msg.id);
          if (job) {
            this.pendingJobs.delete(msg.id);
            job.reject(new Error(msg.error || 'Worker error'));
          }
        }
      };

      this.worker.onerror = (err) => {
        console.error('[cv-client] Worker error:', err);
        this.trackBusy = false;
        if (this.status === 'loading') {
          this._emitStatus('fallback', 'Offline — Mode JS Lokal aktif');
          resolve(false);
        }
      };

      this.worker.postMessage({ type: 'init' });
    });

    return this.initPromise;
  }

  /**
   * Stream 1: Tracking 4 sudut real-time pada frame resolusi ringan (~460px).
   * Mengembalikan null jika worker sedang sibuk (drop-frame pattern agar FPS kamera selalu mulus).
   */
  async trackFrame(lowResCanvas, mode = 'jawaban') {
    if (this.trackBusy) return null;

    if (this.status === 'ready' && this.worker) {
      this.trackBusy = true;
      const w = lowResCanvas.width;
      const h = lowResCanvas.height;
      const ctx = lowResCanvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, w, h);
      const buffer = imgData.data.buffer;

      const id = this.nextJobId++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pendingJobs.delete(id);
          this.trackBusy = false;
          resolve(null);
        }, 2500);

        this.pendingJobs.set(id, {
          resolve: (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: () => {
            clearTimeout(timer);
            resolve(null);
          },
        });

        this.worker.postMessage({ type: 'track', id, buffer, width: w, height: h, mode }, [buffer]);
      });
    }

    // Fallback JS tracking ringan jika OpenCV belum siap / offline
    const t0 = performance.now();
    const det = detectJS(lowResCanvas, mode);
    return {
      detected: det.autoDetected,
      corners: det.corners,
      confidence: det.confidence,
      isBlueForm: det.isBlueForm,
      message: det.message,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  /**
   * Stream 2: Pemrosesan High-Res penuh di OpenCV.js WASM Worker (atau fallback JS).
   */
  async processCanvasHighRes(sourceCanvas, options = {}) {
    const {
      mode = 'jawaban',
      cornersNorm = null,
      autoDetect = true,
      questionCount = 50,
      sensitivity = 0.5,
      isBlueFormOverride = null,
      enableAutoSnap = true,
    } = options;

    // Jika OpenCV masih loading, tunggu maksimal 6 detik dulu agar mendapat kualitas OpenCV WASM
    if (this.status === 'loading' && this.initPromise) {
      await Promise.race([this.initPromise, new Promise((r) => setTimeout(r, 6000))]);
    }

    if (this.status === 'ready' && this.worker) {
      const w = sourceCanvas.width;
      const h = sourceCanvas.height;
      const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, w, h);
      // Salin buffer agar aman dikirim sebagai Transferable tanpa mengganggu canvas sumber
      const bytes = new Uint8ClampedArray(imgData.data);
      const id = this.nextJobId++;

      try {
        const res = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingJobs.delete(id);
            reject(new Error('Timeout pemrosesan OpenCV Worker'));
          }, 15000);

          this.pendingJobs.set(id, {
            resolve: (data) => { clearTimeout(timer); resolve(data); },
            reject: (err) => { clearTimeout(timer); reject(err); },
          });

          this.worker.postMessage(
            {
              type: 'process',
              id,
              buffer: bytes.buffer,
              width: w,
              height: h,
              mode,
              cornersNorm,
              autoDetect,
              questionCount,
              sensitivity,
              isBlueFormOverride,
              enableAutoSnap,
            },
            [bytes.buffer]
          );
        });

        // Rekonstruksi canvas kotak JAWABAN dari Transferable buffer OpenCV (1464x434)
        const jawCanvas = document.createElement('canvas');
        jawCanvas.width = res.jawabanWidth;
        jawCanvas.height = res.jawabanHeight;
        const jawImgData = new ImageData(new Uint8ClampedArray(res.jawabanBuffer), res.jawabanWidth, res.jawabanHeight);
        jawCanvas.getContext('2d').putImageData(jawImgData, 0, 0);

        return {
          mode: res.mode,
          isBlueForm: res.isBlueForm,
          corners: res.corners,
          autoDetected: res.autoDetected,
          confidence: res.confidence,
          detectMessage: res.detectMessage,
          jawabanCanvas: jawCanvas,
          jawabanLayout: res.jawabanLayout,
          answers: res.answers,
          identity: res.identity,
          elapsedMs: res.elapsedMs,
          engine: 'opencv-wasm',
        };
      } catch (err) {
        console.warn('[cv-client] Fallback ke mesin JS untuk frame ini:', err);
      }
    }

    // Fallback JS (jika offline total atau OpenCV error)
    const t0 = performance.now();
    let finalCorners = cornersNorm;
    let autoDetected = false;
    let confidence = 0.5;
    let detectMessage = 'Penyesuaian sudut manual';

    if (autoDetect || !finalCorners) {
      const det = detectJS(sourceCanvas, mode);
      finalCorners = det.corners;
      autoDetected = det.autoDetected;
      confidence = det.confidence;
      detectMessage = det.message;
    }

    const res = processJS(sourceCanvas, {
      mode,
      cornersNorm: finalCorners,
      questionCount,
      sensitivity,
      isBlueFormOverride,
      enableAutoSnap,
    });

    return {
      ...res,
      corners: finalCorners,
      autoDetected,
      confidence,
      detectMessage,
      elapsedMs: Math.round(performance.now() - t0),
      engine: 'js-fallback',
    };
  }
}

export const cvClient = new CVClient();
