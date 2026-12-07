// One daily-reset format for Wallet and Shop: "Resets 00:00 Saigon".
export function dailyReset(daily: { resets_at: string; timezone: string }) {
  const rawCity = daily.timezone.includes("/")
    ? daily.timezone.split("/")[1].replace(/_/g, " ")
    : daily.timezone;
  const city = rawCity === "Ho Chi Minh" ? "Ho Chi Minh City" : rawCity;
  const known = Number.isFinite(Date.parse(daily.resets_at));
  const time = known
    ? new Intl.DateTimeFormat(undefined, {
        timeZone: daily.timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(daily.resets_at))
    : "Confirm after reconnect";
  return {
    time,
    city,
    line: known
      ? `Resets ${time} ${city}`
      : "Reset time confirms after reconnect",
  };
}
