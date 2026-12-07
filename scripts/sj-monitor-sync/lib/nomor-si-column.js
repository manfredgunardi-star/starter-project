'use strict'

const COLUMN_INDEX = 15 // P, di antara "Status Invoice" dan "Waktu Sync (WIB)"

/**
 * Migrasi sekali jalan untuk tab "Surat Jalan" yang dibuat sebelum ada kolom
 * "Nomor SI". Kolom DISISIPKAN (bukan header ditimpa) supaya format, kolom
 * catatan di kanan, dan formula tab lain yang merujuk kolom P ikut bergeser.
 * Sesudahnya P1 bukan lagi "Waktu Sync (WIB)", jadi run berikutnya no-op.
 */
async function ensureNomorSIColumn({ sheets, spreadsheetId, header, dryRun = false }) {
  if (header[COLUMN_INDEX] !== 'Waktu Sync (WIB)') return false
  if (dryRun) {
    console.log('  [DRY RUN] Akan menyisipkan kolom "Nomor SI" di sheet: Surat Jalan')
    return false
  }

  const res = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets(properties(sheetId,title))' })
  const { sheetId } = res.data.sheets.find(sheet => sheet.properties.title === 'Surat Jalan').properties
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests: [
      { insertDimension: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: COLUMN_INDEX, endIndex: COLUMN_INDEX + 1 },
        inheritFromBefore: true
      } },
      { updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: COLUMN_INDEX },
        rows: [{ values: [{ userEnteredValue: { stringValue: 'Nomor SI' } }] }],
        fields: 'userEnteredValue'
      } }
    ] }
  })
  console.log('  📋 Kolom "Nomor SI" disisipkan ke sheet: Surat Jalan')
  return true
}

module.exports = { ensureNomorSIColumn }
