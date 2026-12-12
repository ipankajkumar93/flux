import { existsSync } from 'node:fs';
import { join } from 'node:path';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

await readStdin().catch(() => '');

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const hasAgents = existsSync(join(root, 'AGENTS.md'));

const additionalContext = [
  '=== MANDATORY OPENWRT / FLUX SESSION BOOTSTRAP ===',
  hasAgents
    ? 'AGENTS.md is active at the repository root. Strictly obey ALL rules in AGENTS.md (Sections 0-9).'
    : 'Strictly obey AGENTS.md OpenWrt & front-end engineering rules.',
  '',
  'REQUIRED ON EVERY TASK START:',
  '1. Activate skill `openwrt-task-bootstrap` BEFORE modifying code or router state:',
  '   - Identify target OpenWrt release (`ubus call system board` or ask the user; never assume).',
  '   - Check latest and previous stable release notes on openwrt.org (or explicitly report missing web access and ask the user).',
  '   - Check `uci changes` before staging any UCI modification.',
  '   - Output the Plan-First summary (Goal, Files, ubus/UCI touched, Compatibility note, Failure modes, Rollback/recovery, Test plan) and WAIT FOR APPROVAL on risky tasks (network, wireless, firewall, auth, packaging).',
  '2. Activate domain skills automatically as needed:',
  '   - `openwrt-device-agnostic` to target standard OpenWrt + LuCI APIs dynamically (never device/vendor-specific logic).',
  '   - `openwrt-ubus-safety` for `src/lib/*`, ubus/UCI, rollback, validation, and `openwrt/files/usr/share/rpcd/acl.d/flux.json`.',
  '   - `flux-frontend-standards` for `src/screens/*`, `src/components/*`, CSS, accessibility, CSP/offline safety, and `<LuciMap>`.',
  '   - `openwrt-verification-dod` before wrapping up (run `npm run check && npm run build:gz`, verify Definition of Done, label VERIFIED vs UNVERIFIED honestly).',
  '   - `flux-code-quality` on every code edit: top priority for new AND touched existing code (single source of truth, explicit reactivity, tested pure helpers, no duplication).'
].join('\n');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext
    }
  })
);
