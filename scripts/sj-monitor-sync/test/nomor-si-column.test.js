'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ensureNomorSIColumn } = require('../lib/nomor-si-column')
const { SHEETS } = require('../lib/row-builders')

const NEW_HEADER = SHEETS.find(sheet => sheet.name === 'Surat Jalan').headers
const OLD_HEADER = NEW_HEADER.filter(name => name !== 'Nomor SI')

function fixture(header) {
  const state = [...header]
  const batches = []
  return { state, batches, sheets: { spreadsheets: {
    get: async () => ({ data: { sheets: [
      { properties: { sheetId: 1, title: 'Invoice' } }, { properties: { sheetId: 7, title: 'Surat Jalan' } }
    ] } }),
    batchUpdate: async ({ requestBody: { requests } }) => {
      batches.push(requests)
      const { range } = requests[0].insertDimension
      assert.equal(range.sheetId, 7)
      assert.equal(range.endIndex - range.startIndex, 1)
      state.splice(range.startIndex, 0, '')
      const { start, rows } = requests[1].updateCells
      assert.equal(start.sheetId, 7)
      assert.equal(start.rowIndex, 0)
      state[start.columnIndex] = rows[0].values[0].userEnteredValue.stringValue
    }
  } } }
}

test('header lama mendapat kolom Nomor SI tepat sekali; kolom catatan di kanan ikut bergeser', async () => {
  const f = fixture([...OLD_HEADER, 'Catatan'])
  await ensureNomorSIColumn({ sheets: f.sheets, spreadsheetId: 'mock', header: f.state })
  assert.deepEqual(f.state, [...NEW_HEADER, 'Catatan'])
  await ensureNomorSIColumn({ sheets: f.sheets, spreadsheetId: 'mock', header: f.state })
  assert.equal(f.batches.length, 1)
})

test('dry run tidak menulis', async () => {
  const f = fixture(OLD_HEADER)
  await ensureNomorSIColumn({ sheets: f.sheets, spreadsheetId: 'mock', header: f.state, dryRun: true })
  assert.equal(f.batches.length, 0)
})
