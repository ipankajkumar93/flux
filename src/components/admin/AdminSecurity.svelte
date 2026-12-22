<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Router password and Dropbear SSH (port, password logins, keys) with the lockout check.
  import { ADMIN_PASSWORD_MAX, adminPasswordProblem } from '../../lib/adminView';
  import { session } from '../../lib/stores';
  import { sshLockoutProblem, type SshCfg } from '../../lib/system';
  import Help from '../Help.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    pw1: string;
    pw2: string;
    ssh: SshCfg | null;
    busy: boolean;
    onChangePassword: () => void;
    onSaveSsh: () => void;
  }
  let { pw1 = $bindable(), pw2 = $bindable(), ssh = $bindable(), busy, onChangePassword, onSaveSsh }: Props = $props();

  const lockout = $derived(ssh ? sshLockoutProblem(ssh) : '');
</script>

{#if !$session.readOnly}
  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h"><h2>{tr('common.routerPassword', 'Router password')}</h2></div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">{tr('adminSecurity.newPassword', 'New password')}</div>
        <div class="ctl">
          <PasswordInput
            bind:value={pw1}
            policy={true}
            maxLen={ADMIN_PASSWORD_MAX}
            style="width:min(300px,100%);min-width:0"
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.confirm', 'Confirm')}</div>
        <div class="ctl"><PasswordInput bind:value={pw2} style="width:min(300px,100%);min-width:0" /></div>
      </div>
      <div class="form-actions">
        <button
          class="btn primary"
          onclick={onChangePassword}
          disabled={busy || Boolean(adminPasswordProblem(pw1, pw2))}
        >
          {tr('adminSecurity.changePassword', 'Change password')}
        </button>
      </div>
    </div>
  </div>
{/if}

{#if ssh?.installed}
  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h">
      <h2>{tr('adminSecurity.sshAccessDropbear', 'SSH Access (Dropbear)')}</h2>
      <span class="statechip st-ok">{tr('adminSecurity.port', 'Port {v}', { v: ssh.port || '22' })}</span>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">{tr('adminSecurity.sshPort', 'SSH Port')}</div>
        <div class="ctl">
          <input type="text" class="mono" bind:value={ssh.port} style="width:100px" disabled={$session.readOnly} />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('adminSecurity.passwordAuthentication', 'Password authentication')}</div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={ssh.passwordAuth} disabled={$session.readOnly} /><span class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('adminSecurity.allowRootPasswordLogin', 'Allow root password login')}</div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={ssh.rootPasswordAuth} disabled={$session.readOnly} /><span
              class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
      </div>
      <div class="form-row" style="align-items:flex-start">
        <div class="lbl">
          {tr('adminSecurity.authorizedSshKeys', 'Authorized SSH Keys')}<Help text={tr('adminSecurity.publicKeysSshIdEd25519', 'Public keys (~/.ssh/id_ed25519.pub) allowed to log in without a password.')} />
        </div>
        <div class="ctl" style="flex:1">
          <textarea rows="3" bind:value={ssh.keys} placeholder={tr('adminSecurity.sshEd25519Aaaa', 'ssh-ed25519 AAAA…')} disabled={$session.readOnly}
          ></textarea>
        </div>
      </div>
      {#if lockout}<div class="top-banner banner-warn" role="alert" style="margin:0 0 12px">{lockout}</div>{/if}
      {#if !$session.readOnly}<div class="form-actions">
          <button class="btn primary" onclick={onSaveSsh} disabled={busy || Boolean(lockout)}>{tr('adminSecurity.saveSsh', 'Save SSH')}</button>
        </div>{/if}
    </div>
  </div>
{/if}
