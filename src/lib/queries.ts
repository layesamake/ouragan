import configPromise from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { cache } from 'react'

import type { Article, Category, Comment, Live, Radio } from '../payload-types'
import { DEFAULT_SOCIAL_LINKS } from '../globals/SocialLinks'
import { foldForSearch } from './lexicalText'
import { publicArticlesWhere } from './publicWhere'

export const getClient = cache(async () => getPayload({ config: configPromise }))

/**
 * Pendant `next build`, la base peut être injoignable (build local sans base) :
 * on rend alors une page vide, qui sera régénérée dès la première visite (ISR).
 */
export async function buildSafe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  if (process.env.NEXT_PHASE !== 'phase-production-build') return fn()
  try {
    return await fn()
  } catch (err) {
    console.warn('[build] base injoignable, page générée vide :', (err as Error).message)
    return fallback
  }
}

const emptyPage = (limit: number, page: number) => ({
  docs: [] as Article[],
  totalDocs: 0,
  limit,
  totalPages: 0,
  page,
  pagingCounter: 0,
  hasPrevPage: false,
  hasNextPage: false,
  prevPage: null,
  nextPage: null,
})

const published = publicArticlesWhere

/** Liste de documents ; vide pendant le build si la base est injoignable. */
const findDocs = <T>(args: Parameters<Payload['find']>[0]): Promise<T[]> =>
  buildSafe(async () => (await (await getClient()).find(args)).docs as T[], [])

/** Premier document trouvé, ou null. */
const findOne = async <T>(args: Parameters<Payload['find']>[0]): Promise<T | null> =>
  ((await (await getClient()).find({ ...args, limit: 1 })).docs[0] as T) ?? null

export const getCategories = cache(async () =>
  findDocs<Category>({
    collection: 'categories',
    sort: 'order',
    limit: 50,
    depth: 0,
  }),
)

export const getCategoryBySlug = cache(async (slug: string) =>
  findOne<Category>({
    collection: 'categories',
    where: { slug: { equals: slug } },
    depth: 0,
  }),
)

type ListOptions = {
  limit?: number
  page?: number
  categoryId?: number | string
  /** Rubrique Vidéos : y ajouter les articles des autres rubriques qui contiennent une vidéo. */
  withVideos?: boolean
  featured?: boolean
  breaking?: boolean
  excludeIds?: (number | string)[]
}

export const getArticles = async ({
  limit = 10,
  page = 1,
  categoryId,
  withVideos,
  featured,
  breaking,
  excludeIds,
}: ListOptions = {}) => {
  const payload = await buildSafe(() => getClient(), null)
  if (!payload) return emptyPage(limit, page)
  const and: Record<string, unknown>[] = [published()]
  if (categoryId !== undefined) {
    and.push(
      withVideos
        ? { or: [{ category: { equals: categoryId } }, { hasVideo: { equals: true } }] }
        : { category: { equals: categoryId } },
    )
  }
  if (featured !== undefined) and.push({ featured: { equals: featured } })
  if (breaking !== undefined) and.push({ breaking: { equals: breaking } })
  if (excludeIds?.length) and.push({ id: { not_in: excludeIds } })

  return buildSafe(
    () =>
      payload.find({
        collection: 'articles',
        where: { and } as never,
        sort: '-publishedAt',
        limit,
        page,
        depth: 1,
      }),
    emptyPage(limit, page),
  )
}

export const getArticleBySlug = cache(async (slug: string) =>
  findOne<Article>({
    collection: 'articles',
    where: { and: [{ slug: { equals: slug } }, published()] } as never,
    depth: 2,
  }),
)

/** Dernière version (brouillon compris) d'un article, pour l'aperçu en direct de l'admin. */
export const getArticlePreview = cache(async (slug: string) =>
  findOne<Article>({
    collection: 'articles',
    where: { slug: { equals: slug } },
    draft: true,
    depth: 2,
  }),
)

export const getRadios = cache(async () =>
  findDocs<Radio>({
    collection: 'radios',
    where: { active: { equals: true } },
    sort: 'order',
    limit: 20,
    depth: 1,
  }),
)

/** Directs en cours (bandeau de l'accueil, menu). */
export const getActiveLives = cache(async () =>
  findDocs<Live>({
    collection: 'lives',
    where: { status: { equals: 'live' } },
    sort: '-startedAt',
    limit: 3,
    depth: 0,
  }),
)

/** Tous les directs visibles (page /direct). */
export const getLives = cache(async () =>
  findDocs<Live>({
    collection: 'lives',
    where: { status: { not_equals: 'draft' } },
    sort: '-startedAt',
    limit: 50,
    depth: 1,
  }),
)

/** Commentaires validés d'un article, du plus ancien au plus récent. */
export const getComments = cache(async (articleId: number) =>
  findDocs<Comment>({
    collection: 'comments',
    where: { and: [{ article: { equals: articleId } }, { status: { equals: 'approved' } }] },
    sort: 'createdAt',
    limit: 200,
    depth: 0,
    select: { name: true, content: true, createdAt: true },
  }),
)

export type SocialNetwork = 'youtube' | 'facebook' | 'instagram' | 'x' | 'tiktok'
const SOCIAL_ORDER: SocialNetwork[] = ['facebook', 'youtube', 'instagram', 'x', 'tiktok']

/** Liens des réseaux sociaux renseignés dans l'admin (Réglages → Réseaux sociaux). */
export const getSocialLinks = cache(
  async (): Promise<{ network: SocialNetwork; url: string }[]> => {
    const fallback = DEFAULT_SOCIAL_LINKS as Partial<Record<SocialNetwork, string>>
    const values = await buildSafe(async () => {
      const payload = await getClient()
      const doc = await payload.findGlobal({ slug: 'social-links', depth: 0 })
      // Jamais enregistré dans l'admin : liens par défaut.
      return doc?.updatedAt ? (doc as Partial<Record<SocialNetwork, string | null>>) : fallback
    }, fallback).catch(() => fallback)
    return SOCIAL_ORDER.flatMap((network) => {
      const url = values[network]?.trim()
      return url ? [{ network, url }] : []
    })
  },
)

/** Nettoie la saisie de recherche : espaces, longueur, jokers SQL (% et _). */
export const normalizeSearch = (raw?: string | string[]): string =>
  (Array.isArray(raw) ? raw[0] : raw || '')
    .replace(/[%_\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)

/**
 * Recherche dans les articles publiés : titre, chapô et texte de l'article.
 * Insensible à la casse et aux accents ; avec plusieurs mots, chacun doit être présent.
 */
export const searchArticles = async (q: string, { limit = 12, page = 1 } = {}) => {
  const payload = await getClient()
  return payload.find({
    collection: 'articles',
    where: {
      and: [
        published(),
        {
          or: [
            { title: { like: q } },
            // Titre + chapô + texte, sans accents : « senegal » trouve « Sénégal »
            { searchText: { like: foldForSearch(q) } },
          ],
        },
      ],
    } as never,
    sort: '-publishedAt',
    limit,
    page,
    depth: 1,
  })
}
