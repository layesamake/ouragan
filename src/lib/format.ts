import type { Article, Author, Category, Media } from '../payload-types'

const TZ = 'Africa/Dakar'

/** Formateur de date à l'heure de Dakar ; chaîne vide sans date. */
const dateFormat =
  (options: Intl.DateTimeFormatOptions) =>
  (iso?: string | Date | null): string =>
    iso ? new Intl.DateTimeFormat('fr-SN', { timeZone: TZ, ...options }).format(new Date(iso)) : ''

export const formatDate = dateFormat({ dateStyle: 'long' })
export const formatFullDate = dateFormat({ dateStyle: 'full' })
const HOUR = { hour: '2-digit', minute: '2-digit' } as const
export const formatDateTime = dateFormat({
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  ...HOUR,
})
export const formatTime = dateFormat(HOUR)

/** « Il y a 5 min », « Il y a 3 h », sinon la date. */
export const timeAgo = (iso?: string | null): string => {
  if (!iso) return ''
  const diff = (Date.now() - new Date(iso).getTime()) / 1000
  if (diff < 60) return "À l'instant"
  if (diff < 3600) return `Il y a ${Math.floor(diff / 60)} min`
  if (diff < 86400) return `Il y a ${Math.floor(diff / 3600)} h`
  return formatDate(iso)
}

export const todayLabel = (): string =>
  dateFormat({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })(new Date())

/** Message lisible d'une erreur quelconque. */
export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

export const asCategory = (c: Article['category'] | null | undefined): Category | null =>
  c && typeof c === 'object' ? c : null

export const asAuthor = (a: Article['author'] | null | undefined): Author | null =>
  a && typeof a === 'object' ? a : null

export const asMedia = (m: unknown): Media | null =>
  m && typeof m === 'object' && 'url' in m ? (m as Media) : null

export const imageUrl = (
  m: Media | null,
  size: 'thumbnail' | 'card' | 'hero' = 'card',
): string | null => {
  const url = m?.sizes?.[size]?.url || m?.url || null
  // Payload renvoie des URL absolues quand serverURL est défini : on les rend
  // relatives pour que next/image les optimise comme fichiers locaux.
  return url ? url.replace(/^https?:\/\/[^/]+(?=\/api\/media\/)/, '') : null
}

/** « 1 Lecture », « 19 893 Lectures » */
export function formatViews(n?: number | null): string {
  const v = n || 0
  return `${v.toLocaleString('fr-FR')} ${v > 1 ? 'Lectures' : 'Lecture'}`
}

/** « 1 Commentaire », « 23 Commentaires » */
export function formatComments(n?: number | null): string {
  const v = n || 0
  return `${v.toLocaleString('fr-FR')} ${v > 1 ? 'Commentaires' : 'Commentaire'}`
}

/** Article de la rubrique Vidéos (repérée par son nom ou son adresse, accents ignorés). */
export function isVideoCategory(c: Category | null | undefined): boolean {
  if (!c) return false
  const norm = (v?: string | null) =>
    (v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
  return norm(c.slug) === 'videos' || norm(c.name) === 'videos'
}
