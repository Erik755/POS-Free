/** Imprime un nodo sin reemplazar document.body ni recargar la página. */
export function printElementById(elementId, title = 'Impresión') {
  const el = typeof document !== 'undefined' ? document.getElementById(elementId) : null;
  if (!el) return false;
  const w = window.open('', '_blank', 'noopener,noreferrer,width=480,height=720');
  if (!w) {
    // Popup bloqueado: fallback a print de la ventana actual (CSS @media print)
    window.print();
    return true;
  }
  const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((n) => n.outerHTML)
    .join('\n');
  w.document.open();
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"/><title>${title}</title>${styles}
<style>
  body { margin: 0; background: #fff; color: #000; }
  .print-root { max-width: 420px; margin: 0 auto; padding: 16px; font-family: ui-monospace, monospace; font-size: 12px; }
  @page { margin: 10mm; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head><body><div class="print-root">${el.innerHTML}</div></body></html>`);
  w.document.close();
  const doPrint = () => {
    try { w.focus(); w.print(); } catch (_) { /* noop */ }
    setTimeout(() => { try { w.close(); } catch (_) { /* noop */ } }, 400);
  };
  if (w.document.readyState === 'complete') setTimeout(doPrint, 250);
  else w.addEventListener('load', () => setTimeout(doPrint, 250));
  return true;
}
