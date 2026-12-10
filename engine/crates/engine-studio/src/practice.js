(() => {
  for (const widget of document.querySelectorAll("[data-studio-widget]")) {
    const kind = widget.dataset.studioWidget;
    const cards = [...widget.querySelectorAll('[data-action="card"]')];
    const left = [...widget.querySelectorAll('[data-action="left"]')];
    const choices = [...widget.querySelectorAll('[data-action="answer"]')];
    const feedback = [...widget.querySelectorAll("[data-feedback]")];
    const status = widget.querySelector("[data-practice-status]");
    const next = widget.querySelector('[data-action="continue"]');
    const revealed = new Set();
    const matched = new Set();
    let selected;
    let finished = false;

    function finish(outcome) {
      if (finished) return;
      finished = true;
      next.setAttribute("aria-disabled", "true");
      widget.dispatchEvent(
        new CustomEvent("studio-widget-finished", { detail: outcome }),
      );
    }

    function announce(text) {
      status.dataset.announcement = "";
      status.textContent = text;
    }

    function select(button) {
      if (selected) selected.setAttribute("aria-pressed", "false");
      selected = button;
      if (selected) selected.setAttribute("aria-pressed", "true");
    }

    function match(button) {
      if (!selected || matched.has(button.dataset.pair)) return;
      if (button.dataset.pair !== selected.dataset.pair) {
        status.textContent = "Try another pair.";
        return;
      }
      matched.add(button.dataset.pair);
      for (const entry of [selected, button]) {
        entry.setAttribute("aria-disabled", "true");
        entry.dataset.matched = "";
      }
      select(undefined);
      status.textContent = "Pair matched.";
      if (matched.size === left.length) finish("matched");
    }

    widget.addEventListener("studio-widget-reset", () => {
      revealed.clear();
      matched.clear();
      select(undefined);
      finished = false;
      status.textContent = "";
      for (const button of widget.querySelectorAll(
        "[aria-disabled], [data-matched], [data-selected]",
      )) {
        button.removeAttribute("aria-disabled");
        button.removeAttribute("data-matched");
        button.removeAttribute("data-selected");
      }
      for (const card of cards) {
        card.setAttribute("aria-expanded", "false");
        card.nextElementSibling.hidden = true;
      }
      for (const reason of feedback) reason.hidden = true;
    });

    widget.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (
        !button ||
        widget.hidden ||
        button.getAttribute("aria-disabled") === "true"
      )
        return;
      switch (button.dataset.action) {
        case "card": {
          const detail = button.nextElementSibling;
          detail.hidden = !detail.hidden;
          button.setAttribute("aria-expanded", String(!detail.hidden));
          if (!detail.hidden) {
            announce(detail.textContent);
            revealed.add(button);
            if (revealed.size === cards.length) finish("revealed");
          }
          break;
        }
        case "left":
          select(selected === button ? undefined : button);
          break;
        case "right":
          match(button);
          break;
        case "answer":
          button.dataset.selected = "";
          for (const choice of choices)
            choice.setAttribute("aria-disabled", "true");
          for (const reason of feedback) reason.hidden = false;
          announce(
            document.getElementById(button.getAttribute("aria-controls"))
              .textContent,
          );
          finish("answered");
          break;
        case "continue":
          if (kind === "predict") {
            feedback[0].hidden = false;
            announce(feedback[0].textContent);
            for (const choice of choices)
              choice.setAttribute("aria-disabled", "true");
          }
          finish(
            revealed.size ? "revealed" : matched.size ? "matched" : "skipped",
          );
          break;
      }
    });
    if (kind === "drag-match") {
      widget.addEventListener("dragstart", (event) => {
        const button = event.target.closest('[data-action="left"]');
        if (!button || button.getAttribute("aria-disabled") === "true") {
          event.preventDefault();
          return;
        }
        select(button);
        event.dataTransfer.setData("text/plain", "");
        event.dataTransfer.effectAllowed = "move";
      });
      widget.addEventListener("dragover", (event) => {
        if (selected && event.target.closest('[data-action="right"]'))
          event.preventDefault();
      });
      widget.addEventListener("drop", (event) => {
        const button = event.target.closest('[data-action="right"]');
        if (!button) return;
        event.preventDefault();
        match(button);
      });
    }
  }
})();
