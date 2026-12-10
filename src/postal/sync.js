import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'
import yauzl from 'yauzl'
import unbzip2 from 'unbzip2-stream'
import {
    POSTAL_BATCH,
    POSTAL_BNM_ATOM_URL,
    POSTAL_OSM_URL,
    POSTAL_TMP_DIR,
    SYNC_FETCH_TIMEOUT_MS
} from '../config.js'
import { foldName } from '../dicofre.js'
import { Address, Locality, OsmAddress, POSTAL_SYNC_ID, PostalSyncState, Street } from './models.js'
import { isXmlPayload, parseAtomFeed } from './parse-atom.js'
import { parseBnmGml } from './parse-bnm.js'
import { parseOsmXml } from './parse-osm.js'
import { osmFormatFromUrl, parseOsmPbf } from './parse-osm-pbf.js'
import { streetNorm } from './normalize.js'
import { POSTAL_INGEST_ENABLED } from '../config.js'
import { downloadWithResume } from './download.js'

function generationId(date = new Date()) {
    return date.toISOString()
}

function asReadable(body) {
    if (!body) return null
    if (typeof body[Symbol.asyncIterator] === 'function') return body
    if (typeof Readable.fromWeb === 'function' && body.getReader) {
        return Readable.fromWeb(body)
    }
    return body
}

async function fetchResponse(url, { fetchImpl = fetch, timeoutMs = SYNC_FETCH_TIMEOUT_MS } = {}) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res || res.ok === false) {
        throw new Error(`HTTP ${res?.status || 0} for ${url}`)
    }
    return res
}

function responseStatus(res) {
    if (res == null) return 0
    if (typeof res.status === 'number' && Number.isFinite(res.status)) return res.status
    if (res.ok === false) return 0
    return 200
}

function responseContentType(res) {
    const headers = res?.headers
    if (!headers) return ''
    if (typeof headers.get === 'function') return String(headers.get('content-type') || '')
    return String(headers['content-type'] || headers['Content-Type'] || '')
}

export function isBnmSourceUnavailable(err) {
    if (!err) return false
    if (err.code === 'INE_BNM_UNAVAILABLE') return true
    const msg = String(err.message || err)
    if (/INE BNM source unavailable/i.test(msg)) return true
    if (/^HTTP \d{3}\b/.test(msg)) return true
    if (/incorrect syntax/i.test(msg)) return true
    return false
}

async function fetchAtomXml(url, { fetchImpl = fetch, timeoutMs = SYNC_FETCH_TIMEOUT_MS } = {}) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    const status = responseStatus(res)
    if (status !== 200) {
        throw new Error(`HTTP ${status} for ${url}`)
    }
    const xml = await responseText(res)
    if (!isXmlPayload(xml, responseContentType(res))) {
        const err = new Error('INE BNM source unavailable')
        err.code = 'INE_BNM_UNAVAILABLE'
        throw err
    }
    return xml
}

async function responseText(res) {
    if (typeof res.text === 'function') return res.text()
    const chunks = []
    for await (const chunk of asReadable(res.body) || []) chunks.push(chunk)
    return Buffer.concat(chunks.map(c => Buffer.isBuffer(c) ? c : Buffer.from(c))).toString()
}

export function streetKey(doc) {
    return [
        streetNorm(doc.street) || '',
        doc.municipality_code || '',
        doc.parish_code || '',
        doc.source || ''
    ].join('|')
}

export function localityKey(doc) {
    const name = streetNorm(doc.locality) || ''
    return [name, doc.municipality_code || '', doc.source || ''].join('|')
}

function addRollup(map, key, seed) {
    if (!key || key.startsWith('|')) return
    const prev = map.get(key)
    if (prev) {
        prev.address_count += 1
        if (seed.cp4 && !prev.cp4) prev.cp4 = seed.cp4
        return
    }
    map.set(key, { ...seed, address_count: 1, key })
}

function addressWrite(doc, generation, syncedAt) {
    const $set = { ...doc, generation, synced_at: syncedAt }
    if (!$set.location) delete $set.location
    return {
        updateOne: {
            filter: { id: doc.id },
            update: { $set },
            upsert: true
        }
    }
}

async function flushOps(Model, ops) {
    if (!ops.length) return
    await Model.bulkWrite(ops, { ordered: false })
    ops.length = 0
}

async function flushRollups(StreetModel, LocalityModel, streets, localities, generation, syncedAt) {
    const streetOps = []
    for (const row of streets.values()) {
        streetOps.push({
            updateOne: {
                filter: { key: row.key },
                update: {
                    $set: {
                        key: row.key,
                        name: row.name,
                        name_norm: row.name_norm,
                        locality: row.locality,
                        municipality_code: row.municipality_code,
                        municipality_name: row.municipality_name,
                        parish_code: row.parish_code,
                        parish_name: row.parish_name,
                        district_code: row.district_code,
                        cp4: row.cp4,
                        sources: row.sources,
                        generation,
                        synced_at: syncedAt,
                        address_count: row.address_count,
                        source: row.source
                    }
                },
                upsert: true
            }
        })
    }
    const localityOps = []
    for (const row of localities.values()) {
        localityOps.push({
            updateOne: {
                filter: { key: row.key },
                update: {
                    $set: {
                        key: row.key,
                        name: row.name,
                        name_norm: row.name_norm,
                        municipality_code: row.municipality_code,
                        municipality_name: row.municipality_name,
                        parish_code: row.parish_code,
                        district_code: row.district_code,
                        cp4: row.cp4,
                        sources: row.sources,
                        generation,
                        synced_at: syncedAt,
                        address_count: row.address_count,
                        source: row.source
                    }
                },
                upsert: true
            }
        })
    }
    streets.clear()
    localities.clear()
    await flushOps(StreetModel, streetOps)
    await flushOps(LocalityModel, localityOps)
}

function ingestAddress(doc, ctx) {
    if (!doc?.id) return
    ctx.count++
    if (doc.postal_code) ctx.withPostcode++
    ctx.ops.push(addressWrite(doc, ctx.generation, ctx.syncedAt))
    if (doc.street) {
        addRollup(ctx.streets, streetKey(doc), {
            name: doc.street,
            name_norm: doc.street_norm,
            locality: doc.locality,
            municipality_code: doc.municipality_code,
            municipality_name: doc.municipality_name,
            parish_code: doc.parish_code,
            parish_name: doc.parish_name,
            district_code: doc.district_code,
            cp4: doc.cp4,
            sources: [doc.source === 'osm' ? 'OSM' : 'INE-BNM'],
            source: doc.source === 'osm' ? 'osm' : 'ine-bnm'
        })
    }
    if (doc.locality) {
        addRollup(ctx.localities, localityKey(doc), {
            name: doc.locality,
            name_norm: doc.locality_norm || foldName(doc.locality),
            municipality_code: doc.municipality_code,
            municipality_name: doc.municipality_name,
            parish_code: doc.parish_code,
            district_code: doc.district_code,
            cp4: doc.cp4,
            sources: [doc.source === 'osm' ? 'OSM' : 'INE-BNM'],
            source: doc.source === 'osm' ? 'osm' : 'ine-bnm'
        })
    }
}

function newCtx(generation, syncedAt) {
    return {
        generation,
        syncedAt,
        ops: [],
        streets: new Map(),
        localities: new Map(),
        count: 0,
        withPostcode: 0
    }
}

async function maybeFlush(ctx, Model, StreetModel, LocalityModel, batch) {
    if (ctx.ops.length >= batch) {
        await flushOps(Model, ctx.ops)
    }
}

export async function ingestBnmGml(source, opts = {}) {
    return ingestBnmGmlFlush(source, opts)
}

async function ingestBnmGmlFlush(source, opts) {
    const {
        AddressModel = Address,
        StreetModel = Street,
        LocalityModel = Locality,
        generation = generationId(),
        syncedAt = new Date(),
        batch = POSTAL_BATCH
    } = opts
    const ctx = newCtx(generation, syncedAt)
    let chain = Promise.resolve()
    const parsed = await parseBnmGml(source, {
        onAddress(doc) {
            chain = chain.then(async () => {
                ingestAddress(doc, ctx)
                await maybeFlush(ctx, AddressModel, StreetModel, LocalityModel, batch)
            })
        }
    })
    await chain
    await flushOps(AddressModel, ctx.ops)
    await flushRollups(StreetModel, LocalityModel, ctx.streets, ctx.localities, generation, syncedAt)
    return {
        addressCount: ctx.count || parsed.addressCount,
        withPostcode: ctx.withPostcode || parsed.withPostcode
    }
}

export async function ingestOsmXml(source, opts = {}) {
    return ingestOsmParsed(source, parseOsmXml, opts)
}

export async function ingestOsmPbf(source, opts = {}) {
    return ingestOsmParsed(source, parseOsmPbf, opts)
}

async function ingestOsmParsed(source, parseFn, {
    OsmAddressModel = OsmAddress,
    StreetModel = Street,
    LocalityModel = Locality,
    generation = generationId(),
    syncedAt = new Date(),
    batch = POSTAL_BATCH
} = {}) {
    const ctx = newCtx(generation, syncedAt)
    let chain = Promise.resolve()
    const parsed = await parseFn(source, {
        onAddress(doc) {
            chain = chain.then(async () => {
                ingestAddress(doc, ctx)
                await maybeFlush(ctx, OsmAddressModel, StreetModel, LocalityModel, batch)
            })
        }
    })
    await chain
    await flushOps(OsmAddressModel, ctx.ops)
    await flushRollups(StreetModel, LocalityModel, ctx.streets, ctx.localities, generation, syncedAt)
    return {
        addressCount: ctx.count || parsed.addressCount,
        withPostcode: ctx.withPostcode || parsed.withPostcode
    }
}

export async function withRetries(fn, { attempts = 3, delayMs = 400 } = {}) {
    let last
    for (let i = 1; i <= attempts; i++) {
        try {
            return await fn()
        } catch (err) {
            last = err
            const msg = String(err?.message || err)
            const retryable = /HTTP 5\d\d|down|ECONNRESET|ETIMEDOUT|abort|network/i.test(msg)
            if (i === attempts || !retryable) throw err
            if (delayMs) await new Promise(r => setTimeout(r, delayMs * i))
        }
    }
    throw last
}

function openZipBuffer(buf) {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => err ? reject(err) : resolve(zip))
    })
}

function openZipFile(path) {
    return new Promise((resolve, reject) => {
        yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => err ? reject(err) : resolve(zip))
    })
}

function zipReadStream(zip, entry) {
    return new Promise((resolve, reject) => {
        zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream))
    })
}

async function ingestZip(zip, ingestOpts) {
    let total = { addressCount: 0, withPostcode: 0 }
    await new Promise((resolve, reject) => {
        zip.on('error', reject)
        zip.on('end', resolve)
        zip.on('entry', async (entry) => {
            try {
                if (/\.(gml|xml)$/i.test(entry.fileName) && !/\/$/.test(entry.fileName)) {
                    const stream = await zipReadStream(zip, entry)
                    const r = await ingestBnmGmlFlush(stream, ingestOpts)
                    total.addressCount += r.addressCount
                    total.withPostcode += r.withPostcode
                }
                zip.readEntry()
            } catch (err) {
                reject(err)
            }
        })
        zip.readEntry()
    })
    return total
}

export async function ingestBnmBytes(buf, ingestOpts = {}) {
    if (!buf || !buf.length) return { addressCount: 0, withPostcode: 0 }
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
        const { Readable } = await import('node:stream')
        return ingestBnmGmlFlush(Readable.from([buf]).pipe(createGunzip()), ingestOpts)
    }
    if (buf[0] === 0x50 && buf[1] === 0x4b) {
        const zip = await openZipBuffer(buf)
        return ingestZip(zip, ingestOpts)
    }
    return ingestBnmGmlFlush(buf.toString(), ingestOpts)
}

async function collectAtomDownloads(startUrl, { fetchImpl, timeoutMs, maxFeeds = 20 } = {}) {
    const queue = [startUrl]
    const seen = new Set()
    const downloads = []
    while (queue.length && seen.size < maxFeeds) {
        const url = queue.shift()
        if (!url || seen.has(url)) continue
        seen.add(url)
        const xml = await fetchAtomXml(url, { fetchImpl, timeoutMs })
        const parsed = await parseAtomFeed(xml)
        for (const feed of parsed.feeds) {
            if (!seen.has(feed)) queue.push(feed)
        }
        for (const item of parsed.downloads) {
            if (item?.href && !downloads.some(d => d.href === item.href)) downloads.push(item)
        }
    }
    return downloads
}

export async function syncBnm({
    fetchImpl = fetch,
    atomUrl = POSTAL_BNM_ATOM_URL,
    timeoutMs = SYNC_FETCH_TIMEOUT_MS,
    AddressModel = Address,
    StreetModel = Street,
    LocalityModel = Locality,
    SyncStateModel = PostalSyncState,
    tmpDir = POSTAL_TMP_DIR,
    batch = POSTAL_BATCH,
    now = new Date(),
    logger,
    retryDelayMs = 400
} = {}) {
    const generation = generationId(now)
    await SyncStateModel.updateOne(
        { _id: POSTAL_SYNC_ID },
        { $set: { bnm_attempt_at: now } },
        { upsert: true }
    )
    try {
        const downloads = await withRetries(
            () => collectAtomDownloads(atomUrl, { fetchImpl, timeoutMs }),
            { attempts: 3, delayMs: retryDelayMs }
        )
        if (!downloads.length) {
            const err = new Error('INE BNM source unavailable')
            err.code = 'INE_BNM_UNAVAILABLE'
            throw err
        }
        let addressCount = 0
        let withPostcode = 0
        await mkdir(tmpDir, { recursive: true })
        for (const item of downloads) {
            const res = await withRetries(
                () => fetchResponse(item.href, { fetchImpl, timeoutMs }),
                { attempts: 3, delayMs: retryDelayMs }
            )
            const body = asReadable(res.body)
            const dest = join(tmpDir, `bnm-${Date.now()}-${Math.random().toString(16).slice(2)}`)
            try {
                if (body && typeof body.pipe === 'function') {
                    await pipeline(body, createWriteStream(dest))
                    const zip = await openZipFile(dest).catch(() => null)
                    let r
                    if (zip) {
                        r = await ingestZip(zip, {
                            AddressModel, StreetModel, LocalityModel, generation, syncedAt: now, batch
                        })
                    } else {
                        r = await ingestBnmGmlFlush(createReadStream(dest), {
                            AddressModel, StreetModel, LocalityModel, generation, syncedAt: now, batch
                        })
                    }
                    addressCount += r.addressCount
                    withPostcode += r.withPostcode
                } else {
                    const buf = Buffer.from(await responseText(res))
                    const r = await ingestBnmBytes(buf, {
                        AddressModel, StreetModel, LocalityModel, generation, syncedAt: now, batch
                    })
                    addressCount += r.addressCount
                    withPostcode += r.withPostcode
                }
            } finally {
                await unlink(dest).catch(() => {})
            }
        }
        await AddressModel.deleteMany?.({ generation: { $ne: generation }, source: 'ine-bnm' })
        await StreetModel.deleteMany?.({ generation: { $ne: generation }, source: 'ine-bnm' })
        await LocalityModel.deleteMany?.({ generation: { $ne: generation }, source: 'ine-bnm' })
        await SyncStateModel.updateOne(
            { _id: POSTAL_SYNC_ID },
            {
                $set: {
                    bnm_synced_at: now,
                    bnm_error: null,
                    bnm_addresses: addressCount,
                    bnm_with_postcode: withPostcode,
                    bnm_has_postcode_field: withPostcode > 0
                }
            },
            { upsert: true }
        )
        logger?.info?.({ addressCount, withPostcode, files: downloads.length }, 'BNM sync complete')
        return { kind: 'bnm', addressCount, withPostcode, files: downloads.length }
    } catch (err) {
        if (isBnmSourceUnavailable(err)) {
            console.warn('[postal] INE BNM source unavailable')
            logger?.warn?.({ err: String(err.message || err) }, 'INE BNM source unavailable')
            await SyncStateModel.updateOne(
                { _id: POSTAL_SYNC_ID },
                { $set: { bnm_error: 'source unavailable' } },
                { upsert: true }
            )
            return { kind: 'bnm', skipped: true, reason: 'source unavailable' }
        }
        await SyncStateModel.updateOne(
            { _id: POSTAL_SYNC_ID },
            { $set: { bnm_error: String(err.message || err).slice(0, 2000) } },
            { upsert: true }
        )
        throw err
    }
}

function osmReader(res, url) {
    const body = asReadable(res.body)
    const path = String(url || '')
    const type = res.headers?.get?.('content-type') || ''
    const format = osmFormatFromUrl(path, type)
    if (format === 'bz2') return { format, stream: body.pipe(unbzip2()) }
    if (format === 'gz') return { format, stream: body.pipe(createGunzip()) }
    return { format, stream: body }
}

export async function syncOsm({
    fetchImpl = fetch,
    osmUrl = POSTAL_OSM_URL,
    timeoutMs = Math.max(SYNC_FETCH_TIMEOUT_MS, 120_000),
    OsmAddressModel = OsmAddress,
    StreetModel = Street,
    LocalityModel = Locality,
    SyncStateModel = PostalSyncState,
    batch = POSTAL_BATCH,
    now = new Date(),
    source,
    logger,
    tmpDir = POSTAL_TMP_DIR,
    inactivityMs = 30_000
} = {}) {
    const generation = generationId(now)
    await SyncStateModel.updateOne(
        { _id: POSTAL_SYNC_ID },
        { $set: { osm_attempt_at: now } },
        { upsert: true }
    )
    let downloaded = null
    try {
        let osmSource = source
        let format = source ? (Buffer.isBuffer(source) || source?.path ? osmFormatFromUrl(osmUrl) : 'xml') : osmFormatFromUrl(osmUrl)
        if (!osmSource) {
            await mkdir(tmpDir, { recursive: true })
            downloaded = join(tmpDir, `osm-${now.getTime()}.pbf`)
            await downloadWithResume(osmUrl, downloaded, { fetchImpl, inactivityMs })
            osmSource = { path: downloaded }
            format = osmFormatFromUrl(osmUrl)
        }
        const ingest = format === 'pbf' ? ingestOsmPbf : ingestOsmXml
        const r = await ingest(osmSource, {
            OsmAddressModel, StreetModel, LocalityModel, generation, syncedAt: now, batch
        })
        await OsmAddressModel.deleteMany?.({ generation: { $ne: generation }, source: 'osm' })
        await StreetModel.deleteMany?.({ generation: { $ne: generation }, source: 'osm' })
        await LocalityModel.deleteMany?.({ generation: { $ne: generation }, source: 'osm' })
        await SyncStateModel.updateOne(
            { _id: POSTAL_SYNC_ID },
            {
                $set: {
                    osm_synced_at: now,
                    osm_error: null,
                    osm_addresses: r.addressCount,
                    osm_with_postcode: r.withPostcode
                }
            },
            { upsert: true }
        )
        logger?.info?.({ addressCount: r.addressCount, withPostcode: r.withPostcode }, 'OSM sync complete')
        return { kind: 'osm', ...r }
    } catch (err) {
        await SyncStateModel.updateOne(
            { _id: POSTAL_SYNC_ID },
            { $set: { osm_error: String(err.message || err).slice(0, 2000) } },
            { upsert: true }
        )
        throw err
    } finally {
        if (downloaded) await unlink(downloaded).catch(() => {})
    }
}

let inflight = null

export async function runPostalSync(overrides = {}) {
    if (inflight) {
        console.log('[postal] Already running — skip')
        return { skipped: true }
    }
    inflight = (async () => {
        const now = overrides.now || new Date()
        const out = { bnm: null, osm: null }
        try {
            out.bnm = await syncBnm({ ...overrides, now })
        } catch (err) {
            console.error('[postal] BNM sync failed:', err.message)
            out.bnm = { error: err.message }
        }
        try {
            out.osm = await syncOsm({ ...overrides, now })
        } catch (err) {
            console.error('[postal] OSM sync failed:', err.message)
            out.osm = { error: err.message }
        }
        const StreetModel = overrides.StreetModel || Street
        const LocalityModel = overrides.LocalityModel || Locality
        const SyncStateModel = overrides.SyncStateModel || PostalSyncState
        const [streets, localities] = await Promise.all([
            StreetModel.countDocuments(),
            LocalityModel.countDocuments()
        ])
        await SyncStateModel.updateOne(
            { _id: POSTAL_SYNC_ID },
            { $set: { streets, localities } },
            { upsert: true }
        )
        return out
    })().finally(() => { inflight = null })
    return inflight
}

export function postalIngestEnabled(overrides = {}) {
    if (overrides.ingestEnabled != null) return Boolean(overrides.ingestEnabled)
    const v = process.env.POSTAL_INGEST_ENABLED
    if (v == null || v === '') return POSTAL_INGEST_ENABLED
    return ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase())
}

export async function shouldSyncPostalOnStartup(overrides = {}) {
    if (!postalIngestEnabled(overrides)) return false
    const force = process.env.POSTAL_SYNC_ON_STARTUP
    if (force === '1' || force === 'true') return true
    if (force === '0' || force === 'false') return false
    const AddressModel = overrides.AddressModel || Address
    const OsmAddressModel = overrides.OsmAddressModel || OsmAddress
    const countFn = (m) => (m.estimatedDocumentCount || m.countDocuments).bind(m)
    const [a, o] = await Promise.all([
        countFn(AddressModel)(),
        countFn(OsmAddressModel)()
    ])
    return (a || 0) + (o || 0) === 0
}

export { POSTAL_TMP_DIR }
