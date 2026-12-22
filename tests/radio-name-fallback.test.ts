// U-R4c (C-37 residual): no assumed `radio0`. Without a radio, the country list is the built-in one and
// iwinfo is not asked about a device that may not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadCountryList } from '../src/lib/wireless';

test('loadCountryList without a radio returns the built-in list and makes no iwinfo call', async () => {
  const asked: unknown[] = [];
  const router = createMockRouter({
    handlers: {
      'iwinfo.countrylist': (p) => {
        asked.push(p.device);
        return { results: [{ iso3166: 'DE', country: 'Germany' }] };
      }
    }
  });
  try {
    const list = await loadCountryList('');
    assert.deepEqual(asked, []);
    assert.ok(list.some((c) => c.code === 'US'));
  } finally {
    router.restore();
  }
});

test('loadCountryList asks iwinfo about the radio it is given', async () => {
  const asked: unknown[] = [];
  const router = createMockRouter({
    handlers: {
      'iwinfo.countrylist': (p) => {
        asked.push(p.device);
        return { results: [{ iso3166: 'DE', country: 'Germany' }] };
      }
    }
  });
  try {
    assert.deepEqual(await loadCountryList('phy1-ap0'), [{ code: 'DE', name: 'Germany' }]);
    assert.deepEqual(asked, ['phy1-ap0']);
  } finally {
    router.restore();
  }
});
