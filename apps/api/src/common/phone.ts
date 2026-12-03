import { toLatinDigits } from './digits.js';

// Normalizes phone numbers to international format (+9705...). Default country is Palestine (+970);
// Israel (+972) is supported. Returns null when the number cannot be valid.
const PALESTINIAN_MOBILE = /^5[69]/;

export function normalizePhone(input: string): string | null {
  const raw = toLatinDigits(input).trim().replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(raw)) return null;

  let digits: string;
  if (raw.startsWith('+')) digits = raw.slice(1);
  else if (raw.startsWith('00')) digits = raw.slice(2);
  else if (raw.startsWith('0')) digits = '970' + raw.slice(1); // local number, e.g. 0599123456
  else if (raw.startsWith('970') || raw.startsWith('972')) digits = raw;
  else digits = '970' + raw; // e.g. 599123456

  // Some people write +970 (0)59...: drop the extra local zero after the country code.
  digits = digits.replace(/^(970|972)0/, '$1');

  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  if (digits.startsWith('970') || digits.startsWith('972')) {
    // Mobile numbers start with 5 and have 9 digits (599123456); landlines have 8 (22345678).
    const national = digits.slice(3);
    if (national.startsWith('5') ? national.length !== 9 : national.length !== 8) return null;
    // The mobile company decides the country code, not what was typed: Jawwal (059) and Ooredoo (056) are +970,
    // every other mobile (050, 052, 053, 054, 055, 058...) is +972. A wrong code sends the WhatsApp message nowhere.
    if (national.startsWith('5')) digits = (PALESTINIAN_MOBILE.test(national) ? '970' : '972') + national;
  }
  return '+' + digits;
}
