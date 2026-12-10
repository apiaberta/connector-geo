import parseOSM from 'osm-pbf-parser'
import { Readable } from 'node:stream'
import { osmAddressFromTags } from './parse-osm.js'

function asReadable(source) {
    if (!source) return null
    if (typeof source.pipe === 'function') return source
    if (Buffer.isBuffer(source)) return Readable.from([source])
    if (typeof source[Symbol.asyncIterator] === 'function') return Readable.from(source)
    return source
}

/**
 * Stream-parse an OSM PBF. Same address rules as parseOsmXml (nodes + way centroids).
 */
export async function parseOsmPbf(source, { onAddress } = {}) {
    const recentNodes = new Map()
    const RECENT_LIMIT = 50_000
    let addressCount = 0
    let withPostcode = 0

    function remember(id, lat, lon) {
        recentNodes.set(String(id), { lat, lon })
        if (recentNodes.size > RECENT_LIMIT) {
            const first = recentNodes.keys().next().value
            recentNodes.delete(first)
        }
    }

    function emit(doc) {
        if (!doc) return
        addressCount++
        if (doc.postal_code) withPostcode++
        onAddress?.(doc)
    }

    function handle(item) {
        if (!item) return
        if (item.type === 'node') {
            if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
                remember(item.id, item.lat, item.lon)
                emit(osmAddressFromTags(item.id, item.lat, item.lon, item.tags || {}, 'node'))
            }
            return
        }
        if (item.type === 'way') {
            const tags = item.tags || {}
            if (!(tags['addr:street'] || tags['addr:housenumber'] || tags['addr:postcode'])) return
            const pts = (item.refs || []).map(id => recentNodes.get(String(id))).filter(Boolean)
            if (!pts.length) return
            const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length
            const lon = pts.reduce((s, p) => s + p.lon, 0) / pts.length
            emit(osmAddressFromTags(item.id, lat, lon, tags, 'way'))
        }
    }

    const parser = parseOSM()
    const readable = asReadable(source)
    if (!readable) return { addressCount: 0, withPostcode: 0 }

    await new Promise((resolve, reject) => {
        parser.on('data', (items) => {
            const list = Array.isArray(items) ? items : [items]
            for (const item of list) handle(item)
        })
        parser.on('end', resolve)
        parser.on('error', reject)
        readable.on('error', reject)
        readable.pipe(parser)
    })

    return { addressCount, withPostcode }
}

export function osmFormatFromUrl(url = '', contentType = '') {
    const s = `${url} ${contentType}`.toLowerCase()
    if (s.includes('pbf')) return 'pbf'
    if (s.includes('bz2') || s.includes('bzip')) return 'bz2'
    if (s.includes('.gz') || s.includes('gzip')) return 'gz'
    return 'xml'
}
