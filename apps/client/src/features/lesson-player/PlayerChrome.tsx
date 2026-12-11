import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import { ProgressFill } from "../design/ProgressFill";
import "./player-shell.css";

/**
 * Focused-shell header shared by the lesson player and the lesson test: Exit, lesson context
 * (course title above the heading) and progress. Copy comes in through props so each screen
 * keeps its own catalogue ids.
 */
export function PlayerHeader({
  exitTo,
  onExit,
  exitLabel,
  exitAriaLabel,
  course,
  title,
  progressLabel,
  value,
  max,
  countText,
  companion,
}: {
  exitTo: string;
  onExit?: () => void;
  exitLabel: string;
  exitAriaLabel: string;
  course?: string;
  title: string;
  progressLabel: string;
  value: number;
  max: number;
  countText: string;
  companion?: ReactNode;
}) {
  return (
    <header className="player-top">
      <Link
        className="duo-button quiet player-exit"
        to={exitTo}
        onClick={onExit}
        aria-label={exitAriaLabel}
      >
        <Icon name="close" />
        <span>{exitLabel}</span>
      </Link>
      <div className="player-crumb">
        {course && <span className="player-crumb-course">{course}</span>}
        <h1>{title}</h1>
      </div>
      <div className="player-progress">
        <div
          className="progress"
          role="progressbar"
          aria-label={progressLabel}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={value}
        >
          <ProgressFill value={value} max={max} />
        </div>
        <p className="player-count">{countText}</p>
      </div>
      {companion}
    </header>
  );
}

/**
 * Pinned action bar: the only primary action of the screen, right-aligned on desktop
 * (`.player-next`) and full width on phones.
 */
export function PlayerFooter({ children }: { children: ReactNode }) {
  return (
    <footer className="player-footer">
      <div className="player-footer__controls">{children}</div>
    </footer>
  );
}
