import { doc, runTransaction } from 'firebase/firestore';
import { db, ensureAuthed } from '../config/firebase-config.js';
import { resolveSuratJalanDocRef, sanitizeForFirestore } from '../firestoreService.js';
import { selectVisibleInvoices } from '../utils/invoiceDedupe.js';
import { findMislabeledSJ } from '../utils/invoiceSJLinks.js';

const pickInvoiceFields = (sj) => ({
  statusInvoice: sj.statusInvoice ?? null,
  invoiceId: sj.invoiceId ?? null,
  invoiceNo: sj.invoiceNo ?? null,
});

/** Satu invoice = satu transaksi. Mengembalikan jumlah SJ yang diperbaiki. */
const repairOneInvoice = async (invoiceId, sjIds, user) => {
  const refs = (await Promise.all(sjIds.map((id) => resolveSuratJalanDocRef(db, id)))).filter(Boolean);

  return runTransaction(db, async (tx) => {
    const readInvoice = async (col) => {
      const snap = await tx.get(doc(db, col, String(invoiceId)));
      return snap.exists() ? [{ ...snap.data(), id: invoiceId }] : [];
    };
    const [primary, legacy, snaps] = await Promise.all([
      readInvoice('invoice'),
      readInvoice('invoices'),
      Promise.all(refs.map((ref) => tx.get(ref))),
    ]);

    // Daftar di layar bisa basi, jadi syaratnya diperiksa ulang pada data server.
    const invoices = selectVisibleInvoices(primary, legacy);
    const active = snaps
      .map((snap, i) => ({ ref: refs[i], sj: { ...snap.data(), id: snap.data()?.id || refs[i].id } }))
      .filter(({ sj }, i) => snaps[i].exists() && !sj.deletedAt && sj.isActive !== false);
    const valid = new Set(findMislabeledSJ(invoices, active.map(({ sj }) => sj)).map(({ sj }) => sj.id));
    const targets = active.filter(({ sj }) => valid.has(sj.id));

    const nowIso = new Date().toISOString();
    const who = user.name || user.username || 'system';
    for (const { ref, sj } of targets) {
      const after = { statusInvoice: 'terinvoice', invoiceId, invoiceNo: invoices[0].noInvoice };
      tx.update(ref, sanitizeForFirestore({ ...after, updatedAt: nowIso, updatedBy: who }));
      const logId = `LOG-REPAIR-INV-${sj.id}-${Date.now()}`;
      tx.set(doc(db, 'history_log', logId), sanitizeForFirestore({
        id: logId,
        action: 'repair_status_invoice',
        suratJalanId: sj.id,
        suratJalanNo: sj.nomorSJ || '',
        details: { before: pickInvoiceFields(sj), after },
        timestamp: nowIso,
        user: who,
        userRole: user.role,
        isActive: true,
      }));
    }
    return targets.length;
  });
};

/**
 * Tandai SJ sebagai 'terinvoice' sesuai invoice aktif yang memuatnya. Dokumen
 * invoice hanya dibaca. Aman diulang: SJ yang sudah benar dilewati. Berhenti pada
 * kegagalan pertama (mis. kuota habis), dan invoice yang sudah selesai tetap tersimpan.
 * @param {Array<{sj: Object, invoice: Object}>} items hasil findMislabeledSJ
 * @returns {Promise<{repaired: number, skipped: number, error: Error|null}>}
 */
export async function repairSJInvoiceStatus(items, user) {
  if (user?.role !== 'superadmin') throw new Error('Hanya Super Admin yang bisa memperbaiki status SJ.');
  await ensureAuthed();

  const sjIdsByInvoice = new Map();
  for (const { sj, invoice } of items) {
    sjIdsByInvoice.set(invoice.id, [...(sjIdsByInvoice.get(invoice.id) || []), sj.id]);
  }

  let repaired = 0;
  let skipped = 0;
  for (const [invoiceId, sjIds] of sjIdsByInvoice) {
    try {
      const count = await repairOneInvoice(invoiceId, sjIds, user);
      repaired += count;
      skipped += sjIds.length - count;
    } catch (error) {
      return { repaired, skipped, error };
    }
  }
  return { repaired, skipped, error: null };
}
