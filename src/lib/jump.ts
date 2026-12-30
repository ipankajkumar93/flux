// Jumps to a card of a page. The code for it (reveal.ts) is loaded at the first jump: it is not part of the sign-in page.
import type { SearchEntry } from './search';

const reveal = () => import('./reveal');

export const openResult = async (e: SearchEntry): Promise<void> => (await reveal()).openResult(e);
/** The card where the root password is set: of this router, or of the access point `ip`. */
export const openPasswordCard = async (ip = ''): Promise<void> => (await reveal()).openPasswordCard(ip);
