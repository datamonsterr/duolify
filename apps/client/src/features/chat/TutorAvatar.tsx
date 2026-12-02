import { lazy, Suspense } from "react";
import {
  MascotAvatar,
  useMascotAppearance,
  type MascotProps,
} from "../../components/mascot";
import type { CharacterSpecV2 } from "../characters/types-v2";

// The v2 rig is a lazy chunk: it loads only for a custom tutor's header avatar.
const CastHeaderAvatar = lazy(() => import("../characters/HeaderAvatar"));

/** Renders the pinned v2 character avatar when available, or falls back to the app mascot. */
export function TutorAvatar({
  document,
  fallbackToMascot = true,
  size = 32,
  ...mascotProps
}: {
  document?: CharacterSpecV2;
  fallbackToMascot?: boolean;
  size?: number;
} & Omit<MascotProps, "size" | "appearance">) {
  const appearance = useMascotAppearance();
  if (document) {
    return (
      <Suspense fallback={null}>
        <CastHeaderAvatar document={document} />
      </Suspense>
    );
  }
  if (!fallbackToMascot) return null;
  return <MascotAvatar size={size} appearance={appearance} {...mascotProps} />;
}
