import { supabase } from './supabase'

function arredonda(n: number): number {
  return Math.round(n * 100) / 100
}

export interface DividaPagaComRake {
  id: string
  rakebackPct: number
  pagamentoMinimo: number | null
  valorIntegral: number
  saldoRestante: number
}

// Dívida ativa, tipo 'simples', com "Pagar com Rake" ligado e % de Rakeback
// pros jogadores configurado — é o que liga o layout novo de Acerto "Pago
// com Rake" pra esse clube. Pedido do Cássio: "qualquer clube pode
// escolher", sem campo novo nenhum no cadastro do clube — os campos (%
// Rakeback, Pagamento Mínimo) já existem no cadastro da Dívida (ver
// lib/dividas.ts), "mantém lá".
export async function buscarDividaPagaComRake(clubeId: string | null): Promise<DividaPagaComRake | null> {
  if (!clubeId) return null
  const { data } = await supabase
    .from('dividas')
    .select('id, rakeback_pct, pagamento_minimo, valor_integral, saldo_restante')
    .eq('clube_id', clubeId)
    .eq('status', 'ativo')
    .eq('tipo', 'simples')
    .eq('pago_com_rake', true)
    .not('rakeback_pct', 'is', null)
    .limit(1)
    .maybeSingle()
  if (!data) return null
  return {
    id: data.id as string,
    rakebackPct: data.rakeback_pct as number,
    pagamentoMinimo: data.pagamento_minimo as number | null,
    valorIntegral: data.valor_integral as number,
    saldoRestante: (data.saldo_restante as number | null) ?? (data.valor_integral as number),
  }
}

export interface AcertoPagoComRakeInput {
  divida: DividaPagaComRake
  rakeTotal: number
  rakeMtt: number
  rakeCash: number
  taxaMttValor: number
  taxaCashValor: number
  taxaSpinupValor: number
  // null = Taxa Operacional desligada no cadastro do clube — some fora do
  // cálculo inteira (mesma regra do card tradicional).
  taxaOperacionalValor: number | null
  ganhos: number
  bilhetes: number
  pendenciasAntecipacao: number
  security: number
  lancamentosLiquido: number
  indicacaoValor: number
}

export interface AcertoPagoComRake {
  rakeTotal: number
  rakeMtt: number
  rakeCash: number
  taxaMttValor: number
  taxaCashValor: number
  taxaSpinupValor: number
  taxaOperacionalValor: number | null
  rakebackPct: number
  rakebackValor: number
  pagamentoMinimo: number | null
  complementoPgtoMinimo: number
  indicacaoValor: number
  // Valor Integral original da dívida (referência fixa — nunca muda) e o
  // saldo corrido (o que de fato ainda falta, já com o movimento dessa
  // semana aplicado).
  dividaValor: number
  saldoAtualizado: number
  ganhos: number
  bilhetes: number
  pendenciasAntecipacao: number
  security: number
  lancamentosLiquido: number
  total: number
}

// Layout "Pago com Rake" — 2 partes (pedido literal do Cássio):
//
// Parte de baixo (abate a Dívida): todo Rake envolvido na regra do clube,
// todas as Taxas de Rake envolvidas, Taxa Operacional (se ligada no
// cadastro), % Rakeback pros jogadores (NEGATIVO aqui), Complemento Pgto
// Mínimo e Indicação — soma tudo isso (sem duplicar Rake Total com Rake
// MTT/Cash, que já estão dentro dele) e abate do Saldo corrido da Dívida.
//
// Complemento Pgto Mínimo: X = Rake Total − Taxas − Rakeback. Se
// PagamentoMinimo − X > 0, usa esse valor; senão, 0 — garante que a Liga
// sempre receba pelo menos o Pagamento Mínimo de abatimento por semana,
// mesmo numa semana de Rake baixo (achado/confirmado batendo exatamente
// com o print do Cássio pro SEVENS PKR HOUSE, semana 17/08-23/08: X=5,28,
// PagamentoMinimo=50 → Complemento=44,72 ≈ 44,71 do print).
//
// Parte de cima (Acerto normal da semana): Ganhos/Perdas, % Rakeback
// POSITIVO (espelho da parte de baixo), Complemento Pgto Mínimo com sinal
// INVERTIDO (negativo), Bilhetes, Pendências/Antecipação, Segurança e
// Lançamentos do período — a soma de tudo isso é o Total que, por pedido
// do Cássio, cai no fluxo normal de Pendência/Antecipação da semana
// seguinte (ainda não automatizado nesta primeira versão — ver comentário
// em ClubAcertoCard.tsx).
export function calcularAcertoPagoComRake(input: AcertoPagoComRakeInput): AcertoPagoComRake {
  const { divida } = input
  const rakebackBruto = arredonda(input.rakeTotal * divida.rakebackPct / 100)
  const rakebackValor = Math.max(0, Math.min(rakebackBruto, divida.saldoRestante))
  const x = arredonda(
    input.rakeTotal - input.taxaMttValor - input.taxaCashValor - input.taxaSpinupValor - (input.taxaOperacionalValor ?? 0) - rakebackValor
  )
  const complementoPgtoMinimo = divida.pagamentoMinimo != null ? Math.max(0, arredonda(divida.pagamentoMinimo - x)) : 0
  const movimentoSemana = arredonda(x + complementoPgtoMinimo + input.indicacaoValor)
  const saldoAtualizado = arredonda(divida.saldoRestante - movimentoSemana)

  const total = arredonda(
    input.ganhos + rakebackValor - complementoPgtoMinimo + input.bilhetes + input.pendenciasAntecipacao + input.security + input.lancamentosLiquido
  )

  return {
    rakeTotal: input.rakeTotal,
    rakeMtt: input.rakeMtt,
    rakeCash: input.rakeCash,
    taxaMttValor: input.taxaMttValor,
    taxaCashValor: input.taxaCashValor,
    taxaSpinupValor: input.taxaSpinupValor,
    taxaOperacionalValor: input.taxaOperacionalValor,
    rakebackPct: divida.rakebackPct,
    rakebackValor,
    pagamentoMinimo: divida.pagamentoMinimo,
    complementoPgtoMinimo,
    indicacaoValor: input.indicacaoValor,
    dividaValor: divida.valorIntegral,
    saldoAtualizado,
    ganhos: input.ganhos,
    bilhetes: input.bilhetes,
    pendenciasAntecipacao: input.pendenciasAntecipacao,
    security: input.security,
    lancamentosLiquido: input.lancamentosLiquido,
    total,
  }
}
