import { useMemo, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { findMislabeledSJ } from '../utils/invoiceSJLinks.js';
import { repairSJInvoiceStatus } from '../services/sjInvoiceRepairService.js';

/** Kartu Super Admin; hanya tampil bila ada SJ di invoice aktif yang masih berstatus "belum". */
export default function SJStatusRepair({ invoiceList, suratJalanList, currentUser, onNotify }) {
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => findMislabeledSJ(invoiceList, suratJalanList), [invoiceList, suratJalanList]);

  if (items.length === 0) return null;

  const groups = new Map();
  for (const { sj, invoice } of items) {
    if (!groups.has(invoice.id)) groups.set(invoice.id, { invoice, nomorSJ: [] });
    groups.get(invoice.id).nomorSJ.push(sj.nomorSJ);
  }

  const handleRepair = async () => {
    setBusy(true);
    try {
      const { repaired, skipped, error } = await repairSJInvoiceStatus(items, currentUser);
      const lines = [`${error ? '⚠️' : '✅'} ${repaired} Surat Jalan ditandai terinvoice.`];
      if (skipped > 0) lines.push(`${skipped} dilewati karena datanya sudah berubah atau tidak ditemukan.`);
      if (error) {
        console.error('[SJStatusRepair] gagal:', error);
        lines.push(`Berhenti sebelum selesai: ${error.message}`, 'Yang sudah diperbaiki tetap tersimpan. Coba lagi nanti untuk sisanya.');
      }
      onNotify(lines.join('\n\n'));
    } catch (error) {
      console.error('[SJStatusRepair] gagal:', error);
      onNotify(`⚠️ Status SJ tidak diubah: ${error.message}`);
    } finally {
      setBusy(false);
      setShowPreview(false);
    }
  };

  return (
    <div className="bg-amber-50 border border-amber-300 rounded-lg shadow-md p-3 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <AlertCircle className="w-5 h-5 mt-0.5 text-amber-600 flex-shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold text-amber-900">
              {items.length} Surat Jalan berstatus &quot;belum&quot;, padahal sudah ada di invoice
            </p>
            <p className="text-sm text-amber-800">Tersebar di {groups.size} invoice. Nilai invoice tidak akan diubah.</p>
          </div>
        </div>
        {!showPreview && (
          <button
            onClick={() => setShowPreview(true)}
            className="bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-lg font-medium transition"
          >
            Perbaiki status SJ
          </button>
        )}
      </div>

      {showPreview && (
        <div className="mt-4">
          <div className="max-h-80 overflow-y-auto bg-white border border-amber-200 rounded-lg">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-amber-100 text-left text-amber-900">
                <tr>
                  <th className="px-3 py-2">Invoice</th>
                  <th className="px-3 py-2">Jumlah</th>
                  <th className="px-3 py-2">Nomor SJ yang ditandai terinvoice</th>
                </tr>
              </thead>
              <tbody>
                {[...groups.values()].map(({ invoice, nomorSJ }) => (
                  <tr key={invoice.id} className="border-t border-amber-100 align-top text-gray-800">
                    <td className="px-3 py-2 font-semibold whitespace-nowrap">{invoice.noInvoice}</td>
                    <td className="px-3 py-2">{nomorSJ.length}</td>
                    <td className="px-3 py-2">{nomorSJ.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-3 mt-4">
            <button
              onClick={() => setShowPreview(false)}
              disabled={busy}
              className="bg-gray-200 hover:bg-gray-300 disabled:opacity-50 text-gray-800 px-4 py-2 rounded-lg font-medium transition"
            >
              Batal
            </button>
            <button
              onClick={handleRepair}
              disabled={busy}
              className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg font-medium transition"
            >
              {busy ? 'Memperbaiki...' : `Tandai ${items.length} SJ terinvoice`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
