# PeriksaLJK — Pemeriksa Lembar Jawaban Komputer (A–E)

Aplikasi web statis untuk memeriksa Lembar Jawaban Komputer (LJK) pilihan **A, B, C, D, E** (hingga 50 soal) secara otomatis langsung di browser — **tanpa backend**, menyimpan data di `localStorage`, dan siap di-hosting langsung di **GitHub Pages**.

Template koordinat dikalibrasi khusus berdasarkan contoh `ljk/ljk.png` (LJK 50 soal A–E dengan kotak fiducial biru, kolom Nama Peserta, Nomor Peserta, dan Paket Soal).

## Fitur Utama

- **Input Kunci Jawaban Cepat**:
  - Klik langsung bulatan `A–E` (tata letak 5 kolom × 10 baris seperti LJK asli).
  - **Input Kilat Teks** (tempel urutan huruf `ABCDE...` atau bernomor `1.A 2.B...`).
  - **Scan Kunci dari LJK Master** (cukup hitamkan 1 lembar LJK kunci lalu scan).
- **Scan & Langsung Muncul Hasilnya**:
  - **Kamera Langsung** (HP/laptop dengan bingkai panduan live) atau **Upload Foto / Hasil Scanner** (mendukung 1 lembar maupun **Batch banyak lembar sekaligus**).
  - **2 Mode Scan**: *LJK Utuh (A4)* (otomatis membaca Nama Peserta, Nomor Peserta, Paket Soal, dan 50 Jawaban) atau *Kotak Jawaban (1–50)* (lebih dekat & tajam saat memakai kamera HP).
  - **Blue-Channel Drop-Out OMR**: cetakan tinta biru LJK disaring otomatis sehingga arsiran pensil 2B terbaca sangat kontras; tetap mendukung LJK fotokopi hitam-putih.
  - **Kalibrasi 4 Sudut Interaktif & Koreksi Manual**: geser 4 pin sudut jika foto miring, atur sensitivitas pensil, atau klik nomor soal untuk koreksi cepat.
  - **Tombol Uji Demo LJK**: simulasi arsiran pensil 2B pada `ljk/ljk.png` untuk mencoba aplikasi secara instan.
- **Rekap Nilai & Analisis Butir Soal (`localStorage`)**:
  - Multi-ujian, pengaturan jumlah soal (1–50), KKM, serta skala 0–100 atau bobot Benar/Salah/Kosong.
  - Statistik kelas (Rata-rata, Tertinggi/Terendah, Ketuntasan KKM) dan Analisis Butir Soal.
  - Export **Excel (CSV)**, **Cetak Laporan**, serta **Backup / Restore JSON**.

## Cara Hosting di GitHub Pages

1. Buat repository baru di GitHub dan unggah seluruh file proyek ini (`index.html`, `css/`, `js/`, `ljk/`).
2. Buka tab **Settings → Pages** pada repository GitHub Anda.
3. Pada bagian **Build and deployment**, pilih **Source: Deploy from a branch**, pilih branch `main` dan folder `/ (root)`, lalu klik **Save**.
4. Tunggu ±1 menit, aplikasi langsung bisa diakses via HTTPS (`https://<username>.github.io/<nama-repo>/`) termasuk akses kamera HP secara langsung.

## Menjalankan Secara Lokal

Karena aplikasi memakai ES Modules (`type="module"`), jalankan server statis lokal (misalnya):

```bash
npx serve .
# atau
python -m http.server 8000
```

Lalu buka `http://localhost:8000` di browser.
