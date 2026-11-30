import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, test, vi } from 'vitest';

/**
 * public/kirim-jawaban.js berjalan di peramban, di dalam iframe pemutar H5P.
 * Di sini ia dijalankan di atas lingkungan buatan: cukup `document`, `H5P`,
 * dan `fetch` palsu untuk menekan tombol Kirim dan melihat apa yang dikirim.
 *
 * Yang diuji adalah keputusannya, bukan tampilannya — nilai mana yang berakhir
 * di /api/xapi untuk tiap bentuk tipe konten.
 */
const SKRIP = readFileSync(join(process.cwd(), 'public', 'kirim-jawaban.js'), 'utf8');

function tombolPalsu() {
  return {
    disabled: false,
    textContent: '',
    penangan: [] as ((...a: unknown[]) => void)[],
    addEventListener(_: string, f: (...a: unknown[]) => void) {
      this.penangan.push(f);
    },
  };
}

function jalankan(inst: Record<string, unknown>) {
  const tombol = tombolPalsu();
  const keterangan = { textContent: '', style: { color: '' } };
  const kiriman: unknown[] = [];

  const fetchPalsu = vi.fn((_url: string, opsi: { body: string }) => {
    kiriman.push(JSON.parse(opsi.body));
    return Promise.resolve({ ok: true });
  });

  const konteks: Record<string, unknown> = {
    H5P: { instances: [inst], externalDispatcher: { on: () => {} } },
    document: {
      readyState: 'complete',
      getElementById: (id: string) =>
        id === 'tombol-kirim' ? tombol : id === 'ket-kirim' ? keterangan : null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild: () => {} },
      addEventListener: () => {},
    },
    fetch: fetchPalsu,
    // Pemantau instance tidak diuji di sini; biarkan tidak pernah berdetak.
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  };
  konteks.window = konteks;
  (konteks as { window: Record<string, unknown> }).window.parent = konteks;
  (konteks as { window: Record<string, unknown> }).window.location = {
    href: '',
    origin: 'https://contoh.test',
  };

  createContext(konteks);
  runInContext(SKRIP, konteks);

  return {
    klik: () => tombol.penangan.forEach((f) => f()),
    kiriman,
  };
}

/** Tipe seperti H5P.ImageSequencing: nilainya baru lahir saat Check ditekan. */
function sequencingPalsu() {
  const inst = {
    skor: 0,
    dinilai: false,
    getAnswerGiven: () => true,
    getScore() {
      return this.skor;
    },
    getMaxScore: () => 6,
    gameSubmitted() {
      this.dinilai = true;
      this.skor = 6;
    },
    getXAPIData() {
      return {
        statement: {
          result: { score: { raw: this.skor, max: 6 } },
        },
      };
    },
  };
  return inst;
}

test('tipe yang menilai saat Check ditekan tetap mengirim nilai sebenarnya', () => {
  const inst = sequencingPalsu();
  const { klik, kiriman } = jalankan(inst as unknown as Record<string, unknown>);

  klik();

  expect(inst.dinilai).toBe(true);
  expect(kiriman).toHaveLength(1);
  expect((kiriman[0] as { statement: { result: { score: { raw: number } } } }).statement.result
    .score.raw).toBe(6);
});

test('tipe yang nilainya hidup terus tidak diambil alih', () => {
  // Find the Words menghitung numFound terus-menerus. Memanggil fungsi
  // penilaiannya tidak perlu, dan tidak boleh diam-diam mengubah apa pun.
  const inst = {
    dinilai: false,
    getAnswerGiven: () => true,
    getScore: () => 3,
    getMaxScore: () => 6,
    gameSubmitted() {
      this.dinilai = true;
    },
    getXAPIData: () => ({ statement: { result: { score: { raw: 3, max: 6 } } } }),
  };

  const { klik, kiriman } = jalankan(inst as unknown as Record<string, unknown>);
  klik();

  expect(inst.dinilai).toBe(false);
  expect((kiriman[0] as { statement: { result: { score: { raw: number } } } }).statement.result
    .score.raw).toBe(3);
});

test('peserta yang belum menjawab sama sekali tidak dipaksa dinilai', () => {
  const inst = {
    dinilai: false,
    getAnswerGiven: () => false,
    getScore: () => 0,
    getMaxScore: () => 6,
    gameSubmitted() {
      this.dinilai = true;
    },
    getXAPIData: () => ({ statement: { result: { score: { raw: 0, max: 6 } } } }),
  };

  const { klik, kiriman } = jalankan(inst as unknown as Record<string, unknown>);
  klik();

  expect(inst.dinilai).toBe(false);
  expect((kiriman[0] as { statement: { result: { score: { raw: number } } } }).statement.result
    .score.raw).toBe(0);
});

test('pernyataan yang dikirim selalu bertanda tuntas di tingkat teratas', () => {
  // Server hanya menerima nilai dari pernyataan 'completed' tanpa induk.
  const { klik, kiriman } = jalankan(
    sequencingPalsu() as unknown as Record<string, unknown>,
  );
  klik();

  const s = (kiriman[0] as { statement: { verb: { display: Record<string, string> } } }).statement;
  expect(s.verb.display['en-US']).toBe('completed');
});
