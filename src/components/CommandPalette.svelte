<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import { confirmState } from '../lib/confirm';
  import { onMount, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { paletteOpen, go, toggleTheme } from '../lib/stores';
  import { QUICK_PAGES, pageMeta, navToneFor, pageVisual, buildPageSearchText, matchesQuery, type NavTone } from '../lib/nav';
  import { plugins } from '../lib/plugins';
  import { openResult } from '../lib/jump';
  import { buildEntries, searchEntries, type SearchEntry, type SearchIndex } from '../lib/search';

  interface Cmd { label: string; sub?: string | undefined; searchText: string; icon: string; tone: NavTone; cat: string; run: () => void; }

  const pages: Cmd[] = QUICK_PAGES.map((p) => {
    const meta = pageMeta(p.id);
    const sub = p.pageTitle && p.pageTitle !== p.label
      ? p.pageTitle
      : meta.tabLabel && meta.tabLabel !== p.label
        ? meta.tabLabel
        : undefined;
    return {
      label: p.label,
      sub,
      searchText: buildPageSearchText(p),
      icon: p.icon,
      tone: navToneFor(p.id),
      cat: p.cat,
      run: () => go(p.id)
    };
  });
  const actions: Cmd[] = [
    { label: 'Toggle dark / light theme', searchText: 'toggle dark light theme appearance', icon: 'i-moon', tone: 'violet', cat: 'Action', run: toggleTheme }
  ];
  let pluginPages = $derived($plugins
    .filter((p) => !QUICK_PAGES.some((qp) => qp.id === p.id))
    .map((p): Cmd => ({
      label: p.title,
      searchText: `${p.title} plugin`,
      icon: p.icon?.startsWith('i-') ? p.icon : 'i-plugin',
      tone: 'violet',
      cat: 'Plugin',
      run: () => go(p.id)
    })));
  let pluginCmds = $derived($plugins.flatMap((p) => (p.commands ?? []).map((c): Cmd => ({
    label: c.label,
    sub: p.title,
    searchText: `${c.label} ${p.title} plugin`,
    icon: 'i-plugin',
    tone: 'violet',
    cat: 'Plugin',
    run: c.run
  }))));
  let all = $derived([...pages, ...actions, ...pluginPages, ...pluginCmds] as Cmd[]);

  let q = $state('');
  let active = $state(0);
  let input = $state<HTMLInputElement>();

  // Every card and sub tab: loaded when the search is first opened.
  let entries = $state.raw<SearchEntry[]>([]);
  function loadIndex() {
    if (entries.length) return;
    import('../lib/searchIndex.json')
      .then((m) => (entries = buildEntries(m.default as unknown as SearchIndex)))
      .catch((e) => console.warn('[flux] search index did not load:', e)); // pages are still found; tried again next time
  }
  let filtered = $derived([
    ...all.filter((c) => matchesQuery(c.searchText, q)),
    ...searchEntries(entries, q).map((e): Cmd => ({
      label: e.label,
      sub: e.path,
      searchText: '',
      icon: pageVisual(e.page).icon,
      tone: navToneFor(e.page),
      cat: e.kind === 't' ? tr('commandPalette.tab', 'Tab') : tr('commandPalette.card', 'Card'),
      run: () => void openResult(e)
    }))
  ]);
  $effect.pre(() => {
    if (active >= filtered.length) active = 0;
  });

  function run(c: Cmd) {
    paletteOpen.set(false);
    c.run();
  }

  // No navigation or commands while a change is waiting for Keep/Revert (see ConfirmApply).
  $effect.pre(() => {
    if ($confirmState.active && $paletteOpen) paletteOpen.set(false);
  });

  function onKey(e: KeyboardEvent) {
    if ($confirmState.active) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      paletteOpen.update((v) => !v);
      return;
    }
    if (!$paletteOpen) return;
    if (e.key === 'Escape') paletteOpen.set(false);
    else if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(filtered.length - 1, active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (filtered[active]) run(filtered[active]!); } // truthiness checked just before
  }

  onMount(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  $effect.pre(() => {
    if ($paletteOpen) {
      q = '';
      active = 0;
      untrack(loadIndex);
      setTimeout(() => input?.focus(), 20);
    }
  });
</script>

{#if $paletteOpen}
  <div
    class="overlay top"
    role="presentation"
    use:closing
    onclick={(e) => { if (e.target === e.currentTarget) paletteOpen.set(false); }}
  >
    <div class="cmdbox" role="dialog" aria-modal="true" aria-label={tr('commandPalette.searchFlux', 'Search Flux')} use:dialogFocus>
      <div class="cmd-in">
        <Icon name="i-search" />
        <input type="text" bind:this={input} bind:value={q} placeholder={tr('commandPalette.searchSettingsToolsAndActions', 'Search pages, tabs and cards…')} spellcheck="false" autocomplete="off" />
      </div>
      <div class="cmd-results">
        {#if filtered.length}
          {#each filtered as c, i (i)}
            <button type="button" class="cmd-item" class:active={i === active} aria-current={i === active}
              onclick={() => run(c)} onmousemove={() => (active = i)}>
              <span class="ci tone-{c.tone}" aria-hidden="true"><Icon name={c.icon} size={16} /></span>
              <span class="ct"><b>{c.label}</b>{#if c.sub}<small class="csub">{c.sub}</small>{/if}</span>
              <span class="cat">{c.cat}</span>
            </button>
          {/each}
        {:else}
          <div class="cmd-empty">{tr('commandPalette.noMatches', 'No matches.')}</div>
        {/if}
      </div>
      <div class="cmd-foot"><span><b>↑↓</b> {tr('commandPalette.move', 'move')}</span><span><b>↵</b> {tr('common.open', 'open')}</span><span><b>{tr('commandPalette.esc', 'esc')}</b> {tr('commandPalette.close', 'close')}</span></div>
    </div>
  </div>
{/if}
