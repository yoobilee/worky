// 사용자 로컬 시간대의 날짜 키(YYYY-MM-DD). toISOString()은 UTC라서 한국 시간 자정~오전 9시에 전날이 된다.
export function toLocalDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
