import { createPublicHolidayRegistry } from './vacay.holiday-provider';
import { nagerHolidayProvider } from './vacay.nager-holidays';
import { taiwanHolidayProvider } from './vacay.tw-holidays';

export type { Holiday } from './vacay.holiday-provider';

// Implement PublicHolidayCountryProvider and register it here to add a country-specific source.
const publicHolidays = createPublicHolidayRegistry(nagerHolidayProvider, [taiwanHolidayProvider]);

export const { fetchCountries: fetchPublicHolidayCountries, fetchHolidays: fetchPublicHolidayData } = publicHolidays;
