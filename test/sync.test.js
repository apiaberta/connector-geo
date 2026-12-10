import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DISTRICT_CATALOG } from '../src/districts.js'
import {
    extractCoords,
    isFresh,
    mapLimit,
    parseParishEntry,
    shouldSyncOnStartup,
    syncDistricts,
    syncMunicipalities,
    syncParishes,
    toSlug
} from '../src/sync.js'
import { createMemoryModel, hugeGeoJSON } from './helpers.js'
import { cache } from '../src/cache.js'

describe('sync helpers', () => {
    it('toSlug strips diacritics', () => {
        assert.equal(toSlug('Évora'), 'evora')
        assert.equal(toSlug('Viana do Castelo'), 'viana-do-castelo')
    })

    it('extractCoords prefers centroide', () => {
        assert.deepEqual(extractCoords({
            properties: { centros: { centroide: [-9.15, 38.72], centro: [0, 0] } }
        }), { lng: -9.15, lat: 38.72 })
        assert.deepEqual(extractCoords(null), { lat: null, lng: null })
    })

    it('parseParishEntry takes municipality from the last parenthetical group', () => {
        const at = new Date('2026-11-12T00:00:00Z')
        assert.deepEqual(parseParishEntry('Marvila (Lisboa)', at), {
            name: 'Marvila',
            municipality: 'Lisboa',
            district: null,
            synced_at: at,
            source: 'geoapi.pt'
        })
        const union = parseParishEntry(
            'União das freguesias de Abrantes (São Vicente e São João) e Alferrarede (Abrantes)',
            at
        )
        assert.equal(union.name, 'União das freguesias de Abrantes (São Vicente e São João) e Alferrarede')
        assert.equal(union.municipality, 'Abrantes')
        const obj = parseParishEntry({
            Freguesia: 'Sé',
            Municipio: 'Faro',
            Distrito: 'Faro',
            Dicofre: '080709'
        }, at)
        assert.equal(obj.municipality, 'Faro')
        assert.equal(obj.codigoine, '080709')
        assert.equal(obj.municipality_code, '0807')
        assert.equal(obj.district_code, '08')
    })

    it('isFresh compares against the refresh cutoff', () => {
        const cutoff = new Date('2026-11-05T00:00:00Z')
        assert.equal(isFresh(new Date('2026-11-10T00:00:00Z'), cutoff), true)
        assert.equal(isFresh(new Date('2026-11-01T00:00:00Z'), cutoff), false)
        assert.equal(isFresh(null, cutoff), false)
    })

    it('mapLimit caps concurrency', async () => {
        let current = 0
        let peak = 0
        const items = [1, 2, 3, 4, 5]
        const results = await mapLimit(items, 2, async (n) => {
            current++
            peak = Math.max(peak, current)
            await new Promise(r => setTimeout(r, 5))
            current--
            return n * 2
        })
        assert.equal(peak, 2)
        assert.deepEqual(results.map(r => r.value), [2, 4, 6, 8, 10])
    })
})

describe('district catalog', () => {
    it('covers the 29 CAOP districts/islands geoapi.pt returns', () => {
        assert.equal(DISTRICT_CATALOG.length, 29)
        assert.ok(DISTRICT_CATALOG.find(d => d.name === 'Lisboa' && d.codigoine === '11'))
        assert.ok(DISTRICT_CATALOG.find(d => d.name === 'Ilha de São Miguel'))
    })
})

describe('syncDistricts', () => {
    it('never hits GET /distritos and skips fresh rows', async () => {
        const now = new Date('2026-11-12T04:45:00Z')
        const District = createMemoryModel([
            { codigoine: '11', name: 'Lisboa', synced_at: new Date('2026-11-11T00:00:00Z'), geojson: { keep: true } }
        ])
        const Municipality = createMemoryModel([])
        const urls = []
        const fetchJSON = async (url) => {
            urls.push(url)
            if (url.includes('/distritos')) throw new Error(`unexpected bulk URL ${url}`)
            return {
                codigoine: '08',
                distrito: 'Faro',
                geojson: hugeGeoJSON(1000)
            }
        }

        const r = await syncDistricts({
            District,
            Municipality,
            fetchJSON,
            now,
            refreshDays: 7,
            full: false
        })

        assert.equal(r.skipped >= 1, true)
        assert.equal(urls.some(u => /\/distritos(\/municipios)?(\?|$)/.test(u)), false)
        assert.ok(urls.every(u => /\/distrito\//.test(u)))
        assert.equal(District.store.find(d => d.codigoine === '11').geojson.keep, true)
        const faro = District.store.find(d => d.name === 'Faro')
        assert.ok(faro)
        assert.ok(faro.geojson)
    })

    it('refetches when full: true', async () => {
        const now = new Date('2026-11-12T04:45:00Z')
        const District = createMemoryModel([
            { codigoine: '11', name: 'Lisboa', synced_at: now, geojson: { old: true } }
        ])
        const Municipality = createMemoryModel([])
        const fetchJSON = async (url) => {
            if (!url.includes('Lisboa')) {
                return { codigoine: '99', distrito: 'SkipMe' }
            }
            return { codigoine: '11', distrito: 'Lisboa', geojson: { new: true } }
        }
        await syncDistricts({
            District,
            Municipality,
            fetchJSON,
            now,
            full: true,
            refreshDays: 7
        })
        assert.deepEqual(District.store.find(d => d.codigoine === '11').geojson, { new: true })
    })
})

describe('syncMunicipalities', () => {
    it('skips fresh municipalities and does not keep the name list as GeoJSON', async () => {
        const now = new Date('2026-11-12T04:45:00Z')
        const Municipality = createMemoryModel([
            { slug: 'lisboa', name: 'Lisboa', synced_at: new Date('2026-11-10T00:00:00Z') }
        ])
        const fetched = []
        const fetchJSON = async (url) => {
            fetched.push(url)
            if (url.endsWith('/municipios?json=1')) return ['Lisboa', 'Faro']
            if (url.includes('/municipio/Faro')) {
                return {
                    codigoine: 8,
                    municipio: 'Faro',
                    distrito: 'Faro',
                    geojson: hugeGeoJSON(500)
                }
            }
            throw new Error(`should skip Lisboa, got ${url}`)
        }
        const r = await syncMunicipalities({
            Municipality,
            fetchJSON,
            now,
            refreshDays: 7,
            concurrency: 1
        })
        assert.equal(r.skipped, 1)
        assert.equal(r.upserted, 1)
        assert.equal(Municipality.store.find(d => d.slug === 'faro').district, 'Faro')
        assert.equal(Municipality.projections.some(p => p && 'slug' in p && !('geojson' in p && p.geojson === 1)), true)
    })
})

describe('syncParishes', () => {
    it('bulk-upserts in batches without findOneAndUpdate', async () => {
        const Parish = createMemoryModel([])
        let writes = 0
        const orig = Parish.bulkWrite.bind(Parish)
        Parish.bulkWrite = async (ops, opts) => {
            writes++
            assert.equal(opts.ordered, false)
            return orig(ops, opts)
        }
        const r = await syncParishes({
            Parish,
            Municipality: createMemoryModel([]),
            now: new Date('2026-11-12T00:00:00Z'),
            parishBatch: 2,
            fetchJSON: async () => ['A (X)', 'B (Y)', 'C (Z)']
        })
        assert.equal(r.upserted, 3)
        assert.equal(writes, 2)
        assert.equal(Parish.store.length, 3)
        assert.equal(Parish.store[0].municipality, 'X')
        assert.equal(Parish.findOneAndUpdate, undefined)
    })

    it('links district and DICOFRE codes from municipalities and CAOP 2025', async () => {
        const Parish = createMemoryModel([
            { name: 'Capote (Fundão)', municipality: null, district: null }
        ])
        const Municipality = createMemoryModel([
            { name: 'Fundão', slug: 'fundao', codigoine: '0504', district: 'Castelo Branco' }
        ])
        const urls = []
        const fetchJSON = async (url) => {
            urls.push(url)
            if (url.includes('/collections/freguesias/items')) {
                assert.match(url, /skipGeometry=true/)
                assert.doesNotMatch(url, /geoapi\.pt/)
                return {
                    features: [{
                        properties: {
                            dtmnfr: '050411',
                            freguesia: 'Fundão, Valverde, Donas, Aldeia de Joanes e Aldeia Nova do Cabo',
                            municipio: 'Fundão',
                            distrito_ilha: 'Castelo Branco',
                            area_ha: 100
                        }
                    }]
                }
            }
            if (url.includes('/freguesias')) {
                return [
                    'Capote (Fundão)',
                    'Fundão, Valverde, Donas, Aldeia de Joanes e Aldeia Nova do Cabo (Fundão)'
                ]
            }
            throw new Error(`unexpected ${url}`)
        }

        const r = await syncParishes({
            Parish,
            Municipality,
            fetchJSON,
            now: new Date('2026-12-10T00:00:00Z'),
            parishBatch: 50
        })

        assert.equal(r.caop, 1)
        assert.equal(r.removedLegacy, 1)
        const fundo = Parish.store.find(p => p.codigoine === '050411')
        assert.ok(fundo)
        assert.equal(fundo.municipality, 'Fundão')
        assert.equal(fundo.district, 'Castelo Branco')
        assert.equal(fundo.municipality_code, '0504')
        assert.equal(fundo.district_code, '05')
        assert.equal(fundo.source, 'dgt-caop2025')
        const capote = Parish.store.find(p => p.name === 'Capote')
        assert.ok(capote)
        assert.equal(capote.municipality, 'Fundão')
        assert.equal(capote.district, 'Castelo Branco')
        assert.equal(capote.municipality_code, '0504')
        assert.equal(Parish.store.some(p => p.municipality == null), false)
        assert.ok(urls.every(u => !/geometry(?!.*skip)/i.test(u) || /skipGeometry=true/.test(u)))
    })
})

describe('shouldSyncOnStartup', () => {
    it('runs when the collection is empty', async () => {
        const District = createMemoryModel([])
        assert.equal(await shouldSyncOnStartup({ District, now: new Date() }), true)
    })

    it('skips when last sync is within the max age', async () => {
        const now = new Date('2026-11-12T21:35:00Z')
        const District = createMemoryModel([
            { codigoine: '11', name: 'Lisboa', synced_at: new Date('2026-11-12T12:00:00Z') }
        ])
        assert.equal(await shouldSyncOnStartup({
            District,
            now,
            startupMaxAgeHours: 24
        }), false)
    })
})

describe('cache after helpers', () => {
    it('exports a singleton cache that can be cleared', () => {
        cache.set('k', { v: 1 }, 60_000)
        cache.clear()
        assert.equal(cache.get('k'), null)
    })
})
