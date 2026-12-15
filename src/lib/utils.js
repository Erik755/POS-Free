import { clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs) {
  return twMerge(clsx(inputs))
} 


export const isIframe = window.self !== window.top;

// Identificador único de cada intento de cobro (evita órdenes duplicadas
// si se reintenta después de un error de red). Se guarda en las notas.
const CLIENT_ID_REGEX = /\[METADATA:client_id=([A-Za-z0-9-]+)\]/;

export const generateClientId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
};

export const getOrderClientId = (rawNotes) => {
  const match = (rawNotes || '').match(CLIENT_ID_REGEX);
  return match ? match[1] : '';
};

export const serializeOrderNotes = (userNotes, paymentMethod, customerName, clientId) => {
  let notes = userNotes || '';
  if (customerName && customerName.trim()) {
    notes = `[CLIENTE:${customerName.trim()}] ${notes}`.trim();
  }
  if (paymentMethod === 'cortesia') {
    notes = `${notes}\n[METADATA:payment_method=cortesia]`.trim();
  }
  if (clientId) {
    notes = `${notes}\n[METADATA:client_id=${clientId}]`.trim();
  }
  return notes;
};

export const deserializeOrder = (o) => {
  if (!o) return o;
  let paymentMethod = o.payment_method;
  let notes = o.notes || '';
  let customerName = '';
  const clientId = getOrderClientId(notes);

  // Quitar el identificador interno del cobro (no se muestra)
  if (clientId) {
    notes = notes.replace(CLIENT_ID_REGEX, '').trim();
  }

  // Extraer método de pago de cortesía si existe
  if (notes.includes('[METADATA:payment_method=cortesia]')) {
    paymentMethod = 'cortesia';
    notes = notes.replace('[METADATA:payment_method=cortesia]', '').trim();
  }

  // Extraer nombre del cliente si existe
  const clientMatch = notes.match(/^\[CLIENTE:([^\]]+)\]/);
  if (clientMatch) {
    customerName = clientMatch[1].trim();
    notes = notes.replace(/^\[CLIENTE:[^\]]+\]\s*/, '').trim();
  }

  return {
    ...o,
    payment_method: paymentMethod,
    customer_name: customerName,
    client_id: clientId,
    notes: notes,
  };
};
