import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isXmlPayload, parseAtomFeed } from '../src/postal/parse-atom.js'
import { parseBnmGml } from '../src/postal/parse-bnm.js'
import { parseOsmXml } from '../src/postal/parse-osm.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

describe('BNM GML parser', () => {
    it('streams INSPIRE addresses, expands streets and keeps CP7 + DICOFRE', async () => {
        const xml = readFileSync(join(FIXTURES, 'bnm-fundao.gml'), 'utf8')
        const rows = []
        const r = await parseBnmGml(xml, { onAddress: (d) => rows.push(d) })
        assert.equal(r.addressCount, 2)
        assert.equal(r.withPostcode, 2)
        const av = rows.find(d => d.id === 'PTCONT.0504.0001')
        assert.equal(av.street, 'Avenida Monsenhor Santos Carreto')
        assert.equal(av.house_number, '12')
        assert.equal(av.postal_code, '6230-292')
        assert.equal(av.cp4, '6230')
        assert.equal(av.parish_code, '050411')
        assert.equal(av.municipality_code, '0504')
        assert.equal(av.location.coordinates[0], -7.50650)
        assert.equal(av.source, 'ine-bnm')
        const rua = rows.find(d => d.id === 'PTCONT.0504.0002')
        assert.equal(rua.street, 'Rua da Boavista')
    })
})

describe('OSM XML parser', () => {
    it('emits node addresses and way centroids without buffering the file', async () => {
        const xml = readFileSync(join(FIXTURES, 'osm-pt.xml'), 'utf8')
        const rows = []
        const r = await parseOsmXml(xml, { onAddress: (d) => rows.push(d) })
        assert.equal(r.addressCount, 3)
        assert.equal(r.withPostcode, 2)
        const azores = rows.find(d => d.id === 'osm.node.2')
        assert.equal(azores.municipality_name, 'Ponta Delgada')
        assert.equal(azores.postal_code, null)
        const way = rows.find(d => d.osm_type === 'way')
        assert.equal(way.street, 'Rua Dom João V')
        assert.equal(way.postal_code, '6230-292')
        assert.ok(way.location.coordinates[1] > 40)
    })
})

describe('BNM ATOM parser', () => {
    it('collects nested feeds and preferred EPSG4258 downloads', async () => {
        const xml = readFileSync(join(FIXTURES, 'bnm-atom.xml'), 'utf8')
        const r = await parseAtomFeed(xml)
        assert.deepEqual(r.feeds, ['https://inspire.ine.pt/AD/atom/CDG_AD_BNM_pc_Norte_Atom.xml'])
        assert.equal(r.downloads.length, 1)
        assert.match(r.downloads[0].href, /EPSG4258/)
    })

    it('rejects HTML maintenance pages and empty bodies before SAX parsing', () => {
        const html = '<!doctype html><html><head><title>Site em manutenção</title></head></html>'
        assert.equal(isXmlPayload(html, 'text/html'), false)
        assert.equal(isXmlPayload(html, 'application/xml'), false)
        assert.equal(isXmlPayload('', 'application/atom+xml'), false)
        const atom = readFileSync(join(FIXTURES, 'bnm-atom.xml'), 'utf8')
        assert.equal(isXmlPayload(atom, 'application/atom+xml'), true)
        assert.equal(isXmlPayload(atom, ''), true)
        assert.equal(isXmlPayload(atom, 'text/xml; charset=utf-8'), true)
    })
})
