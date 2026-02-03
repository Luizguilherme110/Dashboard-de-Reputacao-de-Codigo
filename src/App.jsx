import { useEffect, useMemo, useRef, useState } from 'react'
import html2canvas from 'html2canvas'
import jsPDF from 'jspdf'
import {
  ArcElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js'
import { Doughnut, Line } from 'react-chartjs-2'

ChartJS.register(ArcElement, CategoryScale, Legend, LineElement, LinearScale, PointElement, Tooltip)

const DEFAULT_REPO = 'vercel/next.js'
const GITHUB_API = 'https://api.github.com'
const TARGET_SCORE = 8.5
const SCORE_HISTORY_LIMIT = 12
const LOCAL_FAVORITES_KEY = 'reputation:favorites'
const LOCAL_TOKEN_KEY = 'reputation:githubToken'

const formatNumber = (value) =>
  new Intl.NumberFormat('pt-BR', {
    maximumFractionDigits: 1,
  }).format(value)

const formatDateTime = (value) =>
  new Date(value).toLocaleString('pt-BR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

const formatShortDate = (value) =>
  new Date(value).toLocaleDateString('pt-BR', {
    month: 'short',
    day: '2-digit',
  })

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const toISODate = (date) => date.toISOString().slice(0, 10)

const readLocalJson = (key, fallback) => {
  if (typeof window === 'undefined') return fallback
  const raw = window.localStorage.getItem(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

const writeLocalJson = (key, value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(key, JSON.stringify(value))
}

const readLocalString = (key, fallback = '') => {
  if (typeof window === 'undefined') return fallback
  return window.localStorage.getItem(key) ?? fallback
}

const writeLocalString = (key, value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(key, value)
}

const getHeaders = (token) => {
  const envToken = import.meta.env.VITE_GITHUB_TOKEN
  const finalToken = token || envToken
  if (!finalToken) {
    return { Accept: 'application/vnd.github+json' }
  }
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${finalToken}`,
  }
}

const fetchJson = async (url, token) => {
  const response = await fetch(url, { headers: getHeaders(token) })
  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({}))
    const message = errorPayload?.message || 'Erro ao buscar dados do GitHub.'
    throw new Error(message)
  }
  return response.json()
}

const getWeekRanges = () => {
  const now = new Date()
  const ranges = Array.from({ length: 4 }, (_, index) => {
    const end = new Date(now)
    end.setDate(end.getDate() - index * 7)
    const start = new Date(now)
    start.setDate(start.getDate() - (index + 1) * 7)
    return { start, end }
  })
  return ranges.reverse()
}

function App() {
  const [repoInput, setRepoInput] = useState(DEFAULT_REPO)
  const [repoKey, setRepoKey] = useState(DEFAULT_REPO)
  const [repoData, setRepoData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tokenInput, setTokenInput] = useState(() => readLocalString(LOCAL_TOKEN_KEY))
  const [favorites, setFavorites] = useState(() => readLocalJson(LOCAL_FAVORITES_KEY, []))
  const [scoreHistory, setScoreHistory] = useState([])
  const [exporting, setExporting] = useState(false)
  const dashboardRef = useRef(null)

  const effectiveToken = tokenInput.trim()

  useEffect(() => {
    writeLocalJson(LOCAL_FAVORITES_KEY, favorites)
  }, [favorites])

  useEffect(() => {
    writeLocalString(LOCAL_TOKEN_KEY, tokenInput.trim())
  }, [tokenInput])

  useEffect(() => {
    const loadRepo = async () => {
      const trimmed = repoKey.trim()
      const parts = trimmed.split('/').filter(Boolean)
      if (parts.length !== 2) {
        setError('Informe no formato owner/repo.')
        setRepoData(null)
        return
      }

      const [owner, repo] = parts
      setLoading(true)
      setError('')

      try {
        const repoInfoUrl = `${GITHUB_API}/repos/${owner}/${repo}`
        const issuesUrl = `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:issue+state:open`
        const prsUrl = `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:pr+state:open`
        const runsUrl = `${GITHUB_API}/repos/${owner}/${repo}/actions/runs?per_page=20`

        const weekRanges = getWeekRanges()
        const weeklyIssueUrls = weekRanges.map(
          ({ start, end }) =>
            `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:issue+created:${toISODate(start)}..${toISODate(end)}`
        )
        const weeklyPrUrls = weekRanges.map(
          ({ start, end }) =>
            `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:pr+created:${toISODate(start)}..${toISODate(end)}`
        )

        const date30 = new Date()
        date30.setDate(date30.getDate() - 30)
        const closedIssuesUrl = `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:issue+state:closed+closed:>=${toISODate(date30)}`
        const closedPrsUrl = `${GITHUB_API}/search/issues?q=repo:${owner}/${repo}+type:pr+state:closed+closed:>=${toISODate(date30)}`

        const [
          repoInfo,
          issuesInfo,
          prsInfo,
          runsInfo,
          closedIssuesInfo,
          closedPrsInfo,
          weeklyIssueResponses,
          weeklyPrResponses,
        ] = await Promise.all([
          fetchJson(repoInfoUrl, effectiveToken),
          fetchJson(issuesUrl, effectiveToken),
          fetchJson(prsUrl, effectiveToken),
          fetchJson(runsUrl, effectiveToken),
          fetchJson(closedIssuesUrl, effectiveToken),
          fetchJson(closedPrsUrl, effectiveToken),
          Promise.all(weeklyIssueUrls.map((url) => fetchJson(url, effectiveToken))),
          Promise.all(weeklyPrUrls.map((url) => fetchJson(url, effectiveToken))),
        ])

        const runs = runsInfo?.workflow_runs || []
        const successfulRuns = runs.filter((run) => run.conclusion === 'success')
        const successRate = runs.length ? successfulRuns.length / runs.length : null

        setRepoData({
          fullName: repoInfo.full_name,
          description: repoInfo.description,
          stars: repoInfo.stargazers_count,
          forks: repoInfo.forks_count,
          openIssues: issuesInfo.total_count,
          openPulls: prsInfo.total_count,
          closedIssues30: closedIssuesInfo.total_count,
          closedPrs30: closedPrsInfo.total_count,
          updatedAt: repoInfo.updated_at,
          defaultBranch: repoInfo.default_branch,
          successRate,
          runsCount: runs.length,
          weeklyIssues: weeklyIssueResponses.map((item) => item.total_count),
          weeklyPrs: weeklyPrResponses.map((item) => item.total_count),
          weekLabels: weekRanges.map((range) => formatShortDate(range.start)),
        })
      } catch (err) {
        setRepoData(null)
        setError(err instanceof Error ? err.message : 'Falha ao carregar dados.')
      } finally {
        setLoading(false)
      }
    }

    loadRepo()
  }, [repoKey, effectiveToken])

  useEffect(() => {
    if (!repoData) return
    const storageKey = `reputation:scoreHistory:${repoData.fullName}`
    const stored = readLocalJson(storageKey, [])
    setScoreHistory(stored)
  }, [repoData?.fullName])

  const score = useMemo(() => {
    if (!repoData) return null
    const issuePenalty = clamp(repoData.openIssues / 50, 0, 4)
    const prPenalty = clamp(repoData.openPulls / 25, 0, 2)
    const failurePenalty = repoData.successRate === null ? 0 : (1 - repoData.successRate) * 3
    const raw = 10 - issuePenalty - prPenalty - failurePenalty
    return clamp(raw, 0, 10)
  }, [repoData])

  useEffect(() => {
    if (!repoData || score === null) return
    const storageKey = `reputation:scoreHistory:${repoData.fullName}`
    const stored = readLocalJson(storageKey, [])
    const entry = { time: new Date().toISOString(), score }
    const next = [...stored, entry].slice(-SCORE_HISTORY_LIMIT)
    writeLocalJson(storageKey, next)
    setScoreHistory(next)
  }, [repoData, score])

  const kpis = useMemo(() => {
    if (!repoData) {
      return [
        { label: 'Issues abertas', value: '--', trend: 'Aguardando dados' },
        { label: 'PRs pendentes', value: '--', trend: 'Aguardando dados' },
        { label: 'Cobertura', value: 'N/D', trend: 'Conecte uma fonte' },
        { label: 'Testes', value: 'N/D', trend: 'Conecte uma fonte' },
      ]
    }

    return [
      {
        label: 'Issues abertas',
        value: formatNumber(repoData.openIssues),
        trend: 'Issues abertas no momento',
      },
      {
        label: 'PRs pendentes',
        value: formatNumber(repoData.openPulls),
        trend: 'PRs aguardando revisão',
      },
      {
        label: 'Cobertura',
        value: 'N/D',
        trend: 'Conecte cobertura (ex: Codecov)',
      },
      {
        label: 'Testes',
        value: 'N/D',
        trend: 'Conecte relatórios de testes',
      },
    ]
  }, [repoData])

  const activity = useMemo(() => {
    if (!repoData) {
      return [
        { label: 'Builds verdes', value: '--' },
        { label: 'Stars', value: '--' },
        { label: 'Forks', value: '--' },
      ]
    }

    const successRateLabel = repoData.successRate === null
      ? 'N/D'
      : `${formatNumber(repoData.successRate * 100)}%`

    return [
      { label: 'Builds verdes', value: successRateLabel },
      { label: 'Stars', value: formatNumber(repoData.stars) },
      { label: 'Forks', value: formatNumber(repoData.forks) },
    ]
  }, [repoData])

  const alerts = useMemo(() => {
    const items = []
    if (!repoData) {
      return [
        {
          title: 'Informe um repositório',
          detail: 'Digite no formato owner/repo para carregar dados reais.',
          action: 'Sugestão: use repos populares para testar.',
        },
      ]
    }

    if (repoData.openIssues > 50) {
      items.push({
        title: 'Muitas issues abertas',
        detail: 'Considere priorizar o fechamento de issues críticas.',
        action: 'Crie um sprint dedicado a bugs de alto impacto.',
      })
    }

    if (repoData.openPulls > 25) {
      items.push({
        title: 'Fila de PRs alta',
        detail: 'Acelere reviews para evitar gargalos.',
        action: 'Defina horários fixos para revisão diária.',
      })
    }

    if (repoData.successRate !== null && repoData.successRate < 0.85) {
      items.push({
        title: 'Pipeline instável',
        detail: 'Muitos builds falhando nos últimos 20 runs.',
        action: 'Revise o pipeline e adicione testes de fumaça.',
      })
    }

    if (score !== null && score < TARGET_SCORE) {
      items.push({
        title: 'Score abaixo da meta',
        detail: `Meta sugerida: ${TARGET_SCORE.toFixed(1)} pontos.`,
        action: 'Ataque primeiro issues críticas e PRs pendentes.',
      })
    }

    items.push({
      title: 'Cobertura e testes sem fonte',
      detail: 'Integre Codecov, Coveralls ou relatórios de CI.',
      action: 'Configure uploads de cobertura no pipeline.',
    })

    return items
  }, [repoData, score])

  const historyChartData = useMemo(() => {
    if (!scoreHistory.length) {
      return {
        labels: ['Sem dados'],
        datasets: [
          {
            label: 'Score',
            data: [0],
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.3)',
          },
        ],
      }
    }

    return {
      labels: scoreHistory.map((entry) => formatShortDate(entry.time)),
      datasets: [
        {
          label: 'Score',
          data: scoreHistory.map((entry) => entry.score),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.2)',
          tension: 0.3,
        },
        {
          label: 'Meta',
          data: scoreHistory.map(() => TARGET_SCORE),
          borderColor: '#38bdf8',
          borderDash: [6, 4],
          pointRadius: 0,
          tension: 0.3,
        },
      ],
    }
  }, [scoreHistory])

  const issuesChartData = useMemo(() => {
    if (!repoData) {
      return {
        labels: ['Sem dados'],
        datasets: [
          { label: 'Issues', data: [0], borderColor: '#f97316', backgroundColor: 'rgba(249, 115, 22, 0.2)' },
          { label: 'PRs', data: [0], borderColor: '#38bdf8', backgroundColor: 'rgba(56, 189, 248, 0.2)' },
        ],
      }
    }

    return {
      labels: repoData.weekLabels,
      datasets: [
        {
          label: 'Issues criadas',
          data: repoData.weeklyIssues,
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.2)',
          tension: 0.35,
        },
        {
          label: 'PRs criados',
          data: repoData.weeklyPrs,
          borderColor: '#38bdf8',
          backgroundColor: 'rgba(56, 189, 248, 0.2)',
          tension: 0.35,
        },
      ],
    }
  }, [repoData])

  const distributionChartData = useMemo(() => {
    if (!repoData) {
      return {
        labels: ['Sem dados'],
        datasets: [
          {
            data: [1],
            backgroundColor: ['#475569'],
          },
        ],
      }
    }

    return {
      labels: ['Issues abertas', 'Issues fechadas 30d', 'PRs abertos', 'PRs fechados 30d'],
      datasets: [
        {
          data: [repoData.openIssues, repoData.closedIssues30, repoData.openPulls, repoData.closedPrs30],
          backgroundColor: ['#f97316', '#fb923c', '#38bdf8', '#0ea5e9'],
        },
      ],
    }
  }, [repoData])

  const handleSubmit = (event) => {
    event.preventDefault()
    setRepoKey(repoInput)
  }

  const handleToggleFavorite = () => {
    const normalized = (repoData?.fullName || repoKey).trim()
    if (!normalized) return
    setFavorites((prev) =>
      prev.includes(normalized) ? prev.filter((item) => item !== normalized) : [...prev, normalized]
    )
  }

  const handleSelectFavorite = (value) => {
    setRepoInput(value)
    setRepoKey(value)
  }

  const handleExport = async () => {
    if (!dashboardRef.current) return
    setExporting(true)
    try {
      const canvas = await html2canvas(dashboardRef.current, {
        scale: 2,
        backgroundColor: '#0f172a',
      })
      const imgData = canvas.toDataURL('image/png')
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'px', format: 'a4' })
      const pageWidth = pdf.internal.pageSize.getWidth()
      const pageHeight = pdf.internal.pageSize.getHeight()
      const imageHeight = (canvas.height * pageWidth) / canvas.width
      const height = Math.min(imageHeight, pageHeight)
      pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, height)
      pdf.save(`reputacao-${(repoData?.fullName || repoKey).replace('/', '-')}.pdf`)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-slate-400">
              Painel de reputação de código
            </p>
            <h1 className="text-2xl font-semibold text-slate-100">
              Repositório: {repoData?.fullName || repoKey}
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              {repoData?.description || 'Dados carregados direto do GitHub.'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-200">
              Score geral:{' '}
              <span className="font-semibold">{score ?? '--'}</span>
            </div>
            <button
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm text-slate-200 transition hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-60"
              onClick={handleExport}
              disabled={exporting}
            >
              {exporting ? 'Exportando...' : 'Exportar relatório'}
            </button>
          </div>
        </div>
      </header>

      <main ref={dashboardRef} className="mx-auto grid max-w-6xl gap-6 px-6 py-8">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <form className="flex flex-col gap-4 md:flex-row md:items-center" onSubmit={handleSubmit}>
            <div className="flex-1">
              <label className="text-xs uppercase tracking-[0.2em] text-slate-400">
                Repositório (owner/repo)
              </label>
              <input
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
                placeholder="vercel/next.js"
                value={repoInput}
                onChange={(event) => setRepoInput(event.target.value)}
              />
            </div>
            <div className="flex items-center gap-3">
              <button
                type="submit"
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-4 py-2 text-sm font-semibold text-emerald-100 transition hover:border-emerald-400"
              >
                {loading ? 'Carregando...' : 'Carregar dados'}
              </button>
              <button
                type="button"
                onClick={handleToggleFavorite}
                className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-sm text-slate-200 transition hover:border-emerald-400"
              >
                {favorites.includes((repoData?.fullName || repoKey).trim()) ? 'Remover favorito' : 'Salvar favorito'}
              </button>
              <span className="text-xs text-slate-400">
                {repoData?.updatedAt ? `Atualizado em ${formatDateTime(repoData.updatedAt)}` : 'Sem atualização'}
              </span>
            </div>
          </form>
          <div className="mt-4 grid gap-4 md:grid-cols-[2fr_1fr]">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Favoritos</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {favorites.length === 0 && (
                  <span className="text-xs text-slate-400">Nenhum favorito salvo.</span>
                )}
                {favorites.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handleSelectFavorite(item)}
                    className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs text-slate-200 hover:border-emerald-400"
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Token GitHub</p>
              <input
                className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                placeholder="Cole um token pessoal (opcional)"
                value={tokenInput}
                onChange={(event) => setTokenInput(event.target.value)}
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Usado para evitar limites de requisição. Não é obrigatório.
              </p>
            </div>
          </div>
          {error && (
            <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </p>
          )}
          {!error && !loading && repoData && (
            <p className="mt-3 text-xs text-slate-400">
              {repoData.runsCount ? `Últimos ${repoData.runsCount} runs de CI analisados.` : 'Sem runs de CI encontrados.'}
            </p>
          )}
          <p className="mt-3 text-xs text-slate-500">
            Dica: configure VITE_GITHUB_TOKEN no .env ou cole um token acima.
          </p>
        </section>

        <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {kpis.map((item) => (
            <div
              key={item.label}
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 shadow-lg shadow-black/20"
            >
              <p className="text-sm text-slate-400">{item.label}</p>
              <p className="mt-2 text-3xl font-semibold text-slate-50">{item.value}</p>
              <p className="mt-2 text-xs text-emerald-300">{item.trend}</p>
            </div>
          ))}
        </section>

        <section className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold">Saúde do repositório</h2>
                <p className="text-sm text-slate-400">
                  Métricas consolidadas dos últimos 30 dias
                </p>
              </div>
              <span className="rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-300">
                {repoData?.updatedAt ? `Último push: ${formatDateTime(repoData.updatedAt)}` : 'Sem dados'}
              </span>
            </div>
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-4">
                <p className="text-sm text-slate-400">Evolução do score</p>
                <div className="mt-4 h-36">
                  <Line
                    data={historyChartData}
                    options={{
                      responsive: true,
                      plugins: { legend: { display: false } },
                      scales: { y: { min: 0, max: 10, ticks: { color: '#94a3b8' } }, x: { ticks: { color: '#94a3b8' } } },
                    }}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-500">Meta: {TARGET_SCORE.toFixed(1)} pontos.</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-4">
                <p className="text-sm text-slate-400">Distribuição de issues e PRs</p>
                <div className="mt-4 h-36">
                  <Doughnut
                    data={distributionChartData}
                    options={{
                      plugins: { legend: { labels: { color: '#cbd5f5' } } },
                    }}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-500">Últimos 30 dias.</p>
              </div>
            </div>
            <div className="mt-6 grid gap-4 sm:grid-cols-3">
              {activity.map((item) => (
                <div key={item.label} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                  <p className="text-xs text-slate-400">{item.label}</p>
                  <p className="mt-2 text-lg font-semibold text-slate-100">{item.value}</p>
                </div>
              ))}
            </div>
            <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <p className="text-sm text-slate-400">Tendência de issues e PRs (últimas 4 semanas)</p>
              <div className="mt-4 h-40">
                <Line
                  data={issuesChartData}
                  options={{
                    responsive: true,
                    plugins: { legend: { labels: { color: '#cbd5f5' } } },
                    scales: { y: { ticks: { color: '#94a3b8' } }, x: { ticks: { color: '#94a3b8' } } },
                  }}
                />
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <h2 className="text-lg font-semibold">Alertas prioritários</h2>
            <p className="text-sm text-slate-400">Pontos que impactam reputação</p>
            <div className="mt-5 space-y-4">
              {alerts.map((alert) => (
                <div key={alert.title} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                  <p className="text-sm font-medium text-slate-100">{alert.title}</p>
                  <p className="mt-2 text-xs text-slate-400">{alert.detail}</p>
                  <p className="mt-3 text-xs font-semibold text-emerald-300">{alert.action}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <h2 className="text-lg font-semibold">Cobertura por módulo</h2>
            <p className="text-sm text-slate-400">Top 5 módulos com maior impacto</p>
            <div className="mt-6 space-y-4">
              {[
                { name: 'Pagamento', value: 68 },
                { name: 'Auth', value: 75 },
                { name: 'Carrinho', value: 81 },
                { name: 'Checkout', value: 88 },
                { name: 'Catálogo', value: 92 },
              ].map((item) => (
                <div key={item.name}>
                  <div className="flex items-center justify-between text-xs text-slate-300">
                    <span>{item.name}</span>
                    <span>{item.value}%</span>
                  </div>
                  <div className="mt-2 h-2 rounded-full bg-slate-800">
                    <div
                      className="h-2 rounded-full bg-emerald-400"
                      style={{ width: `${item.value}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <h2 className="text-lg font-semibold">Checklist de reputação</h2>
            <p className="text-sm text-slate-400">O que mais pesa no score</p>
            <div className="mt-6 space-y-4 text-sm">
              {[
                'Testes automatizados atualizados',
                'Documentação de PRs consistente',
                'Issues críticas respondidas em até 48h',
                'Builds em verde acima de 90%',
                'Cobertura acima de 80% nos módulos core',
              ].map((item) => (
                <label key={item} className="flex items-start gap-3">
                  <input type="checkbox" defaultChecked className="mt-1 h-4 w-4 rounded border-slate-700 bg-slate-900" />
                  <span className="text-slate-200">{item}</span>
                </label>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  )
}

export default App
