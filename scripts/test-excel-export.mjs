// Run: node scripts/test-excel-export.mjs
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createWorkbookSpec, appendJsonSheet, workbookToBuffer } from '../src/lib/excelExport.js';

const spec = createWorkbookSpec();
appendJsonSheet(spec, [{ 'ID Corte': 'c1', Total: 120.5, Notas: null }, { 'ID Corte': 'c2', Total: 0 }], 'Resumen Cortes');
appendJsonSheet(spec, [], 'Gastos');
const buf = await workbookToBuffer(spec);
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(buf);
assert.deepEqual(wb.worksheets.map((w) => w.name), ['Resumen Cortes', 'Gastos']);
const ws = wb.getWorksheet('Resumen Cortes');
assert.deepEqual(ws.getRow(1).values.slice(1), ['ID Corte', 'Total', 'Notas']);
assert.equal(ws.getRow(2).getCell(2).value, 120.5);
assert.equal(ws.getRow(3).getCell(1).value, 'c2');
assert.equal(ws.rowCount, 3);
console.log('ok - excel export (3 columnas, filas y hojas como json_to_sheet)');
