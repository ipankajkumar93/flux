// One way to run a command on the router through rpcd `file.exec` (Phase 4, U-R2; closes the C-79
// "four wrappers, four success rules" residual). The ACL decides which commands may run; callers pass
// the absolute paths the ACL lists.
import { UbusError, defaultUbusClient, type CallOptions, type UbusClient } from './ubus';
import { RUN_HELPER, helperArgs } from './runHelper';
import { ExecReply, parseReply } from './schemas';

export interface ExecResult {
  /** True only for exit code 0. A reply without a numeric code is NOT success (C-75). */
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run `command` and return its result. A non-zero exit does not throw (check `ok`); transport, ACL
 * (code 6), not-found (4) and timeout (7) errors throw `UbusError` as from any ubus call.
 * `params` is sent only when given, so the request the ACL sees is unchanged from before.
 * Commands with a free argument go through the checking helper on the router (runHelper.ts); a beacon
 * whose Flux is older has neither the helper (4) nor its permission (6), so it gets the plain command.
 */
export async function execFile(
  command: string,
  params?: string[],
  opts: CallOptions = {},
  client: UbusClient = defaultUbusClient
): Promise<ExecResult> {
  const checked = helperArgs(command, params);
  if (checked) {
    try {
      return await execDirect(RUN_HELPER, checked, opts, client);
    } catch (e) {
      if (!(e instanceof UbusError) || (e.code !== 4 && e.code !== 6)) throw e;
    }
  }
  return execDirect(command, params, opts, client);
}

async function execDirect(
  command: string,
  params: string[] | undefined,
  opts: CallOptions,
  client: UbusClient
): Promise<ExecResult> {
  const req = params ? { command, params } : { command };
  const r = parseReply(ExecReply, await client.call<unknown>('file', 'exec', req, opts), `file.exec ${command}`);
  const code = r.code ?? null;
  return { ok: code === 0, code, stdout: r.stdout, stderr: r.stderr };
}

/** `execFile` that throws on failure (stderr, else the exit status) and returns stdout. */
export async function execOk(
  command: string,
  params?: string[],
  opts: CallOptions = {},
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const r = await execFile(command, params, opts, client);
  if (r.ok) return r.stdout;
  throw new Error(
    r.stderr.trim() ||
      (r.code === null ? `${command}: no exit status from the router` : `${command} exited with ${r.code}`)
  );
}

/** Plain-language reason a command could not be started (for toasts and status lines). */
export function execErrorText(command: string, e: unknown): string {
  const code = e instanceof UbusError ? e.code : -1;
  if (code === 4)
    return `The \`${command}\` command was not found on the router (rpcd looks in /usr/sbin, /usr/bin, /sbin, /bin).`;
  if (code === 6)
    return `The router's access rules (rpcd ACL) do not allow running \`${command}\`. Reinstall or update the flux package.`;
  if (code === 7) return `\`${command}\` did not respond in time.`;
  return `Could not run \`${command}\`: ${e instanceof Error ? e.message : String(e)}`;
}
