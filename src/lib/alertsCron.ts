// U-TD6a: `# flux-alerts-mesh` cron line (mesh-offline check every 5 minutes).
// Goes through the shared crontab editor: a failed read aborts instead of wiping other jobs (C-72).
import { editCrontab, replaceMarkedCronLines } from './services';

export const ALERTS_MESH_TAG = '# flux-alerts-mesh';
export const ALERTS_MESH_CRON_LINE = `*/5 * * * * /usr/libexec/rpcd/flux.alerts call check_mesh ${ALERTS_MESH_TAG}`;

export function updateAlertsMeshCron(crontab: string, enabled: boolean): string {
  return replaceMarkedCronLines(crontab, [ALERTS_MESH_TAG], enabled ? [ALERTS_MESH_CRON_LINE] : []);
}

export async function syncAlertsMeshCron(enabled: boolean): Promise<void> {
  await editCrontab((cur) => updateAlertsMeshCron(cur, enabled));
}
