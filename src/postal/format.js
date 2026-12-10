import { SOURCE_DGT, SOURCE_INE, SOURCE_OSM, postalEnvelope } from './attribution.js'
import { haversineMeters } from './normalize.js'

export function publicAddress(doc, { distance_m } = {}) {
    if (!doc) return null
    const [lon, lat] = doc.location?.coordinates || []
    const source = doc.source === 'osm' ? SOURCE_OSM : SOURCE_INE
    const out = {
        id: doc.id,
        street: doc.street,
        house_number: doc.house_number || null,
        locality: doc.locality || null,
        postal_code: doc.postal_code || null,
        cp4: doc.cp4 || null,
        cp3: doc.cp3 || null,
        parish: doc.parish_code || doc.parish_name
            ? { code: doc.parish_code || null, name: doc.parish_name || null }
            : null,
        municipality: doc.municipality_code || doc.municipality_name
            ? { code: doc.municipality_code || null, name: doc.municipality_name || null }
            : null,
        district: doc.district_code || doc.district_name
            ? { code: doc.district_code || null, name: doc.district_name || null }
            : null,
        location: Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null,
        source
    }
    if (distance_m != null) out.distance_m = Math.round(distance_m)
    return out
}

export function publicStreet(doc) {
    return {
        name: doc.name,
        locality: doc.locality || null,
        parish: doc.parish_code || doc.parish_name
            ? { code: doc.parish_code || null, name: doc.parish_name || null }
            : null,
        municipality: doc.municipality_code || doc.municipality_name
            ? { code: doc.municipality_code || null, name: doc.municipality_name || null }
            : null,
        cp4: doc.cp4 || null,
        addresses_count: doc.address_count || 0,
        sources: doc.sources || []
    }
}

export function publicLocality(doc) {
    return {
        name: doc.name,
        municipality: doc.municipality_code || doc.municipality_name
            ? { code: doc.municipality_code || null, name: doc.municipality_name || null }
            : null,
        parish: doc.parish_code ? { code: doc.parish_code, name: doc.parish_name || null } : null,
        cp4: doc.cp4 || null,
        addresses_count: doc.address_count || 0,
        sources: doc.sources || []
    }
}

export function publicParish(doc) {
    return {
        name: doc.name,
        code: doc.codigoine || null,
        municipality: doc.municipality || null,
        municipality_code: doc.municipality_code || null,
        district: doc.district || null,
        district_code: doc.district_code || null,
        sources: [SOURCE_DGT]
    }
}

export function paged(items, { page, limit, total, data_updated, extra } = {}) {
    return postalEnvelope({
        total,
        page,
        limit,
        pages: total != null ? Math.ceil(total / limit) || 0 : undefined,
        data: items,
        data_updated: data_updated || null,
        ...extra
    })
}

export function distanceTo(doc, lon, lat) {
    const coords = doc.location?.coordinates
    if (!coords || coords.length < 2) return Number.POSITIVE_INFINITY
    return haversineMeters(lon, lat, coords[0], coords[1])
}
