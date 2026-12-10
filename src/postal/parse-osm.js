import { codesFromDicofre } from '../dicofre.js'
import { normalizeCp4, normalizeCp7, normalizeStreet, parsePoint, streetNorm } from './normalize.js'
import { attr, feedParser, localName } from './xml-stream.js'

export function osmAddressFromTags(id, lat, lon, tags, osmType = 'node') {
    const streetRaw = tags['addr:street'] || tags['addr:place'] || null
    const postal = tags['addr:postcode'] || tags.postal_code || null
    if (!streetRaw && !tags['addr:housenumber'] && !postal) return null
    const street = normalizeStreet(streetRaw)
    const postal_code = normalizeCp7(postal)
    const parish = tags['addr:suburb'] || tags['addr:hamlet'] || null
    const city = tags['addr:city'] || tags['addr:municipality'] || null
    const ine = tags['ine:id'] || tags.dicofre || tags['ref:ine'] || null
    const codes = codesFromDicofre(ine)
    const location = parsePoint(lon, lat)
    return {
        id: `osm.${osmType}.${id}`,
        osm_id: String(id),
        osm_type: osmType,
        street,
        street_norm: streetNorm(street || streetRaw),
        house_number: tags['addr:housenumber'] || null,
        locality: tags['addr:place'] || city || null,
        locality_norm: streetNorm(tags['addr:place'] || city || ''),
        postal_code,
        cp4: normalizeCp4(postal),
        cp3: postal_code ? postal_code.slice(5) : null,
        parish_code: codes.codigoine,
        parish_name: parish,
        municipality_code: codes.municipality_code,
        municipality_name: city,
        district_code: codes.district_code,
        district_name: tags['addr:province'] || tags['is_in:state'] || null,
        location,
        source: 'osm'
    }
}

/**
 * Stream-parse OSM XML. Emits nodes with addr:* tags.
 * Ways with addr:* are emitted as the centroid of their already-seen nodes
 * (typical for small building ways). Does not buffer the whole file.
 */
export async function parseOsmXml(source, { onAddress } = {}) {
    const stack = []
    let text = ''
    let node = null
    let way = null
    const recentNodes = new Map()
    const RECENT_LIMIT = 50_000
    let addressCount = 0
    let withPostcode = 0

    function remember(id, lat, lon) {
        recentNodes.set(id, { lat, lon })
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

    await feedParser(source, (parser) => {
        parser.on('opentag', (n) => {
            const name = localName(n.name)
            stack.push(name)
            text = ''
            if (name === 'node') {
                node = {
                    id: attr(n, 'id'),
                    lat: Number(attr(n, 'lat')),
                    lon: Number(attr(n, 'lon')),
                    tags: {}
                }
            } else if (name === 'way') {
                way = { id: attr(n, 'id'), refs: [], tags: {} }
            } else if (name === 'tag') {
                const k = attr(n, 'k')
                const v = attr(n, 'v')
                if (k && node) node.tags[k] = v
                if (k && way) way.tags[k] = v
            } else if (name === 'nd' && way) {
                const ref = attr(n, 'ref')
                if (ref) way.refs.push(ref)
            }
        })

        parser.on('text', (chunk) => { text += chunk })

        parser.on('closetag', () => {
            const name = localName(stack[stack.length - 1] || '')
            if (name === 'node' && node) {
                if (Number.isFinite(node.lat) && Number.isFinite(node.lon)) {
                    remember(node.id, node.lat, node.lon)
                    emit(osmAddressFromTags(node.id, node.lat, node.lon, node.tags, 'node'))
                }
                node = null
            } else if (name === 'way' && way) {
                const hasAddr = way.tags['addr:street'] || way.tags['addr:housenumber'] || way.tags['addr:postcode']
                if (hasAddr) {
                    const pts = way.refs.map(id => recentNodes.get(id)).filter(Boolean)
                    if (pts.length) {
                        const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length
                        const lon = pts.reduce((s, p) => s + p.lon, 0) / pts.length
                        emit(osmAddressFromTags(way.id, lat, lon, way.tags, 'way'))
                    }
                }
                way = null
            }
            stack.pop()
            text = ''
        })
    })

    return { addressCount, withPostcode }
}
