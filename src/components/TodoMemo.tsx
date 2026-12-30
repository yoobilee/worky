"use client";


import HelpButton from "./HelpButton";
import { useState, useEffect, useRef, useCallback } from "react";
import ConfirmModal from "./ConfirmModal";
import { IconTrash, IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { createClient } from "@/lib/supabase/client";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { getTodos, upsertTodos, getPastTodoRows, updateTodoInRow, getRowsByOriginalId, deleteTodoFromRow } from "@/lib/db/todos";
import { EMPTY_MEMOS, getMemoAutosave, type MemoState, type MemoField, type MemoSnapshot } from "@/lib/memoAutosave";
import { useToast } from "@/contexts/ToastContext";
import { useLocale } from "@/lib/i18n/LocaleContext";
import { tFormat } from "@/lib/i18n/translations";
import type { TranslationKey } from "@/lib/i18n/translations";

interface Todo {
  id: string;
  text: string;
  completed: boolean;
  createdAt: number;
  carriedOver?: boolean;
  originalDate?: string;
  originalId?: string;  // 이월 원본 todo의 id (중복 방지용)
}

// 목록은 항상 불러온 날짜와 함께 다룬다. "ready"일 때만 편집하고 저장한다.
interface TodoList {
  date: string;
  todos: Todo[];
  status: "loading" | "ready" | "failed";
}

const TODO_SAVE_TOAST_SCOPE = "todo-save";

// 진행 중인 할 일 저장. 저장이 끝나기 전의 목록을 읽어 와 편집하면 방금 저장한 내용을 덮어쓰므로
// 조회 전에 기다린다. 다른 화면에 다녀와도 유지되도록 컴포넌트 밖에 둔다.
const pendingTodoWrites = new Set<Promise<void>>();

function trackTodoWrite<T>(write: Promise<T>): Promise<T> {
  const settled: Promise<void> = write.then(() => {}, () => {}).then(() => { pendingTodoWrites.delete(settled); });
  pendingTodoWrites.add(settled);
  return write;
}

type MemoTab = "업무" | "회의" | "개인";

const MEMO_TABS: { id: MemoTab; labelKey: TranslationKey }[] = [
  { id: "업무", labelKey: "todo_tab_memo_work" },
  { id: "회의", labelKey: "todo_tab_memo_meeting" },
  { id: "개인", labelKey: "todo_tab_memo_personal" },
];

const MEMO_DB_KEYS: Record<MemoTab, MemoField> = {
  업무: "work_memo",
  회의: "meeting_memo",
  개인: "personal_memo",
};

function memoToastScope(userId: string, field: MemoField) {
  return `memo:${userId}:${field}`;
}

const LEFT_RATIO_KEY = "todoMemoLeftRatio";
const MIN_RATIO = 0.4;
const MAX_RATIO = 0.6;

const DAY_LABELS_KO = ["일", "월", "화", "수", "목", "금", "토"];
const DAY_LABELS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES_KO = ["1월","2월","3월","4월","5월","6월","7월","8월","9월","10월","11월","12월"];
const MONTH_NAMES_EN = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function todayKey(): string {
  return toDateKey(new Date());
}

function shiftDate(dateStr: string, delta: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + delta);
  return toDateKey(d);
}

function formatDateLabel(dateStr: string, locale: string, t: (k: TranslationKey) => string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const labels = locale === "en" ? DAY_LABELS_EN : DAY_LABELS_KO;
  const dow = labels[new Date(y, m - 1, d).getDay()];
  if (dateStr === todayKey()) return tFormat(t("todo_today"), { m: String(m), d: String(d), dow });
  return tFormat(t("todo_date"), { m: String(m), d: String(d), dow });
}

function formatOriginalDate(dateStr: string, t: (k: TranslationKey) => string): string {
  const yesterday = shiftDate(todayKey(), -1);
  if (dateStr === yesterday) return t("todo_carried_yesterday");
  const [, m, d] = dateStr.split("-").map(Number);
  return tFormat(t("todo_carried_from"), { m: String(m), d: String(d) });
}

// 과거 날짜 미완료 항목 → 오늘로 이월 (id 기반 중복 방지)
function mergeCarryovers(existingTodos: Todo[], pastRows: { date: string; todos: Todo[] }[]): Todo[] {
  const carriedIds = new Set(
    existingTodos.filter((t) => t.carriedOver && t.originalId).map((t) => t.originalId!)
  );

  const newCarryovers: Todo[] = [];

  for (const row of pastRows) {
    for (const t of row.todos) {
      if (t.completed || t.carriedOver) continue;
      if (carriedIds.has(t.id)) continue;
      newCarryovers.push({
        id: crypto.randomUUID(),
        text: t.text,
        completed: false,
        createdAt: Date.now(),
        carriedOver: true,
        originalDate: row.date,
        originalId: t.id,
      });
      carriedIds.add(t.id);
    }
  }

  if (newCarryovers.length === 0) return existingTodos;
  return [...newCarryovers, ...existingTodos];
}

// 원본의 완료 상태를 다른 날짜로 이월된 복사본에 반영한다.
async function syncCarriedCopies(userId: string, originalDate: string, originalId: string, completed: boolean): Promise<void> {
  const rows = await getRowsByOriginalId(userId, originalId);
  const results = await Promise.allSettled(rows.map(async (row) => {
    if (row.date === originalDate) return; // 원본이 있는 행은 changeTodos가 저장한다
    const match = row.todos.find((t) => t.originalId === originalId);
    if (!match) return;
    if (completed) {
      // 원본 완료 → 이월된 복사본은 더 이상 필요 없으므로 삭제
      await deleteTodoFromRow(userId, row.date, match.id);
    } else if (match.completed) {
      // 원본을 다시 미완료로 되돌린 경우 (드문 케이스) — 기존처럼 동기화
      await updateTodoInRow(userId, row.date, match.id, completed);
    }
  }));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

export default function TodoMemo() {
  const [auth, setAuth] = useState<{ userId: string | null | undefined; version: number; revision: number; failed: boolean }>({ userId: undefined, version: 0, revision: 0, failed: false });
  const retryAuthRef = useRef<() => void>(() => {});
  const { dismissScope } = useToast();

  useEffect(() => {
    const supabase = createClient();
    let active = true;
    let authVersion = 0;
    let previousUser: string | null | undefined;
    let checking = false;
    let failed = false;
    const updateUser = (uid: string | null) => {
      if (previousUser && previousUser !== uid) {
        for (const field of Object.values(MEMO_DB_KEYS)) dismissScope(memoToastScope(previousUser, field));
      }
      previousUser = uid;
      failed = false;
      setAuth(previous => ({ userId: uid, version: previous.version + (previous.userId === uid ? 0 : 1), revision: previous.revision + 1, failed: false }));
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active || event === "INITIAL_SESSION" || (event !== "SIGNED_OUT" && !session)) return;
      authVersion += 1;
      updateUser(session?.user.id ?? null);
    });
    const checkUser = async () => {
      if (!active || checking) return;
      checking = true;
      const version = authVersion;
      try {
        const { data, error } = await supabase.auth.getUser();
        if (!active || version !== authVersion) return;
        if (!error || isAuthSessionMissingError(error)) updateUser(data.user?.id ?? null);
        else throw error;
      } catch {
        if (active && version === authVersion) {
          failed = true;
          setAuth(previous => ({ ...previous, failed: true }));
        }
      } finally {
        checking = false;
      }
    };
    const reconnectOnline = () => { if (failed) void checkUser(); };
    retryAuthRef.current = reconnectOnline;
    window.addEventListener("online", reconnectOnline);
    void checkUser();
    return () => {
      active = false;
      window.removeEventListener("online", reconnectOnline);
      subscription.unsubscribe();
    };
  }, [dismissScope]);

  // Reset account-specific component state when authentication changes.
  return <TodoMemoContent key={auth.version} userId={auth.userId} authRevision={auth.revision}
    authFailed={auth.failed} retryAuth={() => retryAuthRef.current()} />;
}

function TodoMemoContent({ userId, authRevision, authFailed, retryAuth }: {
  userId: string | null | undefined; authRevision: number; authFailed: boolean; retryAuth: () => void;
}) {
  const unusedTestVariable = "이건 안 쓰이는 변수예요";
  try {
    JSON.parse("invalid json for test");
  } catch (e) {
    // 에러를 무시함 (테스트용 - CodeRabbit이 지적할 만한 패턴)
  }
  const toast = useToast();
  const { t, locale } = useLocale();
  const DAY_LABELS = locale === "en" ? DAY_LABELS_EN : DAY_LABELS_KO;
  const MONTH_NAMES = locale === "en" ? MONTH_NAMES_EN : MONTH_NAMES_KO;
  const [todoList,     setTodoList]     = useState<TodoList>(() => ({ date: todayKey(), todos: [], status: "loading" }));
  const { date: selectedDate, todos, status: todoStatus } = todoList;
  const [input,        setInput]        = useState("");
  const [memoTab,        setMemoTab]        = useState<MemoTab>("업무");
  const [confirmAction,  setConfirmAction]  = useState<"completed" | { field: MemoField; displayed: MemoState } | null>(null);
  const [memoSnapshot, setMemoSnapshot] = useState(EMPTY_MEMOS);
  const [memoConnection, setMemoConnection] = useState(0);
  const memoField = MEMO_DB_KEYS[memoTab];
  const displayedMemo = memoSnapshot[memoField];
  const { value: memoValue, status, loaded: memoLoaded, conflict } = displayedMemo;
  const saveStatus = authFailed ? "failed" : status;
  const [hydrated,     setHydrated]     = useState(false);

  // 커스텀 날짜 피커
  const [pickerOpen,  setPickerOpen]  = useState(false);
  const [pickerYear,  setPickerYear]  = useState(() => new Date().getFullYear());
  const [pickerMonth, setPickerMonth] = useState(() => new Date().getMonth());

  // 좌우 패널 리사이즈
  const [leftRatio,    setLeftRatio]    = useState(0.5);
  const [isDragging,   setIsDragging]   = useState(false);
  const [isLargeScreen, setIsLargeScreen] = useState(false);

  const inputRef        = useRef<HTMLInputElement>(null);
  const memoStoreRef    = useRef<ReturnType<typeof getMemoAutosave> | null>(null);
  const lastReconnect   = useRef<number | null>(null);
  const authRevisionRef = useRef(authRevision);
  const pickerRef       = useRef<HTMLDivElement>(null);
  const todoLoadIdRef   = useRef(0);
  const containerRef    = useRef<HTMLDivElement>(null);
  const leftRatioRef    = useRef(leftRatio);

  // 패널 비율 복원 + 화면 크기 감지
  useEffect(() => {
    const saved = localStorage.getItem(LEFT_RATIO_KEY);
    if (saved) {
      const ratio = parseFloat(saved);
      if (!isNaN(ratio) && ratio >= MIN_RATIO && ratio <= MAX_RATIO) {
        setLeftRatio(ratio);
        leftRatioRef.current = ratio;
      }
    }

    const mq = window.matchMedia("(min-width: 1024px)");
    setIsLargeScreen(mq.matches);
    const handleChange = (e: MediaQueryListEvent) => setIsLargeScreen(e.matches);
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  // 패널 드래그 리사이즈
  const handleDragStart = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const ratio = Math.min(MAX_RATIO, Math.max(MIN_RATIO, (e.clientX - rect.left) / rect.width));
      leftRatioRef.current = ratio;
      setLeftRatio(ratio);
    };
    const handleMouseUp = () => {
      setIsDragging(false);
      localStorage.setItem(LEFT_RATIO_KEY, String(leftRatioRef.current));
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging]);

  // 피커 외부 클릭 닫기
  useEffect(() => {
    if (!pickerOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [pickerOpen]);

  // Recovery may arrive before or after disposal. Allow one automatic
  // reconnect per auth notification, and allow the user to retry manually.
  useEffect(() => {
    authRevisionRef.current = authRevision;
    if (userId && !memoStoreRef.current && lastReconnect.current !== null && lastReconnect.current !== authRevision) {
      lastReconnect.current = authRevision;
      setMemoConnection(version => version + 1);
    }
  }, [userId, authRevision]);

  const { dismissScope } = toast;
  useEffect(() => {
    if (!userId) return;
    const store = getMemoAutosave(userId);
    memoStoreRef.current = store;
    let previous: MemoSnapshot | undefined;
    const unsubscribe = store.subscribe((snapshot, disposed) => {
      if (disposed) {
        memoStoreRef.current = null;
        setMemoSnapshot({
          work_memo: { ...EMPTY_MEMOS.work_memo, status: "failed" },
          meeting_memo: { ...EMPTY_MEMOS.meeting_memo, status: "failed" },
          personal_memo: { ...EMPTY_MEMOS.personal_memo, status: "failed" },
        });
        if (lastReconnect.current !== authRevisionRef.current) {
          lastReconnect.current = authRevisionRef.current;
          setMemoConnection(version => version + 1);
        }
        return;
      }
      for (const field of Object.values(MEMO_DB_KEYS)) {
        if (snapshot[field].loaded) lastReconnect.current = null;
        if ((snapshot[field].status === "saved" || snapshot[field].status === "conflict") && snapshot[field] !== previous?.[field]) {
          // These states supersede the failure notification for this field.
          dismissScope(memoToastScope(userId, field));
        }
      }
      previous = snapshot;
      setMemoSnapshot(snapshot);
    });
    return () => {
      memoStoreRef.current = null;
      unsubscribe();
    };
  }, [userId, memoConnection, dismissScope]);

  // 날짜의 할 일을 불러온다. 오늘이면 이월까지 끝낸 뒤 편집할 수 있게 한다.
  const loadTodos = useCallback(async (date: string) => {
    const loadId = ++todoLoadIdRef.current;
    // 다른 날짜로 옮겼거나 화면을 떠났으면 늦게 온 결과를 화면과 저장에 쓰지 않는다.
    const isCurrent = () => loadId === todoLoadIdRef.current;
    const finish = (status: "ready" | "failed", loaded: Todo[] = []) => {
      setTodoList({ date, todos: loaded, status });
      setHydrated(true);
    };
    if (!userId) {
      // undefined는 사용자 확인 실패라서 할 일이 없는지 알 수 없다.
      finish(userId === null ? "ready" : "failed");
      return;
    }
    setTodoList({ date, todos: [], status: "loading" });
    try {
      await Promise.all(pendingTodoWrites);
      if (!isCurrent()) return;
      let loaded: Todo[] = await getTodos(userId, date);
      if (!isCurrent()) return;
      if (date === todayKey()) {
        const merged = mergeCarryovers(loaded, await getPastTodoRows(userId, date));
        if (!isCurrent()) return;
        if (merged !== loaded) await trackTodoWrite(upsertTodos(userId, date, merged));
        if (!isCurrent()) return;
        loaded = merged;
      }
      finish("ready", loaded);
    } catch (error) {
      if (!isCurrent()) return;
      console.error("할 일 조회 실패:", error);
      finish("failed");
    }
  }, [userId]);

  // 초기 로드
  useEffect(() => {
    if (userId === undefined && !authFailed) return;
    void loadTodos(todayKey());
    return () => { todoLoadIdRef.current += 1; };
  }, [userId, authFailed, loadTodos]);

  const notifyTodoSaveFailure = (error: unknown) => {
    console.error("할 일 저장 실패:", error);
    toast.error(t("todo_save_fail"), TODO_SAVE_TOAST_SCOPE);
  };

  // 사용자의 변경만 저장한다. 저장 날짜는 화면의 목록을 불러온 날짜다.
  const changeTodos = (next: Todo[]) => {
    if (todoStatus !== "ready") return;
    setTodoList({ date: selectedDate, todos: next, status: "ready" });
    if (userId) trackTodoWrite(upsertTodos(userId, selectedDate, next)).catch(notifyTodoSaveFailure);
  };

  // 날짜 이동
  const goToDate = (newDate: string) => {
    setPickerOpen(false);
    void loadTodos(newDate);
  };

  const openPicker = () => {
    const [y, m] = selectedDate.split("-").map(Number);
    setPickerYear(y);
    setPickerMonth(m - 1);
    setPickerOpen(true);
  };

  const prevPickerMonth = () => setPickerMonth((m) => m === 0 ? (setPickerYear((y) => y - 1), 11) : m - 1);
  const nextPickerMonth = () => setPickerMonth((m) => m === 11 ? (setPickerYear((y) => y + 1), 0) : m + 1);

  // 피커 날짜 그리드 계산
  const pickerFirstDow    = new Date(pickerYear, pickerMonth, 1).getDay();
  const pickerDaysInMonth = new Date(pickerYear, pickerMonth + 1, 0).getDate();
  const pickerCells: (number | null)[] = [
    ...Array(pickerFirstDow).fill(null),
    ...Array.from({ length: pickerDaysInMonth }, (_, i) => i + 1),
  ];
  while (pickerCells.length % 7 !== 0) pickerCells.push(null);

  const handleMemoChange = (value: string) => {
    if (!userId) return;
    const field = MEMO_DB_KEYS[memoTab];
    const scope = memoToastScope(userId, field);
    toast.dismissScope(scope);
    memoStoreRef.current?.edit(field, value, () => toast.error(t("todo_memo_save_fail"), scope), displayedMemo);
  };

  const retryMemo = () => {
    if (authFailed) { retryAuth(); return; }
    if (!userId) return;
    const field = MEMO_DB_KEYS[memoTab];
    const scope = memoToastScope(userId, field);
    const onFailure = () => toast.error(t("todo_memo_save_fail"), scope);
    const store = memoStoreRef.current;
    if (displayedMemo.conflict) {
      if (store?.reapply(field, onFailure, displayedMemo)) toast.dismissScope(scope);
      return;
    }
    toast.dismissScope(scope);
    if (!store) {
      lastReconnect.current = authRevisionRef.current;
      setMemoConnection(version => version + 1);
    } else store.retry(field, onFailure, displayedMemo);
  };

  const handleTabChange = (tab: MemoTab) => setMemoTab(tab);

  const clearMemo = () => setConfirmAction({ field: memoField, displayed: displayedMemo });
  const doClearMemo = () => {
    if (userId && confirmAction && confirmAction !== "completed") {
      const { field, displayed } = confirmAction;
      const scope = memoToastScope(userId, field);
      toast.dismissScope(scope);
      memoStoreRef.current?.clear(field, () => toast.error(t("todo_memo_clear_fail"), scope), displayed);
    }
    setConfirmAction(null);
  };

  const addTodo = () => {
    const text = input.trim();
    if (!text || todoStatus !== "ready") return;
    changeTodos([...todos, { id: crypto.randomUUID(), text, completed: false, createdAt: Date.now() }]);
    setInput("");
    inputRef.current?.focus();
  };

  const toggleTodo = (id: string) => {
    const target = todos.find((t) => t.id === id);
    if (!target || todoStatus !== "ready") return;
    const newCompleted = !target.completed;

    changeTodos(todos.map((t) => (t.id === id ? { ...t, completed: newCompleted } : t)));

    if (!userId) return;

    // 복사본을 체크/해제한 경우 → 원본도 동기화
    if (target.carriedOver && target.originalId && target.originalDate) {
      trackTodoWrite(updateTodoInRow(userId, target.originalDate, target.originalId, newCompleted)).catch(notifyTodoSaveFailure);
    }

    // 원본을 체크/해제한 경우 → 그 원본에서 나온 모든 복사본도 동기화
    if (!target.carriedOver) {
      trackTodoWrite(syncCarriedCopies(userId, selectedDate, id, newCompleted)).catch(notifyTodoSaveFailure);
    }
  };

  const deleteTodo = (id: string) => changeTodos(todos.filter((t) => t.id !== id));

  const total     = todos.length;
  const completed = todos.filter((t) => t.completed).length;
  const progress  = total === 0 ? 0 : Math.round((completed / total) * 100);
  const isToday   = selectedDate === todayKey();
  // 조회 중이거나 실패했을 때 0으로 표시하면 할 일이 없는 것처럼 보인다.
  const statValue = (value: number) => (todoStatus === "ready" ? String(value) : "-");

  if (!hydrated) {
    return (
      <div className="space-y-4 max-w-5xl mx-auto w-full h-full flex flex-col">
        <div className="grid grid-cols-3 gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="animate-pulse bg-slate-200 dark:bg-zinc-700/50 rounded-2xl h-16" />
          ))}
        </div>
        <div className="animate-pulse bg-slate-200 dark:bg-zinc-700/50 rounded-xl h-10 w-full" />
        <div className="flex-1 grid lg:grid-cols-2 gap-4">
          <div className="animate-pulse bg-slate-200 dark:bg-zinc-700/50 rounded-2xl h-full min-h-[300px]" />
          <div className="animate-pulse bg-slate-200 dark:bg-zinc-700/50 rounded-2xl h-full min-h-[300px]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-5xl mx-auto w-full h-full flex flex-col">

      {confirmAction === "completed" && (
        <ConfirmModal
          message={t("todo_confirm_completed")}
          onConfirm={() => { changeTodos(todos.filter((td) => !td.completed)); setConfirmAction(null); }}
          onCancel={() => setConfirmAction(null)}
        />
      )}
      {confirmAction && confirmAction !== "completed" && (
        <ConfirmModal
          message={t("todo_confirm_memo")}
          onConfirm={doClearMemo}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {/* Bento 통계 카드 */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 shrink-0">
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500 dark:text-zinc-400 uppercase tracking-wider">{t("todo_stat_total")}</p>
          <p className="text-3xl font-bold mt-2 text-slate-800 dark:text-slate-100">{statValue(total)}</p>
        </div>
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-5 shadow-sm">
          <p className="text-xs font-medium text-slate-500 dark:text-zinc-400 uppercase tracking-wider">{t("todo_stat_done")}</p>
          <p className="text-3xl font-bold mt-2" style={{ color: "var(--primary)" }}>{statValue(completed)}</p>
        </div>
        <div className="col-span-2 lg:col-span-1 bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500 dark:text-zinc-400 uppercase tracking-wider">{t("todo_stat_rate")}</p>
            <span className="text-sm font-bold" style={{ color: "var(--primary)" }}>{statValue(progress)}%</span>
          </div>
          <div className="mt-3 h-2 bg-slate-100 dark:bg-zinc-700 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${progress}%`, background: "linear-gradient(90deg, #6C63FF, #9C95FF)" }}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-2">{tFormat(t("todo_stat_remaining"), { n: statValue(total - completed) })}</p>
        </div>
      </div>

      <div ref={containerRef} className="lg:flex-1 lg:min-h-0 flex flex-col lg:flex-row gap-5 lg:gap-0">

        {/* 할 일 목록 */}
        <div
          className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-4 sm:p-5 shadow-sm flex flex-col gap-4 min-h-[320px] lg:h-full lg:min-h-0 min-w-0"
          style={isLargeScreen ? { width: `calc(${leftRatio * 100}% - 6px)`, flexShrink: 0 } : undefined}
        >

          {/* 날짜 네비게이션 */}
          <div className="flex items-center justify-between relative" ref={pickerRef}>
            <button
              onClick={() => goToDate(shiftDate(selectedDate, -1))}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 dark:text-zinc-400 transition-colors"
              aria-label={t("todo_prev_date")}
            >
              <IconChevronLeft className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2">
              <button
                onClick={openPicker}
                className="text-sm font-semibold text-slate-700 dark:text-zinc-200 hover:text-[#4D44CC] dark:hover:text-[#8B85FF] transition-colors whitespace-nowrap"
              >
                {formatDateLabel(selectedDate, locale, t)}
              </button>
              {!isToday && (
                <button
                  onClick={() => goToDate(todayKey())}
                  className="text-xs px-2 py-0.5 rounded-full bg-[#6C63FF]/10 text-[#4D44CC] hover:bg-[#6C63FF]/20 transition-colors font-medium whitespace-nowrap"
                >
                  {t("todo_go_today")}
                </button>
              )}
            </div>

            <button
              onClick={() => goToDate(shiftDate(selectedDate, 1))}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 dark:text-zinc-400 transition-colors"
              aria-label={t("todo_next_date")}
            >
              <IconChevronRight className="w-4 h-4" />
            </button>

            {/* 커스텀 날짜 피커 드롭다운 */}
            {pickerOpen && (
              <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2 z-50 bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-xl p-3 w-64">
                {/* 피커 헤더 */}
                <div className="flex items-center justify-between mb-2 px-1">
                  <button
                    onClick={prevPickerMonth}
                    aria-label="이전 달"
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 dark:text-zinc-400 transition-colors"
                  >
                    <IconChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    {locale === "en" ? `${MONTH_NAMES[pickerMonth]} ${pickerYear}` : `${pickerYear}년 ${MONTH_NAMES[pickerMonth]}`}
                  </span>
                  <button
                    onClick={nextPickerMonth}
                    aria-label="다음 달"
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-500 dark:text-zinc-400 transition-colors"
                  >
                    <IconChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* 요일 헤더 */}
                <div className="grid grid-cols-7 mb-1">
                  {DAY_LABELS.map((d, i) => (
                    <div key={d} className={`text-center text-[10px] font-medium py-1 ${
                      i === 0 ? "text-red-400" : i === 6 ? "text-blue-400" : "text-slate-500 dark:text-zinc-400"
                    }`}>{d}</div>
                  ))}
                </div>

                {/* 날짜 그리드 */}
                <div className="grid grid-cols-7 gap-0.5">
                  {pickerCells.map((day, idx) => {
                    if (day === null) return <div key={idx} />;
                    const key  = `${pickerYear}-${String(pickerMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                    const isSel   = key === selectedDate;
                    const isToday = key === todayKey();
                    const dow     = (pickerFirstDow + day - 1) % 7;
                    return (
                      <button
                        key={idx}
                        onClick={() => goToDate(key)}
                        className={[
                          "h-7 w-full rounded-lg text-xs font-medium transition-all",
                          isSel
                            ? "text-white shadow-sm"
                            : isToday
                            ? "bg-[#6C63FF]/10 text-[#4D44CC]"
                            : "hover:bg-slate-100 dark:hover:bg-zinc-800",
                          !isSel && dow === 0 ? "text-red-400"
                          : !isSel && dow === 6 ? "text-blue-400"
                          : !isSel && !isToday ? "text-slate-700 dark:text-zinc-300"
                          : "",
                        ].join(" ")}
                        style={isSel ? { background: "linear-gradient(135deg, #6C63FF, #8B85FF)" } : undefined}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 입력 */}
          <div className="flex gap-2">
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addTodo()}
              placeholder={t("todo_add_placeholder")}
              disabled={todoStatus !== "ready"}
              className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-sm text-slate-800 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#6C63FF]/40 transition"
            />
            <button
              onClick={addTodo}
              disabled={!input.trim() || todoStatus !== "ready"}
              className="px-3.5 py-2 rounded-xl text-sm font-semibold text-white transition-all disabled:opacity-40 whitespace-nowrap shrink-0 min-w-fit"
              style={{ background: "var(--primary)" }}
            >
              {t("todo_add_btn")}
            </button>
          </div>

          {/* 목록 */}
          <div className="space-y-2 flex-1 min-h-0 overflow-y-auto">
            {todoStatus === "failed" ? (
              <div role="alert" className="px-4 py-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 text-sm">
                {t("todo_load_error")}
              </div>
            ) : todoStatus === "loading" ? null : todos.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-slate-300 dark:text-zinc-600">
                <svg className="w-10 h-10 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                    d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                <p className="text-sm">{t("todo_empty")}</p>
              </div>
            ) : (
              todos.map((todo) => (
                <div
                  key={todo.id}
                  className="flex items-start gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-800/60 group transition"
                >
                  <button
                    onClick={() => toggleTodo(todo.id)}
                    className="w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-all mt-0.5"
                    style={todo.completed
                      ? { background: "var(--primary)", borderColor: "var(--primary)" }
                      : { borderColor: "#cbd5e1" }}
                  >
                    {todo.completed && (
                      <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </button>
                  <div className="flex-1 min-w-0">
                    <span className={`text-sm ${todo.completed ? "line-through text-slate-500 dark:text-zinc-400" : "text-slate-700 dark:text-zinc-200"}`}>
                      {todo.text}
                    </span>
                    {todo.carriedOver && todo.originalDate && (
                      <p className="text-[10px] text-[#4D44CC]/60 dark:text-[#8B85FF]/60 mt-0.5">
                        {formatOriginalDate(todo.originalDate, t)}
                      </p>
                    )}
                  </div>
                  <button
                    onClick={() => deleteTodo(todo.id)}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded-lg hover:bg-red-100 dark:hover:bg-red-950/40 text-red-400 transition shrink-0"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))
            )}
          </div>

          {todos.some((t) => t.completed) && (
            <button
              onClick={() => setConfirmAction("completed")}
              className="text-xs text-slate-500 hover:text-red-400 transition text-left whitespace-nowrap"
            >
              {t("todo_delete_completed")}
            </button>
          )}
        </div>

        {/* 리사이즈 핸들 */}
        <div
          onMouseDown={handleDragStart}
          className="hidden lg:flex items-center justify-center w-3 h-full shrink-0 cursor-col-resize group hover:bg-[#6C63FF]/5 transition-colors"
        >
          <div
            className={[
              "w-1 h-8 rounded-full transition-all duration-200 ease-in-out group-hover:h-10",
              isDragging ? "h-10 bg-[#6C63FF]" : "bg-[#6C63FF]/20 group-hover:bg-[#6C63FF]",
            ].join(" ")}
          />
        </div>

        {/* 메모 (날짜 무관) */}
        <div
          className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-5 shadow-sm flex flex-col gap-3 min-h-[320px] lg:h-full lg:min-h-0 min-w-0 overflow-hidden"
          style={isLargeScreen ? { width: `calc(${(1 - leftRatio) * 100}% - 6px)`, flexShrink: 0 } : undefined}
        >

          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-300">{t("todo_memo_label")}</h2>
            <div className="flex items-center gap-2">
              {saveStatus === "saving" && (
                <span className="text-xs text-slate-500 dark:text-zinc-400">{t("todo_memo_saving")}</span>
              )}
              {saveStatus === "saved" && (
                <span className="text-xs text-emerald-500 font-medium">{t("todo_memo_saved")}</span>
              )}
              {saveStatus === "failed" && (
                <>
                  <span role="status" className="text-xs text-red-500 font-medium">{t("todo_memo_failed")}</span>
                  <button type="button" onClick={retryMemo} disabled={!userId && !authFailed}
                    className="text-xs text-(--wk-accent) underline underline-offset-2">
                    {t(authFailed ? "todo_memo_reconnect" : "todo_memo_retry")}
                  </button>
                </>
              )}
              <button
                onClick={clearMemo}
                disabled={!userId || !memoLoaded || saveStatus === "conflict"}
                aria-label={t("todo_memo_clear_aria")}
                className="p-1 rounded-lg text-slate-500 dark:text-zinc-400 hover:bg-red-50 dark:hover:bg-red-950/30 hover:text-red-400 transition-colors"
              >
                <IconTrash className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="bg-slate-100 dark:bg-zinc-800 rounded-xl p-1 grid grid-cols-3 gap-1 overflow-hidden">
            {MEMO_TABS.map(({ id, labelKey }) => (
              <button
                key={id}
                onClick={() => handleTabChange(id)}
                aria-pressed={memoTab === id}
                className={[
                  "px-1 py-1.5 rounded-lg text-xs font-medium transition-colors flex flex-col items-center justify-center min-w-0",
                  memoTab === id
                    ? "bg-[#6C63FF] text-white shadow-sm"
                    : "text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200",
                ].join(" ")}
              >
                <span className="max-w-full truncate">{t(labelKey)}</span>
                {memoTab !== id && memoSnapshot[MEMO_DB_KEYS[id]].status === "conflict" && (
                  <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">{t("todo_memo_conflict_badge")}</span>
                )}
                {memoTab !== id && memoSnapshot[MEMO_DB_KEYS[id]].status === "failed" && (
                  <span className="text-[10px] font-semibold text-red-700 dark:text-red-300">{t("todo_memo_failed_badge")}</span>
                )}
              </button>
            ))}
          </div>

          {saveStatus === "conflict" && conflict && (
            <div role="status" className="rounded-lg border border-amber-400/60 p-3 text-xs space-y-2">
              <p className="font-medium text-amber-700 dark:text-amber-300">{t("todo_memo_conflict")}</p>
              <p>{t("todo_memo_server_value")}</p>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-100 dark:bg-zinc-800 p-2">{conflict.value || t("todo_memo_empty")}</pre>
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={retryMemo} className="text-(--wk-accent) underline">{t("todo_memo_reapply")}</button>
                <button type="button" onClick={() => memoStoreRef.current?.useServer(memoField, displayedMemo)} className="underline">{t("todo_memo_use_server")}</button>
              </div>
            </div>
          )}
          <textarea
            value={memoValue}
            onChange={(e) => handleMemoChange(e.target.value)}
            disabled={!userId || !memoLoaded}
            placeholder={t("todo_memo_placeholder")}
            className="flex-1 min-h-[200px] px-4 py-3 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-sm text-slate-800 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 resize-none focus:outline-none focus:ring-2 focus:ring-[#6C63FF]/40 transition"
          />

          <p className="text-xs text-slate-500 dark:text-zinc-400 text-right">
            {memoValue.length}자
          </p>
        </div>
      </div>
      <HelpButton
        title={t("help_todo_title")}
        steps={[
          { step: t("help_todo_1_step"), desc: t("help_todo_1_desc") },
          { step: t("help_todo_2_step"), desc: t("help_todo_2_desc") },
          { step: t("help_todo_3_step"), desc: t("help_todo_3_desc") },
          { step: t("help_todo_4_step"), desc: t("help_todo_4_desc") },
        ]}
      />
    </div>
  );
}
