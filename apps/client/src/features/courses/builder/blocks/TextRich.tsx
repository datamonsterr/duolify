import { Fragment, type ReactNode } from "react";
import type { Props } from "./shared";
// The protocol rejects raw HTML/links before this renderer. Text always stays React text.
function inline(text: string): ReactNode {
  return text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
    .map((part, index) =>
      part.startsWith("`") ? (
        <code key={index}>{part.slice(1, -1)}</code>
      ) : part.startsWith("**") ? (
        <strong key={index}>{part.slice(2, -2)}</strong>
      ) : (
        <Fragment key={index}>{part}</Fragment>
      ),
    );
}
export function TextRich({ block }: Props<"text.rich">) {
  const lines = block.payload.markdown.split("\n");
  const nodes: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:[-+*]|\d+[.)])\s/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: ReactNode[] = [];
      const pattern = ordered ? /^\s*\d+[.)]\s/ : /^\s*[-+*]\s/;
      while (i < lines.length && pattern.test(lines[i])) {
        items.push(<li key={i}>{inline(lines[i].replace(pattern, ""))}</li>);
        i++;
      }
      i--;
      nodes.push(ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>);
    } else if (/^#{1,6}\s/.test(line))
      nodes.push(<h5 key={i}>{inline(line.replace(/^#{1,6}\s/, ""))}</h5>);
    else if (line.trim()) nodes.push(<p key={i}>{inline(line)}</p>);
  }
  return (
    <div className="bb-rich" dir="auto">
      {nodes}
    </div>
  );
}
