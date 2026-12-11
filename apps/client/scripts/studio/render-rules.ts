export type LayoutIssue = {
  elementId: string;
  region: string;
  code:
    | "render.overflow"
    | "render.clipped"
    | "render.overlap"
    | "render.contrast"
    | "render.text_too_small"
    | "render.blank_slide"
    | "render.empty_region";
  relatedElementId?: string;
};

type Box = Pick<DOMRect, "top" | "left" | "right" | "bottom">;
type Color = [number, number, number, number];
type TextSample = Pick<LayoutIssue, "elementId" | "region"> & {
  boxes: Box[];
  color: Color;
};

export function measureSlide() {
  // Playwright serializes this function into the sandbox frame.
  const regions = "[data-duo-region], [data-region]";
  const required = "[data-duo-required]:not([data-duo-required=false])";
  const semantic =
    "[data-duo-text], h1, h2, h3, h4, h5, h6, p, figcaption, th, td, text";
  const ignored =
    "style, script, noscript, title, desc, .accessible-table, svg defs, svg clipPath, svg mask, #__transition";
  const atomic = ".katex-html, .duo-timeline-count";
  const graphics = "img[src], video, canvas";
  const svgDrawing = "path,rect,circle,ellipse,line,polygon,polyline,image,use";
  const epsilon = 0.5;
  const stage = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
  const issues: LayoutIssue[] = [];
  const runs: {
    sample: TextSample;
    element: Element;
    checkContrast: boolean;
  }[] = [];
  const characters: { element: Element; bounds: Box; id: string }[] = [];
  const filled = new Set<string>();
  let stageFilled = false;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const opacity = new Map<Element, number>();
  const displayed = new Map<Element, boolean>();
  const colorCache = new Map<string, Color>();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true })!;

  function style(element: Element) {
    let css = styles.get(element);
    if (!css) {
      css = getComputedStyle(element);
      styles.set(element, css);
    }
    return css;
  }

  function effectiveOpacity(element: Element | null): number {
    if (!element) return 1;
    const cached = opacity.get(element);
    if (cached) return cached;
    const value =
      effectiveOpacity(element.parentElement) * Number(style(element).opacity);
    opacity.set(element, value);
    return value;
  }

  function hasLayout(element: Element | null): boolean {
    if (!element) return true;
    const cached = displayed.get(element);
    if (cached !== undefined) return cached;
    const css = style(element);
    const value =
      css.display !== "none" &&
      css.contentVisibility !== "hidden" &&
      hasLayout(element.parentElement);
    displayed.set(element, value);
    return value;
  }

  function opacityInterpolating(element: Element) {
    return element.getAnimations().some(({ effect }) => {
      if (!(effect instanceof KeyframeEffect)) return false;
      const progress = effect.getComputedTiming().progress;
      if (progress == null) return false;
      const keys = effect.getKeyframes().filter((frame) => "opacity" in frame);
      return keys.some((frame, index) => {
        const next = keys[index + 1];
        return (
          next &&
          progress > frame.computedOffset &&
          progress < next.computedOffset &&
          !/^steps\(1,\s*end\)$/.test(frame.easing) &&
          frame.opacity !== next.opacity
        );
      });
    });
  }

  function box(rect: Box): Box {
    return {
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
    };
  }

  function intersects(rect: Box) {
    return rect.right - rect.left > epsilon && rect.bottom - rect.top > epsilon;
  }

  function intersect(a: Box, b: Box) {
    return {
      top: Math.max(a.top, b.top),
      left: Math.max(a.left, b.left),
      right: Math.min(a.right, b.right),
      bottom: Math.min(a.bottom, b.bottom),
    };
  }

  function outside(inner: Box, outer: Box) {
    return (
      inner.left < outer.left - epsilon ||
      inner.right > outer.right + epsilon ||
      inner.top < outer.top - epsilon ||
      inner.bottom > outer.bottom + epsilon
    );
  }

  function regionName(region: Element) {
    return (
      region.getAttribute("data-duo-region") ??
      region.getAttribute("data-region") ??
      ""
    );
  }

  function markFilled(element: Element) {
    stageFilled = true;
    for (
      let ancestor: Element | null = element;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      if (ancestor.matches(regions)) filled.add(regionName(ancestor));
    }
  }

  function insetClip(value: string, bounds: Box, element: Element) {
    const parts = /^inset\(([^)]*)\)$/
      .exec(value)?.[1]
      .split(" round ")[0]
      .split(/\s+/);
    if (!parts?.every((part) => /^-?[\d.]+(%|px)$/.test(part))) return bounds;
    const [top, right = top, bottom = top, left = right] = parts;
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const css = style(element);
    const length = (part: string, size: number, unscaled: string) =>
      part.endsWith("%")
        ? (parseFloat(part) * size) / 100
        : parseFloat(part) * (size / (parseFloat(unscaled) || size));
    return {
      top: bounds.top + length(top, height, css.height),
      right: bounds.right - length(right, width, css.width),
      bottom: bounds.bottom - length(bottom, height, css.height),
      left: bounds.left + length(left, width, css.width),
    };
  }

  function ancestorClip(element: Element, includeTypewriter = true) {
    let clip = stage;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const { overflowX, overflowY, contain, clipPath, maskImage } =
        style(node);
      const paintContainment = /\b(paint|strict|content)\b/.test(contain);
      if (maskImage.startsWith("linear-gradient(")) {
        const stops = maskImage.match(/rgba?\([^)]+\)/g);
        if (stops?.length && stops.every((stop) => /,\s*0\)$/.test(stop)))
          return { left: 0, top: 0, right: 0, bottom: 0 };
      }
      const bounds = node.getBoundingClientRect();
      if (
        clipPath.startsWith("inset(") &&
        (includeTypewriter ||
          !node
            .getAnimations()
            .some(
              ({ effect }) =>
                effect instanceof KeyframeEffect &&
                effect.getKeyframes().some((key) => "clipPath" in key),
            ))
      )
        clip = intersect(clip, insetClip(clipPath, bounds, node));
      if (
        !paintContainment &&
        overflowX === "visible" &&
        overflowY === "visible"
      )
        continue;
      // Inline elements do not establish overflow clips.
      if (node instanceof HTMLElement && style(node).display === "inline")
        continue;
      clip = intersect(clip, {
        left:
          overflowX === "visible" && !paintContainment
            ? -Infinity
            : bounds.left,
        right:
          overflowX === "visible" && !paintContainment
            ? Infinity
            : bounds.right,
        top:
          overflowY === "visible" && !paintContainment ? -Infinity : bounds.top,
        bottom:
          overflowY === "visible" && !paintContainment
            ? Infinity
            : bounds.bottom,
      });
    }
    return clip;
  }

  function color(source: string): Color {
    let rgba = colorCache.get(source);
    if (!rgba) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = "transparent";
      paint.fillStyle = source;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      rgba = [r, g, b, a / 255];
      colorCache.set(source, rgba);
    }
    return rgba;
  }

  function svgPaint(css: CSSStyleDeclaration) {
    const fill =
      css.fill !== "none" &&
      Number(css.fillOpacity) > 0 &&
      (css.fill.startsWith("url(") || color(css.fill)[3] > 0);
    const stroke =
      css.stroke !== "none" &&
      parseFloat(css.strokeWidth) > 0 &&
      Number(css.strokeOpacity) > 0 &&
      (css.stroke.startsWith("url(") || color(css.stroke)[3] > 0);
    return { fill, stroke };
  }

  function textColor(element: Element): { visible: boolean; solid?: Color } {
    const css = style(element);
    if (element.closest("svg text")) {
      const { fill, stroke } = svgPaint(css);
      const source = fill ? css.fill : css.stroke;
      const [r, g, b, a] = color(source);
      return {
        visible: fill || stroke,
        solid: source.startsWith("url(")
          ? undefined
          : [r, g, b, a * Number(fill ? css.fillOpacity : css.strokeOpacity)],
      };
    }
    const solid = color(
      css.getPropertyValue("-webkit-text-fill-color") || css.color,
    );
    return { visible: solid[3] > 0, solid };
  }

  function textScale(element: Element) {
    if (element instanceof SVGGraphicsElement) {
      const matrix = element.getScreenCTM();
      return matrix ? Math.hypot(matrix.c, matrix.d) : 1;
    }
    let matrix = new DOMMatrix();
    for (let node: Element | null = element; node; node = node.parentElement) {
      const css = style(node);
      const [x, y = x] = css.scale.split(" ").map(Number);
      const zoom = Number(css.zoom) || 1;
      const rotation = /^(?:z )?(-?[\d.]+)deg$/.exec(css.rotate);
      const transform =
        css.transform === "none"
          ? new DOMMatrix()
          : new DOMMatrix(css.transform);
      matrix = new DOMMatrix()
        .rotate(rotation ? Number(rotation[1]) : 0)
        .scale((x || 1) * zoom, (y || 1) * zoom)
        .multiply(transform)
        .multiply(matrix);
    }
    return Math.hypot(matrix.m21, matrix.m22, matrix.m23);
  }

  function graphicBox(element: Element) {
    if (element instanceof SVGGraphicsElement) {
      const bounds = element.getBBox();
      const stroke = svgPaint(style(element)).stroke
        ? parseFloat(style(element).strokeWidth) / 2
        : 0;
      const matrix = element.getScreenCTM();
      if (!matrix) return box(element.getBoundingClientRect());
      const corners = [
        bounds.x - stroke,
        bounds.x + bounds.width + stroke,
      ].flatMap((x) =>
        [bounds.y - stroke, bounds.y + bounds.height + stroke].map((y) => ({
          x: matrix.a * x + matrix.c * y + matrix.e,
          y: matrix.b * x + matrix.d * y + matrix.f,
        })),
      );
      return {
        left: Math.min(...corners.map(({ x }) => x)),
        right: Math.max(...corners.map(({ x }) => x)),
        top: Math.min(...corners.map(({ y }) => y)),
        bottom: Math.max(...corners.map(({ y }) => y)),
      };
    }
    return box(element.getBoundingClientRect());
  }

  // Give literal generated text DOM ranges with the pseudo-element's layout.
  const generated: HTMLElement[] = [];
  const replacedPseudos: {
    element: HTMLElement;
    marker: string;
    previous: string | null;
  }[] = [];
  for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
    if (
      !(element instanceof HTMLElement) ||
      element.closest(ignored + ", " + atomic) ||
      element.matches("img, video, canvas, input")
    )
      continue;
    for (const pseudo of ["::before", "::after"]) {
      const css = getComputedStyle(element, pseudo);
      const literal = /^"((?:[^"\\]|\\.)*)"(?:\s*\/.*)?$/.exec(css.content);
      if (!literal) continue;
      const span = document.createElement("span");
      span.textContent = literal[1].replace(/\\(["\\])/g, "$1");
      for (const property of css)
        span.style.setProperty(
          property,
          css.getPropertyValue(property),
          "important",
        );
      if (pseudo === "::before") element.prepend(span);
      else element.append(span);
      generated.push(span);
      const marker = `data-studio-generated-${pseudo.slice(2)}`;
      replacedPseudos.push({
        element,
        marker,
        previous: element.getAttribute(marker),
      });
      element.setAttribute(marker, "");
    }
  }
  const suppressPseudo = document.createElement("style");
  if (generated.length) {
    suppressPseudo.textContent =
      "[data-studio-generated-before]::before,[data-studio-generated-after]::after{content:none!important}";
    document.head.append(suppressPseudo);
  }

  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node instanceof Element ? node : node.parentElement;
    if (
      !element ||
      element.closest(ignored) ||
      style(element).visibility !== "visible" ||
      !hasLayout(element)
    )
      continue;
    const region = element.closest(regions);
    const alpha = effectiveOpacity(element);
    if (alpha <= 0) continue;

    let rects: Box[];
    let fontSize = parseFloat(style(element).fontSize) * textScale(element);
    const foreground = textColor(element);
    if (node instanceof Text) {
      const text = node.data.trim();
      if (
        !foreground.visible ||
        !text ||
        element.closest(".katex, .duo-timeline-count")
      )
        continue;
      const start = node.data.length - node.data.trimStart().length;
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const css = style(element);
      paint.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
      paint.letterSpacing =
        css.letterSpacing === "normal" ? "0px" : css.letterSpacing;
      const ink =
        css.textTransform === "uppercase"
          ? text.toLocaleUpperCase()
          : css.textTransform === "lowercase"
            ? text.toLocaleLowerCase()
            : css.textTransform === "capitalize"
              ? text.replace(
                  /\p{L}+/gu,
                  (word) => word[0].toLocaleUpperCase() + word.slice(1),
                )
              : text;
      const metrics = paint.measureText(ink);
      const fontHeight =
        metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
      // DOM ranges measure the font's entire ascent and descent. Use ink
      // bounds so unused leading does not clip titles or collide with labels.
      const fragments = range.getClientRects();
      rects = Array.from(fragments, (rect) => {
        if (!fontHeight) return box(rect);
        const scale = rect.height / fontHeight;
        const baseline = rect.top + metrics.fontBoundingBoxAscent * scale;
        const horizontal =
          fragments.length === 1 &&
          css.direction === "ltr" &&
          css.writingMode === "horizontal-tb" &&
          metrics.width > 0;
        const advanceScale = rect.width / metrics.width;
        return {
          left: horizontal
            ? Math.max(
                rect.left,
                rect.left - metrics.actualBoundingBoxLeft * advanceScale,
              )
            : rect.left,
          right: horizontal
            ? Math.min(
                rect.right,
                rect.left + metrics.actualBoundingBoxRight * advanceScale,
              )
            : rect.right,
          top: baseline - metrics.actualBoundingBoxAscent * scale,
          bottom: baseline + metrics.actualBoundingBoxDescent * scale,
        };
      });
    } else if (element.matches(atomic)) {
      // Inspect the whole visible formula and counters, skipping their glyphs
      // and accessible copies as independent text boxes.
      rects = [box(element.getBoundingClientRect())];
      // Math layout shrinks scripts intentionally. Measure its principal type.
      const math = element.querySelector(".mord")?.closest(".base") ?? element;
      fontSize = parseFloat(style(math).fontSize) * textScale(math);
    } else {
      const drawing =
        element instanceof SVGGraphicsElement && element.matches(svgDrawing);
      const { fill, stroke } = drawing
        ? svgPaint(style(element))
        : { fill: false, stroke: false };
      const painted = stroke || (fill && element.localName !== "line");
      const loaded =
        element instanceof HTMLImageElement
          ? element.complete && element.naturalWidth > 0
          : element instanceof HTMLVideoElement
            ? element.readyState >= 2
            : element instanceof HTMLCanvasElement &&
              element.width > 0 &&
              element.height > 0;
      if (!(painted || (element.matches(graphics) && loaded))) continue;
      const bounds = intersect(ancestorClip(element), graphicBox(element));
      if (!intersects(bounds)) continue;
      markFilled(element);
      const character = element.closest(".character, .cast-avatar");
      if (character)
        characters.push({
          element: character,
          bounds,
          id:
            character.id ||
            character.getAttribute("data-speaker-key") ||
            "character",
        });
      continue;
    }

    rects = rects.filter(intersects);
    if (!rects.length) continue;
    let identified = element.closest("[id]");
    while (
      identified?.id.startsWith("__") &&
      !identified.hasAttribute("data-duo-text")
    ) {
      identified = identified.parentElement?.closest("[id]") ?? null;
    }
    const entry = {
      elementId:
        identified && (!region || region.contains(identified))
          ? identified.id
          : region
            ? regionName(region)
            : (element.closest(semantic)?.localName ?? element.localName),
      region: region ? regionName(region) : "stage",
    };
    const clip = ancestorClip(element, false);
    const shown = rects
      .map((rect) => intersect(rect, ancestorClip(element)))
      .filter(intersects);
    // Expected typewriter clips hide future characters. Measure their layout
    // once the text is visible, without counting the animation itself as clipping.
    if (
      !shown.length &&
      intersects(clip) &&
      !rects.some((rect) => outside(rect, clip))
    )
      continue;
    if (
      rects.some(
        (rect) =>
          (region && outside(rect, region.getBoundingClientRect())) ||
          outside(rect, clip),
      )
    ) {
      issues.push({ ...entry, code: "render.clipped" });
    }
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (
        node instanceof HTMLElement &&
        (node.clientWidth || node.clientHeight) &&
        (node.scrollWidth > node.clientWidth ||
          node.scrollHeight > node.clientHeight)
      ) {
        // A hidden timeline state can increase its parent's scroll dimensions.
        // Attribute overflow only to the visible text that extends past it.
        const bounds = node.getBoundingClientRect();
        if (rects.some((rect) => outside(rect, bounds))) {
          issues.push({ ...entry, code: "render.overflow" });
          break;
        }
      }
      if (node === region) break;
    }
    if (!shown.length) continue;
    if (fontSize < 12 - 0.01)
      issues.push({ ...entry, code: "render.text_too_small" });
    markFilled(element);
    let opacityChanging = false;
    for (
      let ancestor: Element | null = element;
      ancestor;
      ancestor = ancestor.parentElement
    )
      opacityChanging ||= opacityInterpolating(ancestor);
    const [r, g, b, a] = foreground.solid ?? [0, 0, 0, 0];
    runs.push({
      sample: { ...entry, boxes: shown, color: [r, g, b, a * alpha] },
      element,
      checkContrast: !!foreground.solid && !opacityChanging,
    });
  }

  for (const [index, { sample: label, element }] of runs.entries()) {
    const overlaps = (bounds: Box) =>
      label.boxes.some((rect) => intersects(intersect(rect, bounds)));
    for (let next = index + 1; next < runs.length; next++) {
      const { sample: other } = runs[next];
      if (other.boxes.some(overlaps))
        issues.push({
          elementId: label.elementId,
          region: label.region,
          code: "render.overlap",
          relatedElementId: other.elementId,
        });
    }
    for (const character of characters) {
      if (!character.element.contains(element) && overlaps(character.bounds))
        issues.push({
          elementId: label.elementId,
          region: label.region,
          code: "render.overlap",
          relatedElementId: character.id,
        });
    }
  }

  const emptyRegions = Array.from(document.querySelectorAll(required))
    .filter((region) => !filled.has(regionName(region)))
    .map(
      (region) =>
        ({
          elementId: region.id || regionName(region),
          region: regionName(region),
          code: "render.empty_region",
        }) satisfies LayoutIssue,
    );
  generated.forEach((element) => element.remove());
  for (const { element, marker, previous } of replacedPseudos) {
    if (previous === null) element.removeAttribute(marker);
    else element.setAttribute(marker, previous);
  }
  suppressPseudo.remove();
  return {
    issues,
    samples: runs
      .filter(({ checkContrast }) => checkContrast)
      .map(({ sample }) => sample),
    filled: stageFilled,
    emptyRegions,
  };
}

export async function lowContrast({
  background,
  samples,
}: {
  background: string;
  samples: TextSample[];
}): Promise<LayoutIssue[]> {
  const image = await createImageBitmap(
    new Blob(
      [
        Uint8Array.from(atob(background), (character) =>
          character.charCodeAt(0),
        ),
      ],
      { type: "image/png" },
    ),
  );
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  image.close();
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;

  function luminance(r: number, g: number, b: number) {
    const linear = (channel: number) => {
      const s = channel / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  }

  const issues: LayoutIssue[] = [];
  for (const {
    elementId,
    region,
    boxes,
    color: [r, g, b, alpha],
  } of samples) {
    const fails = boxes.some((box) => {
      // Sample across the text run so a gradient or SVG background isn't
      // treated like a single flat color taken from an ancestor's CSS.
      const fractions = [0.25, 0.5, 0.75];
      return fractions.some((vertical) =>
        fractions.some((fraction) => {
          const y = Math.min(
            canvas.height - 1,
            Math.floor(box.top + (box.bottom - box.top) * vertical),
          );
          const x = Math.min(
            canvas.width - 1,
            Math.floor(box.left + (box.right - box.left) * fraction),
          );
          const index = (y * canvas.width + x) * 4;
          const bg = [
            pixels[index],
            pixels[index + 1],
            pixels[index + 2],
          ] as const;
          const fg = luminance(
            r * alpha + bg[0] * (1 - alpha),
            g * alpha + bg[1] * (1 - alpha),
            b * alpha + bg[2] * (1 - alpha),
          );
          const bgLuminance = luminance(...bg);
          return (
            (Math.max(fg, bgLuminance) + 0.05) /
              (Math.min(fg, bgLuminance) + 0.05) <
            4.5
          );
        }),
      );
    });
    if (fails) issues.push({ elementId, region, code: "render.contrast" });
  }
  return issues;
}
