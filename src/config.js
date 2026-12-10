import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8')
)

export const SERVICE_NAME = 'connector-geo'
export const VERSION = pkg.version

export const PORT = parseInt(process.env.PORT || '3009', 10)
export const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/apiaberta-geo'
export const GEO_API_BASE = (process.env.GEO_API_BASE || 'https://geoapi.pt').replace(/\/$/, '')
export const CAOP_API_BASE = (process.env.CAOP_API_BASE || 'https://ogcapi.dgterritorio.gov.pt').replace(/\/$/, '')
export const CAOP_PAGE_SIZE = positiveInt(process.env.CAOP_PAGE_SIZE, 100)

// 04:45 Europe/Lisbon — after connector-base (03:00) and connector-gtfs (03:30).
export const SYNC_CRON = process.env.SYNC_CRON || '45 4 * * *'
export const SYNC_TZ = process.env.SYNC_TZ || 'Europe/Lisbon'
export const SYNC_REFRESH_DAYS = positiveInt(process.env.SYNC_REFRESH_DAYS, 7)
export const SYNC_STARTUP_MAX_AGE_HOURS = positiveInt(process.env.SYNC_STARTUP_MAX_AGE_HOURS, 24)
export const SYNC_CONCURRENCY = positiveInt(process.env.SYNC_CONCURRENCY, 2)
export const SYNC_FETCH_TIMEOUT_MS = positiveInt(process.env.SYNC_FETCH_TIMEOUT_MS, 60_000)
export const SYNC_PARISH_BATCH = positiveInt(process.env.SYNC_PARISH_BATCH, 200)

// Postal / streets ingest (INE BNM + OSM). Monthly, off the daily CAOP slot.
export const POSTAL_SYNC_CRON = process.env.POSTAL_SYNC_CRON || '20 5 1 * *'
export const POSTAL_INGEST_ENABLED = envFlag(process.env.POSTAL_INGEST_ENABLED, false)
export const POSTAL_BNM_ATOM_URL = process.env.POSTAL_BNM_ATOM_URL
    || 'http://inspire.ine.pt/AD/atom/downloadservice.xml'
export const POSTAL_OSM_URL = process.env.POSTAL_OSM_URL
    || 'https://download.geofabrik.de/europe/portugal/portugal-latest.osm.pbf'
export const POSTAL_BATCH = positiveInt(process.env.POSTAL_BATCH, 500)
export const POSTAL_TMP_DIR = process.env.POSTAL_TMP_DIR || '/tmp/connector-geo-postal'

export const CACHE_MAX_ENTRIES = positiveInt(process.env.CACHE_MAX_ENTRIES, 250)
export const CACHE_MAX_BYTES = positiveInt(process.env.CACHE_MAX_BYTES, 1_048_576)
export const CACHE_MAX_VALUE_BYTES = positiveInt(process.env.CACHE_MAX_VALUE_BYTES, 64 * 1024)

export const TTL = {
    districts:      1 * 60 * 60 * 1000,
    municipalities: 1 * 60 * 60 * 1000,
    municipality:   24 * 60 * 60 * 1000,
    postal:         24 * 60 * 60 * 1000
}

function positiveInt(value, fallback) {
    const n = parseInt(value, 10)
    return Number.isFinite(n) && n > 0 ? n : fallback
}

function envFlag(value, fallback = false) {
    if (value == null || value === '') return fallback
    const v = String(value).trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(v)) return true
    if (['0', 'false', 'no', 'off'].includes(v)) return false
    return fallback
}

export function isLocalMongoUri(uri) {
    if (!uri) return true
    try {
        const parsed = new URL(uri)
        const host = parsed.hostname || ''
        return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'mongo'
    } catch {
        return /localhost|127\.0\.0\.1|::1/.test(uri)
    }
}

export function assertSafeMongoUri(uri = MONGO_URI, env = process.env.NODE_ENV) {
    if (env === 'production') return
    if (!isLocalMongoUri(uri)) {
        throw new Error(`Refusing non-local MONGO_URI in ${env || 'non-production'} (tests/dev never touch production DBs)`)
    }
}
