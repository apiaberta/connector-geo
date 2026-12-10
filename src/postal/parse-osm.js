import { createReadStream } from 'node:fs'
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

export function wayHasAddress(tags = {}) {
    return Boolean(tags['addr:street'] || tags['addr:housenumber'] || tags['addr:postcode'])
}

export function centroidOf(points) {
    if (!points?.length) return null
    const lat = points.reduce((s, p) => s + p.lat, 0) / points.length
    const lon = points.reduce((s, p) => s + p.lon, 0) / points.length
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    return { lat, lon }
}

export function rewindableSource(source) {
    if (source && typeof source === 'object' && source.path) {
        return { open: () => createReadStream(source.path) }
    }
    if (typeof source === 'string' || Buffer.isBuffer(source)) {
        return { open: () => source }
    }
    return { open: () => source }
}

async function scanOsmXml(source, { onNode, onWay } = {}) {
    const stack = []
    let text = ''
    let node = null
    let way = null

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
                onNode?.(node)
                node = null
            } else if (name === 'way' && way) {
                onWay?.(way)
                way = null
            }
            stack.pop()
            text = ''
        })
    })
}

/**
 * Two-pass OSM XML parse: collect node ids used by addr:* ways, then keep
 * only those coordinates. Node addresses are emitted on the first pass.
 */
export async function parseOsmXml(source, { onAddress } = {}) {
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

    await scanOsmXml(rewind.open(), {
        onNode(node) {
            if (Number.isFinite(node.lat) && Number.isFinite(node.lon)) {
                emit(osmAddressFromTags(node.id, node.lat, node.lon, node.tags, 'node'))
            }
        },
        onWay(way) {
            if (!wayHasAddress(way.tags)) return
            for (const id of way.refs) needed.add(String(id))
        }
    })

    const coords = new Map()
    await scanOsmXml(rewind.open(), {
        onNode(node) {
            if (!needed.has(String(node.id))) return
            if (Number.isFinite(node.lat) && Number.isFinite(node.lon)) {
                coords.set(String(node.id), { lat: node.lat, lon: node.lon })
            }
        },
        onWay(way) {
            if (!wayHasAddress(way.tags)) return
            const pts = way.refs.map(id => coords.get(String(id))).filter(Boolean)
            const center = centroidOf(pts)
            if (!center) return
            emit(osmAddressFromTags(way.id, center.lat, center.lon, way.tags, 'way'))
        }
    })

    return { addressCount, withPostcode }
}
