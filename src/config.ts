/**
 * Live configuration values behind the plugin's volatile Config references.
 *
 * Every field is declared `.volatile()` so the bundle settings card can edit it
 * without unloading the plugin: the loader reuses the same references, and the
 * plugin restarts its own fiber on `loader/volatile-update` to rebuild the tool
 * from the new values. Helpers below accept either the live references or plain
 * values so the tool package can still be driven with a plain config object.
 */
import type { Volatile } from '@deepseek-ai/cordis'

/** Effective plugin configuration after resolving volatile references. */
export interface ConfigValues {
  bashPath?: string | undefined
  hidePwsh?: boolean | undefined
  defaultTimeoutMs?: number | undefined
  maxTimeoutMs?: number | undefined
  enableRunInBackground?: boolean | undefined
  promoteOnTimeout?: boolean | undefined
}

/** A configuration field as declared by the plugin schema: a volatile reference or a plain value. */
export type ConfigField<T> = Volatile<T> | T | undefined

/** Live plugin config shape as handed to `apply` by a volatile-aware loader (or a plain object in tests). */
export interface LiveConfig {
  bashPath?: ConfigField<string>
  hidePwsh?: ConfigField<boolean>
  defaultTimeoutMs?: ConfigField<number>
  maxTimeoutMs?: ConfigField<number>
  enableRunInBackground?: ConfigField<boolean>
  promoteOnTimeout?: ConfigField<boolean>
}

/** Read one field whether it is a volatile reference or a plain value. */
export function readConfigField<T>(field: ConfigField<T>): T | undefined {
  if (field !== null && typeof field === 'object' && typeof (field as Volatile<T>).get === 'function') {
    return (field as Volatile<T>).get() as T
  }
  return field as T | undefined
}

/** Snapshot every plugin config field into plain values. */
export function configValues(config: LiveConfig = {}): ConfigValues {
  return {
    bashPath: readConfigField(config.bashPath),
    hidePwsh: readConfigField(config.hidePwsh),
    defaultTimeoutMs: readConfigField(config.defaultTimeoutMs),
    maxTimeoutMs: readConfigField(config.maxTimeoutMs),
    enableRunInBackground: readConfigField(config.enableRunInBackground),
    promoteOnTimeout: readConfigField(config.promoteOnTimeout),
  }
}