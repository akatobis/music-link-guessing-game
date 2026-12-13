"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import { ArrowRight, CircleAlert, RefreshCw, Terminal } from "lucide-react";

/**
 * Full-page diagnostic shown when the app cannot talk to PostgreSQL —
 * instead of an opaque 500 it tells the deployer exactly what to check.
 */
export default function DbError({ message }: { message?: string }) {
  const pathname = usePathname();

  return (
    <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-2xl flex-col items-center justify-center px-4 py-16">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="glass w-full rounded-[2rem] p-8 sm:p-10"
      >
        <div className="mx-auto mb-6 grid size-16 place-items-center rounded-2xl bg-neon/15 text-neon">
          <CircleAlert className="size-8" />
        </div>
        <h1 className="font-display text-center text-2xl font-extrabold sm:text-3xl">
          Не удалось подключиться к <span className="text-grad">базе данных</span>
        </h1>
        <p className="mx-auto mt-3 max-w-md text-center text-sm text-white/55">
          Приложение запущено, но не может прочитать PostgreSQL. Проверь три
          пункта ниже — обычно этого достаточно.
        </p>

        <ol className="mt-7 space-y-3 text-sm text-white/65">
          <li className="flex gap-3 rounded-2xl border border-white/8 bg-white/[0.03] p-4">
            <span className="font-display shrink-0 font-bold text-neon">1</span>
            <span>
              В переменных окружения задан{" "}
              <code className="rounded bg-white/10 px-1.5 py-0.5 text-xs">
                DATABASE_URL
              </code>{" "}
              — на Vercel: Settings → Environment Variables, затем{" "}
              <b className="text-white">Redeploy</b>.
            </span>
          </li>
          <li className="flex gap-3 rounded-2xl border border-white/8 bg-white/[0.03] p-4">
            <span className="font-display shrink-0 font-bold text-neon">2</span>
            <span>
              Строка подключения целиком, с{" "}
              <code className="rounded bg-white/10 px-1.5 py-0.5 text-xs">
                ?sslmode=require
              </code>{" "}
              для Neon / Supabase / AWS. Схему приложение накатывает само.
            </span>
          </li>
          <li className="flex gap-3 rounded-2xl border border-white/8 bg-white/[0.03] p-4">
            <span className="font-display shrink-0 font-bold text-neon">3</span>
            <span className="min-w-0">
              Открой{" "}
              <a
                href="/api/health"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-aqua underline underline-offset-2"
              >
                /api/health
                <ArrowRight className="size-3" />
              </a>{" "}
              — там написано, что именно не так (БД или схема).
            </span>
          </li>
        </ol>

        {message && (
          <pre className="mt-5 overflow-x-auto rounded-2xl border border-white/8 bg-black/40 p-4 text-left text-[11px] leading-relaxed text-white/45">
            {message.slice(0, 600)}
          </pre>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex items-center gap-2 rounded-full bg-gradient-to-r from-neon to-viol px-6 py-3 text-sm font-bold transition-transform hover:scale-105 active:scale-95"
          >
            <RefreshCw className="size-4" /> Попробовать снова
          </button>
          <Link
            href="/api/health"
            target="_blank"
            className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-6 py-3 text-sm font-semibold text-white/75 transition-colors hover:bg-white/10"
          >
            <Terminal className="size-4" /> Диагностика
          </Link>
        </div>

        <p className="mt-5 text-center text-[11px] text-white/30">
          Локальная проверка перед деплоем:{" "}
          <code className="rounded bg-white/8 px-1.5 py-0.5">
            curl /api/health
          </code>{" "}
          должен вернуть {`{"ok":true,"stage":"ready"}`}
        </p>
      </motion.div>
    </div>
  );
}
