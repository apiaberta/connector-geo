import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    normalizeCp7,
    normalizeStreet,
    parseGmlPos,
    streetNorm
} from '../src/postal/normalize.js'

describe('street / CP normalization', () => {
    it('expands CTT/INE abbreviations including titles', () => {
        assert.equal(normalizeStreet('AV MONS SANTOS CARRETO'), 'Avenida Monsenhor Santos Carreto')
        assert.equal(normalizeStreet('R DA BOAVISTA'), 'Rua da Boavista')
        assert.equal(normalizeStreet('R. D. João V'), 'Rua Dom João V')
        assert.equal(streetNorm('Av. Mons. Santos Carreto'), 'avenida monsenhor santos carreto')
    })

    it('normalizes CP7 and rejects short values', () => {
        assert.equal(normalizeCp7('6230292'), '6230-292')
        assert.equal(normalizeCp7('6230-292'), '6230-292')
        assert.equal(normalizeCp7('6230'), null)
    })

    it('parses GML pos as lat,lon for Portugal', () => {
        assert.deepEqual(parseGmlPos('40.13774 -7.50650'), {
            type: 'Point',
            coordinates: [-7.50650, 40.13774]
        })
        assert.deepEqual(parseGmlPos('-7.50650 40.13774'), {
            type: 'Point',
            coordinates: [-7.50650, 40.13774]
        })
    })
})
