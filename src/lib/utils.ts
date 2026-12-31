import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function cleanFirestoreData<T = any>(obj: T): T {
  if (obj === null || obj === undefined) {
    return null as any;
  }
  if (Array.isArray(obj)) {
    return obj
      .filter(item => item !== undefined)
      .map(item => cleanFirestoreData(item)) as any;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const key of Object.keys(obj as any)) {
      const val = (obj as any)[key];
      if (val !== undefined) {
        cleaned[key] = cleanFirestoreData(val);
      }
    }
    return cleaned as any;
  }
  return obj;
}

export const BRAZIL_TIME_ZONE = 'America/Sao_Paulo';

export function getBrazilDateParts(dateInput: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: BRAZIL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(dateInput);
  const get = (type: string) => parseInt(parts.find(p => p.type === type)?.value || '0', 10);
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second')
  };
}

export function getBrazilTodayDate(dateInput: Date = new Date()): Date {
  const { year, month, day } = getBrazilDateParts(dateInput);
  const dt = new Date(year, month - 1, day);
  dt.setHours(0, 0, 0, 0);
  return dt;
}

export function getBrazilNowDate(dateInput: Date = new Date()): Date {
  const { year, month, day, hour, minute, second } = getBrazilDateParts(dateInput);
  return new Date(year, month - 1, day, hour, minute, second, 0);
}

export function formatBrazilDateTime(dateInput: Date = new Date()): string {
  return dateInput.toLocaleString('pt-BR', { timeZone: BRAZIL_TIME_ZONE });
}

export function formatBrazilDate(dateInput: Date = new Date()): string {
  return dateInput.toLocaleDateString('pt-BR', { timeZone: BRAZIL_TIME_ZONE });
}

export function formatBrazilTime(dateInput: Date = new Date()): string {
  return dateInput.toLocaleTimeString('pt-BR', {
    timeZone: BRAZIL_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function formatBRLNumber(value: number): string {
  return Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export function formatCurrencyInputMask(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '0,00';
  const cents = parseInt(digits, 10) || 0;
  return (cents / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export function parseCurrencyInputMask(masked: string): number {
  const digits = String(masked || '').replace(/\D/g, '');
  if (!digits) return 0;
  return (parseInt(digits, 10) || 0) / 100;
}

export function formatCpfCnpjMask(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/^(\d{3})(\d)/, '$1.$2')
      .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/^(\d{3})\.(\d{3})\.(\d{3})(\d)/, '$1.$2.$3-$4');
  }
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/^(\d{2})\.(\d{3})\.(\d{3})(\d)/, '$1.$2.$3/$4')
    .replace(/^(\d{2})\.(\d{3})\.(\d{3})\/(\d{4})(\d)/, '$1.$2.$3/$4-$5');
}

export function isValidCpfCnpj(raw: string): boolean {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 11) {
    if (/^(\d)\1{10}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
    let rev = 11 - (sum % 11);
    if (rev >= 10) rev = 0;
    if (rev !== Number(digits[9])) return false;
    sum = 0;
    for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (11 - i);
    rev = 11 - (sum % 11);
    if (rev >= 10) rev = 0;
    return rev === Number(digits[10]);
  }
  if (digits.length === 14) {
    if (/^(\d)\1{13}$/.test(digits)) return false;
    const calc = (len: number) => {
      let sum = 0;
      let pos = len - 7;
      for (let i = len; i >= 1; i--) {
        sum += Number(digits[len - i]) * pos--;
        if (pos < 2) pos = 9;
      }
      return sum % 11 < 2 ? 0 : 11 - (sum % 11);
    };
    return calc(12) === Number(digits[12]) && calc(13) === Number(digits[13]);
  }
  return false;
}

export function safeHttpsUrl(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}


