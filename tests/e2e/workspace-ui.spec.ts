import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { workspace, greeting } from "./fixtures/workspace";
import { mockMemoWrites } from "./fixtures/memoWrites";

test.use({ serviceWorkers: "block", timezoneId: "Asia/Seoul" });

test("홈 균형 화면 기록", async ({ page }) => {
  const { errors, networkErrors } = await workspace(page, false, "none");
  await expect(page.locator(".wk-account-status, .wk-brief")).toHaveCount(0);
  await expect(page.locator(".wk-topbar h1")).toHaveText("홈");
  const phase = process.env.WORKY_HOME_CAPTURE_PHASE;
  const folder = phase ? `docs/images/home-balance/${phase}` : "test-results/home-balance";
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (theme === "dark") await page.getByRole("button", { name: "다크 모드", exact: true }).click();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      await page.locator("main").evaluate(el => el.scrollTo(0, 0));
      await page.screenshot({ path: `${folder}/${width}-${theme}.png`, animations: "disabled" });
      await page.locator(".wk-external").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${folder}/${width}-${theme}-footer.png`, animations: "disabled" });
    }
  }
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

for (const account of ["full", "partial", "none", "zero"] as const) {
  test(`홈 계정 상태: ${account}, 크기·테마·키보드`, async ({ page }) => {
    const { errors, networkErrors } = await workspace(page, false, account);
    const status = page.getByRole("group", { name: "업무 현황", exact: true });
    await expect(page.locator(".wk-brief, .wk-brief-toggle")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("오늘의 팁");
    await expect(page.locator("main")).not.toContainText("이메일은 보내기 전");
    if (account === "none") await expect(status).toHaveCount(0);
    else {
      await expect(status).toBeVisible();
      await expect(status.getByRole("button")).toHaveCount(0);
      if (account === "full") await expect(status).toHaveText("이번 주 활동 12회·남은 연차 4일");
      if (account === "partial") {
        await expect(status).toHaveText("이번 주 활동 12회");
        await expect(status.getByRole("link")).toHaveCount(0);
      }
      if (account === "zero") await expect(status).toHaveText("남은 연차 0일");
    }
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      if (theme === "dark") await page.getByRole("button", { name: "다크 모드", exact: true }).click();
      for (const width of [320, 390, 1100, 1440]) {
        await page.setViewportSize({ width, height: width < 640 ? 844 : 1000 });
        await page.locator(".wk-external").scrollIntoViewIfNeeded();
        expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
        if (account !== "none") expect((await status.boundingBox())!.height).toBeLessThanOrEqual(36);
        const a11y = await new AxeBuilder({ page }).include(".wk-home").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
        expect(a11y.violations).toEqual([]);
        if (account === "full" && width !== 1100) {
          const folder = process.env.WORKY_HOME_CAPTURE_PHASE === "after" ? "docs/images/home-balance/after" : "test-results/home-balance";
          await page.screenshot({ path: `${folder}/${width}-${theme}-status.png`, animations: "disabled" });
        }
      }
    }
    if (account === "full" || account === "zero") {
      const leave = status.getByRole("link");
      await expect(leave).toHaveAttribute("href", "/settings");
      await leave.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(leave).toBeFocused();
      await expect(leave).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/settings$/);
    }
    expect(errors).toEqual([]);
    expect(networkErrors).toEqual([]);
  });
}

test("메뉴 전환: 중단·반복·Escape·동작 감소", async ({ page }) => {
  const { errors, networkErrors } = await workspace(page, false, "full");
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "메뉴 열기" });
  const dialog = page.locator("#worky-navigation");
  const rail = dialog.locator(".wk-rail");
  const close = dialog.getByRole("button", { name: "메뉴 닫기" });
  await trigger.click();
  await expect(dialog).toHaveAttribute("data-state", "open");
  await expect(rail).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  expect(await rail.evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.2s, 0.14s");
  expect(await rail.evaluate(el => getComputedStyle(el).transitionTimingFunction)).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
  expect(await dialog.locator(".wk-drawer-scrim").evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.14s");
  // Capture the first closing frame, then reopen before the pending exit can finish.
  const closing = await close.evaluate(async el => {
    (el as HTMLButtonElement).click();
    await new Promise(requestAnimationFrame);
    const drawer = el.closest("dialog")!;
    return { open: drawer.open, hasContent: Boolean(drawer.querySelector("nav")), duration: getComputedStyle(drawer.querySelector("aside")!).transitionDuration };
  });
  expect(closing).toEqual({ open: true, hasContent: true, duration: "0.14s, 0.14s" });
  await trigger.evaluate(el => (el as HTMLButtonElement).click());
  await expect(dialog).toHaveAttribute("data-state", "open");
  for (let i = 0; i < 6; i++) {
    await close.evaluate(el => (el as HTMLButtonElement).click());
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.evaluate(el => (el as HTMLButtonElement).click());
    await expect(dialog).toHaveAttribute("data-state", "open");
  }
  await expect(rail).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.locator(".wk-drawer-scrim").click({ position: { x: 370, y: 400 } });
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.click();
  await expect(dialog).toHaveAttribute("data-state", "open");
  await expect(rail).toHaveCSS("transform", "none");
  expect(await rail.evaluate(el => getComputedStyle(el).transitionProperty)).toBe("opacity");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 320, height: 740 });
  await trigger.click();
  await expect(dialog).toHaveAttribute("data-state", "open");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog")))).toBeTruthy();
  await page.setViewportSize({ width: 1100, height: 768 });
  await expect(dialog).not.toBeVisible();
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

test("주요 버튼의 누름 반응과 현재 메뉴 흐름선", async ({ page }) => {
  await workspace(page, false, "full");
  const action = page.locator(".wk-focus .wk-action");
  await action.hover();
  await page.mouse.down();
  await expect(action).toHaveCSS("transform", "matrix(0.98, 0, 0, 0.98, 0, 0)");
  expect(await action.evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.12s, 0.12s");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await action.hover();
  await page.mouse.down();
  await expect(action).toHaveCSS("transform", "none");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  const active = page.locator('.wk-rail-nav a[aria-current="page"]');
  await expect(active.locator(".wk-flow")).toHaveCSS("opacity", "1");
  await expect(page.locator('.wk-rail-nav a[href="/calendar"] .wk-flow')).toHaveCSS("opacity", "0");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await active.evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.14s, 0.14s");
  expect(await active.locator(".wk-flow").evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0.14s");
});

test("홈 글자 링크는 밑줄 없이 반응하며 키보드와 동작 감소를 지원한다", async ({ page }) => {
  const { errors, networkErrors } = await workspace(page, false, "full");
  const schedule = page.locator('.wk-work-panel a.wk-text-link[href="/calendar"]');
  const tasks = page.locator('.wk-work-panel a.wk-text-link[href="/todo"]');
  const tools = page.locator(".wk-tools-toggle");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "다크 모드", exact: true }).click();
    for (const link of [schedule, tasks, tools]) {
      await link.hover();
      await expect(link).toHaveCSS("text-decoration-line", "none");
      await expect(link).toHaveCSS("color", await page.locator(".wk-home").evaluate(el => getComputedStyle(el).color));
      await expect(link.locator(".wk-link-arrow")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 2, 0)");
      await expect(link).toHaveCSS("transition-property", "color");
      await link.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(link).toBeFocused();
      await expect(link).toHaveCSS("outline-style", "solid");
    }
    await page.keyboard.press("Enter");
    await expect(tools).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('.wk-customize')).toHaveAttribute("href", "/settings?section=menu");
    await page.locator(".wk-customize").hover();
    await expect(page.locator(".wk-customize")).toHaveCSS("text-decoration-line", "none");
    await tools.click();
  }
  await expect(schedule).toHaveAttribute("href", "/calendar");
  await expect(tasks).toHaveAttribute("href", "/todo");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const link of [schedule, tasks, tools]) {
    await link.hover();
    await expect(link.locator(".wk-link-arrow")).toHaveCSS("transform", "none");
    await expect(link).toHaveCSS("transition-duration", "0.08s");
  }
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

test("긴 인사말과 명시적 줄바꿈은 작은 화면과 영문 모드에서도 보존된다", async ({ page }) => {
  const { settings, errors, networkErrors } = await workspace(page, false, "none");
  const longGreeting = `${greeting}\n${"사용자가입력한긴업무인사말".repeat(8)}`;
  settings.custom_greeting = { enabled: true, mode: "basic", values: { default: longGreeting } };
  for (const locale of ["ko", "en"]) {
    settings.language = locale;
    await page.reload();
    await expect(page.locator(".wk-topbar h1")).toHaveText(locale === "ko" ? "홈" : "Home");
    const heading = page.locator("#worky-greeting");
    await expect(heading).toHaveText(longGreeting);
    expect(await heading.textContent()).toBe(longGreeting);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const metrics = await heading.evaluate(el => {
        const css = getComputedStyle(el);
        return { font: parseFloat(css.fontSize), overflow: el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth, whiteSpace: css.whiteSpace, clamp: css.webkitLineClamp, height: css.maxHeight };
      });
      expect(metrics.font).toBeLessThanOrEqual(width < 640 ? 22 : 28);
      expect(metrics.overflow).toBeFalsy();
      expect(metrics.whiteSpace).toBe("pre-line");
      expect(metrics.clamp).toBe("none");
      expect(metrics.height).toBe("none");
      expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    }
  }
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

test.describe("터치 입력", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("탭 이후 주요 버튼 hover 효과가 남지 않는다", async ({ page }) => {
    const { errors, networkErrors } = await workspace(page, false, "full");
    expect(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)).toBeFalsy();
    const action = page.locator(".wk-focus .wk-action");
    // Isolate the press styling: navigation itself remains covered by the existing suite.
    await action.evaluate(el => el.addEventListener("click", event => event.preventDefault(), { once: true }));
    await action.tap();
    await expect(action).toHaveCSS("filter", "none");
    await expect(action).toHaveCSS("transform", "none");
    const tools = page.locator(".wk-tools-toggle");
    const color = await tools.evaluate(el => getComputedStyle(el).color);
    await tools.tap();
    await expect(tools).toHaveCSS("text-decoration-line", "none");
    await expect(tools).toHaveCSS("color", color);
    await expect(tools.locator(".wk-link-arrow")).toHaveCSS("transform", "matrix(0, 1, -1, 0, 0, 0)");
    await tools.tap();
    await page.getByRole("button", { name: "메뉴 열기" }).tap();
    await expect(page.locator(".wk-drawer")).toHaveAttribute("data-state", "open");
    await page.getByRole("button", { name: "메뉴 닫기" }).tap();
    await expect(page.locator(".wk-drawer")).not.toBeVisible();
    expect(errors).toEqual([]);
    expect(networkErrors).toEqual([]);
  });
});

test("홈과 작업 레일의 개인화, 테마, 반응형, 키보드와 대비", async ({ page }) => {
  const { errors, networkErrors } = await workspace(page);
  await expect(page.locator('.wk-rail-nav a[href="/clients"]')).toHaveCount(0);
  const custom = page.locator(".wk-nav-group").nth(1).locator("a");
  await expect(custom.nth(0)).toHaveAttribute("href", "/data");
  await expect(custom.nth(1)).toHaveAttribute("href", "/summary");
  await page.locator(".wk-tools-toggle").click();
  await expect(page.locator('.wk-tools a').nth(5)).toHaveAttribute("href", "/data");
  await expect(page.locator(".wk-tools-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".wk-tool-drawer")).toHaveAttribute("aria-hidden", "false");
  await page.locator(".wk-tools-toggle").click();
  await expect(page.locator(".wk-tool-drawer")).toHaveAttribute("inert", "");
  await expect(page.locator(".wk-tool-drawer")).toHaveCSS("opacity", "0");
  await page.locator(".wk-tools-toggle").click();
  await expect(page.locator("#worky-focus")).toHaveText("신규 서비스 제안서 검토 의견 정리하기");

  for (const theme of ["light", "dark"] as const) {
    if (theme === "dark") await page.getByRole("button", { name: "다크 모드", exact: true }).click();
    for (const [name, width, height] of [["desktop", 1440, 1000], ["laptop", 1100, 768], ["mobile", 390, 844], ["small-mobile", 320, 740]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator("#worky-greeting")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
      expect(await page.locator("main").evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
      await page.screenshot({ path: `test-results/ui/${name}-${theme}.png`, fullPage: true });
      if (name === "mobile") {
        await page.locator(".wk-quick").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `test-results/ui/mobile-tools-${theme}.png` });
        await page.locator("main").evaluate(element => element.scrollTo(0, 0));
      }
      const a11y = await new AxeBuilder({ page }).include(".wk-shell").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(a11y.violations).toEqual([]);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "메뉴 열기" });
  await trigger.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "로그아웃" })).toBeVisible();
  await page.screenshot({ path: "test-results/ui/mobile-navigation-dark.png" });
  const drawerA11y = await new AxeBuilder({ page }).include("#worky-navigation").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(drawerA11y.violations).toEqual([]);
  for (let i = 0; i < 35; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog")))).toBeTruthy();
  }
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await trigger.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration))).toBeLessThanOrEqual(0.001);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("#worky-greeting")).toHaveText(greeting);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "본문으로 건너뛰기" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  expect(await page.locator("main").evaluate(element => getComputedStyle(element).outlineStyle)).toBe("solid");
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

test("설정의 인사말·프리셋·메뉴 변경을 홈에서 보존한다", async ({ page }) => {
  const { settings } = await workspace(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "커스텀 인사말", exact: true }).click();
  const input = page.getByPlaceholder("오늘도 좋은 하루 보내세요!");
  await input.fill("설정에서 저장한 나의 업무 인사말");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect.poll(() => JSON.stringify(settings.custom_greeting)).toContain("설정에서 저장한 나의 업무 인사말");
  await page.getByRole("button", { name: "직업군 설정", exact: true }).click();
  await page.getByRole("button", { name: /디자이너/ }).click();
  await page.getByRole("button", { name: "확인", exact: true }).click();
  await expect.poll(() => settings.job_preset).toBe("designer");
  await page.locator('.wk-rail-nav a[href="/"]').click();
  await expect(page.locator("#worky-greeting")).toHaveText("설정에서 저장한 나의 업무 인사말");
  await expect(page.locator('.wk-rail-nav a[href="/data"]')).toHaveCount(0);
  await expect(page.locator('.wk-tools a[href="/data"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#worky-greeting")).toHaveText("설정에서 저장한 나의 업무 인사말");
  await expect(page.locator('.wk-rail-nav a[href="/data"]')).toHaveCount(0);
  await page.getByRole("button", { name: "사이드바 접기" }).click();
  await expect(page.getByRole("button", { name: "사이드바 펼치기" })).toBeVisible();
  await expect(page.getByRole("button", { name: "로그아웃" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "사이드바 펼치기" })).toBeVisible();
  await page.getByRole("button", { name: "사이드바 펼치기" }).click();
  await page.locator('.wk-rail-nav a[href="/summary"]').click();
  await expect(page).toHaveURL(/\/summary$/, { timeout: 20000 });
  await expect(page.locator(".wk-topbar")).toContainText("AI 지원");
  await expect(page.locator(".wk-topbar")).not.toContainText("처리 중");
  await page.locator('.wk-rail-nav a[href="/"]').click();
  await expect(page.locator('.wk-recent a[href="/summary"]')).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`홈 메뉴 설정 링크는 ${width}px에서 주소·선택·뒤로 가기를 동기화한다`, async ({ page }) => {
    const { errors, networkErrors } = await workspace(page);
    await page.setViewportSize({ width, height: 844 });
    await page.locator(".wk-tools-toggle").click();
    const customize = page.locator(".wk-customize");
    await expect(customize).toHaveText("메뉴 설정");
    await expect(customize).toHaveAttribute("href", "/settings?section=menu");
    await customize.click();
    await expect(page).toHaveURL(/\/settings\?section=menu$/);
    await expect(page.getByText("사이드바에 표시할 메뉴를 선택하세요")).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(/\/settings\?section=menu$/);
    await expect(page.getByText("사이드바에 표시할 메뉴를 선택하세요")).toBeVisible();
    if (width === 390) await page.getByRole("button", { name: "설정 목록" }).click();
    await page.getByRole("button", { name: "직업군 설정", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\?section=job$/);
    await expect(page.getByText("직업군을 선택하면 추천 메뉴가 자동으로 적용됩니다.")).toBeVisible();
    await page.goBack();
    if (width === 390) {
      await expect(page).toHaveURL(/\/settings$/);
      await expect(page.getByRole("button", { name: "메뉴 설정", exact: true })).toBeVisible();
      await page.goBack();
    }
    await expect(page).toHaveURL(/\/settings\?section=menu$/);
    await expect(page.getByText("사이드바에 표시할 메뉴를 선택하세요")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);

    await page.goto("/settings");
    await expect(page).toHaveURL(/\/settings$/);
    if (width === 390) {
      await expect(page.getByRole("button", { name: "내 정보", exact: true })).toBeVisible();
      await expect(page.getByText("이메일·템플릿 작성 시 발신자 서명에 자동으로 사용됩니다.")).toBeHidden();
    } else {
      await expect(page.getByText("이메일·템플릿 작성 시 발신자 서명에 자동으로 사용됩니다.")).toBeVisible();
    }

    await page.goto("/settings?section=unknown");
    await expect(page).toHaveURL(/\/settings$/);
    if (width === 390) await expect(page.getByRole("button", { name: "내 정보", exact: true })).toBeVisible();
    else await expect(page.getByText("이메일·템플릿 작성 시 발신자 서명에 자동으로 사용됩니다.")).toBeVisible();
    expect(errors).toEqual([]);
    expect(networkErrors).toEqual([]);
  });
}

test("메뉴 표시와 드래그 순서 변경이 같은 화면과 새로고침에 반영된다", async ({ page }) => {
  const { settings } = await workspace(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "메뉴 설정", exact: true }).click();
  const dataRow = page.locator('main [draggable="true"][data-route="/data"]');
  await dataRow.getByRole("switch").click();
  await expect.poll(() => (settings.menu_settings as Record<string, boolean>)["/data"]).toBe(false);
  await expect(page.locator('.wk-rail-nav a[href="/data"]')).toHaveCount(0);
  const template = page.locator('main [draggable="true"][data-route="/template"]');
  const summary = page.locator('main [draggable="true"][data-route="/summary"]');
  await template.dragTo(summary);
  await expect.poll(() => (settings.menu_order as string[])[1]).toBe("/template");
  await page.locator('.wk-rail-nav a[href="/"]').click();
  await page.locator(".wk-tools-toggle").click();
  await expect(page.locator('.wk-tools a').nth(5)).toHaveAttribute("href", "/template");
  await expect(page.locator('.wk-tools a[href="/data"]')).toHaveCount(0);
  await page.reload();
  await page.locator(".wk-tools-toggle").click();
  await expect(page.locator('.wk-tools a').nth(5)).toHaveAttribute("href", "/template");
});

test("시간·요일 인사말과 비활성 상태의 호환성", async ({ page }) => {
  const { settings } = await workspace(page);
  for (const mode of ["time", "day"] as const) {
    const keys = mode === "time" ? ["오전", "오후", "저녁", "심야"] : ["0", "1", "2", "3", "4", "5", "6"];
    settings.custom_greeting = { enabled: true, mode, values: Object.fromEntries(keys.map(key => [key, `${mode}-${key} 인사말`])) };
    await page.reload();
    await expect(page.locator("#worky-greeting")).toHaveText(mode === "time" ? "time-오전 인사말" : "day-0 인사말", { timeout: 15000 });
  }
  settings.custom_greeting = { enabled: false, mode: "basic", values: { default: "숨겨진 인사말" } };
  await page.reload();
  await expect(page.locator("#worky-tasks")).toBeVisible();
  await expect(page.locator("#worky-greeting")).not.toHaveText("숨겨진 인사말");
});

test("빈 업무는 간결하고 실행 가능한 상태를 보여준다", async ({ page }) => {
  await workspace(page, true);
  await expect(page.locator("#worky-focus")).toHaveText("오늘의 첫 업무를 정리해 보세요");
  await expect(page.getByText("아직 등록한 할 일이 없어요.", { exact: true })).toBeVisible();
  await expect(page.locator(".wk-recent")).toHaveCount(0);
  await page.getByRole("button", { name: "외부 바로가기", exact: true }).click();
  await expect(page.getByRole("link", { name: "ChatGPT", exact: true })).toHaveAttribute("href", "https://chatgpt.com");
  await page.getByRole("button", { name: "추가", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("textbox", { name: "바로가기 이름" }).fill("업무 참고");
  await page.getByRole("textbox", { name: "바로가기 주소" }).fill("https://example.com");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "추가", exact: true })).toBeFocused();
});

test("바로가기 추가 대화상자 안의 클릭은 패널을 닫지 않고 포커스를 되돌린다", async ({ page }) => {
  // The URL preview loads Google's favicon for example.com, which 404s on CI runners; pin only that response.
  const favicon = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  let faviconRequests = 0;
  await page.route(url => url.href === "https://www.google.com/s2/favicons?domain=example.com&sz=64", route => {
    faviconRequests++;
    return route.fulfill({ contentType: "image/png", body: favicon });
  });
  const { settings, errors, networkErrors } = await workspace(page, true);
  const toggle = page.getByRole("button", { name: "외부 바로가기", exact: true });
  const panel = page.locator("#worky-external-links");
  const add = panel.getByRole("button", { name: "추가", exact: true });
  const dialog = page.getByRole("dialog", { name: "바로가기 추가" });
  const url = dialog.getByRole("textbox", { name: "바로가기 주소" });
  const name = dialog.getByRole("textbox", { name: "바로가기 이름" });
  await toggle.click();
  // Real pointer clicks dispatch mousedown on document, unlike fill()/Escape.
  for (let i = 0; i < 4; i++) {
    await add.click();
    await expect(dialog).toBeVisible();
    await url.click();
    await name.click();
    await dialog.locator("h3").click();
    await expect(panel).toBeVisible();
    await dialog.getByRole("button", { name: "취소", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(panel).toBeVisible();
    await expect(add).toBeFocused();
  }
  await add.click();
  await url.click();
  await url.fill("https://example.com");
  await name.click();
  await name.fill("업무 참고");
  await expect.poll(() => faviconRequests).toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "추가", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(add).toBeFocused();
  await expect(panel.getByRole("link", { name: "업무 참고", exact: true })).toHaveAttribute("href", "https://example.com");
  await expect.poll(() => JSON.stringify(settings.speed_dial_custom)).toContain("업무 참고");
  await add.click();
  await url.click();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(add).toBeFocused();
  // Genuine outside clicks still close the panel.
  await page.locator("#worky-greeting").click();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(errors).toEqual([]);
  expect(networkErrors).toEqual([]);
});

test("메모 저장 대기 중 탭을 바꿔도 각 메모의 마지막 입력을 복원한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  await mockMemoWrites(page, memos, writes);
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  const workTab = page.getByRole("button", { name: "업무 메모", exact: true });
  const meetingTab = page.getByRole("button", { name: "회의 메모", exact: true });
  const personalTab = page.getByRole("button", { name: "개인 메모", exact: true });
  await expect(memo).toHaveValue("기존 업무");

  const time = new Date("2026-09-27T09:00:00+09:00");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
  await memo.fill("중간 업무 입력", { force: true });
  await meetingTab.click({ force: true });
  await memo.fill("마지막 회의 입력", { force: true });
  await workTab.click({ force: true });
  await memo.fill("마지막 업무 입력", { force: true });
  await personalTab.click({ force: true });
  expect(writes).toEqual([]);

  await page.clock.runFor(500);
  await expect.poll(() => writes).toEqual([
    { meeting_memo: "마지막 회의 입력" },
    { work_memo: "마지막 업무 입력" },
  ]);
  await expect(page.getByText(/^(저장 중\.\.\.|방금 저장됨 ✓)$/)).toHaveCount(0);
  await page.clock.resume();
  await page.reload();
  await expect(memo).toHaveValue("마지막 업무 입력");
  await meetingTab.click();
  await expect(memo).toHaveValue("마지막 회의 입력");
  await personalTab.click();
  await expect(memo).toHaveValue("기존 개인");
});

test("메모 저장 응답이 늦어도 다른 탭은 독립적으로 저장하고 같은 탭 초기화는 순서를 지킨다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "저장 중인 업무") await firstResponse;
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    const workTab = page.getByRole("button", { name: "업무 메모", exact: true });
    const meetingTab = page.getByRole("button", { name: "회의 메모", exact: true });
    const personalTab = page.getByRole("button", { name: "개인 메모", exact: true });
    const saving = page.getByText("저장 중...", { exact: true });
    const saved = page.getByText("방금 저장됨 ✓", { exact: true });
    await expect(memo).toHaveValue("기존 업무");

    const time = new Date("2026-09-27T09:00:00+09:00");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await memo.fill("저장 중인 업무", { force: true });
    await page.clock.runFor(500);
    await expect.poll(() => writes).toEqual([{ work_memo: "저장 중인 업무" }]);
    await expect(saving).toBeVisible();
    await expect(saved).toHaveCount(0);

    await meetingTab.click({ force: true });
    await memo.fill("마지막 회의 입력", { force: true });
    await workTab.click({ force: true });
    await memo.fill("초기화될 업무 입력", { force: true });
    await page.getByRole("button", { name: "메모 전체 삭제" }).click({ force: true });
    await page.getByRole("button", { name: "삭제", exact: true }).click({ force: true });
    await expect(memo).toHaveValue("");
    await meetingTab.click({ force: true });
    await page.clock.runFor(500);
    await expect(saved).toBeVisible();
    await expect.poll(() => writes).toEqual([{ work_memo: "저장 중인 업무" }, { meeting_memo: "마지막 회의 입력" }]);
    await workTab.click({ force: true });
    await expect(saving).toBeVisible();
    await expect(saved).toHaveCount(0);

    releaseFirst();
    await expect.poll(() => writes).toEqual([
      { work_memo: "저장 중인 업무" },
      { meeting_memo: "마지막 회의 입력" },
      { work_memo: "" },
    ]);
    await expect(saved).toBeVisible();
    await personalTab.click({ force: true });
    await expect(saved).toHaveCount(0);
    await expect(saving).toHaveCount(0);
    await expect(memo).toHaveValue("기존 개인");
    await page.clock.resume();
    await page.reload();
    await expect(memo).toHaveValue("");
    await meetingTab.click();
    await expect(memo).toHaveValue("마지막 회의 입력");
  } finally {
    releaseFirst();
  }
});

test("다른 탭의 저장 실패가 현재 탭의 저장 완료와 다음 저장을 막지 않는다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let releaseFailure!: () => void;
  const failureResponse = new Promise<void>(resolve => { releaseFailure = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "실패 입력") {
      await failureResponse;
      return { status: 503, json: { message: "forced memo save failure" } };
    }
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    const workTab = page.getByRole("button", { name: /^업무 메모/ });
    const meetingTab = page.getByRole("button", { name: "회의 메모", exact: true });
    const saving = page.getByText("저장 중...", { exact: true });
    const saved = page.getByText("방금 저장됨 ✓", { exact: true });
    await expect(memo).toHaveValue("기존 업무");
    const time = new Date("2026-09-27T09:00:00+09:00");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await memo.fill("실패 입력", { force: true });
    await page.clock.runFor(500);
    await expect.poll(() => writes).toEqual([{ work_memo: "실패 입력" }]);
    await meetingTab.click({ force: true });
    await memo.fill("회의 저장", { force: true });
    await page.clock.runFor(500);
    await expect(saved).toBeVisible();
    releaseFailure();
    await expect(page.getByText("메모 저장에 실패했습니다.", { exact: true })).toBeVisible();
    await expect(workTab).toHaveAccessibleName(/업무 메모.*저장 실패/);
    await expect(saved).toBeVisible();
    await workTab.click({ force: true });
    await expect(saved).toHaveCount(0);
    await expect(saving).toHaveCount(0);
    await expect(memo).toHaveValue("실패 입력");
    await memo.fill("업무 재저장", { force: true });
    await page.clock.runFor(500);
    await expect(saved).toBeVisible();
    await expect.poll(() => writes).toEqual([
      { work_memo: "실패 입력" },
      { meeting_memo: "회의 저장" },
      { work_memo: "업무 재저장" },
    ]);
    await page.clock.resume();
    await page.reload();
    await expect(memo).toHaveValue("업무 재저장");
    await meetingTab.click();
    await expect(memo).toHaveValue("회의 저장");
  } finally {
    releaseFailure();
  }
});

test("메모 저장 대기 중 페이지를 이동하고 돌아와도 최신 입력이 마지막에 저장된다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "지연 업무") await delayed;
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    const meeting = page.getByRole("button", { name: "회의 메모", exact: true });
    const saved = page.getByText("방금 저장됨 ✓", { exact: true });
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    await page.clock.install();
    await memo.fill("지연 업무");
    await page.clock.runFor(500);
    await expect.poll(() => writes).toEqual([{ work_memo: "지연 업무" }]);
    await memo.fill("이전 업무");
    await page.clock.runFor(500);
    await expect.poll(() => writes).toHaveLength(1);
    await page.locator('nav a[href="/"]').first().click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("#worky-greeting")).toHaveText(greeting);
    await page.locator('nav a[href="/todo"]').first().click();
    await expect(page).toHaveURL(/\/todo$/);
    await expect(memo).toHaveValue("이전 업무");
    await memo.fill("최신 업무");
    await page.clock.runFor(500);
    // A remounted component must still wait for the original request.
    await expect(page.getByText("저장 중...", { exact: true })).toBeVisible();
    expect(writes).toEqual([{ work_memo: "지연 업무" }]);
    release();
    await expect(saved).toBeVisible();
    await expect.poll(() => memos.work_memo).toBe("최신 업무");
    expect(writes).toEqual([{ work_memo: "지연 업무" }, { work_memo: "최신 업무" }]);
    await page.reload();
    await expect(memo).toHaveValue("최신 업무");
    await meeting.click();
    await expect(memo).toHaveValue("기존 회의");
  } finally {
    release();
  }
});

test("다른 탭의 저장 지연과 관계없이 초기화는 실제 완료까지 저장 중으로 표시한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let releaseClear!: () => void;
  const delayedClear = new Promise<void>(resolve => { releaseClear = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "지연 업무") await delayed;
    if (patch.meeting_memo === "") await delayedClear;
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    await memo.fill("지연 업무");
    await expect.poll(() => writes).toEqual([{ work_memo: "지연 업무" }]);
    await page.getByRole("button", { name: "회의 메모", exact: true }).click();
    await page.getByRole("button", { name: "메모 전체 삭제" }).click();
    await page.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(memo).toHaveValue("");
    await expect(page.getByText("저장 중...", { exact: true })).toBeVisible();
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toHaveCount(0);
    await expect.poll(() => writes).toHaveLength(2);
    expect(memos.meeting_memo).toBe("기존 회의");
    await page.getByRole("button", { name: "개인 메모", exact: true }).click();
    await expect(page.getByText("저장 중...", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "회의 메모", exact: true }).click();
    releaseClear();
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    expect(memos.meeting_memo).toBe("");
    expect(memos.personal_memo).toBe("기존 개인");
  } finally {
    releaseClear();
    release();
  }
});

test("메모 초기화 실패 후 이전 내용 복원 및 재시도", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "복원할 메모", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  let clearAttempts = 0;
  await mockMemoWrites(page, memos, [], patch => {
    expect(patch).toEqual({ work_memo: "" });
    if (++clearAttempts === 1) return { status: 400, json: { message: "forced clear failure" } };
  });
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  const clear = async () => {
    await page.getByRole("button", { name: "메모 전체 삭제" }).click();
    await page.getByRole("button", { name: "삭제", exact: true }).click();
  };
  await expect(memo).toHaveValue("복원할 메모", { timeout: 20_000 });
  await clear();
  await expect(page.getByText("메모 초기화에 실패했습니다.", { exact: true })).toBeVisible();
  await expect(memo).toHaveValue("복원할 메모");
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toHaveCount(0);
  expect(memos.work_memo).toBe("복원할 메모");
  await clear();
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  await expect(page.getByText("메모 초기화에 실패했습니다.", { exact: true })).toHaveCount(0);
  await expect(memo).toHaveValue("");
  expect(clearAttempts).toBe(2);
  expect(memos.work_memo).toBe("");
});

test("메모 초기화 응답을 기다리는 중에 입력하면 최신 입력이 저장된다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "") {
      await delayed;
      return { status: 400, json: { message: "superseded clear failed" } };
    }
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    const time = new Date("2026-09-27T09:00:00+09:00");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await page.getByRole("button", { name: "메모 전체 삭제" }).click({ force: true });
    await page.getByRole("button", { name: "삭제", exact: true }).click({ force: true });
    await expect.poll(() => writes).toEqual([{ work_memo: "" }]);
    await memo.fill("초기화 후 새 입력", { force: true });
    await page.clock.runFor(500);
    await expect(page.getByText("저장 중...", { exact: true })).toBeVisible();
    expect(writes).toHaveLength(1);
    release();
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    await expect(page.getByText("메모 초기화에 실패했습니다.", { exact: true })).toHaveCount(0);
    await expect(memo).toHaveValue("초기화 후 새 입력");
    expect(writes).toEqual([{ work_memo: "" }, { work_memo: "초기화 후 새 입력" }]);
    expect(memos.work_memo).toBe("초기화 후 새 입력");
  } finally {
    release();
  }
});

test("같은 메모의 이전 저장 실패 알림이 최신 저장 성공과 겹치지 않는다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "이전 입력") await delayed;
    if (patch.work_memo === "이전 입력" || patch.work_memo === "실패 입력") {
      return { status: 400, json: { message: "forced save failure" } };
    }
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    const failed = page.getByText("메모 저장에 실패했습니다.", { exact: true });
    const saved = page.getByText("방금 저장됨 ✓", { exact: true });
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    const time = new Date("2026-09-27T09:00:00+09:00");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await memo.fill("이전 입력", { force: true });
    await page.clock.runFor(500);
    await expect.poll(() => writes).toHaveLength(1);
    await memo.fill("최신 입력", { force: true });
    await page.clock.runFor(500);
    release();
    await expect(saved).toBeVisible();
    await expect(failed).toHaveCount(0);
    expect(memos.work_memo).toBe("최신 입력");
    await memo.fill("실패 입력", { force: true });
    await page.clock.runFor(500);
    await expect(failed).toBeVisible();
    await expect(saved).toHaveCount(0);
    await expect(memo).toHaveValue("실패 입력");
    await memo.fill("복구 입력", { force: true });
    await expect(failed).toHaveCount(0);
    await page.clock.runFor(500);
    await expect(saved).toBeVisible();
    expect(memos.work_memo).toBe("복구 입력");
  } finally {
    release();
  }
});

test("로그아웃 시 대기 중인 메모 저장을 취소하고 재로그인의 입력을 보존한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let logouts = 0;
  // Exercise the real browser sign-out lifecycle without revoking shared guest sessions.
  await page.route("**/auth/v1/logout**", route => {
    logouts += 1;
    return route.fulfill({ status: 204 });
  });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "로그아웃 전 전송") await delayed;
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    const meeting = page.getByRole("button", { name: "회의 메모", exact: true });
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    await page.clock.install();
    await memo.fill("로그아웃 전 전송");
    await page.clock.runFor(500);
    await expect.poll(() => writes).toEqual([{ work_memo: "로그아웃 전 전송" }]);
    await meeting.click();
    await memo.fill("로그아웃 전 대기");
    // Logout before this independent field's debounce expires.
    expect(writes).toHaveLength(1);
    await page.getByRole("button", { name: "로그아웃", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(logouts).toBe(1);
    release();
    await page.getByRole("button", { name: "게스트로 체험하기" }).click();
    await expect(page.locator("#worky-greeting")).toHaveText(greeting, { timeout: 20_000 });
    await page.locator('nav a[href="/todo"]').first().click();
    await meeting.click();
    await expect(memo).toHaveValue("기존 회의");
    await memo.fill("재로그인 후 입력");
    await page.clock.runFor(500);
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    expect(writes).toEqual([{ work_memo: "로그아웃 전 전송" }, { meeting_memo: "재로그인 후 입력" }]);
    expect(memos.meeting_memo).toBe("재로그인 후 입력");
  } finally {
    release();
  }
});

test("재로그인으로 문서가 교체된 뒤 이전 메모 요청이 늦게 처리되어도 최신 값을 보존한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/auth/v1/logout**", route => route.fulfill({ status: 204 }));
  const { completed } = await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "이전 문서 입력") {
      await delayed;
      return { dropResponse: true };
    }
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    await page.evaluate(() => { document.documentElement.dataset.memoDocument = "old"; });
    await memo.fill("이전 문서 입력");
    await expect.poll(() => writes).toEqual([{ work_memo: "이전 문서 입력" }]);
    await page.getByRole("button", { name: "로그아웃", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByRole("button", { name: "게스트로 체험하기" }).click();
    await expect(page.locator("#worky-greeting")).toHaveText(greeting, { timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.memoDocument)).toBeUndefined();
    await page.locator('nav a[href="/todo"]').first().click();
    await expect(memo).toHaveValue("기존 업무");
    await memo.fill("새 문서 입력");
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    expect(memos.work_memo).toBe("새 문서 입력");
    release();
    await expect.poll(() => completed).toEqual([
      { patch: { work_memo: "새 문서 입력" }, applied: true },
      { patch: { work_memo: "이전 문서 입력" }, applied: false },
    ]);
    expect(memos.work_memo).toBe("새 문서 입력");
    await page.reload();
    await expect(memo).toHaveValue("새 문서 입력");
  } finally {
    release();
  }
});

test("미저장 메모 초기화 실패 시 페이지 재진입 후 복원값을 재시도할 수 있다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await mockMemoWrites(page, memos, writes, async patch => {
    if (patch.work_memo === "") {
      await delayed;
      return { status: 400, json: { message: "forced clear failure after navigation" } };
    }
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
    const time = new Date("2026-09-27T09:00:00+09:00");
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await memo.fill("아직 저장되지 않은 입력", { force: true });
    await page.getByRole("button", { name: "메모 전체 삭제" }).click({ force: true });
    await page.getByRole("button", { name: "삭제", exact: true }).click({ force: true });
    await expect.poll(() => writes).toEqual([{ work_memo: "" }]);
    await page.clock.resume();
    await page.locator('nav a[href="/"]').first().click();
    await expect(page.locator("#worky-greeting")).toHaveText(greeting);
    release();
    await expect(page.getByText("메모 초기화에 실패했습니다.", { exact: true })).toBeVisible();
    expect(memos.work_memo).toBe("기존 업무");
    await page.locator('nav a[href="/todo"]').first().click();
    await expect(memo).toHaveValue("아직 저장되지 않은 입력");
    await expect(page.getByText("저장 실패", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "다시 저장", exact: true }).click();
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    expect(writes).toEqual([{ work_memo: "" }, { work_memo: "아직 저장되지 않은 입력" }]);
    expect(memos.work_memo).toBe("아직 저장되지 않은 입력");
    await page.reload();
    await expect(memo).toHaveValue("아직 저장되지 않은 입력");
  } finally {
    release();
  }
});

test("서버가 메모를 저장하고 응답을 유실해도 후속 입력이 정상적으로 저장된다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  await mockMemoWrites(page, memos, writes, patch => patch.work_memo === "응답 유실 입력" ? { dropResponse: true } : undefined);
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(memo).toHaveValue("기존 업무", { timeout: 20_000 });
  await memo.fill("응답 유실 입력");
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("응답 유실 입력");
  await memo.fill("응답 유실 후 최신 입력");
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("응답 유실 후 최신 입력");
  expect(writes).toEqual([{ work_memo: "응답 유실 입력" }, { work_memo: "응답 유실 후 최신 입력" }]);
});

// Simulate a same-account Auth notification without sending tokens out of the
// browser or changing its persisted session. In the second mode the next
// session read returns a stale account snapshot after notification delivery.
async function notifyMemoAuth(page: Page, staleRead = false) {
  await page.evaluate(stale => {
    const cookies = document.cookie.split(/;\s*/);
    const key = cookies.map(cookie => cookie.split("=")[0]).find(name => /^sb-.+-auth-token(?:\.0)?$/.test(name))?.replace(/\.0$/, "");
    if (!key) throw new Error("Browser session cookie missing");
    const chunks = cookies.filter(cookie => cookie.startsWith(`${key}=`) || cookie.startsWith(`${key}.`));
    const encoded = chunks.sort((a, b) => a.localeCompare(b)).map(cookie => decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1))).join("");
    const decode = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0)));
    const session = JSON.parse(decode(encoded.replace(/^base64-/, "")));
    const data = { event: "SIGNED_IN", session };
    if (!stale) {
      const channel = new BroadcastChannel(key);
      channel.postMessage(data);
      channel.close();
      return;
    }
    const channels = (window as Window & { memoAuthChannels?: BroadcastChannel[] }).memoAuthChannels;
    const channel = channels?.find(channel => channel.name === key);
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (!channel || !descriptor?.get || !descriptor.set) throw new Error("Auth race fixture unavailable");
    const other = { ...session, user: { ...session.user, id: crypto.randomUUID() } };
    const bytes = new TextEncoder().encode(JSON.stringify(other));
    const fake = "base64-" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get() {
        const actual: string = descriptor.get!.call(document);
        Reflect.deleteProperty(document, "cookie");
        // Auth subscribers see recovery before the pending getSession resolves
        // with the mismatched snapshot; actual persisted cookies stay intact.
        channel.dispatchEvent(new MessageEvent("message", { data }));
        return [...actual.split(/;\s*/).filter(cookie => !cookie.startsWith(`${key}=`) && !cookie.startsWith(`${key}.`)), `${key}=${fake}`].join("; ");
      },
      set(value: string) { descriptor.set!.call(document, value); },
    });
  }, staleRead);
}

test("메모 일반 입력의 이전 렌더가 연속 재조회 결과를 덮지 않는다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "A", meeting_memo: "회의", personal_memo: "개인" };
  const writes: Record<string, string>[] = [];
  const mock = await mockMemoWrites(page, memos, writes);
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(memo).toHaveValue("A");
  await memo.evaluate(editor => {
    const key = Object.keys(editor).find(key => key.startsWith("__reactProps$"));
    const props = key && (editor as unknown as Record<string, { onChange: (event: { target: { value: string } }) => void }>)[key];
    if (!props) throw new Error("React input handler missing");
    (window as Window & { previousMemoInput?: () => void }).previousMemoInput = () => props.onChange({ target: { value: "A에서 작성" } });
  });
  for (const value of ["B", "C"]) {
    mock.remoteEdit("work_memo", value);
    await notifyMemoAuth(page);
    await expect(memo).toHaveValue(value);
  }
  await page.evaluate(() => (window as Window & { previousMemoInput?: () => void }).previousMemoInput!());
  await expect(memo).toHaveValue("A에서 작성");
  await expect(page.getByText("C", { exact: true })).toBeVisible({ timeout: 3000 });
  expect(memos.work_memo).toBe("C");
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "회의 메모", exact: true }).click();
  await memo.fill("회의 독립 저장");
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("C");
  await page.locator('nav a[href="/"]').first().click();
  await page.locator('nav a[href="/todo"]').first().click();
  await page.getByRole("button", { name: /^업무 메모/ }).click();
  await expect(memo).toHaveValue("A에서 작성");
  await page.getByRole("button", { name: "내 입력으로 다시 저장" }).click();
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("A에서 작성");

  // Observe publication of the immutable field snapshot and dispatch a real
  // input event in the microtask before React can commit the new value.
  await memo.evaluate(editor => {
    const freeze = Object.freeze;
    Object.freeze = ((candidate: unknown) => {
      const result = freeze(candidate);
      const snapshot = candidate as { work_memo?: { base?: { value: string }; value: string } } | null;
      if (snapshot?.work_memo?.base?.value === "D" && snapshot.work_memo.value === "D") {
        Object.freeze = freeze;
        queueMicrotask(() => {
          const textarea = editor as HTMLTextAreaElement;
          (window as Window & { memoBeforeCommit?: boolean }).memoBeforeCommit = textarea.value === "A에서 작성";
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "렌더 전 실제 입력");
          textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
        });
      }
      return result;
    }) as typeof Object.freeze;
  });
  mock.remoteEdit("work_memo", "D");
  await notifyMemoAuth(page);
  await expect.poll(() => page.evaluate(() => (window as Window & { memoBeforeCommit?: boolean }).memoBeforeCommit)).toBe(true);
  await expect(memo).toHaveValue("렌더 전 실제 입력");
  await expect(page.getByText("D", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("D");
});

test("메모 최초 인증 조회 실패를 페이지 이동 없이 다시 연결한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "회의", personal_memo: "개인" };
  const writes: Record<string, string>[] = [];
  let failDraft = false;
  await mockMemoWrites(page, memos, writes, patch => {
    if (failDraft && patch.work_memo === "미저장 입력") return { status: 403, json: { message: "forced failure" } };
  });
  let unavailable = true;
  let attempts = 0;
  await page.route("**/auth/v1/user", async route => {
    if (!unavailable) return route.fallback();
    attempts++;
    await route.fulfill({ status: 503, json: { message: "temporary auth failure" } });
  });
  await page.locator('nav a[href="/todo"]').first().click();
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(memo).toBeDisabled({ timeout: 15000 });
  await expect(page.getByText("저장 실패", { exact: true })).toBeVisible({ timeout: 15000 });
  expect(attempts).toBeGreaterThan(0);
  expect(writes).toEqual([]);
  unavailable = false;
  await page.getByRole("button", { name: "다시 연결", exact: true }).click();
  await expect(memo).toBeEnabled();
  await expect(memo).toHaveValue("기존 업무");
  await memo.fill("인증 복구 저장");
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("인증 복구 저장");

  failDraft = true;
  await memo.fill("미저장 입력");
  await expect(page.getByText("저장 실패", { exact: true })).toBeVisible();
  await page.locator('nav a[href="/"]').first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(memo).toHaveCount(0);
  unavailable = true;
  await page.locator('nav a[href="/todo"]').first().click();
  await expect(page.getByRole("button", { name: "다시 연결", exact: true })).toBeVisible({ timeout: 15000 });
  await expect(memo).toBeDisabled();
  unavailable = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(memo).toBeEnabled();
  await expect(memo).toHaveValue("미저장 입력");
  await expect(page.getByText("저장 실패", { exact: true })).toBeVisible();
  failDraft = false;
  await page.getByRole("button", { name: "다시 저장", exact: true }).click();
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("미저장 입력");
});

test("비활성 메모 탭의 복수 저장 실패가 페이지 재진입 후에도 표시되고 재시도된다", async ({ page }) => {
  const { settings } = await workspace(page);
  settings.language = "en";
  const memos = { work_memo: "work", meeting_memo: "meeting", personal_memo: "personal" };
  let failing = true;
  await mockMemoWrites(page, memos, [], patch => {
    if (failing && (patch.work_memo || patch.meeting_memo)) return { status: 403, json: { message: "forced failure" } };
  });
  await page.goto("/todo");
  const memo = page.getByPlaceholder("Write freely...");
  await expect(memo).toHaveValue("work");
  await memo.fill("work draft");
  await page.getByRole("button", { name: "Meeting Memo", exact: true }).click();
  await memo.fill("meeting draft");
  await page.getByRole("button", { name: "Personal Memo", exact: true }).click();
  const workFailed = page.getByRole("button", { name: /Work Memo.*Save failed/ });
  const meetingFailed = page.getByRole("button", { name: /Meeting Memo.*Save failed/ });
  await expect(workFailed).toBeVisible({ timeout: 5000 });
  await expect(meetingFailed).toBeVisible();
  await expect(page.getByText("Failed to save memo.", { exact: true })).toHaveCount(0, { timeout: 7000 });
  await expect(workFailed).toBeVisible();
  await expect(meetingFailed).toBeVisible();
  await page.locator('nav a[href="/"]').first().click();
  await page.locator('nav a[href="/todo"]').first().click();
  await page.getByRole("button", { name: "Personal Memo", exact: true }).click();
  await expect(workFailed).toBeVisible();
  await expect(meetingFailed).toBeVisible();
  failing = false;
  await workFailed.focus();
  await page.keyboard.press("Enter");
  await expect(memo).toHaveValue("work draft");
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(page.getByText("Saved ✓", { exact: true })).toBeVisible();
  await meetingFailed.click();
  await expect(memo).toHaveValue("meeting draft");
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(page.getByText("Saved ✓", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Personal Memo", exact: true }).click();
  await expect(workFailed).toHaveCount(0);
  await expect(meetingFailed).toHaveCount(0);
  expect(memos).toMatchObject({ work_memo: "work draft", meeting_memo: "meeting draft" });
});

test("비활성 메모 탭 충돌을 유지하고 이전 화면의 해결 선택으로 최신 서버 값을 덮지 않는다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  const mock = await mockMemoWrites(page, memos, writes);
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(memo).toHaveValue("기존 업무");
  await memo.fill("로컬 작성 내용");
  mock.remoteEdit("work_memo", "서버 A");
  await page.getByRole("button", { name: "회의 메모", exact: true }).click();
  const conflictTab = page.getByRole("button", { name: /업무 메모.*충돌/ });
  await expect(conflictTab).toBeVisible();
  await page.locator('nav a[href="/"]').first().click();
  await page.locator('nav a[href="/todo"]').first().click();
  // Navigation may preserve the active tab. Select the conflicted field before
  // checking its draft and then verify the inactive badge again.
  await page.getByRole("button", { name: /^업무 메모/ }).click();
  await expect(memo).toHaveValue("로컬 작성 내용");
  await page.getByRole("button", { name: "회의 메모", exact: true }).click();
  await expect(conflictTab).toBeVisible();
  await conflictTab.focus();
  await page.keyboard.press("Enter");
  const reapply = page.getByRole("button", { name: "내 입력으로 다시 저장", exact: true });
  await expect(page.getByText("서버 A", { exact: true })).toBeVisible();
  // Capture the mounted React handler from the committed A render. Invoke it
  // after B renders to deterministically exercise a delayed A event handler.
  await reapply.evaluate(button => {
    const key = Object.keys(button).find(key => key.startsWith("__reactProps$"));
    const props = key && (button as unknown as Record<string, { onClick?: () => void }>)[key];
    if (!props || !props.onClick) throw new Error("React click handler missing");
    (window as Window & { previousMemoChoice?: () => void }).previousMemoChoice = props.onClick;
  });
  mock.remoteEdit("work_memo", "서버 B");
  await notifyMemoAuth(page);
  await expect(page.getByText("서버 B", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as Window & { previousMemoChoice?: () => void }).previousMemoChoice!());
  await expect(memo).toHaveValue("로컬 작성 내용");
  expect(writes).toHaveLength(1);
  expect(memos.work_memo).toBe("서버 B");
  mock.remoteEdit("work_memo", "서버 C");
  await reapply.click();
  await expect(page.getByText("서버 C", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("서버 C");
  await reapply.click();
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("로컬 작성 내용");
});

test("영문 메모 충돌 탭도 키보드로 접근하고 서버 내용을 확인할 수 있다", async ({ page }) => {
  const { settings } = await workspace(page);
  settings.language = "en";
  const memos = { work_memo: "Original work", meeting_memo: "Original meeting", personal_memo: "Original personal" };
  const mock = await mockMemoWrites(page, memos, []);
  await page.goto("/todo");
  const editor = page.getByPlaceholder("Write freely...");
  await expect(editor).toHaveValue("Original work");
  await editor.fill("Local work");
  mock.remoteEdit("work_memo", "Remote work");
  await page.getByRole("button", { name: "Meeting Memo", exact: true }).click();
  const conflictTab = page.getByRole("button", { name: /Work Memo.*Conflict/i });
  await expect(conflictTab).toHaveAttribute("aria-pressed", "false");
  await conflictTab.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Remote work", { exact: true })).toBeVisible();
  await expect(editor).toHaveValue("Local work");
  await page.getByRole("button", { name: "Use server text", exact: true }).click();
  await expect(editor).toHaveValue("Remote work");
});

test("메모 인증 복구 이벤트가 먼저 도착해도 마운트된 편집기가 재연결된다", async ({ page }) => {
  await page.addInitScript(() => {
    const NativeBroadcastChannel = window.BroadcastChannel;
    const channels: BroadcastChannel[] = [];
    (window as Window & { memoAuthChannels?: BroadcastChannel[] }).memoAuthChannels = channels;
    window.BroadcastChannel = class extends NativeBroadcastChannel {
      constructor(name: string) { super(name); channels.push(this); }
    };
  });
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  await mockMemoWrites(page, memos, writes);
  await page.goto("/todo");
  const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
  await expect(memo).toHaveValue("기존 업무");
  const time = new Date();
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
  await memo.fill("다른 계정 확인 중 입력", { force: true });
  await notifyMemoAuth(page, true);
  await page.clock.runFor(500);
  await expect(memo).toHaveValue("기존 업무");
  await expect(memo).toBeEnabled();
  expect(writes).toEqual([]);
  await memo.fill("복구 후 저장", { force: true });
  await page.clock.runFor(500);
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(writes).toEqual([{ work_memo: "복구 후 저장" }]);
  expect(memos.work_memo).toBe("복구 후 저장");

  let unavailable = true;
  await page.route("**/rest/v1/memos?**", async route => {
    if (unavailable && route.request().method() === "GET") {
      // Auth recovery can leave reads forbidden. Use a non-retryable response
      // here so the paused browser clock does not stall PostgREST retries.
      await route.fulfill({ status: 403, json: { message: "memo read unavailable" } });
    } else await route.fallback();
  });
  await memo.fill("다시 인증 확인 중", { force: true });
  await notifyMemoAuth(page, true);
  await page.clock.runFor(500);
  await expect(memo).toBeDisabled();
  await expect(page.getByText("저장 실패", { exact: true })).toBeVisible();
  unavailable = false;
  await page.getByRole("button", { name: "다시 저장", exact: true }).click({ force: true });
  await expect(memo).toBeEnabled();
  await expect(memo).toHaveValue("복구 후 저장");
  await memo.fill("수동 복구 후 저장", { force: true });
  await page.clock.runFor(500);
  await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
  expect(memos.work_memo).toBe("수동 복구 후 저장");
});

test("메모 타임아웃 후 실제 저장 확인은 이전 실패 토스트만 정리한다", async ({ page }) => {
  await workspace(page);
  const memos = { work_memo: "기존 업무", meeting_memo: "기존 회의", personal_memo: "기존 개인" };
  const writes: Record<string, string>[] = [];
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await mockMemoWrites(page, memos, writes, patch => {
    if (patch.work_memo === "실제 저장") return { delayResponse: response };
    if (patch.work_memo === "새 실패") return { status: 503, json: { message: "forced write failure" } };
  });
  try {
    await page.goto("/todo");
    const memo = page.getByPlaceholder("자유롭게 메모를 입력하세요...");
    await expect(memo).toHaveValue("기존 업무");
    const time = new Date();
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await memo.fill("실제 저장", { force: true });
    await page.clock.runFor(500);
    await expect.poll(() => memos.work_memo).toBe("실제 저장");
    await page.clock.runFor(10_000);
    const failure = page.getByText("메모 저장에 실패했습니다.", { exact: true });
    await expect(failure).toBeVisible();
    await notifyMemoAuth(page);
    await expect(page.getByText("방금 저장됨 ✓", { exact: true })).toBeVisible();
    await expect(failure).toHaveCount(0);
    await memo.fill("새 실패", { force: true });
    await page.clock.runFor(500);
    await expect(failure).toBeVisible();
    release();
    await expect(page.getByText("저장 실패", { exact: true })).toBeVisible();
    await expect(failure).toBeVisible();
    expect(memos.work_memo).toBe("실제 저장");
  } finally { release(); }
});
