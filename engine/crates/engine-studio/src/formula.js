function studioRender(input) {
  const options = {
    displayMode: true,
    output: "html",
    throwOnError: true,
    strict: (code) => (code === "htmlExtension" ? "ignore" : "error"),
    trust: ({ command, id }) =>
      command === "\\htmlId" && /^term-[a-z][a-z0-9_-]{0,58}$/.test(id),
    maxExpand: 100,
    maxSize: 24,
  };

  // Pinned KaTeX SymbolNodes expose glyph widths in em. Sum horizontal
  // boxes and take the widest child of vertical lists such as fractions.
  function width(node) {
    const em = (value) =>
      typeof value === "string" && value.endsWith("em")
        ? parseFloat(value) || 0
        : 0;
    const style = node.style || {};
    const widths = (node.children || []).map(width);
    const children = node.classes?.some((name) => name.startsWith("vlist"))
      ? Math.max(0, ...widths)
      : widths.reduce((sum, value) => sum + value, 0);
    return (
      Math.max(
        children,
        em(style.width),
        em(style.minWidth),
        (node.width || 0) * Math.max(1, [...(node.text || "")].length),
      ) +
      (node.italic || 0) +
      em(style.marginLeft) +
      em(style.marginRight) +
      em(style.paddingLeft)
    );
  }

  function speech(node) {
    if (Array.isArray(node)) return node.map(speech).join(" ");
    if (node === undefined || node === null) return "";
    switch (node.type) {
      case "text":
        return node.body.map(speech).join("");
      case "genfrac":
        return node.hasBarLine
          ? `fraction ${speech(node.numer)} over ${speech(node.denom)} end fraction`
          : `${speech(node.numer)} choose ${speech(node.denom)}`;
      case "sqrt":
        return `${node.index ? speech(node.index) + " root" : "square root"} of ${speech(node.body)} end root`;
      case "supsub":
        return `${speech(node.base)} ${node.sub ? "subscript " + speech(node.sub) + " end subscript" : ""} ${node.sup ? "to the power " + speech(node.sup) + " end power" : ""}`;
      case "leftright":
        return `${node.left} ${speech(node.body)} ${node.right}`;
      default: {
        const symbol = node.text ?? node.name;
        if (typeof symbol === "string") {
          return (
            { "=": "equals", "+": "plus", "-": "minus", "\\cdot": "times", "\\div": "divided by" }[symbol] ??
            symbol.replace(/^\\/, "")
          );
        }
        return speech(node.body);
      }
    }
  }

  const html = katex.renderToString(input, options);
  const tree = katex.__renderToHTMLTree(input, options);
  return JSON.stringify({
    html,
    width_em: 1.21 * width(tree), // KaTeX display CSS uses 1.21em.
    reading: speech(katex.__parse(input, options)),
  });
}
