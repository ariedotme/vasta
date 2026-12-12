<script setup lang="ts">
// Logging in. On a server without accounts, creating the first one with the setup code from the
// server's log instead; with an invite link (?invite=…), making an account with it.
import { computed, onMounted, ref } from 'vue'
import VastaMark from '../components/VastaMark.vue'
import { authApi } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { join, logIn, session, setUp } from '../lib/session.ts'
import { loadSso, sso, takeFlag } from '../lib/sso.ts'

const code = ref('')
const name = ref('')
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)

const inviteCode = new URLSearchParams(location.search).get('invite') ?? ''
const invite = ref<{ invitedBy: string; spaceName?: string } | null>(null)
// Signing in through an identity provider (docs/accounts.md): the server says whether it has one, and
// sends people back here with ?signin=… when it turned them away.
const provider = computed(() => (sso.value?.enabled ? { name: sso.value.displayName, url: sso.value.loginUrl } : null))
const turnedAway = ref('')
const providerUrl = computed(() => {
  // Without ?signin=…, which may still be in the address when this runs before onMounted takes it.
  const params = new URLSearchParams(location.search)
  params.delete('signin')
  const next = `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`
  return provider.value ? `${provider.value.url}?next=${encodeURIComponent(next)}` : ''
})
onMounted(async () => {
  const signin = takeFlag('signin')
  await loadSso()
  if (signin && provider.value) turnedAway.value = t(signin === 'not-linked' ? 'auth.notLinked' : 'auth.signInFailed', { name: provider.value.name })
})
onMounted(async () => {
  if (!inviteCode || session.noUsers) return
  try {
    invite.value = await authApi.invite(inviteCode)
  } catch (failure) {
    error.value = (failure as Error).message
  }
})

const mode = computed(() => (session.noUsers ? 'setup' : invite.value ? 'join' : 'login'))
const ready = () => !!username.value.trim() && !!password.value && (mode.value !== 'setup' || !!code.value.trim())

async function submit() {
  if (!ready() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const account = { name: name.value.trim(), username: username.value.trim(), password: password.value }
    if (mode.value === 'setup') await setUp({ code: code.value, ...account })
    else if (mode.value === 'join') {
      await join({ code: inviteCode, ...account })
      history.replaceState(null, '', location.pathname)
    } else await logIn(account.username, account.password)
  } catch (failure) {
    error.value = (failure as Error).message
    if (mode.value === 'login') password.value = ''
  } finally {
    busy.value = false
  }
}

const field = 'mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-line-strong'
</script>

<template>
  <div class="grid h-full place-items-center bg-canvas px-4">
    <form class="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 shadow-sm" @submit.prevent="submit">
      <div class="mb-5 flex items-center gap-2">
        <VastaMark :size="22" class="text-ink" />
        <h1 class="text-lg font-semibold">{{ mode === 'login' ? 'Vasta' : t('auth.welcome') }}</h1>
      </div>
      <p v-if="mode === 'login' && provider && turnedAway" class="mb-3 text-sm text-red-600 dark:text-red-400">{{ turnedAway }}</p>
      <template v-if="mode === 'setup'">
        <p class="mb-4 text-sm text-ink-soft">
          {{ t('auth.setupIntro') }}
          (<code class="text-ink">docker logs vasta</code>).
        </p>
        <label class="block text-sm font-medium" for="setup-code">{{ t('auth.setupCode') }}</label>
        <input id="setup-code" v-model="code" autocomplete="off" autocapitalize="characters" spellcheck="false" autofocus placeholder="XXXX-XXXX-XXXX" :class="[field, 'font-mono uppercase']" />
      </template>
      <p v-else-if="mode === 'join' && invite" class="mb-4 text-sm text-ink-soft">
        {{
          invite.spaceName
            ? t('auth.invitedToSpace', { by: invite.invitedBy || t('common.someone'), space: invite.spaceName })
            : t('auth.invited', { by: invite.invitedBy || t('common.someone') })
        }}
      </p>
      <template v-if="mode !== 'login'">
        <label :class="['block text-sm font-medium', mode === 'setup' && 'mt-3']" for="setup-name">{{ t('auth.yourName') }}</label>
        <input id="setup-name" v-model="name" autocomplete="name" :autofocus="mode === 'join'" :class="field" />
      </template>
      <label :class="['block text-sm font-medium', mode !== 'login' && 'mt-3']" for="login-username">{{ t('auth.username') }}</label>
      <input id="login-username" v-model="username" autocomplete="username" autocapitalize="none" :autofocus="mode === 'login'" :class="field" />
      <label class="mt-3 block text-sm font-medium" for="login-password">{{ t('auth.password') }}</label>
      <input id="login-password" v-model="password" type="password" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" :class="field" />
      <p v-if="mode !== 'login'" class="mt-1 text-xs text-ink-faint">{{ t('auth.minChars') }}</p>
      <p v-if="error" class="mt-3 text-sm text-red-600 dark:text-red-400">{{ error }}</p>
      <button
        type="submit"
        class="mt-5 w-full rounded-lg bg-ink px-3 py-2 text-sm font-medium text-surface hover:opacity-90 disabled:opacity-40"
        :disabled="busy || !ready()"
      >
        {{ mode === 'login' ? (busy ? t('auth.loggingIn') : t('auth.logIn')) : busy ? t('auth.creating') : t('auth.createAccount') }}
      </button>
      <template v-if="mode === 'login' && provider">
        <div class="my-4 flex items-center gap-3 text-xs text-ink-faint">
          <span class="h-px flex-1 bg-line"></span>{{ t('auth.or') }}<span class="h-px flex-1 bg-line"></span>
        </div>
        <a :href="providerUrl" class="block w-full rounded-lg border border-line px-3 py-2 text-center text-sm font-medium hover:bg-hover">{{ t('auth.continueWith', { name: provider.name }) }}</a>
      </template>
    </form>
  </div>
</template>
