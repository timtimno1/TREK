export interface Holiday {
  date: string;
  localName?: string;
  name?: string;
  global?: boolean;
  counties?: string[] | null;
}

export interface HolidayCountry {
  /** Uppercase ISO 3166-1 alpha-2 code. */
  countryCode: string;
  name: string;
}

export interface PublicHolidayProvider {
  /** Return holidays with YYYY-MM-DD dates. Use undefined when data is unavailable and [] for a valid empty calendar. */
  fetchHolidays(year: number, countryCode: string): Promise<Holiday[] | undefined>;
}

export interface PublicHolidayCatalogProvider extends PublicHolidayProvider {
  fetchCountries(): Promise<HolidayCountry[] | undefined>;
}

export interface PublicHolidayCountryProvider extends PublicHolidayProvider {
  readonly countries: readonly HolidayCountry[];
}

/** Country providers own their registered codes. The default provider handles the rest. */
export function createPublicHolidayRegistry(
  defaultProvider: PublicHolidayCatalogProvider,
  countryProviders: readonly PublicHolidayCountryProvider[],
) {
  const providersByCountry = new Map<string, { country: HolidayCountry; provider: PublicHolidayProvider }>();
  for (const provider of countryProviders) {
    for (const country of provider.countries) {
      if (providersByCountry.has(country.countryCode)) {
        throw new Error(`Multiple public holiday providers registered for ${country.countryCode}`);
      }
      providersByCountry.set(country.countryCode, { country, provider });
    }
  }

  return {
    async fetchCountries() {
      const defaultCountries = await defaultProvider.fetchCountries().catch(() => undefined);
      if (defaultCountries === undefined && providersByCountry.size === 0) return undefined;
      const countries = new Map((defaultCountries ?? []).map((country) => [country?.countryCode, country]));
      for (const { country } of providersByCountry.values()) {
        countries.set(country.countryCode, country);
      }
      return { countries: [...countries.values()], complete: defaultCountries !== undefined };
    },
    fetchHolidays(year: number, countryCode: string) {
      const provider = providersByCountry.get(countryCode)?.provider ?? defaultProvider;
      return provider.fetchHolidays(year, countryCode);
    },
  };
}
