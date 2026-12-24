import type { ReactNode } from "react";

import "./SessionInfoSection.css";

export interface SessionInfoSectionTab<T extends string> {
  id: T;
  label: string;
  count: number;
}

export interface SessionInfoSectionProps<T extends string> {
  /** Shown at the start of the section, above its sub-tabs. */
  detail?: ReactNode;
  /** Without sub-tabs the section shows only its contents. */
  tabs?: readonly SessionInfoSectionTab<T>[];
  tab?: T;
  onTab?(tab: T): void;
  children: ReactNode;
}

/** One tab of the Session Info View: an optional row of sub-tabs over its contents. */
export function SessionInfoSection<T extends string>({
  detail,
  tabs,
  tab,
  onTab,
  children,
}: SessionInfoSectionProps<T>) {
  return (
    <div className="sis-section">
      {detail !== undefined && <div className="sis-detail">{detail}</div>}
      {tabs !== undefined && (
        <div className="sis-tabs" role="tablist">
          {tabs.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              className="sis-tab"
              aria-selected={each.id === tab}
              onClick={() => onTab?.(each.id)}
            >
              {each.label}
              <span className="sis-count">{each.count}</span>
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}
