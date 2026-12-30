// Makes a router refuse the settings writes of everyone signed in to its web page, as it does for a session without the
// right: the session stays, its write access to one config is taken away. End it with a sign-out (the sessions go).
import { sh } from './router';

export function refuseWrites(ip: string, config: string): number {
  // Session ids are secrets: only their number is given back.
  return Number(
    sh(
      ip,
      `n=0; for s in $(ubus call session list | sed -n 's/.*"ubus_rpc_session": "\\([0-9a-f]*\\)".*/\\1/p' | grep -v '^0*$'); do ubus call session revoke "{\\"ubus_rpc_session\\":\\"$s\\",\\"scope\\":\\"uci\\",\\"objects\\":[[\\"${config}\\",\\"write\\"]]}" && n=$((n+1)); done; echo $n`
    )
  );
}
/** Ends every web session of a router, so the next sign-in has all rights again. */
export function endSessions(ip: string): void {
  sh(
    ip,
    `for s in $(ubus call session list | sed -n 's/.*"ubus_rpc_session": "\\([0-9a-f]*\\)".*/\\1/p' | grep -v '^0*$'); do ubus call session destroy "{\\"ubus_rpc_session\\":\\"$s\\"}"; done; true`
  );
}
