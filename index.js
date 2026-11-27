/**
 * Host half of dsh-image-edit.
 *
 * The editor itself lives entirely in the browser half (client.js), which
 * takes over the composer attachment rail through the
 * `conversation.input.attachments` slot. The host only serves the effective
 * client config so the export format can be tuned per profile without
 * touching the bundle.
 *
 * @module dsh-image-edit
 */

/** Cordis plugin name. */
export const name = 'dsh-image-edit'
/** The web server must exist before the config route can be registered. */
export const inject = ['webServer']

/** Fixed JSON endpoint with the effective client config. */
export const CONFIG_ROUTE = '/dsh-image-edit/config.json'

/** Export formats the browser canvas can encode. */
const FORMATS = new Set(['png', 'webp', 'jpeg'])

/** Defaults mirrored by the client when the config endpoint is unreachable. */
export const DEFAULT_CONFIG = Object.freeze({ format: 'png' })

/**
 * Validate one patch-row config object at activation, so a typo fails loudly
 * instead of silently exporting the wrong format.
 * @param {Record<string, unknown> | undefined} raw
 * @returns {{ format: string }}
 */
export function validateConfig(raw) {
  const input = raw ?? {}
  let format = DEFAULT_CONFIG.format
  if (input.format !== undefined) {
    if (typeof input.format !== 'string' || !FORMATS.has(input.format)) {
      throw new Error(`dsh-image-edit: invalid format "${String(input.format)}" (expected one of ${[...FORMATS].join(', ')})`)
    }
    format = input.format
  }
  return { format }
}

/**
 * Register the config endpoint consumed by the browser half.
 * @param {object} ctx Cordis context carrying `webServer` and `effect`.
 * @param {Record<string, unknown> | undefined} rawConfig patch-row config.
 */
export function apply(ctx, rawConfig) {
  const config = validateConfig(rawConfig)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: CONFIG_ROUTE,
    handler: (_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(JSON.stringify(config))
    },
  }), 'dsh-image-edit: config route')
}
