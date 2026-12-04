import type { Payload } from 'payload'

import { publicArticlesWhere } from './publicWhere'

/**
 * Flash info automatique : chaque jour, le bandeau « En direct » reprend les articles les plus
 * lus des rubriques ci-dessous, publiés ces derniers jours. La case « ⚡ Flash info » de ces
 * rubriques est gérée par cette tâche (cochée ou décochée) ; celle des autres rubriques reste
 * entièrement manuelle.
 */
export const FLASH_CATEGORIES = ['politique', 'societe', 'sports']
/** Le bandeau affiche 8 articles au plus. */
export const FLASH_TOTAL = 8
/** Au plus 3 articles par rubrique, pour que chacune soit représentée. */
export const FLASH_PER_CATEGORY = 3
/** Articles publiés depuis moins de 7 jours. */
export const FLASH_WINDOW_DAYS = 7
/** Un article jamais lu n'est pas « populaire ». */
export const FLASH_MIN_VIEWS = 1

type Pick = { id: number; title: string; category: string; views: number }

export async function refreshFlashInfo(payload: Payload, { dryRun = false } = {}) {
  const cats = await payload.find({
    collection: 'categories',
    where: { slug: { in: FLASH_CATEGORIES } },
    depth: 0,
    limit: FLASH_CATEGORIES.length,
    overrideAccess: true,
  })
  const catIds = cats.docs.map((c) => c.id)
  const catName = new Map(cats.docs.map((c) => [c.id, c.name]))
  if (!catIds.length) return { selected: [], added: [], removed: [], dryRun }

  const since = new Date(Date.now() - FLASH_WINDOW_DAYS * 86_400_000).toISOString()

  // Candidats : par rubrique, les plus lus des derniers jours.
  const candidates: Pick[] = []
  for (const catId of catIds) {
    const res = await payload.find({
      collection: 'articles',
      where: {
        and: [
          publicArticlesWhere(),
          { category: { equals: catId } },
          { publishedAt: { greater_than_equal: since } },
          { views: { greater_than_equal: FLASH_MIN_VIEWS } },
        ],
      },
      sort: '-views',
      limit: FLASH_PER_CATEGORY,
      depth: 0,
      overrideAccess: true,
    })
    for (const a of res.docs) {
      candidates.push({
        id: a.id,
        title: a.title,
        category: catName.get(catId) || String(catId),
        views: a.views || 0,
      })
    }
  }
  const selected = candidates.sort((a, b) => b.views - a.views).slice(0, FLASH_TOTAL)
  const keep = new Set(selected.map((s) => s.id))

  // Articles de ces rubriques actuellement en Flash info.
  const current = await payload.find({
    collection: 'articles',
    where: { and: [{ category: { in: catIds } }, { breaking: { equals: true } }] },
    depth: 0,
    limit: 200,
    overrideAccess: true,
  })
  const currentIds = new Set(current.docs.map((d) => d.id))

  const added = selected.filter((s) => !currentIds.has(s.id))
  const removed = current.docs
    .filter((d) => !keep.has(d.id))
    .map((d) => ({ id: d.id, title: d.title }))

  if (!dryRun) {
    for (const s of added) {
      await payload.update({
        collection: 'articles',
        id: s.id,
        data: { breaking: true },
        overrideAccess: true,
      })
    }
    for (const r of removed) {
      await payload.update({
        collection: 'articles',
        id: r.id,
        data: { breaking: false },
        overrideAccess: true,
      })
    }
  }

  return { selected, added, removed, dryRun }
}
