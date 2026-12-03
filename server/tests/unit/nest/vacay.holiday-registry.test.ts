import { createPublicHolidayRegistry } from '../../../src/nest/vacay/vacay.holiday-provider';

import { describe, expect, it, vi } from 'vitest';

describe('Vacay public holiday registry', () => {
  it('prefers a registered provider for the country entry and holidays when sources overlap', async () => {
    const unitedStates = { countryCode: 'US', name: 'United States' };
    const hongKong = { countryCode: 'HK', name: 'Hong Kong' };
    const macao = { countryCode: 'MO', name: 'Macao' };
    const defaultHolidays = [{ date: '2027-07-04', name: 'Independence Day' }];
    const countryHolidays = [{ date: '2027-05-01', name: 'Labour Day' }];
    const defaultProvider = {
      fetchCountries: vi.fn().mockResolvedValue([unitedStates, { countryCode: 'HK', name: 'Hong Kong SAR' }]),
      fetchHolidays: vi.fn().mockResolvedValue(defaultHolidays),
    };
    const countryProvider = {
      countries: [hongKong, macao],
      fetchHolidays: vi.fn().mockResolvedValue(countryHolidays),
    };
    const registry = createPublicHolidayRegistry(defaultProvider, [countryProvider]);

    expect(await registry.fetchHolidays(2027, 'MO')).toEqual(countryHolidays);
    expect(await registry.fetchHolidays(2027, 'HK')).toEqual(countryHolidays);
    expect(await registry.fetchHolidays(2027, 'US')).toEqual(defaultHolidays);
    expect(countryProvider.fetchHolidays.mock.calls).toEqual([
      [2027, 'MO'],
      [2027, 'HK'],
    ]);
    expect(defaultProvider.fetchHolidays.mock.calls).toEqual([[2027, 'US']]);
    expect(defaultProvider.fetchCountries).not.toHaveBeenCalled();
    expect(await registry.fetchCountries()).toEqual({ countries: [unitedStates, hongKong, macao], complete: true });
  });

  it('reports conflicting country registrations during setup', () => {
    const defaultProvider = { fetchCountries: vi.fn(), fetchHolidays: vi.fn() };
    const first = { countries: [{ countryCode: 'HK', name: 'Hong Kong' }], fetchHolidays: vi.fn() };
    const second = { countries: [{ countryCode: 'HK', name: 'Hong Kong' }], fetchHolidays: vi.fn() };

    expect(() => createPublicHolidayRegistry(defaultProvider, [first, second])).toThrow(
      'Multiple public holiday providers registered for HK',
    );
  });
});
