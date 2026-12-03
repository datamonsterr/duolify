import { parseBuilderTurn, type BuilderBlock } from "../protocol";
import { Feedback } from "../../../design/chat/Feedback";
import { copyFor, type BlockOptions } from "./shared";
import { TextRich } from "./TextRich";
import { AskSingle } from "./AskSingle";
import { AskMulti } from "./AskMulti";
import { AskScale } from "./AskScale";
import { AskCharacter } from "./AskCharacter";
import { AskReceipt } from "./AskReceipt";
import { Plan } from "./Plan";
import { ProgressLive } from "./ProgressLive";
import { ConfirmCredits } from "./ConfirmCredits";
import { PreviewLesson } from "./PreviewLesson";
import { PreviewDiff } from "./PreviewDiff";
import { StatusError } from "./StatusError";
import { Checkpoint } from "./Checkpoint";
import "./blocks.css";
export type { BlockOptions, ActionValue } from "./shared";
function Dispatch({ block, ...props }: BlockOptions & { block: BuilderBlock }) {
  switch (block.type) {
    case "text.rich":
      return <TextRich {...props} block={block} />;
    case "ask.single":
      return <AskSingle {...props} block={block} />;
    case "ask.multi":
      return <AskMulti {...props} block={block} />;
    case "ask.scale":
      return <AskScale {...props} block={block} />;
    case "ask.character":
      return <AskCharacter {...props} block={block} />;
    case "ask.receipt":
      return <AskReceipt {...props} block={block} />;
    case "plan":
      return <Plan {...props} block={block} />;
    case "progress.live":
      return <ProgressLive {...props} block={block} />;
    case "confirm.credits":
      return <ConfirmCredits {...props} block={block} />;
    case "preview.lesson":
      return <PreviewLesson {...props} block={block} />;
    case "preview.diff":
      return <PreviewDiff {...props} block={block} />;
    case "status.error":
      return <StatusError {...props} block={block} />;
    case "checkpoint":
      return <Checkpoint {...props} block={block} />;
  }
}
/** Validate the complete envelope so unknown blocks, unsafe text, and stale actions fail closed. */
export function BlockRenderer({
  turn,
  ...props
}: BlockOptions & { turn: unknown }) {
  const result = parseBuilderTurn(turn);
  const c = copyFor(props);
  if (result.status !== "supported")
    return (
      <Feedback tone="warning" title={c.unsupported}>
        {c.recovery}
      </Feedback>
    );
  return (
    <div className="builder-blocks">
      {result.turn.blocks.map((block) => (
        <div
          key={`${result.turn.session_id}:${block.block_id}:${result.turn.session_revision}`}
          data-block-type={block.type}
        >
          <Dispatch {...props} block={block} />
        </div>
      ))}
    </div>
  );
}
