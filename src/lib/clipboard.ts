// Copy text to the clipboard (Phase 5, U-X8). `navigator.clipboard` exists only in secure contexts,
// and a router is often opened over plain HTTP, so fall back to a hidden textarea + execCommand.
// Returns whether the copy happened; callers show their own success/failure message.

type ClipboardEnv = {
  clipboard?: { writeText?: (t: string) => Promise<void> } | undefined;
  doc?: Pick<Document, 'createElement' | 'execCommand' | 'body' | 'activeElement'> | undefined;
};

function defaultEnv(): ClipboardEnv {
  return {
    clipboard: typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
    doc: typeof document !== 'undefined' ? document : undefined
  };
}

export async function copyText(text: string, env: ClipboardEnv = defaultEnv()): Promise<boolean> {
  if (env.clipboard?.writeText) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied or not focused: try the legacy path.
    }
  }
  const doc = env.doc;
  if (!doc?.body) return false;
  const prev = doc.activeElement as HTMLElement | null;
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  doc.body.appendChild(ta);
  ta.select();
  let ok: boolean;
  try {
    ok = doc.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  prev?.focus?.({ preventScroll: true });
  return ok;
}
