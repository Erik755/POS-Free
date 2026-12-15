/**
 * Excel con exceljs (reemplaza a xlsx/SheetJS de npm, que tenía vulnerabilidades sin parche).
 * Mismo resultado que XLSX.utils.json_to_sheet: fila 1 = encabezados (claves de los objetos),
 * una fila por registro, una hoja por bloque.
 */

/** Describe el libro sin depender de la librería (útil para pruebas). */
export function createWorkbookSpec() {
  return { sheets: [] };
}

export function appendJsonSheet(spec, rows, name) {
  const headers = [];
  for (const row of rows || []) {
    for (const key of Object.keys(row || {})) {
      if (!headers.includes(key)) headers.push(key);
    }
  }
  spec.sheets.push({ name, headers, rows: rows || [] });
  return spec;
}

export async function workbookToBuffer(spec) {
  const mod = await import('exceljs');
  const ExcelJS = mod.default || mod;
  const wb = new ExcelJS.Workbook();
  for (const sheet of spec.sheets) {
    const ws = wb.addWorksheet(sheet.name);
    if (sheet.headers.length === 0) continue;
    ws.addRow(sheet.headers);
    for (const row of sheet.rows) {
      ws.addRow(sheet.headers.map((h) => (row?.[h] === undefined ? null : row[h])));
    }
  }
  return wb.xlsx.writeBuffer();
}

export async function downloadWorkbook(spec, filename) {
  const buffer = await workbookToBuffer(spec);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
