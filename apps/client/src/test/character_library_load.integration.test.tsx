import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { CharacterLibrary } from "../features/characters/CharacterLibrary";
import { defaultGuideFixture } from "../features/characters/fixtures";
import { server } from "./setup";

it("retries a 503 from the character list in place", async () => {
  let requests = 0;
  server.use(
    http.get("*/v1/characters", () =>
      ++requests === 1
        ? HttpResponse.json({ code: "unavailable" }, { status: 503 })
        : HttpResponse.json([
            { id: "owned", version: 1, spec: defaultGuideFixture },
          ]),
    ),
  );
  render(<CharacterLibrary />);
  expect(
    await screen.findByText("Couldn't load your characters."),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
  expect(
    await screen.findByRole("heading", { name: defaultGuideFixture.info.name }),
  ).toBeVisible();
  expect(requests).toBe(2);
});
