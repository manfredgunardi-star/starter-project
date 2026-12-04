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
