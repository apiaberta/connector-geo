import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    codesFromDicofre,
    districtCode,
    foldName,
    municipalityCode,
    parishMunicipalityFilter,
    splitParishLabel
} from '../src/dicofre.js'

describe('dicofre', () => {
    it('pads and splits parish / municipality / district codes', () => {
        assert.deepEqual(codesFromDicofre('50411'), {
            codigoine: '050411',
            municipality_code: '0504',
            district_code: '05'
        })
        assert.equal(municipalityCode(504), '0504')
        assert.equal(districtCode('5'), '05')
    })

    it('splits geoapi parish labels on the last parentheses', () => {
        assert.deepEqual(splitParishLabel('Capote (Fundão)'), {
            name: 'Capote',
            municipality: 'Fundão'
        })
        assert.equal(
            splitParishLabel('União das freguesias de Cascais e Estoril (Cascais)').municipality,
            'Cascais'
        )
    })

    it('builds parish list filters from name or INE code', () => {
        assert.deepEqual(parishMunicipalityFilter('0504'), { municipality_code: '0504' })
        assert.deepEqual(parishMunicipalityFilter('05'), { district_code: '05' })
        assert.deepEqual(parishMunicipalityFilter('050411'), { codigoine: '050411' })
        const named = parishMunicipalityFilter('Fundão')
        assert.ok(named.municipality instanceof RegExp)
        assert.equal(named.municipality.test('Fundão'), true)
        assert.equal(foldName('Águeda'), 'agueda')
    })
})
