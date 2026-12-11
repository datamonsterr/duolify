import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { LessonFinish } from "./LessonFinish";

it("renders lesson completion copy and actions in Arabic", async () => {
  render(
    <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
      <LessonFinish
        lessonId="lesson-ar"
        courseId="course-ar"
        review
        topics={{ resolved: 2, total: 2 }}
        next={{}}
        teachBack={false}
      />
    </UiPreferencesProvider>,
  );

  expect(
    await screen.findByRole("heading", { name: "اكتمل الدرس!" }),
  ).toBeVisible();
  expect(screen.getByText("لقد أتممت كل أفكار هذا الدرس.")).toBeVisible();
  expect(screen.getByRole("link", { name: "متابعة" })).toBeVisible();
  expect(
    screen.getByRole("link", { name: "العودة إلى مسار التعلم" }),
  ).toBeVisible();
  expect(document.documentElement).toHaveAttribute("dir", "rtl");
});
