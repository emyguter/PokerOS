import { supabase } from './supabase'
import { calcularTotalAcerto, buscarSecurityEDividasPorClube, regrossarValorCrypto } from './relatorio-acerto'
import { diaSeguinte, maisDias, diaAnterior, clubesComDiferencaQuitada, buscarRakebackAgentesPorClube, buscarSaldoArrastado, buscarPendenciasAntecipacao, buscarAcertoComoAgente } from './acertos-engine'

export type TipoEnvio = 'pagamento' | 'antecipacao'

export interface EnvioPagamento {
  id: string
  valor_assinado: number
  data_lancamento: string
  pago_crypto: boolean
  // Pagamento e Antecipação (conciliada) aparecem itemizados como Envio e
  // contam na Diferença — pedido do Cássio. Caução NÃO entra aqui: já foi
  // Envio antes, mas o Cássio reverteu esse pedido — caução lançada no
  // período agora é só referência (ver `caucaoLancada` em AcertoPagamento,
  // mesmo tratamento do Extra), nunca conta em Valor Pago/Diferença. Só
  // vira Diferença de verdade através de "Descontar da Caução"
  // (descontarDaCaucao abaixo), que cria um Envio tipo "pagamento" de
  // propósito — essa é a única porta de entrada. `tipo` é só pra UI
  // distinguir/rotular cada coluna — o valor já vem assinado (crédito
  // soma, débito subtrai) igual pros dois.
  tipo: TipoEnvio
}

export interface AcertoPagamento {
  acerto_id: string
  club_id: string | null
  club_external_id: string
  club_name: string
  valor_acerto: number
  envios: EnvioPagamento[]
  valor_pago: number
  diferenca: number
  // Bônus + Promoção + Outro lançados no período — já entram em Valor do
  // Acerto (valorAcertoCompletoPorRow), isso aqui é só pra referência visual
  // separada (pedido do Cássio: "Bônus, promoção e outros aparece em
  // EXTRA"), não soma de novo em nada.
  extra: number
  // Caução lançada no período — só referência visual, igual Extra: não
  // soma em Valor do Acerto, Valor Pago nem Diferença (pedido do Cássio,
  // revertendo uma decisão anterior de fazer Caução virar Envio).
  caucaoLancada: number
  // Projeto do clube (Mega Liga/Superliga/Liga/Clube — mesmo campo usado no
  // Stoploss) — só pra filtrar a tabela na tela, não entra em cálculo nenhum.
  projeto: string | null
}

interface AcertoRow {
  id: string
  import_id: string
  club_id?: string | null
  club_external_id: string
  club_name: string
  valor_acerto: number
}

export interface AcertoCompletoRow extends AcertoRow {
  club_id: string | null
  bilhetes: number
  indicacao_valor: number
  rake_total: number
  // Dívida/Acordo já embutido no Acerto no momento do cálculo (ver
  // acertosComExtras em lib/acertos-engine.ts) — lido direto da coluna
  // gravada, não recalculado ao vivo: o item já foi marcado pago/quitado
  // nesse exato momento (marcarDividasQuitadas), então uma nova consulta a
  // getDividasAcertoDoClube não o encontraria mais.
  dividas_valor: number
}

interface PagamentoRow {
  id: string
  acerto_id: string
  natureza: 'credito' | 'debito'
  valor: number
  data_lancamento: string
  pago_crypto: boolean
  // Opcional só pra não quebrar lib/__tests__/pagamentos.test.ts (que monta
  // esses objetos à mão sem essa chave) — ausente = 'pagamento', o único
  // tipo que existia antes do Antecipação/Caução também virarem Envio.
  tipo?: TipoEnvio
}

interface LancamentoBrutoRow {
  id: string
  clube_id: string
  natureza: 'credito' | 'debito'
  valor: number
  data_lancamento: string
  pago_crypto: boolean
}

// Junta os Acertos de um import com os lançamentos tipo "pagamento" vinculados
// a cada um (os "Envios" da planilha do Cássio — Controle de Pagamentos).
// Mesma regra de sinal usada em todo o resto do app (ExtratoView, AcertosView,
// ClubAcertoCard): crédito soma, débito subtrai. Diferença = Valor do Acerto
// + Valor Pago (confirmado pelo Cássio) — Valor do Acerto já vem negativo
// quando o clube deve, então o Envio (positivo, crédito) soma por cima até
// zerar; usar subtração dobrava a dívida em vez de quitar.
export function agregarPagamentos(acertos: AcertoRow[], pagamentos: PagamentoRow[], pctCryptoPorClube: Map<string, number> = new Map()): AcertoPagamento[] {
  const enviosPorAcerto = new Map<string, EnvioPagamento[]>()
  for (const p of pagamentos) {
    const lista = enviosPorAcerto.get(p.acerto_id) ?? []
    lista.push({
      id: p.id,
      valor_assinado: p.natureza === 'credito' ? p.valor : -p.valor,
      data_lancamento: p.data_lancamento,
      pago_crypto: p.pago_crypto,
      tipo: p.tipo ?? 'pagamento',
    })
    enviosPorAcerto.set(p.acerto_id, lista)
  }

  return acertos.map((a) => {
    const envios = enviosPorAcerto.get(a.id) ?? []
    const pct = a.club_id ? pctCryptoPorClube.get(a.club_id) ?? 0 : 0
    // Envio itemizado continua mostrando o valor real enviado
    // (valor_assinado, com desconto); só a conta de Valor Pago/Diferença
    // regrossa o Envio em crypto, senão a Diferença nunca zera — fica
    // presa em exatamente o valor do desconto (achado no Arena do Baralho).
    const valor_pago = envios.reduce((s, e) => s + (e.pago_crypto && pct ? regrossarValorCrypto(e.valor_assinado, pct) : e.valor_assinado), 0)
    return {
      acerto_id: a.id,
      club_id: null,
      club_external_id: a.club_external_id,
      club_name: a.club_name,
      valor_acerto: a.valor_acerto,
      envios,
      valor_pago,
      diferenca: Math.round((a.valor_acerto + valor_pago) * 100) / 100,
      extra: 0,
      caucaoLancada: 0,
      projeto: null,
    }
  })
}

// Valor do Acerto usado aqui pra calcular a Diferença é o COMPLETO — igual
// ao card "Common Settlement" e a lista de Acertos (lib/relatorio-acerto.ts,
// calcularTotalAcerto): Bilhetes, Segurança, Taxa A-A Home Game, Indicação,
// Lançamentos do período (Bônus/Promoção/Outro) e Dívidas/Acordos entram
// todos — confirmado pelo Cássio, nada pode ficar de fora, senão a Diferença
// de Cobrança/Controle de Pagamentos fica errada.
//
// Pendências/Antecipação entra só a parte ARRASTADA de períodos ANTERIORES
// (buscarSaldoArrastado, mesma função que ClubAcertoCard/Meus Acertos usam —
// achado: "este valor de acerto não está somando as pendencias e
// antecipações, tem que buscar o valor final do acerto", card mostrando
// R$420,80 numa semana que já carregava dívida de semanas antes sem
// multa/saldo nenhum aparecendo aqui). A Antecipação do PRÓPRIO período fica
// de fora de propósito — vira Envio itemizado (ver buscarAntecipacaoEnvios
// abaixo), não escondida dentro de "Valor do Acerto" — mesma lógica de "o
// que devia" vs "o que já foi adiantado" que a coluna Valor Pago já usa pra
// Envio de verdade; somar a parte arrastada de novo aqui não dobra nada, é
// exatamente a parte que nenhum Envio dessa tela cobre. Caução também fica
// de fora, mas por outro motivo: não é Envio nenhum, é só referência (ver
// buscarCaucaoDoPeriodo).
// `extraPorClube` (Bônus+Promoção+Outro, já somado aqui dentro de Valor do
// Acerto) é devolvido separado só pra UI mostrar como referência na coluna
// "Extra" (pedido do Cássio) — não é somado de novo em nada.
//
// Exportada porque o seletor "Qual Acerto está sendo pago?" do Lançamento
// (LancarForm) também precisa dela — antes lia acertos.valor_acerto cru
// (só o motor, sem Indicação/Bilhetes/Segurança/Lançamentos), diferente do
// valor que o Controle de Pagamentos já mostra pro mesmo Acerto. Pedido do
// Cássio: "se escolheu Pagamento, tem que constar exatamente o mesmo valor
// do acerto, pra não ter problemas depois".
//
// Clube que também é (na vida real) um Agente/Super Agente vinculado em
// outro Clube/Liga (ver clubs.agente_vinculado_id, mesmo caso do
// ClubAcertoCard: "Total como Agente" somado no Total final, fora do corpo
// do card) entra aqui também — achado no Agreste_poker: o card mostrava
// Total -2.003,51 (Total do clube -1.914,01 + Total como Agente -89,50),
// mas "Qual Acerto está sendo pago?" oferecia só -1.914,01, sem a parte de
// Agente, quebrando o "tem que constar exatamente o mesmo valor" pedido.
//
// `pendenciaCompleta` (default false, só o LancarForm liga): o resto dos
// chamadores quer só a parte ARRASTADA (ver comentário acima); o Lançamento
// quer o total cheio igual o card, incluindo a Antecipação do PRÓPRIO
// período. Sem essa flag o LancarForm tinha que buscar
// buscarPendenciasEAntecipacaoAoVivo por fora e SOMAR em cima do resultado
// daqui — só que essa função já inclui o arrastado de novo por dentro,
// dobrando ele (achado no AMORIM PLUS: "Qual Acerto" oferecendo
// R$-5.353,84/-3.243,40 enquanto o card mostrava -7.353,44/-6.243,40 pras
// mesmas semanas — a diferença batia exatamente com o valor arrastado
// contado 2x). Agora entra direto aqui, uma vez só.
export async function valorAcertoCompletoPorRow(lista: AcertoCompletoRow[], periodStart: string, periodEnd: string, pendenciaCompleta = false): Promise<{ valorAcertoPorId: Map<string, number>; extraPorClube: Map<string, number> }> {
  const clubIds = [...new Set(lista.map((a) => a.club_id).filter((id): id is string => !!id))]
  const rakeTotalPorClube = new Map(lista.filter((a) => a.club_id).map((a) => [a.club_id as string, a.rake_total]))

  const { data: clubesAgenteData } = clubIds.length > 0
    ? await supabase.from('clubs').select('id, agente_vinculado_id').in('id', clubIds)
    : { data: [] as { id: string; agente_vinculado_id: string | null }[] }
  const agenteVinculadoPorClube = new Map(
    ((clubesAgenteData ?? []) as { id: string; agente_vinculado_id: string | null }[])
      .filter((c) => c.agente_vinculado_id)
      .map((c) => [c.id, c.agente_vinculado_id as string])
  )
  const agenteIdsUnicos = [...new Set(agenteVinculadoPorClube.values())]
  const totalComoAgentePorAgenteId = new Map(
    await Promise.all(agenteIdsUnicos.map(async (agenteId) => [agenteId, (await buscarAcertoComoAgente(agenteId, periodEnd || periodStart)).total] as const))
  )

  const [{ data: lancamentosData }, extrasPorClube, rakebackAgentesPorChave, arrastadoPorClube] = await Promise.all([
    clubIds.length > 0 && periodStart
      ? supabase
          .from('lancamentos')
          .select('clube_id, natureza, valor')
          .in('clube_id', clubIds)
          .in('origem', ['suporte', 'seguranca'])
          .neq('tipo', 'caucao')
          // Antecipação já vira Envio itemizado (ver buscarAntecipacaoEnvios)
          // e Pagamento já quita o Acerto certo pelo acerto_id vinculado (ver
          // agregarPagamentos) — contar os dois de novo aqui dobra o valor
          // (mesmo bug do ClubAcertoCard/AcertosView, achado no CHIP COIN:
          // Antecipação de uma semana entrando 2x, e Pagamento que fechou a
          // semana anterior "vazando" pra essa por causa da data).
          .neq('tipo', 'antecipacao')
          .neq('tipo', 'pagamento')
          // Só conta no Acerto depois de Liberado (pedido do Cássio) — antes
          // disso é só um lançamento pendente na tela de Lançamento.
          .eq('liberado', true)
          .gte('data_lancamento', periodStart)
          .lte('data_lancamento', periodEnd || periodStart)
      : Promise.resolve({ data: [] as { clube_id: string; natureza: 'credito' | 'debito'; valor: number }[] }),
    buscarSecurityEDividasPorClube(clubIds, periodEnd || periodStart, rakeTotalPorClube),
    buscarRakebackAgentesPorClube(lista.filter((a) => a.club_id).map((a) => ({ clubeId: a.club_id as string, importId: a.import_id }))),
    buscarSaldoArrastado(clubIds, periodEnd || periodStart),
  ])

  const extraPorClube = new Map<string, number>()
  for (const l of (lancamentosData ?? []) as { clube_id: string; natureza: 'credito' | 'debito'; valor: number }[]) {
    extraPorClube.set(l.clube_id, (extraPorClube.get(l.clube_id) ?? 0) + (l.natureza === 'credito' ? l.valor : -l.valor))
  }

  // Passa o arrastado já calculado pra não rodar buscarSaldoArrastado (a
  // parte pesada) de novo por dentro — mesmo cuidado de buscarMultaAtual.
  const pendenciaCompletaPorClube = pendenciaCompleta
    ? await buscarPendenciasAntecipacao(clubIds, periodStart, periodEnd || periodStart, arrastadoPorClube)
    : null

  const valorAcertoPorId = new Map<string, number>()
  for (const a of lista) {
    const extras = a.club_id ? extrasPorClube.get(a.club_id) : undefined
    const totalBase = calcularTotalAcerto(a.valor_acerto, {
      bilhetes: a.bilhetes,
      pendenciasAntecipacao: a.club_id
        ? (pendenciaCompletaPorClube ? pendenciaCompletaPorClube.get(a.club_id) : arrastadoPorClube.get(a.club_id)?.total) ?? 0
        : 0,
      security: extras?.security ?? 0,
      indicacaoValor: a.indicacao_valor,
      lancamentosLiquido: a.club_id ? extraPorClube.get(a.club_id) ?? 0 : 0,
      dividasTotal: a.dividas_valor ?? 0,
      rakebackAgentes: a.club_id ? rakebackAgentesPorChave.get(`${a.club_id}:${a.import_id}`) ?? 0 : 0,
    })
    // Total como Agente soma DEPOIS, fora de calcularTotalAcerto — mesmo
    // formato do ClubAcertoCard (`total + acertoComoAgente.total`), nunca se
    // mistura com o corpo do Acerto em si.
    const agenteId = a.club_id ? agenteVinculadoPorClube.get(a.club_id) : undefined
    const totalComoAgente = agenteId ? totalComoAgentePorAgenteId.get(agenteId) ?? 0 : 0
    valorAcertoPorId.set(a.id, Math.round((totalBase + totalComoAgente) * 100) / 100)
  }
  return { valorAcertoPorId, extraPorClube }
}

// Antecipação conciliada (mesmo filtro de buscarPendenciasAntecipacao em
// lib/acertos-engine.ts — só a copia aqui pegando as linhas cruas em vez de
// já somar, porque agora ela vira Envio itemizado, não mais um número só
// resumido em Valor Pago) lançada no clube — vira Envio (crédito soma,
// débito subtrai), igual Pagamento (pedido do Cássio). `clube_id` é
// resolvido pro `acerto_id` certo pelo chamador (mapa 1 clube = 1 Acerto no
// período, ver acertoIdPorClube). Mesma regra de duas fontes de
// buscarPendenciasAntecipacao (ver lá pro caso completo, achado no Dont Do
// Mistakes): Antecipação datada na semana seguinte ao período só conta aqui
// se a Diferença do período AINDA não foi quitada por um Pagamento
// vinculado direto; Antecipação datada dentro do próprio período só conta
// aqui se a Diferença do período ANTERIOR já tiver sido quitada (senão já
// foi contada lá, pela outra fonte) — sem isso, um Pagamento que já fechou a
// Diferença exata da semana anterior fazia uma Antecipação extra (que era
// adiantamento de verdade pra essa semana) "sumir" do Acerto errado.
async function buscarAntecipacaoEnvios(clubIds: string[], periodStart: string, periodEnd: string): Promise<LancamentoBrutoRow[]> {
  if (clubIds.length === 0 || !periodStart) return []
  const fim = periodEnd || periodStart
  const baseQuery = () =>
    supabase
      .from('lancamentos')
      .select('id, clube_id, natureza, valor, data_lancamento, pago_crypto')
      .in('clube_id', clubIds)
      .eq('tipo', 'antecipacao')
      .eq('origem', 'suporte')
      .not('conciliado_com', 'is', null)

  const [{ data: deslocadas }, { data: proprias }, quitadoAtual, quitadoAnterior] = await Promise.all([
    baseQuery().gte('data_lancamento', diaSeguinte(fim)).lte('data_lancamento', maisDias(fim, 7)),
    baseQuery().gte('data_lancamento', periodStart).lte('data_lancamento', fim),
    clubesComDiferencaQuitada(clubIds, fim),
    clubesComDiferencaQuitada(clubIds, diaAnterior(periodStart)),
  ])

  const linhas: LancamentoBrutoRow[] = []
  for (const row of (deslocadas ?? []) as LancamentoBrutoRow[]) {
    if (!quitadoAtual.has(row.clube_id)) linhas.push(row)
  }
  for (const row of (proprias ?? []) as LancamentoBrutoRow[]) {
    if (quitadoAnterior.has(row.clube_id)) linhas.push(row)
  }
  return linhas
}

// Caução lançada no clube dentro do período — NÃO vira Envio (ver
// EnvioPagamento acima): é só somada pra exibir como referência
// (`caucaoLancada`), mesmo tratamento do Extra. Mesma janela de semana
// inteira das outras buscas por período (ver buscarAntecipacaoEnvios acima).
async function buscarCaucaoDoPeriodo(clubIds: string[], periodStart: string, periodEnd: string): Promise<LancamentoBrutoRow[]> {
  if (clubIds.length === 0 || !periodStart) return []
  const fim = periodEnd || periodStart
  const { data } = await supabase
    .from('lancamentos')
    .select('id, clube_id, natureza, valor, data_lancamento, pago_crypto')
    .in('clube_id', clubIds)
    .eq('tipo', 'caucao')
    .gte('data_lancamento', diaSeguinte(fim))
    .lte('data_lancamento', maisDias(fim, 7))
  return (data ?? []) as LancamentoBrutoRow[]
}

function caucaoLancadaPorClube(rows: LancamentoBrutoRow[]): Map<string, number> {
  const mapa = new Map<string, number>()
  for (const r of rows) mapa.set(r.clube_id, (mapa.get(r.clube_id) ?? 0) + (r.natureza === 'credito' ? r.valor : -r.valor))
  return mapa
}

// Resolve as linhas cruas de Antecipação (por clube) pro acerto_id certo e
// empacota como PagamentoRow — mesmo formato que o Pagamento de verdade
// usa, assim agregarPagamentos (puro, testado) nem precisa saber que existe
// Antecipação, só vê mais Envios chegando.
function converterParaEnvios(rows: LancamentoBrutoRow[], acertoIdPorClube: Map<string, string>, tipo: TipoEnvio): PagamentoRow[] {
  const resultado: PagamentoRow[] = []
  for (const r of rows) {
    const acertoId = acertoIdPorClube.get(r.clube_id)
    if (!acertoId) continue
    resultado.push({ id: r.id, acerto_id: acertoId, natureza: r.natureza, valor: r.valor, data_lancamento: r.data_lancamento, pago_crypto: r.pago_crypto, tipo })
  }
  return resultado
}

export async function buscarPagamentosPorImport(importId: string): Promise<AcertoPagamento[]> {
  const { data: acertos } = await supabase
    .from('acertos')
    .select('id, import_id, club_id, club_external_id, club_name, valor_acerto, bilhetes, indicacao_valor, rake_total, dividas_valor')
    .eq('import_id', importId)
    .order('club_name')

  const lista = (acertos ?? []) as AcertoCompletoRow[]
  if (lista.length === 0) return []

  const { data: importInfo } = await supabase.from('imports').select('period_start, period_end').eq('id', importId).single()
  const clubIds = [...new Set(lista.map((a) => a.club_id).filter((id): id is string => !!id))]
  const periodStart = importInfo?.period_start ?? ''
  const periodEnd = importInfo?.period_end ?? ''

  const [{ data: pagamentosData }, { valorAcertoPorId, extraPorClube }, antecipacaoRows, caucaoRows, { data: clubesData }] = await Promise.all([
    supabase
      .from('lancamentos')
      .select('id, acerto_id, natureza, valor, data_lancamento, pago_crypto')
      .in('acerto_id', lista.map((a) => a.id))
      .eq('tipo', 'pagamento')
      // Conta só o lado Suporte, não o par da Genia — senão um Pagamento já
      // conciliado (que tem os dois lados com o mesmo acerto_id) dobra o
      // Valor Pago (achado no CHIP COIN: 2 Envios de -677,97 pro mesmo
      // Pagamento). Mesma regra já usada em buscarAntecipacaoEnvios.
      .eq('origem', 'suporte')
      .order('data_lancamento', { ascending: true }),
    valorAcertoCompletoPorRow(lista, periodStart, periodEnd),
    buscarAntecipacaoEnvios(clubIds, periodStart, periodEnd),
    buscarCaucaoDoPeriodo(clubIds, periodStart, periodEnd),
    clubIds.length > 0 ? supabase.from('clubs').select('id, projeto, crypto_rebate_pct').in('id', clubIds) : Promise.resolve({ data: [] }),
  ])
  const projetoPorClube = new Map((clubesData ?? []).map((c) => [c.id as string, c.projeto as string | null]))
  const pctCryptoPorClube = new Map((clubesData ?? []).map((c) => [c.id as string, (c.crypto_rebate_pct as number | null) ?? 0]))
  const caucaoPorClube = caucaoLancadaPorClube(caucaoRows)

  const listaCompleta: AcertoRow[] = lista.map((a) => ({ ...a, valor_acerto: valorAcertoPorId.get(a.id) ?? a.valor_acerto }))
  const clubIdPorAcertoId = new Map(lista.map((a) => [a.id, a.club_id]))
  const acertoIdPorClube = new Map(lista.filter((a) => a.club_id).map((a) => [a.club_id as string, a.id]))

  const pagamentos: PagamentoRow[] = [
    ...((pagamentosData ?? []) as PagamentoRow[]).map((p) => ({ ...p, tipo: 'pagamento' as const })),
    ...converterParaEnvios(antecipacaoRows, acertoIdPorClube, 'antecipacao'),
  ].sort((a, b) => a.data_lancamento.localeCompare(b.data_lancamento))

  const resultado = agregarPagamentos(listaCompleta, pagamentos, pctCryptoPorClube)
  return resultado.map((r) => {
    const clubId = clubIdPorAcertoId.get(r.acerto_id)
    return {
      ...r,
      club_id: clubId ?? null,
      extra: clubId ? extraPorClube.get(clubId) ?? 0 : 0,
      caucaoLancada: clubId ? caucaoPorClube.get(clubId) ?? 0 : 0,
      projeto: clubId ? projetoPorClube.get(clubId) ?? null : null,
    }
  })
}

// "Descontar da Caução": o que sobrou sem pagar no Acerto da semana
// (Diferença) vira desconto direto na Caução do clube — decisão do
// Suporte, já apurada, sem passar pela fila do Financeiro (diferente de um
// lançamento de Caução normal). Dois efeitos, os dois na hora:
//  1. Lançamento tipo "pagamento" (Envio) vinculado ao Acerto — quita a
//     Diferença igual um Envio de verdade teria feito, datado de hoje (é
//     quando a ação foi tomada de verdade).
//  2. Lançamento tipo "caucao" (débito) + caucao_atual do clube reduzido —
//     Stoploss Atual cai sozinho no próximo cálculo (é sempre recalculado
//     ao vivo a partir de caucao_atual, não precisa mexer em mais nada).
//     Esse datado do fim do período do Acerto (não hoje) — é o valor que
//     conta pra semana sendo quitada, mesma regra de "que semana o valor
//     conta" já usada no resto do Stoploss; sem isso a referência de Caução
//     no Controle de Pagamentos/Cobrança nunca aparece pra semanas passadas
//     (o lançamento cai fora do período filtrado por buscarCaucaoDoPeriodo).
export async function descontarDaCaucao(acertoId: string, clubeId: string, valor: number, dataPeriodo: string): Promise<void> {
  const { data: userData } = await supabase.auth.getUser()
  const hoje = new Date().toISOString().slice(0, 10)
  const criado_por = userData.user?.id ?? null

  const { error: pagamentoErr } = await supabase.from('lancamentos').insert({
    clube_id: clubeId, acerto_id: acertoId, tipo: 'pagamento', natureza: 'credito', valor,
    descricao: 'Descontado da Caução', data_lancamento: hoje,
    origem: 'suporte', status: null, criado_por,
  })
  if (pagamentoErr) throw pagamentoErr

  const { error: caucaoErr } = await supabase.from('lancamentos').insert({
    clube_id: clubeId, tipo: 'caucao', natureza: 'debito', valor,
    descricao: 'Acerto não pago', data_lancamento: dataPeriodo,
    origem: 'suporte', status: 'pago', criado_por,
  })
  if (caucaoErr) throw caucaoErr

  const { data: clube, error: clubeErr } = await supabase.from('clubs').select('caucao_atual').eq('id', clubeId).single()
  if (clubeErr) throw clubeErr
  const { error: updErr } = await supabase.from('clubs').update({ caucao_atual: (clube.caucao_atual ?? 0) - valor }).eq('id', clubeId)
  if (updErr) throw updErr
}

// "Rollover": isenção de multa negociada pros dois lados — Cássio, em
// áudio: "o rollover é a opção dos dois lados, da negociação optarem por
// rolar dívida pra próxima semana sem nenhum problema... o acerto dele não
// está pendendo, ele não vai ter multa, não tem nada, ele só passou pra
// próxima semana". A Diferença em si NÃO precisa de nenhuma ação pra
// carregar pro próximo Acerto — isso já é automático (ver
// buscarSaldoArrastado em lib/acertos-engine.ts), inclusive a multa quando
// o clube tem Regra cadastrada. Rollover só marca esse período específico
// como isento dessa multa automática — sem criar lançamento nenhum.
export async function rolloverAcerto(acertoId: string): Promise<void> {
  const { error } = await supabase.from('acertos').update({ rollover_sem_multa: true }).eq('id', acertoId)
  if (error) throw error
}

// `AcertoPagamento.diferenca` (valor_acerto + valor_pago) é sempre guardado
// do ponto de vista do CLUBE — mesmo sinal usado em todo o resto do app
// (totais.valor_acerto em AcertosView etc): positivo = o clube vai receber,
// negativo = o clube precisa pagar. O Suporte usa esse número direto (é
// literalmente a visão do clube). O Financeiro pensa do ponto de vista da
// liga — o oposto: o que o clube recebe é o que a liga paga, e vice-versa —
// então passa por `diferencaDaLiga` antes de exibir/colorir. Com isso,
// `corDiferenca` fica uma função só, sem parâmetro de perspectiva: positivo
// é sempre azul (o lado de quem está olhando vai receber), negativo é
// sempre vermelho (precisa pagar) — quem muda é o número que cada tela passa.
export type CorDiferenca = 'quitado' | 'azul' | 'vermelho'

export function corDiferenca(diferenca: number): CorDiferenca {
  if (Math.abs(diferenca) < 0.005) return 'quitado'
  return diferenca > 0 ? 'azul' : 'vermelho'
}

// Espelha a Diferença do clube (Suporte) pra visão da liga (Financeiro) —
// confirmado pelo Cássio: sinal E cor precisam ser diferentes entre as duas
// telas pro mesmo Acerto, porque representam lados opostos da mesma conta.
export function diferencaDaLiga(diferencaDoClube: number): number {
  return -diferencaDoClube
}

export interface ImportResumo {
  id: string
  file_name: string
  period_start: string
  period_end: string
  // Quando o import foi de fato feito na Central de Importação — diferente
  // de period_start/period_end, que é a semana que os DADOS cobrem. Usado só
  // pro filtro "Data do import" (achar o import pela data que foi subido,
  // não pela semana que ele representa).
  created_at: string
  // Carimbo da Conferência do App (ver lib/conferencia.ts) — quando o
  // Suporte confirmou que Rake/Ganhos batem com o que vê direto na
  // plataforma. null = ainda não conferiu essa semana.
  conferido_em: string | null
}

// Últimos imports com Acerto calculado — só esses fazem sentido pra
// Controle de Pagamentos/Cobrança (sem acerto calculado não tem o que cobrar).
// Limite mais alto que o normal (500) de propósito: o filtro de Data do
// Import precisa conseguir achar imports mais antigos, não só os recentes.
export async function buscarImportsComAcerto(): Promise<ImportResumo[]> {
  const { data } = await supabase
    .from('imports')
    .select('id, file_name, period_start, period_end, created_at, conferido_em')
    .in('status', ['acertos_calculados', 'parcial'])
    .order('period_start', { ascending: false })
    .limit(500)
  return (data ?? []) as ImportResumo[]
}

export interface PeriodoPagamento {
  inicio: string
  fim: string
}

// Uma Liga = um import por semana — buscarImportsComAcerto (acima) traz um
// registro por import, então a mesma semana aparecia repetida no seletor
// (uma vez por Liga). Controle de Pagamentos/Cobrança pedem pra olhar a
// semana inteira, não uma Liga isolada — aqui agrupa por period_end e some
// as duplicatas, cada semana aparece 1 vez só.
export async function buscarPeriodosComAcerto(): Promise<PeriodoPagamento[]> {
  const { data } = await supabase
    .from('imports')
    .select('period_start, period_end')
    .in('status', ['acertos_calculados', 'parcial'])
    .not('period_end', 'is', null)
    .order('period_end', { ascending: false })
    .limit(500)
  const vistos = new Set<string>()
  const lista: PeriodoPagamento[] = []
  for (const row of (data ?? []) as { period_start: string | null; period_end: string }[]) {
    if (vistos.has(row.period_end)) continue
    vistos.add(row.period_end)
    lista.push({ inicio: row.period_start ?? row.period_end, fim: row.period_end })
  }
  return lista
}

// Mesma lógica de buscarPagamentosPorImport, só que pra TODOS os imports
// (todas as Ligas) da mesma semana de uma vez, não um import isolado —
// junta os club_id de cada Liga numa lista só de Acertos da semana.
export async function buscarPagamentosPorPeriodo(periodoInicio: string, periodoFim: string): Promise<AcertoPagamento[]> {
  const { data: importsData } = await supabase.from('imports').select('id').eq('period_end', periodoFim)
  const importIds = (importsData ?? []).map((i) => i.id as string)
  if (importIds.length === 0) return []

  const { data: acertos } = await supabase
    .from('acertos')
    .select('id, import_id, club_id, club_external_id, club_name, valor_acerto, bilhetes, indicacao_valor, rake_total, dividas_valor')
    .in('import_id', importIds)
    .order('club_name')

  const lista = (acertos ?? []) as AcertoCompletoRow[]
  if (lista.length === 0) return []

  const clubIds = [...new Set(lista.map((a) => a.club_id).filter((id): id is string => !!id))]

  const [{ data: pagamentosData }, { valorAcertoPorId, extraPorClube }, antecipacaoRows, caucaoRows, { data: clubesData }] = await Promise.all([
    supabase
      .from('lancamentos')
      .select('id, acerto_id, natureza, valor, data_lancamento, pago_crypto')
      .in('acerto_id', lista.map((a) => a.id))
      .eq('tipo', 'pagamento')
      // Conta só o lado Suporte, não o par da Genia — senão um Pagamento já
      // conciliado (que tem os dois lados com o mesmo acerto_id) dobra o
      // Valor Pago (achado no CHIP COIN: 2 Envios de -677,97 pro mesmo
      // Pagamento). Mesma regra já usada em buscarAntecipacaoEnvios.
      .eq('origem', 'suporte')
      .order('data_lancamento', { ascending: true }),
    valorAcertoCompletoPorRow(lista, periodoInicio, periodoFim),
    buscarAntecipacaoEnvios(clubIds, periodoInicio, periodoFim),
    buscarCaucaoDoPeriodo(clubIds, periodoInicio, periodoFim),
    clubIds.length > 0 ? supabase.from('clubs').select('id, projeto, crypto_rebate_pct').in('id', clubIds) : Promise.resolve({ data: [] }),
  ])
  const projetoPorClube = new Map((clubesData ?? []).map((c) => [c.id as string, c.projeto as string | null]))
  const pctCryptoPorClube = new Map((clubesData ?? []).map((c) => [c.id as string, (c.crypto_rebate_pct as number | null) ?? 0]))
  const caucaoPorClube = caucaoLancadaPorClube(caucaoRows)

  const listaCompleta: AcertoRow[] = lista.map((a) => ({ ...a, valor_acerto: valorAcertoPorId.get(a.id) ?? a.valor_acerto }))
  const clubIdPorAcertoId = new Map(lista.map((a) => [a.id, a.club_id]))
  const acertoIdPorClube = new Map(lista.filter((a) => a.club_id).map((a) => [a.club_id as string, a.id]))

  const pagamentos: PagamentoRow[] = [
    ...((pagamentosData ?? []) as PagamentoRow[]).map((p) => ({ ...p, tipo: 'pagamento' as const })),
    ...converterParaEnvios(antecipacaoRows, acertoIdPorClube, 'antecipacao'),
  ].sort((a, b) => a.data_lancamento.localeCompare(b.data_lancamento))

  const resultado = agregarPagamentos(listaCompleta, pagamentos, pctCryptoPorClube)
  return resultado.map((r) => {
    const clubId = clubIdPorAcertoId.get(r.acerto_id)
    return {
      ...r,
      club_id: clubId ?? null,
      extra: clubId ? extraPorClube.get(clubId) ?? 0 : 0,
      caucaoLancada: clubId ? caucaoPorClube.get(clubId) ?? 0 : 0,
      projeto: clubId ? projetoPorClube.get(clubId) ?? null : null,
    }
  })
}
