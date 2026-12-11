import { describe, it, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildApp } from '../src/app.js'
import { createRoutes } from '../src/routes.js'
import { createCache } from '../src/cache.js'
import { VERSION } from '../src/config.js'
import { foldName } from '../src/dicofre.js'
import { createMemoryModel, hugeGeoJSON } from './helpers.js'

function sampleDistrict() {
    return {
        _id: 'd1',
        codigoine: '11',
        name: 'Lisboa',
        geojson: hugeGeoJSON(2000),
        synced_at: new Date('2026-11-12T00:00:00Z')
    }
}

function sampleMunicipality() {
    return {
        _id: 'm1',
        codigoine: '1106',
        name: 'Lisboa',
        slug: 'lisboa',
        district: 'Lisboa',
        area_ha: 100,
        coords: { lat: 38.7, lng: -9.1 },
        geojson: hugeGeoJSON(2000),
        synced_at: new Date('2026-11-12T00:00:00Z')
    }
}

async function makeApp(overrides = {}) {
    const cache = overrides.cache || createCache({
        maxEntries: 50,
        maxBytes: 256_000,
        maxValueBytes: 64 * 1024
    })
    const District = overrides.District || createMemoryModel([sampleDistrict()])
    const Municipality = overrides.Municipality || createMemoryModel([sampleMunicipality()])
    const Parish = overrides.Parish || createMemoryModel([
        { name: 'Marvila', municipality: 'Lisboa', district: 'Lisboa' }
    ])
    const fetchImpl = overrides.fetchImpl || (async () => ({
        ok: true,
        async json() { return { CP: '1000-001', localidade: 'Lisboa' } }
    }))
    const app = await buildApp({
        logger: false,
        routes: createRoutes({ cache, District, Municipality, Parish, fetchImpl })
    })
    return { app, cache, District, Municipality, Parish }
}

describe('HTTP routes', () => {
    let ctx

    beforeEach(async () => {
        if (ctx?.app) await ctx.app.close()
        ctx = await makeApp()
    })

    after(async () => {
        if (ctx?.app) await ctx.app.close()
    })

    it('GET /health reports the package version', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/health' })
        assert.equal(res.statusCode, 200)
        assert.deepEqual(res.json(), {
            status: 'ok',
            service: 'connector-geo',
            version: VERSION
        })
        assert.match(VERSION, /^1\.2\./)
    })

    it('GET /geo/health', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/health' })
        assert.equal(res.statusCode, 200)
        assert.equal(res.json().status, 'ok')
    })

    it('GET /geo/districts omits geojson unless asked', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/districts' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.count, 1)
        assert.equal(body.data[0].name, 'Lisboa')
        assert.equal('geojson' in body.data[0], false)
        assert.ok(ctx.District.projections.some(p => p && p.geojson === 0))

        const withGeo = await ctx.app.inject({ method: 'GET', url: '/geo/districts?geojson=true' })
        assert.equal(withGeo.statusCode, 200)
        assert.ok(withGeo.json().data[0].geojson)
        assert.equal(ctx.cache.get('districts:true'), null)
    })

    it('GET /geo/districts/:id keeps geojson by default and drops it when asked', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/districts/11' })
        assert.equal(res.statusCode, 200)
        assert.equal(res.json().codigoine, '11')
        assert.ok(res.json().geojson)
        assert.equal(ctx.cache.get('district:11:true'), null)

        const slim = await ctx.app.inject({ method: 'GET', url: '/geo/districts/11?geojson=false' })
        assert.equal('geojson' in slim.json(), false)
        assert.ok(ctx.cache.get('district:11:false'))
    })

    it('GET /geo/municipalities list never loads geometry by default', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.total, 1)
        assert.equal(body.page, 1)
        assert.equal(body.limit, 50)
        assert.equal(body.data[0].slug, 'lisboa')
        assert.equal('geojson' in body.data[0], false)
    })

    it('GET /geo/municipalities/:slug keeps the previous response shape (geojson included)', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities/lisboa' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.slug, 'lisboa')
        assert.ok(body.geojson)
        assert.equal(body.district, 'Lisboa')
        assert.equal(ctx.cache.get('municipality:lisboa:true'), null)
    })

    it('GET /geo/municipalities/:slug/parishes does not load municipality geometry', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities/lisboa/parishes' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.municipality, 'Lisboa')
        assert.equal(body.count, 1)
        assert.equal(body.data[0].name, 'Marvila')
        const parishLookup = ctx.Municipality.projections.find(p => p && p.name === 1)
        assert.ok(parishLookup)
        assert.equal(parishLookup.geojson, undefined)
    })

    it('GET /geo/parishes keeps { count, data } with name/municipality/district', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/parishes' })
        assert.equal(res.statusCode, 200)
        assert.deepEqual(res.json(), {
            count: 1,
            data: [{ name: 'Marvila', municipality: 'Lisboa', district: 'Lisboa' }]
        })
    })

    it('GET /geo/parishes filters by municipality name or DICOFRE code', async () => {
        if (ctx.app) await ctx.app.close()
        ctx = await makeApp({
            Municipality: createMemoryModel([
                sampleMunicipality(),
                {
                    codigoine: '0504',
                    name: 'Fundão',
                    slug: 'fundao',
                    district: 'Castelo Branco'
                }
            ]),
            Parish: createMemoryModel([
                { name: 'Marvila', municipality: 'Lisboa', district: 'Lisboa', municipality_code: '1106', district_code: '11', codigoine: '110609' },
                {
                    name: 'Capote',
                    municipality: 'Fundão',
                    district: 'Castelo Branco',
                    municipality_code: '0504',
                    district_code: '05',
                    codigoine: '050403'
                }
            ])
        })
        const byName = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=Fundão' })
        assert.equal(byName.statusCode, 200)
        assert.equal(byName.json().count, 1)
        assert.equal(byName.json().data[0].name, 'Capote')
        assert.equal(byName.json().data[0].codigoine, '050403')

        const byCode = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=0504' })
        assert.equal(byCode.json().count, 1)
        assert.equal(byCode.json().data[0].municipality, 'Fundão')

        const nested = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities/fundao/parishes' })
        assert.equal(nested.statusCode, 200)
        assert.equal(nested.json().count, 1)
        assert.equal(nested.json().data[0].name, 'Capote')

        const folded = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=fundao' })
        assert.equal(folded.json().count, 1)
        assert.equal(folded.json().data[0].municipality, 'Fundão')
    })

    it('GET /geo/parishes municipality=Porto is exact (not Porto de Mós / Vila do Porto)', async () => {
        const portoParishes = [
            'Aldoar, Foz do Douro e Nevogilde',
            'Bonfim',
            'Campanhã',
            'Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória',
            'Lordelo do Ouro e Massarelos',
            'Paranhos',
            'Ramalde'
        ]
        function row(name, municipality, extra = {}) {
            return {
                name,
                municipality,
                municipality_norm: foldName(municipality),
                district: extra.district || municipality,
                municipality_code: extra.municipality_code,
                district_code: extra.district_code
            }
        }
        if (ctx.app) await ctx.app.close()
        ctx = await makeApp({
            Parish: createMemoryModel([
                ...portoParishes.map(name => row(name, 'Porto', { municipality_code: '1312', district: 'Porto', district_code: '13' })),
                row('Alvados e Alcaria', 'Porto de Mós', { municipality_code: '1015', district: 'Leiria' }),
                row('Vila do Porto', 'Vila do Porto', { municipality_code: '0704', district: 'Açores' }),
                row('Porto Moniz', 'Porto Moniz', { municipality_code: '3106', district: 'Madeira' }),
                row('Porto Santo', 'Porto Santo', { municipality_code: '3002', district: 'Madeira' }),
                row('São Vicente', 'Braga', { municipality_code: '0303', district: 'Braga', district_code: '03' }),
                row('Sé', 'Bragança', { municipality_code: '0402', district: 'Bragança', district_code: '04' }),
                row('Capote', 'Fundão', { municipality_code: '0504', district: 'Castelo Branco' })
            ])
        })

        const porto = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=Porto' })
        assert.equal(porto.statusCode, 200)
        assert.equal(porto.json().count, 7)
        assert.ok(porto.json().data.every(p => p.municipality === 'Porto'))
        assert.equal(porto.json().data.some(p => /Porto de Mós|Vila do Porto|Porto Moniz|Porto Santo/.test(p.municipality)), false)

        const braga = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=Braga' })
        assert.equal(braga.json().count, 1)
        assert.equal(braga.json().data[0].municipality, 'Braga')
        assert.equal(braga.json().data.some(p => p.municipality === 'Bragança'), false)

        const fundao = await ctx.app.inject({ method: 'GET', url: '/geo/parishes?municipality=fundao' })
        assert.equal(fundao.json().count, 1)
        assert.equal(fundao.json().data[0].municipality, 'Fundão')
    })

    it('GET /geo/municipalities?district=Braga does not include Bragança', async () => {
        if (ctx.app) await ctx.app.close()
        ctx = await makeApp({
            Municipality: createMemoryModel([
                { ...sampleMunicipality(), name: 'Braga', slug: 'braga', district: 'Braga', codigoine: '0303' },
                { name: 'Amares', slug: 'amares', district: 'Braga', codigoine: '0301' },
                { name: 'Bragança', slug: 'braganca', district: 'Bragança', codigoine: '0402' },
                { name: 'Porto', slug: 'porto', district: 'Porto', codigoine: '1312' }
            ])
        })
        const braga = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities?district=Braga' })
        assert.equal(braga.statusCode, 200)
        assert.equal(braga.json().total, 2)
        assert.ok(braga.json().data.every(m => m.district === 'Braga'))
        assert.equal(braga.json().data.some(m => m.name === 'Bragança'), false)

        const injected = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities?district=.*' })
        assert.equal(injected.json().total, 0)
    })

    it('GET /geo/meta does not load geojson', async () => {
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/meta' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.districts, 1)
        assert.equal(body.municipalities, 1)
        assert.equal(body.parishes, 1)
        assert.ok(body.last_sync)
        assert.ok(ctx.District.projections.some(p => p && p.synced_at === 1))
    })

    it('GET /geo/postal/:code validates and caches small payloads', async () => {
        const bad = await ctx.app.inject({ method: 'GET', url: '/geo/postal/1000' })
        assert.equal(bad.statusCode, 400)

        const ok = await ctx.app.inject({ method: 'GET', url: '/geo/postal/1000-001' })
        assert.equal(ok.statusCode, 200)
        assert.equal(ok.json().CP, '1000-001')
        assert.deepEqual(ok.json().arruamentos, [])
        assert.ok(ctx.cache.get('postal:1000-001'))
        assert.deepEqual(ctx.cache.get('postal:1000-001').arruamentos, [])
    })

    it('GET /geo/postal/:code adds arruamentos and full ruas from partes', async () => {
        if (ctx.app) await ctx.app.close()
        const payload = {
            CP: '2630-011',
            CP4: '2630',
            CP3: '011',
            Distrito: 'Lisboa',
            Concelho: 'Arruda dos Vinhos',
            Localidade: ['Alcareia', 'Arranhó'],
            'Designação Postal': 'ARRANHÓ',
            partes: [
                { Artéria: 'Rua Principal', Localidade: 'Alcareia', Local: '' },
                { Artéria: 'Travessa do Moinho', Localidade: 'Arranhó', Local: '' },
                { Artéria: 'Travessa do Moinho', Localidade: 'Arranhó', Local: 'A-do-Baço' },
                { Artéria: 'Rua 25 de Abril', Localidade: 'Arranhó', Local: 'A-do-Baço' }
            ],
            pontos: [{ id: 'pt.ine.add.1', rua: 'R PRINCIPAL' }],
            ruas: ['R PRINCIPAL', 'R 25 DE ABRIL']
        }
        ctx = await makeApp({
            fetchImpl: async () => ({ ok: true, async json() { return structuredClone(payload) } })
        })
        const res = await ctx.app.inject({ method: 'GET', url: '/geo/postal/2630-011' })
        assert.equal(res.statusCode, 200)
        const body = res.json()
        assert.equal(body.CP, '2630-011')
        assert.deepEqual(body.Localidade, ['Alcareia', 'Arranhó'])
        assert.equal(body.partes.length, 4)
        assert.deepEqual(body.ruas, ['Rua Principal', 'Travessa do Moinho', 'Rua 25 de Abril'])
        assert.deepEqual(body.arruamentos, [
            { arteria: 'Rua Principal', localidade: 'Alcareia' },
            { arteria: 'Travessa do Moinho', localidade: 'Arranhó', local: 'A-do-Baço' },
            { arteria: 'Rua 25 de Abril', localidade: 'Arranhó', local: 'A-do-Baço' }
        ])
        assert.ok(ctx.cache.get('postal:2630-011').arruamentos)
    })

    it('returns 404 for unknown district and municipality', async () => {
        const d = await ctx.app.inject({ method: 'GET', url: '/geo/districts/99' })
        assert.equal(d.statusCode, 404)
        const m = await ctx.app.inject({ method: 'GET', url: '/geo/municipalities/nope' })
        assert.equal(m.statusCode, 404)
    })
})
