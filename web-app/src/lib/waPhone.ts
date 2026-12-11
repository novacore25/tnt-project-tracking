/**
 * Helper normalisasi dan parsing nomor WhatsApp (standar 628xxx untuk Indonesia).
 * Dipakai bersama oleh API routes, Server Actions, dan matching database TNT.
 */

export interface ParsedWaInputItem {
  phone: string;
  labelName: string | null;
  raw: string;
}

/**
 * Menormalkan berbagai format nomor telepon ke format digit internasional tanpa '+' (mis. 628123456789).
 * Mengembalikan null jika input bukan nomor telepon yang valid (atau merupakan @lid).
 */
export function normalizeWaPhone(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Abaikan WhatsApp Linked ID (@lid) karena bukan nomor telepon
  if (trimmed.toLowerCase().includes('@lid')) return null;

  // Bersihkan suffix JID WA jika ada
  const withoutJid = trimmed.replace(/@(c\.us|s\.whatsapp\.net|g\.us)$/i, '');
  let digits = withoutJid.replace(/\D/g, '');

  if (!digits) return null;

  // Konversi prefix lokal Indonesia: 08xxx -> 628xxx, 8xxx -> 628xxx
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  } else if (digits.startsWith('8') && digits.length >= 9 && digits.length <= 13) {
    digits = '62' + digits;
  }

  // Validasi panjang nomor E.164 (9-15 digit)
  if (digits.length < 9 || digits.length > 15) return null;

  return digits;
}

/**
 * Mem-parsing teks tempelan massal (dari Excel, Google Sheets, atau catatan WA)
 * menjadi daftar nomor unik ter-normalisasi sambil mempertahankan urutan asli.
 */
export function parseBulkWaInput(text: string): ParsedWaInputItem[] {
  if (!text || typeof text !== 'string') return [];

  const seen = new Set<string>();
  const results: ParsedWaInputItem[] = [];

  // Pisahkan per baris atau koma/titik-koma jika satu baris berisi banyak nomor
  const lines = text
    .split(/\r?\n/)
    .flatMap((line) => {
      // Jika baris mengandung koma/titik-koma dengan beberapa nomor sekaligus, pecah
      const commaParts = line.split(/[;]/).map((s) => s.trim()).filter(Boolean);
      return commaParts.length > 1 ? commaParts : [line.trim()];
    })
    .filter(Boolean);

  for (const line of lines) {
    // Cari token nomor telepon di dalam baris (mendukung "Nama | 0812...", "Nama - +62 812...", atau nomor saja)
    const phoneMatch = line.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
    if (!phoneMatch) continue;

    const normalized = normalizeWaPhone(phoneMatch[1]);
    if (!normalized || seen.has(normalized)) continue;

    seen.add(normalized);

    // Ambil sisa teks selain nomor sebagai label nama opsional
    const remainder = line
      .replace(phoneMatch[0], ' ')
      .replace(/[\t|,:-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    results.push({
      phone: normalized,
      labelName: remainder.length >= 2 ? remainder : null,
      raw: line,
    });
  }

  return results;
}
