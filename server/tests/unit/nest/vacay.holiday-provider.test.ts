/**
 * VacayService and its public holiday providers: fetch hygiene, the size cap,
 * malformed codes, provider response mapping and the cache
 * with its TTL. A module of its own, built through Nest, with the provider
 * cache cleared before every case.
 */
import { VacayHolidayCalendars } from '../../../src/db/entities/VacayHolidayCalendars.entity';
import { VacayPlans } from '../../../src/db/entities/VacayPlans.entity';
import { VacayModule } from '../../../src/nest/vacay/vacay.module';
import { VacayService } from '../../../src/nest/vacay/vacay.service';
import { createSnapshotTestDb } from '../../helpers/db-mock';
import { asLegacyResult } from '../../helpers/domain-error';
import { insertRow, updateRows } from '../../helpers/factories/rows';
import { makeUser } from '../../helpers/factories/users';
import { createTestModule, type TestModule } from '../../helpers/test-module';
import { MikroORM } from '@mikro-orm/core';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const db = createSnapshotTestDb();
let t: TestModule;
let svc: VacayService;
const orm = () => t.get(MikroORM);

const taiwanCatalogUrl = 'https://data.gov.tw/api/v2/rest/dataset/14718';
const taiwanCsvHeader = '西元日期,星期,是否放假,備註';
const taiwan = { countryCode: 'TW', name: 'Taiwan' };

function taiwanCalendar(year: number, file: string, suffix = '', encoding = 'UTF-8') {
  return {
    resourceDescription: `${year - 1911}年中華民國政府行政機關辦公日曆表${suffix}`,
    resourceFormat: 'CSV',
    resourceDownloadUrl: `https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/${file}.csv`,
    resourceCharacterEncoding: encoding,
  };
}

function taiwanCatalog(...distribution: ReturnType<typeof taiwanCalendar>[]) {
  return Response.json({ success: true, result: { distribution } });
}

beforeAll(async () => {
  t = await createTestModule({ db, imports: [VacayModule] });
  svc = t.get(VacayService);
});

beforeEach(() => {
  (svc as unknown as { holidayCache: Map<string, unknown> }).holidayCache.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
  db.close();
});

/** A user with their own plan. */
async function setupUserWithPlan() {
  const { user } = await makeUser(orm());
  return { user, plan: await svc.getOwnPlan(user.id) };
}

describe('Vacay holiday provider', () => {
  it('VACAY-SVC-070: lists Taiwan during catalog failures and caches the full list after recovery', async () => {
    const germany = { countryCode: 'DE', name: 'Germany' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(Response.json([germany]));
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    expect(await fresh.getCountries()).toEqual({ data: [taiwan] });
    expect(await fresh.getCountries()).toEqual({ data: [taiwan] });
    expect(await fresh.getCountries()).toEqual({ data: [germany, taiwan] });
    expect(await fresh.getCountries()).toEqual({ data: [germany, taiwan] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nagerholidays.com/api/v4/Countries/Available',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('VACAY-SVC-070e: maps Nager v4 holidays and caches by year and country', async () => {
    const holidays = [
      {
        date: '2026-01-01',
        name: "New Year's Day",
        countryCode: 'US',
        nationalHoliday: true,
        subdivisionCodes: null,
        holidayTypes: ['Public'],
      },
      {
        date: '2026-02-16',
        name: 'Washington’s Birthday',
        countryCode: 'US',
        nationalHoliday: false,
        subdivisionCodes: ['US-CA'],
        holidayTypes: ['Public'],
      },
    ];
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => holidays });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    const expected = [
      { date: '2026-01-01', name: "New Year's Day", localName: "New Year's Day", global: true, counties: null },
      {
        date: '2026-02-16',
        name: 'Washington’s Birthday',
        localName: 'Washington’s Birthday',
        global: false,
        counties: ['US-CA'],
      },
    ];
    expect((await fresh.getHolidays('2026', 'US')).data).toEqual(expected);
    expect((await fresh.getHolidays('2026', 'US')).data).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nagerholidays.com/api/v4/Holidays/US/2026',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('VACAY-SVC-070f: adds Taiwan to the v4 country records and caches the list', async () => {
    const countries = [
      { countryCode: 'US', name: 'United States' },
      { countryCode: 'CN', name: 'China' },
    ];
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => countries });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    const expected = [...countries, { countryCode: 'TW', name: 'Taiwan' }];
    expect((await fresh.getCountries()).data).toEqual(expected);
    expect((await fresh.getCountries()).data).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nagerholidays.com/api/v4/Countries/Available',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('prefers the registered Taiwan option when Nager also lists Taiwan', async () => {
    const countries = [{ countryCode: 'TW', name: 'Taiwan from Nager' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => countries }));

    expect((await svc.getCountries()).data).toEqual([{ countryCode: 'TW', name: 'Taiwan' }]);
  });

  it('loads holidays and observed days from the official Taiwan CSV and caches them', async () => {
    const calendar = taiwanCalendar(2023, '2023');
    const csv = [
      `\uFEFF${taiwanCsvHeader}`,
      '20230101,日,2,開國紀念日',
      '20230102,一,2,補假',
      '20230107,六,0,補行上班',
      '20230108,日,2,',
      '20230122,日,2,"春節,農曆初一"',
    ].join('\r\n');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(taiwanCatalog(taiwanCalendar(2022, '2022'), calendar))
      .mockResolvedValueOnce(new Response(csv, { headers: { 'content-type': 'application/octet-stream' } }));
    vi.stubGlobal('fetch', fetchMock);

    const expected = [
      { date: '2023-01-01', name: '開國紀念日', localName: '開國紀念日', global: true, counties: null },
      { date: '2023-01-02', name: '補假', localName: '補假', global: true, counties: null },
      { date: '2023-01-22', name: '春節,農曆初一', localName: '春節,農曆初一', global: true, counties: null },
    ];
    expect((await svc.getHolidays('2023', 'TW')).data).toEqual(expected);
    expect((await svc.getHolidays('2023', 'tw')).data).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const requestOptions = expect.objectContaining({ signal: expect.any(AbortSignal), redirect: 'error' });
    expect(fetchMock).toHaveBeenNthCalledWith(1, taiwanCatalogUrl, requestOptions);
    expect(fetchMock).toHaveBeenNthCalledWith(2, calendar.resourceDownloadUrl, requestOptions);
  });

  it('chooses the newest official revision and reads its Big5 CSV', async () => {
    const latest = taiwanCalendar(2025, '2025-latest', '（1141020更新）', 'BIG5');
    // Official-style Big5 rows for the October 24 substitute day and October 25 holiday.
    const csv = Buffer.from(
      'puikuKTptMEsrFC0wSysT6dfqfGwsiyzxrX5DQoyMDI1MTAyNCykrSwyLLjJsLINCjIwMjUxMDI1LKS7LDIsu0/GV6X6tF+6W6r3qvmlarnnwFmkarG2rPapwKTpDQo=',
      'base64',
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        taiwanCatalog(
          latest,
          taiwanCalendar(2025, '2025-older', '(1140613更新)'),
          taiwanCalendar(2025, '2025-original'),
          taiwanCalendar(2025, '2025-google', '_Google行事曆專用(修正版)'),
        ),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array(csv)));
    vi.stubGlobal('fetch', fetchMock);

    const october25 = '臺灣光復暨金門古寧頭大捷紀念日';
    expect((await svc.getHolidays('2025', 'TW')).data).toEqual([
      { date: '2025-10-24', name: '補假', localName: '補假', global: true, counties: null },
      { date: '2025-10-25', name: october25, localName: october25, global: true, counties: null },
    ]);
    expect(fetchMock).toHaveBeenLastCalledWith(latest.resourceDownloadUrl, expect.anything());
  });

  it('only follows official Taiwan CSV links from the catalog', async () => {
    const calendar = taiwanCalendar(2026, '2026');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(taiwanCatalog({ ...calendar, resourceDownloadUrl: 'https://example.test/calendar.csv' }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await asLegacyResult(svc.getHolidays('2026', 'TW'))).toEqual({
      error: 'Failed to fetch holidays',
      status: 502,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache a missing or malformed Taiwan calendar', async () => {
    const calendar = taiwanCalendar(2026, '2026');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(taiwanCatalog(taiwanCalendar(2025, '2025')))
      .mockResolvedValueOnce(taiwanCatalog(calendar))
      .mockResolvedValueOnce(new Response(`${taiwanCsvHeader}\r\n20260230,一,2,補假`))
      .mockResolvedValueOnce(taiwanCatalog(calendar))
      .mockResolvedValueOnce(new Response(`${taiwanCsvHeader}\r\n20260101,四,2,開國紀念日`));
    vi.stubGlobal('fetch', fetchMock);

    const error = { error: 'Failed to fetch holidays', status: 502 };
    expect(await asLegacyResult(svc.getHolidays('2026', 'TW'))).toEqual(error);
    expect(await asLegacyResult(svc.getHolidays('2026', 'TW'))).toEqual(error);
    expect((await svc.getHolidays('2026', 'TW')).data).toEqual([
      { date: '2026-01-01', name: '開國紀念日', localName: '開國紀念日', global: true, counties: null },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('VACAY-SVC-070g: rejects an invalid v4 payload without caching it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [{ date: '2026-01-01', name: 'New Year' }] })
      .mockResolvedValueOnce({ ok: true, json: async () => [] });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    expect(await asLegacyResult(fresh.getHolidays('2026', 'CN'))).toEqual({
      error: 'Failed to fetch holidays',
      status: 502,
    });
    expect((await fresh.getHolidays('2026', 'CN')).data).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('VACAY-SVC-070a: refuses malformed holiday URL segments', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    for (const [year, country] of [
      ['../../..', 'DE'],
      ['2026', 'DE/../../x'],
      ['20xx', 'DE'],
      ['2026', 'DEU'],
    ]) {
      expect(await asLegacyResult(fresh.getHolidays(year, country))).toEqual({
        error: 'Failed to fetch holidays',
        status: 502,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('VACAY-SVC-070b: refuses a malformed school holiday country code', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    expect(await asLegacyResult(fresh.getSchoolHolidayRegions('DE&countryIsoCode=FR'))).toEqual({
      error: 'Failed to fetch school holiday regions',
      status: 502,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('VACAY-SVC-070c: rejects a provider body over the declared size cap', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: (h: string) => (h === 'content-length' ? String(50 * 1024 * 1024) : null) },
      json: async () => [{ date: '2026-01-01' }],
    });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    expect(await fresh.getCountries()).toEqual({ data: [taiwan] });
    expect(await asLegacyResult(fresh.getHolidays('2026', 'DE'))).toEqual({
      error: 'Failed to fetch holidays',
      status: 502,
    });
  });

  it('VACAY-SVC-070d: rejects a chunked provider body when its stream exceeds the size cap', async () => {
    const payload = `[${'{"date":"2026-01-01"},'.repeat(200_000)}{"date":"2026-12-24"}]`;
    const fetchMock = vi.fn().mockImplementation(async () => {
      let sent = false;
      return {
        ok: true,
        headers: { get: () => null },
        body: {
          getReader: () => ({
            read: async () =>
              sent ? { done: true } : ((sent = true), { done: false, value: new TextEncoder().encode(payload) }),
            cancel: async () => undefined,
          }),
          cancel: async () => undefined,
        },
        json: async () => JSON.parse(payload),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    expect(await asLegacyResult(fresh.getHolidays('2026', 'DE'))).toEqual({
      error: 'Failed to fetch holidays',
      status: 502,
    });
    expect(await fresh.getCountries()).toEqual({ data: [taiwan] });
  });

  it('VACAY-SVC-071: uses the holiday cache until its TTL expires', async () => {
    const { plan } = await setupUserWithPlan();
    await updateRows(orm(), VacayPlans, { id: plan.id }, { holidays_enabled: 1 });
    await insertRow(orm(), VacayHolidayCalendars, { plan: plan.id, region: 'DE' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal('fetch', fetchMock);
    const fresh = svc;

    await fresh.applyHolidayCalendars(plan.id);
    const afterFirst = fetchMock.mock.calls.length;
    await fresh.applyHolidayCalendars(plan.id);
    expect(fetchMock.mock.calls.length).toBe(afterFirst);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1);
      await fresh.applyHolidayCalendars(plan.id);
      expect(fetchMock.mock.calls.length).toBeGreaterThan(afterFirst);
    } finally {
      vi.useRealTimers();
    }
  });
});
