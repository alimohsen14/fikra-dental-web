import { normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it('accepts Arabic-Indic and Persian digits', () => {
    expect(normalizePhone('٠٥٩٩١٢٣٤٥٦')).toBe('+970599123456');
    expect(normalizePhone('+٩٧٠٥٩٩١٢٣٤٥٦')).toBe('+970599123456');
    expect(normalizePhone('۰۵۹۹۱۲۳۴۵۶')).toBe('+970599123456');
  });

  it('normalizes the usual ways Palestinians write a mobile number', () => {
    for (const input of ['0599123456', '599123456', '+970599123456', '00970599123456', '970599123456',
      '059-912-3456', '+970 59 912 3456', '+970 (0)59 912 3456']) {
      expect(normalizePhone(input)).toBe('+970599123456');
    }
  });

  it('keeps Israeli numbers when the country code is explicit', () => {
    expect(normalizePhone('+972521234567')).toBe('+972521234567');
    expect(normalizePhone('00972521234567')).toBe('+972521234567');
  });

  it('gives a mobile number the country code of its company, whatever was typed', () => {
    for (const input of ['0521234567', '521234567', '+970521234567', '970521234567', '+972521234567']) {
      expect(normalizePhone(input)).toBe('+972521234567');
    }
    expect(normalizePhone('0541234567')).toBe('+972541234567');
    expect(normalizePhone('0501234567')).toBe('+972501234567');
    expect(normalizePhone('0561234567')).toBe('+970561234567');
    expect(normalizePhone('+972599123456')).toBe('+970599123456');
  });

  it('accepts a landline', () => {
    expect(normalizePhone('022345678')).toBe('+97022345678');
  });

  it('accepts other countries only with an explicit +', () => {
    expect(normalizePhone('+962791234567')).toBe('+962791234567');
  });

  it('rejects garbage', () => {
    for (const input of ['', 'abc', '123', '+970', '05991', '+9705991234567890', '059912x456', '+97059912345', '059912345', '+970599123456789']) {
      expect(normalizePhone(input)).toBeNull();
    }
  });
});
