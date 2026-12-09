# PeriksaLJK — Scanner & Pemeriksa LJK Realtime (OpenCV.js WASM)

Aplikasi web statis untuk memeriksa Lembar Jawaban Komputer (LJK) pilihan **A, B, C, D, E** (hingga 50 soal) secara **realtime langsung dari kamera HP** maupun upload foto/hasil scanner — **tanpa backend**, menyimpan data di `localStorage`, dan siap langsung di-hosting di **GitHub Pages**.

## Arsitektur Dual-Resolution OpenCV.js (Web Worker)

- **OpenCV.js 4.10 WASM di Web Worker** ([js/cv-worker.js](js/cv-worker.js)): seluruh pemrosesan Computer Vision berjalan di background thread tanpa membekukan UI kamera (dengan manajemen memori `Mat.delete()` ketat dan Transferable `ArrayBuffer` zero-copy).
- **Stream 1 — Low-Res Realtime Tracking (~460 px, 10–12 FPS)**: mendeteksi 4 sudut kotak JAWABAN (`cv.adaptiveThreshold` + `cv.findContours` + `cv.approxPolyDP`) secara live di atas tampilan kamera dengan poligon hijau real-time. Saat posisi stabil, otomatis menjepret tanpa tombol (*Auto-Scan Realtime*)!
- **Stream 2 — High-Res Precision Grading**: saat terkunci stabil atau saat upload foto, memproses resolusi penuh dengan `cv.warpPerspective` (`1464 × 434`, `INTER_CUBIC`), **Flat-Field Illumination Normalization** (`GaussianBlur(51×51)` untuk menghilangkan bayangan gelap foto HP), **Auto-Snap Grid 25×10 + Micro-Centering** per blok soal, dan **Blue-Channel Drop-Out**.
- **Fallback Offline Otomatis**: bila sedang tanpa internet dan OpenCV WASM belum ter-cache, otomatis beralih ke mesin JS lokal ([js/omr-engine.js](js/omr-engine.js)).

## Fitur Utama

- **Deteksi Realtime Tanpa Upload**: arahkan kamera HP ke kotak **JAWABAN (1–50)**, tunggu bingkai hijau mengunci stabil → **Nilai, Benar, Salah, Kosong** langsung tampil di Live HUD (termasuk dukungan tombol Senter/Flash HP dan tombol *Simpan & Scan Lagi* untuk memeriksa banyak lembar berturut-turut).
- **Input Kunci Jawaban Cepat**: klik bulatan A–E (5 kolom × 10 baris), **Input Kilat Teks** (`ABCDE...` atau `1.C 2.B...`), atau **Scan Kunci dari LJK Master**.
- **Rekap Nilai & Analisis Soal (`localStorage`)**: multi-ujian, 1–50 soal, KKM, skala 0–100 atau bobot custom, analisis persentase benar tiap nomor soal, **Export Excel (CSV)**, **Cetak Laporan**, serta **Backup / Restore JSON**.

## Cara Hosting di GitHub Pages

1. Unggah seluruh file proyek (`index.html`, `css/`, `js/`, `ljk/`) ke repository GitHub.
2. Buka **Settings → Pages → Build and deployment → Deploy from a branch (`main` / `/root`)**.
3. Akses lewat HTTPS (`https://<username>.github.io/<nama-repo>/`) agar izin kamera HP dan senter langsung aktif.
