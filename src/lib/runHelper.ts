// The router helper that checks commands with a free argument (S-28, S-30): one package name, one host, one
// device to wake, or Tailscale's options. rpcd's own permission is a text pattern over the whole command line and cannot do
// that. Script and exact forms: openwrt/files/usr/libexec/flux/run.

export const RUN_HELPER = '/usr/libexec/flux/run';

/** Flux's own packages keep fixed permissions of their own, so updating Flux never depends on the helper. */
const FLUX_PACKAGE = /^flux(-full|-mesh)?$/;

/** Arguments for the helper when `command` must go through it, else null. */
export function helperArgs(command: string, params: readonly string[] = []): string[] | null {
  const tool = command.slice(command.lastIndexOf('/') + 1);
  const verb = params[0] ?? '';
  let guarded: boolean;
  if (tool === 'apk') {
    guarded =
      ['add', 'del', 'search'].includes(verb) &&
      !(verb === 'add' && params.length === 3 && FLUX_PACKAGE.test(params[2] ?? ''));
  } else if (tool === 'tailscale') guarded = verb === 'set';
  else guarded = ['ping', 'traceroute', 'nslookup', 'etherwake', 'ether-wake'].includes(tool);
  return guarded ? [tool, ...params] : null;
}

/** The command the helper runs (for the mocks). Any other command is returned as it is. */
export function realCommand(command: string, params: string[]): { command: string; params: string[] } {
  return command === RUN_HELPER ? { command: params[0] ?? '', params: params.slice(1) } : { command, params };
}
