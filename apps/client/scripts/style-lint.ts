import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postcss from "postcss";
import ts from "typescript";

type Allowlist = Record<string, string[]>;
type Literal = { line: number; declaration: string };
// Custom property name -> the kinds of declaration it feeds through var().
type Feeds = Map<string, Set<string>>;

function kindOf(property: string) {
  if (/(?:^|-)font-size$|^font$/.test(property)) return "font-size";
  if (/(?:^|-)radius$/.test(property)) return "border-radius";
  if (/shadow$/.test(property)) return "box-shadow";
  if (
    /^(?:color$|.*-color$|background|border|outline|fill$|stroke$|filter$|text-decoration)/.test(
      property,
    )
  )
    return "color";
  return undefined;
}

function varNames(value: string) {
  return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]);
}

// Local custom properties are token-free escape hatches when they feed font-size,
// color, radius or shadow, so follow var() chains across all CSS files.
function collectFeeds(sources: [string, string][]): Feeds {
  const feeds: Feeds = new Map();
  const edges: [string, string][] = [];
  function add(name: string, kind: string) {
    const kinds = feeds.get(name) ?? new Set<string>();
    kinds.add(kind);
    feeds.set(name, kinds);
  }
  const declarations: [string, string][] = [];
  for (const [file, source] of sources) {
    if (file.endsWith(".css"))
      postcss.parse(source, { from: file }).walkDecls(({ prop, value }) => {
        declarations.push([prop.toLowerCase(), value]);
      });
  }
  for (const [property, value] of declarations) {
    if (property.startsWith("--"))
      for (const name of varNames(value)) edges.push([property, name]);
    else {
      const kind = kindOf(property);
      if (kind) for (const name of varNames(value)) add(name, kind);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [owner, name] of edges)
      for (const kind of feeds.get(owner) ?? [])
        if (!feeds.get(name)?.has(kind)) {
          add(name, kind);
          changed = true;
        }
  }
  return feeds;
}

const tailwindColorPrefix =
  /^(?:bg|text|border|outline|fill|stroke|accent|caret|decoration|ring|from|via|to|divide|placeholder)(?:-[a-z]+)?$/;

function tailwindArbitrary(text: string) {
  const found: [string, string][] = [];
  for (const match of text.matchAll(
    /(?:^|[\s:!])(?:([a-z]+(?:-[a-z]+)?)-\[([^\]\s]+)\]|\[([a-z-]+):([^\]\s]+)\])/g,
  )) {
    if (match[3]) {
      found.push([match[3], match[4].replace(/_/g, " ")]);
      continue;
    }
    const prefix = match[1];
    const value = match[2].replace(/_/g, " ");
    if (prefix === "rounded" || prefix.startsWith("rounded-"))
      found.push(["border-radius", value]);
    else if (prefix === "shadow") found.push(["box-shadow", value]);
    else {
      if (prefix === "text" && !/^(?:#|[a-z-]+\()/i.test(value))
        found.push(["font-size", value]);
      else if (tailwindColorPrefix.test(prefix)) found.push(["color", value]);
    }
  }
  return found;
}

// CSS Color named colors, excluding context-dependent colors such as currentColor.
const namedColors = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond
  blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue
  cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
  darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon
  darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
  deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen
  fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
  lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey
  lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
  lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
  mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
  navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod
  palegreen paleturquoise palevioletred papayawhippuff peachpuff peru pink plum
  powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon
  sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey
  snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
  whitesmoke yellow yellowgreen`.split(/\s+/),
);

function isLiteral(property: string, value: string) {
  const css = value
    .replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, "")
    .replace(/"[^"]*"|'[^']*'/g, "")
    .replace(/--[\w-]+/g, "")
    .toLowerCase();
  const colorProperty =
    /^(?:--|color$|.*-color$|background|border|outline|fill$|stroke$|.*shadow$|filter$|accent-color$|text-decoration)/.test(
      property,
    );
  if (
    /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|device-cmyk|light-dark)\(/.test(
      css,
    ) ||
    (colorProperty &&
      (css.match(/[a-z]+/g) ?? []).some((word) => namedColors.has(word)))
  ) {
    return true;
  }

  const fontSize = /(?:^|-)font-size$|^font$/.test(property);
  const dimensions =
    /(?:^|-)radius$|shadow$/.test(property) || /\bdrop-shadow\(/.test(css);
  return (
    ((fontSize || dimensions) &&
      /(?<![\w.-])(?:\d*\.[0-9]+|[0-9]+)(?:[a-z]+\b|%)/.test(css)) ||
    (fontSize &&
      /\b(?:xx?-small|x{1,3}-large|small|medium|large|smaller|larger)\b/.test(
        css,
      ))
  );
}

function scan(source: string, file: string, feeds: Feeds): Literal[] {
  const literals: Literal[] = [];
  function check(property: string, value: string, line: number) {
    const kinds = property.startsWith("--") ? feeds.get(property) : undefined;
    if (
      isLiteral(property, value) ||
      [...(kinds ?? [])].some((kind) => isLiteral(kind, value))
    ) {
      literals.push({
        line,
        declaration: `${property}: ${value.trim().replace(/\s+/g, " ")}`,
      });
    }
  }

  if (file.endsWith(".css")) {
    postcss
      .parse(source, { from: file })
      .walkDecls(({ prop, value, source }) => {
        // Use original casing for diagnostics but allow CSS's case-insensitive property names.
        check(prop.toLowerCase(), value, source?.start?.line ?? 1);
      });
    return literals;
  }

  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function checkValue(name: string, value: ts.Node) {
    if (ts.isConditionalExpression(value)) {
      checkValue(name, value.whenTrue);
      checkValue(name, value.whenFalse);
    } else if (ts.isParenthesizedExpression(value)) {
      checkValue(name, value.expression);
    } else if (
      ts.isAsExpression(value) ||
      ts.isSatisfiesExpression(value) ||
      ts.isNonNullExpression(value)
    ) {
      checkValue(name, value.expression);
    } else if (ts.isBinaryExpression(value)) {
      // Style fallbacks such as `color || "#f00"` or `size ?? 13`.
      checkValue(name, value.left);
      checkValue(name, value.right);
    } else if (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) {
      const property = name.replace(
        /[A-Z]/g,
        (letter) => `-${letter.toLowerCase()}`,
      );
      const literal =
        ts.isNumericLiteral(value) && Number(value.text) !== 0
          ? `${value.text}px`
          : value.text;
      check(
        property,
        literal,
        tree.getLineAndCharacterOfPosition(value.getStart(tree)).line + 1,
      );
    }
  }
  function visit(node: ts.Node) {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      const name = node.name.text;
      if (
        name.startsWith("--") ||
        /color|background|border|outline|fill|stroke|shadow|filter|font|radius/i.test(
          name,
        )
      ) {
        checkValue(name, node.initializer);
      }
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      const line =
        tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      for (const [property, value] of tailwindArbitrary(node.text ?? ""))
        check(property, value, line);
    }
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      /^(fill|stroke|color|stopColor|floodColor|lightingColor)$/.test(
        node.name.text,
      )
    ) {
      const value = node.initializer;
      if (value && ts.isJsxExpression(value) && value.expression)
        checkValue(node.name.text, value.expression);
      else if (value) checkValue(node.name.text, value);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return literals;
}

function collect(root: string) {
  const sources = join(root, "src");
  const files = readdirSync(sources, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.(?:css|tsx?)$/.test(entry.name) &&
        !/\.(?:spec|test|d)\.tsx?$/.test(entry.name),
    )
    .map(({ name, parentPath }) => {
      const file = join(parentPath, name);
      return [
        relative(root, file).replace(/\\/g, "/"),
        readFileSync(file, "utf8"),
      ] as [string, string];
    });
  const feeds = collectFeeds(files);
  return Object.fromEntries(
    files
      .map(([key, source]) => [key, scan(source, key, feeds)] as const)
      .filter(([, literals]) => literals.length > 0)
      .sort(([first], [second]) => first.localeCompare(second)),
  );
}

export function lintStyles(root: string, allowlist: Allowlist): string[] {
  const found = collect(root);
  const errors: string[] = [];
  for (const file of new Set([
    ...Object.keys(found),
    ...Object.keys(allowlist),
  ])) {
    const allowed = [...(allowlist[file] ?? [])];
    for (const { declaration, line } of found[file] ?? []) {
      const index = allowed.indexOf(declaration);
      if (index === -1)
        errors.push(`${file}:${line} use a design token for ${declaration}`);
      else allowed.splice(index, 1);
    }
    for (const declaration of allowed) {
      errors.push(`${file} remove unused allowlist entry for ${declaration}`);
    }
  }
  return errors;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const allowlist = JSON.parse(
    readFileSync(
      new URL("./style-literals.allowlist.json", import.meta.url),
      "utf8",
    ),
  ) as Allowlist;
  const errors = lintStyles(resolve(import.meta.dirname, ".."), allowlist);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
