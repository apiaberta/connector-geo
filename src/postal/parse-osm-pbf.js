import parseOSM from 'osm-pbf-parser'
import { Readable } from 'node:stream'
import { centroidOf, osmAddressFromTags, rewindableSource, wayHasAddress } from './parse-osm.js'

function asReadable(source) {
    if (!source) return null
    if (typeof source.pipe === 'function') return source
    if (Buffer.isBuffer(source)) return Readable.from([source])
    if (typeof source[Symbol.asyncIterator] === 'function') return Readable.from(source)
    return source
}

async function scanOsmPbf(source, onItem) {
    const parser = parseOSM()
    const readable = asReadable(source)
    if (!readable) return
    await new Promise((resolve, reject) => {
        parser.on('data', (items) => {
            const list = Array.isArray(items) ? items : [items]
            for (const item of list) onItem(item)
        })
        parser.on('end', resolve)
        parser.on('error', reject)
        readable.on('error', reject)
        readable.pipe(parser)
    })
}

/**
 * Two-pass OSM PBF parse: collect node ids used by addr:* ways, then keep
 * only those coordinates. Node addresses are emitted on the first pass.
 */
export async function parseOsmPbf(source, { onAddress } = {}) {
    const rewind = rewindableSource(source)
    const needed = new Set()
    let addressCount = 0
    let withPostcode = 0

    function emit(doc) {
        if (!doc) return
        addressCount++
        if (doc.postal_code) withPostcode++
        onAddress?.(doc)
    }

    await scanOsmPbf(rewind.open(), (item) => {
        if (!item) return
        if (item.type === 'node') {
            if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
                emit(osmAddressFromTags(item.id, item.lat, item.lon, item.tags || {}, 'node'))
            }
            return
        }
        if (item.type === 'way' && wayHasAddress(item.tags)) {
            for (const id of item.refs || []) needed.add(String(id))
        }
    })

    const coords = new Map()
    await scanOsmPbf(rewind.open(), (item) => {
        if (!item) return
        if (item.type === 'node' && needed.has(String(item.id))) {
            if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
                coords.set(String(item.id), { lat: item.lat, lon: item.lon })
            }
            return
        }
        if (item.type === 'way' && wayHasAddress(item.tags)) {
            const pts = (item.refs || []).map(id => coords.get(String(id))).filter(Boolean)
            const center = centroidOf(pts)
            if (!center) return
            emit(osmAddressFromTags(item.id, center.lat, center.lon, item.tags || {}, 'way'))
        }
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
