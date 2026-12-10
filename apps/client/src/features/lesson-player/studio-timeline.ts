// Serialized into the opaque slide sandbox with the existing playback bridge.
export function studioTimeline(
  targets: string[],
  slideIndex: number,
  duration: number,
  send: (message: object) => void,
) {
  const widgets: {
    index: number;
    root: HTMLElement;
    passed: boolean;
    shown: boolean;
  }[] = [];
  const dialogues = new Map<
    HTMLElement,
    { index: number; root: HTMLElement }[]
  >();
  for (const [index, target] of targets.entries()) {
    const element = document.getElementById(target);
    if (!element) continue;
    if (
      target.endsWith("-hold") &&
      element.parentElement?.hasAttribute("data-studio-widget")
    ) {
      widgets.push({
        index,
        root: element.parentElement,
        passed: false,
        shown: false,
      });
    } else if (element.parentElement?.hasAttribute("data-studio-dialogue")) {
      const group = dialogues.get(element.parentElement) ?? [];
      group.push({ index, root: element });
      dialogues.set(element.parentElement, group);
    }
  }
  let active: HTMLElement | undefined;
  for (const { root } of widgets) {
    root.addEventListener("studio-widget-finished", (event) => {
      if (active !== root || !(event instanceof CustomEvent)) return;
      active = undefined;
      send({
        type: "widget_interacted",
        widget: root.dataset.studioWidget,
        outcome: event.detail,
        slide_index: slideIndex,
      });
    });
  }
  const at = (times: number[], index: number) =>
    Math.min(duration - 1, times[index]);
  return {
    seek(time: number, times: number[]) {
      active = undefined;
      for (const widget of widgets) {
        widget.root.dispatchEvent(new Event("studio-widget-reset"));
        widget.passed = time > at(times, widget.index);
        widget.shown = false;
      }
    },
    tick(time: number, times: number[]) {
      const next = widgets
        .filter(({ index, passed }) => !passed && time >= at(times, index))
        .sort((a, b) => times[a.index] - times[b.index])[0];
      if (!next) return undefined;
      const cue = at(times, next.index);
      next.passed = true;
      next.shown = true;
      active = next.root;
      active.hidden = false;
      active.querySelector("button")?.focus({ preventScroll: true });
      send({
        type: "hold",
        at_ms: cue,
        widget: active.dataset.studioWidget,
        slide_index: slideIndex,
      });
      return cue;
    },
    draw(time: number, times: number[]) {
      for (const { root, shown } of widgets) {
        if (root.hidden === shown) root.hidden = !shown;
      }
      for (const group of dialogues.values()) {
        let current;
        for (const bubble of group)
          if (time >= times[bubble.index]) current = bubble;
        for (const bubble of group) {
          const hidden = bubble !== current;
          if (bubble.root.hidden !== hidden) bubble.root.hidden = hidden;
        }
      }
    },
    resume() {
      const skipped = widgets.find(({ root }) => root === active);
      if (skipped) skipped.shown = false;
      active = undefined;
    },
    held: () => active !== undefined,
  };
}
