'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRefreshSheet } = require('../lib/refresh-sheet')
const { SHEETS } = require('../lib/row-builders')

// In-memory Sheets mock: all mutations are staged, then either the whole batch
// commits or the API rejects it. No ADC, Firestore, or real spreadsheet access.
function fixture({ name = 'Surat Jalan', rowCount = 10000, columnCount = 26,
  oldRows = 5, otherCells = 0, reject = false } = {}) {
  const width = SHEETS.find(sheet => sheet.name === name).headers.length
  let state = {
    rowCount, columnCount,
    cells: new Map(Array.from({ length: (oldRows + 1) * width }, (_, i) =>
      [`${Math.floor(i / width)},${i % width}`, { stringValue: i < width ? 'HEADER' : 'OLD' }])),
    formats: { header: 'bold', data: 'currency', tail: 'borders' }
  }
  // Content outside the export rectangle must survive.
  state.cells.set(`1,${width}`, { stringValue: 'SIDE NOTE' })
  state.cells.set(`9000,${width}`, { formulaValue: '=1+1' })
  const batches = []
  const reads = []
  const api = { spreadsheets: {
    get: async () => ({ data: { sheets: [
      { properties: { sheetId: 7, title: name, gridProperties: {
        rowCount: state.rowCount, columnCount: state.columnCount } } },
      { properties: { sheetId: 8, title: 'Unmanaged', gridProperties: {
        rowCount: 1, columnCount: otherCells } } }
    ] } }),
    values: { get: async request => {
      reads.push(request)
      let last = 0
      for (const key of state.cells.keys()) {
        const [row, column] = key.split(',').map(Number)
        if (row >= 1 && column < width) last = Math.max(last, row)
      }
      return { data: { values: Array.from({ length: last }, () => ['OLD']) } }
    } },
    batchUpdate: async request => {
      batches.push(request)
      const next = structuredClone(state)
      for (const operation of request.requestBody.requests) {
        if (operation.updateSheetProperties) {
          Object.assign(next, operation.updateSheetProperties.properties.gridProperties)
          continue
        }
        const update = operation.updateCells || operation.repeatCell
        assert.ok(update, 'no insert, append, delete, or other destructive request')
        assert.equal(update.fields, 'userEnteredValue')
        const range = update.range
        assert.equal(range.sheetId, 7)
        assert.ok(range.startRowIndex >= 1, 'header must not be touched')
        assert.equal(range.endColumnIndex, width)
        assert.ok(range.endRowIndex <= next.rowCount)
        for (let r = range.startRowIndex; r < range.endRowIndex; r++) {
          for (let c = range.startColumnIndex; c < range.endColumnIndex; c++) {
            const value = operation.updateCells
              ? update.rows[r - range.startRowIndex].values[c].userEnteredValue
              : update.cell.userEnteredValue
            if (value) next.cells.set(`${r},${c}`, value)
            else next.cells.delete(`${r},${c}`)
          }
        }
      }
      if (reject) throw new Error('Sheets rejected batch: capacity / invalid request')
      state = next
      return { data: {} }
    }
  } }
  return {
    refresh: createRefreshSheet({ sheets: api, spreadsheetId: 'mock-only' }),
    snapshot: () => structuredClone(state), batches, reads, width, api
  }
}

const exportRows = (count, width) => Array.from({ length: count }, (_, i) =>
  Array.from({ length: width }, (_, j) => j === 0 ? `NEW-${i}` : j))

test('4473 rows on restored 10000-row tab overwrite in place on repeated syncs', async () => {
  const f = fixture({ oldRows: 4500, otherCells: 9_740_000 }) // workbook exactly full
  const before = f.snapshot()
  const rows = exportRows(4473, f.width)
  await f.refresh('Surat Jalan', rows)
  const first = f.snapshot()
  await f.refresh('Surat Jalan', rows)
  assert.deepEqual(f.snapshot(), first)
  assert.equal(first.rowCount, 10000)
  assert.equal(first.cells.get('4473,0').stringValue, 'NEW-4472')
  assert.equal(first.cells.has('4474,0'), false)
  assert.deepEqual(first.formats, before.formats)
  assert.deepEqual(first.cells.get('0,0'), before.cells.get('0,0'))
  assert.deepEqual(first.cells.get(`9000,${f.width}`), before.cells.get(`9000,${f.width}`))
  assert.equal(f.batches.length, 2)
  assert.equal(f.batches[0].requestBody.requests.length, 2) // overwrite + old tail
  assert.equal(f.batches[1].requestBody.requests.length, 1) // overwrite only
  assert.equal(f.reads[0].range, "'Surat Jalan'!A2:P10000")
  assert.equal(f.reads[0].valueRenderOption, 'FORMULA')
})

test('API rejection retains every old value, header, format and grid dimension', async () => {
  for (const options of [{}, { rowCount: 3, oldRows: 2 }]) {
    const f = fixture({ ...options, reject: true })
    const before = f.snapshot()
    await assert.rejects(f.refresh('Surat Jalan', exportRows(4, f.width)), /Sheets rejected/)
    assert.deepEqual(f.snapshot(), before)
    assert.equal(f.batches.length, 1)
  }
})

test('workbook preflight includes unmanaged tabs and blocks growth without writing', async () => {
  const f = fixture({ rowCount: 3, oldRows: 2, otherCells: 9_999_922 })
  const before = f.snapshot()
  await assert.rejects(f.refresh('Surat Jalan', exportRows(4, f.width)), /Kapasitas workbook tidak cukup/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(f.batches.length, 0)
})

test('growth includes header and expands only once, in the same batch as data', async () => {
  const f = fixture({ rowCount: 3, oldRows: 2, columnCount: 16 })
  const rows = exportRows(4, f.width)
  await f.refresh('Surat Jalan', rows)
  assert.equal(f.snapshot().rowCount, 5)
  assert.equal(f.batches[0].requestBody.requests.length, 2)
  assert.ok(f.batches[0].requestBody.requests[0].updateSheetProperties)
  await f.refresh('Surat Jalan', rows)
  assert.equal(f.snapshot().rowCount, 5)
  assert.equal(f.batches[1].requestBody.requests.length, 1)
})

test('column growth is also included in total workbook capacity', async () => {
  const f = fixture({ columnCount: 15, otherCells: 9_850_000 })
  await assert.rejects(f.refresh('Surat Jalan', exportRows(1, f.width)), /Kapasitas workbook/)
  assert.equal(f.batches.length, 0)
})

test('all ten refresh tabs clear only the old export tail, including empty datasets', async () => {
  for (const { name } of SHEETS.filter(sheet => sheet.name !== '_sync_log')) {
    const f = fixture({ name })
    const before = f.snapshot()
    await f.refresh(name, exportRows(2, f.width))
    assert.equal(f.snapshot().cells.has('3,0'), false)
    assert.equal(f.snapshot().cells.get('2,0').stringValue, 'NEW-1')
    await f.refresh(name, [])
    const empty = f.snapshot()
    assert.equal(empty.cells.has('1,0'), false)
    assert.deepEqual(empty.cells.get('0,0'), before.cells.get('0,0'))
    assert.deepEqual(empty.cells.get(`1,${f.width}`), before.cells.get(`1,${f.width}`))
    assert.deepEqual(empty.formats, before.formats)
    assert.equal(empty.rowCount, 10000)
    assert.equal(f.batches.length, 2)
    await f.refresh(name, [])
    assert.equal(f.batches.length, 2, 'empty-to-empty is a no-op')
  }
})

test('typed values preserve numbers/booleans/text and never evaluate formula-like strings', async () => {
  const f = fixture()
  const row = [0, false, "'=SUM(A1:A2)", "'+62", "'-text", "'@name", null, '',
    '01/02/2026', '00123', "O'Brien", 2.5, -10, true, 'normal', '=not-a-formula']
  await f.refresh('Surat Jalan', [row])
  const cells = f.snapshot().cells
  assert.deepEqual(cells.get('1,0'), { numberValue: 0 })
  assert.deepEqual(cells.get('1,1'), { boolValue: false })
  assert.deepEqual(cells.get('1,2'), { stringValue: '=SUM(A1:A2)' })
  assert.deepEqual(cells.get('1,9'), { stringValue: '00123' })
  assert.deepEqual(cells.get('1,15'), { stringValue: '=not-a-formula' })
  assert.equal(cells.has('1,6'), false)
  assert.equal(cells.has('1,7'), false)
})

test('header-only grid can grow atomically without an invalid A2:A1 read', async () => {
  const f = fixture({ rowCount: 1, oldRows: 0 })
  await f.refresh('Surat Jalan', exportRows(1, f.width))
  assert.equal(f.reads.length, 0)
  assert.equal(f.snapshot().rowCount, 2)
})

test('dry run does not access Sheets, and invalid rows never write', async () => {
  const f = fixture()
  const refresh = createRefreshSheet({ sheets: {}, spreadsheetId: 'mock-only', dryRun: true })
  await refresh('Surat Jalan', exportRows(1, f.width))
  await assert.rejects(f.refresh('_sync_log', []), /tidak dikenal/)
  await assert.rejects(f.refresh('Surat Jalan', [['wrong width']]), /Lebar baris/)
  await assert.rejects(f.refresh('Surat Jalan', [Array(f.width).fill(NaN)]), /angka ekspor/)
  assert.equal(f.batches.length, 0)
})

test('SJ/sent/invoice dates and WIB sync timestamps are numeric, identifiers remain text', async () => {
  const { buildSuratJalanRows, buildInvoiceRows, toWIBString } = require('../lib/row-builders')
  const timestamp = toWIBString(new Date('2026-07-04T17:30:15Z'))
  const expectedSync = 46208 + 1815 / 86400 // July 5, 00:30:15 WIB
  const sj = fixture()
  const inv = fixture({ name: 'Invoice' })
  await sj.refresh('Surat Jalan', buildSuratJalanRows([{
    tanggalSJ: '2026-01-31T18:00:00Z', // February 1 WIB
    tglTerkirim: '2026-02-28T12:00:00Z', nomorSJ: '000123', namaSupir: '=1+1'
  }], timestamp))
  await inv.refresh('Invoice', buildInvoiceRows([{
    tglInvoice: '2026-02-28', noInvoice: '000045', totalHarga: 25
  }], timestamp))
  const sjCells = sj.snapshot().cells
  const invCells = inv.snapshot().cells
  assert.deepEqual(sjCells.get('1,0'), { numberValue: 46054 })
  assert.deepEqual(sjCells.get('1,1'), { numberValue: 46081 })
  assert.deepEqual(invCells.get('1,1'), { numberValue: 46081 })
  assert.ok(Math.abs(sjCells.get('1,15').numberValue - expectedSync) < 1e-9)
  assert.ok(Math.abs(invCells.get('1,7').numberValue - expectedSync) < 1e-9)
  assert.deepEqual(sjCells.get('1,2'), { stringValue: '000123' })
  assert.deepEqual(invCells.get('1,0'), { stringValue: '000045' })
  assert.deepEqual(sjCells.get('1,4'), { stringValue: '=1+1' })
})

test('calendar parsing is strict and limited to schema date columns', async () => {
  const f = fixture()
  const rows = exportRows(5, f.width)
  for (const row of rows) row[2] = '01/02/2026' // identifier must not be parsed
  const dates = ['29/02/2024', '29/02/2026', '31/04/2026', '01/13/2026', null]
  const times = ['1/2/2026, 23.59.59', '01/02/2026, 24.00.00',
    '01/02/2026, 00.60.00', '01/02/2026, 00.00.60', 'not a timestamp']
  rows.forEach((row, i) => { row[0] = dates[i]; row[15] = times[i] })
  rows[0][1] = ''
  rows[1][1] = "'=DATE(2026,2,1)"
  await f.refresh('Surat Jalan', rows)
  const cells = f.snapshot().cells
  assert.deepEqual(cells.get('1,0'), { numberValue: 45351 })
  assert.equal(cells.has('1,1'), false)
  assert.ok(Math.abs(cells.get('1,15').numberValue - (46054 + 86399 / 86400)) < 1e-9)
  assert.deepEqual(cells.get('2,1'), { stringValue: '=DATE(2026,2,1)' })
  for (const row of [2, 3, 4]) assert.deepEqual(cells.get(`${row},0`), { stringValue: dates[row - 1] })
  for (const row of [2, 3, 4, 5]) assert.ok('stringValue' in cells.get(`${row},15`))
  for (const row of [1, 2, 3, 4, 5]) assert.deepEqual(cells.get(`${row},2`), { stringValue: '01/02/2026' })
  assert.equal(cells.has('5,0'), false)
})

test('local date-range filter and recap match known February serial fixtures', async () => {
  // Local numeric date semantics only: this does NOT exercise Sheets' old
  // USER_ENTERED parser, actual filter UI, or SUMIFS formula engine.
  const { buildInvoiceRows } = require('../lib/row-builders')
  const f = fixture({ name: 'Invoice' })
  const dates = ['2026-01-31', '2026-02-01', '2026-02-28', '2026-03-01']
  const rows = buildInvoiceRows(dates.map((tglInvoice, i) => ({
    noInvoice: `000${i + 1}`, tglInvoice, totalHarga: (i + 1) * 10
  })), '01/03/2026, 00.00.00')
  await f.refresh('Invoice', rows)
  const cells = f.snapshot().cells
  const actual = rows.map((_, i) => ({
    id: cells.get(`${i + 1},0`).stringValue, date: cells.get(`${i + 1},1`).numberValue,
    amount: cells.get(`${i + 1},4`).numberValue
  }))
  assert.deepEqual(actual.map(row => row.date), [46082, 46081, 46054, 46053])
  const february = actual.filter(row => row.date >= 46054 && row.date < 46082)
  assert.deepEqual(february.map(row => row.id).sort(), ['0002', '0003'])
  assert.equal(february.reduce((sum, row) => sum + row.amount, 0), 50)
})

test('date columns on the other refresh tabs also use numeric serials', async () => {
  for (const [name, dateIndex, timeIndex] of [
    ['Biaya Tambahan', 1, 6], ['Uang Muka', 0, 5], ['Transaksi', 0, 7], ['Tarif Rute', 2, 3]
  ]) {
    const f = fixture({ name })
    const rows = exportRows(1, f.width)
    rows[0][dateIndex] = '05/07/2026'
    rows[0][timeIndex] = '5/7/2026, 00.00.00'
    await f.refresh(name, rows)
    assert.deepEqual(f.snapshot().cells.get(`1,${dateIndex}`), { numberValue: 46208 })
    assert.deepEqual(f.snapshot().cells.get(`1,${timeIndex}`), { numberValue: 46208 })
  }
})
