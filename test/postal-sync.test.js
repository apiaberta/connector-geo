import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMemoryModel } from './helpers.js'
import {
    ingestBnmGml,
    ingestOsmXml,
    shouldSyncPostalOnStartup,
    syncBnm,
    syncOsm
} from '../src/postal/sync.js'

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
        assert.ok(m.StreetModel.store.find(s => s.name.includes('Avenida Monsenhor')))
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
            osmUrl: 'https://download.geofabrik.de/europe/portugal-latest.osm.bz2',
            source: xml
        })
        assert.equal(r.addressCount, 3)
    })

    it('runs postal startup ingest only when both collections are empty', async () => {
        assert.equal(await shouldSyncPostalOnStartup({
            AddressModel: createMemoryModel([]),
            OsmAddressModel: createMemoryModel([])
        }), true)
        assert.equal(await shouldSyncPostalOnStartup({
            AddressModel: createMemoryModel([{ id: 'x' }]),
            OsmAddressModel: createMemoryModel([])
        }), false)
    })
})
