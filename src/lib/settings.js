const KEY = 'pos_free_business_settings_v1';
const DEFAULTS = { businessName: 'Mi negocio', cardCommissionPercent: 3.5, currency: 'MXN' };

export function loadBusinessSettings() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      businessName: String(parsed.businessName || DEFAULTS.businessName).trim() || DEFAULTS.businessName,
      // Comisión fija 3.5% (no se deja basura de float)
      cardCommissionPercent: 3.5,
      currency: String(parsed.currency || DEFAULTS.currency).trim() || DEFAULTS.currency,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveBusinessSettings(partial) {
  const current = loadBusinessSettings();
  const next = {
    businessName: String(partial.businessName ?? current.businessName).trim() || DEFAULTS.businessName,
    cardCommissionPercent: 3.5,
    currency: String(partial.currency ?? current.currency).trim() || DEFAULTS.currency,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch (e) {
    console.error(e);
  }
  return next;
}
