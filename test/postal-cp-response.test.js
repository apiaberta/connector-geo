import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { enrichPostalCodeResponse } from '../src/postal/cp-response.js'

function parte(arteria, localidade, local = '') {
    return { Artéria: arteria, Localidade: localidade, Local: local, Troço: '', Porta: '', Cliente: '' }
}

/** Upstream geoapi.pt shape for 2630-011 (16 partes / 8 abbreviated ruas). */
function cp2630011() {
    return {
        CP: '2630-011',
        CP4: '2630',
        CP3: '011',
        Distrito: 'Lisboa',
        Concelho: 'Arruda dos Vinhos',
        Localidade: ['Alcareia', 'Arranhó'],
        'Designação Postal': 'ARRANHÓ',
        partes: [
            parte('Rua Principal', 'Alcareia'),
            parte('Rua 25 de Abril', 'Arranhó', 'A-do-Baço'),
            parte('Rua do Moinho', 'Arranhó', 'A-do-Baço'),
            parte('Travessa do Moinho', 'Arranhó', ''),
            parte('Travessa do Moinho', 'Arranhó', 'A-do-Baço'),
            parte('Rua 30 de Dezembro', 'Arranhó', 'A-do-Baço'),
            parte('Estrada Municipal 531', 'Arranhó', 'A-do-Baço'),
            parte('Rua Alto das Mós', 'Arranhó', ''),
            parte('Rua da República', 'Arranhó', 'A-do-Baço'),
            parte('Casal da Ribeira', 'Arranhó', 'A-do-Baço'),
            parte('Rua da Funcheira', 'Arranhó', 'A-do-Baço'),
            parte('Travessa do Jogo', 'Arranhó', 'A-do-Baço'),
            parte('Rua de São Geraldo', 'Arranhó', 'A-do-Baço'),
            parte('Travessa da Colectividade', 'Arranhó', 'A-do-Baço'),
            parte('Rua 1º de Maio', 'Arranhó', 'A-do-Baço'),
            parte('Rua do Pizão', 'Arranhó', 'A-do-Baço')
        ],
        pontos: [{ id: 'pt.ine.add.PTCONT.2322855', rua: 'R 1 DE MAIO', casa: '1' }],
        ruas: [
            'R 1 DE MAIO',
            'R PIZAO',
            'R 25 DE ABRIL',
            'TV JOGO',
            'R 30 DE DEZEMBRO',
            'R PRINCIPAL',
            'R REPUBLICA',
            'R FUNCHEIRA'
        ],
        municipio: 'Arruda dos Vinhos',
        codigoineDistrito: '11',
        codigoineMunicipio: '1102'
    }
}

describe('enrichPostalCodeResponse', () => {
    it('builds arruamentos for a multi-locality CP7 and replaces abbreviated ruas', () => {
        const upstream = cp2630011()
        const partesSnapshot = structuredClone(upstream.partes)
        const result = enrichPostalCodeResponse(upstream)

        assert.equal(result.CP, '2630-011')
        assert.equal(result.CP4, '2630')
        assert.equal(result.CP3, '011')
        assert.equal(result.Distrito, 'Lisboa')
        assert.equal(result.Concelho, 'Arruda dos Vinhos')
        assert.deepEqual(result.Localidade, ['Alcareia', 'Arranhó'])
        assert.equal(result['Designação Postal'], 'ARRANHÓ')
        assert.deepEqual(result.partes, partesSnapshot)
        assert.equal(result.partes.length, 16)
        assert.equal(result.pontos[0].id, 'pt.ine.add.PTCONT.2322855')

        assert.equal(result.arruamentos.length, 15)
        assert.deepEqual(result.arruamentos[0], { arteria: 'Rua Principal', localidade: 'Alcareia' })
        assert.deepEqual(result.arruamentos[1], {
            arteria: 'Rua 25 de Abril',
            localidade: 'Arranhó',
            local: 'A-do-Baço'
        })
        const moinho = result.arruamentos.find(row => row.arteria === 'Travessa do Moinho')
        assert.deepEqual(moinho, {
            arteria: 'Travessa do Moinho',
            localidade: 'Arranhó',
            local: 'A-do-Baço'
        })
        assert.equal(result.arruamentos.filter(row => row.arteria === 'Travessa do Moinho').length, 1)
        assert.ok(result.arruamentos.some(row => row.localidade === 'Alcareia'))
        assert.ok(result.arruamentos.some(row => row.localidade === 'Arranhó'))
        assert.equal(result.arruamentos.every(row => row.arteria && row.localidade), true)
        assert.equal(
            result.arruamentos.some(row => row.arteria === 'Rua Alto das Mós' && !('local' in row)),
            true
        )

        assert.equal(result.ruas.length, 15)
        assert.deepEqual(result.ruas, result.arruamentos.map(row => row.arteria))
        assert.equal(result.ruas.includes('Rua Principal'), true)
        assert.equal(result.ruas.includes('Rua 25 de Abril'), true)
        assert.equal(result.ruas.includes('Travessa do Moinho'), true)
        assert.equal(result.ruas.includes('R PRINCIPAL'), false)
        assert.equal(result.ruas.includes('R 1 DE MAIO'), false)
        assert.equal(new Set(result.ruas.map(name => name.toLowerCase())).size, 15)
    })

    it('keeps a single-locality street with full name, localidade and no empty local', () => {
        const result = enrichPostalCodeResponse({
            CP: '1000-001',
            CP4: '1000',
            CP3: '001',
            Distrito: 'Lisboa',
            Concelho: 'Lisboa',
            Localidade: 'Lisboa',
            'Designação Postal': 'LISBOA',
            partes: [
                {
                    Artéria: 'Rua dos Açores',
                    Localidade: 'Lisboa',
                    Local: '',
                    Troço: 'Impares de 1 a 19',
                    Porta: '',
                    Cliente: ''
                }
            ],
            ruas: ['R AÇORES']
        })

        assert.equal(result.CP, '1000-001')
        assert.equal(result.Localidade, 'Lisboa')
        assert.equal(result.partes[0].Artéria, 'Rua dos Açores')
        assert.equal(result.partes[0].Troço, 'Impares de 1 a 19')
        assert.deepEqual(result.arruamentos, [{ arteria: 'Rua dos Açores', localidade: 'Lisboa' }])
        assert.deepEqual(result.ruas, ['Rua dos Açores'])
        assert.equal('local' in result.arruamentos[0], false)
    })

    it('falls back to upstream ruas when partes is empty or missing', () => {
        const withEmptyPartes = enrichPostalCodeResponse({
            CP: '6230-292',
            partes: [],
            ruas: ['R DA BOAVISTA', 'AV MONS SANTOS CARRETO']
        })
        assert.deepEqual(withEmptyPartes.ruas, ['R DA BOAVISTA', 'AV MONS SANTOS CARRETO'])
        assert.deepEqual(withEmptyPartes.arruamentos, [
            { arteria: 'R DA BOAVISTA' },
            { arteria: 'AV MONS SANTOS CARRETO' }
        ])
        assert.deepEqual(withEmptyPartes.partes, [])

        const missingPartes = enrichPostalCodeResponse({
            CP: '6230-000',
            ruas: ['R PRINCIPAL']
        })
        assert.deepEqual(missingPartes.ruas, ['R PRINCIPAL'])
        assert.deepEqual(missingPartes.arruamentos, [{ arteria: 'R PRINCIPAL' }])

        const noStreets = enrichPostalCodeResponse({ CP: '0000-000' })
        assert.equal('ruas' in noStreets, false)
        assert.deepEqual(noStreets.arruamentos, [])
    })

    it('skips empty Artéria and does not rewrite ruas when partes has no street names', () => {
        const result = enrichPostalCodeResponse({
            CP: '1111-111',
            partes: [parte('', 'Lisboa', 'Chiado')],
            ruas: ['R AÇORES']
        })
        assert.deepEqual(result.ruas, ['R AÇORES'])
        assert.deepEqual(result.arruamentos, [{ arteria: 'R AÇORES' }])
    })
})
