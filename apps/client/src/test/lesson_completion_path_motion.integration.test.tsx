import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { createAppRouter } from "../App";
import { credentialStore, session } from "../features/accounts/session";
import { setLessonTestTracerEnabledForTest } from "../lib/features";
import { server } from "./setup";

it("marks only the completed lesson and its newly current successor for motion on return", async () => {
  const courseId = "c1111111-1111-4111-8111-111111111111";
  const lessonId = "motion-lesson";
  const nextId = "motion-next";
  const testPath = `/lesson/${lessonId}/test`;
  let passed = false;
  let nextReady = false;
  setLessonTestTracerEnabledForTest(true);
  await credentialStore.write({
    access_token: "motion-access",
    refresh_token: "motion-refresh",
    expires_in: 900,
  });
  server.use(
    http.get("*/v1/me", () =>
      HttpResponse.json({
        id: "56d4e614-7665-4f14-b83e-8b5e9bed384a",
        display_name: "Learner",
        locale: "en",
        analytics_opt_out: true,
      }),
    ),
    http.get(`*/v1/courses/${courseId}`, () =>
      HttpResponse.json({
        id: courseId,
        title: "Sky",
        units: [
          {
            title: "One",
            lessons: [
              { id: "earlier", title: "Moon", state: "done" },
              {
                id: lessonId,
                title: "Altitude",
                state: passed ? "done" : "current",
              },
            ],
          },
          {
            title: "Two",
            lessons: [
              {
                id: nextId,
                title: "Rotation",
                state: nextReady ? "current" : "generating",
              },
            ],
          },
        ],
      }),
    ),
    http.get(`*/v1/lessons/${lessonId}/test`, () =>
      HttpResponse.json({
        course_id: courseId,
        total_topics: 1,
        questions: [
          {
            question_id: "q",
            topic_id: "topic",
            prompt: "How high?",
            choices: ["Here", "There"],
          },
        ],
      }),
    ),
    http.post(`*/v1/lessons/${lessonId}/test/answer`, () => {
      passed = true;
      return HttpResponse.json({
        correct: true,
        explanation: "Follow the horizon.",
        resolved_topics: 1,
        total_topics: 1,
        retry_queue_count: 0,
        passed: true,
        next_lesson_id: nextId,
        next_lesson_status: "generating",
      });
    }),
  );
  const client = new QueryClient();
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [testPath] }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByLabelText("Here", {}, { timeout: 5000 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.click(
      await screen.findByRole("link", { name: "Back to learn path" }),
    );

    expect(
      await screen.findByRole("link", { name: /Altitude.*Review/ }),
    ).toHaveAttribute("data-path-motion", "done");
    expect(
      screen.getByRole("link", { name: /Moon.*Review/ }),
    ).not.toHaveAttribute("data-path-motion");
    expect(screen.getByRole("img", { name: /preparing/i })).not.toHaveAttribute(
      "data-path-motion",
    );

    nextReady = true;
    await client.invalidateQueries({ queryKey: ["course", courseId] });
    expect(
      await screen.findByRole("link", { name: /Start lesson.*Rotation/ }),
    ).toHaveAttribute("data-path-motion", "current");

    await router.navigate({ to: "/courses" });
    await router.navigate({ to: "/course/$courseId", params: { courseId } });
    expect(
      await screen.findByRole("link", { name: /Start lesson.*Rotation/ }),
    ).not.toHaveAttribute("data-path-motion");
    expect(
      screen.getByRole("link", { name: /Altitude.*Review/ }),
    ).not.toHaveAttribute("data-path-motion");
  } finally {
    setLessonTestTracerEnabledForTest(null);
    await credentialStore.write(null);
    session.clear();
  }
});
