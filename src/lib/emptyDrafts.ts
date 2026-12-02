import type { Payload } from 'payload'

/**
 * Cliquer sur « Nouvel article » crée tout de suite un brouillon (sauvegarde automatique).
 * Si l'on repart sans rien écrire, ce brouillon vide reste dans la liste (« Sans titre ») et
 * fait échouer la publication groupée quand on le coche avec les autres.
 *
 * Supprime les brouillons jamais publiés, sans titre ni rubrique ni texte, modifiés il y a plus
 * d'une heure (pour ne pas toucher à un article en cours d'écriture).
 */
export async function deleteEmptyDrafts(payload: Payload, olderThanMs = 60 * 60 * 1000) {
  const before = new Date(Date.now() - olderThanMs).toISOString()
  const { docs } = await payload.find({
    collection: 'articles',
    where: {
      and: [
        { _status: { not_equals: 'published' } },
        { updatedAt: { less_than: before } },
        { or: [{ title: { exists: false } }, { title: { equals: '' } }] },
        { category: { exists: false } },
        { content: { exists: false } },
      ],
    },
    limit: 100,
    depth: 0,
    select: { title: true },
    overrideAccess: true,
  })
  let deleted = 0
  for (const doc of docs) {
    // Jamais publié : aucune version publiée ne doit exister.
    const published = await payload.countVersions({
      collection: 'articles',
      where: {
        and: [{ parent: { equals: doc.id } }, { 'version._status': { equals: 'published' } }],
      },
      overrideAccess: true,
    })
    if (published.totalDocs > 0) continue
    await payload.delete({ collection: 'articles', id: doc.id, overrideAccess: true })
    deleted++
  }
  if (deleted) payload.logger.info(`Brouillons vides supprimés : ${deleted}`)
  return deleted
}
