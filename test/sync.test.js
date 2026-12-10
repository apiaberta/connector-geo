import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DISTRICT_CATALOG } from '../src/districts.js'
import {
    extractCoords,
    fetchCaopParishes,
    isFresh,
    mapLimit,
    parseParishEntry,
    retryAfterDelayMs,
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
        const azores = parseParishEntry('Cabouco (Lagoa (Açores))', at, ['Lagoa (Açores)', 'Lagoa'])
        assert.equal(azores.name, 'Cabouco')
        assert.equal(azores.municipality, 'Lagoa (Açores)')
        const algarve = parseParishEntry('Parchal (Lagoa)', at, ['Lagoa (Açores)', 'Lagoa'])
        assert.equal(algarve.name, 'Parchal')
        assert.equal(algarve.municipality, 'Lagoa')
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
        const ilhavo = parseParishEntry({
            freguesia: 'Ílhavo (São Salvador)',
            municipio: 'Ílhavo',
            dtmnfr: '010902',
            source: 'dgt-caop2025'
        }, at)
        assert.equal(ilhavo.name, 'Ílhavo (São Salvador)')
        assert.equal(ilhavo.municipality, 'Ílhavo')
        assert.equal(ilhavo.codigoine, '010902')
        const beja = parseParishEntry({
            freguesia: 'União das freguesias de Beja (Salvador e Santa Maria da Feira)',
            municipio: 'Beja',
            dtmnfr: '020505',
            source: 'dgt-caop2025'
        }, at)
        assert.equal(
            beja.name,
            'União das freguesias de Beja (Salvador e Santa Maria da Feira)'
        )
        assert.equal(beja.municipality, 'Beja')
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

    it('keeps Lagoa (Açores) parishes and prunes unlinked rows after a complete geoapi fetch', async () => {
        const Parish = createMemoryModel([
            { name: 'Cabouco (Lagoa (Açores))', municipality: null, district: null },
            { name: 'Ghost Parish', municipality: null, district: null }
        ])
        const Municipality = createMemoryModel([
            { name: 'Lagoa (Açores)', slug: 'lagoa-acores', codigoine: '4201', district: 'Ilha de São Miguel' },
            { name: 'Lagoa', slug: 'lagoa', codigoine: '0806', district: 'Faro' }
        ])
        const r = await syncParishes({
            Parish,
            Municipality,
            now: new Date('2026-12-10T00:00:00Z'),
            parishBatch: 50,
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) return { features: [] }
                if (url.includes('/freguesias')) {
                    return ['Cabouco (Lagoa (Açores))', 'Parchal (Lagoa)']
                }
                throw new Error(`unexpected ${url}`)
            }
        })
        const cabouco = Parish.store.find(p => p.name === 'Cabouco')
        assert.ok(cabouco)
        assert.equal(cabouco.municipality, 'Lagoa (Açores)')
        assert.equal(cabouco.municipality_code, '4201')
        assert.equal(cabouco.district, 'Ilha de São Miguel')
        const parchal = Parish.store.find(p => p.name === 'Parchal')
        assert.ok(parchal)
        assert.equal(parchal.municipality, 'Lagoa')
        assert.equal(parchal.municipality_code, '0806')
        assert.equal(Parish.store.some(p => p.name === 'Ghost Parish'), false)
        assert.equal(r.removedStale, 2)
        assert.equal(Parish.store.length, 2)
        assert.equal(Parish.store.some(p => p.name === 'Cabouco (Lagoa (Açores))' && p.municipality == null), false)
    })

    it('drops leftover labels whose municipality differs only by case or spaces', async () => {
        const leftovers = [
            ['Cabouco', 'Lagoa (açores)'],
            ['Proença-a-Velha', 'Idanha-a-nova'],
            ['Alfândega da Fé', 'Alfândega da fé'],
            ['Tentúgal', 'Montemor-o-velho'],
            ['Lavre', 'Montemor-o-novo'],
            ['Condeixa-a-Velha', 'Condeixa-a-nova'],
            ['Lajes das Flores', 'Lajes das flores'],
            ['Albergaria-a-Velha', 'Albergaria-a-velha'],
            ['Aguda', 'Figueiró dos vinhos'],
            ['Arruda dos Vinhos', 'Arruda dos vinhos'],
            ['Proença-a-Nova', 'Proença-a-nova'],
            ['Oliveira do Castelo', 'Guimarães  ']
        ]
        const canonical = [
            ['Cabouco', 'Lagoa (Açores)'],
            ['Proença-a-Velha', 'Idanha-a-Nova'],
            ['Alfândega da Fé', 'Alfândega da Fé'],
            ['Tentúgal', 'Montemor-o-Velho'],
            ['Lavre', 'Montemor-o-Novo'],
            ['Condeixa-a-Velha', 'Condeixa-a-Nova'],
            ['Lajes das Flores', 'Lajes das Flores'],
            ['Albergaria-a-Velha', 'Albergaria-a-Velha'],
            ['Aguda', 'Figueiró dos Vinhos'],
            ['Arruda dos Vinhos', 'Arruda dos Vinhos'],
            ['Proença-a-Nova', 'Proença-a-Nova'],
            ['Oliveira do Castelo', 'Guimarães']
        ]
        const Parish = createMemoryModel(
            leftovers.map(([name, muni]) => ({ name: `${name} (${muni})`, municipality: null }))
        )
        const Municipality = createMemoryModel(
            [...new Set(canonical.map(([, m]) => m))].map(name => ({ name, slug: name, codigoine: '0000' }))
        )
        const r = await syncParishes({
            Parish,
            Municipality,
            now: new Date('2026-12-10T00:00:00Z'),
            parishBatch: 50,
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) return { features: [] }
                if (url.includes('/freguesias')) {
                    return canonical.map(([name, muni]) => `${name} (${muni})`)
                }
                throw new Error(`unexpected ${url}`)
            }
        })
        assert.equal(r.geoapi, 12)
        assert.equal(Parish.store.length, 12)
        assert.equal(Parish.store.every(p => p.municipality), true)
        assert.equal(Parish.store.some(p => /\(/.test(p.name) && p.municipality == null), false)
        assert.ok(Parish.store.find(p => p.name === 'Cabouco' && p.municipality === 'Lagoa (Açores)'))
        assert.ok(Parish.store.find(p => p.name === 'Oliveira do Castelo' && p.municipality === 'Guimarães'))
    })

    it('keeps DGT parish names with parentheses and does not duplicate geoapi', async () => {
        const Parish = createMemoryModel([
            { name: 'Ílhavo', municipality: 'Ílhavo' },
            { name: 'União das freguesias de Beja', municipality: 'Beja' }
        ])
        const Municipality = createMemoryModel([
            { name: 'Ílhavo', slug: 'ilhavo', codigoine: '0109', district: 'Aveiro' },
            { name: 'Beja', slug: 'beja', codigoine: '0205', district: 'Beja' },
            { name: 'Lagoa (Açores)', slug: 'lagoa-acores', codigoine: '4201', district: 'Ilha de São Miguel' },
            { name: 'Lagoa', slug: 'lagoa', codigoine: '0806', district: 'Faro' }
        ])
        const geoapi = [
            'Ílhavo (São Salvador) (Ílhavo)',
            'União das freguesias de Beja (Salvador e Santa Maria da Feira) (Beja)',
            'Cabouco (Lagoa (Açores))',
            'Parchal (Lagoa)'
        ]
        const r = await syncParishes({
            Parish,
            Municipality,
            now: new Date('2026-12-10T00:00:00Z'),
            parishBatch: 50,
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) {
                    return {
                        numberMatched: 3,
                        features: [
                            {
                                properties: {
                                    dtmnfr: '010902',
                                    freguesia: 'Ílhavo (São Salvador)',
                                    municipio: 'Ílhavo',
                                    distrito_ilha: 'Aveiro'
                                }
                            },
                            {
                                properties: {
                                    dtmnfr: '020505',
                                    freguesia: 'União das freguesias de Beja (Salvador e Santa Maria da Feira)',
                                    municipio: 'Beja',
                                    distrito_ilha: 'Beja'
                                }
                            },
                            {
                                properties: {
                                    dtmnfr: '080609',
                                    freguesia: 'Parchal',
                                    municipio: 'Lagoa',
                                    distrito_ilha: 'Faro'
                                }
                            },
                            {
                                properties: {
                                    dtmnfr: '999999',
                                    freguesia: 'Só na CAOP',
                                    municipio: 'Ílhavo'
                                }
                            }
                        ]
                    }
                }
                if (url.includes('/freguesias')) return geoapi
                throw new Error(`unexpected ${url}`)
            }
        })
        assert.equal(r.geoapi, 4)
        assert.equal(r.caop, 4)
        assert.equal(Parish.store.length, 4)
        const ilhavo = Parish.store.find(p => p.codigoine === '010902')
        assert.equal(ilhavo.name, 'Ílhavo (São Salvador)')
        assert.equal(ilhavo.municipality, 'Ílhavo')
        const beja = Parish.store.find(p => p.codigoine === '020505')
        assert.equal(
            beja.name,
            'União das freguesias de Beja (Salvador e Santa Maria da Feira)'
        )
        assert.equal(beja.municipality, 'Beja')
        const cabouco = Parish.store.find(p => p.name === 'Cabouco')
        assert.equal(cabouco.municipality, 'Lagoa (Açores)')
        assert.equal(Parish.store.filter(p => p.name === 'Ílhavo').length, 0)
        assert.equal(Parish.store.filter(p => p.name === 'União das freguesias de Beja').length, 0)
        assert.equal(Parish.store.some(p => p.name === 'Só na CAOP'), false)
    })

    it('keeps previous INE codes when CAOP is unavailable', async () => {
        const Parish = createMemoryModel([
            {
                name: 'Capote',
                municipality: 'Fundão',
                codigoine: '050403',
                municipality_code: '0504',
                district_code: '05'
            }
        ])
        const Municipality = createMemoryModel([
            { name: 'Fundão', slug: 'fundao', codigoine: '0504', district: 'Castelo Branco' }
        ])
        await syncParishes({
            Parish,
            Municipality,
            now: new Date('2026-12-10T00:00:00Z'),
            parishBatch: 50,
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) {
                    const err = new Error('HTTP 429 for CAOP')
                    err.status = 429
                    err.retryAfter = '0'
                    throw err
                }
                if (url.includes('/freguesias')) return ['Capote (Fundão)']
                throw new Error(`unexpected ${url}`)
            },
            sleepFn: async () => {},
            caopAttempts: 2
        })
        const capote = Parish.store.find(p => p.name === 'Capote')
        assert.equal(capote.codigoine, '050403')
        assert.equal(capote.municipality_code, '0504')
    })

    it('does not prune when geoapi fails', async () => {
        const Parish = createMemoryModel([
            { name: 'Keep Me', municipality: 'Fundão', sync_id: 'old' }
        ])
        await assert.rejects(() => syncParishes({
            Parish,
            Municipality: createMemoryModel([]),
            now: new Date('2026-12-10T00:00:00Z'),
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) return { features: [] }
                throw new Error('HTTP 500 for geoapi')
            }
        }))
        assert.equal(Parish.store.length, 1)
        assert.equal(Parish.store[0].name, 'Keep Me')
    })

    it('does not prune when geoapi returns an empty list', async () => {
        const Parish = createMemoryModel([
            { name: 'Keep Me', municipality: 'Fundão', sync_id: 'old' }
        ])
        const r = await syncParishes({
            Parish,
            Municipality: createMemoryModel([]),
            now: new Date('2026-12-10T00:00:00Z'),
            fetchJSON: async (url) => {
                if (url.includes('/collections/freguesias/items')) return { features: [] }
                if (url.includes('/freguesias')) return []
                throw new Error(`unexpected ${url}`)
            }
        })
        assert.equal(r.geoapiComplete, false)
        assert.equal(Parish.store.length, 1)
        assert.equal(Parish.store[0].name, 'Keep Me')
    })
})

describe('parish sync idempotency', () => {
    const geoapi = [
        'Arcozelo (Barcelos)',
        'Arcozelo (Vila Nova de Gaia)',
        'Cabouco (Lagoa (Açores))',
        'Parchal (Lagoa)',
        'Ílhavo (São Salvador) (Ílhavo)',
        'União das freguesias de Beja (Salvador e Santa Maria da Feira) (Beja)',
        'Capote (Fundão)'
    ]
    const municipalities = [
        { name: 'Barcelos', slug: 'barcelos', codigoine: '0303', district: 'Braga' },
        { name: 'Vila Nova de Gaia', slug: 'vila-nova-de-gaia', codigoine: '1317', district: 'Porto' },
        { name: 'Lagoa (Açores)', slug: 'lagoa-acores', codigoine: '4201', district: 'Ilha de São Miguel' },
        { name: 'Lagoa', slug: 'lagoa', codigoine: '0806', district: 'Faro' },
        { name: 'Ílhavo', slug: 'ilhavo', codigoine: '0109', district: 'Aveiro' },
        { name: 'Beja', slug: 'beja', codigoine: '0205', district: 'Beja' },
        { name: 'Fundão', slug: 'fundao', codigoine: '0504', district: 'Castelo Branco' }
    ]
    const caop = [
        { dtmnfr: '030306', freguesia: 'Arcozelo', municipio: 'Barcelos' },
        { dtmnfr: '131702', freguesia: 'Arcozelo', municipio: 'Vila Nova de Gaia' },
        { dtmnfr: '080609', freguesia: 'Parchal', municipio: 'Lagoa' },
        { dtmnfr: '010902', freguesia: 'Ílhavo (São Salvador)', municipio: 'Ílhavo' },
        { dtmnfr: '020505', freguesia: 'União das freguesias de Beja (Salvador e Santa Maria da Feira)', municipio: 'Beja' },
        { dtmnfr: '050403', freguesia: 'Capote', municipio: 'Fundão' },
        { dtmnfr: '999999', freguesia: 'Só na CAOP', municipio: 'Ílhavo' }
    ]
    const ine = {
        'Arcozelo\0Barcelos': '030306',
        'Arcozelo\0Vila Nova de Gaia': '131702',
        'Parchal\0Lagoa': '080609',
        'Ílhavo (São Salvador)\0Ílhavo': '010902',
        'União das freguesias de Beja (Salvador e Santa Maria da Feira)\0Beja': '020505',
        'Capote\0Fundão': '050403'
    }

    function parishFetch(dgt) {
        return async (url) => {
            if (url.includes('/collections/freguesias/items')) {
                if (!dgt) {
                    const err = new Error('HTTP 429 for CAOP')
                    err.status = 429
                    err.retryAfter = '0'
                    throw err
                }
                return {
                    numberMatched: caop.length,
                    features: caop.map(properties => ({ properties })),
                    links: []
                }
            }
            if (url.includes('/freguesias')) return geoapi
            throw new Error(`unexpected ${url}`)
        }
    }

    async function runOnce(Parish, dgt, now = new Date('2026-12-10T00:00:00Z')) {
        return syncParishes({
            Parish,
            Municipality: createMemoryModel(municipalities),
            now,
            parishBatch: 50,
            fetchJSON: parishFetch(dgt),
            sleepFn: async () => {},
            caopAttempts: dgt ? 2 : 1
        })
    }

    function assertSnapshot(store, { expectIne }) {
        assert.equal(store.length, geoapi.length, 'total must equal the geoapi source')
        const pairs = store.map(p => `${p.name}\0${p.municipality}`)
        assert.equal(new Set(pairs).size, store.length, '0 name+municipality duplicates')
        const keys = store.map(p => p.parish_key).filter(Boolean)
        assert.equal(keys.length, store.length)
        assert.equal(new Set(keys).size, keys.length, '0 parish_key duplicates')
        for (const label of geoapi) {
            const parsed = parseParishEntry(label, new Date(), municipalities.map(m => m.name))
            const row = store.find(p => p.name === parsed.name && p.municipality === parsed.municipality)
            assert.ok(row, `missing ${parsed.name} (${parsed.municipality})`)
        }
        assert.equal(store.filter(p => p.name === 'Arcozelo' && p.municipality === 'Barcelos').length, 1)
        assert.equal(store.filter(p => p.name === 'Arcozelo' && p.municipality === 'Vila Nova de Gaia').length, 1)
        assert.equal(store.filter(p => p.name === 'Só na CAOP').length, 0)
        const cabouco = store.find(p => p.name === 'Cabouco')
        assert.equal(cabouco.municipality, 'Lagoa (Açores)')
        if (expectIne) {
            for (const [pair, code] of Object.entries(ine)) {
                const [name, muni] = pair.split('\0')
                const row = store.find(p => p.name === name && p.municipality === muni)
                assert.equal(row.codigoine, code, pair)
            }
        }
    }

    it('DGT then DGT keeps homonyms and INE codes', async () => {
        const Parish = createMemoryModel([])
        await runOnce(Parish, true)
        assertSnapshot(Parish.store, { expectIne: true })
        await runOnce(Parish, true, new Date('2026-12-11T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: true })
    })

    it('DGT then no DGT keeps the same rows and previous INE codes', async () => {
        const Parish = createMemoryModel([])
        await runOnce(Parish, true)
        assertSnapshot(Parish.store, { expectIne: true })
        await runOnce(Parish, false, new Date('2026-12-11T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: true })
    })

    it('no DGT then DGT does not duplicate when INE codes arrive', async () => {
        const Parish = createMemoryModel([])
        await runOnce(Parish, false)
        assertSnapshot(Parish.store, { expectIne: false })
        assert.equal(Parish.store.every(p => !p.codigoine), true)
        await runOnce(Parish, true, new Date('2026-12-11T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: true })
    })

    it('no DGT then no DGT stays equal to the source', async () => {
        const Parish = createMemoryModel([])
        await runOnce(Parish, false)
        assertSnapshot(Parish.store, { expectIne: false })
        await runOnce(Parish, false, new Date('2026-12-11T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: false })
    })

    it('DGT / no DGT / DGT alternating stays idempotent', async () => {
        const Parish = createMemoryModel([])
        await runOnce(Parish, true)
        assertSnapshot(Parish.store, { expectIne: true })
        await runOnce(Parish, false, new Date('2026-12-11T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: true })
        await runOnce(Parish, true, new Date('2026-12-12T00:00:00Z'))
        assertSnapshot(Parish.store, { expectIne: true })
    })
})

describe('fetchCaopParishes', () => {
    it('pages at 100 until numberMatched even if the API ignores a larger limit', async () => {
        const urls = []
        const fetchJSON = async (url) => {
            urls.push(url)
            const parsed = new URL(url, 'https://ogcapi.dgterritorio.gov.pt')
            const offset = Number(parsed.searchParams.get('offset') || 0)
            assert.equal(parsed.searchParams.get('limit'), '100')
            assert.equal(parsed.searchParams.get('skipGeometry'), 'true')
            if (offset === 0) {
                return {
                    numberMatched: 250,
                    numberReturned: 100,
                    features: Array.from({ length: 100 }, (_, i) => ({
                        properties: { dtmnfr: `0504${String(i).padStart(2, '0')}`, freguesia: `P${i}`, municipio: 'Fundão' }
                    })),
                    links: [{ rel: 'next', href: 'https://ogcapi.dgterritorio.gov.pt/collections/freguesias/items?f=json&offset=100&limit=500&skipGeometry=true' }]
                }
            }
            if (offset === 100) {
                return {
                    numberMatched: 250,
                    numberReturned: 100,
                    features: Array.from({ length: 100 }, (_, i) => ({
                        properties: { dtmnfr: `0505${String(i).padStart(2, '0')}`, freguesia: `Q${i}`, municipio: 'Fundão' }
                    })),
                    links: [{ rel: 'next', href: 'https://ogcapi.dgterritorio.gov.pt/collections/freguesias/items?f=json&offset=200&limit=500&skipGeometry=true' }]
                }
            }
            return {
                numberMatched: 250,
                numberReturned: 50,
                features: Array.from({ length: 50 }, (_, i) => ({
                    properties: { dtmnfr: `0506${String(i).padStart(2, '0')}`, freguesia: `R${i}`, municipio: 'Fundão' }
                })),
                links: []
            }
        }
        const docs = await fetchCaopParishes(fetchJSON, { pageSize: 500, now: new Date('2026-12-10T00:00:00Z') })
        assert.equal(docs.length, 250)
        assert.equal(urls.length, 3)
        assert.equal(docs[0].source, 'dgt-caop2025')
    })

    it('retries HTTP 429 and honours Retry-After', async () => {
        const waits = []
        let hits = 0
        const fetchJSON = async () => {
            hits++
            if (hits < 3) {
                const err = new Error('HTTP 429 for CAOP')
                err.status = 429
                err.retryAfter = '0'
                throw err
            }
            return {
                numberMatched: 1,
                features: [{ properties: { dtmnfr: '050411', freguesia: 'Capote', municipio: 'Fundão' } }],
                links: []
            }
        }
        const docs = await fetchCaopParishes(fetchJSON, {
            now: new Date('2026-12-10T00:00:00Z'),
            sleepFn: async (ms) => { waits.push(ms) }
        })
        assert.equal(hits, 3)
        assert.equal(docs.length, 1)
        assert.deepEqual(waits, [0, 0])
        assert.equal(retryAfterDelayMs({ retryAfter: '2' }, 0), 2000)
    })
})

describe('shouldSyncOnStartup', () => {
    it('runs when the collection is empty', async () => {
        const District = createMemoryModel([])
        assert.equal(await shouldSyncOnStartup({
            District,
            Municipality: createMemoryModel([]),
            Parish: createMemoryModel([]),
            now: new Date()
        }), true)
    })

    it('skips when last sync is within the max age', async () => {
        const now = new Date('2026-11-12T21:35:00Z')
        const District = createMemoryModel([
            { codigoine: '11', name: 'Lisboa', synced_at: new Date('2026-11-12T12:00:00Z') }
        ])
        assert.equal(await shouldSyncOnStartup({
            District,
            Municipality: createMemoryModel([]),
            Parish: createMemoryModel([]),
            now,
            startupMaxAgeHours: 24
        }), false)
    })

    it('runs when the newest collection sync is older than 24h', async () => {
        const now = new Date('2026-12-10T12:00:00Z')
        const District = createMemoryModel([
            { codigoine: '11', name: 'Lisboa', synced_at: new Date('2026-12-05T04:45:00Z') }
        ])
        const Municipality = createMemoryModel([
            { slug: 'lisboa', synced_at: new Date('2026-12-05T04:45:00Z') }
        ])
        const Parish = createMemoryModel([
            { name: 'Marvila', synced_at: new Date('2026-12-05T04:45:00Z') }
        ])
        assert.equal(await shouldSyncOnStartup({
            District,
            Municipality,
            Parish,
            now,
            startupMaxAgeHours: 24
        }), true)
    })
})

describe('cache after helpers', () => {
    it('exports a singleton cache that can be cleared', () => {
        cache.set('k', { v: 1 }, 60_000)
        cache.clear()
        assert.equal(cache.get('k'), null)
    })
})
