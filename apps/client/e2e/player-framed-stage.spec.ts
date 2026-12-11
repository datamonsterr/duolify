// Stage contract: a framed Slide is scaled uniformly to its 16:9 stage, never clipped.
import { test, expect, resetTokens } from "./accounts-fixture";
import { apiBase } from "./servers";

resetTokens();
test.afterEach(() => resetTokens());
for (const width of [390, 844, 1280]) {
  test(`framed Slide keeps 16:9 and fits its frame at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/lesson/sky");
    const frame = page.locator('iframe[title="Slide 1"]');
    await expect(frame).toBeVisible();
    await page.waitForTimeout(400);
    const stage = (await page.locator(".stage-frame").boundingBox())!;
    const box = (await frame.boundingBox())!;
    const content = (await page.locator(".player-top").boundingBox())!;
    const previous = (await page.locator(".player-prev").boundingBox())!;
    const next = (await page.locator(".player-next").boundingBox())!;
    expect(previous.x).toBeCloseTo(content.x, 0);
    expect(next.x + next.width).toBeCloseTo(content.x + content.width, 0);
    expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
    // the whole Slide is inside the stage: letterboxed, not clipped
    expect(box.x).toBeGreaterThanOrEqual(stage.x - 1);
    expect(box.y).toBeGreaterThanOrEqual(stage.y - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
    expect(stage.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`framed-${width}.png`) });
  });
}

test("authored example lesson is not clipped at 390px (JavaScript Essentials, lesson 1)", async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  const token = await page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!)
        .access_token,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const enroll = await request.post(
    `${apiBase}/v1/courses/examples/javascript-essentials/enroll`,
    { headers },
  );
  expect(enroll.ok()).toBe(true);
  const { course_id } = await enroll.json();
  const course = await (
    await request.get(`${apiBase}/v1/courses/${course_id}`, { headers })
  ).json();
  await page.goto(`/lesson/${course.units[0].lessons[0].id}`);
  const frame = page.locator('iframe[title="Slide 1"]');
  await expect(frame).toBeVisible();
  await page.waitForTimeout(600);
  const stage = (await page.locator(".stage-frame").boundingBox())!;
  const box = (await frame.boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
  expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
  expect(stage.width).toBeLessThanOrEqual(390);
  // The Slide document is laid out in the 1280×720 stage: every card fits inside it.
  const content = await page
    .frameLocator('iframe[title="Slide 1"]')
    .locator("body")
    .evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
    }));
  expect(content.scrollHeight).toBeLessThanOrEqual(721);
  expect(content.scrollWidth).toBeLessThanOrEqual(1281);
  await page.screenshot({
    path: info.outputPath("javascript-lesson-1-390.png"),
  });
});
