import "./FormattedNote.css";
import { useUiPreferences } from "../design/localization/Preferences";
import type { QuickNoteItem } from "./NotesPage";

type BodyBlock =
  { kind: "paragraph"; text: string } | { kind: "list"; items: string[] };

function parseFormattedBody(body: string): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  let paragraphLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({ kind: "paragraph", text: paragraphLines.join("\n") });
    paragraphLines = [];
  };
  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({ kind: "list", items: listItems });
    listItems = [];
  };

  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trimStart();
    if (trimmed.length === 0) {
      flushParagraph();
      flushList();
      continue;
    }
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      flushParagraph();
      listItems.push(trimmed.slice(2));
      continue;
    }
    flushList();
    paragraphLines.push(rawLine);
  }
  flushParagraph();
  flushList();
  return blocks;
}

/** The AI-formatted title and body of a Voice note, with a switch back to the raw words. */
export function FormattedNote({
  note,
  showOriginal,
  onToggle,
}: {
  note: Pick<QuickNoteItem, "id" | "title" | "formatted_body">;
  showOriginal: boolean;
  onToggle: () => void;
}) {
  const { t } = useUiPreferences();
  if (!note.formatted_body) return null;
  const blocks = parseFormattedBody(note.formatted_body);
  return (
    <section
      className="note-card note-formatted"
      data-testid="note-formatted"
      aria-label={t("notes.formatted_note")}
    >
      {note.title && (
        <h3 className="note-formatted-title" dir="auto">
          {note.title}
        </h3>
      )}
      <div className="note-formatted-body" dir="auto">
        {blocks.map((block, index) =>
          block.kind === "list" ? (
            <ul key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{item}</li>
              ))}
            </ul>
          ) : (
            <p key={index}>{block.text}</p>
          ),
        )}
      </div>
      <button
        type="button"
        className="note-formatted-toggle"
        data-testid="note-show-original"
        aria-pressed={showOriginal}
        onClick={onToggle}
      >
        {showOriginal ? t("notes.hide_original") : t("notes.show_original")}
      </button>
    </section>
  );
}
