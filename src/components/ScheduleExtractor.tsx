"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import {
  IconAlertCircle, IconCalendarEvent, IconCalendarPlus, IconCheck,
  IconCopy, IconFileText, IconMapPin,
} from "@tabler/icons-react";
import { useToast } from "@/contexts/ToastContext";
import { saveSchedule, type ScheduleAttempt } from "@/lib/db/schedule";
import { useLocale } from "@/lib/i18n/LocaleContext";
import { tFormat } from "@/lib/i18n/translations";
import {
  canSave, extractionContext, parseSchedules, validDate,
  type DateEvidence, type Schedule,
} from "@/lib/scheduleExtraction";
import { createClient } from "@/lib/supabase/client";
import { trackUsage } from "@/lib/usageStats";
import HelpButton from "./HelpButton";

const panel = "min-w-0 rounded-(--wk-radius) border border-(--wk-border) bg-(--wk-surface) p-4 sm:p-5";
const field = "block mt-1.5 min-w-0 w-full rounded-(--wk-radius-sm) border border-(--wk-border) bg-(--wk-rail) px-3 py-2.5 text-sm font-normal text-(--wk-text) placeholder:text-(--wk-muted)";
const action = "wk-action cursor-pointer disabled:cursor-not-allowed disabled:opacity-50";
const highlight = "rounded bg-(--wk-accent-soft) text-(--wk-accent) font-semibold";
const sourceStyle = "whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]";

interface Extraction {
  source: string;
  baseDate: string;
  schedules: Schedule[];
}

function SourcePanel({ source, schedules, baseDate, activeStart }: Extraction & { activeStart?: number }) {
  const { t } = useLocale();
  const ranges = schedules.flatMap(row => row.evidence ?? [])
    .sort((a, b) => a.start - b.start || b.text.length - a.text.length);
  let cursor = 0;
  const segments = ranges.map(({ start, text }) => {
    if (start < cursor) return null; // Several events may share one date.
    const prefix = source.slice(cursor, start);
    cursor = start + text.length;
    return (
      <Fragment key={start}>
        {prefix}
        <mark className={`${highlight} aria-[current=true]:bg-(--wk-accent) aria-[current=true]:text-(--wk-surface)`}
          aria-current={activeStart === start ? "true" : undefined} id={`source-${start}`}>{text}</mark>
      </Fragment>
    );
  });

  return (
    <aside className={`${panel} hidden md:block sticky top-0`} aria-labelledby="schedule-source">
      <h3 id="schedule-source" className="flex items-center gap-2 font-semibold">
        <IconFileText size={18} aria-hidden />{t("se_source")}
      </h3>
      <p className="mt-1 text-xs text-(--wk-muted)">{tFormat(t("se_base_date"), { date: baseDate })}</p>
      <div tabIndex={0} role="region" aria-labelledby="schedule-source"
        className={`${sourceStyle} mt-4 max-h-[min(60dvh,calc(100dvh-13rem))] overflow-y-auto border-t border-(--wk-border) pt-3`}>
        {segments}{source.slice(cursor)}
      </div>
    </aside>
  );
}

function MobileSource({ source, evidence }: { source: string; evidence: DateEvidence | null }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const start = evidence?.start ?? 0;
  const end = start + (evidence?.text.length ?? 0);
  const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  const nextLine = source.indexOf("\n", end);
  const after = source.slice(end, nextLine < 0 ? undefined : nextLine);
  return (
    <details className="mt-2 md:hidden" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer rounded-(--wk-radius-sm) py-3 font-medium text-(--wk-accent)">
        {evidence ? t("se_related") : t("se_source")}
      </summary>
      {open && (
        <blockquote className={`${sourceStyle} mt-2 bg-(--wk-rail) p-3 rounded-(--wk-radius-sm)`}>
          {evidence ? (
            <>
              {before.length > 300 ? "…" + before.slice(-300) : before}
              <mark className={highlight}>{evidence.text}</mark>
              {after.length > 300 ? after.slice(0, 300) + "…" : after}
            </>
          ) : source}
        </blockquote>
      )}
    </details>
  );
}

interface CardProps {
  index: number;
  row: Schedule;
  source: string;
  baseDate: string;
  saveDisabled: boolean;
  onSelect: (start: number) => void;
  onEdit: (patch: Partial<Pick<Schedule, "date" | "time">>) => void;
  onCopy: () => void;
  onSave: () => void;
}

function ScheduleCard({ index: i, row, source, baseDate, saveDisabled, onSelect, onEdit, onCopy, onSave }: CardProps) {
  const { t } = useLocale();
  const locked = row.status !== "ready" && row.status !== "failed";
  const needsDate = !validDate(row.date);
  const evidence = row.evidence;
  const saveLabel = {
    ready: t("se_save_btn"), saving: t("se_saving"), failed: t("se_retry"), saved: t("se_saved"),
    unconfirmed: t("se_recheck"),
  }[row.status];
  return (
    <article aria-labelledby={`event-${i}`} className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold">
        <span className="text-(--wk-accent)">{tFormat(t("se_schedule_badge"), { n: i + 1 })}</span>
        <span className="md:hidden text-(--wk-muted)">{tFormat(t("se_base_date"), { date: baseDate })}</span>
      </div>
      <h3 id={`event-${i}`} className="mt-1 text-base font-semibold whitespace-pre-wrap">{row.content}</h3>
      {row.location && (
        <p className="mt-1 flex items-start gap-1 text-(--wk-muted)">
          <IconMapPin size={16} className="mt-0.5" aria-hidden />{row.location}
        </p>
      )}
      <div className="mt-3">
        {evidence ? (
          <p className="text-(--wk-muted)">
            {t("se_evidence")}{" "}
            <button className={`${highlight} hidden md:inline cursor-pointer px-1.5 py-0.5 underline underline-offset-2`}
              aria-controls={`source-${evidence.start}`}
              onFocus={() => onSelect(evidence.start)}
              onClick={() => onSelect(evidence.start)}>
              {evidence.text}
            </button>
            <span className={`${highlight} md:hidden px-1.5 py-0.5`}>{evidence.text}</span>
          </p>
        ) : <p className="text-(--wk-warning)">{t("se_unverified")}</p>}
        <MobileSource source={source} evidence={evidence} />
      </div>
      <div className="mt-3 grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] font-medium">
        <label>{t("se_date")}
          <input type="date" className={`${field} aria-invalid:border-(--wk-warning)`}
            value={row.date} required disabled={locked} aria-invalid={needsDate}
            aria-describedby={needsDate ? `review-${i}` : undefined}
            onChange={e => onEdit({ date: e.target.value })} />
        </label>
        <label>{t("se_time")}
          <input type="text" className={field} value={row.time} disabled={locked}
            onChange={e => onEdit({ time: e.target.value })} />
        </label>
      </div>
      <div role="status">
        {needsDate && <p id={`review-${i}`} className="mt-2 flex items-center gap-1 text-(--wk-warning)">
          <IconAlertCircle size={16} aria-hidden />{t("se_review")}
        </p>}
        {row.status === "failed" && <p className="mt-2 text-(--wk-danger)">{t("se_toast_save_fail")}</p>}
        {row.status === "unconfirmed" && <p className="mt-2 text-(--wk-warning)">{t("se_unconfirmed")}</p>}
        {row.status === "saved" && <p className="mt-2 flex items-center gap-1 text-(--wk-success)">
          <IconCheck size={16} aria-hidden />{t("se_toast_saved")}
        </p>}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <button className="flex min-h-11 cursor-pointer items-center gap-2 rounded-(--wk-radius-sm) px-3 text-(--wk-muted) hover:bg-(--wk-hover)"
          onClick={onCopy}>
          <IconCopy size={16} aria-hidden />{t("copy")}
        </button>
        <button className={action} disabled={saveDisabled || !canSave(row)} onClick={onSave}>
          {row.status === "saved" ? <IconCheck size={16} aria-hidden /> : <IconCalendarPlus size={16} aria-hidden />}
          {saveLabel}
        </button>
      </div>
    </article>
  );
}

export default function ScheduleExtractor() {
  const { t } = useLocale();
  const toast = useToast();
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Extraction | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // undefined while checking, null when the user could not be verified.
  const [userId, setUserId] = useState<string | null>();
  const [activeStart, setActiveStart] = useState<number>();
  const heading = useRef<HTMLHeadingElement>(null);
  const saveLock = useRef(false);
  const schedules = result?.schedules ?? [];
  const saving = schedules.some(row => row.status === "saving");
  const saveDisabled = !userId || saving;
  const pending = schedules.filter(canSave);
  const reviewCount = schedules.filter(row => !validDate(row.date)).length;
  const savedCount = schedules.filter(row => row.status === "saved").length;
  const allSaved = savedCount === schedules.length;

  useEffect(() => {
    if (userId !== undefined) return;
    let active = true;
    createClient().auth.getUser().then(({ data, error }) => {
      if (active) setUserId(error ? null : data.user?.id ?? null);
    }).catch(() => {
      if (active) setUserId(null);
    });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (schedules.length) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
  }, [schedules.length]);

  function selectEvidence(start: number) {
    setActiveStart(start);
    // Scroll inside the source only, keeping the selected card and keyboard focus in place.
    const mark = document.getElementById(`source-${start}`);
    const pane = mark?.parentElement;
    if (!mark || !pane) return;
    const bounds = pane.getBoundingClientRect();
    const target = mark.getBoundingClientRect();
    if (target.top < bounds.top || target.bottom > bounds.bottom) {
      pane.scrollTop += target.top - bounds.top - (bounds.height - target.height) / 2;
    }
  }

  async function handleExtract() {
    if (loading || saving || saveLock.current || !input.trim()) return;
    const source = input;
    const { baseDate, systemPrompt } = extractionContext(new Date());
    setLoading(true);
    setError("");
    setResult(null);
    setActiveStart(undefined);
    try {
      const res = await fetch("/api/groq", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: source }], systemPrompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("unknown_error"));
      const rows = parseSchedules(data.result, source);
      if (!rows.length) {
        setError(t("se_error_no_schedule"));
      } else {
        setResult({ source, baseDate, schedules: rows });
        trackUsage("schedule");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("se_error_extract"));
    } finally {
      setLoading(false);
    }
  }

  function updateRow(index: number, patch: Partial<Pick<Schedule, "date" | "time" | "status" | "attempt">>) {
    setResult(current => current && ({
      ...current,
      schedules: current.schedules.map((row, i) => {
        if (i !== index) return row;
        if (patch.status === "ready" && row.status !== "ready" && row.status !== "failed") return row;
        return { ...row, ...patch };
      }),
    }));
  }

  async function save(onlyIndex?: number) {
    if (saveLock.current || saving || !userId) return;
    const targets = schedules.flatMap((row, index) =>
      (onlyIndex === undefined || onlyIndex === index) && canSave(row) ? [{ row, index }] : []
    );
    if (!targets.length) return;
    saveLock.current = true;
    try {
      const outcomes = await Promise.all(targets.map(async ({ row, index }) => {
        let attempt: ScheduleAttempt | undefined = row.attempt;
        try {
          attempt ??= {
            id: crypto.randomUUID(), user_id: userId, title: row.content,
            date: row.date, time: row.time.trim() || null, location: row.location || null,
          };
          updateRow(index, { status: "saving", attempt });
          const status = await saveSchedule(attempt, row.status === "unconfirmed");
          updateRow(index, { status });
          return status;
        } catch {
          const status = attempt ? "unconfirmed" : "failed";
          updateRow(index, { status });
          return status;
        }
      }));
      if (outcomes.includes("unconfirmed")) {
        toast.error(t("se_unconfirmed"));
      } else if (outcomes.includes("failed")) {
        toast.error(t(outcomes.includes("saved") ? "se_toast_some_fail" : "se_toast_save_fail"));
      } else {
        toast.success(t(onlyIndex === undefined && !reviewCount ? "se_toast_all_saved" : "se_toast_saved"));
      }
    } finally {
      saveLock.current = false;
    }
  }

  async function copy(row: Schedule) {
    const lines = [
      validDate(row.date) && `${t("se_date")}: ${row.date}`,
      `${t("se_content")}: ${row.content}`,
      row.time.trim() && `${t("se_time")}: ${row.time.trim()}`,
      row.location && `${t("se_location")}: ${row.location}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.filter(Boolean).join("\n"));
      toast.success(t("copied"));
    } catch {
      toast.error(t("se_copy_failed"));
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 text-sm [overflow-wrap:anywhere]">
      <div className={panel}>
        <label htmlFor="schedule-input" className="font-semibold">{t("se_label")}</label>
        <textarea id="schedule-input" value={input} onChange={e => setInput(e.target.value)}
          placeholder={t("se_ph_input")} rows={4} className={`${field} resize-y leading-6`} />
        <div className="mt-3 flex justify-end">
          <button className={action} onClick={handleExtract} disabled={loading || saving || !input.trim()}>
            <IconCalendarEvent size={18} aria-hidden />
            {loading ? t("se_loading") : t("se_extract_btn")}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-(--wk-danger)">{error}</p>}

      {result && (
        <section aria-labelledby="schedule-results">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="schedule-results" tabIndex={-1} ref={heading} className="font-semibold text-base">
                {tFormat(t("se_result_count"), { n: schedules.length })}
              </h2>
              <div role="status" className="flex flex-wrap gap-x-3 text-sm">
                {userId === undefined && <span className="text-(--wk-muted)">{t("se_auth_checking")}</span>}
                {userId === null && (
                  <button className="cursor-pointer text-(--wk-warning) underline" onClick={() => setUserId(undefined)}>
                    {t("se_auth_retry")}
                  </button>
                )}
                {savedCount > 0 && <span className="text-(--wk-muted)">
                  {tFormat(t("se_progress"), { saved: savedCount, remaining: schedules.length - savedCount })}
                </span>}
                {reviewCount > 0 && <span className="text-(--wk-warning)">{tFormat(t("se_review_count"), { n: reviewCount })}</span>}
              </div>
            </div>
            <button className={action} onClick={() => save()} disabled={saveDisabled || !pending.length}>
              {allSaved ? <IconCheck size={18} aria-hidden /> : <IconCalendarPlus size={18} aria-hidden />}
              {allSaved ? t("se_saved_all") : saving ? t("se_saving")
                : !pending.length || pending.length === schedules.length ? t("se_save_all_btn")
                : tFormat(t("se_save_remaining"), { n: pending.length })}
            </button>
          </div>
          <div className="grid items-start gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <SourcePanel {...result} activeStart={activeStart} />
            <div className="grid min-w-0 gap-3">
              {schedules.map((row, i) => (
                <ScheduleCard
                  key={i} row={row} index={i} source={result.source} baseDate={result.baseDate}
                  saveDisabled={saveDisabled}
                  onSelect={selectEvidence}
                  onEdit={patch => updateRow(i, { ...patch, status: "ready", attempt: undefined })}
                  onCopy={() => copy(row)}
                  onSave={() => save(i)}
                />
              ))}
            </div>
          </div>
        </section>
      )}
      <HelpButton title={t("help_se_title")} steps={[
        { step: t("help_se_1_step"), desc: t("help_se_1_desc") },
        { step: t("help_se_2_step"), desc: t("help_se_2_desc") },
        { step: t("help_se_3_step"), desc: t("help_se_3_desc") },
        { step: t("help_se_4_step"), desc: t("help_se_4_desc") },
      ]} />
    </div>
  );
}
