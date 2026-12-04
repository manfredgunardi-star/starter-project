'use strict'

const { SHEETS } = require('./row-builders')
const MAX_WORKBOOK_CELLS = 10_000_000

// Only these schema columns are dates. Never infer dates/numbers in identifiers
// or free text. Row builders already render calendar/time components in WIB.
const DATE_COLUMNS = {
  'Surat Jalan': { 0: 'date', 1: 'date', 15: 'datetime' },
  Invoice: { 1: 'date', 7: 'datetime' },
  'Biaya Tambahan': { 1: 'date', 6: 'datetime' },
  'Uang Muka': { 0: 'date', 5: 'datetime' },
  Transaksi: { 0: 'date', 7: 'datetime' },
  'Tarif Rute': { 2: 'date', 3: 'datetime' }
}

function dateSerial(value, type) {
  if (typeof value !== 'string') return null
  const pattern = type === 'datetime'
    ? /^(\d{1,2})\/(\d{1,2})\/(\d{4}),\s*(\d{2})\.(\d{2})\.(\d{2})$/
    : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
  const match = value.match(pattern)
  if (!match) return null
  const [day, month, year, hour = 0, minute = 0, second = 0] = match.slice(1).map(Number)
  if (year < 1900 || hour > 23 || minute > 59 || second > 59) return null
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const date = new Date(ms)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  // Sheets stores dates as days since 1899-12-30, with time as a day fraction.
  // UTC here is just calendar arithmetic, not another conversion from WIB.
  return (ms - Date.UTC(1899, 11, 30)) / 86_400_000
}

function columnName(count) {
  let name = ''
  for (; count > 0; count = Math.floor((count - 1) / 26)) {
    name = String.fromCharCode(65 + (count - 1) % 26) + name
  }
  return name
}

function cellData(value, dateType) {
  if (value === null || value === undefined || value === '') return {}
  if (dateType) {
    const serial = dateSerial(value, dateType)
    if (serial !== null) return { userEnteredValue: { numberValue: serial } }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Nilai angka ekspor tidak valid')
    return { userEnteredValue: { numberValue: value } }
  }
  if (typeof value === 'boolean') return { userEnteredValue: { boolValue: value } }
  // Row builders escape USER_ENTERED strings. Typed stringValue never evaluates
  // formulas, so remove only that escape prefix to preserve the displayed text.
  return { userEnteredValue: { stringValue: String(value).replace(/^'(?=[=+\-@])/, '') } }
}

async function dateFormatRequests({ sheets, spreadsheetId, name, target, rowCount }) {
  const columns = Object.entries(DATE_COLUMNS[name] || {})
  if (!rowCount || !columns.length) return []
  const grid = target.gridProperties
  const title = `'${name.replace(/'/g, "''")}'`
  const ranges = columns.filter(([column]) => Number(column) < grid.columnCount && grid.rowCount > 1)
    .map(([column]) => {
      const letter = columnName(Number(column) + 1)
      return `${title}!${letter}2:${letter}${Math.min(rowCount + 1, grid.rowCount)}`
    })
  const formats = new Map()
  if (ranges.length) {
    const response = await sheets.spreadsheets.get({
      spreadsheetId, ranges,
      fields: 'sheets(data(startRow,startColumn,rowData(values(userEnteredFormat(numberFormat),effectiveFormat(numberFormat)))))'
    })
    for (const sheet of response.data.sheets || []) {
      for (const block of sheet.data || []) {
        (block.rowData || []).forEach((row, r) => {
          (row.values || []).forEach((cell, c) => {
            const format = cell.userEnteredFormat?.numberFormat || cell.effectiveFormat?.numberFormat
            formats.set(`${(block.startRow || 0) + r},${(block.startColumn || 0) + c}`, format?.type)
          })
        })
      }
    }
  }
  const requests = []
  for (const [column, dateType] of columns) {
    const type = dateType === 'datetime' ? 'DATE_TIME' : 'DATE'
    const pattern = dateType === 'datetime' ? 'dd/mm/yyyy hh:mm:ss' : 'dd/mm/yyyy'
    let start = null
    // Group only consecutive cells needing a format; never overwrite a custom
    // compatible format between them. New grid rows have no existing format.
    for (let row = 1; row <= rowCount + 1; row++) {
      const existing = formats.get(`${row},${column}`)
      const compatible = existing === type || (type === 'DATE' && existing === 'DATE_TIME')
      const needsFormat = row <= rowCount && !compatible
      if (needsFormat && start === null) start = row
      if (!needsFormat && start !== null) {
        requests.push({ repeatCell: {
          range: { sheetId: target.sheetId, startRowIndex: start, endRowIndex: row,
            startColumnIndex: Number(column), endColumnIndex: Number(column) + 1 },
          cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
          fields: 'userEnteredFormat.numberFormat'
        } })
        start = null
      }
    }
  }
  return requests
}

function createRefreshSheet({ sheets, spreadsheetId, dryRun = false }) {
  return async function refreshSheet(name, rows) {
    const definition = SHEETS.find(sheet => sheet.name === name && name !== '_sync_log')
    if (!definition) throw new Error(`Tab ekspor tidak dikenal: ${name}`)
    const width = definition.headers.length
    if (rows.some(row => !Array.isArray(row) || row.length !== width)) {
      throw new Error(`Lebar baris ekspor tidak sesuai header: ${name}`)
    }
    console.log(`📊 Refresh "${name}": ${rows.length} baris`)
    if (dryRun) {
      console.log(`  [DRY RUN] Akan mengganti data "${name}" secara atomik mulai baris 2`)
      return
    }

    // Read fresh metadata for EVERY tab, including unmanaged sheets and growth
    // from preceding refreshes. Capacity counts allocated cells, not used cells.
    const metadata = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))'
    })
    const properties = (metadata.data.sheets || []).map(sheet => sheet.properties)
    const target = properties.find(sheet => sheet.title === name)
    if (!target?.gridProperties) throw new Error(`Grid tab tidak ditemukan: ${name}`)
    let allocated = 0
    for (const sheet of properties) {
      const grid = sheet.gridProperties
      if (!grid) continue // Non-grid sheets do not allocate cells.
      if (!Number.isInteger(grid.rowCount) || !Number.isInteger(grid.columnCount)) {
        throw new Error(`Kapasitas grid tidak diketahui: ${sheet.title}`)
      }
      allocated += grid.rowCount * grid.columnCount
    }
    const grid = target.gridProperties
    const rowCount = Math.max(grid.rowCount, rows.length + 1)
    const columnCount = Math.max(grid.columnCount, width)
    const projected = allocated + rowCount * columnCount - grid.rowCount * grid.columnCount
    if (projected > MAX_WORKBOOK_CELLS) {
      throw new Error(`Kapasitas workbook tidak cukup untuk "${name}": ${projected} > ${MAX_WORKBOOK_CELLS} sel; data lama tidak diubah`)
    }

    // Only the export-owned columns, bounded by the current grid. FORMULA keeps
    // formulas returning "" visible when determining the previous export tail.
    const previous = grid.rowCount < 2 ? { data: {} } : await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${name.replace(/'/g, "''")}'!A2:${columnName(Math.min(width, grid.columnCount))}${grid.rowCount}`,
      valueRenderOption: 'FORMULA'
    })
    const oldRowCount = previous.data.values?.length || 0
    const requests = []
    if (rowCount !== grid.rowCount || columnCount !== grid.columnCount) {
      requests.push({ updateSheetProperties: {
        properties: { sheetId: target.sheetId, gridProperties: { rowCount, columnCount } },
        fields: 'gridProperties.rowCount,gridProperties.columnCount'
      } })
    }
    if (rows.length) {
      requests.push({ updateCells: {
        range: { sheetId: target.sheetId, startRowIndex: 1, endRowIndex: rows.length + 1,
          startColumnIndex: 0, endColumnIndex: width },
        rows: rows.map(row => ({ values: row.map((value, column) => cellData(value, DATE_COLUMNS[name]?.[column])) })),
        fields: 'userEnteredValue'
      } })
    }
    if (oldRowCount > rows.length) {
      requests.push({ repeatCell: {
        range: { sheetId: target.sheetId, startRowIndex: rows.length + 1, endRowIndex: oldRowCount + 1,
          startColumnIndex: 0, endColumnIndex: width },
        cell: {}, fields: 'userEnteredValue'
      } })
    }
    requests.push(...await dateFormatRequests({ sheets, spreadsheetId, name, target, rowCount: rows.length }))
    if (!requests.length) return
    // Sheets validates and applies the entire batch atomically. Never clear or
    // grow in a separate call: a rejected write must leave the old data intact.
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } })
  }
}

module.exports = { createRefreshSheet }
