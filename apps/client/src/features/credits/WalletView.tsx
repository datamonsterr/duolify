import { useEffect } from "react";
import type { WalletResponse, ActivityItem } from "./types";
import { PlanSummary } from "./PlanSummary";
import { trackScreen } from "../../lib/analytics";
import { Button } from "../design/Button";
import { activityLabel } from "./activityLabels";
import { useUiPreferences } from "../design/localization/Preferences";
import "./wallet.css";

export type WalletViewProps = {
  wallet: WalletResponse;
  onViewOptions?: () => void;
  onLoadMore?: () => void;
  onWait?: () => void;
  hasMore?: boolean;
  trackView?: boolean;
};

export function WalletView({
  wallet,
  onViewOptions,
  onLoadMore,
  onWait,
  hasMore,
  trackView = true,
}: WalletViewProps) {
  const { number, t } = useUiPreferences();
  useEffect(() => {
    if (trackView) {
      trackScreen("credits");
    }
  }, [trackView]);

  const dailyFree = wallet.daily_free;
  const suppressUpsell =
    wallet.plan?.active &&
    !wallet.unverified &&
    wallet.plan.benefits.includes("No upsell banners");
  const isExhausted = dailyFree.available === 0 && dailyFree.granted > 0;
  const meterPercent =
    dailyFree.granted > 0
      ? Math.max(
          0,
          Math.min(100, (dailyFree.available / dailyFree.granted) * 100),
        )
      : 0;

  const rawCity = dailyFree.timezone.includes("/")
    ? dailyFree.timezone.split("/")[1].replace(/_/g, " ")
    : dailyFree.timezone;
  const timezoneCity = rawCity === "Ho Chi Minh" ? "Ho Chi Minh City" : rawCity;
  const resetTime = Number.isFinite(Date.parse(dailyFree.resets_at))
    ? new Intl.DateTimeFormat(undefined, {
        timeZone: dailyFree.timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(dailyFree.resets_at))
    : "Confirm after reconnect";

  return (
    <div className="wallet-container">
      {wallet.source_debt != null && wallet.source_debt > 0 && (
        <div role="alert" className="wallet-banner wallet-banner-danger">
          <div>
            <b className="wallet-banner-title">
              Paid AI features paused pending resolution ·{" "}
              {number(wallet.source_debt)} credits source debt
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

      <PlanSummary wallet={wallet} />

      {/* One large figure: the available balance. */}
      <section className="wallet-card wallet-card-available">
        <span className="wallet-card-label">Available</span>
        <b className="wallet-card-value wallet-figure">
          {number(wallet.available)}
        </b>
        <span className="wallet-card-subtext">Daily first, then purchased</span>
      </section>

      {/* Daily meter in the credit-icon fill with the local reset time. */}
      <section className="wallet-card">
        <div className="wallet-daily-head">
          <span className="wallet-card-label">
            {dailyFree.granted} daily free credits
          </span>
          <span className="wallet-card-subtext">
            {dailyFree.available} / {dailyFree.granted}
          </span>
        </div>
        <div className="wallet-meter-container">
          <div
            role="meter"
            aria-label="Daily free credits"
            aria-valuenow={dailyFree.available}
            aria-valuemin={0}
            aria-valuemax={dailyFree.granted}
            className="wallet-meter-fill"
            style={{ width: `${meterPercent}%` }}
          />
        </div>
        <span className="wallet-card-subtext">
          {isExhausted
            ? "Used for today"
            : "Resets " + resetTime + " " + timezoneCity}
        </span>
      </section>

      {/* Purchased and subscription balances do not prove active entitlements. */}
      <dl className="wallet-rows">
        <div className="wallet-row">
          <dt>Purchased</dt>
          <dd>{number(wallet.purchased)}</dd>
          <dd className="wallet-row-note">Never expire</dd>
        </div>
        <div className="wallet-row">
          <dt>Held for lessons</dt>
          <dd>{number(wallet.reserved)}</dd>
          <dd className="wallet-row-note">
            {wallet.reserved > 0
              ? wallet.reserved_note ||
                `${wallet.reserved} reserved for a lesson being prepared`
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
            <dt>{t("checkin.source")}</dt>
            <dd>{number(wallet.check_in)}</dd>
          </div>
        )}
      </dl>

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
      {isExhausted && !suppressUpsell && (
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
      {isExhausted && !suppressUpsell && (
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={onWait}>
            Wait for daily reset
          </Button>
        </div>
      )}

      {/* Recent Activity Card */}
      <div className="wallet-activity-card">
        <h3 className="wallet-activity-title">Recent activity</h3>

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
            <Button variant="primary" onClick={onViewOptions}>
              See packs and plans
            </Button>
          </div>
        ) : (
          <>
            <div className="wallet-activity-header">
              <span>Date</span>
              <span>Activity</span>
              <span>From</span>
              <span style={{ textAlign: "right" }}>Amount</span>
            </div>

            {wallet.recent_activity.map((item: ActivityItem) => {
              const amountClass = item.amount_display.includes("held")
                ? "wallet-amount-held"
                : item.amount > 0
                  ? "wallet-amount-positive"
                  : "wallet-amount-negative";

              const { activity, detail, source } = activityLabel(item);
              return (
                <div
                  key={item.id}
                  className="wallet-activity-row"
                  data-testid="wallet-activity-row"
                >
                  <div>
                    <span>{item.date}</span>
                  </div>
                  <div>
                    <span>{activity}</span>
                    {detail && (
                      <span
                        className="wallet-activity-meta"
                        style={{ display: "block" }}
                      >
                        {detail}
                      </span>
                    )}
                  </div>
                  <div className="wallet-activity-meta">
                    <span>{source}</span>
                  </div>
                  <div className={amountClass}>
                    <span>{item.amount_display}</span>
                  </div>
                </div>
              );
            })}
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
