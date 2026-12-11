import type {
  ComponentPropsWithRef,
  HTMLAttributes,
  ReactElement,
  ReactNode,
} from "react";
import { Cluster } from "./Cluster";
import { Stack } from "./Stack";

export type PageHeaderProps = Omit<
  HTMLAttributes<HTMLElement>,
  "title" | "children"
> & {
  title: ReactNode;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  headingProps?: Pick<ComponentPropsWithRef<"h1">, "id" | "ref" | "tabIndex">;
  eyebrow?: ReactNode;
  description?: ReactNode;
  leading?: ReactElement;
  action?: ReactElement;
  overflow?: ReactElement;
};

export function PageHeader({
  title,
  level = 1,
  headingProps,
  eyebrow,
  description,
  leading,
  action,
  overflow,
  className = "",
  ...props
}: PageHeaderProps) {
  const Heading = `h${level}` as const;
  return (
    <Stack
      as="header"
      gap={2}
      {...props}
      className={`layout-page-header ${className}`.trim()}
    >
      {eyebrow != null && (
        <div className="layout-page-header__eyebrow">{eyebrow}</div>
      )}
      <div className="layout-page-header__row">
        <div className="layout-page-header__heading">
          {leading}
          <Stack gap={2}>
            <Heading {...headingProps} className="layout-page-header__title">
              {title}
            </Heading>
            {description != null && (
              <p className="layout-page-header__description">{description}</p>
            )}
          </Stack>
        </div>
        {(action || overflow) && (
          <Cluster className="layout-page-header__controls" align="start">
            {action}
            {overflow}
          </Cluster>
        )}
      </div>
    </Stack>
  );
}
