import { db, pool } from "@/db";
import { schemaIssues } from "@/db/ensure-schema";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

/**
 * Diagnostic endpoint: tells you exactly WHY the app can't work on a host.
 * curl https://<site>/api/health
 */
export async function GET() {
  try {
    await db.execute(sql`select 1`);
  } catch (err) {
    return Response.json(
      {
        ok: false,
        stage: "database",
        error: (err as Error)?.message?.slice(0, 300) ?? "unknown",
        hint: "Проверь DATABASE_URL в переменных окружения (включая ?sslmode=require для Neon/Supabase) и перезадеплой.",
      },
      { status: 500 },
    );
  }

  const issues = await schemaIssues(pool);
  if (issues.length > 0) {
    return Response.json(
      {
        ok: false,
        stage: "schema",
        missing: issues,
        hint: "Схема БД устарела. Обычно приложение чинит её само при старте — перезагрузи сервер (redeploy). Если не помогло, локально выполни: npx drizzle-kit push --force",
      },
      { status: 500 },
    );
  }

  return Response.json({ ok: true, stage: "ready" });
}
