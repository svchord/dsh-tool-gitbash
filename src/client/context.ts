/**
 * Official browser-side type seams used by the Git Bash bundle settings card.
 * The DSH client packages augment `@deepseek-ai/cordis`'s Context with
 * `configForms`, `locale`, and `slots`; this module narrows the faces the card
 * actually consumes.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/** Browser plugin context with every official client service augmentation loaded. */
export type ClientContext = Context

/** Client-side sync state of one settings namespace. */
export type ConfigSnapshot = ConfigFormSnapshot<unknown>

/** One staged field operation accepted by the settings namespace. */
export type SettingsPathOp = SettingsPathOpView

/** Context subset consumed by {@link DiagnosticsController}. */
export interface SettingsClientContext {
  configForms: Context['configForms']
}