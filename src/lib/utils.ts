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

