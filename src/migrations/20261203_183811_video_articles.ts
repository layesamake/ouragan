import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

import { contentHasVideo } from '../lib/videoEmbed'

/**
 * Rubrique Vidéos : case cachée « contient une vidéo » des articles, remplie ici pour les
 * articles existants (bloc Vidéo ou lien vidéo seul sur sa ligne), puis tenue à jour à chaque
 * enregistrement par un hook. La rubrique Vidéos affiche ses articles + ceux cochés.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "articles" ADD COLUMN IF NOT EXISTS "has_video" boolean DEFAULT false;
  ALTER TABLE "_articles_v" ADD COLUMN IF NOT EXISTS "version_has_video" boolean DEFAULT false;
  CREATE INDEX IF NOT EXISTS "articles_has_video_idx" ON "articles" USING btree ("has_video");
  CREATE INDEX IF NOT EXISTS "_articles_v_version_version_has_video_idx" ON "_articles_v" USING btree ("version_has_video");`)

  const withVideo = async (query: ReturnType<typeof sql>) => {
    const { rows } = (await db.execute(query)) as { rows: { id: number; content: unknown }[] }
    return rows.filter((r) => contentHasVideo(r.content)).map((r) => Number(r.id))
  }

  const articleIds = await withVideo(
    sql`SELECT "id", "content" FROM "articles" WHERE "content" IS NOT NULL`,
  )
  if (articleIds.length) {
    await db.execute(
      sql.raw(`UPDATE "articles" SET "has_video" = true WHERE "id" IN (${articleIds.join(',')});`),
    )
  }

  const versionIds = await withVideo(
    sql`SELECT "id", "version_content" AS "content" FROM "_articles_v"
        WHERE "latest" = true AND "version_content" IS NOT NULL`,
  )
  if (versionIds.length) {
    await db.execute(
      sql.raw(
        `UPDATE "_articles_v" SET "version_has_video" = true WHERE "id" IN (${versionIds.join(',')});`,
      ),
    )
  }
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DROP INDEX IF EXISTS "articles_has_video_idx";
  DROP INDEX IF EXISTS "_articles_v_version_version_has_video_idx";
  ALTER TABLE "articles" DROP COLUMN "has_video";
  ALTER TABLE "_articles_v" DROP COLUMN "version_has_video";`)
}
