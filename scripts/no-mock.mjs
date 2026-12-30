// Router builds: src/lib/mockUbus.ts (the demo's fake router) is replaced by this stand-in, so none of its data or
// code gets into the package. The demo (VITE_MOCK=true) and `vite dev` keep the real one.
export const NO_MOCK = `export { MOCK_ENABLED } from './mockFlag';
export const activeMockFault = () => null;
export const mockCall = () => { throw new Error('no mock in a router build'); };
`;

/** @param {boolean} demo true for the demo build @returns {any} */
export function withoutMock(demo) {
  return {
    name: 'flux-without-mock',
    enforce: 'pre',
    apply: (_config, env) => env.command === 'build' && !demo,
    load: (id) => (/\/src\/lib\/mockUbus\.ts$/.test(id.split('?')[0] ?? '') ? NO_MOCK : null)
  };
}
