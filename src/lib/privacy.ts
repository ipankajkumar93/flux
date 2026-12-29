// Privacy: is the eye in the top bar open or closed? The part every page loads, so it is kept small: the list
// (privacyList.ts), the matching (privacyMatch.ts) and the page watcher (privacyScreen.ts) are loaded when needed.
import { writable } from 'svelte/store';
import { tr } from './i18n';
import { toast } from './toast';

const STORAGE_KEY = 'flux-privacy';

function readHidden(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'hidden';
  } catch {
    return false; // storage may be unavailable
  }
}

/** True = the eye is closed: private values are blurred. Remembered in this browser. */
export const privacyHidden = writable<boolean>(readHidden());
privacyHidden.subscribe((hidden) => {
  try {
    localStorage.setItem(STORAGE_KEY, hidden ? 'hidden' : 'shown');
  } catch {
    /* storage may be unavailable */
  }
});

let screen: Promise<void> | undefined;

/**
 * Loads the page watcher when the eye is closed for the first time; most visits never need it. Without it nothing
 * would be hidden, so the eye opens again and says why.
 */
function loadScreen(): Promise<void> {
  screen ??= import('./privacyScreen').then(
    (m) => m.startPrivacyScreen(),
    () => {
      screen = undefined;
      privacyHidden.set(false);
      toast(tr('privacy.loadFailed', 'Could not hide private details. Reload the page and try again.'), 'error');
    }
  );
  return screen;
}

/** Follows the eye from now on. Resolves once a closed eye really hides, so the first screen can wait for it. */
export function startPrivacy(): Promise<void> {
  let first: Promise<void> = Promise.resolve();
  privacyHidden.subscribe((hidden) => {
    if (hidden) first = loadScreen();
  });
  return first;
}

type Matcher = typeof import('./privacyMatch');
let match: Matcher | undefined;
let loading = false;
/** Replies that arrived before the matching was loaded; none is dropped, or its names would stay readable. */
let waiting: unknown[] = [];

/** Learns the private names in a router reply and returns the reply unchanged. */
export function learnPrivate<T>(reply: T): T {
  if (match) {
    match.learnNames(reply);
    return reply;
  }
  waiting.push(reply);
  if (!loading) {
    loading = true;
    void import('./privacyMatch')
      .then((m) => {
        match = m;
        waiting.forEach(m.learnNames);
        waiting = [];
      })
      .catch(() => undefined) // tried again with the next reply
      .finally(() => (loading = false));
  }
  return reply;
}

/** Logout: forget every learned name. */
export function forgetPrivate(): void {
  waiting = [];
  match?.forgetNames();
}
