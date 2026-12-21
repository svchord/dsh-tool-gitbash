/**
 * Browser half of the Git Bash plugin: registers the settings card copy,
 * injects the card stylesheet, and adds the diagnostics/configuration card to
 * the plugin bundle page slot (`plugins.bundle.config`, keyed by package name).
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { DiagnosticsCard } from './DiagnosticsCard.tsx'
import { DiagnosticsController } from './controller.ts'
import { DICTIONARIES, NS } from './locales.ts'
import { STYLES } from './styles.ts'

/** Services required from the browser client; missing any keeps this plugin waiting. */
export const inject = ['slots', 'locale', 'configForms']

function injectStyles(css: string): () => void {
  const element = document.createElement('style')
  element.dataset.dshToolGitbash = 'settings'
  element.textContent = css
  document.head.appendChild(element)
  return () => { element.remove() }
}

/**
 * Mount the Git Bash diagnostics card and its locale dictionaries.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  for (const locale of Object.keys(DICTIONARIES) as (keyof typeof DICTIONARIES)[]) {
    ctx.effect(() => ctx.locale.register(NS, locale, DICTIONARIES[locale]), `gitbash: locale ${locale}`)
  }
  ctx.effect(() => injectStyles(STYLES), 'gitbash: styles')

  const controller = new DiagnosticsController({ configForms: ctx.configForms })
  ctx.effect(() => () => { controller.dispose() }, 'gitbash: settings controller')

  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'dsh-tool-gitbash',
    locale: NS,
    inject: () => ({ controller }),
  }, DiagnosticsCard))
}