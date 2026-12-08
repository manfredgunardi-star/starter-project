/**
 * Hubungan invoice ↔ Surat Jalan. `invoices` selalu daftar invoice AKTIF
 * (lihat selectVisibleInvoices). Acuannya suratJalanIds di invoice, bukan
 * statusInvoice di SJ: yang terakhir hanya salinan dan bisa tidak sinkron.
 */

const findInvoiceOfSJ = (invoices, sjId) =>
  invoices.find((inv) => (inv?.suratJalanIds || []).includes(sjId));

/** SJ yang sudah dimuat invoice aktif, beserta nomor invoice-nya. */
export const findInvoicedSJ = (invoices, sjIds) =>
  sjIds.flatMap((sjId) => {
    const invoice = findInvoiceOfSJ(invoices, sjId);
    return invoice ? [{ sjId, noInvoice: invoice.noInvoice }] : [];
  });

/**
 * Patch per SJ saat sebuah invoice dihapus. SJ yang masih dimuat invoice aktif
 * lain (mis. salinan ganda) dialihkan ke invoice itu; melepasnya jadi 'belum'
 * membuat SJ bisa ditagih dua kali.
 * @returns {Map<string, {statusInvoice, invoiceId, invoiceNo}>}
 */
export const buildReleasePatches = (invoices, deletedInvoiceId) => {
  const deleted = invoices.find((inv) => inv.id === deletedInvoiceId);
  const remaining = invoices.filter((inv) => inv.id !== deletedInvoiceId);
  return new Map((deleted?.suratJalanIds || []).map((sjId) => {
    const holder = findInvoiceOfSJ(remaining, sjId);
    return [sjId, holder
      ? { statusInvoice: 'terinvoice', invoiceId: holder.id, invoiceNo: holder.noInvoice }
      : { statusInvoice: 'belum', invoiceId: null, invoiceNo: null }];
  }));
};

/** Jalankan satu aksi pada satu waktu; panggilan selama aksi berjalan diabaikan. */
export const createInFlightGuard = () => {
  let busy = false;
  return async (action) => {
    if (busy) return undefined;
    busy = true;
    try {
      return await action();
    } finally {
      busy = false;
    }
  };
};
