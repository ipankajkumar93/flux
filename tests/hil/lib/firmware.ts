// The firmware image a HIL row uploads to (FW-UPV) or flashes on (X3) a test router.
// Never a default: a stock image once replaced R2's wpad-mbedtls with the image's wpad-basic-mbedtls (a sysupgrade
// installs the image's packages; Flux's heal restores only Flux's own). The tester names the exact image every run.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';

export interface FirmwareImage {
  path: string;
  bytes: Buffer;
  sha: string;
}

export const FW_IMG_HELP =
  'Set HIL_FW_IMG to the exact sysupgrade image for this router (your own build, so the router keeps its packages, ' +
  'e.g. wpad-mbedtls). Optional: HIL_FW_SHA=<sha256> to pin it. Example: ' +
  'HIL_FW_IMG=/path/to/openwrt-…-squashfs-sysupgrade.bin npm run hil -- --project=desktop --grep @xlife';

/** Reads the image named in HIL_FW_IMG; throws (the row fails, nothing is flashed) when it is unset or wrong. */
export function firmwareImage(env: NodeJS.ProcessEnv = process.env): FirmwareImage {
  const path = (env.HIL_FW_IMG ?? '').trim();
  if (!path) throw new Error(`HIL_FW_IMG is not set. ${FW_IMG_HELP}`);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`HIL_FW_IMG: no image file at ${path}. ${FW_IMG_HELP}`);
  const bytes = readFileSync(path);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const want = (env.HIL_FW_SHA ?? '').trim().toLowerCase();
  if (want && want !== sha) throw new Error(`HIL_FW_IMG ${path}: sha256 ${sha} is not HIL_FW_SHA ${want}`);
  return { path, bytes, sha };
}
