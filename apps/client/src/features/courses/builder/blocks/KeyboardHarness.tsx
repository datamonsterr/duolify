// Browser-only fixture entry, served by the focused Playwright spec; never wired into the app.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BlockRenderer } from "./BlockRenderer";
import { turns } from "./fixtures";
import "../../../../styles.css";
function KeyboardHarness() {
  const [last, setLast] = useState("");
  return (
    <main style={{ maxWidth: 620, margin: "auto", padding: 16 }}>
      <output data-testid="last-action">{last}</output>
      {turns.map((turn) => (
        <BlockRenderer
          key={turn.turn_id}
          turn={turn}
          onAction={(action, value) =>
            setLast(JSON.stringify({ kind: action.kind, value }))
          }
        />
      ))}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<KeyboardHarness />);
