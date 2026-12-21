/**
 * Host fetch routes backing the bundle settings card: `GET .../diagnostics`
 * returns the current snapshot and `POST .../probe` runs the plain probe
 * (`{ mode: 'plain' }`). Both routes only answer the authenticated owner
 * through the connection layer and never echo environment variables beyond
 * the two bash-path names.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { collectDiagnostics, runProbe } from './diagnostics.ts'
import type { DiagnosticsRuntime } from './diagnostics.ts'
import { DIAGNOSTICS_ROUTE, PROBE_ROUTE } from './diagnostics-types.ts'
import type { DiagnosticsReply, ProbeRequest } from './diagnostics-types.ts'

function reply<T>(result: DiagnosticsReply<T>): Response {
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
}

function isProbeRequest(value: unknown): value is ProbeRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record.mode === 'plain' && record.sandboxMode === undefined
}

/**
 * Register the diagnostics and probe routes for the lifetime of the plugin.
 * @param connection - connection service owning the fetch routes.
 * @param ctx - plugin context passed to the diagnostics probes.
 * @param runtime - mutable runtime facts shared with `apply`.
 * @returns a disposer that removes both routes.
 */
export function registerDiagnosticsRoutes(
  connection: Pick<HostConnectionHandle, 'fetch'>,
  ctx: Context,
  runtime: DiagnosticsRuntime,
): () => void {
  const disposers: Array<() => Promise<void>> = []
  disposers.push(connection.fetch.register({
    path: DIAGNOSTICS_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch() {
      try {
        return reply({ ok: true, value: collectDiagnostics(ctx, runtime) })
      } catch (error) {
        return reply({
          ok: false,
          error: { code: 'failed', message: error instanceof Error ? error.message : String(error) },
        })
      }
    },
  }))
  disposers.push(connection.fetch.register({
    path: PROBE_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        return new Response(null, { status: 415 })
      }
      let body: unknown
      try {
        body = await request.json()
      } catch {
        return new Response(null, { status: 400 })
      }
      if (!isProbeRequest(body)) return new Response(null, { status: 400 })
      try {
        const value = await runProbe(ctx, runtime, request.signal ?? undefined)
        return reply({ ok: true, value })
      } catch (error) {
        return reply({
          ok: false,
          error: { code: 'failed', message: error instanceof Error ? error.message : String(error) },
        })
      }
    },
  }))
  return () => {
    for (const dispose of disposers.splice(0)) {
      void Promise.resolve(dispose()).catch(() => {})
    }
  }
}