<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The "erase this network's passwords" choice of every dialog in which an access point leaves the network.
  import PasswordInput from '../PasswordInput.svelte';
  import Loading from '../Loading.svelte';
  import { newPasswordProblem, type SharedPassword } from '../../lib/beaconErase';

  interface Props {
    erase: boolean;
    password: string;
    /** Does it use the Gateway's admin password? null = still checking. */
    shared: SharedPassword | null;
    monitored: boolean;
    /** The settings from before the mesh come back as well. */
    restore: boolean;
    disabled?: boolean;
  }

  let { erase = $bindable(), password = $bindable(), shared, monitored, restore, disabled = false }: Props = $props();

  const problem = $derived(erase && password ? newPasswordProblem(shared ?? 'unknown', password) : '');
</script>

<label class="followlbl u-flex u-items-flex-start u-gap-8 u-fs-13-5">
  <input type="checkbox" bind:checked={erase} {disabled} class="u-mt-3" />
  <span>{tr('eraseSecrets.erase', 'Erase this network’s passwords from the router')}</span>
</label>
{#if erase}
  <p class="hint u-m-6-0-0">
    {#if monitored}
      {tr('eraseSecrets.monitored', 'Deletes its saved copies of other routers’ settings. Its own Wi-Fi stays as it is.')}
    {:else if restore}
      {tr('eraseSecrets.withRestore', 'Deletes your Wi-Fi with its password, the saved copies and the change history. Its own Wi-Fi from before the mesh comes back.')}
    {:else}
      {tr('eraseSecrets.adopted', 'Deletes your Wi-Fi with its password, the saved copies and the change history. Its main Wi-Fi is off until you set up a new one, so reach it by cable.')}
    {/if}
  </p>
  {#if shared === null}
    <Loading at="erase-secrets" line label={tr('eraseSecrets.checking', 'Checking its admin password…')} />
  {:else if shared === 'own'}
    <p class="hint u-m-6-0-0">{tr('eraseSecrets.own', 'It has its own admin password, which stays.')}</p>
  {:else}
    <div class="es-pw">
      <label for="erase-new-pw">{tr('beaconErase.newAdminPassword', 'New admin password')}</label>
      <PasswordInput id="erase-new-pw" bind:value={password} {disabled} maxLen={128} autocomplete="new-password" placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')} />
      <p class="hint u-m-6-0-0">
        {#if shared === 'shared'}
          {tr('eraseSecrets.shared', 'It uses the Gateway’s admin password now. Write the new one down: you need it to sign in to this router.')}
        {:else}
          {tr('eraseSecrets.unknown', 'Fill this in if it uses the Gateway’s admin password, and write it down. Empty keeps its current password.')}
        {/if}
      </p>
      {#if problem}<p class="hint es-err" role="alert">{problem}</p>{/if}
    </div>
  {/if}
{:else}
  <p class="hint u-m-6-0-0">
    {tr('eraseSecrets.kept', 'The router keeps your Wi-Fi password, and the Gateway’s admin password if you shared it. If you sell it, lose it or give it away, change both.')}
  </p>
{/if}

<style>
  .es-pw {
    display: grid;
    gap: 6px;
    margin-top: 12px;
  }
  .es-pw > label {
    font-weight: 600;
    font-size: 13.5px;
  }
  .es-pw .es-err {
    color: var(--crit-text);
    margin: 0;
  }
</style>
