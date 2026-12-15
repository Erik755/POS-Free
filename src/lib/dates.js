import { useEffect, useState } from 'react';

// Zona horaria del negocio. El "día" de venta cierra a las 12:00 de la noche
// hora del centro de México, sin importar la zona horaria del dispositivo
// ni la hora UTC.
export const BUSINESS_TIME_ZONE = 'America/Mexico_City';

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const getBusinessParts = (value = new Date()) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = {};
  for (const p of partsFormatter.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  // Algunos motores antiguos devuelven "24" para la medianoche
  if (parts.hour === '24') parts.hour = '00';
  return parts;
};

/**
 * Fecha del negocio (hora de México) en formato YYYY-MM-DD.
 * Usar SIEMPRE esta función para guardar o filtrar fechas (sale_date, cut_date, expense_date...).
 */
export const getBusinessDateKey = (value = new Date()) => {
  const p = getBusinessParts(value);
  return p ? `${p.year}-${p.month}-${p.day}` : '';
};

/** "YYYY-MM-DD HH:mm" en hora de México (para reportes / Excel). */
export const formatBusinessDateTime = (value) => {
  if (!value) return '';
  const p = getBusinessParts(value);
  return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` : '';
};

/** "HH:mm" en hora de México. */
export const formatBusinessTime = (value) => {
  if (!value) return '';
  const p = getBusinessParts(value);
  return p ? `${p.hour}:${p.minute}` : '';
};

/** "HH:00" en hora de México (para agrupar ventas por hora). */
export const formatBusinessHour = (value) => {
  if (!value) return '';
  const p = getBusinessParts(value);
  return p ? `${p.hour}:00` : '';
};

/**
 * Convierte una clave YYYY-MM-DD en un Date local a mediodía, útil solo para
 * MOSTRAR la fecha del negocio con date-fns sin que cambie de día.
 */
export const businessDateKeyToDisplayDate = (dateKey) => {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
};

/**
 * Hook: fecha del negocio (YYYY-MM-DD, hora de México) que se actualiza sola
 * al pasar la medianoche (revisa cada 30 s y al volver a la pestaña).
 */
export const useBusinessDate = () => {
  const [dateKey, setDateKey] = useState(() => getBusinessDateKey());

  useEffect(() => {
    const refresh = () => {
      const current = getBusinessDateKey();
      setDateKey(prev => (prev === current ? prev : current));
    };
    const interval = setInterval(refresh, 30 * 1000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return dateKey;
};
