import { Parish as ParishModel } from '../models/Parish.js'
import {
    Address as AddressModel,
    Locality as LocalityModel,
    OsmAddress as OsmAddressModel,
    POSTAL_SYNC_ID,
    PostalSyncState as SyncStateModel,
    Street as StreetModel
} from './models.js'
import { SOURCE_DGT, SOURCE_INE, SOURCE_OSM, postalEnvelope } from './attribution.js'
import {
    distanceTo,
    paged,
    publicAddress,
    publicLocality,
    publicParish,
    publicStreet
} from './format.js'
import { foldText, pageParams, streetNorm } from './normalize.js'
import { escapeRegex, parishMunicipalityFilter } from '../dicofre.js'

const AUTOCOMPLETE_MAX = 10

function regexContains(text) {
    return { $regex: escapeRegex(text), $options: 'i' }
}

function prefixRegex(text) {
    return { $regex: `^${escapeRegex(text)}`, $options: 'i' }
}

function extraFilters(query) {
    const filter = {}
    if (query.municipality) {
        const m = parishMunicipalityFilter(query.municipality)
        if (m.municipality_code) filter.municipality_code = m.municipality_code
        else if (m.district_code) filter.district_code = m.district_code
        else if (m.codigoine) filter.parish_code = m.codigoine
        else if (query.municipality) filter.municipality_name = regexContains(foldText(query.municipality) ? query.municipality : query.municipality)
    }
    if (query.parish) {
        const p = parishMunicipalityFilter(query.parish)
        if (p.codigoine) filter.parish_code = p.codigoine
        else filter.parish_name = regexContains(query.parish)
    }
    if (query.district) {
        const d = parishMunicipalityFilter(query.district)
        if (d.district_code) filter.district_code = d.district_code
        else filter.district_name = regexContains(query.district)
    }
    if (query.cp4) filter.cp4 = String(query.cp4).replace(/\D/g, '').slice(0, 4)
    return filter
}

function searchFilter(q, query) {
    const filter = extraFilters(query)
    const norm = streetNorm(q) || foldText(q)
    if (norm) {
        const tokens = norm.split(' ').filter(Boolean)
        const primary = tokens[0]
        filter.$or = [
            { street_norm: regexContains(primary) },
            { locality_norm: regexContains(primary) }
        ]
        const digits = q.replace(/\D/g, '')
        if (digits.length >= 4) {
            filter.$or.push({ postal_code: regexContains(q.trim()) }, { cp4: digits.slice(0, 4) })
        }
        filter._tokens = tokens
    }
    return filter
}

function matchesTokens(doc, tokens) {
    if (!tokens?.length) return true
    const hay = `${doc.street_norm || ''} ${doc.locality_norm || ''} ${doc.postal_code || ''} ${doc.municipality_name || ''}`.toLowerCase()
    return tokens.every(t => hay.includes(t))
}

export function compareStreetId(a, b) {
    const c = String(a.street || a.name || '').localeCompare(String(b.street || b.name || ''), 'pt')
    if (c) return c
    return String(a._id || a.id || '').localeCompare(String(b._id || b.id || ''))
}

async function findBoth(Address, OsmAddress, filter, projection, { skip = 0, limit = 20, sort = { street: 1, _id: 1 } } = {}) {
    const take = skip + limit
    const [a, o] = await Promise.all([
        Address.find(filter, projection).sort(sort).limit(take).lean(),
        OsmAddress.find(filter, projection).sort(sort).limit(take).lean()
    ])
    return [...a, ...o].sort(compareStreetId).slice(skip, skip + limit)
}

async function countBoth(Address, OsmAddress, filter) {
    const [a, o] = await Promise.all([
        Address.countDocuments(filter),
        OsmAddress.countDocuments(filter)
    ])
    return a + o
}

export function createPostalRoutes({
    Address = AddressModel,
    OsmAddress = OsmAddressModel,
    Street = StreetModel,
    Locality = LocalityModel,
    Parish = ParishModel,
    SyncState = SyncStateModel
} = {}) {
    return async function postalRoutes(fastify) {
        fastify.get('/health', async () => ({ status: 'ok', service: 'connector-geo-postal' }))

        fastify.get('/meta', async () => {
            const [addresses, osm, streets, localities, parishes, state] = await Promise.all([
                Address.countDocuments(),
                OsmAddress.countDocuments(),
                Street.countDocuments(),
                Locality.countDocuments(),
                Parish.countDocuments(),
                SyncState.findOne({ _id: POSTAL_SYNC_ID }).lean()
            ])
            const withCp = (state?.bnm_with_postcode || 0) + (state?.osm_with_postcode || 0)
            const total = addresses + osm
            const ingestOn = ['1', 'true', 'yes', 'on'].includes(String(process.env.POSTAL_INGEST_ENABLED || '').trim().toLowerCase())
            return postalEnvelope({
                ingest_enabled: ingestOn,
                data_available: total > 0,
                note: total > 0
                    ? null
                    : ingestOn
                        ? 'Postal collections are empty. Ingest is enabled and will run on the monthly cron or next startup if still empty.'
                        : 'Postal ingest is disabled (POSTAL_INGEST_ENABLED). Endpoints return empty until DevOps enables it.',
                addresses: {
                    ine_bnm: addresses,
                    osm,
                    total,
                    with_postcode: withCp
                },
                streets,
                localities,
                parishes,
                last_sync: {
                    ine_bnm: state?.bnm_synced_at || null,
                    osm: state?.osm_synced_at || null
                },
                errors: {
                    ine_bnm: state?.bnm_error || null,
                    osm: state?.osm_error || null
                },
                bnm_has_postcode_field: state?.bnm_has_postcode_field ?? null,
                data_updated: state?.bnm_synced_at || state?.osm_synced_at || null
            }, [SOURCE_INE, SOURCE_OSM, SOURCE_DGT])
        })

        fastify.get('/search', async (req, reply) => {
            const q = String(req.query.q || '').trim()
            if (q.length < 2) {
                return reply.code(400).send({ error: 'Query parameter q must have at least 2 characters' })
            }
            const { page, limit, skip } = pageParams(req.query)
            const filter = searchFilter(q, req.query)
            const tokens = filter._tokens
            delete filter._tokens
            const [rawRows, rawTotal] = await Promise.all([
                findBoth(Address, OsmAddress, filter, { location: 1, street: 1, street_norm: 1, house_number: 1, locality: 1, locality_norm: 1, postal_code: 1, cp4: 1, cp3: 1, parish_code: 1, parish_name: 1, municipality_code: 1, municipality_name: 1, district_code: 1, district_name: 1, source: 1, id: 1, _id: 1 }, { skip, limit }),
                countBoth(Address, OsmAddress, filter)
            ])
            const rows = rawRows.filter(d => matchesTokens(d, tokens))
            const total = tokens?.length > 1 ? rows.length : rawTotal
            return paged(rows.map(d => publicAddress(d)), {
                page, limit, total
            })
        })

        fastify.get('/autocomplete', async (req, reply) => {
            const q = String(req.query.q || '').trim()
            if (q.length < 2) {
                return reply.code(400).send({ error: 'Query parameter q must have at least 2 characters' })
            }
            const limit = Math.min(AUTOCOMPLETE_MAX, Math.max(1, parseInt(req.query.limit, 10) || AUTOCOMPLETE_MAX))
            const norm = streetNorm(q) || foldText(q)
            const filter = {
                ...extraFilters(req.query),
                name_norm: prefixRegex(norm)
            }
            const streets = await Street.find(filter, {
                name: 1, locality: 1, municipality_name: 1, municipality_code: 1,
                parish_name: 1, parish_code: 1, cp4: 1, sources: 1, address_count: 1
            }).sort({ address_count: -1, name: 1, _id: 1 }).limit(limit).lean()
            return postalEnvelope({
                query: q,
                data: streets.map(s => ({
                    street: s.name,
                    locality: s.locality || null,
                    municipality: s.municipality_name || null,
                    municipality_code: s.municipality_code || null,
                    parish: s.parish_name || null,
                    cp4: s.cp4 || null,
                    addresses_count: s.address_count || 0,
                    sources: s.sources || []
                }))
            })
        })

        fastify.get('/reverse', async (req, reply) => {
            const lat = Number(req.query.lat)
            const lon = Number(req.query.lon)
            const radius = Math.min(5_000, Math.max(1, parseInt(req.query.radius, 10) || 50))
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                return reply.code(400).send({ error: 'lat and lon are required (WGS84)' })
            }
            const geo = {
                location: {
                    $near: {
                        $geometry: { type: 'Point', coordinates: [lon, lat] },
                        $maxDistance: radius
                    }
                }
            }
            const [a, o] = await Promise.all([
                Address.find(geo).limit(5).lean(),
                OsmAddress.find(geo).limit(5).lean()
            ])
            const rows = [...a, ...o]
                .map(doc => ({ doc, distance_m: distanceTo(doc, lon, lat) }))
                .filter(r => r.distance_m <= radius)
                .sort((x, y) => x.distance_m - y.distance_m)
            if (!rows.length) return reply.code(404).send(postalEnvelope({ error: 'No address found in radius' }))
            const best = rows[0]
            return postalEnvelope({
                query: { lat, lon, radius_m: radius },
                data: publicAddress(best.doc, { distance_m: best.distance_m })
            })
        })

        fastify.get('/streets', async (req, reply) => {
            const { page, limit, skip } = pageParams(req.query)
            const filter = {}
            const extra = extraFilters(req.query)
            if (extra.municipality_code) filter.municipality_code = extra.municipality_code
            if (extra.parish_code) filter.parish_code = extra.parish_code
            if (extra.district_code) filter.district_code = extra.district_code
            if (extra.cp4) filter.cp4 = extra.cp4
            if (!Object.keys(filter).length) {
                return reply.code(400).send({ error: 'Provide municipality, parish, district or cp4' })
            }
            const [docs, total] = await Promise.all([
                Street.find(filter).sort({ name: 1, _id: 1 }).skip(skip).limit(limit).lean(),
                Street.countDocuments(filter)
            ])
            return paged(docs.map(publicStreet), { page, limit, total })
        })

        fastify.get('/localities', async (req) => {
            const { page, limit, skip } = pageParams(req.query)
            const extra = extraFilters(req.query)
            const filter = {}
            if (extra.municipality_code) filter.municipality_code = extra.municipality_code
            if (extra.district_code) filter.district_code = extra.district_code
            if (extra.cp4) filter.cp4 = extra.cp4
            const [docs, total] = await Promise.all([
                Locality.find(filter).sort({ name: 1, _id: 1 }).skip(skip).limit(limit).lean(),
                Locality.countDocuments(filter)
            ])
            return paged(docs.map(publicLocality), { page, limit, total })
        })

        fastify.get('/parishes', async (req) => {
            const { page, limit, skip } = pageParams(req.query, { defaultLimit: 50 })
            const filter = parishMunicipalityFilter(req.query.municipality)
            const [docs, total] = await Promise.all([
                Parish.find(filter, {
                    _id: 0, name: 1, municipality: 1, district: 1,
                    codigoine: 1, municipality_code: 1, district_code: 1
                }).sort({ name: 1, _id: 1 }).skip(skip).limit(limit).lean(),
                Parish.countDocuments(filter)
            ])
            return paged(docs.map(publicParish), {
                page, limit, total,
                extra: { sources: [SOURCE_DGT] }
            })
        })
    }
}

export const postalRoutes = createPostalRoutes()
