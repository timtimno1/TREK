import { discardBody, exceedsDeclaredLength, readCapped, readCappedJson } from '../../utils/cappedFetch';
import { FETCH_TIMEOUT_MS, MAX_HOLIDAY_BYTES } from './vacay.helpers';
import type { Holiday, PublicHolidayCountryProvider } from './vacay.holiday-provider';

import { parse } from 'csv-parse/sync';
import { z } from 'zod';

const DATASET_URL = 'https://data.gov.tw/api/v2/rest/dataset/14718';
const DGPA_ORIGIN = 'https://www.dgpa.gov.tw';

const calendarCatalog = z.object({
  success: z.literal(true),
  result: z.object({
    distribution: z.array(
      z.object({
        resourceDescription: z.string(),
        resourceFormat: z.string(),
        resourceDownloadUrl: z.string(),
        resourceCharacterEncoding: z.string(),
      }),
    ),
  }),
});
const isoDate = z.iso.date();

export const taiwanHolidayProvider: PublicHolidayCountryProvider = {
  countries: [{ countryCode: 'TW', name: 'Taiwan' }],
  fetchHolidays: fetchTaiwanHolidays,
};

function findCalendar(data: unknown, year: number) {
  const catalog = calendarCatalog.safeParse(data);
  if (!catalog.success) return undefined;

  const title = `${year - 1911}年中華民國政府行政機關辦公日曆表`;
  let latest: { url: URL; encoding: string; revision: number } | undefined;
  for (const calendar of catalog.data.result.distribution) {
    const description = calendar.resourceDescription.normalize('NFKC').trim();
    if (calendar.resourceFormat !== 'CSV' || (description !== title && !description.startsWith(`${title}(`))) {
      continue;
    }
    // Annual files can coexist with dated corrections and Google Calendar exports in the catalogue.
    const revision = description === title ? 0 : Number(/^\d{7,8}/.exec(description.slice(title.length + 1))?.[0] ?? 1);
    const url = URL.parse(calendar.resourceDownloadUrl);
    if (url?.origin !== DGPA_ORIGIN || url.pathname !== '/FileConversion') continue;
    if (!latest || latest.revision <= revision) {
      latest = { url, encoding: calendar.resourceCharacterEncoding, revision };
    }
  }
  return latest;
}

function normalizeTaiwanHolidays(csv: string, year: number): Holiday[] | undefined {
  const rows = parse<Record<string, string>>(csv, { columns: true, bom: true, skip_empty_lines: true, trim: true });
  if (rows.length === 0) return undefined;

  const holidays: Holiday[] = [];
  for (const row of rows) {
    const rawDate = row['西元日期'];
    const status = row['是否放假'];
    const name = row['備註']?.trim();
    if (!rawDate || name === undefined || (status !== '0' && status !== '2')) return undefined;

    const date = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6)}`;
    if (!date.startsWith(`${year}-`) || !isoDate.safeParse(date).success) return undefined;

    // Routine weekends have no remark, and makeup workdays use the working-day status.
    if (status === '2' && name) holidays.push({ date, name, localName: name, global: true, counties: null });
  }
  return holidays;
}

async function fetchTaiwanHolidays(year: number): Promise<Holiday[] | undefined> {
  const options = { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' as const };
  const catalog = await fetch(DATASET_URL, options);
  if (!catalog.ok) {
    discardBody(catalog);
    return undefined;
  }
  const calendar = findCalendar(await readCappedJson<unknown>(catalog, MAX_HOLIDAY_BYTES), year);
  if (!calendar) return undefined;

  const response = await fetch(calendar.url.href, options);
  if (!response.ok || exceedsDeclaredLength(response, MAX_HOLIDAY_BYTES)) {
    discardBody(response);
    return undefined;
  }
  const { bytes, truncated } = await readCapped(response, MAX_HOLIDAY_BYTES);
  if (truncated) return undefined;
  const csv = new TextDecoder(calendar.encoding || 'utf-8', { fatal: true }).decode(bytes);
  return normalizeTaiwanHolidays(csv, year);
}
