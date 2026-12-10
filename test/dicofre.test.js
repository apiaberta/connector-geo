import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    codesFromDicofre,
    districtCode,
    foldName,
    isLegacyParishDuplicate,
    municipalityCode,
    parishKeepKeys,
    exactNameRegex,
    parishMunicipalityFilter,
    parishStableKey,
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

    it('splits Lagoa (Açores) vs Lagoa (Algarve) with nested parentheses', () => {
        const known = ['Lagoa (Açores)', 'Lagoa']
        assert.deepEqual(splitParishLabel('Cabouco (Lagoa (Açores))', known), {
            name: 'Cabouco',
            municipality: 'Lagoa (Açores)'
        })
        assert.deepEqual(splitParishLabel('Parchal (Lagoa)', known), {
            name: 'Parchal',
            municipality: 'Lagoa'
        })
        assert.equal(splitParishLabel('Cabouco (Lagoa (Açores))').municipality, 'Lagoa (Açores)')
        assert.equal(
            splitParishLabel('União das freguesias de Abrantes (São Vicente e São João) e Alferrarede (Abrantes)').municipality,
            'Abrantes'
        )
    })

    it('builds parish list filters from name or INE code', () => {
        assert.deepEqual(parishMunicipalityFilter('0504'), { municipality_code: '0504' })
        assert.deepEqual(parishMunicipalityFilter('05'), { district_code: '05' })
        assert.deepEqual(parishMunicipalityFilter('050411'), { codigoine: '050411' })
        const named = parishMunicipalityFilter('Fundão')
        assert.equal(named.$or[0].municipality_norm, 'fundao')
        assert.equal(named.$or[1].municipality.test('Fundão'), true)
        assert.equal(named.$or[1].municipality.test('FUNDÃO'), true)
        assert.equal(named.$or[1].municipality.test('fundao'), true)
        assert.equal(named.$or[1].municipality.test('Porto de Mós'), false)

        const porto = parishMunicipalityFilter('Porto')
        assert.equal(porto.$or[1].municipality.test('Porto'), true)
        assert.equal(porto.$or[1].municipality.test('Porto de Mós'), false)
        assert.equal(porto.$or[1].municipality.test('Vila do Porto'), false)
        assert.equal(porto.$or[1].municipality.test('Porto Moniz'), false)
        assert.equal(porto.$or[1].municipality.test('Porto Santo'), false)

        const braga = parishMunicipalityFilter('Braga')
        assert.equal(braga.$or[1].municipality.test('Braga'), true)
        assert.equal(braga.$or[1].municipality.test('Bragança'), false)

        const injected = parishMunicipalityFilter('.*')
        assert.equal(injected.$or[1].municipality.test('Porto'), false)
        assert.equal(injected.$or[1].municipality.test('.*'), true)

        const re = exactNameRegex('fundao')
        assert.equal(re.test('Fundão'), true)
        assert.equal(re.test('FUNDÃO'), true)
        assert.equal(foldName('Águeda'), 'agueda')
        assert.equal(foldName('Guimarães  '), foldName('Guimarães'))
        assert.equal(foldName('Oliveira do Castelo (Guimarães  )'), foldName('Oliveira do Castelo (Guimarães)'))
    })

    it('treats municipality case/spacing variants as the same parish label', () => {
        const current = [
            { name: 'Cabouco', municipality: 'Lagoa (Açores)' },
            { name: 'Proença-a-Velha', municipality: 'Idanha-a-Nova' },
            { name: 'Alfândega da Fé', municipality: 'Alfândega da Fé' },
            { name: 'Tentúgal', municipality: 'Montemor-o-Velho' },
            { name: 'Lavre', municipality: 'Montemor-o-Novo' },
            { name: 'Condeixa-a-Velha', municipality: 'Condeixa-a-Nova' },
            { name: 'Lajes das Flores', municipality: 'Lajes das Flores' },
            { name: 'Albergaria-a-Velha', municipality: 'Albergaria-a-Velha' },
            { name: 'Aguda', municipality: 'Figueiró dos Vinhos' },
            { name: 'Arruda dos Vinhos', municipality: 'Arruda dos Vinhos' },
            { name: 'Proença-a-Nova', municipality: 'Proença-a-Nova' },
            { name: 'Oliveira do Castelo', municipality: 'Guimarães' }
        ]
        const keep = parishKeepKeys(current)
        const leftover = [
            { name: 'Cabouco (Lagoa (açores))', municipality: null },
            { name: 'Proença-a-Velha (Idanha-a-nova)', municipality: null },
            { name: 'Alfândega da Fé (Alfândega da fé)', municipality: null },
            { name: 'Tentúgal (Montemor-o-velho)', municipality: null },
            { name: 'Lavre (Montemor-o-novo)', municipality: null },
            { name: 'Condeixa-a-Velha (Condeixa-a-nova)', municipality: null },
            { name: 'Lajes das Flores (Lajes das flores)', municipality: null },
            { name: 'Albergaria-a-Velha (Albergaria-a-velha)', municipality: null },
            { name: 'Aguda (Figueiró dos vinhos)', municipality: null },
            { name: 'Arruda dos Vinhos (Arruda dos vinhos)', municipality: null },
            { name: 'Proença-a-Nova (Proença-a-nova)', municipality: null },
            { name: 'Oliveira do Castelo (Guimarães  )', municipality: null }
        ]
        for (const row of leftover) {
            assert.equal(isLegacyParishDuplicate(row, keep), true, row.name)
        }
        assert.equal(isLegacyParishDuplicate({ name: 'Ghost Parish', municipality: null }, keep), false)
        assert.equal(isLegacyParishDuplicate(current[0], keep), false)
    })

    it('builds a stable key from parish name plus municipality code or name', () => {
        assert.equal(
            parishStableKey('Arcozelo', 'Barcelos', '0303'),
            parishStableKey('arcozelo', 'BARCELOS', '303')
        )
        assert.notEqual(
            parishStableKey('Arcozelo', 'Barcelos', '0303'),
            parishStableKey('Arcozelo', 'Vila Nova de Gaia', '1317')
        )
        assert.notEqual(
            parishStableKey('Cabouco', 'Lagoa (Açores)', '4201'),
            parishStableKey('Parchal', 'Lagoa', '0806')
        )
        assert.equal(
            parishStableKey('Ílhavo (São Salvador)', 'Ílhavo', '0109'),
            'ilhavo (sao salvador)|0109'
        )
        assert.notEqual(
            parishStableKey('Ílhavo (São Salvador)', 'Ílhavo', null),
            parishStableKey('Ílhavo', 'Ílhavo', null)
        )
    })

    it('treats DGT-truncated names as duplicates of the full parish name', () => {
        const keep = parishKeepKeys([
            { name: 'Ílhavo (São Salvador)', municipality: 'Ílhavo' },
            {
                name: 'União das freguesias de Beja (Salvador e Santa Maria da Feira)',
                municipality: 'Beja'
            },
            { name: 'Cabouco', municipality: 'Lagoa (Açores)' }
        ])
        assert.equal(isLegacyParishDuplicate(
            { name: 'Ílhavo', municipality: 'Ílhavo' },
            keep
        ), true)
        assert.equal(isLegacyParishDuplicate(
            { name: 'União das freguesias de Beja', municipality: 'Beja' },
            keep
        ), true)
        assert.equal(isLegacyParishDuplicate(
            { name: 'Cabouco', municipality: 'Lagoa (Açores)' },
            keep
        ), false)
        assert.equal(isLegacyParishDuplicate(
            { name: 'Parchal', municipality: 'Lagoa' },
            keep
        ), false)
    })
})
