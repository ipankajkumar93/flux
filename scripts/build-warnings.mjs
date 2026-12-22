// Build warnings that must fail `vite build` (U-BUILD-apmode-import). Used by vite.config.ts.
// INEFFECTIVE_DYNAMIC_IMPORT: a module loaded with import() is also imported statically from another
// chunk, so the lazy load splits nothing and only hides where the code really lives.

/** Warning codes that stop the build. */
export const FATAL_BUILD_WARNINGS = ['INEFFECTIVE_DYNAMIC_IMPORT'];

/**
 * Rolldown `onwarn` hook: throws on a fatal warning, passes every other warning on unchanged.
 * @param {{ code?: string, message: string }} warning
 * @param {(w: { code?: string, message: string }) => void} defaultHandler
 */
export function onBuildWarning(warning, defaultHandler) {
  if (warning.code && FATAL_BUILD_WARNINGS.includes(warning.code)) {
    throw new Error(`Build stopped on ${warning.code}: ${warning.message}`);
  }
  defaultHandler(warning);
}
