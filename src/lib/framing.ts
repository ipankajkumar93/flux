import { tr } from './i18n';

type FrameWindow = { self: unknown; top: unknown; location: { origin: string } };

/**
 * Whether another website shows this page inside a frame. It could lay its own buttons over ours and get
 * clicks on a signed-in router (clickjacking, S-24). The CSP in index.html cannot forbid that: browsers
 * ignore frame-ancestors in a <meta> tag, and Flux does not set the web server's headers.
 */
export function framedByOtherSite(win: FrameWindow): boolean {
  if (win.top === win.self) return false;
  try {
    return (win.top as FrameWindow).location.origin !== win.location.origin;
  } catch {
    return true; // the browser hides the outer page's address: it is another site
  }
}

/** Shown instead of the app: nothing to click but a link that opens Flux in its own tab. */
export function showFramedNotice(target: HTMLElement, url: string): void {
  const box = document.createElement('div');
  box.className = 'framed-notice';
  const text = document.createElement('p');
  text.textContent = tr('framing.text', 'For your safety, Flux does not run inside another website.');
  const link = document.createElement('a');
  link.className = 'btn primary';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = tr('framing.open', 'Open Flux in its own tab');
  box.append(text, link);
  target.replaceChildren(box);
}
