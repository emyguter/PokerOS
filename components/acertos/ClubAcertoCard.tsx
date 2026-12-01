'use client'
import { useState, useEffect } from 'react'
import { X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useI18n } from '@/lib/i18n'
import { getLayoutDoClube, resolverLayout, calcularTotalAcerto, corrigirValorCrypto, type CampoAcerto, type CampoResolvido } from '@/lib/relatorio-acerto'
import { getDividasAcertoDoClube, type ItemDividaAcerto } from '@/lib/dividas'
import { getVinculosAcerto, getIndicacoes, getAgenteVinculado } from '@/lib/cadastro-api'
import { calcularIndicacao, buscarPendenciasEAntecipacaoAoVivo, buscarMultaAtual, buscarAcertoComoAgente, buscarRakebackAgentesPorClube, type AcertoComoAgenteLinha } from '@/lib/acertos-engine'
import { buscarDividaPagaComRake, calcularAcertoPagoComRake, type DividaPagaComRake } from '@/lib/acerto-rake'

export interface AcertoCard {
  id: string
  import_id: string
  club_id: string | null
  club_name: string
  club_external_id: string
  settlement_type: string
  valor_acerto: number
  rake_mtt: number
  rake_cash: number
  rake_total: number
  player_result: number
  fee_calculado: number
  fee_mtt_valor: number
  fee_cash_valor: number
  fee_operacional_valor: number
  fee_spinup_valor: number
  taxa_liga_valor: number
  taxa_cash_pct_aplicada: number | null
  // % de Fee MTT de verdade aplicada nesse Acerto (gravada no cálculo, ver
  // lib/acertos-engine.ts) — em taxa_dinamica a Fee vem de Regra (SE/ENTÃO),
  // não do cadastro fixo do clube (club.fee_mtt_pct fica null), então mostrar
  // o % lendo o cadastro ao vivo (como a linha de Taxa Cash fazia antes desse
  // campo existir) sempre dava "0,00%" mesmo com Fee de verdade cobrada
  // (achado no caso LS HS club: Fee MTT mostrando 0,00% com ~15% cobrado de
  // verdade). Mesmo padrão que taxa_cash_pct_aplicada já resolvia.
  fee_mtt_pct_aplicado: number | null
  rebate_calculado: number
  bilhetes: number
  indicacao_valor: number
  // Cotação do cadastro do clube usada no momento do cálculo — null em
  // Acertos calculados antes dessa coluna existir (cai pro valor ao vivo de
  // clubs.cotacao como fallback, ver totalConvertido abaixo).
  cotacao: number | null
  // Dívida/Acordo já embutido nesse Acerto no momento do cálculo (ver
  // acertosComExtras em lib/acertos-engine.ts) — usado no Total em vez de
  // somar `dividasItens` ao vivo, que a essa altura já está marcado pago/
  // quitado (ver getDividasAcertoDoClube) e não aparece mais na consulta.
  dividas_valor: number
}

interface Props {
  acerto: AcertoCard
  ligaNome: string
  periodStart: string
  periodEnd: string
  onClose: () => void
  // Escopo de clubes que esse login pode ver (ver resolverClubesVisiveis,
  // lib/acesso-hierarquia.ts) — null/omitido = sem restrição (Suporte,
  // ArvoreAcertosView). Login de Liga só vê os clubes da própria Liga: um
  // clube vinculado que pertence a OUTRA Liga fica de fora da soma
  // "Acerto R$" combinada, pra não misturar o total das duas Ligas (pedido
  // do Cássio: "quando a ORION for olhar seus totais, não se confunda
  // acrescentando o valor de outra liga"). Login de Clube já vem com os dois
  // vinculados no escopo (resolverClubesVisiveis cobre isso), então continua
  // vendo a soma normalmente.
  clubeIdsVisiveis?: string[] | null
}

interface ClubSettings {
  fee_mtt_pct: number | null
  taxa_op_pct: number | null
  taxa_op_ativo: boolean
  spinup_pct: number | null
  security: number | null
  wtr4_semanas_manual: number | null
  crypto_rebate_pct: number | null
  moeda: string | null
  cotacao: number | null
  moeda_conversao: string | null
  leagues: { taxa_app_pct: number | null } | null
  plataformas: { nome: string } | null
}

interface LancamentoCard {
  id: string
  tipo: string
  natureza: 'credito' | 'debito'
  valor: number
  descricao: string | null
}

// 1 linha do grupo de Clube Vinculado (ver lib/cadastro-api.ts) — o Acerto
// desse MESMO período de cada clube que aponta pra (ou é) a mesma âncora.
interface AcertoGrupoRow {
  club_id: string
  club_name: string
  import_id: string
  rake_mtt: number
  rake_cash: number
  rake_total: number
  player_result: number
  fee_calculado: number
  fee_mtt_valor: number
  fee_cash_valor: number
  fee_operacional_valor: number
  fee_spinup_valor: number
  taxa_liga_valor: number
  bilhetes: number
  indicacao_valor: number
  rebate_calculado: number
  valor_acerto: number
  cotacao: number | null
  dividas_valor: number
}

interface ExtrasClube {
  security: number
  lancamentos: LancamentoCard[]
  pendenciasAntecipacao: number
}

const fmt = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtPct = (n: number | null) => (n ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function formatPeriodo(start: string, end: string) {
  if (!start) return '—'
  const s = new Date(start + 'T00:00:00')
  const e = end ? new Date(end + 'T00:00:00') : null
  const fmtD = (d: Date) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  const fmtFull = (d: Date) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
  return e ? `${fmtD(s)} a ${fmtFull(e)}` : fmtFull(s)
}

function Linha({ label, value, editable, onCommit }: { label: string; value: number; editable?: boolean; onCommit?: (v: number) => void }) {
  return (
    <div className="flex items-center justify-between py-1.5 px-3 text-sm">
      <span className="text-gray-400">{label}</span>
      {editable ? (
        <input
          type="number"
          step="any"
          defaultValue={value}
          onBlur={(e) => onCommit?.(Number(e.target.value) || 0)}
          className="w-28 text-right bg-surface border border-white/10 rounded px-2 py-0.5 text-white text-sm focus:outline-none focus:border-gold/50"
        />
      ) : (
        <span className="text-white font-medium">{fmt(value)}</span>
      )}
    </div>
  )
}

async function buscarExtrasClube(clubeId: string, periodStart: string, periodEnd: string): Promise<ExtrasClube> {
  const [{ data: clubeData }, { data: lancData }, pendenciasPorClube] = await Promise.all([
    supabase.from('clubs').select('security').eq('id', clubeId).maybeSingle(),
    supabase
      .from('lancamentos')
      .select('id, tipo, natureza, valor, descricao')
      .eq('clube_id', clubeId)
      .in('origem', ['suporte', 'seguranca'])
      .neq('tipo', 'caucao')
      .neq('tipo', 'antecipacao')
      // Pagamento já quita o Acerto certo pelo acerto_id vinculado (ver
      // agregarPagamentos em lib/pagamentos.ts) — contar aqui de novo dobra
      // o valor se a data cair dentro da janela dessa semana (achado no
      // CHIP COIN: pagamento que fechou a semana anterior "vazando" pra cá).
      .neq('tipo', 'pagamento')
      // Só conta no Acerto depois de Liberado (pedido do Cássio) — antes
      // disso é só um lançamento pendente na tela de Lançamento.
      .eq('liberado', true)
      .gte('data_lancamento', periodStart)
      .lte('data_lancamento', periodEnd || periodStart),
    buscarPendenciasEAntecipacaoAoVivo([clubeId], periodStart, periodEnd || periodStart),
  ])
  return {
    security: (clubeData?.security as number | null) ?? 0,
    lancamentos: (lancData ?? []) as LancamentoCard[],
    pendenciasAntecipacao: pendenciasPorClube.get(clubeId) ?? 0,
  }
}

export function ClubAcertoCard({ acerto, ligaNome, periodStart, periodEnd, onClose, clubeIdsVisiveis = null }: Props) {
  const { t } = useI18n()
  const [club, setClub] = useState<ClubSettings | null>(null)
  const [wtr, setWtr] = useState<number | null>(null)
  const [lancamentos, setLancamentos] = useState<LancamentoCard[]>([])
  const [dividasItens, setDividasItens] = useState<ItemDividaAcerto[]>([])
  const [pendenciasLive, setPendenciasLive] = useState(0)
  const [multaLive, setMultaLive] = useState<{ valor: number; pct: number } | null>(null)
  const [rakebackAgentesLive, setRakebackAgentesLive] = useState(0)
  const [layout, setLayout] = useState<CampoResolvido[]>(() => resolverLayout(null))
  // Clube Vinculado (mesmo clube em outra plataforma, ex: ClubGG + Sul HG) —
  // esse card ("Common Settlement / Acerto Geral") é o único lugar que soma
  // os dois, pedido explícito do Cássio (o Resumo de Acertos continua
  // mostrando cada plataforma separada). `outrosMembros`: quem mais tá no
  // mesmo grupo, sem o clube que abriu o card.
  const [outrosMembros, setOutrosMembros] = useState<{ id: string; nome: string; plataformaNome: string; ligaNome: string }[]>([])
  const [acertosGrupo, setAcertosGrupo] = useState<AcertoGrupoRow[]>([])
  const [extrasPorClube, setExtrasPorClube] = useState<Map<string, ExtrasClube>>(new Map())
  const [rakebackAgentesGrupo, setRakebackAgentesGrupo] = useState<Map<string, number>>(new Map())
  // Moeda de cada membro do grupo (ver totaisPorMembro abaixo) — achado no
  // caso CAZZINO (USD) + Believe Poker 3 (BRL): a soma do Acerto combinado
  // não pode misturar moeda crua, cada membro precisa converter pro BRL
  // antes de entrar na soma (confirmado pelo Cássio).
  const [moedaPorClube, setMoedaPorClube] = useState<Map<string, { moeda_conversao: string | null; cotacao: number | null }>>(new Map())
  const [indicacoesDetalhe, setIndicacoesDetalhe] = useState<{ nome: string; pct: number; valor: number }[]>([])
  // Esse clube também é, na vida real, um Agente/Super Agente em outro
  // Clube/Liga (ver clubs.agente_vinculado_id, lib/cadastro-api.ts) — caso
  // "GetStar": clube na Liga Particular + Orion, Super Agente no
  // SulHomeGaming. O Acerto dele como Agente entra no "Total do Grupo
  // Econômico" no fim do card (pedido do Cássio: "não sei como dizer que ele
  // é um agente"), sem se misturar com o Total (Clube + Vinculado) de cima.
  const [agenteVinculado, setAgenteVinculado] = useState<{ id: string; nome: string } | null>(null)
  const [acertoComoAgente, setAcertoComoAgente] = useState<{ nome: string; linhas: AcertoComoAgenteLinha[]; total: number } | null>(null)
  // Clube "Pago com Rake" (ver lib/acerto-rake.ts) — layout obrigatoriamente
  // diferente, pedido do Cássio: qualquer clube com uma Dívida Simples ativa,
  // "Pagar com Rake" ligado e % Rakeback preenchido vira esse card de 2
  // partes em vez do card tradicional. Sem campo novo no cadastro do clube —
  // os campos (% Rakeback, Pagamento Mínimo) já existem no cadastro da
  // Dívida ("mantém lá", pedido do Cássio).
  const [dividaRake, setDividaRake] = useState<DividaPagaComRake | null>(null)

  useEffect(() => {
    if (acerto.club_id) {
      supabase.from('clubs').select('fee_mtt_pct, taxa_op_pct, taxa_op_ativo, spinup_pct, security, wtr4_semanas_manual, crypto_rebate_pct, moeda, cotacao, moeda_conversao, leagues(taxa_app_pct), plataformas(nome)').eq('id', acerto.club_id).maybeSingle()
        .then(({ data }) => setClub(data as unknown as ClubSettings))
    }
  }, [acerto.club_id])

  useEffect(() => {
    buscarDividaPagaComRake(acerto.club_id).then(setDividaRake)
  }, [acerto.club_id])

  useEffect(() => {
    if (!acerto.club_id) { setAgenteVinculado(null); setAcertoComoAgente(null); return }
    getAgenteVinculado(acerto.club_id).then((a) => {
      setAgenteVinculado(a)
      if (!a) { setAcertoComoAgente(null); return }
      buscarAcertoComoAgente(a.id, periodEnd || periodStart).then(setAcertoComoAgente)
    })
  }, [acerto.club_id, periodStart, periodEnd])

  useEffect(() => {
    // Win to Rake das últimas 4 semanas: média de (Ganhos de Cash / Rake
    // Cash) dos últimos 4 acertos desse clube, incluindo o período atual —
    // WtR é métrica de cash game (confirmado pelo Cássio), não usa os totais
    // (que misturam MTT/SpinUp). Mesma regra de prioridade do motor
    // (lib/acertos-engine.ts): o WtR 4 Semanas manual só entra como
    // tapa-buraco enquanto não tem 4 acertos reais — assim o card nunca
    // mostra um número diferente do que decidiu a faixa de taxa. Não soma
    // com o clube vinculado — WtR é uma razão, não um valor em R$, e cada
    // plataforma tem o rake dela própria.
    supabase
      .from('acertos')
      .select('player_result_cash, rake_cash, created_at, imports(period_start)')
      .eq('club_external_id', acerto.club_external_id)
      .order('imports(period_start)', { ascending: false })
      .order('created_at', { ascending: false })
      .then(({ data }) => {
        const rows = (data ?? []) as unknown as { player_result_cash: number; rake_cash: number; imports: { period_start: string | null } | null }[]
        // Um clube pode ter mais de um Acerto pra MESMA semana (import
        // duplicado, reimportação que não substituiu a existente) — sem
        // isso, contava a mesma semana várias vezes em vez de 4 semanas de
        // verdade (achado no caso Liga H&H). Mantém só o mais recente
        // (created_at) de cada semana, até 4 semanas distintas.
        const semanasVistas = new Set<string>()
        const deduped: { player_result_cash: number; rake_cash: number }[] = []
        for (const r of rows) {
          const periodo = r.imports?.period_start ?? ''
          if (semanasVistas.has(periodo)) continue
          semanasVistas.add(periodo)
          deduped.push(r)
          if (deduped.length === 4) break
        }
        const validos = deduped.filter((r) => r.rake_cash)
        if (validos.length < 4 && club?.wtr4_semanas_manual != null) { setWtr(club.wtr4_semanas_manual); return }
        if (validos.length === 0) { setWtr(null); return }
        // Razão das somas (mesma fórmula de lib/acertos-engine.ts): soma
        // Ganhos e soma Rake das semanas primeiro, divide os totais uma vez
        // só — não é a média de cada razão semanal.
        const somaGanhos = validos.reduce((s, r) => s + r.player_result_cash, 0)
        const somaRake = validos.reduce((s, r) => s + r.rake_cash, 0)
        setWtr(somaRake ? somaGanhos / somaRake : null)
      })
  }, [acerto.club_external_id, club])

  useEffect(() => {
    // Bônus/promoção/pagamento lançados na tela de Lançamento, no mesmo
    // período desse acerto — pra fechar o card "completo" que o Cássio
    // pediu, não só o cálculo automático de rake. Caução fica de fora de
    // propósito: vive só no extrato dela mesma (e alimenta o Stoploss) —
    // misturar com o Acerto semanal de rake bagunça as duas contas.
    // Antecipação também fica de fora: já entra separado na linha
    // "Pendências / Antecipação" (soma das Antecipações conciliadas) —
    // contar aqui também dobraria o valor. Financeiro (origem "genia")
    // também fica de fora — é só a conferência interna do que o Suporte já
    // lançou (ver Conciliação); contar os dois dobra o valor (mesma regra do
    // ExtratoView e da AcertosView).
    if (!acerto.club_id || !periodStart) { setLancamentos([]); return }
    supabase
      .from('lancamentos')
      .select('id, tipo, natureza, valor, descricao')
      .eq('clube_id', acerto.club_id)
      .in('origem', ['suporte', 'seguranca'])
      .neq('tipo', 'caucao')
      .neq('tipo', 'antecipacao')
      // Pagamento já quita o Acerto certo pelo acerto_id vinculado — contar
      // aqui de novo dobra o valor quando a data cai dentro da janela dessa
      // semana (ver mesmo comentário em buscarExtrasClube acima).
      .neq('tipo', 'pagamento')
      // Só conta no Acerto depois de Liberado (pedido do Cássio) — antes
      // disso é só um lançamento pendente na tela de Lançamento.
      .eq('liberado', true)
      .gte('data_lancamento', periodStart)
      .lte('data_lancamento', periodEnd || periodStart)
      .then(({ data }) => setLancamentos(data ?? []))
  }, [acerto.club_id, periodStart, periodEnd])

  useEffect(() => {
    // Ao vivo, não a foto gravada em acerto.pendencias_antecipacao (que só
    // reflete o que existia quando o Acerto foi calculado/recalculado pela
    // última vez) — achado pelo Cássio no caso AMORIM PLUS: uma Antecipação
    // lançada e conciliada DEPOIS do último cálculo não aparecia aqui até
    // alguém clicar em "Recalcular". Também inclui a Diferença arrastada +
    // multa automática de períodos anteriores não pagos (buscarSaldoArrastado,
    // lib/acertos-engine.ts). Reconsultada toda vez que o card abre.
    if (!acerto.club_id || !periodStart) return
    buscarPendenciasEAntecipacaoAoVivo([acerto.club_id], periodStart, periodEnd || periodStart)
      .then((mapa) => setPendenciasLive(mapa.get(acerto.club_id as string) ?? 0))
      // Sem isso, um erro aqui (ex: falha numa das consultas de
      // buscarSaldoArrastado) ficava mudo — a Promise rejeitava, o
      // .then() nunca rodava, e o card continuava mostrando 0,00 (o
      // valor inicial do useState) como se estivesse tudo certo, sem
      // nenhum sinal de que o cálculo não completou.
      .catch((err) => console.error('Erro ao buscar Pendências/Antecipação ao vivo:', err))
  }, [acerto.club_id, periodStart, periodEnd])

  useEffect(() => {
    // Multa numa linha própria, separada de Pendências/Antecipação — pedido
    // do Cássio (mockup "Sun's PokerClub3": "Pendências/Antecipação" e
    // "Multa Atraso Acerto" aparecem como 2 linhas distintas, cada uma com
    // seu valor). O valor da multa já está embutido dentro de pendenciasLive
    // (buscarSaldoArrastado soma ela no saldo corrido) — isso aqui só busca o
    // detalhe (% vigente + R$) pra exibir, sem mudar o Total nem gravar nada.
    if (!acerto.club_id || !periodStart) { setMultaLive(null); return }
    buscarMultaAtual([acerto.club_id], periodEnd || periodStart)
      .then((mapa) => setMultaLive(mapa.get(acerto.club_id as string) ?? null))
      .catch((err) => { console.error('Erro ao buscar Multa Atraso Acerto ao vivo:', err); setMultaLive(null) })
  }, [acerto.club_id, periodStart, periodEnd])

  useEffect(() => {
    // Quanto esse clube deve pagar de rakeback pra sua rede de Agentes/Super
    // Agentes nesse import (ver campo opcional 'rakeback_agentes' do Layout
    // do Acerto) — só maior que 0 em clubes "só rateio" tipo Sul Home Game,
    // que não têm cobrança de clube nenhuma, só repasse de rakeback.
    if (!acerto.club_id) { setRakebackAgentesLive(0); return }
    buscarRakebackAgentesPorClube([{ clubeId: acerto.club_id, importId: acerto.import_id }])
      .then((mapa) => setRakebackAgentesLive(mapa.get(`${acerto.club_id}:${acerto.import_id}`) ?? 0))
      .catch((err) => { console.error('Erro ao buscar Rakeback Agentes ao vivo:', err); setRakebackAgentesLive(0) })
  }, [acerto.club_id, acerto.import_id])

  useEffect(() => {
    // Parcela de Acordo em aberto (ou dívida Simples ativa) desse clube
    // também reduz o Acerto — continua entrando toda semana até o Suporte
    // marcar como paga em Dívidas e Acordos.
    if (!acerto.club_id || !periodStart) { setDividasItens([]); return }
    getDividasAcertoDoClube(acerto.club_id, periodEnd || periodStart, acerto.rake_total).then(setDividasItens)
  }, [acerto.club_id, periodStart, periodEnd, acerto.rake_total])

  useEffect(() => {
    // Regra de Layout do Acerto vinculada ao clube (se tiver) — decide só
    // quais linhas aparecem e em que ordem. Sem regra vinculada, fica no
    // padrão que o card sempre teve (já é o valor inicial do state).
    if (!acerto.club_id) return
    getLayoutDoClube(acerto.club_id).then(setLayout)
  }, [acerto.club_id])


  useEffect(() => {
    const clubeId = acerto.club_id
    if (!clubeId) { setOutrosMembros([]); return }
    ;(async () => {
      try {
        // Pedido do Cássio: o clube VINCULADO (quem tem
        // vinculo_acerto_grupo_id preenchido, apontando pra outro clube) não
        // aparece agrupado no card — só o clube PRINCIPAL (a âncora, ver
        // lib/cadastro-api.ts) mostra o grupo combinado. Vale sempre, pra
        // QUALQUER login (inclusive Suporte/Admin) — "qualquer um que olhar
        // precisa saber quem é o principal e quem é o vinculado", não só o
        // login do próprio clube. Checa isso ANTES de buscar os vínculos —
        // se for o caso, nem busca, já fica como se não tivesse vínculo
        // nenhum (mesmo comportamento de um clube solto).
        const { data: clubeData } = await supabase.from('clubs').select('vinculo_acerto_grupo_id').eq('id', clubeId).maybeSingle()
        if (clubeData?.vinculo_acerto_grupo_id != null) { setOutrosMembros([]); return }
        const membros = await getVinculosAcerto(clubeId)
        // Login de Liga (clubeIdsVisiveis restrito) não vê o vinculado de
        // outra Liga combinado no total — ver comentário do Props acima.
        setOutrosMembros(clubeIdsVisiveis ? membros.filter((m) => clubeIdsVisiveis.includes(m.id)) : membros)
      } catch {
        setOutrosMembros([])
      }
    })()
  }, [acerto.club_id, clubeIdsVisiveis])

  useEffect(() => {
    // Quebra "Indicação" por clube indicado (pedido do Cássio, mesmo formato
    // da planilha de referência: "Referência 3% CHIP COIN" / "Referência 3%
    // LEGENDS", cada indicação numa linha própria em vez de somar tudo numa
    // só). O valor de cada linha é calculado sobre o rake do CLUBE INDICADO
    // nesse mesmo período (mesma fórmula do motor, calcularIndicacao) — usa
    // o % cadastrado hoje, não o histórico de quando o Acerto foi calculado
    // (mesma simplificação já usada nos outros % do card).
    if (!acerto.club_id || !periodEnd) { setIndicacoesDetalhe([]); return }
    let cancelado = false
    ;(async () => {
      const linhas = await getIndicacoes(acerto.club_id!).catch(() => [])
      if (linhas.length === 0) { if (!cancelado) setIndicacoesDetalhe([]); return }
      const { data: importsData } = await supabase.from('imports').select('id').eq('period_end', periodEnd)
      const importIds = (importsData ?? []).map((i) => i.id as string)
      const { data: acertosIndicados } = importIds.length > 0
        ? await supabase.from('acertos').select('club_id, rake_total').in('club_id', linhas.map((l) => l.club_indicado_id)).in('import_id', importIds)
        : { data: [] }
      const rakePorClube = new Map((acertosIndicados ?? []).map((a) => [a.club_id as string, a.rake_total as number]))
      if (cancelado) return
      setIndicacoesDetalhe(linhas.map((l) => ({
        nome: l.nome,
        pct: l.taxaIndicacaoPct,
        valor: calcularIndicacao(l.taxaIndicacaoPct, rakePorClube.get(l.club_indicado_id) ?? 0),
      })))
    })()
    return () => { cancelado = true }
  }, [acerto.club_id, periodEnd])

  const idsGrupo = acerto.club_id && outrosMembros.length > 0 ? [acerto.club_id, ...outrosMembros.map((m) => m.id)] : []
  const idsGrupoChave = idsGrupo.join(',')

  useEffect(() => {
    if (idsGrupo.length === 0 || !periodEnd) { setAcertosGrupo([]); setExtrasPorClube(new Map()); setMoedaPorClube(new Map()); return }
    let cancelado = false
    ;(async () => {
      const { data: importsData } = await supabase.from('imports').select('id').eq('period_end', periodEnd)
      const importIds = (importsData ?? []).map((i) => i.id as string)
      if (importIds.length === 0) { if (!cancelado) { setAcertosGrupo([]); setExtrasPorClube(new Map()); setRakebackAgentesGrupo(new Map()); setMoedaPorClube(new Map()) }; return }
      const [{ data }, { data: clubesData }] = await Promise.all([
        supabase
          .from('acertos')
          .select('club_id, club_name, import_id, rake_mtt, rake_cash, rake_total, player_result, fee_calculado, fee_mtt_valor, fee_cash_valor, fee_operacional_valor, fee_spinup_valor, taxa_liga_valor, bilhetes, indicacao_valor, rebate_calculado, valor_acerto, cotacao, dividas_valor')
          .in('club_id', idsGrupo)
          .in('import_id', importIds),
        supabase.from('clubs').select('id, moeda_conversao, cotacao').in('id', idsGrupo),
      ])
      const linhas = (data ?? []) as AcertoGrupoRow[]
      const [extras, rakebackAgentes] = await Promise.all([
        Promise.all(linhas.map(async (r) => [r.club_id, await buscarExtrasClube(r.club_id, periodStart, periodEnd)] as const)),
        buscarRakebackAgentesPorClube(linhas.map((r) => ({ clubeId: r.club_id, importId: r.import_id }))),
      ])
      if (cancelado) return
      setAcertosGrupo(linhas)
      setExtrasPorClube(new Map(extras))
      setRakebackAgentesGrupo(rakebackAgentes)
      setMoedaPorClube(new Map(((clubesData ?? []) as { id: string; moeda_conversao: string | null; cotacao: number | null }[]).map((c) => [c.id, { moeda_conversao: c.moeda_conversao, cotacao: c.cotacao }])))
    })()
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsGrupoChave, periodStart, periodEnd])

  // Card "agrupa" (mostra a quebra por clube vinculado + Total combinado)
  // sempre que o clube TEM vínculo cadastrado E visível pro login atual
  // (outrosMembros já vem filtrado por clubeIdsVisiveis) — mesmo que o outro
  // membro não tenha Acerto nessa semana (não jogou), ele ainda aparece na
  // quebra com R$0, em vez de sumir da tela (pedido do Cássio, achado no
  // caso PIXGAME/Liga Particular + PIXGAME/Orion).
  //
  // IMPORTANTE (achado com a planilha de referência GG-Poker 2 + G G Poker):
  // o corpo do card (Rake, Ganhos/Perdas, Taxas, Lançamentos etc.) mostra
  // SEMPRE só os números do PRÓPRIO clube que abriu o card, nunca somado com
  // o vinculado — cada Liga precisa ver os próprios números "puros" na tela
  // toda, não só no Total. A soma só acontece em dois lugares específicos,
  // de propósito: (1) "Total {próprio clube}" logo abaixo do corpo (2) o
  // Total geral lá embaixo, que soma "Total {próprio clube}" + "Acerto R$
  // {cada vinculado} [{Liga dele}]" — são os "2 totais" que o Cássio pediu:
  // um só da própria Liga, outro considerando a Liga do vinculado também.
  const agrupado = outrosMembros.length > 0

  const rakeMtt = acerto.rake_mtt
  const rakeCash = acerto.rake_cash
  const rakeTotal = acerto.rake_total
  const ganhos = acerto.player_result
  const feeCalculadoValor = acerto.fee_calculado
  const feeMttValor = acerto.fee_mtt_valor
  const feeCashValor = acerto.fee_cash_valor
  const feeOperacionalValor = acerto.fee_operacional_valor
  const feeSpinupValor = acerto.fee_spinup_valor
  const taxaLigaValor = acerto.taxa_liga_valor
  const bilhetesValor = acerto.bilhetes
  const pendenciasValor = pendenciasLive
  // Exibição da linha "Pendências/Antecipação": tira a Multa de dentro, já
  // que ela aparece numa linha PRÓPRIA logo abaixo (pedido do Cássio) — sem
  // isso, o mesmo valor da Multa aparecia contado nas duas linhas ao mesmo
  // tempo (113,77 com Multa embutida + -2,21 de novo na linha de Multa),
  // dando a impressão de dobrar, mesmo o Total somando certo só uma vez
  // (achado no All American: Pendências mostrava -112,77 e Multa -2,21,
  // quando a Pendência "pura" era -110,56). Só exibição — `pendenciasLive`
  // continua completo (com Multa) em calcularTotalAcerto, o Total não muda.
  const pendenciasDisplay = multaLive ? pendenciasValor - multaLive.valor : pendenciasValor
  const rebateCalculado = acerto.rebate_calculado
  const clubNameDisplay = acerto.club_name

  const lancamentosDisplay = lancamentos
  const dividasDisplay = dividasItens
  const security = club?.security ?? 0

  const rebateDisplay = -rebateCalculado
  const lancamentosLiquido = lancamentosDisplay.reduce((s, l) => s + (l.natureza === 'credito' ? l.valor : -l.valor), 0)
  // Vem da coluna gravada no cálculo do Acerto (ver AcertoCard.dividas_valor),
  // não de `dividasDisplay` (lista ao vivo) — a essa altura os itens já
  // foram marcados pagos/quitados (ver marcarDividasQuitadas), então a
  // consulta ao vivo já não os encontra mais; `dividasDisplay` continua
  // existindo só pra mostrar a quebra "Acordo · parcela N" enquanto o item
  // ainda estiver pendente (ver renderCampo, case 'dividas_acordos').
  const dividasTotal = acerto.dividas_valor
  // Soma ao vivo (% cadastrado hoje × rake atual de quem foi indicado, ver
  // indicacoesDetalhe acima) — achado pelo Cássio (CranberryFields): a linha
  // "Indicação" aparecia certa no card, mas o Total continuava usando
  // acerto.indicacao_valor, a "foto" gravada da última vez que o Acerto foi
  // calculado, que não inclui indicação cadastrada/alterada depois. Mesmo
  // padrão já usado pra Pendências/Antecipação (pendenciasLive).
  const indicacaoLive = indicacoesDetalhe.reduce((s, d) => s + d.valor, 0)

  // Taxa Operacional só entra se estiver LIGADA no cadastro do clube — mesmo
  // campo (taxa_op_ativo) já usado no card tradicional.
  const acertoRake = dividaRake
    ? calcularAcertoPagoComRake({
        divida: dividaRake,
        rakeTotal: acerto.rake_total,
        rakeMtt: acerto.rake_mtt,
        rakeCash: acerto.rake_cash,
        taxaMttValor: feeMttValor,
        taxaCashValor: acerto.fee_cash_valor,
        taxaSpinupValor: acerto.fee_spinup_valor,
        taxaOperacionalValor: club?.taxa_op_ativo ? acerto.fee_operacional_valor : null,
        ganhos: acerto.player_result,
        bilhetes: acerto.bilhetes,
        pendenciasAntecipacao: pendenciasLive,
        security,
        lancamentosLiquido,
        indicacaoValor: indicacaoLive,
      })
    : null

  // Cada clube do grupo tem seu próprio "Acerto R$" (o total que ele sozinho
  // teria) — mostrado como quebra logo acima do Total combinado, pedido do
  // Cássio (mesmo formato da planilha de referência: "Acerto R$ G G Poker
  // [ORION]" — o nome da LIGA de cada clube, não da plataforma, já que duas
  // plataformas do mesmo clube podem estar em Ligas diferentes). A soma dos
  // dois bate exatamente com o Total do card. Sempre lista TODOS os membros
  // do vínculo (o clube do card + outrosMembros, já filtrado por
  // clubeIdsVisiveis), não só os que têm linha em acertosGrupo — membro sem
  // Acerto nessa semana entra com total R$0 em vez de sumir da quebra.
  const totaisPorMembro = agrupado
    ? [
        { id: acerto.club_id as string, nomeCadastro: acerto.club_name, ligaNome },
        ...outrosMembros.map((m) => ({ id: m.id, nomeCadastro: m.nome, ligaNome: m.ligaNome })),
      ].map(({ id, nomeCadastro, ligaNome: ligaDoMembro }) => {
        const r = acertosGrupo.find((row) => row.club_id === id)
        if (!r) return { id, nome: nomeCadastro, ligaNome: ligaDoMembro, total: 0, totalConvertido: 0 }
        const extras = extrasPorClube.get(r.club_id)
        const lancLiquido = (extras?.lancamentos ?? []).reduce((s, l) => s + (l.natureza === 'credito' ? l.valor : -l.valor), 0)
        // Mesma troca de dividasTotal acima: lê a coluna gravada do membro
        // (r.dividas_valor), não `extras.dividasItens` ao vivo.
        const dividasT = r.dividas_valor
        // Indicação ao vivo (indicacaoLive) só existe pro PRÓPRIO clube do
        // card (indicacoesDetalhe busca só pra acerto.club_id) — pros demais
        // membros do grupo, cai pra r.indicacao_valor (foto do último
        // cálculo), mesma limitação de outros campos por-membro já aceita
        // no resto do card.
        const total = calcularTotalAcerto(r.valor_acerto, {
          bilhetes: r.bilhetes,
          pendenciasAntecipacao: extras?.pendenciasAntecipacao ?? 0,
          security: extras?.security ?? 0,
          indicacaoValor: id === acerto.club_id ? indicacaoLive : r.indicacao_valor,
          lancamentosLiquido: lancLiquido,
          dividasTotal: dividasT,
          rakebackAgentes: rakebackAgentesGrupo.get(`${r.club_id}:${r.import_id}`) ?? 0,
        })
        // Converte pra uma moeda comum (a moeda NATIVA do clube que abriu o
        // card) ANTES de somar no grupo — achado no caso CAZZINO (USD) +
        // Believe Poker 3 (BRL): sem isso, o Total combinado somava dólar cru
        // com real cru (confirmado pelo Cássio: "precisaria ver a cotação, e
        // calcular a soma do acerto cazzino em real e então somar com
        // believe"). Membro sem "Converter para" cadastrado (a maioria) já
        // está na moeda do grupo, `total` entra sem alteração.
        //
        // O PRÓPRIO clube do card NUNCA converte aqui, mesmo com "Converter
        // para" cadastrado — esse campo é só pra linha pessoal "Total
        // {moeda}" dele (ver totalConvertido mais abaixo), sem relação
        // nenhuma com o agrupamento; a moeda nativa dele (`total`, cru) É a
        // moeda comum do grupo por definição. Achado no caso Royal Star
        // (PEN, "Converter para" USD pra linha pessoal) + Royal All Star
        // (USD, "Converter para" PEN pra entrar no grupo): aplicar a
        // conversão pessoal do Royal Star também aqui somava USD (794,58)
        // com PEN (-861,73) — Total -67,16 em vez de ~1.919 (confirmado pelo
        // Cássio com a planilha de referência: "não entendi o total... era
        // pra dar 1919,08").
        const moeda = moedaPorClube.get(id)
        const cotacaoMembro = r.cotacao ?? moeda?.cotacao ?? null
        // Cotação agora é "1 {moeda do clube} vale quantos {moeda_conversao}"
        // (pedido do Cássio: mais natural com a moeda base sendo o dólar) —
        // multiplica em vez de dividir. Clubes já cadastrados antes dessa
        // mudança tiveram o valor migrado (ver migration), então continua
        // dando o mesmo resultado de sempre.
        const totalConvertido = id !== acerto.club_id && moeda?.moeda_conversao && cotacaoMembro ? total * cotacaoMembro : total
        return { id, nome: r.club_name, ligaNome: ligaDoMembro, total, totalConvertido }
      })
    : []

  // Total 1: só do PRÓPRIO clube (a Liga que abriu o card) — igual ao
  // "Total" de sempre pra quem não tem vínculo, só que agora calculado
  // sempre assim (agrupado ou não), já que o corpo do card acima nunca soma
  // o vinculado. Total 2 ("total" abaixo): soma esse com o de cada
  // vinculado — os "2 totais" que o Cássio pediu.
  const totalProprio = agrupado
    ? totaisPorMembro.find((m) => m.id === acerto.club_id)?.total ?? 0
    : calcularTotalAcerto(acerto.valor_acerto, {
        bilhetes: acerto.bilhetes,
        pendenciasAntecipacao: pendenciasLive,
        security,
        indicacaoValor: indicacaoLive,
        lancamentosLiquido,
        rakebackAgentes: rakebackAgentesLive,
        dividasTotal,
      })
  const outrosTotais = totaisPorMembro.filter((m) => m.id !== acerto.club_id)

  // Base já vem do motor (acerto.valor_acerto — certo pra cada
  // settlement_type, rebate já embutido quando é o caso) + tudo o mais que
  // compõe o Acerto de verdade. Nada pode ficar de fora (confirmado pelo
  // Cássio) — mesma fórmula usada na lista de Acertos e no Controle de
  // Pagamentos, pra nunca dar número diferente em lugares diferentes.
  // Agrupado: soma o totalConvertido (já em moeda comum, ver totaisPorMembro
  // acima) de cada clube do grupo — não dá mais pra somar `total` cru direto
  // quando os membros usam moedas diferentes. `totalProprio` (Total 1, "só
  // do próprio clube") continua na moeda NATIVA do clube — por isso, quando
  // algum membro precisa de conversão, Total 1 + soma dos "Acerto R$" não
  // bate mais centavo a centavo com Total 2 (esperado: são moedas
  // diferentes, não dá pra somar sem converter).
  const total = agrupado
    ? totaisPorMembro.reduce((s, m) => s + m.totalConvertido, 0)
    : totalProprio

  // Crypto Rebate NÃO muda o Total guardado do Acerto — é só uma segunda
  // exibição embaixo dele (confirmado pelo Cássio): "Acerto com Crypto" é o
  // Total corrigido pela mesma fórmula do "Total Crypto Rebate"/"Pagar com
  // Crypto" (corrigirValorCrypto: valor ÷ (1 + %)), e "Desconto" é a
  // diferença entre os dois. Só aparece quando o clube tem % de Crypto
  // Rebate cadastrado — qualquer tipo de cobrança, não só Weekly USD. É só
  // uma referência/preview de quanto seria se o Suporte decidisse pagar essa
  // semana via crypto, útil mesmo ANTES de qualquer pagamento acontecer —
  // revertida a tentativa de só mostrar com pagamento já feito (Cássio: "cade
  // o valor se fosse pagar com crypto?", achado no CranberryFields — a
  // referência sumia justamente quando mais se precisa dela, pra decidir).
  const totalComCrypto = club?.crypto_rebate_pct ? corrigirValorCrypto(total, club.crypto_rebate_pct) : null
  const descontoCrypto = totalComCrypto != null ? total - totalComCrypto : null

  // Segunda linha de Total convertido — mesmo formato da planilha de
  // referência do Cássio ("Total PEN" + "Total USD"). Só aparece quando o
  // clube tem "Converter para" e Cotação cadastradas (etapa "Plataforma" do
  // cadastro) — a Cotação converte da Moeda do clube pra Moeda de Conversão.
  // Usa a cotação GRAVADA no Acerto (valor de quando foi calculado), não a
  // ao vivo do cadastro — senão o Total Convertido de uma semana passada
  // muda sozinho quando alguém atualiza a Cotação hoje (perguntado pelo
  // Cássio: "mas quando calculou foi com qual valor?"). Cai pro valor ao
  // vivo só em Acertos antigos, calculados antes dessa coluna existir.
  //
  // Quando agrupado, converte o `total` JÁ combinado (Total {clube} + Acerto
  // R$ de cada vinculado, ver totaisPorMembro acima) — mesmo formato da
  // planilha de referência do Cássio, que soma Royal Star + Royal All Star
  // em sol e SÓ DEPOIS converte pra dólar (Total PEN 1.919,08 → Total USD
  // 548,31). Antes convertia só o `totalProprio` (antes de somar o
  // vinculado), dando 794,58 em vez de 548,31 (achado pelo Cássio: "não
  // entendi o total... na minha conta era pra dar 1919,08"). Isso só é
  // seguro agora porque `total` já é combinado numa moeda comum de verdade
  // (ver fix de totalConvertido em totaisPorMembro acima, que parou de
  // misturar moeda — achado no mesmo caso Royal Star/Royal All Star); antes
  // dessa correção, converter o `total` aqui teria o mesmo bug do caso
  // CAZZINO/Believe Poker 3 original (somava USD cru com BRL cru e
  // convertia a mistura, R$16.241,70 absurdo). Quando NÃO agrupado,
  // continua convertendo `totalProprio` (mesmo valor de `total` nesse caso).
  // Cotação agora é "1 {moeda do clube} vale quantos {moeda_conversao}"
  // (pedido do Cássio) — multiplica em vez de dividir. Valores já
  // cadastrados antes dessa mudança foram migrados (ver migration), o
  // resultado final continua o mesmo de sempre.
  const cotacaoUsada = acerto.cotacao ?? club?.cotacao ?? null
  const totalConvertido = club?.moeda_conversao && cotacaoUsada ? (agrupado ? total : totalProprio) * cotacaoUsada : null

  // O layout (Regra vinculada ao clube) só decide QUAIS linhas aparecem e em
  // que ordem — o Total sempre soma tudo, igual já funciona no Liberar para
  // Acerto: personalizar o card não pode acidentalmente mudar quanto o
  // clube recebe.
  function renderCampo(campo: CampoAcerto) {
    switch (campo) {
      case 'semana':
        return (
          <div key={campo} className="flex items-center justify-between py-1.5 px-3 text-sm">
            <span className="text-gray-400">{t('club_acerto_card.semana')}</span>
            <span className="text-white font-medium">{formatPeriodo(periodStart, periodEnd)}</span>
          </div>
        )
      case 'clube':
        return (
          <div key={campo} className="flex items-center justify-between py-1.5 px-3 text-sm">
            <span className="text-gray-400">{t('club_acerto_card.clube_label')}</span>
            <span className="text-gold font-medium">{clubNameDisplay}</span>
          </div>
        )
      case 'taxa_mtt':
        return <Linha key={campo} label={t('club_acerto_card.taxa_mtt_label', { pct: fmtPct(acerto.fee_mtt_pct_aplicado) })} value={-feeMttValor} />
      case 'wtr4':
        return (
          <div key={campo} className="flex items-center justify-between py-1.5 px-3 text-sm">
            <span className="text-gray-400">{t('club_acerto_card.wtr4_label')}</span>
            <span className="text-white font-medium">{wtr === null ? '—' : fmt(wtr)}</span>
          </div>
        )
      case 'taxa_cash':
        return <Linha key={campo} label={t('club_acerto_card.taxa_cash_label', { pct: fmtPct(acerto.taxa_cash_pct_aplicada) })} value={-feeCashValor} />
      case 'rake_total':
        return <Linha key={campo} label={t('club_acerto_card.rake_total_label')} value={rakeTotal} />
      case 'rake_mtt':
        return <Linha key={campo} label={t('club_acerto_card.rake_mtt_label')} value={rakeMtt} />
      case 'rake_cash':
        return <Linha key={campo} label={t('club_acerto_card.rake_cash_label')} value={rakeCash} />
      case 'ganhos':
        return <Linha key={campo} label={t('club_acerto_card.ganhos_label')} value={ganhos} />
      case 'taxa_operacional':
        return <Linha key={campo} label={club?.taxa_op_ativo === false ? t('club_acerto_card.taxa_operacional_desativada') : t('club_acerto_card.taxa_operacional_label', { pct: fmtPct(club?.taxa_op_pct ?? null) })} value={-feeOperacionalValor} />
      case 'spinup':
        // SpinUp é crédito do clube (soma no Acerto), não fee cobrada dele —
        // por isso positivo aqui, diferente das outras taxas acima.
        return <Linha key={campo} label={t('club_acerto_card.spinup_label', { pct: fmtPct(club?.spinup_pct ?? null) })} value={feeSpinupValor} />
      case 'taxa_liga': {
        // Taxa da Liga: cadastro/Regra da própria Liga manda quando tiver
        // algo configurado ali (taxaLigaValor != 0). Sem nada configurado na
        // Liga, cai pra Regra vinculada ao clube (fee_calculado) — pra
        // clubes sem Fee MTT/Cash (taxa_fixa_variavel/weekly_usd) é a única
        // taxa que existe, e conta como Taxa da Liga aqui. Em taxa_dinamica
        // nunca cai nesse fallback — já vem itemizado em Taxa MTT/Cash/
        // Operacional/SpinUp, e a Liga continua sendo uma camada à parte.
        // Subtrai a Taxa Operacional do fallback — ela já é uma linha própria
        // do card (case 'taxa_operacional' acima), então feeCalculadoValor
        // sozinho contava ela duas vezes (achado no caso AK AMAKHA club 2:
        // 19% mostrado, mas só 10% era taxa de verdade — os outros 9% já
        // apareciam de novo na linha de Taxa Operacional).
        const semTaxaLigaReal = taxaLigaValor === 0 && acerto.settlement_type !== 'taxa_dinamica'
        const valorTaxaLiga = semTaxaLigaReal ? feeCalculadoValor - feeOperacionalValor : taxaLigaValor
        // % mostrado: nesse fallback (sem Taxa da Liga de verdade, valor é só
        // referência de outra taxa), NÃO recalcula dividendo o valor já
        // arredondado pelo Rake — com Rake pequeno isso distorce muito (achado
        // no clube Rigel: Rake 0,50, Fee 5% cadastrado arredondava o valor pra
        // 0,03, e 0,03÷0,50 mostrava "6,00%" em vez de 5%, confirmado pelo
        // Cássio: "ele deve informar o que está cadastrado apenas"). Usa o %
        // cadastrado no clube direto — mesma fonte que gerou esse valor de
        // referência (fee_calculado, sem Regra SE/ENTÃO, cai no % fixo).
        const pct = semTaxaLigaReal ? (club?.fee_mtt_pct ?? 0) : (rakeTotal > 0 ? (valorTaxaLiga / rakeTotal) * 100 : 0)
        return <Linha key={campo} label={t('club_acerto_card.taxa_liga_label', { pct: fmtPct(pct) })} value={-valorTaxaLiga} />
      }
      case 'bilhetes':
        return <Linha key={campo} label={t('club_acerto_card.bilhetes_label')} value={bilhetesValor} />
      case 'pendencias':
        return <Linha key={campo} label={t('club_acerto_card.pendencias_label')} value={pendenciasDisplay} />
      case 'multa':
        if (!multaLive) return null
        return <Linha key={campo} label={t('club_acerto_card.multa_label', { pct: fmtPct(multaLive.pct) })} value={multaLive.valor} />
      case 'seguranca':
        return <Linha key={campo} label={t('club_acerto_card.seguranca_label')} value={security} />
      case 'rebate':
        return <Linha key={campo} label={t('club_acerto_card.rebate_label')} value={rebateDisplay} />
      case 'rakeback_agentes': {
        // Só aparece em clubes "só rateio" tipo Sul Home Game, que não têm
        // cobrança de clube nenhuma — em qualquer clube normal essa soma é 0
        // (ninguém reporta rake pra um Agente sob ele), fica escondida. Corpo
        // do card é sempre só do PRÓPRIO clube (mesma regra de tudo aqui,
        // mesmo agrupado) — rakebackAgentesLive já é só dele.
        if (!rakebackAgentesLive) return null
        return <Linha key={campo} label={t('club_acerto_card.rakeback_agentes_label')} value={-rakebackAgentesLive} />
      }
      case 'indicacao': {
        if (indicacoesDetalhe.length === 0) return null
        // Uma linha por clube indicado, mesmo formato da planilha de
        // referência do Cássio ("Referência 3% CHIP COIN" / "Referência 3%
        // LEGENDS") — antes somava tudo numa linha só. Cada valor é
        // calculado sobre o rake do respectivo indicado nesse período (ver
        // useEffect acima), com o % cadastrado hoje.
        return (
          <div key={campo}>
            {indicacoesDetalhe.map((d) => (
              <Linha key={d.nome} label={t('club_acerto_card.indicacao_label', { pct: fmtPct(d.pct), nome: d.nome })} value={d.valor} />
            ))}
          </div>
        )
      }
      case 'lancamentos_periodo':
        return lancamentosDisplay.length > 0 ? (
          <div key={campo} className="py-1">
            <p className="px-3 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.lancamentos_periodo_titulo')}</p>
            {lancamentosDisplay.map((l) => (
              <div key={l.id} className="flex items-center justify-between py-1 px-3 text-sm">
                <span className="text-gray-400">
                  {t(`lancamento.tipos.${l.tipo}`)}
                  {l.descricao && <span className="text-gray-600"> · {l.descricao}</span>}
                </span>
                <span className={l.natureza === 'credito' ? 'text-success font-medium' : 'text-alert font-medium'}>
                  {l.natureza === 'credito' ? '+' : '−'}{fmt(l.valor)}
                </span>
              </div>
            ))}
          </div>
        ) : null
      case 'dividas_acordos': {
        // Item ainda pendente (não baixado/quitado) aparece itemizado, igual
        // sempre foi. Mas uma vez que o item é embutido no Acerto e marcado
        // quitado NA HORA do cálculo (ver marcarDividasQuitadas), a consulta
        // ao vivo (dividasDisplay) não o encontra mais — sem isso a linha
        // sumia inteira do card, mesmo com o valor ainda entrando no Total
        // (achado pelo Cássio, semanas 10/08 e 17/08 do EVIDENCE POKER:
        // "cade as parcelas?"). Cai pro total gravado (dividasTotal, ver
        // acima) como uma linha só, sem itemizar, já que não tem mais como
        // saber qual parcela específica era depois de paga.
        if (dividasDisplay.length > 0) {
          return (
            <div key={campo} className="py-1">
              <p className="px-3 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.dividas_acordos_titulo')}</p>
              {dividasDisplay.map((d, i) => (
                <div key={i} className="flex items-center justify-between py-1 px-3 text-sm">
                  <span className="text-gray-400">{d.descricao}</span>
                  <span className="text-alert font-medium">−{fmt(d.valor)}</span>
                </div>
              ))}
            </div>
          )
        }
        if (Math.abs(dividasTotal) > 0.005) {
          return (
            <div key={campo} className="py-1">
              <p className="px-3 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.dividas_acordos_titulo')}</p>
              <div className="flex items-center justify-between py-1 px-3 text-sm">
                <span className="text-gray-400">{t('club_acerto_card.dividas_acordos_embutido')}</span>
                <span className="text-alert font-medium">−{fmt(dividasTotal)}</span>
              </div>
            </div>
          )
        }
        return null
      }
      default:
        return null
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      <div className="relative bg-surface border border-gold/30 rounded-2xl w-full max-w-md mx-4 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 shrink-0">
          <div className="text-center flex-1">
            <p className="text-gold font-display font-semibold text-base leading-tight">{ligaNome}</p>
            <p className="text-xs text-gray-400 tracking-wide mt-0.5">{t('club_acerto_card.header_label')}</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"><X size={16} /></button>
        </div>

        <div className="overflow-y-auto flex-1 divide-y divide-white/10">
          {acertoRake ? (
            <>
              <div className="flex items-center justify-between py-1.5 px-3 text-sm">
                <span className="text-gray-400">{t('club_acerto_card.semana')}</span>
                <span className="text-white font-medium">{formatPeriodo(periodStart, periodEnd)}</span>
              </div>
              <div className="flex items-center justify-between py-1.5 px-3 text-sm">
                <span className="text-gray-400">{t('club_acerto_card.clube_label')}</span>
                <span className="text-gold font-medium">{clubNameDisplay}</span>
              </div>
              <Linha label={t('club_acerto_card.ganhos_label')} value={acertoRake.ganhos} />
              <Linha label={t('club_acerto_card.rakeback_jogadores_label', { pct: fmtPct(acertoRake.rakebackPct) })} value={acertoRake.rakebackValor} />
              {acertoRake.pagamentoMinimo != null && (
                <Linha label={t('club_acerto_card.complemento_pgto_minimo_label')} value={-acertoRake.complementoPgtoMinimo} />
              )}
              <Linha label={t('club_acerto_card.bilhetes_label')} value={acertoRake.bilhetes} />
              <Linha label={t('club_acerto_card.pendencias_label')} value={acertoRake.pendenciasAntecipacao} />
              <Linha label={t('club_acerto_card.seguranca_label')} value={acertoRake.security} />
              {lancamentosDisplay.length > 0 && (
                <div className="py-1">
                  <p className="px-3 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.lancamentos_periodo_titulo')}</p>
                  {lancamentosDisplay.map((l) => (
                    <div key={l.id} className="flex items-center justify-between py-1 px-3 text-sm">
                      <span className="text-gray-400">
                        {t(`lancamento.tipos.${l.tipo}`)}
                        {l.descricao && <span className="text-gray-600"> · {l.descricao}</span>}
                      </span>
                      <span className={l.natureza === 'credito' ? 'text-success font-medium' : 'text-alert font-medium'}>
                        {l.natureza === 'credito' ? '+' : '−'}{fmt(l.valor)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between py-3 px-3 bg-gold/10 border-t border-gold/30">
                <span className="text-gold font-semibold text-sm">{t('club_acerto_card.total')}</span>
                <span className={`font-bold text-base ${acertoRake.total >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(acertoRake.total)}</span>
              </div>

              <div className="py-1">
                <Linha label={t('club_acerto_card.rake_total_label')} value={acertoRake.rakeTotal} />
                <Linha label={t('club_acerto_card.rake_mtt_label')} value={acertoRake.rakeMtt} />
                <Linha label={t('club_acerto_card.rake_cash_label')} value={acertoRake.rakeCash} />
                <Linha label={t('club_acerto_card.rakeback_jogadores_label', { pct: fmtPct(acertoRake.rakebackPct) })} value={-acertoRake.rakebackValor} />
                <Linha label={t('club_acerto_card.taxa_mtt_label', { pct: fmtPct(acerto.fee_mtt_pct_aplicado) })} value={-acertoRake.taxaMttValor} />
                <Linha label={t('club_acerto_card.taxa_cash_label', { pct: fmtPct(acerto.taxa_cash_pct_aplicada) })} value={-acertoRake.taxaCashValor} />
                <Linha label={t('club_acerto_card.spinup_lucro_label', { pct: fmtPct(club?.spinup_pct ?? 0) })} value={-acertoRake.taxaSpinupValor} />
                {acertoRake.taxaOperacionalValor != null && (
                  <Linha label={t('club_acerto_card.taxa_operacional_label', { pct: fmtPct(club?.taxa_op_pct ?? 0) })} value={-acertoRake.taxaOperacionalValor} />
                )}
                {acertoRake.pagamentoMinimo != null && (
                  <Linha label={t('club_acerto_card.complemento_pgto_minimo_label')} value={acertoRake.complementoPgtoMinimo} />
                )}
                {indicacoesDetalhe.map((d) => (
                  <Linha key={d.nome} label={t('club_acerto_card.indicacao_label', { pct: fmtPct(d.pct), nome: d.nome })} value={d.valor} />
                ))}
                <Linha label={t('club_acerto_card.divida_label')} value={-acertoRake.dividaValor} />
                <div className="flex items-center justify-between py-1.5 px-3 text-sm border-t border-white/10 mt-1">
                  <span className="text-white font-semibold">{t('club_acerto_card.saldo_label')}</span>
                  <span className={`font-bold ${-acertoRake.saldoAtualizado >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(-acertoRake.saldoAtualizado)}</span>
                </div>
              </div>
            </>
          ) : (
            <>
          {/* Sem exceção nenhuma pra Taxa MTT/Taxa Cash: o Layout da Regra do
              clube é quem decide, igual qualquer outro campo — marcado pra
              mostrar, mostra; senão, não (pedido do usuário: "não entendo
              essa parte de FORÇAR... é só respeitar o layout"). Um clube que
              precisa ver essas taxas (caso CAZZINO) resolve configurando o
              próprio Layout da Regra, não com uma exceção no código. */}
          {layout.filter((c) => c.visivel).map((c) => renderCampo(c.campo))}

          {agrupado && (
            <>
              {/* Total 1: só do próprio clube, na moeda NATIVA dele — o corpo
                  do card acima nunca soma o vinculado, então esse total fecha
                  exatamente com ele. Quando o clube usa outra moeda (ex:
                  CAZZINO em USD), mostra a moeda do lado — sem essa etiqueta,
                  esse valor cru ficava do lado do "Acerto R$" (já em real) e
                  do Total combinado (também já convertido pra real), dando a
                  falsa impressão de que a conta não fechava (achado pelo
                  Cássio: "3,74 + 2.702,79 não dá 2.725,23" — dava sim, só que
                  o 3,74 era dólar). */}
              <div className="flex items-center justify-between py-2 px-3 bg-surface2">
                <span className="text-white font-semibold text-sm">
                  {t('club_acerto_card.total_clube', { nome: acerto.club_name })}
                  {club?.moeda && club.moeda !== 'BRL' && <span className="text-gray-500 font-normal ml-1">({club.moeda})</span>}
                </span>
                <span className={`font-bold text-sm ${totalProprio >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(totalProprio)}</span>
              </div>
              <div className="py-1">
                <p className="px-3 pt-1.5 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.acerto_por_clube_vinculado')}</p>
                {outrosTotais.map((m) => (
                  <div key={m.id} className="flex items-center justify-between py-1 px-3 text-sm">
                    <span className="text-gray-400">{t('club_acerto_card.acerto_rs', { nome: m.nome, liga: m.ligaNome })}</span>
                    <span className="text-white font-medium">{fmt(m.totalConvertido)}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Total 2: soma o Total do próprio clube com o de cada vinculado
              (só quando agrupado) — os "2 totais" pedidos pelo Cássio: um só
              da própria Liga (acima), outro considerando a Liga do
              vinculado também (esse aqui). Quando NÃO agrupado (achado pelo
              Cássio: card do clube vinculado, que agora nunca mostra o grupo,
              cai direto nessa linha em vez da "Total {clube}" acima), esse
              Total é o mesmo totalProprio, na moeda NATIVA do clube — mesma
              etiqueta de moeda da linha "Total {clube}". Quando agrupado, o
              Total aqui já é a soma convertida pra moeda comum (ver
              totaisPorMembro), não precisa de etiqueta. */}
          {/* Quando o clube tem Agente vinculado, esse Total já reaparece lá
              embaixo somado ao "Acerto como Agente" (mesmo valor quando o
              Agente não teve rake na semana) — Cássio, vendo os dois: "o
              total esta repetido, deixe só um". Só o de baixo (que já cobre
              esse valor) fica. */}
          {!(agenteVinculado && acertoComoAgente) && (
            <div className="flex items-center justify-between py-3 px-3 bg-surface2">
              <span className="text-white font-semibold text-sm">
                {t('club_acerto_card.total')}
                {!agrupado && club?.moeda && club.moeda !== 'BRL' && <span className="text-gray-500 font-normal ml-1">({club.moeda})</span>}
              </span>
              <span className={`font-bold text-base ${total >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(total)}</span>
            </div>
          )}

          {totalConvertido != null && (
            <div className="flex items-center justify-between py-2 px-3 bg-surface2">
              <span className="text-white font-semibold text-sm">{t('club_acerto_card.total_moeda', { moeda: club?.moeda_conversao ?? '' })}</span>
              <span className={`font-bold text-base ${totalConvertido >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(totalConvertido)}</span>
            </div>
          )}

          {totalComCrypto != null && descontoCrypto != null && (
            <>
              <div className="flex items-center justify-between py-2 px-3">
                <span className="text-gray-400 text-sm">{t('club_acerto_card.acerto_com_crypto')}</span>
                <span className={`font-semibold text-sm ${totalComCrypto >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(totalComCrypto)}</span>
              </div>
              <div className="flex items-center justify-between py-2 px-3">
                <span className="text-gray-400 text-sm">{t('club_acerto_card.desconto_pct', { pct: fmtPct(club?.crypto_rebate_pct ?? null) })}</span>
                <span className="text-gray-400 text-sm">{fmt(descontoCrypto)}</span>
              </div>
            </>
          )}

          {agenteVinculado && acertoComoAgente && (
            <>
              <div className="py-1 border-t border-white/10 mt-1">
                <p className="px-3 pt-2 pb-0.5 text-[11px] uppercase tracking-wide text-gray-500">{t('club_acerto_card.acerto_como_agente_titulo', { nome: acertoComoAgente.nome })}</p>
                {acertoComoAgente.linhas.map((l) => (
                  <div key={l.clubeId ?? '—'}>
                    <div className="flex items-center justify-between py-1 px-3 text-sm">
                      <span className="text-gray-400">{l.clubeNome ?? '—'} — {t('club_acerto_card.ganhos_label')}</span>
                      <span className="text-white font-medium">{fmt(l.playerResult)}</span>
                    </div>
                    <div className="flex items-center justify-between py-1 px-3 text-sm">
                      <span className="text-gray-400">{l.clubeNome ?? '—'} <span className="text-gray-600">({fmtPct(l.rakebackPct)}%)</span></span>
                      <span className="text-white font-medium">{fmt(l.valorRakeback)}</span>
                    </div>
                  </div>
                ))}
                <div className="flex items-center justify-between py-1 px-3 text-sm">
                  <span className="text-gray-400">{t('club_acerto_card.acerto_como_agente_total')}</span>
                  <span className="text-white font-medium">{fmt(acertoComoAgente.total)}</span>
                </div>
              </div>
              <div className="flex items-center justify-between py-3 px-3 bg-gold/10 border-t border-gold/30">
                <span className="text-gold font-semibold text-sm">{t('club_acerto_card.total_grupo_economico')}</span>
                <span className={`font-bold text-base ${(total + acertoComoAgente.total) >= 0 ? 'text-success' : 'text-alert'}`}>{fmt(total + acertoComoAgente.total)}</span>
              </div>
            </>
          )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
