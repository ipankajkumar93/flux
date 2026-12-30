/** True in the demo and in `vite dev` without a router. On its own, so that a router build needs nothing of the mock. */
export const MOCK_ENABLED =
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_MOCK === 'true' || (import.meta.env.DEV && import.meta.env.VITE_MOCK !== 'false')
    : false;
