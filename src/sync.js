import { randomUUID } from 'node:crypto'
import { District } from './models/District.js'
import { Municipality } from './models/Municipality.js'
import { Parish } from './models/Parish.js'
import { cache } from './cache.js'
import { DISTRICT_CATALOG } from './districts.js'
import {
    codesFromDicofre,
    districtCode,
    foldName,
    municipalityCode,
    parishNameMuniKey,
    parishStableKey,
    splitParishLabel,
    stampParishIdentity
} from './dicofre.js'
import {
    CAOP_API_BASE,
    CAOP_PAGE_SIZE,
    GEO_API_BASE,
    SYNC_CONCURRENCY,
    SYNC_FETCH_TIMEOUT_MS,
    SYNC_PARISH_BATCH,
    SYNC_REFRESH_DAYS,
    SYNC_STARTUP_MAX_AGE_HOURS
} from './config.js'

export function toSlug(name) {
    return String(name)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
}

export function extractCoords(geojson) {
    const centros = geojson?.properties?.centros
    if (centros?.centroide) {
        return { lng: centros.centroide[0], lat: centros.centroide[1] }
    }
    if (centros?.centro) {
        return { lng: centros.centro[0], lat: centros.centro[1] }
    }
    return { lat: null, lng: null }
}

export function parseParishEntry(entry, syncedAt, knownMunicipalities = []) {
    if (typeof entry === 'string') {
        const split = splitParishLabel(entry, knownMunicipalities)
        if (!split) return null
        return {
            name: split.name,
            municipality: split.municipality,
            district: null,
            synced_at: syncedAt,
            source: 'geoapi.pt'
        }
    }
    if (!entry || typeof entry !== 'object') return null
    const name = entry.freguesia || entry.Freguesia || entry.name || null
    if (!name) return null
    const dicofre = codesFromDicofre(
        entry.dtmnfr || entry.codigoine || entry.Dicofre || entry.dicofre
    )
    return {
        name: String(name).trim(),
        municipality: entry.municipio || entry.Municipio || entry.municipality || null,
        district:     entry.distrito || entry.Distrito || entry.distrito_ilha || null,
        codigoine:    dicofre.codigoine,
        municipality_code: dicofre.municipality_code || municipalityCode(entry.municipality_code),
        district_code: dicofre.district_code || districtCode(entry.district_code),
        area_ha:      entry.area_ha != null ? Number(entry.area_ha) : null,
        synced_at:    syncedAt,
        source:       entry.source || 'geoapi.pt'
    }
}

function overlayParish(target, source) {
    if (!target || !source) return target
    if (source.codigoine) target.codigoine = source.codigoine
    if (source.municipality_code) {
        target.municipality_code = target.municipality_code || source.municipality_code
    }
    if (source.district_code) {
        target.district_code = target.district_code || source.district_code
    }
    if (source.area_ha != null) target.area_ha = source.area_ha
    if (source.district && !target.district) target.district = source.district
    if (source.source) target.source = source.source
    return target
}

/** geoapi.pt is the source list. Overlay DGT CAOP by parish_key (name+municipality). Skip unmatched CAOP. */
export function mergeParishSources(geoapiDocs = [], caopDocs = []) {
    const docs = []
    const byKey = new Map()

    function remember(doc) {
        if (doc.parish_key) byKey.set(doc.parish_key, doc)
    }

    function findMatch(doc) {
        if (doc.parish_key && byKey.has(doc.parish_key)) return byKey.get(doc.parish_key)
        return null
    }

    for (const geo of geoapiDocs) {
        if (!geo) continue
        const existing = findMatch(geo)
        if (existing) {
            overlayParish(existing, geo)
            remember(existing)
            continue
        }
        docs.push(geo)
        remember(geo)
    }

    for (const caop of caopDocs) {
        if (!caop) continue
        const existing = findMatch(caop)
        if (existing) {
            overlayParish(existing, caop)
            remember(existing)
        }
    }
    return docs
}

export function linkParishToMunicipality(doc, municipalitiesByName, municipalitiesByCode) {
    if (!doc) return doc
    const muni = (doc.municipality && municipalitiesByName.get(foldName(doc.municipality)))
        || (doc.municipality_code && municipalitiesByCode.get(doc.municipality_code))
        || null
    if (!muni) return doc
    if (!doc.municipality && muni.name) doc.municipality = muni.name
    if (!doc.district && muni.district) doc.district = muni.district
    if (!doc.municipality_code && muni.codigoine) {
        doc.municipality_code = municipalityCode(muni.codigoine)
    }
    if (!doc.district_code && (muni.codigoine || muni.district_code)) {
        doc.district_code = districtCode(muni.codigoine) || districtCode(muni.district_code)
    }
    return doc
}

function capCaopPageUrl(href, limit) {
    const parsed = new URL(href)
    parsed.searchParams.set('limit', String(limit))
    parsed.searchParams.set('skipGeometry', 'true')
    if (!parsed.searchParams.has('f')) parsed.searchParams.set('f', 'json')
    return parsed.toString()
}

function caopNextPageUrl(data, currentUrl, fetchedThisPage, limit) {
    const next = (data?.links || []).find(l => l && l.rel === 'next' && l.href)
    if (next?.href) return capCaopPageUrl(next.href, limit)
    if (!fetchedThisPage) return null
    let parsed
    try {
        parsed = new URL(currentUrl)
    } catch {
        return null
    }
    const offset = Number(parsed.searchParams.get('offset') || 0)
    const requested = Number(parsed.searchParams.get('limit') || fetchedThisPage)
    const nextOffset = offset + fetchedThisPage
    const matched = data?.numberMatched
    if (matched != null && nextOffset >= Number(matched)) return null
    if (fetchedThisPage < requested && !(matched != null && nextOffset < Number(matched))) return null
    parsed.searchParams.set('offset', String(nextOffset))
    return capCaopPageUrl(parsed.toString(), limit)
}

export async function fetchCaopParishes(get, {
    caopBase = CAOP_API_BASE,
    pageSize = CAOP_PAGE_SIZE,
    now = new Date(),
    sleepFn,
    attempts
} = {}) {
    const docs = []
    const limit = Math.min(Math.max(1, pageSize), 100)
    let url = `${caopBase}/collections/freguesias/items?f=json&limit=${limit}&offset=0&skipGeometry=true`
    let pages = 0
    while (url && pages < 200) {
        pages++
        const data = await getWithRetry(get, url, { sleepFn, attempts })
        const features = Array.isArray(data?.features) ? data.features : []
        for (const feature of features) {
            const props = feature?.properties || {}
            const parsed = parseParishEntry({ ...props, source: 'dgt-caop2025' }, now)
            if (parsed) docs.push(parsed)
        }
        url = caopNextPageUrl(data, url, features.length, limit)
        if (docs.length > 20_000) break
    }
    return docs
}

export function isFresh(syncedAt, cutoff) {
    if (!syncedAt) return false
    const t = syncedAt instanceof Date ? syncedAt.getTime() : Date.parse(syncedAt)
    return Number.isFinite(t) && t >= cutoff.getTime()
}

export async function mapLimit(items, concurrency, fn) {
    const results = new Array(items.length)
    let next = 0
    const workers = Math.max(1, Math.min(concurrency, items.length || 1))

    async function worker() {
        while (true) {
            const i = next++
            if (i >= items.length) return
            try {
                results[i] = { status: 'fulfilled', value: await fn(items[i], i) }
            } catch (reason) {
                results[i] = { status: 'rejected', reason }
            }
        }
    }

    if (items.length === 0) return []
    await Promise.all(Array.from({ length: workers }, worker))
    return results
}

export function httpErrorStatus(err) {
    if (err?.status != null) return Number(err.status)
    const match = String(err?.message || '').match(/HTTP (\d+)/)
    return match ? Number(match[1]) : null
}

export function retryAfterDelayMs(err, attempt = 0) {
    const raw = err?.retryAfter
    if (raw != null && raw !== '') {
        const seconds = Number(raw)
        if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
        const when = Date.parse(raw)
        if (Number.isFinite(when)) return Math.max(0, when - Date.now())
    }
    return Math.min(8_000, 250 * 2 ** attempt)
}

export async function fetchJSON(url, { timeoutMs = SYNC_FETCH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`)
        err.status = res.status
        err.retryAfter = res.headers?.get?.('retry-after')
        throw err
    }
    return res.json()
}

async function getWithRetry(get, url, {
    attempts = 6,
    sleepFn
} = {}) {
    const wait = sleepFn || ((ms) => new Promise(resolve => setTimeout(resolve, ms)))
    let last
    for (let i = 0; i < attempts; i++) {
        try {
            return await get(url)
        } catch (err) {
            last = err
            const status = httpErrorStatus(err)
            if ((status === 429 || status === 503) && i < attempts - 1) {
                await wait(retryAfterDelayMs(err, i))
                continue
            }
            throw err
        }
    }
    throw last
}

function assertNotBulkDistrictsDump(url) {
    // GET /distritos and /distritos/municipios are ~17 MiB GeoJSON dumps.
    const path = String(url).replace(/[?#].*$/, '')
    if (/\/distritos\/?$/.test(path) || /\/distritos\/municipios\/?$/.test(path)) {
        throw new Error(`Refusing bulk GeoJSON dump: ${url}`)
    }
}

function refreshCutoff(now, refreshDays) {
    return new Date(now.getTime() - refreshDays * 24 * 60 * 60 * 1000)
}

function deps(overrides = {}) {
    return {
        District:     overrides.District || District,
        Municipality: overrides.Municipality || Municipality,
        Parish:       overrides.Parish || Parish,
        fetchJSON:    async (url, opts) => {
            assertNotBulkDistrictsDump(url)
            const get = overrides.fetchJSON || fetchJSON
            return get(url, opts)
        },
        now:          overrides.now || new Date(),
        full:         Boolean(overrides.full),
        refreshDays:  overrides.refreshDays ?? SYNC_REFRESH_DAYS,
        concurrency:  overrides.concurrency ?? SYNC_CONCURRENCY,
        parishBatch:  overrides.parishBatch ?? SYNC_PARISH_BATCH,
        geoBase:      overrides.geoBase || GEO_API_BASE,
        caopBase:     overrides.caopBase || CAOP_API_BASE,
        caopPageSize: overrides.caopPageSize ?? CAOP_PAGE_SIZE,
        sleepFn:      overrides.sleepFn,
        caopAttempts: overrides.caopAttempts
    }
}

export async function syncDistricts(overrides = {}) {
    const { District: Dist, Municipality: Muni, fetchJSON: get, now, full, refreshDays, geoBase } = deps(overrides)
    console.log('[sync] Syncing districts (one GeoJSON at a time)...')
    const cutoff = refreshCutoff(now, refreshDays)

    const [existing, fromMunicipalities] = await Promise.all([
        Dist.find({}, { name: 1, codigoine: 1, synced_at: 1 }).lean(),
        Muni.distinct('district').catch(() => [])
    ])

    const byName = new Map()
    for (const row of DISTRICT_CATALOG) {
        byName.set(row.name.toLowerCase(), { name: row.name, codigoine: row.codigoine })
    }
    for (const row of existing) {
        if (!row.name) continue
        const key = row.name.toLowerCase()
        const prev = byName.get(key) || { name: row.name }
        byName.set(key, {
            name: row.name,
            codigoine: row.codigoine || prev.codigoine || null,
            synced_at: row.synced_at
        })
    }
    for (const name of fromMunicipalities) {
        if (!name) continue
        const key = String(name).toLowerCase()
        if (!byName.has(key)) byName.set(key, { name: String(name), codigoine: null })
    }

    let upserted = 0
    let skipped = 0
    let failed = 0

    for (const item of byName.values()) {
        if (!full && isFresh(item.synced_at, cutoff)) {
            skipped++
            continue
        }
        const url = `${geoBase}/distrito/${encodeURIComponent(item.name)}?json=1`
        try {
            const detail = await get(url)
            const codigoine = String(detail.codigoine || detail.Dicofre || item.codigoine || '')
            const name = detail.distrito || detail.Distrito || item.name
            if (!codigoine || !name) {
                failed++
                continue
            }
            const $set = {
                codigoine,
                name,
                synced_at: now
            }
            if (detail.geojson) $set.geojson = detail.geojson
            await Dist.updateOne({ codigoine }, { $set }, { upsert: true })
            upserted++
        } catch (err) {
            failed++
            console.error(`[sync] District "${item.name}" failed:`, err.message)
        }
    }

    console.log(`[sync] Districts: ${upserted} upserted, ${skipped} skipped, ${failed} failed`)
    return { upserted, skipped, failed }
}

export async function syncMunicipalities(overrides = {}) {
    const {
        Municipality: Muni, fetchJSON: get, now, full, refreshDays, concurrency, geoBase
    } = deps(overrides)

    console.log('[sync] Fetching municipality list...')
    const names = await get(`${geoBase}/municipios?json=1`)
    const list = Array.isArray(names) ? names.filter(n => typeof n === 'string' && n) : []
    console.log(`[sync] Got ${list.length} municipalities`)

    const existing = await Muni.find({}, { slug: 1, synced_at: 1 }).lean()
    const bySlug = new Map(existing.map(d => [d.slug, d]))
    const cutoff = refreshCutoff(now, refreshDays)

    const targets = []
    let skipped = 0
    for (const name of list) {
        const slug = toSlug(name)
        const prev = bySlug.get(slug)
        if (!full && isFresh(prev?.synced_at, cutoff)) {
            skipped++
            continue
        }
        targets.push(name)
    }

    const results = await mapLimit(targets, concurrency, async (name) => {
        const encoded = encodeURIComponent(name)
        const detail = await get(`${geoBase}/municipio/${encoded}?json=1`)
        const coords = extractCoords(detail.geojson)
        const slug = toSlug(name)
        const $set = {
            codigoine:   detail.codigoine != null ? String(detail.codigoine) : (detail.Dicofre != null ? String(detail.Dicofre) : null),
            name:        detail.municipio || detail.Municipio || name,
            slug,
            district:    detail.distrito || detail.Distrito || null,
            area_ha:     detail.geojson?.properties?.Area_T_ha || detail.areaha || null,
            email:       detail.email || null,
            phone:       detail.telefone || null,
            website:     detail.website || detail.sitio || null,
            postal_code: detail.codigopostal || null,
            coords,
            synced_at:   now
        }
        if (detail.geojson) $set.geojson = detail.geojson
        await Muni.updateOne({ slug }, { $set }, { upsert: true })
        return slug
    })

    const upserted = results.filter(r => r.status === 'fulfilled').length
    const failed = results.filter(r => r.status === 'rejected').length
    for (const r of results) {
        if (r.status === 'rejected') {
            console.error('[sync] Municipality failed:', r.reason?.message || r.reason)
        }
    }
    console.log(`[sync] Municipalities: ${upserted} upserted, ${skipped} skipped, ${failed} failed`)
    return { upserted, skipped, failed, total: list.length }
}

function applyExistingIneCodes(docs, existing) {
    const byKey = new Map()
    for (const row of existing || []) {
        if (!row?.codigoine) continue
        const key = row.parish_key || parishStableKey(row.name, row.municipality, row.municipality_code)
        if (key && !byKey.has(key)) byKey.set(key, row)
    }
    for (const doc of docs) {
        if (doc.codigoine) continue
        const prev = doc.parish_key && byKey.get(doc.parish_key)
        if (!prev) continue
        doc.codigoine = prev.codigoine
        doc.municipality_code = doc.municipality_code || prev.municipality_code
        doc.district_code = doc.district_code || prev.district_code
    }
}

function indexExistingParishes(existing) {
    const byKey = new Map()
    const byNameMuni = new Map()
    for (const row of existing || []) {
        const key = row.parish_key || parishStableKey(row.name, row.municipality, row.municipality_code)
        if (key && !byKey.has(key)) byKey.set(key, row)
        if (row.name && row.municipality) {
            const nm = parishNameMuniKey(row.name, row.municipality)
            if (!byNameMuni.has(nm)) byNameMuni.set(nm, row)
        }
    }
    return { byKey, byNameMuni }
}

function parishWriteFilter(doc, existingIndex) {
    const keyed = doc.parish_key && existingIndex.byKey.get(doc.parish_key)
    const named = existingIndex.byNameMuni.get(parishNameMuniKey(doc.name, doc.municipality))
    const row = keyed || named
    if (row) {
        if (row._id != null) return { _id: row._id }
        if (row.parish_key) return { parish_key: row.parish_key }
        return { name: row.name, municipality: row.municipality }
    }
    return { parish_key: doc.parish_key }
}

function parishWriteOp(doc, existingIndex) {
    const $set = { ...doc }
    for (const key of Object.keys($set)) {
        if ($set[key] == null) delete $set[key]
    }
    return {
        updateOne: {
            filter: parishWriteFilter(doc, existingIndex),
            update: { $set },
            upsert: true
        }
    }
}

export async function syncParishes(overrides = {}) {
    const {
        Parish: Par,
        Municipality: Muni,
        fetchJSON: get,
        now,
        parishBatch,
        geoBase,
        caopBase,
        caopPageSize,
        sleepFn,
        caopAttempts
    } = deps(overrides)
    const syncId = overrides.syncId || randomUUID()
    console.log('[sync] Fetching parishes...')

    const municipalities = await Muni.find({}, { name: 1, district: 1, codigoine: 1 }).lean()
    const municipalitiesByName = new Map()
    const municipalitiesByCode = new Map()
    for (const row of municipalities) {
        if (row.name) municipalitiesByName.set(foldName(row.name), row)
        const code = municipalityCode(row.codigoine)
        if (code) municipalitiesByCode.set(code, row)
    }

    let caopDocs = []
    try {
        caopDocs = await fetchCaopParishes(get, {
            caopBase, pageSize: caopPageSize, now, sleepFn, attempts: caopAttempts
        })
        console.log(`[sync] CAOP 2025: ${caopDocs.length} parishes (geometry skipped)`)
    } catch (err) {
        console.error('[sync] CAOP 2025 parishes failed:', err.message)
    }

    const knownNames = municipalities.map(row => row.name).filter(Boolean)
    let entries = []
    let geoapiComplete = false
    try {
        const data = await get(`${geoBase}/freguesias?json=1`)
        if (Array.isArray(data) && data.length > 0) {
            entries = data
            geoapiComplete = true
        } else {
            console.error('[sync] geoapi parishes missing or empty — skip prune')
        }
    } catch (err) {
        console.error('[sync] geoapi parishes failed:', err.message)
        throw err
    }

    if (!geoapiComplete) {
        return {
            upserted: 0,
            removedLegacy: 0,
            removedStale: 0,
            caop: caopDocs.length,
            geoapi: 0,
            geoapiComplete: false,
            syncId
        }
    }

    const geoapiDocs = entries
        .map(p => parseParishEntry(p, now, knownNames))
        .filter(Boolean)
        .map(doc => stampParishIdentity(
            linkParishToMunicipality(doc, municipalitiesByName, municipalitiesByCode)
        ))
        .filter(doc => doc.parish_key)
    const caopLinked = caopDocs
        .map(doc => stampParishIdentity(
            linkParishToMunicipality(doc, municipalitiesByName, municipalitiesByCode)
        ))
        .filter(doc => doc.parish_key)
    const docs = mergeParishSources(geoapiDocs, caopLinked)
    for (const doc of docs) {
        doc.sync_id = syncId
        stampParishIdentity(doc)
    }

    let existing = []
    if (typeof Par.find === 'function') {
        existing = await Par.find({}, {
            name: 1, municipality: 1, parish_key: 1, codigoine: 1,
            municipality_code: 1, district_code: 1
        }).lean()
        if (!Array.isArray(existing)) existing = []
        applyExistingIneCodes(docs, existing)
    }
    const existingIndex = indexExistingParishes(existing)

    let upserted = 0
    for (let i = 0; i < docs.length; i += parishBatch) {
        const batch = docs.slice(i, i + parishBatch).filter(doc => doc.parish_key)
        const ops = batch.map(doc => parishWriteOp(doc, existingIndex))
        if (ops.length) {
            await Par.bulkWrite(ops, { ordered: false })
            upserted += ops.length
        }
    }

    let removedStale = 0
    if (typeof Par.deleteMany === 'function' && geoapiComplete) {
        const result = await Par.deleteMany({ sync_id: { $ne: syncId } })
        removedStale = result?.deletedCount || 0
    }

    console.log(`[sync] Parishes: ${upserted} upserted, ${removedStale} stale rows removed`)
    return {
        upserted,
        removedLegacy: removedStale,
        removedStale,
        caop: caopDocs.length,
        geoapi: geoapiDocs.length,
        geoapiComplete,
        syncId
    }
}

let inflight = null

export async function runSync(overrides = {}) {
    if (inflight) {
        console.log('[sync] Already running — skip')
        return { skipped: true }
    }
    inflight = (async () => {
        console.log('[sync] Starting sync...')
        const start = Date.now()
        const full = Boolean(overrides.full || process.env.SYNC_FULL === '1')
        try {
            const districts = await syncDistricts({ ...overrides, full })
            const municipalities = await syncMunicipalities({ ...overrides, full })
            const parishes = await syncParishes({ ...overrides, full })
            cache.clear()
            const elapsed = ((Date.now() - start) / 1000).toFixed(1)
            console.log(`[sync] Sync complete in ${elapsed}s`)
            return { districts, municipalities, parishes, elapsed: Number(elapsed), full }
        } catch (err) {
            console.error('[sync] Sync failed:', err.message)
            throw err
        }
    })().finally(() => {
        inflight = null
    })
    return inflight
}

export async function shouldSyncOnStartup(overrides = {}) {
    const force = process.env.SYNC_ON_STARTUP
    if (force === '1' || force === 'true') return true
    if (force === '0' || force === 'false') return false

    const { District: Dist, Municipality: Muni, Parish: Par, now } = deps(overrides)
    const rows = await Promise.all([
        Dist.findOne({}, { synced_at: 1 }).sort({ synced_at: -1 }).lean(),
        Muni.findOne({}, { synced_at: 1 }).sort({ synced_at: -1 }).lean(),
        Par.findOne({}, { synced_at: 1 }).sort({ synced_at: -1 }).lean()
    ])
    const stamps = rows.map(row => row?.synced_at).filter(Boolean)
    if (!stamps.length) return true
    const newest = Math.max(...stamps.map(value => new Date(value).getTime()).filter(Number.isFinite))
    const maxAgeMs = (overrides.startupMaxAgeHours ?? SYNC_STARTUP_MAX_AGE_HOURS) * 3600 * 1000
    return now.getTime() - newest >= maxAgeMs
}
