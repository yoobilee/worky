import { parseKoreanDate } from "./calendarStorage";
import type { ScheduleAttempt } from "./db/schedule";

export interface DateEvidence {
  start: number;
  text: string;
}

export interface Schedule {
  content: string;
  location: string;
  date: string;
  time: string;
  evidence: DateEvidence | null;
  status: "ready" | "saving" | "saved" | "failed" | "unconfirmed";
  attempt?: ScheduleAttempt;
}

export function extractionContext(now: Date) {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const baseDate = `${now.getFullYear()}-${month}-${day}`;
  const weekday = "일월화수목금토"[now.getDay()];
  const systemPrompt = `당신은 일정 추출 전문가입니다. 사용자가 붙여넣은 이메일, 공지, 메시지 텍스트에서 일정 정보를 모두 추출하세요.

오늘 날짜: ${baseDate} (YYYY-MM-DD 형식)
오늘 요일: ${weekday}요일

상대적 날짜 표현은 위 오늘 날짜를 기준으로 아래 규칙에 따라 실제 날짜(YYYY-MM-DD)로 변환하세요.
- "내일", "모레" 등은 오늘 날짜 기준으로 계산하세요.
- "이번주"는 이번 주 월요일부터 일요일까지를 의미합니다.
- "다음주"는 오늘 날짜 기준 다음 주 월요일부터 시작하는 주입니다.
- "다음달 첫째 주 월요일"은 다음 달 1일 이후 첫 번째로 오는 월요일입니다.
- "이번달 말"은 이번 달의 마지막 날짜입니다.

반드시 아래 JSON 형식으로만 응답하세요. 마크다운 코드블록이나 설명 텍스트는 절대 포함하지 마세요.
{"schedules":[{"date":"YYYY-MM-DD","sourceDate":"원문의 날짜 표현","sourceText":"해당 표현을 포함한 원문 구절","time":"시간","location":"장소","content":"일정 내용"}]}

- sourceDate에는 날짜 표현과 바로 이어지는 시간까지(예: "다음 주 화요일 오후 2시") 원문 그대로 복사하세요. 조사와 장소는 제외하고, 띄어쓰기나 언어를 바꾸지 마세요.
- sourceText는 해당 일정 하나의 날짜와 내용을 함께 담은 원문 구절을 그대로 복사하세요. content도 이 구절에서 일정 내용을 그대로 발췌하세요.
- 날짜가 없는 일정도 포함하되 date, sourceDate, sourceText는 빈 문자열로 두세요. 날짜를 확정할 수 없으면 date는 빈 문자열로 두세요. 오늘로 추정하지 마세요.
- 시간과 장소가 없으면 각각 빈 문자열로 두세요.
- 일정이 없으면 {"schedules":[]} 를 반환하세요.`;
  return { baseDate, systemPrompt };
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// Scan the snapshot for full expressions first. A quoted substring alone (e.g.
// "3일" in "13일", or "내일" in "내일모레") isn't evidence for a card.
const expressions = [
  /내일모레|오늘|금일|내일|익일|모레|글피|어제|그제/,
  /(?:하루|이틀|사흘|나흘|\d+\s*(?:일|주|개월))\s*(?:후|뒤|전)/,
  /(?:이번|다음|다다음|지난|금|차)\s*주(?:\s*(?:[월화수목금토일]요일|말|초))?/,
  /(?:이번|다음|다다음|지난)\s*(?:달|월)(?:\s*(?:말|초|\d{1,2}일|(?:(?:첫|둘|셋|넷|다섯)째|마지막)\s*주\s*[월화수목금토일]요일))?/,
  /[월화수목금토일]요일/,
  /(?:\d{4}년\s*)?(?:\d{1,2}월\s*)?\d{1,2}일/,
  /(?:\d{4}[-./]\s*)?\d{1,2}[-./]\s*\d{1,2}/,
  /today|(?:the )?day after tomorrow|tomorrow|yesterday/,
  /(?:(?:this|next|last)\s+)?(?:weekend|week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day)/,
  /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?/,
];
const timeSuffix = /[ \t]*(?:at[ \t]+)?(?:(?:오전|오후|아침|저녁|밤|새벽)[ \t]*)?(?:정오|자정|\d{1,2}시(?:[ \t]*(?:반|\d{1,2}분))?|\d{1,2}(?::\d{2})?[ \t]*[ap]\.?m\.?|\d{1,2}:\d{2})(?![a-z\d])/;
// Match dates first so punctuation inside 12/16 or January 2, 2027 stays intact.
const boundary = /[()（）\r\n/·,;!?。|•]|\.(?=\s|$)/;
const sourceToken = new RegExp(
  `(?<![\\p{L}\\d])(${expressions.map(pattern => pattern.source).join("|")})(?![a-z\\d])(?:${timeSuffix.source})?|${boundary.source}`,
  "giu",
);
const dateParticle = /^에(?=[ \t,:(（]|$)/u;
const notesOnly = /^(?:\s*(?:\([^()]*\)|（[^（）]*）))*\s*$/u;

function isSupplement(note: string) {
  // A location label or a final "지참" must not excuse an unrelated clause.
  const parts = note.split(/[,，]/).map(part => part.trim());
  const supplyList = /[ \t]+지참$/u.test(note.trim()) || /^준비물\s*[:：]/u.test(parts[0]);
  return parts.every(part => {
    const venue = part.replace(/^(?:장소|위치)\s*[:：]\s*/u, "");
    if (venue !== part && /^[\p{L}\p{N}-]+$/u.test(venue)) return true;
    if (/^(?:[본별신구]관|[\p{L}\p{N}]*회의실|강당|[\p{L}\p{N}]+홀|\d+(?:층|호실?))(?:[ \t]+(?:회의실|[A-Za-z0-9-]+|\d+(?:층|호실?)))*$/u.test(venue)) return true;
    if (/^준비물\s*[:：]\s*[\p{L}\p{N}-]+(?:[ \t]+지참)?$/u.test(part)) return true;
    if (/^[\p{L}\p{N}-]+[ \t]+지참$/u.test(part)) return true;
    // Unlabelled list entries need a recognisable material, not just any word.
    return supplyList && /^(?:[\p{L}\p{N}]+(?:표|증|증명서|신청서|카드|자료)|노트북|필기구)$/u.test(part);
  });
}

interface SourceDate {
  start: number;
  full: string;
  date: string;
  item?: { start: number; end: number };
}

// Index the snapshot independently of the model's quote. Even an unusable
// date stays in the index so a quote spanning several dates is ambiguous.
function indexSourceDates(source: string) {
  const dates: SourceDate[] = [];
  let itemStart = 0;
  let firstDate = 0;
  const openings: number[] = [];
  let valid = true;
  function finish(end: number) {
    if (valid && !openings.length && dates.length === firstDate + 1) {
      dates[firstDate].item = { start: itemStart, end };
    }
    itemStart = end + 1;
    firstDate = dates.length;
    openings.length = 0;
    valid = true;
  }

  for (const { 0: token, 1: date, index } of source.matchAll(sourceToken)) {
    if (date) {
      if (openings.length || /[\r\n]/.test(token)) valid = false;
      dates.push({ start: index, full: token, date });
    } else if (token === "\n" || token === "\r") {
      finish(index);
    } else if (token === "(" || token === "（") {
      if (openings.length) valid = false;
      openings.push(index);
    } else if (token === ")" || token === "）") {
      const open = openings.pop();
      if (open === undefined) valid = false;
      else if (valid) {
        const expected = source[open] === "(" ? ")" : "）";
        if (token !== expected || !isSupplement(source.slice(open + 1, index))) valid = false;
      }
    } else if (!openings.length) {
      // A standalone date can introduce its title with a comma.
      const only = dates[firstDate];
      if (token === "," && only && dates.length === firstDate + 1 &&
          !/[\p{L}\p{N}]/u.test(source.slice(itemStart, only.start)) &&
          /^에?[ \t]*$/.test(source.slice(only.start + only.full.length, index))) continue;
      finish(index);
    }
  }
  finish(source.length);
  return dates;
}

function isCompleteTitle(item: string, content: string) {
  if (!item.startsWith(content)) return false;
  // Only separate structural annotations from the title. Unquoted words after
  // a space can change the event just as much as a suffix within a word.
  const rest = item.slice(content.length);
  if (notesOnly.test(rest)) return true;
  // A complete Korean particle can introduce a location, e.g. "회의는 본관에서".
  if (!/[가-힣]$/.test(content)) return false;
  const ending = rest.match(/^(?:은|는|이|가|을|를|에서|에|도|로|으로)(?:[ \t]+[\p{L}\p{N}]+에서)?/u);
  return !!ending && notesOnly.test(rest.slice(ending[0].length));
}

function findEvidence(source: string, dates: SourceDate[], text: string, context: string, content: string): DateEvidence | null {
  if (!text || !context || /[\r\n]/.test(context)) return null;
  // A unique date elsewhere in the document is not evidence for this event.
  const offset = source.indexOf(context);
  if (offset < 0 || offset !== source.lastIndexOf(context)) return null;
  const end = offset + context.length;
  const inContext = dates.filter(match =>
    match.start < end && match.start + match.full.length > offset
  );
  if (inContext.length !== 1) return null;
  const { start, full, date, item } = inContext[0];
  const dateEnd = start + full.length;
  if (!item || start < offset || dateEnd > end) return null;
  const before = source.slice(item.start, start);
  const tail = source.slice(dateEnd, item.end);
  const particle = tail.match(dateParticle)?.[0] ?? "";
  if (full !== text && date !== text && full + particle !== text) return null;
  const titleFirst = /[\p{L}\p{N}]/u.test(before);
  const after = tail.slice(particle.length).replace(/^[ \t]*,/, "");

  // Require a single title on one side of the date. Match the entire original
  // field, not arbitrary occurrences in the quote or its parenthesized notes.
  if (titleFirst && !notesOnly.test(after)) return null;
  const field = titleFirst ? before : after;
  const title = field.replace(/^[\s\p{S}:：–—-]+/u, "");
  const nameStart = (titleFirst ? start : item.end) - title.length;
  if (nameStart < offset || nameStart + content.length > end) return null;
  if (/[\p{L}\p{N}_]$/u.test(source.slice(0, nameStart))) return null;
  if (!isCompleteTitle(title, content)) return null;
  return { start, text: full };
}

export function parseSchedules(raw: unknown, source: string): Schedule[] {
  if (typeof raw !== "string") return [];
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return [];
    const { schedules } = JSON.parse(match[0]);
    if (!Array.isArray(schedules)) return [];
    const dates = indexSourceDates(source);
    const rows: Schedule[] = [];
    for (const item of schedules) {
      const content = asText(item?.content);
      if (!content) continue;
      const rawDate = asText(item.date);
      const date = /^\d{4}년\s*\d{1,2}월\s*\d{1,2}일$/.test(rawDate)
        ? parseKoreanDate(rawDate) ?? "" : rawDate;
      rows.push({
        content,
        date: validDate(date) ? date : "",
        time: asText(item.time),
        location: asText(item.location),
        evidence: findEvidence(source, dates, asText(item.sourceDate), asText(item.sourceText), content),
        status: "ready",
      });
    }
    return rows;
  } catch {
    return [];
  }
}

export function canSave(row: Schedule) {
  return validDate(row.date) && (row.status === "ready" || row.status === "failed" ||
    (row.status === "unconfirmed" && !!row.attempt));
}
