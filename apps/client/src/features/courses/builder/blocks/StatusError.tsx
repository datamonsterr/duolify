import { useEffect, useState } from "react";
import { AppLink } from "../../../../lib/navigation";
import { ActionButton, copyFor, Icon, type Props } from "./shared";
export function StatusError(props: Props<"status.error">) {
  const p = props.block.payload;
  const c = copyFor(props);
  const [remaining, setRemaining] = useState(p.retry_after_seconds ?? 0);
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => setRemaining(remaining - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);
  const retry = props.block.actions.find(
    (action) => action.action_id === p.retry_action_id,
  );
  return (
    <div className="bb-card bb-error" role="alert">
      <h4>
        <Icon name="warning" />
        {c[p.reason_code]}
      </h4>
      {p.safe_checkpoint_ids.length > 0 && (
        <p>
          {p.safe_checkpoint_ids.length} {c.checkpointsSaved}
        </p>
      )}
      {remaining > 0 && (
        <p>
          {c.retryAfter} {remaining} {c.seconds}.
        </p>
      )}
      <div className="bb-options">
        {retry && (
          <ActionButton
            {...props}
            kind={retry.kind}
            actionId={retry.action_id}
            disabled={props.disabled || remaining > 0}
          >
            <Icon name="retry" small />
            {c.retry}
          </ActionButton>
        )}
        {p.reason_code === "insufficient_credits" && (
          <AppLink href="/credits" className="bb-button bb-secondary">
            {c.addCredits}
          </AppLink>
        )}
        <ActionButton {...props} kind="change_details" secondary>
          {c.change_details}
        </ActionButton>
      </div>
    </div>
  );
}
