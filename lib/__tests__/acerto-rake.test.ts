import { describe, it, expect } from 'vitest'
import { calcularAcertoPagoComRake, type DividaPagaComRake } from '../acerto-rake'

describe('calcularAcertoPagoComRake', () => {
  // Caso real — SEVENS PKR HOUSE, semana 17/08-23/08/2026, print do Cássio:
  // Rake Total 15,39 (MTT 12,75 / Cash 2,64), Taxa MTT -1,02, Taxa Cash 0,
  // SpinUp 0, Taxa Operacional -1,39, 50% Rakeback -7,70, Complemento Pgto
  // Mínimo 44,71/-44,71, Ganhos -137,15, Pendências 142,49, Total -31,68,
  // Dívida -2.444,86, Saldo -2.394,86.
  it('bate com o print do Cássio (SEVENS PKR HOUSE, 17-23/08)', () => {
    const divida: DividaPagaComRake = {
      id: 'd1', rakebackPct: 50, pagamentoMinimo: 50, valorIntegral: 2444.86, saldoRestante: 2444.86,
    }
    const r = calcularAcertoPagoComRake({
      divida,
      rakeTotal: 15.39, rakeMtt: 12.75, rakeCash: 2.64,
      taxaMttValor: 1.02, taxaCashValor: 0, taxaSpinupValor: 0,
      taxaOperacionalValor: 1.39,
      ganhos: -137.15, bilhetes: 0, pendenciasAntecipacao: 142.49, security: 0,
      lancamentosLiquido: 0, indicacaoValor: 0,
    })
    expect(r.rakebackValor).toBeCloseTo(7.70, 2)
    expect(r.complementoPgtoMinimo).toBeCloseTo(44.71, 1)
    expect(r.total).toBeCloseTo(-31.68, 1)
    expect(-r.dividaValor).toBeCloseTo(-2444.86, 2)
    expect(-r.saldoAtualizado).toBeCloseTo(-2394.86, 1)
  })

  it('sem Pagamento Mínimo cadastrado, Complemento fica sempre 0', () => {
    const divida: DividaPagaComRake = {
      id: 'd2', rakebackPct: 50, pagamentoMinimo: null, valorIntegral: 1000, saldoRestante: 1000,
    }
    const r = calcularAcertoPagoComRake({
      divida,
      rakeTotal: 10, rakeMtt: 10, rakeCash: 0,
      taxaMttValor: 0, taxaCashValor: 0, taxaSpinupValor: 0, taxaOperacionalValor: null,
      ganhos: -10, bilhetes: 0, pendenciasAntecipacao: 0, security: 0, lancamentosLiquido: 0, indicacaoValor: 0,
    })
    expect(r.complementoPgtoMinimo).toBe(0)
  })

  it('Rakeback nunca desconta além do Saldo restante', () => {
    const divida: DividaPagaComRake = {
      id: 'd3', rakebackPct: 50, pagamentoMinimo: null, valorIntegral: 100, saldoRestante: 5,
    }
    const r = calcularAcertoPagoComRake({
      divida,
      rakeTotal: 1000, rakeMtt: 1000, rakeCash: 0,
      taxaMttValor: 0, taxaCashValor: 0, taxaSpinupValor: 0, taxaOperacionalValor: null,
      ganhos: 0, bilhetes: 0, pendenciasAntecipacao: 0, security: 0, lancamentosLiquido: 0, indicacaoValor: 0,
    })
    expect(r.rakebackValor).toBe(5)
  })
})
