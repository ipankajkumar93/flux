// The roaming service of both routers, for a computer that must join the access point it is told to: with steering on,
// it is refused there (status 17, HW-156) while the other one hears it better.
import { AP, GW, trySh } from './router';

const PID = '/tmp/hil-steering.pid';
const stop = `kill $(cat ${PID} 2>/dev/null) 2>/dev/null; rm -f ${PID}`;

/**
 * Off: in memory only. A reload of the network makes the service read its settings again, also some seconds later, so it
 * is said again for a minute. On: the service starts afresh.
 */
export function steering(on: boolean): void {
  const off = `ubus call usteer update_config '{"assoc_steering":false,"aggressiveness":0,"load_balancing_threshold":0,"band_steering_threshold":0,"min_snr":0}'`;
  for (const ip of [GW, AP])
    trySh(
      ip,
      on
        ? `${stop}; /etc/init.d/usteer restart`
        : `${stop}; ${off}; (for i in $(seq 30); do sleep 2; ${off}; done) >/dev/null 2>&1 </dev/null & echo $! > ${PID}`
    );
}
