// Phase 7 HIL: open every Flux route on one router and collect what is wrong (errors, sideways scroll),
// plus each route's visible text so a row can assert role-specific content.
import type { Page } from '@playwright/test';
import { openRoute, sidewaysOverflow, watchErrors } from './ui';
import { ALL_ROUTES } from './routes';

export interface SweepResult {
  problems: string[];
  text: Record<string, string>;
}

/** The page must already be signed in. */
export async function sweepRoutes(page: Page, routes: readonly string[] = ALL_ROUTES): Promise<SweepResult> {
  const errors = watchErrors(page);
  const problems: string[] = [];
  const text: Record<string, string> = {};
  for (const id of routes) {
    const mark = errors.length;
    await openRoute(page, id);
    await page.waitForTimeout(1500);
    const over = await sidewaysOverflow(page);
    if (over > 1) problems.push(`#${id}: scrolls sideways by ${over}px`);
    for (const e of errors.slice(mark)) problems.push(`#${id}: ${e}`);
    text[id] = await page.locator('.main').innerText().catch(() => '');
  }
  return { problems, text };
}
