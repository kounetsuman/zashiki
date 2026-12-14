import { type InputHTMLAttributes, type ReactNode, useId } from "react";

export interface SettingsRowIds {
  controlId: string;
  nameId: string;
  hintId: string | undefined;
}

/** A tab's panel content: the tab name as the page title, then its sections. */
export function SettingsPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <>
      <h3 className="settings-page-title">{title}</h3>
      {children}
    </>
  );
}

/** A heading in the left column and its items (after an optional one-line description) in the right. */
export function SettingsSection({
  heading,
  description,
  children,
}: {
  heading: string;
  description?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="settings-section" aria-labelledby={headingId}>
      <h4 id={headingId} className="settings-section-heading">
        {heading}
      </h4>
      <div className="settings-section-body">
        {description !== undefined && (
          <p className="settings-section-description">{description}</p>
        )}
        {children}
      </div>
    </section>
  );
}

/**
 * One item: the name and an optional hint on the left, the control on the right. A control given as a
 * function receives ids to wire up. `nameFor` says what the name names: "control" makes it the
 * `<label>` of the element given `controlId`; "group" leaves it plain text for a group that points at
 * `nameId` itself; "none" is for a row whose control carries its own name.
 */
export function SettingsRow({
  name,
  hint,
  nameFor = "none",
  className,
  children,
}: {
  name: ReactNode;
  hint?: ReactNode;
  nameFor?: "control" | "group" | "none";
  className?: string;
  children?: ReactNode | ((ids: SettingsRowIds) => ReactNode);
}) {
  const controlId = useId();
  const nameId = useId();
  const hintId = useId();
  const ids: SettingsRowIds = {
    controlId,
    nameId,
    hintId: hint === undefined ? undefined : hintId,
  };
  return (
    <div className={className ? `settings-row ${className}` : "settings-row"}>
      <div className="settings-row-text">
        {nameFor === "control" ? (
          <label id={nameId} htmlFor={controlId} className="settings-row-name">
            {name}
          </label>
        ) : (
          <span id={nameId} className="settings-row-name">
            {name}
          </span>
        )}
        {hint !== undefined && (
          <span id={hintId} className="settings-row-hint">
            {hint}
          </span>
        )}
      </div>
      {children !== undefined && (
        <div className="settings-row-control">
          {typeof children === "function" ? children(ids) : children}
        </div>
      )}
    </div>
  );
}

/** A row that heads a group of rows indented beneath it. */
export function SettingsGroup({
  name,
  hint,
  children,
}: {
  name: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-group">
      <SettingsRow name={name} hint={hint} />
      <div className="settings-group-rows">{children}</div>
    </div>
  );
}

/** A checkbox drawn as an on/off switch. */
export function Switch({
  className,
  checked,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role">) {
  return (
    <input
      {...props}
      checked={checked}
      type="checkbox"
      role="switch"
      aria-checked={checked ?? false}
      className={className ? `settings-switch ${className}` : "settings-switch"}
    />
  );
}

/** A number input with its unit shown inside the same box. */
export function NumberInput({
  unit,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { unit?: string }) {
  return (
    <span className="settings-number">
      <input
        {...props}
        type="number"
        className={
          className
            ? `settings-number-input ${className}`
            : "settings-number-input"
        }
      />
      {unit !== undefined && <span className="settings-unit">{unit}</span>}
    </span>
  );
}
