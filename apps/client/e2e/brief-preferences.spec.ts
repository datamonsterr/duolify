import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

test("brief_preferences_round_trip", async ({ page, request }) => {
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!),
  );
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  const brief = {
    brief_schema_version: 2,
    topic: "Astronomy",
    goal: "Observe planets",
    include_topics: "Moon",
    skip_topics: "History",
    level: "Beginner",
    maths: "Light maths",
    viewing_conditions: "Balcony",
    lesson_length: "5",
    language: "en",
    duration: "1m",
    days_per_week: 4,
    character_id: null,
    lesson_styles: ["quiz", "stories"],
  };
  const confirmed = await request.post(`${apiBase}/v1/course-brief/confirm`, {
    headers,
    data: { confirmed: true, brief },
  });
  expect(confirmed.status()).toBe(201);
  const revision = await confirmed.json();
  expect(revision.brief).toEqual(brief);
  await page.reload();
  const saved = await request.get(
    `${apiBase}/v1/course-brief/revisions/${revision.id}`,
    { headers },
  );
  expect(saved.status()).toBe(200);
  expect((await saved.json()).brief).toEqual(brief);
  const exported = await request.get(`${apiBase}/v1/me/data-export`, {
    headers,
  });
  expect(exported.status()).toBe(200);
  expect((await exported.json()).tables.course_brief_revisions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ brief, brief_schema_version: 2 }),
    ]),
  );
});
