import { useEffect } from "react";
import type { WalletResponse, ActivityItem } from "./types";
import { PlanSummary } from "./PlanSummary";
import { trackScreen } from "../../lib/analytics";
import { Button } from "../design/Button";
import { activityAmount, activityLabel } from "./activityLabels";
import { dailyReset } from "./reset";
import { useUiPreferences } from "../design/localization/Preferences";
import "./wallet.css";

export type WalletViewProps = {
  wallet: WalletResponse;
  onViewOptions?: () => void;
  onLoadMore?: () => void;
  onWait?: () => void;
  hasMore?: boolean;
  actionsInHeader?: boolean;
  trackView?: boolean;
};

export function offersDailyReset(wallet: WalletResponse) {
  const suppressUpsell =
    wallet.plan?.active &&
    !wallet.unverified &&
    wallet.plan.benefits.includes("No upsell banners");
  return (
    wallet.daily_free.available === 0 &&
    wallet.daily_free.granted > 0 &&
    !suppressUpsell
  );
}

export function WalletView({
  wallet,
  onViewOptions,
  onLoadMore,
  onWait,
  hasMore,
  actionsInHeader,
  trackView = true,
}: WalletViewProps) {
  const { number, t } = useUiPreferences();
  const fmt = { number, t };
  useEffect(() => {
    if (trackView) {
      trackScreen("credits");
    }
  }, [trackView]);

  const dailyFree = wallet.daily_free;
  const isExhausted = dailyFree.available === 0 && dailyFree.granted > 0;
  const showRecovery = offersDailyReset(wallet);
  const meterPercent =
    dailyFree.granted > 0
      ? Math.max(
          0,
          Math.min(100, (dailyFree.available / dailyFree.granted) * 100),
        )
      : 0;

  const reset = dailyReset(dailyFree);
  const resetTime = reset.time;
  const timezoneCity = reset.city;

  return (
    <div className="wallet-container">
      {wallet.source_debt != null && wallet.source_debt > 0 && (
        <div role="alert" className="wallet-banner wallet-banner-danger">
          <div>
            <b className="wallet-banner-title">
              Paid AI features paused pending resolution ·{" "}
              {t("credits.count", { count: wallet.source_debt })} source debt
            </b>
            <p>
              A payment reversal exceeded unspent credits on the original
              purchase. Paid AI features are paused pending resolution. Your
              daily free credits remain available for practice.
            </p>
          </div>
        </div>
      )}

      {wallet.unverified && (
        <div role="alert" className="wallet-banner wallet-banner-warn">
          <div>
            <b className="wallet-banner-title">Balance not verified</b>
            <p>
              Offline · last checked {wallet.last_verified_at || "recently"}.
              Purchases and AI actions need a connection.
            </p>
          </div>
        </div>
      )}

      {!actionsInHeader && (
        <div className="wallet-head">
          <Button
            className="wallet-get-credits"
            variant="secondary"
            onClick={onViewOptions}
          >
            {t("wallet.get_credits")}
          </Button>
        </div>
      )}
      <PlanSummary wallet={wallet} />

      <div className="wallet-columns">
        {/* One large figure: the available balance. */}
        <section className="wallet-card wallet-card-available">
          <span className="wallet-card-label">Available</span>
          <b className="wallet-card-value wallet-figure">
            {number(wallet.available)}
          </b>
          <span className="wallet-card-subtext">
            Daily first, then purchased
          </span>
        </section>

        {/* Daily meter in the credit-icon fill with the local reset time. */}
        <section className="wallet-card">
          <div className="wallet-daily-head">
            <span className="wallet-card-label">
              {t("wallet.daily_label", { count: dailyFree.granted })}
            </span>
            {dailyFree.granted > 0 && (
              <span className="wallet-card-subtext">
                {dailyFree.available} / {dailyFree.granted}
              </span>
            )}
          </div>
          {dailyFree.granted > 0 ? (
            <div
              role="meter"
              aria-label="Daily free credits"
              aria-valuenow={dailyFree.available}
              aria-valuemin={0}
              aria-valuemax={dailyFree.granted}
              className="wallet-meter-container"
            >
              <div
                className="wallet-meter-fill"
                style={{ width: `${meterPercent}%` }}
              />
            </div>
          ) : (
            <span className="wallet-card-subtext">
              No daily free credits today
            </span>
          )}
          <span className="wallet-card-subtext">
            {isExhausted ? "Used for today" : reset.line}
          </span>
        </section>

        {/* Purchased and subscription balances do not prove active entitlements. */}
        <dl className="wallet-rows">
          <div className="wallet-row">
            <dt>Purchased</dt>
            <dd>{number(wallet.purchased)}</dd>
            <dd className="wallet-row-note">Never expires</dd>
          </div>
          <div className="wallet-row">
            <dt>Held for lessons</dt>
            <dd>{number(wallet.reserved)}</dd>
            <dd className="wallet-row-note">
              {wallet.reserved > 0
                ? wallet.reserved_note ||
                  t("wallet.reserved_note", { count: wallet.reserved })
                : "Nothing held"}
            </dd>
          </div>
          <div className="wallet-row">
            <dt>Subscription</dt>
            <dd>
              {wallet.subscription > 0 ? number(wallet.subscription) : "None"}
            </dd>
            <dd className="wallet-row-note">Issued credits never expire</dd>
          </div>
          {wallet.check_in != null && (
            <div className="wallet-row">
              <dt>{t("wallet.check_in")}</dt>
              <dd>{number(wallet.check_in)}</dd>
            </div>
          )}
        </dl>
      </div>

      {/* Helper Guidance Text */}
      <p className="wallet-reset-info">
        Daily free credits reset at {resetTime} {timezoneCity}, fund notes and
        tutor chat only (about 3 notes and 5–8 messages), are spent first and
        don't carry over.
      </p>

      {/* Channel-Correct Refund Guidance */}
      <div className="wallet-channel-guidance">
        {wallet.refund_channel === "apple" ? (
          <p>
            Apple App Store purchases must be refunded through Apple:
            reportaproblem.apple.com
          </p>
        ) : wallet.refund_channel === "google" ? (
          <p>
            Google Play purchases must be refunded through Google Play purchase
            history.
          </p>
        ) : (
          <p>
            Refund policy · Contact support@duolify.com to request a refund for
            unused credits.
          </p>
        )}
      </div>

      {/* Exhausted Recovery Banner */}
      {showRecovery && (
        <div className="wallet-banner wallet-banner-info">
          <div>
            <b className="wallet-banner-title">
              Your notes and lessons stay available
            </b>
            <p>
              New quick notes save without AI; you can enrich them after the
              reset.
            </p>
          </div>
        </div>
      )}

      {/* Offline Reset Awaiting Sync Banner */}
      {wallet.unverified && (
        <div className="wallet-banner wallet-banner-info">
          <div>
            <b className="wallet-banner-title">Reset awaiting sync</b>
            <p>
              Your new daily credits appear after we reconnect and confirm the
              day.
            </p>
          </div>
        </div>
      )}

      {/* Recovery Buttons */}
      {!actionsInHeader && showRecovery && (
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={onWait}>
            {t("wallet.wait_for_reset")}
          </Button>
        </div>
      )}

      {/* Recent Activity Card */}
      <div className="wallet-activity-card">
        <h3 id="wallet-activity-title" className="wallet-activity-title">
          Recent activity
        </h3>

        {wallet.recent_activity.length === 0 ? (
          <div className="wallet-activity-empty">
            <p style={{ margin: "0 0 4px", fontWeight: "700" }}>
              No wallet activity yet.
            </p>
            <p
              style={{
                margin: "0 0 16px",
                color: "var(--muted)",
                fontSize: "var(--font-size-caption)",
              }}
            >
              Balances and reservations appear here when your wallet is
              connected.
            </p>
            <Button variant="secondary" onClick={onViewOptions}>
              See packs and plans
            </Button>
          </div>
        ) : (
          <>
            <table
              className="wallet-activity"
              aria-labelledby="wallet-activity-title"
            >
              <thead>
                <tr className="wallet-activity-header">
                  <th scope="col">Date</th>
                  <th scope="col">Activity</th>
                  <th scope="col">From</th>
                  <th scope="col" className="wallet-activity-amount-head">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {wallet.recent_activity.map((item: ActivityItem) => {
                  const amountClass =
                    item.kind === "reserve"
                      ? "wallet-amount-held"
                      : item.amount > 0
                        ? "wallet-amount-positive"
                        : "wallet-amount-negative";
                  const { activity, detail, source } = activityLabel(item, fmt);
                  return (
                    <tr
                      key={item.id}
                      className="wallet-activity-row"
                      data-testid="wallet-activity-row"
                    >
                      <td>{item.date}</td>
                      <td>
                        <span>{activity}</span>
                        {detail && (
                          <span
                            className="wallet-activity-meta"
                            style={{ display: "block" }}
                          >
                            {detail}
                          </span>
                        )}
                      </td>
                      <td className="wallet-activity-meta">{source}</td>
                      <td className={amountClass}>
                        <bdi dir="ltr">{activityAmount(item, fmt)}</bdi>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}

        {(hasMore || wallet.unverified) && (
          <div style={{ padding: "12px 0", textAlign: "center" }}>
            <Button
              variant="quiet"
              style={{
                color: "var(--info)",
                fontWeight: 800,
                fontSize: "var(--font-size-caption)",
              }}
              onClick={onLoadMore}
            >
              Load more activity
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
