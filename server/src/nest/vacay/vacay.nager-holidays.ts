import { discardBody, readCappedJson } from '../../utils/cappedFetch';
import { FETCH_TIMEOUT_MS, MAX_HOLIDAY_BYTES } from './vacay.helpers';
import type { Holiday, HolidayCountry, PublicHolidayCatalogProvider } from './vacay.holiday-provider';

export const nagerHolidayProvider: PublicHolidayCatalogProvider = {
  async fetchCountries() {
    const resp = await fetch('https://nagerholidays.com/api/v4/Countries/Available', {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) {
      discardBody(resp);
      return undefined;
    }
    const countries = await readCappedJson<HolidayCountry[]>(resp, MAX_HOLIDAY_BYTES);
    return Array.isArray(countries) ? countries : undefined;
  },
  async fetchHolidays(year, countryCode) {
    const url = `https://nagerholidays.com/api/v4/Holidays/${countryCode}/${year}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!resp.ok) {
      discardBody(resp);
      return undefined;
    }
    const data = await readCappedJson<unknown>(resp, MAX_HOLIDAY_BYTES);
    return normalizeNagerHolidays(data);
  },
};

interface NagerHolidayV4 {
  date: string;
  name: string;
  nationalHoliday: boolean;
  subdivisionCodes: string[] | null;
}

/** Adapt Nager.Holidays v4 records to Vacay's long-standing holiday shape. */
function normalizeNagerHolidays(data: unknown): Holiday[] | undefined {
  if (!Array.isArray(data)) return undefined;
  const holidays: Holiday[] = [];
  for (const row of data) {
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.date !== 'string' ||
      typeof row.name !== 'string' ||
      typeof row.nationalHoliday !== 'boolean' ||
      (row.subdivisionCodes !== null &&
        (!Array.isArray(row.subdivisionCodes) ||
          row.subdivisionCodes.some((code: unknown) => typeof code !== 'string')))
    )
      return undefined;
    const holiday = row as NagerHolidayV4;
    holidays.push({
      date: holiday.date,
      name: holiday.name,
      localName: holiday.name,
      global: holiday.nationalHoliday,
      counties: holiday.subdivisionCodes,
    });
  }
  return holidays;
}
