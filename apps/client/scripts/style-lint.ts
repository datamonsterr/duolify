import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postcss from "postcss";
import ts from "typescript";

type Allowlist = Record<string, string[]>;
type Literal = { line: number; declaration: string };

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

function scan(source: string, file: string): Literal[] {
  const literals: Literal[] = [];
  function check(property: string, value: string, line: number) {
    if (isLiteral(property, value)) {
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
        /color|background|border|outline|fill|stroke|shadow|filter|font/i.test(
          name,
        )
      ) {
        checkValue(name, node.initializer);
      }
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
  return Object.fromEntries(
    readdirSync(sources, { recursive: true, withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          /\.(?:css|tsx?)$/.test(entry.name) &&
          !/\.(?:spec|test|d)\.tsx?$/.test(entry.name),
      )
      .map(({ name, parentPath }) => {
        const file = join(parentPath, name);
        const key = relative(root, file).replace(/\\/g, "/");
        return [key, scan(readFileSync(file, "utf8"), key)] as const;
      })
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
