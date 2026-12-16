import { describe, expect, it } from "vitest";
import { canSave, extractionContext, parseSchedules, validDate } from "./scheduleExtraction";

function parse(source: string, ...items: object[]) {
  const schedules = items.map(item => ({ content: "회의", ...item }));
  return parseSchedules(JSON.stringify({ schedules }), source);
}

describe("schedule extraction", () => {
  it("uses the same local date for the prompt and the review screen", () => {
    const { baseDate, systemPrompt } = extractionContext(new Date(2026, 11, 14, 0, 1));
    expect(baseDate).toBe("2026-12-14");
    expect(systemPrompt).toContain("오늘 날짜: " + baseDate);
    expect(systemPrompt).toContain("오늘 요일: 월요일");
  });

  it("keeps the original expression independent of the computed date", () => {
    for (const sourceDate of ["내일", "다음 주 수요일", "다음달 첫째 주 월요일", "이번달 말", "12월 16일", "2026-12-16", "next Wednesday"]) {
      const sourceText = sourceDate + " 회의";
      const [row] = parse("📌 " + sourceText, { sourceDate, sourceText, date: "2026-12-16" });
      expect(row.evidence).toEqual({ start: 3, text: sourceDate });
      expect(canSave(row)).toBe(true);
    }
  });

  it("links the original time even when the extracted value uses a different format", () => {
    for (const expression of ["다음 주 화요일 오후 2시", "내일 오전 10시 30분", "next Tuesday at 2 PM", "2026-12-22 14:00"]) {
      const sourceText = expression + " 회의";
      const [row] = parse("📌 " + sourceText, { sourceDate: expression, sourceText, time: "14:00" });
      expect(row.evidence).toEqual({ start: 3, text: expression });
    }
    const source = "다음 주 화요일 오후 2시 회의";
    expect(parse(source, { sourceDate: "다음 주 화요일", sourceText: source })[0].evidence?.text).toBe("다음 주 화요일 오후 2시");
    expect(parse(source, { sourceDate: "다음 주 화요일 오후 3시", sourceText: source })[0].evidence).toBeNull();
  });

  it("never highlights missing, invented, partial or non-date quotes", () => {
    const source = "내일 회의\n13일 점검";
    for (const sourceDate of [null, "", "모레", "회의", "3일", "내일 회의", "2026-12-15", {}]) {
      const [row] = parse(source, { sourceDate, sourceText: "내일 회의", date: "2026-12-15" });
      expect(row.evidence).toBeNull();
    }
    expect(parse("내일모레 회의", { sourceDate: "내일", sourceText: "내일모레 회의" })[0].evidence).toBeNull();
    expect(parse("다음 주 수요일 회의", { sourceDate: "수요일", sourceText: "수요일 회의" })[0].evidence).toBeNull();
    expect(parse("13일 점검", { sourceDate: "3일", sourceText: "3일 점검", content: "점검" })[0].evidence).toBeNull();
  });

  it.each([
    ["내일 회의\n모레 점검", "내일", "모레 점검"],
    ["내일 회의\n점검은 추후 공지", "내일", "내일 점검"],
    ["화요일 회의\n다음 주 화요일 점검", "화요일", "다음 주 화요일 점검"],
    ["내일 회의\n점검은 추후 공지", "내일", "내일 회의"],
    ["내일 점검", "내일", ""],
    ["내일 점검", "내일", "내일"],
    ["내일 회의, 모레 점검", "내일", "내일 회의, 모레 점검"],
    ["내일 회의. 점검은 추후 공지", "내일", "내일 회의. 점검은 추후 공지"],
    ["점검은 미정, 내일 회의", "내일", "점검은 미정, 내일 회의"],
    ["내일 회의\n점검은 추후 공지", "내일", "내일 회의\n점검은 추후 공지"],
    ["내일 점검\n내일 점검", "내일", "내일 점검"],
  ])("rejects unrelated or ambiguous evidence in %s (%s / %s)", (source, sourceDate, sourceText) => {
    expect(parse(source, { content: "점검", sourceDate, sourceText })[0].evidence).toBeNull();
  });

  it.each([
    ["내일 회의 / 점검은 추후 공지", "점검", "내일 회의 / 점검은 추후 공지"],
    ["내일 기획 회의 · 점검은 미정", "점검", "내일 기획 회의 · 점검은 미정"],
    ["내일 회의록 배포\n모레 회의", "회의", "내일 회의"],
    ["내일 회의록 배포", "회의", "내일 회의록 배포"],
    ["내일 회의 / 점검", "점검", "내일 회의 / 점검"],
    ["내일 회의 · 점검", "점검", "내일 회의 · 점검"],
    ["내일 회의, 점검", "점검", "내일 회의, 점검"],
    ["회의는 내일, 점검은 모레", "점검", "내일, 점검"],
    ["회의 내일, 점검", "점검", "내일, 점검"],
    ["내일, 점검 모레", "점검", "내일, 점검"],
  ])("checks the original item boundaries around %s", (source, content, sourceText) => {
    expect(parse(source, { content, sourceDate: "내일", sourceText })[0].evidence).toBeNull();
  });

  it.each([
    ["내일 오전 10시, 팀 회의", "내일 오전 10시", "팀 회의"],
    ["Tomorrow at 10 AM, team meeting", "Tomorrow at 10 AM", "team meeting"],
    ["12/16 회의", "12/16", "회의"],
    ["내일 회의는 본관에서", "내일", "회의"],
    ["내일 오전 10시, 팀 회의 (본관)", "내일 오전 10시", "팀 회의"],
    ["회의는 내일 (장소: 회의실 A)", "내일", "회의"],
    ["점검은 내일 (점검표 지참)", "내일", "점검"],
  ])("keeps an unambiguous date and event in %s", (sourceText, sourceDate, content) => {
    const source = "모레 점검 / " + sourceText + " · 다음 주 행사";
    expect(parse(source, { content, sourceDate, sourceText })[0].evidence)
      .toEqual({ start: source.indexOf(sourceDate), text: sourceDate });
  });

  it.each([
    ["팀 회의", "팀 회의 자료 제출"],
    ["회의", "회의 준비"],
  ])("does not use a clipped quote from %s as evidence for the later event", (content, longerTitle) => {
    const first = "내일 " + longerTitle;
    const second = "모레 " + content;
    const source = first + "\n" + second;
    const [clipped, partial, complete, later] = parse(source,
      { content, sourceDate: "내일", sourceText: "내일 " + content },
      { content, sourceDate: "내일", sourceText: first },
      { content: longerTitle, sourceDate: "내일", sourceText: first },
      { content, sourceDate: "모레", sourceText: second });
    expect(clipped.evidence).toBeNull();
    expect(partial.evidence).toBeNull();
    expect(complete.evidence).toEqual({ start: 0, text: "내일" });
    expect(later.evidence).toEqual({ start: source.indexOf(second), text: "모레" });
  });

  it.each([
    ["내일 회의 (장소: 회의실 A)", "회의"],
    ["내일 점검 (점검표 지참)", "점검"],
  ])("counts only event names outside the note in %s", (source, content) => {
    for (const sourceText of [source, "내일 " + content]) {
      const [row] = parse(source, { content, sourceDate: "내일", sourceText });
      expect(row.evidence).toEqual({ start: 0, text: "내일" });
    }
  });

  it.each([
    ["내일 회의 준비", "내일 회의", "내일", "회의"],
    ["내일 회의 (본관) 자료 취합", "내일 회의", "내일", "회의"],
    ["내일 회의 회의", "내일 회의", "내일", "회의"],
    ["내일 자료 전달 (회의 참고)", "내일 자료 전달 (회의 참고)", "내일", "회의"],
    ["Tomorrow team meeting preparation", "Tomorrow team meeting", "Tomorrow", "team meeting"],
  ])("withholds evidence when the title is incomplete or ambiguous in %s", (source, sourceText, sourceDate, content) => {
    expect(parse(source, { sourceText, sourceDate, content })[0].evidence).toBeNull();
  });

  it("does not borrow a submission date for the meeting even when the quote omits the restriction", () => {
    const first = "내일 팀 회의 (자료 제출만 해당)";
    const source = first + "\n모레 팀 회의 (실제 개최)";
    for (const sourceText of ["내일 팀 회의", first]) {
      const [row] = parse(source, { content: "팀 회의", sourceDate: "내일", sourceText, date: "2026-12-16" });
      expect(row.evidence).toBeNull();
      expect(row.content).toBe("팀 회의");
      expect(row.date).toBe("2026-12-16");
      expect(canSave(row)).toBe(true);
    }
  });

  it.each([
    ["내일 오전 10시에 팀 회의", "내일 오전 10시", "팀 회의"],
    ["금요일에 점검", "금요일", "점검"],
    ["내일 회의 (장소: 회의실 A, 준비물: 노트북)", "내일", "회의"],
    ["내일 점검 (점검표, 신분증 지참)", "내일", "점검"],
    ["내일 점검 (회의실 A, 신분증 지참)", "내일", "점검"],
    ["내일 회의 (장소: 본관 2층, 준비물: 노트북)", "내일", "회의"],
    ["내일 회의 (장소: 에이스홀) (점검표, 신분증 지참)", "내일", "회의"],
    ["회의는 내일 오전 10시에", "내일 오전 10시", "회의"],
  ])("links the date directly to the title in %s", (line, sourceDate, content) => {
    const source = "모레 설명회 / " + line + ", 다음 주 발표";
    for (const sourceText of new Set([line, line.split(" (")[0]])) {
      expect(parse(source, { content, sourceDate, sourceText })[0].evidence)
        .toEqual({ start: source.indexOf(sourceDate), text: sourceDate });
    }
  });

  it.each([
    "(취소)", "(준비만 진행)", "(대상자 한정)", "(참고)", "(장소: 본관, 자료 제출만 해당)",
    "(무관)", "(취소, 신분증 지참)", "(장소: 본관, 기타)", "(장소: 회의실 A, 준비물: 노트북, 연기)",
    "(장소: 본관) (연기)", "(장소: 회의실 A, 준비물: 노트북", "(장소: 본관）",
    "(장소: 본관))", "（장소: 본관)", "(장소: 본관 (2층))", "(모레로 변경)",
  ])("checks uncertain or malformed notes beyond a clipped quote: %s", note => {
    const source = "내일 회의 " + note + "\n모레 점검";
    const [first, second] = parse(source,
      { sourceDate: "내일", sourceText: "내일 회의" },
      { sourceDate: "모레", sourceText: "모레 점검", content: "점검" });
    expect(first.evidence).toBeNull();
    expect(second.evidence).toEqual({ start: source.lastIndexOf("모레"), text: "모레" });
  });

  it("keeps a comma inside a note and separates the next event at the outer comma", () => {
    const first = "내일 회의（장소：회의실 A，준비물：노트북）";
    const source = first + ", 모레 점검";
    const [meeting, inspection] = parse(source,
      { sourceDate: "내일", sourceText: first },
      { sourceDate: "모레", sourceText: "모레 점검", content: "점검" });
    expect(meeting.evidence).toEqual({ start: 0, text: "내일" });
    expect(inspection.evidence).toEqual({ start: source.indexOf("모레"), text: "모레" });
  });

  it("consumes only a separate particle attached to the date, never part of a name", () => {
    const source = "금요일에 에너지 점검 (장소: 에이스홀)";
    for (const sourceDate of ["금요일", "금요일에"]) {
      const [row] = parse(source, { sourceDate, sourceText: source, content: "에너지 점검", location: "에이스홀" });
      expect(row.evidence).toEqual({ start: 0, text: "금요일" });
      expect(row.content).toBe("에너지 점검");
      expect(row.location).toBe("에이스홀");
    }
    expect(parse(source, { sourceDate: "금요일", sourceText: source, content: "너지 점검" })[0].evidence).toBeNull();
    expect(parse("금요일에너지 점검", { sourceDate: "금요일", sourceText: "금요일에너지 점검", content: "너지 점검" })[0].evidence).toBeNull();
  });

  it("keeps separate dates on either side of an agenda comma", () => {
    const source = "회의는 내일, 점검은 모레";
    const [meeting, inspection] = parse(source,
      { sourceDate: "내일", sourceText: "회의는 내일" },
      { content: "점검", sourceDate: "모레", sourceText: "점검은 모레" });
    expect(meeting.evidence).toEqual({ start: source.indexOf("내일"), text: "내일" });
    expect(inspection.evidence).toEqual({ start: source.indexOf("모레"), text: "모레" });
  });

  it("does not attach translated or rewritten English quotes to another event", () => {
    const source = "내일 회의\nTomorrow inspection\nNext Friday demo";
    const [translated, changed, wrong, exact] = parse(source,
      { content: "점검", sourceDate: "내일", sourceText: "내일 점검" },
      { content: "inspection", sourceDate: "Tomorrow", sourceText: "Tomorrow: inspection" },
      { content: "inspection", sourceDate: "Next Friday", sourceText: "Next Friday demo" },
      { content: "inspection", sourceDate: "Tomorrow", sourceText: "Tomorrow inspection" });
    expect([translated.evidence, changed.evidence, wrong.evidence]).toEqual([null, null, null]);
    expect(exact.evidence).toEqual({ start: source.indexOf("Tomorrow"), text: "Tomorrow" });
  });

  it("only resolves repeated expressions with a unique matching passage", () => {
    const source = "내일 회의\n내일 점검";
    const [ambiguous, verified, invented] = parse(source,
      { sourceDate: "내일" }, { content: "점검", sourceDate: "내일", sourceText: "내일 점검" },
      { sourceDate: "내일", sourceText: "내일 발표" });
    expect(ambiguous.evidence).toBeNull();
    expect(verified.evidence?.start).toBe(source.lastIndexOf("내일"));
    expect(invented.evidence).toBeNull();
  });

  it("keeps undated and impossible dates for review and blocks saving them", () => {
    for (const date of [undefined, null, [], "", 20260101, "2025-02-29", "0000-01-01", "2026-13-12", "2026년 4월 31일", "내일"]) {
      const [row] = parse("회의", { date });
      expect(row.date).toBe("");
      expect(canSave(row)).toBe(false);
    }
    expect(validDate("2028-02-29")).toBe(true);
    const [row] = parse("회의", { date: "2026년 4월 3일" });
    expect(row.date).toBe("2026-04-03");
    expect(canSave({ ...row, status: "saving" })).toBe(false);
    expect(canSave({ ...row, status: "saved" })).toBe(false);
    expect(canSave({ ...row, status: "failed" })).toBe(true);
  });

  it("ignores invalid rows and does not render non-string fields", () => {
    expect(parseSchedules(null, "")).toEqual([]);
    expect(parseSchedules("bad json", "")).toEqual([]);
    expect(parseSchedules('{"schedules":[null,{"content":1},{"content":"팀 회의","time":{}}]}', ""))
      .toEqual([{ content: "팀 회의", location: "", time: "", date: "", evidence: null, status: "ready" }]);
  });
});
