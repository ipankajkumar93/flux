// proof() for rows whose test always drives the same roles, whatever HIL_COLUMN says.
import { proof, type Role } from './proof';

export function proofAs(row: string, what: string | string[], ...roles: Role[]): void {
  for (const w of [what].flat()) for (const r of roles) proof(row, w, r);
}
