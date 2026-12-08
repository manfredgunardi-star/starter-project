import { describe, it, expect } from 'vitest';
import { buildReleasePatches, createInFlightGuard, findInvoicedSJ, findMislabeledSJ } from '../invoiceSJLinks.js';

const twinA = { id: 'INV-1', noInvoice: 'TMP-SI1308/2026', suratJalanIds: ['SJ-1', 'SJ-2'] };
const twinB = { id: 'INV-2', noInvoice: 'TMP-SI1308/2026', suratJalanIds: ['SJ-1', 'SJ-2'] };
const released = { statusInvoice: 'belum', invoiceId: null, invoiceNo: null };

describe('createInFlightGuard', () => {
  it('klik berulang selama simpan berjalan hanya menyimpan satu kali', async () => {
    const run = createInFlightGuard();
    let saves = 0;
    let finish;
    const save = () => { saves += 1; return new Promise((resolve) => { finish = resolve; }); };
    const first = run(save);
    for (let i = 0; i < 13; i += 1) await run(save);
    expect(saves).toBe(1);
    finish();
    await first;
    run(save);
    expect(saves).toBe(2);
  });

  it('terbuka lagi setelah simpan gagal supaya bisa dicoba ulang', async () => {
    const run = createInFlightGuard();
    await expect(run(() => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    await expect(run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });
});

describe('findInvoicedSJ', () => {
  it('menemukan SJ yang sudah ada di invoice, apa pun statusInvoice-nya', () => {
    expect(findInvoicedSJ([twinA], ['SJ-2', 'SJ-9'])).toEqual([{ sjId: 'SJ-2', noInvoice: 'TMP-SI1308/2026' }]);
    expect(findInvoicedSJ([twinA], ['SJ-9'])).toEqual([]);
  });

  it('invoice tanpa suratJalanIds tidak membuat error', () => {
    expect(findInvoicedSJ([{ id: 'X' }], ['SJ-1'])).toEqual([]);
  });
});

describe('buildReleasePatches', () => {
  it('menghapus satu salinan: SJ tetap terinvoice dan menunjuk salinan yang tersisa', () => {
    const held = { statusInvoice: 'terinvoice', invoiceId: 'INV-2', invoiceNo: 'TMP-SI1308/2026' };
    expect([...buildReleasePatches([twinA, twinB], 'INV-1')]).toEqual([['SJ-1', held], ['SJ-2', held]]);
  });

  it('menghapus invoice terakhir: SJ dilepas', () => {
    expect([...buildReleasePatches([twinB], 'INV-2')]).toEqual([['SJ-1', released], ['SJ-2', released]]);
  });

  it('hanya SJ yang masih dipegang invoice lain yang dipertahankan', () => {
    const other = { id: 'INV-3', noInvoice: 'TMP-SI765/2026', suratJalanIds: ['SJ-2'] };
    const patches = buildReleasePatches([twinA, other], 'INV-1');
    expect(patches.get('SJ-1')).toEqual(released);
    expect(patches.get('SJ-2')).toEqual({ statusInvoice: 'terinvoice', invoiceId: 'INV-3', invoiceNo: 'TMP-SI765/2026' });
  });
});

describe('findMislabeledSJ', () => {
  const sj = (id, extra) => ({ id, nomorSJ: id, status: 'terkirim', statusInvoice: 'belum', ...extra });

  it('hanya SJ terkirim yang ada di invoice aktif tetapi belum ditandai terinvoice', () => {
    const list = [
      sj('SJ-1'),
      sj('SJ-2', { statusInvoice: 'terinvoice', invoiceId: 'INV-1' }),
      sj('SJ-3'), // tidak ada di invoice mana pun: memang belum ditagih
    ];
    expect(findMislabeledSJ([twinA], list)).toEqual([{ sj: list[0], invoice: twinA }]);
  });

  it('status kosong dihitung, SJ gagal tidak', () => {
    const list = [sj('SJ-1', { statusInvoice: undefined }), sj('SJ-2', { status: 'gagal' })];
    expect(findMislabeledSJ([twinA], list).map((x) => x.sj.id)).toEqual(['SJ-1']);
  });
});
