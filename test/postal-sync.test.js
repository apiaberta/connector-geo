import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMemoryModel } from './helpers.js'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import {
    ingestBnmGml,
    ingestOsmXml,
    isBnmSourceUnavailable,
    runPostalSync,
    shouldSyncPostalOnStartup,
    syncBnm,
    syncOsm,
    withRetries
} from '../src/postal/sync.js'
import { osmFormatFromUrl } from '../src/postal/parse-osm-pbf.js'
import { downloadWithResume } from '../src/postal/download.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

function models() {
    return {
        AddressModel: createMemoryModel([]),
        OsmAddressModel: createMemoryModel([]),
        StreetModel: createMemoryModel([]),
        LocalityModel: createMemoryModel([]),
        SyncStateModel: createMemoryModel([])
    }
}

describe('postal ingest', () => {
    it('upserts BNM fixture addresses and street rollups without network', async () => {
        const m = models()
        const xml = readFileSync(join(FIXTURES, 'bnm-fundao.gml'), 'utf8')
        const r = await ingestBnmGml(xml, m)
        assert.equal(r.addressCount, 2)
        assert.equal(r.withPostcode, 2)
        assert.equal(m.AddressModel.store.length, 2)
        assert.equal(m.AddressModel.store[0].source, 'ine-bnm')
        const street = m.StreetModel.store.find(s => s.name.includes('Avenida Monsenhor'))
        assert.ok(street)
        assert.equal(street.address_count, 1)
        await ingestBnmGml(xml, m)
        const again = m.StreetModel.store.find(s => s.name.includes('Avenida Monsenhor'))
        assert.equal(again.address_count, 1)
        assert.equal(m.StreetModel.findOneAndUpdate, undefined)
    })

    it('upserts OSM fixture into the OSM collection only', async () => {
        const m = models()
        const xml = readFileSync(join(FIXTURES, 'osm-pt.xml'), 'utf8')
        const r = await ingestOsmXml(xml, m)
        assert.equal(r.addressCount, 3)
        assert.equal(m.OsmAddressModel.store.length, 3)
        assert.equal(m.AddressModel.store.length, 0)
        assert.ok(m.OsmAddressModel.store.every(d => d.source === 'osm'))
    })

    it('syncBnm uses mocked ATOM + GML and never hits production hosts for real', async () => {
        const m = models()
        const atom = readFileSync(join(FIXTURES, 'bnm-atom.xml'), 'utf8')
        const gml = readFileSync(join(FIXTURES, 'bnm-fundao.gml'), 'utf8')
        const urls = []
        const fetchImpl = async (url) => {
            urls.push(url)
            if (String(url).includes('downloadservice') || String(url).includes('Atom.xml')) {
                return { ok: true, async text() { return atom } }
            }
            if (String(url).includes('Addresses_0504')) {
                return { ok: true, async text() { return gml } }
            }
            throw new Error(`unexpected fetch ${url}`)
        }
        const r = await syncBnm({
            ...m,
            fetchImpl,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z')
        })
        assert.equal(r.addressCount, 2)
        assert.equal(m.AddressModel.store.length, 2)
        assert.ok(urls.every(u => /inspire\.ine\.pt/.test(u)))
        assert.equal(m.SyncStateModel.store[0].bnm_has_postcode_field, true)
    })

    it('syncOsm uses mocked XML body', async () => {
        const m = models()
        const xml = readFileSync(join(FIXTURES, 'osm-pt.xml'), 'utf8')
        const fetchImpl = async () => ({
            ok: true,
            headers: { get: () => 'application/xml' },
            async text() { return xml }
        })
        const r = await syncOsm({
            ...m,
            fetchImpl,
            osmUrl: 'https://download.geofabrik.de/europe/portugal/portugal-latest.osm.pbf',
            source: xml
        })
        assert.equal(r.addressCount, 3)
    })

    it('detects the current Geofabrik PBF URL', () => {
        assert.equal(osmFormatFromUrl('https://download.geofabrik.de/europe/portugal/portugal-latest.osm.pbf'), 'pbf')
        assert.equal(osmFormatFromUrl('https://download.geofabrik.de/europe/portugal-latest.osm.bz2'), 'bz2')
    })

    it('retries BNM ATOM HTTP 500 then succeeds without blocking', async () => {
        const m = models()
        const atom = readFileSync(join(FIXTURES, 'bnm-atom.xml'), 'utf8')
        const gml = readFileSync(join(FIXTURES, 'bnm-fundao.gml'), 'utf8')
        let atomHits = 0
        const fetchImpl = async (url) => {
            if (String(url).includes('downloadservice') || String(url).includes('Atom.xml')) {
                atomHits++
                if (atomHits < 3) {
                    return { ok: false, status: 500 }
                }
                return { ok: true, async text() { return atom } }
            }
            if (String(url).includes('Addresses_0504')) {
                return { ok: true, async text() { return gml } }
            }
            throw new Error(`unexpected fetch ${url}`)
        }
        const r = await syncBnm({
            ...m,
            fetchImpl,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z'),
            retryDelayMs: 0
        })
        assert.ok(atomHits >= 3)
        assert.equal(r.addressCount, 2)
    })

    it('withRetries gives up on persistent 500', async () => {
        let n = 0
        await assert.rejects(() => withRetries(async () => {
            n++
            throw new Error('HTTP 500 for atom')
        }, { attempts: 3, delayMs: 0 }), /HTTP 500/)
        assert.equal(n, 3)
    })

    it('drops orphan streets from a previous generation', async () => {
        const m = models()
        m.StreetModel.store.push({
            key: 'old-street|0504||ine-bnm',
            name: 'Rua Velha',
            source: 'ine-bnm',
            generation: 'old',
            address_count: 99
        })
        const xml = readFileSync(join(FIXTURES, 'bnm-fundao.gml'), 'utf8')
        const atom = readFileSync(join(FIXTURES, 'bnm-atom.xml'), 'utf8')
        const fetchImpl = async (url) => {
            if (String(url).includes('downloadservice') || String(url).includes('Atom.xml')) {
                return { ok: true, async text() { return atom } }
            }
            return { ok: true, async text() { return xml } }
        }
        await syncBnm({
            ...m,
            fetchImpl,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z'),
            retryDelayMs: 0
        })
        assert.equal(m.StreetModel.store.some(s => s.name === 'Rua Velha'), false)
    })

    it('resumes an OSM download after idle abort using Range', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'osm-dl-'))
        const dest = join(dir, 'portugal.pbf')
        let hits = 0
        const fetchImpl = async (_url, opts = {}) => {
            hits++
            if (hits === 1) {
                return {
                    ok: true,
                    status: 200,
                    body: (async function* () {
                        yield Buffer.from('hello')
                        throw new Error('idle timeout')
                    })()
                }
            }
            assert.match(String(opts.headers?.Range || ''), /bytes=5-/)
            return {
                ok: true,
                status: 206,
                body: (async function* () {
                    yield Buffer.from(' world')
                })()
            }
        }
        const r = await downloadWithResume('https://download.geofabrik.de/europe/portugal/portugal-latest.osm.pbf', dest, {
            fetchImpl,
            inactivityMs: 0,
            sleepFn: async () => {}
        })
        assert.equal(hits, 2)
        assert.equal(await readFile(r.path, 'utf8'), 'hello world')
    })

    it('skips INE when ATOM is an HTML maintenance page and keeps previous BNM data', async () => {
        const m = models()
        m.AddressModel.store.push({
            id: 'PTCONT.0504.old',
            street: 'Rua Velha',
            source: 'ine-bnm',
            generation: 'old'
        })
        const html = '<!doctype html><html><body>Site em manutenção</body></html>'
        const fetchImpl = async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'text/html; charset=utf-8' },
            async text() { return html }
        })
        const r = await syncBnm({
            ...m,
            fetchImpl,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z'),
            retryDelayMs: 0
        })
        assert.equal(r.skipped, true)
        assert.equal(r.reason, 'source unavailable')
        assert.equal(m.AddressModel.store.length, 1)
        assert.equal(m.AddressModel.store[0].id, 'PTCONT.0504.old')
        assert.equal(m.SyncStateModel.store[0].bnm_error, 'source unavailable')
        assert.equal(isBnmSourceUnavailable({ code: 'INE_BNM_UNAVAILABLE' }), true)
    })

    it('skips INE on persistent HTTP 500 empty ATOM without deleting previous data', async () => {
        const m = models()
        m.AddressModel.store.push({
            id: 'keep-me',
            source: 'ine-bnm',
            generation: 'old'
        })
        const fetchImpl = async () => ({
            ok: false,
            status: 500,
            headers: { get: () => '' },
            async text() { return '' }
        })
        const r = await syncBnm({
            ...m,
            fetchImpl,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z'),
            retryDelayMs: 0
        })
        assert.equal(r.skipped, true)
        assert.equal(m.AddressModel.store.some(d => d.id === 'keep-me'), true)
        assert.equal(m.SyncStateModel.store[0].bnm_error, 'source unavailable')
    })

    it('continues OSM ingest when INE BNM is unavailable', async () => {
        const m = models()
        m.AddressModel.store.push({
            id: 'keep-bnm',
            source: 'ine-bnm',
            generation: 'old'
        })
        const osmXml = readFileSync(join(FIXTURES, 'osm-pt.xml'), 'utf8')
        const fetchImpl = async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'text/html' },
            async text() { return '<!doctype html>Site em manutenção' }
        })
        const out = await runPostalSync({
            ...m,
            fetchImpl,
            source: osmXml,
            atomUrl: 'http://inspire.ine.pt/AD/atom/downloadservice.xml',
            now: new Date('2026-12-10T00:00:00Z'),
            retryDelayMs: 0
        })
        assert.equal(out.bnm.skipped, true)
        assert.equal(out.osm.addressCount, 3)
        assert.equal(m.AddressModel.store.some(d => d.id === 'keep-bnm'), true)
        assert.equal(m.OsmAddressModel.store.length, 3)
    })

    it('does not run postal startup ingest unless POSTAL_INGEST_ENABLED', async () => {
        assert.equal(await shouldSyncPostalOnStartup({
            AddressModel: createMemoryModel([]),
            OsmAddressModel: createMemoryModel([]),
            ingestEnabled: false
        }), false)
        assert.equal(await shouldSyncPostalOnStartup({
            AddressModel: createMemoryModel([]),
            OsmAddressModel: createMemoryModel([]),
            ingestEnabled: true
        }), true)
        assert.equal(await shouldSyncPostalOnStartup({
            AddressModel: createMemoryModel([{ id: 'x' }]),
            OsmAddressModel: createMemoryModel([]),
            ingestEnabled: true
        }), false)
    })
})
