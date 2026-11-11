# Usulan — aturan RAG progres untuk proyek E2E (belum dimasukkan ke DB)

Status: USULAN. Tidak ada baris yang ditulis ke `progress_rag_rules`. Menunggu keputusan reviewer.

## Latar belakang
- Sistem hanya menghitung status progres bila proyek punya aturan aktif yang disetujui reviewer (`supabase/migrations/202611050006_progress_rag_rules.sql`). Tanpa aturan: nilai tampil apa adanya, status "belum dinilai".
- Kolom RAG di workbook (sel seperti "Green") sengaja hanya bukti kutipan dan tidak pernah dibaca untuk status hitungan.
- Overview sekarang menampilkan selisih tanpa verdict (SB01 +2.27 pp, SB02 −8.25 pp, SB03 −9.25 pp).

## Sumber ambang
Rumus sel RAG pada Weekly Report (di dokumen asli):

    IF(D="","",IF(E<-0.1,"Red",IF(E<-0.05,"Amber","Green")))

dengan E = Actual − Planned (variance). Artinya: merah bila selisih < −10 poin persen, amber bila < −5, selain itu hijau.
Diverifikasi di basis data: tiap dokumen Weekly memakai tepat satu pasang ambang pada seluruh barisnya (01 Alarm 65 baris, 02 Kamera 33 + 3, 03 Kontrol Akses 33). Nilai −0.1/−0.05 saya cetak langsung untuk dokumen 01 dan 02; untuk 03 hanya terverifikasi "satu pasang", angkanya belum dicetak.

## Aturan yang diusulkan
```json
{ "rule_version": "weekly-report-sheet-v1",
  "thresholds": { "amber_below_pp": -5, "red_below_pp": -10 },
  "note": "Diturunkan dari rumus RAG pada Weekly Report subkontraktor; disetujui reviewer sebagai kebijakan proyek." }
```
Memenuhi batasan tabel: keduanya angka, antara −100 dan 100, red < amber.

## Dampak pada data W5 (16 Okt 2026)
| Dokumen | Selisih | Status |
|---|---|---|
| SB01 Alarm Kebencanaan | +2.27 pp | Hijau |
| SB02 Kamera Pengawas | −8.25 pp | Amber |
| SB03 Kontrol Akses | −9.25 pp | Amber (0.75 pp dari merah) |

## Pilihan untuk reviewer
1. **Biarkan "belum dinilai" (default, tanpa risiko).** Selisih sudah terbaca jelas; tidak ada klaim kesehatan.
2. **Setujui aturan di atas.** Overview menampilkan Hijau/Amber/Amber. Ini asumsi kebijakan yang berasal dari dokumen, bukan dari proyek; persetujuan harus eksplisit oleh pengguna dengan peran reviewer.
3. **Ambang lain** (mis. lebih ketat) bila kebijakan PMO berbeda. Hanya dua angka.

## Catatan risiko
- Aturan berlaku per proyek, satu aktif; menyetujui versi baru menggantikan yang lama dan membuat snapshot lama tidak mutakhir.
- Satu aturan memengaruhi semua dokumen, termasuk proyek lain yang rumus RAG-nya berbeda. Ambang ini tidak boleh dianggap default global (migrasi sengaja melarangnya).
- Belum diperiksa: apakah ada layar UI untuk menyetujui aturan atau hanya jalur DB/aksi. Memasukkan baris langsung ke DB memerlukan `approved_by` (profil pengguna nyata); jangan memalsukannya.
- Saat aturan aktif, hitung ulang asesmen perlu dijalankan agar Overview memuat status baru.
