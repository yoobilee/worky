export type RepeatCycle = "daily" | "weekly" | "monthly";

// "YYYY-MM-DD"를 UTC 자정으로만 계산해 실행 환경의 시간대·서머타임 영향을 받지 않는다.
function parseKey(key: string): [number, number, number] {
  const [y, m, d] = key.split("-").map(Number);
  return [y, m - 1, d];
}

function formatUtc(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * 시작일부터 종료일(포함)까지의 반복 날짜를 최대 maxCount개 만든다.
 * 매월 반복은 시작일의 '일'을 기준으로 하며, 해당 일이 없는 달은 말일을 쓴다.
 */
export function buildRepeatDates(
  start: string,
  end: string | null,
  repeat: RepeatCycle,
  maxCount: number,
): string[] {
  const [year, month, day] = parseKey(start);
  const dates: string[] = [];

  for (let i = 0; dates.length < maxCount; i++) {
    let time: number;
    if (repeat === "monthly") {
      const lastDay = new Date(Date.UTC(year, month + i + 1, 0)).getUTCDate();
      time = Date.UTC(year, month + i, Math.min(day, lastDay));
    } else {
      time = Date.UTC(year, month, day + i * (repeat === "weekly" ? 7 : 1));
    }

    const key = formatUtc(time);
    if (end && key > end) break;
    dates.push(key);
  }

  return dates;
}
