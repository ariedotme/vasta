<script setup lang="ts">
// Single Sign-On: connect your account to the server's identity provider (OpenID Connect, docs/accounts.md)
// to sign in without the password, or disconnect it. Shown only when the server has a provider.
// The server sends people back here with ?oidc=connected|taken|failed after the round trip.
import { computed, onMounted, ref } from 'vue'
import { authApi } from '../../lib/api.ts'
import { formatDate } from '../../lib/format.ts'
import { t } from '../../lib/i18n.ts'
import { confirmDialog } from '../../lib/overlays.ts'
import { loadSso, sso, takeFlag } from '../../lib/sso.ts'
import SettingsSection from './SettingsSection.vue'
import { errorText, field, primary, secondary } from './styles.ts'

const provider = computed(() => (sso.value?.enabled ? sso.value : null))
const name = computed(() => provider.value?.displayName ?? '')
// How the person is connected: the provider's name for them is shown, never used for anything else.
const identity = computed(() => provider.value?.identity ?? null)
// The session and the provider's return must be on the same site, so connecting needs the public address.
const atPublicUrl = computed(() => !!provider.value && location.origin === new URL(provider.value.publicUrl).origin)
const publicLink = computed(() => `${provider.value?.publicUrl ?? ''}/settings#oidc`)
// The address is a link inside the sentence: the translation keeps its own word order around it.
const ADDRESS = '\u0001'
const openAt = computed(() => t('settings.sso.openAt', { address: ADDRESS }).split(ADDRESS))

const result = ref<'connected' | 'taken' | 'failed' | ''>('')
const error = ref('')
const busy = ref(false)

onMounted(() => {
  const flag = takeFlag('oidc')
  if (flag === 'connected' || flag === 'taken' || flag === 'failed') result.value = flag
})

// Connecting asks for the account's password first: being signed in is not enough to add a way in.
const asking = ref(false)
const password = ref('')

function ask() {
  error.value = ''
  result.value = ''
  password.value = ''
  asking.value = true
}

async function connect() {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    location.assign((await authApi.oidcLink(password.value)).url)
  } catch (failure) {
    error.value = (failure as Error).message
    password.value = ''
    busy.value = false
  }
}

async function disconnect() {
  const ok = await confirmDialog({
    title: t('settings.sso.disconnectTitle', { name: name.value }),
    message: t('settings.sso.disconnectMessage', { name: name.value }),
    confirmLabel: t('settings.sso.disconnect'),
    danger: true,
  })
  if (!ok) return
  busy.value = true
  error.value = ''
  result.value = ''
  try {
    await authApi.oidcUnlink()
    await loadSso()
  } catch (failure) {
    error.value = (failure as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <SettingsSection v-if="provider" id="oidc" :title="t('settings.section.sso')" :description="t('settings.sso.description', { name })">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-line px-3 py-2 text-sm">
      <div class="min-w-0 flex-1 basis-48 break-words">
        <span>{{ provider.linked ? (identity?.label ? t('settings.sso.rowConnectedAs', { name, label: identity.label }) : t('settings.sso.rowConnected', { name })) : t('settings.sso.rowNotConnected', { name }) }}</span>
        <p v-if="identity" class="text-xs text-ink-faint">{{ t('settings.sso.since', { date: formatDate({ start: identity.connectedAt, resolution: 'time' }) }) }}</p>
      </div>
      <button v-if="provider.linked" class="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:hover:bg-red-950" :disabled="busy" @click="disconnect">{{ t('settings.sso.disconnect') }}</button>
      <button v-else-if="atPublicUrl && !asking" :class="secondary" :disabled="busy" @click="ask">{{ t('settings.sso.connect', { name }) }}</button>
      <form v-else-if="atPublicUrl" class="basis-full" @submit.prevent="connect">
        <input type="text" autocomplete="username" class="hidden" aria-hidden="true" tabindex="-1" />
        <label class="block text-sm font-medium" for="sso-password">{{ t('settings.sso.password') }}</label>
        <input id="sso-password" v-model="password" type="password" autocomplete="current-password" autofocus :class="field" />
        <div class="mt-2 flex flex-wrap justify-end gap-2">
          <button type="button" :class="secondary" :disabled="busy" @click="asking = false">{{ t('common.cancel') }}</button>
          <button type="submit" :class="primary" :disabled="busy || !password">{{ t('settings.sso.continue', { name }) }}</button>
        </div>
      </form>
      <p v-else class="basis-full text-ink-soft">
        {{ openAt[0] }}<a :href="publicLink" class="break-all text-accent hover:underline">{{ provider.publicUrl }}</a>{{ openAt[1] }}
      </p>
    </div>
    <p v-if="result === 'connected'" role="status" class="mt-3 text-sm text-ink-soft">{{ t('settings.sso.connected', { name }) }}</p>
    <p v-else-if="result" :class="errorText" class="mt-3" role="alert">{{ t(result === 'taken' ? 'settings.sso.taken' : 'settings.sso.failed', { name }) }}</p>
    <p v-if="error" :class="errorText" class="mt-3" role="alert">{{ error }}</p>
  </SettingsSection>
</template>
