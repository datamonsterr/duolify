import { test, expect } from "./accounts-fixture";
import { apiBase, webBase } from "./servers";

test("builder_resume_on_second_browser", async ({ page, browser }) => {
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem("duolify.native-store-fixture") ?? "null",
    ),
  );
  const second = await browser.newContext();
  try {
    const otherPage = await second.newPage();
    await otherPage.goto(webBase);
    const call = async (
      target: typeof page,
      method: string,
      path: string,
      body?: unknown,
      revision?: number,
    ) => {
      const response = await target.context().request.fetch(apiBase + path, {
        method,
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          "Idempotency-Key": crypto.randomUUID(),
          ...(revision ? { "If-Match": `"${revision}"` } : {}),
        },
        data: body,
      });
      return { status: response.status(), body: await response.json() };
    };
    const created = await call(page, "POST", "/v1/builder-sessions", {});
    expect(created.status).toBe(201);
    const path = `/v1/builder-sessions/${created.body.session_id}`;
    const saved = await call(
      page,
      "PUT",
      path,
      { answers: { topic: "Stars" } },
      1,
    );
    expect(saved.status).toBe(200);
    expect(await otherPage.evaluate(() => localStorage.length)).toBe(0);
    const resumed = await call(otherPage, "GET", path);
    expect(resumed.body.answers.topic).toBe("Stars");
    expect(resumed.body.checkpoint_revisions.topic).toBe(1);
    expect(resumed.body.revision).toBe(2);
    const newer = await call(
      otherPage,
      "PUT",
      path,
      { answers: { topic: "Galaxies" } },
      2,
    );
    expect(newer.status).toBe(200);
    const stale = await call(
      page,
      "PUT",
      path,
      { answers: { topic: "Stale" } },
      2,
    );
    expect(stale.status).toBe(409);
    expect(stale.body.answers.topic).toBe("Galaxies");
    await otherPage.reload();
    expect((await call(otherPage, "GET", path)).body).toEqual(newer.body);
  } finally {
    await second.close();
  }
});
