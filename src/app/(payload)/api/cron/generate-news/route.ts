import { timingSafeEqual } from 'node:crypto'

import type { Payload, Where } from 'payload'

import { ensureDefaultCategories } from '@/lib/defaultCategories'
import { deleteEmptyDrafts } from '@/lib/emptyDrafts'
import { addVideos, blocksToLexical } from '@/lib/lexicalFormatter'
import { findCoverImage } from '@/lib/newsImages'
import {
  collectSource,
  extractArticleText,
  MIN_TEXT_CHARS,
  type SourceItem,
} from '@/lib/newsCollector'
import {
  EDITION_QUOTA,
  EDITION_WINDOW_HOURS,
  excludedBy,
  GROUP_CONFIG,
  guessCategory,
  isUne,
  NEWS_SOURCES,
  sourcesOf,
  type NewsGroup,
} from '@/lib/newsSources'
import {
  costUsd,
  keywords,
  obviousDuplicate,
  rewriteArticle,
  type CategoryChoice,
  type Usage,
} from '@/lib/newsWriter'
import { errorMessage } from '@/lib/format'
import { getClient } from '@/lib/queries'
import { slugify } from '@/lib/slugify'

/**
 * GET /api/cron/generate-news?group=senegal|sport|afrique|international&publish=1
 * Rédaction IA, deux éditions par jour (9 h et 18 h, heure de Dakar) : 2 articles par rubrique.
 * Chaque groupe de médias est traité par un appel distinct (Cloudflare coupe à 100 s) :
 * « senegal » (par défaut) remplit Politique, Économie, Société et Culture (rubrique choisie par
 * l'IA parmi celles encore ouvertes) ; « sport » (wiwsport, DSPORTS), « afrique » et
 * « international » alimentent leur rubrique. Les articles mis à la une par les médias
 * (rubrique « À la une » du flux, haut de la page d'accueil, sujet repris par plusieurs médias)
 * sont traités en premier. Les doublons (même adresse, ou même événement qu'un article des
 * 3 derniers jours) et les faits divers sont écartés ; Claude réécrit le reste en citant la source.
 * Avec publish=1, les articles sont PUBLIÉS directement ; sinon enregistrés en brouillon.
 * Photo d'origine de l'article (créditée au média), ou photo libre (Wikimedia Commons, Pexels).
 * Protégée par l'en-tête « Authorization: Bearer <CRON_SECRET> ».
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Cloudflare coupe la connexion à 100 s : on arrête d'entamer des articles après ce délai. */
const TIME_BUDGET_MS = 75_000
/** Médias traités en même temps. */
const CONCURRENCY = 3
/** Articles regardés au plus dans chaque flux. */
const MAX_LOOKED_AT_PER_SOURCE = 15
/** Appels à l'IA au plus par passage (garde-fou sur les crédits). */
const MAX_AI_CALLS = 30
/** Fenêtre (en jours) des brouillons récents : anti-doublon par sujet et rattrapage des photos. */
const RECENT_DAYS = 3

type Detail = {
  source: string
  title: string
  url: string
  status: 'created' | 'duplicate' | 'filtered' | 'too_short' | 'error' | 'not_processed'
  reason?: string
  id?: number
  /** Crédit de la photo ajoutée, ou raison de son absence. */
  cover?: string
  /** Vidéos de l'article d'origine intégrées au brouillon. */
  videos?: string[]
}

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const given = req.headers.get('authorization') || ''
  const expected = `Bearer ${secret}`
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Un article (brouillon compris) correspond-il déjà à ce critère ? */
async function articleExists(payload: Payload, where: Where): Promise<boolean> {
  const found = await payload.find({
    collection: 'articles',
    draft: true,
    overrideAccess: true,
    where,
    limit: 1,
    depth: 0,
    pagination: false,
    select: {},
  })
  return found.docs.length > 0
}

const isDuplicate = (payload: Payload, url: string) =>
  articleExists(payload, { sourceUrl: { equals: url } })

async function uniqueSlug(payload: Payload, title: string): Promise<string> {
  const base = slugify(title) || `article-${Date.now()}`
  for (let n = 1; n < 50; n++) {
    const candidate = n === 1 ? base : `${base.slice(0, 115)}-${n}`
    if (!(await articleExists(payload, { slug: { equals: candidate } }))) return candidate
  }
  return `${base.slice(0, 100)}-${Date.now()}`
}

/**
 * Ordre de traitement : d'abord ce que les médias mettent à la une.
 * - rubrique « À la une » dans le flux : +10 ;
 * - haut de la page d'accueil : +5 (5 premiers liens), +3 (15 premiers), +1 (30 premiers) ;
 * - même sujet repris par d'autres médias du groupe : +2 par média (au plus +6) ;
 * - fraîcheur (ordre du flux) : jusqu'à +3.
 * Puis −2 par article déjà classé du même média, pour alterner les sources.
 */
function rankItems(queues: SourceItem[][]): SourceItem[] {
  const all = queues.flatMap((q, qi) => q.map((item, index) => ({ item, index, qi })))
  const words = all.map(({ item }) => keywords(item.title))
  const scored = all.map(({ item, index, qi }, i) => {
    let score = isUne(item.categories) ? 10 : 0
    const rank = item.homepageRank
    if (rank !== undefined) score += rank < 5 ? 5 : rank < 15 ? 3 : rank < 30 ? 1 : 0
    const otherSources = new Set<number>()
    all.forEach((other, j) => {
      if (other.qi === qi) return
      const shared = [...words[i]].filter((w) => words[j].has(w)).length
      if (shared >= 3) otherSources.add(other.qi)
    })
    score += Math.min(6, otherSources.size * 2)
    score += Math.max(0, 3 - index / 3)
    return { item, qi, score }
  })
  scored.sort((a, b) => b.score - a.score)
  const seenBySource = new Map<number, number>()
  return scored
    .map((s) => {
      const k = seenBySource.get(s.qi) ?? 0
      seenBySource.set(s.qi, k + 1)
      return { item: s.item, score: s.score - 2 * k }
    })
    .sort((a, b) => b.score - a.score)
    .map((s) => s.item)
}

export async function GET(req: Request): Promise<Response> {
  if (!isAuthorized(req)) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { success: false, error: 'ANTHROPIC_API_KEY manquante sur le serveur' },
      { status: 500 },
    )
  }

  const groupParam = new URL(req.url).searchParams.get('group') || 'senegal'
  if (!(groupParam in GROUP_CONFIG)) {
    return Response.json(
      { success: false, error: 'group doit valoir senegal, sport, afrique ou international' },
      { status: 400 },
    )
  }
  const group = groupParam as NewsGroup
  const publish = ['1', 'true', 'oui'].includes(
    (new URL(req.url).searchParams.get('publish') || '').toLowerCase(),
  )
  const { perSource: MAX_PER_SOURCE } = GROUP_CONFIG[group]
  const groupSources = sourcesOf(group)

  const startedAt = Date.now()
  const timeLeft = () => TIME_BUDGET_MS - (Date.now() - startedAt)
  const payload = await getClient()

  // Rubriques proposées à l'IA (jamais « Vidéos » pour un article texte).
  // Crée au besoin les rubriques manquantes (ex. Afrique et International).
  await ensureDefaultCategories(payload)
  // Ménage quotidien : brouillons vides laissés par « Nouvel article ».
  await deleteEmptyDrafts(payload).catch((err) => payload.logger.error(err))
  const cats = await payload.find({ collection: 'categories', sort: 'order', limit: 50, depth: 0 })
  const categories: CategoryChoice[] = cats.docs
    .filter((c) => c.slug !== 'videos')
    .map((c) => ({ id: c.id, name: c.name, slug: c.slug || '' }))
  if (!categories.length) {
    return Response.json({ success: false, error: 'Aucune rubrique disponible' }, { status: 500 })
  }
  const categoryBySlug = (slug?: string) =>
    slug ? categories.find((c) => c.slug === slug) : undefined

  // Quota de l'édition : 2 articles par rubrique du groupe, moins ceux déjà créés par l'IA
  // depuis le début de l'édition (une relance complète sans publier en double).
  const groupCategories = GROUP_CONFIG[group].categories
    .map((slug) => categoryBySlug(slug))
    .filter((c): c is CategoryChoice => Boolean(c))
  const editionStart = new Date(Date.now() - EDITION_WINDOW_HOURS * 3_600_000).toISOString()
  const remaining = new Map<number, number>()
  const quotas: Record<string, { target: number; alreadyDone: number; created: number }> = {}
  for (const c of groupCategories) {
    const done = await payload.count({
      collection: 'articles',
      overrideAccess: true,
      where: {
        and: [
          { category: { equals: c.id } },
          { sourceUrl: { exists: true } },
          { createdAt: { greater_than: editionStart } },
        ],
      },
    })
    remaining.set(c.id, Math.max(0, EDITION_QUOTA - done.totalDocs))
    quotas[c.slug] = { target: EDITION_QUOTA, alreadyDone: done.totalDocs, created: 0 }
  }
  const openCategories = () => groupCategories.filter((c) => (remaining.get(c.id) ?? 0) > 0)
  const remainingTotal = () => [...remaining.values()].reduce((a, b) => a + b, 0)
  if (!groupCategories.length) {
    return Response.json(
      {
        success: false,
        error: `Rubriques introuvables : ${GROUP_CONFIG[group].categories.join(', ')}`,
      },
      { status: 500 },
    )
  }

  const summary = {
    totalChecked: 0,
    created: 0,
    skippedDuplicates: 0,
    skippedFiltered: 0,
    skippedTooShort: 0,
    notProcessed: 0,
    errors: 0,
    withCover: 0,
    withVideo: 0,
    aiCalls: 0,
    une: 0,
  }
  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const usedPhotos = new Set<string>()
  const details: Detail[] = []
  const sources: {
    source: string
    via?: 'rss' | 'html'
    found: number
    error?: string
    rssError?: string
  }[] = []

  // 1. Collecte des médias du groupe en parallèle.
  // (rien à lire si l'édition est déjà complète, par exemple lors d'une relance).
  const collected =
    remainingTotal() === 0
      ? []
      : await Promise.allSettled(groupSources.map((s) => collectSource(s)))

  const queues: SourceItem[][] = []
  collected.forEach((res, i) => {
    const name = groupSources[i].name
    if (res.status === 'rejected') {
      summary.errors++
      sources.push({ source: name, found: 0, error: errorMessage(res.reason) })
      return
    }
    sources.push({
      source: name,
      via: res.value.via,
      found: res.value.items.length,
      rssError: res.value.rssError,
    })
    queues.push(res.value.items.slice(0, MAX_LOOKED_AT_PER_SOURCE))
  })

  // 2. Traitement : chaque média s'arrête à MAX_PER_SOURCE articles créés.
  const processOne = async (item: SourceItem): Promise<boolean> => {
    const base = { source: item.source.name, title: item.title, url: item.url }
    summary.totalChecked++

    const excluded = excludedBy(item)
    if (excluded) {
      summary.skippedFiltered++
      details.push({ ...base, status: 'filtered', reason: `rubrique exclue : ${excluded}` })
      return false
    }
    // Rubrique devinée d'après l'adresse et le flux : inutile d'appeler l'IA si elle est complète
    // (ou, pour les médias sénégalais généralistes, si c'est du sport : traité par wiwsport et DSPORTS).
    if (!item.source.category) {
      const hint = categoryBySlug(guessCategory(item) ?? undefined)
      if (hint && !openCategories().some((c) => c.id === hint.id)) {
        summary.skippedFiltered++
        details.push({
          ...base,
          status: 'filtered',
          reason: groupCategories.some((c) => c.id === hint.id)
            ? `rubrique ${hint.name} déjà complète`
            : `rubrique ${hint.name} alimentée par d'autres médias`,
        })
        return false
      }
    }
    if (await isDuplicate(payload, item.url)) {
      summary.skippedDuplicates++
      details.push({ ...base, status: 'duplicate' })
      return false
    }
    // Même événement déjà traité, reconnu au titre : pas d'appel à l'IA.
    const sameEvent = obviousDuplicate(item.title, recentTitles)
    if (sameEvent) {
      summary.skippedDuplicates++
      details.push({ ...base, status: 'duplicate', reason: `même sujet que « ${sameEvent} »` })
      return false
    }
    if (remainingTotal() <= 0 || summary.aiCalls >= MAX_AI_CALLS) {
      summary.notProcessed++
      details.push({ ...base, status: 'not_processed', reason: 'plafond atteint' })
      return false
    }
    const { text, imageUrl, videos } = await extractArticleText(item)
    if (text.length < MIN_TEXT_CHARS) {
      summary.skippedTooShort++
      details.push({ ...base, status: 'too_short', reason: `${text.length} caractères` })
      return false
    }
    const forcedCategory = categoryBySlug(item.source.category)
    const open = openCategories()
    if (!open.length) {
      summary.notProcessed++
      details.push({ ...base, status: 'not_processed', reason: 'rubriques complètes' })
      return false
    }
    summary.aiCalls++
    const result = await rewriteArticle({
      source: item.source,
      url: item.url,
      title: item.title,
      text,
      categories: open,
      recentTitles,
      forcedCategory,
    })
    if (result.usage) {
      usage.input += result.usage.input
      usage.cacheRead += result.usage.cacheRead
      usage.cacheWrite += result.usage.cacheWrite
      usage.output += result.usage.output
    }
    if (result.skip) {
      summary.skippedFiltered++
      details.push({ ...base, status: 'filtered', reason: result.reason })
      return false
    }
    const categoryId = forcedCategory?.id ?? result.categoryId
    const category = groupCategories.find((c) => c.id === categoryId)
    if (!category) {
      summary.skippedFiltered++
      details.push({ ...base, status: 'filtered', reason: 'hors rubriques ouvertes' })
      return false
    }
    if ((remaining.get(category.id) ?? 0) <= 0) {
      summary.notProcessed++
      details.push({
        ...base,
        status: 'not_processed',
        reason: `rubrique ${category.name} complète`,
      })
      return false
    }
    // Place réservée avant l'écriture, pour respecter le quota entre médias traités en parallèle.
    remaining.set(category.id, (remaining.get(category.id) ?? 0) - 1)
    summary.created++
    try {
      // Photo sous licence libre ; son absence n'empêche pas de créer le brouillon.
      let cover: number | null = null
      let coverNote: string | undefined
      try {
        const found = await findCoverImage(payload, {
          source: { name: item.source.name, homepage: item.source.homepage, imageUrl },
          subject: result.imageSubject,
          queries: result.imageQueries,
          alt: result.title,
          used: usedPhotos,
        })
        cover = found?.id ?? null
        coverNote = found?.credit ?? 'aucune photo libre trouvée'
      } catch (err) {
        coverNote = `photo : ${errorMessage(err)}`
      }
      const doc = await payload.create({
        collection: 'articles',
        draft: !publish,
        overrideAccess: true,
        data: {
          _status: publish ? 'published' : 'draft',
          ...(publish ? { publishedAt: new Date().toISOString() } : {}),
          title: result.title,
          slug: await uniqueSlug(payload, result.title),
          excerpt: result.excerpt,
          kicker: result.kicker || undefined,
          content: blocksToLexical(
            result.blocks,
            { name: item.source.name, url: item.url },
            videos,
          ),
          category: category.id,
          sourceName: item.source.name,
          sourceUrl: item.url,
          ...(cover ? { cover } : {}),
        },
      })
      quotas[category.slug].created++
      if (cover) summary.withCover++
      if (videos.length) summary.withVideo++
      recentTitles.push(result.title)
      details.push({
        ...base,
        title: result.title,
        status: 'created',
        id: doc.id,
        cover: coverNote,
        ...(videos.length ? { videos } : {}),
      })
      return true
    } catch (err) {
      summary.created--
      remaining.set(category.id, (remaining.get(category.id) ?? 0) + 1)
      throw err
    }
  }

  // Articles traités par média (plafond MAX_PER_SOURCE).
  const createdBySource = new Map<string, number>()
  const processItem = async (item: SourceItem) => {
    const name = item.source.name
    if ((createdBySource.get(name) ?? 0) >= MAX_PER_SOURCE) return
    if (remainingTotal() <= 0 || timeLeft() <= 0 || summary.aiCalls >= MAX_AI_CALLS) {
      summary.notProcessed++
      details.push({
        source: name,
        title: item.title,
        url: item.url,
        status: 'not_processed',
        reason:
          remainingTotal() <= 0
            ? 'rubriques complètes'
            : timeLeft() <= 0
              ? 'temps écoulé (repris au prochain passage)'
              : 'plafond d’appels à l’IA atteint',
      })
      return
    }
    try {
      if (await processOne(item)) createdBySource.set(name, (createdBySource.get(name) ?? 0) + 1)
    } catch (err) {
      summary.errors++
      details.push({
        source: name,
        title: item.title,
        url: item.url,
        status: 'error',
        reason: errorMessage(err),
      })
      payload.logger.error(`Rédaction IA — ${name} — ${item.url} : ${errorMessage(err)}`)
    }
  }

  // Titres des articles récents (IA ou rédaction, publiés ou non), pour ne pas traiter
  // deux fois le même événement.
  const recent = await payload.find({
    collection: 'articles',
    draft: true,
    overrideAccess: true,
    where: {
      createdAt: {
        greater_than: new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString(),
      },
    },
    sort: '-createdAt',
    limit: 200,
    depth: 0,
    pagination: false,
    select: { title: true },
  })
  const recentTitles = recent.docs.map((d) => d.title).filter(Boolean)

  const pending = rankItems(queues)
  summary.une = pending.filter((it) => isUne(it.categories)).length
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, pending.length) }, async () => {
      for (let it = pending.shift(); it; it = pending.shift()) await processItem(it)
    }),
  )

  // 3. Rattrapage : brouillons IA récents restés sans photo (ou sans vidéo) — ex. créés
  //    avant l'ajout des photos. On reprend la photo et les vidéos de l'article d'origine.
  const backfilled: {
    id: number
    title: string
    cover?: string
    videos?: string[]
    error?: string
  }[] = []
  if (timeLeft() > 0) {
    const missing = await payload.find({
      collection: 'articles',
      draft: true,
      overrideAccess: true,
      where: {
        and: [
          { sourceUrl: { exists: true } },
          { cover: { exists: false } },
          {
            createdAt: {
              greater_than: new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString(),
            },
          },
        ],
      },
      limit: 20,
      depth: 0,
      pagination: false,
    })
    for (const doc of missing.docs) {
      if (timeLeft() <= 0) break
      const source = NEWS_SOURCES.find((s) => s.name === doc.sourceName)
      if (!source || !doc.sourceUrl) continue
      try {
        const { imageUrl, videos } = await extractArticleText({
          source,
          url: doc.sourceUrl,
          title: doc.title,
          categories: [],
        })
        const found = await findCoverImage(payload, {
          source: { name: source.name, homepage: source.homepage, imageUrl },
          subject: null,
          queries: [],
          alt: doc.title,
          used: usedPhotos,
        })
        const content = doc.content ? addVideos(doc.content, videos) : null
        if (found || content) {
          await payload.update({
            collection: 'articles',
            id: doc.id,
            draft: doc._status !== 'published',
            overrideAccess: true,
            data: { ...(found ? { cover: found.id } : {}), ...(content ? { content } : {}) },
          })
        }
        if (found) summary.withCover++
        if (content) summary.withVideo++
        backfilled.push({
          id: doc.id,
          title: doc.title,
          cover: found?.credit ?? 'aucune photo d’origine',
          ...(content ? { videos } : {}),
        })
      } catch (err) {
        backfilled.push({ id: doc.id, title: doc.title, error: errorMessage(err) })
      }
    }
  }

  payload.logger.info(
    `Rédaction IA (${group}) : ${summary.created} article(s) ${publish ? 'publié(s)' : 'en brouillon'} en ${Math.round((Date.now() - startedAt) / 1000)} s`,
  )
  return Response.json({
    success: true,
    group,
    mode: publish ? 'publish' : 'draft',
    durationMs: Date.now() - startedAt,
    summary: { ...summary, estimatedCostUsd: Number(costUsd(usage).toFixed(4)) },
    quotas,
    remainingTotal: remainingTotal(),
    timedOut: timeLeft() <= 0,
    usage,
    sources,
    details,
    backfilled,
  })
}
