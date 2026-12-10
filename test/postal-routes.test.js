import { describe, it, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildApp } from '../src/app.js'
import { createRoutes } from '../src/routes.js'
import { createPostalRoutes } from '../src/postal/routes.js'
import { createCache } from '../src/cache.js'
import { createMemoryModel } from './helpers.js'
import { POSTAL_SYNC_ID } from '../src/postal/models.js'

function sampleAddress(extra = {}) {
    return {
        id: 'PTCONT.0504.0001',
        street: 'Avenida Monsenhor Santos Carreto',
        street_norm: 'avenida monsenhor santos carreto',
        house_number: '12',
        locality: 'FUNDÃO',
        locality_norm: 'fundao',
        postal_code: '6230-292',
        cp4: '6230',
        cp3: '292',
        parish_code: '050411',
        parish_name: 'Fundão, Valverde, Donas, Aldeia de Joanes e Aldeia Nova do Cabo',
        municipality_code: '0504',
        municipality_name: 'Fundão',
        district_code: '05',
        district_name: 'Castelo Branco',
        location: { type: 'Point', coordinates: [-7.50650, 40.13774] },
        source: 'ine-bnm',
        ...extra
    }
}

async function makeApp() {
    const Address = createMemoryModel([sampleAddress()])
    const OsmAddress = createMemoryModel([
        sampleAddress({
            id: 'osm.node.2',
            street: 'Rua de Lisboa',
            street_norm: 'rua de lisboa',
            house_number: '3',
            locality: 'Ponta Delgada',
            locality_norm: 'ponta delgada',
            postal_code: null,
            cp4: null,
            cp3: null,
            parish_code: null,
            municipality_code: null,
            municipality_name: 'Ponta Delgada',
            location: { type: 'Point', coordinates: [-25.668, 37.739] },
            source: 'osm'
        })
    ])
    const Street = createMemoryModel([
        {
            key: 'avenida monsenhor santos carreto|0504|050411|ine-bnm',
            name: 'Avenida Monsenhor Santos Carreto',
            name_norm: 'avenida monsenhor santos carreto',
            municipality_code: '0504',
            municipality_name: 'Fundão',
            parish_code: '050411',
            cp4: '6230',
            address_count: 12,
            sources: ['INE-BNM']
        }
    ])
    const Locality = createMemoryModel([
        {
            key: 'fundao|0504|ine-bnm',
            name: 'FUNDÃO',
            name_norm: 'fundao',
            municipality_code: '0504',
            municipality_name: 'Fundão',
            address_count: 40,
            sources: ['INE-BNM']
        }
    ])
    const Parish = createMemoryModel([
        {
            name: 'Capote',
            municipality: 'Fundão',
            district: 'Castelo Branco',
            codigoine: '050403',
            municipality_code: '0504',
            district_code: '05'
        }
    ])
    const SyncState = createMemoryModel([
        {
            _id: POSTAL_SYNC_ID,
            bnm_synced_at: new Date('2026-12-10T00:00:00Z'),
            osm_synced_at: new Date('2026-12-10T00:00:00Z'),
            bnm_addresses: 1,
            osm_addresses: 1,
            bnm_with_postcode: 1,
            osm_with_postcode: 0,
            bnm_has_postcode_field: true
        }
    ])
    const app = await buildApp({
        logger: false,
        routes: createRoutes({
            cache: createCache({ maxEntries: 10, maxBytes: 10_000, maxValueBytes: 8_000 }),
            District: createMemoryModel([]),
            Municipality: createMemoryModel([]),
            Parish,
            fetchImpl: async () => ({ ok: false })
        }),
        postalRoutes: createPostalRoutes({
            Address, OsmAddress, Street, Locality, Parish, SyncState
        })
    })
    return { app, Address, OsmAddress, Street }
}

describe('postal HTTP routes', () => {
    let ctx

    beforeEach(async () => {
        if (ctx?.app) await ctx.app.close()
        ctx = await makeApp()
    })

    after(async () => {
        if (ctx?.app) await ctx.app.close()
    })

    it('GET /postal/meta reports sources, partial CP7 coverage and counts', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/postal/meta' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.cp7_coverage, 'partial')
        assert.ok(body.attribution.includes('Direção-Geral do Território'))
        assert.ok(body.attribution.includes('OpenStreetMap'))
        assert.equal(body.addresses.total, 2)
        assert.equal(body.bnm_has_postcode_field, true)
        assert.ok(body.sources.includes('INE-BNM'))
    })

    it('GET /postal/search finds a normalized street name', async () => {
        const res = await ctx.app.inject({
            method: 'GET',
            url: '/postal/search?q=monsenhor+fundão'
        })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.ok(body.total >= 1)
        assert.equal(body.data[0].street, 'Avenida Monsenhor Santos Carreto')
        assert.equal(body.data[0].postal_code, '6230-292')
        assert.equal(body.page, 1)
        assert.ok(!('geometry' in body.data[0]))
    })

    it('GET /postal/search applies every token in Mongo so totals stay correct', async () => {
        const miss = await ctx.app.inject({
            method: 'GET',
            url: '/postal/search?q=monsenhor+xyzzy&limit=20'
        })
        assert.equal(miss.json().total, 0)
        assert.equal(miss.json().data.length, 0)
        const hit = await ctx.app.inject({
            method: 'GET',
            url: '/postal/search?q=monsenhor+fundão&limit=20'
        })
        assert.equal(hit.json().total, 1)
        assert.equal(hit.json().data.length, 1)
    })

    it('GET /postal/autocomplete prefixes street_norm', async () => {
        const res = await ctx.app.inject({
            method: 'GET',
            url: '/postal/autocomplete?q=av+mons'
        })
        assert.equal(res.statusCode, 200)
        assert.equal(res.json().data[0].street, 'Avenida Monsenhor Santos Carreto')
    })

    it('GET /postal/reverse returns the nearest address with distance', async () => {
        const res = await ctx.app.inject({
            method: 'GET',
            url: '/postal/reverse?lat=40.13774&lon=-7.50650&radius=80'
        })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.data.street, 'Avenida Monsenhor Santos Carreto')
        assert.equal(body.data.distance_m, 0)
        assert.equal(body.cp7_coverage, 'partial')
    })

    it('GET /postal/streets and /localities filter by municipality code', async () => {
        const streets = await ctx.app.inject({ method: 'GET', url: '/postal/streets?municipality=0504' })
        assert.equal(streets.statusCode, 200)
        assert.equal(streets.json().data[0].name, 'Avenida Monsenhor Santos Carreto')
        const locs = await ctx.app.inject({ method: 'GET', url: '/postal/localities?municipality=0504' })
        assert.equal(locs.json().data[0].name, 'FUNDÃO')
    })

    it('GET /postal/parishes lists CAOP parishes with attribution', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/postal/parishes?municipality=Fundão' })
        assert.equal(res.statusCode, 200)
        assert.equal(res.json().data[0].name, 'Capote')
        assert.ok(res.json().attribution.includes('DGT'))
        const folded = await ctx.app.inject({ method: 'GET', url: '/postal/parishes?municipality=fundao' })
        assert.equal(folded.json().data[0].name, 'Capote')
    })

    it('GET /postal streets/localities/search municipality name is exact', async () => {
        const Address = createMemoryModel([
            sampleAddress(),
            sampleAddress({
                id: 'PTCONT.1312.0001',
                street: 'Rua de Cedofeita',
                street_norm: 'rua de cedofeita',
                locality: 'Porto',
                locality_norm: 'porto',
                municipality_code: '1312',
                municipality_name: 'Porto',
                district_name: 'Porto',
                district_code: '13'
            }),
            sampleAddress({
                id: 'PTCONT.1015.0001',
                street: 'Rua Principal',
                street_norm: 'rua principal',
                locality: 'Porto de Mós',
                locality_norm: 'porto de mos',
                municipality_code: '1015',
                municipality_name: 'Porto de Mós',
                district_name: 'Leiria',
                district_code: '10'
            })
        ])
        const OsmAddress = createMemoryModel([])
        const Street = createMemoryModel([
            {
                key: 'avenida monsenhor santos carreto|0504|050411|ine-bnm',
                name: 'Avenida Monsenhor Santos Carreto',
                name_norm: 'avenida monsenhor santos carreto',
                municipality_code: '0504',
                municipality_name: 'Fundão',
                parish_code: '050411',
                cp4: '6230',
                address_count: 12,
                sources: ['INE-BNM']
            },
            {
                key: 'rua de cedofeita|1312||ine-bnm',
                name: 'Rua de Cedofeita',
                name_norm: 'rua de cedofeita',
                municipality_code: '1312',
                municipality_name: 'Porto',
                address_count: 3,
                sources: ['INE-BNM']
            },
            {
                key: 'rua principal|1015||ine-bnm',
                name: 'Rua Principal',
                name_norm: 'rua principal',
                municipality_code: '1015',
                municipality_name: 'Porto de Mós',
                address_count: 2,
                sources: ['INE-BNM']
            }
        ])
        const Locality = createMemoryModel([
            {
                key: 'fundao|0504|ine-bnm',
                name: 'FUNDÃO',
                name_norm: 'fundao',
                municipality_code: '0504',
                municipality_name: 'Fundão',
                address_count: 40,
                sources: ['INE-BNM']
            },
            {
                key: 'porto|1312|ine-bnm',
                name: 'Porto',
                name_norm: 'porto',
                municipality_code: '1312',
                municipality_name: 'Porto',
                address_count: 10,
                sources: ['INE-BNM']
            },
            {
                key: 'porto de mos|1015|ine-bnm',
                name: 'Porto de Mós',
                name_norm: 'porto de mos',
                municipality_code: '1015',
                municipality_name: 'Porto de Mós',
                address_count: 4,
                sources: ['INE-BNM']
            }
        ])
        const Parish = createMemoryModel([
            {
                name: 'Capote',
                municipality: 'Fundão',
                municipality_norm: 'fundao',
                district: 'Castelo Branco',
                codigoine: '050403',
                municipality_code: '0504',
                district_code: '05'
            },
            {
                name: 'Bonfim',
                municipality: 'Porto',
                municipality_norm: 'porto',
                district: 'Porto',
                municipality_code: '1312'
            },
            {
                name: 'Alvados e Alcaria',
                municipality: 'Porto de Mós',
                municipality_norm: 'porto de mos',
                district: 'Leiria',
                municipality_code: '1015'
            }
        ])
        const app = await buildApp({
            logger: false,
            routes: createRoutes({
                cache: createCache({ maxEntries: 10, maxBytes: 10_000, maxValueBytes: 8_000 }),
                District: createMemoryModel([]),
                Municipality: createMemoryModel([]),
                Parish,
                fetchImpl: async () => ({ ok: false })
            }),
            postalRoutes: createPostalRoutes({
                Address,
                OsmAddress,
                Street,
                Locality,
                Parish,
                SyncState: createMemoryModel([])
            })
        })
        const streetsPorto = await app.inject({ method: 'GET', url: '/postal/streets?municipality=Porto' })
        assert.equal(streetsPorto.statusCode, 200)
        assert.equal(streetsPorto.json().total, 1)
        assert.equal(streetsPorto.json().data[0].name, 'Rua de Cedofeita')

        const streetsFundao = await app.inject({ method: 'GET', url: '/postal/streets?municipality=fundao' })
        assert.equal(streetsFundao.json().total, 1)
        assert.equal(streetsFundao.json().data[0].municipality.name, 'Fundão')

        const locs = await app.inject({ method: 'GET', url: '/postal/localities?municipality=Porto' })
        assert.equal(locs.json().total, 1)
        assert.equal(locs.json().data[0].name, 'Porto')

        const parishes = await app.inject({ method: 'GET', url: '/postal/parishes?municipality=Porto' })
        assert.equal(parishes.json().total, 1)
        assert.equal(parishes.json().data[0].municipality, 'Porto')

        const search = await app.inject({ method: 'GET', url: '/postal/search?q=rua&municipality=Porto' })
        assert.equal(search.json().total, 1)
        assert.equal(search.json().data[0].municipality.name, 'Porto')
        await app.close()
    })

    it('does not change GET /geo/postal/:code', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/postal/6230-292' })
        assert.equal(res.statusCode, 404)
    })

    it('search pages stably by street then _id', async () => {
        const Address = createMemoryModel([
            sampleAddress({ id: 'b', street: 'Rua da Boavista', street_norm: 'rua da boavista' }),
            sampleAddress({ id: 'a', street: 'Rua da Boavista', street_norm: 'rua da boavista' }),
            sampleAddress({ id: 'c', street: 'Rua da Boavista', street_norm: 'rua da boavista' })
        ])
        const OsmAddress = createMemoryModel([])
        const app = await buildApp({
            logger: false,
            routes: createRoutes({
                cache: createCache({ maxEntries: 10, maxBytes: 10_000, maxValueBytes: 8_000 }),
                District: createMemoryModel([]),
                Municipality: createMemoryModel([]),
                Parish: createMemoryModel([]),
                fetchImpl: async () => ({ ok: false })
            }),
            postalRoutes: createPostalRoutes({
                Address,
                OsmAddress,
                Street: createMemoryModel([]),
                Locality: createMemoryModel([]),
                Parish: createMemoryModel([]),
                SyncState: createMemoryModel([])
            })
        })
        const page1 = await app.inject({ method: 'GET', url: '/postal/search?q=boavista&limit=2&page=1' })
        const page2 = await app.inject({ method: 'GET', url: '/postal/search?q=boavista&limit=2&page=2' })
        const ids1 = page1.json().data.map(d => d.id)
        const ids2 = page2.json().data.map(d => d.id)
        assert.deepEqual(ids1, ['a', 'b'])
        assert.deepEqual(ids2, ['c'])
        assert.equal(ids1.some(id => ids2.includes(id)), false)
        const meta = await app.inject({ method: 'GET', url: '/postal/meta' })
        assert.equal(meta.json().ingest_enabled, false)
        await app.close()
    })
})
