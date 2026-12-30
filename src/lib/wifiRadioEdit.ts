// Country and transmit power in the Unified Wi-Fi forms. Both exist once on the router: transmit power per radio
// (`wifi-device.txpower`), the country for all radios. A form therefore holds only what the user changed and shows the
// router's own value for the rest, so it can never disagree with a band's own tab.
import { getUciConfig } from './schemas';
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { radioProblem, type WifiRadio } from './wireless';
import { countryChannelWarnings, txpowerProblem } from './wirelessView';

export interface RadioEdit {
  /** null: not touched. */
  country: string | null;
  /** Radio id → dBm, '' = driver default. Only radios the user changed. */
  txpower: Record<string, string>;
}
export const newRadioEdit = (): RadioEdit => ({ country: null, txpower: {} });

const code = (c: string) => c.trim().toUpperCase();

export const powerOf = (r: Pick<WifiRadio, 'id' | 'txpower'>, e: RadioEdit): string => e.txpower[r.id] ?? r.txpower;

/** The one country all bands get. When they differ (possible in LuCI), the first one that is set. */
export const countryOf = (radios: Pick<WifiRadio, 'country'>[], e: RadioEdit): string =>
  code(e.country ?? radios.find((r) => r.country.trim())?.country ?? '');

/** Bands have different countries now; saving gives all of them `countryOf`. */
export const countriesDiffer = (radios: Pick<WifiRadio, 'country'>[]): boolean =>
  new Set(radios.map((r) => code(r.country))).size > 1;

export const radioEditDirty = (radios: WifiRadio[], e: RadioEdit): boolean =>
  (e.country !== null && radios.some((r) => code(r.country) !== code(e.country!))) ||
  radios.some((r) => powerOf(r, e).trim() !== r.txpower.trim());

/** First problem with the entered values, naming the band; '' when all are fine. */
export function radioEditProblem(radios: WifiRadio[], e: RadioEdit): string {
  const bad = radioProblem({ channel: 'auto', htmode: '', country: countryOf(radios, e) });
  if (bad) return bad;
  for (const r of radios) {
    const power = txpowerProblem({ txpower: powerOf(r, e), txpowerOptions: r.txpowerOptions });
    if (power) return tr('wifiRadioEdit.onBand', '{band}: {problem}', { band: r.bandLabel, problem: power });
  }
  return '';
}

/** Fixed channels that the chosen country may forbid. */
export function radioEditWarnings(radios: WifiRadio[], e: RadioEdit): string[] {
  const country = countryOf(radios, e);
  const other = radios.find((r) => code(r.country) !== country);
  return other ? countryChannelWarnings({ ...other, country }, other, radios) : [];
}

/** Stages the changed values inside a Wi-Fi transaction. Values nobody touched here are not written. */
export async function stageRadioEdit(
  radios: WifiRadio[],
  e: RadioEdit,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const bad = radioEditProblem(radios, e);
  if (bad) throw new Error(bad);
  if (!radioEditDirty(radios, e) && !countriesDiffer(radios)) return;
  const now = await getUciConfig('wireless', client);
  if ((e.country !== null && radios.some((r) => code(r.country) !== code(e.country!))) || countriesDiffer(radios)) {
    const country = countryOf(radios, e);
    for (const [id, sec] of Object.entries(now)) {
      if (sec['.type'] !== 'wifi-device') continue;
      if (country) await client.uciSet('wireless', id, { country });
      else if (sec.country !== undefined) await client.uciDelete('wireless', id, 'country');
    }
  }
  for (const r of radios) {
    const power = powerOf(r, e).trim();
    if (power === r.txpower.trim()) continue;
    if (now[r.id]?.['.type'] !== 'wifi-device')
      throw new Error(
        tr('wireless.radioNoLongerExistsReload', 'Radio {id} no longer exists. Reload the page.', { id: r.id })
      );
    if (power) await client.uciSet('wireless', r.id, { txpower: power });
    else if (now[r.id]?.txpower !== undefined) await client.uciDelete('wireless', r.id, 'txpower');
  }
}
