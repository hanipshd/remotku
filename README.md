# Remotku

Remote desktop sederhana seperti AnyDesk: lihat layar, kendalikan mouse dan keyboard, dan kirim file antar komputer lewat internet.

- **Versi web (untuk mengendalikan, tanpa instal):** https://hanipshd.github.io/remotku/
- **Aplikasi Mac (untuk dikendalikan):** halaman [Releases](https://github.com/hanipshd/remotku/releases/latest)

## Cara pakai

1. **Di MacBook:** pasang Remotku dari halaman Releases (langkah lengkap ada di sana), buka, lalu beri izin **Screen Recording** dan **Accessibility**. Catat **ID** dan **kata sandi** (klik "Lihat").
2. **Di Windows:** buka https://hanipshd.github.io/remotku/ di Chrome atau Edge, isi ID dan kata sandi tadi, klik **Hubungkan**.

Di layar pengendali:

- **Ctrl = ⌘ Cmd** (aktif otomatis): Ctrl+C di Windows menjadi ⌘C di Mac.
- Tombol **⌘ Tab**, **⌘ Spasi**, **⌘ Q** untuk pintasan Mac.
- **Kirim file** atau seret file ke jendela. File dari Mac diunduh oleh browser; file dari Windows masuk ke folder **Downloads** di Mac.
- **Layar penuh** disarankan di versi web: tanpa layar penuh, sebagian pintasan (misalnya Ctrl+W, Ctrl+T) ditangkap browser, bukan dikirim ke Mac.

Mac harus menyala, sudah login, dan Remotku terbuka.

## Bila tidak bisa tersambung

Isi server TURN di **Pengaturan lanjutan** pada **kedua** sisi (aplikasi Mac dan versi web), misalnya dari Open Relay milik Metered:

- Server TURN: `turn:standard.relay.metered.ca:80` (atau `turn:standard.relay.metered.ca:443?transport=tcp`)
- Nama pengguna dan kata sandi: dari dashboard Metered

Pengaturan versi web tersimpan di browser itu saja.

## Keamanan

- Siapa pun yang tahu ID **dan** kata sandi bisa mengendalikan Mac Anda sepenuhnya. Klik **Ganti** bila kata sandi pernah terlihat orang lain, dan tutup Remotku bila tidak dipakai.
- Kata sandi tidak dikirim lewat jaringan (challenge-response HMAC); 5 kali salah mengunci percobaan selama 5 menit.
- Layar, input, dan file dienkripsi WebRTC (DTLS) dan tidak melewati server sinyal.

## Untuk pengembang

```
npm install
npm start          # jalankan aplikasi desktop
npm run dist:mac   # bangun .dmg Mac Intel (di macOS)
```

Setiap push ke `main` otomatis menerbitkan versi web ke GitHub Pages dan membangun aplikasi Mac ke Releases (lihat `.github/workflows`). Naikkan `version` di `package.json` untuk membuat rilis baru.

| File | Isi |
|---|---|
| `main.js` | Jendela, pengaturan, izin macOS, injeksi mouse/keyboard, verifikasi sandi, penyimpanan file |
| `preload.js` | Jembatan antara tampilan dan proses utama |
| `renderer/app.js` | Koneksi WebRTC (PeerJS), sesi host/pengendali, transfer file |
| `renderer/web-shim.js` | Pengganti fitur desktop saat dibuka di browser |
