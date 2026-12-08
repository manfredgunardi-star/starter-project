import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Service worker menyajikan versi lama pada pembukaan pertama setelah deploy, lalu
 * mengunduh versi baru di belakang layar. Tanpa banner ini, halaman terus menjalankan
 * kode lama sampai kebetulan dimuat ulang. Sengaja tidak memuat ulang otomatis supaya
 * isian form yang belum disimpan tidak hilang.
 */
export default function UpdateBanner() {
  const [updated, setUpdated] = useState(false);
  useRegisterSW({
    onNeedReload: () => setUpdated(true),
    // Tab yang dibiarkan terbuka seharian juga perlu tahu ada versi baru.
    onRegisteredSW: (_url, registration) => {
      if (registration) setInterval(() => registration.update().catch(() => {}), CHECK_INTERVAL_MS);
    },
  });

  if (!updated) return null;

  return (
    <div
      role="alert"
      className="sticky top-0 z-[60] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 bg-blue-600 py-2 px-4 text-white text-sm font-semibold shadow-lg"
    >
      <span>Versi baru tersedia. Simpan pekerjaan Anda, lalu muat ulang.</span>
      <button
        onClick={() => window.location.reload()}
        className="flex items-center gap-2 rounded-full bg-white px-4 py-1 text-blue-700 hover:bg-blue-50 transition"
      >
        <RefreshCw className="w-4 h-4" aria-hidden="true" />
        Muat ulang
      </button>
    </div>
  );
}
