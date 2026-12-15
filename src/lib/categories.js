/**
 * Segmentos/categorías de productos (texto libre en products.category).
 * No hay tabla de categorías: los valores únicos en productos son los segmentos.
 */

const KNOWN_LABELS = {
  principales: 'Principales',
  entradas: 'Entradas',
  postres: 'Postres',
  extra: 'Extra',
  extras: 'Extras',
  bebidas: 'Bebidas',
};

const STYLE_PALETTE = [
  'border-emerald-200 bg-emerald-50/50',
  'border-amber-200 bg-amber-50/50',
  'border-purple-200 bg-purple-50/50',
  'border-blue-200 bg-blue-50/50',
  'border-rose-200 bg-rose-50/50',
  'border-cyan-200 bg-cyan-50/50',
  'border-orange-200 bg-orange-50/50',
  'border-teal-200 bg-teal-50/50',
];

const FIXED_STYLES = {
  principales: STYLE_PALETTE[0],
  entradas: STYLE_PALETTE[1],
  postres: STYLE_PALETTE[2],
  extra: STYLE_PALETTE[3],
  extras: STYLE_PALETTE[3],
  bebidas: STYLE_PALETTE[5],
};

/** Normaliza el id guardado en products.category (minúsculas, sin espacios extremos). */
export function normalizeCategoryId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

/** Etiqueta legible para UI (mapa conocido o capitalización razonable). */
export function formatCategoryLabel(id) {
  if (!id) return 'Sin segmento';
  const key = String(id).toLowerCase();
  if (KNOWN_LABELS[key]) return KNOWN_LABELS[key];
  return String(id)
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Clases de borde/fondo para tarjetas agrupadas por segmento. */
export function getCategoryStyle(id) {
  if (!id) return 'border-border';
  const key = String(id).toLowerCase();
  if (FIXED_STYLES[key]) return FIXED_STYLES[key];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash + key.charCodeAt(i) * (i + 1)) % STYLE_PALETTE.length;
  }
  return STYLE_PALETTE[hash];
}

/** Lista ordenada de ids de segmento a partir de productos + segmentos vacíos locales. */
export function collectCategoryIds(products = [], extraIds = []) {
  const set = new Set();
  for (const p of products) {
    const id = (p.category || '').trim();
    if (id) set.add(id);
  }
  for (const id of extraIds) {
    const n = (id || '').trim();
    if (n) set.add(n);
  }
  return Array.from(set).sort((a, b) =>
    formatCategoryLabel(a).localeCompare(formatCategoryLabel(b), 'es')
  );
}

export const NEW_CATEGORY_VALUE = '__nuevo_segmento__';
