import { describe, it, expect, vi, beforeEach } from 'vitest';

// Firestore tiruan: key "koleksi/id" → data dokumen.
let store;
let failOn;
const refOf = (col, id) => ({ key: `${col}/${id}` });
vi.mock('firebase/firestore', () => ({
  doc: (_db, col, id) => refOf(col, id),
  runTransaction: async (_db, fn) => {
    const writes = [];
    const result = await fn({
      get: async (ref) => {
        if (ref.key === failOn) throw new Error('Quota exceeded.');
        return { exists: () => store.has(ref.key), data: () => store.get(ref.key) };
      },
      update: (ref, data) => writes.push([ref.key, { ...store.get(ref.key), ...data }]),
      set: (ref, data) => writes.push([ref.key, data]),
    });
    writes.forEach(([key, data]) => store.set(key, data));
    return result;
  },
}));
vi.mock('../../config/firebase-config.js', () => ({ db: {}, ensureAuthed: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../firestoreService.js', () => ({
  sanitizeForFirestore: (x) => x,
  resolveSuratJalanDocRef: async (_db, id) => (store.has(`surat_jalan/${id}`) ? refOf('surat_jalan', id) : null),
}));

import { repairSJInvoiceStatus } from '../sjInvoiceRepairService.js';

const inv = (id, sjIds, extra) => ({ id, noInvoice: `NO-${id}`, totalHarga: 1000, suratJalanIds: sjIds, isActive: true, ...extra });
const sj = (id) => ({ id, nomorSJ: `N-${id}`, status: 'terkirim', statusInvoice: 'belum', invoiceId: null, invoiceNo: null, qtyBongkar: 10 });
const user = { name: 'Admin', role: 'superadmin' };
const item = (sjId, invId) => ({ sj: store.get(`surat_jalan/${sjId}`) || sj(sjId), invoice: { id: invId } });
const logs = () => [...store].filter(([key]) => key.startsWith('history_log/')).map(([, data]) => data);

beforeEach(() => {
  failOn = null;
  store = new Map([
    ['invoice/I1', inv('I1', ['A', 'B'])],
    ['invoices/I2', inv('I2', ['C'])], // koleksi legacy
    ...['A', 'B', 'C'].map((id) => [`surat_jalan/${id}`, sj(id)]),
  ]);
});

describe('repairSJInvoiceStatus', () => {
  it('menandai SJ sesuai invoice aktifnya, mencatat riwayat, dan tidak menyentuh invoice', async () => {
    const before = structuredClone([store.get('invoice/I1'), store.get('invoices/I2')]);
    const result = await repairSJInvoiceStatus([item('A', 'I1'), item('B', 'I1'), item('C', 'I2')], user);

    expect(result).toEqual({ repaired: 3, skipped: 0, error: null });
    expect(store.get('surat_jalan/A')).toMatchObject({ statusInvoice: 'terinvoice', invoiceId: 'I1', invoiceNo: 'NO-I1', updatedBy: 'Admin', qtyBongkar: 10 });
    expect(store.get('surat_jalan/C')).toMatchObject({ statusInvoice: 'terinvoice', invoiceId: 'I2', invoiceNo: 'NO-I2' });
    expect([store.get('invoice/I1'), store.get('invoices/I2')]).toEqual(before);
    expect(logs()).toHaveLength(3);
    expect(logs()[0]).toMatchObject({
      action: 'repair_status_invoice', suratJalanId: 'A', user: 'Admin',
      details: { before: { statusInvoice: 'belum' }, after: { statusInvoice: 'terinvoice', invoiceId: 'I1' } },
    });
  });

  it('memeriksa ulang data server: invoice yang sudah dihapus atau SJ yang sudah benar dilewati', async () => {
    store.set('invoice/I1', inv('I1', ['A', 'B'], { isActive: false, deletedAt: 'x' }));
    store.set('surat_jalan/C', { ...sj('C'), statusInvoice: 'terinvoice', invoiceId: 'I2' });
    const result = await repairSJInvoiceStatus([item('A', 'I1'), item('C', 'I2')], user);
    expect(result).toEqual({ repaired: 0, skipped: 2, error: null });
    expect(store.get('surat_jalan/A').statusInvoice).toBe('belum');
    expect(logs()).toHaveLength(0);
  });

  it('SJ yang tidak ditemukan atau sudah dikeluarkan dari invoice dilewati', async () => {
    store.set('invoice/I1', inv('I1', ['A', 'HILANG']));
    const result = await repairSJInvoiceStatus([item('A', 'I1'), item('B', 'I1'), item('HILANG', 'I1')], user);
    expect(result).toEqual({ repaired: 1, skipped: 2, error: null });
    expect(store.get('surat_jalan/B').statusInvoice).toBe('belum');
  });

  it('berhenti saat gagal dan melaporkan yang sudah selesai', async () => {
    failOn = 'invoices/I2';
    const result = await repairSJInvoiceStatus([item('A', 'I1'), item('C', 'I2')], user);
    expect(result).toMatchObject({ repaired: 1, skipped: 0 });
    expect(result.error.message).toBe('Quota exceeded.');
  });

  it('menolak selain superadmin', async () => {
    await expect(repairSJInvoiceStatus([item('A', 'I1')], { role: 'admin_invoice' })).rejects.toThrow(/Super Admin/);
    expect(store.get('surat_jalan/A').statusInvoice).toBe('belum');
  });
});
