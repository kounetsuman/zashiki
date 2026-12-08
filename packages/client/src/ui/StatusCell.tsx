import type { ReactNode } from "react";

import type { Severity } from "../session/status-footer.js";

/** A value with a small uppercase caption, tinted by severity; the footers' shared display unit. */
export function StatusCell({
  value,
  caption,
  captionFirst = false,
  severity,
}: {
  value: ReactNode;
  caption: string;
  captionFirst?: boolean;
  severity?: Severity;
}) {
  const cls = severity ? `ss-val ss-${severity}` : "ss-val";
  const cap = <span className="ss-cap">{caption}</span>;
  return (
    <span className={cls}>
      {captionFirst && cap}
      {value}
      {!captionFirst && cap}
    </span>
  );
}
