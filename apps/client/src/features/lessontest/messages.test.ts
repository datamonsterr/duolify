import { expect, it, vi } from "vitest";

it.each(["before", "after"])(
  "registers lesson test copy when Arabic loads %s the route",
  async (order) => {
    vi.resetModules();
    const { en, createFormatter, loadArabic } =
      await import("../design/localization/messages");
    expect(Object.keys(en)).not.toContain("lt.finish_line");

    if (order === "before") await loadArabic();
    await import("./LessonTest");
    if (order === "after") await loadArabic();

    expect(createFormatter("en").t("lt.finish_line")).toBe("One idea clearer.");
    expect(createFormatter("en").t("lt.finish_title")).toBe("Lesson complete!");
    expect(createFormatter("ar").t("lt.finish_line")).toBe("فكرة أوضح.");
    expect(createFormatter("ar").t("lt.finish_title")).toBe("اكتمل الدرس!");
    expect(createFormatter("en-XA").t("lt.finish_line")).toContain(
      "［One idea clearer.",
    );
  },
);
