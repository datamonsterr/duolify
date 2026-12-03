import { useEffect, useState } from "react";
import { ActionButton, copyFor, Icon, type Props } from "./shared";
export function ConfirmCredits(props: Props<"confirm.credits">) {
  const p = props.block.payload;
  const c = copyFor(props);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="bb-card bb-approval">
      <h4>
        <Icon name="flag" />
        {c.approval}
      </h4>
      <p dir="auto">
        {c.approvalBody} {c.upTo} {p.max_credits} {c.credits}.
      </p>
      <div>
        <ActionButton
          {...props}
          kind="approve_version"
          disabled={props.disabled || Date.parse(p.expires_at) <= now}
        >
          {c.approve}
        </ActionButton>
      </div>
    </div>
  );
}
